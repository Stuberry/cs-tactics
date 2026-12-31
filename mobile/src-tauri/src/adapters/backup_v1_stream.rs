//! Reader for the released v1 JSON backup. Individual values are bounded before
//! serde allocates; media is processed one entry at a time.
use crate::{adapters::media, application::AppError, domain::{media_refs::collect_media_refs, model::{MediaRef, Snapshot}, rules::validate_snapshot}};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Deserialize;
use std::{collections::BTreeMap, io::BufRead};
const MAX_HEADER: usize = 64 * 1024 * 1024;
const MAX_RECORD: usize = 30 * 1024 * 1024;
const MAX_ARCHIVE: u64 = 64 * 1024 * 1024 * 1024;
const MAX_ITEMS: usize = 100_000;
const MAX_REVISION: u64 = 9_007_199_254_740_991;
fn err(e: impl std::fmt::Display) -> AppError { AppError::new("BACKUP", &e.to_string()) }
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Entry { media: MediaRef, data: String }
struct Parser<R> { reader: R, consumed: u64 }
impl<R: BufRead> Parser<R> {
    fn peek(&mut self) -> Result<Option<u8>, AppError> { Ok(self.reader.fill_buf().map_err(err)?.first().copied()) }
    fn take(&mut self) -> Result<u8, AppError> {
        let byte = self.peek()?.ok_or_else(|| err("Truncated backup"))?;
        self.reader.consume(1);
        self.consumed = self.consumed.checked_add(1).ok_or_else(|| err("Backup size overflow"))?;
        if self.consumed > MAX_ARCHIVE { return Err(err("Backup exceeds size limit")); }
        Ok(byte)
    }
    fn ws(&mut self) -> Result<(), AppError> {
        while matches!(self.peek()?, Some(b' ' | b'\t' | b'\r' | b'\n')) { self.take()?; }
        Ok(())
    }
    fn expect(&mut self, expected: u8) -> Result<(), AppError> {
        self.ws()?;
        if self.take()? != expected { return Err(err("Invalid backup structure")); }
        Ok(())
    }
    /// Collect a single complete JSON value, never reading beyond `max`.
    fn value(&mut self, max: usize) -> Result<Vec<u8>, AppError> {
        self.ws()?;
        let first = self.take()?;
        let mut out = vec![first];
        let mut depth = if first == b'{' || first == b'[' { 1usize } else { 0 };
        let mut string = first == b'"';
        let mut escaped = false;
        let container = depth > 0;
        let is_string = string;
        loop {
            if !container && !is_string {
                if matches!(self.peek()?, None | Some(b',' | b']' | b'}' | b' ' | b'\t' | b'\r' | b'\n')) { break; }
            }
            let byte = self.take()?;
            if out.len() >= max { return Err(err("Backup value exceeds limit")); }
            out.push(byte);
            if string {
                if escaped { escaped = false; }
                else if byte == b'\\' { escaped = true; }
                else if byte == b'"' { string = false; if is_string && !container { break; } }
            } else if byte == b'"' { string = true; }
            else if byte == b'{' || byte == b'[' { depth += 1; }
            else if byte == b'}' || byte == b']' {
                if depth == 0 { return Err(err("Invalid backup structure")); }
                depth -= 1;
                if depth == 0 && container { break; }
            }
        }
        Ok(out)
    }
}
#[cfg(test)]
pub(crate) fn restore<R: BufRead>(reader: R, publish: impl FnMut(&MediaRef, &[u8]) -> Result<(), AppError>) -> Result<(Snapshot, u64), AppError> {
    restore_with_validation(reader, publish, media::ImageValidation::Decode)
}

