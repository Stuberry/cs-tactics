//! Read a user-selected legacy root through retained directory capabilities only.
use cap_fs_ext::{DirExt, FollowSymlinks, OpenOptionsFollowExt};
#[cfg(unix)] use cap_fs_ext::OpenOptionsSyncExt;
use cap_std::{ambient_authority, fs::{Dir, OpenOptions}};
use sha1::Sha1;
use sha2::{Digest, Sha256};
use std::{collections::{BTreeMap, BTreeSet}, io::Read, path::Path, sync::mpsc};
use unicode_normalization::UnicodeNormalization;
use crate::application::legacy_review::{SourceEntry as Entry, SourceEvidence};

const MAX_ENTRIES: usize = 100_000;
const MAX_DEPTH: usize = 64;
const MAX_FILE: u64 = 1024 * 1024 * 1024;
const MAX_TOTAL: u64 = 20 * 1024 * 1024 * 1024;
const MAX_JSON: usize = 32 * 1024 * 1024;
const MAX_IMAGE: usize = 20 * 1024 * 1024;
struct Inventory {
    entries: Vec<Entry>, docs: BTreeMap<String, Vec<u8>>, aliases: BTreeSet<String>, total: u64, path_bytes: usize,
    images: Option<ImageWorkers>,
    headers_only: bool,
}
type ImageResult = Result<Option<crate::domain::model::MediaRef>, String>;
struct ImageWorkers {
    inputs: Vec<mpsc::SyncSender<(usize, Vec<u8>)>>,
    completed: mpsc::Receiver<(usize, usize, ImageResult)>,
    busy: Vec<bool>,
}
impl Inventory {
    fn record_image(&mut self, index: usize, media: Option<crate::domain::model::MediaRef>) {
        self.entries[index].dimensions = media.as_ref().map(|m| (m.w as u32, m.h as u32));
        self.entries[index].target_ext = media.map(|m| m.ext);
    }
    fn receive_image(&mut self) -> Result<(), String> {
        let images = self.images.as_mut().ok_or_else(fail)?;
        let (worker, index, result) = images.completed.recv().map_err(|_| fail())?;
        images.busy[worker] = false;
        self.record_image(index, result?);
        Ok(())
    }
    fn flush_images(&mut self) -> Result<(), String> {
        while self.images.as_ref().is_some_and(|images| images.busy.iter().any(|busy| *busy)) {
            self.receive_image()?;
        }
        Ok(())
    }
    fn inspect_image(&mut self, index: usize, bytes: Vec<u8>, allow_webp: bool) -> Result<(), String> {
        // Version 1 classified WebP as an opaque attachment. Hashing still covers
        // every byte; decoding it cannot contribute to that archive's manifest.
        if !allow_webp && image::guess_format(&bytes).ok() == Some(image::ImageFormat::WebP) { return Ok(()); }
        if self.headers_only {
            if let Some((dimensions, ext)) = super::media::backup_dimensions(&bytes) {
                self.entries[index].dimensions = Some(dimensions);
                self.entries[index].target_ext = Some(ext);
            }
            return Ok(());
        }
        if self.images.is_some() && crate::adapters::media::small_inspection(&bytes) {
            if self.images.as_ref().is_some_and(|images| images.busy.iter().all(|busy| *busy)) {
                self.receive_image()?;
            }
            let images = self.images.as_mut().ok_or_else(fail)?;
            let worker = images.busy.iter().position(|busy| !busy).ok_or_else(fail)?;
            images.inputs[worker].send((index, bytes)).map_err(|_| fail())?;
            images.busy[worker] = true;
        } else {
            self.flush_images()?;
            self.record_image(index, crate::adapters::media::inspect(&bytes).ok());
        }
        Ok(())
    }
}
fn fail() -> String { "无法安全完整读取来源；请检查读取权限及大小限制后重试。".into() }
fn path_failure(path: &str, reason: &str) -> String { format!("来源条目 {path}：{reason}") }
fn component(name: &str) -> bool {
    if name.is_empty() || name == "." || name == ".." || name.ends_with('.') || name.ends_with(' ') || name.chars().any(|c| c.is_control() || matches!(c,'/'|'\\'|':'|'<'|'>'|'"'|'|'|'?'|'*')) { return false; }
    let stem: String = name.split('.').next().unwrap_or("").nfkc().flat_map(char::to_uppercase).collect();
    !(matches!(stem.as_str(), "CON"|"PRN"|"AUX"|"NUL") || (stem.len()==4 && (stem.starts_with("COM") || stem.starts_with("LPT")) && matches!(stem.as_bytes()[3], b'1'..=b'9')))
}
fn walk(dir: &Dir, prefix: &str, depth: usize, out: &mut Inventory, inspected: Option<&BTreeMap<&str, &Entry>>, allow_webp: bool) -> Result<(), String> {
    if depth > MAX_DEPTH { return Err(fail()); }
    for item in dir.entries().map_err(|_| fail())? {
        let item = item.map_err(|_| fail())?;
        if out.entries.len() >= MAX_ENTRIES { return Err(fail()); }
        let name = item.file_name().into_string().map_err(|_| fail())?;
        if !component(&name) { return Err(fail()); }
        let path = if prefix.is_empty() { name.clone() } else { format!("{prefix}/{name}") };
        out.path_bytes = out.path_bytes.checked_add(path.len()).ok_or_else(fail)?;
        if path.len() > 4096 || out.path_bytes > 32 * 1024 * 1024 { return Err(fail()); }
        let key: String = path.nfkc().flat_map(char::to_uppercase).collect::<String>().nfkc().collect();
        if !out.aliases.insert(key) { return Err(path_failure(&path,"名称存在大小写或 Unicode 等价冲突")); }
        let ty = item.file_type().map_err(|_| fail())?;
        if ty.is_dir() {
            let child = dir.open_dir_nofollow(&name).map_err(|_| path_failure(&path,"无法安全打开目录，或目录已变化"))?;
            out.entries.push(Entry {path: path.clone(), directory:true, bytes:0, sha256:String::new(), sha1_20:None, dimensions:None, target_ext:None});
            walk(&child, &path, depth + 1, out, inspected, allow_webp)?;
        } else if ty.is_file() {
            let mut options = OpenOptions::new(); options.read(true).follow(FollowSymlinks::No);
            #[cfg(unix)] options.nonblock(true);
            let mut file = dir.open_with(&name, &options).map_err(|_| path_failure(&path,"无法安全打开文件，或文件已变化"))?;
            let meta = file.metadata().map_err(|_| fail())?;
            if !meta.is_file() || meta.len() > MAX_FILE { return Err(path_failure(&path,"不是普通文件或超过单文件限制")); }
            let doc = matches!(path.as_str(), "vault.json"|"lineups.json"|"groups.json"|"points.json");
            if doc && meta.len() > MAX_JSON as u64 { return Err(fail()); }
            let image_candidate = path.starts_with("media/") && meta.len() <= MAX_IMAGE as u64;
            let mut capture = if doc || image_candidate { Some(Vec::new()) } else { None };
            let mut s256 = Sha256::new(); let mut s1 = Sha1::new(); let mut count = 0u64; let mut buf = [0u8; 65536];
            loop { let n = file.read(&mut buf).map_err(|_| fail())?; if n == 0 { break; }
                count = count.checked_add(n as u64).ok_or_else(fail)?; out.total = out.total.checked_add(n as u64).ok_or_else(fail)?;
                if count > MAX_FILE || out.total > MAX_TOTAL || (doc && count > MAX_JSON as u64) || (image_candidate && count > MAX_IMAGE as u64) { return Err(fail()); }
                s256.update(&buf[..n]); s1.update(&buf[..n]); if let Some(v)=capture.as_mut() { v.extend_from_slice(&buf[..n]); }
            }
            if count != meta.len() || file.metadata().map_err(|_| fail())?.len() != count { return Err(fail()); }
            let sha256 = format!("{:x}",s256.finalize());
            // Every byte is still read twice; identical bytes need only one full decode.
            let previous = inspected.and_then(|entries| entries.get(path.as_str()))
                .filter(|entry| !entry.directory && entry.bytes == count && entry.sha256 == sha256);
            let (dimensions, target_ext) = if let Some(previous) = previous {
                (previous.dimensions, previous.target_ext.clone())
            } else {
                (None, None)
            };
            if doc { out.docs.insert(path.clone(), capture.take().unwrap_or_default()); }
            let index = out.entries.len();
            out.entries.push(Entry {path, directory:false, bytes:count, sha256, sha1_20:Some(format!("{:x}",s1.finalize())[..20].to_owned()), dimensions, target_ext});
            if previous.is_none() && image_candidate { out.inspect_image(index, capture.unwrap_or_default(), allow_webp)?; }
        } else { return Err(path_failure(&path,"链接或特殊文件不能纳入安全清单")); }
    }
    Ok(())
}
fn scan(dir: &Dir, inspected: Option<&BTreeMap<&str, &Entry>>, allow_webp: bool, headers_only: bool) -> Result<Inventory, String> {
    std::thread::scope(|scope| {
        let mut workers = Vec::new();
        let images = if !headers_only && std::thread::available_parallelism().is_ok_and(|count| count.get() > 1) {
            let (completed_tx, completed) = mpsc::channel();
            let mut inputs = Vec::new();
            for worker in 0..2 {
                // No queued image backlog: each worker owns at most one input.
                let (input_tx, input) = mpsc::sync_channel::<(usize, Vec<u8>)>(0);
                inputs.push(input_tx);
                let completed = completed_tx.clone();
                workers.push(scope.spawn(move || {
                    while let Ok((index, bytes)) = input.recv() {
                        // Report a decoder panic as a failed scan, rather than
                        // leaving the reader waiting for a lost completion.
                        let result = std::panic::catch_unwind(|| crate::adapters::media::inspect(&bytes).ok()).map_err(|_| fail());
                        if completed.send((worker, index, result)).is_err() { break; }
                    }
                }));
            }
            Some(ImageWorkers { inputs, completed, busy: vec![false; 2] })
        } else { None };
        let mut inventory = Inventory { entries:vec![],docs:BTreeMap::new(),aliases:BTreeSet::new(),total:0,path_bytes:0,images,headers_only };
        let read = walk(dir,"",0,&mut inventory,inspected,allow_webp).and_then(|()| inventory.flush_images());
        // Close worker inputs on success and on every ordinary read/decode error.
        drop(inventory.images.take());
        let joined: Vec<_> = workers.into_iter().map(|worker| worker.join()).collect();
        if joined.iter().any(|result| result.is_err()) { return Err(fail()); }
        read?;
        inventory.entries.sort_by(|a,b| a.path.cmp(&b.path));
        Ok(inventory)
    })
}
pub fn read(root: &Path) -> Result<SourceEvidence,String> {
    let dir = Dir::open_ambient_dir(root, ambient_authority()).map_err(|_| fail())?;
    read_dir_handle(&dir)
}
pub(crate) fn read_dir_handle(dir:&Dir) -> Result<SourceEvidence,String> {
    read_dir_handle_with_webp(dir, true)
}
// Version 1 archives were inventoried before WebP was a supported media type.
pub(crate) fn read_dir_handle_with_webp(dir:&Dir, allow_webp:bool) -> Result<SourceEvidence,String> {
    let first = scan(dir,None,allow_webp,false)?;
    let inspected = first.entries.iter().map(|entry|(entry.path.as_str(),entry)).collect();
    let second = scan(dir,Some(&inspected),allow_webp,false)?;
    drop(inspected);
    if first.entries != second.entries || first.docs != second.docs { return Err("来源在预览期间发生变化，请停止写入后重新预览。".into()); }
    for name in ["vault.json","lineups.json","groups.json","points.json"] { if !first.docs.contains_key(name) { return Err(format!("来源缺少必需文件 {name}")); } }
    Ok(SourceEvidence { entries:first.entries, docs:first.docs })
}

