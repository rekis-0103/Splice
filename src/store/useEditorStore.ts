import { create } from 'zustand';
import * as bridge from '../api/bridge';
import {
  type AiActivityEntry,
  type AudioSettings,
  type Clip,
  type ColorAdjust,
  type ExportProgress,
  type ExportSettings,
  type HistoryStatus,
  type Keyframe,
  type KeyframeProperty,
  type McpStatus,
  type MediaAsset,
  type Project,
  type SilenceSegment,
  type TextOverlay,
  type TimelineCommand,
  type Track,
  type TrackType,
  type Transform,
  type TransitionType,
  createEmptyProject,
  defaultAudioSettings,
  defaultColorAdjust,
  defaultTextOverlay,
  defaultTransform,
} from '../types/splice';
import { getClipDurationMs, getClipEndMs, getProjectDurationMs } from '../utils/timecode';
import { exportSrt, extractSrtCuesFromProject } from '../utils/srt';

export interface EditorState {
  project: Project;
  history: HistoryStatus;
  mcpStatus: McpStatus;
  aiActivity: AiActivityEntry[];

  selectedClipId: string | null;
  selectedTrackId: string | null;
  isPlaying: boolean;
  zoomPxPerSec: number;
  snapEnabled: boolean;
  timelineTool: 'select' | 'blade';
  activeLeftTab: 'media' | 'audio' | 'text' | 'transitions';
  showMcpModal: boolean;
  showAiDrawer: boolean;
  showExportModal: boolean;
  exportProgress: ExportProgress | null;
  detectedSilences: Record<string, SilenceSegment[]>;
  isDetectingSilence: boolean;
  toast: string | null;

  // Lifecycle
  init: () => Promise<void>;
  applyExternalProject: (project: Project) => void;
  pushAiActivity: (entry: AiActivityEntry) => void;

  // Project operations
  newProject: (name?: string) => Promise<void>;
  openProject: () => Promise<void>;
  openProjectFromFile: (file: File) => Promise<void>;
  saveProject: () => Promise<void>;

  // Media operations
  importMediaViaDialog: () => Promise<void>;
  importMediaFromBrowserFiles: (files: FileList | File[]) => Promise<void>;
  addAssetToTimeline: (
    asset: MediaAsset,
    startMs?: number,
    targetTrackId?: string | null
  ) => Promise<void>;

  // Track & Clip editing
  addTrack: (trackType: TrackType) => Promise<void>;
  toggleTrackMute: (trackId: string) => Promise<void>;
  toggleTrackLock: (trackId: string) => Promise<void>;
  moveClip: (
    clipId: string,
    newTimelineStartMs: number,
    targetTrackId?: string | '__new__' | null
  ) => Promise<void>;
  trimClip: (
    clipId: string,
    opts: { newSourceInMs?: number; newSourceOutMs?: number; newTimelineStartMs?: number }
  ) => Promise<void>;
  splitAtPlayhead: () => Promise<void>;
  splitClipAt: (clipId: string, splitAtMs: number) => Promise<void>;
  duplicateClip: (clipId: string) => Promise<void>;
  deleteSelectedClip: () => Promise<void>;
  setClipSpeed: (clipId: string, speed: number) => Promise<void>;

  // Text & SRT
  addTextClip: (
    content?: string,
    opts?: {
      timelineStartMs?: number;
      trackId?: string | null;
      durationMs?: number;
      style?: Partial<TextOverlay>;
      name?: string;
    }
  ) => Promise<void>;
  updateTextOverlay: (clipId: string, text: TextOverlay) => Promise<void>;
  importSrtContent: (srtText: string) => Promise<void>;
  exportSrt: () => Promise<void>;

  // Audio & Silence
  updateClipAudio: (clipId: string, audio: AudioSettings) => Promise<void>;
  detachAudio: (clipId: string) => Promise<void>;
  detectSilenceForClip: (clip: Clip, thresholdDb?: number, minDurationMs?: number) => Promise<SilenceSegment[]>;
  autoCutSilencesForClip: (clip: Clip) => Promise<void>;

