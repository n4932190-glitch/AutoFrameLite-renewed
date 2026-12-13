import { TimelineSegment } from './parser';

export type TransitionType =
  | 'Cross Dissolve'
  | 'Fade to Black'
  | 'Fade to White'
  | 'Flash'
  | 'Slide Left'
  | 'Slide Right'
  | 'Slide Up'
  | 'Slide Down'
  | 'Linear Wipe'
  | 'Circle Wipe'
  | 'Diagonal Wipe'
  | 'Clock Wipe'
  | 'Zoom In Transition'
  | 'Zoom Out Transition'
  | 'Zoom Blur'
  | 'Zoom Through'
  | 'Whip Pan'
  | 'Spin'
  | 'Cube'
  | 'Push'
  | 'Motion Blur'
  | 'Gaussian Blur'
  | 'Focus Blur'
  | 'Glitch'
  | 'Pixelate'
  | 'Split'
  | 'Mask Reveal'
  | 'Shatter'
  | 'Mosaic'
  | 'Film Dissolve'
  | 'Film Burn'
  | 'Light Leak';

export const ALL_TRANSITIONS: ReadonlyArray<TransitionType> = [
  'Cross Dissolve',
  'Fade to Black',
  'Fade to White',
  'Flash',
  'Slide Left',
  'Slide Right',
  'Slide Up',
  'Slide Down',
  'Linear Wipe',
  'Circle Wipe',
  'Diagonal Wipe',
  'Clock Wipe',
  'Zoom In Transition',
  'Zoom Out Transition',
  'Zoom Blur',
  'Zoom Through',
  'Whip Pan',
  'Spin',
  'Cube',
  'Push',
  'Motion Blur',
  'Gaussian Blur',
  'Focus Blur',
  'Glitch',
  'Pixelate',
  'Split',
  'Mask Reveal',
  'Shatter',
  'Mosaic',
  'Film Dissolve',
  'Film Burn',
  'Light Leak',
];

export const TOTAL_TRANSITIONS = ALL_TRANSITIONS.length; // 32

export const MIN_TRANSITION_DURATION_SEC = 0.1;
export const MAX_TRANSITION_DURATION_SEC = 1.0;
export const DEFAULT_TRANSITION_DURATION_SEC = 0.5;
export const TRANSITION_DURATION_OPTIONS: ReadonlyArray<number> = [
  0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0,
];

const SETTINGS_STORAGE_KEY = 'autoframelite_transition_duration_sec';

/**
 * Clamps and snaps transition duration to 0.1s discrete steps in [0.1, 1.0].
 */
export function normalizeTransitionDuration(sec: number): number {
  if (!Number.isFinite(sec)) return DEFAULT_TRANSITION_DURATION_SEC;
  const clamped = Math.max(MIN_TRANSITION_DURATION_SEC, Math.min(MAX_TRANSITION_DURATION_SEC, sec));
  return Math.round(clamped * 10) / 10;
}

export function loadSavedTransitionDuration(): number {
  if (typeof window === 'undefined' || !window.localStorage) {
    return DEFAULT_TRANSITION_DURATION_SEC;
  }
  try {
    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return DEFAULT_TRANSITION_DURATION_SEC;
    return normalizeTransitionDuration(parseFloat(raw));
  } catch {
    return DEFAULT_TRANSITION_DURATION_SEC;
  }
}

export function saveTransitionDuration(sec: number): number {
  const normalized = normalizeTransitionDuration(sec);
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(SETTINGS_STORAGE_KEY, normalized.toFixed(1));
    } catch {}
  }
  return normalized;
}

/**
 * Deterministic PRNG (Mulberry32) so preview & export always generate identical shuffle sequences.
 */
function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleArray<T>(items: ReadonlyArray<T>, rng: () => number): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

/**
 * Shuffle Bag transition selector:
 * - Uses all 32 transitions without repeating until the bag is empty.
 * - Prevents identical transitions on adjacent boundaries, including across cycle seams.
 */
