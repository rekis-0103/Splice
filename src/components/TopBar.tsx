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
    <header className="h-10 shrink-0 bg-[#131316] border-b border-[#25252C] px-3 flex items-center justify-between gap-2">
      {/* Left: Brand, File Menu, Undo/Redo */}
      <div className="flex items-center gap-1.5 min-w-0">
        <div className="flex items-center gap-2 pr-2.5 border-r border-[#25252C]">
          <div className="w-5 h-5 rounded-[4px] bg-[#3B82F6] flex items-center justify-center">
            <Scissors className="w-3 h-3 text-white" />
          </div>
          <span className="font-semibold text-[13px] tracking-tight text-[#ECECF1]">Splice</span>
        </div>

        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={() => newProject('Untitled Project')}
            title="New Project"
            aria-label="New Project"
            className="h-6 px-2 rounded-[4px] hover:bg-[#232329] text-[11px] text-[#9C9CA7] hover:text-[#ECECF1] flex items-center gap-1 transition-colors"
          >
            <FilePlus2 className="w-3 h-3" />
            <span className="hidden sm:inline">New</span>
          </button>

          <button
            type="button"
            onClick={handleOpenClick}
            title="Open .splice Project"
            aria-label="Open .splice Project"
            className="h-6 px-2 rounded-[4px] hover:bg-[#232329] text-[11px] text-[#9C9CA7] hover:text-[#ECECF1] flex items-center gap-1 transition-colors"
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
            className="h-6 px-2 rounded-[4px] hover:bg-[#232329] text-[11px] text-[#9C9CA7] hover:text-[#ECECF1] flex items-center gap-1 transition-colors"
          >
            <Save className="w-3 h-3" />
            <span className="hidden sm:inline">Save</span>
          </button>
        </div>

        <div className="flex items-center gap-0.5 pl-1.5 border-l border-[#25252C]">
          <button
            type="button"
            onClick={undo}
            disabled={!history.canUndo}
            title="Undo (Ctrl+Z)"
            aria-label="Undo"
            className="h-6 w-6 rounded-[4px] hover:bg-[#232329] disabled:opacity-30 text-[#9C9CA7] hover:text-[#ECECF1] flex items-center justify-center transition-colors"
          >
            <Undo2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={redo}
            disabled={!history.canRedo}
            title="Redo (Ctrl+Y)"
            aria-label="Redo"
            className="h-6 w-6 rounded-[4px] hover:bg-[#232329] disabled:opacity-30 text-[#9C9CA7] hover:text-[#ECECF1] flex items-center justify-center transition-colors"
          >
            <Redo2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Center: Project Title & Sequence Format */}
      <div className="hidden md:flex items-center gap-2 min-w-0">
        <span
          className="text-xs font-medium text-[#ECECF1] truncate max-w-[200px]"
          title={project.name}
        >
          {project.name}
        </span>
        <span className="px-1.5 py-0.5 rounded-[3px] bg-[#19191D] border border-[#25252C] font-mono text-[10px] text-[#8B8B96] tabular-nums">
          {project.settings.width}×{project.settings.height} · {project.settings.fps}fps
        </span>
      </div>

      {/* Right: MCP Status, AI Log, High-Contrast Export CTA */}
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => setShowMcpModal(true)}
          title="Configure Local MCP Bridge"
          aria-label="Configure Local MCP Bridge"
          className="h-7 px-2 rounded-[4px] bg-[#19191D] hover:bg-[#232329] border border-[#25252C] flex items-center gap-1.5 text-[11px] text-[#9C9CA7] hover:text-[#ECECF1] transition-colors"
        >
          <span
            className="inline-block w-1.5 h-1.5 rounded-full shrink-0"
            style={{ backgroundColor: mcpStatus.running ? '#2F9E66' : '#D99B26' }}
          />
          <span className="font-mono tabular-nums">MCP :{mcpStatus.port}</span>
        </button>

        <button
          type="button"
          onClick={() => setShowAiDrawer(!showAiDrawer)}
          title="Toggle AI Activity Log"
          aria-label="Toggle AI Activity Log"
          aria-pressed={showAiDrawer}
          className={`h-7 px-2 rounded-[4px] border text-[11px] flex items-center gap-1.5 transition-colors ${
            showAiDrawer
              ? 'bg-[#232329] border-[#35353F] text-[#ECECF1]'
              : 'bg-[#19191D] border-[#25252C] hover:bg-[#232329] text-[#9C9CA7] hover:text-[#ECECF1]'
          }`}
        >
          <Activity className="w-3 h-3" />
          <span>AI Log</span>
          {aiActivity.length > 0 && (
            <span className="font-mono text-[10px] text-[#ECECF1] bg-[#2C2C34] px-1 rounded tabular-nums">
              {aiActivity.length}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setShowExportModal(true)}
          title="Export Video (Manual)"
          aria-label="Export Video"
          className="h-7 px-3 rounded-[4px] bg-[#3B82F6] hover:bg-[#2563EB] text-[11px] font-semibold text-white flex items-center gap-1.5 transition-colors"
        >
          <Download className="w-3 h-3" />
          <span>Export</span>
        </button>
      </div>
    </header>
  );
};
