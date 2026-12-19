import React, { useCallback, useEffect, useState } from 'react';
import { TopBar } from './components/TopBar';
import { MediaLibrary } from './components/MediaLibrary';
import { PreviewPlayer } from './components/PreviewPlayer';
import { Inspector } from './components/Inspector';
import { Timeline } from './components/Timeline';
import { McpConfigModal } from './components/McpConfigModal';
import { AiActivityDrawer } from './components/AiActivityDrawer';
import { ExportModal } from './components/ExportModal';
import { useEditorStore } from './store/useEditorStore';
import { subscribeToTauriEvents } from './api/bridge';
import { subscribePointerDrag, type ActivePointerDrag } from './utils/dnd';
import { Blend, Film, Music, Type } from 'lucide-react';

export const App: React.FC = () => {
  const init = useEditorStore((s) => s.init);
  const applyExternalProject = useEditorStore((s) => s.applyExternalProject);
  const pushAiActivity = useEditorStore((s) => s.pushAiActivity);
  const setPlayheadMs = useEditorStore((s) => s.setPlayheadMs);
  const setExportProgress = useEditorStore((s) => s.setExportProgress);
  const toast = useEditorStore((s) => s.toast);

  // Resizable NLE panel dimensions (CapCut / DaVinci Resolve / Premiere proportions)
  const [leftWidth, setLeftWidth] = useState(316);
  const [rightWidth, setRightWidth] = useState(304);
  const [timelineHeight, setTimelineHeight] = useState(310);
  const [pointerDrag, setPointerDrag] = useState<ActivePointerDrag | null>(null);

  useEffect(() => {
    return subscribePointerDrag((state) => setPointerDrag(state));
  }, []);

  const startResizeLeft = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      const startX = e.clientX;
      const startW = leftWidth;
      const onMove = (ev: MouseEvent) => {
        const next = Math.max(240, Math.min(480, startW + (ev.clientX - startX)));
        setLeftWidth(next);
      };
      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    },
    [leftWidth]
  );

  const startResizeRight = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      const startX = e.clientX;
      const startW = rightWidth;
      const onMove = (ev: MouseEvent) => {
        const next = Math.max(250, Math.min(440, startW - (ev.clientX - startX)));
        setRightWidth(next);
      };
      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    },
    [rightWidth]
  );

  const startResizeTimeline = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      const startY = e.clientY;
      const startH = timelineHeight;
      const onMove = (ev: MouseEvent) => {
        const maxH = Math.max(240, window.innerHeight - 260);
        const next = Math.max(190, Math.min(maxH, startH - (ev.clientY - startY)));
        setTimelineHeight(next);
      };
      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    },
    [timelineHeight]
  );

  // Initialize state and subscribe to Tauri push events
  useEffect(() => {
    init();
    let unsub: (() => void) | null = null;
    subscribeToTauriEvents({
      onStateUpdated: (project) => applyExternalProject(project),
      onAiActivity: (entry) => pushAiActivity(entry),
      onSeekPlayhead: (ms) => setPlayheadMs(ms, false),
      onExportProgress: (progress) => setExportProgress(progress),
    }).then((fn) => {
      unsub = fn;
    });
    return () => {
      unsub?.();
    };
  }, [init, applyExternalProject, pushAiActivity, setPlayheadMs, setExportProgress]);

  // Global studio keyboard shortcuts (Premiere Pro / DaVinci Resolve / CapCut standard)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isEditingText =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      const ctrl = e.ctrlKey || e.metaKey;
      if (ctrl && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        e.preventDefault();
        useEditorStore.getState().undo();
        return;
      }
      if (
        (ctrl && e.key.toLowerCase() === 'y') ||
        (ctrl && e.shiftKey && e.key.toLowerCase() === 'z')
      ) {
        e.preventDefault();
        useEditorStore.getState().redo();
        return;
      }

      if (isEditingText) return;

      const key = e.key.toLowerCase();
      if (ctrl && key === 'd') {
        e.preventDefault();
        const clipId = useEditorStore.getState().selectedClipId;
        if (clipId) useEditorStore.getState().duplicateClip(clipId);
        return;
      }

      if (e.code === 'Space') {
        e.preventDefault();
        useEditorStore.getState().togglePlay();
      } else if (key === 'v' && !ctrl) {
        e.preventDefault();
        useEditorStore.getState().setTimelineTool('select');
      } else if ((key === 'b' || key === 'c') && !ctrl) {
        e.preventDefault();
        useEditorStore.getState().setTimelineTool('blade');
      } else if (key === 's' && !ctrl) {
        e.preventDefault();
        useEditorStore.getState().splitAtPlayhead();
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        useEditorStore.getState().deleteSelectedClip();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        useEditorStore.getState().stepFrame(-1, e.shiftKey ? 10 : 1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        useEditorStore.getState().stepFrame(1, e.shiftKey ? 10 : 1);
      } else if (e.key === 'Home') {
        e.preventDefault();
        useEditorStore.getState().jumpStart();
      } else if (e.key === 'End') {
        e.preventDefault();
        useEditorStore.getState().jumpEnd();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <div className="h-screen w-screen flex flex-col bg-[#0B0B0D] text-[#ECECF1] overflow-hidden">
      <TopBar />

      {/* Main 3-Column Resizable Studio Workspace */}
      <main className="flex-1 flex min-h-0 overflow-hidden bg-[#0B0B0D] p-1 pb-0 gap-0">
        <div
          style={{ width: leftWidth }}
          className="shrink-0 flex flex-col min-h-0 rounded-[4px] overflow-hidden border border-[#25252C]"
        >
          <MediaLibrary />
        </div>

        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize left panel"
          onMouseDown={startResizeLeft}
          className="nle-resizer-x"
        />

        <div className="flex-1 flex flex-col min-w-0 min-h-0 rounded-[4px] overflow-hidden border border-[#25252C]">
          <PreviewPlayer />
        </div>

        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize inspector panel"
          onMouseDown={startResizeRight}
          className="nle-resizer-x"
        />

        <div
          style={{ width: rightWidth }}
          className="shrink-0 flex flex-col min-h-0 rounded-[4px] overflow-hidden border border-[#25252C]"
        >
          <Inspector />
        </div>
      </main>

      {/* Horizontal Resizer between Upper Studio & Timeline */}
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize timeline panel"
        onMouseDown={startResizeTimeline}
        className="nle-resizer-y mx-1"
      />

      {/* Bottom Multi-Track Timeline */}
      <div
        style={{ height: timelineHeight }}
        className="shrink-0 flex flex-col min-h-0 px-1 pb-1"
      >
        <div className="flex-1 flex flex-col min-h-0 rounded-[4px] overflow-hidden border border-[#25252C]">
          <Timeline />
        </div>
      </div>

      {/* Overlays */}
      <McpConfigModal />
      <AiActivityDrawer />
      <ExportModal />

      {/* Floating Pointer Drag Ghost (works cleanly in Tauri WebView2 & browsers) */}
      {pointerDrag && (
        <div
          style={{
            left: pointerDrag.x + 14,
            top: pointerDrag.y + 12,
          }}
          className="fixed z-50 pointer-events-none px-2.5 py-1.5 rounded-[4px] bg-[#19191D]/95 border border-[#3B82F6] shadow-2xl flex items-center gap-1.5 text-[11px] font-medium text-[#ECECF1]"
        >
          {pointerDrag.payload.kind === 'asset' && pointerDrag.payload.mediaType === 'audio' ? (
            <Music className="w-3.5 h-3.5 text-[#48B88E]" />
          ) : pointerDrag.payload.kind === 'asset' ? (
            <Film className="w-3.5 h-3.5 text-[#6CA6DE]" />
          ) : pointerDrag.payload.kind === 'text-preset' ? (
            <Type className="w-3.5 h-3.5 text-[#F2B56B]" />
          ) : (
            <Blend className="w-3.5 h-3.5 text-[#8AB4F8]" />
          )}
          <span className="max-w-[180px] truncate">
            {pointerDrag.payload.kind === 'asset'
              ? pointerDrag.payload.name
              : pointerDrag.payload.label}
          </span>
        </div>
      )}

      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-4 right-4 z-50 px-3 py-1.5 rounded-[4px] bg-[#232329] border border-[#35353F] text-xs text-[#ECECF1] shadow-xl"
        >
          {toast}
        </div>
      )}
    </div>
  );
};

export default App;
