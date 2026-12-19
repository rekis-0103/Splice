import React, { useEffect } from 'react';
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

export const App: React.FC = () => {
  const init = useEditorStore((s) => s.init);
  const applyExternalProject = useEditorStore((s) => s.applyExternalProject);
  const pushAiActivity = useEditorStore((s) => s.pushAiActivity);
  const setPlayheadMs = useEditorStore((s) => s.setPlayheadMs);
  const setExportProgress = useEditorStore((s) => s.setExportProgress);
  const toast = useEditorStore((s) => s.toast);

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

  // Global studio keyboard shortcuts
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

      if (e.code === 'Space') {
        e.preventDefault();
        useEditorStore.getState().togglePlay();
      } else if (e.key.toLowerCase() === 's' && !ctrl) {
        e.preventDefault();
        useEditorStore.getState().splitAtPlayhead();
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        useEditorStore.getState().deleteSelectedClip();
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
    <div className="h-screen w-screen flex flex-col bg-[#0E0E10] text-[#EAEAEF] overflow-hidden">
      <TopBar />

      {/* Main 3-Column Studio Workspace */}
      <main className="flex-1 flex min-h-0 overflow-hidden">
        <MediaLibrary />
        <PreviewPlayer />
        <Inspector />
      </main>

      {/* Bottom Multi-Track Timeline */}
      <Timeline />

      {/* Overlays */}
      <McpConfigModal />
      <AiActivityDrawer />
      <ExportModal />

      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-4 right-4 z-50 px-3 py-1.5 rounded bg-[#232327] border border-[#36363D] text-xs text-[#EAEAEF] shadow-lg"
        >
          {toast}
        </div>
      )}
    </div>
  );
};

export default App;
