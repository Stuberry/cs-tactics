//! Pure legacy v5 review plan candidate. No filesystem or target operations.
//! Caller supplies exact source bytes and the separately enumerated media manifest.
//! Requires serde, serde_json and sha2. Not yet connected to any runtime.
use serde::{Deserialize, Serialize};
use serde::de::{DeserializeSeed, Visitor, MapAccess, SeqAccess, Error as DeError};
use std::fmt;
use std::collections::BTreeMap;
#[path = "group_diagnostics.rs"]
mod group_diagnostics;
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};

const MAX_JSON_BYTES: usize = 32 * 1024 * 1024;
const MAX_FILES: usize = 100_000;
const MAX_ITEMS: usize = 10_000;
const MAX_DEPTH: usize = 64;
const MAX_NODES: usize = 200_000;
const MAX_FIELDS: usize = 500_000;
const PLAN_VERSION: u32 = 1;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct FileIdentity { pub relative_path: String, pub bytes: u64, pub sha256: String, #[serde(default)] pub sha1_20: Option<String> }
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "state", content = "value", rename_all = "snake_case")]
pub enum Presence { Missing, Null, Composite, Value(Value) }
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Field { pub source_path: String, pub target: String, pub value: Presence }
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Diagnostic { pub code: String, pub path: String, pub detail: String }
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Plan {
    pub plan_version: u32,
    /// Exact JSON bytes plus all media identities, sorted by relative path.
    pub source_manifest: Vec<FileIdentity>,
    /// Hash of canonical serialized manifest and plan version, binding later review.
    pub manifest_binding: String,
    pub fields: Vec<Field>,
    pub diagnostics: Vec<Diagnostic>,
}
impl Plan { pub fn source_has_no_diagnostics(&self) -> bool { self.diagnostics.is_empty() } }

/// No bytes are read here except supplied JSON. `media` must be the complete,
/// safely enumerated, SHA-256-verified source inventory, not merely references.
/// This candidate cannot certify enumeration completeness; the caller must do so.
pub fn plan(vault: &[u8], lineups: &[u8], groups: &[u8], points: &[u8], media: &[FileIdentity]) -> Result<Plan, String> {
    if media.len() > MAX_FILES { return Err("media inventory limit exceeded".into()); }
    let mut manifest = Vec::with_capacity(media.len() + 4);
    let docs = [("vault.json",vault), ("lineups.json",lineups), ("groups.json",groups), ("points.json",points)];
    let mut parsed = Vec::new();
    for (name, bytes) in docs {
        if bytes.len() > MAX_JSON_BYTES { return Err(format!("{name}: JSON size limit exceeded")); }
        let mut de = serde_json::Deserializer::from_slice(bytes);
        let mut budget = MAX_NODES;
        let value = Strict { depth: 0, budget: &mut budget }.deserialize(&mut de)
            .map_err(|e| format!("{name}: invalid JSON: {e}"))?;
        de.end().map_err(|e| format!("{name}: trailing data: {e}"))?;
        parsed.push(value);
        manifest.push(FileIdentity { relative_path: name.into(), bytes: bytes.len() as u64, sha256: sha(bytes), sha1_20: None });
    }
    manifest.extend_from_slice(media);
    manifest.sort_by(|a,b| a.relative_path.cmp(&b.relative_path));
    let mut diagnostics = Vec::new();
    for (i, f) in manifest.iter().enumerate() {
        let unsafe_path = f.relative_path.is_empty() || f.relative_path.starts_with('/') || f.relative_path.contains('\\') || f.relative_path.split('/').any(|p| p.is_empty() || p == "." || p == "..");
        if unsafe_path || f.sha256.len() != 64 || !f.sha256.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase()) {
            diagnostics.push(d("invalid_manifest_entry", &f.relative_path, "unsafe path or invalid SHA-256"));
        }
        if i > 0 && manifest[i-1].relative_path == f.relative_path { diagnostics.push(d("duplicate_manifest_path", &f.relative_path, "duplicate path")); }
    }
    let canonical = serde_json::to_vec(&(PLAN_VERSION, &manifest)).map_err(|e| e.to_string())?;
    let mut p = Plan { plan_version: PLAN_VERSION, source_manifest: manifest, manifest_binding: sha(&canonical), fields: vec![], diagnostics };
    let root = &parsed[0];
    object(&mut p, "vault", root, &[("version","source.version"),("maps","maps"),("tags","tags"),("views","views"),("settings","settings")]);
    if root.get("version") != Some(&Value::from(5)) { p.diagnostics.push(d("unsupported_version", "vault.version", "expected explicit version 5")); }
    array_objects(&mut p, "vault.maps", root.get("maps"), MAP);
    array_objects(&mut p, "vault.tags", root.get("tags"), TAG);
    array_objects(&mut p, "vault.views", root.get("views"), VIEW);
    if let Some(v) = root.get("settings") { object(&mut p,"vault.settings",v, SETTINGS); }
    for (idx, (path, schema)) in [("lineups", LINEUP), ("groups", GROUP), ("points", POINT)].iter().enumerate() {
        array_objects(&mut p, path, Some(&parsed[idx+1]), schema);
    }
    nested(&mut p, root, &parsed[1], &parsed[2], &parsed[3]);
    validate(&mut p, root, &parsed[1], &parsed[2], &parsed[3]);
    if p.fields.len() > MAX_FIELDS { return Err("field descriptor budget exceeded".into()); }
    Ok(p)
}