export function generateShuffleBagSequence(boundaryCount: number, seed = 20261213): TransitionType[] {
  if (boundaryCount <= 0) return [];
  const rng = createSeededRng(seed);
  const result: TransitionType[] = [];
  let bag: TransitionType[] = [];
  let lastTransition: TransitionType | null = null;

  for (let i = 0; i < boundaryCount; i++) {
    if (bag.length === 0) {
      bag = shuffleArray(ALL_TRANSITIONS, rng);
      if (lastTransition !== null && bag[0] === lastTransition && bag.length > 1) {
        const swapIdx = 1 + Math.floor(rng() * (bag.length - 1));
        const tmp = bag[0];
        bag[0] = bag[swapIdx];
        bag[swapIdx] = tmp;
      }
    }
    const next = bag.shift()!;
    result.push(next);
    lastTransition = next;
  }

  return result;
}

export interface BoundaryTransition {
  boundaryIndex: number;
  boundaryTimeSec: number;
  fromSegmentIndex: number;
  toSegmentIndex: number;
  transitionType: TransitionType;
  requestedDurationSec: number;
  effectiveDurationSec: number;
  windowStartSec: number;
  windowEndSec: number;
}

/**
 * Computes effective transition windows centered on clip boundaries.
 * Automatically clamps duration for very short clips so adjacent transitions
 * never overlap each other and never shift timestamps or total video duration.
 */
export function buildTransitionPlan(
  segments: ReadonlyArray<TimelineSegment>,
  requestedDurationSec: number = DEFAULT_TRANSITION_DURATION_SEC,
  seed?: number
): BoundaryTransition[] {
  if (segments.length < 2) return [];
  const cleanRequested = normalizeTransitionDuration(requestedDurationSec);

  const computedSeed =
    seed ??
    segments.reduce(
      (acc, seg, idx) => (acc * 31 + Math.round(seg.endSec * 100) + idx * 17) >>> 0,
      1337
    );

  const sequence = generateShuffleBagSequence(segments.length - 1, computedSeed);
  const boundaries: BoundaryTransition[] = [];

  for (let i = 0; i < segments.length - 1; i++) {
    const segA = segments[i];
    const segB = segments[i + 1];
    // Cap transition at 45% of each adjacent clip's duration so left + right halves never exceed 90%
    const maxSafeOnA = segA.durationSec * 0.9;
    const maxSafeOnB = segB.durationSec * 0.9;
    const effective = Math.max(0.04, Math.min(cleanRequested, maxSafeOnA, maxSafeOnB));
    const half = effective / 2;
    const boundaryTime = segA.endSec;

    boundaries.push({
      boundaryIndex: i,
      boundaryTimeSec: boundaryTime,
      fromSegmentIndex: i,
      toSegmentIndex: i + 1,
      transitionType: sequence[i],
      requestedDurationSec: cleanRequested,
      effectiveDurationSec: effective,
      windowStartSec: boundaryTime - half,
      windowEndSec: boundaryTime + half,
    });
  }

  return boundaries;
}

export interface ActiveTimelineState {
  mode: 'SINGLE' | 'TRANSITION';
  segmentIndex: number;
  segmentProgress: number;
  transition?: BoundaryTransition;
  transitionProgress?: number;
  fromSegmentIndex?: number;
  fromProgress?: number;
  toSegmentIndex?: number;
  toProgress?: number;
}

/**
 * Evaluates exact timeline rendering state at time tSec (shared by preview and export).
 */
