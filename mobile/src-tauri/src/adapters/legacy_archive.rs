//! Versioned self-contained source archive. Business data remains in SQLite.
use std::{collections::BTreeMap, io::{Read, Write}, path::Path};
use serde::{Deserialize,Serialize};
use sha2::{Digest,Sha256};
use cap_std::{ambient_authority,fs::{Dir,OpenOptions}};
use cap_fs_ext::{DirExt,FollowSymlinks,OpenOptionsFollowExt};
use crate::{application::{legacy_mapping::{self, provenance::Provenance}, legacy_review::{SourceEntry,SourceEvidence}, AppError}, domain::model::MediaRef};
const LIMIT:u64=256*1024*1024;
fn err(s:&str)->AppError { AppError::new("LEGACY_ARCHIVE",s) }
#[derive(Serialize,Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Archive { version:u32, pub(super) entries:Vec<SourceEntry>, targets:BTreeMap<String,MediaRef>, provenance:Provenance }
pub(crate) fn targets(source:&SourceEvidence)->BTreeMap<String,MediaRef> {
    source.entries.iter().filter_map(|e| match (&e.target_ext,e.dimensions) {
        (Some(ext),Some((w,h)))=>Some((e.path.clone(),MediaRef{hash:e.sha256.clone(),ext:ext.clone(),w:w as u64,h:h as u64,bytes:e.bytes})),_=>None,
    }).collect()
}
pub(crate) fn write_metadata(root:&Path,source:&SourceEvidence,targets:BTreeMap<String,MediaRef>,provenance:Provenance)->Result<String,AppError> {
    struct BoundedHash<'a> {file:&'a mut std::fs::File,hash:Sha256,len:u64}
    impl Write for BoundedHash<'_> {
        fn write(&mut self,b:&[u8])->std::io::Result<usize> {
            if self.len.saturating_add(b.len() as u64)>LIMIT {return Err(std::io::Error::other("archive metadata limit"));}
            let n=self.file.write(b)?;self.hash.update(&b[..n]);self.len+=n as u64;Ok(n)
        }
        fn flush(&mut self)->std::io::Result<()> {self.file.flush()}
    }
    let path=root.join("legacy-extras/v5/metadata.json");
    let mut file=std::fs::OpenOptions::new().write(true).create_new(true).open(path).map_err(|_|err("无法创建来源记录"))?;
    let mut writer=BoundedHash{file:&mut file,hash:Sha256::new(),len:0};
    serde_json::to_writer(&mut writer,&Archive{version:2,entries:source.entries.clone(),targets,provenance}).map_err(|_|err("来源记录无法保存或超过限制"))?;
    writer.flush().map_err(|_|err("无法保存来源记录"))?;
    let digest=format!("{:x}",writer.hash.clone().finalize());drop(writer);
    file.sync_all().map_err(|_|err("无法保存来源记录"))?;
    Ok(digest)
}
pub(super) fn read_bound_metadata(archive_dir: &Dir, binding: &str) -> Result<(Vec<u8>, Archive), AppError> {
    let mut names=std::collections::BTreeSet::new();
    for entry in archive_dir.entries().map_err(|_|err("无法枚举来源归档"))? {names.insert(entry.map_err(|_|err("无法枚举来源归档"))?.file_name());}
    if names != [std::ffi::OsString::from("metadata.json"),std::ffi::OsString::from("source")].into_iter().collect() {return Err(err("来源归档包含未知条目"));}
    let mut options=OpenOptions::new(); options.read(true).follow(FollowSymlinks::No);
    #[cfg(unix)] { use cap_fs_ext::OpenOptionsSyncExt; options.nonblock(true); }
    let file=archive_dir.open_with("metadata.json",&options).map_err(|_|err("来源记录缺失"))?;
    if !file.metadata().map_err(|_|err("来源记录不可读"))?.is_file() {return Err(err("来源记录不是普通文件"));}
    let mut bytes=Vec::new();file.take(LIMIT+1).read_to_end(&mut bytes).map_err(|_|err("无法读取来源记录"))?;
    if bytes.len() as u64>LIMIT || format!("{:x}",Sha256::digest(&bytes))!=binding {return Err(err("来源记录身份不符"));}
    let meta:Archive=serde_json::from_slice(&bytes).map_err(|_|err("来源记录损坏"))?;
    if !matches!(meta.version,1|2){return Err(err("不支持的来源归档版本"));}
    Ok((bytes, meta))
}

