import React, { useState } from 'react';
import { Check, Copy, Radio, ShieldCheck, X } from 'lucide-react';
import { useEditorStore } from '../store/useEditorStore';

type ClientTab = 'claude' | 'cursor' | 'antigravity';

export const McpConfigModal: React.FC = () => {
  const showMcpModal = useEditorStore((s) => s.showMcpModal);
  const setShowMcpModal = useEditorStore((s) => s.setShowMcpModal);
  const mcpStatus = useEditorStore((s) => s.mcpStatus);

  const [tab, setTab] = useState<ClientTab>('claude');
  const [copied, setCopied] = useState(false);

  if (!showMcpModal) return null;

  const baseUrl = `http://127.0.0.1:${mcpStatus.port}`;
  const binaryPath = mcpStatus.stdioBinaryPath || 'splice-mcp.exe';

  const configs: Record<ClientTab, string> = {
    claude:
      mcpStatus.sampleConfigJson ||
      JSON.stringify(
        {
          mcpServers: {
            splice: {
              command: binaryPath,
              env: { SPLICE_MCP_URL: baseUrl },
            },
          },
        },
        null,
        2
      ),
    cursor: JSON.stringify(
      {
        mcpServers: {
          splice: {
            command: binaryPath,
            env: { SPLICE_MCP_URL: baseUrl },
          },
        },
      },
      null,
      2
    ),
    antigravity: JSON.stringify(
      {
        mcpServers: {
          splice: {
            serverUrl: `${baseUrl}/mcp`,
            command: binaryPath,
            env: { SPLICE_MCP_URL: baseUrl },
          },
        },
      },
      null,
      2
    ),
  };

  const currentJson = configs[tab];

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(currentJson);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors in non-secure contexts
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={() => setShowMcpModal(false)}
    >
      <div
        className="w-full max-w-xl rounded-xl bg-[#12151b] border border-[#242a35] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 py-3 border-b border-[#242a35] flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded-md bg-[#38bdf8]/15 border border-[#38bdf8]/40 flex items-center justify-center">
              <Radio className="w-4 h-4 text-[#38bdf8]" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-white">Local MCP Bridge</h2>
              <p className="text-[11px] font-mono text-slate-400">
                {baseUrl} • {mcpStatus.running ? 'Connected' : 'Standby'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setShowMcpModal(false)}
            className="p-1 rounded text-slate-400 hover:text-white hover:bg-[#181c24] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-3">
          <div className="flex items-center gap-2 p-2.5 rounded-lg bg-emerald-500/10 border border-emerald-500/25 text-xs text-emerald-200">
            <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>
              AI agents can inspect frames, edit timelines, and add subtitles — export and file deletion remain strictly manual.
            </span>
          </div>

          <div className="flex gap-1 bg-[#0b0d10] p-1 rounded-lg border border-[#242a35]">
            {([
              ['claude', 'Claude Desktop'],
              ['cursor', 'Cursor'],
              ['antigravity', 'Antigravity'],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setTab(key)}
                className={`flex-1 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  tab === key
                    ? 'bg-[#181c24] text-white border border-[#242a35]'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="relative">
            <pre className="p-3 rounded-lg bg-[#0b0d10] border border-[#242a35] text-[11px] font-mono text-slate-200 overflow-x-auto leading-relaxed">
              {currentJson}
            </pre>
            <button
              type="button"
              onClick={handleCopy}
              className="absolute top-2.5 right-2.5 px-2.5 py-1 rounded bg-[#181c24] hover:bg-[#38bdf8] hover:text-[#0b0d10] border border-[#242a35] text-xs text-slate-200 flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copied ? 'Copied' : 'Copy JSON'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
