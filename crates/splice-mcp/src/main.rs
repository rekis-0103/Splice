use anyhow::Result;
use tokio::io::BufReader;
use tracing::info;
use tracing_subscriber::EnvFilter;

use splice_mcp::bridge::SpliceBridge;
use splice_mcp::server::McpServer;

#[tokio::main]
async fn main() -> Result<()> {
    // CRITICAL: Log strictly to stderr. stdout is reserved exclusively for
    // line-delimited MCP JSON-RPC 2.0 messages.
    let filter = EnvFilter::try_from_env("SPLICE_MCP_LOG")
        .or_else(|_| EnvFilter::try_from_default_env())
        .unwrap_or_else(|_| EnvFilter::new("info"));

    tracing_subscriber::fmt()
        .with_writer(std::io::stderr)
        .with_ansi(false)
        .with_env_filter(filter)
        .init();

    let bridge = SpliceBridge::from_env();
    info!(
        version = env!("CARGO_PKG_VERSION"),
        bridge_url = %bridge.base_url(),
        "starting splice-mcp stdio server"
    );

    let server = McpServer::new(bridge);
    let stdin = BufReader::new(tokio::io::stdin());
    let stdout = tokio::io::stdout();

    server.run_stdio(stdin, stdout).await
}