// Reject duplicate keys at every depth; retain the original source bytes separately.
struct Strict<'a> { depth: usize, budget: &'a mut usize }
impl<'de> DeserializeSeed<'de> for Strict<'_> {
    type Value = Value;
    fn deserialize<D: serde::Deserializer<'de>>(self, deserializer: D) -> Result<Value,D::Error> {
        if self.depth > MAX_DEPTH || *self.budget == 0 { return Err(D::Error::custom("JSON depth or node budget exceeded")); }
        *self.budget -= 1;
        deserializer.deserialize_any(StrictVisitor { depth: self.depth, budget: self.budget })
    }
}
struct StrictVisitor<'a> { depth: usize, budget: &'a mut usize }
impl<'de> Visitor<'de> for StrictVisitor<'_> {
    type Value = Value;
    fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result { f.write_str("bounded JSON value without duplicate object keys") }
    fn visit_bool<E: DeError>(self,v: bool)->Result<Value,E>{Ok(Value::Bool(v))}
    fn visit_i64<E: DeError>(self,v:i64)->Result<Value,E>{Ok(Value::Number(v.into()))}
    fn visit_u64<E: DeError>(self,v:u64)->Result<Value,E>{Ok(Value::Number(v.into()))}
    fn visit_f64<E: DeError>(self,v:f64)->Result<Value,E>{serde_json::Number::from_f64(v).map(Value::Number).ok_or_else(|| E::custom("invalid number"))}
    fn visit_str<E: DeError>(self,v:&str)->Result<Value,E>{Ok(Value::String(v.to_owned()))}
    fn visit_string<E: DeError>(self,v:String)->Result<Value,E>{Ok(Value::String(v))}
    fn visit_none<E: DeError>(self)->Result<Value,E>{Ok(Value::Null)}
    fn visit_unit<E: DeError>(self)->Result<Value,E>{Ok(Value::Null)}
    fn visit_some<D: serde::Deserializer<'de>>(self,d:D)->Result<Value,D::Error>{Strict{depth:self.depth+1,budget:self.budget}.deserialize(d)}
    fn visit_seq<A: SeqAccess<'de>>(self,mut a:A)->Result<Value,A::Error>{
        let mut v=Vec::new(); while let Some(x)=a.next_element_seed(Strict{depth:self.depth+1,budget:self.budget})? { if v.len()>=MAX_ITEMS{return Err(A::Error::custom("array item budget exceeded"));} v.push(x); } Ok(Value::Array(v))
    }
    fn visit_map<A: MapAccess<'de>>(self,mut a:A)->Result<Value,A::Error>{
        let mut m=Map::new(); while let Some(key)=a.next_key::<String>()? { if m.contains_key(&key){return Err(A::Error::custom(format!("duplicate object key: {key}")));} if m.len()>=MAX_ITEMS{return Err(A::Error::custom("object field budget exceeded"));} let value=a.next_value_seed(Strict{depth:self.depth+1,budget:self.budget})?; m.insert(key,value); } Ok(Value::Object(m))
    }
}

