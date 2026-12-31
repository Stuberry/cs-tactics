//! Complete portable backup. Binary records carry raw bytes followed by their
//! SHA-256. The footer commits to the header, ordered records and file digests.
use super::{
    backup_v2_stream::{portable_name, safe_relative, Header, PathRegistry, MAX_ARCHIVE, MAX_HEADER, MAX_ITEMS, MAX_REVISION},
    legacy_archive, media, migration, sqlite::SqliteRepository,
};
use crate::{
    application::{
        legacy_review::{SourceEntry, SourceEvidence}, map_tools, ports::Repository, preferences, AppError,
    },
    domain::{model::MediaRef, rules::validate_snapshot},
};
use cap_fs_ext::{DirExt, FollowSymlinks, OpenOptionsFollowExt};
#[cfg(unix)]
use cap_fs_ext::OpenOptionsSyncExt;
use cap_std::{ambient_authority, fs::{Dir, File, OpenOptions}};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    io::{self, BufWriter, Read, Write},
    path::{Path, PathBuf},
};

pub const MAGIC: &[u8] = b"CS2BACKUP3\n";
const END: u8 = 0;
const FILE: u8 = 1;
const DIRECTORY: u8 = 2;
const BUFFER_SIZE: usize = 1024 * 1024;
const MAX_MEDIA: u64 = 20 * 1024 * 1024;
const MAX_SOURCE_DOCUMENT: u64 = 32 * 1024 * 1024;
const SOURCE_PREFIX: &str = "legacy-extras/v5/source/";
const SOURCE_METADATA: &str = "legacy-extras/v5/metadata.json";

fn error(e: impl std::fmt::Display) -> AppError {
    AppError::new("BACKUP", &e.to_string())
}

pub(crate) fn destination_exists() -> AppError {
    AppError::new("BACKUP_DESTINATION_EXISTS", "保存位置已有同名文件，请换一个文件名或保存目录。")
}

fn digest_bytes(hash: &str) -> Result<[u8; 32], AppError> {
    if hash.len() != 64 || !hash.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) {
        return Err(error("Invalid SHA-256 in backup metadata"));
    }
    let mut result = [0; 32];
    for (index, value) in result.iter_mut().enumerate() {
        *value = u8::from_str_radix(&hash[index * 2..index * 2 + 2], 16).map_err(error)?;
    }
    Ok(result)
}

fn referenced_files(header: &Header) -> Result<BTreeMap<String, MediaRef>, AppError> {
    map_tools::library_media_refs(&header.snapshot, &header.map_tools)?
        .into_values()
        .map(|reference| Ok((format!("media/{}", media::filename(&reference)?), reference)))
        .collect()
}

fn open_regular(dir: &Dir, name: &Path) -> Result<File, AppError> {
    let mut options = OpenOptions::new();
    options.read(true).follow(FollowSymlinks::No);
    #[cfg(unix)]
    options.nonblock(true);
    let file = dir.open_with(name, &options).map_err(error)?;
    if !file.metadata().map_err(error)?.is_file() {
        return Err(error("Backup input is not a regular file"));
    }
    Ok(file)
}

struct Legacy {
    metadata: Option<Vec<u8>>,
    archive: legacy_archive::Archive,
    remaining: BTreeMap<String, SourceEntry>,
    docs: BTreeMap<String, Vec<u8>>,
}

impl Legacy {
    fn open(root: &Dir, binding: Option<&str>) -> Result<Option<Self>, AppError> {
        let extra = root.open_dir_nofollow("legacy-extras");
        let archive = extra.and_then(|extra| extra.open_dir_nofollow("v5"));
        match (archive, binding) {
            (Err(e), None) if e.kind() == io::ErrorKind::NotFound => Ok(None),
            (Ok(dir), Some(binding)) => {
                let (bytes, archive) = legacy_archive::read_bound_metadata(&dir, binding)?;
                let mut remaining = BTreeMap::new();
                for entry in &archive.entries {
                    safe_relative(&format!("{SOURCE_PREFIX}{}", entry.path))?;
                    if remaining.insert(entry.path.clone(), entry.clone()).is_some() {
                        return Err(error("Duplicate path in bound legacy source"));
                    }
                }
                Ok(Some(Self { metadata: Some(bytes), archive, remaining, docs: BTreeMap::new() }))
            }
            _ => Err(error("Legacy archive binding and directory do not match")),
        }
    }