/// The app owns this new directory exclusively. Hash the source and verify its
/// metadata once. There is no concurrent user-editable legacy directory here.
pub(super) fn read_imported(dir: &Dir, allow_webp: bool) -> Result<SourceEvidence, String> {
    let inventory = scan(dir, None, allow_webp, true)?;
    for name in ["vault.json", "lineups.json", "groups.json", "points.json"] {
        if !inventory.docs.contains_key(name) { return Err(fail()); }
    }
    Ok(SourceEvidence { entries: inventory.entries, docs: inventory.docs })
}

#[cfg(test)]
mod synthetic_tests {
    use super::*;
    use std::{fs, sync::atomic::{AtomicUsize, Ordering}};
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    fn fixture() -> std::path::PathBuf {
        let root = std::env::temp_dir().join(format!("legacy-preview-{}-{}",std::process::id(),NEXT.fetch_add(1,Ordering::Relaxed)));
        fs::create_dir(&root).unwrap();
        for name in ["vault.json","lineups.json","groups.json","points.json"] { fs::write(root.join(name), b"[]").unwrap(); }
        root
    }
    #[test] fn inventories_empty_directories_and_unreferenced_files() {
        let root=fixture(); fs::create_dir(root.join("backups")).unwrap(); fs::create_dir(root.join("empty")).unwrap();
        fs::write(root.join("backups/unreferenced.bin"),b"synthetic").unwrap();
        let source=read(&root).unwrap();
        assert!(source.entries.iter().any(|e| e.path=="empty" && e.directory));
        assert!(source.entries.iter().any(|e| e.path=="backups/unreferenced.bin" && !e.directory && e.bytes==9));
        fs::remove_dir_all(root).unwrap();
    }
    #[test] fn inventories_mixed_images_and_opaque_attachments_without_losing_file_identity() {
        let root = fixture();
        fs::create_dir_all(root.join("media/nested")).unwrap();
        let mut expected = Vec::new();
        for (index, format) in [image::ImageFormat::Png, image::ImageFormat::WebP,
            image::ImageFormat::Jpeg, image::ImageFormat::WebP, image::ImageFormat::Png].into_iter().enumerate() {
            let mut encoded = std::io::Cursor::new(Vec::new());
            image::DynamicImage::new_rgb8(index as u32 + 1, 3).write_to(&mut encoded, format).unwrap();
            let path = format!("media/nested/{index}.image");
            fs::write(root.join(&path), encoded.get_ref()).unwrap();
            expected.push((path, encoded.into_inner(), index as u32 + 1,
                if format == image::ImageFormat::Png { "png" } else if format == image::ImageFormat::Jpeg { "jpg" } else { "webp" }));
        }
        fs::write(root.join("media/opaque.bin"), b"not an image").unwrap();
        let source = read(&root).unwrap();
        for (path, bytes, width, ext) in expected {
            let entry = source.entries.iter().find(|entry| entry.path == path).unwrap();
            assert_eq!(entry.dimensions, Some((width, 3)));
            assert_eq!(entry.target_ext.as_deref(), Some(ext));
            assert_eq!(entry.bytes, bytes.len() as u64);
            assert_eq!(entry.sha256, format!("{:x}", Sha256::digest(&bytes)));
        }
        let opaque = source.entries.iter().find(|entry| entry.path == "media/opaque.bin").unwrap();
        assert_eq!(opaque.dimensions, None);
        assert_eq!(opaque.target_ext, None);
        assert_eq!(opaque.sha256, format!("{:x}", Sha256::digest(b"not an image")));
        assert!(source.entries.windows(2).all(|entries| entries[0].path < entries[1].path));
        fs::remove_dir_all(root).unwrap();
    }
    #[cfg(unix)] #[test] fn refuses_symlinks() {
        use std::os::unix::fs::symlink;
        let root=fixture(); symlink("vault.json",root.join("link")).unwrap();
        assert!(read(&root).is_err()); fs::remove_dir_all(root).unwrap();
    }
    #[test] fn refuses_portable_case_collisions() {
        let root=fixture(); fs::write(root.join("Name"),b"a").unwrap();
        // Case-insensitive filesystems cannot create this fixture as two entries.
        if !root.join("name").exists() { fs::write(root.join("name"),b"b").unwrap(); assert!(read(&root).is_err()); }
        fs::remove_dir_all(root).unwrap();
    }
}

