pub mod adapters;
pub mod application;
pub mod domain;
pub mod host_contract;
pub mod runtime;
pub mod host;
#[cfg(feature = "desktop")]
mod transport;
#[cfg(all(feature = "desktop", mobile))]
mod mobile;

#[cfg(feature = "desktop")]
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    use tauri::Manager;
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let app_data = app.path().app_data_dir()?;
            // Sibling storage keeps host selection outside even an old root library.
            let mut host_name = app_data.as_os_str().to_os_string();
            host_name.push(".host-config");
            let host_root = if cfg!(mobile) {
                app_data.join("host-config")
            } else {
                std::path::PathBuf::from(host_name)
            };
            let override_dir = std::env::var_os("CS2_TACTICS_DATA_DIR");
            let override_path = override_dir.as_ref().map(std::path::PathBuf::from);
            let (opened, startup_path) = if cfg!(mobile) && override_path.is_none() {
                host::open_mobile_initial(&app_data, &host_root)
            } else {
                host::open_initial(&app_data, &host_root, override_path.as_deref(), std::env::var_os("CS2_TACTICS_EXISTING_ONLY").is_some())
            };
            let opened = opened.and_then(|mut library| {
                library.set_host_local_data(&app.path().app_local_data_dir().map_err(|e| application::AppError::new("STORAGE", &e.to_string()))?)?;
                if let Ok(cache_dir) = app.path().app_cache_dir() {
                    let _ = library.set_thumbnail_cache_dir(&cache_dir);
                }
                Ok(library)
            });
            let remember_opened = override_dir.is_some() && std::env::var_os("CS2_TACTICS_EXISTING_ONLY").is_some() && std::env::var_os("CS2_TACTICS_REMEMBER_OPENED_LIBRARY").is_some();
            let (library, startup_error, warning) = host::finish_open(&host_root, opened, remember_opened);
            app.manage(transport::AppState { library: std::sync::RwLock::new(library), host_root, startup_error, startup_path, warning });
            Ok(())
        });
    #[cfg(target_os = "android")]
    let builder = builder.register_uri_scheme_protocol("cs2image", mobile::display_image);
    #[cfg(mobile)]
    let builder = builder.plugin(tauri_plugin_fs::init()).manage(mobile::ImportGate::default())
        .invoke_handler(tauri::generate_handler![
            transport::startup_status,
            transport::library_identity,
            transport::library_info,
            transport::settings_catalog,
            transport::settings_points,
            transport::library_state,
            transport::query_workspace,
            transport::library_preferences,
            transport::save_library_preferences,
            transport::group_view,
            transport::preview_image,
            transport::read_image,
            transport::open_external_url,
            transport::open_recipe_video,
            mobile::cancel_mobile_import,
            mobile::import_mobile_backup
        ]);
    #[cfg(desktop)]
    let builder = builder.invoke_handler(tauri::generate_handler![
            transport::startup_status,
            transport::choose_startup_library,
            transport::create_startup_library,
            transport::restore_startup_library,
            transport::remember_current_library,
            transport::forget_default_library,
            transport::preview_legacy_v5,
            transport::execute_legacy_v5,
            transport::legacy_source_records,
            transport::legacy_source_record_value,
            transport::library_identity,
            transport::library_state,
            transport::query_workspace,
            transport::library_preferences,
            transport::save_library_preferences,
            transport::open_recipe_video,
            transport::open_external_url,
            transport::create_group,
            transport::edit_group,
            transport::delete_group,
            transport::group_view,
            transport::create_tag,
            transport::edit_tag,
            transport::delete_tag,
            transport::preview_delete_tag,
            transport::create_technique_tag,
            transport::rename_technique_tag,
            transport::create_location,
            transport::preview_edit_location,
            transport::edit_location,
            transport::delete_location_unreferenced,
            transport::create_map,
            transport::edit_map,
            transport::preview_edit_map,
            transport::create_recipes,
            transport::create_recipe,
            transport::clone_recipe,
            transport::edit_recipe,
            transport::preview_edit_recipe,
            transport::delete_recipe,
            transport::import_image,
            transport::import_image_paths,
            transport::import_image_bytes,
            transport::preview_image,
            transport::read_image,
            transport::export_backup,
            transport::cancel_backup,
            transport::restore_to_new_library,
            transport::preview_media_cleanup,
            transport::confirm_media_cleanup,
            transport::copy_v1_to_new_library,
            transport::preview_copy_v1_library,
            transport::library_info,
            transport::settings_catalog,
            transport::settings_points,
            transport::open_existing_library
        ]);
    builder.run(tauri::generate_context!())
        .expect("failed to start application");
}
