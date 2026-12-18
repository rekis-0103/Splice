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
    <div className="fixed top-12 right-0 bottom-0 w-80 z-40 bg-[#12151b] border-l border-[#242a35] shadow-2xl flex flex-col">
      <div className="px-3.5 py-2.5 border-b border-[#242a35] flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Activity className="w-4 h-4 text-[#38bdf8]" />
          <h3 className="text-xs font-semibold text-white">AI Activity Log</h3>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={undo}
            disabled={!history.canUndo}
            className="px-2 py-1 rounded bg-[#181c24] hover:bg-[#1f2530] disabled:opacity-35 border border-[#242a35] text-[11px] text-slate-200 flex items-center gap-1 cursor-pointer"
            title="Undo last action"
          >
            <Undo2 className="w-3 h-3" />
            <span>Undo</span>
          </button>
          <button
            type="button"
            onClick={() => setShowAiDrawer(false)}
            className="p-1 rounded text-slate-400 hover:text-white hover:bg-[#181c24] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-2">
        {aiActivity.length === 0 ? (
          <div className="h-40 rounded-lg border border-dashed border-[#242a35] bg-[#0b0d10]/50 flex flex-col items-center justify-center text-center p-4 gap-1.5">
            <Activity className="w-6 h-6 text-slate-600" />
            <p className="text-xs text-slate-400">No MCP tool calls yet</p>
            <p className="text-[11px] text-slate-500">
              Live edits and frame inspections from Claude, Cursor, or Antigravity appear here.
            </p>
          </div>
        ) : (
          aiActivity.map((entry) => (
            <div
              key={entry.id}
              className="p-2.5 rounded-lg bg-[#181c24] border border-[#242a35] space-y-1"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  {entry.success ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  ) : (
                    <XCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                  )}
                  <span className="font-mono text-[11px] font-medium text-[#38bdf8] truncate">
                    {entry.tool}
                  </span>
                </div>
                <span className="font-mono text-[10px] text-slate-500 tabular-nums shrink-0">
                  {new Date(entry.timestamp).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit',
                  })}
                </span>
              </div>
              <p className="text-[11px] text-slate-300 leading-snug">{entry.summary}</p>
            </div>
          ))
        )}
      </div>
    </div>
  );
};