pub(crate) fn restore_with_validation<R: BufRead>(reader: R, mut publish: impl FnMut(&MediaRef, &[u8]) -> Result<(), AppError>, validation: media::ImageValidation) -> Result<(Snapshot, u64), AppError> {
    let mut p = Parser { reader, consumed: 0 };
    p.expect(b'{')?;
    let (mut version, mut revision, mut snapshot) = (None, None, None);
    let mut found: Option<BTreeMap<String, MediaRef>> = None;
    let mut first = true;
    loop {
        p.ws()?;
        if p.peek()? == Some(b'}') { p.take()?; break; }
        if !first { p.expect(b',')?; }
        first = false;
        let key: String = serde_json::from_slice(&p.value(256)?).map_err(err)?;
        p.expect(b':')?;
        match key.as_str() {
            "formatVersion" if version.is_none() => version = Some(serde_json::from_slice::<u32>(&p.value(32)?).map_err(err)?),
            "revision" if revision.is_none() => revision = Some(serde_json::from_slice::<u64>(&p.value(32)?).map_err(err)?),
            "snapshot" if snapshot.is_none() => snapshot = Some(serde_json::from_slice::<Snapshot>(&p.value(MAX_HEADER)?).map_err(err)?),
            "media" if found.is_none() => {
                p.expect(b'[')?;
                let mut refs = BTreeMap::new();
                let mut first_entry = true;
                loop {
                    p.ws()?;
                    if p.peek()? == Some(b']') { p.take()?; break; }
                    if !first_entry { p.expect(b',')?; }
                    first_entry = false;
                    if refs.len() >= MAX_ITEMS { return Err(err("Too many backup media entries")); }
                    let entry: Entry = serde_json::from_slice(&p.value(MAX_RECORD)?).map_err(err)?;
                    if entry.data.len() > (20 * 1024 * 1024 + 2) / 3 * 4 { return Err(err("Backup media exceeds limit")); }
                    if refs.contains_key(&entry.media.hash) { return Err(err("Duplicate backup media")); }
                    let bytes = STANDARD.decode(entry.data).map_err(err)?;
                    validation.verify(&bytes, &entry.media)?;
                    publish(&entry.media, &bytes)?;
                    refs.insert(entry.media.hash.clone(), entry.media);
                }
                found = Some(refs);
            }
            _ => return Err(err("Unknown or duplicate backup field")),
        }
    }
    p.ws()?;
    if p.peek()?.is_some() || version != Some(1) { return Err(err("Unsupported or trailing backup data")); }
    let revision = revision.filter(|n| *n <= MAX_REVISION).ok_or_else(|| err("Invalid backup revision"))?;
    let snapshot = snapshot.ok_or_else(|| err("Missing backup snapshot"))?;
    validate_snapshot(&snapshot)?;
    let expected = collect_media_refs(&snapshot).map_err(|_| err("Conflicting media metadata"))?;
    if found.ok_or_else(|| err("Missing backup media"))? != expected { return Err(err("Backup media references do not match")); }
    Ok((snapshot, revision))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;
    #[test]
    fn supports_old_field_order_and_rejects_truncation_and_duplicate_fields() {
        let snapshot = serde_json::to_string(&Snapshot::default()).unwrap();
        let wire = format!(r#"{{"media":[],"snapshot":{snapshot},"revision":4,"formatVersion":1}}"#);
        let (actual, revision) = restore(Cursor::new(wire.as_bytes()), |_, _| Ok(())).unwrap();
        assert_eq!(actual, Snapshot::default());
        assert_eq!(revision, 4);
        assert!(restore(Cursor::new(&wire.as_bytes()[..wire.len()-1]), |_, _| Ok(())).is_err());
        let duplicate = format!(r#"{{"formatVersion":1,"formatVersion":1,"revision":0,"snapshot":{snapshot},"media":[]}}"#);
        assert!(restore(Cursor::new(duplicate), |_, _| Ok(())).is_err());
    }
    #[test]
    fn rejects_a_json_value_before_allocating_past_limit() {
        let mut parser = Parser { reader: Cursor::new(b"\"123456789\""), consumed: 0 };
        assert!(parser.value(8).is_err());
    }
}
