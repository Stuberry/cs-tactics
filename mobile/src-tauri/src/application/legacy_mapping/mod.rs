//! Candidate v5 mapping primitives, exposed for integration with the source reader.
//! Strict review and evidence verification must succeed before a candidate is used.
pub mod provenance;
pub mod raw_source;
use std::collections::BTreeMap;
use serde_json::{json, Value};
use crate::domain::model::{MediaRef, Snapshot};
use crate::application::preferences::LibraryPreferences;
use crate::application::legacy_review::{self, SourceEvidence, FileIdentity, Diagnostic};

#[derive(Debug)]
pub struct Mapped { pub snapshot: Snapshot, pub preferences: LibraryPreferences, pub provenance: provenance::Provenance }

fn field(v: &Value, key: &str) -> Value { v.get(key).cloned().unwrap_or(Value::Null) }
fn list(v: &Value) -> Vec<Value> { v.as_array().cloned().unwrap_or_default() }
fn axis(v: &Value) -> (Value, Value) {
    let x = v.get("x"); let y = v.get("y");
    if x.and_then(Value::as_f64).is_some() && y.and_then(Value::as_f64).is_some() {
        (json!({"x": x, "y": y}), Value::Null)
    } else if x.is_some() || y.is_some() {
        let mut m = serde_json::Map::new();
        if let Some(x)=x { m.insert("x".into(), x.clone()); }
        if let Some(y)=y { m.insert("y".into(), y.clone()); }
        (Value::Null, Value::Object(m))
    } else { (Value::Null, Value::Null) }
}
fn nullable_object(v: &Value, key: &str) -> Option<Value> { v.get(key).filter(|x| !x.is_null()).cloned() }
fn diag(path:&str, detail:&str) -> Diagnostic { Diagnostic { code:"mapping_error".into(), path:path.into(), detail:detail.into() } }

/// Media map is indexed by the exact legacy path `media/<sha1-20>.<ext>`. The
/// caller supplies identities verified from bytes, not identities guessed from names.
fn media(v: &Value, evidence: &BTreeMap<&str,&legacy_review::SourceEntry>, targets: &BTreeMap<String, MediaRef>) -> Result<Value, String> {
    if v.is_null() { return Ok(Value::Null); }
    let hash=v.get("hash").and_then(Value::as_str).ok_or("media hash")?;
    let ext=v.get("ext").and_then(Value::as_str).ok_or("media extension")?;
    let path=format!("media/{hash}.{ext}");
    let entry=evidence.get(path.as_str()).ok_or("missing source media")?;
    let target=targets.get(&path).ok_or("missing target media identity")?;
    let w=v.get("w").and_then(Value::as_u64).ok_or("media width")?;
    let h=v.get("h").and_then(Value::as_u64).ok_or("media height")?;
    let bytes=v.get("bytes").and_then(Value::as_u64).ok_or("media bytes")?;
    if !matches!(target.ext.as_str(),"png"|"jpg"|"webp") || bytes==0 || bytes>20*1024*1024 || w==0 || h==0 || w>8192 || h>8192 || w.saturating_mul(h)>32_000_000 || entry.sha1_20.as_deref()!=Some(hash) || entry.bytes!=bytes || entry.dimensions!=Some((u32::try_from(w).map_err(|_|"width")?,u32::try_from(h).map_err(|_|"height")?)) || target.hash!=entry.sha256 || target.bytes!=bytes || target.w!=w || target.h!=h || entry.target_ext.as_deref()!=Some(target.ext.as_str()) {
        return Err("source media evidence or target identity mismatch".into());
    }
    serde_json::to_value(target).map_err(|e|e.to_string())
}
fn attachment(v:&Value, purpose:&str, evidence:&BTreeMap<&str,&legacy_review::SourceEntry>, targets:&BTreeMap<String,MediaRef>) -> Result<Value,String> {
    Ok(json!({"media":media(v,evidence,targets)?,"purpose":purpose,"label":null}))
}
fn aim(v:&Value, evidence:&BTreeMap<&str,&legacy_review::SourceEntry>, targets:&BTreeMap<String,MediaRef>) -> Result<Value,String> {
    let (c,partial)=axis(v); let mut m=serde_json::Map::new(); m.insert("coordinate".into(),c);
    if !partial.is_null() { m.insert("incompleteCoordinate".into(),partial); }
    for (src,dst) in [("desc","text"),("note","note"),("effect","effect"),("pid","pid")] { if let Some(x)=v.get(src) { m.insert(dst.into(),x.clone()); } }
    if let Some(x)=v.get("image") { m.insert("image".into(),media(x,evidence,targets)?); }
    Ok(Value::Object(m))
}
fn with_position(mut out:Value, source:&Value) -> Value {
    let (coordinate,partial)=axis(source); out["coordinate"]=coordinate;
    if !partial.is_null() { out["incompleteCoordinate"]=partial; } out
}
fn copy_present(out:&mut Value, from:&Value, pairs:&[(&str,&str)]) {
    for (a,b) in pairs { if let Some(x)=from.get(*a) { out[*b]=x.clone(); } }
}

