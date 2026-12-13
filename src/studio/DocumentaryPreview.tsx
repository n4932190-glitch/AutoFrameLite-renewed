import React, { useEffect, useRef, useState } from 'react';
import { Play, Pause, RotateCcw } from 'lucide-react';
import { ImportedImage, TimelineSegment, formatSecondsToTimestamp } from '../engine/parser';
import { ImportedAudio, formatAudioDuration } from '../engine/audioHelper';
import {
  BoundaryTransition,
  evaluateTimelineAtTime,
} from '../engine/transitions';
import {
  createRenderSurface,
  renderTimelineAtTime,
  SlidingImageCache,
  TimelineRenderSurface,
} from '../engine/mp4Exporter';
import { getZoomSpecForSegment } from '../engine/zoomEngine';

interface DocumentaryPreviewProps {
  isReady: boolean;
  images: ImportedImage[];
  segments: TimelineSegment[];
  transitions: BoundaryTransition[];
  audio: ImportedAudio | null;
  totalDurationSec: number;
  disabled?: boolean;
}

const PREVIEW_WIDTH = 960;
const PREVIEW_HEIGHT = 540;

export const DocumentaryPreview: React.FC<DocumentaryPreviewProps> = ({
  isReady,
  images,
  segments,
  transitions,
  audio,
  totalDurationSec,
  disabled = false,
}) => {
  const displayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const surfaceRef = useRef<TimelineRenderSurface | null>(null);
  const cacheRef = useRef<SlidingImageCache | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const currentTimeRef = useRef<number>(0);

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);

  const imagesById = React.useMemo(
    () => new Map(images.map((img) => [img.id, img])),
    [images]
  );

  useEffect(() => {
    surfaceRef.current = createRenderSurface(PREVIEW_WIDTH, PREVIEW_HEIGHT);
    cacheRef.current = new SlidingImageCache(6);
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      cacheRef.current?.clear();
    };
  }, []);

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    setIsPlaying(false);
    currentTimeRef.current = 0;
    setCurrentTime(0);

    if (audio) {
      el.src = audio.url;
      el.currentTime = 0;
    } else {
      el.removeAttribute('src');
      el.load();
    }
  }, [audio]);

  const drawFrameAt = async (tSec: number) => {
    const display = displayCanvasRef.current;
    const surface = surfaceRef.current;
    const cache = cacheRef.current;
    if (!display || !surface || !cache) return;

    const dCtx = display.getContext('2d', { alpha: false });
    if (!dCtx) return;

    if (!isReady || segments.length === 0) {
      dCtx.fillStyle = '#0d1017';
      dCtx.fillRect(0, 0, PREVIEW_WIDTH, PREVIEW_HEIGHT);
      return;
    }

    await renderTimelineAtTime(surface, tSec, segments, transitions, imagesById, cache);
    dCtx.drawImage(surface.mainCanvas, 0, 0, PREVIEW_WIDTH, PREVIEW_HEIGHT);
  };

  useEffect(() => {
    if (!isPlaying) {
      drawFrameAt(currentTimeRef.current);
    }
  }, [isReady, segments, transitions, imagesById]);

  useEffect(() => {
    if (!isPlaying || !isReady || totalDurationSec <= 0) {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      return;
    }

    let lastTimestamp = performance.now();
    let cancelled = false;

    const tick = async (now: number) => {
      if (cancelled) return;
      const dt = (now - lastTimestamp) / 1000;
      lastTimestamp = now;

      const audioEl = audioRef.current;
      let nextTime = currentTimeRef.current + dt;
      if (audio && audioEl && !audioEl.paused && Number.isFinite(audioEl.currentTime)) {
        nextTime = audioEl.currentTime;
      }

      if (nextTime >= totalDurationSec) {
        currentTimeRef.current = totalDurationSec;
        setCurrentTime(totalDurationSec);
        if (audioEl) {
          audioEl.pause();
          audioEl.currentTime = 0;
        }
        setIsPlaying(false);
        await drawFrameAt(totalDurationSec - 0.001);
        return;
      }

      currentTimeRef.current = nextTime;
      setCurrentTime(nextTime);
      await drawFrameAt(nextTime);

      if (!cancelled) {
        rafRef.current = requestAnimationFrame(tick);
      }
    };

    rafRef.current = requestAnimationFrame(tick);
    return () => {
      cancelled = true;
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, [isPlaying, isReady, totalDurationSec, audio, segments, transitions, imagesById]);

  useEffect(() => {
    if (disabled && isPlaying) {
      audioRef.current?.pause();
      setIsPlaying(false);
    }
  }, [disabled, isPlaying]);

  const handleTogglePlay = async () => {
    if (!isReady || disabled) return;
    const audioEl = audioRef.current;

    if (isPlaying) {
      audioEl?.pause();
      setIsPlaying(false);
      return;
    }

    if (currentTimeRef.current >= totalDurationSec - 0.05) {
      currentTimeRef.current = 0;
      setCurrentTime(0);
      if (audioEl) audioEl.currentTime = 0;
    }

    if (audio && audioEl) {
      audioEl.currentTime = currentTimeRef.current;
      try {
        await audioEl.play();
      } catch {
        // Fallback to timer clock when browser blocks unmuted autoplay
      }
    }
    setIsPlaying(true);
  };

  const handleRestart = async () => {
    if (!isReady || disabled) return;
    currentTimeRef.current = 0;
    setCurrentTime(0);
    if (audioRef.current) {
      audioRef.current.currentTime = 0;
    }
    if (!isPlaying) {
      await drawFrameAt(0);
    }
  };

  const handleScrub = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!isReady || disabled) return;
    const nextSec = parseFloat(e.target.value);
    currentTimeRef.current = nextSec;
    setCurrentTime(nextSec);
    if (audioRef.current && audio) {
      audioRef.current.currentTime = Math.min(nextSec, audio.durationSec);
    }
    await drawFrameAt(nextSec);
  };

  const timelineState = React.useMemo(
    () => (isReady ? evaluateTimelineAtTime(currentTime, segments, transitions) : null),
    [isReady, currentTime, segments, transitions]
  );

  const activeZoomSpec = React.useMemo(() => {
    if (!timelineState) return null;
    return getZoomSpecForSegment(timelineState.segmentIndex);
  }, [timelineState]);

  return (
    <div className="space-y-3 min-w-0">
      <audio ref={audioRef} className="hidden" />

      <div className="relative w-full aspect-video rounded-xl overflow-hidden bg-[#0D1017] border border-white/10">
        <canvas
          ref={displayCanvasRef}
          width={PREVIEW_WIDTH}
          height={PREVIEW_HEIGHT}
          data-testid="documentary-preview-canvas"
          className="w-full h-full object-cover block"
        />

        {!isReady && (
          <div className="absolute inset-0 flex flex-col items-center justify-center p-6 text-center bg-[#0D1017]/95">
            <p className="text-sm font-medium text-slate-200">Automatic Documentary Preview</p>
            <p className="text-xs text-slate-400 mt-1 max-w-sm">
              Complete Step 1 (Images), Step 2 (Audio), and Step 3 (Timestamp Script) to preview your video with Smart Camera Zoom and auto transitions.
            </p>
          </div>
        )}
      </div>

      <div className="flex flex-col gap-2 min-w-0">
        <div className="flex items-center gap-2 sm:gap-3 min-w-0">
          <button
            type="button"
            data-testid="preview-play-btn"
            disabled={!isReady || disabled}
            onClick={handleTogglePlay}
            aria-label={isPlaying ? 'Pause Documentary Preview' : 'Play Documentary Preview'}
            className={`inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
              isReady && !disabled
                ? 'bg-blue-600 hover:bg-blue-500 text-white cursor-pointer'
                : 'bg-slate-800 text-slate-500 cursor-not-allowed'
            }`}
          >
            {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5 fill-current" />}
            <span>{isPlaying ? 'Pause' : 'Preview'}</span>
          </button>

          <button
            type="button"
            data-testid="preview-restart-btn"
            disabled={!isReady || disabled}
            onClick={handleRestart}
            aria-label="Restart preview from 00:00"
            className="p-2 rounded-lg border border-white/10 bg-slate-900 hover:bg-slate-800 text-slate-300 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer shrink-0"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>

          <input
            type="range"
            min={0}
            max={Math.max(0.1, totalDurationSec)}
            step={0.05}
            value={Math.min(currentTime, Math.max(0.1, totalDurationSec))}
            disabled={!isReady || disabled}
            onChange={handleScrub}
            aria-label="Documentary timeline scrubber"
            className="flex-1 min-w-0 w-full h-1.5 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-blue-500 disabled:opacity-40"
          />

          <span className="text-[11px] sm:text-xs font-mono tabular-nums text-slate-300 whitespace-nowrap shrink-0">
            {formatAudioDuration(currentTime)} / {formatSecondsToTimestamp(totalDurationSec)}
          </span>
        </div>

        {isReady && timelineState && (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-400 font-mono tabular-nums">
            <span>
              Scene {timelineState.segmentIndex + 1}/{segments.length}
            </span>
            <span aria-hidden="true">·</span>
            <span>
              {activeZoomSpec
                ? `${activeZoomSpec.direction === 'ZOOM_IN' ? 'Zoom In' : 'Zoom Out'} (${activeZoomSpec.focus})`
                : 'Camera Ready'}
            </span>
            {timelineState.mode === 'TRANSITION' && timelineState.transition && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-blue-400">
                  Transition: {timelineState.transition.transitionType}
                </span>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
