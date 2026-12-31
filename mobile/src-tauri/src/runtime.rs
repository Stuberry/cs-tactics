//! Composition root for one explicitly located local library.
use crate::{
    adapters::{library_lease::LibraryLease, media::{ImageValidation, MediaStore}, sqlite::SqliteRepository, thumbnail_cache::ThumbnailCache},
    application::{map_tools::{self, LibraryMapTools, SaveMapToolsInput, VersionedMapTools}, ports::Repository, service::CoreService, AppError},
    domain::model::MediaRef,
};
use std::{
    path::{Path, PathBuf},
    sync::{atomic::{AtomicU8, Ordering}, Arc, Mutex},
    time::{Duration, Instant},
};

const BACKUP_IDLE: u8 = 0;
const BACKUP_RUNNING: u8 = 1;
const BACKUP_CANCELLED: u8 = 2;
const BACKUP_PUBLISHING: u8 = 3;

fn backup_cancelled() -> AppError {
    AppError::new("BACKUP_CANCELLED", "Backup cancelled")
}

struct BackupGuard<'a>(&'a AtomicU8);
impl Drop for BackupGuard<'_> {
    fn drop(&mut self) { self.0.store(BACKUP_IDLE, Ordering::Release); }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum BackupFormat { V1, V2, V3 }

#[derive(Clone, Copy, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ImportPhase { Reading, Verifying, Saving, Finishing }

struct CopyTicket {
    token: String,
    source: PathBuf,
    state: crate::application::ports::VersionedSnapshot,
    map_tools: LibraryMapTools,
    manifest: crate::adapters::migration::Manifest,
    excluded_paths: Vec<String>,
    issued: Instant,
}
struct LegacyTicket {
    token: String, source: String,
    evidence: crate::application::legacy_review::SourceEvidence,
    mapped: crate::application::legacy_mapping::Mapped,
    targets: std::collections::BTreeMap<String, MediaRef>, issued: Instant,
}
struct CleanupTicket {
    token: String,
    revision: u64,
    inventory: Vec<MediaRef>,
    candidates: Vec<MediaRef>,
    issued: Instant,
}

pub struct LocalLibrary {
    service: CoreService<Arc<dyn Repository>>,
    repository: Arc<SqliteRepository>,
    media: MediaStore,
    path: PathBuf,
    lease: Option<Arc<LibraryLease>>,
    cleanup_ticket: Mutex<Option<CleanupTicket>>,
    copy_ticket: Mutex<Option<CopyTicket>>,
    legacy_ticket: Mutex<Option<LegacyTicket>>,
    backup_status: AtomicU8,
    host_local_data: Option<PathBuf>,
    thumbnail_cache: Option<ThumbnailCache>,
}

impl LocalLibrary {
    pub fn preview_legacy_v5(&self, input: crate::application::legacy_review::PreviewInput) -> Result<crate::application::legacy_review::PreviewResult, AppError> {
        *self.legacy_ticket.lock().map_err(|_|AppError::new("INTERNAL","预览状态不可用"))?=None;
        if !input.source_writers_stopped { return Err(AppError::new("INVALID_INPUT", "请先确认源资料库已停止写入。")); }
        let source = crate::adapters::legacy_source::read(std::path::Path::new(&input.source_path)).map_err(|e| AppError::new("LEGACY_PREVIEW", &e))?;
        let mut result=crate::application::legacy_review::preview(&input, source.clone()).map_err(|e| AppError::new("LEGACY_PREVIEW", &e))?;
        let targets=crate::adapters::legacy_archive::targets(&source);
        match crate::application::legacy_mapping::map_values(&source,&targets) {
            Ok(mapped) if result.diagnostics.is_empty()=>{
                result.maps=mapped.snapshot.maps.len(); result.tags=mapped.snapshot.tags.len();result.points=mapped.snapshot.locations.len();result.lineups=mapped.snapshot.recipes.len();result.groups=mapped.snapshot.groups.len();result.views=mapped.preferences.saved_views.len();
                let mut random=[0u8;32];getrandom::fill(&mut random).map_err(|_|AppError::new("INTERNAL","无法创建审阅票据"))?;
                let token:String=random.iter().map(|b|format!("{b:02x}")).collect();result.ticket=token.clone();
                *self.legacy_ticket.lock().map_err(|_|AppError::new("INTERNAL","预览状态不可用"))?=Some(LegacyTicket{token,source:input.source_path,evidence:source,mapped,targets,issued:Instant::now()});
            }
            Ok(_)=>{},
            Err(errors)=>for d in errors { if !result.diagnostics.iter().any(|x|x.code==d.code && x.path==d.path) {result.diagnostics.push(crate::application::legacy_review::PreviewDiagnostic::blocking(d.code,d.path));} },
        }
        Ok(result)
    }

    pub fn execute_legacy_v5(&self,input:crate::application::legacy_execution::ExecuteLegacyInput)->Result<crate::application::legacy_execution::ExecuteLegacyResult,AppError> {
        use crate::application::legacy_execution::ExecuteLegacyResult;
        if !input.source_writers_stopped {return Err(AppError::new("INVALID_INPUT","请确认来源仍已停止写入"));}
        let proposed=PathBuf::from(&input.target_path);
        let name=proposed.file_name().ok_or_else(||AppError::new("INVALID_INPUT","请选择新的目标目录"))?;
        let parent=std::fs::canonicalize(proposed.parent().ok_or_else(||AppError::new("INVALID_INPUT","请选择目标父目录"))?).map_err(|_|AppError::new("INVALID_INPUT","目标父目录不可用"))?;
        let target=parent.join(name);
        let ticket=self.legacy_ticket.lock().map_err(|_|AppError::new("INTERNAL","预览状态不可用"))?.take().ok_or_else(||AppError::new("STALE_PREVIEW","请重新预览"))?;
        if ticket.token!=input.token || ticket.issued.elapsed()>Duration::from_secs(300) {return Err(AppError::new("STALE_PREVIEW","预览已过期或改变，请重新预览"));}
        let source=std::fs::canonicalize(&ticket.source).map_err(|_|AppError::new("STALE_PREVIEW","来源不可用，请重新预览"))?;
        if parent.starts_with(&source) || parent.starts_with(&self.path) || self.path.starts_with(&source) || source.starts_with(&self.path) {return Err(AppError::new("INVALID_INPUT","目标必须在来源和当前资料库之外"));}
        let now=crate::adapters::legacy_source::read(&source).map_err(|e|AppError::new("STALE_PREVIEW",&e))?;
        if now.entries!=ticket.evidence.entries || now.docs!=ticket.evidence.docs {return Err(AppError::new("STALE_PREVIEW","来源已变化，请重新预览"));}
        let created=Self::create_protected(&target,true)?;
        let operation=(|| {
            std::fs::create_dir(target.join("legacy-extras")).map_err(|_|AppError::new("MIGRATION","无法创建来源归档"))?;
            std::fs::create_dir(target.join("legacy-extras/v5")).map_err(|_|AppError::new("MIGRATION","无法创建来源归档"))?;
            crate::adapters::legacy_source::copy_verified(&source,&target.join("legacy-extras/v5/source"),&ticket.evidence,|path,bytes| {
                let actual=created.media.import_bytes(bytes).map_err(|_|"无法发布来源图片".to_owned())?;
                if ticket.targets.get(path)!=Some(&actual) {return Err("来源图片映射不符".into());} Ok(())
            }).map_err(|e|AppError::new("MIGRATION",&e))?;
            let binding=crate::adapters::legacy_archive::write_metadata(&target,&ticket.evidence,ticket.targets.clone(),ticket.mapped.provenance.clone())?;
            created.repository.restore_protected_initial(&ticket.mapped.snapshot,0)?;
            let prefs=crate::application::preferences::VersionedPreferences{revision:0,preferences:ticket.mapped.preferences.clone()};
            created.repository.restore_initial_preferences(&prefs)?;
            created.repository.set_initial_archive_binding(Some(&binding))?;
            crate::adapters::legacy_archive::verify(&target,Some(&binding))?;
            let (state,actual_prefs)=created.repository.load_complete()?;
            if state.snapshot!=ticket.mapped.snapshot || actual_prefs!=prefs {return Err(AppError::new("MIGRATION","目标知识核验失败"));}
            let inventory=created.media.inventory()?;
            let complete:std::collections::BTreeMap<_,_>=inventory.complete.iter().map(|m|(m.hash.as_str(),m)).collect();
            for media in ticket.targets.values() {if complete.get(media.hash.as_str()).copied()!=Some(media) {return Err(AppError::new("MIGRATION","目标素材核验失败"));}}
            let lease=created.lease.as_ref().ok_or_else(||AppError::new("MIGRATION","目标租约不可用"))?;
            crate::adapters::backup_v2_stream::can_archive_initializing(created.repository.as_ref(),&created.media,&target,lease)?;
            std::fs::remove_file(target.join(".library-incomplete")).map_err(|_|AppError::new("MIGRATION","无法完成目标资料库"))?;
            Ok(())
        })();
        if let Err(error)=operation {return Err(AppError::new("MIGRATION_INCOMPLETE",&format!("目标 {} 未完成，请保留供诊断：{}",target.display(),error.message)));}
        Ok(ExecuteLegacyResult {target_path:target.to_string_lossy().into_owned(),maps:ticket.mapped.snapshot.maps.len(),tags:ticket.mapped.snapshot.tags.len(),points:ticket.mapped.snapshot.locations.len(),lineups:ticket.mapped.snapshot.recipes.len(),groups:ticket.mapped.snapshot.groups.len(),files:ticket.evidence.entries.iter().filter(|e|!e.directory).count()})
    }
    pub fn legacy_source_records(&self,input:crate::application::legacy_execution::SourceRecordsInput)->Result<crate::application::legacy_execution::SourceRecordsResult,AppError> {
        use crate::application::legacy_execution::{SourceRecord,SourceRecordsResult};
        use crate::application::legacy_mapping::{provenance::{self,Reconciled},raw_source::{SourceIndex,SourceValue}};
        let binding=self.repository.archive_binding()?;
        let (source,provenance)=crate::adapters::legacy_archive::verify(&self.path,binding.as_deref())?.ok_or_else(||AppError::new("NOT_FOUND","当前资料库没有来源记录"))?;
        let index=SourceIndex::new(&provenance,&source).map_err(|_|AppError::new("LEGACY_ARCHIVE","来源记录验证失败"))?;
        let (snapshot,prefs)=self.repository.load_complete()?;
        let statuses=provenance::project_all(&provenance.records,&snapshot.snapshot,&prefs.preferences);
        let mut records=Vec::new();
        for (record_index,(record,status)) in provenance.records.iter().zip(statuses).enumerate().skip(input.offset).take(100) {
            let (presence,raw_preview,raw_truncated,raw_bytes)=match index.read_source(record).map_err(|_|AppError::new("LEGACY_ARCHIVE","来源字段验证失败"))? {
                SourceValue::Missing=>("missing",None,false,0), SourceValue::Null=>("null",None,false,0),
                SourceValue::Value(raw)=>{ let mut end=raw.len().min(192);while !raw.is_char_boundary(end) {end-=1;} ("value",Some(raw[..end].to_owned()),end<raw.len(),raw.len()) }
            };
            records.push(SourceRecord {record_index,path:record.source_path.clone(),presence:presence.into(),raw_preview,raw_truncated,raw_bytes,
                status:match status {Reconciled::MatchesImport=>"matching",Reconciled::DiffersFromImport=>"changed",Reconciled::Deleted=>"deleted",Reconciled::Unknown=>"unknown",Reconciled::SourceOnly=>"source_only"}.into()});
        }
        Ok(SourceRecordsResult {total:provenance.records.len(),offset:input.offset,records})
    }
    /// A record number is resolved only inside the verified archive's provenance.
    /// Chunks are bounded and cut only on UTF-8 character boundaries.
    pub fn legacy_source_record_value(&self,input:crate::application::legacy_execution::SourceRecordValueInput)->Result<crate::application::legacy_execution::SourceRecordValueResult,AppError> {
        use crate::application::legacy_execution::SourceRecordValueResult;
        use crate::application::legacy_mapping::raw_source::{SourceIndex,SourceValue};
        let binding=self.repository.archive_binding()?;
        let (source,provenance)=crate::adapters::legacy_archive::verify(&self.path,binding.as_deref())?.ok_or_else(||AppError::new("NOT_FOUND","当前资料库没有来源记录"))?;
        let record=provenance.records.get(input.record_index).ok_or_else(||AppError::new("INVALID_INPUT","来源字段不存在"))?;
        let index=SourceIndex::new(&provenance,&source).map_err(|_|AppError::new("LEGACY_ARCHIVE","来源记录验证失败"))?;
        match index.read_source(record).map_err(|_|AppError::new("LEGACY_ARCHIVE","来源字段验证失败"))? {
            SourceValue::Missing if input.byte_offset==0=>Ok(SourceRecordValueResult{presence:"missing".into(),chunk:None,total_bytes:0,next_offset:None}),
            SourceValue::Null if input.byte_offset==0=>Ok(SourceRecordValueResult{presence:"null".into(),chunk:None,total_bytes:0,next_offset:None}),
            SourceValue::Value(raw) if input.byte_offset<=raw.len() && raw.is_char_boundary(input.byte_offset)=>{
                let mut end=input.byte_offset.saturating_add(16*1024).min(raw.len()); while !raw.is_char_boundary(end) {end-=1;}
                Ok(SourceRecordValueResult{presence:"value".into(),chunk:Some(raw[input.byte_offset..end].to_owned()),total_bytes:raw.len(),next_offset:if end<raw.len(){Some(end)}else{None}})
            },
            _=>Err(AppError::new("INVALID_INPUT","来源字段偏移无效")),
        }
    }

