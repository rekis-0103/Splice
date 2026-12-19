import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Blend,
  Download,
  FileAudio,
  FileImage,
  FileVideo,
  Film,
  FolderPlus,
  GripVertical,
  LayoutGrid,
  List,
  Music,
  Plus,
  Search,
  Type,
  Upload,
} from 'lucide-react';
import { useEditorStore } from '../store/useEditorStore';
import { formatDuration, formatTimecode } from '../utils/timecode';
import { isTauriRuntime, resolveMediaSrc } from '../api/bridge';
import {
  TEXT_PRESETS,
  TRANSITION_PRESETS,
  startPointerDrag,
  type SpliceDragPayload,
} from '../utils/dnd';
import type { MediaAsset } from '../types/splice';

const MiniWaveform: React.FC<{ peaks: number[]; height?: number }> = ({ peaks, height = 18 }) => {
  if (!peaks || peaks.length === 0) return null;
  const bars = peaks.slice(0, 36);
  return (
    <div className="flex items-center gap-[1.5px] w-full" style={{ height }}>
      {bars.map((p, i) => (
        <div
          key={i}
          className="flex-1 bg-[#48B88E]/80 rounded-[0.5px]"
          style={{ height: `${Math.max(16, Math.round(p * 100))}%` }}
        />
      ))}
    </div>
  );
};

const AssetThumbnail: React.FC<{ asset: MediaAsset; compact?: boolean }> = ({ asset, compact }) => {
  const [src, setSrc] = useState<string>('');
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    if (asset.mediaType === 'audio') return;
    resolveMediaSrc(asset.proxyPath || asset.path, asset.id).then((resolved) => {
      if (!cancelled) setSrc(resolved);
    });
    return () => {
      cancelled = true;
    };
  }, [asset.id, asset.path, asset.proxyPath, asset.mediaType]);

  if (asset.mediaType === 'audio') {
    return (
      <div
        className={`w-full h-full bg-[#132924] flex flex-col items-center justify-center px-2 gap-1 ${
          compact ? 'px-1' : ''
        }`}
      >
        {!compact && asset.waveformPeaks.length > 0 ? (
          <MiniWaveform peaks={asset.waveformPeaks} height={22} />
        ) : (
          <FileAudio className="w-4 h-4 text-[#48B88E]" />
        )}
      </div>
    );
  }

  if (src && !failed) {
    if (asset.mediaType === 'image') {
      return (
        <img
          src={src}
          alt={asset.name}
          onError={() => setFailed(true)}
          className="w-full h-full object-cover block pointer-events-none"
        />
      );
    }
    return (
      <video
        src={`${src}#t=0.5`}
        muted
        playsInline
        preload="metadata"
        onError={() => setFailed(true)}
        className="w-full h-full object-cover block pointer-events-none"
      />
    );
  }

  return (
    <div className="w-full h-full bg-[#111114] flex items-center justify-center">
      {asset.mediaType === 'image' ? (
        <FileImage className="w-4 h-4 text-[#D99B26]" />
      ) : (
        <FileVideo className="w-4 h-4 text-[#6CA6DE]" />
      )}
    </div>
  );
};

