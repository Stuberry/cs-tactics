use crate::{
    application::{dto::*, map_tools::{SaveMapToolsInput, VersionedMapTools}, projections::LibraryState, AppError, LibraryIdentity},
    domain::model::{MediaRef, VideoRef},
    host_contract::StartupStatus,
    runtime::LocalLibrary,
};
use std::{path::PathBuf, sync::Arc};
pub struct AppState {
    pub library: Option<Arc<LocalLibrary>>,
    pub host_root: PathBuf,
    pub startup_error: Option<String>,
    pub startup_path: Option<String>,
    pub warning: Option<String>,
}
impl AppState {
    fn library(&self) -> Result<Arc<LocalLibrary>, AppError> {
        self.library.clone().ok_or_else(|| AppError::new("NO_LIBRARY", "No library is open; choose an existing library"))
    }
}
#[tauri::command]
pub fn startup_status(state: tauri::State<'_, AppState>) -> StartupStatus {
    let path = state.library.as_ref().map(|library| library.path().to_string_lossy().into_owned())
        .or_else(|| state.startup_path.clone());
    StartupStatus { ready: state.library.is_some(), error: state.startup_error.clone(), path, warning: state.warning.clone() }
}
#[tauri::command]
pub async fn choose_startup_library(input: crate::application::media_cleanup::OpenLibraryInput) -> Result<crate::application::media_cleanup::OpenLibraryResult, AppError> {
    blocking(move || crate::host::launch(&input.path, input.remember)).await
}
// No AppState argument: these commands also work when startup has no library.
#[tauri::command]
pub async fn create_startup_library(input: crate::host_contract::CreateStartupLibraryInput) -> Result<crate::application::media_cleanup::OpenLibraryResult, AppError> {
    blocking(move || crate::host::create_startup_library(input)).await
}
#[tauri::command]
pub async fn restore_startup_library(input: crate::host_contract::RestoreStartupLibraryInput) -> Result<crate::application::RestoreLibraryResult, AppError> {
    blocking(move || crate::host::restore_startup_library(input)).await
}
#[tauri::command]
pub async fn remember_current_library(state: tauri::State<'_, AppState>) -> Result<(), AppError> {
    let library = state.library()?; let root = state.host_root.clone();
    blocking(move || crate::host::remember(&root, &library)).await
}
#[tauri::command]
pub async fn forget_default_library(state: tauri::State<'_, AppState>) -> Result<(), AppError> {
    let root = state.host_root.clone(); blocking(move || crate::host::forget(&root)).await
}
async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, AppError> + Send + 'static,
) -> Result<T, AppError> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| AppError::new("INTERNAL", &e.to_string()))?
}
#[tauri::command]
pub fn library_identity() -> LibraryIdentity {
    crate::application::library_identity()
}
#[tauri::command]
pub async fn library_state(
    state: tauri::State<'_, AppState>,
    map_id: Option<String>,
    selected_recipe_id: Option<String>,
) -> Result<LibraryState, AppError> {
    let library = state.library()?;
    blocking(move || library.service().library_state(map_id, selected_recipe_id)).await
}
#[tauri::command]
pub async fn query_workspace(state: tauri::State<'_, AppState>, filter: crate::application::workspace_query::WorkspaceFilter) -> Result<crate::application::workspace_query::WorkspaceQueryResult, AppError> {
    let library = state.library()?;
    blocking(move || library.service().query_workspace(filter)).await
}
#[tauri::command]
pub async fn map_tools(state: tauri::State<'_, AppState>, map_id: String) -> Result<VersionedMapTools, AppError> {
    let library = state.library()?;
    blocking(move || library.map_tools(&map_id)).await
}
#[tauri::command]
pub async fn save_map_tools(state: tauri::State<'_, AppState>, input: SaveMapToolsInput) -> Result<VersionedMapTools, AppError> {
    let library = state.library()?;
    blocking(move || library.save_map_tools(input)).await
}
#[tauri::command]
pub async fn library_preferences(state: tauri::State<'_, AppState>) -> Result<crate::application::preferences::VersionedPreferences, AppError> {
    let library = state.library()?; blocking(move || library.service().library_preferences()).await
}
#[tauri::command]
pub async fn save_library_preferences(state: tauri::State<'_, AppState>, input: crate::application::preferences::SavePreferencesInput) -> Result<crate::application::preferences::VersionedPreferences, AppError> {
    let library = state.library()?; blocking(move || library.service().save_library_preferences(input)).await
}
macro_rules! mutation {
    ($name:ident,$input:ty) => {
        #[tauri::command]
        pub async fn $name(
            state: tauri::State<'_, AppState>,
            input: $input,
        ) -> Result<MutationResult, AppError> {
            let library = state.library()?;
            blocking(move || library.service().$name(input)).await
        }
    };
}
mutation!(create_tag, CreateTagInput);
mutation!(edit_tag, EditTagInput);
mutation!(delete_tag, DeleteTagInput);
#[tauri::command]
pub async fn preview_delete_tag(state: tauri::State<'_, AppState>, input: PreviewDeleteTagInput) -> Result<DeleteTagPreview, AppError> {
    let library = state.library()?;
    blocking(move || library.service().preview_delete_tag(input)).await
}
mutation!(create_technique_tag, CreateTechniqueTagInput);
mutation!(rename_technique_tag, RenameTechniqueTagInput);
mutation!(create_group, CreateGroupInput);
mutation!(edit_group, EditGroupInput);
mutation!(delete_group, DeleteGroupInput);
#[tauri::command]
pub async fn group_view(state: tauri::State<'_, AppState>, input: GroupViewInput) -> Result<crate::application::groups::GroupView, AppError> {
    let library = state.library()?;
    blocking(move || library.service().group_view(input)).await
}
mutation!(create_location, CreateLocationInput);
mutation!(edit_location, EditLocationInput);
mutation!(delete_location_unreferenced, DeleteLocationUnreferencedInput);
#[tauri::command]
pub async fn preview_edit_location(
    state: tauri::State<'_, AppState>, input: EditLocationInput,
) -> Result<EditLocationPreview, AppError> {
    let library = state.library()?;
    blocking(move || library.service().preview_edit_location(input)).await
}
mutation!(create_map, CreateMapInput);
mutation!(edit_map, EditMapInput);
#[tauri::command]
pub async fn preview_edit_map(state: tauri::State<'_, AppState>, input: EditMapInput) -> Result<EditMapPreview, AppError> {
    let library = state.library()?;
    blocking(move || library.service().preview_edit_map(input)).await
}
mutation!(create_recipes, CreateRecipesInput);
mutation!(create_recipe, CreateRecipeInput);
mutation!(clone_recipe, CloneRecipeInput);
mutation!(edit_recipe, EditRecipeInput);
mutation!(delete_recipe, DeleteRecipeInput);
/// Preview an edit without committing it.
#[tauri::command]
pub async fn preview_edit_recipe(
    state: tauri::State<'_, AppState>,
    input: EditRecipeInput,
) -> Result<EditRecipePreview, AppError> {
    let library = state.library()?;
    blocking(move || library.service().preview_edit_recipe(input)).await
}
#[tauri::command]
pub async fn import_image(
    state: tauri::State<'_, AppState>,
    path: PathBuf,
) -> Result<MediaRef, AppError> {
    let library = state.library()?;
    blocking(move || library.import_image(&path)).await
}
#[tauri::command]
pub async fn import_image_paths(
    state: tauri::State<'_, AppState>, input: crate::application::image_import::PathImageBatch,
) -> Result<Vec<crate::application::image_import::ImageImportResult>, AppError> {
    let library = state.library()?;
    blocking(move || library.import_image_paths(input)).await
}
#[tauri::command]
pub fn import_image_bytes(
    state: tauri::State<'_, AppState>, request: tauri::ipc::Request<'_>,
) -> Result<MediaRef, AppError> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(AppError::new("INVALID_INPUT", "Expected raw image bytes"));
    };
    state.library()?.import_image_bytes(bytes)
}
#[tauri::command]
pub async fn preview_image(
    state: tauri::State<'_, AppState>, media: MediaRef,
) -> Result<String, AppError> {
    let library = state.library()?;
    blocking(move || library.preview_image(&media)).await
}
#[tauri::command]
pub async fn read_image(
    state: tauri::State<'_, AppState>,
    media: MediaRef,
) -> Result<String, AppError> {
    let library = state.library()?;
    blocking(move || library.read_image(&media)).await
}
#[tauri::command]
pub async fn export_backup(
    state: tauri::State<'_, AppState>,
    path: PathBuf,
) -> Result<(), AppError> {
    let library = state.library()?;
    blocking(move || library.export_backup(&path)).await
}