  // Transform, Color, Transitions, Keyframes (M3)
  updateClipTransform: (clipId: string, transform: Transform) => Promise<void>;
  updateClipColor: (clipId: string, color: ColorAdjust) => Promise<void>;
  addTransition: (
    clipId: string,
    position: 'in' | 'out',
    transitionType: TransitionType,
    durationMs: number
  ) => Promise<void>;
  removeTransition: (clipId: string, position: 'in' | 'out') => Promise<void>;
  setKeyframe: (clipId: string, keyframe: Keyframe) => Promise<void>;
  deleteKeyframe: (clipId: string, property: KeyframeProperty, timeMs: number) => Promise<void>;

  // Export (M4 UI-only)
  startExport: (settings: ExportSettings) => Promise<void>;
  cancelExport: () => Promise<void>;
  setShowExportModal: (open: boolean) => void;
  setExportProgress: (progress: ExportProgress | null) => void;

  // History & Transport
  undo: () => Promise<void>;
  redo: () => Promise<void>;
  setPlayheadMs: (ms: number, syncBackend?: boolean) => void;
  togglePlay: () => void;
  setPlaying: (playing: boolean) => void;
  stepFrame: (direction: 1 | -1, frames?: number) => void;
  jumpStart: () => void;
  jumpEnd: () => void;

  // UI toggles
  selectClip: (clipId: string | null, trackId?: string | null) => void;
  setZoomPxPerSec: (zoom: number) => void;
  toggleSnap: () => void;
  setTimelineTool: (tool: 'select' | 'blade') => void;
  setActiveLeftTab: (tab: 'media' | 'audio' | 'text' | 'transitions') => void;
  setShowMcpModal: (open: boolean) => void;
  setShowAiDrawer: (open: boolean) => void;
  showToast: (msg: string) => void;
}

let toastTimer: number | null = null;

function findClip(project: Project, clipId: string | null): { track: Track; clip: Clip } | null {
  if (!clipId) return null;
  for (const track of project.tracks) {
    const clip = track.clips.find((c) => c.id === clipId);
    if (clip) return { track, clip };
  }
  return null;
}