#[cfg(test)]
mod end_to_end_synthetic_tests {
    use super::*;
    #[test] fn preview_binds_raw_source_and_ordinary_files() {
        let root=std::env::temp_dir().join(format!("legacy-e2e-{}",std::process::id()));
        fs_setup(&root);
        let input=crate::application::legacy_review::PreviewInput {source_path:root.to_string_lossy().into_owned(),source_writers_stopped:true};
        let a=crate::application::legacy_review::preview(&input,read(&root).unwrap()).unwrap();
        std::fs::write(root.join("backup.bin"), b"synthetic backup").unwrap();
        let b=crate::application::legacy_review::preview(&input,read(&root).unwrap()).unwrap();
        assert_ne!(a.ticket,b.ticket);
        assert_eq!(b.files,a.files+1);
        assert!(b.entries.iter().any(|e|e.path=="backup.bin"));
        std::fs::remove_dir_all(root).unwrap();
    }
    fn fs_setup(root:&Path) {
        std::fs::create_dir(root).unwrap();
        std::fs::write(root.join("vault.json"),br#"{"version":5,"maps":[],"tags":[],"views":[],"settings":{"theme":"dark"}}"#).unwrap();
        for name in ["lineups.json","groups.json","points.json"] { std::fs::write(root.join(name),b"[]").unwrap(); }
    }
}

