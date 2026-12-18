import React from 'react';
import { Activity, CheckCircle2, Undo2, X, XCircle } from 'lucide-react';
import { useEditorStore } from '../store/useEditorStore';

export const AiActivityDrawer: React.FC = () => {
  const showAiDrawer = useEditorStore((s) => s.showAiDrawer);
  const setShowAiDrawer = useEditorStore((s) => s.setShowAiDrawer);
  const aiActivity = useEditorStore((s) => s.aiActivity);
  const history = useEditorStore((s) => s.history);
  const undo = useEditorStore((s) => s.undo);

  if (!showAiDrawer) return null;

  return (
    <aside
      aria-label="AI Activity Log"
      className="fixed top-9 right-0 bottom-0 w-72 z-40 bg-[#1B1B1E] border-l border-[#27272C] shadow-2xl flex flex-col"
    >
      <div className="h-8 shrink-0 px-3 bg-[#151517] border-b border-[#27272C] flex items-center justify-between">
        <div className="flex items-center gap-1.5">
          <Activity className="w-3.5 h-3.5 text-[#9E9EA8]" />
          <h3 className="text-[11px] font-semibold uppercase tracking-[0.05em] text-[#EAEAEF]">
            AI Activity
          </h3>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={undo}
            disabled={!history.canUndo}
            aria-label="Undo last action"
            title="Undo last action"
            className="h-6 px-2 rounded-[3px] bg-[#232327] hover:bg-[#2C2C31] disabled:opacity-30 border border-[#36363D] text-[11px] text-[#EAEAEF] flex items-center gap-1"
          >
            <Undo2 className="w-3 h-3" />
            <span>Undo</span>
          </button>
          <button
            type="button"
            onClick={() => setShowAiDrawer(false)}
            aria-label="Close AI Activity Log"
            className="h-6 w-6 rounded-[3px] text-[#9E9EA8] hover:text-[#EAEAEF] hover:bg-[#232327] flex items-center justify-center"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto">
        {aiActivity.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center px-6 gap-1.5">
            <p className="text-xs font-medium text-[#9E9EA8]">No MCP activity yet</p>
            <p className="text-[11px] text-[#767680] leading-relaxed">
              Live edits and frame inspections from connected AI clients appear here.
            </p>
          </div>
        ) : (
          aiActivity.map((entry) => (
            <div
              key={entry.id}
              className="px-3 py-2 border-b border-[#27272C] hover:bg-[#232327]/50 space-y-0.5"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  {entry.success ? (
                    <CheckCircle2 className="w-3 h-3 text-[#38A169] shrink-0" />
                  ) : (
                    <XCircle className="w-3 h-3 text-[#E5484D] shrink-0" />
                  )}
                  <span className="font-mono text-[11px] font-medium text-[#EAEAEF] truncate">
                    {entry.tool}
                  </span>
                </div>
                <span className="font-mono text-[10px] text-[#8A8A94] tabular-nums shrink-0">
                  {new Date(entry.timestamp).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit',
                  })}
                </span>
              </div>
              <p className="text-[11px] text-[#9E9EA8] leading-snug pl-[18px]">{entry.summary}</p>
            </div>
          ))
        )}
      </div>
    </aside>
  );
};
