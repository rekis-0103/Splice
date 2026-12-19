import type {
  Clip,
  ColorAdjust,
  EasingType,
  Keyframe,
  KeyframeProperty,
  Project,
  Track,
  Transform,
  TransitionType,
} from '../types/splice';
import { formatTimecode, getClipDurationMs, getClipEndMs } from './timecode';

export interface ActiveClipItem {
  track: Track;
  clip: Clip;
  clipLocalMs: number;
  sourceTimeMs: number;
}

export type MediaElementMap = Map<string, HTMLVideoElement | HTMLImageElement | HTMLAudioElement>;

export interface TransitionVisualState {
  alphaMultiplier: number;
  offsetXFraction: number;
  clipRect: { x: number; y: number; w: number; h: number } | null;
}

/**
 * Apply easing curve to normalized progress t in [0, 1].
 */
export function applyEasing(t: number, easing: EasingType): number {
  const clamped = Math.max(0, Math.min(1, t));
  switch (easing) {
    case 'easeIn':
      return clamped * clamped;
    case 'easeOut':
      return 1 - (1 - clamped) * (1 - clamped);
    case 'easeInOut':
      return clamped < 0.5
        ? 2 * clamped * clamped
        : 1 - Math.pow(-2 * clamped + 2, 2) / 2;
    case 'linear':
    default:
      return clamped;
  }
}

/**
 * Evaluate a single keyframed property at clip-local time `clipLocalMs`.
 */
export function evaluateKeyframe(
  keyframes: Keyframe[] | undefined,
  property: KeyframeProperty,
  clipLocalMs: number,
  fallback: number
): number {
  if (!keyframes || keyframes.length === 0) return fallback;
  const matching = keyframes
    .filter((kf) => kf.property === property)
    .sort((a, b) => a.timeMs - b.timeMs);

  if (matching.length === 0) return fallback;
  if (clipLocalMs <= matching[0].timeMs) return matching[0].value;
  const last = matching[matching.length - 1];
  if (clipLocalMs >= last.timeMs) return last.value;

  for (let i = 0; i < matching.length - 1; i++) {
    const a = matching[i];
    const b = matching[i + 1];
    if (clipLocalMs >= a.timeMs && clipLocalMs <= b.timeMs) {
      const span = b.timeMs - a.timeMs;
      if (span <= 0) return b.value;
      const rawT = (clipLocalMs - a.timeMs) / span;
      const easedT = applyEasing(rawT, b.easing || a.easing || 'linear');
      return a.value + (b.value - a.value) * easedT;
    }
  }
  return fallback;
}

export function evaluateClipTransform(clip: Clip, clipLocalMs: number): Transform {
  const kfs = clip.keyframes;
  return {
    x: evaluateKeyframe(kfs, 'x', clipLocalMs, clip.transform.x),
    y: evaluateKeyframe(kfs, 'y', clipLocalMs, clip.transform.y),
    scaleX: evaluateKeyframe(kfs, 'scaleX', clipLocalMs, clip.transform.scaleX),
    scaleY: evaluateKeyframe(kfs, 'scaleY', clipLocalMs, clip.transform.scaleY),
    rotation: evaluateKeyframe(kfs, 'rotation', clipLocalMs, clip.transform.rotation),
    opacity: evaluateKeyframe(kfs, 'opacity', clipLocalMs, clip.transform.opacity),
  };
}

export function evaluateClipColor(clip: Clip, clipLocalMs: number): ColorAdjust {
  const kfs = clip.keyframes;
  return {
    brightness: evaluateKeyframe(kfs, 'brightness', clipLocalMs, clip.color.brightness),
    contrast: evaluateKeyframe(kfs, 'contrast', clipLocalMs, clip.color.contrast),
    saturation: evaluateKeyframe(kfs, 'saturation', clipLocalMs, clip.color.saturation),
  };
}

export function evaluateClipVolume(clip: Clip, clipLocalMs: number): number {
  return evaluateKeyframe(clip.keyframes, 'volume', clipLocalMs, clip.audio.volume);
}