    fn check(&mut self, name: &str, size: u64, digest: Option<[u8; 32]>, doc: Option<Vec<u8>>) -> Result<(), AppError> {
        let Some(path) = name.strip_prefix(SOURCE_PREFIX) else {
            return if name == "legacy-extras/v5/source" && digest.is_some()
                || name.starts_with("legacy-extras/v5/") && name != "legacy-extras/v5/source"
            {
                Err(error("Unexpected file in bound legacy archive"))
            } else {
                Ok(())
            };
        };
        let Some(entry) = self.remaining.remove(path) else {
            return Err(error("Unexpected file in bound legacy source"));
        };
        match digest {
            None if entry.directory => {}
            Some(actual) if !entry.directory && entry.bytes == size && digest_bytes(&entry.sha256)? == actual => {}
            _ => return Err(error("Bound legacy source changed")),
        }
        if let Some(bytes) = doc {
            self.docs.insert(path.into(), bytes);
        }
        Ok(())
    }

    fn finish(self) -> Result<(), AppError> {
        if self.metadata.is_some() || !self.remaining.is_empty()
            || ["vault.json", "lineups.json", "groups.json", "points.json"].iter().any(|name| !self.docs.contains_key(*name))
        {
            return Err(error("Bound legacy source is incomplete"));
        }
        let source = SourceEvidence { entries: self.archive.entries.clone(), docs: self.docs };
        legacy_archive::verify_provenance(self.archive, &source)?;
        Ok(())
    }
}

struct Records {
    manifest: Sha256,
    paths: PathRegistry,
    size: u64,
    count: u32,
}

impl Records {
    fn new(header_size: [u8; 4], header: &[u8]) -> Self {
        let mut manifest = Sha256::new();
        manifest.update(MAGIC);
        manifest.update(header_size);
        manifest.update(header);
        Self {
            manifest, paths: PathRegistry::default(),
            size: (MAGIC.len() + header_size.len() + header.len() + 1 + 4 + 32) as u64,
            count: 0,
        }
    }

    fn record(&mut self, kind: u8, name: &str, size: u64) -> Result<[u8; 11], AppError> {
        if !matches!(kind, FILE | DIRECTORY) || (kind == DIRECTORY && size != 0) {
            return Err(error("Invalid backup entry"));
        }
        self.paths.register(name, kind == DIRECTORY)?;
        if kind == FILE && name == "legacy-extras" {
            return Err(error("Legacy archive root must be a directory"));
        }
        self.count += 1;
        let checksum_size = if kind == FILE { 32 } else { 0 };
        self.size = self.size.checked_add(size).and_then(|n| n.checked_add(11 + name.len() as u64 + checksum_size))
            .ok_or_else(|| error("Backup size overflow"))?;
        if self.count as usize > MAX_ITEMS || self.size > MAX_ARCHIVE {
            return Err(error("Backup exceeds size or entry limit"));
        }
        let mut descriptor = [0; 11];
        descriptor[0] = kind;
        descriptor[1..3].copy_from_slice(&(name.len() as u16).to_le_bytes());
        descriptor[3..].copy_from_slice(&size.to_le_bytes());
        self.manifest.update(descriptor);
        self.manifest.update(name.as_bytes());
        Ok(descriptor)
    }

    fn finish(mut self) -> (u32, [u8; 32]) {
        self.manifest.update([END]);
        self.manifest.update(self.count.to_le_bytes());
        (self.count, self.manifest.finalize().into())
    }
}

fn read_exact<const N: usize>(file: &mut impl Read) -> Result<[u8; N], AppError> {
    let mut bytes = [0; N];
    file.read_exact(&mut bytes).map_err(error)?;
    Ok(bytes)
}

fn copy_payload(
    input: &mut impl Read, output: &mut impl Write, size: u64, buffer: &mut [u8],
    check: &impl Fn() -> Result<(), AppError>,
) -> Result<[u8; 32], AppError> {
    let mut digest = Sha256::new();
    let mut remaining = size;
    while remaining != 0 {
        check()?;
        let size = remaining.min(buffer.len() as u64) as usize;
        let chunk = &mut buffer[..size];
        input.read_exact(chunk).map_err(error)?;
        digest.update(&*chunk);
        output.write_all(chunk).map_err(error)?;
        remaining -= size as u64;
    }
    Ok(digest.finalize().into())
}

