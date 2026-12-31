//! Bounded streaming complete-media backup. The runtime owns resource locking,
//! new-destination creation and finalization of incomplete restores.
use crate::{adapters::{media::{self, MediaStore}, sqlite::SqliteRepository}, application::{map_tools::{self, LibraryMapTools}, ports::Repository, AppError}, domain::{model::{MediaRef, Snapshot}, rules::validate_snapshot}};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{de::{self, MapAccess, Visitor}, Deserialize, Deserializer, Serialize};
use sha2::{Digest, Sha256};
use unicode_normalization::UnicodeNormalization;
use std::{collections::BTreeMap, fs::OpenOptions, io::{BufRead, Read, Write}, path::Path};
#[cfg(test)]
use std::io::BufWriter;

pub const MAGIC: &[u8] = b"CS2BACKUP2\n";
pub(super) const MAX_HEADER: u64 = 64 * 1024 * 1024;
const MAX_RECORD: u64 = 30 * 1024 * 1024;
pub(super) const MAX_ARCHIVE: u64 = 64 * 1024 * 1024 * 1024;
pub(super) const MAX_ITEMS: usize = 100_000;
pub(super) const MAX_REVISION: u64 = 9_007_199_254_740_991;
fn err(e: impl std::fmt::Display) -> AppError { AppError::new("BACKUP", &e.to_string()) }
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Header {
    pub(super) format_version: u32,
    pub(super) archive_capability: u32,
    pub(super) archive_binding: Option<String>,
    pub(super) revision: u64,
    pub(super) snapshot: Snapshot,
    pub(super) preferences: crate::application::preferences::VersionedPreferences,
    #[serde(default, deserialize_with = "deserialize_map_tools", skip_serializing_if = "BTreeMap::is_empty")]
    pub(super) map_tools: LibraryMapTools,
}

