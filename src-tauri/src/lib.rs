use tauri::{Emitter, Manager};

#[doc(hidden)]
pub mod bridge;
mod conn_import;
mod duckdb_db;
mod mssql_db;
mod export;
mod files;
mod launch;
mod model;
mod mysql_db;
mod pg_db;
mod secrets;
mod session;
mod sqlite_db;
mod tls;
mod tunnel;
mod winauth;
#[cfg(test)]
mod tests;

/// Runs blocking network or disk work on a worker thread so the window
/// never freezes while a command is busy.
pub(crate) async fn off_thread<R, F>(f: F) -> Result<R, String>
where
    F: FnOnce() -> R + Send + 'static,
    R: Send + 'static,
{
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| format!("Internal error: {e}"))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    launch::allow_foreground_handoff();
    tauri::Builder::default()
        // First, so a second launch hands its file to this window before anything else starts.
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            launch::bring_to_front(app);
            if let Some(path) = launch::file_arg(&args, Some(std::path::Path::new(&cwd))) {
                let _ = app.emit("open-file", path);
            }
        }))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            // The window starts hidden and the page shows it once its theme is
            // applied. Show it anyway if the page never gets that far.
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(4));
                if let Some(window) = handle.get_webview_window("main") {
                    if !window.is_visible().unwrap_or(true) {
                        let _ = window.show();
                    }
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            session::db_connect,
            session::db_test,
            session::db_disconnect,
            session::db_disconnect_all,
            session::db_release,
            session::db_run,
            session::db_cancel,
            session::db_export,
            secrets::secret_set,
            secrets::secret_get,
            secrets::secret_delete,
            files::read_text_file,
            files::write_text_file,
            files::write_binary_file,
            files::file_info,
            winauth::windows_user,
            conn_import::import_source,
            launch::startup_file,
            launch::database_kind,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