struct Export<'a, W, F> {
    out: W,
    check: &'a F,
    records: Records,
    referenced: BTreeMap<String, MediaRef>,
    legacy: Option<Legacy>,
    buffer: Vec<u8>,
    media_buffer: Vec<u8>,
}

impl<W: Write, F: Fn() -> Result<(), AppError>> Export<'_, W, F> {
    fn descriptor(&mut self, kind: u8, name: &str, size: u64) -> Result<(), AppError> {
        let descriptor = self.records.record(kind, name, size)?;
        self.out.write_all(&descriptor).and_then(|()| self.out.write_all(name.as_bytes())).map_err(error)
    }

    fn directory(&mut self, name: &str) -> Result<(), AppError> {
        if name == "legacy-extras/v5" && self.legacy.is_none() {
            return Err(error("Legacy archive is unbound"));
        }
        self.descriptor(DIRECTORY, name, 0)?;
        if let Some(legacy) = &mut self.legacy { legacy.check(name, 0, None, None)?; }
        Ok(())
    }

    fn file(&mut self, dir: &Dir, leaf: &Path, name: &str) -> Result<(), AppError> {
        let digest = if name == SOURCE_METADATA {
            let bytes = self.legacy.as_mut().and_then(|legacy| legacy.metadata.take())
                .ok_or_else(|| error("Legacy archive metadata is unbound or duplicated"))?;
            self.descriptor(FILE, name, bytes.len() as u64)?;
            self.out.write_all(&bytes).map_err(error)?;
            Sha256::digest(&bytes).into()
        } else {
            if name == "legacy-extras/v5" || name.starts_with("legacy-extras/v5/") && self.legacy.is_none() {
                return Err(error("Legacy archive is unbound or not a directory"));
            }
            let mut input = open_regular(dir, leaf)?;
            let before = input.metadata().map_err(error)?;
            let size = before.len();
            self.descriptor(FILE, name, size)?;
            let mut doc = None;
            let digest = if let Some(reference) = self.referenced.remove(name) {
                if size != reference.bytes || size > MAX_MEDIA { return Err(error("Referenced media size changed")); }
                self.media_buffer.resize(size as usize, 0);
                input.read_exact(&mut self.media_buffer).map_err(error)?;
                let digest: [u8; 32] = Sha256::digest(&self.media_buffer).into();
                if digest != digest_bytes(&reference.hash)? { return Err(error("Referenced media hash changed")); }
                media::verify_backup_header(&self.media_buffer, &reference)?;
                self.out.write_all(&self.media_buffer).map_err(error)?;
                digest
            } else if matches!(name.strip_prefix(SOURCE_PREFIX), Some("vault.json" | "lineups.json" | "groups.json" | "points.json")) {
                if size > MAX_SOURCE_DOCUMENT { return Err(error("Legacy source document exceeds limit")); }
                let mut bytes = vec![0; size as usize];
                input.read_exact(&mut bytes).map_err(error)?;
                let digest = Sha256::digest(&bytes).into();
                self.out.write_all(&bytes).map_err(error)?;
                doc = Some(bytes);
                digest
            } else {
                copy_payload(&mut input, &mut self.out, size, &mut self.buffer, self.check)?
            };
            let has_more = input.read(&mut [0]).map_err(error)? != 0;
            let after = input.metadata().map_err(error)?;
            if has_more || after.len() != size || after.modified().ok() != before.modified().ok() {
                return Err(error("File changed during backup"));
            }
            if let Some(legacy) = &mut self.legacy { legacy.check(name, size, Some(digest), doc)?; }
            digest
        };
        self.records.manifest.update(digest);
        self.out.write_all(&digest).map_err(error)
    }

    fn walk(&mut self, dir: &Dir, prefix: &Path) -> Result<(), AppError> {
        let mut entries = BTreeMap::new();
        for entry in dir.entries().map_err(error)? {
            (self.check)()?;
            let entry = entry.map_err(error)?;
            if entries.len() >= MAX_ITEMS { return Err(error("Too many backup entries")); }
            entries.insert(entry.file_name(), entry.file_type().map_err(error)?);
        }
        for (leaf, kind) in entries {
            (self.check)()?;
            let leaf = Path::new(&leaf);
            let relative = prefix.join(leaf);
            let name = portable_name(&relative)?;
            if kind.is_dir() {
                self.directory(&name)?;
                let child = dir.open_dir_nofollow(leaf).map_err(error)?;
                self.walk(&child, &relative)?;
            } else if kind.is_file() {
                self.file(dir, leaf, &name)?;
            } else {
                return Err(error("Source contains a link or unsupported filesystem entry"));
            }
        }
        Ok(())
    }

    fn finish(mut self) -> Result<(), AppError> {
        if !self.referenced.is_empty() { return Err(error("Referenced media is missing")); }
        if let Some(legacy) = self.legacy.take() { legacy.finish()?; }
        let (count, digest) = self.records.finish();
        self.out.write_all(&[END]).and_then(|()| self.out.write_all(&count.to_le_bytes()))
            .and_then(|()| self.out.write_all(&digest)).and_then(|()| self.out.flush()).map_err(error)
    }
}

