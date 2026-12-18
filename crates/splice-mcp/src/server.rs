use anyhow::Result;
use serde_json::{json, Value};
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncWrite, AsyncWriteExt};
use tracing::{debug, error, info, warn};

use crate::bridge::SpliceBridge;
use crate::protocol::{
    JsonRpcRequest, JsonRpcResponse, ToolCallParams, ToolCallResult, ERR_INVALID_PARAMS,
    ERR_INVALID_REQUEST, ERR_METHOD_NOT_FOUND, ERR_PARSE_ERROR, JSONRPC_VERSION,
    MCP_PROTOCOL_VERSION,
};
use crate::tools::{all_tools, is_forbidden_tool, is_known_tool};

const SERVER_NAME: &str = "splice-mcp";
const SERVER_VERSION: &str = env!("CARGO_PKG_VERSION");

/// Core MCP JSON-RPC 2.0 server over stdio.
#[derive(Debug, Clone)]
pub struct McpServer {
    bridge: SpliceBridge,
}

impl McpServer {
    pub fn new(bridge: SpliceBridge) -> Self {
        Self { bridge }
    }

    /// Process a single line of JSON-RPC 2.0 input.
    ///
    /// Returns `None` for notifications (requests without an `id`), as required
    /// by JSON-RPC 2.0.
    pub async fn handle_line(&self, line: &str) -> Option<JsonRpcResponse> {
        let req: JsonRpcRequest = match serde_json::from_str(line) {
            Ok(req) => req,
            Err(err) => {
                warn!(error = %err, "failed to parse JSON-RPC request");
                return Some(JsonRpcResponse::err(
                    Value::Null,
                    ERR_PARSE_ERROR,
                    format!("Parse error: {}", err),
                    None,
                ));
            }
        };

        if req.jsonrpc != JSONRPC_VERSION {
            let id = req.id.unwrap_or(Value::Null);
            return Some(JsonRpcResponse::err(
                id,
                ERR_INVALID_REQUEST,
                format!(
                    "Unsupported jsonrpc version '{}'; expected '{}'",
                    req.jsonrpc, JSONRPC_VERSION
                ),
                None,
            ));
        }

        // JSON-RPC notifications have no `id` and MUST NOT receive a response.
        let Some(id) = req.id else {
            debug!(method = %req.method, "received MCP notification");
            match req.method.as_str() {
                "notifications/initialized" => {
                    info!("MCP client initialized");
                }
                "notifications/cancelled" => {
                    debug!("MCP client cancelled a request");
                }
                other => {
                    debug!(method = other, "ignoring unhandled notification");
                }
            }
            return None;
        };

        debug!(method = %req.method, id = %id, "handling MCP request");

        let response = match req.method.as_str() {
            "initialize" => self.handle_initialize(id),
            "ping" => JsonRpcResponse::ok(id, json!({})),
            "tools/list" => self.handle_tools_list(id),
            "tools/call" => self.handle_tools_call(id, req.params).await,
            unknown => JsonRpcResponse::err(
                id,
                ERR_METHOD_NOT_FOUND,
                format!("Method not found: {}", unknown),
                None,
            ),
        };

        Some(response)
    }

    fn handle_initialize(&self, id: Value) -> JsonRpcResponse {
        JsonRpcResponse::ok(
            id,
            json!({
                "protocolVersion": MCP_PROTOCOL_VERSION,
                "capabilities": {
                    "tools": {
                        "listChanged": false
                    }
                },
                "serverInfo": {
                    "name": SERVER_NAME,
                    "version": SERVER_VERSION
                },
                "instructions": "Splice AI Video Editor MCP bridge. Inspect projects, preview composited frames and storyboards visually, detect silences, edit timelines, add/edit subtitles, and adjust audio. Video export and disk file deletion are intentionally disabled for safety."
            }),
        )
    }

    fn handle_tools_list(&self, id: Value) -> JsonRpcResponse {
        let tools = all_tools();
        JsonRpcResponse::ok(id, json!({ "tools": tools }))
    }

    async fn handle_tools_call(&self, id: Value, params: Option<Value>) -> JsonRpcResponse {
        let Some(params_val) = params else {
            return JsonRpcResponse::err(
                id,
                ERR_INVALID_PARAMS,
                "Missing params for tools/call",
                None,
            );
        };

        let call: ToolCallParams = match serde_json::from_value(params_val) {
            Ok(c) => c,
            Err(err) => {
                return JsonRpcResponse::err(
                    id,
                    ERR_INVALID_PARAMS,
                    format!("Invalid tools/call params: {}", err),
                    None,
                );
            }
        };

        // Security defense-in-depth: never allow export/render/delete_file tools.
        if is_forbidden_tool(&call.name) {
            warn!(tool = %call.name, "blocked forbidden tool call");
            let result = ToolCallResult::error(format!(
                "Security policy violation: tool '{}' is permanently disabled in Splice MCP. \
                 Use get_preview_frame or get_timeline_storyboard for visual inspection instead.",
                call.name
            ));
            return JsonRpcResponse::ok(id, serde_json::to_value(result).unwrap_or_else(|_| json!({})));
        }

        if !is_known_tool(&call.name) {
            let result = ToolCallResult::error(format!(
                "Unknown tool '{}'. Call tools/list to inspect available Splice tools.",
                call.name
            ));
            return JsonRpcResponse::ok(id, serde_json::to_value(result).unwrap_or_else(|_| json!({})));
        }

        // Also validate batch_edit sub-operations against the security denylist.
        if call.name == "batch_edit" {
            if let Some(ops) = call
                .arguments
                .as_ref()
                .and_then(|a| a.get("operations"))
                .and_then(|o| o.as_array())
            {
                for op in ops {
                    if let Some(sub_tool) = op.get("tool").and_then(|t| t.as_str()) {
                        if is_forbidden_tool(sub_tool) || !is_known_tool(sub_tool) {
                            let result = ToolCallResult::error(format!(
                                "Rejected batch_edit: sub-operation tool '{}' is not allowed.",
                                sub_tool
                            ));
                            return JsonRpcResponse::ok(
                                id,
                                serde_json::to_value(result).unwrap_or_else(|_| json!({})),
                            );
                        }
                    }
                }
            }
        }

        let args = call.arguments.unwrap_or_else(|| json!({}));
        let result = self.bridge.call_tool(&call.name, args).await;
        JsonRpcResponse::ok(
            id,
            serde_json::to_value(result).unwrap_or_else(|_| json!({})),
        )
    }

    /// Run the line-delimited JSON-RPC 2.0 loop until EOF.
    pub async fn run_stdio<R, W>(&self, mut reader: R, mut writer: W) -> Result<()>
    where
        R: AsyncBufRead + Unpin,
        W: AsyncWrite + Unpin,
    {
        let mut line = String::new();
        loop {
            line.clear();
            let bytes_read = reader.read_line(&mut line).await?;
            if bytes_read == 0 {
                debug!("stdin EOF reached, shutting down splice-mcp");
                break;
            }

            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }

            if let Some(response) = self.handle_line(trimmed).await {
                let serialized = match serde_json::to_string(&response) {
                    Ok(s) => s,
                    Err(err) => {
                        error!(error = %err, "failed to serialize JSON-RPC response");
                        continue;
                    }
                };
                writer.write_all(serialized.as_bytes()).await?;
                writer.write_all(b"\n").await?;
                writer.flush().await?;
            }
        }
        Ok(())
    }
}
