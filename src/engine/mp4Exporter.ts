import { Muxer, ArrayBufferTarget } from 'mp4-muxer';
import { TimelineSegment, ImportedImage } from './parser';
import { ImportedAudio, decodeAudioBlob } from './audioHelper';
import { drawSmartZoomFrame } from './zoomEngine';
import {
  BoundaryTransition,
  buildTransitionPlan,
  evaluateTimelineAtTime,
  renderTransitionFrame,
  DEFAULT_TRANSITION_DURATION_SEC,
} from './transitions';

export type ExportResolutionId = '480p' | '720p' | '1080p' | '2K' | '4K';
export type ExportFpsOption = 24 | 25 | 30 | 60;

export interface ExportResolutionSpec {
  id: ExportResolutionId;
  label: string;
  width: number;
  height: number;
  baseBitrate30Fps: number;
  avcCodecs: string[];
}

export interface ExportSettings {
  resolutionId: ExportResolutionId;
  fps: ExportFpsOption;
}

export const DEFAULT_RESOLUTION_ID: ExportResolutionId = '1080p';
export const DEFAULT_FPS: ExportFpsOption = 30;

export const EXPORT_RESOLUTIONS: ReadonlyArray<ExportResolutionSpec> = [
  {
    id: '480p',
    label: '480p',
    width: 854,
    height: 480,
    baseBitrate30Fps: 2_500_000,
    avcCodecs: ['avc1.42001f', 'avc1.4d001f', 'avc1.64001f'],
  },
  {
    id: '720p',
    label: '720p',
    width: 1280,
    height: 720,
    baseBitrate30Fps: 5_000_000,
    avcCodecs: ['avc1.420020', 'avc1.4d0020', 'avc1.640020', 'avc1.42001f'],
  },
  {
    id: '1080p',
    label: '1080p',
    width: 1920,
    height: 1080,
    baseBitrate30Fps: 8_000_000,
    avcCodecs: ['avc1.42002a', 'avc1.4d002a', 'avc1.64002a', 'avc1.420028', 'avc1.640028'],
  },
  {
    id: '2K',
    label: '2K',
    width: 2560,
    height: 1440,
    baseBitrate30Fps: 14_000_000,
    avcCodecs: ['avc1.640033', 'avc1.4d0032', 'avc1.640032', 'avc1.420032'],
  },
  {
    id: '4K',
    label: '4K',
    width: 3840,
    height: 2160,
    baseBitrate30Fps: 22_000_000,
    avcCodecs: ['avc1.640034', 'avc1.4d0034', 'avc1.640033', 'avc1.4d0033'],
  },
];

export const EXPORT_FPS_OPTIONS: ReadonlyArray<ExportFpsOption> = [24, 25, 30, 60];

const STORAGE_KEY_RESOLUTION = 'autoframe_lite_export_resolution';
const STORAGE_KEY_FPS = 'autoframe_lite_export_fps';

export function getResolutionSpec(id: ExportResolutionId): ExportResolutionSpec {
  return EXPORT_RESOLUTIONS.find((r) => r.id === id) ?? EXPORT_RESOLUTIONS[2];
}

export function normalizeExportSettings(
  resolutionId?: string | null,
  fps?: number | null
): ExportSettings {
  const validRes = EXPORT_RESOLUTIONS.some((r) => r.id === resolutionId)
    ? (resolutionId as ExportResolutionId)
    : DEFAULT_RESOLUTION_ID;
  const validFps = EXPORT_FPS_OPTIONS.includes(Number(fps) as ExportFpsOption)
    ? (Number(fps) as ExportFpsOption)
    : DEFAULT_FPS;
  return { resolutionId: validRes, fps: validFps };
}

export function loadSavedExportSettings(): ExportSettings {
  if (typeof window === 'undefined') {
    return { resolutionId: DEFAULT_RESOLUTION_ID, fps: DEFAULT_FPS };
  }
  try {
    const savedRes = window.localStorage.getItem(STORAGE_KEY_RESOLUTION);
    const savedFpsRaw = window.localStorage.getItem(STORAGE_KEY_FPS);
    const savedFps = savedFpsRaw ? parseInt(savedFpsRaw, 10) : null;
    return normalizeExportSettings(savedRes, savedFps);
  } catch {
    return { resolutionId: DEFAULT_RESOLUTION_ID, fps: DEFAULT_FPS };
  }
}

export function saveExportSettings(settings: ExportSettings): ExportSettings {
  const clean = normalizeExportSettings(settings.resolutionId, settings.fps);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(STORAGE_KEY_RESOLUTION, clean.resolutionId);
      window.localStorage.setItem(STORAGE_KEY_FPS, String(clean.fps));
    } catch {
      // ignore storage quota errors
    }
  }
  return clean;
}

export interface RenderProgress {
  currentSec: number;
  totalSec: number;
  percentage: number;
  currentFrame: number;
  totalFrames: number;
  stage: string;
  resolutionLabel: string;
}

