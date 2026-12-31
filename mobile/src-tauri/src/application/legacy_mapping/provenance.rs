//! Source records are immutable; current business values are the only authority.
use serde::{Deserialize, Serialize};
use serde_json::{json,Value};
use sha2::{Digest,Sha256};
use crate::domain::model::Snapshot;
use crate::application::preferences::LibraryPreferences;

#[derive(Clone,Copy,Debug,Serialize,Deserialize,PartialEq,Eq,PartialOrd,Ord)]
#[serde(rename_all="snake_case")]
pub enum EntityKind { Map, Tag, Location, Recipe, Group, View, LibraryPreferences }
#[derive(Clone,Copy,Debug,Serialize,Deserialize,PartialEq,Eq,PartialOrd,Ord)]
#[serde(rename_all="snake_case")]
pub enum TargetField {
    Id, Name, ReferenceId, Background, ReferenceWidth, ReferenceHeight, Dimension, Color, Order,
    MapId, CoordinateX, CoordinateY, Note, Effect, Attachments, SuggestedTechniques, CreatedAt, UpdatedAt,
    Title, Kind, Side, AimWhole, VideoWhole, FilterWhole, DirectGroups, StandLocationId, LandLocationId, TechniqueDetail, Effects, AimText,
    AimX, AimY, AimNote, AimEffect, AimImage, AimPid, Text, Notes, Source, VideoKind,
    VideoUrl, VideoFile, VideoStart, VideoEnd, VideoTitle, Tags, Status, Brief, Members,
    FilterMapId, FilterKinds, FilterSides, FilterTagIds, FilterGroupId, FilterStatuses, FilterQ,
    ActiveMapId, Collapsed,
}
#[derive(Clone,Debug,Serialize,Deserialize,PartialEq,Eq,PartialOrd,Ord)]
pub struct Binding { pub kind:EntityKind, pub id:String, pub field:TargetField }
#[derive(Clone,Debug,Serialize,Deserialize,PartialEq,Eq)]
#[serde(rename_all="snake_case")]
pub enum SourcePresence { Missing, Null, Value }
#[derive(Clone,Debug,Serialize,Deserialize,PartialEq,Eq)]
#[serde(tag="type",content="value",rename_all="snake_case")]
pub enum SourceScalar { String(String), Number(serde_json::Number), Bool(bool) }
#[derive(Clone,Debug,Serialize,Deserialize,PartialEq,Eq)]
pub struct FieldRecord {
    pub source_file:String, pub array_ordinal:Option<usize>, pub source_path:String,
    pub presence:SourcePresence, pub source_scalar:Option<SourceScalar>, pub binding:Option<Binding>, pub baseline_sha256:Option<String>,
}
#[derive(Clone,Debug,Serialize,Deserialize,PartialEq,Eq)]
pub struct Provenance { pub version:u32, pub source_manifest_sha256:String, pub records:Vec<FieldRecord> }
#[derive(Clone,Debug,PartialEq,Eq)]
pub enum Reconciled { MatchesImport, DiffersFromImport, Deleted, Unknown, SourceOnly }

pub fn fingerprint(value:&Value)->Result<String,serde_json::Error> {
    fn canonical(v:&Value)->Value { match v { Value::Array(a)=>Value::Array(a.iter().map(canonical).collect()), Value::Object(m)=>{let sorted:std::collections::BTreeMap<_,_>=m.iter().map(|(k,v)|(k.clone(),canonical(v))).collect(); Value::Object(sorted.into_iter().collect())}, _=>v.clone() } }
    Ok(format!("{:x}",Sha256::digest(serde_json::to_vec(&canonical(value))?)))
}

