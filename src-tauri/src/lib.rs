pub mod commands;
pub mod export_runner;
pub mod mcp_server;
pub mod state;

use std::sync::Arc;

use state::{AppState, TauriEventSink, DEFAULT_MCP_PORT};
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let _ = tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "splice_tauri_lib=info,tower_http=warn".into()),
        )
        .try_init();

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .setup(|app| {
            let events = Arc::new(TauriEventSink::new(app.handle().clone()));
            let app_state = Arc::new(AppState::new(DEFAULT_MCP_PORT, events));
            app.manage(app_state.clone());

            tauri::async_runtime::spawn(async move {
                if let Err(err) = mcp_server::serve(app_state).await {
                    tracing::error!("Embedded MCP HTTP server exited with error: {err}");
                }
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_project,
            commands::new_project,
            commands::save_project,
            commands::load_project,
            commands::import_media,
            commands::execute_command,
            commands::undo,
            commands::redo,
            commands::get_history_status,
            commands::detect_silence_for_asset,
            commands::export_srt_file,
            commands::import_srt_text,
            commands::get_mcp_status,
            commands::get_ai_activity,
            commands::submit_frame_capture,
            commands::start_export,
            commands::cancel_export,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Splice Tauri application");
}