/**
 * Evaluate visual transition state (alpha, wipe clip rect, slide offset)
 * for a clip's `transitionIn` and `transitionOut` at `clipLocalMs`.
 */
export function evaluateTransitionState(
  clip: Clip,
  clipLocalMs: number,
  canvasW: number,
  canvasH: number
): TransitionVisualState {
  const durationMs = getClipDurationMs(clip);
  let alphaMultiplier = 1;
  let offsetXFraction = 0;
  let clipRect: { x: number; y: number; w: number; h: number } | null = null;

  const applyOne = (type: TransitionType, progress: number, isOut: boolean) => {
    const p = Math.max(0, Math.min(1, progress));
    const vis = isOut ? 1 - p : p; // 0 -> hidden, 1 -> fully visible
    switch (type) {
      case 'crossfade':
      case 'dissolve':
        alphaMultiplier *= vis;
        break;
      case 'wipeLeft': {
        const w = Math.max(0, canvasW * vis);
        clipRect = isOut
          ? { x: canvasW - w, y: 0, w, h: canvasH }
          : { x: 0, y: 0, w, h: canvasH };
        break;
      }
      case 'wipeRight': {
        const w = Math.max(0, canvasW * vis);
        clipRect = isOut
          ? { x: 0, y: 0, w, h: canvasH }
          : { x: canvasW - w, y: 0, w, h: canvasH };
        break;
      }
      case 'slideLeft':
        offsetXFraction += isOut ? -p : 1 - p;
        break;
      case 'slideRight':
        offsetXFraction += isOut ? p : -(1 - p);
        break;
    }
  };

  if (clip.transitionIn && clip.transitionIn.durationMs > 0 && clipLocalMs < clip.transitionIn.durationMs) {
    applyOne(clip.transitionIn.transitionType, clipLocalMs / clip.transitionIn.durationMs, false);
  }
  if (
    clip.transitionOut &&
    clip.transitionOut.durationMs > 0 &&
    durationMs - clipLocalMs < clip.transitionOut.durationMs
  ) {
    const elapsedOut = clip.transitionOut.durationMs - (durationMs - clipLocalMs);
    applyOne(clip.transitionOut.transitionType, elapsedOut / clip.transitionOut.durationMs, true);
  }

  return { alphaMultiplier, offsetXFraction, clipRect };
}

/**
 * Returns all visible/active clips at `timeMs` across non-muted tracks,
 * ordered bottom-to-top (visual video/image clips first, then text overlays on top).
 * Works regardless of which track a clip is placed on (universal multi-layer timeline).
 */
export function getActiveClipsAtTime(project: Project, timeMs: number): ActiveClipItem[] {
  const videoClips: ActiveClipItem[] = [];
  const textClips: ActiveClipItem[] = [];
  const assetTypeById = new Map(project.assets.map((a) => [a.id, a.mediaType]));

  for (const track of project.tracks) {
    if (track.muted) continue;
    for (const clip of track.clips) {
      const start = clip.timelineStartMs;
      const end = getClipEndMs(clip);
      if (timeMs >= start && timeMs < end) {
        const clipLocalMs = timeMs - start;
        const speed = clip.speed > 0 ? clip.speed : 1;
        const sourceTimeMs = clip.sourceInMs + clipLocalMs * speed;
        const item: ActiveClipItem = { track, clip, clipLocalMs, sourceTimeMs };
        const mediaType = clip.assetId ? assetTypeById.get(clip.assetId) : undefined;
        if (clip.text) {
          textClips.push(item);
        } else if (mediaType === 'audio') {
          // Pure audio clips are handled by getActiveAudibleClipsAtTime
          continue;
        } else if (mediaType === 'video' || mediaType === 'image' || track.trackType === 'video') {
          videoClips.push(item);
        }
      }
    }
  }

  return [...videoClips, ...textClips];
}

/**
 * Returns all audible clips (video clips with audio and standalone audio clips)
 * active at `timeMs` across all non-muted tracks, regardless of track type.
 */
