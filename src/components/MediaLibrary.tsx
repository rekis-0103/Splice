import React, { useRef } from 'react';
import {
  Download,
  FileAudio,
  FileImage,
  FileVideo,
  FolderPlus,
  Plus,
  Subtitles,
  Type,
  Upload,
} from 'lucide-react';
import { useEditorStore } from '../store/useEditorStore';
import { formatDuration, formatTimecode } from '../utils/timecode';
import { isTauriRuntime } from '../api/bridge';
import type { MediaAsset } from '../types/splice';

const MiniWaveform: React.FC<{ peaks: number[] }> = ({ peaks }) => {
  if (!peaks || peaks.length === 0) return null;
  const bars = peaks.slice(0, 32);
  return (
    <div className="flex items-end gap-[1.5px] h-4 mt-1.5 opacity-75">
      {bars.map((p, i) => (
        <div
          key={i}
          className="flex-1 bg-[#38bdf8]/70 rounded-t-[1px]"
          style={{ height: `${Math.max(12, Math.round(p * 100))}%` }}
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
    if (asset.mediaType === 'audio') return <FileAudio className="w-4 h-4 text-emerald-400" />;
    if (asset.mediaType === 'image') return <FileImage className="w-4 h-4 text-amber-400" />;
    return <FileVideo className="w-4 h-4 text-[#38bdf8]" />;
  };

  return (
    <aside className="w-72 shrink-0 bg-[#12151b] border-r border-[#242a35] flex flex-col min-h-0">
      {/* Tabs */}
      <div className="flex border-b border-[#242a35] bg-[#0e1116]">
        <button
          type="button"
          onClick={() => setActiveLeftTab('media')}
          className={`flex-1 py-2.5 text-xs font-medium flex items-center justify-center gap-1.5 border-b-2 transition-colors cursor-pointer ${
            activeLeftTab === 'media'
              ? 'border-[#38bdf8] text-white bg-[#12151b]'
              : 'border-transparent text-slate-400 hover:text-slate-200'
          }`}
        >
          <FileVideo className="w-3.5 h-3.5" />
          <span>Media</span>
          <span className="text-[10px] font-mono text-slate-500">({project.assets.length})</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveLeftTab('subtitles')}
          className={`flex-1 py-2.5 text-xs font-medium flex items-center justify-center gap-1.5 border-b-2 transition-colors cursor-pointer ${
            activeLeftTab === 'subtitles'
              ? 'border-[#38bdf8] text-white bg-[#12151b]'
              : 'border-transparent text-slate-400 hover:text-slate-200'
          }`}
        >
          <Subtitles className="w-3.5 h-3.5" />
          <span>Text &amp; SRT</span>
        </button>
      </div>

      {activeLeftTab === 'media' ? (
        <div className="flex-1 flex flex-col min-h-0 p-3 gap-3">
          <button
            type="button"
            onClick={handleImportMedia}
            className="w-full py-2 px-3 rounded-md bg-[#38bdf8]/15 hover:bg-[#38bdf8]/25 border border-[#38bdf8]/40 text-[#38bdf8] text-xs font-medium flex items-center justify-center gap-2 transition-colors cursor-pointer"
          >
            <FolderPlus className="w-4 h-4" />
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

          <div className="flex-1 overflow-y-auto space-y-2 pr-0.5">
            {project.assets.length === 0 ? (
              <div className="h-44 rounded-lg border border-dashed border-[#242a35] bg-[#0b0d10]/50 flex flex-col items-center justify-center text-center p-4 gap-2">
                <FileVideo className="w-7 h-7 text-slate-600" />
                <p className="text-xs text-slate-400">No media imported yet</p>
                <p className="text-[11px] text-slate-500">
                  Import video, audio, or images — or let your AI agent import via MCP.
                </p>
              </div>
            ) : (
              project.assets.map((asset) => (
                <div
                  key={asset.id}
                  className="p-2.5 rounded-lg bg-[#181c24] border border-[#242a35] hover:border-[#334155] transition-colors group"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <div className="w-8 h-8 rounded bg-[#0b0d10] border border-[#242a35] flex items-center justify-center shrink-0">
                        {renderAssetIcon(asset)}
                      </div>
                      <div className="min-w-0">
                        <p className="text-xs font-medium text-slate-100 truncate" title={asset.name}>
                          {asset.name}
                        </p>
                        <div className="flex items-center gap-1.5 mt-0.5 text-[10px] font-mono text-slate-400 tabular-nums">
                          <span className="uppercase px-1 py-0.2 rounded bg-[#0b0d10] border border-[#242a35] text-slate-300">
                            {asset.mediaType}
                          </span>
                          <span>{formatDuration(asset.durationMs)}</span>
                          {asset.width && asset.height && (
                            <span>
                              {asset.width}x{asset.height}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>

                  {asset.waveformPeaks.length > 0 && <MiniWaveform peaks={asset.waveformPeaks} />}

                  <button
                    type="button"
                    onClick={() => addAssetToTimeline(asset)}
                    className="mt-2 w-full py-1.5 rounded bg-[#0b0d10] hover:bg-[#38bdf8] text-slate-300 hover:text-[#0b0d10] border border-[#242a35] hover:border-[#38bdf8] text-[11px] font-medium flex items-center justify-center gap-1 transition-colors cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add to Timeline</span>
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      ) : (
        <div className="flex-1 flex flex-col min-h-0 p-3 gap-2.5">
          <button
            type="button"
            onClick={() => addTextClip('Studio Title')}
            className="w-full py-2 px-3 rounded-md bg-[#6366f1]/20 hover:bg-[#6366f1]/30 border border-[#6366f1]/50 text-indigo-200 text-xs font-medium flex items-center justify-center gap-2 transition-colors cursor-pointer"
          >
            <Type className="w-4 h-4" />
            <span>+ Add Text Clip</span>
          </button>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => srtInputRef.current?.click()}
              className="py-1.5 px-2 rounded bg-[#181c24] hover:bg-[#1f2530] border border-[#242a35] text-xs text-slate-300 hover:text-white flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5 text-[#38bdf8]" />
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
              className="py-1.5 px-2 rounded bg-[#181c24] hover:bg-[#1f2530] border border-[#242a35] text-xs text-slate-300 hover:text-white flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 text-emerald-400" />
              <span>Export SRT</span>
            </button>
          </div>

          <div className="flex-1 overflow-y-auto space-y-1.5 pt-1">
            {textClips.length === 0 ? (
              <div className="h-36 rounded-lg border border-dashed border-[#242a35] bg-[#0b0d10]/50 flex flex-col items-center justify-center text-center p-4 gap-1.5">
                <Subtitles className="w-6 h-6 text-slate-600" />
                <p className="text-xs text-slate-400">No text or subtitles</p>
                <p className="text-[11px] text-slate-500">Add a title or import an .srt file.</p>
              </div>
            ) : (
              textClips.map(({ trackId, clip }) => (
                <button
                  key={clip.id}
                  type="button"
                  onClick={() => selectClip(clip.id, trackId)}
                  className={`w-full text-left p-2 rounded-md border transition-colors cursor-pointer ${
                    selectedClipId === clip.id
                      ? 'bg-[#6366f1]/20 border-[#6366f1] text-white'
                      : 'bg-[#181c24] border-[#242a35] hover:border-[#334155] text-slate-200'
                  }`}
                >
                  <div className="text-[10px] font-mono text-[#38bdf8] tabular-nums">
                    {formatTimecode(clip.timelineStartMs)}
                  </div>
                  <p className="text-xs mt-0.5 line-clamp-2">{clip.text?.content || clip.name}</p>
                </button>
              ))
            )}
          </div>
        </div>
      )}
    </aside>
  );
};
