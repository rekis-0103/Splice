import {
  type AiActivityEntry,
  type CaptureFrameRequest,
  type CaptureStoryboardRequest,
  type Clip,
  type ExportProgress,
  type ExportSettings,
  type FrameCapturePayload,
  type HistoryStatus,
  type McpStatus,
  type MediaAsset,
  type Project,
  type SilenceSegment,
  type TimelineCommand,
  type Track,
  createEmptyProject,
  defaultAudioSettings,
  defaultColorAdjust,
  defaultTextOverlay,
  defaultTransform,
} from '../types/splice';
import { exportSrt, extractSrtCuesFromProject, parseSrt } from '../utils/srt';
import { getClipDurationMs } from '../utils/timecode';

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export async function resolveMediaSrc(path: string, assetId?: string): Promise<string> {
  if (!path) return '';
  if (path.startsWith('blob:') || path.startsWith('http://') || path.startsWith('https://') || path.startsWith('data:')) {
    return path;
  }
  if (isTauriRuntime()) {
    if (assetId) {
      return `http://127.0.0.1:41920/api/media/${encodeURIComponent(assetId)}`;
    }
    const { convertFileSrc } = await import('@tauri-apps/api/core');
    return convertFileSrc(path);
  }
  return path;
}

async function invokeTauri<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(cmd, args);
}

// ============================================================================
// In-Memory Browser / Test Fallback Engine
// ============================================================================

let mockProject: Project = createEmptyProject('Untitled Project');
let mockUndoStack: Project[] = [];
let mockRedoStack: Project[] = [];
let mockAiActivity: AiActivityEntry[] = [];

function cloneProject(p: Project): Project {
  return JSON.parse(JSON.stringify(p)) as Project;
}

function makeId(prefix: string): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
}

export function generateSyntheticWaveform(seed: string, buckets = 96): number[] {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const peaks: number[] = [];
  for (let i = 0; i < buckets; i++) {
    // Create realistic speech-like bursts with short silent dips
    const phrase = Math.sin(i * 0.22 + (h % 7)) * 0.5 + 0.5;
    h = Math.imul(h ^ (i + 1), 16777619);
    const jitter = ((h >>> 0) % 1000) / 1000;
    const isPause = i % 23 >= 19 && i % 23 <= 21;
    const peak = isPause ? 0.03 + jitter * 0.03 : Math.min(1, Math.max(0.12, phrase * 0.72 + jitter * 0.28));
    peaks.push(Number(peak.toFixed(3)));
  }
  return peaks;
}

