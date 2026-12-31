//! Read-only v1 source inventory and independent byte copying. The caller must
//! obtain the user's explicit confirmation that all source writers are stopped.
use crate::application::AppError;
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, fs, io::{Read, Write}, path::{Path, PathBuf}};

fn err(e: impl std::fmt::Display) -> AppError { AppError::new("MIGRATION", &e.to_string()) }
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Entry { Directory, File { bytes: u64, sha256: [u8; 32] } }
pub(crate) type Manifest = BTreeMap<PathBuf, Entry>;

pub(crate) fn fingerprint(path: &Path) -> Result<Entry, AppError> {
    let mut file = fs::File::open(path).map_err(err)?;
    let mut hash = Sha256::new();
    let mut count = 0u64;
    let mut buf = [0u8; 65536];
    loop {
        let n = file.read(&mut buf).map_err(err)?;
        if n == 0 { break; }
        count = count.checked_add(n as u64).ok_or_else(|| err("Source size overflow"))?;
        hash.update(&buf[..n]);
    }
    Ok(Entry::File { bytes: count, sha256: hash.finalize().into() })
}
fn walk(root: &Path, relative: &Path, manifest: &mut Manifest, excluded: &[String]) -> Result<(), AppError> {
    for entry in fs::read_dir(root.join(relative)).map_err(err)? {
        let entry = entry.map_err(err)?;
        let child = relative.join(entry.file_name());
        if relative.as_os_str().is_empty() && excluded.iter().any(|name| child == Path::new(name)) { continue; }
        if manifest.len() >= 100_000 || child.components().count() > 128 { return Err(err("Source file inventory exceeds limit")); }
        if relative.as_os_str().is_empty() && matches!(child.to_str(), Some("library.sqlite3" | "library.sqlite3-wal" | "library.sqlite3-shm")) { continue; }
        let ty = entry.file_type().map_err(err)?;
        if ty.is_dir() {
            manifest.insert(child.clone(), Entry::Directory);
            walk(root, &child, manifest, excluded)?;
        } else if ty.is_file() {
            manifest.insert(child.clone(), fingerprint(&root.join(&child))?);
        } else {
            return Err(err("Source contains a link or unsupported filesystem entry"));
        }
    }
    Ok(())
}
pub(crate) fn inventory(root: &Path, excluded: &[String]) -> Result<Manifest, AppError> {
    if !fs::symlink_metadata(root.join("media")).map_err(err)?.file_type().is_dir() {
        return Err(err("Source media directory missing or not a directory"));
    }
    let mut result = Manifest::new();
    walk(root, Path::new(""), &mut result, excluded)?;
    Ok(result)
}
/// Media retains its relative path; all other source files are preserved under
/// legacy-extras, never used as executable configuration by the new library.
pub(crate) fn copy(root: &Path, target: &Path, manifest: &Manifest) -> Result<(), AppError> {
    for (relative, entry) in manifest {
        let destination = if relative.starts_with("media") { target.join(relative) }
            else { target.join("legacy-extras").join(relative) };
        match entry {
            Entry::Directory => { fs::create_dir_all(&destination).map_err(err)?; }
            Entry::File { .. } => {
                if let Some(parent) = destination.parent() { fs::create_dir_all(parent).map_err(err)?; }
                let mut src = fs::File::open(root.join(relative)).map_err(err)?;
                let mut dst = fs::OpenOptions::new().write(true).create_new(true).open(&destination).map_err(err)?;
                std::io::copy(&mut src, &mut dst).map_err(err)?;
                dst.flush().and_then(|_| dst.sync_all()).map_err(err)?;
                if &fingerprint(&destination)? != entry { return Err(err("Copied source changed or failed verification")); }
            }
        }
    }
    Ok(())
}

/// Unknown files at the library root may themselves contain media references.
/// Never assume they are safe to discard or silently omit from a backup.
pub(crate) fn ensure_known_library_root(root: &Path) -> Result<(), AppError> {
    check_library_root(root, false)
}
/// Only a caller holding the target's lease may check backup readiness before
/// publishing a new library. Its marker must still exist as a regular file.
pub(crate) fn ensure_known_initializing_root(root: &Path, lease: &super::library_lease::LibraryLease) -> Result<(), AppError> {
    lease.permits_database(&root.join("library.sqlite3"))?;
    lease.permits_media(&root.join("media"))?;
    let marker = fs::symlink_metadata(root.join(".library-incomplete")).map_err(err)?;
    if !marker.file_type().is_file() { return Err(err("Invalid incomplete marker")); }
    check_library_root(root, true)
}
fn check_library_root(root: &Path, initializing: bool) -> Result<(), AppError> {
    for entry in fs::read_dir(root).map_err(err)? {
        let name = entry.map_err(err)?.file_name();
        let known = matches!(name.to_str(), Some("library.sqlite3" | "library.sqlite3-wal" | "library.sqlite3-shm" | "library.sqlite3-journal" | "media" | ".library-v2.lock" | "legacy-extras"))
            || (initializing && name == ".library-incomplete");
        if !known { return Err(err("Unrecognized library-root entry requires attention")); }
    }
    Ok(())
}
