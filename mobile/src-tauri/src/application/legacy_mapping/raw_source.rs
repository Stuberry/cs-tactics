//! Bounded raw-fragment indexing. Parses JSON structure with serde_json RawValue;
//! original bytes, including whitespace and numeric spelling, remain untouched.
use std::collections::BTreeMap;
use serde_json::value::RawValue;
use sha2::{Digest,Sha256};
use super::provenance::{FieldRecord, Provenance, SourcePresence, fingerprint};
use crate::application::legacy_review::{self, SourceEvidence, FileIdentity};

const MAX_FIELDS:usize=500_000;

pub(crate) fn index_document<'a>(bytes:&'a [u8],root:&str,out:&mut BTreeMap<String,&'a str>)->Result<(),String> {
    fn walk<'a>(raw:&'a RawValue,path:String,depth:usize,out:&mut BTreeMap<String,&'a str>)->Result<(),String> {
        if depth>64 || out.len()>=MAX_FIELDS {return Err("raw field budget exceeded".into());}
        let text=raw.get();out.insert(path.clone(),text);
        match text.as_bytes().first() {
            Some(b'{')=>{let m:BTreeMap<String,&'a RawValue>=serde_json::from_str(text).map_err(|e|format!("{path}: {e}"))?;for (key,value) in m {walk(value,format!("{path}.{key}"),depth+1,out)?;}},
            Some(b'[')=>{let a:Vec<&'a RawValue>=serde_json::from_str(text).map_err(|e|format!("{path}: {e}"))?;for (i,value) in a.into_iter().enumerate(){walk(value,format!("{path}[{i}]"),depth+1,out)?;}},
            _=>(),
        } Ok(())
    }
    let raw:&RawValue=serde_json::from_slice(bytes).map_err(|e|e.to_string())?;
    walk(raw,root.into(),0,out)
}
pub(crate) fn is_number(raw:&str)->bool {matches!(raw.as_bytes().first(),Some(b'-'|b'0'..=b'9'))}

/// Normalize JSON decimal notation to sign, significant digits, and a base-10
/// exponent. Bounded saturating exponent handling avoids huge allocations.
fn decimal(raw:&str)->Option<(bool,String,i64)> {
    let (negative,s)=if let Some(s)=raw.strip_prefix('-'){(true,s)}else{(false,raw)};
    let (mantissa,exponent)=if let Some((a,b))=s.split_once(|c|c=='e'||c=='E') {(a,b)}else{(s,"0")};
    let eneg=exponent.starts_with('-');let digits=exponent.trim_start_matches(|c|c=='-'||c=='+');
    if digits.is_empty() || !digits.bytes().all(|b|b.is_ascii_digit()) {return None;}
    let mut exp=0i64;for b in digits.bytes(){exp=exp.saturating_mul(10).saturating_add((b-b'0') as i64).min(1_000_000_000);}
    if eneg {exp=-exp;}
    let (whole,fraction)=mantissa.split_once('.').unwrap_or((mantissa,""));
    if whole.is_empty() || !whole.bytes().all(|b|b.is_ascii_digit()) || !fraction.bytes().all(|b|b.is_ascii_digit()) {return None;}
    let mut significant=format!("{whole}{fraction}");
    let leading=significant.bytes().take_while(|b|*b==b'0').count();significant.drain(..leading);
    if significant.is_empty(){return Some((false,"0".into(),0));}
    exp=exp.saturating_sub(fraction.len() as i64);
    let trailing=significant.bytes().rev().take_while(|b|*b==b'0').count();
    significant.truncate(significant.len()-trailing);exp=exp.saturating_add(trailing as i64);
    Some((negative,significant,exp))
}
pub(crate) fn safe_number(raw:&str)->bool {
    let Some(original)=decimal(raw) else{return false;};
    // Use the same serde_json conversion as the typed target; checking a
    // different decimal-to-float implementation can miss a rounding difference.
    let Ok(serde_json::Value::Number(number))=serde_json::from_str::<serde_json::Value>(raw) else{return false;};
    let Some(value)=number.as_f64() else{return false;};
    if !value.is_finite() || (value.fract()==0.0 && value.abs()>9_007_199_254_740_991.0) {return false;}
    decimal(&value.to_string()).as_ref()==Some(&original)
}

