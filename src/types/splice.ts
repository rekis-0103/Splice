export type MediaType = 'video' | 'audio' | 'image';
export type TrackType = 'video' | 'audio' | 'text';
export type TextAlign = 'left' | 'center' | 'right';

export interface ProjectSettings {
  width: number;
  height: number;
  fps: number;
  sampleRate: number;
}

export interface MediaAsset {
  id: string;
  name: string;
  path: string;
  proxyPath?: string | null;
  mediaType: MediaType;
  durationMs: number;
  width?: number | null;
  height?: number | null;
  fps?: number | null;
  hasAudio: boolean;
  waveformPeaks: number[];
}

export interface AudioSettings {
  volume: number; // 0.0 to 2.0 (0% - 200%)
  muted: boolean;
  fadeInMs: number;
  fadeOutMs: number;
}

export interface TextOverlay {
  content: string;
  fontFamily: string;
  fontSize: number;
  color: string;
  bgColor?: string | null;
  x: number; // normalized 0..1
  y: number; // normalized 0..1
  align: TextAlign | string;
}

export interface Transform {
  x: number;
  y: number;
  scaleX: number;
  scaleY: number;
  rotation: number;
  opacity: number;
}

export interface ColorAdjust {
  brightness: number;
  contrast: number;
  saturation: number;
}

export interface Clip {
  id: string;
  assetId?: string | null;
  name: string;
  timelineStartMs: number;
  sourceInMs: number;
  sourceOutMs: number;
  speed: number;
  audio: AudioSettings;
  text?: TextOverlay | null;
  transform: Transform;
  color: ColorAdjust;
}

export interface Track {
  id: string;
  trackType: TrackType;
  name: string;
  muted: boolean;
  locked: boolean;
  clips: Clip[];
}

export interface Project {
  version: string;
  name: string;
  settings: ProjectSettings;
  assets: MediaAsset[];
  tracks: Track[];
  playheadMs: number;
}

export interface SilenceSegment {
  startMs: number;
  endMs: number;
  durationMs: number;
}

export interface AudioLevelBucket {
  startMs: number;
  endMs: number;
  rmsDb: number;
  peakDb: number;
}

export interface SrtCue {
  index: number;
  startMs: number;
  endMs: number;
  text: string;
}

export interface HistoryStatus {
  canUndo: boolean;
  canRedo: boolean;
  undoCount: number;
  redoCount: number;
}

export interface McpStatus {
  port: number;
  running: boolean;
  stdioBinaryPath: string;
  sampleConfigJson: string;
}

export interface AiActivityEntry {
  id: string;
  timestamp: string;
  tool: string;
  summary: string;
  success: boolean;
  mutating?: boolean;
}

export interface CaptureFrameRequest {
  requestId: string;
  timestampMs: number;
  maxWidth?: number;
}

export interface CaptureStoryboardRequest {
  requestId: string;
  startMs: number;
  endMs: number;
  count: number;
  tileWidth: number;
}

export interface FrameCapturePayload {
  requestId: string;
  imageBase64: string;
  width: number;
  height: number;
  error?: string | null;
}

/**
 * Discriminated union matching Rust `splice_core::Command`
 * (aligned with `#[serde(tag = "type", rename_all = "camelCase")]`).
 */
export type TimelineCommand =
  | { type: 'addTrack'; id?: string | null; trackType: TrackType; name: string }
  | { type: 'setTrackMuted'; trackId: string; muted: boolean }
  | { type: 'setTrackLocked'; trackId: string; locked: boolean }
  | { type: 'addClip'; trackId: string; clip: Clip }
  | {
      type: 'moveClip';
      clipId: string;
      targetTrackId?: string | null;
      newStartMs: number;
    }
  | {
      type: 'trimClip';
      clipId: string;
      newSourceInMs?: number | null;
      newSourceOutMs?: number | null;
      newTimelineStartMs?: number | null;
    }
  | { type: 'splitClip'; clipId: string; splitAtMs: number; rightClipId?: string | null }
  | { type: 'deleteClip'; clipId: string }
  | { type: 'setClipSpeed'; clipId: string; speed: number }
  | {
      type: 'addTextOverlay';
      trackId?: string | null;
      clipId?: string | null;
      timelineStartMs: number;
      durationMs: number;
      text: TextOverlay;
      name?: string | null;
    }
  | { type: 'updateTextOverlay'; clipId: string; text: TextOverlay }
  | { type: 'importSrtClips'; trackId?: string | null; cues: SrtCue[]; style?: TextOverlay | null }
  | { type: 'setClipAudio'; clipId: string; audio: AudioSettings }
  | {
      type: 'detachAudio';
      clipId: string;
      targetAudioTrackId?: string | null;
      newClipId?: string | null;
    }
  | { type: 'setClipTransform'; clipId: string; transform: Transform }
  | { type: 'setClipColor'; clipId: string; color: ColorAdjust }
  | { type: 'setPlayhead'; positionMs: number }
  | { type: 'addAsset'; asset: MediaAsset }
  | { type: 'renameProject'; name: string }
  | { type: 'batch'; commands: TimelineCommand[] };

export function defaultAudioSettings(): AudioSettings {
  return { volume: 1.0, muted: false, fadeInMs: 0, fadeOutMs: 0 };
}

export function defaultTransform(): Transform {
  return { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1 };
}

export function defaultColorAdjust(): ColorAdjust {
  return { brightness: 1, contrast: 1, saturation: 1 };
}

export function defaultTextOverlay(content = 'New Title'): TextOverlay {
  return {
    content,
    fontFamily: 'Inter',
    fontSize: 48,
    color: '#ffffff',
    bgColor: 'rgba(11, 13, 16, 0.72)',
    x: 0.5,
    y: 0.85,
    align: 'center',
  };
}

export function createEmptyProject(name = 'Untitled Project'): Project {
  return {
    version: '1.0.0',
    name,
    settings: {
      width: 1920,
      height: 1080,
      fps: 30,
      sampleRate: 48000,
    },
    assets: [],
    tracks: [
      { id: 'track-v1', trackType: 'video', name: 'Video 1', muted: false, locked: false, clips: [] },
      { id: 'track-a1', trackType: 'audio', name: 'Audio 1', muted: false, locked: false, clips: [] },
      { id: 'track-t1', trackType: 'text', name: 'Subtitles', muted: false, locked: false, clips: [] },
    ],
    playheadMs: 0,
  };
}
