use std::{
    cell::Cell,
    io::{self, Read},
    sync::{atomic::{AtomicU8, Ordering}, Arc},
    time::{Duration, Instant},
};
use tauri::{ipc::Channel, AppHandle, Manager, State};
use tauri_plugin_dialog::{DialogExt, FileAccessMode, PickerMode};
use tauri_plugin_fs::{FsExt, OpenOptions};

use crate::{
    application::AppError, host,
    runtime::{ImportPhase, LocalLibrary},
    transport::AppState,
};

const IDLE: u8 = 0;
const RUNNING: u8 = 1;
const CANCELLED: u8 = 2;
const FINISHING: u8 = 3;

#[derive(Default)]
pub(crate) struct ImportGate(AtomicU8);

struct ImportGuard<'a>(&'a AtomicU8);
impl Drop for ImportGuard<'_> {
    fn drop(&mut self) {
        self.0.store(IDLE, Ordering::Release);
    }
}

#[derive(Clone, serde::Serialize)]
pub(crate) struct ImportProgress {
    phase: ImportPhase,
    bytes: u64,
    total: Option<u64>,
}

fn storage(error: impl std::fmt::Display) -> AppError {
    AppError::new("STORAGE", &error.to_string())
}

#[tauri::command]
pub(crate) fn cancel_mobile_import(gate: State<'_, ImportGate>) -> bool {
    gate.0.compare_exchange(RUNNING, CANCELLED, Ordering::AcqRel, Ordering::Acquire).is_ok()
}

struct Document<'a> {
    file: std::fs::File,
    gate: &'a AtomicU8,
    bytes: &'a Cell<u64>,
    notify: &'a dyn Fn(ImportPhase),
    last: Instant,
}

impl Read for Document<'_> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.gate.load(Ordering::Acquire) == CANCELLED {
            return Err(io::Error::other("已取消导入"));
        }
        let n = self.file.read(buf)?;
        self.bytes.set(self.bytes.get() + n as u64);
        if self.last.elapsed() >= Duration::from_millis(100) {
            (self.notify)(ImportPhase::Reading);
            self.last = Instant::now();
        }
        Ok(n)
    }
}

#[tauri::command]
pub(crate) async fn import_mobile_backup(app: AppHandle, progress: Channel<ImportProgress>) -> Result<bool, AppError> {
    tauri::async_runtime::spawn_blocking(move || {
        let gate: State<'_, ImportGate> = app.state();
        gate.0.compare_exchange(IDLE, RUNNING, Ordering::AcqRel, Ordering::Acquire)
            .map_err(|_| AppError::new("BUSY", "已有备份正在导入"))?;
        let _guard = ImportGuard(&gate.0);
        let data = app.path().app_data_dir().map_err(storage)?;
        let libraries = data.join("imports");
        std::fs::create_dir_all(&libraries).map_err(storage)?;
        let Some(source) = app.dialog().file()
            .set_picker_mode(PickerMode::Document)
            .set_file_access_mode(FileAccessMode::Scoped)
            .blocking_pick_file() else {
            return Ok(false);
        };

        let result = (|| {
            let mut options = OpenOptions::new();
            options.read(true);
            let file = app.fs().open(source.clone(), options).map_err(storage)?;
            let total = file.metadata().ok().map(|m| m.len()).filter(|n| *n > 0);
            let bytes = Cell::new(0);
            let notify = |phase| {
                let _ = progress.send(ImportProgress { phase, bytes: bytes.get(), total });
            };
            let target = tempfile::Builder::new().prefix("library-").tempdir_in(&libraries).map_err(storage)?;
            let stream = Document { file, gate: &gate.0, bytes: &bytes, notify: &notify, last: Instant::now() };
            let mut library = LocalLibrary::import_mobile_stream(stream, target.path(), |phase| {
                if matches!(phase, ImportPhase::Finishing) {
                    gate.0.compare_exchange(RUNNING, FINISHING, Ordering::AcqRel, Ordering::Acquire)
                        .map_err(|_| storage("已取消导入"))?;
                } else if gate.0.load(Ordering::Acquire) == CANCELLED {
                    return Err(storage("已取消导入"));
                }
                notify(phase);
                Ok(())
            })?;
            library.set_host_local_data(&app.path().app_local_data_dir().map_err(storage)?)?;
            if let Ok(cache) = app.path().app_cache_dir() {
                let _ = library.set_thumbnail_cache_dir(&cache);
            }

            let state: State<'_, AppState> = app.state();
            let mut active = state.library.write().map_err(|_| storage("资料库状态不可用"))?;
            host::remember_mobile_import(&data, &state.host_root, &library)?;
            let _ = target.keep();
            *active = Some(Arc::new(library));
            Ok(true)
        })();
        #[cfg(target_os = "ios")]
        let _ = app.fs().stop_accessing_security_scoped_resource(source);
        if gate.0.load(Ordering::Acquire) == CANCELLED { Ok(false) } else { result }
    })
    .await
    .map_err(|error| AppError::new("INTERNAL", &error.to_string()))?
}

/// Serve verified originals to WebView's image loader without encoding them
/// into JSON, base64 or JavaScript strings. Wry dispatches Android resource
/// interception on a WebView worker, separate from the UI thread.
#[cfg(target_os = "android")]
pub(crate) fn display_image(
    ctx: tauri::UriSchemeContext<'_, tauri::Wry>,
    request: tauri::http::Request<Vec<u8>>,
) -> tauri::http::Response<Vec<u8>> {
    use tauri::http::{Method, Response, StatusCode};
    let read = || {
        if request.method() != Method::GET { return None; }
        let media = crate::adapters::display_ref::parse(request.uri().path())?;
        let state = ctx.app_handle().try_state::<AppState>()?;
        let library = state.library.read().ok()?.clone()?;
        let mime = match media.ext.as_str() {
            "png" => "image/png",
            "webp" => "image/webp",
            "jpg" => "image/jpeg",
            _ => return None,
        };
        Some((mime, library.display_bytes(&media).ok()?))
    };
    let mut response = match read() {
        Some((mime, bytes)) => {
            let mut response = Response::new(bytes);
            response.headers_mut().insert("content-type", tauri::http::HeaderValue::from_static(mime));
            response
        }
        None => {
            let mut response = Response::new(Vec::new());
            *response.status_mut() = StatusCode::NOT_FOUND;
            response
        }
    };
    response.headers_mut().insert("cache-control", tauri::http::HeaderValue::from_static("private, no-store"));
    response.headers_mut().insert("x-content-type-options", tauri::http::HeaderValue::from_static("nosniff"));
    response
}