/// Intermediate candidate, not an import executor. SourceEvidence must come from
/// the capability-based reader and its inventory must be complete and stable.
/// The result has no filesystem side effects and is not an import executor.
/// The reader, not this function, establishes the provenance of its inspected
/// media bytes and completeness of the safely enumerated source inventory.
pub fn map_values(source:&SourceEvidence, targets:&BTreeMap<String,MediaRef>) -> Result<Mapped,Vec<Diagnostic>> {
    fn run(source:&SourceEvidence, targets:&BTreeMap<String,MediaRef>) -> Result<Mapped,Vec<Diagnostic>> {
        use sha2::{Digest,Sha256};
        let names=["vault.json","lineups.json","groups.json","points.json"];
        if source.entries.len()>100_000 || source.docs.len()!=4 {return Err(vec![diag("source","invalid source evidence size")]);}
        use unicode_normalization::UnicodeNormalization;
        let mut seen=std::collections::BTreeSet::new();
        let mut directories=std::collections::BTreeSet::new();
        let mut aliases=std::collections::BTreeSet::new();
        let mut total=0u64;
        for e in &source.entries {
            if e.path.is_empty() || e.path.len()>4096 || e.path.starts_with('/') || e.path.contains('\\') || e.path.split('/').any(|x|x.is_empty()||x=="."||x=="..") || !seen.insert(e.path.as_str()) {return Err(vec![diag(&e.path,"invalid or duplicate source path")]);}
            let alias:String=e.path.nfkc().flat_map(char::to_uppercase).collect::<String>().nfkc().collect();
            if !aliases.insert(alias) {return Err(vec![diag(&e.path,"portable source name collision")]);}
            total=total.checked_add(e.bytes).ok_or_else(||vec![diag(&e.path,"source size overflow")])?;
            if total>20*1024*1024*1024 || e.bytes>1024*1024*1024 {return Err(vec![diag(&e.path,"source size exceeds limit")]);}
            if e.directory {
                directories.insert(e.path.as_str());
                if e.bytes!=0 || !e.sha256.is_empty() || e.sha1_20.is_some() || e.dimensions.is_some() || e.target_ext.is_some() {return Err(vec![diag(&e.path,"invalid directory evidence")]);}
            } else if e.sha256.len()!=64 || !e.sha256.bytes().all(|b|b.is_ascii_digit()||(b'a'..=b'f').contains(&b)) {return Err(vec![diag(&e.path,"invalid source digest")]);}
        }
        for e in &source.entries { if let Some((parent,_))=e.path.rsplit_once('/') {
            if !directories.contains(parent) {return Err(vec![diag(&e.path,"parent directory missing from evidence")]);}
        }}
        let mut docs=Vec::new();
        for name in names {
            let bytes=source.docs.get(name).ok_or_else(||vec![diag(name,"missing document")])?;
            if bytes.len()>32*1024*1024 {return Err(vec![diag(name,"document exceeds size limit")]);}
            let entries:Vec<_>=source.entries.iter().filter(|x|x.path==name && !x.directory).collect();
            if entries.len()!=1 || entries[0].bytes!=bytes.len() as u64 || entries[0].sha256!=format!("{:x}",Sha256::digest(bytes)) { return Err(vec![diag(name,"document identity does not match source evidence")]); }
            docs.push(bytes);
        }
        let mut numeric=Vec::new();
        for (i,path) in ["vault","lineups","groups","points"].into_iter().enumerate() {
            let mut raw_nodes=BTreeMap::new();
            raw_source::index_document(docs[i],path,&mut raw_nodes).map_err(|e|vec![diag(names[i],&e)])?;
            for (path,fragment) in raw_nodes {if raw_source::is_number(fragment) && !raw_source::safe_number(fragment) {numeric.push(diag(&path,"numeric value cannot survive target representation"));}}
        }
        if !numeric.is_empty() {return Err(numeric);}
        let inventory:Vec<_>=source.entries.iter().filter(|e|!e.directory && !names.contains(&e.path.as_str())).map(|e|FileIdentity { relative_path:e.path.clone(),bytes:e.bytes,sha256:e.sha256.clone(),sha1_20:e.sha1_20.clone() }).collect();
        let plan=legacy_review::plan(docs[0],docs[1],docs[2],docs[3],&inventory).map_err(|e| {let (path,detail)=e.split_once(": ").unwrap_or(("source",e.as_str()));vec![diag(path,detail)]})?;
        if !plan.diagnostics.is_empty() {return Err(plan.diagnostics);}
        // The same exact bytes have already passed duplicate-key and resource-budget parsing.
        let parse=|i:usize| serde_json::from_slice::<Value>(docs[i]).map_err(|e|vec![diag(names[i],&e.to_string())]);
        let vault=parse(0)?; let lineups=parse(1)?; let groups=parse(2)?; let points=parse(3)?;
        let media_evidence:BTreeMap<_,_>=source.entries.iter().filter(|e|!e.directory).map(|e|(e.path.as_str(),e)).collect();
        let convert=|| -> Result<Mapped,String> {
            let mut maps=Vec::new();
            for (idx,m) in list(&field(&vault,"maps")).into_iter().enumerate() {
                let mut o=json!({"id":field(&m,"id"),"name":field(&m,"name"),"referenceId":field(&m,"slug"),"background":media(&field(&m,"image"),&media_evidence,targets).map_err(|e|format!("vault.maps[{idx}].image: {e}"))?});
                copy_present(&mut o,&m,&[("width","referenceWidth"),("height","referenceHeight")]); maps.push(o);
            }
            let mut tags=Vec::new();
            for t in list(&field(&vault,"tags")) { let mut o=json!({"id":field(&t,"id"),"name":field(&t,"name"),"dimension":field(&t,"dimension")}); copy_present(&mut o,&t,&[("color","color"),("order","order")]);tags.push(o); }
            let mut locations=Vec::new();
            for (idx,p) in list(&points).into_iter().enumerate() {
                let mut attachments=Vec::new(); if let Some(i)=nullable_object(&p,"image") {attachments.push(attachment(&i,"stand",&media_evidence,targets).map_err(|e|format!("points[{idx}].image: {e}"))?);}
                let mut o=with_position(json!({"id":field(&p,"id"),"mapId":field(&p,"mapId"),"name":field(&p,"name"),"note":field(&p,"note"),"effect":field(&p,"effect"),"attachments":attachments,"createdAt":field(&p,"createdAt"),"updatedAt":field(&p,"updatedAt")}),&p);
                if let Some(x)=p.get("techniques").filter(|x|!x.is_null()) {o["suggestedTechniqueTagIds"]=x.clone();} locations.push(o);
            }
            let mut recipes=Vec::new();
            for (idx,l) in list(&lineups).into_iter().enumerate() {
                let images=field(&l,"images"); let mut attachments=Vec::new();
                for key in ["move","aim","detail","timing"] {if let Some(i)=nullable_object(&images,key) {attachments.push(attachment(&i,key,&media_evidence,targets).map_err(|e|format!("lineups[{idx}].images.{key}: {e}"))?);}}
                for key in ["effect","extra"] {for i in list(&field(&images,key)) {attachments.push(attachment(&i,key,&media_evidence,targets).map_err(|e|format!("lineups[{idx}].images.{key}: {e}"))?);}}
                let a=match nullable_object(&l,"aim") {Some(a)=>aim(&a,&media_evidence,targets).map_err(|e|format!("lineups[{idx}].aim.image: {e}"))?,None=>Value::Null};
                let video=match nullable_object(&l,"video") { Some(v)=>json!({"kind":field(&v,"kind"),"url":field(&v,"url"),"file":field(&v,"file"),"start":field(&v,"start"),"end":field(&v,"end"),"title":field(&v,"title")}), None=>Value::Null };
                let mut o=json!({"id":field(&l,"id"),"mapId":field(&l,"mapId"),"title":field(&l,"title"),"kind":field(&l,"kind"),"side":field(&l,"side"),"standLocationId":field(&l,"standPointId"),"landLocationId":field(&l,"landPointId"),"technique":[],"aim":a,"effect":field(&l,"myEffect"),"text":field(&l,"text"),"notes":field(&l,"notes"),"source":field(&l,"source"),"video":video,"attachments":attachments,"tags":field(&l,"tags"),"status":field(&l,"status"),"createdAt":field(&l,"createdAt"),"updatedAt":field(&l,"updatedAt")});
                if let Some(x)=l.get("myEffects").filter(|x|!x.is_null()) {o["effects"]=x.clone();}
                if let Some(x)=l.get("techniqueDetail").filter(|x|!x.is_null()) {o["techniqueDetail"]=x.clone();} recipes.push(o);
            }
            let mut out_groups=Vec::new();
            for g in list(&groups) {
                let mut members=Vec::new();
                for m in list(&field(&g,"items")) {
                    let target=match (m.get("lineupId").filter(|v|!v.is_null()),m.get("groupId").filter(|v|!v.is_null())) { (Some(id),None)=>json!({"type":"recipe","id":id}),(None,Some(id))=>json!({"type":"group","id":id}),_=>return Err("group member must have exactly one target".into())};
                    members.push(json!({"target":target,"order":field(&m,"order"),"label":field(&m,"label"),"note":field(&m,"note")}));
                }
                out_groups.push(json!({"id":field(&g,"id"),"mapId":field(&g,"mapId"),"kind":field(&g,"kind"),"name":field(&g,"name"),"side":field(&g,"side"),"brief":field(&g,"brief"),"members":members,"tags":field(&g,"tags"),"createdAt":field(&g,"createdAt"),"updatedAt":field(&g,"updatedAt")}));
            }
            let snapshot:Snapshot=serde_json::from_value(json!({"schemaVersion":1,"maps":maps,"tags":tags,"locations":locations,"recipes":recipes,"groups":out_groups})).map_err(|e|e.to_string())?;
            let settings=field(&vault,"settings");
            let preferences:LibraryPreferences=serde_json::from_value(json!({"activeMapId":field(&settings,"activeMapId"),"collapsed":settings.get("collapsed").filter(|x|!x.is_null()).cloned().unwrap_or(json!([])),"mapsCollapsed":false,"savedViews":field(&vault,"views")})).map_err(|e|e.to_string())?;
            crate::domain::rules::validate_snapshot(&snapshot).map_err(|e|format!("target {}: {}",e.code,e.message))?;
            crate::application::preferences::validate(&preferences).map_err(|_|"invalid target preferences".to_string())?;
            let provenance=build_provenance(&plan,source,&vault,&lineups,&groups,&points,&snapshot,&preferences)?;
            Ok(Mapped {snapshot,preferences,provenance})
        };
        convert().map_err(|e| {let (path,detail)=e.split_once(": ").unwrap_or(("target",e.as_str())); vec![diag(path,detail)]})
    }
    run(source,targets)
}

