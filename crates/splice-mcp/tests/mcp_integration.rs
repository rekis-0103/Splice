use std::collections::HashSet;
use std::io::Cursor;

use serde_json::{json, Value};
use splice_mcp::bridge::SpliceBridge;
use splice_mcp::protocol::MCP_PROTOCOL_VERSION;
use splice_mcp::server::McpServer;
use splice_mcp::tools::all_tools;
use tokio::io::{AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpListener;

/// Minimal mock HTTP/1.1 server that accepts a single request, captures the
/// parsed JSON body, and replies with the given status line and JSON body.
async fn spawn_mock_http_server(
    response_body: Value,
) -> (String, tokio::task::JoinHandle<Value>) {
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind mock listener");
    let addr = listener.local_addr().expect("local_addr");
    let base_url = format!("http://{}", addr);

    let handle = tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.expect("accept connection");

        // Read HTTP headers + body.
        let mut buf = Vec::new();
        let mut tmp = [0u8; 4096];
        let mut header_end = None;
        let mut content_length: usize = 0;

        loop {
            let n = socket.read(&mut tmp).await.expect("read socket");
            if n == 0 {
                break;
            }
            buf.extend_from_slice(&tmp[..n]);

            if header_end.is_none() {
                if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                    let end = pos + 4;
                    header_end = Some(end);
                    let headers_str = String::from_utf8_lossy(&buf[..pos]);
                    for line in headers_str.lines() {
                        if let Some((k, v)) = line.split_once(':') {
                            if k.trim().eq_ignore_ascii_case("content-length") {
                                content_length = v.trim().parse().unwrap_or(0);
                            }
                        }
                    }
                }
            }

            if let Some(end) = header_end {
                if buf.len() >= end + content_length {
                    break;
                }
            }
        }

        let end = header_end.expect("missing HTTP header terminator");
        let body_bytes = &buf[end..end + content_length];
        let captured: Value =
            serde_json::from_slice(body_bytes).expect("request body must be valid JSON");

        let resp_json = serde_json::to_string(&response_body).expect("serialize response");
        let http_resp = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            resp_json.len(),
            resp_json
        );
        socket
            .write_all(http_resp.as_bytes())
            .await
            .expect("write response");
        socket.shutdown().await.ok();

        captured
    });

    (base_url, handle)
}

#[tokio::test]
async fn test_initialize_and_ping_and_notification() {
    let server = McpServer::new(SpliceBridge::new("http://127.0.0.1:1"));

    // initialize
    let init_req = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": "2024-11-05",
            "capabilities": {},
            "clientInfo": { "name": "test-client", "version": "1.0.0" }
        }
    });
    let resp = server
        .handle_line(&init_req.to_string())
        .await
        .expect("initialize must return a response");
    assert!(resp.error.is_none());
    let result = resp.result.expect("result present");
    assert_eq!(result["protocolVersion"], MCP_PROTOCOL_VERSION);
    assert_eq!(result["serverInfo"]["name"], "splice-mcp");
    assert!(result["capabilities"]["tools"].is_object());

    // notifications/initialized MUST return None
    let notif = json!({
        "jsonrpc": "2.0",
        "method": "notifications/initialized"
    });
    assert!(server.handle_line(&notif.to_string()).await.is_none());

    // ping
    let ping_req = json!({
        "jsonrpc": "2.0",
        "id": "ping-1",
        "method": "ping"
    });
    let ping_resp = server
        .handle_line(&ping_req.to_string())
        .await
        .expect("ping must return a response");
    assert_eq!(ping_resp.id, json!("ping-1"));
    assert_eq!(ping_resp.result, Some(json!({})));
}

