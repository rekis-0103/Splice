import React, { useRef } from 'react';
import {
  Activity,
  FilePlus2,
  FolderOpen,
  Radio,
  Redo2,
  Save,
  Scissors,
  Undo2,
} from 'lucide-react';
import { useEditorStore } from '../store/useEditorStore';
import { formatTimecode } from '../utils/timecode';
import { isTauriRuntime } from '../api/bridge';

export const TopBar: React.FC = () => {
  const project = useEditorStore((s) => s.project);
  const history = useEditorStore((s) => s.history);
  const mcpStatus = useEditorStore((s) => s.mcpStatus);
  const aiActivity = useEditorStore((s) => s.aiActivity);
  const showAiDrawer = useEditorStore((s) => s.showAiDrawer);

  const newProject = useEditorStore((s) => s.newProject);
  const openProject = useEditorStore((s) => s.openProject);
  const openProjectFromFile = useEditorStore((s) => s.openProjectFromFile);
  const saveProject = useEditorStore((s) => s.saveProject);
  const undo = useEditorStore((s) => s.undo);
  const redo = useEditorStore((s) => s.redo);
  const setShowMcpModal = useEditorStore((s) => s.setShowMcpModal);
  const setShowAiDrawer = useEditorStore((s) => s.setShowAiDrawer);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleOpenClick = () => {
    if (isTauriRuntime()) {
      openProject();
    } else {
      fileInputRef.current?.click();
    }
  };

  return (
    <header className="h-12 shrink-0 bg-[#12151b] border-b border-[#242a35] px-3 flex items-center justify-between gap-3">
      {/* Left: Brand & Project Actions */}
      <div className="flex items-center gap-3 min-w-0">
        <div className="flex items-center gap-2 pr-2 border-r border-[#242a35]">
          <div className="w-7 h-7 rounded-md bg-gradient-to-br from-[#38bdf8] to-[#6366f1] flex items-center justify-center shadow-sm shadow-[#38bdf8]/20">
            <Scissors className="w-4 h-4 text-[#0b0d10] stroke-[2.5]" />
          </div>
          <span className="font-semibold text-sm tracking-tight text-white">Splice</span>
        </div>

        <span className="text-xs font-medium text-slate-300 truncate max-w-[160px]" title={project.name}>
          {project.name}
        </span>

        <div className="flex items-center gap-1 pl-1">
          <button
            type="button"
            onClick={() => newProject('Untitled Project')}
            title="New Project"
            className="h-7 px-2 rounded bg-[#181c24] hover:bg-[#1f2530] border border-[#242a35] text-xs text-slate-300 hover:text-white flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <FilePlus2 className="w-3.5 h-3.5 text-slate-400" />
            <span className="hidden sm:inline">New</span>
          </button>

          <button
            type="button"
            onClick={handleOpenClick}
            title="Open .splice Project"
            className="h-7 px-2 rounded bg-[#181c24] hover:bg-[#1f2530] border border-[#242a35] text-xs text-slate-300 hover:text-white flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <FolderOpen className="w-3.5 h-3.5 text-slate-400" />
            <span className="hidden sm:inline">Open</span>
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".splice,.json"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) openProjectFromFile(file);
              e.target.value = '';
            }}
          />

          <button
            type="button"
            onClick={saveProject}
            title="Save .splice Project"
            className="h-7 px-2 rounded bg-[#181c24] hover:bg-[#1f2530] border border-[#242a35] text-xs text-slate-300 hover:text-white flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <Save className="w-3.5 h-3.5 text-slate-400" />
            <span className="hidden sm:inline">Save</span>
          </button>
        </div>

        <div className="flex items-center gap-1 pl-2 border-l border-[#242a35]">
          <button
            type="button"
            onClick={undo}
            disabled={!history.canUndo}
            title="Undo (Ctrl+Z)"
            className="h-7 w-7 rounded bg-[#181c24] hover:bg-[#1f2530] disabled:opacity-35 disabled:pointer-events-none border border-[#242a35] text-slate-300 hover:text-white flex items-center justify-center transition-colors cursor-pointer"
          >
            <Undo2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={redo}
            disabled={!history.canRedo}
            title="Redo (Ctrl+Y)"
            className="h-7 w-7 rounded bg-[#181c24] hover:bg-[#1f2530] disabled:opacity-35 disabled:pointer-events-none border border-[#242a35] text-slate-300 hover:text-white flex items-center justify-center transition-colors cursor-pointer"
          >
            <Redo2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Center: Master Timecode */}
      <div className="px-3 py-1 rounded-md bg-[#0b0d10] border border-[#242a35] font-mono text-xs font-medium tracking-wider text-[#38bdf8] tabular-nums">
        {formatTimecode(project.playheadMs)}
      </div>

      {/* Right: MCP Status Pill & AI Activity Drawer Toggle */}
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => setShowMcpModal(true)}
          className="h-7 px-2.5 rounded-full bg-[#181c24] hover:bg-[#1f2530] border border-[#242a35] flex items-center gap-2 text-xs transition-colors cursor-pointer"
          title="Configure AI MCP Connection"
        >
          <span className="relative flex h-2 w-2">
            {mcpStatus.running && (
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
            )}
            <span
              className={`relative inline-flex rounded-full h-2 w-2 ${
                mcpStatus.running ? 'bg-emerald-400' : 'bg-amber-400'
              }`}
            />
          </span>
          <Radio className="w-3.5 h-3.5 text-slate-400" />
          <span className="font-mono text-[11px] text-slate-200">
            MCP :{mcpStatus.port}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setShowAiDrawer(!showAiDrawer)}
          className={`h-7 px-2.5 rounded border text-xs flex items-center gap-1.5 transition-colors cursor-pointer ${
            showAiDrawer
              ? 'bg-[#6366f1]/20 border-[#6366f1] text-indigo-200'
              : 'bg-[#181c24] hover:bg-[#1f2530] border-[#242a35] text-slate-300 hover:text-white'
          }`}
          title="Toggle AI Activity Log"
        >
          <Activity className="w-3.5 h-3.5 text-[#38bdf8]" />
          <span>AI Log</span>
          {aiActivity.length > 0 && (
            <span className="px-1.5 py-0.2 rounded-full bg-[#38bdf8]/20 text-[#38bdf8] font-mono text-[10px]">
              {aiActivity.length}
            </span>
          )}
        </button>
      </div>
    </header>
  );
};
