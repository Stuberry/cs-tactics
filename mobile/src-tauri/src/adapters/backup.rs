use crate::{
    adapters::{media::MediaStore, sqlite::SqliteRepository},
    application::{ports::Repository, AppError},
    domain::model::{MediaRef, Snapshot},
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs::{self, OpenOptions},
    io::Write,
    path::Path,
};
fn err(e: impl std::fmt::Display) -> AppError {
    AppError::new("BACKUP", &e.to_string())
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Entry {
    media: MediaRef,
    data: String,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Backup {
    format_version: u32,
    revision: u64,
    snapshot: Snapshot,
    media: Vec<Entry>,
}
pub(crate) fn refs(snapshot: &Snapshot) -> Result<BTreeMap<String, MediaRef>, AppError> {
    crate::domain::media_refs::collect_media_refs(snapshot)
        .map_err(|_| err("Conflicting media metadata"))
}
pub fn export<R: Repository>(repo: &R, store: &MediaStore, path: &Path) -> Result<(), AppError> {
    let versioned = repo.load()?;
    let mut media = Vec::new();
    for m in refs(&versioned.snapshot)?.into_values() {
        media.push(Entry {
            data: STANDARD.encode(store.read(&m)?),
            media: m,
        });
    }
    let bytes = serde_json::to_vec(&Backup {
        format_version: 1,
        revision: versioned.revision,
        snapshot: versioned.snapshot,
        media,
    })
    .map_err(err)?;
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map_err(err)?;
    if let Err(e) = file.write_all(&bytes).and_then(|_| file.sync_all()) {
        let _ = fs::remove_file(path);
        return Err(err(e));
    }
    Ok(())
}
/// Restore only into a freshly created directory. Never touches an existing directory.
pub fn restore(bytes: &[u8], target: &Path) -> Result<crate::application::ports::VersionedSnapshot, AppError> {
    let backup: Backup = serde_json::from_slice(bytes).map_err(err)?;
    if backup.format_version != 1 || backup.revision > 9_007_199_254_740_991 {
        return Err(err("Unsupported backup version or revision"));
    }
    crate::domain::rules::validate_snapshot(&backup.snapshot)?;
    let expected = refs(&backup.snapshot)?;
    let mut found = BTreeMap::new();
    let mut decoded = Vec::new();
    for entry in backup.media {
        let data = STANDARD.decode(entry.data).map_err(err)?;
        if super::media::inspect(&data)? != entry.media {
            return Err(err("Invalid backup media"));
        }
        if found
            .insert(entry.media.hash.clone(), entry.media.clone())
            .is_some()
        {
            return Err(err("Duplicate backup media"));
        }
        decoded.push(data);
    }
    if expected != found {
        return Err(err("Backup media references do not match"));
    }
    fs::create_dir(target).map_err(|e| {
        let code = if e.kind() == std::io::ErrorKind::AlreadyExists {
            "RESTORE_TARGET_EXISTS"
        } else {
            "BACKUP"
        };
        AppError::new(code, &e.to_string())
    })?;
    let result = (|| {
        let store = MediaStore::new(target.join("media"))?;
        for data in decoded {
            store.import_bytes(&data)?;
        }
        let repo = SqliteRepository::open(&target.join("library.sqlite3"))?;
        repo.restore_initial(&backup.snapshot, backup.revision)?;
        Ok(crate::application::ports::VersionedSnapshot { snapshot: backup.snapshot, revision: backup.revision })
    })();
    // Leave failed new directories in place for inspection; never remove unrelated user data.
    result.map_err(|e: AppError| AppError::new(
        "RESTORE_INCOMPLETE",
        &format!("Restore created {} but did not complete: {}", target.display(), e.message),
    ))
}