#[tauri::command]
pub fn cancel_backup(state: tauri::State<'_, AppState>) -> Result<bool, AppError> {
    Ok(state.library()?.cancel_backup())
}

#[tauri::command]
pub async fn preview_media_cleanup(
    state: tauri::State<'_, AppState>,
) -> Result<crate::application::media_cleanup::CleanupPreview, AppError> {
    let library = state.library()?;
    blocking(move || library.preview_cleanup()).await
}
#[tauri::command]
pub async fn confirm_media_cleanup(
    state: tauri::State<'_, AppState>, input: crate::application::media_cleanup::CleanupInput,
) -> Result<crate::application::media_cleanup::CleanupResult, AppError> {
    let library = state.library()?;
    blocking(move || library.confirm_cleanup(input)).await
}
#[tauri::command]
pub async fn library_info(
    state: tauri::State<'_, AppState>,
) -> Result<crate::application::media_cleanup::LibraryInfo, AppError> {
    let library = state.library()?;
    blocking(move || library.library_summary()).await
}
#[tauri::command]
pub async fn settings_catalog(state: tauri::State<'_, AppState>) -> Result<crate::application::library_settings::SettingsCatalog, AppError> {
    let library = state.library()?;
    blocking(move || library.settings_catalog()).await
}
#[tauri::command]
pub async fn settings_points(state: tauri::State<'_, AppState>, map_id: String) -> Result<Vec<crate::application::library_settings::SettingsPoint>, AppError> {
    let library = state.library()?;
    blocking(move || library.settings_points(&map_id)).await
}
#[tauri::command]
pub async fn open_existing_library(
    state: tauri::State<'_, AppState>, input: crate::application::media_cleanup::OpenLibraryInput,
) -> Result<crate::application::media_cleanup::OpenLibraryResult, AppError> {
    let library = state.library()?;
    blocking(move || { if library.path() == std::path::Path::new(&input.path) { return Err(AppError::new("INVALID_INPUT", "This library is already open")); } crate::host::launch(&input.path, input.remember) }).await
}
#[tauri::command]
pub async fn preview_copy_v1_library(
    state: tauri::State<'_, AppState>, input: crate::application::media_cleanup::PreviewCopyV1Input,
) -> Result<crate::application::media_cleanup::PreviewCopyV1Result, AppError> {
    let library = state.library()?;
    blocking(move || library.preview_copy_v1_library(input)).await
}
#[tauri::command]
pub async fn copy_v1_to_new_library(
    state: tauri::State<'_, AppState>, input: crate::application::media_cleanup::CopyV1LibraryInput,
) -> Result<crate::application::media_cleanup::CopyV1LibraryResult, AppError> {
    let library = state.library()?;
    blocking(move || library.copy_v1_to_new_library(input)).await
}
#[tauri::command]
pub async fn restore_to_new_library(
    state: tauri::State<'_, AppState>,
    input: crate::application::RestoreLibraryInput,
) -> Result<crate::application::RestoreLibraryResult, AppError> {
    let library = state.library()?;
    blocking(move || library.restore_to_new_library(input)).await
}