function applyMockCommandInternal(project: Project, cmd: TimelineCommand): void {
  switch (cmd.type) {
    case 'addTrack': {
      project.tracks.push({
        id: cmd.id || makeId('track'),
        trackType: cmd.trackType,
        name: cmd.name,
        muted: false,
        locked: false,
        clips: [],
      });
      break;
    }
    case 'setTrackMuted': {
      const track = project.tracks.find((t) => t.id === cmd.trackId);
      if (track) track.muted = cmd.muted;
      break;
    }
    case 'setTrackLocked': {
      const track = project.tracks.find((t) => t.id === cmd.trackId);
      if (track) track.locked = cmd.locked;
      break;
    }
    case 'addAsset': {
      if (!project.assets.some((a) => a.id === cmd.asset.id)) {
        project.assets.push(cmd.asset);
      }
      break;
    }
    case 'addClip': {
      const track = project.tracks.find((t) => t.id === cmd.trackId);
      if (!track) break;
      const clip: Clip = {
        ...JSON.parse(JSON.stringify(cmd.clip)),
        id: cmd.clip.id || makeId('clip'),
        timelineStartMs: Math.max(0, Math.round(cmd.clip.timelineStartMs)),
        sourceInMs: Math.max(0, Math.round(cmd.clip.sourceInMs)),
        sourceOutMs: Math.max(100, Math.round(cmd.clip.sourceOutMs)),
      };
      track.clips.push(clip);
      track.clips.sort((a, b) => a.timelineStartMs - b.timelineStartMs);
      break;
    }
    case 'moveClip': {
      let foundTrack: Track | undefined;
      let clipIdx = -1;
      for (const t of project.tracks) {
        const idx = t.clips.findIndex((c) => c.id === cmd.clipId);
        if (idx !== -1) {
          foundTrack = t;
          clipIdx = idx;
          break;
        }
      }
      if (!foundTrack || clipIdx === -1) break;
      const [clip] = foundTrack.clips.splice(clipIdx, 1);
      clip.timelineStartMs = Math.max(0, Math.round(cmd.newStartMs));
      const destTrack =
        (cmd.targetTrackId && project.tracks.find((t) => t.id === cmd.targetTrackId)) || foundTrack;
      destTrack.clips.push(clip);
      destTrack.clips.sort((a, b) => a.timelineStartMs - b.timelineStartMs);
      break;
    }
    case 'trimClip': {
      for (const t of project.tracks) {
        const clip = t.clips.find((c) => c.id === cmd.clipId);
        if (!clip) continue;
        if (typeof cmd.newTimelineStartMs === 'number') {
          clip.timelineStartMs = Math.max(0, Math.round(cmd.newTimelineStartMs));
        }
        if (typeof cmd.newSourceInMs === 'number') {
          clip.sourceInMs = Math.max(0, Math.min(clip.sourceOutMs - 100, Math.round(cmd.newSourceInMs)));
        }
        if (typeof cmd.newSourceOutMs === 'number') {
          clip.sourceOutMs = Math.max(clip.sourceInMs + 100, Math.round(cmd.newSourceOutMs));
        }
        break;
      }
      break;
    }
    case 'splitClip': {
      for (const t of project.tracks) {
        const idx = t.clips.findIndex((c) => c.id === cmd.clipId);
        if (idx === -1) continue;
        const clip = t.clips[idx];
        const duration = getClipDurationMs(clip);
        const endMs = clip.timelineStartMs + duration;
        if (cmd.splitAtMs <= clip.timelineStartMs + 50 || cmd.splitAtMs >= endMs - 50) {
          break;
        }
        const offsetTimeline = cmd.splitAtMs - clip.timelineStartMs;
        const speed = clip.speed > 0 ? clip.speed : 1;
        const splitSourceMs = Math.round(clip.sourceInMs + offsetTimeline * speed);

        const rightClip: Clip = {
          ...JSON.parse(JSON.stringify(clip)),
          id: makeId('clip'),
          timelineStartMs: Math.round(cmd.splitAtMs),
          sourceInMs: splitSourceMs,
        };
        clip.sourceOutMs = splitSourceMs;
        t.clips.splice(idx + 1, 0, rightClip);
        break;
      }
      break;
    }
    case 'deleteClip': {
      for (const t of project.tracks) {
        const idx = t.clips.findIndex((c) => c.id === cmd.clipId);
        if (idx !== -1) {
          t.clips.splice(idx, 1);
          break;
        }
      }
      break;
    }
    case 'setClipSpeed': {
      for (const t of project.tracks) {
        const clip = t.clips.find((c) => c.id === cmd.clipId);
        if (clip) {
          clip.speed = Math.max(0.25, Math.min(4, cmd.speed));
          break;
        }
      }
      break;
    }
    case 'addTextOverlay': {
      let track = cmd.trackId
        ? project.tracks.find((t) => t.id === cmd.trackId)
        : project.tracks.find((t) => t.trackType === 'text');
      if (!track) {
        track = {
          id: makeId('track'),
          trackType: 'text',
          name: 'Subtitles',
          muted: false,
          locked: false,
          clips: [],
        };
        project.tracks.push(track);
      }
      const dur = Math.max(200, Math.round(cmd.durationMs));
      track.clips.push({
        id: makeId('clip'),
        assetId: null,
        name: cmd.name || cmd.text.content.slice(0, 24) || 'Text',
        timelineStartMs: Math.max(0, Math.round(cmd.timelineStartMs)),
        sourceInMs: 0,
        sourceOutMs: dur,
        speed: 1,
        audio: defaultAudioSettings(),
        text: { ...cmd.text },
        transform: defaultTransform(),
        color: defaultColorAdjust(),
      });
      track.clips.sort((a, b) => a.timelineStartMs - b.timelineStartMs);
      break;
    }
    case 'updateTextOverlay': {
      for (const t of project.tracks) {
        const clip = t.clips.find((c) => c.id === cmd.clipId);
        if (clip) {
          clip.text = { ...cmd.text };
          clip.name = cmd.text.content.slice(0, 24) || clip.name;
          break;
        }
      }
      break;
    }
    case 'importSrtClips': {
      let track = cmd.trackId
        ? project.tracks.find((t) => t.id === cmd.trackId)
        : project.tracks.find((t) => t.trackType === 'text');
      if (!track) {
        track = {
          id: makeId('track'),
          trackType: 'text',
          name: 'Subtitles',
          muted: false,
          locked: false,
          clips: [],
        };
        project.tracks.push(track);
      }
      for (const cue of cmd.cues) {
        const dur = Math.max(100, cue.endMs - cue.startMs);
        track.clips.push({
          id: makeId('clip'),
          assetId: null,
          name: cue.text.slice(0, 24) || `Subtitle #${cue.index}`,
          timelineStartMs: cue.startMs,
          sourceInMs: 0,
          sourceOutMs: dur,
          speed: 1,
          audio: defaultAudioSettings(),
          text: defaultTextOverlay(cue.text),
          transform: defaultTransform(),
          color: defaultColorAdjust(),
        });
      }
      track.clips.sort((a, b) => a.timelineStartMs - b.timelineStartMs);
      break;
    }
    case 'setClipAudio': {
      for (const t of project.tracks) {
        const clip = t.clips.find((c) => c.id === cmd.clipId);
        if (clip) {
          clip.audio = { ...cmd.audio };
          break;
        }
      }
      break;
    }
    case 'detachAudio': {
      let srcClip: Clip | undefined;
      for (const t of project.tracks) {
        const found = t.clips.find((c) => c.id === cmd.clipId);
        if (found) {
          srcClip = found;
          break;
        }
      }
      if (!srcClip) break;
      let audioTrack = project.tracks.find((t) => t.trackType === 'audio');
      if (!audioTrack) {
        audioTrack = {
          id: makeId('track'),
          trackType: 'audio',
          name: 'Audio 1',
          muted: false,
          locked: false,
          clips: [],
        };
        project.tracks.push(audioTrack);
      }
      const detached: Clip = {
        ...JSON.parse(JSON.stringify(srcClip)),
        id: makeId('clip'),
        name: `${srcClip.name} (Audio)`,
        audio: { ...srcClip.audio, muted: false },
        text: null,
      };
      srcClip.audio.muted = true;
      audioTrack.clips.push(detached);
      audioTrack.clips.sort((a, b) => a.timelineStartMs - b.timelineStartMs);
      break;
    }
    case 'setClipTransform': {
      for (const t of project.tracks) {
        const clip = t.clips.find((c) => c.id === cmd.clipId);
        if (clip) {
          clip.transform = { ...cmd.transform };
          break;
        }
      }
      break;
    }
    case 'setClipColor': {
      for (const t of project.tracks) {
        const clip = t.clips.find((c) => c.id === cmd.clipId);
        if (clip) {
          clip.color = { ...cmd.color };
          break;
        }
      }
      break;
    }
    case 'addTransition': {
      for (const t of project.tracks) {
        const clip = t.clips.find((c) => c.id === cmd.clipId);
        if (!clip) continue;
        const transition = {
          id: makeId('tr'),
          transitionType: cmd.transitionType,
          durationMs: Math.max(100, Math.round(cmd.durationMs)),
        };
        if (cmd.position === 'out') {
          clip.transitionOut = transition;
        } else {
          clip.transitionIn = transition;
        }
        break;
      }
      break;
    }
    case 'removeTransition': {
      for (const t of project.tracks) {
        const clip = t.clips.find((c) => c.id === cmd.clipId);
        if (!clip) continue;
        if (cmd.position === 'out') {
          clip.transitionOut = null;
        } else {
          clip.transitionIn = null;
        }
        break;
      }
      break;
    }
    case 'setKeyframe': {
      for (const t of project.tracks) {
        const clip = t.clips.find((c) => c.id === cmd.clipId);
        if (!clip) continue;
        const list = clip.keyframes ? [...clip.keyframes] : [];
        const existingIdx = list.findIndex(
          (k) => k.property === cmd.keyframe.property && k.timeMs === cmd.keyframe.timeMs
        );
        if (existingIdx >= 0) {
          list[existingIdx] = { ...cmd.keyframe };
        } else {
          list.push({ ...cmd.keyframe });
        }
        list.sort((a, b) => a.timeMs - b.timeMs);
        clip.keyframes = list;
        break;
      }
      break;
    }
    case 'deleteKeyframe': {
      for (const t of project.tracks) {
        const clip = t.clips.find((c) => c.id === cmd.clipId);
        if (!clip || !clip.keyframes) continue;
        clip.keyframes = clip.keyframes.filter(
          (k) => !(k.property === cmd.property && k.timeMs === cmd.timeMs)
        );
        break;
      }
      break;
    }
    case 'setPlayhead': {
      project.playheadMs = Math.max(0, Math.round(cmd.positionMs));
      break;
    }
    case 'renameProject': {
      project.name = cmd.name;
      break;
    }
    case 'batch': {
      for (const sub of cmd.commands) {
        applyMockCommandInternal(project, sub);
      }
      break;
    }
  }
}