/// Caller holds the resource lease across the coherent database and file snapshot.
pub(crate) fn export(
    repo: &SqliteRepository, root: &Path, path: &Path,
    check: impl Fn() -> Result<(), AppError>, begin_publish: impl FnOnce() -> Result<(), AppError>,
) -> Result<(), AppError> {
    check()?;
    migration::ensure_known_library_root(root)?;
    let root = Dir::open_ambient_dir(root, ambient_authority()).map_err(error)?;
    let (state, preferences, map_tools) = repo.load_backup_state()?;
    let header = Header {
        format_version: 3, archive_capability: 1, archive_binding: repo.archive_binding()?,
        revision: state.revision, snapshot: state.snapshot, preferences, map_tools,
    };
    let referenced = referenced_files(&header)?;
    let legacy = Legacy::open(&root, header.archive_binding.as_deref())?;
    let header = serde_json::to_vec(&header).map_err(error)?;
    if header.len() as u64 > MAX_HEADER { return Err(error("Backup header exceeds limit")); }
    let header_size = (header.len() as u32).to_le_bytes();
    let parent = path.parent().ok_or_else(|| error("Backup destination needs a parent"))?;
    let mut temp = tempfile::Builder::new().prefix(".cs2backup-").suffix(".partial").tempfile_in(parent)
        .map_err(|e| error(format!("无法在选定目录创建备份文件：{e}")))?;
    {
        let mut out = BufWriter::with_capacity(BUFFER_SIZE, temp.as_file_mut());
        out.write_all(MAGIC).and_then(|()| out.write_all(&header_size)).and_then(|()| out.write_all(&header)).map_err(error)?;
        let mut export = Export {
            out, check: &check, records: Records::new(header_size, &header),
            referenced, legacy, buffer: vec![0; BUFFER_SIZE], media_buffer: Vec::new(),
        };
        export.walk(&root.open_dir_nofollow("media").map_err(error)?, Path::new("media"))?;
        match root.symlink_metadata("legacy-extras") {
            Ok(metadata) if metadata.is_dir() => {
                let extras = root.open_dir_nofollow("legacy-extras").map_err(error)?;
                export.directory("legacy-extras")?;
                export.walk(&extras, Path::new("legacy-extras"))?;
            }
            Ok(_) => return Err(error("Legacy archive root is not a directory")),
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            Err(e) => return Err(error(e)),
        }
        export.finish()?;
    }
    check()?;
    temp.as_file().sync_all().map_err(|e| error(format!("无法将备份写入磁盘：{e}")))?;
    // Keep the temporary path until publication, with the write handle closed for Windows rename.
    let temp = temp.into_temp_path();
    begin_publish()?;
    temp.persist_noclobber(path).map_err(|e| {
        if e.error.kind() == io::ErrorKind::AlreadyExists {
            destination_exists()
        } else {
            error(format!("无法保存最终备份文件：{}", e.error))
        }
    })?;
    Ok(())
}

