import type { Clip, Project, Track } from '../types/splice';
import { formatTimecode, getClipDurationMs, getClipEndMs } from './timecode';

export interface ActiveClipItem {
  track: Track;
  clip: Clip;
  clipLocalMs: number;
  sourceTimeMs: number;
}

export type MediaElementMap = Map<string, HTMLVideoElement | HTMLImageElement>;

/**
 * Returns all visible/active clips at `timeMs` across non-muted tracks,
 * ordered bottom-to-top (video tracks first, then text tracks on top).
 */
export function getActiveClipsAtTime(project: Project, timeMs: number): ActiveClipItem[] {
  const videoClips: ActiveClipItem[] = [];
  const textClips: ActiveClipItem[] = [];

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
        if (track.trackType === 'video') {
          videoClips.push(item);
        } else if (track.trackType === 'text' || clip.text) {
          textClips.push(item);
        }
      }
    }
  }

  return [...videoClips, ...textClips];
}

/**
 * Compute effective audio gain (0..2) at `timeMs` for a clip,
 * factoring in track mute, clip mute, volume, fade-in, and fade-out.
 */
export function computeClipGainAtTime(clip: Clip, trackMuted: boolean, timeMs: number): number {
  if (trackMuted || clip.audio.muted) return 0;
  const baseVol = Math.max(0, Math.min(2, clip.audio.volume));
  const localMs = timeMs - clip.timelineStartMs;
  const durationMs = getClipDurationMs(clip);
  if (localMs < 0 || localMs > durationMs) return 0;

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
  // Deep studio canvas background
  ctx.save();
  ctx.fillStyle = '#05070a';
  ctx.fillRect(0, 0, width, height);

  const activeItems = getActiveClipsAtTime(project, timeMs);
  const scaleFactor = width / (project.settings.width || 1920);

  if (activeItems.length === 0) {
    // Subtle dark grid + empty indicator
    ctx.strokeStyle = 'rgba(36, 42, 53, 0.4)';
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
    ctx.fillStyle = 'rgba(148, 163, 184, 0.35)';
    ctx.font = `500 ${Math.max(12, Math.round(20 * scaleFactor))}px "JetBrains Mono", monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(formatTimecode(timeMs), width / 2, height / 2);
    ctx.restore();
    return;
  }

  // Draw video/image clips first
  for (const { track, clip, clipLocalMs } of activeItems) {
    if (track.trackType !== 'video') continue;

    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, clip.transform.opacity));

    const el = clip.assetId ? mediaElements?.get(clip.assetId) : undefined;
    let drewMedia = false;

    if (el) {
      const isVideo = typeof HTMLVideoElement !== 'undefined' && el instanceof HTMLVideoElement;
      const isImage = typeof HTMLImageElement !== 'undefined' && el instanceof HTMLImageElement;
      if (isVideo && el.readyState >= 2 && el.videoWidth > 0) {
        drawFittedMedia(ctx, el, el.videoWidth, el.videoHeight, width, height, clip);
        drewMedia = true;
      } else if (isImage && el.complete && el.naturalWidth > 0) {
        drawFittedMedia(ctx, el, el.naturalWidth, el.naturalHeight, width, height, clip);
        drewMedia = true;
      }
    }

    if (!drewMedia) {
      // High-contrast studio slate placeholder for clips without loaded HTMLMediaElement
      const grad = ctx.createLinearGradient(0, 0, width, height);
      grad.addColorStop(0, '#0f172a');
      grad.addColorStop(0.5, '#131d31');
      grad.addColorStop(1, '#0b1120');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, width, height);

      // Accent frame
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.35)';
      ctx.lineWidth = Math.max(1, 2 * scaleFactor);
      ctx.strokeRect(12 * scaleFactor, 12 * scaleFactor, width - 24 * scaleFactor, height - 24 * scaleFactor);

      // Clip title & local timecode
      ctx.fillStyle = '#e2e8f0';
      ctx.font = `600 ${Math.max(12, Math.round(32 * scaleFactor))}px Inter, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(clip.name, width / 2, height / 2 - 16 * scaleFactor);

      ctx.fillStyle = '#38bdf8';
      ctx.font = `500 ${Math.max(10, Math.round(18 * scaleFactor))}px "JetBrains Mono", monospace`;
      ctx.fillText(
        `CLIP ${formatTimecode(clipLocalMs)} / ${formatTimecode(getClipDurationMs(clip))}`,
        width / 2,
        height / 2 + 22 * scaleFactor
      );
    }
    ctx.restore();
  }

  // Draw text & subtitle overlays on top
  for (const { clip } of activeItems) {
    if (!clip.text || !clip.text.content) continue;
    const t = clip.text;
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, clip.transform.opacity));

    const fontSize = Math.max(10, Math.round(t.fontSize * scaleFactor));
    ctx.font = `600 ${fontSize}px "${t.fontFamily}", Inter, sans-serif`;
    ctx.textAlign = (t.align as CanvasTextAlign) || 'center';
    ctx.textBaseline = 'middle';

    const lines = t.content.split('\n');
    const lineHeight = fontSize * 1.3;
    const anchorX = Math.max(0, Math.min(1, t.x)) * width;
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
  clip: Clip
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

  ctx.translate(dstW / 2 + clip.transform.x, dstH / 2 + clip.transform.y);
  ctx.rotate((clip.transform.rotation * Math.PI) / 180);
  ctx.scale(clip.transform.scaleX, clip.transform.scaleY);

  const b = clip.color.brightness;
  const c = clip.color.contrast;
  const s = clip.color.saturation;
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
 * Seek all active video elements to `timeMs` (used before offscreen AI capture).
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
    const targetSec = Math.max(0, sourceTimeMs / 1000);
    if (Math.abs(el.currentTime - targetSec) < 0.02) continue;

    promises.push(
      new Promise<void>((resolve) => {
        const timeout = window.setTimeout(() => {
          el.removeEventListener('seeked', onSeeked);
          resolve();
        }, 600);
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
      })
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

  ctx.fillStyle = '#0b0d10';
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
    ctx.strokeStyle = '#242a35';
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y + 0.5, tw - 1, th - 1);

    // Timestamp badge on top-left of each tile
    const label = `#${i + 1}  ${formatTimecode(tMs)}`;
    ctx.font = '600 11px "JetBrains Mono", monospace';
    const textW = ctx.measureText(label).width;
    ctx.fillStyle = 'rgba(11, 13, 16, 0.85)';
    drawRoundedRect(ctx, x + 6, y + 6, textW + 14, 20, 4);
    ctx.fill();
    ctx.fillStyle = '#38bdf8';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, x + 13, y + 16);
  }

  const dataUrl = canvas.toDataURL('image/png');
  const imageBase64 = dataUrl.replace(/^data:image\/png;base64,/, '');
  return { imageBase64, width: totalW, height: totalH, timestamps };
}