fn sha(bytes: &[u8]) -> String { format!("{:x}", Sha256::digest(bytes)) }
fn d(code: &str, path: &str, detail: &str) -> Diagnostic { Diagnostic { code: code.into(), path: path.into(), detail: detail.into() } }
type Schema = &'static [(&'static str, &'static str)];
const MAP: Schema = &[("id","map.id"),("name","map.name"),("slug","map.referenceId"),("image","map.background"),("width","map.width"),("height","map.height")];
const TAG: Schema = &[("id","tag.id"),("name","tag.name"),("dimension","tag.dimension"),("color","tag.color"),("order","tag.order")];
const VIEW: Schema = &[("id","view.id"),("name","view.name"),("filter","view.filter")];
const FILTER: Schema = &[("mapId","view.filter.mapId"),("kinds","view.filter.kinds"),("sides","view.filter.sides"),("tagIds","view.filter.tagIds"),("groupId","view.filter.groupId"),("statuses","view.filter.statuses"),("q","view.filter.q")];
const SETTINGS: Schema = &[("theme","settings.theme"),("activeMapId","settings.activeMapId"),("collapsed","settings.collapsed")];
const POINT: Schema = &[("id","location.id"),("mapId","location.mapId"),("name","location.name"),("effect","location.effect"),("note","location.note"),("image","location.image"),("techniques","location.techniques"),("x","location.x"),("y","location.y"),("createdAt","location.createdAt"),("updatedAt","location.updatedAt")];
const LINEUP: Schema = &[("id","recipe.id"),("mapId","recipe.mapId"),("title","recipe.title"),("kind","recipe.kind"),("side","recipe.side"),("standPointId","recipe.standLocationId"),("landPointId","recipe.landLocationId"),("aim","recipe.aim"),("myEffect","recipe.myEffect"),("myEffects","recipe.myEffects"),("techniqueDetail","recipe.techniqueDetail"),("text","recipe.text"),("notes","recipe.notes"),("source","recipe.source"),("video","recipe.video"),("images","recipe.images"),("tags","recipe.tags"),("groupIds","recipe.groupIds"),("status","recipe.status"),("createdAt","recipe.createdAt"),("updatedAt","recipe.updatedAt"),("stand","recipe.legacyStandProjection"),("land","recipe.legacyLandProjection")];
const GROUP: Schema = &[("id","group.id"),("kind","group.kind"),("name","group.name"),("mapId","group.mapId"),("side","group.side"),("brief","group.brief"),("items","group.members"),("tags","group.tags"),("createdAt","group.createdAt"),("updatedAt","group.updatedAt")];
const MEMBER: Schema = &[("lineupId","member.recipeId"),("groupId","member.groupId"),("order","member.order"),("label","member.label"),("note","member.note")];
const SPOT: Schema = &[("x","spot.x"),("y","spot.y"),("desc","spot.desc"),("note","spot.note"),("effect","spot.effect"),("image","spot.image"),("pid","spot.pid")];
const IMAGES: Schema = &[("move","images.move"),("aim","images.aim"),("detail","images.detail"),("timing","images.timing"),("effect","images.effect"),("extra","images.extra")];
const VIDEO: Schema = &[("kind","video.kind"),("url","video.url"),("file","video.file"),("start","video.start"),("end","video.end"),("title","video.title")];
const MEDIA: Schema = &[("hash","media.hash"),("ext","media.ext"),("w","media.w"),("h","media.h"),("bytes","media.bytes")];
fn object(p: &mut Plan, path: &str, v: &Value, schema: Schema) {
    let Some(m) = v.as_object() else { p.diagnostics.push(d("expected_object",path,"not an object")); return; };
    for &(key,target) in schema {
        let value = match m.get(key) { None => Presence::Missing, Some(Value::Null) => Presence::Null, Some(v) if v.is_object() || v.is_array() => Presence::Composite, Some(v) => Presence::Value(v.clone()) };
        if p.fields.len() >= MAX_FIELDS { if !p.diagnostics.iter().any(|d|d.code=="descriptor_budget") { p.diagnostics.push(d("descriptor_budget",path,"field descriptor budget exceeded")); } return; }
        p.fields.push(Field { source_path: format!("{path}.{key}"), target: target.into(), value });
    }
    unknown(p,path,m,schema);
}
fn unknown(p: &mut Plan,path: &str,m: &Map<String,Value>,schema: Schema) {
    for key in m.keys() { if !schema.iter().any(|(k,_)| k == key) { p.diagnostics.push(d("unknown_field",&format!("{path}.{key}"),"requires review")); } }
}
fn array_objects(p: &mut Plan,path: &str,v: Option<&Value>,schema: Schema) {
    let Some(a) = v.and_then(Value::as_array) else { p.diagnostics.push(d("expected_array",path,"missing or not an array")); return; };
    if a.len() > MAX_ITEMS { p.diagnostics.push(d("item_limit",path,"array exceeds limit")); return; }
    for (i,v) in a.iter().enumerate() { object(p,&format!("{path}[{i}]"),v,schema); }
}
fn opt_object(p: &mut Plan,path: &str,v: Option<&Value>,schema: Schema) { if let Some(v) = v { if !v.is_null() { object(p,path,v,schema); } } }
fn media(p: &mut Plan,path: &str,v: Option<&Value>) {
    if let Some(v) = v {
        if v.is_null() { return; }
        object(p,path,v,MEDIA);
        require(p,v,path,&[("hash","string"),("ext","string"),("w","number"),("h","number"),("bytes","number")]);
        for key in ["w", "h", "bytes"] {
            if !v.get(key).and_then(Value::as_u64).map(|n| n > 0).unwrap_or(false) {
                p.diagnostics.push(d("invalid_media_metadata", &format!("{path}.{key}"), "expected a positive integer"));
            }
        }
    }
}
fn nested(p: &mut Plan, vault: &Value, lineups: &Value, groups: &Value, points: &Value) {
    if let Some(a) = vault.get("maps").and_then(Value::as_array) { for (i,x) in a.iter().enumerate() { media(p,&format!("vault.maps[{i}].image"),x.get("image")); } }
    if let Some(a) = vault.get("views").and_then(Value::as_array) { for (i,x) in a.iter().enumerate() { opt_object(p,&format!("vault.views[{i}].filter"),x.get("filter"),FILTER); } }
    if let Some(a) = points.as_array() { for (i,x) in a.iter().enumerate() { media(p,&format!("points[{i}].image"),x.get("image")); } }
    if let Some(a) = groups.as_array() { for (i,x) in a.iter().enumerate() { array_objects(p,&format!("groups[{i}].items"),x.get("items"),MEMBER); } }
    if let Some(a) = lineups.as_array() { for (i,x) in a.iter().enumerate() {
        let base = format!("lineups[{i}]");
        for key in ["aim","stand","land"] { let s=x.get(key); opt_object(p,&format!("{base}.{key}"),s,SPOT); if let Some(s)=s { media(p,&format!("{base}.{key}.image"),s.get("image")); } }
        opt_object(p,&format!("{base}.video"),x.get("video"),VIDEO);
        if let Some(im)=x.get("images") { opt_object(p,&format!("{base}.images"),Some(im),IMAGES);
            for key in ["move","aim","detail","timing"] { media(p,&format!("{base}.images.{key}"),im.get(key)); }
            for key in ["effect","extra"] { if let Some(a)=im.get(key).and_then(Value::as_array) { for (j,v) in a.iter().enumerate() { let path = format!("{base}.images.{key}[{j}]"); if !v.is_object() { p.diagnostics.push(d("invalid_media_item", &path, "expected media object")); } else { media(p,&path,Some(v)); } } } }
        }
    } }
}

#[cfg(test)]
mod tests {
    use super::*;
    const V: &[u8] = br#"{"version":5,"maps":[],"tags":[{"id":"t","name":"n","dimension":"custom","color":null,"order":0}],"views":[{"id":"v","name":"V","filter":{"kinds":[],"sides":[],"tagIds":[],"statuses":[],"q":""}}],"settings":{"theme":"dark","collapsed":[]}}"#;
    const L: &[u8] = br#"[{"id":"l","aim":{"x":0,"image":{"hash":"h","ext":"png","w":1,"h":2,"bytes":3}},"images":{"aim":null,"effect":[],"extra":[]},"myEffect":"","myEffects":["one","two"],"groupIds":[]}]"#;
    fn get<'a>(p: &'a Plan, path: &str) -> &'a Presence { &p.fields.iter().find(|f| f.source_path == path).unwrap().value }
    #[test] fn preserves_presence_order_and_separate_slots() {
        let p=plan(V,L,b"[]",b"[]",&[]).unwrap();
        assert_eq!(get(&p,"vault.tags[0].color"),&Presence::Null);
        assert_eq!(get(&p,"vault.tags[0].order"),&Presence::Value(Value::from(0)));
        assert_eq!(get(&p,"vault.views[0].filter.mapId"),&Presence::Missing);
        assert_eq!(get(&p,"lineups[0].images.aim"),&Presence::Null);
        assert_eq!(get(&p,"lineups[0].images.effect"),&Presence::Composite);
        assert_eq!(get(&p,"lineups[0].myEffects"),&Presence::Composite);
        assert!(matches!(get(&p,"lineups[0].aim.image"), Presence::Composite));
        assert!(!p.diagnostics.iter().any(|d| d.code == "target_capability_required"));
    }
    #[test] fn binding_changes_for_json_and_inventory() {
        let a=plan(V,L,b"[]",b"[]",&[]).unwrap();
        let b=plan(V,L,b"[] ",b"[]",&[]).unwrap();
        let f=FileIdentity { relative_path:"media/a.png".into(),bytes:1,sha256:"a".repeat(64),sha1_20: None };
        let c=plan(V,L,b"[]",b"[]",&[f]).unwrap();
        assert_ne!(a.manifest_binding,b.manifest_binding); assert_ne!(a.manifest_binding,c.manifest_binding);
    }
    #[test] fn rejects_conflicting_membership_and_cycle() {
        let l=br#"[{"id":"l","mapId":"m","title":"L","kind":"smoke","side":"T","status":"new","images":{},"tags":[],"groupIds":[],"createdAt":1,"updatedAt":2}]"#;
        let g=br#"[{"id":"g","mapId":"m","name":"G","kind":"combo","side":"T","items":[{"lineupId":"l","order":0},{"groupId":"g","order":1}],"tags":[],"createdAt":1,"updatedAt":2}]"#;
        let v=br#"{"version":5,"maps":[{"id":"m","name":"M","slug":"m","width":1,"height":1}],"tags":[],"views":[],"settings":{"theme":"dark"}}"#;
        let p=plan(v,l,g,b"[]",&[]).unwrap();
        assert!(p.diagnostics.iter().any(|d|d.code=="membership_conflict"));
        assert!(p.diagnostics.iter().any(|d|d.code=="group_cycle"));
    }
    #[test] fn strict_parser_rejects_duplicate_keys_at_any_depth() {
        assert!(plan(br#"{"version":5,"maps":[],"tags":[],"views":[],"settings":{"theme":"dark","theme":"light"}}"#,b"[]",b"[]",b"[]",&[]).is_err());
    }
    #[test] fn unknown_and_unsafe_paths_block() {
        let f=FileIdentity { relative_path:"../x".into(),bytes:0,sha256:"0".repeat(64),sha1_20: None };
        let p=plan(br#"{"version":5,"maps":[],"tags":[],"views":[],"settings":{},"surprise":1}"#,b"[]",b"[]",b"[]",&[f]).unwrap();
        assert!(p.diagnostics.iter().any(|d| d.code=="unknown_field"));
        assert!(p.diagnostics.iter().any(|d| d.code=="invalid_manifest_entry"));
    }
}