/**
 * Serialize a frontend TimelineCommand into the exact serde JSON shape
 * expected by Rust `splice_core::Command` (`#[serde(tag = "type", rename_all = "camelCase")]`).
 */
export function toRustCommand(cmd: TimelineCommand): Record<string, unknown> {
  switch (cmd.type) {
    case 'addTrack':
      return { type: 'addTrack', id: cmd.id ?? null, track_type: cmd.trackType, name: cmd.name };
    case 'setTrackMuted':
      return { type: 'setTrackMuted', track_id: cmd.trackId, muted: cmd.muted };
    case 'setTrackLocked':
      return { type: 'setTrackLocked', track_id: cmd.trackId, locked: cmd.locked };
    case 'addClip':
      return { type: 'addClip', track_id: cmd.trackId, clip: cmd.clip };
    case 'moveClip':
      return {
        type: 'moveClip',
        clip_id: cmd.clipId,
        new_start_ms: Math.max(0, Math.round(cmd.newStartMs)),
        target_track_id: cmd.targetTrackId ?? null,
      };
    case 'trimClip':
      return {
        type: 'trimClip',
        clip_id: cmd.clipId,
        new_timeline_start_ms: cmd.newTimelineStartMs ?? null,
        new_source_in_ms: cmd.newSourceInMs ?? null,
        new_source_out_ms: cmd.newSourceOutMs ?? null,
      };
    case 'splitClip':
      return {
        type: 'splitClip',
        clip_id: cmd.clipId,
        split_at_ms: Math.round(cmd.splitAtMs),
        right_clip_id: cmd.rightClipId ?? null,
      };
    case 'deleteClip':
      return { type: 'deleteClip', clip_id: cmd.clipId };
    case 'setClipSpeed':
      return { type: 'setClipSpeed', clip_id: cmd.clipId, speed: cmd.speed };
    case 'addTextOverlay':
      return {
        type: 'addTextOverlay',
        track_id: cmd.trackId ?? null,
        clip_id: cmd.clipId ?? null,
        name: cmd.name ?? null,
        timeline_start_ms: Math.max(0, Math.round(cmd.timelineStartMs)),
        duration_ms: Math.max(100, Math.round(cmd.durationMs)),
        text: cmd.text,
      };
    case 'updateTextOverlay':
      return { type: 'updateTextOverlay', clip_id: cmd.clipId, text: cmd.text };
    case 'importSrtClips':
      return {
        type: 'importSrtClips',
        track_id: cmd.trackId ?? null,
        cues: cmd.cues,
        style: cmd.style ?? null,
      };
    case 'setClipAudio':
      return { type: 'setClipAudio', clip_id: cmd.clipId, audio: cmd.audio };
    case 'detachAudio':
      return {
        type: 'detachAudio',
        clip_id: cmd.clipId,
        target_audio_track_id: cmd.targetAudioTrackId ?? null,
        new_clip_id: cmd.newClipId ?? null,
      };
    case 'setClipTransform':
      return { type: 'setClipTransform', clip_id: cmd.clipId, transform: cmd.transform };
    case 'setClipColor':
      return { type: 'setClipColor', clip_id: cmd.clipId, color: cmd.color };
    case 'addTransition':
      return {
        type: 'addTransition',
        clip_id: cmd.clipId,
        position: cmd.position,
        transition_type: cmd.transitionType,
        duration_ms: Math.max(100, Math.round(cmd.durationMs)),
      };
    case 'removeTransition':
      return {
        type: 'removeTransition',
        clip_id: cmd.clipId,
        position: cmd.position,
      };
    case 'setKeyframe':
      return {
        type: 'setKeyframe',
        clip_id: cmd.clipId,
        keyframe: cmd.keyframe,
      };
    case 'deleteKeyframe':
      return {
        type: 'deleteKeyframe',
        clip_id: cmd.clipId,
        property: cmd.property,
        time_ms: Math.max(0, Math.round(cmd.timeMs)),
      };
    case 'setPlayhead':
      return { type: 'setPlayhead', position_ms: Math.max(0, Math.round(cmd.positionMs)) };
    case 'addAsset':
      return { type: 'addAsset', asset: cmd.asset };
    case 'renameProject':
      return { type: 'renameProject', name: cmd.name };
    case 'batch':
      return { type: 'batch', commands: cmd.commands.map(toRustCommand) };
  }
}

