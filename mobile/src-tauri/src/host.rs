//! Device-local library selection. This file is never part of a library archive.
use std::{path::{Path, PathBuf}, io::{Read, Write}};
use serde::{Deserialize, Serialize};
use crate::{application::AppError, runtime::LocalLibrary};

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Config { version: u8, path: String }
fn config_path(root: &Path) -> PathBuf { root.join("host-config.json") }
pub fn read(root: &Path) -> Result<Option<PathBuf>, AppError> {
    let mut file = match std::fs::File::open(config_path(root)) {
        Ok(f) => f, Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(AppError::new("HOST_CONFIG", &e.to_string())),
    };
    let mut bytes = Vec::new(); std::io::Read::by_ref(&mut file).take(16385).read_to_end(&mut bytes).map_err(|e| AppError::new("HOST_CONFIG", &e.to_string()))?;
    if bytes.len() > 16384 { return Err(AppError::new("HOST_CONFIG", "Host configuration is too large")); }
    let c: Config = serde_json::from_slice(&bytes).map_err(|e| AppError::new("HOST_CONFIG", &e.to_string()))?;
    let path = PathBuf::from(c.path);
    if c.version != 1 || !path.is_absolute() { return Err(AppError::new("HOST_CONFIG", "Invalid host configuration")); }
    Ok(Some(path))
}
pub fn open_initial(app_data: &Path, host_root: &Path, override_path: Option<&Path>, existing_only: bool) -> (Result<LocalLibrary, AppError>, Option<String>) {
    if let Some(path) = override_path {
        let result = if existing_only { LocalLibrary::open_existing_verified(path) } else { LocalLibrary::open(path) };
        return (result, Some(path.to_string_lossy().into_owned()));
    }
    match read(host_root) {
        Ok(Some(path)) => { let label = Some(path.to_string_lossy().into_owned()); (LocalLibrary::open_existing_verified(path), label) },
        Ok(None) => (LocalLibrary::open_default_library(app_data), None),
        Err(e) => (Err(e), None),
    }
}
pub fn remember(root: &Path, library: &LocalLibrary) -> Result<(), AppError> {
    remember_with_rename(root, library, |from, to| std::fs::rename(from, to))
}
fn remember_with_rename(root: &Path, library: &LocalLibrary, rename: impl FnOnce(&Path, &Path) -> std::io::Result<()>) -> Result<(), AppError> {
    library.verify_all_references()?;
    write_selection(root, library, rename)
}

// Only libraries created by import_mobile_stream under the app-private imports
// directory qualify. Their images are verified individually on each use.
pub fn open_mobile_initial(app_data: &Path, host_root: &Path) -> (Result<LocalLibrary, AppError>, Option<String>) {
    match read(host_root) {
        Ok(Some(path)) if private_import(app_data, &path) => {
            let label = Some(path.to_string_lossy().into_owned());
            (LocalLibrary::open_existing(path), label)
        }
        _ => open_initial(app_data, host_root, None, false),
    }
}

fn private_import(app_data: &Path, path: &Path) -> bool {
    path.file_name().and_then(|s| s.to_str()).is_some_and(|name| name.starts_with("library-"))
        && std::fs::canonicalize(app_data.join("imports")).is_ok_and(|dir| path.parent() == Some(dir.as_path()))
}

pub fn remember_mobile_import(app_data: &Path, root: &Path, library: &LocalLibrary) -> Result<(), AppError> {
    if !private_import(app_data, library.path()) {
        return Err(AppError::new("HOST_CONFIG", "导入的资料库路径无效"));
    }
    write_selection(root, library, |from, to| std::fs::rename(from, to))
}

