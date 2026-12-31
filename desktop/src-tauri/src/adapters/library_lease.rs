//! Lifetime-exclusive v2 lease. Not a v2 opener by itself: the runtime must
//! acquire it before checking/creating the database and retain it until close.
use crate::application::AppError;
use std::{fs::{self, File, OpenOptions}, path::{Path, PathBuf}, sync::{Mutex, MutexGuard}};

fn err(message: impl std::fmt::Display) -> AppError {
    AppError::new("STORAGE", &message.to_string())
}

pub(crate) struct LibraryLease {
    // Never unlink or replace this file while the library exists. Closing the
    // last handle releases the OS lock, including after process termination.
    _file: File,
    directory: PathBuf,
    gate: Mutex<()>,
}
impl LibraryLease {
    /// `new_directory` requires a newly created directory or an empty directory
    /// exclusively claimed with the initialization marker. Existing libraries
    /// require their existing lock file.
    pub(crate) fn acquire(directory: &Path, new_directory: bool) -> Result<Self, AppError> {
        let path = directory.join(".library-v2.lock");
        if !new_directory {
            let meta = fs::symlink_metadata(&path).map_err(err)?;
            if !meta.file_type().is_file() {
                return Err(err("Invalid library lock file"));
            }
        }
        let mut options = OpenOptions::new();
        options.read(true).write(true);
        if new_directory { options.create_new(true); }
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let file = options.open(path).map_err(err)?;
        if !file.metadata().map_err(err)?.is_file() {
            return Err(err("Invalid library lock file"));
        }
        file.try_lock().map_err(|_| err("Library is already open or cannot be locked"))?;
        Ok(Self { _file: file, directory: fs::canonicalize(directory).map_err(err)?, gate: Mutex::new(()) })
    }
    pub(crate) fn permits_database(&self, path: &Path) -> Result<(), AppError> {
        let parent = path.parent().ok_or_else(|| err("Database has no parent"))?;
        if path.file_name().and_then(|v| v.to_str()) != Some("library.sqlite3")
            || fs::canonicalize(parent).map_err(err)? != self.directory {
            return Err(err("Library lease does not match database"));
        }
        Ok(())
    }
    pub(crate) fn permits_media(&self, path: &Path) -> Result<(), AppError> {
        let parent = path.parent().ok_or_else(|| err("Media path has no parent"))?;
        if path.file_name().and_then(|v| v.to_str()) != Some("media")
            || fs::canonicalize(parent).map_err(err)? != self.directory {
            return Err(err("Library lease does not match media directory"));
        }
        if path.exists() && fs::canonicalize(path).map_err(err)? != self.directory.join("media") {
            return Err(err("Protected media path is an alias"));
        }
        Ok(())
    }
    /// Acquire before any SQLite transaction; hold across media validation and
    /// DB commit, export media reads, publication, or GC final check and delete.
    pub(crate) fn enter(&self) -> Result<MutexGuard<'_, ()>, AppError> {
        self.gate.lock().map_err(err)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    #[test]
    fn exclusive_until_the_holder_closes() {
        let dir = std::env::temp_dir().join(format!("cs2-lease-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
        fs::create_dir(&dir).unwrap();
        let first = LibraryLease::acquire(&dir, true).unwrap();
        assert!(LibraryLease::acquire(&dir, false).is_err());
        drop(first);
        let second = LibraryLease::acquire(&dir, false).unwrap();
        drop(second);
        fs::remove_dir_all(dir).unwrap();
    }
}
