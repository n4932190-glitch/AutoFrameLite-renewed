import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  ImagePlus,
  Music,
  FileText,
  Upload,
  CheckCircle2,
  AlertCircle,
  Download,
  Trash2,
  Video,
  X,
  RefreshCw,
  AlertTriangle,
} from 'lucide-react';
import {
  ImportedImage,
  ParseResult,
  parseTimestampScript,
  formatSecondsToTimestamp,
} from './engine/parser';
import {
  ImportedAudio,
  detectAudioFormat,
  formatAudioDuration,
  formatFileSize,
  decodeAudioBlob,
  generateSampleAudio,
  validateAudioVideoSync,
} from './engine/audioHelper';
import { generateSampleImages } from './engine/sampleImages';
import {
  buildTransitionPlan,
  loadSavedTransitionDuration,
  saveTransitionDuration,
  TRANSITION_DURATION_OPTIONS,
  MIN_TRANSITION_DURATION_SEC,
  MAX_TRANSITION_DURATION_SEC,
} from './engine/transitions';
import {
  EXPORT_RESOLUTIONS,
  EXPORT_FPS_OPTIONS,
  ExportSettings,
  ExportResolutionId,
  ExportFpsOption,
  CompatibilityReport,
  ExportResult,
  RenderProgress,
  getResolutionSpec,
  loadSavedExportSettings,
  saveExportSettings,
  checkDeviceExportCompatibility,
  renderAndExportDocumentaryVideo,
} from './engine/mp4Exporter';
import { DocumentaryPreview } from './studio/DocumentaryPreview';
import { AndroidInfoDrawer } from './studio/AndroidInfoDrawer';

const SAMPLE_SCRIPT = `00:00:00 - 00:00:05 | Image 1
00:00:05 - 00:00:09 | Image 2
00:00:09 - 00:00:14 | Image 3
00:00:14 - 00:00:18 | Image 4`;