fn write_selection(root: &Path, library: &LocalLibrary, rename: impl FnOnce(&Path, &Path) -> std::io::Result<()>) -> Result<(), AppError> {
    let path = library.path().to_string_lossy().into_owned();
    let bytes = serde_json::to_vec(&Config { version: 1, path }).map_err(|e| AppError::new("HOST_CONFIG", &e.to_string()))?;
    if bytes.len() > 16384 { return Err(AppError::new("HOST_CONFIG", "Library path is too long")); }
    std::fs::create_dir_all(root).map_err(|e| AppError::new("HOST_CONFIG", &e.to_string()))?;
    let mut random = [0u8; 16]; getrandom::fill(&mut random).map_err(|e| AppError::new("HOST_CONFIG", &e.to_string()))?;
    let temp = root.join(format!(".host-config-{:032x}.tmp", u128::from_le_bytes(random)));
    let result = (|| { let mut f = std::fs::OpenOptions::new().write(true).create_new(true).open(&temp)?; f.write_all(&bytes)?; f.sync_all()?; drop(f); rename(&temp, &config_path(root)) })();
    if result.is_err() { let _ = std::fs::remove_file(&temp); }
    result.map_err(|e| AppError::new("HOST_CONFIG", &e.to_string()))
}
pub fn forget(root: &Path) -> Result<(), AppError> {
    match std::fs::remove_file(config_path(root)) { Ok(()) => Ok(()), Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()), Err(e) => Err(AppError::new("HOST_CONFIG", &e.to_string())) }
}
pub fn finish_open(root: &Path, opened: Result<LocalLibrary, AppError>, remember_opened: bool) -> (Option<std::sync::Arc<LocalLibrary>>, Option<String>, Option<String>) {
    match opened {
        Ok(library) => {
            let warning = if remember_opened { remember(root, &library).err().map(|e| format!("资料库已打开，但未能记为默认：{}", e.message)) } else { None };
            (Some(std::sync::Arc::new(library)), None, warning)
        },
        Err(e) => (None, Some(e.message), None),
    }
}
/// Startup actions deliberately do not require an active LocalLibrary.
/// Once storage is complete, every launch error is reported in the successful
/// result so callers can reopen the completed target instead of restoring again.
pub fn create_startup_library(input: crate::host_contract::CreateStartupLibraryInput) -> Result<crate::application::media_cleanup::OpenLibraryResult, AppError> {
    create_startup_library_with(input, launch)
}
fn create_startup_library_with(input: crate::host_contract::CreateStartupLibraryInput, launch: impl FnOnce(&str, bool) -> Result<crate::application::media_cleanup::OpenLibraryResult, AppError>) -> Result<crate::application::media_cleanup::OpenLibraryResult, AppError> {
    let target = LocalLibrary::create_at_selected_directory(Path::new(&input.target_path))?;
    Ok(launch_completed(&target, input.remember, launch))
}
pub fn restore_startup_library(input: crate::host_contract::RestoreStartupLibraryInput) -> Result<crate::application::RestoreLibraryResult, AppError> {
    restore_startup_library_with(input, launch)
}
fn restore_startup_library_with(input: crate::host_contract::RestoreStartupLibraryInput, launch: impl FnOnce(&str, bool) -> Result<crate::application::media_cleanup::OpenLibraryResult, AppError>) -> Result<crate::application::RestoreLibraryResult, AppError> {
    let mut restored = LocalLibrary::restore_at_selected_directory(Path::new(&input.backup_path), Path::new(&input.target_path))?;
    let opened = launch_completed(&restored.target_path, input.remember, launch);
    restored.launch_status = opened.launch_status;
    restored.launch_error = opened.launch_error;
    Ok(restored)
}
fn launch_completed(target: &str, remember: bool, launch: impl FnOnce(&str, bool) -> Result<crate::application::media_cleanup::OpenLibraryResult, AppError>) -> crate::application::media_cleanup::OpenLibraryResult {
    launch(target, remember).unwrap_or_else(|error| crate::application::media_cleanup::OpenLibraryResult {
        target_path: target.into(),
        launch_status: crate::application::RestoreLaunchStatus::Failed,
        launch_error: Some(format!("{}: {}", error.code, error.message)),
    })
}