export function getActiveAudibleClipsAtTime(project: Project, timeMs: number): ActiveClipItem[] {
  const audible: ActiveClipItem[] = [];
  const assetById = new Map(project.assets.map((a) => [a.id, a]));
  for (const track of project.tracks) {
    if (track.muted) continue;
    for (const clip of track.clips) {
      if (!clip.assetId || clip.text) continue;
      const asset = assetById.get(clip.assetId);
      if (asset && asset.mediaType === 'image') continue;
      const start = clip.timelineStartMs;
      const end = getClipEndMs(clip);
      if (timeMs >= start && timeMs < end) {
        const clipLocalMs = timeMs - start;
        const speed = clip.speed > 0 ? clip.speed : 1;
        const sourceTimeMs = clip.sourceInMs + clipLocalMs * speed;
        audible.push({ track, clip, clipLocalMs, sourceTimeMs });
      }
    }
  }
  return audible;
}

/**
 * Compute effective audio gain (0..2) at `timeMs` for a clip,
 * factoring in track mute, clip mute, keyframed volume, fade-in, and fade-out.
 */
export function computeClipGainAtTime(clip: Clip, trackMuted: boolean, timeMs: number): number {
  if (trackMuted || clip.audio.muted) return 0;
  const localMs = timeMs - clip.timelineStartMs;
  const durationMs = getClipDurationMs(clip);
  if (localMs < 0 || localMs > durationMs) return 0;

  const baseVol = Math.max(0, Math.min(2, evaluateClipVolume(clip, localMs)));

  let envelope = 1;
  if (clip.audio.fadeInMs > 0 && localMs < clip.audio.fadeInMs) {
    envelope = Math.min(envelope, localMs / clip.audio.fadeInMs);
  }
  if (clip.audio.fadeOutMs > 0 && durationMs - localMs < clip.audio.fadeOutMs) {
    envelope = Math.min(envelope, Math.max(0, durationMs - localMs) / clip.audio.fadeOutMs);
  }
  return baseVol * envelope;
}

/**
 * Render a single composited frame of the project at `timeMs` onto a 2D canvas context.
 */