/// Explicitly selected fields only. Entity lookup is by domain and stable ID;
/// members and attachments are intentionally compared as whole owner fields.
pub struct ProjectionIndex { objects:std::collections::BTreeMap<(EntityKind,String),Value>, unavailable:std::collections::BTreeSet<(EntityKind,String)>, direct_groups:std::collections::BTreeMap<String,std::collections::BTreeSet<String>> }
impl ProjectionIndex {
    pub fn new(s:&Snapshot,p:&LibraryPreferences)->Self {
        let mut objects=std::collections::BTreeMap::new();
        let mut unavailable=std::collections::BTreeSet::new();
        macro_rules! add {($kind:expr,$items:expr)=>{for item in $items {let key=($kind,item.id.clone()); if unavailable.contains(&key) || objects.contains_key(&key) {objects.remove(&key);unavailable.insert(key);} else if let Ok(v)=serde_json::to_value(item) {objects.insert(key,v);} else {unavailable.insert(key);}}};}
        add!(EntityKind::Map,&s.maps); add!(EntityKind::Tag,&s.tags); add!(EntityKind::Location,&s.locations); add!(EntityKind::Recipe,&s.recipes); add!(EntityKind::Group,&s.groups); add!(EntityKind::View,&p.saved_views);
        if let Ok(v)=serde_json::to_value(p) {objects.insert((EntityKind::LibraryPreferences,"library".into()),v);}
        let mut direct_groups:std::collections::BTreeMap<String,std::collections::BTreeSet<String>>=std::collections::BTreeMap::new();
        for g in &s.groups {for m in &g.members {if let crate::domain::model::GroupTarget::Recipe{id}=&m.target {direct_groups.entry(id.clone()).or_default().insert(g.id.clone());}}}
        Self{objects,unavailable,direct_groups}
    }
    pub fn baseline(&self,b:&Binding)->Option<String> {self.extract(b).and_then(|v|fingerprint(&v).ok())}
    fn extract(&self,b:&Binding)->Option<Value> {
    use TargetField::*;
    if !supported(b) {return None;}
    let object=self.objects.get(&(b.kind,b.id.clone()))?;
    if b.field==DirectGroups {return Some(json!(self.direct_groups.get(&b.id).cloned().unwrap_or_default()));}
    let key=match b.field {
        Id=>"id",Name=>"name",ReferenceId=>"referenceId",Background=>"background",ReferenceWidth=>"referenceWidth",ReferenceHeight=>"referenceHeight",Dimension=>"dimension",Color=>"color",Order=>"order",MapId=>"mapId",Note=>"note",Effect=>"effect",Attachments=>"attachments",SuggestedTechniques=>"suggestedTechniqueTagIds",CreatedAt=>"createdAt",UpdatedAt=>"updatedAt",Title=>"title",Kind=>"kind",Side=>"side",AimWhole=>"aim",VideoWhole=>"video",FilterWhole=>"filter",DirectGroups=>unreachable!(),StandLocationId=>"standLocationId",LandLocationId=>"landLocationId",TechniqueDetail=>"techniqueDetail",Effects=>"effects",Text=>"text",Notes=>"notes",Source=>"source",Tags=>"tags",Status=>"status",Brief=>"brief",Members=>"members",ActiveMapId=>"activeMapId",Collapsed=>"collapsed",
        CoordinateX|CoordinateY=>{let k=if b.field==CoordinateX {"x"} else {"y"}; return Some(json!(object.get("coordinate").and_then(|x|x.get(k)).or_else(||object.get("incompleteCoordinate").and_then(|x|x.get(k)))));},
        AimX|AimY=>{let k=if b.field==AimX {"x"} else {"y"}; let a=object.get("aim"); return Some(json!(a.and_then(|x|x.get("coordinate")).and_then(|x|x.get(k)).or_else(||a.and_then(|x|x.get("incompleteCoordinate")).and_then(|x|x.get(k)))));},
        AimText|AimNote|AimEffect|AimImage|AimPid=>{let k=match b.field {AimText=>"text",AimNote=>"note",AimEffect=>"effect",AimImage=>"image",_=>"pid"}; return Some(json!(object.get("aim").and_then(|x|x.get(k))));},
        VideoKind|VideoUrl|VideoFile|VideoStart|VideoEnd|VideoTitle=>{let k=match b.field {VideoKind=>"kind",VideoUrl=>"url",VideoFile=>"file",VideoStart=>"start",VideoEnd=>"end",_=>"title"}; return Some(json!(object.get("video").and_then(|x|x.get(k))));},
        FilterMapId|FilterKinds|FilterSides|FilterTagIds|FilterGroupId|FilterStatuses|FilterQ=>{let k=match b.field {FilterMapId=>"mapId",FilterKinds=>"kinds",FilterSides=>"sides",FilterTagIds=>"tagIds",FilterGroupId=>"groupId",FilterStatuses=>"statuses",_=>"q"};return Some(json!(object.get("filter").and_then(|x|x.get(k))));},
    };
    Some(json!(object.get(key)))
}
    pub fn project(&self,record:&FieldRecord)->Reconciled {
        let Some(b)=&record.binding else{return Reconciled::SourceOnly};
        if !supported(b) || self.unavailable.contains(&(b.kind,b.id.clone())) {return Reconciled::Unknown;}
        if !self.objects.contains_key(&(b.kind,b.id.clone())) {return Reconciled::Deleted;}
        let Some(actual)=self.baseline(b) else{return Reconciled::Unknown};
        match &record.baseline_sha256 {Some(base) if *base==actual=>Reconciled::MatchesImport,Some(_)=>Reconciled::DiffersFromImport,None=>Reconciled::Unknown}
    }
}
pub fn project(record:&FieldRecord,s:&Snapshot,p:&LibraryPreferences)->Reconciled {ProjectionIndex::new(s,p).project(record)}
pub fn project_all(records:&[FieldRecord],s:&Snapshot,p:&LibraryPreferences)->Vec<Reconciled> {
    let index=ProjectionIndex::new(s,p);
    let mut cache=std::collections::BTreeMap::new();
    records.iter().map(|r| {
        let Some(b)=&r.binding else{return Reconciled::SourceOnly;};
        // A record may have a different baseline, so cache only the current digest.
        if !supported(b) || index.unavailable.contains(&(b.kind,b.id.clone())) {return Reconciled::Unknown;}
        if !index.objects.contains_key(&(b.kind,b.id.clone())) {return Reconciled::Deleted;}
        let actual=cache.entry(b.clone()).or_insert_with(||index.baseline(b));
        match (&r.baseline_sha256,actual.as_ref()) {(Some(a),Some(b)) if a==b=>Reconciled::MatchesImport,(Some(_),Some(_))=>Reconciled::DiffersFromImport,_=>Reconciled::Unknown}
    }).collect()
}