/// Raw fragments are borrowed from the supplied, verified document bytes.
/// A Value fragment is exact JSON, including its original member order and
/// interior whitespace. None of the document or path fields names a filesystem file.
#[derive(Debug,PartialEq,Eq)]
pub enum SourceValue<'a> { Missing, Null, Value(&'a str) }
pub struct SourceIndex<'a> {
    fragments:BTreeMap<(String,String),&'a str>,
    records:BTreeMap<(String,String),&'a FieldRecord>,
}
impl<'a> SourceIndex<'a> {
    pub fn new(provenance:&'a Provenance,source:&'a SourceEvidence)->Result<Self,String> {
        let names=[("vault.json","vault"),("lineups.json","lineups"),("groups.json","groups"),("points.json","points")];
        if provenance.version!=1 || source.docs.len()!=4 || source.entries.len()>100_000 || provenance.records.len()>MAX_FIELDS {return Err("invalid source record budget or version".into());}
        let mut entries=source.entries.clone();entries.sort_by(|a,b|a.path.cmp(&b.path));
        if entries.windows(2).any(|w|w[0].path==w[1].path) {return Err("duplicate evidence path".into());}
        let identity=fingerprint(&serde_json::to_value(&entries).map_err(|e|e.to_string())?).map_err(|e|e.to_string())?;
        if identity!=provenance.source_manifest_sha256{return Err("source manifest mismatch".into());}
        for (file,_) in names {
            let bytes=source.docs.get(file).ok_or_else(||format!("missing {file}"))?;
            let entry=entries.iter().find(|e|e.path==file && !e.directory).ok_or_else(||format!("missing evidence for {file}"))?;
            if entry.bytes!=bytes.len() as u64 || entry.sha256!=format!("{:x}",Sha256::digest(bytes)) {return Err(format!("document mismatch: {file}"));}
        }
        // Reuse the bounded duplicate-key parser before indexing: RawValue object
        // maps alone would otherwise collapse duplicates.
        let inventory:Vec<_>=entries.iter().filter(|e|!e.directory && !names.iter().any(|(n,_)|*n==e.path.as_str())).map(|e|FileIdentity{relative_path:e.path.clone(),bytes:e.bytes,sha256:e.sha256.clone(),sha1_20:e.sha1_20.clone()}).collect();
        let get=|n:&str|source.docs.get(n).map(Vec::as_slice).ok_or_else(||format!("missing {n}"));
        let plan=legacy_review::plan(get("vault.json")?,get("lineups.json")?,get("groups.json")?,get("points.json")?,&inventory)?;
        if !plan.diagnostics.is_empty(){return Err("source failed strict review".into());}
        let mut fragments=BTreeMap::new();
        for (file,root) in names {let mut local=BTreeMap::new();index_document(get(file)?,root,&mut local)?;for (path,raw) in local {fragments.insert((file.to_owned(),path),raw);}}
        let mut missing=std::collections::BTreeSet::new();
        for field in &plan.fields {if matches!(&field.value,legacy_review::Presence::Missing) {
            let file=if field.source_path.starts_with("vault."){"vault.json"} else if field.source_path.starts_with("lineups["){"lineups.json"} else if field.source_path.starts_with("groups["){"groups.json"} else if field.source_path.starts_with("points["){"points.json"} else {return Err("unknown strict source path".into());};
            missing.insert((file.to_owned(),field.source_path.clone()));
        }}
        let mut records=BTreeMap::new();
        for record in &provenance.records {
            if !names.iter().any(|(n,_)|*n==record.source_file.as_str()){return Err("unknown source document".into());}
            let key=(record.source_file.clone(),record.source_path.clone());
            let raw=fragments.get(&key).copied();
            let valid=match (&record.presence,raw) {
                (SourcePresence::Missing,None)=>missing.contains(&key),
                (SourcePresence::Null,Some("null"))=>true,
                (SourcePresence::Value,Some(v)) if v!="null"=>true,
                _=>false,
            };
            if !valid {return Err("unknown path or inconsistent source presence".into());}
            if records.insert(key,record).is_some(){return Err("duplicate source record".into());}
        }
        Ok(Self{fragments,records})
    }
    pub fn read_source(&self,record:&FieldRecord)->Result<SourceValue<'a>,String> {
        let key=(record.source_file.clone(),record.source_path.clone());
        if self.records.get(&key).copied()!=Some(record) {return Err("record is not in the verified provenance".into());}
        let value=self.fragments.get(&key).copied();
        match (&record.presence,value) {
            (SourcePresence::Missing,None)=>Ok(SourceValue::Missing),
            (SourcePresence::Null,Some("null"))=>Ok(SourceValue::Null),
            (SourcePresence::Value,Some(v)) if v!="null"=>Ok(SourceValue::Value(v)),
            _=>Err("record presence disagrees with original document".into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn equivalent_decimal_spellings_and_precision_boundaries() {
        for n in ["1","1.0","1e0","0.1","1e-1","1.00e-1","9007199254740991","9007199254740991.0","0","-0.0","1e-323"] {assert!(safe_number(n),"{n}");}
        for n in ["9007199254740992","9007199254740993.0","9007199254740993e0","9007199254740991.1","1e-324","1e99999","0.10000000000000001"] {assert!(!safe_number(n),"{n}");}
    }
}