export function renderFrameToCanvas(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  project: Project,
  timeMs: number,
  mediaElements?: MediaElementMap
): void {
  // Deep matte canvas background
  ctx.save();
  ctx.fillStyle = '#08080A';
  ctx.fillRect(0, 0, width, height);

  const activeItems = getActiveClipsAtTime(project, timeMs);
  const scaleFactor = width / (project.settings.width || 1920);

  if (activeItems.length === 0) {
    // Subtle neutral dark grid + timecode
    ctx.strokeStyle = 'rgba(39, 39, 44, 0.45)';
    ctx.lineWidth = 1;
    const step = Math.max(24, Math.round(width / 16));
    for (let x = step; x < width; x += step) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }
    for (let y = step; y < height; y += step) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }
    ctx.fillStyle = 'rgba(158, 158, 168, 0.4)';
    ctx.font = `500 ${Math.max(12, Math.round(20 * scaleFactor))}px "JetBrains Mono", monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(formatTimecode(timeMs), width / 2, height / 2);
    ctx.restore();
    return;
  }

  // Draw video/image clips first (any non-text clip from activeItems)
  for (const { clip, clipLocalMs } of activeItems) {
    if (clip.text) continue;

    const evaluatedTransform = evaluateClipTransform(clip, clipLocalMs);
    const evaluatedColor = evaluateClipColor(clip, clipLocalMs);
    const transition = evaluateTransitionState(clip, clipLocalMs, width, height);

    ctx.save();
    if (transition.clipRect) {
      ctx.beginPath();
      ctx.rect(
        transition.clipRect.x,
        transition.clipRect.y,
        transition.clipRect.w,
        transition.clipRect.h
      );
      ctx.clip();
    }

    ctx.globalAlpha = Math.max(
      0,
      Math.min(1, evaluatedTransform.opacity * transition.alphaMultiplier)
    );

    const slideOffsetPx = transition.offsetXFraction * width;
    const effectiveTransform: Transform = {
      ...evaluatedTransform,
      x: evaluatedTransform.x * scaleFactor + slideOffsetPx,
      y: evaluatedTransform.y * scaleFactor,
    };

    const el = clip.assetId ? mediaElements?.get(clip.assetId) : undefined;
    let drewMedia = false;

    if (el) {
      const isVideo = typeof HTMLVideoElement !== 'undefined' && el instanceof HTMLVideoElement;
      const isImage = typeof HTMLImageElement !== 'undefined' && el instanceof HTMLImageElement;
      if (isVideo && el.readyState >= 2 && el.videoWidth > 0) {
        drawFittedMedia(
          ctx,
          el,
          el.videoWidth,
          el.videoHeight,
          width,
          height,
          effectiveTransform,
          evaluatedColor
        );
        drewMedia = true;
      } else if (isImage && el.complete && el.naturalWidth > 0) {
        drawFittedMedia(
          ctx,
          el,
          el.naturalWidth,
          el.naturalHeight,
          width,
          height,
          effectiveTransform,
          evaluatedColor
        );
        drewMedia = true;
      }
    }

    if (!drewMedia) {
      // Neutral matte studio slate placeholder
      ctx.save();
      ctx.translate(effectiveTransform.x, effectiveTransform.y);
      ctx.fillStyle = '#151517';
      ctx.fillRect(0, 0, width, height);

      ctx.strokeStyle = '#27272C';
      ctx.lineWidth = Math.max(1, 2 * scaleFactor);
      ctx.strokeRect(
        12 * scaleFactor,
        12 * scaleFactor,
        width - 24 * scaleFactor,
        height - 24 * scaleFactor
      );

      ctx.fillStyle = '#EAEAEF';
      ctx.font = `600 ${Math.max(12, Math.round(32 * scaleFactor))}px Inter, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(clip.name, width / 2, height / 2 - 16 * scaleFactor);

      ctx.fillStyle = '#9E9EA8';
      ctx.font = `500 ${Math.max(10, Math.round(18 * scaleFactor))}px "JetBrains Mono", monospace`;
      ctx.fillText(
        `CLIP ${formatTimecode(clipLocalMs)} / ${formatTimecode(getClipDurationMs(clip))}`,
        width / 2,
        height / 2 + 22 * scaleFactor
      );
      ctx.restore();
    }
    ctx.restore();
  }

  // Draw text & subtitle overlays on top
  for (const { clip, clipLocalMs } of activeItems) {
    if (!clip.text || !clip.text.content) continue;
    const t = clip.text;
    const evaluatedTransform = evaluateClipTransform(clip, clipLocalMs);
    const transition = evaluateTransitionState(clip, clipLocalMs, width, height);

    ctx.save();
    if (transition.clipRect) {
      ctx.beginPath();
      ctx.rect(
        transition.clipRect.x,
        transition.clipRect.y,
        transition.clipRect.w,
        transition.clipRect.h
      );
      ctx.clip();
    }
    ctx.globalAlpha = Math.max(
      0,
      Math.min(1, evaluatedTransform.opacity * transition.alphaMultiplier)
    );

    const fontSize = Math.max(10, Math.round(t.fontSize * scaleFactor));
    ctx.font = `600 ${fontSize}px "${t.fontFamily}", Inter, sans-serif`;
    ctx.textAlign = (t.align as CanvasTextAlign) || 'center';
    ctx.textBaseline = 'middle';

    const lines = t.content.split('\n');
    const lineHeight = fontSize * 1.3;
    const anchorX =
      Math.max(0, Math.min(1, t.x)) * width + transition.offsetXFraction * width;
    const anchorY = Math.max(0, Math.min(1, t.y)) * height;
    const totalHeight = lines.length * lineHeight;

    let maxLineWidth = 0;
    for (const line of lines) {
      const m = ctx.measureText(line);
      if (m.width > maxLineWidth) maxLineWidth = m.width;
    }

    if (t.bgColor) {
      const padX = Math.max(8, Math.round(18 * scaleFactor));
      const padY = Math.max(4, Math.round(10 * scaleFactor));
      let boxX = anchorX - maxLineWidth / 2 - padX;
      if (t.align === 'left') boxX = anchorX - padX;
      else if (t.align === 'right') boxX = anchorX - maxLineWidth - padX;
      const boxY = anchorY - totalHeight / 2 - padY;
      const boxW = maxLineWidth + padX * 2;
      const boxH = totalHeight + padY * 2;

      ctx.fillStyle = t.bgColor;
      const radius = Math.max(3, Math.round(8 * scaleFactor));
      drawRoundedRect(ctx, boxX, boxY, boxW, boxH, radius);
      ctx.fill();
    }

    ctx.fillStyle = t.color || '#ffffff';
    lines.forEach((line, idx) => {
      const y = anchorY - totalHeight / 2 + lineHeight * (idx + 0.5);
      ctx.fillText(line, anchorX, y);
    });

    ctx.restore();
  }

  ctx.restore();
}