pub(super) fn verify_provenance(meta: Archive, source: &SourceEvidence) -> Result<Provenance, AppError> {
    if source.entries!=meta.entries || targets(source)!=meta.targets {return Err(err("来源清单或媒体映射不符"));}
    let mapped=legacy_mapping::map_values(source,&meta.targets).map_err(|_|err("来源映射无法验证"))?;
    if mapped.provenance!=meta.provenance {return Err(err("来源记录与原件不符"));}
    legacy_mapping::raw_source::SourceIndex::new(&meta.provenance,source).map_err(|_|err("来源记录路径不符"))?;
    Ok(meta.provenance)
}

/// Validate identity, exact files, all raw documents and mapped provenance. Do not
/// require current business values to equal import-time values after user edits.
pub(crate) fn verify(root:&Path,binding:Option<&str>)->Result<Option<(SourceEvidence,Provenance)>,AppError> {
    verify_with_validation(root, binding, super::media::ImageValidation::Decode)
}

pub(crate) fn verify_with_validation(root: &Path, binding: Option<&str>, validation: super::media::ImageValidation)
    -> Result<Option<(SourceEvidence, Provenance)>, AppError> {
    let Some(binding) = binding else {
        return match std::fs::symlink_metadata(root.join("legacy-extras/v5")) {
            Ok(_) => Err(err("发现未绑定的来源归档")),
            Err(e) if e.kind()==std::io::ErrorKind::NotFound => Ok(None),
            Err(_) => Err(err("无法检查来源归档")),
        };
    };
    let lib=Dir::open_ambient_dir(root,ambient_authority()).map_err(|_|err("无法安全打开资料库"))?;
    let extras=lib.open_dir_nofollow("legacy-extras").map_err(|_|err("来源归档缺失"))?;
    let archive_dir=extras.open_dir_nofollow("v5").map_err(|_|err("来源归档缺失"))?;
    let (_, meta) = read_bound_metadata(&archive_dir, binding)?;
    let source_dir=archive_dir.open_dir_nofollow("source").map_err(|_|err("来源归档缺失"))?;
    let source = match validation {
        super::media::ImageValidation::Decode => super::legacy_source::read_dir_handle_with_webp(&source_dir, meta.version >= 2),
        super::media::ImageValidation::OnAccess => super::legacy_source::read_imported(&source_dir, meta.version >= 2),
    }.map_err(|_|err("来源归档不完整或已损坏"))?;
    let provenance = verify_provenance(meta, &source)?;
    Ok(Some((source, provenance)))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn old_archives_keep_their_original_webp_classification() {
        let root = std::env::temp_dir().join(format!("cs2-archive-policy-{}", std::process::id()));
        let archive = root.join("legacy-extras/v5");
        let source_path = archive.join("source");
        std::fs::create_dir_all(source_path.join("media")).unwrap();
        std::fs::write(source_path.join("vault.json"), br#"{"version":5,"maps":[],"tags":[],"views":[],"settings":{"theme":"dark","activeMapId":null,"collapsed":[]}}"#).unwrap();
        for name in ["lineups.json","points.json","groups.json"] { std::fs::write(source_path.join(name), b"[]").unwrap(); }
        let mut bytes = std::io::Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(2,3).write_to(&mut bytes,image::ImageFormat::WebP).unwrap();
        use sha1::Sha1;
        let hash = format!("{:x}",Sha1::digest(bytes.get_ref()))[..20].to_owned();
        let image_path = source_path.join(format!("media/{hash}.webp"));
        std::fs::write(&image_path,bytes.get_ref()).unwrap();
        let dir = Dir::open_ambient_dir(&source_path,ambient_authority()).unwrap();
        for version in [1,2] {
            let source = super::super::legacy_source::read_dir_handle_with_webp(&dir,version>=2).unwrap();
            let image = source.entries.iter().find(|e| e.path.ends_with(".webp")).unwrap();
            assert_eq!(image.target_ext.as_deref(),if version==1 {None} else {Some("webp")});
            let targets = targets(&source);
            let provenance = legacy_mapping::map_values(&source,&targets).unwrap().provenance;
            let metadata = serde_json::to_vec(&Archive { version,entries:source.entries,targets,provenance }).unwrap();
            std::fs::write(archive.join("metadata.json"),&metadata).unwrap();
            let digest = format!("{:x}",Sha256::digest(&metadata));
            assert!(verify(&root,Some(&digest)).unwrap().is_some());
            std::fs::write(&image_path,b"changed source").unwrap();
            assert!(verify(&root,Some(&digest)).is_err());
            std::fs::write(&image_path,bytes.get_ref()).unwrap();
        }
        drop(dir);
        std::fs::remove_dir_all(root).unwrap();
    }
}