fn deserialize_map_tools<'de, D: Deserializer<'de>>(deserializer: D) -> Result<LibraryMapTools, D::Error> {
    struct UniqueMapTools;
    impl<'de> Visitor<'de> for UniqueMapTools {
        type Value = LibraryMapTools;

        fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            formatter.write_str("map tools keyed by unique map IDs")
        }

        fn visit_map<M: MapAccess<'de>>(self, mut entries: M) -> Result<Self::Value, M::Error> {
            let mut tools = LibraryMapTools::new();
            while let Some((map_id, state)) = entries.next_entry()? {
                if tools.insert(map_id, state).is_some() {
                    return Err(de::Error::custom("Duplicate map tools key in backup"));
                }
            }
            Ok(tools)
        }
    }
    deserializer.deserialize_map(UniqueMapTools)
}
#[derive(Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
enum Record {
    Image { media: MediaRef, data: String },
    OpaqueDirectory { path: String },
    OpaqueStart { path: String, bytes: u64, sha256: String },
    OpaqueChunk { data: String },
    OpaqueEnd {},
    End { count: usize, opaque_files: usize, opaque_dirs: usize, sha256: String },
}
struct Limited<'a, W: Write> { out: &'a mut W, record_remaining: u64, total: &'a mut u64 }
impl<W: Write> Write for Limited<'_, W> {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        if buf.len() as u64 > self.record_remaining || *self.total + buf.len() as u64 > MAX_ARCHIVE {
            return Err(std::io::Error::other("Backup size limit exceeded"));
        }
        let n = self.out.write(buf)?;
        self.record_remaining -= n as u64;
        *self.total += n as u64;
        Ok(n)
    }
    fn flush(&mut self) -> std::io::Result<()> { self.out.flush() }
}
fn write_line<W: Write, T: Serialize>(out: &mut W, total: &mut u64, max: u64, value: &T) -> Result<(), AppError> {
    let mut limited = Limited { out, record_remaining: max, total };
    serde_json::to_writer(&mut limited, value).map_err(err)?;
    limited.write_all(b"\n").map_err(err)
}
pub(super) fn safe_relative(path: &str) -> Result<std::path::PathBuf, AppError> {
    if path.is_empty() || path.len() > 4096 || path.split('/').count() > 128 || path.contains('\\') || path.contains(':') || path.chars().any(char::is_control) {
        return Err(err("Invalid opaque backup path"));
    }
    let parts: Vec<_> = path.split('/').collect();
    if (parts.len() < 2 && parts[0] != "legacy-extras") || !matches!(parts[0], "media" | "legacy-extras")
        || parts.iter().any(|part| part.is_empty() || *part == "." || *part == ".." || part.ends_with('.') || part.ends_with(' ')) {
        return Err(err("Invalid opaque backup path"));
    }
    let mut result = std::path::PathBuf::new();
    for part in parts {
        let stem = part.split('.').next().unwrap_or("").to_ascii_uppercase();
        let reserved = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
            || (stem.len() == 4 && (stem.starts_with("COM") || stem.starts_with("LPT")) && matches!(stem.as_bytes()[3], b'1'..=b'9'));
        if reserved || part.chars().any(|c| matches!(c, '<' | '>' | '"' | '|' | '?' | '*')) { return Err(err("Opaque path is not portable")); }
        result.push(part);
    }
    Ok(result)
}
#[derive(Default)]
pub(super) struct PathRegistry(BTreeMap<String, (String, bool, bool)>);
impl PathRegistry {
    /// Register all implicit parents too; an explicit matching directory can
    /// later replace its implicit registration, but case/normalization aliases,
    /// file-vs-directory collisions and duplicate explicit paths are rejected.
    pub(super) fn register(&mut self, path: &str, is_dir: bool) -> Result<(), AppError> {
        safe_relative(path)?;
        let mut spelled = String::new();
        let parts: Vec<_> = path.split('/').collect();
        for (index, part) in parts.iter().enumerate() {
            if index != 0 { spelled.push('/'); }
            spelled.push_str(part);
            let key: String = spelled.nfkc().flat_map(char::to_uppercase).collect::<String>().nfkc().collect();
            let final_part = index + 1 == parts.len();
            let directory = if final_part { is_dir } else { true };
            if let Some((prior_spelling, prior_dir, prior_explicit)) = self.0.get_mut(&key) {
                if *prior_spelling != spelled || *prior_dir != directory || (final_part && *prior_explicit) {
                    return Err(err("Conflicting opaque path or parent"));
                }
                if final_part { *prior_explicit = true; }
            } else {
                self.0.insert(key, (spelled.clone(), directory, final_part));
            }
        }
        Ok(())
    }
}
pub(super) fn portable_name(path: &Path) -> Result<String, AppError> {
    let mut parts = Vec::new();
    for component in path.components() {
        let std::path::Component::Normal(name) = component else { return Err(err("Invalid opaque path")); };
        let part = name.to_str().ok_or_else(|| err("Opaque path is not Unicode"))?;
        if part.contains('\\') { return Err(err("Opaque path is not portable")); }
        parts.push(part);
    }
    let result = parts.join("/");
    safe_relative(&result)?;
    Ok(result)
}
enum RootCheck<'a> { Normal, Initializing(&'a super::library_lease::LibraryLease) }
fn opaque_entries(root: &Path, complete: &[MediaRef], check: RootCheck<'_>) -> Result<BTreeMap<std::path::PathBuf, crate::adapters::migration::Entry>, AppError> {
    match check {
        RootCheck::Normal => crate::adapters::migration::ensure_known_library_root(root)?,
        RootCheck::Initializing(lease) => crate::adapters::migration::ensure_known_initializing_root(root, lease)?,
    }
    use crate::adapters::migration::{Entry, fingerprint};
    use std::collections::BTreeSet;
    let known: BTreeSet<String> = complete.iter().map(|m| format!("{}.{}", m.hash, m.ext)).collect();
    let mut found = BTreeMap::new();
    fn walk(root: &Path, relative: &Path, found: &mut BTreeMap<std::path::PathBuf, Entry>) -> Result<(), AppError> {
        if found.len() >= MAX_ITEMS { return Err(err("Too many opaque entries")); }
        let ty = std::fs::symlink_metadata(root.join(relative)).map_err(err)?.file_type();
        let name = portable_name(relative)?;
        let _ = name;
        if ty.is_dir() {
            found.insert(relative.to_path_buf(), Entry::Directory);
            for entry in std::fs::read_dir(root.join(relative)).map_err(err)? {
                walk(root, &relative.join(entry.map_err(err)?.file_name()), found)?;
            }
        } else if ty.is_file() { found.insert(relative.to_path_buf(), fingerprint(&root.join(relative))?); }
        else { return Err(err("Opaque entry is a link or unsupported file")); }
        Ok(())
    }
    for entry in std::fs::read_dir(root.join("media")).map_err(err)? {
        let entry = entry.map_err(err)?;
        let name = entry.file_name();
        if name.to_str().map(|n| known.contains(n)).unwrap_or(false) { continue; }
        walk(root, &Path::new("media").join(name), &mut found)?;
    }
    let extras = root.join("legacy-extras");
    match std::fs::symlink_metadata(&extras) {
        Ok(meta) if meta.file_type().is_dir() => walk(root, Path::new("legacy-extras"), &mut found)?,
        Ok(_) => return Err(err("Invalid legacy extras directory")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {},
        Err(e) => return Err(err(e)),
    }
    if found.len() > MAX_ITEMS { return Err(err("Too many opaque entries")); }
    Ok(found)
}
pub(crate) fn can_archive(repo: &SqliteRepository, store: &MediaStore, root: &Path) -> Result<(), AppError> {
    can_archive_with_root_check(repo, store, root, RootCheck::Normal)
}
/// Used only for the owned, exclusively leased, incomplete destination.
pub(crate) fn can_archive_initializing(repo: &SqliteRepository, store: &MediaStore, root: &Path, lease: &super::library_lease::LibraryLease) -> Result<(), AppError> {
    can_archive_with_root_check(repo, store, root, RootCheck::Initializing(lease))
}
fn can_archive_with_root_check(repo: &SqliteRepository, store: &MediaStore, root: &Path, check: RootCheck<'_>) -> Result<(), AppError> {
    let binding = repo.archive_binding()?;
    crate::adapters::legacy_archive::verify(root, binding.as_deref())?;
    let (state, preferences, tools) = repo.load_backup_state()?;
    let refs = map_tools::library_media_refs(&state.snapshot, &tools)?;
    struct Count(u64);
    impl Write for Count {
        fn write(&mut self, b:&[u8])->std::io::Result<usize> { self.0=self.0.saturating_add(b.len() as u64); if self.0>=MAX_HEADER {return Err(std::io::Error::other("backup header limit"));} Ok(b.len()) }
        fn flush(&mut self)->std::io::Result<()> {Ok(())}
    }
    serde_json::to_writer(Count(0),&Header {format_version:2,archive_capability:1,archive_binding:binding,revision:state.revision,snapshot:state.snapshot,preferences,map_tools:tools}).map_err(|_|err("Backup header exceeds limit"))?;
    let inventory = store.inventory()?;
    let complete: BTreeMap<_,_> = inventory.complete.iter().map(|m| (m.hash.as_str(), m)).collect();
    for (hash, reference) in refs {
        if complete.get(hash.as_str()).copied() != Some(&reference) {
            return Err(err("Referenced media missing or invalid"));
        }
    }
    let opaque = opaque_entries(root, &inventory.complete, check)?;
    if inventory.complete.len().saturating_add(opaque.len()) > MAX_ITEMS { return Err(err("Too many backup entries")); }
    let mut paths = PathRegistry::default();
    for reference in &inventory.complete { paths.register(&format!("media/{}.{}", reference.hash, reference.ext), false)?; }
    for (path, entry) in &opaque {
        paths.register(&portable_name(path)?, matches!(entry, crate::adapters::migration::Entry::Directory))?;
    }
    Ok(())
}
// Take the buffer apart even on error: BufWriter's Drop must not retry failed
// writes before the caller closes and removes its owned partial destination.
#[cfg(test)]
fn buffered_export<W: Write>(out: W, write: impl FnOnce(&mut BufWriter<W>) -> Result<(), AppError>) -> (W, Result<(), AppError>) {
    let mut out = BufWriter::with_capacity(64 * 1024, out);
    let result = write(&mut out).and_then(|()| out.flush().map_err(err));
    let (out, _pending) = out.into_parts();
    (out, result)
}
/// Caller holds the library resource gate for the entire operation.
#[cfg(test)]
pub(crate) fn export(repo: &SqliteRepository, store: &MediaStore, root: &Path, path: &Path) -> Result<(), AppError> {
    let (state, preferences, tools) = repo.load_backup_state()?;
    let archive_binding = repo.archive_binding()?;
    crate::adapters::legacy_archive::verify(root, archive_binding.as_deref())?;
    validate_snapshot(&state.snapshot)?;
    let refs = map_tools::library_media_refs(&state.snapshot, &tools)?;
    let inventory = store.inventory()?;
    let opaque = opaque_entries(root, &inventory.complete, RootCheck::Normal)?;
    let mut paths = PathRegistry::default();
    for reference in &inventory.complete { paths.register(&format!("media/{}.{}", reference.hash, reference.ext), false)?; }
    for (path, entry) in &opaque {
        paths.register(&portable_name(path)?, matches!(entry, crate::adapters::migration::Entry::Directory))?;
    }
    if inventory.complete.len().saturating_add(opaque.len()) > MAX_ITEMS { return Err(err("Too many backup entries")); }
    let complete: BTreeMap<_,_> = inventory.complete.iter().map(|m| (m.hash.as_str(), m)).collect();
    for (hash, reference) in refs {
        if complete.get(hash.as_str()).copied() != Some(&reference) { return Err(err("Backup media references do not match")); }
    }
    let file = OpenOptions::new().write(true).create_new(true).open(path).map_err(err)?;
    let (file, result) = buffered_export(file, |file| {
        file.write_all(MAGIC).map_err(err)?;
        let mut total = MAGIC.len() as u64;
        struct Hashing<'a> { inner: &'a mut BufWriter<std::fs::File>, hash: Sha256 }
        impl Write for Hashing<'_> {
            fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
                let n = self.inner.write(bytes)?;
                self.hash.update(&bytes[..n]);
                Ok(n)
            }
            fn flush(&mut self) -> std::io::Result<()> { self.inner.flush() }
        }
        let mut hashing = Hashing { inner: file, hash: Sha256::new() };
        hashing.hash.update(MAGIC);
        write_line(&mut hashing, &mut total, MAX_HEADER, &Header { format_version: 2, archive_capability: 1, archive_binding, revision: state.revision, snapshot: state.snapshot, preferences, map_tools: tools })?;
        for reference in &inventory.complete {
            let bytes = store.read(reference)?;
            write_line(&mut hashing, &mut total, MAX_RECORD, &Record::Image { media: reference.clone(), data: STANDARD.encode(bytes) })?;
        }
        let mut opaque_files = 0usize;
        let mut opaque_dirs = 0usize;
        for (relative, entry) in &opaque {
            let name = portable_name(relative)?;
            match entry {
                crate::adapters::migration::Entry::Directory => {
                    opaque_dirs += 1;
                    write_line(&mut hashing, &mut total, MAX_RECORD, &Record::OpaqueDirectory { path: name })?;
                }
                crate::adapters::migration::Entry::File { bytes, sha256 } => {
                    opaque_files += 1;
                    let digest: String = sha256.iter().map(|b| format!("{b:02x}")).collect();
                    write_line(&mut hashing, &mut total, MAX_RECORD, &Record::OpaqueStart { path: name, bytes: *bytes, sha256: digest })?;
                    let mut file = std::fs::File::open(root.join(relative)).map_err(err)?;
                    let mut actual_hash = Sha256::new();
                    let mut actual_len = 0u64;
                    let mut chunk = vec![0u8; 3 * 1024 * 1024];
                    loop {
                        let n = file.read(&mut chunk).map_err(err)?;
                        if n == 0 { break; }
                        actual_len = actual_len.checked_add(n as u64).ok_or_else(|| err("Opaque file size overflow"))?;
                        actual_hash.update(&chunk[..n]);
                        write_line(&mut hashing, &mut total, MAX_RECORD, &Record::OpaqueChunk { data: STANDARD.encode(&chunk[..n]) })?;
                    }
                    let actual: [u8; 32] = actual_hash.finalize().into();
                    if actual_len != *bytes || actual != *sha256 { return Err(err("Opaque file changed during backup")); }
                    write_line(&mut hashing, &mut total, MAX_RECORD, &Record::OpaqueEnd {})?;
                }
            }
        }
        let digest: String = hashing.hash.clone().finalize().iter().map(|b| format!("{b:02x}")).collect();
        drop(hashing);
        write_line(file, &mut total, MAX_RECORD, &Record::End { count: inventory.complete.len(), opaque_files, opaque_dirs, sha256: digest })
    });
    let result = result.and_then(|()| file.sync_all().map_err(err));
    if let Err(error) = result { drop(file); let _ = std::fs::remove_file(path); return Err(error); }
    Ok(())
}
fn line<R: BufRead>(reader: &mut R, max: u64, total: &mut u64) -> Result<Vec<u8>, AppError> {
    let mut buf = Vec::new();
    // `take` bounds allocation before JSON deserialization and base64 decoding.
    let n = reader.take(max + 1).read_until(b'\n', &mut buf).map_err(err)?;
    *total = total.checked_add(n as u64).ok_or_else(|| err("Backup size overflow"))?;
    if n == 0 || n as u64 > max || !buf.ends_with(b"\n") || *total > MAX_ARCHIVE { return Err(err("Invalid or oversized backup record")); }
    Ok(buf)
}
/// Process one validated media entry at a time; on any failure caller retains an
/// incomplete destination and must not expose it as an openable library.
#[cfg(test)]
pub(crate) fn restore<R: BufRead>(reader: &mut R, target: &Path, publish: impl FnMut(&MediaRef, &[u8]) -> Result<(), AppError>) -> Result<(Snapshot, u64, crate::application::preferences::VersionedPreferences, Option<String>, LibraryMapTools), AppError> {
    restore_with_validation(reader, target, publish, media::ImageValidation::Decode)
}