#[tokio::test]
async fn test_tools_list_schemas_and_security_policy() {
    let server = McpServer::new(SpliceBridge::new("http://127.0.0.1:1"));
    let req = json!({
        "jsonrpc": "2.0",
        "id": 2,
        "method": "tools/list"
    });
    let resp = server
        .handle_line(&req.to_string())
        .await
        .expect("tools/list must return a response");
    assert!(resp.error.is_none());

    let tools = resp.result.unwrap()["tools"]
        .as_array()
        .expect("tools array")
        .clone();

    let expected_tools = [
        "get_project_info",
        "get_timeline_state",
        "import_media",
        "get_preview_frame",
        "get_timeline_storyboard",
        "detect_silence",
        "get_audio_levels",
        "add_clip",
        "move_clip",
        "trim_clip",
        "split_clip",
        "delete_clip",
        "set_clip_speed",
        "batch_edit",
        "add_text_overlay",
        "update_text_overlay",
        "import_srt",
        "export_srt",
        "set_clip_audio",
        "detach_audio",
        "set_clip_transform",
        "set_clip_color",
        "add_transition",
        "remove_transition",
        "set_keyframe",
        "delete_keyframe",
        "undo",
        "redo",
        "seek_playhead",
    ];

    let mut seen = HashSet::new();
    for tool in &tools {
        let name = tool["name"].as_str().expect("tool name string");
        let desc = tool["description"].as_str().expect("tool description string");
        assert!(!name.is_empty());
        assert!(!desc.is_empty());
        assert!(seen.insert(name.to_string()), "duplicate tool: {}", name);

        // SECURITY RULE: No video export, render, or disk file deletion tool!
        let lower = name.to_ascii_lowercase();
        assert_ne!(lower, "export_video", "forbidden export_video tool found");
        assert_ne!(lower, "start_export", "forbidden start_export tool found");
        assert_ne!(lower, "cancel_export", "forbidden cancel_export tool found");
        assert!(!lower.contains("render"), "forbidden render tool found: {}", name);
        assert!(
            !lower.contains("delete_file") && !lower.contains("remove_file"),
            "forbidden file deletion tool found: {}",
            name
        );

        // Validate JSON Schema structure
        let schema = &tool["inputSchema"];
        assert_eq!(schema["type"], "object", "schema type must be object for {}", name);
        let props = schema["properties"]
            .as_object()
            .unwrap_or_else(|| panic!("properties must be an object for {}", name));
        if let Some(required) = schema.get("required").and_then(|r| r.as_array()) {
            for req_field in required {
                let key = req_field.as_str().expect("required entry string");
                assert!(
                    props.contains_key(key),
                    "required field '{}' missing from properties of tool '{}'",
                    key,
                    name
                );
            }
        }
    }

    for expected in expected_tools {
        assert!(seen.contains(expected), "missing required tool: {}", expected);
    }
    assert_eq!(all_tools().len(), 29);
    assert_eq!(all_tools().len(), expected_tools.len());

    // Spot-check Milestone 3 tool schemas (enums & required fields)
    let by_name = |n: &str| {
        tools
            .iter()
            .find(|t| t["name"] == n)
            .unwrap_or_else(|| panic!("missing tool {}", n))
    };
    let add_tr = by_name("add_transition");
    assert_eq!(
        add_tr["inputSchema"]["properties"]["transition_type"]["enum"],
        json!(["crossfade", "dissolve", "wipeLeft", "wipeRight", "slideLeft", "slideRight"])
    );
    assert_eq!(
        add_tr["inputSchema"]["properties"]["position"]["enum"],
        json!(["in", "out"])
    );
    let set_kf = by_name("set_keyframe");
    assert_eq!(
        set_kf["inputSchema"]["properties"]["property"]["enum"],
        json!(["x", "y", "scaleX", "scaleY", "rotation", "opacity", "brightness", "contrast", "saturation", "volume"])
    );
    assert_eq!(
        set_kf["inputSchema"]["properties"]["easing"]["enum"],
        json!(["linear", "easeIn", "easeOut", "easeInOut"])
    );
}

#[tokio::test]
async fn test_forbidden_tools_blocked_in_tools_call() {
    let server = McpServer::new(SpliceBridge::new("http://127.0.0.1:1"));

    for forbidden in ["export_video", "start_export", "cancel_export", "render", "delete_file"] {
        let req = json!({
            "jsonrpc": "2.0",
            "id": 99,
            "method": "tools/call",
            "params": {
                "name": forbidden,
                "arguments": {}
            }
        });
        let resp = server.handle_line(&req.to_string()).await.unwrap();
        let res = resp.result.unwrap();
        assert_eq!(res["isError"], json!(true));
        let text = res["content"][0]["text"].as_str().unwrap();
        assert!(
            text.contains("Security policy") || text.contains("disabled"),
            "expected security policy error for {}, got: {}",
            forbidden,
            text
        );
    }

    // batch_edit containing forbidden sub-op must also be rejected
    let batch_req = json!({
        "jsonrpc": "2.0",
        "id": 100,
        "method": "tools/call",
        "params": {
            "name": "batch_edit",
            "arguments": {
                "operations": [
                    { "tool": "export_video", "arguments": {} }
                ]
            }
        }
    });
    let resp = server.handle_line(&batch_req.to_string()).await.unwrap();
    let res = resp.result.unwrap();
    assert_eq!(res["isError"], json!(true));
}

