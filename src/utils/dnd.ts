import type { TextOverlay, TransitionType } from '../types/splice';

export const SPLICE_DND_MIME = 'application/x-splice-item';

export interface TextPreset {
  id: string;
  label: string;
  description: string;
  content: string;
  durationMs: number;
  style: Partial<TextOverlay>;
}

export const TEXT_PRESETS: TextPreset[] = [
  {
    id: 'default-text',
    label: 'Default Text',
    description: 'Clean centered overlay',
    content: 'Default Text',
    durationMs: 3000,
    style: {
      fontFamily: 'Inter',
      fontSize: 52,
      color: '#FFFFFF',
      bgColor: null,
      x: 0.5,
      y: 0.5,
      align: 'center',
    },
  },
  {
    id: 'cinematic-title',
    label: 'Cinematic Title',
    description: 'Large editorial heading',
    content: 'CHAPTER ONE',
    durationMs: 4000,
    style: {
      fontFamily: 'Georgia',
      fontSize: 72,
      color: '#F5F5F7',
      bgColor: null,
      x: 0.5,
      y: 0.48,
      align: 'center',
    },
  },
  {
    id: 'lower-third',
    label: 'Lower Third',
    description: 'Bottom-left broadcast tag',
    content: 'Speaker Name',
    durationMs: 4000,
    style: {
      fontFamily: 'Inter',
      fontSize: 38,
      color: '#FFFFFF',
      bgColor: 'rgba(14, 14, 18, 0.84)',
      x: 0.22,
      y: 0.84,
      align: 'left',
    },
  },
  {
    id: 'bold-caption',
    label: 'Bold Caption',
    description: 'Social-style punchy subtitle',
    content: 'WATCH THIS',
    durationMs: 2500,
    style: {
      fontFamily: 'Inter',
      fontSize: 60,
      color: '#FFE066',
      bgColor: 'rgba(12, 12, 14, 0.72)',
      x: 0.5,
      y: 0.78,
      align: 'center',
    },
  },
  {
    id: 'minimal-subtitle',
    label: 'Subtitle',
    description: 'Classic bottom dialogue',
    content: 'Subtitle dialogue line',
    durationMs: 3500,
    style: {
      fontFamily: 'Inter',
      fontSize: 36,
      color: '#F2F2F5',
      bgColor: 'rgba(10, 10, 12, 0.68)',
      x: 0.5,
      y: 0.88,
      align: 'center',
    },
  },
];

export interface TransitionPreset {
  type: TransitionType;
  label: string;
  durationMs: number;
  category: 'Dissolve' | 'Wipe' | 'Slide';
}

export const TRANSITION_PRESETS: TransitionPreset[] = [
  { type: 'crossfade', label: 'Crossfade', durationMs: 500, category: 'Dissolve' },
  { type: 'dissolve', label: 'Film Dissolve', durationMs: 600, category: 'Dissolve' },
  { type: 'wipeLeft', label: 'Wipe Left', durationMs: 450, category: 'Wipe' },
  { type: 'wipeRight', label: 'Wipe Right', durationMs: 450, category: 'Wipe' },
  { type: 'slideLeft', label: 'Slide Left', durationMs: 450, category: 'Slide' },
  { type: 'slideRight', label: 'Slide Right', durationMs: 450, category: 'Slide' },
];

export type SpliceDragPayload =
  | {
      kind: 'asset';
      assetId: string;
      mediaType: 'video' | 'audio' | 'image';
      durationMs: number;
      name: string;
    }
  | {
      kind: 'text-preset';
      presetId: string;
      durationMs: number;
      label: string;
    }
  | {
      kind: 'transition';
      transitionType: TransitionType;
      durationMs: number;
      label: string;
    };

// ============================================================================
// Pointer-Based Drag-and-Drop (100% reliable in Tauri v2 WebView2 & browsers)
// ============================================================================

export interface ActivePointerDrag {
  payload: SpliceDragPayload;
  x: number;
  y: number;
}

type PointerDragMoveListener = (state: ActivePointerDrag | null) => void;
type PointerDragDropListener = (state: ActivePointerDrag) => void;

let activeDragPayload: SpliceDragPayload | null = null;
let activePointerDrag: ActivePointerDrag | null = null;
const moveListeners = new Set<PointerDragMoveListener>();
const dropListeners = new Set<PointerDragDropListener>();

export function setActiveDragPayload(payload: SpliceDragPayload | null): void {
  activeDragPayload = payload;
}

export function getActiveDragPayload(): SpliceDragPayload | null {
  return activeDragPayload;
}

export function getActivePointerDrag(): ActivePointerDrag | null {
  return activePointerDrag;
}

export function subscribePointerDrag(
  onMove: PointerDragMoveListener,
  onDrop?: PointerDragDropListener
): () => void {
  moveListeners.add(onMove);
  if (onDrop) dropListeners.add(onDrop);
  return () => {
    moveListeners.delete(onMove);
    if (onDrop) dropListeners.delete(onDrop);
  };
}

function emitMove(state: ActivePointerDrag | null) {
  activePointerDrag = state;
  activeDragPayload = state ? state.payload : null;
  for (const fn of moveListeners) fn(state);
}

/**
 * Initiates a Tauri-safe pointer drag on mouse down.
 * Activates only after moving > 4px so normal clicks & double-clicks remain untouched.
 */
export function startPointerDrag(
  payload: SpliceDragPayload,
  startEvent: { button: number; clientX: number; clientY: number }
): void {
  if (startEvent.button !== 0) return;

  const startX = startEvent.clientX;
  const startY = startEvent.clientY;
  let dragging = false;

  const onMove = (ev: MouseEvent) => {
    const dist = Math.hypot(ev.clientX - startX, ev.clientY - startY);
    if (!dragging && dist >= 5) {
      dragging = true;
      document.body.style.userSelect = 'none';
      document.body.style.cursor = 'grabbing';
    }
    if (dragging) {
      emitMove({ payload, x: ev.clientX, y: ev.clientY });
    }
  };

  const onUp = (ev: MouseEvent) => {
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('mouseup', onUp);
    window.removeEventListener('keydown', onKey);
    document.body.style.userSelect = '';
    document.body.style.cursor = '';

    if (dragging) {
      const finalState: ActivePointerDrag = { payload, x: ev.clientX, y: ev.clientY };
      for (const fn of dropListeners) fn(finalState);
      emitMove(null);
    }
  };

  const onKey = (ev: KeyboardEvent) => {
    if (ev.key === 'Escape' && dragging) {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('keydown', onKey);
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      emitMove(null);
    }
  };

  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
  window.addEventListener('keydown', onKey);
}
