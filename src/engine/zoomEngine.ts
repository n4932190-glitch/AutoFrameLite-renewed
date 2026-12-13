export type ZoomDirection = 'ZOOM_IN' | 'ZOOM_OUT';

export type ZoomFocus =
  | 'Centre'
  | 'Left Centre'
  | 'Right Centre'
  | 'Upper Centre'
  | 'Upper Left'
  | 'Upper Right'
  | 'Lower Left'
  | 'Lower Right';

export interface ZoomSpec {
  patternIndex: number; // 1-16
  direction: ZoomDirection;
  focus: ZoomFocus;
  focusX: number; // 0 = left edge, 0.5 = center, 1 = right edge
  focusY: number; // 0 = top edge, 0.5 = center, 1 = bottom edge
}

export const MIN_ZOOM = 1.0;
export const MAX_ZOOM = 1.25;

const FOCUS_COORDS: Record<ZoomFocus, { x: number; y: number }> = {
  'Centre': { x: 0.5, y: 0.5 },
  'Left Centre': { x: 0.0, y: 0.5 },
  'Right Centre': { x: 1.0, y: 0.5 },
  'Upper Centre': { x: 0.5, y: 0.0 },
  'Upper Left': { x: 0.0, y: 0.0 },
  'Upper Right': { x: 1.0, y: 0.0 },
  'Lower Left': { x: 0.0, y: 1.0 },
  'Lower Right': { x: 1.0, y: 1.0 },
};

const PATTERN_16: ReadonlyArray<{ direction: ZoomDirection; focus: ZoomFocus }> = [
  { direction: 'ZOOM_IN', focus: 'Centre' },        // Image 1
  { direction: 'ZOOM_OUT', focus: 'Centre' },       // Image 2
  { direction: 'ZOOM_IN', focus: 'Left Centre' },   // Image 3
  { direction: 'ZOOM_OUT', focus: 'Left Centre' },  // Image 4
  { direction: 'ZOOM_IN', focus: 'Right Centre' },  // Image 5
  { direction: 'ZOOM_OUT', focus: 'Right Centre' }, // Image 6
  { direction: 'ZOOM_IN', focus: 'Upper Centre' },  // Image 7
  { direction: 'ZOOM_OUT', focus: 'Upper Centre' }, // Image 8
  { direction: 'ZOOM_IN', focus: 'Upper Left' },    // Image 9
  { direction: 'ZOOM_OUT', focus: 'Upper Left' },   // Image 10
  { direction: 'ZOOM_IN', focus: 'Upper Right' },   // Image 11
  { direction: 'ZOOM_OUT', focus: 'Upper Right' },  // Image 12
  { direction: 'ZOOM_IN', focus: 'Lower Left' },    // Image 13
  { direction: 'ZOOM_OUT', focus: 'Lower Left' },   // Image 14
  { direction: 'ZOOM_IN', focus: 'Lower Right' },   // Image 15
  { direction: 'ZOOM_OUT', focus: 'Lower Right' },  // Image 16
];

/**
 * Returns the repeating 16-image zoom pattern spec for a 0-based segment index.
 * Pattern repeats from Image 17 (index 16) onward.
 */
export function getZoomSpecForSegment(segmentIndex: number): ZoomSpec {
  const safeIndex = Math.max(0, Math.floor(segmentIndex));
  const slot = safeIndex % 16;
  const entry = PATTERN_16[slot];
  const coords = FOCUS_COORDS[entry.focus];
  return {
    patternIndex: slot + 1,
    direction: entry.direction,
    focus: entry.focus,
    focusX: coords.x,
    focusY: coords.y,
  };
}

/**
 * Smooth sine ease-in-out curve for documentary camera movement
 */
export function easeInOutSine(t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  return 0.5 - 0.5 * Math.cos(Math.PI * clamped);
}

/**
 * Computes the exact zoom scale (1.00x - 1.25x) for a given progress [0..1] and segment index.
 * Shared identically between Preview and Final MP4 Export.
 */
export function calculateSmartZoomScale(progress: number, segmentIndex: number): number {
  const spec = getZoomSpecForSegment(segmentIndex);
  const eased = easeInOutSine(progress);
  if (spec.direction === 'ZOOM_IN') {
    return MIN_ZOOM + (MAX_ZOOM - MIN_ZOOM) * eased;
  }
  return MAX_ZOOM - (MAX_ZOOM - MIN_ZOOM) * eased;
}

export interface DrawRect {
  x: number;
  y: number;
  width: number;
  height: number;
  scale: number;
  spec: ZoomSpec;
}

/**
 * Computes full-bleed cover-fit destination rectangle anchored on the segment's focus point.
 * Mathematically guarantees zero black borders or empty areas at every zoom factor >= 1.00:
 * drawX <= 0, drawX + drawWidth >= frameWidth,
 * drawY <= 0, drawY + drawHeight >= frameHeight.
 */
export function calculateSmartZoomRect(
  imgWidth: number,
  imgHeight: number,
  frameWidth: number,
  frameHeight: number,
  progress: number,
  segmentIndex: number
): DrawRect {
  const spec = getZoomSpecForSegment(segmentIndex);
  const zoomScale = calculateSmartZoomScale(progress, segmentIndex);

  if (imgWidth <= 0 || imgHeight <= 0 || frameWidth <= 0 || frameHeight <= 0) {
    return { x: 0, y: 0, width: frameWidth, height: frameHeight, scale: zoomScale, spec };
  }

  // Cover-fit scale eliminates black borders for any image aspect ratio
  const coverScale = Math.max(frameWidth / imgWidth, frameHeight / imgHeight);
  const drawWidth = imgWidth * coverScale * zoomScale;
  const drawHeight = imgHeight * coverScale * zoomScale;

  // Pivot around normalized focus point (fx, fy)
  // Because drawWidth >= frameWidth and fx in [0, 1], x is always in [frameWidth - drawWidth, 0]
  const rawX = spec.focusX * (frameWidth - drawWidth);
  const rawY = spec.focusY * (frameHeight - drawHeight);

  const minX = frameWidth - drawWidth;
  const minY = frameHeight - drawHeight;
  const x = Math.max(minX, Math.min(0, rawX));
  const y = Math.max(minY, Math.min(0, rawY));

  return {
    x,
    y,
    width: drawWidth,
    height: drawHeight,
    scale: zoomScale,
    spec,
  };
}

/**
 * Renders a single image frame with the Smart Camera Zoom Engine onto a 2D canvas.
 */
export function drawSmartZoomFrame(
  ctx: CanvasRenderingContext2D,
  img: CanvasImageSource & { width: number; height: number; naturalWidth?: number; naturalHeight?: number },
  frameWidth: number,
  frameHeight: number,
  progress: number,
  segmentIndex: number
): void {
  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;
  const rect = calculateSmartZoomRect(iw, ih, frameWidth, frameHeight, progress, segmentIndex);

  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, rect.x, rect.y, rect.width, rect.height);
  ctx.restore();
}