fn arr(v: &Value) -> &[Value] { v.as_array().map(Vec::as_slice).unwrap_or(&[]) }
fn ids(p: &mut Plan, name: &str, values: &[Value]) -> BTreeMap<String,usize> {
    let mut out=BTreeMap::new();
    for (i,v) in values.iter().enumerate() {
        let path=format!("{name}[{i}].id");
        match v.get("id").and_then(Value::as_str) {
            Some(id) if !id.trim().is_empty() => { if out.insert(id.into(),i).is_some() { p.diagnostics.push(d("duplicate_id",&path,"ID already exists in this entity domain")); } }
            _ => p.diagnostics.push(d("invalid_id",&path,"nonempty string ID required")),
        }
    } out
}
fn ref_id(p: &mut Plan, path:&str, value:Option<&Value>, index:&BTreeMap<String,usize>, required:bool) -> Option<usize> {
    match value {
        None | Some(Value::Null) if !required => None,
        Some(Value::String(s)) => match index.get(s) { Some(i)=>Some(*i), None=>{p.diagnostics.push(d("dangling_reference",path,"referenced ID does not exist")); None} },
        _ => { p.diagnostics.push(d("invalid_reference",path,"expected a present string ID")); None }
    }
}
fn same_map(p:&mut Plan,path:&str,a:&Value,b:&Value) {
    if a.get("mapId").and_then(Value::as_str) != b.get("mapId").and_then(Value::as_str) {
        p.diagnostics.push(d("cross_map_reference",path,"related entities must belong to the same map"));
    }
}
fn tag_refs(p:&mut Plan,path:&str,value:Option<&Value>,tags:&BTreeMap<String,usize>) {
    if let Some(v)=value { if v.is_null() { return; } if let Some(a)=v.as_array() { for (i,x) in a.iter().enumerate() { ref_id(p,&format!("{path}[{i}]"),Some(x),tags,true); } } else { p.diagnostics.push(d("invalid_tag_list",path,"expected an array of tag IDs")); } }
}
fn require(p:&mut Plan,v:&Value,path:&str, spec:&[(&str,&str)]) {
    for &(key,kind) in spec {
        let good=match (kind,v.get(key)) {("string",Some(Value::String(_)))=>true,("number",Some(Value::Number(_)))=>true,("array",Some(Value::Array(_)))=>true,("object",Some(Value::Object(_)))=>true,_=>false};
        if !good { p.diagnostics.push(d("invalid_required_field",&format!("{path}.{key}"),kind)); }
    }
}
fn validate(p:&mut Plan,vault:&Value,lineups:&Value,groups:&Value,points:&Value) {
    let maps=arr(vault.get("maps").unwrap_or(&Value::Null));
    let tags=arr(vault.get("tags").unwrap_or(&Value::Null));
    let views=arr(vault.get("views").unwrap_or(&Value::Null));
    let ls=arr(lineups); let gs=arr(groups); let ps=arr(points);
    let mi=ids(p,"vault.maps",maps); let ti=ids(p,"vault.tags",tags); let _vi=ids(p,"vault.views",views);
    let li=ids(p,"lineups",ls); let gi=ids(p,"groups",gs); let pi=ids(p,"points",ps);
    for (i,m) in maps.iter().enumerate() { let path=format!("vault.maps[{i}]"); require(p,m,&path,&[("name","string"),("slug","string"),("width","number"),("height","number")]);
        if m.get("slug").and_then(Value::as_str).map(|x|x.trim().is_empty()).unwrap_or(false) { p.diagnostics.push(d("invalid_target_reference_id",&format!("{path}.slug"),"target reference ID must not be blank")); }
    }
    for (i,t) in tags.iter().enumerate() { let path=format!("vault.tags[{i}]"); require(p,t,&path,&[("name","string"),("dimension","string"),("order","number")]); enum_field(p,t,&path,"dimension", &["nature","area","technique","custom"]); }
    for (i,pt) in ps.iter().enumerate() {
        let path=format!("points[{i}]"); require(p,pt,&path,&[("name","string"),("createdAt","number"),("updatedAt","number")]);
        ref_id(p,&format!("{path}.mapId"),pt.get("mapId"),&mi,true); tag_refs(p,&format!("{path}.techniques"),pt.get("techniques"),&ti);
        if let Some(a) = pt.get("techniques").and_then(Value::as_array) { for (j,id) in a.iter().enumerate() {
            if let Some(index) = id.as_str().and_then(|s|ti.get(s)) { if tags[*index].get("dimension").and_then(Value::as_str) != Some("technique") { p.diagnostics.push(d("invalid_technique_dimension", &format!("{path}.techniques[{j}]"), "target requires technique dimension")); } }
        }}
    }
    for (i,l) in ls.iter().enumerate() {
        let path=format!("lineups[{i}]");
        require(p,l,&path,&[("title","string"),("kind","string"),("side","string"),("status","string"),("images","object"),("tags","array"),("groupIds","array"),("createdAt","number"),("updatedAt","number")]);
        enum_field(p,l,&path,"kind",&["smoke","flash","molotov","he","decoy","other"]); enum_field(p,l,&path,"side",&["T","CT","both"]); enum_field(p,l,&path,"status",&["new","learning","mastered"]);
        ref_id(p,&format!("{path}.mapId"),l.get("mapId"),&mi,true);
        tag_refs(p,&format!("{path}.tags"),l.get("tags"),&ti);
        for field in ["standPointId","landPointId"] { if let Some(j)=ref_id(p,&format!("{path}.{field}"),l.get(field),&pi,false) { same_map(p,&format!("{path}.{field}"),l,&ps[j]); } }
    }
    let mut edges: BTreeMap<usize,Vec<usize>>=BTreeMap::new();
    for (i,g) in gs.iter().enumerate() {
        let path=format!("groups[{i}]"); require(p,g,&path,&[("name","string"),("kind","string"),("side","string"),("items","array"),("tags","array"),("createdAt","number"),("updatedAt","number")]);
        enum_field(p,g,&path,"kind",&["variant","combo"]); enum_field(p,g,&path,"side",&["T","CT","both"]);
        ref_id(p,&format!("{path}.mapId"),g.get("mapId"),&mi,true); tag_refs(p,&format!("{path}.tags"),g.get("tags"),&ti);
        for (j,m) in arr(g.get("items").unwrap_or(&Value::Null)).iter().enumerate() {
            let mp=format!("{path}.items[{j}]"); require(p,m,&mp,&[("order","number")]);
            if let Some(x)=m.get("lineupId").filter(|v| !v.is_null()) { if let Some(k)=ref_id(p,&format!("{mp}.lineupId"),Some(x),&li,true) { same_map(p,&mp,g,&ls[k]); } }
            if let Some(x)=m.get("groupId").filter(|v| !v.is_null()) { if let Some(k)=ref_id(p,&format!("{mp}.groupId"),Some(x),&gi,true) { same_map(p,&mp,g,&gs[k]); edges.entry(i).or_default().push(k); } }
        }
    }
    for x in group_diagnostics::diagnose_group_membership(ls,gs) { p.diagnostics.push(Diagnostic {code:x.code.into(),path:x.paths.join(", "),detail:x.message}); }
    // Kahn's algorithm reports cycles without recursion on untrusted graphs.
    let mut indegree=vec![0usize; gs.len()]; for v in edges.values() { for &j in v { indegree[j]+=1; } }
    let mut stack:Vec<usize>=(0..gs.len()).filter(|&i|indegree[i]==0).collect(); let mut seen=0;
    while let Some(i)=stack.pop() { seen+=1; if let Some(es)=edges.get(&i) { for &j in es { indegree[j]-=1; if indegree[j]==0 {stack.push(j);} } } }
    if seen<gs.len() { p.diagnostics.push(d("group_cycle","groups","nested group graph contains a cycle")); }
    for (i,v) in views.iter().enumerate() { let path=format!("vault.views[{i}]"); require(p,v,&path,&[("name","string"),("filter","object")]); if v.get("name").and_then(Value::as_str).map(|s|s.trim().is_empty()).unwrap_or(false) {p.diagnostics.push(d("invalid_target_view_name",&format!("{path}.name"),"saved view name must not be blank"));} if let Some(f)=v.get("filter") { ref_id(p,&format!("{path}.filter.mapId"),f.get("mapId"),&mi,false); ref_id(p,&format!("{path}.filter.groupId"),f.get("groupId"),&gi,false); tag_refs(p,&format!("{path}.filter.tagIds"),f.get("tagIds"),&ti); } }
    if let Some(s)=vault.get("settings") { ref_id(p,"vault.settings.activeMapId",s.get("activeMapId"),&mi,false); }
    for (i, l) in ls.iter().enumerate() {
        if let Some(ids) = l.get("groupIds").and_then(Value::as_array) {
            for (j, id) in ids.iter().enumerate() {
                let path = format!("lineups[{i}].groupIds[{j}]");
                if let Some(k) = ref_id(p, &path, Some(id), &gi, true) { same_map(p, &path, l, &gs[k]); }
            }
        }
    }
    for (prefix, entities) in [("points", ps),("lineups",ls),("groups",gs)] { for (i, entity) in entities.iter().enumerate() { for field in ["createdAt","updatedAt"] { if entity.get(field).and_then(Value::as_f64).map(|v|v < 0.0).unwrap_or(false) { p.diagnostics.push(d("invalid_target_timestamp",&format!("{prefix}[{i}].{field}"),"target requires nonnegative timestamp")); } } } }
    validate_types(p, vault, ls, gs, ps, views);
    validate_media(p);
}
fn enum_field(p:&mut Plan,v:&Value,path:&str,key:&str,allowed:&[&str]) { if let Some(x)=v.get(key) { if !x.as_str().map(|s|allowed.contains(&s)).unwrap_or(false) {p.diagnostics.push(d("invalid_enum",&format!("{path}.{key}"),"unknown enum value"));} } }