/// Open a caller-composed HTTP(S) URL with the system browser.
#[tauri::command]
pub async fn open_external_url(app: tauri::AppHandle, url: String) -> Result<(), AppError> {
    use tauri_plugin_opener::OpenerExt;
    let target = crate::host_contract::browser_url(&url)?;
    blocking(move || app.opener().open_url(target, None::<&str>)
        .map_err(|_| AppError::new("OPEN_URL", "Unable to open the system browser"))).await
}

/// Open only a saved reference at the revision the user is viewing.
#[tauri::command]
pub async fn open_recipe_video(
    app: tauri::AppHandle, state: tauri::State<'_, AppState>, map_id: String,
    recipe_id: String, expected_revision: u64,
) -> Result<(), AppError> {
    let library = state.library()?;
    blocking(move || {
        let view = library.service().library_state(Some(map_id), Some(recipe_id))?;
        if view.revision != expected_revision { return Err(AppError::new("CONFLICT", "Library has changed")); }
        let video = view.workspace.and_then(|w| w.selected_recipe).and_then(|v| v.recipe.video)
            .ok_or_else(|| AppError::new("NOT_FOUND", "Video reference not found"))?;
        open_video(&app, video)
    }).await
}

#[tauri::command]
pub async fn open_map_note_video(
    app: tauri::AppHandle, state: tauri::State<'_, AppState>, map_id: String,
    note_id: String, expected_revision: u64,
) -> Result<(), AppError> {
    let library = state.library()?;
    blocking(move || {
        let view = library.map_tools(&map_id)?;
        if view.revision != expected_revision { return Err(AppError::new("CONFLICT", "Map tools have changed")); }
        let video = view.data.notes.into_iter().find(|note| note.id == note_id).and_then(|note| note.video)
            .ok_or_else(|| AppError::new("NOT_FOUND", "Video reference not found"))?;
        open_video(&app, video)
    }).await
}