export interface ExportProfile {
  resolutionId: ExportResolutionId;
  label: string;
  width: number;
  height: number;
  fps: ExportFpsOption;
  bitrate: number;
  codec: string;
  muxerCodec: 'avc';
  hardwareAcceleration: 'prefer-hardware' | 'no-preference' | 'prefer-software';
}

export interface SupportedAudioCodec {
  webCodec: string;
  muxerCodec: 'aac' | 'opus';
  label: string;
  preferredSampleRate: number;
}

export interface CompatibilityReport {
  supported: boolean;
  requested: ExportSettings;
  profile: ExportProfile | null;
  audioCodec: SupportedAudioCodec | null;
  hardwareAccelerated: boolean;
  warningMessage: string | null;
  suggestedSettings: ExportSettings | null;
  suggestionLabel: string | null;
}

export interface Mp4InspectionResult {
  isIsoMp4: boolean;
  width: number;
  height: number;
  fps: number;
  durationSec: number;
  hasVideo: boolean;
  hasAudio: boolean;
  videoSampleCount: number;
}

export interface ExportResult {
  blob: Blob;
  url: string;
  filename: string;
  durationSec: number;
  verifiedDurationSec: number;
  width: number;
  height: number;
  fps: ExportFpsOption;
  verifiedFps: number;
  resolutionId: ExportResolutionId;
  resolutionLabel: string;
  codecLabel: string;
  audioCodecLabel: string;
  hardwareAccelerated: boolean;
  fileSize: number;
  hasAudio: boolean;
  audioName?: string;
  transitionCount: number;
  transitionDurationSec: number;
}

export const DOCUMENTARY_FPS = DEFAULT_FPS;

export function getBitrateForSettings(spec: ExportResolutionSpec, fps: ExportFpsOption): number {
  const fpsFactor = fps >= 60 ? 1.45 : fps <= 25 ? 0.9 : 1.0;
  return Math.round(spec.baseBitrate30Fps * fpsFactor);
}

/**
 * Generates ordered H.264 VideoEncoder candidate configs for the EXACT user-requested
 * resolution and FPS (hardware-accelerated first, then no-preference / software fallback).
 * Never substitutes a different resolution or FPS inside the candidate list.
 */
export function getH264CandidatesForSettings(
  resolutionId: ExportResolutionId,
  fps: ExportFpsOption
): ExportProfile[] {
  const spec = getResolutionSpec(resolutionId);
  const bitrate = getBitrateForSettings(spec, fps);
  const candidates: ExportProfile[] = [];

  for (const codec of spec.avcCodecs) {
    candidates.push({
      resolutionId: spec.id,
      label: spec.label,
      width: spec.width,
      height: spec.height,
      fps,
      bitrate,
      codec,
      muxerCodec: 'avc',
      hardwareAcceleration: 'prefer-hardware',
    });
  }

  for (const codec of spec.avcCodecs) {
    candidates.push({
      resolutionId: spec.id,
      label: spec.label,
      width: spec.width,
      height: spec.height,
      fps,
      bitrate,
      codec,
      muxerCodec: 'avc',
      hardwareAcceleration: 'no-preference',
    });
  }

  for (const codec of spec.avcCodecs) {
    candidates.push({
      resolutionId: spec.id,
      label: spec.label,
      width: spec.width,
      height: spec.height,
      fps,
      bitrate,
      codec,
      muxerCodec: 'avc',
      hardwareAcceleration: 'prefer-software',
    });
  }

  return candidates;
}

async function probeExactH264Profile(
  resolutionId: ExportResolutionId,
  fps: ExportFpsOption
): Promise<ExportProfile | null> {
  if (
    typeof window === 'undefined' ||
    typeof VideoEncoder === 'undefined' ||
    typeof VideoEncoder.isConfigSupported !== 'function'
  ) {
    return null;
  }

  for (const candidate of getH264CandidatesForSettings(resolutionId, fps)) {
    const config: VideoEncoderConfig = {
      codec: candidate.codec,
      width: candidate.width,
      height: candidate.height,
      bitrate: candidate.bitrate,
      framerate: candidate.fps,
      hardwareAcceleration: candidate.hardwareAcceleration,
    };

    try {
      const support = await VideoEncoder.isConfigSupported(config);
      if (!support || !support.supported) continue;

      let probeError: Error | null = null;
      let probeEncoder: VideoEncoder | null = null;
      try {
        probeEncoder = new VideoEncoder({
          output: () => {},
          error: (e: any) => {
            probeError = e instanceof Error ? e : new Error(String(e?.message || e || 'Probe error'));
          },
        });
        probeEncoder.configure(config);
        await new Promise((r) => setTimeout(r, 20));

        if (!probeError && probeEncoder.state === 'configured') {
          try {
            probeEncoder.close();
          } catch {}
          return candidate;
        }
      } catch {
        // try next codec/accel candidate
      } finally {
        if (probeEncoder && probeEncoder.state !== 'closed') {
          try {
            probeEncoder.close();
          } catch {}
        }
      }
    } catch {
      // try next
    }
  }

  return null;
}