fn validate_media(p:&mut Plan) {
    let inventory:BTreeMap<_,_>=p.source_manifest.iter().map(|f|(f.relative_path.clone(),f.clone())).collect();
    let fields=&p.fields;
    let by_path: BTreeMap<&str, &Field> = fields.iter().map(|f| (f.source_path.as_str(), f)).collect();
    let refs:Vec<_>=fields.iter().filter(|f| f.target=="media.hash").collect();
    for f in refs {
        let base=f.source_path.strip_suffix(".hash").unwrap();
        let get=|key:&str|by_path.get(format!("{base}.{key}").as_str()).map(|x|&x.value);
        let hash=match &f.value {Presence::Value(Value::String(s))=>s.as_str(),_=>{p.diagnostics.push(d("invalid_media_hash",&f.source_path,"expected string"));continue}};
        let ext=match get("ext") {Some(Presence::Value(Value::String(s)))=>s.as_str(),_=>{p.diagnostics.push(d("invalid_media_ext",base,"expected string"));continue}};
        if hash.len()!=20 || !hash.bytes().all(|b|b.is_ascii_hexdigit()&&!b.is_ascii_uppercase()) || !ext.bytes().all(|b|b.is_ascii_alphanumeric()) || ext.is_empty() {p.diagnostics.push(d("invalid_media_path",base,"invalid source hash or extension"));continue;}
        let path=format!("media/{hash}.{ext}");
        match inventory.get(&path) {None=>p.diagnostics.push(d("missing_media",base,"referenced file absent from source manifest")),Some(x)=>{
            if x.sha1_20.as_deref()!=Some(hash) {p.diagnostics.push(d("media_identity_unverified",base,"compute and verify legacy truncated SHA-1 from source bytes"));}
            if let Some(Presence::Value(Value::Number(n)))=get("bytes") { if n.as_u64()!=Some(x.bytes) {p.diagnostics.push(d("media_size_mismatch",base,"reference and file size differ"));} } else {p.diagnostics.push(d("invalid_media_size",base,"expected unsigned integer"));}
        }}
    }
}

