import React, { useRef } from 'react';
import {
  Activity,
  Download,
  FilePlus2,
  FolderOpen,
  Redo2,
  Save,
  Scissors,
  Undo2,
} from 'lucide-react';
import { useEditorStore } from '../store/useEditorStore';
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
  const setShowExportModal = useEditorStore((s) => s.setShowExportModal);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleOpenClick = () => {
    if (isTauriRuntime()) {
      openProject();
    } else {
      fileInputRef.current?.click();
    }
  };

  return (
    <header className="h-9 shrink-0 bg-[#151517] border-b border-[#27272C] px-2.5 flex items-center justify-between gap-2">
      {/* Left: Brand, Project Actions, Undo/Redo */}
      <div className="flex items-center gap-2 min-w-0">
        <div className="flex items-center gap-1.5 pr-2 border-r border-[#27272C]">
          <div className="w-5 h-5 rounded-[3px] bg-[#232327] border border-[#36363D] flex items-center justify-center">
            <Scissors className="w-3 h-3 text-[#EAEAEF]" />
          </div>
          <span className="font-semibold text-[13px] tracking-tight text-[#EAEAEF]">Splice</span>
        </div>

        <span
          className="text-xs font-medium text-[#9E9EA8] truncate max-w-[150px]"
          title={project.name}
        >
          {project.name}
        </span>

        <div className="flex items-center gap-0.5 pl-1">
          <button
            type="button"
            onClick={() => newProject('Untitled Project')}
            title="New Project"
            aria-label="New Project"
            className="h-6 px-2 rounded-[3px] hover:bg-[#232327] text-[11px] text-[#9E9EA8] hover:text-[#EAEAEF] flex items-center gap-1 transition-colors"
          >
            <FilePlus2 className="w-3 h-3" />
            <span className="hidden sm:inline">New</span>
          </button>

          <button
            type="button"
            onClick={handleOpenClick}
            title="Open .splice Project"
            aria-label="Open .splice Project"
            className="h-6 px-2 rounded-[3px] hover:bg-[#232327] text-[11px] text-[#9E9EA8] hover:text-[#EAEAEF] flex items-center gap-1 transition-colors"
          >
            <FolderOpen className="w-3 h-3" />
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
            aria-label="Save .splice Project"
            className="h-6 px-2 rounded-[3px] hover:bg-[#232327] text-[11px] text-[#9E9EA8] hover:text-[#EAEAEF] flex items-center gap-1 transition-colors"
          >
            <Save className="w-3 h-3" />
            <span className="hidden sm:inline">Save</span>
          </button>
        </div>

        <div className="flex items-center gap-0.5 pl-2 border-l border-[#27272C]">
          <button
            type="button"
            onClick={undo}
            disabled={!history.canUndo}
            title="Undo (Ctrl+Z)"
            aria-label="Undo"
            className="h-6 w-6 rounded-[3px] hover:bg-[#232327] disabled:opacity-30 text-[#9E9EA8] hover:text-[#EAEAEF] flex items-center justify-center transition-colors"
          >
            <Undo2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={redo}
            disabled={!history.canRedo}
            title="Redo (Ctrl+Y)"
            aria-label="Redo"
            className="h-6 w-6 rounded-[3px] hover:bg-[#232327] disabled:opacity-30 text-[#9E9EA8] hover:text-[#EAEAEF] flex items-center justify-center transition-colors"
          >
            <Redo2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Center: Subtle Project Format Readout */}
      <div className="hidden md:flex items-center font-mono text-[11px] text-[#8A8A94] tabular-nums">
        {project.settings.width}×{project.settings.height} · {project.settings.fps} fps
      </div>

      {/* Right: Native NLE MCP Status & AI Log Toggle */}
      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={() => setShowMcpModal(true)}
          title="Configure Local MCP Bridge"
          aria-label="Configure Local MCP Bridge"
          className="h-6 px-2 rounded-[3px] hover:bg-[#232327] border border-transparent hover:border-[#27272C] flex items-center gap-1.5 text-[11px] text-[#9E9EA8] hover:text-[#EAEAEF] transition-colors"
        >
          <span
            className="inline-block w-1.5 h-1.5 rounded-full shrink-0"
            style={{ backgroundColor: mcpStatus.running ? '#38A169' : '#D99B26' }}
          />
          <span className="font-mono tabular-nums">MCP :{mcpStatus.port}</span>
        </button>

        <button
          type="button"
          onClick={() => setShowAiDrawer(!showAiDrawer)}
          title="Toggle AI Activity Log"
          aria-label="Toggle AI Activity Log"
          aria-pressed={showAiDrawer}
          className={`h-6 px-2 rounded-[3px] border text-[11px] flex items-center gap-1.5 transition-colors ${
            showAiDrawer
              ? 'bg-[#232327] border-[#36363D] text-[#EAEAEF]'
              : 'border-transparent hover:bg-[#232327] hover:border-[#27272C] text-[#9E9EA8] hover:text-[#EAEAEF]'
          }`}
        >
          <Activity className="w-3 h-3" />
          <span>AI Log</span>
          {aiActivity.length > 0 && (
            <span className="font-mono text-[10px] text-[#9E9EA8] tabular-nums">
              {aiActivity.length}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setShowExportModal(true)}
          title="Export Video (Manual)"
          aria-label="Export Video"
          className="h-6 px-2.5 ml-1 rounded-[3px] bg-[#232327] hover:bg-[#2C2C31] border border-[#36363D] text-[11px] font-medium text-[#EAEAEF] flex items-center gap-1.5 transition-colors"
        >
          <Download className="w-3 h-3 text-[#4F8FF7]" />
          <span>Export</span>
        </button>
      </div>
    </header>
  );
};
