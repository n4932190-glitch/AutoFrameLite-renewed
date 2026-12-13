import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getZoomSpecForSegment,
  calculateSmartZoomScale,
  calculateSmartZoomRect,
  MIN_ZOOM,
  MAX_ZOOM,
} from './zoomEngine';

const EXPECTED_16_PATTERN = [
  ['ZOOM_IN', 'Centre'],
  ['ZOOM_OUT', 'Centre'],
  ['ZOOM_IN', 'Left Centre'],
  ['ZOOM_OUT', 'Left Centre'],
  ['ZOOM_IN', 'Right Centre'],
  ['ZOOM_OUT', 'Right Centre'],
  ['ZOOM_IN', 'Upper Centre'],
  ['ZOOM_OUT', 'Upper Centre'],
  ['ZOOM_IN', 'Upper Left'],
  ['ZOOM_OUT', 'Upper Left'],
  ['ZOOM_IN', 'Upper Right'],
  ['ZOOM_OUT', 'Upper Right'],
  ['ZOOM_IN', 'Lower Left'],
  ['ZOOM_OUT', 'Lower Left'],
  ['ZOOM_IN', 'Lower Right'],
  ['ZOOM_OUT', 'Lower Right'],
] as const;

test('Smart Camera Zoom Engine matches exact 16-image pattern and repeats from Image 17', () => {
  for (let i = 0; i < 36; i++) {
    const spec = getZoomSpecForSegment(i);
    const expected = EXPECTED_16_PATTERN[i % 16];
    assert.equal(spec.patternIndex, (i % 16) + 1);
    assert.equal(spec.direction, expected[0], `Segment ${i + 1} direction mismatch`);
    assert.equal(spec.focus, expected[1], `Segment ${i + 1} focus mismatch`);
  }
});

test('Zoom scale animates smoothly between 1.00x and 1.25x', () => {
  // Segment 0: Zoom In Centre
  assert.equal(calculateSmartZoomScale(0, 0), MIN_ZOOM);
  assert.equal(calculateSmartZoomScale(1, 0), MAX_ZOOM);
  const midIn = calculateSmartZoomScale(0.5, 0);
  assert.ok(midIn > MIN_ZOOM && midIn < MAX_ZOOM);

  // Segment 1: Zoom Out Centre
  assert.equal(calculateSmartZoomScale(0, 1), MAX_ZOOM);
  assert.equal(calculateSmartZoomScale(1, 1), MIN_ZOOM);
  const midOut = calculateSmartZoomScale(0.5, 1);
  assert.ok(midOut > MIN_ZOOM && midOut < MAX_ZOOM);
});

test('Smart zoom rectangle never leaves black borders for any aspect ratio across all 16 patterns', () => {
  const imageAspects: Array<[number, number]> = [
    [1920, 1080], // 16:9
    [1080, 1920], // 9:16 portrait
    [1000, 1000], // 1:1 square
    [2560, 1080], // ultrawide
  ];
  const frameW = 1920;
  const frameH = 1080;

  for (const [iw, ih] of imageAspects) {
    for (let seg = 0; seg < 16; seg++) {
      for (const prog of [0, 0.25, 0.5, 0.75, 1]) {
        const rect = calculateSmartZoomRect(iw, ih, frameW, frameH, prog, seg);
        assert.ok(rect.x <= 0.001, `Left gap detected: x=${rect.x} on seg=${seg}`);
        assert.ok(rect.y <= 0.001, `Top gap detected: y=${rect.y} on seg=${seg}`);
        assert.ok(rect.x + rect.width >= frameW - 0.001, `Right gap detected on seg=${seg}`);
        assert.ok(rect.y + rect.height >= frameH - 0.001, `Bottom gap detected on seg=${seg}`);
      }
    }
  }
});