// Check optional fields without inventing defaults or treating null as missing.
fn optional_type(p: &mut Plan, v: &Value, base: &str, key: &str, kind: &str) {
    let Some(x) = v.get(key) else { return };
    if x.is_null() { return; } // Preserve explicit null for a later reviewed mapping decision.
    let valid = match kind {
        "string" => x.is_string(), "number" => x.is_number(), "object" => x.is_object(),
        "strings" => x.as_array().map(|a| a.iter().all(Value::is_string)).unwrap_or(false),
        "array" => x.is_array(), _ => false,
    };
    if !valid { p.diagnostics.push(d("invalid_field_type", &format!("{base}.{key}"), kind)); }
}
fn check_fields(p: &mut Plan, v: &Value, base: &str, fields: &[(&str, &str)]) {
    for &(key, kind) in fields { optional_type(p, v, base, key, kind); }
}
fn validate_types(p: &mut Plan, vault: &Value, lineups: &[Value], groups: &[Value], points: &[Value], views: &[Value]) {
    if let Some(settings) = vault.get("settings") {
        check_fields(p, settings, "vault.settings", &[("theme","string"),("activeMapId","string"),("collapsed","strings")]);
        require(p, settings, "vault.settings", &[("theme","string")]);
        enum_field(p, settings, "vault.settings", "theme", &["light", "dark"]);
    } else { p.diagnostics.push(d("invalid_required_field", "vault.settings", "object")); }
    for (i, map) in arr(vault.get("maps").unwrap_or(&Value::Null)).iter().enumerate() {
        check_fields(p, map, &format!("vault.maps[{i}]"), &[("image","object")]);
    }
    for (i, tag) in arr(vault.get("tags").unwrap_or(&Value::Null)).iter().enumerate() {
        check_fields(p, tag, &format!("vault.tags[{i}]"), &[("color","string")]);
    }
    for (i, point) in points.iter().enumerate() {
        let base = format!("points[{i}]");
        check_fields(p, point, &base, &[("effect","string"),("note","string"),("image","object"),("techniques","strings"),("x","number"),("y","number")]);
        coordinates(p, point, &base);
    }
    for (i, lineup) in lineups.iter().enumerate() {
        let base = format!("lineups[{i}]");
        check_fields(p, lineup, &base, &[("standPointId","string"),("landPointId","string"),("aim","object"),("stand","object"),("land","object"),("myEffect","string"),("myEffects","strings"),("techniqueDetail","string"),("text","string"),("notes","string"),("source","string"),("video","object"),("tags","strings"),("groupIds","strings")]);
        for name in ["aim", "stand", "land"] { if let Some(spot) = lineup.get(name) {
            let b = format!("{base}.{name}");
            check_fields(p, spot, &b, &[("x","number"),("y","number"),("desc","string"),("note","string"),("effect","string"),("image","object"),("pid","string")]);
            coordinates(p, spot, &b);
        }}
        if let Some(video) = lineup.get("video").filter(|value| value.is_object()) {
            let b = format!("{base}.video");
            require(p, video, &b, &[("kind","string")]);
            enum_field(p, video, &b, "kind", &["url","local"]);
            check_fields(p, video, &b, &[("url","string"),("file","string"),("start","number"),("end","number"),("title","string")]);
        }
        if let Some(images) = lineup.get("images") {
            let b = format!("{base}.images");
            check_fields(p, images, &b, &[("move","object"),("aim","object"),("detail","object"),("timing","object"),("effect","array"),("extra","array")]);
        }
    }
    for (i, group) in groups.iter().enumerate() {
        let base = format!("groups[{i}]");
        check_fields(p, group, &base, &[("brief","string"),("tags","strings")]);
        for (j, item) in arr(group.get("items").unwrap_or(&Value::Null)).iter().enumerate() {
            check_fields(p, item, &format!("{base}.items[{j}]"), &[("lineupId","string"),("groupId","string"),("label","string"),("note","string")]);
        }
    }
    for (i, view) in views.iter().enumerate() { if let Some(filter) = view.get("filter") {
        let base = format!("vault.views[{i}].filter");
        require(p, filter, &base, &[("kinds","array"),("sides","array"),("tagIds","array"),("statuses","array"),("q","string")]);
        check_fields(p, filter, &base, &[("mapId","string"),("groupId","string"),("kinds","strings"),("sides","strings"),("tagIds","strings"),("statuses","strings"),("q","string")]);
        for (key, allowed) in [("kinds", &["smoke","flash","molotov","he","decoy","other"][..]), ("sides", &["T","CT","both"][..]), ("statuses", &["new","learning","mastered"][..])] {
            if let Some(a) = filter.get(key).and_then(Value::as_array) { for (j, value) in a.iter().enumerate() { if !value.as_str().map(|s| allowed.contains(&s)).unwrap_or(false) { p.diagnostics.push(d("invalid_enum", &format!("{base}.{key}[{j}]"), "unknown enum value")); } } }
        }
    }}
}
fn coordinates(p: &mut Plan, value: &Value, base: &str) {
    for key in ["x", "y"] { if let Some(n) = value.get(key).and_then(Value::as_f64) { if !(0.0..=1.0).contains(&n) { p.diagnostics.push(d("coordinate_out_of_range", &format!("{base}.{key}"), "expected a value between 0 and 1")); } } }
}

