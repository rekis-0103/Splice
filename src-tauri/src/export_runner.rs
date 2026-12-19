use std::process::Stdio;
use std::sync::Arc;

use splice_core::export::{build_ffmpeg_export_args, ExportSettings};
use splice_core::media::resolve_binary;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
use tokio::process::Command as TokioCommand;
use tokio::sync::oneshot;

use crate::state::{AppState, ExportProgress};

fn parse_progress_time_ms(line: &str) -> Option<u64> {
    if let Some(val) = line.strip_prefix("out_time_us=") {
        let trimmed = val.trim();
        if trimmed == "N/A" {
            return None;
        }
        return trimmed.parse::<i64>().ok().map(|us| (us.max(0) as u64) / 1000);
    }
    if let Some(val) = line.strip_prefix("out_time_ms=") {
        let trimmed = val.trim();
        if trimmed == "N/A" {
            return None;
        }
        // FFmpeg's -progress out_time_ms is emitted in microseconds despite the field name.
        return trimmed.parse::<i64>().ok().map(|us| (us.max(0) as u64) / 1000);
    }
    None
}

pub async fn start_export_task(
    state: Arc<AppState>,
    settings: ExportSettings,
) -> Result<String, String> {
    {
        let guard = state
            .export_cancel
            .lock()
            .map_err(|_| "export_cancel lock poisoned".to_string())?;
        if guard.is_some() {
            return Err(
                "An export is already in progress. Cancel it before starting a new one."
                    .to_string(),
            );
        }
    }

    let project = {
        let engine = state
            .engine
            .lock()
            .map_err(|_| "Timeline engine lock poisoned".to_string())?;
        engine.project().clone()
    };

    let total_ms = project.total_duration_ms().max(1);
    let args = build_ffmpeg_export_args(&project, &settings).map_err(|e| e.to_string())?;
    let ffmpeg_bin = resolve_binary("ffmpeg");
    let output_path = settings.output_path.clone();

    let (cancel_tx, mut cancel_rx) = oneshot::channel::<()>();
    {
        let mut guard = state
            .export_cancel
            .lock()
            .map_err(|_| "export_cancel lock poisoned".to_string())?;
        *guard = Some(cancel_tx);
    }

    let state_task = state.clone();
    let out_path_task = output_path.clone();

    tokio::spawn(async move {
        state_task.events.emit_export_progress(&ExportProgress {
            percent: 0.0,
            current_ms: 0,
            total_ms,
            status: "running".to_string(),
            output_path: out_path_task.clone(),
            error: None,
        });

        let mut cmd = TokioCommand::new(&ffmpeg_bin);
        cmd.args(&args)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);

        #[cfg(windows)]
        {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(err) => {
                clear_cancel_slot(&state_task);
                state_task.events.emit_export_progress(&ExportProgress {
                    percent: 0.0,
                    current_ms: 0,
                    total_ms,
                    status: "error".to_string(),
                    output_path: out_path_task,
                    error: Some(format!("Failed to launch FFmpeg: {err}")),
                });
                return;
            }
        };

        let stdout = child.stdout.take();
        let stderr = child.stderr.take();

        let stderr_task = tokio::spawn(async move {
            let mut buf = String::new();
            if let Some(mut err_pipe) = stderr {
                let _ = err_pipe.read_to_string(&mut buf).await;
            }
            buf
        });

        let mut current_ms: u64 = 0;
        let mut cancelled = false;

        if let Some(out_pipe) = stdout {
            let mut lines = BufReader::new(out_pipe).lines();
            loop {
                tokio::select! {
                    _ = &mut cancel_rx => {
                        cancelled = true;
                        let _ = child.kill().await;
                        break;
                    }
                    line_res = lines.next_line() => {
                        match line_res {
                            Ok(Some(line)) => {
                                if let Some(ms) = parse_progress_time_ms(&line) {
                                    current_ms = ms.min(total_ms);
                                } else if line.trim() == "progress=continue" {
                                    let percent = ((current_ms as f32 / total_ms as f32) * 100.0).clamp(0.0, 99.5);
                                    state_task.events.emit_export_progress(&ExportProgress {
                                        percent,
                                        current_ms,
                                        total_ms,
                                        status: "running".to_string(),
                                        output_path: out_path_task.clone(),
                                        error: None,
                                    });
                                }
                            }
                            Ok(None) | Err(_) => break,
                        }
                    }
                }
            }
        } else {
            tokio::select! {
                _ = &mut cancel_rx => {
                    cancelled = true;
                    let _ = child.kill().await;
                }
                _ = child.wait() => {}
            }
        }

        let exit_status = child.wait().await;
        clear_cancel_slot(&state_task);

        if cancelled {
            state_task.events.emit_export_progress(&ExportProgress {
                percent: ((current_ms as f32 / total_ms as f32) * 100.0).clamp(0.0, 99.0),
                current_ms,
                total_ms,
                status: "cancelled".to_string(),
                output_path: out_path_task,
                error: None,
            });
            return;
        }

        let stderr_output = stderr_task.await.unwrap_or_default();

        match exit_status {
            Ok(status) if status.success() => {
                state_task.events.emit_export_progress(&ExportProgress {
                    percent: 100.0,
                    current_ms: total_ms,
                    total_ms,
                    status: "done".to_string(),
                    output_path: out_path_task,
                    error: None,
                });
            }
            Ok(status) => {
                let tail: String = stderr_output
                    .lines()
                    .rev()
                    .take(8)
                    .collect::<Vec<_>>()
                    .into_iter()
                    .rev()
                    .collect::<Vec<_>>()
                    .join("\n");
                let msg = if tail.is_empty() {
                    format!("FFmpeg exited with status {status}")
                } else {
                    format!("FFmpeg exited with status {status}: {tail}")
                };
                state_task.events.emit_export_progress(&ExportProgress {
                    percent: ((current_ms as f32 / total_ms as f32) * 100.0).clamp(0.0, 99.0),
                    current_ms,
                    total_ms,
                    status: "error".to_string(),
                    output_path: out_path_task,
                    error: Some(msg),
                });
            }
            Err(err) => {
                state_task.events.emit_export_progress(&ExportProgress {
                    percent: ((current_ms as f32 / total_ms as f32) * 100.0).clamp(0.0, 99.0),
                    current_ms,
                    total_ms,
                    status: "error".to_string(),
                    output_path: out_path_task,
                    error: Some(format!("Failed waiting for FFmpeg: {err}")),
                });
            }
        }
    });

    Ok(output_path)
}

pub fn cancel_export_task(state: &AppState) -> Result<(), String> {
    let tx = {
        let mut guard = state
            .export_cancel
            .lock()
            .map_err(|_| "export_cancel lock poisoned".to_string())?;
        guard.take()
    };

    if let Some(sender) = tx {
        let _ = sender.send(());
    }
    Ok(())
}

fn clear_cancel_slot(state: &AppState) {
    if let Ok(mut guard) = state.export_cancel.lock() {
        *guard = None;
    }
}