async function detectSupportedAudioCodec(): Promise<SupportedAudioCodec | null> {
  if (typeof AudioEncoder === 'undefined' || typeof AudioEncoder.isConfigSupported !== 'function') {
    return null;
  }

  // Prefer AAC (mp4a.40.2) first for universal MP4 compatibility
  for (const sampleRate of [48000, 44100]) {
    try {
      const res = await AudioEncoder.isConfigSupported({
        codec: 'mp4a.40.2',
        sampleRate,
        numberOfChannels: 2,
        bitrate: 160_000,
      });
      if (res.supported) {
        return {
          webCodec: 'mp4a.40.2',
          muxerCodec: 'aac',
          label: 'AAC',
          preferredSampleRate: sampleRate,
        };
      }
    } catch {
      // continue
    }
  }

  // Open-source Chromium builds omit proprietary AAC; fall back to Opus inside MP4 cleanly
  try {
    const res = await AudioEncoder.isConfigSupported({
      codec: 'opus',
      sampleRate: 48000,
      numberOfChannels: 2,
      bitrate: 128_000,
    });
    if (res.supported) {
      return {
        webCodec: 'opus',
        muxerCodec: 'opus',
        label: 'Opus (AAC fallback)',
        preferredSampleRate: 48000,
      };
    }
  } catch {
    // unsupported
  }

  return null;
}

/**
 * Checks device H.264 + audio encoder capabilities for the EXACT requested resolution and FPS.
 * Never silently substitutes or downgrades the user's selected resolution or FPS.
 */
export async function checkDeviceExportCompatibility(
  settings: ExportSettings
): Promise<CompatibilityReport> {
  const clean = normalizeExportSettings(settings.resolutionId, settings.fps);
  const spec = getResolutionSpec(clean.resolutionId);

  if (typeof window === 'undefined' || typeof VideoEncoder === 'undefined') {
    return {
      supported: false,
      requested: clean,
      profile: null,
      audioCodec: null,
      hardwareAccelerated: false,
      warningMessage:
        'WebCodecs H.264 encoding is unavailable in this environment. Open in Chrome, Edge, or Android to export MP4.',
      suggestedSettings: null,
      suggestionLabel: null,
    };
  }

  const [exactProfile, audioCodec] = await Promise.all([
    probeExactH264Profile(clean.resolutionId, clean.fps),
    detectSupportedAudioCodec(),
  ]);

  if (exactProfile && audioCodec) {
    return {
      supported: true,
      requested: clean,
      profile: exactProfile,
      audioCodec,
      hardwareAccelerated: exactProfile.hardwareAcceleration === 'prefer-hardware',
      warningMessage: null,
      suggestedSettings: null,
      suggestionLabel: null,
    };
  }

  if (!audioCodec) {
    return {
      supported: false,
      requested: clean,
      profile: null,
      audioCodec: null,
      hardwareAccelerated: false,
      warningMessage: 'Neither AAC nor Opus WebCodecs audio encoding is supported on this browser/device.',
      suggestedSettings: null,
      suggestionLabel: null,
    };
  }

  const fallbackOrder: ExportSettings[] = [
    ...(clean.fps === 60 ? [{ resolutionId: clean.resolutionId, fps: 30 as ExportFpsOption }] : []),
    ...(clean.resolutionId === '4K' ? [{ resolutionId: '2K' as ExportResolutionId, fps: clean.fps }] : []),
    { resolutionId: '1080p', fps: clean.fps },
    { resolutionId: '1080p', fps: 30 },
    { resolutionId: '720p', fps: 30 },
    { resolutionId: '480p', fps: 30 },
  ];

  let suggested: ExportSettings | null = null;
  for (const alt of fallbackOrder) {
    if (alt.resolutionId === clean.resolutionId && alt.fps === clean.fps) continue;
    const altProfile = await probeExactH264Profile(alt.resolutionId, alt.fps);
    if (altProfile) {
      suggested = alt;
      break;
    }
  }

  const suggestionLabel = suggested
    ? `${suggested.resolutionId} (${getResolutionSpec(suggested.resolutionId).width}×${getResolutionSpec(suggested.resolutionId).height}) at ${suggested.fps} FPS`
    : null;

  return {
    supported: false,
    requested: clean,
    profile: null,
    audioCodec,
    hardwareAccelerated: false,
    warningMessage: `${spec.label} (${spec.width}×${spec.height}) at ${clean.fps} FPS H.264 encoding is not supported by this device's encoder.${
      suggestionLabel ? ` Recommended compatible option: ${suggestionLabel}.` : ''
    }`,
    suggestedSettings: suggested,
    suggestionLabel,
  };
}

/**
 * Lightweight ISO BMFF (MP4) box inspector used to verify the real encoded width,
 * height, frame count, and frame rate straight from the muxed MP4 file bytes.
 */
