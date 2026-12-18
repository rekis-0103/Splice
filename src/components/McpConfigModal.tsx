import React, { useEffect, useState } from 'react';
import { Check, Copy, Radio, ShieldCheck, X } from 'lucide-react';
import { useEditorStore } from '../store/useEditorStore';

type ClientTab = 'claude' | 'cursor' | 'antigravity';

export const McpConfigModal: React.FC = () => {
  const showMcpModal = useEditorStore((s) => s.showMcpModal);
  const setShowMcpModal = useEditorStore((s) => s.setShowMcpModal);
  const mcpStatus = useEditorStore((s) => s.mcpStatus);

  const [tab, setTab] = useState<ClientTab>('claude');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!showMcpModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowMcpModal(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showMcpModal, setShowMcpModal]);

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
      className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
      onClick={() => setShowMcpModal(false)}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="mcp-modal-title"
        className="w-full max-w-xl rounded-md bg-[#1B1B1E] border border-[#36363D] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-3.5 py-2.5 bg-[#151517] border-b border-[#27272C] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Radio className="w-3.5 h-3.5 text-[#9E9EA8]" />
            <div>
              <h2 id="mcp-modal-title" className="text-xs font-semibold text-[#EAEAEF]">
                Local MCP Bridge
              </h2>
              <p className="text-[11px] font-mono text-[#8A8A94] tabular-nums">
                {baseUrl} · {mcpStatus.running ? 'Connected' : 'Standby'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setShowMcpModal(false)}
            aria-label="Close MCP configuration"
            className="h-6 w-6 rounded-[3px] text-[#9E9EA8] hover:text-[#EAEAEF] hover:bg-[#232327] flex items-center justify-center"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="p-3.5 space-y-3">
          <div className="flex items-start gap-2 px-2.5 py-2 rounded-[3px] bg-[#151517] border border-[#27272C] text-[11px] text-[#9E9EA8]">
            <ShieldCheck className="w-3.5 h-3.5 text-[#38A169] shrink-0 mt-0.5" />
            <span>
              AI agents can inspect frames, edit timelines, and add subtitles. Export and file deletion remain strictly manual.
            </span>
          </div>

          <div
            role="tablist"
            aria-label="MCP client presets"
            className="flex gap-0.5 bg-[#0E0E10] p-0.5 rounded-[3px] border border-[#27272C]"
          >
            {([
              ['claude', 'Claude Desktop'],
              ['cursor', 'Cursor'],
              ['antigravity', 'Antigravity'],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={tab === key}
                onClick={() => setTab(key)}
                className={`flex-1 py-1 text-[11px] font-medium rounded-[2px] transition-colors ${
                  tab === key
                    ? 'bg-[#232327] text-[#EAEAEF]'
                    : 'text-[#9E9EA8] hover:text-[#EAEAEF]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="relative">
            <pre className="p-3 rounded-[3px] bg-[#0E0E10] border border-[#27272C] text-[11px] font-mono text-[#EAEAEF] overflow-x-auto leading-relaxed">
              {currentJson}
            </pre>
            <button
              type="button"
              onClick={handleCopy}
              className="absolute top-2 right-2 h-6 px-2 rounded-[3px] bg-[#232327] hover:bg-[#2C2C31] border border-[#36363D] text-[11px] text-[#EAEAEF] flex items-center gap-1 transition-colors"
            >
              {copied ? <Check className="w-3 h-3 text-[#38A169]" /> : <Copy className="w-3 h-3" />}
              <span>{copied ? 'Copied' : 'Copy JSON'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
