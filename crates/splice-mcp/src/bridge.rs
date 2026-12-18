use std::time::Duration;

use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tracing::{debug, warn};

use crate::protocol::ToolCallResult;

pub const DEFAULT_SPLICE_MCP_URL: &str = "http://127.0.0.1:41920";
const DEFAULT_TIMEOUT_SECS: u64 = 30;

#[derive(Debug, Serialize)]
struct BridgeRequest<'a> {
    tool: &'a str,
    arguments: Value,
}

#[derive(Debug, Deserialize)]
struct BridgeResponse {
    ok: bool,
    #[serde(default)]
    content: Option<Vec<Value>>,
    #[serde(default)]
    error: Option<String>,
}

/// HTTP client bridging MCP tool calls to the running Splice Tauri desktop app.
#[derive(Debug, Clone)]
pub struct SpliceBridge {
    base_url: String,
    client: Client,
}

impl SpliceBridge {
    /// Creates a bridge using `SPLICE_MCP_URL` or the default `http://127.0.0.1:41920`.
    pub fn from_env() -> Self {
        let url = std::env::var("SPLICE_MCP_URL")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| DEFAULT_SPLICE_MCP_URL.to_string());
        Self::new(url)
    }

    pub fn new(base_url: impl Into<String>) -> Self {
        let normalized = base_url.into().trim_end_matches('/').to_string();
        let client = Client::builder()
            .timeout(Duration::from_secs(DEFAULT_TIMEOUT_SECS))
            .build()
            .expect("failed to construct reqwest HTTP client");
        Self {
            base_url: normalized,
            client,
        }
    }

    pub fn base_url(&self) -> &str {
        &self.base_url
    }

    /// Forward an MCP tool call to `POST {SPLICE_MCP_URL}/api/mcp/call`.
    pub async fn call_tool(&self, name: &str, arguments: Value) -> ToolCallResult {
        let endpoint = format!("{}/api/mcp/call", self.base_url);
        let payload = BridgeRequest {
            tool: name,
            arguments: if arguments.is_null() {
                json!({})
            } else {
                arguments
            },
        };

        debug!(tool = name, endpoint = %endpoint, "forwarding MCP tool call to Splice app");

        let response = match self.client.post(&endpoint).json(&payload).send().await {
            Ok(resp) => resp,
            Err(err) => {
                if err.is_connect() {
                    warn!(endpoint = %endpoint, "could not connect to Splice desktop app");
                    return ToolCallResult::error(format!(
                        "Could not connect to the Splice desktop app at {} (connection refused). \
                         Please ask the user to open Splice first, then retry the '{}' tool.",
                        self.base_url, name
                    ));
                }
                if err.is_timeout() {
                    warn!(tool = name, "Splice bridge request timed out");
                    return ToolCallResult::error(format!(
                        "Timed out waiting for the Splice desktop app to complete '{}'. \
                         Make sure Splice is responsive and retry.",
                        name
                    ));
                }
                warn!(error = %err, "Splice bridge HTTP transport error");
                return ToolCallResult::error(format!(
                    "Failed to reach Splice desktop app at {}: {}",
                    self.base_url, err
                ));
            }
        };

        let status = response.status();
        let body_text = match response.text().await {
            Ok(text) => text,
            Err(err) => {
                return ToolCallResult::error(format!(
                    "Failed to read response from Splice desktop app (HTTP {}): {}",
                    status, err
                ));
            }
        };

        match serde_json::from_str::<BridgeResponse>(&body_text) {
            Ok(parsed) => {
                if parsed.ok {
                    let content = parsed.content.unwrap_or_else(|| {
                        vec![json!({
                            "type": "text",
                            "text": "OK"
                        })]
                    });
                    ToolCallResult::ok(content)
                } else {
                    let msg = parsed.error.unwrap_or_else(|| {
                        format!("Splice returned an error for tool '{}' (HTTP {})", name, status)
                    });
                    ToolCallResult::error(msg)
                }
            }
            Err(err) => {
                if !status.is_success() {
                    ToolCallResult::error(format!(
                        "Splice returned HTTP {} for tool '{}': {}",
                        status, name, body_text
                    ))
                } else {
                    ToolCallResult::error(format!(
                        "Invalid JSON response from Splice desktop app for '{}': {} (body: {})",
                        name, err, body_text
                    ))
                }
            }
        }
    }
}