#[cfg(test)]
mod added_validation_tests {
    use super::*;
    #[test]
    fn retains_optional_null_and_rejects_invalid_filter_values_by_path() {
        let vault = br#"{"version":5,"maps":[],"tags":[],"views":[{"id":"v","name":"v","filter":{"kinds":["bad"],"sides":[],"tagIds":[],"statuses":[],"q":""}}],"settings":{"theme":"dark","collapsed":null}}"#;
        let p = plan(vault, b"[]", b"[]", b"[]", &[]).unwrap();
        assert!(!p.diagnostics.iter().any(|d| d.path == "vault.settings.collapsed" && d.code == "invalid_field_type"));
        assert!(p.diagnostics.iter().any(|d| d.path == "vault.views[0].filter.kinds[0]" && d.code == "invalid_enum"));
    }
    #[test]
    fn accepts_partial_and_rejects_out_of_range_coordinates() {
        let vault = br#"{"version":5,"maps":[{"id":"m","name":"M","slug":"m","width":1,"height":1}],"tags":[],"views":[],"settings":{"theme":"dark"}}"#;
        let points = br#"[{"id":"p","mapId":"m","name":"P","x":1.5,"createdAt":1,"updatedAt":2}]"#;
        let p = plan(vault,b"[]",b"[]",points,&[]).unwrap();
        assert!(!p.diagnostics.iter().any(|d| d.code == "partial_coordinate"));
        assert!(p.diagnostics.iter().any(|d| d.code == "coordinate_out_of_range" && d.path == "points[0].x"));
    }
}

/// Untrusted evidence supplied by the filesystem adapter. Raw JSON bytes remain authoritative.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, ts_rs::TS)]
#[serde(rename_all="camelCase")]
#[ts(export)]
pub struct SourceEntry {
    pub path: String, pub directory: bool,
    #[ts(type = "number")] pub bytes: u64,
    pub sha256: String, #[serde(rename = "legacyHash")] pub sha1_20: Option<String>, pub dimensions: Option<(u32,u32)>, pub target_ext: Option<String>,
}
#[derive(Clone)]
pub struct SourceEvidence { pub entries: Vec<SourceEntry>, pub docs: BTreeMap<String,Vec<u8>> }
fn file_identities(entries: &[SourceEntry]) -> Vec<FileIdentity> {
    entries.iter().filter(|e| !e.directory && !matches!(e.path.as_str(),"vault.json"|"lineups.json"|"groups.json"|"points.json"))
        .map(|e| FileIdentity {relative_path:e.path.clone(),bytes:e.bytes,sha256:e.sha256.clone(),sha1_20:e.sha1_20.clone()}).collect()
}
#[derive(Debug, Deserialize, ts_rs::TS)]
#[serde(rename_all="camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct PreviewInput { pub source_path: String, pub source_writers_stopped: bool }
#[derive(Debug, Serialize, ts_rs::TS)]
#[serde(rename_all="snake_case")]
#[ts(export)]
pub enum PreviewDiagnosticSeverity { Blocking }
#[derive(Debug, Serialize, ts_rs::TS)]
#[serde(rename_all="camelCase")]
#[ts(export)]
pub struct PreviewDiagnostic {
    pub code: String, pub path: String,
    // Optional for older kernel/fixture responses; current native diagnostics
    // always block import and explicitly carry this classification.
    #[serde(skip_serializing_if="Option::is_none")]
    #[ts(optional)]
    pub severity: Option<PreviewDiagnosticSeverity>,
}
impl PreviewDiagnostic {
    pub(crate) fn blocking(code: String, path: String) -> Self {
        Self { code, path, severity: Some(PreviewDiagnosticSeverity::Blocking) }
    }
}
#[derive(Debug, Serialize, ts_rs::TS)]
#[serde(rename_all="camelCase")]
#[ts(export)]
pub struct PreviewResult {
    pub ticket: String, pub mapping_version: u32, pub capability_version: u32,
    pub files: usize, pub directories: usize, #[ts(type = "number")] pub bytes: u64,
    pub maps: usize, pub tags: usize, pub views: usize, pub points: usize, pub lineups: usize, pub groups: usize,
    pub entries: Vec<SourceEntry>, pub diagnostics: Vec<PreviewDiagnostic>,
}
/// Runtime consumer passes a verified inventory; source bytes are never reserialized as archives.
pub(crate) fn preview(input: &PreviewInput, source: SourceEvidence) -> Result<PreviewResult, String> {
    if !input.source_writers_stopped { return Err("请先确认源资料库已停止写入。".into()); }
    let docs = &source.docs;
    let doc = |name: &str| docs.get(name).map(Vec::as_slice).ok_or_else(|| format!("来源缺少必需文件 {name}"));
    let mut p = plan(doc("vault.json")?, doc("lineups.json")?, doc("groups.json")?, doc("points.json")?, &file_identities(&source.entries))
        .map_err(|e| {
            let name = e.split(':').next().filter(|x| ["vault.json","lineups.json","groups.json","points.json"].contains(x)).unwrap_or("来源文件");
            format!("{name} 的 JSON 无效、含重复键或超出读取限制。")
        })?;
    let lookup: BTreeMap<_,_> = source.entries.iter().filter(|e| !e.directory).map(|e| (e.path.as_str(),e)).collect();
    let by_path: BTreeMap<&str, &Field> = p.fields.iter().map(|f| (f.source_path.as_str(), f)).collect();
    for field in p.fields.iter().filter(|f| f.target == "media.hash") {
        let base = field.source_path.strip_suffix(".hash").unwrap_or("");
        let get = |key: &str| by_path.get(format!("{base}.{key}").as_str()).copied();
        fn val(f: Option<&Field>) -> Option<&Value> { match f.map(|f| &f.value) { Some(Presence::Value(v)) => Some(v), _ => None } }
        if let (Some(hash),Some(ext)) = (val(Some(field)).and_then(Value::as_str),val(get("ext")).and_then(Value::as_str)) {
            if let Some(file) = lookup.get(format!("media/{hash}.{ext}").as_str()) {
                let expected = (val(get("w")).and_then(Value::as_u64),val(get("h")).and_then(Value::as_u64));
                match file.dimensions {
                    Some((w,h)) if expected == (Some(w as u64),Some(h as u64)) => (),
                    Some(_) => p.diagnostics.push(d("media_dimensions_mismatch",base,"image dimensions differ")),
                    None => p.diagnostics.push(d("media_decode_failed",base,"referenced image cannot be decoded within limits")),
                }
            }
        }
    }
    let diagnostics: Vec<_> = p.diagnostics.iter().map(|x| PreviewDiagnostic::blocking(x.code.clone(),x.path.clone())).collect();
    let count = |prefix: &str| p.fields.iter().filter(|f| f.source_path.starts_with(prefix) && f.source_path.ends_with("].id")).count();
    let binding = serde_json::to_vec(&(1u32, 1u32, &input.source_path, input.source_writers_stopped, &source.entries, &p.manifest_binding, &p.diagnostics)).map_err(|_| "无法生成预览身份。".to_owned())?;
    Ok(PreviewResult {ticket:sha(&binding),mapping_version:1,capability_version:1,files:source.entries.iter().filter(|e|!e.directory).count(),directories:source.entries.iter().filter(|e|e.directory).count(),bytes:source.entries.iter().map(|e|e.bytes).sum(),maps:count("vault.maps["),tags:count("vault.tags["),views:count("vault.views["),points:count("points["),lineups:count("lineups["),groups:count("groups["),entries:source.entries,diagnostics})
}