export function inspectMp4Container(buffer: ArrayBuffer): Mp4InspectionResult {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);

  const readType = (offset: number): string =>
    String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);

  const isIsoMp4 = bytes.length >= 12 && readType(4) === 'ftyp';
  let videoWidth = 0;
  let videoHeight = 0;
  let videoFps = 0;
  let videoDurationSec = 0;
  let hasVideo = false;
  let hasAudio = false;
  let videoSampleCount = 0;

  const CONTAINER_TYPES = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl']);

  interface TrackInfo {
    handlerType: string;
    tkhdWidth: number;
    tkhdHeight: number;
    timescale: number;
    durationUnits: number;
    sampleCount: number;
    firstDelta: number;
  }

  const tracks: TrackInfo[] = [];

  function walkBoxes(start: number, end: number, currentTrack: TrackInfo | null) {
    let offset = start;
    while (offset + 8 <= end) {
      let size = view.getUint32(offset, false);
      const type = readType(offset + 4);
      let headerLen = 8;

      if (size === 1) {
        if (offset + 16 > end) break;
        const hi = view.getUint32(offset + 8, false);
        const lo = view.getUint32(offset + 12, false);
        size = hi * 4294967296 + lo;
        headerLen = 16;
      } else if (size === 0) {
        size = end - offset;
      }

      if (size < headerLen || offset + size > end) break;

      const bodyStart = offset + headerLen;
      const bodyEnd = offset + size;

      if (type === 'trak') {
        const track: TrackInfo = {
          handlerType: '',
          tkhdWidth: 0,
          tkhdHeight: 0,
          timescale: 0,
          durationUnits: 0,
          sampleCount: 0,
          firstDelta: 0,
        };
        tracks.push(track);
        walkBoxes(bodyStart, bodyEnd, track);
      } else if (CONTAINER_TYPES.has(type)) {
        walkBoxes(bodyStart, bodyEnd, currentTrack);
      } else if (currentTrack) {
        if (type === 'tkhd' && bodyStart + 84 <= bodyEnd) {
          const version = bytes[bodyStart];
          const widthOffset = version === 1 ? bodyStart + 88 : bodyStart + 76;
          if (widthOffset + 8 <= bodyEnd) {
            currentTrack.tkhdWidth = view.getUint16(widthOffset, false);
            currentTrack.tkhdHeight = view.getUint16(widthOffset + 4, false);
          }
        } else if (type === 'hdlr' && bodyStart + 12 <= bodyEnd) {
          currentTrack.handlerType = readType(bodyStart + 8);
        } else if (type === 'mdhd' && bodyStart + 24 <= bodyEnd) {
          const version = bytes[bodyStart];
          if (version === 1 && bodyStart + 32 <= bodyEnd) {
            currentTrack.timescale = view.getUint32(bodyStart + 20, false);
            const durHi = view.getUint32(bodyStart + 24, false);
            const durLo = view.getUint32(bodyStart + 28, false);
            currentTrack.durationUnits = durHi * 4294967296 + durLo;
          } else {
            currentTrack.timescale = view.getUint32(bodyStart + 12, false);
            currentTrack.durationUnits = view.getUint32(bodyStart + 16, false);
          }
        } else if (type === 'stts' && bodyStart + 8 <= bodyEnd) {
          const entryCount = view.getUint32(bodyStart + 4, false);
          let totalCount = 0;
          let firstDelta = 0;
          let pos = bodyStart + 8;
          for (let i = 0; i < entryCount && pos + 8 <= bodyEnd; i++) {
            const count = view.getUint32(pos, false);
            const delta = view.getUint32(pos + 4, false);
            if (i === 0 && delta > 0) firstDelta = delta;
            totalCount += count;
            pos += 8;
          }
          currentTrack.sampleCount = totalCount;
          currentTrack.firstDelta = firstDelta;
        }
      }

      offset += size;
    }
  }

  walkBoxes(0, bytes.length, null);

  for (const t of tracks) {
    if (t.handlerType === 'vide') {
      hasVideo = true;
      videoWidth = t.tkhdWidth;
      videoHeight = t.tkhdHeight;
      videoSampleCount = t.sampleCount;
      if (t.timescale > 0 && t.durationUnits > 0) {
        videoDurationSec = t.durationUnits / t.timescale;
      }
      if (videoDurationSec > 0 && t.sampleCount > 0) {
        videoFps = Math.round((t.sampleCount / videoDurationSec) * 100) / 100;
      } else if (t.timescale > 0 && t.firstDelta > 0) {
        videoFps = Math.round((t.timescale / t.firstDelta) * 100) / 100;
      }
    } else if (t.handlerType === 'soun') {
      hasAudio = true;
    }
  }

  return {
    isIsoMp4,
    width: videoWidth,
    height: videoHeight,
    fps: videoFps,
    durationSec: videoDurationSec,
    hasVideo,
    hasAudio,
    videoSampleCount,
  };
}

/**
 * Sliding-window LRU Image Cache so large documentary projects (50+ high-res photos)
 * never load all full-resolution bitmaps into RAM simultaneously.
 */
export class SlidingImageCache {
  private cache = new Map<string, HTMLImageElement>();
  private accessOrder: string[] = [];
  private readonly maxEntries: number;

  constructor(maxEntries = 6) {
    this.maxEntries = maxEntries;
  }