fn supported(b:&Binding)->bool {
    use EntityKind as K; use TargetField as F;
    match b.kind {
        K::Map=>matches!(b.field,F::Id|F::Name|F::ReferenceId|F::Background|F::ReferenceWidth|F::ReferenceHeight),
        K::Tag=>matches!(b.field,F::Id|F::Name|F::Dimension|F::Color|F::Order),
        K::Location=>matches!(b.field,F::Id|F::MapId|F::Name|F::CoordinateX|F::CoordinateY|F::Note|F::Effect|F::Attachments|F::SuggestedTechniques|F::CreatedAt|F::UpdatedAt),
        K::Recipe=>matches!(b.field,F::Id|F::MapId|F::Title|F::Kind|F::Side|F::StandLocationId|F::LandLocationId|F::TechniqueDetail|F::Effect|F::Effects|F::AimWhole|F::AimText|F::AimX|F::AimY|F::AimNote|F::AimEffect|F::AimImage|F::AimPid|F::Text|F::Notes|F::Source|F::VideoWhole|F::VideoKind|F::VideoUrl|F::VideoFile|F::VideoStart|F::VideoEnd|F::VideoTitle|F::Attachments|F::Tags|F::DirectGroups|F::Status|F::CreatedAt|F::UpdatedAt),
        K::Group=>matches!(b.field,F::Id|F::MapId|F::Kind|F::Name|F::Side|F::Brief|F::Members|F::Tags|F::CreatedAt|F::UpdatedAt),
        K::View=>matches!(b.field,F::Id|F::Name|F::FilterWhole|F::FilterMapId|F::FilterKinds|F::FilterSides|F::FilterTagIds|F::FilterGroupId|F::FilterStatuses|F::FilterQ),
        K::LibraryPreferences=>b.id=="library" && matches!(b.field,F::ActiveMapId|F::Collapsed),
    }
}