#[cfg(test)]
mod nullable_compound_preview_tests {
    use super::*;
    fn review(extra: &str, images: &str) -> PreviewResult {
        let lineup = format!(r#"[{{"id":"l","mapId":"m","title":"L","kind":"smoke","side":"T","status":"new","images":{images},"tags":[],"groupIds":[],"createdAt":1,"updatedAt":2{extra}}}]"#);
        let mut docs = BTreeMap::new();
        docs.insert("vault.json".into(), br#"{"version":5,"maps":[{"id":"m","name":"M","slug":"m","image":null,"width":1,"height":1}],"tags":[],"views":[],"settings":{"theme":"dark"}}"#.to_vec());
        docs.insert("lineups.json".into(), lineup.into_bytes());
        docs.insert("groups.json".into(), b"[]".to_vec());
        docs.insert("points.json".into(), br#"[{"id":"p","mapId":"m","name":"P","image":null,"createdAt":1,"updatedAt":2}]"#.to_vec());
        preview(&PreviewInput { source_path: "synthetic".into(), source_writers_stopped: true }, SourceEvidence { entries: vec![], docs }).unwrap()
    }
    fn has(result: &PreviewResult, code: &str, path: &str) -> bool {
        result.diagnostics.iter().any(|d| d.code == code && d.path == path)
    }
    #[test] fn video_missing_null_and_valid_objects_are_not_reported() {
        for extra in ["", r#","video":null"#, r#","video":{"kind":"local","file":null}"#] {
            let result = review(extra, "{}");
            assert!(!result.diagnostics.iter().any(|d| d.path.starts_with("lineups[0].video")), "{:?}", result.diagnostics);
        }
    }
    #[test] fn video_nonnull_errors_and_unknown_fields_keep_their_paths() {
        let missing = review(r#","video":{}"#, "{}");
        assert!(has(&missing, "invalid_required_field", "lineups[0].video.kind"));
        let scalar = review(r#","video":7"#, "{}");
        assert!(has(&scalar, "invalid_field_type", "lineups[0].video"));
        let unknown = review(r#","video":{"kind":"url","surprise":1}"#, "{}");
        assert!(has(&unknown, "unknown_field", "lineups[0].video.surprise"));
        let diagnostics = serde_json::to_value(&unknown.diagnostics).unwrap();
        assert!(diagnostics.as_array().unwrap().iter().all(|diagnostic| diagnostic["severity"] == "blocking"));
    }
    #[test] fn nullable_optional_spots_and_media_do_not_hide_real_errors() {
        let result = review(r#","aim":null,"stand":null,"land":null"#, r#"{"move":null,"aim":null,"detail":null,"timing":null,"effect":null,"extra":null}"#);
        assert!(result.diagnostics.is_empty(), "{:?}", result.diagnostics);
        let spot_image = review(r#","aim":{"image":null}"#, "{}");
        assert!(spot_image.diagnostics.is_empty(), "{:?}", spot_image.diagnostics);
        let required_images = review("", "null");
        assert!(has(&required_images, "invalid_required_field", "lineups[0].images"));
        let broken_media = review("", r#"{"aim":{}}"#);
        assert!(has(&broken_media, "invalid_required_field", "lineups[0].images.aim.hash"));
        let unknown_spot = review(r#","aim":{"surprise":1}"#, "{}");
        assert!(has(&unknown_spot, "unknown_field", "lineups[0].aim.surprise"));
    }
}