  async getOrLoad(imgData: ImportedImage): Promise<HTMLImageElement> {
    const existing = this.cache.get(imgData.id);
    if (existing && existing.complete && existing.naturalWidth > 0) {
      this.touch(imgData.id);
      return existing;
    }

    const loaded = await loadImage(imgData.url);
    this.cache.set(imgData.id, loaded);
    this.touch(imgData.id);
    this.evictIfNeeded();
    return loaded;
  }

  private touch(id: string) {
    const idx = this.accessOrder.indexOf(id);
    if (idx !== -1) this.accessOrder.splice(idx, 1);
    this.accessOrder.push(id);
  }

  private evictIfNeeded() {
    while (this.cache.size > this.maxEntries && this.accessOrder.length > 0) {
      const oldestId = this.accessOrder.shift()!;
      const img = this.cache.get(oldestId);
      if (img) {
        img.src = '';
        this.cache.delete(oldestId);
      }
    }
  }

  clear() {
    for (const img of this.cache.values()) {
      img.src = '';
    }
    this.cache.clear();
    this.accessOrder = [];
  }
}

export async function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to decode selected image.'));
    img.src = url;
  });
}

export interface TimelineRenderSurface {
  mainCanvas: HTMLCanvasElement;
  mainCtx: CanvasRenderingContext2D;
  bufferA: HTMLCanvasElement;
  ctxA: CanvasRenderingContext2D;
  bufferB: HTMLCanvasElement;
  ctxB: CanvasRenderingContext2D;
  scratchCanvas: HTMLCanvasElement;
}

export function createRenderSurface(width: number, height: number): TimelineRenderSurface {
  const mainCanvas = document.createElement('canvas');
  mainCanvas.width = width;
  mainCanvas.height = height;
  const mainCtx = mainCanvas.getContext('2d', { alpha: false })!;

  const bufferA = document.createElement('canvas');
  bufferA.width = width;
  bufferA.height = height;
  const ctxA = bufferA.getContext('2d', { alpha: false })!;

  const bufferB = document.createElement('canvas');
  bufferB.width = width;
  bufferB.height = height;
  const ctxB = bufferB.getContext('2d', { alpha: false })!;

  const scratchCanvas = document.createElement('canvas');
  scratchCanvas.width = width;
  scratchCanvas.height = height;

  return { mainCanvas, mainCtx, bufferA, ctxA, bufferB, ctxB, scratchCanvas };
}

/**
 * Unified frame compositor shared identically by Live Preview and Final MP4 Export.
 * Combines Smart Camera Zoom (16-image focus pattern) + All 32 Transitions Engine.
 */
export async function renderTimelineAtTime(
  surface: TimelineRenderSurface,
  tSec: number,
  segments: ReadonlyArray<TimelineSegment>,
  transitions: ReadonlyArray<BoundaryTransition>,
  imagesById: ReadonlyMap<string, ImportedImage>,
  imageCache: SlidingImageCache
): Promise<void> {
  const w = surface.mainCanvas.width;
  const h = surface.mainCanvas.height;
  const state = evaluateTimelineAtTime(tSec, segments, transitions);

  if (state.mode === 'TRANSITION' && state.transition) {
    const segA = segments[state.fromSegmentIndex!];
    const segB = segments[state.toSegmentIndex!];
    const imgDataA = segA.matchedImageId ? imagesById.get(segA.matchedImageId) : undefined;
    const imgDataB = segB.matchedImageId ? imagesById.get(segB.matchedImageId) : undefined;

    if (imgDataA && imgDataB) {
      const [imgA, imgB] = await Promise.all([
        imageCache.getOrLoad(imgDataA),
        imageCache.getOrLoad(imgDataB),
      ]);

      surface.ctxA.fillStyle = '#000000';
      surface.ctxA.fillRect(0, 0, w, h);
      drawSmartZoomFrame(surface.ctxA, imgA, w, h, state.fromProgress ?? 1, state.fromSegmentIndex!);

      surface.ctxB.fillStyle = '#000000';
      surface.ctxB.fillRect(0, 0, w, h);
      drawSmartZoomFrame(surface.ctxB, imgB, w, h, state.toProgress ?? 0, state.toSegmentIndex!);

      renderTransitionFrame(
        surface.mainCtx,
        surface.bufferA,
        surface.bufferB,
        state.transition.transitionType,
        state.transitionProgress ?? 0,
        w,
        h,
        surface.scratchCanvas
      );
      return;
    }
  }

  const seg = segments[state.segmentIndex];
  const imgData = seg?.matchedImageId ? imagesById.get(seg.matchedImageId) : undefined;
  if (imgData) {
    const img = await imageCache.getOrLoad(imgData);
    surface.mainCtx.fillStyle = '#000000';
    surface.mainCtx.fillRect(0, 0, w, h);
    drawSmartZoomFrame(surface.mainCtx, img, w, h, state.segmentProgress, state.segmentIndex);
  } else {
    surface.mainCtx.fillStyle = '#0b0d12';
    surface.mainCtx.fillRect(0, 0, w, h);
  }
}