fn destination_dir(root: &Dir, path: &Path) -> Result<Dir, AppError> {
    let mut dir = root.try_clone().map_err(error)?;
    for name in path {
        dir = match dir.open_dir_nofollow(name) {
            Ok(next) => next,
            Err(e) if e.kind() == io::ErrorKind::NotFound => {
                dir.create_dir(name).map_err(error)?;
                dir.open_dir_nofollow(name).map_err(error)?
            }
            Err(e) => return Err(error(e)),
        };
    }
    Ok(dir)
}

/// Caller verifies and publishes the incomplete library after all records pass.
pub(crate) fn restore(reader: &mut impl Read, target: &Path, validation: media::ImageValidation) -> Result<(
    crate::domain::model::Snapshot, u64, preferences::VersionedPreferences, Option<String>, map_tools::LibraryMapTools,
), AppError> {
    let length = read_exact::<4>(reader)?;
    let size = u32::from_le_bytes(length);
    if u64::from(size) > MAX_HEADER { return Err(error("Backup header exceeds limit")); }
    let mut bytes = vec![0; size as usize];
    reader.read_exact(&mut bytes).map_err(error)?;
    let mut records = Records::new(length, &bytes);
    let header: Header = serde_json::from_slice(&bytes).map_err(error)?;
    if header.format_version != 3 || header.archive_capability != 1
        || header.revision > MAX_REVISION || header.preferences.revision > MAX_REVISION
    {
        return Err(error("Unsupported backup version or revision"));
    }
    validate_snapshot(&header.snapshot)?;
    preferences::validate(&header.preferences.preferences)?;
    map_tools::validate_library(&header.snapshot, &header.map_tools)?;
    let mut expected = referenced_files(&header)?;
    let root = Dir::open_ambient_dir(target, ambient_authority()).map_err(error)?;
    let mut buffer = vec![0; BUFFER_SIZE];
    loop {
        let [kind] = read_exact::<1>(reader)?;
        if kind == END { break; }
        let path_size = usize::from(u16::from_le_bytes(read_exact::<2>(reader)?));
        if path_size > 4096 { return Err(error("Backup path exceeds limit")); }
        let size = u64::from_le_bytes(read_exact::<8>(reader)?);
        bytes.resize(path_size, 0);
        reader.read_exact(&mut bytes).map_err(error)?;
        let name = std::str::from_utf8(&bytes).map_err(error)?;
        let path: PathBuf = safe_relative(name)?;
        records.record(kind, name, size)?;
        if kind == DIRECTORY {
            destination_dir(&root, &path)?;
            continue;
        }
        let reference = expected.remove(name);
        if reference.as_ref().is_some_and(|reference| reference.bytes != size || size > MAX_MEDIA) {
            return Err(error("Referenced media size is invalid"));
        }
        let parent = destination_dir(&root, path.parent().ok_or_else(|| error("File has no parent"))?)?;
        let leaf = path.file_name().ok_or_else(|| error("File has no name"))?;
        let mut file = parent.open_with(leaf, OpenOptions::new().write(true).create_new(true)).map_err(error)?;
        let digest = match (&reference, validation) {
            (Some(reference), media::ImageValidation::OnAccess) => {
                // The per-image limit was checked above. Reuse one buffer and
                // check dimensions before publishing, without rasterizing pixels.
                bytes.resize(size as usize, 0);
                reader.read_exact(&mut bytes).map_err(error)?;
                media::verify_backup_header(&bytes, reference)?;
                let digest = Sha256::digest(&bytes).into();
                file.write_all(&bytes).map_err(error)?;
                digest
            }
            _ => copy_payload(reader, &mut file, size, &mut buffer, &|| Ok(()))?,
        };
        if digest != read_exact::<32>(reader)?
            || reference.is_some_and(|reference| digest_bytes(&reference.hash).ok() != Some(digest))
        {
            return Err(error("Backup file checksum mismatch"));
        }
        records.manifest.update(digest);
    }
    let (count, digest) = records.finish();
    if !expected.is_empty() || count != u32::from_le_bytes(read_exact::<4>(reader)?)
        || digest != read_exact::<32>(reader)? || reader.read(&mut [0]).map_err(error)? != 0
    {
        return Err(error("Backup manifest or trailing data is invalid"));
    }
    Ok((header.snapshot, header.revision, header.preferences, header.archive_binding, header.map_tools))
}