pub(crate) fn restore_with_validation<R: BufRead>(reader: &mut R, target: &Path, mut publish: impl FnMut(&MediaRef, &[u8]) -> Result<(), AppError>, validation: media::ImageValidation) -> Result<(Snapshot, u64, crate::application::preferences::VersionedPreferences, Option<String>, LibraryMapTools), AppError> {
    let mut total = MAGIC.len() as u64;
    let mut hash = Sha256::new();
    hash.update(MAGIC);
    let header_line = line(reader, MAX_HEADER, &mut total)?;
    hash.update(&header_line);
    let header: Header = serde_json::from_slice(&header_line).map_err(err)?;
    if header.format_version != 2 || header.archive_capability != 1 || header.revision > MAX_REVISION { return Err(err("Unsupported backup version or revision")); }
    validate_snapshot(&header.snapshot)?;
    if header.preferences.revision > MAX_REVISION { return Err(err("Invalid preferences revision")); }
    crate::application::preferences::validate(&header.preferences.preferences)?;
    map_tools::validate_library(&header.snapshot, &header.map_tools)?;
    for state in header.map_tools.values() {
        state.data.write_payload(std::io::sink())?;
    }
    let expected = map_tools::library_media_refs(&header.snapshot, &header.map_tools)?;
    let mut found: BTreeMap<String, MediaRef> = BTreeMap::new();
    let mut names = PathRegistry::default();
    let mut opaque_files = 0usize;
    let mut opaque_dirs = 0usize;
    let mut active: Option<(std::fs::File, u64, u64, Sha256, String)> = None;
    loop {
        let record_line = line(reader, MAX_RECORD, &mut total)?;
        let record: Record = serde_json::from_slice(&record_line).map_err(err)?;
        match record {
            Record::Image { media: reference, data } => {
                hash.update(&record_line);
                if active.is_some() { return Err(err("Unexpected image in opaque file")); }
                if found.len().saturating_add(opaque_files).saturating_add(opaque_dirs) >= MAX_ITEMS || data.len() > (20 * 1024 * 1024 + 2) / 3 * 4 { return Err(err("Backup media exceeds limit")); }
                if found.contains_key(&reference.hash) { return Err(err("Duplicate backup media")); }
                let bytes = STANDARD.decode(data).map_err(err)?;
                validation.verify(&bytes, &reference)?;
                let name = format!("media/{}.{}", reference.hash, reference.ext);
                names.register(&name, false)?;
                publish(&reference, &bytes)?;
                found.insert(reference.hash.clone(), reference);
            }
            Record::OpaqueDirectory { path } => {
                hash.update(&record_line);
                if active.is_some() || found.len().saturating_add(opaque_dirs).saturating_add(opaque_files) >= MAX_ITEMS { return Err(err("Invalid opaque directory")); }
                let relative = safe_relative(&path)?;
                names.register(&path, true)?;
                std::fs::create_dir_all(target.join(relative)).map_err(err)?;
                opaque_dirs += 1;
            }
            Record::OpaqueStart { path, bytes, sha256 } => {
                hash.update(&record_line);
                if active.is_some() || found.len().saturating_add(opaque_dirs).saturating_add(opaque_files) >= MAX_ITEMS || bytes > MAX_ARCHIVE
                    || sha256.len() != 64 || !sha256.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) {
                    return Err(err("Invalid opaque file"));
                }
                let relative = safe_relative(&path)?;
                if relative == Path::new("legacy-extras") { return Err(err("Opaque root must be a directory")); }
                names.register(&path, false)?;
                let destination = target.join(relative);
                if let Some(parent) = destination.parent() { std::fs::create_dir_all(parent).map_err(err)?; }
                let file = OpenOptions::new().write(true).create_new(true).open(destination).map_err(err)?;
                active = Some((file, bytes, 0, Sha256::new(), sha256));
            }
            Record::OpaqueChunk { data } => {
                hash.update(&record_line);
                if data.len() > (3 * 1024 * 1024 + 2) / 3 * 4 { return Err(err("Opaque chunk exceeds limit")); }
                let (file, expected_len, actual_len, digest, _) = active.as_mut().ok_or_else(|| err("Opaque chunk without file"))?;
                let bytes = STANDARD.decode(data).map_err(err)?;
                if bytes.is_empty() || bytes.len() > 3 * 1024 * 1024 { return Err(err("Invalid opaque chunk")); }
                *actual_len = actual_len.checked_add(bytes.len() as u64).ok_or_else(|| err("Opaque file size overflow"))?;
                if *actual_len > *expected_len { return Err(err("Opaque file exceeds declared size")); }
                digest.update(&bytes);
                file.write_all(&bytes).map_err(err)?;
            }
            Record::OpaqueEnd {} => {
                hash.update(&record_line);
                let (file, expected_len, actual_len, digest, expected_hash) = active.take().ok_or_else(|| err("Opaque file end without start"))?;
                let actual_hash: String = digest.finalize().iter().map(|b| format!("{b:02x}")).collect();
                if actual_len != expected_len || actual_hash != expected_hash { return Err(err("Opaque file checksum mismatch")); }
                file.sync_all().map_err(err)?;
                opaque_files += 1;
            }
            Record::End { count, opaque_files: expected_files, opaque_dirs: expected_dirs, sha256 } => {
                let digest: String = hash.finalize().iter().map(|b| format!("{b:02x}")).collect();
                if active.is_some() || expected_files != opaque_files || expected_dirs != opaque_dirs || sha256 != digest
                    || count != found.len() || !reader.fill_buf().map_err(err)?.is_empty() {
                    return Err(err("Backup manifest or trailing data invalid"));
                }
                break;
            }
        }
    }
    for (hash, reference) in expected {
        if found.get(&hash) != Some(&reference) { return Err(err("Backup media references do not match")); }
    }
    Ok((header.snapshot, header.revision, header.preferences, header.archive_binding, header.map_tools))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn duplicate_map_tools_keys_are_rejected_before_media_publication() {
        let mut header = serde_json::to_string(&Header {
            format_version: 2, archive_capability: 1, archive_binding: None, revision: 7,
            snapshot: Snapshot::default(), preferences: Default::default(), map_tools: Default::default(),
        }).unwrap();
        assert_eq!(header.pop(), Some('}'));
        let state = r#"{"revision":1,"data":{"wallbangs":[],"annotations":[],"notes":[]}}"#;
        let wire = format!("{header},\"mapTools\":{{\"m\":{state},\"m\":{state}}}}}\n");
        let error = restore(&mut Cursor::new(wire), Path::new("."), |_, _| panic!("invalid header reached media publication")).unwrap_err();
        assert!(error.message.contains("Duplicate map tools key"));
    }
    #[test]
    fn buffering_preserves_serialized_wire_bytes_and_limits() {
        fn records<W: Write>(out: &mut W) -> Result<(), AppError> {
            let mut total = 0;
            write_line(out, &mut total, MAX_HEADER, &Header { format_version: 2, archive_capability: 1, archive_binding: None, revision: 7, snapshot: Snapshot::default(), preferences: Default::default(), map_tools: Default::default() })?;
            write_line(out, &mut total, MAX_RECORD, &Record::OpaqueChunk { data: "abc".repeat(40_000) })?;
            Ok(())
        }
        let mut direct = Vec::new();
        records(&mut direct).unwrap();
        let (buffered, result) = buffered_export(Vec::new(), records);
        result.unwrap();
        assert_eq!(buffered, direct);
        let (buffered, result) = buffered_export(Vec::new(), |out| {
            let mut total = 0;
            write_line(out, &mut total, 4, &Record::OpaqueEnd {})
        });
        assert!(result.is_err());
        assert!(buffered.is_empty());
    }
    #[test]
    fn buffered_export_propagates_flush_failures_without_retry() {
        #[derive(Default)]
        struct Failing { writes: usize, flushes: usize, fail_write: bool }
        impl Write for Failing {
            fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
                self.writes += 1;
                if self.fail_write { return Err(std::io::Error::other("write failure")); }
                Ok(bytes.len())
            }
            fn flush(&mut self) -> std::io::Result<()> {
                self.flushes += 1;
                Err(std::io::Error::other("flush failure"))
            }
        }
        for fail_write in [true, false] {
            let (writer, result) = buffered_export(Failing { fail_write, ..Default::default() }, |out| {
                out.write_all(b"buffered bytes").map_err(err)
            });
            assert!(result.is_err());
            assert_eq!(writer.writes, 1); // into_parts does not retry on drop
            assert_eq!(writer.flushes, usize::from(!fail_write));
        }
        let (writer, result) = buffered_export(Failing::default(), |out| {
            out.write_all(b"discarded").map_err(err)?;
            Err(err("serialization failure"))
        });
        assert!(result.is_err());
        assert_eq!(writer.writes, 0);
        assert_eq!(writer.flushes, 0);
    }
    #[test]
    fn rejects_truncation_duplicate_and_trailing_records() {
        let mut image = Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(2, 3).write_to(&mut image, image::ImageFormat::Png).unwrap();
        let bytes = image.into_inner();
        let reference = media::inspect(&bytes).unwrap();
        let header = serde_json::to_string(&Header { format_version: 2, archive_capability: 1, archive_binding: None, revision: 7, snapshot: Snapshot::default(), preferences: Default::default(), map_tools: Default::default() }).unwrap();
        let record = serde_json::to_string(&Record::Image { media: reference, data: STANDARD.encode(bytes) }).unwrap();
        let mut digest = Sha256::new();
        digest.update(MAGIC);
        digest.update(format!("{header}\n{record}\n"));
        let sha256 = digest.finalize().iter().map(|b| format!("{b:02x}")).collect();
        let end = serde_json::to_string(&Record::End { count: 1, opaque_files: 0, opaque_dirs: 0, sha256 }).unwrap();
        let wire = format!("{header}\n{record}\n{end}\n");
        let mut count = 0;
        let (snapshot, revision, _preferences, _binding, map_tools) = restore(&mut Cursor::new(wire.as_bytes()), Path::new("."), |_, _| { count += 1; Ok(()) }).unwrap();
        assert_eq!(snapshot, Snapshot::default());
        assert_eq!(revision, 7);
        assert!(map_tools.is_empty());
        assert_eq!(count, 1); // Unreferenced complete material is retained.
        assert!(restore(&mut Cursor::new(format!("{header}\n{record}\n")), Path::new("."), |_, _| Ok(())).is_err());
        assert!(restore(&mut Cursor::new(format!("{header}\n{record}\n{record}\n{end}\n")), Path::new("."), |_, _| Ok(())).is_err());
        assert!(restore(&mut Cursor::new(format!("{wire}x")), Path::new("."), |_, _| Ok(())).is_err());
    }
    #[test]
    fn development_v2_header_without_preferences_is_rejected() {
        let header = serde_json::json!({ "formatVersion": 2, "revision": 0, "snapshot": Snapshot::default() });
        assert!(serde_json::from_value::<Header>(header).is_err());
    }
    #[test]
    fn opaque_paths_reject_escape_and_nonportable_names() {
        for path in ["../outside", "media/../outside", "media/C:evil", "media/CON", "media/a\\b", "/media/a", "media/x."] {
            assert!(safe_relative(path).is_err(), "accepted {path}");
        }
        assert!(safe_relative("media/unknown.png").is_ok());
        assert!(safe_relative("legacy-extras/notes.json").is_ok());
    }

    #[test]
    fn path_registry_detects_implicit_parent_and_unicode_collisions() {
        let mut registry = PathRegistry::default();
        registry.register("legacy-extras/Foo/a", false).unwrap();
        assert!(registry.register("legacy-extras/foo/b", false).is_err());
        let mut registry = PathRegistry::default();
        registry.register("legacy-extras/é/a", false).unwrap();
        assert!(registry.register("legacy-extras/e\u{301}/b", false).is_err());
        let mut registry = PathRegistry::default();
        registry.register("legacy-extras/中文/a", false).unwrap();
        registry.register("legacy-extras/中文", true).unwrap();
    }

}