function drawFittedMedia(
  ctx: CanvasRenderingContext2D,
  source: HTMLVideoElement | HTMLImageElement,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
  transform: Transform,
  color: ColorAdjust
): void {
  const srcRatio = srcW / srcH;
  const dstRatio = dstW / dstH;
  let drawW = dstW;
  let drawH = dstH;
  if (srcRatio > dstRatio) {
    drawH = dstW / srcRatio;
  } else {
    drawW = dstH * srcRatio;
  }

  ctx.translate(dstW / 2 + transform.x, dstH / 2 + transform.y);
  ctx.rotate((transform.rotation * Math.PI) / 180);
  ctx.scale(transform.scaleX, transform.scaleY);

  const b = color.brightness;
  const c = color.contrast;
  const s = color.saturation;
  if (b !== 1 || c !== 1 || s !== 1) {
    ctx.filter = `brightness(${b}) contrast(${c}) saturate(${s})`;
  }
  ctx.drawImage(source, -drawW / 2, -drawH / 2, drawW, drawH);
  ctx.filter = 'none';
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

/**
 * Wait for a video element to decode at least its current frame (`loadeddata`),
 * then seek to `timeMs` (used before offscreen AI Vision capture).
 */
export async function seekMediaElementsToTime(
  project: Project,
  timeMs: number,
  mediaElements?: MediaElementMap
): Promise<void> {
  if (!mediaElements) return;
  const active = getActiveClipsAtTime(project, timeMs);
  const promises: Promise<void>[] = [];

  for (const { clip, sourceTimeMs } of active) {
    if (!clip.assetId) continue;
    const el = mediaElements.get(clip.assetId);
    if (!el || !(typeof HTMLVideoElement !== 'undefined' && el instanceof HTMLVideoElement)) {
      continue;
    }

    promises.push(
      (async () => {
        // Ensure first decoded frame is ready before seeking
        if (el.readyState < 2) {
          await new Promise<void>((resolve) => {
            const loadTimeout = window.setTimeout(() => {
              el.removeEventListener('loadeddata', onLoaded);
              resolve();
            }, 1500);
            const onLoaded = () => {
              window.clearTimeout(loadTimeout);
              el.removeEventListener('loadeddata', onLoaded);
              resolve();
            };
            el.addEventListener('loadeddata', onLoaded, { once: true });
            try {
              if (el.readyState === 0) el.load();
            } catch {
              // ignore
            }
          });
        }

        const targetSec = Math.max(0, sourceTimeMs / 1000);
        if (Math.abs(el.currentTime - targetSec) < 0.02) return;

        await new Promise<void>((resolve) => {
          const timeout = window.setTimeout(() => {
            el.removeEventListener('seeked', onSeeked);
            resolve();
          }, 1200);
          const onSeeked = () => {
            window.clearTimeout(timeout);
            el.removeEventListener('seeked', onSeeked);
            resolve();
          };
          el.addEventListener('seeked', onSeeked, { once: true });
          try {
            el.currentTime = targetSec;
          } catch {
            window.clearTimeout(timeout);
            resolve();
          }
        });
      })()
    );
  }

  if (promises.length > 0) {
    await Promise.all(promises);
  }
}

/**
 * Capture a single composited frame as base64 PNG (without data URL prefix).
 */
export async function captureFrameAsBase64(
  project: Project,
  timestampMs: number,
  maxWidth = 960,
  mediaElements?: MediaElementMap
): Promise<{ imageBase64: string; width: number; height: number }> {
  const aspect = (project.settings.width || 1920) / (project.settings.height || 1080);
  const width = Math.max(160, Math.min(project.settings.width || 1920, maxWidth));
  const height = Math.max(90, Math.round(width / aspect));

  await seekMediaElementsToTime(project, timestampMs, mediaElements);

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not initialize offscreen 2D canvas context');
  }

  renderFrameToCanvas(ctx, width, height, project, timestampMs, mediaElements);
  const dataUrl = canvas.toDataURL('image/png');
  const imageBase64 = dataUrl.replace(/^data:image\/png;base64,/, '');
  return { imageBase64, width, height };
}