/// Copy a previously reviewed complete inventory from one retained source root.
/// Destination is an exclusively owned, incomplete library directory.
pub(crate) fn copy_verified(root: &Path, destination: &Path, expected: &SourceEvidence, mut image: impl FnMut(&str, &[u8]) -> Result<(), String>) -> Result<(), String> {
    use std::io::Write;
    let dir = Dir::open_ambient_dir(root, ambient_authority()).map_err(|_| fail())?;
    let before = scan(&dir,None,true,false)?;
    if before.entries != expected.entries || before.docs != expected.docs { return Err("来源已变化，请重新预览。".into()); }
    std::fs::create_dir(destination).map_err(|_| fail())?;
    for entry in &expected.entries {
        let parts: Vec<_> = entry.path.split('/').collect();
        let mut parent = dir.try_clone().map_err(|_| fail())?;
        for component in &parts[..parts.len()-1] { parent = parent.open_dir_nofollow(component).map_err(|_| fail())?; }
        let target = destination.join(&entry.path);
        if entry.directory { std::fs::create_dir(&target).map_err(|_| fail())?; continue; }
        let mut opts=OpenOptions::new(); opts.read(true).follow(FollowSymlinks::No);
        #[cfg(unix)] opts.nonblock(true);
        let mut src=parent.open_with(parts[parts.len()-1],&opts).map_err(|_| fail())?;
        if !src.metadata().map_err(|_| fail())?.is_file() {return Err(fail());}
        let mut dst=std::fs::OpenOptions::new().write(true).create_new(true).open(&target).map_err(|_| fail())?;
        let mut digest=Sha256::new(); let mut size=0u64; let mut buf=[0u8;65536];
        let mut captured=if entry.target_ext.is_some() {Some(Vec::new())} else {None};
        loop {let n=src.read(&mut buf).map_err(|_| fail())?;if n==0 {break;}
            size=size.checked_add(n as u64).ok_or_else(fail)?;
            if size>entry.bytes {return Err("复制期间来源已变化。".into());}
            digest.update(&buf[..n]);dst.write_all(&buf[..n]).map_err(|_| fail())?;
            if let Some(v)=captured.as_mut() {if size>MAX_IMAGE as u64 {return Err(fail());}v.extend_from_slice(&buf[..n]);}
        }
        dst.sync_all().map_err(|_| fail())?;
        if size!=entry.bytes || format!("{:x}",digest.finalize())!=entry.sha256 {return Err("复制期间来源已变化。".into());}
        let copied=super::migration::fingerprint(&target).map_err(|_| fail())?;
        match copied {super::migration::Entry::File{bytes,sha256} if bytes==entry.bytes && sha256.iter().map(|b|format!("{b:02x}")).collect::<String>()==entry.sha256=>(),_=>return Err("归档文件校验失败。".into())}
        if let Some(bytes)=captured {image(&entry.path,&bytes)?;}
    }
    let after=scan(&dir,None,true,false)?;
    if after.entries!=expected.entries || after.docs!=expected.docs {return Err("来源在复制期间发生变化。".into());}
    Ok(())
}