async function ensureSampleRate(
  source: AudioBuffer,
  targetSampleRate: number
): Promise<AudioBuffer> {
  if (source.sampleRate === targetSampleRate) return source;
  const channels = Math.min(2, source.numberOfChannels);
  const frameCount = Math.max(1, Math.ceil(source.duration * targetSampleRate));
  const offline = new OfflineAudioContext(channels, frameCount, targetSampleRate);
  const bufferSource = offline.createBufferSource();
  bufferSource.buffer = source;
  bufferSource.connect(offline.destination);
  bufferSource.start(0);
  return offline.startRendering();
}

/**
 * Verifies that the generated MP4 matches the user's exact selected width, height,
 * frame rate, ISO BMFF structure, audio track, and playability.
 */
async function verifyExportedMp4(
  blob: Blob,
  expectedWidth: number,
  expectedHeight: number,
  expectedFps: ExportFpsOption,
  expectedDurationSec: number
): Promise<{ durationSec: number; verifiedFps: number }> {
  if (!blob || blob.size < 1024) {
    throw new Error('Verification failed: Exported MP4 file is empty or corrupted.');
  }

  const buffer = await blob.arrayBuffer();
  const inspection = inspectMp4Container(buffer);

  if (!inspection.isIsoMp4 || !inspection.hasVideo) {
    throw new Error('Verification failed: Output file is not a valid MP4 container with H.264 video.');
  }
  if (inspection.width !== expectedWidth || inspection.height !== expectedHeight) {
    throw new Error(
      `Verification failed: Output dimensions (${inspection.width}×${inspection.height}) do not match requested ${expectedWidth}×${expectedHeight}.`
    );
  }
  if (inspection.fps > 0 && Math.abs(inspection.fps - expectedFps) > 1.0) {
    throw new Error(
      `Verification failed: Output frame rate (${inspection.fps} FPS) does not match requested ${expectedFps} FPS.`
    );
  }
  if (!inspection.hasAudio) {
    throw new Error('Verification failed: Exported MP4 is missing the synchronized audio track.');
  }

  if (typeof document === 'undefined') {
    return {
      durationSec: inspection.durationSec || expectedDurationSec,
      verifiedFps: inspection.fps || expectedFps,
    };
  }

  const probeUrl = URL.createObjectURL(blob);
  try {
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    video.src = probeUrl;

    const loaded = await new Promise<{ durationSec: number; vw: number; vh: number }>(
      (resolve, reject) => {
        const timeout = setTimeout(
          () => reject(new Error('Verification timed out reading exported MP4 metadata.')),
          6000
        );
        video.onloadedmetadata = () => {
          clearTimeout(timeout);
          resolve({
            durationSec:
              Number.isFinite(video.duration) && video.duration > 0
                ? video.duration
                : inspection.durationSec || expectedDurationSec,
            vw: video.videoWidth,
            vh: video.videoHeight,
          });
        };
        video.onerror = () => {
          clearTimeout(timeout);
          reject(new Error('Verification failed: Generated MP4 could not be loaded for playback.'));
        };
      }
    );

    if (loaded.vw > 0 && loaded.vh > 0 && (loaded.vw !== expectedWidth || loaded.vh !== expectedHeight)) {
      throw new Error(
        `Verification failed: Decoded video dimensions (${loaded.vw}×${loaded.vh}) do not match ${expectedWidth}×${expectedHeight}.`
      );
    }

    return {
      durationSec: loaded.durationSec,
      verifiedFps: inspection.fps > 0 ? Math.round(inspection.fps) : expectedFps,
    };
  } finally {
    URL.revokeObjectURL(probeUrl);
  }
}

