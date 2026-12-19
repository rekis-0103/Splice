import React, { useEffect, useState } from 'react';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  AudioWaveform,
  Diamond,
  RotateCcw,
  Scissors,
  Trash2,
  Unlink,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useEditorStore } from '../store/useEditorStore';
import { formatDuration, formatTimecode, getClipDurationMs } from '../utils/timecode';
import {
  type Clip,
  type EasingType,
  type KeyframeProperty,
  type Track,
  type TransitionType,
  defaultColorAdjust,
  defaultTransform,
} from '../types/splice';

type InspectorTab = 'basic' | 'text' | 'audio' | 'color' | 'transitions';

export const Inspector: React.FC = () => {
  const project = useEditorStore((s) => s.project);
  const selectedClipId = useEditorStore((s) => s.selectedClipId);
  const detectedSilences = useEditorStore((s) => s.detectedSilences);
  const isDetectingSilence = useEditorStore((s) => s.isDetectingSilence);

  const setClipSpeed = useEditorStore((s) => s.setClipSpeed);
  const updateTextOverlay = useEditorStore((s) => s.updateTextOverlay);
  const updateClipAudio = useEditorStore((s) => s.updateClipAudio);
  const updateClipTransform = useEditorStore((s) => s.updateClipTransform);
  const updateClipColor = useEditorStore((s) => s.updateClipColor);
  const addTransition = useEditorStore((s) => s.addTransition);
  const removeTransition = useEditorStore((s) => s.removeTransition);
  const setKeyframe = useEditorStore((s) => s.setKeyframe);
  const deleteKeyframe = useEditorStore((s) => s.deleteKeyframe);
  const setPlayheadMs = useEditorStore((s) => s.setPlayheadMs);
  const detachAudio = useEditorStore((s) => s.detachAudio);
  const detectSilenceForClip = useEditorStore((s) => s.detectSilenceForClip);
  const autoCutSilencesForClip = useEditorStore((s) => s.autoCutSilencesForClip);

  let selectedTrack: Track | null = null;
  let selectedClip: Clip | null = null;
  for (const t of project.tracks) {
    const found = t.clips.find((c) => c.id === selectedClipId);
    if (found) {
      selectedTrack = t;
      selectedClip = found;
      break;
    }
  }

  const selectedAsset = selectedClip?.assetId
    ? project.assets.find((a) => a.id === selectedClip?.assetId)
    : undefined;
  const isTextClip = Boolean(selectedClip?.text);
  const isAudioOnly = Boolean(
    selectedClip && !isTextClip && (selectedAsset?.mediaType === 'audio' || selectedTrack?.trackType === 'audio')
  );
  const isVideoClip = Boolean(selectedClip && !isTextClip && !isAudioOnly);

  const availableTabs: Array<{ id: InspectorTab; label: string }> = isTextClip
    ? [
        { id: 'text', label: 'Text' },
        { id: 'basic', label: 'Basic' },
        { id: 'transitions', label: 'Trans.' },
      ]
    : isAudioOnly
      ? [
          { id: 'audio', label: 'Audio' },
          { id: 'basic', label: 'Speed' },
        ]
      : [
          { id: 'basic', label: 'Video' },
          { id: 'color', label: 'Color' },
          { id: 'audio', label: 'Audio' },
          { id: 'transitions', label: 'Trans.' },
        ];

  const [activeTab, setActiveTab] = useState<InspectorTab>('basic');

  // Auto-switch to the primary tab whenever selecting a different clip type
  const prevClipTypeRef = React.useRef<string | null>(null);
  useEffect(() => {
    const nextType = !selectedTrack
      ? null
      : isTextClip
        ? 'text'
        : isAudioOnly
          ? 'audio'
          : 'video';
    if (nextType && nextType !== prevClipTypeRef.current) {
      if (nextType === 'text') setActiveTab('text');
      else if (nextType === 'audio') setActiveTab('audio');
      else setActiveTab('basic');
    }
    prevClipTypeRef.current = nextType;
  }, [selectedClipId, isTextClip, isAudioOnly, selectedTrack]);

  if (!selectedClip || !selectedTrack) {
    const totalClips = project.tracks.reduce((acc, t) => acc + t.clips.length, 0);
    return (
      <aside aria-label="Inspector" className="flex-1 bg-[#19191D] flex flex-col min-h-0">
        <div className="h-8 shrink-0 px-3 bg-[#131316] border-b border-[#25252C] flex items-center justify-between">
          <h2 className="text-[11px] font-semibold text-[#ECECF1]">Details</h2>
          <span className="text-[10px] font-mono text-[#6F6F7A]">Project</span>
        </div>

        <div className="p-3 space-y-4 overflow-y-auto flex-1">
          <div className="rounded-[4px] bg-[#131316] border border-[#25252C] p-2.5">
            <div className="text-[10px] font-semibold uppercase tracking-[0.06em] text-[#8B8B96] mb-2">
              Sequence Settings
            </div>
            <dl className="divide-y divide-[#25252C] text-[11px]">
              <div className="py-1.5 flex items-center justify-between">
                <dt className="text-[#9C9CA7]">Resolution</dt>
                <dd className="font-mono text-[#ECECF1] tabular-nums">
                  {project.settings.width}×{project.settings.height}
                </dd>
              </div>
              <div className="py-1.5 flex items-center justify-between">
                <dt className="text-[#9C9CA7]">Frame Rate</dt>
                <dd className="font-mono text-[#ECECF1] tabular-nums">
                  {project.settings.fps} fps
                </dd>
              </div>
              <div className="py-1.5 flex items-center justify-between">
                <dt className="text-[#9C9CA7]">Sample Rate</dt>
                <dd className="font-mono text-[#ECECF1] tabular-nums">
                  {project.settings.sampleRate} Hz
                </dd>
              </div>
              <div className="py-1.5 flex items-center justify-between">
                <dt className="text-[#9C9CA7]">Tracks / Clips</dt>
                <dd className="font-mono text-[#ECECF1] tabular-nums">
                  {project.tracks.length} / {totalClips}
                </dd>
              </div>
            </dl>
          </div>

          <div className="rounded-[4px] bg-[#131316] border border-[#25252C] p-2.5 space-y-1.5">
            <div className="text-[10px] font-semibold uppercase tracking-[0.06em] text-[#8B8B96]">
              Quick Controls
            </div>
            <div className="space-y-1 text-[11px] text-[#8B8B96]">
              <div className="flex justify-between">
                <span>Select / Move tool</span>
                <kbd className="font-mono text-[10px] text-[#ECECF1] bg-[#232329] px-1.5 rounded">V</kbd>
              </div>
              <div className="flex justify-between">
                <span>Blade / Razor tool</span>
                <kbd className="font-mono text-[10px] text-[#ECECF1] bg-[#232329] px-1.5 rounded">B</kbd>
              </div>
              <div className="flex justify-between">
                <span>Split at playhead</span>
                <kbd className="font-mono text-[10px] text-[#ECECF1] bg-[#232329] px-1.5 rounded">S</kbd>
              </div>
              <div className="flex justify-between">
                <span>Duplicate clip</span>
                <kbd className="font-mono text-[10px] text-[#ECECF1] bg-[#232329] px-1.5 rounded">Ctrl+D</kbd>
              </div>
              <div className="flex justify-between">
                <span>Timeline zoom</span>
                <kbd className="font-mono text-[10px] text-[#ECECF1] bg-[#232329] px-1.5 rounded">Ctrl+Wheel</kbd>
              </div>
            </div>
          </div>

          <p className="text-[11px] text-[#6F6F7A] text-center px-2">
            Select any clip on the timeline to edit its transform, color, text, or audio.
          </p>
        </div>
      </aside>
    );
  }

  const clip = selectedClip;
  const durationMs = getClipDurationMs(clip);
  const silences = clip.assetId ? detectedSilences[clip.assetId] ?? [] : [];
  const keyframes = clip.keyframes ?? [];
  const clipLocalMs = Math.max(0, Math.min(durationMs, project.playheadMs - clip.timelineStartMs));

  const hasKeyframeAtPlayhead = (prop: KeyframeProperty) =>
    keyframes.some((k) => k.property === prop && Math.abs(k.timeMs - clipLocalMs) <= 40);

  const toggleKeyframeAtPlayhead = (prop: KeyframeProperty, value: number) => {
    const existing = keyframes.find(
      (k) => k.property === prop && Math.abs(k.timeMs - clipLocalMs) <= 40
    );
    if (existing) {
      deleteKeyframe(clip.id, prop, existing.timeMs);
    } else {
      setKeyframe(clip.id, { timeMs: clipLocalMs, property: prop, value, easing: 'easeInOut' });
    }
  };

  const renderKfButton = (prop: KeyframeProperty, value: number, label: string) => {
    const active = hasKeyframeAtPlayhead(prop);
    return (
      <button
        type="button"
        onClick={() => toggleKeyframeAtPlayhead(prop, value)}
        title={active ? `Remove ${label} keyframe` : `Add ${label} keyframe at playhead`}
        aria-label={active ? `Remove ${label} keyframe` : `Add ${label} keyframe`}
        aria-pressed={active}
        className={`h-4 w-4 rounded-[2px] flex items-center justify-center transition-colors ${
          active ? 'text-[#3B82F6]' : 'text-[#6F6F7A] hover:text-[#ECECF1]'
        }`}
      >
        <Diamond className={`w-2.5 h-2.5 ${active ? 'fill-current' : ''}`} />
      </button>
    );
  };

  return (
    <aside aria-label="Clip Inspector" className="flex-1 bg-[#19191D] flex flex-col min-h-0">
      {/* Clip Title Header */}
      <div className="h-8 shrink-0 px-3 bg-[#131316] border-b border-[#25252C] flex items-center justify-between gap-2">
        <h2 className="text-[11px] font-semibold text-[#ECECF1] truncate" title={clip.name}>
          {clip.name}
        </h2>
        <span className="px-1.5 py-0.5 rounded-[3px] bg-[#232329] text-[#9C9CA7] font-mono text-[9px] uppercase shrink-0">
          {selectedTrack.trackType}
        </span>
      </div>

      {/* Pro NLE Context Tabs */}
      <div
        role="tablist"
        aria-label="Inspector sections"
        className="h-8 shrink-0 flex bg-[#131316] border-b border-[#25252C] px-1"
      >
        {availableTabs.map((t) => {
          const active = activeTab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setActiveTab(t.id)}
              className={`flex-1 text-[11px] font-medium border-b-2 transition-colors ${
                active
                  ? 'border-[#3B82F6] text-[#ECECF1]'
                  : 'border-transparent text-[#8B8B96] hover:text-[#ECECF1]'
              }`}
            >
              {t.label}
            </button>
          );
        })}
      </div>

      {/* Tab Panel Body */}
      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {/* TEXT TAB */}
        {activeTab === 'text' && isTextClip && clip.text && (
          <div className="space-y-3">
            <div className="space-y-1">
              <label htmlFor="inspector-text-content" className="text-[11px] text-[#9C9CA7]">
                Text Content
              </label>
              <textarea
                id="inspector-text-content"
                rows={3}
                value={clip.text.content}
                onChange={(e) =>
                  updateTextOverlay(clip.id, { ...clip.text!, content: e.target.value })
                }
                className="w-full rounded-[4px] bg-[#111114] border border-[#25252C] focus:border-[#3B82F6] p-2 text-xs text-[#ECECF1] resize-none"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label htmlFor="inspector-font" className="text-[11px] text-[#9C9CA7]">
                  Font
                </label>
                <select
                  id="inspector-font"
                  value={clip.text.fontFamily}
                  onChange={(e) =>
                    updateTextOverlay(clip.id, { ...clip.text!, fontFamily: e.target.value })
                  }
                  className="w-full h-7 rounded-[4px] bg-[#111114] border border-[#25252C] px-2 text-[11px] text-[#ECECF1]"
                >
                  <option value="Inter">Inter</option>
                  <option value="JetBrains Mono">JetBrains Mono</option>
                  <option value="Georgia">Georgia</option>
                  <option value="Arial">Arial</option>
                </select>
              </div>
              <div className="space-y-1">
                <label htmlFor="inspector-font-size" className="text-[11px] text-[#9C9CA7]">
                  Size (px)
                </label>
                <input
                  id="inspector-font-size"
                  type="number"
                  min={14}
                  max={160}
                  value={clip.text.fontSize}
                  onChange={(e) =>
                    updateTextOverlay(clip.id, {
                      ...clip.text!,
                      fontSize: Math.max(14, Math.min(160, Number(e.target.value) || 48)),
                    })
                  }
                  className="w-full h-7 rounded-[4px] bg-[#111114] border border-[#25252C] px-2 font-mono text-[11px] text-[#ECECF1] tabular-nums"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label htmlFor="inspector-text-color" className="text-[11px] text-[#9C9CA7]">
                  Color
                </label>
                <div className="flex items-center gap-1.5 bg-[#111114] border border-[#25252C] rounded-[4px] px-1.5 h-7">
                  <input
                    id="inspector-text-color"
                    type="color"
                    aria-label="Text color"
                    value={clip.text.color.startsWith('#') ? clip.text.color : '#ffffff'}
                    onChange={(e) =>
                      updateTextOverlay(clip.id, { ...clip.text!, color: e.target.value })
                    }
                    className="w-4 h-4 rounded-[2px] bg-transparent border-0"
                  />
                  <span className="font-mono text-[10px] text-[#9C9CA7] truncate">
                    {clip.text.color}
                  </span>
                </div>
              </div>

              <div className="space-y-1">
                <label htmlFor="inspector-bg-color" className="text-[11px] text-[#9C9CA7]">
                  Backdrop
                </label>
                <div className="flex items-center gap-1 bg-[#111114] border border-[#25252C] rounded-[4px] px-1.5 h-7">
                  <input
                    id="inspector-bg-color"
                    type="color"
                    aria-label="Text background color"
                    value={
                      clip.text.bgColor && clip.text.bgColor.startsWith('#')
                        ? clip.text.bgColor
                        : '#0E0E10'
                    }
                    onChange={(e) =>
                      updateTextOverlay(clip.id, { ...clip.text!, bgColor: e.target.value })
                    }
                    className="w-4 h-4 rounded-[2px] bg-transparent border-0"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      updateTextOverlay(clip.id, {
                        ...clip.text!,
                        bgColor: clip.text!.bgColor ? null : 'rgba(14, 14, 16, 0.78)',
                      })
                    }
                    className="ml-auto text-[10px] text-[#9C9CA7] hover:text-[#ECECF1]"
                  >
                    {clip.text.bgColor ? 'Clear' : 'Add'}
                  </button>
                </div>
              </div>
            </div>

            <div className="space-y-1">
              <span className="text-[11px] text-[#9C9CA7] block">Alignment</span>
              <div className="grid grid-cols-3 gap-0.5 bg-[#111114] p-0.5 rounded-[4px] border border-[#25252C]">
                {(
                  [
                    ['left', AlignLeft, 'Align left'],
                    ['center', AlignCenter, 'Align center'],
                    ['right', AlignRight, 'Align right'],
                  ] as const
                ).map(([align, Icon, label]) => (
                  <button
                    key={align}
                    type="button"
                    aria-label={label}
                    aria-pressed={clip.text!.align === align}
                    onClick={() => updateTextOverlay(clip.id, { ...clip.text!, align })}
                    className={`py-1 rounded-[3px] flex items-center justify-center transition-colors ${
                      clip.text!.align === align
                        ? 'bg-[#2C2C34] text-[#ECECF1]'
                        : 'text-[#8B8B96] hover:text-[#ECECF1]'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2 pt-1 border-t border-[#25252C]">
              <div className="space-y-1">
                <div className="flex justify-between text-[11px]">
                  <label htmlFor="inspector-pos-x" className="text-[#9C9CA7]">
                    Screen X
                  </label>
                  <span className="font-mono text-[#ECECF1] tabular-nums">
                    {Math.round(clip.text.x * 100)}%
                  </span>
                </div>
                <input
                  id="inspector-pos-x"
                  type="range"
                  min={0.05}
                  max={0.95}
                  step={0.01}
                  value={clip.text.x}
                  onChange={(e) =>
                    updateTextOverlay(clip.id, { ...clip.text!, x: parseFloat(e.target.value) })
                  }
                  className="w-full"
                />
              </div>
              <div className="space-y-1">
                <div className="flex justify-between text-[11px]">
                  <label htmlFor="inspector-pos-y" className="text-[#9C9CA7]">
                    Screen Y
                  </label>
                  <span className="font-mono text-[#ECECF1] tabular-nums">
                    {Math.round(clip.text.y * 100)}%
                  </span>
                </div>
                <input
                  id="inspector-pos-y"
                  type="range"
                  min={0.05}
                  max={0.95}
                  step={0.01}
                  value={clip.text.y}
                  onChange={(e) =>
                    updateTextOverlay(clip.id, { ...clip.text!, y: parseFloat(e.target.value) })
                  }
                  className="w-full"
                />
              </div>
            </div>
            <p className="text-[10px] text-[#6F6F7A]">
              Tip: You can also drag text directly on the Player preview.
            </p>
          </div>
        )}

        {/* BASIC (TRANSFORM + TIMING + KEYFRAMES) TAB */}
        {activeTab === 'basic' && (
          <div className="space-y-3">
            {/* Timing & Speed */}
            <div className="rounded-[4px] bg-[#131316] border border-[#25252C] p-2.5 space-y-2.5">
              <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-[0.06em] text-[#8B8B96]">
                <span>Timing &amp; Speed</span>
                <span className="font-mono text-[#ECECF1] tabular-nums">
                  {formatDuration(durationMs)}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-1.5 text-[10px]">
                <div className="bg-[#0B0B0D] border border-[#25252C] rounded-[3px] px-2 py-1">
                  <span className="text-[#6F6F7A] block">Start</span>
                  <span className="font-mono text-[#ECECF1] tabular-nums">
                    {formatTimecode(clip.timelineStartMs)}
                  </span>
                </div>
                <div className="bg-[#0B0B0D] border border-[#25252C] rounded-[3px] px-2 py-1">
                  <span className="text-[#6F6F7A] block">Speed</span>
                  <span className="font-mono text-[#ECECF1] tabular-nums">
                    {clip.speed.toFixed(2)}x
                  </span>
                </div>
              </div>

              <input
                id="inspector-speed"
                type="range"
                aria-label="Clip playback speed"
                min={0.25}
                max={4}
                step={0.05}
                value={clip.speed}
                onChange={(e) => setClipSpeed(clip.id, parseFloat(e.target.value))}
                className="w-full"
              />
              <div className="grid grid-cols-4 gap-0.5 bg-[#0B0B0D] p-0.5 rounded-[3px] border border-[#25252C]">
                {[0.5, 1, 1.5, 2].map((spd) => {
                  const active = Math.abs(clip.speed - spd) < 0.01;
                  return (
                    <button
                      key={spd}
                      type="button"
                      onClick={() => setClipSpeed(clip.id, spd)}
                      className={`py-0.5 rounded-[2px] text-[10px] font-mono transition-colors ${
                        active
                          ? 'bg-[#2C2C34] text-[#ECECF1]'
                          : 'text-[#8B8B96] hover:text-[#ECECF1]'
                      }`}
                    >
                      {spd}x
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Transform (Visual Clips) */}
            {(isVideoClip || isTextClip) && (
              <div className="rounded-[4px] bg-[#131316] border border-[#25252C] p-2.5 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-semibold uppercase tracking-[0.06em] text-[#8B8B96]">
                    Transform
                  </span>
                  <button
                    type="button"
                    onClick={() => updateClipTransform(clip.id, defaultTransform())}
                    title="Reset Transform"
                    aria-label="Reset Transform"
                    className="h-5 px-1.5 rounded-[3px] hover:bg-[#232329] text-[10px] text-[#8B8B96] hover:text-[#ECECF1] flex items-center gap-1"
                  >
                    <RotateCcw className="w-2.5 h-2.5" />
                    <span>Reset</span>
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11px]">
                      <label htmlFor="inspector-tx" className="text-[#9C9CA7]">
                        Pos X
                      </label>
                      {renderKfButton('x', clip.transform.x, 'Position X')}
                    </div>
                    <input
                      id="inspector-tx"
                      type="number"
                      value={Math.round(clip.transform.x)}
                      onChange={(e) =>
                        updateClipTransform(clip.id, {
                          ...clip.transform,
                          x: Number(e.target.value) || 0,
                        })
                      }
                      className="w-full h-7 rounded-[4px] bg-[#0B0B0D] border border-[#25252C] px-2 font-mono text-[11px] text-[#ECECF1] tabular-nums"
                    />
                  </div>

                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11px]">
                      <label htmlFor="inspector-ty" className="text-[#9C9CA7]">
                        Pos Y
                      </label>
                      {renderKfButton('y', clip.transform.y, 'Position Y')}
                    </div>
                    <input
                      id="inspector-ty"
                      type="number"
                      value={Math.round(clip.transform.y)}
                      onChange={(e) =>
                        updateClipTransform(clip.id, {
                          ...clip.transform,
                          y: Number(e.target.value) || 0,
                        })
                      }
                      className="w-full h-7 rounded-[4px] bg-[#0B0B0D] border border-[#25252C] px-2 font-mono text-[11px] text-[#ECECF1] tabular-nums"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11px]">
                      <label htmlFor="inspector-sx" className="text-[#9C9CA7]">
                        Scale X
                      </label>
                      <div className="flex items-center gap-1">
                        <span className="font-mono text-[10px] text-[#ECECF1] tabular-nums">
                          {Math.round(clip.transform.scaleX * 100)}%
                        </span>
                        {renderKfButton('scaleX', clip.transform.scaleX, 'Scale X')}
                      </div>
                    </div>
                    <input
                      id="inspector-sx"
                      type="range"
                      min={0.1}
                      max={3}
                      step={0.05}
                      value={clip.transform.scaleX}
                      onChange={(e) =>
                        updateClipTransform(clip.id, {
                          ...clip.transform,
                          scaleX: parseFloat(e.target.value),
                        })
                      }
                      className="w-full"
                    />
                  </div>

                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11px]">
                      <label htmlFor="inspector-sy" className="text-[#9C9CA7]">
                        Scale Y
                      </label>
                      <div className="flex items-center gap-1">
                        <span className="font-mono text-[10px] text-[#ECECF1] tabular-nums">
                          {Math.round(clip.transform.scaleY * 100)}%
                        </span>
                        {renderKfButton('scaleY', clip.transform.scaleY, 'Scale Y')}
                      </div>
                    </div>
                    <input
                      id="inspector-sy"
                      type="range"
                      min={0.1}
                      max={3}
                      step={0.05}
                      value={clip.transform.scaleY}
                      onChange={(e) =>
                        updateClipTransform(clip.id, {
                          ...clip.transform,
                          scaleY: parseFloat(e.target.value),
                        })
                      }
                      className="w-full"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11px]">
                      <label htmlFor="inspector-rot" className="text-[#9C9CA7]">
                        Rotation
                      </label>
                      <div className="flex items-center gap-1">
                        <span className="font-mono text-[10px] text-[#ECECF1] tabular-nums">
                          {Math.round(clip.transform.rotation)}°
                        </span>
                        {renderKfButton('rotation', clip.transform.rotation, 'Rotation')}
                      </div>
                    </div>
                    <input
                      id="inspector-rot"
                      type="range"
                      min={-180}
                      max={180}
                      step={1}
                      value={clip.transform.rotation}
                      onChange={(e) =>
                        updateClipTransform(clip.id, {
                          ...clip.transform,
                          rotation: parseFloat(e.target.value),
                        })
                      }
                      className="w-full"
                    />
                  </div>

                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11px]">
                      <label htmlFor="inspector-opacity" className="text-[#9C9CA7]">
                        Opacity
                      </label>
                      <div className="flex items-center gap-1">
                        <span className="font-mono text-[10px] text-[#ECECF1] tabular-nums">
                          {Math.round(clip.transform.opacity * 100)}%
                        </span>
                        {renderKfButton('opacity', clip.transform.opacity, 'Opacity')}
                      </div>
                    </div>
                    <input
                      id="inspector-opacity"
                      type="range"
                      min={0}
                      max={1}
                      step={0.02}
                      value={clip.transform.opacity}
                      onChange={(e) =>
                        updateClipTransform(clip.id, {
                          ...clip.transform,
                          opacity: parseFloat(e.target.value),
                        })
                      }
                      className="w-full"
                    />
                  </div>
                </div>
              </div>
            )}

            {/* Keyframes list */}
            {keyframes.length > 0 && (
              <div className="rounded-[4px] bg-[#131316] border border-[#25252C] p-2.5 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-semibold uppercase tracking-[0.06em] text-[#8B8B96]">
                    Keyframes ({keyframes.length})
                  </span>
                </div>
                <div className="divide-y divide-[#25252C] max-h-40 overflow-y-auto">
                  {keyframes.map((kf, idx) => (
                    <div
                      key={`${kf.property}-${kf.timeMs}-${idx}`}
                      className="py-1.5 flex items-center gap-1.5 text-[10px]"
                    >
                      <button
                        type="button"
                        onClick={() => setPlayheadMs(clip.timelineStartMs + kf.timeMs, true)}
                        className="font-mono text-[#3B82F6] hover:underline tabular-nums shrink-0"
                        title="Seek to keyframe"
                      >
                        {formatDuration(kf.timeMs)}
                      </button>
                      <span className="text-[#ECECF1] font-mono truncate">{kf.property}</span>
                      <span className="text-[#8B8B96] font-mono tabular-nums ml-auto">
                        {Number(kf.value.toFixed(2))}
                      </span>
                      <select
                        aria-label={`Easing for ${kf.property}`}
                        value={kf.easing}
                        onChange={(e) =>
                          setKeyframe(clip.id, {
                            ...kf,
                            easing: e.target.value as EasingType,
                          })
                        }
                        className="h-5 rounded-[2px] bg-[#0B0B0D] border border-[#25252C] px-1 text-[9px] text-[#9C9CA7]"
                      >
                        <option value="linear">Lin</option>
                        <option value="easeIn">In</option>
                        <option value="easeOut">Out</option>
                        <option value="easeInOut">InOut</option>
                      </select>
                      <button
                        type="button"
                        onClick={() => deleteKeyframe(clip.id, kf.property, kf.timeMs)}
                        aria-label={`Delete ${kf.property} keyframe`}
                        className="h-5 w-5 rounded-[2px] hover:bg-[#232329] text-[#8B8B96] hover:text-[#E5484D] flex items-center justify-center shrink-0"
                      >
                        <Trash2 className="w-2.5 h-2.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* COLOR TAB */}
        {activeTab === 'color' && isVideoClip && (
          <div className="rounded-[4px] bg-[#131316] border border-[#25252C] p-2.5 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-semibold uppercase tracking-[0.06em] text-[#8B8B96]">
                Color Grading
              </span>
              <button
                type="button"
                onClick={() => updateClipColor(clip.id, defaultColorAdjust())}
                title="Reset Color"
                aria-label="Reset Color"
                className="h-5 px-1.5 rounded-[3px] hover:bg-[#232329] text-[10px] text-[#8B8B96] hover:text-[#ECECF1] flex items-center gap-1"
              >
                <RotateCcw className="w-2.5 h-2.5" />
                <span>Reset</span>
              </button>
            </div>

            {(
              [
                ['brightness', 'Brightness', clip.color.brightness],
                ['contrast', 'Contrast', clip.color.contrast],
                ['saturation', 'Saturation', clip.color.saturation],
              ] as const
            ).map(([prop, label, val]) => (
              <div key={prop} className="space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <label htmlFor={`inspector-${prop}`} className="text-[#9C9CA7]">
                    {label}
                  </label>
                  <div className="flex items-center gap-1">
                    <span className="font-mono text-[10px] text-[#ECECF1] tabular-nums">
                      {Math.round(val * 100)}%
                    </span>
                    {renderKfButton(prop, val, label)}
                  </div>
                </div>
                <input
                  id={`inspector-${prop}`}
                  type="range"
                  min={0}
                  max={2}
                  step={0.05}
                  value={val}
                  onChange={(e) =>
                    updateClipColor(clip.id, {
                      ...clip.color,
                      [prop]: parseFloat(e.target.value),
                    })
                  }
                  className="w-full"
                />
              </div>
            ))}
          </div>
        )}

        {/* AUDIO TAB */}
        {activeTab === 'audio' && (isVideoClip || isAudioOnly) && (
          <div className="space-y-3">
            <div className="rounded-[4px] bg-[#131316] border border-[#25252C] p-2.5 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-semibold uppercase tracking-[0.06em] text-[#8B8B96]">
                  Levels &amp; Fades
                </span>
                <button
                  type="button"
                  onClick={() =>
                    updateClipAudio(clip.id, { ...clip.audio, muted: !clip.audio.muted })
                  }
                  aria-pressed={clip.audio.muted}
                  className={`h-6 px-2 rounded-[3px] text-[10px] border flex items-center gap-1 transition-colors ${
                    clip.audio.muted
                      ? 'bg-[#E5484D]/15 border-[#E5484D]/50 text-[#F08083]'
                      : 'bg-[#232329] border-[#35353F] text-[#9C9CA7] hover:text-[#ECECF1]'
                  }`}
                >
                  {clip.audio.muted ? (
                    <VolumeX className="w-3 h-3" />
                  ) : (
                    <Volume2 className="w-3 h-3" />
                  )}
                  <span>{clip.audio.muted ? 'Muted' : 'Active'}</span>
                </button>
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-[11px]">
                  <label htmlFor="inspector-volume" className="text-[#9C9CA7]">
                    Volume
                  </label>
                  <span className="font-mono text-[#ECECF1] tabular-nums">
                    {Math.round(clip.audio.volume * 100)}%
                  </span>
                </div>
                <input
                  id="inspector-volume"
                  type="range"
                  min={0}
                  max={2}
                  step={0.05}
                  value={clip.audio.volume}
                  onChange={(e) =>
                    updateClipAudio(clip.id, { ...clip.audio, volume: parseFloat(e.target.value) })
                  }
                  className="w-full"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <label htmlFor="inspector-fade-in" className="text-[11px] text-[#9C9CA7]">
                    Fade In (ms)
                  </label>
                  <input
                    id="inspector-fade-in"
                    type="number"
                    min={0}
                    max={10000}
                    step={100}
                    value={clip.audio.fadeInMs}
                    onChange={(e) =>
                      updateClipAudio(clip.id, {
                        ...clip.audio,
                        fadeInMs: Math.max(0, Number(e.target.value) || 0),
                      })
                    }
                    className="w-full h-7 rounded-[4px] bg-[#0B0B0D] border border-[#25252C] px-2 font-mono text-[11px] text-[#ECECF1] tabular-nums"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="inspector-fade-out" className="text-[11px] text-[#9C9CA7]">
                    Fade Out (ms)
                  </label>
                  <input
                    id="inspector-fade-out"
                    type="number"
                    min={0}
                    max={10000}
                    step={100}
                    value={clip.audio.fadeOutMs}
                    onChange={(e) =>
                      updateClipAudio(clip.id, {
                        ...clip.audio,
                        fadeOutMs: Math.max(0, Number(e.target.value) || 0),
                      })
                    }
                    className="w-full h-7 rounded-[4px] bg-[#0B0B0D] border border-[#25252C] px-2 font-mono text-[11px] text-[#ECECF1] tabular-nums"
                  />
                </div>
              </div>
            </div>

            {/* Audio Utilities */}
            <div className="rounded-[4px] bg-[#131316] border border-[#25252C] p-2.5 space-y-2">
              <span className="text-[10px] font-semibold uppercase tracking-[0.06em] text-[#8B8B96] block">
                Audio Tools
              </span>

              {isVideoClip && (
                <button
                  type="button"
                  onClick={() => detachAudio(clip.id)}
                  className="w-full h-7 px-2.5 rounded-[4px] bg-[#232329] hover:bg-[#2C2C34] border border-[#35353F] text-[11px] text-[#ECECF1] flex items-center justify-center gap-1.5 transition-colors"
                >
                  <Unlink className="w-3.5 h-3.5 text-[#9C9CA7]" />
                  <span>Detach Audio</span>
                </button>
              )}

              <button
                type="button"
                disabled={isDetectingSilence || !clip.assetId}
                onClick={() => detectSilenceForClip(clip)}
                className="w-full h-7 px-2.5 rounded-[4px] bg-[#232329] hover:bg-[#2C2C34] disabled:opacity-40 border border-[#35353F] text-[11px] text-[#ECECF1] font-medium flex items-center justify-center gap-1.5 transition-colors"
              >
                <AudioWaveform className="w-3.5 h-3.5 text-[#9C9CA7]" />
                <span>{isDetectingSilence ? 'Analyzing Audio...' : 'Detect Silence'}</span>
              </button>

              {silences.length > 0 && (
                <div className="p-2 rounded-[3px] bg-[#0B0B0D] border border-[#25252C] space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-medium text-[#EAB656] tabular-nums">
                      {silences.length} Silent Region{silences.length === 1 ? '' : 's'}
                    </span>
                    <button
                      type="button"
                      onClick={() => autoCutSilencesForClip(clip)}
                      className="h-6 px-2 rounded-[3px] bg-[#D99B26]/15 hover:bg-[#D99B26]/25 border border-[#D99B26]/40 text-[10px] font-medium text-[#EAB656] flex items-center gap-1 transition-colors"
                    >
                      <Scissors className="w-3 h-3" />
                      <span>Auto-Cut</span>
                    </button>
                  </div>
                  <div className="max-h-28 overflow-y-auto divide-y divide-[#25252C]/60">
                    {silences.map((seg, i) => (
                      <div
                        key={i}
                        className="py-1 flex justify-between font-mono text-[10px] text-[#9C9CA7] tabular-nums"
                      >
                        <span>
                          {formatDuration(seg.startMs)} → {formatDuration(seg.endMs)}
                        </span>
                        <span className="text-[#EAB656]">{(seg.durationMs / 1000).toFixed(2)}s</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* TRANSITIONS TAB */}
        {activeTab === 'transitions' && (isVideoClip || isTextClip) && (
          <div className="space-y-3">
            {(['in', 'out'] as const).map((pos) => {
              const tr = pos === 'in' ? clip.transitionIn : clip.transitionOut;
              const label = pos === 'in' ? 'Transition In' : 'Transition Out';
              return (
                <div
                  key={pos}
                  className="rounded-[4px] bg-[#131316] border border-[#25252C] p-2.5 space-y-2"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-medium text-[#ECECF1]">{label}</span>
                    {tr && (
                      <button
                        type="button"
                        onClick={() => removeTransition(clip.id, pos)}
                        className="text-[10px] text-[#E5484D] hover:underline"
                      >
                        Remove
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-2 gap-1.5">
                    <select
                      aria-label={`${label} type`}
                      value={tr?.transitionType ?? ''}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (!val) {
                          removeTransition(clip.id, pos);
                        } else {
                          addTransition(
                            clip.id,
                            pos,
                            val as TransitionType,
                            tr?.durationMs ?? 500
                          );
                        }
                      }}
                      className="h-7 rounded-[4px] bg-[#0B0B0D] border border-[#25252C] px-1.5 text-[11px] text-[#ECECF1]"
                    >
                      <option value="">None</option>
                      <option value="crossfade">Crossfade</option>
                      <option value="dissolve">Dissolve</option>
                      <option value="wipeLeft">Wipe Left</option>
                      <option value="wipeRight">Wipe Right</option>
                      <option value="slideLeft">Slide Left</option>
                      <option value="slideRight">Slide Right</option>
                    </select>

                    <input
                      type="number"
                      aria-label={`${label} duration ms`}
                      disabled={!tr}
                      min={100}
                      max={5000}
                      step={50}
                      value={tr?.durationMs ?? 500}
                      onChange={(e) => {
                        if (!tr) return;
                        addTransition(
                          clip.id,
                          pos,
                          tr.transitionType,
                          Math.max(100, Number(e.target.value) || 500)
                        );
                      }}
                      className="h-7 rounded-[4px] bg-[#0B0B0D] border border-[#25252C] disabled:opacity-40 px-2 font-mono text-[11px] text-[#ECECF1] tabular-nums"
                    />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </aside>
  );
};