fn open_video(app: &tauri::AppHandle, video: VideoRef) -> Result<(), AppError> {
    use tauri_plugin_opener::OpenerExt;
    match video.kind.as_str() {
            "url" => {
                let raw = video.url.ok_or_else(|| AppError::new("INVALID_INPUT", "Video URL is missing"))?;
                let parsed = url::Url::parse(&raw).map_err(|_| AppError::new("INVALID_INPUT", "Invalid video URL"))?;
                if !["http", "https"].contains(&parsed.scheme()) || parsed.host_str().is_none() { return Err(AppError::new("INVALID_INPUT", "Only http and https URLs can be opened")); }
                app.opener().open_url(raw, None::<&str>).map_err(|_| AppError::new("OPEN_VIDEO", "Unable to open video URL"))?;
            }
            "local" => {
                let raw = video.file.ok_or_else(|| AppError::new("INVALID_INPUT", "Video file is missing; choose it again"))?;
                if !crate::application::map_tools::local_video_path(&raw).is_some_and(|path| std::fs::symlink_metadata(path).is_ok_and(|m| m.file_type().is_file())) {
                    return Err(AppError::new("OPEN_VIDEO", "Video file unavailable or unsupported; choose it again"));
                }
                app.opener().open_path(raw, None::<&str>).map_err(|_| AppError::new("OPEN_VIDEO", "Unable to open video; choose it again"))?;
            }
            _ => return Err(AppError::new("INVALID_INPUT", "Unsupported video reference")),
    }
    Ok(())
}

#[tauri::command]
pub async fn preview_legacy_v5(state: tauri::State<'_, AppState>, input: crate::application::legacy_review::PreviewInput) -> Result<crate::application::legacy_review::PreviewResult, AppError> {
    let library = state.library()?;
    blocking(move || library.preview_legacy_v5(input)).await
}

#[tauri::command]
pub async fn execute_legacy_v5(state:tauri::State<'_,AppState>,input:crate::application::legacy_execution::ExecuteLegacyInput)->Result<crate::application::legacy_execution::ExecuteLegacyResult,AppError> {
    let library=state.library()?; blocking(move || library.execute_legacy_v5(input)).await
}
#[tauri::command]
pub async fn legacy_source_records(state:tauri::State<'_,AppState>,input:crate::application::legacy_execution::SourceRecordsInput)->Result<crate::application::legacy_execution::SourceRecordsResult,AppError> {
    let library=state.library()?; blocking(move || library.legacy_source_records(input)).await
}

#[tauri::command]
pub async fn legacy_source_record_value(state:tauri::State<'_,AppState>,input:crate::application::legacy_execution::SourceRecordValueInput)->Result<crate::application::legacy_execution::SourceRecordValueResult,AppError> {
    let library=state.library()?;blocking(move || library.legacy_source_record_value(input)).await
}

#[tauri::command]
pub async fn update_check(token: Option<String>) -> Result<crate::updater::UpdateCheck, AppError> {
    blocking(move || crate::updater::net::check(token.as_deref()).map(|(check, _)| check)).await
}
/// Snapshot the library, download + verify the installer, launch it and exit.
#[tauri::command]
pub async fn update_install(
    app: tauri::AppHandle, state: tauri::State<'_, AppState>, input: crate::updater::UpdateInstallInput, token: Option<String>,
) -> Result<(), AppError> {
    use tauri::{Emitter, Manager};
    if !cfg!(windows) {
        return Err(AppError::new("NOT_SUPPORTED", "当前系统不支持应用内安装，请到发布页下载"));
    }
    let library = state.library.clone();
    let local_data = app.path().app_local_data_dir().map_err(|e| AppError::new("UPDATE_SNAPSHOT", &e.to_string()))?;
    let emitter = app.clone();
    let installer = blocking(move || {
        let (check, candidate) = crate::updater::net::check(token.as_deref())?;
        let candidate = candidate.filter(|c| check.available && c.release.version == input.version)
            .ok_or_else(|| AppError::new("UPDATE_NO_ASSET", "所选版本已不是可用的最新版本，请重新检查更新"))?;
        if let Some(library) = library {
            let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
            crate::updater::take_snapshot(&library, &local_data, now)?;
        }
        crate::updater::net::fetch_installer(&candidate, token.as_deref(), |downloaded, total| {
            let _ = emitter.emit("update-progress", crate::updater::UpdateProgress { downloaded, total });
        })
    }).await?;
    crate::updater::net::launch_installer(&installer)?;
    app.exit(0);
    Ok(())
}