export function evaluateTimelineAtTime(
  tSec: number,
  segments: ReadonlyArray<TimelineSegment>,
  transitions: ReadonlyArray<BoundaryTransition>
): ActiveTimelineState {
  if (segments.length === 0) {
    return { mode: 'SINGLE', segmentIndex: 0, segmentProgress: 0 };
  }

  for (const tr of transitions) {
    if (tSec >= tr.windowStartSec && tSec <= tr.windowEndSec) {
      const segA = segments[tr.fromSegmentIndex];
      const segB = segments[tr.toSegmentIndex];
      const trProg = Math.max(0, Math.min(1, (tSec - tr.windowStartSec) / tr.effectiveDurationSec));
      const progA = Math.max(0, Math.min(1, (tSec - segA.startSec) / Math.max(0.01, segA.durationSec)));
      const progB = Math.max(0, Math.min(1, (tSec - segB.startSec) / Math.max(0.01, segB.durationSec)));
      return {
        mode: 'TRANSITION',
        segmentIndex: tr.toSegmentIndex,
        segmentProgress: progB,
        transition: tr,
        transitionProgress: trProg,
        fromSegmentIndex: tr.fromSegmentIndex,
        fromProgress: progA,
        toSegmentIndex: tr.toSegmentIndex,
        toProgress: progB,
      };
    }
  }

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (tSec >= seg.startSec && (tSec < seg.endSec || i === segments.length - 1)) {
      const prog = Math.max(0, Math.min(1, (tSec - seg.startSec) / Math.max(0.01, seg.durationSec)));
      return { mode: 'SINGLE', segmentIndex: i, segmentProgress: prog };
    }
  }

  return { mode: 'SINGLE', segmentIndex: segments.length - 1, segmentProgress: 1 };
}