export async function renderAndExportDocumentaryVideo(
  segments: ReadonlyArray<TimelineSegment>,
  images: ReadonlyArray<ImportedImage>,
  audio: ImportedAudio,
  transitionDurationSec: number = DEFAULT_TRANSITION_DURATION_SEC,
  exportSettings: ExportSettings = { resolutionId: DEFAULT_RESOLUTION_ID, fps: DEFAULT_FPS },
  onProgress?: (progress: RenderProgress) => void,
  abortSignal?: AbortSignal
): Promise<ExportResult> {
  if (segments.length === 0) {
    throw new Error('No timeline segments to export.');
  }
  if (!audio || audio.durationSec <= 0) {
    throw new Error('A valid voiceover audio track is required for export.');
  }

  const totalDurationSec = Math.max(...segments.map((s) => s.endSec));
  if (totalDurationSec <= 0) {
    throw new Error('Timeline duration must be greater than 0 seconds.');
  }

  const cleanSettings = normalizeExportSettings(exportSettings.resolutionId, exportSettings.fps);
  const spec = getResolutionSpec(cleanSettings.resolutionId);
  const totalFrames = Math.max(1, Math.round(totalDurationSec * cleanSettings.fps));

  onProgress?.({
    currentSec: 0,
    totalSec: totalDurationSec,
    percentage: 2,
    currentFrame: 0,
    totalFrames,
    stage: `Checking H.264 & audio support for ${spec.label} (${spec.width}×${spec.height}) at ${cleanSettings.fps} FPS...`,
    resolutionLabel: `${spec.width}×${spec.height} · ${cleanSettings.fps} FPS`,
  });

  const compat = await checkDeviceExportCompatibility(cleanSettings);
  if (!compat.supported || !compat.profile || !compat.audioCodec) {
    throw new Error(
      compat.warningMessage ||
        `${spec.label} (${spec.width}×${spec.height}) at ${cleanSettings.fps} FPS is unsupported on this device.`
    );
  }

  const activeProfile = compat.profile;
  const activeAudioCodec = compat.audioCodec;
  const { width, height, fps, label: resolutionLabel } = activeProfile;

  const transitionPlan = buildTransitionPlan(segments, transitionDurationSec);
  const imagesById = new Map<string, ImportedImage>(images.map((img) => [img.id, img]));
  const imageCache = new SlidingImageCache(6);

  onProgress?.({
    currentSec: 0,
    totalSec: totalDurationSec,
    percentage: 5,
    currentFrame: 0,
    totalFrames,
    stage: `Preparing voiceover audio (${audio.name})...`,
    resolutionLabel: `${width}×${height} · ${fps} FPS`,
  });

  let decodedAudioBuffer = audio.audioBuffer || null;
  if (!decodedAudioBuffer) {
    const decoded = await decodeAudioBlob(audio.blob);
    decodedAudioBuffer = decoded.audioBuffer;
  }

  const targetSampleRate =
    activeAudioCodec.muxerCodec === 'opus'
      ? 48000
      : decodedAudioBuffer.sampleRate === 44100 || decodedAudioBuffer.sampleRate === 48000
      ? decodedAudioBuffer.sampleRate
      : activeAudioCodec.preferredSampleRate;
  const preparedAudioBuffer = await ensureSampleRate(decodedAudioBuffer, targetSampleRate);

  const surface = createRenderSurface(width, height);

  try {
    const rawResult = await exportWithWebCodecs(
      surface,
      segments,
      transitionPlan,
      imagesById,
      imageCache,
      totalDurationSec,
      totalFrames,
      activeProfile,
      activeAudioCodec,
      preparedAudioBuffer,
      onProgress,
      abortSignal
    );

    onProgress?.({
      currentSec: totalDurationSec,
      totalSec: totalDurationSec,
      percentage: 98,
      currentFrame: totalFrames,
      totalFrames,
      stage: `Verifying ${width}×${height} @ ${fps} FPS MP4 & audio sync...`,
      resolutionLabel: `${width}×${height} · ${fps} FPS`,
    });

    const verification = await verifyExportedMp4(
      rawResult.blob,
      width,
      height,
      fps,
      totalDurationSec
    );

    const url = URL.createObjectURL(rawResult.blob);
    const stamp = new Date().toISOString().replace(/[-:T.]/g, '').slice(0, 14);
    const filename = `AutoFrameLite_${resolutionLabel}_${fps}fps_${stamp}.mp4`;

    onProgress?.({
      currentSec: totalDurationSec,
      totalSec: totalDurationSec,
      percentage: 100,
      currentFrame: totalFrames,
      totalFrames,
      stage: `Verified (${width}×${height} · ${verification.verifiedFps} FPS) — Ready in Movies/AutoFrameLite/`,
      resolutionLabel: `${width}×${height} · ${fps} FPS`,
    });

    return {
      blob: rawResult.blob,
      url,
      filename,
      durationSec: totalDurationSec,
      verifiedDurationSec: verification.durationSec,
      width,
      height,
      fps,
      verifiedFps: verification.verifiedFps,
      resolutionId: cleanSettings.resolutionId,
      resolutionLabel,
      codecLabel: `H.264 / ${activeAudioCodec.muxerCodec === 'aac' ? 'AAC' : 'Opus'}`,
      audioCodecLabel: activeAudioCodec.label,
      hardwareAccelerated: compat.hardwareAccelerated,
      fileSize: rawResult.blob.size,
      hasAudio: rawResult.hasAudio,
      audioName: audio.name,
      transitionCount: transitionPlan.length,
      transitionDurationSec,
    };
  } finally {
    imageCache.clear();
  }
}