export default function DocumentaryWorkspace() {
  const imageInputRef = useRef<HTMLInputElement>(null);
  const audioInputRef = useRef<HTMLInputElement>(null);
  const scriptFileInputRef = useRef<HTMLInputElement>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  const scriptTextareaId = useId();
  const transitionSliderId = useId();

  // The 3 core documentary inputs
  const [images, setImages] = useState<ImportedImage[]>([]);
  const [audio, setAudio] = useState<ImportedAudio | null>(null);
  const [scriptText, setScriptText] = useState<string>('');

  // Persisted Transition Duration (0.1s - 1.0s, default 0.5s)
  const [transitionDurationSec, setTransitionDurationSec] = useState<number>(() =>
    loadSavedTransitionDuration()
  );

  // Persisted Export Settings (Default: 1080p @ 30 FPS)
  const [exportSettings, setExportSettings] = useState<ExportSettings>(() =>
    loadSavedExportSettings()
  );
  const [compatibilityChecking, setCompatibilityChecking] = useState<boolean>(true);
  const [compatibility, setCompatibility] = useState<CompatibilityReport | null>(null);

  // Export lifecycle state
  const [isExporting, setIsExporting] = useState(false);
  const [progress, setProgress] = useState<RenderProgress | null>(null);
  const [exportResult, setExportResult] = useState<ExportResult | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [showAndroidModal, setShowAndroidModal] = useState(false);

  const activeResolutionSpec = useMemo(
    () => getResolutionSpec(exportSettings.resolutionId),
    [exportSettings.resolutionId]
  );

  // Probe actual device encoder capabilities whenever resolution or FPS changes
  useEffect(() => {
    let active = true;
    setCompatibilityChecking(true);

    checkDeviceExportCompatibility(exportSettings)
      .then((report) => {
        if (!active) return;
        setCompatibility(report);
      })
      .catch(() => {
        if (!active) return;
        setCompatibility(null);
      })
      .finally(() => {
        if (active) setCompatibilityChecking(false);
      });

    return () => {
      active = false;
    };
  }, [exportSettings]);

  // Support ?autostart=1 for deterministic automated browser tests
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('autostart') === '1') {
      handleLoadDemoProject();
    }
  }, []);

  const handleTransitionDurationChange = (nextVal: number) => {
    const saved = saveTransitionDuration(nextVal);
    setTransitionDurationSec(saved);
    setExportResult(null);
  };

  const handleResolutionChange = (resolutionId: ExportResolutionId) => {
    if (isExporting) return;
    const saved = saveExportSettings({
      resolutionId,
      fps: exportSettings.fps,
    });
    setExportSettings(saved);
    setExportResult(null);
    setExportError(null);
  };

  const handleFpsChange = (fps: ExportFpsOption) => {
    if (isExporting) return;
    const saved = saveExportSettings({
      resolutionId: exportSettings.resolutionId,
      fps,
    });
    setExportSettings(saved);
    setExportResult(null);
    setExportError(null);
  };

  const handleApplySuggestedSettings = () => {
    if (!compatibility?.suggestedSettings || isExporting) return;
    const saved = saveExportSettings(compatibility.suggestedSettings);
    setExportSettings(saved);
    setExportResult(null);
    setExportError(null);
  };

  // STEP 1: Add Images (preserves exact selection order)
  const handleImagesSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    setImportError(null);
    const list = Array.from(files);
    const validFiles = list.filter(
      (f) => f.type.startsWith('image/') || /\.(png|jpe?g|webp|bmp|heic|heif)$/i.test(f.name)
    );

    if (validFiles.length === 0) {
      setImportError('No supported image files found. Select JPG, PNG, WebP, or HEIC images.');
      return;
    }

    const imported: ImportedImage[] = validFiles.map((file, idx) => ({
      id: `img_${Date.now()}_${idx}`,
      name: file.name,
      url: URL.createObjectURL(file),
      index: idx + 1,
    }));

    setImages(imported);
    setExportResult(null);
    setExportError(null);
  };

  // STEP 2: Add Audio (Voiceover track)
  const handleAudioSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setImportError(null);
    const url = URL.createObjectURL(file);
    const format = detectAudioFormat(file.name, file.type);

    let durationSec = 0;
    let decodedBuffer: AudioBuffer | undefined;

    try {
      const decoded = await decodeAudioBlob(file);
      durationSec = decoded.durationSec;
      decodedBuffer = decoded.audioBuffer;
    } catch {
      const temp = new Audio(url);
      await new Promise((resolve) => {
        temp.onloadedmetadata = () => {
          durationSec = Number.isFinite(temp.duration) ? temp.duration : 0;
          resolve(null);
        };
        temp.onerror = () => resolve(null);
      });
    }

    if (durationSec <= 0) {
      URL.revokeObjectURL(url);
      setImportError(
        `Could not read audio duration for "${file.name}". Choose a valid MP3, WAV, M4A, or AAC file.`
      );
      return;
    }

    setAudio({
      id: `audio_${Date.now()}`,
      name: file.name,
      blob: file,
      url,
      durationSec,
      sizeBytes: file.size,
      format,
      audioBuffer: decodedBuffer,
    });
    setExportResult(null);
    setExportError(null);
  };

  // STEP 3: Import Timestamp Script file (.txt)
  const handleScriptFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      setScriptText(text);
      setExportResult(null);
      setExportError(null);
    } catch {
      setImportError('Failed to read the selected script file.');
    }
  };

  const handleLoadDemoProject = async () => {
    setImportError(null);
    const sampleImgs = generateSampleImages();
    const sampleAudio = generateSampleAudio(18);
    try {
      const decoded = await decodeAudioBlob(sampleAudio.blob);
      sampleAudio.audioBuffer = decoded.audioBuffer;
      sampleAudio.durationSec = decoded.durationSec;
    } catch {}

    setImages(sampleImgs);
    setAudio(sampleAudio);
    setScriptText(SAMPLE_SCRIPT);
    setExportResult(null);
    setExportError(null);
  };

  const handleClearAudio = () => {
    if (audio?.url) {
      try {
        URL.revokeObjectURL(audio.url);
      } catch {}
    }
    setAudio(null);
    if (audioInputRef.current) audioInputRef.current.value = '';
    setExportResult(null);
  };

  // Strict timestamp & image validation
  const parseResult: ParseResult = useMemo(() => {
    return parseTimestampScript(scriptText, images);
  }, [scriptText, images]);

  // Voiceover / Script duration validation
  const audioSync = useMemo(() => {
    if (!audio) return null;
    return validateAudioVideoSync(audio.durationSec, parseResult.totalDurationSec);
  }, [audio, parseResult.totalDurationSec]);

  // Automatic 32-transition Shuffle Bag plan
  const transitionPlan = useMemo(() => {
    if (!parseResult.isValid) return [];
    return buildTransitionPlan(parseResult.segments, transitionDurationSec);
  }, [parseResult.isValid, parseResult.segments, transitionDurationSec]);

  const allInputsReady =
    images.length > 0 &&
    audio !== null &&
    parseResult.isValid &&
    audioSync !== null &&
    audioSync.isValid;

  const isExportBlockedByDevice = compatibility !== null && !compatibility.supported;
  const canExport =
    allInputsReady && !isExporting && !compatibilityChecking && !isExportBlockedByDevice;

  const activeAudioCodecDisplay = compatibility?.audioCodec?.label || 'AAC';

  const handleExportVideo = async () => {
    if (!canExport || !audio) return;

    setIsExporting(true);
    setExportError(null);
    setExportResult(null);

    const abortController = new AbortController();
    abortControllerRef.current = abortController;

    try {
      const result = await renderAndExportDocumentaryVideo(
        parseResult.segments,
        images,
        audio,
        transitionDurationSec,
        exportSettings,
        (p) => setProgress(p),
        abortController.signal
      );
      setExportResult(result);
    } catch (err: any) {
      setExportError(err?.message || 'Video export failed.');
    } finally {
      setIsExporting(false);
      abortControllerRef.current = null;
    }
  };

  const handleCancelExport = () => {
    abortControllerRef.current?.abort();
  };

  return (
    <div className="min-h-screen bg-[#0B0D12] text-slate-100 flex flex-col overflow-x-hidden">
      {/* Top Navigation Bar */}
      <header className="border-b border-white/10 bg-[#0B0D12]/95 backdrop-blur sticky top-0 z-30">
        <div className="max-w-[1240px] mx-auto px-3 sm:px-6 h-14 flex items-center justify-between gap-2 sm:gap-4">
          <a href="/" className="text-base sm:text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0">
            AutoFrame Lite
          </a>

          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setShowAndroidModal(true)}
              className="text-xs sm:text-sm text-slate-300 hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer px-1.5 sm:px-2 py-1.5"
            >
              Android Source
            </button>
            <button
              type="button"
              data-testid="load-sample-project-btn"
              onClick={handleLoadDemoProject}
              className="px-2.5 sm:px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-white border border-white/10 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Load Sample
            </button>
          </div>
        </div>
      </header>

      <AndroidInfoDrawer open={showAndroidModal} onClose={() => setShowAndroidModal(false)} />

      {/* Main Workspace */}
      <main className="flex-1 max-w-[1240px] w-full mx-auto px-3 sm:px-6 py-4 sm:py-5">
        <div className="mb-4">
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-white text-balance">
            Automatic Documentary Video Creator
          </h1>
          <p className="text-xs sm:text-sm text-slate-400 mt-0.5">
            Add your images, voiceover audio, and timestamp script. Choose your export resolution and frame rate, then export MP4.
          </p>
        </div>

        {importError && (
          <div
            role="alert"
            className="mb-4 bg-red-950/40 border border-red-500/40 rounded-xl px-4 py-2.5 flex items-center justify-between gap-3 text-sm text-red-200"
          >
            <div className="flex items-center gap-2.5">
              <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
              <span>{importError}</span>
            </div>
            <button
              type="button"
              onClick={() => setImportError(null)}
              aria-label="Dismiss error"
              className="p-1 text-red-300 hover:text-white cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* LEFT COLUMN: ONLY THE 3 USER INPUTS */}
          <div className="lg:col-span-6 space-y-4 min-w-0">
            {/* STEP 1 — ADD IMAGES */}
            <section
              aria-labelledby="step-images-heading"
              className="bg-[#13161F] border border-white/10 rounded-xl p-4 space-y-3"
            >
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <h2 id="step-images-heading" className="text-base font-semibold text-white">
                    1. Add Images
                  </h2>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Select multiple images in order (mapped as Image 1, Image 2, ...).
                  </p>
                </div>

                <input
                  ref={imageInputRef}
                  type="file"
                  multiple
                  accept="image/*"
                  onChange={handleImagesSelected}
                  className="hidden"
                  aria-label="Choose image files"
                />
                <button
                  type="button"
                  data-testid="add-images-btn"
                  onClick={() => imageInputRef.current?.click()}
                  className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-semibold bg-blue-600 hover:bg-blue-500 text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <ImagePlus className="w-4 h-4" />
                  <span>{images.length === 0 ? 'Add Images' : 'Replace Images'}</span>
                </button>
              </div>

              {images.length > 0 ? (
                <div className="space-y-2.5 pt-0.5">
                  <div
                    data-testid="images-count-label"
                    className="text-xs text-slate-300 font-mono tabular-nums"
                  >
                    {images.length} {images.length === 1 ? 'image' : 'images'} imported
                    <span className="mx-1.5 text-slate-600">·</span>
                    <span className="text-slate-400">Image 1 through Image {images.length}</span>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                    {images.map((img) => (
                      <div key={img.id} className="space-y-1">
                        <div className="aspect-video w-full rounded-lg overflow-hidden bg-slate-900 border border-white/10">
                          <img
                            src={img.url}
                            alt={`Image ${img.index}: ${img.name}`}
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-cover"
                          />
                        </div>
                        <div className="text-xs leading-tight">
                          <div className="font-semibold text-white font-mono tabular-nums">
                            Image {img.index}
                          </div>
                          <div className="text-slate-400 truncate" title={img.name}>
                            {img.name}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="border border-dashed border-white/10 rounded-lg py-5 px-4 text-center">
                  <p className="text-xs text-slate-400">
                    No images added yet. Click <strong className="text-slate-200">Add Images</strong> to select photos from your device.
                  </p>
                </div>
              )}
            </section>

            {/* STEP 2 — ADD AUDIO */}
            <section
              aria-labelledby="step-audio-heading"
              className="bg-[#13161F] border border-white/10 rounded-xl p-4 space-y-3"
            >
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <h2 id="step-audio-heading" className="text-base font-semibold text-white">
                    2. Add Audio
                  </h2>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Import your main voiceover track (MP3, WAV, M4A, AAC).
                  </p>
                </div>

                <input
                  ref={audioInputRef}
                  type="file"
                  accept=".mp3,.wav,.m4a,.aac,.ogg,.flac,audio/*"
                  onChange={handleAudioSelected}
                  className="hidden"
                  aria-label="Choose voiceover audio file"
                />
                <button
                  type="button"
                  data-testid="add-audio-btn"
                  onClick={() => audioInputRef.current?.click()}
                  className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-semibold bg-blue-600 hover:bg-blue-500 text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Music className="w-4 h-4" />
                  <span>{audio ? 'Replace Audio' : 'Add Audio'}</span>
                </button>
              </div>

              {audio ? (
                <div
                  data-testid="audio-info-row"
                  className="flex items-center justify-between gap-4 pt-2.5 border-t border-white/10"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-white truncate" title={audio.name}>
                      {audio.name}
                    </div>
                    <div className="text-xs text-slate-400 font-mono tabular-nums mt-0.5 flex flex-wrap items-center gap-x-2">
                      <span>{audio.format}</span>
                      <span aria-hidden="true">·</span>
                      <span>
                        Duration {formatAudioDuration(audio.durationSec)} ({audio.durationSec.toFixed(1)}s)
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{formatFileSize(audio.sizeBytes)}</span>
                    </div>
                  </div>

                  <button
                    type="button"
                    data-testid="remove-audio-btn"
                    onClick={handleClearAudio}
                    aria-label={`Remove audio '${audio.name}'`}
                    className="p-2 rounded-lg text-slate-400 hover:text-red-400 hover:bg-red-500/10 transition-colors cursor-pointer shrink-0"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ) : (
                <div className="border border-dashed border-white/10 rounded-lg py-5 px-4 text-center">
                  <p className="text-xs text-slate-400">
                    No voiceover track added yet. Click <strong className="text-slate-200">Add Audio</strong> to import your audio file.
                  </p>
                </div>
              )}
            </section>

            {/* STEP 3 — ADD TIMESTAMP SCRIPT */}
            <section
              aria-labelledby="step-script-heading"
              className="bg-[#13161F] border border-white/10 rounded-xl p-4 space-y-2.5"
            >
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <h2 id="step-script-heading" className="text-base font-semibold text-white">
                    3. Add Timestamp Script
                  </h2>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Format: <code className="text-slate-300">00:00:00 - 00:00:05 | Image 1</code>
                  </p>
                </div>

                <input
                  ref={scriptFileInputRef}
                  type="file"
                  accept=".txt,.srt,.csv,text/plain"
                  onChange={handleScriptFileSelected}
                  className="hidden"
                  aria-label="Import script text file"
                />
                <button
                  type="button"
                  data-testid="import-script-btn"
                  onClick={() => scriptFileInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-white/10 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>Import .txt</span>
                </button>
              </div>

              <label htmlFor={scriptTextareaId} className="sr-only">
                Timestamp Script
              </label>
              <textarea
                id={scriptTextareaId}
                data-testid="timestamp-script-input"
                value={scriptText}
                onChange={(e) => {
                  setScriptText(e.target.value);
                  setExportResult(null);
                }}
                rows={5}
                placeholder={`00:00:00 - 00:00:05 | Image 1\n00:00:05 - 00:00:09 | Image 2\n00:00:09 - 00:00:14 | Image 3`}
                className="w-full bg-[#0B0D12] border border-white/10 focus:border-blue-500 focus:ring-1 focus:ring-blue-500 rounded-lg p-3 text-sm font-mono text-slate-100 placeholder:text-slate-600 outline-none transition-colors"
              />
            </section>
          </div>

          {/* RIGHT COLUMN: PREVIEW, TRANSITION DURATION, EXPORT SETTINGS, SUMMARY & EXPORT */}
          <div className="lg:col-span-6 space-y-4 min-w-0">
            {/* Automatic Preview & Transition Duration */}
            <section
              aria-labelledby="preview-heading"
              className="bg-[#13161F] border border-white/10 rounded-xl p-4 space-y-3.5"
            >
              <div className="flex items-center justify-between gap-2">
                <h2 id="preview-heading" className="text-base font-semibold text-white">
                  Automatic Documentary Preview
                </h2>
                <span className="text-xs font-mono tabular-nums text-slate-400">
                  {activeResolutionSpec.label} · {exportSettings.fps} FPS
                </span>
              </div>

              <DocumentaryPreview
                isReady={allInputsReady}
                images={images}
                segments={parseResult.segments}
                transitions={transitionPlan}
                audio={audio}
                totalDurationSec={parseResult.totalDurationSec}
                disabled={isExporting}
              />

              {/* Transition Duration Control (0.1s - 1.0s) */}
              <div className="pt-3 border-t border-white/10 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor={transitionSliderId} className="text-sm font-medium text-white">
                    Transition Duration
                  </label>
                  <span
                    data-testid="transition-duration-value"
                    className="text-sm font-mono font-semibold tabular-nums text-blue-400"
                  >
                    {transitionDurationSec.toFixed(1)}s
                  </span>
                </div>

                <input
                  id={transitionSliderId}
                  data-testid="transition-duration-slider"
                  type="range"
                  min={MIN_TRANSITION_DURATION_SEC}
                  max={MAX_TRANSITION_DURATION_SEC}
                  step={0.1}
                  value={transitionDurationSec}
                  disabled={isExporting}
                  onChange={(e) => handleTransitionDurationChange(parseFloat(e.target.value))}
                  className="w-full h-1.5 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-blue-500 disabled:opacity-50"
                />

                <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] font-mono tabular-nums text-slate-400">
                  {TRANSITION_DURATION_OPTIONS.map((val) => (
                    <button
                      key={val}
                      type="button"
                      disabled={isExporting}
                      onClick={() => handleTransitionDurationChange(val)}
                      className={`px-1 py-0.5 rounded transition-colors cursor-pointer text-center ${
                        Math.abs(transitionDurationSec - val) < 0.01
                          ? 'text-blue-400 font-semibold'
                          : 'hover:text-slate-200'
                      }`}
                    >
                      {val.toFixed(1)}s
                    </button>
                  ))}
                </div>
              </div>
            </section>

            {/* EXPORT SETTINGS SECTION (Resolution + FPS + Device Compatibility Check) */}
            <section
              aria-labelledby="export-settings-heading"
              data-testid="export-settings-section"
              className="bg-[#13161F] border border-white/10 rounded-xl p-4 space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 id="export-settings-heading" className="text-base font-semibold text-white">
                  Export Settings
                </h2>
                <span
                  data-testid="compatibility-status"
                  className="text-xs font-mono tabular-nums text-slate-400"
                >
                  {compatibilityChecking
                    ? 'Checking encoder...'
                    : compatibility?.supported
                    ? compatibility.hardwareAccelerated
                      ? 'H.264 Hardware Encoder Ready'
                      : 'H.264 Encoder Ready'
                    : compatibility
                    ? 'Unsupported Configuration'
                    : 'Encoder Check Unavailable'}
                </span>
              </div>

              {/* Video Resolution Selector */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                    Video Resolution
                  </span>
                  <span className="text-xs font-mono tabular-nums text-slate-300">
                    {activeResolutionSpec.width} × {activeResolutionSpec.height}
                  </span>
                </div>
                <div
                  role="group"
                  aria-label="Video Resolution"
                  className="grid grid-cols-5 gap-1.5 sm:gap-2"
                >
                  {EXPORT_RESOLUTIONS.map((res) => {
                    const selected = exportSettings.resolutionId === res.id;
                    return (
                      <button
                        key={res.id}
                        type="button"
                        data-testid={`res-btn-${res.id}`}
                        aria-pressed={selected}
                        disabled={isExporting}
                        onClick={() => handleResolutionChange(res.id)}
                        className={`px-1.5 sm:px-2 py-2 rounded-lg border text-center transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                          selected
                            ? 'bg-blue-600 border-blue-400 text-white'
                            : 'bg-[#0B0D12] border-white/10 text-slate-300 hover:border-white/25 hover:text-white'
                        }`}
                      >
                        <div className="text-xs font-bold leading-tight">{res.label}</div>
                        <div
                          className={`text-[10px] font-mono tabular-nums mt-0.5 leading-tight ${
                            selected ? 'text-blue-100' : 'text-slate-500'
                          }`}
                        >
                          {res.width}×{res.height}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Frame Rate Selector */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                    Frame Rate
                  </span>
                  <span className="text-xs font-mono tabular-nums text-slate-300">
                    {exportSettings.fps} FPS
                  </span>
                </div>
                <div
                  role="group"
                  aria-label="Frame Rate"
                  className="grid grid-cols-4 gap-2"
                >
                  {EXPORT_FPS_OPTIONS.map((fpsVal) => {
                    const selected = exportSettings.fps === fpsVal;
                    return (
                      <button
                        key={fpsVal}
                        type="button"
                        data-testid={`fps-btn-${fpsVal}`}
                        aria-pressed={selected}
                        disabled={isExporting}
                        onClick={() => handleFpsChange(fpsVal)}
                        className={`px-3 py-2 rounded-lg border text-xs font-mono font-semibold tabular-nums transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                          selected
                            ? 'bg-blue-600 border-blue-400 text-white'
                            : 'bg-[#0B0D12] border-white/10 text-slate-300 hover:border-white/25 hover:text-white'
                        }`}
                      >
                        {fpsVal} FPS
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Unsupported Encoder Warning & Suggested Compatible Alternative */}
              {!compatibilityChecking && compatibility && !compatibility.supported && (
                <div
                  role="alert"
                  data-testid="compatibility-warning"
                  className="bg-amber-950/35 border border-amber-500/40 rounded-lg p-3 space-y-2"
                >
                  <div className="flex items-start gap-2.5 text-xs text-amber-200">
                    <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                    <p className="leading-relaxed">{compatibility.warningMessage}</p>
                  </div>
                  {compatibility.suggestedSettings && compatibility.suggestionLabel && (
                    <button
                      type="button"
                      data-testid="apply-suggested-settings-btn"
                      onClick={handleApplySuggestedSettings}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 border border-amber-400/40 transition-colors cursor-pointer"
                    >
                      Use Suggested: {compatibility.suggestionLabel}
                    </button>
                  )}
                </div>
              )}
            </section>

            {/* VALIDATION STATUS AREA */}
            <section
              aria-labelledby="validation-heading"
              data-testid="validation-status-panel"
              className={`rounded-xl border p-3.5 space-y-2 ${
                allInputsReady
                  ? 'bg-emerald-950/20 border-emerald-500/30'
                  : 'bg-[#13161F] border-white/10'
              }`}
            >
              <div className="flex items-center gap-2">
                {allInputsReady ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
                ) : (
                  <FileText className="w-4 h-4 text-slate-400 shrink-0" />
                )}
                <h2 id="validation-heading" className="text-sm font-semibold text-white">
                  {allInputsReady
                    ? 'Ready to Export Documentary Video'
                    : 'Complete All 3 Inputs to Export'}
                </h2>
              </div>

              <div className="text-xs text-slate-300 font-mono tabular-nums flex flex-wrap items-center gap-x-2 gap-y-1">
                <span>Images: {images.length}</span>
                <span aria-hidden="true">·</span>
                <span>
                  Scenes: {parseResult.matchedCount}/{parseResult.segments.length}
                </span>
                <span aria-hidden="true">·</span>
                <span>Script: {formatSecondsToTimestamp(parseResult.totalDurationSec, true)}</span>
                <span aria-hidden="true">·</span>
                <span>Audio: {audio ? formatAudioDuration(audio.durationSec) : 'Missing'}</span>
              </div>

              {(parseResult.errors.length > 0 || (audioSync && !audioSync.isValid)) && (
                <ul
                  data-testid="validation-errors"
                  className="pt-2 border-t border-white/10 space-y-1 text-xs text-red-400"
                >
                  {parseResult.errors.map((err, idx) => (
                    <li key={`p-${idx}`} className="flex items-start gap-2">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      <span>{err}</span>
                    </li>
                  ))}
                  {audioSync && !audioSync.isValid && (
                    <li className="flex items-start gap-2">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      <span>{audioSync.statusLabel}</span>
                    </li>
                  )}
                </ul>
              )}

              {allInputsReady && (
                <p className="text-xs text-emerald-300">
                  16-image Smart Camera Zoom and {transitionPlan.length} Shuffle-Bag transitions (
                  {transitionDurationSec.toFixed(1)}s each) configured automatically.
                </p>
              )}
            </section>

            {/* EXPORT SUMMARY BLOCK (Shown clearly before exporting) */}
            <section
              aria-labelledby="export-summary-heading"
              data-testid="export-summary-panel"
              className="bg-[#13161F] border border-white/10 rounded-xl p-4 space-y-2.5"
            >
              <h2 id="export-summary-heading" className="text-sm font-semibold text-white">
                Export Summary
              </h2>
              <dl className="grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-2 text-xs">
                <div>
                  <dt className="text-slate-400">Selected Resolution</dt>
                  <dd className="text-white font-mono font-semibold tabular-nums mt-0.5">
                    {activeResolutionSpec.label} ({activeResolutionSpec.width} × {activeResolutionSpec.height})
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-400">Selected FPS</dt>
                  <dd className="text-white font-mono font-semibold tabular-nums mt-0.5">
                    {exportSettings.fps} FPS
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-400">Output Format</dt>
                  <dd className="text-white font-mono font-semibold mt-0.5">MP4</dd>
                </div>
                <div>
                  <dt className="text-slate-400">Video Codec</dt>
                  <dd className="text-white font-mono font-semibold mt-0.5">H.264</dd>
                </div>
                <div>
                  <dt className="text-slate-400">Audio Codec</dt>
                  <dd className="text-white font-mono font-semibold mt-0.5">
                    {activeAudioCodecDisplay}
                  </dd>
                </div>
              </dl>
            </section>

            {/* PROMINENT PRIMARY ACTION: EXPORT VIDEO */}
            <button
              type="button"
              data-testid="export-video-btn"
              disabled={!canExport}
              onClick={handleExportVideo}
              className={`w-full py-3.5 px-6 rounded-xl font-bold text-sm tracking-wide flex items-center justify-center gap-2.5 transition-colors ${
                canExport
                  ? 'bg-blue-600 hover:bg-blue-500 text-white cursor-pointer'
                  : 'bg-slate-800 text-slate-500 border border-white/5 cursor-not-allowed'
              }`}
            >
              {isExporting ? (
                <>
                  <RefreshCw className="w-4 h-4 animate-spin" />
                  <span className="font-mono tabular-nums">
                    EXPORTING VIDEO ({progress?.percentage ?? 0}%)
                  </span>
                </>
              ) : (
                <>
                  <Video className="w-4 h-4" />
                  <span>
                    EXPORT VIDEO ({activeResolutionSpec.label} · {exportSettings.fps} FPS)
                  </span>
                </>
              )}
            </button>

            {/* Real Export Progress */}
            {isExporting && progress && (
              <div
                data-testid="export-progress-panel"
                className="bg-[#13161F] border border-blue-500/40 rounded-xl p-4 space-y-3"
              >
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-200 font-medium">{progress.stage}</span>
                  <span className="font-mono font-semibold tabular-nums text-blue-400">
                    {progress.percentage}%
                  </span>
                </div>
                <div className="w-full h-2 bg-slate-900 rounded-full overflow-hidden border border-white/5">
                  <div
                    className="h-full bg-blue-500 transition-all duration-150"
                    style={{ width: `${progress.percentage}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-xs text-slate-400 font-mono tabular-nums">
                  <span>
                    Frame {progress.currentFrame}/{progress.totalFrames} · {progress.resolutionLabel}
                  </span>
                  <button
                    type="button"
                    data-testid="cancel-export-btn"
                    onClick={handleCancelExport}
                    className="text-red-400 hover:text-red-300 font-sans font-medium cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {/* Export Error */}
            {exportError && (
              <div
                role="alert"
                data-testid="export-error-panel"
                className="bg-red-950/30 border border-red-500/40 rounded-xl p-4 flex items-start gap-3 text-xs text-red-300"
              >
                <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                <div>
                  <div className="font-semibold text-white">Export Failed</div>
                  <div className="mt-0.5">{exportError}</div>
                </div>
              </div>
            )}

            {/* Verified Export Result */}
            {exportResult && (
              <section
                data-testid="export-success-panel"
                className="bg-[#13161F] border border-emerald-500/40 rounded-xl p-4 space-y-3.5"
              >
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="text-sm font-semibold text-white">MP4 Verified & Ready</h3>
                    <p className="text-xs text-slate-400 font-mono mt-0.5 truncate">
                      Movies/AutoFrameLite/{exportResult.filename}
                    </p>
                  </div>
                  <a
                    href={exportResult.url}
                    download={exportResult.filename}
                    data-testid="download-mp4-link"
                    className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white whitespace-nowrap shrink-0 transition-colors"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Download MP4</span>
                  </a>
                </div>

                <video
                  data-testid="exported-video-player"
                  src={exportResult.url}
                  controls
                  playsInline
                  className="w-full aspect-video rounded-lg bg-black border border-white/10"
                />

                <div
                  data-testid="export-verified-specs"
                  className="text-xs text-slate-400 font-mono tabular-nums flex flex-wrap items-center gap-x-2 gap-y-1"
                >
                  <span>
                    {exportResult.width}×{exportResult.height} ({exportResult.resolutionLabel})
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>{exportResult.verifiedFps} FPS</span>
                  <span aria-hidden="true">·</span>
                  <span>{exportResult.codecLabel}</span>
                  <span aria-hidden="true">·</span>
                  <span>Duration {exportResult.verifiedDurationSec.toFixed(1)}s</span>
                  <span aria-hidden="true">·</span>
                  <span>{formatFileSize(exportResult.fileSize)}</span>
                </div>
              </section>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