#[tokio::test]
async fn test_connection_refused_returns_helpful_mcp_error() {
    // Bind and immediately drop a port so we get a guaranteed-closed localhost port.
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let closed_port = listener.local_addr().unwrap().port();
    drop(listener);

    let server = McpServer::new(SpliceBridge::new(format!("http://127.0.0.1:{}", closed_port)));
    let req = json!({
        "jsonrpc": "2.0",
        "id": 3,
        "method": "tools/call",
        "params": {
            "name": "get_project_info",
            "arguments": {}
        }
    });
    let resp = server.handle_line(&req.to_string()).await.unwrap();
    assert!(resp.error.is_none(), "tool errors should be MCP ToolCallResult isError=true");
    let res = resp.result.unwrap();
    assert_eq!(res["isError"], json!(true));
    let msg = res["content"][0]["text"].as_str().unwrap();
    assert!(
        msg.to_ascii_lowercase().contains("open splice"),
        "expected helpful 'open Splice' guidance, got: {}",
        msg
    );
}

#[tokio::test]
async fn test_tools_call_forwards_image_content_for_preview_frame() {
    let fake_png_b64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    let mock_reply = json!({
        "ok": true,
        "content": [
            {
                "type": "image",
                "data": fake_png_b64,
                "mimeType": "image/png"
            },
            {
                "type": "text",
                "text": "Captured preview frame at 1250ms (960x540)."
            }
        ]
    });

    let (base_url, handle) = spawn_mock_http_server(mock_reply).await;
    let server = McpServer::new(SpliceBridge::new(base_url));

    let req = json!({
        "jsonrpc": "2.0",
        "id": 42,
        "method": "tools/call",
        "params": {
            "name": "get_preview_frame",
            "arguments": {
                "timestamp_ms": 1250,
                "max_width": 960
            }
        }
    });

    let resp = server.handle_line(&req.to_string()).await.unwrap();
    assert!(resp.error.is_none());
    let res = resp.result.unwrap();
    assert!(res.get("isError").is_none());

    let content = res["content"].as_array().unwrap();
    assert_eq!(content.len(), 2);
    assert_eq!(content[0]["type"], "image");
    assert_eq!(content[0]["mimeType"], "image/png");
    assert_eq!(content[0]["data"], fake_png_b64);
    assert_eq!(content[1]["type"], "text");
    assert!(content[1]["text"].as_str().unwrap().contains("1250ms"));

    // Verify what was sent to the mock Splice HTTP server
    let received = handle.await.unwrap();
    assert_eq!(received["tool"], "get_preview_frame");
    assert_eq!(received["arguments"]["timestamp_ms"], 1250);
    assert_eq!(received["arguments"]["max_width"], 960);
}

#[tokio::test]
async fn test_tools_call_propagates_backend_error() {
    let mock_reply = json!({
        "ok": false,
        "error": "Clip 'clip-999' not found"
    });
    let (base_url, _handle) = spawn_mock_http_server(mock_reply).await;
    let server = McpServer::new(SpliceBridge::new(base_url));

    let req = json!({
        "jsonrpc": "2.0",
        "id": 7,
        "method": "tools/call",
        "params": {
            "name": "delete_clip",
            "arguments": { "clip_id": "clip-999" }
        }
    });

    let resp = server.handle_line(&req.to_string()).await.unwrap();
    let res = resp.result.unwrap();
    assert_eq!(res["isError"], json!(true));
    assert_eq!(res["content"][0]["text"], "Clip 'clip-999' not found");
}

#[tokio::test]
async fn test_stdio_session_line_delimited_loop() {
    let server = McpServer::new(SpliceBridge::new("http://127.0.0.1:1"));

    let input = concat!(
        r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}"#, "\n",
        r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#, "\n",
        r#"{"jsonrpc":"2.0","id":2,"method":"ping"}"#, "\n",
        r#"{"jsonrpc":"2.0","id":3,"method":"tools/list"}"#, "\n"
    );

    let reader = BufReader::new(Cursor::new(input.as_bytes()));
    let mut output = Vec::new();
    server.run_stdio(reader, &mut output).await.unwrap();

    let out_str = String::from_utf8(output).unwrap();
    let lines: Vec<&str> = out_str.lines().collect();
    // 3 requests -> 3 responses (notification produces NO line)
    assert_eq!(lines.len(), 3);

    let r1: Value = serde_json::from_str(lines[0]).unwrap();
    let r2: Value = serde_json::from_str(lines[1]).unwrap();
    let r3: Value = serde_json::from_str(lines[2]).unwrap();

    assert_eq!(r1["id"], 1);
    assert_eq!(r1["result"]["protocolVersion"], MCP_PROTOCOL_VERSION);
    assert_eq!(r2["id"], 2);
    assert_eq!(r2["result"], json!({}));
    assert_eq!(r3["id"], 3);
    assert_eq!(r3["result"]["tools"].as_array().unwrap().len(), 29);
}