/**
 * Capture a labeled storyboard grid of `count` frames between `startMs` and `endMs`
 * as a single stitched base64 PNG.
 */
export async function captureStoryboardAsBase64(
  project: Project,
  startMs: number,
  endMs: number,
  count = 6,
  tileWidth = 320,
  mediaElements?: MediaElementMap
): Promise<{ imageBase64: string; width: number; height: number; timestamps: number[] }> {
  const safeCount = Math.max(1, Math.min(16, count));
  const aspect = (project.settings.width || 1920) / (project.settings.height || 1080);
  const tw = Math.max(120, Math.min(640, tileWidth));
  const th = Math.max(68, Math.round(tw / aspect));

  const cols = Math.min(safeCount, 3);
  const rows = Math.ceil(safeCount / cols);
  const gap = 8;
  const totalW = cols * tw + (cols + 1) * gap;
  const totalH = rows * th + (rows + 1) * gap;

  const canvas = document.createElement('canvas');
  canvas.width = totalW;
  canvas.height = totalH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not initialize storyboard canvas context');
  }

  ctx.fillStyle = '#0E0E10';
  ctx.fillRect(0, 0, totalW, totalH);

  const tileCanvas = document.createElement('canvas');
  tileCanvas.width = tw;
  tileCanvas.height = th;
  const tileCtx = tileCanvas.getContext('2d');
  if (!tileCtx) {
    throw new Error('Could not initialize tile canvas context');
  }

  const timestamps: number[] = [];
  const span = Math.max(0, endMs - startMs);

  for (let i = 0; i < safeCount; i++) {
    const tMs =
      safeCount === 1
        ? startMs
        : Math.round(startMs + (span * i) / (safeCount - 1));
    timestamps.push(tMs);

    await seekMediaElementsToTime(project, tMs, mediaElements);
    renderFrameToCanvas(tileCtx, tw, th, project, tMs, mediaElements);

    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = gap + col * (tw + gap);
    const y = gap + row * (th + gap);

    ctx.drawImage(tileCanvas, x, y, tw, th);

    // Tile border
    ctx.strokeStyle = '#27272C';
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y + 0.5, tw - 1, th - 1);

    // Timestamp badge on top-left of each tile
    const label = `#${i + 1}  ${formatTimecode(tMs)}`;
    ctx.font = '600 11px "JetBrains Mono", monospace';
    const textW = ctx.measureText(label).width;
    ctx.fillStyle = 'rgba(14, 14, 16, 0.88)';
    drawRoundedRect(ctx, x + 6, y + 6, textW + 14, 20, 3);
    ctx.fill();
    ctx.fillStyle = '#EAEAEF';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, x + 13, y + 16);
  }

  const dataUrl = canvas.toDataURL('image/png');
  const imageBase64 = dataUrl.replace(/^data:image\/png;base64,/, '');
  return { imageBase64, width: totalW, height: totalH, timestamps };
}
