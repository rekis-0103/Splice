import React, { useRef } from 'react';
import {
  Download,
  FileAudio,
  FileImage,
  FileVideo,
  FolderPlus,
  Plus,
  Type,
  Upload,
} from 'lucide-react';
import { useEditorStore } from '../store/useEditorStore';
import { formatDuration, formatTimecode } from '../utils/timecode';
import { isTauriRuntime } from '../api/bridge';
import type { MediaAsset } from '../types/splice';

const MiniWaveform: React.FC<{ peaks: number[] }> = ({ peaks }) => {
  if (!peaks || peaks.length === 0) return null;
  const bars = peaks.slice(0, 28);
  return (
    <div className="flex items-end gap-[1px] h-2.5 mt-1 opacity-70">
      {bars.map((p, i) => (
        <div
          key={i}
          className="flex-1 bg-[#7CB3E8] rounded-t-[0.5px]"
          style={{ height: `${Math.max(15, Math.round(p * 100))}%` }}
        />
      ))}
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
  const importSrtContent = useEditorStore((s) => s.importSrtContent);
  const exportSrt = useEditorStore((s) => s.exportSrt);
  const selectClip = useEditorStore((s) => s.selectClip);
  const selectedClipId = useEditorStore((s) => s.selectedClipId);

  const mediaInputRef = useRef<HTMLInputElement>(null);
  const srtInputRef = useRef<HTMLInputElement>(null);

  const handleImportMedia = () => {
    if (isTauriRuntime()) {
      importMediaViaDialog();
    } else {
      mediaInputRef.current?.click();
    }
  };

  const textClips = project.tracks
    .filter((t) => t.trackType === 'text')
    .flatMap((t) => t.clips.map((c) => ({ trackId: t.id, clip: c })))
    .sort((a, b) => a.clip.timelineStartMs - b.clip.timelineStartMs);

  const renderAssetIcon = (asset: MediaAsset) => {
    if (asset.mediaType === 'audio') return <FileAudio className="w-3.5 h-3.5 text-[#4EB38B]" />;
    if (asset.mediaType === 'image') return <FileImage className="w-3.5 h-3.5 text-[#D99B26]" />;
    return <FileVideo className="w-3.5 h-3.5 text-[#6CA6DE]" />;
  };

  return (
    <aside
      aria-label="Media Bin"
      className="w-64 shrink-0 bg-[#1B1B1E] border-r border-[#27272C] flex flex-col min-h-0"
    >
      {/* Tab Strip */}
      <div
        role="tablist"
        aria-label="Library sections"
        className="h-8 shrink-0 flex border-b border-[#27272C] bg-[#151517]"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeLeftTab === 'media'}
          onClick={() => setActiveLeftTab('media')}
          className={`flex-1 text-[11px] font-medium flex items-center justify-center gap-1.5 border-b-2 transition-colors ${
            activeLeftTab === 'media'
              ? 'border-[#4F8FF7] text-[#EAEAEF] bg-[#1B1B1E]'
              : 'border-transparent text-[#9E9EA8] hover:text-[#EAEAEF]'
          }`}
        >
          <span>Media</span>
          <span className="text-[10px] font-mono text-[#767680] tabular-nums">
            ({project.assets.length})
          </span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeLeftTab === 'subtitles'}
          onClick={() => setActiveLeftTab('subtitles')}
          className={`flex-1 text-[11px] font-medium flex items-center justify-center gap-1.5 border-b-2 transition-colors ${
            activeLeftTab === 'subtitles'
              ? 'border-[#4F8FF7] text-[#EAEAEF] bg-[#1B1B1E]'
              : 'border-transparent text-[#9E9EA8] hover:text-[#EAEAEF]'
          }`}
        >
          <span>Text &amp; SRT</span>
        </button>
      </div>

      {activeLeftTab === 'media' ? (
        <div className="flex-1 flex flex-col min-h-0">
          {/* Toolbar Row */}
          <div className="px-2.5 py-2 border-b border-[#27272C]">
            <button
              type="button"
              onClick={handleImportMedia}
              className="w-full h-7 px-2.5 rounded-[3px] bg-[#232327] hover:bg-[#2C2C31] border border-[#36363D] text-[#EAEAEF] text-[11px] font-medium flex items-center justify-center gap-1.5 transition-colors"
            >
              <FolderPlus className="w-3.5 h-3.5 text-[#9E9EA8]" />
              <span>Import Media</span>
            </button>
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
          </div>

          {/* Dense Media Bin List */}
          <div className="flex-1 overflow-y-auto">
            {project.assets.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center px-6 gap-1.5">
                <p className="text-xs font-medium text-[#9E9EA8]">No media imported</p>
                <p className="text-[11px] text-[#767680] leading-relaxed">
                  Import video, audio, or images, or connect an AI agent via MCP.
                </p>
              </div>
            ) : (
              project.assets.map((asset) => (
                <div
                  key={asset.id}
                  onDoubleClick={() => addAssetToTimeline(asset)}
                  title="Double-click to add to timeline"
                  className="px-2.5 py-2 border-b border-[#27272C]/70 hover:bg-[#232327] transition-colors flex items-center gap-2 group"
                >
                  <div className="w-11 h-7 rounded-[2px] bg-[#0E0E10] border border-[#27272C] flex items-center justify-center shrink-0">
                    {renderAssetIcon(asset)}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p
                      className="text-[11px] font-medium text-[#EAEAEF] truncate"
                      title={asset.name}
                    >
                      {asset.name}
                    </p>
                    <div className="flex items-center gap-1.5 mt-0.5 text-[10px] font-mono text-[#8A8A94] tabular-nums">
                      <span>{formatDuration(asset.durationMs)}</span>
                      {asset.width && asset.height && (
                        <span>
                          · {asset.width}×{asset.height}
                        </span>
                      )}
                    </div>
                    {asset.waveformPeaks.length > 0 && (
                      <MiniWaveform peaks={asset.waveformPeaks} />
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => addAssetToTimeline(asset)}
                    aria-label={`Add ${asset.name} to timeline`}
                    title="Add to Timeline"
                    className="h-6 w-6 shrink-0 rounded-[3px] bg-[#232327] hover:bg-[#4F8FF7] text-[#9E9EA8] hover:text-white border border-[#36363D] hover:border-[#4F8FF7] flex items-center justify-center transition-colors"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      ) : (
        <div className="flex-1 flex flex-col min-h-0">
          {/* Text & SRT Toolbar */}
          <div className="px-2.5 py-2 border-b border-[#27272C] space-y-1.5">
            <button
              type="button"
              onClick={() => addTextClip('Studio Title')}
              className="w-full h-7 px-2.5 rounded-[3px] bg-[#232327] hover:bg-[#2C2C31] border border-[#36363D] text-[#EAEAEF] text-[11px] font-medium flex items-center justify-center gap-1.5 transition-colors"
            >
              <Type className="w-3.5 h-3.5 text-[#9E9EA8]" />
              <span>Add Text Clip</span>
            </button>

            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => srtInputRef.current?.click()}
                className="h-6 px-2 rounded-[3px] bg-[#232327] hover:bg-[#2C2C31] border border-[#27272C] text-[11px] text-[#9E9EA8] hover:text-[#EAEAEF] flex items-center justify-center gap-1 transition-colors"
              >
                <Upload className="w-3 h-3" />
                <span>Import SRT</span>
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
                className="h-6 px-2 rounded-[3px] bg-[#232327] hover:bg-[#2C2C31] border border-[#27272C] text-[11px] text-[#9E9EA8] hover:text-[#EAEAEF] flex items-center justify-center gap-1 transition-colors"
              >
                <Download className="w-3 h-3" />
                <span>Export SRT</span>
              </button>
            </div>
          </div>

          {/* Subtitle Rows */}
          <div className="flex-1 overflow-y-auto">
            {textClips.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center px-6 gap-1.5">
                <p className="text-xs font-medium text-[#9E9EA8]">No text or subtitles</p>
                <p className="text-[11px] text-[#767680] leading-relaxed">
                  Add a text clip or import an .srt file.
                </p>
              </div>
            ) : (
              textClips.map(({ trackId, clip }) => {
                const isSelected = selectedClipId === clip.id;
                return (
                  <button
                    key={clip.id}
                    type="button"
                    onClick={() => selectClip(clip.id, trackId)}
                    className={`w-full text-left px-2.5 py-1.5 border-b border-[#27272C] border-l-2 transition-colors ${
                      isSelected
                        ? 'bg-[#232327] border-l-[#4F8FF7] text-[#EAEAEF]'
                        : 'border-l-transparent hover:bg-[#232327]/60 text-[#EAEAEF]'
                    }`}
                  >
                    <div className="text-[10px] font-mono text-[#8A8A94] tabular-nums">
                      {formatTimecode(clip.timelineStartMs)}
                    </div>
                    <p className="text-[11px] mt-0.5 line-clamp-2 text-[#EAEAEF]">
                      {clip.text?.content || clip.name}
                    </p>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </aside>
  );
};