/// Select fields by explicitly known v5 owner schemas. Nested member and image
/// paths bind the whole ordered field, never a guessed current array index.
pub fn binding(kind:EntityKind,id:&str,path:&str)->Option<Binding> {
    use EntityKind as K; use TargetField as F;
    let head=path.split(|c|c=='.'||c=='[').next().unwrap_or("");
    let f=match kind {
        K::Map=>match head {"id"=>F::Id,"name"=>F::Name,"slug"=>F::ReferenceId,"image"=>F::Background,"width"=>F::ReferenceWidth,"height"=>F::ReferenceHeight,_=>return None},
        K::Tag=>match head {"id"=>F::Id,"name"=>F::Name,"dimension"=>F::Dimension,"color"=>F::Color,"order"=>F::Order,_=>return None},
        K::Location=>match head {"id"=>F::Id,"mapId"=>F::MapId,"name"=>F::Name,"x"=>F::CoordinateX,"y"=>F::CoordinateY,"note"=>F::Note,"effect"=>F::Effect,"image"=>F::Attachments,"techniques"=>F::SuggestedTechniques,"createdAt"=>F::CreatedAt,"updatedAt"=>F::UpdatedAt,_=>return None},
        K::Recipe=>match head {"id"=>F::Id,"mapId"=>F::MapId,"title"=>F::Title,"kind"=>F::Kind,"side"=>F::Side,"standPointId"=>F::StandLocationId,"landPointId"=>F::LandLocationId,"myEffect"=>F::Effect,"myEffects"=>F::Effects,"techniqueDetail"=>F::TechniqueDetail,"text"=>F::Text,"notes"=>F::Notes,"source"=>F::Source,"images"=>F::Attachments,"groupIds"=>F::DirectGroups,"tags"=>F::Tags,"status"=>F::Status,"createdAt"=>F::CreatedAt,"updatedAt"=>F::UpdatedAt,
            "aim" if path=="aim"=>F::AimWhole,
            "aim"=>match path.strip_prefix("aim.")?.split(|c|c=='.'||c=='[').next()? {"x"=>F::AimX,"y"=>F::AimY,"desc"=>F::AimText,"note"=>F::AimNote,"effect"=>F::AimEffect,"image"=>F::AimImage,"pid"=>F::AimPid,_=>return None},
            "video" if path=="video"=>F::VideoWhole,
            "video"=>match path.strip_prefix("video.")? {"kind"=>F::VideoKind,"url"=>F::VideoUrl,"file"=>F::VideoFile,"start"=>F::VideoStart,"end"=>F::VideoEnd,"title"=>F::VideoTitle,_=>return None},_=>return None},
        K::Group=>match head {"id"=>F::Id,"mapId"=>F::MapId,"kind"=>F::Kind,"name"=>F::Name,"side"=>F::Side,"brief"=>F::Brief,"items"=>F::Members,"tags"=>F::Tags,"createdAt"=>F::CreatedAt,"updatedAt"=>F::UpdatedAt,_=>return None},
        K::View=>match head {"id"=>F::Id,"name"=>F::Name,"filter" if path=="filter"=>F::FilterWhole,"filter"=>match path.strip_prefix("filter.")?.split(|c|c=='['||c=='.').next()? {"mapId"=>F::FilterMapId,"kinds"=>F::FilterKinds,"sides"=>F::FilterSides,"tagIds"=>F::FilterTagIds,"groupId"=>F::FilterGroupId,"statuses"=>F::FilterStatuses,"q"=>F::FilterQ,_=>return None},_=>return None},
        K::LibraryPreferences=>match head {"activeMapId"=>F::ActiveMapId,"collapsed"=>F::Collapsed,_=>return None},
    };
    Some(Binding{kind,id:id.into(),field:f})
}
