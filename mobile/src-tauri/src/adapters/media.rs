use crate::{application::AppError, domain::model::MediaRef};
use base64::{engine::general_purpose::STANDARD, Engine};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, OpenOptions},
    io::{Cursor, Read, Write},
    path::{Path, PathBuf},
};
const MAX_BYTES: u64 = 20 * 1024 * 1024;
const MAX_SIDE: u32 = 8192;
const MAX_PIXELS: u64 = 32_000_000;
fn err(e: impl std::fmt::Display) -> AppError {
    AppError::new("MEDIA", &e.to_string())
}
fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}
struct ImageHeader {
    format: image::ImageFormat,
    ext: &'static str,
    w: u32,
    h: u32,
}
fn image_limits() -> image::Limits {
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(MAX_SIDE);
    limits.max_image_height = Some(MAX_SIDE);
    limits.max_alloc = Some(256 * 1024 * 1024);
    limits
}
fn limited_reader(bytes: &[u8], format: image::ImageFormat) -> image::ImageReader<Cursor<&[u8]>> {
    let mut reader = image::ImageReader::with_format(Cursor::new(bytes), format);
    reader.limits(image_limits());
    reader
}
fn inspect_header(bytes: &[u8]) -> Result<ImageHeader, AppError> {
    if bytes.is_empty() || bytes.len() as u64 > MAX_BYTES {
        return Err(err("Image size exceeds limit"));
    }
    let format = image::guess_format(bytes).map_err(err)?;
    let ext = match format {
        image::ImageFormat::Png => "png",
        image::ImageFormat::Jpeg => "jpg",
        image::ImageFormat::WebP => "webp",
        _ => return Err(err("Only WebP, PNG and JPEG are supported")),
    };
    let (w, h) = limited_reader(bytes, format).into_dimensions().map_err(err)?;
    if w == 0 || h == 0 || u64::from(w) * u64::from(h) > MAX_PIXELS {
        return Err(err("Image dimensions exceed limit"));
    }
    Ok(ImageHeader { format, ext, w, h })
}
pub(super) fn backup_dimensions(bytes: &[u8]) -> Option<((u32, u32), String)> {
    let header = inspect_header(bytes).ok()?;
    Some(((header.w, header.h), header.ext.into()))
}

/// Scheduling hint only: every accepted image still receives a full decode.
pub(crate) fn small_inspection(bytes: &[u8]) -> bool {
    inspect_header(bytes).is_ok_and(|header| u64::from(header.w) * u64::from(header.h) <= 4_000_000)
}
pub fn inspect(bytes: &[u8]) -> Result<MediaRef, AppError> {
    let header = inspect_header(bytes)?;
    limited_reader(bytes, header.format).decode().map_err(err)?;
    Ok(MediaRef {
        hash: hex(&Sha256::digest(bytes)),
        ext: header.ext.into(),
        w: header.w as u64,
        h: header.h as u64,
        bytes: bytes.len() as u64,
    })
}
pub(super) fn filename(media: &MediaRef) -> Result<String, AppError> {
    if media.hash.len() != 64
        || !media
            .hash
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        || !matches!(media.ext.as_str(), "png" | "jpg" | "webp")
    {
        return Err(err("Invalid media reference"));
    }
    Ok(format!("{}.{}", media.hash, media.ext))
}

/// The exporter separately checks the SHA-256 of these exact encoded bytes.
pub(super) fn verify_backup_header(bytes: &[u8], media: &MediaRef) -> Result<(), AppError> {
    let header = inspect_header(bytes)?;
    if (header.ext, u64::from(header.w), u64::from(header.h), bytes.len() as u64)
        != (media.ext.as_str(), media.w, media.h, media.bytes)
    {
        return Err(err("Media content or metadata mismatch"));
    }
    Ok(())
}
/// Reader imports check encoded bytes and bounded image metadata in the stream.
/// The normal read/thumbnail paths still decode the image before displaying it.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum ImageValidation {
    Decode,
    OnAccess,
}

impl ImageValidation {
    pub(crate) fn verify(self, bytes: &[u8], reference: &MediaRef) -> Result<(), AppError> {
        match self {
            Self::Decode if inspect(bytes)? != *reference => Err(err("Invalid backup media")),
            Self::Decode => Ok(()),
            Self::OnAccess => {
                verify_backup_header(bytes, reference)?;
                if hex(&Sha256::digest(bytes)) != reference.hash {
                    return Err(err("Backup image checksum mismatch"));
                }
                Ok(())
            }
        }
    }
}