    pub fn open(path: impl AsRef<Path>) -> Result<Self, AppError> {
        let path = path.as_ref();
        match std::fs::symlink_metadata(path) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                if let Some(parent) = path.parent() {
                    std::fs::create_dir_all(parent).map_err(|e| AppError::new("STORAGE", &e.to_string()))?;
                }
                return Self::create_protected_new(path);
            }
            Err(e) => return Err(AppError::new("STORAGE", &e.to_string())),
            Ok(meta) if !meta.file_type().is_dir() => return Err(AppError::new("STORAGE", "Library path is not a directory")),
            Ok(_) => {}
        }
        Self::open_existing(path)
    }

    fn entry_exists(path: &Path) -> Result<bool, AppError> {
        match std::fs::symlink_metadata(path) {
            Ok(_) => Ok(true),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
            Err(e) => Err(AppError::new("STORAGE", &e.to_string())),
        }
    }

    /// Existing legacy root is authoritative; a genuinely new root receives a
    /// separate fresh library child. Existing/incomplete children fail closed.
    pub fn open_default_library(app_data: impl AsRef<Path>) -> Result<Self, AppError> {
        let root = app_data.as_ref();
        match std::fs::symlink_metadata(root) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                std::fs::create_dir_all(root).map_err(|e| AppError::new("STORAGE", &e.to_string()))?;
            }
            Err(e) => return Err(AppError::new("STORAGE", &e.to_string())),
            Ok(meta) if !meta.file_type().is_dir() => return Err(AppError::new("STORAGE", "Application data path is not a directory")),
            Ok(_) => {}
        }
        Self::open(Self::existing_default_library_path(root)?.unwrap_or_else(|| root.join("library")))
    }

    pub(crate) fn existing_default_library_path(root: &Path) -> Result<Option<PathBuf>, AppError> {
        for name in ["library.sqlite3", "library.sqlite3-wal", "library.sqlite3-shm", "library.sqlite3-journal", "media", ".library-v2.lock", ".library-incomplete"] {
            if Self::entry_exists(&root.join(name))? { return Ok(Some(root.to_path_buf())); }
        }
        let child = root.join("library");
        Ok(if Self::entry_exists(&child)? { Some(child) } else { None })
    }

    /// Open and validate the database structure. Media is verified as it is read.
    pub fn open_existing(path: impl AsRef<Path>) -> Result<Self, AppError> {
        let path = path.as_ref();
        if !std::fs::symlink_metadata(path).map_err(|e| AppError::new("STORAGE", &e.to_string()))?.file_type().is_dir()
            || !std::fs::symlink_metadata(path.join("library.sqlite3")).map_err(|e| AppError::new("STORAGE", &e.to_string()))?.file_type().is_file() {
            return Err(AppError::new("STORAGE", "Library or database is not a regular path"));
        }
        if Self::entry_exists(&path.join(".library-incomplete"))? {
            return Err(AppError::new("STORAGE", "Library creation or restore is incomplete"));
        }
        let version = Self::database_version(path)?;
        let lease = if version == 2 {
            Some(Arc::new(LibraryLease::acquire(path, false)?))
        } else { None };
        let repository = Arc::new(if let Some(lease) = &lease {
            SqliteRepository::open_protected(&path.join("library.sqlite3"), false, lease.clone())?
        } else {
            SqliteRepository::open_existing(&path.join("library.sqlite3"))?
        });
        let media = if let Some(lease) = &lease {
            MediaStore::open_existing_protected(path.join("media"), lease)?
        } else { MediaStore::open_existing(path.join("media"))? };
        let service_repository: Arc<dyn Repository> = repository.clone();
        Ok(Self {
            service: CoreService::new(service_repository),
            repository,
            media,
            path: std::fs::canonicalize(path).map_err(|e| AppError::new("STORAGE", &e.to_string()))?,
            lease,
            cleanup_ticket: Mutex::new(None),
            copy_ticket: Mutex::new(None),
            legacy_ticket: Mutex::new(None),
            backup_status: AtomicU8::new(BACKUP_IDLE),
            host_local_data: None,
            thumbnail_cache: None,
        })
    }

    /// Open existing storage and explicitly verify its archive and referenced media.
    pub fn open_existing_verified(path: impl AsRef<Path>) -> Result<Self, AppError> {
        let library = Self::open_existing(path)?;
        library.verify_all_references()?;
        Ok(library)
    }

    fn database_version(path: &Path) -> Result<i64, AppError> {
        let conn = rusqlite::Connection::open_with_flags(
            path.join("library.sqlite3"), rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        ).map_err(|e| AppError::new("STORAGE", &e.to_string()))?;
        conn.pragma_query_value(None, "user_version", |r| r.get(0))
            .map_err(|e| AppError::new("STORAGE", &e.to_string()))
    }

    /// Create a protected library only in a genuinely new directory. Failure
    /// leaves it for diagnosis. Never upgrade or modify an existing v1 library.
    pub fn create_protected_new(path: impl AsRef<Path>) -> Result<Self, AppError> {
        let path = path.as_ref();
        Self::create_protected(path, false)
    }

    fn create_protected(path: &Path, incomplete: bool) -> Result<Self, AppError> {
        std::fs::create_dir(path).map_err(|e| {
            let code = if e.kind() == std::io::ErrorKind::AlreadyExists { "RESTORE_TARGET_EXISTS" } else { "STORAGE" };
            AppError::new(code, &e.to_string())
        })?;
        Self::initialize_protected(path, incomplete)
    }

    /// Claim an existing empty directory without removing or replacing it.
    /// The exclusive marker arbitrates cooperating initializers; all existing
    /// entries, including hidden files and symlinks, make the target unavailable.
    fn create_protected_selected(path: &Path, incomplete: bool) -> Result<Self, AppError> {
        match std::fs::symlink_metadata(path) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Self::create_protected(path, incomplete),
            Err(e) => return Err(AppError::new("STORAGE", &e.to_string())),
            Ok(meta) if !meta.file_type().is_dir() => return Err(AppError::new("RESTORE_TARGET_EXISTS", "Target must be an empty regular directory")),
            Ok(_) => {}
        }
        if std::fs::read_dir(path).map_err(|e| AppError::new("STORAGE", &e.to_string()))?.next().transpose()
            .map_err(|e| AppError::new("STORAGE", &e.to_string()))?.is_some() {
            return Err(AppError::new("RESTORE_TARGET_EXISTS", "Target directory is not empty"));
        }
        Self::initialize_protected(path, incomplete)
    }

    fn initialize_protected(path: &Path, incomplete: bool) -> Result<Self, AppError> {
        let result = (|| {
        {
            use std::io::Write;
            let mut marker = std::fs::OpenOptions::new().write(true).create_new(true)
                .open(path.join(".library-incomplete")).map_err(|e| AppError::new("STORAGE", &e.to_string()))?;
            marker.write_all(b"incomplete").and_then(|_| marker.sync_all())
                .map_err(|e| AppError::new("STORAGE", &e.to_string()))?;
        }
        // Recheck after claiming the directory. A file introduced between the
        // initial emptiness check and our marker must never be opened as ours.
        for entry in std::fs::read_dir(path).map_err(|e| AppError::new("STORAGE", &e.to_string()))? {
            if entry.map_err(|e| AppError::new("STORAGE", &e.to_string()))?.file_name() != ".library-incomplete" {
                return Err(AppError::new("RESTORE_TARGET_EXISTS", "Target changed while it was being claimed"));
            }
        }
        let lease = Arc::new(LibraryLease::acquire(path, true)?);
        let media = MediaStore::new_protected(path.join("media"), &lease)?;
        let repository = Arc::new(SqliteRepository::open_protected(
            &path.join("library.sqlite3"), true, lease.clone(),
        )?);
        let service_repository: Arc<dyn Repository> = repository.clone();
        if !incomplete {
            std::fs::remove_file(path.join(".library-incomplete"))
                .map_err(|e| AppError::new("STORAGE", &e.to_string()))?;
        }
        Ok(Self {
            service: CoreService::new(service_repository), repository, media,
            path: std::fs::canonicalize(path).map_err(|e| AppError::new("STORAGE", &e.to_string()))?,
            lease: Some(lease),
            cleanup_ticket: Mutex::new(None),
            copy_ticket: Mutex::new(None),
            legacy_ticket: Mutex::new(None),
            backup_status: AtomicU8::new(BACKUP_IDLE),
            host_local_data: None,
            thumbnail_cache: None,
        })
        })();
        result.map_err(|e: AppError| {
            let mut error = AppError::new("RESTORE_INCOMPLETE", &format!("Creation at {} did not complete: {}", path.display(), e.message));
            error.path = Some(path.to_string_lossy().into_owned());
            error
        })
    }

    /// Does not require or alter an open library. Never opens an existing DB.
    pub fn create_at_selected_directory(path: &Path) -> Result<String, AppError> {
        let target = Self::selected_directory(path)?;
        let library = Self::create_protected_selected(&target, false)?;
        Ok(library.path.to_string_lossy().into_owned())
    }

    /// Restore through the same v1/v2 engine as the in-library workflow.
    /// Opening the completed destination is a separate device-host action.
    pub fn restore_at_selected_directory(backup: &Path, path: &Path) -> Result<crate::application::RestoreLibraryResult, AppError> {
        let target = Self::selected_directory(path)?;
        Self::restore_backup_file(backup, &target, false, true)
    }

    fn selected_directory(path: &Path) -> Result<PathBuf, AppError> {
        if !path.is_absolute() {
            return Err(AppError::new("RESTORE_INVALID_INPUT", "Target path must be absolute"));
        }
        let name = path.file_name().and_then(|name| name.to_str())
            .ok_or_else(|| AppError::new("RESTORE_INVALID_INPUT", "Choose an empty target directory"))?;
        Self::validate_restore_folder_name(name)?;
        let parent = std::fs::canonicalize(path.parent().ok_or_else(|| AppError::new("RESTORE_INVALID_INPUT", "Target has no parent"))?)
            .map_err(|e| AppError::new("RESTORE_INVALID_INPUT", &e.to_string()))?;
        if !parent.is_dir() { return Err(AppError::new("RESTORE_INVALID_INPUT", "Target parent must be an existing directory")); }
        Ok(parent.join(name))
    }

    fn validate_restore_folder_name(name: &str) -> Result<(), AppError> {
        let stem = name.split('.').next().unwrap_or("").to_ascii_uppercase();
        let reserved = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
            || (stem.len() == 4 && (stem.starts_with("COM") || stem.starts_with("LPT"))
                && matches!(stem.as_bytes()[3], b'1'..=b'9'));
        if name.is_empty() || name == "." || name == ".." || (name.ends_with(' ') || name.ends_with('.'))
            || name.chars().any(|c| c.is_control() || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')) || reserved {
            return Err(AppError::new("RESTORE_INVALID_INPUT", "Invalid folder name"));
        }
        Ok(())
    }

    pub fn restore_to_new_library(&self, input: crate::application::RestoreLibraryInput) -> Result<crate::application::RestoreLibraryResult, AppError> {
        let name = &input.folder_name;
        Self::validate_restore_folder_name(name)?;
        let parent = std::fs::canonicalize(&input.parent_path)
            .map_err(|e| AppError::new("RESTORE_INVALID_INPUT", &e.to_string()))?;
        if !parent.is_dir() || parent.starts_with(&self.path) {
            return Err(AppError::new("RESTORE_INVALID_INPUT", "Parent must be an existing directory outside the current library"));
        }
        let target = parent.join(name);
        Self::restore_backup_file(Path::new(&input.backup_path), &target, input.open_after_restore, false)
    }

    /// Read directly from the system picker, including non-seekable document
    /// providers. Only switch the host after this returns a complete library.
    pub fn import_mobile_stream(
        source: impl std::io::Read,
        path: &Path,
        phase: impl FnMut(ImportPhase) -> Result<(), AppError>,
    ) -> Result<Self, AppError> {
        let target = Self::selected_directory(path)?;
        let (library, _, _) = Self::restore_stream(source, &target, true, ImageValidation::OnAccess, phase)?;
        Ok(library)
    }

    fn restore_stream(
        mut source: impl std::io::Read,
        target: &Path,
        allow_empty: bool,
        validation: ImageValidation,
        mut phase: impl FnMut(ImportPhase) -> Result<(), AppError>,
    ) -> Result<(Self, u64, BackupFormat), AppError> {
        use crate::adapters::{backup_v2_stream, backup_v3_stream};
        use std::io::Read;
        phase(ImportPhase::Reading)?;
        // A pipe may return fewer bytes than the magic even with a large buffer.
        let mut prefix = Vec::with_capacity(backup_v3_stream::MAGIC.len());
        source.by_ref().take(backup_v3_stream::MAGIC.len() as u64).read_to_end(&mut prefix).map_err(|e| AppError::new("BACKUP", &format!("无法读取备份头：{e}")))?;
        let (format, skip) = if prefix.as_slice() == backup_v3_stream::MAGIC {
            (BackupFormat::V3, prefix.len())
        } else if prefix.as_slice() == backup_v2_stream::MAGIC {
            (BackupFormat::V2, prefix.len())
        } else {
            (BackupFormat::V1, 0)
        };
        let mut buffer = std::io::BufReader::with_capacity(512 * 1024, (&prefix[skip..]).chain(source));
        let reader = &mut buffer;
        let restored = if allow_empty { Self::create_protected_selected(target, true)? } else { Self::create_protected(target, true)? };
        let result = (|| {
            let mut count = 0usize;
            let mut publish = |reference: &MediaRef, bytes: &[u8]| {
                let _guard = restored.lease.as_ref().map(|lease| lease.enter()).transpose()?;
                restored.media.restore_verified_image(reference, bytes)?;
                count += 1;
                Ok(())
            };
            let (snapshot, revision, preferences, archive_binding, map_tools) = match format {
                BackupFormat::V1 => {
                    let (snapshot, revision) = crate::adapters::backup_v1_stream::restore_with_validation(reader, &mut publish, validation)?;
                    (snapshot, revision, Default::default(), None, Default::default())
                }
                BackupFormat::V2 => crate::adapters::backup_v2_stream::restore_with_validation(reader, target, &mut publish, validation)?,
                BackupFormat::V3 => crate::adapters::backup_v3_stream::restore(reader, target, validation)?,
            };
            phase(ImportPhase::Verifying)?;
            #[cfg(unix)]
            if count > 0 {
                std::fs::File::open(target.join("media")).and_then(|dir| dir.sync_all())
                    .map_err(|e| AppError::new("STORAGE", &format!("同步备份图片目录失败：{e}")))?;
            }
            crate::adapters::legacy_archive::verify_with_validation(target, archive_binding.as_deref(), validation)?;
            phase(ImportPhase::Saving)?;
            restored.repository.restore_streamed_snapshot(&snapshot, revision, validation)?;
            restored.repository.restore_initial_preferences(&preferences)?;
            restored.repository.restore_initial_map_tools(&map_tools)?;
            restored.repository.set_initial_archive_binding(archive_binding.as_deref())?;
            let (actual, actual_preferences) = restored.repository.load_complete()?;
            if validation == ImageValidation::OnAccess {
                // V1/V2/V3 already matched every reference, including map-tool
                // attachments, against the checked bytes in this private tree.
                if restored.repository.archive_binding()? != archive_binding {
                    return Err(AppError::new("BACKUP", "Restored archive binding differs"));
                }
            } else if format == BackupFormat::V3 {
                // Ordinary snapshot media is decoded in the repository commit.
                // Canvas and note attachments have their own persistence path.
                for media in map_tools.values().flat_map(|state| state.data.media_refs()) {
                    restored.media.read(media)?;
                }
            } else if restored.media.inventory()?.complete.len() != count {
                return Err(AppError::new("BACKUP", "Restored media count differs from backup"));
            }
            if actual.revision != revision || actual.snapshot != snapshot || actual_preferences != preferences
                || restored.repository.load_all_map_tools()? != map_tools {
                return Err(AppError::new("BACKUP", "Restored library differs from backup"));
            }
            phase(ImportPhase::Finishing)?;
            std::fs::remove_file(target.join(".library-incomplete"))
                .map_err(|e| AppError::new("STORAGE", &e.to_string()))?;
            Ok(revision)
        })();
        let revision = result.map_err(|e: AppError| {
            if validation == ImageValidation::OnAccess { return e; }
            let mut error = AppError::new("RESTORE_INCOMPLETE", &format!("Restore created {} but did not complete: {}", target.display(), e.message));
            error.path = Some(target.to_string_lossy().into_owned());
            error
        })?;
        Ok((restored, revision, format))
    }

    fn restore_backup_file(backup: &Path, target: &Path, open_after: bool, allow_empty: bool) -> Result<crate::application::RestoreLibraryResult, AppError> {
        use crate::application::{RestoreLibraryResult, RestoreLaunchStatus};
        let file = std::fs::File::open(backup)
            .map_err(|e| AppError::new("RESTORE_INVALID_INPUT", &e.to_string()))?;
        let (restored, revision, format) = Self::restore_stream(file, target, allow_empty, ImageValidation::Decode, |_| Ok(()))?;
        drop(restored);
        let (launch_status, launch_error) = if open_after {
            match std::env::current_exe().and_then(|exe| std::process::Command::new(exe)
                .env("CS2_TACTICS_DATA_DIR", target).env("CS2_TACTICS_EXISTING_ONLY", "1").env_remove("CS2_TACTICS_REMEMBER_OPENED_LIBRARY").spawn()) {
                Ok(_) => (RestoreLaunchStatus::Requested, None),
                Err(e) => (RestoreLaunchStatus::Failed, Some(e.to_string())),
            }
        } else { (RestoreLaunchStatus::NotRequested, None) };
        Ok(RestoreLibraryResult { target_path: target.to_string_lossy().into_owned(), revision, launch_status, launch_error,
            warning: if format == BackupFormat::V1 { Some("This legacy backup contains only media referenced when it was made; unreferenced media was not included.".into()) } else { None } })
    }

    /// Supply the actual Tauri-resolved host profile directory before sharing
    /// this instance with UI; never infer host-owned data from a generic name.
    pub(crate) fn set_host_local_data(&mut self, path: &Path) -> Result<(), AppError> {
        self.host_local_data = match std::fs::canonicalize(path) {
            Ok(path) => Some(path),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(e) => return Err(AppError::new("STORAGE", &e.to_string())),
        };
        Ok(())
    }
    fn excluded_host_entries(&self, source: &Path) -> Result<Vec<String>, AppError> {
        if cfg!(target_os = "windows") && self.host_local_data.as_deref() == Some(source)
            && Self::entry_exists(&source.join("EBWebView"))? {
            Ok(vec!["EBWebView".into()])
        } else { Ok(Vec::new()) }
    }

    pub(crate) fn path(&self) -> &Path {
        &self.path
    }

    pub(crate) fn verify_all_references(&self) -> Result<(), AppError> {
        let _guard = self.lease.as_ref().map(|lease| lease.enter()).transpose()?;
        if Self::entry_exists(&self.path.join(".library-incomplete"))? {
            return Err(AppError::new("STORAGE", "Library is incomplete"));
        }
        let inspected: std::collections::BTreeMap<String, MediaRef> = if self.lease.is_some() {
            crate::adapters::legacy_archive::verify(&self.path, self.repository.archive_binding()?.as_deref())?
                .map(|(source,_)| crate::adapters::legacy_archive::targets(&source).into_values()
                    .map(|media|(media.hash.clone(),media)).collect()).unwrap_or_default()
        } else { Default::default() };
        let snapshot = self.repository.load()?;
        let map_tools = self.repository.load_all_map_tools()?;
        map_tools::validate_library(&snapshot.snapshot, &map_tools)?;
        for reference in map_tools::library_media_refs(&snapshot.snapshot, &map_tools)?.values() {
            if inspected.get(&reference.hash) == Some(reference) {
                self.media.verify_previously_inspected(reference)?;
            } else { self.media.read(reference)?; }
        }
        Ok(())
    }
    /// Write a consistent copy of this library's database to `dest` (used before app updates).
    pub fn snapshot_database(&self, dest: &Path) -> Result<(), AppError> {
        self.repository.snapshot_to(dest)
    }
    pub fn library_info(&self) -> Result<crate::application::media_cleanup::LibraryInfo, AppError> {
        use crate::application::media_cleanup::{Capability, LibraryInfo};
        let _guard = self.lease.as_ref().map(|lease| lease.enter()).transpose()?;
        let protected = self.lease.is_some();
        let cleanup_reason = if !protected {
            Some("Copy this v1 library to a new v2 directory to enable cleanup".into())
        } else if Self::entry_exists(&self.path.join("legacy-extras"))? {
            Some("Preserved legacy files may contain unknown media references".into())
        } else if let Err(e) = crate::adapters::migration::ensure_known_library_root(&self.path) {
            Some(e.message)
        } else {
            match self.media.inventory() {
                Ok(inventory) if inventory.protected.is_empty() => None,
                Ok(_) => Some("Protected or unrecognized media entries require attention".into()),
                Err(e) => Some(e.message),
            }
        };
        let backup_reason = if !protected {
            Some("Copy this v1 library to a new v2 directory for a complete backup".into())
        } else {
            crate::adapters::backup_v2_stream::can_archive(self.repository.as_ref(), &self.media, &self.path).err().map(|e| e.message)
        };
        Ok(LibraryInfo { path: self.path.to_string_lossy().into_owned(), version: if protected { 2 } else { 1 },
            cleanup: Capability { available: cleanup_reason.is_none(), reason: cleanup_reason },
            complete_backup: Capability { available: backup_reason.is_none(), reason: backup_reason } })
    }
    /// Return the display metadata without enumerating or decoding media.
    pub fn library_summary(&self) -> Result<crate::application::media_cleanup::LibraryInfo, AppError> {
        use crate::application::media_cleanup::{Capability, LibraryInfo};
        let protected = self.lease.is_some();
        let cleanup_reason = if !protected {
            Some("Copy this v1 library to a new v2 directory to enable cleanup".into())
        } else if Self::entry_exists(&self.path.join("legacy-extras"))? {
            Some("Preserved legacy files may contain unknown media references".into())
        } else {
            None
        };
        Ok(LibraryInfo {
            path: self.path.to_string_lossy().into_owned(),
            version: if protected { 2 } else { 1 },
            cleanup: Capability { available: cleanup_reason.is_none(), reason: cleanup_reason },
            complete_backup: Capability {
                available: protected,
                reason: (!protected).then(|| "Copy this v1 library to a new v2 directory for a complete backup".into()),
            },
        })
    }
    pub fn settings_catalog(&self) -> Result<crate::application::library_settings::SettingsCatalog, AppError> {
        self.repository.settings_catalog()
    }
    pub fn settings_points(&self, map_id: &str) -> Result<Vec<crate::application::library_settings::SettingsPoint>, AppError> {
        self.repository.settings_points(map_id)
    }
    pub fn open_existing_library(&self, input: crate::application::media_cleanup::OpenLibraryInput)
        -> Result<crate::application::media_cleanup::OpenLibraryResult, AppError> {
        use crate::application::{media_cleanup::OpenLibraryResult, RestoreLaunchStatus};
        let target = std::fs::canonicalize(&input.path).map_err(|e| AppError::new("STORAGE", &e.to_string()))?;
        if target == self.path { return Err(AppError::new("INVALID_INPUT", "This library is already open")); }
        drop(Self::open_existing(&target)?);
        let (launch_status, launch_error) = match std::env::current_exe().and_then(|exe| std::process::Command::new(exe)
            .env("CS2_TACTICS_DATA_DIR", &target).env("CS2_TACTICS_EXISTING_ONLY", "1").env_remove("CS2_TACTICS_REMEMBER_OPENED_LIBRARY").spawn()) {
                Ok(_) => (RestoreLaunchStatus::Requested, None),
                Err(e) => (RestoreLaunchStatus::Failed, Some(e.to_string())),
            };
        Ok(OpenLibraryResult { target_path: target.to_string_lossy().into_owned(), launch_status, launch_error })
    }

    pub fn preview_copy_v1_library(&self, input: crate::application::media_cleanup::PreviewCopyV1Input)
        -> Result<crate::application::media_cleanup::PreviewCopyV1Result, AppError> {
        use crate::application::media_cleanup::PreviewCopyV1Result;
        use crate::adapters::migration::{self, Entry};
        if !input.source_writers_stopped { return Err(AppError::new("MIGRATION", "Confirm that source writers are stopped")); }
        let source = std::fs::canonicalize(input.source_path).map_err(|e| AppError::new("MIGRATION", &e.to_string()))?;
        let (state, map_tools) = SqliteRepository::read_v1_source(&source.join("library.sqlite3"))?;
        let excluded_paths = self.excluded_host_entries(&source)?;
        let manifest = migration::inventory(&source, &excluded_paths)?;
        let mut total_bytes = 0u64;
        let mut file_count = 0usize;
        for entry in manifest.values() {
            if let Entry::File { bytes, .. } = entry {
                total_bytes = total_bytes.checked_add(*bytes).ok_or_else(|| AppError::new("MIGRATION", "Source size overflow"))?;
                file_count += 1;
            }
        }
        let has_legacy_extras = manifest.keys().any(|path| !path.starts_with("media"));
        let mut random = [0u8; 32];
        getrandom::fill(&mut random).map_err(|e| AppError::new("MIGRATION", &e.to_string()))?;
        let token: String = random.iter().map(|b| format!("{b:02x}")).collect();
        let preview = PreviewCopyV1Result { token: token.clone(), revision: state.revision, file_count, total_bytes, has_legacy_extras, excluded_paths: excluded_paths.clone() };
        *self.copy_ticket.lock().map_err(|e| AppError::new("INTERNAL", &e.to_string()))? = Some(CopyTicket { token, source, state, map_tools, manifest, excluded_paths, issued: Instant::now() });
        Ok(preview)
    }

    /// Copy an idle v1 source into an independent protected v2 destination.
    /// User confirmation is an operational precondition, not a claim that an
    /// arbitrary external process cannot race these checks.
    pub fn copy_v1_to_new_library(&self, input: crate::application::media_cleanup::CopyV1LibraryInput)
        -> Result<crate::application::media_cleanup::CopyV1LibraryResult, AppError> {
        use crate::adapters::migration;
        use crate::application::media_cleanup::CopyV1LibraryResult;
        if !input.source_writers_stopped {
            return Err(AppError::new("MIGRATION", "Confirm that source writers are stopped"));
        }
        let source = std::fs::canonicalize(&input.source_path)
            .map_err(|e| AppError::new("MIGRATION", &e.to_string()))?;
        let target = PathBuf::from(&input.target_path);
        let parent = target.parent().ok_or_else(|| AppError::new("MIGRATION", "Target needs a parent"))?;
        let parent = std::fs::canonicalize(parent).map_err(|e| AppError::new("MIGRATION", &e.to_string()))?;
        if parent.starts_with(&source) || parent.starts_with(&self.path) || (source.starts_with(&self.path) && source != self.path) {
            return Err(AppError::new("MIGRATION", "Invalid source or target location"));
        }
        let name = target.file_name().ok_or_else(|| AppError::new("MIGRATION", "Invalid target name"))?;
        let target = parent.join(name);
        let ticket = self.copy_ticket.lock().map_err(|e| AppError::new("INTERNAL", &e.to_string()))?.take()
            .ok_or_else(|| AppError::new("STALE_PREVIEW", "Copy preview expired"))?;
        if ticket.token != input.preview_token || ticket.source != source || ticket.issued.elapsed() > Duration::from_secs(300) {
            return Err(AppError::new("STALE_PREVIEW", "Copy preview changed or expired"));
        }
        let (before, map_tools) = SqliteRepository::read_v1_source(&source.join("library.sqlite3"))?;
        let manifest = migration::inventory(&source, &ticket.excluded_paths)?;
        if before.revision != ticket.state.revision || before.snapshot != ticket.state.snapshot || map_tools != ticket.map_tools || manifest != ticket.manifest {
            return Err(AppError::new("STALE_PREVIEW", "Source changed since preview"));
        }
        let copied = Self::create_protected(&target, true)?;
        let result = (|| {
            migration::copy(&source, &target, &manifest)?;
            let (after, after_tools) = SqliteRepository::read_v1_source(&source.join("library.sqlite3"))?;
            if before.revision != after.revision || before.snapshot != after.snapshot || map_tools != after_tools || migration::inventory(&source, &ticket.excluded_paths)? != manifest {
                return Err(AppError::new("MIGRATION", "Source changed during copying"));
            }
            for reference in map_tools::library_media_refs(&before.snapshot, &map_tools)?.values() {
                copied.media.read(reference)?;
            }
            copied.repository.restore_protected_initial(&before.snapshot, before.revision)?;
            copied.repository.restore_initial_map_tools(&map_tools)?;
            let actual = copied.repository.load()?;
            if actual.revision != before.revision || actual.snapshot != before.snapshot || copied.repository.load_all_map_tools()? != map_tools {
                return Err(AppError::new("MIGRATION", "Copied database differs from source"));
            }
            std::fs::remove_file(target.join(".library-incomplete"))
                .map_err(|e| AppError::new("MIGRATION", &e.to_string()))?;
            Ok(())
        })();
        if let Err(e) = result {
            return Err(AppError::new("MIGRATION_INCOMPLETE", &format!("Copy created {} but did not complete: {}", target.display(), e.message)));
        }
        Ok(CopyV1LibraryResult { target_path: target.to_string_lossy().into_owned(), revision: before.revision,
            file_count: manifest.values().filter(|entry| matches!(entry, migration::Entry::File { .. })).count() })
    }

    /// Preview and confirmation share the library's protected resource gate.
    pub(crate) fn preview_cleanup(&self) -> Result<crate::application::media_cleanup::CleanupPreview, AppError> {
        use crate::application::media_cleanup::CleanupPreview;
        let lease = self.lease.as_ref().ok_or_else(|| AppError::new("UNSUPPORTED", "Cleanup requires a protected library"))?;
        let _guard = lease.enter()?;
        if Self::entry_exists(&self.path.join("legacy-extras"))? {
            return Err(AppError::new("MEDIA", "Preserved legacy files may contain unknown references"));
        }
        crate::adapters::migration::ensure_known_library_root(&self.path)?;
        let state = self.repository.load()?;
        let map_tools = self.repository.load_all_map_tools()?;
        map_tools::validate_library(&state.snapshot, &map_tools)?;
        let refs = map_tools::library_media_refs(&state.snapshot, &map_tools)?;
        let inventory = self.media.inventory()?;
        if !inventory.protected.is_empty() { return Err(AppError::new("MEDIA", "Protected media require attention")); }
        let candidates: Vec<MediaRef> = inventory.complete.iter().filter(|m| !refs.contains_key(&m.hash)).cloned().collect();
        let mut nonce = [0u8; 32];
        getrandom::fill(&mut nonce).map_err(|e| AppError::new("MEDIA", &e.to_string()))?;
        let token: String = nonce.iter().map(|b| format!("{b:02x}")).collect();
        let preview = CleanupPreview { token: token.clone(), revision: state.revision, candidates: candidates.clone() };
        *self.cleanup_ticket.lock().map_err(|e| AppError::new("INTERNAL", &e.to_string()))? = Some(CleanupTicket {
            token, revision: state.revision, inventory: inventory.complete, candidates, issued: Instant::now(),
        });
        Ok(preview)
    }
    pub(crate) fn confirm_cleanup(&self, input: crate::application::media_cleanup::CleanupInput)
        -> Result<crate::application::media_cleanup::CleanupResult, AppError> {
        use crate::application::media_cleanup::CleanupResult;
        use std::collections::BTreeSet;
        let lease = self.lease.as_ref().ok_or_else(|| AppError::new("UNSUPPORTED", "Cleanup requires a protected library"))?;
        let _guard = lease.enter()?;
        let ticket = self.cleanup_ticket.lock().map_err(|e| AppError::new("INTERNAL", &e.to_string()))?
            .take().ok_or_else(|| AppError::new("STALE_PREVIEW", "Cleanup preview expired"))?;
        let stale = || AppError::new("STALE_PREVIEW", "Cleanup preview changed or expired");
        if ticket.token != input.token || ticket.issued.elapsed() > Duration::from_secs(300) { return Err(stale()); }
        let selected: BTreeSet<_> = input.hashes.iter().cloned().collect();
        if selected.is_empty() || selected.len() != input.hashes.len()
            || selected.iter().any(|hash| !ticket.candidates.iter().any(|m| &m.hash == hash)) { return Err(stale()); }
        if Self::entry_exists(&self.path.join("legacy-extras")).unwrap_or(true) || crate::adapters::migration::ensure_known_library_root(&self.path).is_err() { return Err(stale()); }
        let state = self.repository.load()?;
        let map_tools = self.repository.load_all_map_tools()?;
        map_tools::validate_library(&state.snapshot, &map_tools)?;
        let refs = map_tools::library_media_refs(&state.snapshot, &map_tools)?;
        let inventory = self.media.inventory()?;
        if state.revision != ticket.revision || !inventory.protected.is_empty() || inventory.complete != ticket.inventory
            || selected.iter().any(|h| refs.contains_key(h)) { return Err(stale()); }
        let mut result = CleanupResult { deleted: Vec::new(), failed: Vec::new() };
        for media in ticket.candidates.iter().filter(|m| selected.contains(&m.hash)) {
            match self.media.remove_verified(media) {
                Ok(()) => result.deleted.push(media.hash.clone()),
                Err(error) => result.failed.push(crate::application::media_cleanup::CleanupFailure { hash: media.hash.clone(), error }),
            }
        }
        Ok(result)
    }

    pub fn service(&self) -> &CoreService<Arc<dyn Repository>> {
        &self.service
    }
    pub fn map_tools(&self, map_id: &str) -> Result<VersionedMapTools, AppError> {
        self.repository.map_tools(map_id)
    }
    pub fn save_map_tools(&self, input: SaveMapToolsInput) -> Result<VersionedMapTools, AppError> {
        self.repository.save_map_tools(input, &self.media)
    }
    pub fn import_image(&self, path: &Path) -> Result<MediaRef, AppError> {
        let _guard = self.lease.as_ref().map(|lease| lease.enter()).transpose()?;
        self.media.import_path_with_mode(path, self.image_import_mode()?)
    }
    pub fn import_image_bytes(&self, bytes: &[u8]) -> Result<MediaRef, AppError> {
        if bytes.is_empty() || bytes.len() > 20 * 1024 * 1024 {
            return Err(AppError::new("INVALID_INPUT", "Image exceeds limit"));
        }
        let _guard = self.lease.as_ref().map(|lease| lease.enter()).transpose()?;
        self.media.import_bytes_with_mode(bytes, self.image_import_mode()?)
    }
    fn image_import_mode(&self) -> Result<crate::application::preferences::ImageImportMode, AppError> {
        if self.lease.is_none() { return Ok(Default::default()); }
        Ok(self.service.library_preferences()?.preferences.image_import_mode.unwrap_or_default())
    }
    pub fn import_image_paths(&self, input: crate::application::image_import::PathImageBatch)
        -> Result<Vec<crate::application::image_import::ImageImportResult>, AppError> {
        use crate::application::image_import::ImageImportResult;
        use std::{collections::BTreeSet, io::Read};
        const ITEM: u64 = 20 * 1024 * 1024;
        const TOTAL: u64 = 100 * 1024 * 1024;
        if input.items.is_empty() || input.items.len() > 20 { return Err(AppError::new("INVALID_INPUT", "Image batch size exceeds limit")); }
        let mut ids = BTreeSet::new();
        if input.items.iter().any(|item| item.client_id.is_empty() || !ids.insert(item.client_id.clone())) {
            return Err(AppError::new("INVALID_INPUT", "Image batch identifiers must be unique"));
        }
        let _guard = self.lease.as_ref().map(|lease| lease.enter()).transpose()?;
        let mode = self.image_import_mode()?;
        let mut pending = Vec::new();
        let mut total = 0u64;
        for item in input.items {
            let result = (|| {
                let file = std::fs::File::open(&item.path).map_err(|e| AppError::new("MEDIA", &e.to_string()))?;
                let mut bytes = Vec::new();
                file.take(ITEM + 1).read_to_end(&mut bytes).map_err(|e| AppError::new("MEDIA", &e.to_string()))?;
                Ok::<_, AppError>(bytes)
            })();
            if let Ok(bytes) = &result {
                if bytes.len() as u64 > ITEM { return Err(AppError::new("INVALID_INPUT", "Image exceeds batch limit")); }
                total += bytes.len() as u64;
                if total > TOTAL { return Err(AppError::new("INVALID_INPUT", "Image batch exceeds total limit")); }
            }
            pending.push((item.client_id, result));
        }
        Ok(pending.into_iter().map(|(client_id, data)| {
            match data.and_then(|bytes| self.media.import_bytes_with_mode(&bytes, mode)) {
                Ok(media) => ImageImportResult { client_id, media: Some(media), error: None },
                Err(error) => ImageImportResult { client_id, media: None, error: Some(error) },
            }
        }).collect())
    }
    /// Host-only configuration; cache failure must never prevent a library from opening.
    pub fn set_thumbnail_cache_dir(&mut self, root: &Path) -> Result<(), AppError> {
        self.thumbnail_cache = None;
        if !root.is_absolute() || root.starts_with(&self.path)
            || root.components().any(|part| matches!(part, std::path::Component::ParentDir)) {
            return Err(AppError::new("INVALID_INPUT", "Thumbnail cache must be outside the library"));
        }
        let mut ancestor = root;
        loop {
            match std::fs::canonicalize(ancestor) {
                Ok(path) => {
                    if path.starts_with(&self.path) {
                        return Err(AppError::new("INVALID_INPUT", "Thumbnail cache must be outside the library"));
                    }
                    break;
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                    ancestor = ancestor.parent().ok_or_else(|| AppError::new("INVALID_INPUT", "Invalid cache directory"))?;
                }
                Err(error) => return Err(AppError::new("STORAGE", &error.to_string())),
            }
        }
        std::fs::create_dir_all(root).map_err(|error| AppError::new("STORAGE", &error.to_string()))?;
        let root = std::fs::canonicalize(root).map_err(|error| AppError::new("STORAGE", &error.to_string()))?;
        if root.starts_with(&self.path) {
            return Err(AppError::new("INVALID_INPUT", "Thumbnail cache must be outside the library"));
        }
        self.thumbnail_cache = Some(ThumbnailCache::open(&root).map_err(|error| AppError::new("STORAGE", &error.to_string()))?);
        Ok(())
    }
    #[cfg(any(test, target_os = "android"))]
    pub(crate) fn display_bytes(&self, media: &MediaRef) -> Result<Vec<u8>, AppError> {
        let _guard = self.lease.as_ref().map(|lease| lease.enter()).transpose()?;
        self.media.thumbnail_source(media)
    }
    pub fn preview_image(&self, media: &MediaRef) -> Result<String, AppError> {
        let _guard = self.lease.as_ref().map(|lease| lease.enter()).transpose()?;
        self.media.thumbnail_data_uri(media, self.thumbnail_cache.as_ref())
    }
    pub fn read_image(&self, media: &MediaRef) -> Result<String, AppError> {
        let _guard = self.lease.as_ref().map(|lease| lease.enter()).transpose()?;
        self.media.data_uri(media)
    }
    pub fn export_backup(&self, path: &Path) -> Result<(), AppError> {
        let lease = self.lease.as_ref().ok_or_else(|| AppError::new("BACKUP_REQUIRES_COPY", "Complete backup requires copying this v1 library to a protected v2 directory first"))?;
        let name = path.file_name().ok_or_else(|| AppError::new("BACKUP", "请为备份指定文件名。"))?;
        let parent = path.parent().ok_or_else(|| AppError::new("BACKUP", "请选择备份的保存目录。"))?;
        let parent = std::fs::canonicalize(parent).map_err(|e| AppError::new("BACKUP", &format!("无法访问备份保存目录：{e}")))?;
        if parent.starts_with(&self.path) { return Err(AppError::new("BACKUP", "请将备份保存到资料库目录之外。")); }
        let path = parent.join(name);
        if Self::entry_exists(&path)? {
            return Err(crate::adapters::backup_v3_stream::destination_exists());
        }
        self.backup_status.compare_exchange(BACKUP_IDLE, BACKUP_RUNNING, Ordering::AcqRel, Ordering::Acquire)
            .map_err(|_| AppError::new("BUSY", "Backup is already running"))?;
        let _backup = BackupGuard(&self.backup_status);
        let _guard = lease.enter()?;
        crate::adapters::backup_v3_stream::export(
            self.repository.as_ref(), &self.path, &path,
            || if self.backup_status.load(Ordering::Acquire) == BACKUP_CANCELLED { Err(backup_cancelled()) } else { Ok(()) },
            || self.backup_status.compare_exchange(BACKUP_RUNNING, BACKUP_PUBLISHING, Ordering::AcqRel, Ordering::Acquire)
                .map(|_| ()).map_err(|_| backup_cancelled()),
        )
    }

    pub fn cancel_backup(&self) -> bool {
        self.backup_status.compare_exchange(BACKUP_RUNNING, BACKUP_CANCELLED, Ordering::AcqRel, Ordering::Acquire).is_ok()
    }
}