export function resetMockState(project?: Project): void {
  mockProject = project ? cloneProject(project) : createEmptyProject('Untitled Project');
  mockUndoStack = [];
  mockRedoStack = [];
  mockAiActivity = [];
}

// ============================================================================
// Public Bridge API
// ============================================================================

export async function getProject(): Promise<Project> {
  if (isTauriRuntime()) {
    return invokeTauri<Project>('get_project');
  }
  return cloneProject(mockProject);
}

export async function newProject(name = 'Untitled Project'): Promise<Project> {
  if (isTauriRuntime()) {
    return invokeTauri<Project>('new_project', { name });
  }
  mockProject = createEmptyProject(name);
  mockUndoStack = [];
  mockRedoStack = [];
  return cloneProject(mockProject);
}

export async function saveProject(path: string): Promise<void> {
  if (isTauriRuntime()) {
    await invokeTauri<void>('save_project', { path });
    return;
  }
  // Browser download fallback
  const blob = new Blob([JSON.stringify(mockProject, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = path.endsWith('.splice') ? path : `${mockProject.name || 'project'}.splice`;
  a.click();
  URL.revokeObjectURL(url);
}

export async function loadProject(path: string): Promise<Project> {
  if (isTauriRuntime()) {
    return invokeTauri<Project>('load_project', { path });
  }
  return cloneProject(mockProject);
}

export async function loadProjectFromJson(jsonText: string): Promise<Project> {
  const parsed = JSON.parse(jsonText) as Project;
  if (!isTauriRuntime()) {
    mockProject = parsed;
    mockUndoStack = [];
    mockRedoStack = [];
    return cloneProject(mockProject);
  }
  return parsed;
}

export async function importMedia(path: string): Promise<MediaAsset> {
  if (isTauriRuntime()) {
    return invokeTauri<MediaAsset>('import_media', { path });
  }
  const fileName = path.split(/[\\/]/).pop() || 'media.mp4';
  const ext = fileName.split('.').pop()?.toLowerCase() ?? '';
  const mediaType = ['mp3', 'wav', 'aac', 'flac', 'm4a', 'ogg'].includes(ext)
    ? 'audio'
    : ['png', 'jpg', 'jpeg', 'webp', 'gif'].includes(ext)
      ? 'image'
      : 'video';
  const asset: MediaAsset = {
    id: makeId('asset'),
    name: fileName,
    path,
    proxyPath: null,
    mediaType,
    durationMs: mediaType === 'image' ? 5000 : 12000,
    width: mediaType === 'audio' ? null : 1920,
    height: mediaType === 'audio' ? null : 1080,
    fps: mediaType === 'video' ? 30 : null,
    hasAudio: mediaType !== 'image',
    waveformPeaks: mediaType === 'image' ? [] : generateSyntheticWaveform(fileName, 96),
  };
  mockProject.assets.push(asset);
  return asset;
}

export async function executeCommand(command: TimelineCommand): Promise<Project> {
  if (isTauriRuntime()) {
    if (command.type === 'batch') {
      let latest = await getProject();
      for (const sub of command.commands) {
        latest = await invokeTauri<Project>('execute_command', { command: toRustCommand(sub) });
      }
      return latest;
    }
    return invokeTauri<Project>('execute_command', { command: toRustCommand(command) });
  }
  if (command.type !== 'setPlayhead') {
    mockUndoStack.push(cloneProject(mockProject));
    if (mockUndoStack.length > 200) mockUndoStack.shift();
    mockRedoStack = [];
  }
  applyMockCommandInternal(mockProject, command);
  return cloneProject(mockProject);
}

export async function undo(): Promise<Project> {
  if (isTauriRuntime()) {
    return invokeTauri<Project>('undo');
  }
  const prev = mockUndoStack.pop();
  if (prev) {
    mockRedoStack.push(cloneProject(mockProject));
    mockProject = prev;
  }
  return cloneProject(mockProject);
}

export async function redo(): Promise<Project> {
  if (isTauriRuntime()) {
    return invokeTauri<Project>('redo');
  }
  const next = mockRedoStack.pop();
  if (next) {
    mockUndoStack.push(cloneProject(mockProject));
    mockProject = next;
  }
  return cloneProject(mockProject);
}

export async function getHistoryStatus(): Promise<HistoryStatus> {
  if (isTauriRuntime()) {
    return invokeTauri<HistoryStatus>('get_history_status');
  }
  return {
    canUndo: mockUndoStack.length > 0,
    canRedo: mockRedoStack.length > 0,
    undoCount: mockUndoStack.length,
    redoCount: mockRedoStack.length,
  };
}

export async function detectSilenceForAsset(
  assetId: string,
  thresholdDb = -35,
  minDurationMs = 500
): Promise<SilenceSegment[]> {
  if (isTauriRuntime()) {
    return invokeTauri<SilenceSegment[]>('detect_silence_for_asset', {
      assetId,
      thresholdDb,
      minDurationMs,
    });
  }
  const asset = mockProject.assets.find((a) => a.id === assetId);
  if (!asset || asset.waveformPeaks.length === 0) return [];

  // Derive realistic silent segments from low-amplitude waveform regions
  const thresholdLinear = Math.pow(10, thresholdDb / 20);
  const effectiveThresh = Math.max(0.06, Math.min(0.25, thresholdLinear * 4));
  const bucketMs = asset.durationMs / asset.waveformPeaks.length;
  const segments: SilenceSegment[] = [];
  let segStart: number | null = null;

  asset.waveformPeaks.forEach((peak, idx) => {
    const tMs = Math.round(idx * bucketMs);
    if (peak <= effectiveThresh) {
      if (segStart === null) segStart = tMs;
    } else if (segStart !== null) {
      const durationMs = tMs - segStart;
      if (durationMs >= minDurationMs) {
        segments.push({ startMs: segStart, endMs: tMs, durationMs });
      }
      segStart = null;
    }
  });
  if (segStart !== null) {
    const durationMs = asset.durationMs - segStart;
    if (durationMs >= minDurationMs) {
      segments.push({ startMs: segStart, endMs: asset.durationMs, durationMs });
    }
  }
  return segments;
}

export async function exportSrtFile(path?: string, trackId?: string | null): Promise<string> {
  if (isTauriRuntime() && path) {
    return invokeTauri<string>('export_srt_file', { path, trackId: trackId ?? null });
  }
  const cues = extractSrtCuesFromProject(mockProject);
  return exportSrt(cues);
}

export async function importSrtText(srtContent: string, trackId?: string): Promise<Project> {
  if (isTauriRuntime()) {
    return invokeTauri<Project>('import_srt_text', { srtContent, trackId: trackId ?? null });
  }
  const cues = parseSrt(srtContent);
  return executeCommand({ type: 'importSrtClips', trackId: trackId ?? null, cues });
}

export async function getMcpStatus(): Promise<McpStatus> {
  if (isTauriRuntime()) {
    return invokeTauri<McpStatus>('get_mcp_status');
  }
  return {
    port: 41920,
    running: true,
    stdioBinaryPath: 'C:\\proj\\Splice\\target\\debug\\splice-mcp.exe',
    sampleConfigJson: JSON.stringify(
      {
        mcpServers: {
          splice: {
            command: 'C:\\proj\\Splice\\target\\debug\\splice-mcp.exe',
            env: {
              SPLICE_MCP_URL: 'http://127.0.0.1:41920',
            },
          },
        },
      },
      null,
      2
    ),
  };
}

export async function getAiActivity(): Promise<AiActivityEntry[]> {
  if (isTauriRuntime()) {
    return invokeTauri<AiActivityEntry[]>('get_ai_activity');
  }
  return [...mockAiActivity];
}

export async function submitFrameCapture(payload: FrameCapturePayload): Promise<void> {
  if (isTauriRuntime()) {
    await invokeTauri<void>('submit_frame_capture', {
      requestId: payload.requestId,
      imageBase64: payload.imageBase64,
      width: payload.width,
      height: payload.height,
      error: payload.error ?? null,
    });
  }
}

export async function startExport(settings: ExportSettings): Promise<string> {
  if (isTauriRuntime()) {
    return invokeTauri<string>('start_export', { settings });
  }
  return settings.outputPath;
}

export async function cancelExport(): Promise<void> {
  if (isTauriRuntime()) {
    await invokeTauri<void>('cancel_export');
  }
}

// ============================================================================
// Native Dialog Helpers
// ============================================================================

export async function pickMediaFilesDialog(): Promise<string[]> {
  if (!isTauriRuntime()) return [];
  const { open } = await import('@tauri-apps/plugin-dialog');
  const selected = await open({
    multiple: true,
    filters: [
      {
        name: 'Media Files',
        extensions: ['mp4', 'mov', 'mkv', 'webm', 'avi', 'mp3', 'wav', 'aac', 'm4a', 'flac', 'png', 'jpg', 'jpeg', 'webp'],
      },
    ],
  });
  if (!selected) return [];
  return Array.isArray(selected) ? selected : [selected];
}

export async function pickOpenProjectDialog(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const { open } = await import('@tauri-apps/plugin-dialog');
  const selected = await open({
    multiple: false,
    filters: [{ name: 'Splice Project', extensions: ['splice', 'json'] }],
  });
  return typeof selected === 'string' ? selected : null;
}

export async function pickSaveProjectDialog(defaultName: string): Promise<string | null> {
  if (!isTauriRuntime()) return `${defaultName}.splice`;
  const { save } = await import('@tauri-apps/plugin-dialog');
  const selected = await save({
    defaultPath: `${defaultName}.splice`,
    filters: [{ name: 'Splice Project', extensions: ['splice'] }],
  });
  return selected ?? null;
}

export async function pickExportSrtDialog(defaultName: string): Promise<string | null> {
  if (!isTauriRuntime()) return `${defaultName}.srt`;
  const { save } = await import('@tauri-apps/plugin-dialog');
  const selected = await save({
    defaultPath: `${defaultName}.srt`,
    filters: [{ name: 'SubRip Subtitles', extensions: ['srt'] }],
  });
  return selected ?? null;
}

export async function pickExportVideoDialog(defaultName: string): Promise<string | null> {
  if (!isTauriRuntime()) return `${defaultName}.mp4`;
  const { save } = await import('@tauri-apps/plugin-dialog');
  const selected = await save({
    defaultPath: `${defaultName}.mp4`,
    filters: [{ name: 'MP4 Video', extensions: ['mp4'] }],
  });
  return selected ?? null;
}

// ============================================================================
// Tauri Event Subscription Bridge
// ============================================================================

export interface TauriEventHandlers {
  onStateUpdated?: (project: Project) => void;
  onAiActivity?: (entry: AiActivityEntry) => void;
  onSeekPlayhead?: (playheadMs: number) => void;
  onCaptureFrame?: (req: CaptureFrameRequest) => void;
  onCaptureStoryboard?: (req: CaptureStoryboardRequest) => void;
  onExportProgress?: (progress: ExportProgress) => void;
}

export async function subscribeToTauriEvents(handlers: TauriEventHandlers): Promise<() => void> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  const { listen } = await import('@tauri-apps/api/event');
  const unlisteners: Array<() => void> = [];

  if (handlers.onStateUpdated) {
    unlisteners.push(
      await listen<Project>('splice://state-updated', (e) => handlers.onStateUpdated?.(e.payload))
    );
  }
  if (handlers.onAiActivity) {
    unlisteners.push(
      await listen<AiActivityEntry>('splice://ai-activity', (e) => handlers.onAiActivity?.(e.payload))
    );
  }
  if (handlers.onSeekPlayhead) {
    unlisteners.push(
      await listen<number | { timestampMs?: number; playheadMs?: number }>(
        'splice://seek-playhead',
        (e) => {
          const val =
            typeof e.payload === 'number'
              ? e.payload
              : (e.payload.timestampMs ?? e.payload.playheadMs ?? 0);
          handlers.onSeekPlayhead?.(val);
        }
      )
    );
  }
  if (handlers.onCaptureFrame) {
    unlisteners.push(
      await listen<CaptureFrameRequest>('splice://capture-frame', (e) =>
        handlers.onCaptureFrame?.(e.payload)
      )
    );
  }
  if (handlers.onCaptureStoryboard) {
    unlisteners.push(
      await listen<CaptureStoryboardRequest>('splice://capture-storyboard', (e) =>
        handlers.onCaptureStoryboard?.(e.payload)
      )
    );
  }
  if (handlers.onExportProgress) {
    unlisteners.push(
      await listen<ExportProgress>('splice://export-progress', (e) =>
        handlers.onExportProgress?.(e.payload)
      )
    );
  }

  return () => {
    for (const unlisten of unlisteners) {
      unlisten();
    }
  };
}