export const useEditorStore = create<EditorState>((set, get) => {
  const runCmd = async (cmd: TimelineCommand) => {
    const updated = await bridge.executeCommand(cmd);
    const history = await bridge.getHistoryStatus();
    set({ project: updated, history });
    return updated;
  };

  const notify = (msg: string) => {
    set({ toast: msg });
    if (typeof window !== 'undefined') {
      if (toastTimer) window.clearTimeout(toastTimer);
      toastTimer = window.setTimeout(() => {
        set({ toast: null });
      }, 2800);
    }
  };

  return {
    project: createEmptyProject('Untitled Project'),
    history: { canUndo: false, canRedo: false, undoCount: 0, redoCount: 0 },
    mcpStatus: {
      port: 41920,
      running: false,
      stdioBinaryPath: 'splice-mcp.exe',
      sampleConfigJson: '',
    },
    aiActivity: [],

    selectedClipId: null,
    selectedTrackId: null,
    isPlaying: false,
    zoomPxPerSec: 80,
    snapEnabled: true,
    timelineTool: 'select',
    activeLeftTab: 'media',
    showMcpModal: false,
    showAiDrawer: false,
    showExportModal: false,
    exportProgress: null,
    detectedSilences: {},
    isDetectingSilence: false,
    toast: null,

    init: async () => {
      try {
        const [project, history, mcpStatus, aiActivity] = await Promise.all([
          bridge.getProject(),
          bridge.getHistoryStatus(),
          bridge.getMcpStatus(),
          bridge.getAiActivity(),
        ]);
        set({ project, history, mcpStatus, aiActivity });
      } catch (err) {
        notify(`Init failed: ${String(err)}`);
      }
    },

    applyExternalProject: (project) => {
      set({ project });
      bridge.getHistoryStatus().then((history) => set({ history })).catch(() => {});
    },

    pushAiActivity: (entry) => {
      set((s) => ({
        aiActivity: [entry, ...s.aiActivity].slice(0, 100),
      }));
    },

    newProject: async (name = 'Untitled Project') => {
      const project = await bridge.newProject(name);
      const history = await bridge.getHistoryStatus();
      set({
        project,
        history,
        selectedClipId: null,
        selectedTrackId: null,
        isPlaying: false,
        detectedSilences: {},
      });
      notify('Created new project');
    },

    openProject: async () => {
      const path = await bridge.pickOpenProjectDialog();
      if (!path) return;
      const project = await bridge.loadProject(path);
      const history = await bridge.getHistoryStatus();
      set({ project, history, selectedClipId: null, isPlaying: false });
      notify(`Opened ${project.name}`);
    },

    openProjectFromFile: async (file: File) => {
      const text = await file.text();
      const project = await bridge.loadProjectFromJson(text);
      const history = await bridge.getHistoryStatus();
      set({ project, history, selectedClipId: null, isPlaying: false });
      notify(`Opened ${project.name}`);
    },

    saveProject: async () => {
      const { project } = get();
      const path = await bridge.pickSaveProjectDialog(project.name || 'project');
      if (!path) return;
      await bridge.saveProject(path);
      notify('Saved .splice project');
    },

    importMediaViaDialog: async () => {
      const paths = await bridge.pickMediaFilesDialog();
      if (paths.length === 0) return;
      for (const p of paths) {
        await bridge.importMedia(p);
      }
      const project = await bridge.getProject();
      set({ project });
      notify(`Imported ${paths.length} media file${paths.length > 1 ? 's' : ''}`);
    },

    importMediaFromBrowserFiles: async (files) => {
      const list = Array.from(files);
      if (list.length === 0) return;
      for (const file of list) {
        const blobUrl = URL.createObjectURL(file);
        const isAudio = file.type.startsWith('audio/');
        const isImage = file.type.startsWith('image/');
        const mediaType = isAudio ? 'audio' : isImage ? 'image' : 'video';
        const durationMs = await probeBrowserMediaDuration(blobUrl, mediaType);
        const asset: MediaAsset = {
          id: `asset-${Math.random().toString(36).slice(2, 10)}`,
          name: file.name,
          path: blobUrl,
          proxyPath: null,
          mediaType,
          durationMs,
          width: isAudio ? null : 1920,
          height: isAudio ? null : 1080,
          fps: mediaType === 'video' ? 30 : null,
          hasAudio: !isImage,
          waveformPeaks: isImage ? [] : bridge.generateSyntheticWaveform(file.name, 96),
        };
        await runCmd({ type: 'addAsset', asset });
      }
      notify(`Imported ${list.length} file${list.length > 1 ? 's' : ''}`);
    },

    addAssetToTimeline: async (asset, startMs, targetTrackId) => {
      const { project } = get();
      const desiredTrackType: TrackType = asset.mediaType === 'audio' ? 'audio' : 'video';
      let targetTrack: Track | undefined;

      // Universal timeline: allow placing any asset on ANY unlocked track the user dropped on
      if (targetTrackId && targetTrackId !== '__new__') {
        const candidate = project.tracks.find((t) => t.id === targetTrackId);
        if (candidate && !candidate.locked) {
          targetTrack = candidate;
        }
      }

      if (!targetTrack && targetTrackId !== '__new__') {
        targetTrack =
          project.tracks.find((t) => t.trackType === desiredTrackType && !t.locked) ??
          project.tracks.find((t) => !t.locked);
      }

      if (!targetTrack) {
        const count = project.tracks.length + 1;
        await runCmd({
          type: 'addTrack',
          trackType: desiredTrackType,
          name: `Layer ${count}`,
        });
        const refreshed = get().project;
        targetTrack = refreshed.tracks[refreshed.tracks.length - 1];
      }
      if (!targetTrack) return;

      const timelineStartMs =
        typeof startMs === 'number'
          ? Math.max(0, Math.round(startMs))
          : targetTrack.clips.reduce((acc, c) => Math.max(acc, getClipEndMs(c)), 0);

      const newClipId =
        typeof crypto !== 'undefined' && 'randomUUID' in crypto
          ? `clip-${crypto.randomUUID().slice(0, 8)}`
          : `clip-${Math.random().toString(36).slice(2, 10)}`;

      const updated = await runCmd({
        type: 'addClip',
        trackId: targetTrack.id,
        clip: {
          id: newClipId,
          assetId: asset.id,
          name: asset.name,
          timelineStartMs,
          sourceInMs: 0,
          sourceOutMs: Math.max(500, asset.durationMs),
          speed: 1,
          audio: defaultAudioSettings(),
          text: null,
          transform: defaultTransform(),
          color: defaultColorAdjust(),
        },
      });

      const updatedTrack = updated.tracks.find((t) => t.id === targetTrack!.id);
      const addedClip = updatedTrack?.clips.find((c) => c.id === newClipId) ?? updatedTrack?.clips[updatedTrack.clips.length - 1];
      if (addedClip) {
        set({ selectedClipId: addedClip.id, selectedTrackId: targetTrack.id });
      }
    },

    addTrack: async (trackType) => {
      const { project } = get();
      const count = project.tracks.filter((t) => t.trackType === trackType).length + 1;
      const label =
        trackType === 'video' ? `Video ${count}` : trackType === 'audio' ? `Audio ${count}` : `Text ${count}`;
      await runCmd({ type: 'addTrack', trackType, name: label });
    },

    toggleTrackMute: async (trackId) => {
      const track = get().project.tracks.find((t) => t.id === trackId);
      if (!track) return;
      await runCmd({ type: 'setTrackMuted', trackId, muted: !track.muted });
    },

    toggleTrackLock: async (trackId) => {
      const track = get().project.tracks.find((t) => t.id === trackId);
      if (!track) return;
      await runCmd({ type: 'setTrackLocked', trackId, locked: !track.locked });
    },

    moveClip: async (clipId, newTimelineStartMs, targetTrackId) => {
      let resolvedTargetTrackId: string | null = targetTrackId ?? null;
      if (targetTrackId === '__new__') {
        const found = findClip(get().project, clipId);
        if (!found) return;
        const desiredType = found.track.trackType;
        const count = get().project.tracks.filter((t) => t.trackType === desiredType).length + 1;
        const label =
          desiredType === 'video'
            ? `Video ${count}`
            : desiredType === 'audio'
              ? `Audio ${count}`
              : `Text ${count}`;
        await runCmd({ type: 'addTrack', trackType: desiredType, name: label });
        const refreshed = get().project;
        const matching = refreshed.tracks.filter((t) => t.trackType === desiredType && !t.locked);
        resolvedTargetTrackId = matching[matching.length - 1]?.id ?? null;
      }
      await runCmd({
        type: 'moveClip',
        clipId,
        newStartMs: Math.max(0, Math.round(newTimelineStartMs)),
        targetTrackId: resolvedTargetTrackId,
      });
      if (resolvedTargetTrackId) {
        set({ selectedClipId: clipId, selectedTrackId: resolvedTargetTrackId });
      }
    },

    trimClip: async (clipId, opts) => {
      await runCmd({
        type: 'trimClip',
        clipId,
        newSourceInMs: opts.newSourceInMs ?? null,
        newSourceOutMs: opts.newSourceOutMs ?? null,
        newTimelineStartMs: opts.newTimelineStartMs ?? null,
      });
    },

    splitAtPlayhead: async () => {
      const { project, selectedClipId } = get();
      const tMs = project.playheadMs;

      // Prefer selected clip if playhead intersects it; otherwise split any unlocked clip under playhead
      let targetClip: Clip | null = null;
      const sel = findClip(project, selectedClipId);
      if (sel && !sel.track.locked && tMs > sel.clip.timelineStartMs && tMs < getClipEndMs(sel.clip)) {
        targetClip = sel.clip;
      } else {
        for (const track of project.tracks) {
          if (track.locked) continue;
          const found = track.clips.find(
            (c) => tMs > c.timelineStartMs + 50 && tMs < getClipEndMs(c) - 50
          );
          if (found) {
            targetClip = found;
            break;
          }
        }
      }

      if (!targetClip) {
        notify('Move playhead inside a clip to split');
        return;
      }

      await runCmd({ type: 'splitClip', clipId: targetClip.id, splitAtMs: tMs });
    },

    splitClipAt: async (clipId, splitAtMs) => {
      const found = findClip(get().project, clipId);
      if (!found || found.track.locked) return;
      const clamped = Math.round(splitAtMs);
      if (clamped <= found.clip.timelineStartMs + 50 || clamped >= getClipEndMs(found.clip) - 50) {
        notify('Click further inside the clip to split');
        return;
      }
      await runCmd({ type: 'splitClip', clipId, splitAtMs: clamped });
    },

    duplicateClip: async (clipId) => {
      const found = findClip(get().project, clipId);
      if (!found || found.track.locked) return;
      const { track, clip } = found;
      const durMs = getClipDurationMs(clip);

      // Find the earliest non-overlapping slot at or after this clip's end
      let candidateStart = getClipEndMs(clip);
      const sorted = [...track.clips].sort((a, b) => a.timelineStartMs - b.timelineStartMs);
      for (const other of sorted) {
        const otherStart = other.timelineStartMs;
        const otherEnd = getClipEndMs(other);
        if (candidateStart < otherEnd && candidateStart + durMs > otherStart) {
          candidateStart = otherEnd;
        }
      }

      const newClipId =
        typeof crypto !== 'undefined' && 'randomUUID' in crypto
          ? `clip-${crypto.randomUUID().slice(0, 8)}`
          : `clip-${Math.random().toString(36).slice(2, 10)}`;
      const updated = await runCmd({
        type: 'addClip',
        trackId: track.id,
        clip: {
          ...clip,
          id: newClipId,
          timelineStartMs: candidateStart,
          audio: { ...clip.audio },
          text: clip.text ? { ...clip.text } : null,
          transform: { ...clip.transform },
          color: { ...clip.color },
          keyframes: clip.keyframes ? clip.keyframes.map((k) => ({ ...k })) : [],
        },
      });
      const updatedTrack = updated.tracks.find((t) => t.id === track.id);
      const dup = updatedTrack?.clips.find((c) => c.id === newClipId);
      if (dup) {
        set({ selectedClipId: dup.id, selectedTrackId: track.id });
      }
      notify('Duplicated clip');
    },

    deleteSelectedClip: async () => {
      const { selectedClipId, project } = get();
      const found = findClip(project, selectedClipId);
      if (!found || found.track.locked) return;
      await runCmd({ type: 'deleteClip', clipId: found.clip.id });
      set({ selectedClipId: null });
    },

    setClipSpeed: async (clipId, speed) => {
      await runCmd({ type: 'setClipSpeed', clipId, speed });
    },

    addTextClip: async (content = 'Studio Title', opts) => {
      const { project } = get();
      let resolvedTrackId: string | null = null;
      if (opts?.trackId === '__new__') {
        const count = project.tracks.length + 1;
        await runCmd({ type: 'addTrack', trackType: 'text', name: `Layer ${count}` });
        const refreshed = get().project;
        resolvedTrackId = refreshed.tracks[refreshed.tracks.length - 1]?.id ?? null;
      } else if (opts?.trackId) {
        // Universal timeline: allow placing text on ANY unlocked track
        const candidate = project.tracks.find((t) => t.id === opts.trackId && !t.locked);
        resolvedTrackId = candidate?.id ?? null;
      } else {
        const textTrack =
          project.tracks.find((t) => t.trackType === 'text' && !t.locked) ??
          project.tracks.find((t) => !t.locked);
        resolvedTrackId = textTrack?.id ?? null;
      }

      const startMs =
        typeof opts?.timelineStartMs === 'number'
          ? Math.max(0, Math.round(opts.timelineStartMs))
          : project.playheadMs;
      const durationMs = opts?.durationMs ?? 3000;
      const mergedText: TextOverlay = {
        ...defaultTextOverlay(content),
        ...(opts?.style ?? {}),
        content,
      };

      const updated = await runCmd({
        type: 'addTextOverlay',
        trackId: resolvedTrackId,
        timelineStartMs: startMs,
        durationMs,
        text: mergedText,
        name: opts?.name ?? content,
      });
      const tTrack = resolvedTrackId
        ? updated.tracks.find((t) => t.id === resolvedTrackId)
        : updated.tracks.find((t) => t.trackType === 'text');
      const latest = tTrack?.clips[tTrack.clips.length - 1];
      if (latest) {
        set({ selectedClipId: latest.id, selectedTrackId: tTrack?.id ?? null });
      }
    },

    updateTextOverlay: async (clipId, text) => {
      await runCmd({ type: 'updateTextOverlay', clipId, text });
    },

    importSrtContent: async (srtText) => {
      const updated = await bridge.importSrtText(srtText);
      const history = await bridge.getHistoryStatus();
      set({ project: updated, history });
      notify('Imported SRT subtitles');
    },

    exportSrt: async () => {
      const { project } = get();
      const cues = extractSrtCuesFromProject(project);
      if (cues.length === 0) {
        notify('No text/subtitle clips to export');
        return;
      }
      if (bridge.isTauriRuntime()) {
        const path = await bridge.pickExportSrtDialog(project.name || 'subtitles');
        if (!path) return;
        await bridge.exportSrtFile(path);
        notify('Exported SRT file');
      } else {
        const srtText = exportSrt(cues);
        const blob = new Blob([srtText], { type: 'text/plain;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${project.name || 'subtitles'}.srt`;
        a.click();
        URL.revokeObjectURL(url);
        notify(`Exported ${cues.length} subtitle cues`);
      }
    },

    updateClipAudio: async (clipId, audio) => {
      await runCmd({ type: 'setClipAudio', clipId, audio });
    },

    detachAudio: async (clipId) => {
      await runCmd({ type: 'detachAudio', clipId });
      notify('Detached audio to audio track');
    },

    detectSilenceForClip: async (clip, thresholdDb = -35, minDurationMs = 500) => {
      if (!clip.assetId) {
        notify('Clip has no audio asset');
        return [];
      }
      set({ isDetectingSilence: true });
      try {
        const segments = await bridge.detectSilenceForAsset(clip.assetId, thresholdDb, minDurationMs);
        set((s) => ({
          detectedSilences: { ...s.detectedSilences, [clip.assetId!]: segments },
          isDetectingSilence: false,
        }));
        notify(`Found ${segments.length} silent region${segments.length === 1 ? '' : 's'}`);
        return segments;
      } catch (err) {
        set({ isDetectingSilence: false });
        notify(`Silence detection failed: ${String(err)}`);
        return [];
      }
    },

    autoCutSilencesForClip: async (clip) => {
      if (!clip.assetId) return;
      const segments = get().detectedSilences[clip.assetId] ?? [];
      if (segments.length === 0) {
        notify('No silent regions to cut');
        return;
      }

      const found = findClip(get().project, clip.id);
      if (!found) return;
      const trackId = found.track.id;

      // Compute non-silent kept intervals within [clip.sourceInMs, clip.sourceOutMs]
      const kept: Array<{ inMs: number; outMs: number }> = [];
      let cursor = clip.sourceInMs;
      const sorted = [...segments].sort((a, b) => a.startMs - b.startMs);

      for (const seg of sorted) {
        if (seg.endMs <= clip.sourceInMs || seg.startMs >= clip.sourceOutMs) continue;
        const silStart = Math.max(clip.sourceInMs, seg.startMs);
        const silEnd = Math.min(clip.sourceOutMs, seg.endMs);
        if (silStart > cursor + 80) {
          kept.push({ inMs: cursor, outMs: silStart });
        }
        cursor = Math.max(cursor, silEnd);
      }
      if (clip.sourceOutMs > cursor + 80) {
        kept.push({ inMs: cursor, outMs: clip.sourceOutMs });
      }

      if (kept.length === 0) {
        notify('Entire clip is silent');
        return;
      }

      const commands: TimelineCommand[] = [{ type: 'deleteClip', clipId: clip.id }];
      let timelineCursor = clip.timelineStartMs;
      const speed = clip.speed > 0 ? clip.speed : 1;

      for (const part of kept) {
        const partId =
          typeof crypto !== 'undefined' && 'randomUUID' in crypto
            ? `clip-${crypto.randomUUID().slice(0, 8)}`
            : `clip-${Math.random().toString(36).slice(2, 10)}`;
        commands.push({
          type: 'addClip',
          trackId,
          clip: {
            id: partId,
            assetId: clip.assetId ?? null,
            name: clip.name,
            timelineStartMs: timelineCursor,
            sourceInMs: part.inMs,
            sourceOutMs: part.outMs,
            speed,
            audio: { ...clip.audio },
            text: clip.text ? { ...clip.text } : null,
            transform: { ...clip.transform },
            color: { ...clip.color },
          },
        });
        timelineCursor += getClipDurationMs({
          sourceInMs: part.inMs,
          sourceOutMs: part.outMs,
          speed,
        });
      }

      await runCmd({ type: 'batch', commands });
      set({ selectedClipId: null });
      notify(`Auto-cut ${segments.length} silent region${segments.length === 1 ? '' : 's'}`);
    },

    updateClipTransform: async (clipId, transform) => {
      await runCmd({ type: 'setClipTransform', clipId, transform });
    },

    updateClipColor: async (clipId, color) => {
      await runCmd({ type: 'setClipColor', clipId, color });
    },

    addTransition: async (clipId, position, transitionType, durationMs) => {
      await runCmd({
        type: 'addTransition',
        clipId,
        position,
        transitionType,
        durationMs: Math.max(100, Math.round(durationMs)),
      });
    },

    removeTransition: async (clipId, position) => {
      await runCmd({ type: 'removeTransition', clipId, position });
    },

    setKeyframe: async (clipId, keyframe) => {
      await runCmd({ type: 'setKeyframe', clipId, keyframe });
    },

    deleteKeyframe: async (clipId, property, timeMs) => {
      await runCmd({ type: 'deleteKeyframe', clipId, property, timeMs });
    },

    startExport: async (settings) => {
      const totalMs = Math.max(1000, getProjectDurationMs(get().project));
      set({
        exportProgress: {
          percent: 0,
          currentMs: 0,
          totalMs,
          status: 'running',
          outputPath: settings.outputPath,
          error: null,
        },
      });
      try {
        const outputPath = await bridge.startExport(settings);
        if (!bridge.isTauriRuntime()) {
          set({
            exportProgress: {
              percent: 100,
              currentMs: totalMs,
              totalMs,
              status: 'done',
              outputPath,
              error: null,
            },
          });
        }
      } catch (err) {
        set({
          exportProgress: {
            percent: 0,
            currentMs: 0,
            totalMs,
            status: 'error',
            outputPath: settings.outputPath,
            error: String(err),
          },
        });
      }
    },

    cancelExport: async () => {
      try {
        await bridge.cancelExport();
        set((s) =>
          s.exportProgress
            ? { exportProgress: { ...s.exportProgress, status: 'cancelled' } }
            : {}
        );
      } catch (err) {
        notify(`Cancel export failed: ${String(err)}`);
      }
    },

    setShowExportModal: (open) => set({ showExportModal: open }),
    setExportProgress: (progress) => set({ exportProgress: progress }),

    undo: async () => {
      const project = await bridge.undo();
      const history = await bridge.getHistoryStatus();
      set({ project, history });
    },

    redo: async () => {
      const project = await bridge.redo();
      const history = await bridge.getHistoryStatus();
      set({ project, history });
    },

    setPlayheadMs: (ms, syncBackend = false) => {
      const clamped = Math.max(0, Math.round(ms));
      set((s) => ({
        project: { ...s.project, playheadMs: clamped },
      }));
      if (syncBackend) {
        bridge.executeCommand({ type: 'setPlayhead', positionMs: clamped }).catch(() => {});
      }
    },

    togglePlay: () => set((s) => ({ isPlaying: !s.isPlaying })),
    setPlaying: (playing) => set({ isPlaying: playing }),

    stepFrame: (direction, frames = 1) => {
      const { project } = get();
      const frameMs = Math.round(1000 / (project.settings.fps || 30));
      const next = Math.max(0, project.playheadMs + direction * frameMs * Math.max(1, frames));
      get().setPlayheadMs(next, true);
    },

    jumpStart: () => {
      set({ isPlaying: false });
      get().setPlayheadMs(0, true);
    },

    jumpEnd: () => {
      set({ isPlaying: false });
      const end = getProjectDurationMs(get().project);
      get().setPlayheadMs(end, true);
    },

    selectClip: (clipId, trackId) =>
      set({ selectedClipId: clipId, selectedTrackId: trackId ?? null }),

    setZoomPxPerSec: (zoom) => set({ zoomPxPerSec: Math.max(20, Math.min(240, zoom)) }),
    toggleSnap: () => set((s) => ({ snapEnabled: !s.snapEnabled })),
    setTimelineTool: (tool) => set({ timelineTool: tool }),
    setActiveLeftTab: (tab) => set({ activeLeftTab: tab }),
    setShowMcpModal: (open) => set({ showMcpModal: open }),
    setShowAiDrawer: (open) => set({ showAiDrawer: open }),
    showToast: notify,
  };
});

async function probeBrowserMediaDuration(
  url: string,
  mediaType: 'video' | 'audio' | 'image'
): Promise<number> {
  if (mediaType === 'image') return 5000;
  if (typeof document === 'undefined') return 10000;
  return new Promise<number>((resolve) => {
    const el = document.createElement(mediaType === 'audio' ? 'audio' : 'video');
    el.preload = 'metadata';
    const timeout = window.setTimeout(() => resolve(10000), 1500);
    el.onloadedmetadata = () => {
      window.clearTimeout(timeout);
      const dur = Number.isFinite(el.duration) && el.duration > 0 ? Math.round(el.duration * 1000) : 10000;
      resolve(dur);
    };
    el.onerror = () => {
      window.clearTimeout(timeout);
      resolve(10000);
    };
    el.src = url;
  });
}