#[cfg(test)]
mod protected_media_tests {
    use super::*;
    use crate::{application::{media_cleanup::CleanupInput, ports::Repository}, domain::model::GameMap};
    use std::sync::atomic::{AtomicUsize, Ordering};
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    fn new_path() -> PathBuf {
        std::env::temp_dir().join(format!("cs2-protected-runtime-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)))
    }

    #[test]
    fn v3_cancellation_discards_the_temporary_backup_and_allows_retry() {
        let test = tempfile::tempdir().unwrap();
        let library = LocalLibrary::create_protected_new(&test.path().join("library")).unwrap();
        let target = test.path().join("backup.cs2backup");
        let gate = library.lease.as_ref().unwrap().enter().unwrap();
        std::thread::scope(|scope| {
            let job = scope.spawn(|| library.export_backup(&target));
            let deadline = Instant::now() + Duration::from_secs(10);
            while library.backup_status.load(Ordering::Acquire) == BACKUP_IDLE && Instant::now() < deadline {
                std::thread::yield_now();
            }
            let accepted = library.cancel_backup();
            drop(gate);
            let outcome = job.join().unwrap();
            assert!(accepted);
            assert_eq!(outcome.unwrap_err().code, "BACKUP_CANCELLED");
        });
        assert!(!target.exists());
        assert_eq!(std::fs::read_dir(test.path()).unwrap().count(), 1);
        library.export_backup(&target).unwrap();
        let before = std::fs::read(&target).unwrap();
        assert_eq!(library.export_backup(&target).unwrap_err().code, "BACKUP_DESTINATION_EXISTS");
        assert_eq!(std::fs::read(&target).unwrap(), before);
    }

    #[test]
    fn v3_preserves_a_destination_created_during_export() {
        let test = tempfile::tempdir().unwrap();
        let library = LocalLibrary::create_protected_new(&test.path().join("library")).unwrap();
        let target = test.path().join("备份.cs2backup");
        let _guard = library.lease.as_ref().unwrap().enter().unwrap();
        let result = crate::adapters::backup_v3_stream::export(
            library.repository.as_ref(), &library.path, &target,
            || Ok(()),
            || { std::fs::write(&target, b"existing backup").unwrap(); Ok(()) },
        );
        assert_eq!(result.unwrap_err().code, "BACKUP_DESTINATION_EXISTS");
        assert_eq!(std::fs::read(&target).unwrap(), b"existing backup");
        assert_eq!(std::fs::read_dir(test.path()).unwrap().count(), 2);
    }

    #[test]
    fn v3_checksum_corruption_keeps_restore_unpublished() {
        let test = tempfile::tempdir().unwrap();
        let library = LocalLibrary::create_protected_new(&test.path().join("library")).unwrap();
        let archive = test.path().join("backup.cs2backup");
        std::fs::write(library.path.join("media/opaque.txt"), b"complete backup bytes").unwrap();
        library.export_backup(&archive).unwrap();
        let mut bytes = std::fs::read(&archive).unwrap();
        assert!(bytes.starts_with(crate::adapters::backup_v3_stream::MAGIC));
        let payload = bytes.windows(b"complete backup bytes".len()).position(|value| value == b"complete backup bytes").unwrap();
        bytes[payload] ^= 1;
        std::fs::write(&archive, bytes).unwrap();
        let restored = test.path().join("restored");
        let error = LocalLibrary::restore_at_selected_directory(&archive, &restored).unwrap_err();
        assert_eq!(error.code, "RESTORE_INCOMPLETE");
        assert!(restored.join(".library-incomplete").is_file());
        assert!(LocalLibrary::open_existing(&restored).is_err());
    }

    #[test]
    fn previous_streaming_backup_still_restores_in_the_new_runtime() {
        let test = tempfile::tempdir().unwrap();
        let library = LocalLibrary::create_protected_new(&test.path().join("library")).unwrap();
        let v2 = test.path().join("old.cs2backup");
        std::fs::create_dir_all(library.path.join("media/notes/empty")).unwrap();
        std::fs::write(library.path.join("media/notes/original.txt"), b"old backup bytes").unwrap();
        {
            let _gate = library.lease.as_ref().unwrap().enter().unwrap();
            crate::adapters::backup_v2_stream::export(library.repository.as_ref(), &library.media, &library.path, &v2).unwrap();
        }
        let restored = test.path().join("restored");
        LocalLibrary::restore_at_selected_directory(&v2, &restored).unwrap();
        assert!(restored.join("media/notes/empty").is_dir());
        assert_eq!(std::fs::read(restored.join("media/notes/original.txt")).unwrap(), b"old backup bytes");
    }
    #[test]
    fn protected_library_requires_preferences_capability() {
        let root = new_path();
        let library = LocalLibrary::create_protected_new(&root).unwrap();
        drop(library);
        let conn = rusqlite::Connection::open(root.join("library.sqlite3")).unwrap();
        conn.execute("DROP TABLE library_preferences", []).unwrap();
        drop(conn);
        let error = match LocalLibrary::open_existing_verified(&root) { Ok(_) => panic!("missing capability accepted"), Err(e) => e };
        assert!(error.message.contains("preferences capability"));
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn ordinary_open_defers_media_checks_to_reads() {
        let root = new_path();
        let library = LocalLibrary::create_protected_new(&root).unwrap();
        let mut png = std::io::Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(2, 3).write_to(&mut png, image::ImageFormat::Png).unwrap();
        let background = library.import_image_bytes(&png.into_inner()).unwrap();
        let mut state = library.repository.load().unwrap();
        state.snapshot.maps.push(GameMap {
            id: "map".into(), name: "Map".into(), reference_id: "ref".into(),
            background: Some(background.clone()), reference_width: None, reference_height: None,
        });
        library.repository.commit(state.revision, &state.snapshot).unwrap();
        drop(library);

        assert!(LocalLibrary::open_existing_verified(&root).is_ok());
        std::fs::remove_file(root.join("media").join(format!("{}.{}", background.hash, background.ext))).unwrap();
        let reopened = LocalLibrary::open_existing(&root).unwrap();
        assert_eq!(reopened.service.library_state(None, None).unwrap().maps.len(), 1);
        assert!(reopened.read_image(&background).is_err());
        assert!(reopened.preview_image(&background).is_err());
        drop(reopened);
        assert!(LocalLibrary::open_existing_verified(&root).is_err());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn cleanup_preview_rejects_a_new_reference() {
        let root = new_path();
        let library = LocalLibrary::create_protected_new(&root).unwrap();
        assert!(MediaStore::open_existing(root.join("media")).is_err());
        assert!(MediaStore::new(root.join("media")).is_err());
        let mut png = std::io::Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(2, 3).write_to(&mut png, image::ImageFormat::Png).unwrap();
        let image = library.import_image_bytes(&png.into_inner()).unwrap();
        let preview = library.preview_cleanup().unwrap();
        let mut state = library.repository.load().unwrap();
        state.snapshot.maps.push(GameMap { id: "map".into(), name: "Map".into(), reference_id: "ref".into(), background: Some(image.clone()), reference_width: None, reference_height: None });
        library.repository.commit(state.revision, &state.snapshot).unwrap();
        let error = library.confirm_cleanup(CleanupInput { token: preview.token, hashes: vec![image.hash.clone()] }).unwrap_err();
        assert_eq!(error.code, "STALE_PREVIEW");
        assert!(library.media.read(&image).is_ok());
        drop(library);
        std::fs::remove_dir_all(root).unwrap();
    }

    fn seed_map_tools(repository: &SqliteRepository) -> u64 {
        let mut state = repository.load().unwrap();
        for id in ["map", "other"] {
            state.snapshot.maps.push(GameMap { id: id.into(), name: id.into(), reference_id: "ref".into(), background: None, reference_width: None, reference_height: None });
        }
        state.snapshot.tags.push(serde_json::from_value(serde_json::json!({"id": "tag", "name": "Tag", "dimension": "custom"})).unwrap());
        repository.commit(state.revision, &state.snapshot).unwrap().revision
    }

    #[test]
    fn map_tools_survive_reopen_backup_restore_and_protect_media() {
        let root = new_path();
        let library = LocalLibrary::create_protected_new(&root).unwrap();
        let library_revision = seed_map_tools(&library.repository);
        assert_eq!(library.map_tools("map").unwrap(), Default::default());
        let mut png = std::io::Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(2, 3).write_to(&mut png, image::ImageFormat::Png).unwrap();
        let image = library.import_image_bytes(&png.into_inner()).unwrap();
        let stale_cleanup = library.preview_cleanup().unwrap();
        let input: SaveMapToolsInput = serde_json::from_value(serde_json::json!({
            "mapId": "map", "expectedRevision": 0, "data": {
                "wallbangs": [{"id":"w", "title":"穿点", "attack":{"x":0.1,"y":0.2}, "target":{"x":0.3,"y":0.4}, "text":""}],
                "annotations": [{"id":"a", "kind":"text", "points":[{"x":0.5,"y":0.5}], "color":"#123456", "width":0.003, "text":"标记"}],
                "notes": [{"id":"n", "title":"笔记", "text":"内容", "tagIds":["tag"], "coordinate":{"x":0.5,"y":0.5},
                    "attachments":[{"media":image, "purpose":"image", "label":null}],
                    "video":{"kind":"local", "url":null, "file":r"D:\clips\demo.mp4", "start":null, "end":null, "title":null}}]
            }
        })).unwrap();
        let mut missing_image = input.clone();
        missing_image.data.notes[0].attachments[0].media.hash = "f".repeat(64);
        assert!(library.save_map_tools(missing_image).is_err());
        assert_eq!(library.map_tools("map").unwrap().revision, 0);
        let saved = library.save_map_tools(input.clone()).unwrap();
        assert_eq!(saved.revision, 1);
        assert_eq!(library.save_map_tools(input).unwrap_err().code, "CONFLICT");
        assert_eq!(library.map_tools("other").unwrap(), Default::default());
        assert_eq!(library.repository.load().unwrap().revision, library_revision);
        assert_eq!(library.confirm_cleanup(CleanupInput { token: stale_cleanup.token, hashes: vec![image.hash.clone()] }).unwrap_err().code, "STALE_PREVIEW");
        assert!(!library.preview_cleanup().unwrap().candidates.contains(&image));
        drop(library);
        let library = LocalLibrary::open_existing_verified(&root).unwrap();
        assert_eq!(library.map_tools("map").unwrap(), saved);
        let archive = root.with_extension("cs2backup");
        library.export_backup(&archive).unwrap();
        let target = new_path();
        LocalLibrary::restore_at_selected_directory(&archive, &target).unwrap();
        let restored = LocalLibrary::open_existing_verified(&target).unwrap();
        assert_eq!(restored.map_tools("map").unwrap(), saved);
        assert!(restored.media.read(&image).is_ok());
        let preview = || restored.service().preview_delete_tag(crate::application::dto::PreviewDeleteTagInput {
            expected_revision: library_revision, tag_id: "tag".into(),
        }).unwrap();
        let first_preview = preview();
        assert_eq!(first_preview.affected_map_notes, [crate::application::dto::MapNoteTagReference { map_id: "map".into(), note_id: "n".into() }]);
        let mut delete = crate::application::dto::DeleteTagInput {
            expected_revision: library_revision,
            tag_id: "tag".into(),
            references: crate::application::dto::TagReferencePolicy::Reject,
            updated_at: 1.0,
            expected_map_notes: None,
        };
        assert_eq!(restored.service().delete_tag(delete.clone()).unwrap_err().code, "IN_USE");
        let mut other_note = saved.data.notes[0].clone();
        other_note.id = "another".into();
        restored.save_map_tools(SaveMapToolsInput {
            map_id: "other".into(), expected_revision: 0,
            data: map_tools::MapToolsData { notes: vec![other_note], ..Default::default() },
        }).unwrap();
        delete.references = crate::application::dto::TagReferencePolicy::Remove;
        delete.expected_map_notes = Some(first_preview.affected_map_notes);
        assert_eq!(restored.service().delete_tag(delete.clone()).unwrap_err().code, "CONFLICT");
        assert_eq!(restored.map_tools("map").unwrap(), saved);
        delete.expected_map_notes = Some(preview().affected_map_notes);
        restored.service().delete_tag(delete).unwrap();
        let after_delete = restored.map_tools("map").unwrap();
        assert_eq!(after_delete.revision, saved.revision + 1);
        assert!(after_delete.data.notes[0].tag_ids.is_empty());
        assert!(restored.map_tools("other").unwrap().data.notes[0].tag_ids.is_empty());
        drop(restored);
        drop(library);
        std::fs::remove_dir_all(target).unwrap();
        std::fs::remove_file(archive).unwrap();
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn lineup_references_are_checked_on_save_and_pruned_with_the_lineup() {
        let root = new_path();
        let library = LocalLibrary::create_protected_new(&root).unwrap();
        seed_map_tools(&library.repository);
        let mut state = library.repository.load().unwrap();
        for (id, map_id) in [("r1", "map"), ("r2", "map"), ("elsewhere", "other")] {
            state.snapshot.recipes.push(serde_json::from_value(serde_json::json!({
                "id": id, "mapId": map_id, "title": id, "kind": "smoke", "side": "T", "standLocationId": null, "landLocationId": null,
                "technique": [], "aim": null, "effect": null, "text": null, "notes": null, "source": null, "video": null,
                "attachments": [], "tags": [], "status": "new", "createdAt": 0.0, "updatedAt": 0.0,
            })).unwrap());
        }
        library.repository.commit(state.revision, &state.snapshot).unwrap();
        let input = |recipe: &str| -> SaveMapToolsInput { serde_json::from_value(serde_json::json!({
            "mapId": "map", "expectedRevision": 0, "data": {
                "wallbangs": [],
                "annotations": [
                    {"id":"a1", "kind":"lineup", "recipeId": recipe, "points":[{"x":0.5,"y":0.5}], "color":"#123456", "width":0.003},
                    {"id":"a2", "kind":"lineup", "recipeId":"r2", "display":"landing", "points":[{"x":0.2,"y":0.2}], "color":"#123456", "width":0.003, "text":"第二颗"}
                ],
                "notes": [{"id":"n", "title":"", "text":"内容", "tagIds":[], "coordinate":null, "attachments":[], "video":null, "recipeIds":[recipe, "r2"]}]
            }
        })).unwrap() };
        assert_eq!(library.save_map_tools(input("missing")).unwrap_err().code, "NOT_FOUND");
        assert_eq!(library.save_map_tools(input("elsewhere")).unwrap_err().code, "NOT_FOUND");
        let saved = library.save_map_tools(input("r1")).unwrap();
        let mut state = library.repository.load().unwrap();
        state.snapshot.recipes.retain(|recipe| recipe.id != "r1");
        library.repository.commit(state.revision, &state.snapshot).unwrap();
        let after = library.map_tools("map").unwrap();
        assert_eq!(after.revision, saved.revision + 1);
        assert_eq!(after.data.annotations.iter().map(|a| a.id.as_str()).collect::<Vec<_>>(), ["a2"]);
        assert_eq!(after.data.notes[0].recipe_ids, ["r2"]);
        drop(library);
        let reopened = LocalLibrary::open_existing_verified(&root).unwrap();
        assert_eq!(reopened.map_tools("map").unwrap(), after);
        drop(reopened);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn layer_tags_and_lineups_are_previewed_and_pruned_through_the_tree() {
        let root = new_path();
        let library = LocalLibrary::create_protected_new(&root).unwrap();
        seed_map_tools(&library.repository);
        let mut state = library.repository.load().unwrap();
        state.snapshot.recipes.push(serde_json::from_value(serde_json::json!({
            "id": "r1", "mapId": "map", "title": "r1", "kind": "smoke", "side": "T", "standLocationId": null, "landLocationId": null,
            "technique": [], "aim": null, "effect": null, "text": null, "notes": null, "source": null, "video": null,
            "attachments": [], "tags": [], "status": "new", "createdAt": 0.0, "updatedAt": 0.0,
        })).unwrap());
        let library_revision = library.repository.commit(state.revision, &state.snapshot).unwrap().revision;
        let layer = |id: &str, tags: serde_json::Value, annotations: serde_json::Value, children: serde_json::Value| serde_json::json!({
            "id": id, "title": id, "text": "", "tagIds": tags, "side": "T", "color": "#FFCD70", "locked": false, "annotations": annotations, "children": children,
        });
        let lineup = serde_json::json!([{"id":"ref", "kind":"lineup", "recipeId":"r1", "points":[{"x":0.5,"y":0.5}], "color":"#123456", "width":0.003}]);
        let input: SaveMapToolsInput = serde_json::from_value(serde_json::json!({
            "mapId": "map", "expectedRevision": 0, "data": { "wallbangs": [], "notes": [], "annotations": [],
                "layers": [layer("top", serde_json::json!(["tag"]), serde_json::json!([]), serde_json::json!([
                    layer("child", serde_json::json!(["tag"]), lineup, serde_json::json!([]))
                ]))] }
        })).unwrap();
        let saved = library.save_map_tools(input).unwrap();
        let preview = library.service().preview_delete_tag(crate::application::dto::PreviewDeleteTagInput {
            expected_revision: library_revision, tag_id: "tag".into(),
        }).unwrap();
        let reference = |id: &str| crate::application::dto::MapNoteTagReference { map_id: "map".into(), note_id: id.into() };
        assert_eq!(preview.affected_map_notes, [reference("child"), reference("top")]);
        library.service().delete_tag(crate::application::dto::DeleteTagInput {
            expected_revision: library_revision, tag_id: "tag".into(), references: crate::application::dto::TagReferencePolicy::Remove,
            updated_at: 1.0, expected_map_notes: Some(preview.affected_map_notes),
        }).unwrap();
        let after = library.map_tools("map").unwrap();
        assert_eq!(after.revision, saved.revision + 1);
        let layers = &after.data.layers;
        assert!(layers[0].tag_ids.is_empty() && layers[0].children[0].tag_ids.is_empty());
        assert_eq!(layers[0].children[0].annotations.len(), 1);
        let mut state = library.repository.load().unwrap();
        state.snapshot.recipes.clear();
        library.repository.commit(state.revision, &state.snapshot).unwrap();
        assert!(library.map_tools("map").unwrap().data.layers[0].children[0].annotations.is_empty());
        drop(library);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn complete_streaming_backup_restores_unreferenced_media() {
        let root = new_path();
        let library = LocalLibrary::create_protected_new(&root).unwrap();
        let mut png = std::io::Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(2, 3).write_to(&mut png, image::ImageFormat::Png).unwrap();
        let image = library.import_image_bytes(&png.into_inner()).unwrap();
        let before = library.repository.load().unwrap();
        let mut settings = library.repository.load_preferences().unwrap();
        settings.preferences.active_map_id = Some("missing-map-is-retained".into());
        settings.preferences.collapsed = vec!["maps".into(), "other".into()];
        settings.preferences.saved_views.push(crate::application::preferences::SavedView { id: "view".into(), name: "View".into(), filter: serde_json::from_str(r#"{"mapId":null,"tagIds":["a","b"],"q":""}"#).unwrap() });
        let saved = library.repository.save_preferences(crate::application::preferences::SavePreferencesInput { expected_revision: settings.revision, preferences: settings.preferences }).unwrap();
        assert_eq!(library.repository.load().unwrap().revision, before.revision);
        assert_eq!(library.repository.save_preferences(crate::application::preferences::SavePreferencesInput { expected_revision: 0, preferences: saved.preferences.clone() }).unwrap_err().code, "CONFLICT");
        std::fs::write(root.join("media").join("unknown.bin"), b"unknown image material").unwrap();
        std::fs::create_dir(root.join("legacy-extras")).unwrap();
        std::fs::write(root.join("legacy-extras").join("source.bin"), b"legacy sidecar").unwrap();
        let info = library.library_info().unwrap();
        assert!(info.complete_backup.available);
        assert!(!info.cleanup.available);
        let archive = root.with_extension("cs2backup");
        library.export_backup(&archive).unwrap();
        let restore_name = format!("{}-restore", root.file_name().unwrap().to_string_lossy());
        let result = library.restore_to_new_library(crate::application::RestoreLibraryInput {
            backup_path: archive.to_string_lossy().into_owned(), parent_path: root.parent().unwrap().to_string_lossy().into_owned(),
            folder_name: restore_name, open_after_restore: false,
        }).unwrap();
        assert!(result.warning.is_none());
        let restored = LocalLibrary::open_existing_verified(&result.target_path).unwrap();
        assert!(restored.media.read(&image).is_ok());
        assert_eq!(restored.repository.load_preferences().unwrap(), saved);
        assert_eq!(std::fs::read(std::path::Path::new(&result.target_path).join("media/unknown.bin")).unwrap(), b"unknown image material");
        assert_eq!(std::fs::read(std::path::Path::new(&result.target_path).join("legacy-extras/source.bin")).unwrap(), b"legacy sidecar");
        drop(restored);
        drop(library);
        std::fs::remove_dir_all(&result.target_path).unwrap();
        std::fs::remove_file(archive).unwrap();
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn copy_v1_keeps_source_and_unreferenced_complete_media() {
        use crate::application::media_cleanup::{CopyV1LibraryInput, PreviewCopyV1Input};
        let source = new_path();
        std::fs::create_dir(&source).unwrap();
        let store = MediaStore::new(source.join("media")).unwrap();
        let repo = SqliteRepository::open(&source.join("library.sqlite3")).unwrap();
        let mut png = std::io::Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(2, 3).write_to(&mut png, image::ImageFormat::Png).unwrap();
        let bytes = png.into_inner();
        let media = store.import_bytes(&bytes).unwrap();
        let revision = seed_map_tools(&repo);
        assert_eq!(repo.map_tools("map").unwrap(), Default::default());
        let input = serde_json::from_value(serde_json::json!({"mapId":"map", "expectedRevision":0, "data": {
            "wallbangs":[{"id":"w","title":"Saved in v1","attack":{"x":0.1,"y":0.2},"target":{"x":0.3,"y":0.4},"text":""}],
            "annotations":[],"notes":[]
        }})).unwrap();
        let tools = repo.save_map_tools(input, &store).unwrap();
        drop(repo);
        let root = new_path();
        let active = LocalLibrary::create_protected_new(&root).unwrap();
        let preview = active.preview_copy_v1_library(PreviewCopyV1Input { source_path: source.to_string_lossy().into_owned(), source_writers_stopped: true }).unwrap();
        let target = new_path();
        let result = active.copy_v1_to_new_library(CopyV1LibraryInput { source_path: source.to_string_lossy().into_owned(), target_path: target.to_string_lossy().into_owned(), source_writers_stopped: true, preview_token: preview.token }).unwrap();
        let copied = LocalLibrary::open_existing_verified(&result.target_path).unwrap();
        assert_eq!(copied.repository.load_preferences().unwrap(), Default::default());
        drop(copied);
        assert_eq!(result.revision, revision);
        let copied = LocalLibrary::open_existing_verified(&target).unwrap();
        assert_eq!(copied.map_tools("map").unwrap(), tools);
        assert_eq!(copied.media.read(&media).unwrap(), bytes);
        assert_eq!(store.read(&media).unwrap(), bytes);
        drop(copied);
        drop(active);
        std::fs::remove_dir_all(source).unwrap();
        std::fs::remove_dir_all(target).unwrap();
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn default_locator_creates_child_but_never_masks_existing_damage() {
        let root = new_path();
        std::fs::create_dir(&root).unwrap();
        let library = LocalLibrary::open_default_library(&root).unwrap();
        assert_eq!(library.path, std::fs::canonicalize(root.join("library")).unwrap());
        drop(library);
        std::fs::remove_dir_all(&root).unwrap();
        std::fs::create_dir(&root).unwrap();
        std::fs::create_dir(root.join("media")).unwrap();
        assert!(LocalLibrary::open_default_library(&root).is_err());
        assert!(!root.join("library").exists());
        std::fs::remove_dir_all(&root).unwrap();
        std::fs::create_dir(&root).unwrap();
        std::fs::write(root.join("library.sqlite3-wal"), b"unrecovered").unwrap();
        assert!(LocalLibrary::open_default_library(&root).is_err());
        assert!(!root.join("library").exists());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn existing_directory_is_never_claimed_as_new_and_missing_database_is_not_recreated() {
        let root = new_path();
        std::fs::create_dir(&root).unwrap();
        let error = match LocalLibrary::create_protected_new(&root) { Ok(_) => panic!("existing target accepted"), Err(e) => e };
        assert_eq!(error.code, "RESTORE_TARGET_EXISTS");
        assert!(LocalLibrary::open(&root).is_err());
        assert!(!root.join("library.sqlite3").exists());
        std::fs::write(root.join(".library-v2.lock"), b"").unwrap();
        assert!(SqliteRepository::open(&root.join("library.sqlite3")).is_err());
        assert!(!root.join("library.sqlite3").exists());
        std::fs::remove_dir_all(root).unwrap();
    }

}

#[cfg(test)]
mod synthetic_legacy_executor_tests {
    use super::*;
    use sha1::{Digest,Sha1};
    use std::{fs,sync::atomic::{AtomicUsize,Ordering}};
    static NEXT:AtomicUsize=AtomicUsize::new(0);
    fn path(label:&str)->PathBuf {std::env::temp_dir().join(format!("cs2-v5-{label}-{}-{}",std::process::id(),NEXT.fetch_add(1,Ordering::Relaxed)))}
    fn fixture()->(PathBuf,Vec<u8>) {
        let root=path("source"); fs::create_dir(&root).unwrap();fs::create_dir(root.join("media")).unwrap();fs::create_dir(root.join("backups")).unwrap();fs::create_dir(root.join("empty")).unwrap();
        fs::write(root.join("backups/unreferenced.bin"),b"synthetic").unwrap();
        let mut buf=std::io::Cursor::new(Vec::new()); image::DynamicImage::new_rgb8(2,3).write_to(&mut buf,image::ImageFormat::Png).unwrap();let bytes=buf.into_inner();
        let hash=format!("{:x}",Sha1::digest(&bytes))[..20].to_owned();fs::write(root.join(format!("media/{hash}.png")),&bytes).unwrap();
        let vault=serde_json::json!({"version":5,"maps":[{"id":"m","name":"M","slug":"m","width":1024,"height":512,"image":{"hash":hash,"ext":"png","w":2,"h":3,"bytes":bytes.len()}}],"tags":[],"views":[],"settings":{"theme":"dark","activeMapId":"m","collapsed":["g"]}});
        fs::write(root.join("vault.json"),serde_json::to_vec(&vault).unwrap()).unwrap();
        let mut extra=std::io::Cursor::new(Vec::new()); image::DynamicImage::new_rgb8(1,1).write_to(&mut extra,image::ImageFormat::Png).unwrap();let extra=extra.into_inner();
        let extra_hash=format!("{:x}",Sha1::digest(&extra))[..20].to_owned();fs::write(root.join(format!("media/{extra_hash}.png")),extra).unwrap();
        let points=serde_json::json!([{"id":"p","mapId":"m","name":"P","x":0.4,"createdAt":2,"updatedAt":3}]);
        let long_description="文".repeat(7000);
        let lineups=serde_json::json!([{"id":"r","mapId":"m","title":"R","kind":"smoke","side":"T","standPointId":"p","landPointId":"p","aim":{"desc":"aim"},"stand":{"desc":"history","note":null},"land":{"desc":long_description},"images":{},"tags":[],"groupIds":[],"status":"new","createdAt":4,"updatedAt":5}]);
        fs::write(root.join("points.json"),serde_json::to_vec(&points).unwrap()).unwrap();fs::write(root.join("lineups.json"),serde_json::to_vec(&lineups).unwrap()).unwrap();fs::write(root.join("groups.json"),b"[]").unwrap();
        (root,bytes)
    }
    fn preview(lib:&LocalLibrary,source:&Path)->crate::application::legacy_review::PreviewResult {
        lib.preview_legacy_v5(crate::application::legacy_review::PreviewInput{source_path:source.to_string_lossy().into_owned(),source_writers_stopped:true}).unwrap()
    }
    fn execute(lib:&LocalLibrary,token:String,target:&Path)->Result<crate::application::legacy_execution::ExecuteLegacyResult,AppError> {
        lib.execute_legacy_v5(crate::application::legacy_execution::ExecuteLegacyInput{token,target_path:target.to_string_lossy().into_owned(),source_writers_stopped:true})
    }
    fn find_record(lib:&LocalLibrary,path:&str)->crate::application::legacy_execution::SourceRecord {
        let mut offset=0;
        loop {let page=lib.legacy_source_records(crate::application::legacy_execution::SourceRecordsInput{offset}).unwrap();
            if let Some(record)=page.records.into_iter().find(|r|r.path==path) {return record;}
            offset+=100;assert!(offset<page.total,"record missing: {path}");
        }
    }
    fn value(lib:&LocalLibrary,index:usize,offset:usize)->crate::application::legacy_execution::SourceRecordValueResult {
        lib.legacy_source_record_value(crate::application::legacy_execution::SourceRecordValueInput{record_index:index,byte_offset:offset}).unwrap()
    }
    #[test] fn stale_source_and_existing_target_do_not_create_or_claim_a_target() {
        let (source,_)=fixture();let active=path("active");let lib=LocalLibrary::create_protected_new(&active).unwrap();
        let p=preview(&lib,&source);assert!(p.diagnostics.is_empty());fs::write(source.join("backups/unreferenced.bin"),b"changed").unwrap();
        let target=path("stale");assert_eq!(execute(&lib,p.ticket,&target).unwrap_err().code,"STALE_PREVIEW");assert!(!target.exists());
        let p=preview(&lib,&source);let exists=path("existing");fs::create_dir(&exists).unwrap();
        assert!(execute(&lib,p.ticket,&exists).is_err());assert!(!exists.join(".library-incomplete").exists());
        drop(lib);fs::remove_dir_all(active).unwrap();fs::remove_dir_all(source).unwrap();fs::remove_dir_all(exists).unwrap();
    }
    #[test] fn import_archive_records_backup_restore_and_tampering() {
        let (source,image)=fixture();let active=path("active");let lib=LocalLibrary::create_protected_new(&active).unwrap();
        let p=preview(&lib,&source);assert!(p.diagnostics.is_empty(),"{:?}",p.diagnostics);
        let target=path("target");execute(&lib,p.ticket,&target).unwrap();
        let imported=LocalLibrary::open_existing_verified(&target).unwrap();let (state,prefs)=imported.repository.load_complete().unwrap();
        assert_eq!(state.snapshot.maps[0].id,"m");assert_eq!(prefs.preferences.active_map_id.as_deref(),Some("m"));
        assert_eq!(state.snapshot.locations[0].id,"p");assert_eq!(state.snapshot.locations[0].created_at,2.0);
        assert_eq!(state.snapshot.recipes[0].stand_location_id.as_deref(),Some("p"));assert_eq!(state.snapshot.recipes[0].land_location_id.as_deref(),Some("p"));
        let catalog = imported.settings_catalog().unwrap();
        assert_eq!(catalog.revision, state.revision);
        assert_eq!(catalog.maps, state.snapshot.maps);
        assert_eq!(catalog.tags, state.snapshot.tags);
        assert_eq!(catalog.point_counts["m"], 1);
        let points = imported.settings_points("m").unwrap();
        assert_eq!(points.len(), 1);
        assert_eq!(points[0].id, "p");
        assert_eq!(points[0].count, 1, "shared stand and land count as one lineup");
        assert_eq!(points[0].has_coord, state.snapshot.locations[0].coordinate.is_some());
        assert!(imported.settings_points("missing-map").unwrap().is_empty());
        assert_eq!(imported.media.inventory().unwrap().complete.len(),2);
        let reference=state.snapshot.maps[0].background.as_ref().unwrap();assert_eq!(imported.media.read(reference).unwrap(),image);
        assert_eq!(fs::read(target.join("legacy-extras/v5/source/vault.json")).unwrap(),fs::read(source.join("vault.json")).unwrap());
        assert_eq!(fs::read(target.join("legacy-extras/v5/source/backups/unreferenced.bin")).unwrap(),b"synthetic");
        assert!(target.join("legacy-extras/v5/source/empty").is_dir());
        let records=imported.legacy_source_records(crate::application::legacy_execution::SourceRecordsInput{offset:0}).unwrap();assert!(records.total>0);
        let theme=find_record(&imported,"vault.settings.theme");assert_eq!(theme.status,"source_only");assert_eq!(value(&imported,theme.record_index,0).chunk.as_deref(),Some("\"dark\""));
        let stand=find_record(&imported,"lineups[0].stand");assert_eq!(stand.status,"source_only");
        assert_eq!(value(&imported,stand.record_index,0).chunk.as_deref(),Some(r#"{"desc":"history","note":null}"#));
        let large=find_record(&imported,"lineups[0].land.desc");assert!(large.raw_truncated);
        let mut position=0;let mut reconstructed=String::new();loop {let chunk=value(&imported,large.record_index,position);reconstructed.push_str(chunk.chunk.as_deref().unwrap());match chunk.next_offset {Some(next)=>position=next,None=>break,}}
        assert_eq!(reconstructed,format!("\"{}\"","文".repeat(7000)));
        let null=find_record(&imported,"lineups[0].stand.note");assert_eq!(value(&imported,null.record_index,0).presence,"null");
        let missing=find_record(&imported,"lineups[0].stand.effect");assert_eq!(value(&imported,missing.record_index,0).presence,"missing");
        assert!(imported.legacy_source_record_value(crate::application::legacy_execution::SourceRecordValueInput{record_index:usize::MAX,byte_offset:0}).is_err());
        let mut changed=state.snapshot.clone();changed.maps[0].name="Edited".into();imported.repository.commit(state.revision,&changed).unwrap();
        let records=imported.legacy_source_records(crate::application::legacy_execution::SourceRecordsInput{offset:0}).unwrap();
        assert!(records.records.iter().any(|r|r.path=="vault.maps[0].name" && r.status=="changed"));
        let state=imported.repository.load().unwrap();
        let backup=path("backup");imported.export_backup(&backup).unwrap();
        let restored=path("restored");let result=lib.restore_to_new_library(crate::application::RestoreLibraryInput{backup_path:backup.to_string_lossy().into_owned(),parent_path:restored.parent().unwrap().to_string_lossy().into_owned(),folder_name:restored.file_name().unwrap().to_string_lossy().into_owned(),open_after_restore:false}).unwrap();
        let check=LocalLibrary::open_existing_verified(&result.target_path).unwrap();assert_eq!(check.repository.load().unwrap().snapshot,state.snapshot);drop(check);
        fs::write(target.join("legacy-extras/v5/source/vault.json"),b"tampered").unwrap();
        assert!(imported.legacy_source_record_value(crate::application::legacy_execution::SourceRecordValueInput{record_index:theme.record_index,byte_offset:0}).is_err());
        drop(imported);
        assert!(LocalLibrary::open_existing(&target).is_ok());
        assert!(LocalLibrary::open_existing_verified(&target).is_err());
        drop(lib);fs::remove_file(backup).unwrap();for p in [source,active,target,restored] {fs::remove_dir_all(p).unwrap();}
    }
    #[test] fn owned_incomplete_directory_stays_marked_after_copy_failure() {
        let (source,_)=fixture();let evidence=crate::adapters::legacy_source::read(&source).unwrap();
        let target=path("incomplete");let lib=LocalLibrary::create_protected(&target,true).unwrap();
        let dest=target.join("existing");fs::create_dir(&dest).unwrap();
        assert!(crate::adapters::legacy_source::copy_verified(&source,&dest,&evidence,|_,_|Ok(())).is_err());
        assert!(target.join(".library-incomplete").exists());drop(lib);assert!(LocalLibrary::open_existing_verified(&target).is_err());
        fs::remove_dir_all(source).unwrap();fs::remove_dir_all(target).unwrap();
    }
}

#[cfg(test)]
mod synthetic_initializing_backup_gate_tests {
    use super::*;
    use std::{fs, sync::atomic::{AtomicUsize, Ordering}};
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    fn path()->PathBuf {std::env::temp_dir().join(format!("cs2-init-gate-{}-{}",std::process::id(),NEXT.fetch_add(1,Ordering::Relaxed)))}
    #[test]
    fn only_owned_incomplete_marker_is_allowed_during_initialization_check() {
        let root=path();let lib=LocalLibrary::create_protected(&root,true).unwrap();
        let lease=lib.lease.as_ref().unwrap();
        assert!(crate::adapters::backup_v2_stream::can_archive(lib.repository.as_ref(),&lib.media,&root).is_err());
        assert!(crate::adapters::backup_v2_stream::can_archive_initializing(lib.repository.as_ref(),&lib.media,&root,lease).is_ok());
        assert!(LocalLibrary::open_existing_verified(&root).is_err());
        let output=path();assert!(lib.export_backup(&output).is_err());assert!(!output.exists());
        fs::write(root.join("unexpected"),b"do not omit").unwrap();
        assert!(crate::adapters::backup_v2_stream::can_archive_initializing(lib.repository.as_ref(),&lib.media,&root,lease).is_err());
        fs::remove_file(root.join("unexpected")).unwrap();
        let other=path();let other_lib=LocalLibrary::create_protected(&other,true).unwrap();
        assert!(crate::adapters::backup_v2_stream::can_archive_initializing(lib.repository.as_ref(),&lib.media,&root,other_lib.lease.as_ref().unwrap()).is_err());
        drop(other_lib);fs::remove_dir_all(other).unwrap();
        fs::remove_file(root.join(".library-incomplete")).unwrap();fs::create_dir(root.join(".library-incomplete")).unwrap();
        assert!(crate::adapters::backup_v2_stream::can_archive_initializing(lib.repository.as_ref(),&lib.media,&root,lease).is_err());
        fs::remove_dir(root.join(".library-incomplete")).unwrap();
        #[cfg(unix)] {
            std::os::unix::fs::symlink("library.sqlite3",root.join(".library-incomplete")).unwrap();
            assert!(crate::adapters::backup_v2_stream::can_archive_initializing(lib.repository.as_ref(),&lib.media,&root,lease).is_err());
        }
        drop(lib);fs::remove_dir_all(root).unwrap();
    }
}