export const MediaLibrary: React.FC = () => {
  const project = useEditorStore((s) => s.project);
  const activeLeftTab = useEditorStore((s) => s.activeLeftTab);
  const setActiveLeftTab = useEditorStore((s) => s.setActiveLeftTab);
  const importMediaViaDialog = useEditorStore((s) => s.importMediaViaDialog);
  const importMediaFromBrowserFiles = useEditorStore((s) => s.importMediaFromBrowserFiles);
  const addAssetToTimeline = useEditorStore((s) => s.addAssetToTimeline);
  const addTextClip = useEditorStore((s) => s.addTextClip);
  const addTransition = useEditorStore((s) => s.addTransition);
  const importSrtContent = useEditorStore((s) => s.importSrtContent);
  const exportSrt = useEditorStore((s) => s.exportSrt);
  const selectClip = useEditorStore((s) => s.selectClip);
  const selectedClipId = useEditorStore((s) => s.selectedClipId);
  const showToast = useEditorStore((s) => s.showToast);

  const [mediaFilter, setMediaFilter] = useState<'all' | 'video' | 'image'>('all');
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [searchQuery, setSearchQuery] = useState('');
  const [isDraggingOsFiles, setIsDraggingOsFiles] = useState(false);

  const mediaInputRef = useRef<HTMLInputElement>(null);
  const srtInputRef = useRef<HTMLInputElement>(null);

  const handleImportMedia = () => {
    if (isTauriRuntime()) {
      importMediaViaDialog();
    } else {
      mediaInputRef.current?.click();
    }
  };

  const visualAssets = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return project.assets.filter((a) => {
      if (a.mediaType === 'audio') return false;
      if (mediaFilter !== 'all' && a.mediaType !== mediaFilter) return false;
      if (q && !a.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [project.assets, mediaFilter, searchQuery]);

  const audioAssets = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return project.assets.filter((a) => {
      if (a.mediaType !== 'audio') return false;
      if (q && !a.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [project.assets, searchQuery]);

  const textClips = useMemo(
    () =>
      project.tracks
        .flatMap((t) =>
          t.clips
            .filter((c) => Boolean(c.text))
            .map((c) => ({ trackId: t.id, clip: c }))
        )
        .sort((a, b) => a.clip.timelineStartMs - b.clip.timelineStartMs),
    [project.tracks]
  );

  const beginPointerDrag = (e: React.MouseEvent, payload: SpliceDragPayload) => {
    startPointerDrag(payload, e);
  };

  const handleOsDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setIsDraggingOsFiles(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      await importMediaFromBrowserFiles(e.dataTransfer.files);
    }
  };

  const navItems: Array<{
    id: 'media' | 'audio' | 'text' | 'transitions';
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    { id: 'media', label: 'Media', icon: Film },
    { id: 'audio', label: 'Audio', icon: Music },
    { id: 'text', label: 'Text', icon: Type },
    { id: 'transitions', label: 'Transitions', icon: Blend },
  ];

  return (
    <aside
      aria-label="Resource Library"
      className="relative flex-1 bg-[#19191D] flex flex-col min-h-0 select-none"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setIsDraggingOsFiles(true);
        }
      }}
      onDragLeave={() => setIsDraggingOsFiles(false)}
      onDrop={handleOsDrop}
    >
      {/* CapCut-Style Top Category Bar */}
      <div
        role="tablist"
        aria-label="Library categories"
        className="h-11 shrink-0 grid grid-cols-4 bg-[#131316] border-b border-[#25252C]"
      >
        {navItems.map(({ id, label, icon: Icon }) => {
          const active = activeLeftTab === id;
          return (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setActiveLeftTab(id)}
              className={`flex flex-col items-center justify-center gap-0.5 border-b-2 transition-colors ${
                active
                  ? 'border-[#3B82F6] text-[#ECECF1] bg-[#19191D]'
                  : 'border-transparent text-[#8B8B96] hover:text-[#ECECF1] hover:bg-[#19191D]/50'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span className="text-[10px] font-medium leading-none">{label}</span>
            </button>
          );
        })}
      </div>

      {/* Hidden shared file input */}
      <input
        ref={mediaInputRef}
        type="file"
        multiple
        accept="video/*,audio/*,image/*"
        className="hidden"
        onChange={(e) => {
          if (e.target.files) importMediaFromBrowserFiles(e.target.files);
          e.target.value = '';
        }}
      />

      {/* MEDIA TAB */}
      {activeLeftTab === 'media' && (
        <div className="flex-1 flex flex-col min-h-0 relative">
          {/* Toolbar */}
          <div className="p-2 border-b border-[#25252C] space-y-2 bg-[#16161A]">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleImportMedia}
                className="flex-1 h-7 px-2.5 rounded-[4px] bg-[#232329] hover:bg-[#2C2C34] border border-[#35353F] text-[#ECECF1] text-[11px] font-medium flex items-center justify-center gap-1.5 transition-colors"
              >
                <FolderPlus className="w-3.5 h-3.5 text-[#3B82F6]" />
                <span>Import</span>
              </button>

              <div className="flex items-center bg-[#111114] border border-[#25252C] rounded-[4px] p-0.5">
                <button
                  type="button"
                  onClick={() => setViewMode('grid')}
                  title="Grid view"
                  aria-label="Grid view"
                  aria-pressed={viewMode === 'grid'}
                  className={`h-6 w-6 rounded-[3px] flex items-center justify-center ${
                    viewMode === 'grid'
                      ? 'bg-[#2C2C34] text-[#ECECF1]'
                      : 'text-[#767682] hover:text-[#ECECF1]'
                  }`}
                >
                  <LayoutGrid className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('list')}
                  title="List view"
                  aria-label="List view"
                  aria-pressed={viewMode === 'list'}
                  className={`h-6 w-6 rounded-[3px] flex items-center justify-center ${
                    viewMode === 'list'
                      ? 'bg-[#2C2C34] text-[#ECECF1]'
                      : 'text-[#767682] hover:text-[#ECECF1]'
                  }`}
                >
                  <List className="w-3 h-3" />
                </button>
              </div>
            </div>

            <div className="flex items-center gap-1.5">
              <div className="relative flex-1">
                <Search className="w-3 h-3 text-[#6F6F7A] absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Filter media..."
                  className="w-full h-6 pl-6 pr-2 rounded-[3px] bg-[#111114] border border-[#25252C] focus:border-[#3B82F6] text-[11px] text-[#ECECF1] placeholder:text-[#6F6F7A]"
                />
              </div>

              <div className="flex items-center bg-[#111114] border border-[#25252C] rounded-[3px] p-0.5 text-[10px]">
                {(['all', 'video', 'image'] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setMediaFilter(f)}
                    className={`px-1.5 py-0.5 rounded-[2px] capitalize ${
                      mediaFilter === f
                        ? 'bg-[#2C2C34] text-[#ECECF1]'
                        : 'text-[#767682] hover:text-[#ECECF1]'
                    }`}
                  >
                    {f}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Media Pool Content */}
          <div className="flex-1 overflow-y-auto p-2">
            {visualAssets.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center px-4 gap-2 border border-dashed border-[#2C2C34] rounded-[4px] bg-[#131316]/60">
                <FolderPlus className="w-6 h-6 text-[#6F6F7A]" />
                <div>
                  <p className="text-xs font-medium text-[#ECECF1]">Drop media or click Import</p>
                  <p className="text-[11px] text-[#6F6F7A] mt-0.5">
                    Drag clips from here onto any track on the timeline.
                  </p>
                </div>
              </div>
            ) : viewMode === 'grid' ? (
              <div className="grid grid-cols-2 gap-2">
                {visualAssets.map((asset) => (
                  <div
                    key={asset.id}
                    onMouseDown={(e) =>
                      beginPointerDrag(e, {
                        kind: 'asset',
                        assetId: asset.id,
                        mediaType: asset.mediaType,
                        durationMs: asset.durationMs,
                        name: asset.name,
                      })
                    }
                    onDoubleClick={() => addAssetToTimeline(asset)}
                    title={`${asset.name} · Drag onto timeline or double-click`}
                    className="group rounded-[4px] bg-[#131316] border border-[#25252C] hover:border-[#3B82F6]/70 overflow-hidden cursor-grab active:cursor-grabbing transition-colors"
                  >
                    <div className="relative aspect-video bg-[#0B0B0D] overflow-hidden">
                      <AssetThumbnail asset={asset} />
                      <span className="absolute bottom-1 left-1 px-1 py-0.5 rounded-[2px] bg-black/75 font-mono text-[9px] text-[#ECECF1] tabular-nums">
                        {formatDuration(asset.durationMs)}
                      </span>
                      <button
                        type="button"
                        onMouseDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          addAssetToTimeline(asset);
                        }}
                        title="Add to Timeline"
                        aria-label={`Add ${asset.name} to timeline`}
                        className="absolute bottom-1 right-1 h-5 w-5 rounded-[3px] bg-[#3B82F6] hover:bg-[#2563EB] text-white opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity shadow"
                      >
                        <Plus className="w-3 h-3" />
                      </button>
                    </div>
                    <div className="px-1.5 py-1 flex items-center justify-between gap-1">
                      <span className="text-[10px] text-[#D8D8E0] truncate font-medium">
                        {asset.name}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="divide-y divide-[#25252C]/70">
                {visualAssets.map((asset) => (
                  <div
                    key={asset.id}
                    onMouseDown={(e) =>
                      beginPointerDrag(e, {
                        kind: 'asset',
                        assetId: asset.id,
                        mediaType: asset.mediaType,
                        durationMs: asset.durationMs,
                        name: asset.name,
                      })
                    }
                    onDoubleClick={() => addAssetToTimeline(asset)}
                    className="py-1.5 px-1.5 hover:bg-[#232329] rounded-[3px] flex items-center gap-2 cursor-grab active:cursor-grabbing group"
                  >
                    <div className="w-12 h-7 rounded-[2px] overflow-hidden bg-[#0B0B0D] border border-[#25252C] shrink-0">
                      <AssetThumbnail asset={asset} compact />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-[11px] text-[#ECECF1] truncate">{asset.name}</p>
                      <p className="text-[10px] font-mono text-[#767682] tabular-nums">
                        {formatDuration(asset.durationMs)}
                        {asset.width && asset.height ? ` · ${asset.width}×${asset.height}` : ''}
                      </p>
                    </div>
                    <button
                      type="button"
                      onMouseDown={(e) => e.stopPropagation()}
                      onClick={() => addAssetToTimeline(asset)}
                      aria-label={`Add ${asset.name} to timeline`}
                      className="h-6 w-6 rounded-[3px] bg-[#232329] group-hover:bg-[#3B82F6] text-[#9C9CA7] group-hover:text-white flex items-center justify-center shrink-0 transition-colors"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* AUDIO TAB */}
      {activeLeftTab === 'audio' && (
        <div className="flex-1 flex flex-col min-h-0">
          <div className="p-2 border-b border-[#25252C] flex items-center gap-1.5 bg-[#16161A]">
            <button
              type="button"
              onClick={handleImportMedia}
              className="flex-1 h-7 px-2.5 rounded-[4px] bg-[#232329] hover:bg-[#2C2C34] border border-[#35353F] text-[#ECECF1] text-[11px] font-medium flex items-center justify-center gap-1.5 transition-colors"
            >
              <Music className="w-3.5 h-3.5 text-[#48B88E]" />
              <span>Import Audio</span>
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
            {audioAssets.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center px-4 gap-2 border border-dashed border-[#2C2C34] rounded-[4px] bg-[#131316]/60">
                <Music className="w-6 h-6 text-[#6F6F7A]" />
                <div>
                  <p className="text-xs font-medium text-[#ECECF1]">No audio tracks yet</p>
                  <p className="text-[11px] text-[#6F6F7A] mt-0.5">
                    Import MP3/WAV files, then drag them onto any Audio track on the timeline.
                  </p>
                </div>
              </div>
            ) : (
              audioAssets.map((asset) => (
                <div
                  key={asset.id}
                  onMouseDown={(e) =>
                    beginPointerDrag(e, {
                      kind: 'asset',
                      assetId: asset.id,
                      mediaType: 'audio',
                      durationMs: asset.durationMs,
                      name: asset.name,
                    })
                  }
                  onDoubleClick={() => addAssetToTimeline(asset)}
                  title="Drag onto any layer on the timeline"
                  className="p-2 rounded-[4px] bg-[#131316] border border-[#25252C] hover:border-[#48B88E]/70 cursor-grab active:cursor-grabbing group transition-colors space-y-1.5"
                >
                  <div className="flex items-center gap-2">
                    <div className="w-7 h-7 rounded-[3px] bg-[#16362E] border border-[#24594B] flex items-center justify-center shrink-0">
                      <FileAudio className="w-3.5 h-3.5 text-[#48B88E]" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-[11px] font-medium text-[#ECECF1] truncate">
                        {asset.name}
                      </p>
                      <p className="text-[10px] font-mono text-[#767682] tabular-nums">
                        {formatDuration(asset.durationMs)}
                      </p>
                    </div>
                    <button
                      type="button"
                      onMouseDown={(e) => e.stopPropagation()}
                      onClick={() => addAssetToTimeline(asset)}
                      aria-label={`Add ${asset.name} to timeline`}
                      title="Insert on Audio Track"
                      className="h-6 w-6 rounded-[3px] bg-[#232329] hover:bg-[#48B88E] text-[#9C9CA7] hover:text-[#0B0B0D] flex items-center justify-center transition-colors shrink-0"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  {asset.waveformPeaks.length > 0 && (
                    <MiniWaveform peaks={asset.waveformPeaks} height={16} />
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* TEXT TAB */}
      {activeLeftTab === 'text' && (
        <div className="flex-1 flex flex-col min-h-0">
          <div className="p-2 border-b border-[#25252C] bg-[#16161A] space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-semibold uppercase tracking-[0.06em] text-[#8B8B96]">
                Drag Text onto Timeline
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => srtInputRef.current?.click()}
                  title="Import .srt subtitles"
                  className="h-6 px-1.5 rounded-[3px] bg-[#232329] hover:bg-[#2C2C34] border border-[#35353F] text-[10px] text-[#ECECF1] flex items-center gap-1"
                >
                  <Upload className="w-2.5 h-2.5" />
                  <span>SRT</span>
                </button>
                <input
                  ref={srtInputRef}
                  type="file"
                  accept=".srt,text/plain"
                  className="hidden"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    if (file) {
                      const txt = await file.text();
                      await importSrtContent(txt);
                    }
                    e.target.value = '';
                  }}
                />
                <button
                  type="button"
                  onClick={exportSrt}
                  title="Export .srt subtitles"
                  className="h-6 px-1.5 rounded-[3px] bg-[#232329] hover:bg-[#2C2C34] border border-[#35353F] text-[10px] text-[#9C9CA7] hover:text-[#ECECF1] flex items-center gap-1"
                >
                  <Download className="w-2.5 h-2.5" />
                </button>
              </div>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-2 space-y-3">
            {/* Draggable Text Preset Cards */}
            <div className="grid grid-cols-2 gap-1.5">
              {TEXT_PRESETS.map((preset) => (
                <div
                  key={preset.id}
                  onMouseDown={(e) =>
                    beginPointerDrag(e, {
                      kind: 'text-preset',
                      presetId: preset.id,
                      durationMs: preset.durationMs,
                      label: preset.label,
                    })
                  }
                  onDoubleClick={() =>
                    addTextClip(preset.content, {
                      durationMs: preset.durationMs,
                      style: preset.style,
                      name: preset.label,
                    })
                  }
                  title={`Drag "${preset.label}" anywhere on the timeline`}
                  className="group relative rounded-[4px] bg-[#131316] border border-[#25252C] hover:border-[#3B82F6]/70 overflow-hidden cursor-grab active:cursor-grabbing transition-colors"
                >
                  <div className="h-14 bg-[#0B0B0D] flex items-center justify-center px-2 text-center relative">
                    <span
                      className="leading-tight truncate max-w-full"
                      style={{
                        fontFamily: preset.style.fontFamily || 'Inter',
                        color: preset.style.color || '#FFFFFF',
                        fontSize: preset.id === 'cinematic-title' ? 12 : 11,
                        fontWeight: preset.id === 'bold-caption' ? 800 : 600,
                        letterSpacing: preset.id === 'cinematic-title' ? '0.12em' : undefined,
                        backgroundColor: preset.style.bgColor || undefined,
                        padding: preset.style.bgColor ? '2px 5px' : undefined,
                        borderRadius: preset.style.bgColor ? 2 : undefined,
                      }}
                    >
                      {preset.content}
                    </span>
                    <button
                      type="button"
                      onMouseDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        addTextClip(preset.content, {
                          durationMs: preset.durationMs,
                          style: preset.style,
                          name: preset.label,
                        });
                      }}
                      title="Add at Playhead"
                      aria-label={`Add ${preset.label} at playhead`}
                      className="absolute bottom-1 right-1 h-5 w-5 rounded-[3px] bg-[#3B82F6] hover:bg-[#2563EB] text-white opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity"
                    >
                      <Plus className="w-3 h-3" />
                    </button>
                  </div>
                  <div className="px-1.5 py-1 flex items-center justify-between">
                    <span className="text-[10px] text-[#D8D8E0] truncate">{preset.label}</span>
                    <GripVertical className="w-2.5 h-2.5 text-[#585864] shrink-0" />
                  </div>
                </div>
              ))}
            </div>

            {/* Active Timeline Text & Subtitles List */}
            {textClips.length > 0 && (
              <div className="space-y-1 pt-1 border-t border-[#25252C]">
                <div className="text-[10px] font-semibold uppercase tracking-[0.06em] text-[#8B8B96] px-0.5">
                  On Timeline ({textClips.length})
                </div>
                <div className="space-y-1">
                  {textClips.map(({ trackId, clip }) => {
                    const isSelected = selectedClipId === clip.id;
                    return (
                      <button
                        key={clip.id}
                        type="button"
                        onClick={() => selectClip(clip.id, trackId)}
                        className={`w-full text-left px-2 py-1.5 rounded-[3px] border transition-colors ${
                          isSelected
                            ? 'bg-[#232329] border-[#3B82F6] text-[#ECECF1]'
                            : 'bg-[#131316] border-[#25252C] hover:border-[#35353F] text-[#D8D8E0]'
                        }`}
                      >
                        <div className="text-[9px] font-mono text-[#767682] tabular-nums">
                          {formatTimecode(clip.timelineStartMs)}
                        </div>
                        <p className="text-[11px] mt-0.5 truncate">
                          {clip.text?.content || clip.name}
                        </p>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TRANSITIONS TAB */}
      {activeLeftTab === 'transitions' && (
        <div className="flex-1 flex flex-col min-h-0">
          <div className="p-2 border-b border-[#25252C] bg-[#16161A]">
            <p className="text-[10px] text-[#8B8B96]">
              Drag a transition onto the start or end edge of any clip on the timeline.
            </p>
          </div>

          <div className="flex-1 overflow-y-auto p-2">
            <div className="grid grid-cols-2 gap-1.5">
              {TRANSITION_PRESETS.map((tr) => (
                <div
                  key={tr.type}
                  onMouseDown={(e) =>
                    beginPointerDrag(e, {
                      kind: 'transition',
                      transitionType: tr.type,
                      durationMs: tr.durationMs,
                      label: tr.label,
                    })
                  }
                  onClick={() => {
                    if (!selectedClipId) {
                      showToast('Select a clip or drag transition onto a clip edge');
                      return;
                    }
                    addTransition(selectedClipId, 'in', tr.type, tr.durationMs);
                    showToast(`Applied ${tr.label} (In)`);
                  }}
                  title={`Drag ${tr.label} onto a clip edge, or click to apply to selected clip`}
                  className="group rounded-[4px] bg-[#131316] border border-[#25252C] hover:border-[#3B82F6]/70 overflow-hidden cursor-grab active:cursor-grabbing transition-colors"
                >
                  <div className="h-12 bg-[#0B0B0D] flex items-center justify-center relative overflow-hidden">
                    <div className="w-12 h-7 rounded-[2px] border border-[#35353F] flex overflow-hidden">
                      <div className="w-1/2 bg-[#253B56]" />
                      <div className="w-1/2 bg-[#1A202C] opacity-70" />
                    </div>
                    <Blend className="w-3.5 h-3.5 text-[#ECECF1] absolute" />
                  </div>
                  <div className="px-1.5 py-1 flex items-center justify-between gap-1">
                    <span className="text-[10px] text-[#D8D8E0] truncate">{tr.label}</span>
                    <span className="text-[9px] font-mono text-[#6F6F7A]">
                      {(tr.durationMs / 1000).toFixed(1)}s
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {isDraggingOsFiles && (
        <div className="absolute inset-2 rounded-[4px] bg-[#3B82F6]/15 border-2 border-dashed border-[#3B82F6] flex items-center justify-center pointer-events-none z-30">
          <span className="px-3 py-1.5 rounded bg-[#131316] text-xs font-medium text-[#ECECF1] shadow-lg">
            Drop media or audio files to import
          </span>
        </div>
      )}
    </aside>
  );
};