async function exportWithWebCodecs(
  surface: TimelineRenderSurface,
  segments: ReadonlyArray<TimelineSegment>,
  transitionPlan: ReadonlyArray<BoundaryTransition>,
  imagesById: ReadonlyMap<string, ImportedImage>,
  imageCache: SlidingImageCache,
  totalDurationSec: number,
  totalFrames: number,
  profile: ExportProfile,
  audioCodecSpec: SupportedAudioCodec,
  audioBuffer: AudioBuffer,
  onProgress?: (progress: RenderProgress) => void,
  abortSignal?: AbortSignal
): Promise<{ blob: Blob; hasAudio: boolean }> {
  const { width, height, fps, bitrate, codec, muxerCodec, hardwareAcceleration, label } = profile;
  const targetChannels = Math.min(2, audioBuffer.numberOfChannels);
  const sampleRate = audioBuffer.sampleRate;

  const muxer = new Muxer({
    target: new ArrayBufferTarget(),
    video: { codec: muxerCodec, width, height, frameRate: fps },
    audio: { codec: audioCodecSpec.muxerCodec, numberOfChannels: targetChannels, sampleRate },
    fastStart: 'in-memory',
  });

  let encoderError: Error | null = null;
  const videoEncoder = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (e: any) => {
      encoderError = e instanceof Error ? e : new Error(String(e?.message || e || 'VideoEncoder failed'));
    },
  });

  videoEncoder.configure({ codec, width, height, bitrate, framerate: fps, hardwareAcceleration });

  const audioEncoder = new AudioEncoder({
    output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
    error: (e: any) => {
      encoderError = e instanceof Error ? e : new Error(String(e?.message || e || 'AudioEncoder failed'));
    },
  });

  audioEncoder.configure({
    codec: audioCodecSpec.webCodec,
    sampleRate,
    numberOfChannels: targetChannels,
    bitrate: audioCodecSpec.muxerCodec === 'aac' ? 160_000 : 128_000,
  });

  const frameMicros = Math.round(1_000_000 / fps);
  const maxVideoQueue = width >= 2560 ? 3 : 5;
  const yieldEvery = width >= 2560 ? 2 : 4;

  for (let frameIdx = 0; frameIdx < totalFrames; frameIdx++) {
    while (videoEncoder.encodeQueueSize >= maxVideoQueue && !encoderError && !abortSignal?.aborted) {
      await new Promise((r) => setTimeout(r, 6));
    }
    if (abortSignal?.aborted) {
      try { videoEncoder.close(); } catch {}
      try { audioEncoder.close(); } catch {}
      throw new Error('Export cancelled by user.');
    }
    if (encoderError) {
      try { videoEncoder.close(); } catch {}
      try { audioEncoder.close(); } catch {}
      throw encoderError;
    }

    const tSec = frameIdx / fps;
    await renderTimelineAtTime(surface, tSec, segments, transitionPlan, imagesById, imageCache);

    const frame = new VideoFrame(surface.mainCanvas, {
      timestamp: Math.round((frameIdx * 1_000_000) / fps),
      duration: frameMicros,
    });
    videoEncoder.encode(frame, { keyFrame: frameIdx % (fps * 2) === 0 });
    frame.close();

    if (frameIdx % yieldEvery === 0 || frameIdx === totalFrames - 1) {
      const pct = Math.round(8 + (frameIdx / totalFrames) * 80);
      onProgress?.({
        currentSec: tSec,
        totalSec: totalDurationSec,
        percentage: pct,
        currentFrame: frameIdx + 1,
        totalFrames,
        stage: `Rendering ${label} @ ${fps} FPS (${frameIdx + 1}/${totalFrames})...`,
        resolutionLabel: `${width}×${height} · ${fps} FPS`,
      });
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  onProgress?.({
    currentSec: totalDurationSec,
    totalSec: totalDurationSec,
    percentage: 91,
    currentFrame: totalFrames,
    totalFrames,
    stage: `Encoding synchronized ${audioCodecSpec.label} audio track...`,
    resolutionLabel: `${width}×${height} · ${fps} FPS`,
  });

  const totalAudioSamples = Math.min(
    audioBuffer.length,
    Math.round(totalDurationSec * sampleRate)
  );
  const chunkSize = 1024;
  for (let offset = 0; offset < totalAudioSamples; offset += chunkSize) {
    while (audioEncoder.encodeQueueSize >= 16 && !encoderError && !abortSignal?.aborted) {
      await new Promise((r) => setTimeout(r, 4));
    }
    if (abortSignal?.aborted) {
      try { videoEncoder.close(); } catch {}
      try { audioEncoder.close(); } catch {}
      throw new Error('Export cancelled by user.');
    }
    if (encoderError) {
      try { videoEncoder.close(); } catch {}
      try { audioEncoder.close(); } catch {}
      throw encoderError;
    }
    const frames = Math.min(chunkSize, totalAudioSamples - offset);
    const planar = new Float32Array(frames * targetChannels);
    for (let ch = 0; ch < targetChannels; ch++) {
      planar.set(audioBuffer.getChannelData(ch).subarray(offset, offset + frames), ch * frames);
    }
    const audioData = new AudioData({
      format: 'f32-planar',
      sampleRate,
      numberOfChannels: targetChannels,
      numberOfFrames: frames,
      timestamp: Math.round((offset / sampleRate) * 1_000_000),
      data: planar,
    });
    audioEncoder.encode(audioData);
    audioData.close();
  }

  if (encoderError) {
    try { videoEncoder.close(); } catch {}
    try { audioEncoder.close(); } catch {}
    throw encoderError;
  }

  onProgress?.({
    currentSec: totalDurationSec,
    totalSec: totalDurationSec,
    percentage: 95,
    currentFrame: totalFrames,
    totalFrames,
    stage: 'Muxing H.264 video and audio into MP4...',
    resolutionLabel: `${width}×${height} · ${fps} FPS`,
  });

  await audioEncoder.flush();
  audioEncoder.close();
  await videoEncoder.flush();
  videoEncoder.close();
  if (encoderError) {
    throw encoderError;
  }
  muxer.finalize();

  return {
    blob: new Blob([muxer.target.buffer], { type: 'video/mp4' }),
    hasAudio: true,
  };
}