function ease(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

/**
 * Renders any of the 32 transitions cleanly between frameA and frameB onto outCtx.
 * Every transition keeps full frame coverage with zero unintended black borders or flicker.
 */
export function renderTransitionFrame(
  outCtx: CanvasRenderingContext2D,
  frameA: HTMLCanvasElement,
  frameB: HTMLCanvasElement,
  type: TransitionType,
  rawProgress: number,
  w: number,
  h: number,
  scratchCanvas?: HTMLCanvasElement
): void {
  const p = Math.max(0, Math.min(1, rawProgress));
  const e = ease(p);

  outCtx.save();
  outCtx.globalAlpha = 1;
  outCtx.globalCompositeOperation = 'source-over';
  outCtx.filter = 'none';

  switch (type) {
    case 'Cross Dissolve': {
      outCtx.drawImage(frameA, 0, 0, w, h);
      outCtx.globalAlpha = e;
      outCtx.drawImage(frameB, 0, 0, w, h);
      break;
    }

    case 'Film Dissolve': {
      // Smooth S-curve filmic crossfade with subtle warm luminance lift
      const filmE = Math.pow(e, 0.85);
      outCtx.drawImage(frameA, 0, 0, w, h);
      outCtx.globalAlpha = filmE;
      outCtx.drawImage(frameB, 0, 0, w, h);
      const lift = Math.sin(p * Math.PI) * 0.14;
      if (lift > 0.01) {
        outCtx.globalCompositeOperation = 'screen';
        outCtx.fillStyle = `rgba(255, 224, 180, ${lift})`;
        outCtx.fillRect(0, 0, w, h);
      }
      break;
    }

    case 'Fade to Black': {
      if (p < 0.5) {
        const darkAlpha = ease(p * 2);
        outCtx.drawImage(frameA, 0, 0, w, h);
        outCtx.fillStyle = `rgba(0, 0, 0, ${darkAlpha})`;
        outCtx.fillRect(0, 0, w, h);
      } else {
        const darkAlpha = 1 - ease((p - 0.5) * 2);
        outCtx.drawImage(frameB, 0, 0, w, h);
        outCtx.fillStyle = `rgba(0, 0, 0, ${darkAlpha})`;
        outCtx.fillRect(0, 0, w, h);
      }
      break;
    }

    case 'Fade to White': {
      if (p < 0.5) {
        const whiteAlpha = ease(p * 2);
        outCtx.drawImage(frameA, 0, 0, w, h);
        outCtx.fillStyle = `rgba(255, 255, 255, ${whiteAlpha})`;
        outCtx.fillRect(0, 0, w, h);
      } else {
        const whiteAlpha = 1 - ease((p - 0.5) * 2);
        outCtx.drawImage(frameB, 0, 0, w, h);
        outCtx.fillStyle = `rgba(255, 255, 255, ${whiteAlpha})`;
        outCtx.fillRect(0, 0, w, h);
      }
      break;
    }

    case 'Flash': {
      outCtx.drawImage(p < 0.45 ? frameA : frameB, 0, 0, w, h);
      const peak = Math.sin(p * Math.PI);
      const flashAlpha = Math.pow(peak, 0.7) * 0.92;
      outCtx.fillStyle = `rgba(255, 255, 250, ${flashAlpha})`;
      outCtx.fillRect(0, 0, w, h);
      break;
    }

    case 'Slide Left': {
      const offset = e * w;
      outCtx.drawImage(frameA, -offset, 0, w, h);
      outCtx.drawImage(frameB, w - offset, 0, w, h);
      break;
    }

    case 'Slide Right': {
      const offset = e * w;
      outCtx.drawImage(frameA, offset, 0, w, h);
      outCtx.drawImage(frameB, offset - w, 0, w, h);
      break;
    }

    case 'Slide Up': {
      const offset = e * h;
      outCtx.drawImage(frameA, 0, -offset, w, h);
      outCtx.drawImage(frameB, 0, h - offset, w, h);
      break;
    }

    case 'Slide Down': {
      const offset = e * h;
      outCtx.drawImage(frameA, 0, offset, w, h);
      outCtx.drawImage(frameB, 0, offset - h, w, h);
      break;
    }

    case 'Push': {
      // Smooth slight parallax push with seam shadow
      const offset = e * w;
      outCtx.drawImage(frameA, -offset * 0.85, 0, w, h);
      outCtx.fillStyle = `rgba(0, 0, 0, ${0.35 * e})`;
      outCtx.fillRect(0, 0, w - offset, h);
      outCtx.drawImage(frameB, w - offset, 0, w, h);
      break;
    }

    case 'Linear Wipe': {
      outCtx.drawImage(frameA, 0, 0, w, h);
      const splitX = e * w;
      outCtx.beginPath();
      outCtx.rect(0, 0, splitX, h);
      outCtx.clip();
      outCtx.drawImage(frameB, 0, 0, w, h);
      break;
    }

    case 'Circle Wipe': {
      outCtx.drawImage(frameA, 0, 0, w, h);
      const maxR = Math.hypot(w / 2, h / 2) + 2;
      outCtx.beginPath();
      outCtx.arc(w / 2, h / 2, e * maxR, 0, Math.PI * 2);
      outCtx.clip();
      outCtx.drawImage(frameB, 0, 0, w, h);
      break;
    }

    case 'Diagonal Wipe': {
      outCtx.drawImage(frameA, 0, 0, w, h);
      const sweep = e * (w + h) * 1.1;
      outCtx.beginPath();
      outCtx.moveTo(0, 0);
      outCtx.lineTo(sweep, 0);
      outCtx.lineTo(0, sweep);
      outCtx.closePath();
      outCtx.clip();
      outCtx.drawImage(frameB, 0, 0, w, h);
      break;
    }

    case 'Clock Wipe': {
      outCtx.drawImage(frameA, 0, 0, w, h);
      const r = Math.hypot(w, h);
      const startAngle = -Math.PI / 2;
      const endAngle = startAngle + e * Math.PI * 2;
      outCtx.beginPath();
      outCtx.moveTo(w / 2, h / 2);
      outCtx.arc(w / 2, h / 2, r, startAngle, endAngle, false);
      outCtx.closePath();
      outCtx.clip();
      outCtx.drawImage(frameB, 0, 0, w, h);
      break;
    }

    case 'Zoom In Transition': {
      const scaleA = 1 + e * 0.35;
      drawScaledCentered(outCtx, frameA, scaleA, w, h, 1);
      const scaleB = 1.25 - e * 0.25;
      drawScaledCentered(outCtx, frameB, scaleB, w, h, e);
      break;
    }

    case 'Zoom Out Transition': {
      // Base frameB fills canvas at >=1.0 scale, while frameA scales outward smoothly
      const scaleB = 1.2 - e * 0.2;
      drawScaledCentered(outCtx, frameB, scaleB, w, h, 1);
      const scaleA = 1 + e * 0.45;
      drawScaledCentered(outCtx, frameA, scaleA, w, h, 1 - e);
      break;
    }

    case 'Zoom Blur': {
      const intensity = Math.sin(p * Math.PI);
      const scaleA = 1 + e * 0.35;
      const scaleB = 1.25 - e * 0.25;
      drawScaledCentered(outCtx, frameA, scaleA, w, h, 1);
      if (intensity > 0.05) {
        for (let k = 1; k <= 3; k++) {
          drawScaledCentered(outCtx, frameA, scaleA + k * 0.04 * intensity, w, h, 0.22 * intensity * (1 - e));
        }
      }
      drawScaledCentered(outCtx, frameB, scaleB, w, h, e);
      if (intensity > 0.05) {
        for (let k = 1; k <= 3; k++) {
          drawScaledCentered(outCtx, frameB, scaleB + k * 0.04 * intensity, w, h, 0.22 * intensity * e);
        }
      }
      break;
    }

    case 'Zoom Through': {
      const scaleA = 1 + e * 0.65;
      const scaleB = 1.45 - e * 0.45;
      drawScaledCentered(outCtx, frameA, scaleA, w, h, 1);
      drawScaledCentered(outCtx, frameB, scaleB, w, h, Math.pow(e, 0.8));
      break;
    }

    case 'Whip Pan': {
      const offset = e * w;
      const streak = Math.sin(p * Math.PI);
      outCtx.drawImage(frameA, -offset, 0, w, h);
      outCtx.drawImage(frameB, w - offset, 0, w, h);
      if (streak > 0.05) {
        outCtx.globalAlpha = 0.28 * streak;
        outCtx.drawImage(frameA, -offset - w * 0.06, 0, w, h);
        outCtx.drawImage(frameB, w - offset + w * 0.06, 0, w, h);
      }
      break;
    }

    case 'Spin': {
      // Scale > hypot keeps rotated corners completely offscreen (zero black corners)
      const baseAngle = e * Math.PI * 0.5;
      const zoomBoost = 1 + Math.sin(p * Math.PI) * 1.1;
      outCtx.drawImage(frameB, 0, 0, w, h);
      outCtx.save();
      outCtx.globalAlpha = 1 - e;
      outCtx.translate(w / 2, h / 2);
      outCtx.rotate(baseAngle);
      outCtx.scale(zoomBoost, zoomBoost);
      outCtx.drawImage(frameA, -w / 2, -h / 2, w, h);
      outCtx.restore();
      break;
    }

    case 'Cube': {
      // Full-frame 3D horizontal fold across seam: A compresses left, B unfolds right
      const seam = (1 - e) * w;
      if (seam > 1) {
        outCtx.drawImage(frameA, 0, 0, w, h, 0, 0, seam, h);
        outCtx.fillStyle = `rgba(0, 0, 0, ${0.42 * e})`;
        outCtx.fillRect(0, 0, seam, h);
      }
      const bWidth = w - seam;
      if (bWidth > 1) {
        outCtx.drawImage(frameB, 0, 0, w, h, seam, 0, bWidth, h);
        outCtx.fillStyle = `rgba(0, 0, 0, ${0.42 * (1 - e)})`;
        outCtx.fillRect(seam, 0, bWidth, h);
      }
      break;
    }

    case 'Motion Blur': {
      const blur = Math.sin(p * Math.PI);
      outCtx.drawImage(frameA, 0, 0, w, h);
      const taps = 4;
      for (let i = 1; i <= taps; i++) {
        outCtx.globalAlpha = 0.16 * blur * (1 - e);
        outCtx.drawImage(frameA, -i * 18 * blur, 0, w, h);
      }
      outCtx.globalAlpha = e;
      outCtx.drawImage(frameB, 0, 0, w, h);
      for (let i = 1; i <= taps; i++) {
        outCtx.globalAlpha = 0.16 * blur * e;
        outCtx.drawImage(frameB, i * 18 * blur, 0, w, h);
      }
      break;
    }

    case 'Gaussian Blur': {
      const blurPx = Math.round(Math.sin(p * Math.PI) * Math.max(14, w * 0.025));
      const overshoot = 1 + Math.sin(p * Math.PI) * 0.05;
      if (blurPx > 0) {
        outCtx.filter = `blur(${blurPx}px)`;
      }
      drawScaledCentered(outCtx, frameA, overshoot, w, h, 1);
      outCtx.globalAlpha = e;
      drawScaledCentered(outCtx, frameB, overshoot, w, h, e);
      break;
    }

    case 'Focus Blur': {
      const peak = Math.sin(p * Math.PI);
      const blurPx = Math.round(peak * Math.max(18, w * 0.03));
      const scale = 1 + peak * 0.08;
      if (blurPx > 0) {
        outCtx.filter = `blur(${blurPx}px) brightness(${1 + peak * 0.25})`;
      }
      drawScaledCentered(outCtx, p < 0.5 ? frameA : frameB, scale, w, h, 1);
      if (p >= 0.35 && p <= 0.65) {
        const mix = (p - 0.35) / 0.3;
        outCtx.globalAlpha = mix;
        drawScaledCentered(outCtx, frameB, scale, w, h, mix);
      }
      break;
    }

    case 'Glitch': {
      const intensity = Math.sin(p * Math.PI);
      const base = p < 0.5 ? frameA : frameB;
      outCtx.drawImage(base, 0, 0, w, h);
      const bands = 10;
      const bandH = h / bands;
      for (let b = 0; b < bands; b++) {
        const pseudo = Math.sin((b + 1) * 19.37 + p * 43.1);
        const src = pseudo > (0.5 - p) * 1.4 ? frameB : frameA;
        const shiftX = Math.round(pseudo * intensity * w * 0.06);
        const sy = Math.floor(b * bandH);
        const sh = Math.ceil(bandH);
        // Draw base underneath band shift so edges never turn black
        outCtx.drawImage(src, 0, sy, w, sh, 0, sy, w, sh);
        outCtx.globalAlpha = 0.85;
        outCtx.drawImage(src, 0, sy, w, sh, shiftX, sy, w, sh);
        outCtx.globalAlpha = 1;
      }
      break;
    }

    case 'Pixelate': {
      const peak = Math.sin(p * Math.PI);
      const factor = 1 + Math.round(peak * 36);
      const active = p < 0.5 ? frameA : frameB;
      if (factor <= 1 || !scratchCanvas) {
        outCtx.drawImage(active, 0, 0, w, h);
      } else {
        const sw = Math.max(8, Math.floor(w / factor));
        const sh = Math.max(6, Math.floor(h / factor));
        if (scratchCanvas.width !== w || scratchCanvas.height !== h) {
          scratchCanvas.width = w;
          scratchCanvas.height = h;
        }
        const sctx = scratchCanvas.getContext('2d');
        if (sctx) {
          sctx.clearRect(0, 0, sw, sh);
          sctx.drawImage(active, 0, 0, sw, sh);
          outCtx.imageSmoothingEnabled = false;
          outCtx.drawImage(scratchCanvas, 0, 0, sw, sh, 0, 0, w, h);
          outCtx.imageSmoothingEnabled = true;
        } else {
          outCtx.drawImage(active, 0, 0, w, h);
        }
      }
      break;
    }

    case 'Split': {
      outCtx.drawImage(frameB, 0, 0, w, h);
      const halfW = w / 2;
      const shift = e * halfW;
      // Left half of frameA slides off left edge, right half slides off right edge
      outCtx.drawImage(frameA, 0, 0, halfW, h, -shift, 0, halfW, h);
      outCtx.drawImage(frameA, halfW, 0, halfW, h, halfW + shift, 0, halfW, h);
      break;
    }

    case 'Mask Reveal': {
      outCtx.drawImage(frameA, 0, 0, w, h);
      const rx = e * w * 1.1;
      const ry = e * h * 1.1;
      outCtx.beginPath();
      outCtx.moveTo(w / 2, h / 2 - ry);
      outCtx.lineTo(w / 2 + rx, h / 2);
      outCtx.lineTo(w / 2, h / 2 + ry);
      outCtx.lineTo(w / 2 - rx, h / 2);
      outCtx.closePath();
      outCtx.clip();
      outCtx.drawImage(frameB, 0, 0, w, h);
      break;
    }

    case 'Shatter': {
      outCtx.drawImage(frameB, 0, 0, w, h);
      const cols = 6;
      const rows = 4;
      const cw = w / cols;
      const ch = h / rows;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const idx = r * cols + c;
          const delay = ((idx * 7) % 11) / 28;
          const localP = Math.max(0, Math.min(1, (p - delay) / (1 - delay)));
          if (localP >= 1) continue;
          const dx = (c + 0.5 - cols / 2) * localP * w * 0.25;
          const dy = (r + 0.5 - rows / 2) * localP * h * 0.25 + localP * localP * h * 0.2;
          const tileScale = Math.max(0.1, 1 - localP * 0.35);
          outCtx.save();
          outCtx.globalAlpha = 1 - ease(localP);
          const cx = c * cw + cw / 2 + dx;
          const cy = r * ch + ch / 2 + dy;
          outCtx.translate(cx, cy);
          outCtx.rotate(((idx % 2 === 0 ? 1 : -1) * localP * 0.45));
          outCtx.scale(tileScale, tileScale);
          outCtx.drawImage(frameA, c * cw, r * ch, cw, ch, -cw / 2, -ch / 2, cw, ch);
          outCtx.restore();
        }
      }
      break;
    }

    case 'Mosaic': {
      outCtx.drawImage(frameA, 0, 0, w, h);
      const cols = 8;
      const rows = 5;
      const cw = w / cols;
      const ch = h / rows;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const threshold = ((c * 13 + r * 29) % (cols * rows)) / (cols * rows);
          if (e >= threshold) {
            const tileP = Math.min(1, (e - threshold) * 4);
            outCtx.globalAlpha = tileP;
            outCtx.drawImage(frameB, c * cw, r * ch, cw + 0.5, ch + 0.5, c * cw, r * ch, cw + 0.5, ch + 0.5);
          }
        }
      }
      break;
    }

    case 'Film Burn': {
      outCtx.drawImage(frameA, 0, 0, w, h);
      outCtx.globalAlpha = e;
      outCtx.drawImage(frameB, 0, 0, w, h);
      outCtx.globalAlpha = 1;
      const intensity = Math.sin(p * Math.PI);
      const gx = w * (0.2 + 0.6 * p);
      const grad = outCtx.createRadialGradient(gx, h * 0.4, w * 0.05, gx, h * 0.5, w * 0.85);
      grad.addColorStop(0, `rgba(255, 210, 120, ${0.85 * intensity})`);
      grad.addColorStop(0.45, `rgba(255, 95, 30, ${0.55 * intensity})`);
      grad.addColorStop(1, 'rgba(255, 40, 0, 0)');
      outCtx.globalCompositeOperation = 'screen';
      outCtx.fillStyle = grad;
      outCtx.fillRect(0, 0, w, h);
      break;
    }

    case 'Light Leak': {
      outCtx.drawImage(frameA, 0, 0, w, h);
      outCtx.globalAlpha = e;
      outCtx.drawImage(frameB, 0, 0, w, h);
      outCtx.globalAlpha = 1;
      const intensity = Math.sin(p * Math.PI);
      const grad = outCtx.createLinearGradient(w * (p - 0.3), 0, w * (p + 0.5), h);
      grad.addColorStop(0, 'rgba(255, 255, 255, 0)');
      grad.addColorStop(0.35, `rgba(255, 196, 110, ${0.65 * intensity})`);
      grad.addColorStop(0.65, `rgba(255, 130, 80, ${0.45 * intensity})`);
      grad.addColorStop(1, 'rgba(255, 255, 255, 0)');
      outCtx.globalCompositeOperation = 'screen';
      outCtx.fillStyle = grad;
      outCtx.fillRect(0, 0, w, h);
      break;
    }
  }

  outCtx.restore();
}

function drawScaledCentered(
  ctx: CanvasRenderingContext2D,
  source: HTMLCanvasElement,
  scale: number,
  w: number,
  h: number,
  alpha: number
): void {
  const dw = w * scale;
  const dh = h * scale;
  const dx = (w - dw) / 2;
  const dy = (h - dh) / 2;
  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
  ctx.drawImage(source, dx, dy, dw, dh);
  ctx.restore();
}