fn build_provenance(plan:&legacy_review::Plan, source:&SourceEvidence, vault:&Value, lineups:&Value, groups:&Value, points:&Value, snapshot:&Snapshot, preferences:&LibraryPreferences)->Result<provenance::Provenance,String> {
    use provenance::{EntityKind as K, SourcePresence as P, SourceScalar as S};
    // Enumerate actual nodes for array order and scalar occurrences. Missing known
    // fields are supplied by the strict schema descriptors. No source values are
    // duplicated here: each path refers to immutable original document bytes.
    fn walk(path:String,v:&Value,out:&mut BTreeMap<String,(P,Option<S>)>)->Result<(),String> {
        if out.len()>=500_000 {return Err("source field record budget exceeded".into());}
        let scalar=match v {Value::String(x)=>Some(S::String(x.clone())),Value::Number(x)=>Some(S::Number(x.clone())),Value::Bool(x)=>Some(S::Bool(*x)),_=>None};
        out.insert(path.clone(),(if v.is_null(){P::Null}else{P::Value},scalar));
        match v {
            Value::Array(a)=>for (i,x) in a.iter().enumerate(){walk(format!("{path}[{i}]"),x,out)?},
            Value::Object(m)=>for (k,x) in m {walk(format!("{path}.{k}"),x,out)?},
            _=>(),
        } Ok(())
    }
    let mut paths=BTreeMap::new();
    for (name,v) in [("vault",vault),("lineups",lineups),("groups",groups),("points",points)] {walk(name.into(),v,&mut paths)?;}
    for f in &plan.fields {if paths.len()>=500_000 && !paths.contains_key(&f.source_path) {return Err("source field record budget exceeded".into());} paths.entry(f.source_path.clone()).or_insert((match &f.value {legacy_review::Presence::Missing=>P::Missing,legacy_review::Presence::Null=>P::Null,_=>P::Value},None));}
    let mut owners=BTreeMap::new();
    for (prefix,values,kind) in [("vault.maps",field(vault,"maps"),K::Map),("vault.tags",field(vault,"tags"),K::Tag),("vault.views",field(vault,"views"),K::View),("lineups",lineups.clone(),K::Recipe),("groups",groups.clone(),K::Group),("points",points.clone(),K::Location)] {
        for (i,v) in list(&values).iter().enumerate() {
            let id=v.get("id").and_then(Value::as_str).ok_or("missing owner ID")?;
            owners.insert(format!("{prefix}[{i}]"),(kind,id.to_string(),i));
        }
    }
    let mut records=Vec::with_capacity(paths.len());
    let projection=provenance::ProjectionIndex::new(snapshot,preferences);
    let mut baseline_cache=BTreeMap::new();
    for (path,(presence,source_scalar)) in paths {
        let source_file=if path=="vault"||path.starts_with("vault."){"vault.json"}else if path=="lineups"||path.starts_with("lineups["){"lineups.json"}else if path=="groups"||path.starts_with("groups["){"groups.json"}else{"points.json"};
        let mut b=None; let mut ordinal=None;
        if let Some((head,tail))=path.split_once(']') {
            if let Some((kind,id,i))=owners.get(&format!("{head}]")) {
                ordinal=Some(*i);
                if let Some(rest)=tail.strip_prefix('.') { b=provenance::binding(*kind,id,rest); }
            }
        }
        if let Some(rest)=path.strip_prefix("vault.settings."){b=provenance::binding(K::LibraryPreferences,"library",rest);}
        let fingerprint=b.as_ref().and_then(|x|baseline_cache.entry(x.clone()).or_insert_with(||projection.baseline(x)).clone());
        records.push(provenance::FieldRecord{source_file:source_file.into(),array_ordinal:ordinal,source_path:path,presence,source_scalar,binding:b,baseline_sha256:fingerprint});
    }
    let mut entries=source.entries.clone(); entries.sort_by(|a,b|a.path.cmp(&b.path));
    let identity=provenance::fingerprint(&serde_json::to_value(entries).map_err(|e|e.to_string())?).map_err(|e|e.to_string())?;
    Ok(provenance::Provenance{version:1,source_manifest_sha256:identity,records})
}