/// A conservative directory inventory. Protected names are not deletion candidates.
#[derive(Debug)]
pub struct MediaInventory {
    pub complete: Vec<MediaRef>,
    pub protected: Vec<std::ffi::OsString>,
}

#[derive(Clone)]
pub struct MediaStore {
    dir: PathBuf,
}
impl MediaStore {
    fn reject_protected(dir: &Path) -> Result<(), AppError> {
        let actual = if dir.exists() { fs::canonicalize(dir).map_err(err)? } else {
            let parent = dir.parent().ok_or_else(|| err("Media path has no parent"))?;
            fs::canonicalize(parent).map_err(err)?.join(dir.file_name().ok_or_else(|| err("Invalid media path"))?)
        };
        if let Some(parent) = actual.parent() {
            for marker in [".library-v2.lock", ".library-incomplete"] {
                match fs::symlink_metadata(parent.join(marker)) {
                    Ok(_) => return Err(err("Protected media must be accessed through the library")),
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => {},
                    Err(e) => return Err(err(e)),
                }
            }
        }
        Ok(())
    }
    pub fn new(dir: PathBuf) -> Result<Self, AppError> {
        // Preserve creation of an ordinary parent directory for legacy callers.
        if let Some(parent) = dir.parent() { fs::create_dir_all(parent).map_err(err)?; }
        Self::reject_protected(&dir)?;
        fs::create_dir_all(&dir).map_err(err)?;
        Ok(Self { dir })
    }
    /// Open a media store without creating or repairing its directory.
    pub fn open_existing(dir: PathBuf) -> Result<Self, AppError> {
        Self::reject_protected(&dir)?;
        Self::open_existing_raw(dir)
    }
    pub(crate) fn new_protected(dir: PathBuf, lease: &super::library_lease::LibraryLease) -> Result<Self, AppError> {
        lease.permits_media(&dir)?;
        fs::create_dir(&dir).map_err(err)?;
        Ok(Self { dir })
    }
    pub(crate) fn open_existing_protected(dir: PathBuf, lease: &super::library_lease::LibraryLease) -> Result<Self, AppError> {
        lease.permits_media(&dir)?;
        Self::open_existing_raw(dir)
    }
    fn open_existing_raw(dir: PathBuf) -> Result<Self, AppError> {
        if !fs::metadata(&dir).map_err(err)?.is_dir() {
            return Err(err("Media path is not a directory"));
        }
        Ok(Self { dir })
    }
    /// Enumerate all well-formed, fully verified published content. Unknown,
    /// unfinished, corrupted and non-regular entries remain explicitly protected.
    /// An I/O error aborts the inventory; it never becomes a partial success.
    pub fn inventory(&self) -> Result<MediaInventory, AppError> {
        let mut complete = Vec::new();
        let mut protected = Vec::new();
        for entry in fs::read_dir(&self.dir).map_err(err)? {
            let entry = entry.map_err(err)?;
            let name = entry.file_name();
            let name_str = match name.to_str() {
                Some(value) => value,
                None => { protected.push(name); continue; }
            };
            let looks_managed = name_str.len() >= 68
                && (name_str.ends_with(".png") || name_str.ends_with(".jpg") || name_str.ends_with(".webp"));
            if !looks_managed || !entry.file_type().map_err(err)?.is_file() {
                protected.push(name);
                continue;
            }
            let file = fs::File::open(entry.path()).map_err(err)?;
            let mut bytes = Vec::new();
            file.take(MAX_BYTES + 1).read_to_end(&mut bytes).map_err(err)?;
            match inspect(&bytes) {
                Ok(media) if filename(&media)? == name_str => complete.push(media),
                _ => protected.push(name),
            }
        }
        complete.sort_by(|a, b| a.hash.cmp(&b.hash));
        protected.sort();
        Ok(MediaInventory { complete, protected })
    }
    pub fn import_path(&self, path: &Path) -> Result<MediaRef, AppError> {
        let mut f = fs::File::open(path).map_err(err)?;
        let mut bytes = Vec::new();
        std::io::Read::by_ref(&mut f)
            .take(MAX_BYTES + 1)
            .read_to_end(&mut bytes)
            .map_err(err)?;
        self.import_bytes(&bytes)
    }
    /// V1/V2 readers have already verified the encoded image hash and
    /// metadata. Only the leased, incomplete restore target may use this path.
    /// Android forbids hard links even inside an app's private directory.
    pub(crate) fn restore_verified_image(&self, media: &MediaRef, bytes: &[u8]) -> Result<(), AppError> {
        let path = self.dir.join(filename(media)?);
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&path).map_err(|e| err(format!("创建备份图片失败：{e}")))?;
        if let Err(e) = file.write_all(bytes).and_then(|_| file.sync_all()) {
            drop(file);
            let _ = fs::remove_file(path);
            return Err(err(format!("写入备份图片失败：{e}")));
        }
        Ok(())
    }

    pub fn import_bytes(&self, bytes: &[u8]) -> Result<MediaRef, AppError> {
        let media = inspect(bytes)?;
        let path = self.dir.join(filename(&media)?);
        // A complete, synced file is made visible under the content address only
        // by an atomic, no-replace hard link on the same filesystem. If the
        // platform/filesystem does not support it, fail closed and retain stage.
        let mut nonce = [0u8; 16];
        getrandom::fill(&mut nonce).map_err(err)?;
        let stage = self.dir.join(format!(".stage-{}", hex(&nonce)));
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut f = options.open(&stage).map_err(err)?;
        // Failed writes are left as private diagnostic stages; no partial final
        // content-addressed file is ever intentionally exposed.
        f.write_all(bytes).and_then(|_| f.sync_all()).map_err(err)?;
        drop(f);
        match fs::hard_link(&stage, &path) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                let f = fs::File::open(&path).map_err(err)?;
                let mut existing = Vec::new();
                f.take(MAX_BYTES + 1).read_to_end(&mut existing).map_err(err)?;
                if existing != bytes {
                    return Err(err("Existing media content does not match hash"));
                }
            }
            Err(e) => return Err(err(e)),
        }
        // Sync directory metadata where supported; Windows durability is subject
        // to platform/filesystem guarantees, not a DB/filesystem transaction.
        #[cfg(unix)]
        fs::File::open(&self.dir).and_then(|dir| dir.sync_all()).map_err(err)?;
        fs::remove_file(&stage).map_err(err)?;
        Ok(media)
    }
    pub fn import_bytes_with_mode(&self, bytes: &[u8], mode: crate::application::preferences::ImageImportMode) -> Result<MediaRef, AppError> {
        use crate::application::preferences::ImageImportMode;
        let format = image::guess_format(bytes).map_err(err)?;
        if mode == ImageImportMode::Original || format == image::ImageFormat::WebP {
            return self.import_bytes(bytes);
        }
        // The conversion decoder performs the full input validation once. A
        // header check retains the same byte, format and dimension limits.
        let header = inspect_header(bytes)?;
        use image::{ImageDecoder, ImageEncoder};
        let mut decoder = limited_reader(bytes, header.format).into_decoder().map_err(err)?;
        // Match ImageReader::decode's allocation budget, including its output
        // buffer reservation, while retaining access to ICC/EXIF metadata.
        let mut limits = image_limits();
        limits.reserve(decoder.total_bytes()).map_err(err)?;
        decoder.set_limits(limits).map_err(err)?;
        let icc = decoder.icc_profile().map_err(err)?;
        let exif = decoder.exif_metadata().map_err(err)?;
        let decoded = image::DynamicImage::from_decoder(decoder).map_err(err)?.to_rgba8();
        let mut output = Vec::new();
        let mut encoder = image::codecs::webp::WebPEncoder::new_lossless(&mut output);
        if let Some(icc) = icc { encoder.set_icc_profile(icc).map_err(err)?; }
        if let Some(exif) = exif { encoder.set_exif_metadata(exif).map_err(err)?; }
        encoder.encode(&decoded, decoded.width(), decoded.height(), image::ExtendedColorType::Rgba8).map_err(err)?;
        self.import_bytes(&output)
    }
    pub fn import_path_with_mode(&self, path: &Path, mode: crate::application::preferences::ImageImportMode) -> Result<MediaRef, AppError> {
        let mut bytes = Vec::new();
        fs::File::open(path).map_err(err)?.take(MAX_BYTES + 1).read_to_end(&mut bytes).map_err(err)?;
        self.import_bytes_with_mode(&bytes, mode)
    }
    pub fn read(&self, media: &MediaRef) -> Result<Vec<u8>, AppError> {
        let path = self.dir.join(filename(media)?);
        let mut f = fs::File::open(path).map_err(err)?;
        let mut bytes = Vec::new();
        std::io::Read::by_ref(&mut f)
            .take(MAX_BYTES + 1)
            .read_to_end(&mut bytes)
            .map_err(err)?;
        if inspect(&bytes)? != *media {
            return Err(err("Media content or metadata mismatch"));
        }
        Ok(bytes)
    }
    /// Caller fully decoded identical bytes from the verified source archive in this operation.
    pub(crate) fn verify_previously_inspected(&self, media: &MediaRef) -> Result<(), AppError> {
        // The caller decoded identical, authenticated source-archive bytes in this operation.
        self.thumbnail_source(media).map(|_| ())
    }
    /// Caller must hold the protected library gate and have revalidated all
    /// references and the complete inventory before invoking this method.
    pub(crate) fn remove_verified(&self, media: &MediaRef) -> Result<(), AppError> {
        self.read(media)?;
        fs::remove_file(self.dir.join(filename(media)?)).map_err(err)
    }
    // A cache hit may skip full-size decoding, but never source identity or header checks.
    pub(crate) fn thumbnail_source(&self, media: &MediaRef) -> Result<Vec<u8>, AppError> {
        let mut bytes = Vec::new();
        fs::File::open(self.dir.join(filename(media)?)).map_err(err)?
            .take(MAX_BYTES + 1).read_to_end(&mut bytes).map_err(err)?;
        if bytes.len() as u64 > MAX_BYTES || bytes.len() as u64 != media.bytes || hex(&Sha256::digest(&bytes)) != media.hash {
            return Err(err("Media content or metadata mismatch"));
        }
        let format = image::guess_format(&bytes).map_err(err)?;
        let ext = match format {
            image::ImageFormat::Png => "png", image::ImageFormat::Jpeg => "jpg", image::ImageFormat::WebP => "webp",
            _ => return Err(err("Only WebP, PNG and JPEG are supported")),
        };
        let (w, h) = image::ImageReader::with_format(Cursor::new(&bytes), format).into_dimensions().map_err(err)?;
        if ext != media.ext || u64::from(w) != media.w || u64::from(h) != media.h
            || w == 0 || h == 0 || w > MAX_SIDE || h > MAX_SIDE || u64::from(w) * u64::from(h) > MAX_PIXELS {
            return Err(err("Media content or metadata mismatch"));
        }
        Ok(bytes)
    }
    pub(crate) fn thumbnail_data_uri(&self, media: &MediaRef, cache: Option<&super::thumbnail_cache::ThumbnailCache>) -> Result<String, AppError> {
        let bytes = self.thumbnail_source(media)?;
        if let Some(png) = cache.and_then(|cache| cache.get(media)) {
            return Ok(format!("data:image/png;base64,{}", STANDARD.encode(png)));
        }
        #[cfg(target_os = "android")]
        let decoded = super::android_image::thumbnail(&bytes, media)?;
        #[cfg(not(target_os = "android"))]
        let decoded = limited_reader(&bytes, image::guess_format(&bytes).map_err(err)?).decode().map_err(err)?;
        let thumbnail = decoded.thumbnail(320, 320);
        let mut output = Cursor::new(Vec::new());
        thumbnail.write_to(&mut output, image::ImageFormat::Png).map_err(err)?;
        let png = output.into_inner();
        if let Some(cache) = cache { cache.put(media, &png); }
        Ok(format!("data:image/png;base64,{}", STANDARD.encode(png)))
    }
    pub fn data_uri(&self, media: &MediaRef) -> Result<String, AppError> {
        // Android WebView decodes the original. Avoid a second full-resolution
        // pixel buffer in Rust, retaining the digest, size, format and dimension checks.
        #[cfg(target_os = "android")]
        let bytes = self.thumbnail_source(media)?;
        #[cfg(not(target_os = "android"))]
        let bytes = self.read(media)?;
        let mime = if media.ext == "png" {
            "image/png"
        } else {
            if media.ext == "webp" { "image/webp" } else { "image/jpeg" }
        };
        Ok(format!("data:{mime};base64,{}", STANDARD.encode(bytes)))
    }
}