fn configure_child(cmd: &mut std::process::Command, target: &Path, remember: bool) {
    cmd.env("CS2_TACTICS_DATA_DIR", target).env("CS2_TACTICS_EXISTING_ONLY", "1");
    if remember { cmd.env("CS2_TACTICS_REMEMBER_OPENED_LIBRARY", "1"); } else { cmd.env_remove("CS2_TACTICS_REMEMBER_OPENED_LIBRARY"); }
}
pub fn launch(path: &str, remember: bool) -> Result<crate::application::media_cleanup::OpenLibraryResult, AppError> {
    launch_with(path, remember, |cmd| cmd.spawn().map(|_| ()))
}
fn launch_with(path: &str, remember: bool, spawn: impl FnOnce(&mut std::process::Command) -> std::io::Result<()>) -> Result<crate::application::media_cleanup::OpenLibraryResult, AppError> {
    use crate::application::{media_cleanup::OpenLibraryResult, RestoreLaunchStatus};
    let target = std::fs::canonicalize(path).map_err(|e| AppError::new("STORAGE", &e.to_string()))?;
    let verified = LocalLibrary::open_existing_verified(&target)?; drop(verified);
    let (launch_status, launch_error) = match std::env::current_exe().and_then(|exe| {
        let mut cmd = std::process::Command::new(exe);
        configure_child(&mut cmd, &target, remember);
        spawn(&mut cmd)
    }) { Ok(_) => (RestoreLaunchStatus::Requested, None), Err(e) => (RestoreLaunchStatus::Failed, Some(e.to_string())) };
    Ok(OpenLibraryResult { target_path: target.to_string_lossy().into_owned(), launch_status, launch_error })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    fn root() -> PathBuf { let p = std::env::temp_dir().join(format!("host-config-test-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed))); std::fs::create_dir_all(&p).unwrap(); p }
    #[test]
    fn startup_actions_without_an_open_library_request_verified_children() {
        use crate::host_contract::{CreateStartupLibraryInput, RestoreStartupLibraryInput};
        use crate::application::RestoreLaunchStatus;
        let r = root();
        for (name, remember) in [("selected-empty", true), ("new-directory", false)] {
            let target = r.join(name);
            if remember { std::fs::create_dir(&target).unwrap(); }
            let created = create_startup_library_with(CreateStartupLibraryInput {
                target_path: target.to_string_lossy().into_owned(), remember,
            }, |path, requested_remember| {
                assert_eq!(requested_remember, remember);
                launch_with(path, requested_remember, |cmd| {
                    assert_eq!(cmd.get_envs().find(|(key, _)| *key == "CS2_TACTICS_EXISTING_ONLY").unwrap().1.unwrap(), "1");
                    let env = cmd.get_envs().find(|(key, _)| *key == "CS2_TACTICS_REMEMBER_OPENED_LIBRARY").unwrap().1;
                    assert_eq!(env.is_some(), remember);
                    Ok(())
                })
            }).unwrap();
            assert!(matches!(created.launch_status, RestoreLaunchStatus::Requested));
        }
        let backup = r.join("downloaded.cs2");
        let source = LocalLibrary::open_existing_verified(r.join("selected-empty")).unwrap();
        source.export_backup(&backup).unwrap();
        drop(source); // No LocalLibrary instance exists during startup restore.
        let selected = r.join("restore-empty"); std::fs::create_dir(&selected).unwrap();
        let result = restore_startup_library_with(RestoreStartupLibraryInput {
            backup_path: backup.to_string_lossy().into_owned(), target_path: selected.to_string_lossy().into_owned(), remember: true,
        }, |path, remember| {
            assert!(remember);
            launch_with(path, remember, |_| Ok(()))
        }).unwrap();
        assert!(matches!(result.launch_status, RestoreLaunchStatus::Requested));
        assert!(LocalLibrary::open_existing_verified(&result.target_path).is_ok());
        assert!(!config_path(&r).exists()); // Only the verified child remembers.
        std::fs::remove_dir_all(r).unwrap();
    }
    #[test]
    fn startup_launch_failures_report_completed_storage() {
        use crate::host_contract::{CreateStartupLibraryInput, RestoreStartupLibraryInput};
        use crate::application::RestoreLaunchStatus;
        let r = root(); let target = r.join("created");
        let created = create_startup_library_with(CreateStartupLibraryInput {
            target_path: target.to_string_lossy().into_owned(), remember: true,
        }, |path, remember| launch_with(path, remember, |_| Err(std::io::Error::other("injected spawn failure")))).unwrap();
        assert!(matches!(created.launch_status, RestoreLaunchStatus::Failed));
        assert!(created.launch_error.unwrap().contains("injected spawn failure"));
        let source = LocalLibrary::open_existing_verified(&target).unwrap();
        let backup = r.join("backup.cs2"); source.export_backup(&backup).unwrap(); drop(source);
        let result = restore_startup_library_with(RestoreStartupLibraryInput {
            backup_path: backup.to_string_lossy().into_owned(), target_path: r.join("restored").to_string_lossy().into_owned(), remember: false,
        }, |_, remember| {
            assert!(!remember);
            Err(AppError::new("STORAGE", "injected pre-launch verification failure"))
        }).unwrap();
        assert!(matches!(result.launch_status, RestoreLaunchStatus::Failed));
        assert!(result.launch_error.unwrap().contains("STORAGE: injected pre-launch verification failure"));
        assert!(!Path::new(&result.target_path).join(".library-incomplete").exists());
        assert!(LocalLibrary::open_existing_verified(&result.target_path).is_ok());
        std::fs::remove_dir_all(r).unwrap();
    }

    #[test]
    fn no_config_uses_old_default_and_bad_saved_never_creates() {
        let r = root(); let app = r.join("app"); let host = r.join("host");
        let (opened, _) = open_initial(&app, &host, None, false); assert!(opened.is_ok()); drop(opened);
        let missing = r.join("missing"); std::fs::create_dir_all(&host).unwrap();
        std::fs::write(config_path(&host), serde_json::to_vec(&Config { version: 1, path: missing.to_string_lossy().into_owned() }).unwrap()).unwrap();
        assert!(open_initial(&r.join("other"), &host, None, false).0.is_err()); assert!(!missing.exists()); assert!(!r.join("other").exists());
        std::fs::write(config_path(&host), b"broken").unwrap(); assert!(open_initial(&r.join("third"), &host, None, false).0.is_err()); assert!(!r.join("third").exists());
        std::fs::remove_dir_all(r).unwrap();
    }
    #[test]
    fn override_precedes_invalid_config_and_existing_only_never_creates() {
        let r = root(); let host = r.join("host"); std::fs::create_dir_all(&host).unwrap(); std::fs::write(config_path(&host), b"broken").unwrap();
        let path = r.join("override"); assert!(open_initial(&r.join("app"), &host, Some(&path), true).0.is_err()); assert!(!path.exists());
        let (opened, _) = open_initial(&r.join("app"), &host, Some(&path), false); assert!(opened.is_ok()); drop(opened); assert!(path.exists()); assert!(!r.join("app").exists());
        std::fs::remove_dir_all(r).unwrap();
    }
    #[test]
    fn pointer_is_outside_library_and_failure_preserves_old_bytes() {
        let r = root(); let lib = LocalLibrary::open(r.join("library")).unwrap(); let host = r.join("host"); remember(&host, &lib).unwrap();
        let old = std::fs::read(config_path(&host)).unwrap(); assert!(!r.join("library").join("host-config.json").exists());
        let blocked = r.join("blocked"); std::fs::write(&blocked, b"file").unwrap(); assert!(remember(&blocked, &lib).is_err()); assert_eq!(std::fs::read(config_path(&host)).unwrap(), old);
        assert_eq!(read(&host).unwrap().unwrap(), std::fs::canonicalize(r.join("library")).unwrap()); drop(lib); std::fs::remove_dir_all(r).unwrap();
    }
    #[test]
    fn replacement_and_final_rename_failure_keep_open_library() {
        let r = root(); let host = r.join("host");
        let first = LocalLibrary::open(r.join("first")).unwrap();
        let second = LocalLibrary::open(r.join("second")).unwrap();
        remember(&host, &first).unwrap();
        remember(&host, &second).unwrap();
        assert_eq!(read(&host).unwrap().unwrap(), std::fs::canonicalize(r.join("second")).unwrap());
        let old = std::fs::read(config_path(&host)).unwrap();
        assert!(remember_with_rename(&host, &first, |_, _| Err(std::io::Error::new(std::io::ErrorKind::PermissionDenied, "injected rename failure"))).is_err());
        assert_eq!(std::fs::read(config_path(&host)).unwrap(), old);
        assert_eq!(std::fs::read_dir(&host).unwrap().count(), 1);
        assert!(first.library_info().is_ok());
        drop((first, second)); std::fs::remove_dir_all(r).unwrap();
    }
    #[test]
    fn child_authorization_and_failed_remember_preserve_open_instance() {
        let r = root(); let host = r.join("host"); let target = r.join("target");
        let initial = LocalLibrary::open(&target).unwrap(); drop(initial);
        let mut cmd = std::process::Command::new("unused");
        configure_child(&mut cmd, &target, false);
        assert_eq!(cmd.get_envs().find(|(k, _)| *k == "CS2_TACTICS_REMEMBER_OPENED_LIBRARY").unwrap().1, None);
        let requested = launch_with(target.to_str().unwrap(), true, |_| Ok(())).unwrap();
        assert!(matches!(requested.launch_status, crate::application::RestoreLaunchStatus::Requested));
        assert!(!config_path(&host).exists()); // request is not child verification
        let (library, error, warning) = finish_open(&host, LocalLibrary::open_existing_verified(r.join("missing")), true);
        assert!(library.is_none() && error.is_some() && warning.is_none()); assert!(!config_path(&host).exists());
        let (library, error, warning) = finish_open(&host, LocalLibrary::open_existing_verified(&target), true);
        assert!(library.is_some() && error.is_none() && warning.is_none());
        assert_eq!(read(&host).unwrap().unwrap(), std::fs::canonicalize(&target).unwrap()); drop(library);
        let blocked = r.join("blocked"); std::fs::write(&blocked, b"file").unwrap();
        let (library, error, warning) = finish_open(&blocked, LocalLibrary::open_existing_verified(&target), true);
        assert!(error.is_none() && warning.is_some()); assert!(library.unwrap().library_info().is_ok());
        std::fs::remove_dir_all(r).unwrap();
    }

}
