import React, { useEffect, useState } from 'react';
import { CheckCircle2, Download, FolderOpen, X, XCircle } from 'lucide-react';
import { useEditorStore } from '../store/useEditorStore';
import {
  type ExportCodec,
  type ExportPreset,
  type ExportSettings,
  createDefaultExportSettings,
  getExportPresetDimensions,
} from '../types/splice';
import { pickExportVideoDialog } from '../api/bridge';
import { formatTimecode } from '../utils/timecode';

export const ExportModal: React.FC = () => {
  const showExportModal = useEditorStore((s) => s.showExportModal);
  const setShowExportModal = useEditorStore((s) => s.setShowExportModal);
  const project = useEditorStore((s) => s.project);
  const exportProgress = useEditorStore((s) => s.exportProgress);
  const setExportProgress = useEditorStore((s) => s.setExportProgress);
  const startExport = useEditorStore((s) => s.startExport);
  const cancelExport = useEditorStore((s) => s.cancelExport);

  const [settings, setSettings] = useState<ExportSettings>(() =>
    createDefaultExportSettings(project.name)
  );

  useEffect(() => {
    if (showExportModal) {
      setSettings((prev) => ({
        ...prev,
        fps: project.settings.fps || prev.fps,
      }));
    }
  }, [showExportModal, project.settings.fps]);

  useEffect(() => {
    if (!showExportModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && exportProgress?.status !== 'running') {
        setShowExportModal(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showExportModal, exportProgress?.status, setShowExportModal]);

  if (!showExportModal) return null;

  const isRunning = exportProgress?.status === 'running';

  const handlePresetChange = (preset: ExportPreset) => {
    if (preset === 'custom') {
      setSettings((s) => ({ ...s, preset }));
      return;
    }
    const dims = getExportPresetDimensions(preset);
    setSettings((s) => ({ ...s, preset, width: dims.width, height: dims.height }));
  };

  const handleBrowseOutput = async () => {
    const selected = await pickExportVideoDialog(project.name || 'output');
    if (selected) {
      setSettings((s) => ({ ...s, outputPath: selected }));
    }
  };

  const handleStart = async () => {
    if (!settings.outputPath.trim()) return;
    await startExport(settings);
  };

  const handleClose = () => {
    if (isRunning) return;
    setExportProgress(null);
    setShowExportModal(false);
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
      onClick={handleClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="export-modal-title"
        className="w-full max-w-lg rounded-md bg-[#1B1B1E] border border-[#36363D] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-3.5 py-2.5 bg-[#151517] border-b border-[#27272C] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Download className="w-3.5 h-3.5 text-[#9E9EA8]" />
            <h2 id="export-modal-title" className="text-xs font-semibold text-[#EAEAEF]">
              Export Video
            </h2>
          </div>
          <button
            type="button"
            disabled={isRunning}
            onClick={handleClose}
            aria-label="Close export dialog"
            className="h-6 w-6 rounded-[3px] text-[#9E9EA8] hover:text-[#EAEAEF] hover:bg-[#232327] disabled:opacity-30 flex items-center justify-center"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-3.5 space-y-3">
          {/* Presets */}
          <div className="space-y-1">
            <span className="text-[10px] font-semibold uppercase tracking-[0.06em] text-[#8A8A94] block">
              Preset
            </span>
            <div className="grid grid-cols-4 gap-1 bg-[#0E0E10] p-0.5 rounded-[3px] border border-[#27272C]">
              {(
                [
                  ['youtube1080p', '1080p HD'],
                  ['fourK', '4K UHD'],
                  ['vertical9x16', 'Vertical 9:16'],
                  ['custom', 'Custom'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  disabled={isRunning}
                  onClick={() => handlePresetChange(key)}
                  className={`py-1 rounded-[2px] text-[11px] font-medium transition-colors ${
                    settings.preset === key
                      ? 'bg-[#2C2C31] text-[#EAEAEF]'
                      : 'text-[#8A8A94] hover:text-[#EAEAEF]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {/* Dimensions & FPS */}
          <div className="grid grid-cols-3 gap-2">
            <div className="space-y-1">
              <label htmlFor="export-width" className="text-[11px] text-[#9E9EA8]">
                Width
              </label>
              <input
                id="export-width"
                type="number"
                min={320}
                max={7680}
                step={2}
                disabled={isRunning}
                value={settings.width}
                onChange={(e) =>
                  setSettings((s) => ({
                    ...s,
                    preset: 'custom',
                    width: Math.max(320, Number(e.target.value) || 1920),
                  }))
                }
                className="w-full h-7 rounded-[3px] bg-[#0E0E10] border border-[#27272C] px-2 font-mono text-[11px] text-[#EAEAEF] tabular-nums"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="export-height" className="text-[11px] text-[#9E9EA8]">
                Height
              </label>
              <input
                id="export-height"
                type="number"
                min={240}
                max={4320}
                step={2}
                disabled={isRunning}
                value={settings.height}
                onChange={(e) =>
                  setSettings((s) => ({
                    ...s,
                    preset: 'custom',
                    height: Math.max(240, Number(e.target.value) || 1080),
                  }))
                }
                className="w-full h-7 rounded-[3px] bg-[#0E0E10] border border-[#27272C] px-2 font-mono text-[11px] text-[#EAEAEF] tabular-nums"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="export-fps" className="text-[11px] text-[#9E9EA8]">
                Frame Rate
              </label>
              <select
                id="export-fps"
                disabled={isRunning}
                value={settings.fps}
                onChange={(e) => setSettings((s) => ({ ...s, fps: Number(e.target.value) }))}
                className="w-full h-7 rounded-[3px] bg-[#0E0E10] border border-[#27272C] px-2 font-mono text-[11px] text-[#EAEAEF]"
              >
                <option value={24}>24 fps</option>
                <option value={30}>30 fps</option>
                <option value={60}>60 fps</option>
              </select>
            </div>
          </div>

          {/* Codec & Audio Bitrate */}
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <label htmlFor="export-codec" className="text-[11px] text-[#9E9EA8]">
                Video Codec
              </label>
              <select
                id="export-codec"
                disabled={isRunning}
                value={settings.codec}
                onChange={(e) =>
                  setSettings((s) => ({ ...s, codec: e.target.value as ExportCodec }))
                }
                className="w-full h-7 rounded-[3px] bg-[#0E0E10] border border-[#27272C] px-2 text-[11px] text-[#EAEAEF]"
              >
                <option value="h264">H.264 (MP4)</option>
                <option value="h265">H.265 / HEVC (MP4)</option>
              </select>
            </div>

            <div className="space-y-1">
              <label htmlFor="export-audio-bitrate" className="text-[11px] text-[#9E9EA8]">
                Audio Bitrate
              </label>
              <select
                id="export-audio-bitrate"
                disabled={isRunning}
                value={settings.audioBitrateKbps}
                onChange={(e) =>
                  setSettings((s) => ({ ...s, audioBitrateKbps: Number(e.target.value) }))
                }
                className="w-full h-7 rounded-[3px] bg-[#0E0E10] border border-[#27272C] px-2 font-mono text-[11px] text-[#EAEAEF]"
              >
                <option value={192}>192 kbps</option>
                <option value={256}>256 kbps</option>
                <option value={320}>320 kbps</option>
              </select>
            </div>
          </div>

          {/* CRF Quality Slider */}
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[11px]">
              <label htmlFor="export-crf" className="text-[#9E9EA8]">
                Quality (CRF, lower is higher quality)
              </label>
              <span className="font-mono text-[#EAEAEF] tabular-nums">CRF {settings.crf}</span>
            </div>
            <input
              id="export-crf"
              type="range"
              disabled={isRunning}
              min={14}
              max={32}
              step={1}
              value={settings.crf}
              onChange={(e) => setSettings((s) => ({ ...s, crf: Number(e.target.value) }))}
              className="w-full"
            />
          </div>

          {/* Output Path */}
          <div className="space-y-1">
            <label htmlFor="export-output-path" className="text-[11px] text-[#9E9EA8]">
              Output File
            </label>
            <div className="flex gap-1.5">
              <input
                id="export-output-path"
                type="text"
                disabled={isRunning}
                value={settings.outputPath}
                onChange={(e) => setSettings((s) => ({ ...s, outputPath: e.target.value }))}
                className="flex-1 h-7 rounded-[3px] bg-[#0E0E10] border border-[#27272C] px-2 font-mono text-[11px] text-[#EAEAEF]"
              />
              <button
                type="button"
                disabled={isRunning}
                onClick={handleBrowseOutput}
                aria-label="Choose output path"
                className="h-7 px-2.5 rounded-[3px] bg-[#232327] hover:bg-[#2C2C31] disabled:opacity-40 border border-[#36363D] text-[11px] text-[#EAEAEF] flex items-center gap-1"
              >
                <FolderOpen className="w-3.5 h-3.5 text-[#9E9EA8]" />
                <span>Browse</span>
              </button>
            </div>
          </div>

          {/* Live Progress / Status */}
          {exportProgress && (
            <div className="p-2.5 rounded-[3px] bg-[#151517] border border-[#27272C] space-y-1.5">
              <div className="flex items-center justify-between text-[11px]">
                <div className="flex items-center gap-1.5">
                  {exportProgress.status === 'done' && (
                    <CheckCircle2 className="w-3.5 h-3.5 text-[#38A169]" />
                  )}
                  {(exportProgress.status === 'error' ||
                    exportProgress.status === 'cancelled') && (
                    <XCircle className="w-3.5 h-3.5 text-[#E5484D]" />
                  )}
                  <span className="font-medium text-[#EAEAEF] capitalize">
                    {exportProgress.status === 'running'
                      ? 'Rendering with FFmpeg...'
                      : exportProgress.status === 'done'
                        ? 'Export complete'
                        : exportProgress.status === 'cancelled'
                          ? 'Export cancelled'
                          : 'Export failed'}
                  </span>
                </div>
                <span className="font-mono text-[#9E9EA8] tabular-nums">
                  {Math.round(exportProgress.percent)}%
                </span>
              </div>

              <div className="h-1.5 w-full rounded-[1px] bg-[#0E0E10] overflow-hidden">
                <div
                  className="h-full transition-all duration-150"
                  style={{
                    width: `${Math.max(0, Math.min(100, exportProgress.percent))}%`,
                    backgroundColor:
                      exportProgress.status === 'error'
                        ? '#E5484D'
                        : exportProgress.status === 'done'
                          ? '#38A169'
                          : '#4F8FF7',
                  }}
                />
              </div>

              <div className="flex items-center justify-between text-[10px] font-mono text-[#8A8A94] tabular-nums">
                <span>
                  {formatTimecode(exportProgress.currentMs)} /{' '}
                  {formatTimecode(exportProgress.totalMs)}
                </span>
                <span className="truncate max-w-[220px]" title={exportProgress.outputPath}>
                  {exportProgress.outputPath}
                </span>
              </div>

              {exportProgress.error && (
                <p className="text-[11px] text-[#F08083] break-words">{exportProgress.error}</p>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-3.5 py-2.5 bg-[#151517] border-t border-[#27272C] flex items-center justify-end gap-2">
          {isRunning ? (
            <button
              type="button"
              onClick={cancelExport}
              className="h-7 px-3 rounded-[3px] bg-[#E5484D]/15 hover:bg-[#E5484D]/25 border border-[#E5484D]/50 text-[#F08083] text-[11px] font-medium"
            >
              Cancel Export
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={handleClose}
                className="h-7 px-3 rounded-[3px] bg-[#232327] hover:bg-[#2C2C31] border border-[#36363D] text-[11px] text-[#EAEAEF]"
              >
                Close
              </button>
              <button
                type="button"
                onClick={handleStart}
                disabled={!settings.outputPath.trim()}
                className="h-7 px-3 rounded-[3px] bg-[#4F8FF7] hover:bg-[#619BF8] disabled:opacity-40 text-white text-[11px] font-medium flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Start Export</span>
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