#[cfg(test)]
mod synthetic_tests {
    use super::*;
    use sha2::{Digest,Sha256};
    use provenance::{project,Reconciled,SourcePresence};
    fn fixture()->SourceEvidence {
        let values=[("vault.json",r#"{"version":5,"maps":[{"id":"m","name":"M","slug":"m","width":100,"height":200}],"tags":[{"id":"t","name":"tech","dimension":"technique","order":0,"color":null}],"views":[],"settings":{"theme":"dark","collapsed":[]}}"#),
        ("points.json",r#"[{"id":"p","mapId":"m","name":"P","x":0.25,"y":null,"note":"unchanged","techniques":["t"],"createdAt":1,"updatedAt":2}]"#),
        ("lineups.json",r#"[{"id":"r","mapId":"m","title":"R","kind":"smoke","side":"T","standPointId":"p","landPointId":"p","aim":{"x":0.7,"pid":"old"},"stand":{ "desc": "old", "x": 0.5 },"land":null,"myEffect":"fallback","myEffects":["a","b"],"images":{"effect":[],"extra":[]},"tags":[],"groupIds":["g"],"status":"new","createdAt":3,"updatedAt":4}]"#),
        ("groups.json",r#"[{"id":"g","mapId":"m","kind":"combo","name":"G","side":"T","items":[{"lineupId":"r","order":8,"note":"n"}],"tags":[],"createdAt":5,"updatedAt":6}]"#)];
        let mut entries=Vec::new();let mut docs=BTreeMap::new();
        for (name,text) in values {let bytes=text.as_bytes().to_vec();entries.push(legacy_review::SourceEntry{path:name.into(),directory:false,bytes:bytes.len() as u64,sha256:format!("{:x}",Sha256::digest(&bytes)),sha1_20:None,dimensions:None,target_ext:None});docs.insert(name.into(),bytes);}
        SourceEvidence{entries,docs}
    }
    fn record<'a>(m:&'a Mapped,path:&str)->&'a provenance::FieldRecord {m.provenance.records.iter().find(|r|r.source_path==path).unwrap()}
    #[test] fn mapping_and_source_projection_are_distinct_and_stable() {
        let mut m=map_values(&fixture(),&BTreeMap::new()).unwrap();
        assert_eq!(m.snapshot.locations[0].incomplete_coordinate.as_ref().unwrap().x,Some(Some(0.25)));
        assert_eq!(m.snapshot.locations[0].incomplete_coordinate.as_ref().unwrap().y,Some(None));
        assert_eq!(m.snapshot.recipes[0].stand_location_id,m.snapshot.recipes[0].land_location_id);
        assert_eq!(m.snapshot.recipes[0].effects.as_ref().unwrap(),&vec!["a".to_string(),"b".to_string()]);
        assert_eq!(record(&m,"points[0].y").presence,SourcePresence::Null);
        assert_eq!(record(&m,"points[0].effect").presence,SourcePresence::Missing);
        assert_eq!(record(&m,"points[0].note").source_scalar,Some(provenance::SourceScalar::String("unchanged".into())));
        assert_eq!(project(record(&m,"points[0].name"),&m.snapshot,&m.preferences),Reconciled::MatchesImport);
        m.snapshot.locations[0].name="renamed".into();
        assert_eq!(project(record(&m,"points[0].name"),&m.snapshot,&m.preferences),Reconciled::DiffersFromImport);
        assert_eq!(project(record(&m,"points[0].note"),&m.snapshot,&m.preferences),Reconciled::MatchesImport);
        m.snapshot.locations[0].name="P".into();
        assert_eq!(project(record(&m,"points[0].name"),&m.snapshot,&m.preferences),Reconciled::MatchesImport);
        let mut clone=m.snapshot.locations[0].clone();clone.id="new".into();m.snapshot.locations.insert(0,clone);
        assert_eq!(project(record(&m,"points[0].name"),&m.snapshot,&m.preferences),Reconciled::MatchesImport);
        m.snapshot.locations.retain(|l|l.id!="p");
        assert_eq!(project(record(&m,"points[0].name"),&m.snapshot,&m.preferences),Reconciled::Deleted);
    }
    #[test] fn arrays_preserve_source_order_and_group_members_use_owner_field() {
        let mut m=map_values(&fixture(),&BTreeMap::new()).unwrap();
        assert_eq!(record(&m,"lineups[0].myEffects[1]").array_ordinal,Some(0));
        assert_eq!(project(record(&m,"groups[0].items[0].note"),&m.snapshot,&m.preferences),Reconciled::MatchesImport);
        m.snapshot.groups[0].members[0].note=Some("changed".into());
        assert_eq!(project(record(&m,"groups[0].items[0].note"),&m.snapshot,&m.preferences),Reconciled::DiffersFromImport);
    }
    #[test] fn source_containers_and_direct_membership_project_without_guessing_occurrences() {
        use provenance::{Binding,EntityKind,TargetField};
        let mut m=map_values(&fixture(),&BTreeMap::new()).unwrap();
        let video=record(&m,"lineups[0].video").clone();
        assert_eq!(project(&video,&m.snapshot,&m.preferences),Reconciled::MatchesImport);
        m.snapshot.recipes[0].video=Some(crate::domain::model::VideoRef {kind:"url".into(),url:Some("https://example.test".into()),file:None,start:None,end:None,title:None});
        assert_eq!(project(&video,&m.snapshot,&m.preferences),Reconciled::DiffersFromImport);
        let group_ids=record(&m,"lineups[0].groupIds").clone();
        m.snapshot.groups[0].members.clear();
        assert_eq!(project(&group_ids,&m.snapshot,&m.preferences),Reconciled::DiffersFromImport);
        let mut forged=video;forged.binding=Some(Binding{kind:EntityKind::Map,id:"m".into(),field:TargetField::VideoFile});
        assert_eq!(project(&forged,&m.snapshot,&m.preferences),Reconciled::Unknown);
        let mut duplicate=m.snapshot.maps[0].clone();duplicate.name="duplicate".into();m.snapshot.maps.push(duplicate);
        assert_eq!(project(record(&m,"vault.maps[0].name"),&m.snapshot,&m.preferences),Reconciled::Unknown);
    }
    #[test] fn media_mapping_must_match_the_inspected_evidence() {
        let mut f=fixture();
        let raw=f.docs.get_mut("vault.json").unwrap();
        let mut value:Value=serde_json::from_slice(raw).unwrap();
        value["maps"][0]["image"]=json!({"hash":"aaaaaaaaaaaaaaaaaaaa","ext":"png","w":2,"h":3,"bytes":4});
        *raw=serde_json::to_vec(&value).unwrap();
        let doc=f.entries.iter_mut().find(|e|e.path=="vault.json").unwrap();doc.bytes=raw.len() as u64;doc.sha256=format!("{:x}",Sha256::digest(raw.as_slice()));
        f.entries.push(legacy_review::SourceEntry{path:"media".into(),directory:true,bytes:0,sha256:String::new(),sha1_20:None,dimensions:None,target_ext:None});
        f.entries.push(legacy_review::SourceEntry{path:"media/aaaaaaaaaaaaaaaaaaaa.png".into(),directory:false,bytes:4,sha256:"b".repeat(64),sha1_20:Some("a".repeat(20)),dimensions:Some((2,3)),target_ext:Some("png".into())});
        let mut targets=BTreeMap::new();targets.insert("media/aaaaaaaaaaaaaaaaaaaa.png".into(),MediaRef{hash:"b".repeat(64),ext:"png".into(),w:2,h:3,bytes:4});
        let mapped=map_values(&f,&targets).unwrap();
        assert_eq!(mapped.snapshot.maps[0].background.as_ref().unwrap().hash,"b".repeat(64));
        targets.get_mut("media/aaaaaaaaaaaaaaaaaaaa.png").unwrap().w=4;
        assert!(map_values(&f,&targets).unwrap_err().iter().any(|d|d.path=="vault.maps[0].image"));
    }
    #[test] fn original_fragments_missing_null_empty_and_compound_are_readable() {
        use raw_source::{SourceIndex,SourceValue};
        let f=fixture();let m=map_values(&f,&BTreeMap::new()).unwrap();
        let index=SourceIndex::new(&m.provenance,&f).unwrap();
        assert_eq!(index.read_source(record(&m,"lineups[0].stand")).unwrap(),SourceValue::Value(r#"{ "desc": "old", "x": 0.5 }"#));
        assert_eq!(index.read_source(record(&m,"lineups[0].land")).unwrap(),SourceValue::Null);
        assert_eq!(index.read_source(record(&m,"lineups[0].images.effect")).unwrap(),SourceValue::Value("[]"));
        assert_eq!(index.read_source(record(&m,"points[0].effect")).unwrap(),SourceValue::Missing);
        let mut forged=record(&m,"points[0].effect").clone();forged.source_path="points[0].notAField".into();
        assert!(index.read_source(&forged).is_err());
        forged.source_file="../../secret".into();assert!(index.read_source(&forged).is_err());
        let mut wrong=fixture();wrong.docs.get_mut("points.json").unwrap().push(b' ');
        assert!(SourceIndex::new(&m.provenance,&wrong).is_err());
        let mut forged_provenance=m.provenance.clone();forged_provenance.records.push(forged);
        assert!(SourceIndex::new(&forged_provenance,&f).is_err());
    }
    #[test] fn mapper_rejects_numeric_rounding_by_original_path() {
        for value in ["9007199254740992","9007199254740993.0","9007199254740993e0","9007199254740991.1","1e-324"] {
            let mut f=fixture();let bytes=f.docs.get_mut("points.json").unwrap();
            *bytes=String::from_utf8(bytes.clone()).unwrap().replace("\"createdAt\":1",&format!("\"createdAt\":{value}")).into_bytes();
            let e=f.entries.iter_mut().find(|e|e.path=="points.json").unwrap();e.bytes=bytes.len() as u64;e.sha256=format!("{:x}",Sha256::digest(bytes.as_slice()));
            assert!(map_values(&f,&BTreeMap::new()).unwrap_err().iter().any(|d|d.path=="points[0].createdAt"),"{value}");
        }
        for value in ["0.1","1e-1","1.0","1e0","9007199254740991","9007199254740991.0","9007199254740991e0"] {
            let mut f=fixture();let bytes=f.docs.get_mut("points.json").unwrap();
            *bytes=String::from_utf8(bytes.clone()).unwrap().replace("\"createdAt\":1",&format!("\"createdAt\":{value}")).into_bytes();
            let e=f.entries.iter_mut().find(|e|e.path=="points.json").unwrap();e.bytes=bytes.len() as u64;e.sha256=format!("{:x}",Sha256::digest(bytes.as_slice()));
            let mapped=map_values(&f,&BTreeMap::new()).unwrap();
            assert_eq!(mapped.snapshot.locations[0].created_at,value.parse::<f64>().unwrap(),"{value}");
        }
    }
    #[test] fn invalid_json_unknown_and_evidence_mismatch_fail_closed() {
        let mut unknown=fixture();
        let doc=unknown.docs.get_mut("vault.json").unwrap();
        let mut value:Value=serde_json::from_slice(doc).unwrap();value["surprise"]=json!(1);*doc=serde_json::to_vec(&value).unwrap();
        let entry=unknown.entries.iter_mut().find(|e|e.path=="vault.json").unwrap();entry.bytes=doc.len() as u64;entry.sha256=format!("{:x}",Sha256::digest(doc.as_slice()));
        assert!(map_values(&unknown,&BTreeMap::new()).unwrap_err().iter().any(|d|d.code=="unknown_field" && d.path=="vault.surprise"));
        let mut f=fixture();f.docs.get_mut("vault.json").unwrap().extend_from_slice(b" ");
        assert!(map_values(&f,&BTreeMap::new()).unwrap_err().iter().any(|d|d.path=="vault.json"));
        let mut f=fixture();let bytes=f.docs.get_mut("vault.json").unwrap();*bytes=br#"{"version":5,"version":5}"#.to_vec();let entry=f.entries.iter_mut().find(|e|e.path=="vault.json").unwrap();entry.bytes=bytes.len() as u64;entry.sha256=format!("{:x}",Sha256::digest(bytes));
        assert!(map_values(&f,&BTreeMap::new()).is_err());
    }
}
