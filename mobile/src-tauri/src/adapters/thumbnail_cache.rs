//! Rebuildable device data, never part of the authoritative library or its backup.
use crate::domain::model::MediaRef;
use base64::{engine::general_purpose::STANDARD, Engine};
use cap_fs_ext::{DirExt, FollowSymlinks, OpenOptionsFollowExt, SystemTimeSpec};
use cap_std::{
    ambient_authority,
    fs::{Dir, OpenOptions},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    io::{self, Read, Write},
    path::Path,
    sync::Mutex,
};

const MAX_ENTRY_BYTES: u64 = 768 * 1024;
const MAX_CACHE_BYTES: u64 = 128 * 1024 * 1024;
const MAX_ENTRIES: usize = 512;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    version: u8,
    source: MediaRef,
    png_hash: String,
    png: String,
}

pub(crate) struct ThumbnailCache {
    dir: Dir,
    gate: Mutex<()>,
    max_bytes: u64,
    max_entries: usize,
}

fn name(media: &MediaRef) -> String {
    format!(
        "{:x}.json",
        Sha256::digest(serde_json::to_vec(media).expect("MediaRef is serializable"))
    )
}

fn managed(name: &str) -> bool {
    if !name.is_ascii() {
        return false;
    }
    let hex = |value: &str| {
        value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    };
    (name.len() == 69 && name.ends_with(".json") && hex(&name[..64]))
        || (name.len() == 39 && name.starts_with(".stage-") && hex(&name[7..]))
}

impl ThumbnailCache {
    pub(crate) fn open(root: &Path) -> io::Result<Self> {
        let parent = Dir::open_ambient_dir(root, ambient_authority())?;
        match parent.create_dir("thumbnails-v1") {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error),
        }
        // Do not follow a replaced cache subdirectory into a library or another directory.
        let cache = Self {
            dir: parent.open_dir_nofollow("thumbnails-v1")?,
            gate: Mutex::new(()),
            max_bytes: MAX_CACHE_BYTES,
            max_entries: MAX_ENTRIES,
        };
        cache.prune()?;
        Ok(cache)
    }

    pub(crate) fn get(&self, media: &MediaRef) -> Option<Vec<u8>> {
        let _guard = self.gate.lock().ok()?;
        let filename = name(media);
        let mut invalid = false;
        let result = (|| {
            let mut options = OpenOptions::new();
            options.read(true).follow(FollowSymlinks::No);
            #[cfg(unix)]
            {
                use cap_fs_ext::OpenOptionsSyncExt;
                options.nonblock(true);
            }
            let mut file = self.dir.open_with(&filename, &options).ok()?;
            if !file.metadata().ok()?.is_file() {
                return None;
            }
            invalid = true;
            let mut bytes = Vec::new();
            Read::by_ref(&mut file)
                .take(MAX_ENTRY_BYTES + 1)
                .read_to_end(&mut bytes)
                .ok()?;
            if bytes.len() as u64 > MAX_ENTRY_BYTES {
                return None;
            }
            let entry: Entry = serde_json::from_slice(&bytes).ok()?;
            if entry.version != 1 || entry.source != *media {
                return None;
            }
            let png = STANDARD.decode(entry.png).ok()?;
            let (w, h) = image::ImageReader::with_format(
                std::io::Cursor::new(&png),
                image::ImageFormat::Png,
            )
            .into_dimensions()
            .ok()?;
            if w == 0 || h == 0 || w > 320 || h > 320 {
                return None;
            }
            let metadata = super::media::inspect(&png).ok()?;
            if metadata.ext != "png"
                || metadata.w > 320
                || metadata.h > 320
                || metadata.hash != entry.png_hash
            {
                return None;
            }
            let _ = self
                .dir
                .set_symlink_times(&filename, None, Some(SystemTimeSpec::SymbolicNow));
            invalid = false;
            Some(png)
        })();
        if invalid {
            let _ = self.dir.remove_file(filename);
        }
        result
    }

    pub(crate) fn put(&self, media: &MediaRef, png: &[u8]) {
        let Ok(_guard) = self.gate.lock() else {
            return;
        };
        let mut nonce = [0u8; 16];
        if getrandom::fill(&mut nonce).is_err() {
            return;
        }
        let stage = format!(
            ".stage-{}",
            nonce.iter().map(|b| format!("{b:02x}")).collect::<String>()
        );
        let result = (|| -> io::Result<()> {
            let record = Entry {
                version: 1,
                source: media.clone(),
                png_hash: format!("{:x}", Sha256::digest(png)),
                png: STANDARD.encode(png),
            };
            let bytes = serde_json::to_vec(&record)?;
            if bytes.len() as u64 > MAX_ENTRY_BYTES
                || bytes.len() as u64 > self.max_bytes
                || self.max_entries == 0
            {
                return Ok(());
            }
            let mut options = OpenOptions::new();
            options
                .write(true)
                .create_new(true)
                .follow(FollowSymlinks::No);
            #[cfg(unix)]
            {
                use cap_std::fs::OpenOptionsExt;
                options.mode(0o600);
            }
            let mut file = self.dir.open_with(&stage, &options)?;
            file.write_all(&bytes)?;
            file.sync_all()?;
            drop(file);
            // Cache entries are replaceable and fully written before publication.
            #[cfg(target_os = "android")]
            return self.dir.rename(&stage, &self.dir, name(media));
            #[cfg(not(target_os = "android"))]
            match self.dir.hard_link(&stage, &self.dir, name(media)) {
                Ok(()) => Ok(()),
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => Ok(()),
                Err(error) => Err(error),
            }
        })();
        let _ = self.dir.remove_file(&stage);
        if result.is_ok() && self.prune().is_err() {
            // A failed eviction must not make repeated requests grow the cache unchecked.
            let _ = self.dir.remove_file(name(media));
        }
    }

    fn prune(&self) -> io::Result<()> {
        let mut entries = Vec::new();
        let mut bytes = 0u64;
        for entry in self.dir.entries()? {
            let entry = entry?;
            let filename = entry.file_name();
            let Some(text) = filename.to_str() else {
                continue;
            };
            if !managed(text) {
                continue;
            }
            let metadata = match entry.metadata() {
                Ok(metadata) => metadata,
                Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
                Err(error) => return Err(error),
            };
            if !metadata.is_file() {
                continue;
            }
            bytes = bytes.saturating_add(metadata.len());
            entries.push((metadata.modified()?, filename, metadata.len()));
        }
        entries.sort_by(|a, b| (&a.0, &a.1).cmp(&(&b.0, &b.1)));
        let mut count = entries.len();
        for (_, filename, size) in entries {
            if count <= self.max_entries && bytes <= self.max_bytes {
                break;
            }
            match self.dir.remove_file(filename) {
                Ok(()) => {}
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(error) => return Err(error),
            }
            count -= 1;
            bytes = bytes.saturating_sub(size);
        }
        Ok(())
    }
}

#[cfg(test)]
#[path = "thumbnail_cache_tests.rs"]
mod tests;
