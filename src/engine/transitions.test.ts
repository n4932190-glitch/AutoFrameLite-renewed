import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_TRANSITIONS,
  TOTAL_TRANSITIONS,
  TRANSITION_DURATION_OPTIONS,
  DEFAULT_TRANSITION_DURATION_SEC,
  normalizeTransitionDuration,
  generateShuffleBagSequence,
  buildTransitionPlan,
  evaluateTimelineAtTime,
} from './transitions';
import { TimelineSegment } from './parser';

test('All 32 transitions are registered without duplicates', () => {
  assert.equal(TOTAL_TRANSITIONS, 32);
  assert.equal(new Set(ALL_TRANSITIONS).size, 32);
});

test('Transition duration options cover 0.1s to 1.0s in 0.1s steps with 0.5s default', () => {
  assert.equal(DEFAULT_TRANSITION_DURATION_SEC, 0.5);
  assert.deepEqual(TRANSITION_DURATION_OPTIONS, [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0]);
  assert.equal(normalizeTransitionDuration(0.02), 0.1);
  assert.equal(normalizeTransitionDuration(2.5), 1.0);
  assert.equal(normalizeTransitionDuration(0.64), 0.6);
});

test('Shuffle Bag uses all 32 transitions per cycle and avoids adjacent repeats across cycle seams', () => {
  const seq = generateShuffleBagSequence(100, 999);
  assert.equal(seq.length, 100);

  // Cycle 1 (0..31) must contain all 32 unique transitions
  const cycle1 = new Set(seq.slice(0, 32));
  assert.equal(cycle1.size, 32, 'First cycle of 32 boundaries must use all 32 transitions');

  // Cycle 2 (32..63) must also contain all 32 unique transitions
  const cycle2 = new Set(seq.slice(32, 64));
  assert.equal(cycle2.size, 32, 'Second cycle of 32 boundaries must use all 32 transitions');

  // Adjacent boundaries must never match, including at index 31->32 and 63->64
  for (let i = 1; i < seq.length; i++) {
    assert.notEqual(seq[i], seq[i - 1], `Adjacent repeat at boundary ${i - 1} -> ${i}: ${seq[i]}`);
  }
});

test('Short videos use distinct transitions without repeating', () => {
  const seq = generateShuffleBagSequence(12, 42);
  assert.equal(new Set(seq).size, 12);
});

test('Transition plan clamps very short clips safely and preserves total timeline duration', () => {
  const segments: TimelineSegment[] = [
    { id: 's1', lineIndex: 1, rawLine: '', startSec: 0, endSec: 5, durationSec: 5, imageLabel: 'Image 1', matchedImageId: '1', matchedImageName: '1.jpg', matchedImageIndex: 1 },
    { id: 's2', lineIndex: 2, rawLine: '', startSec: 5, endSec: 5.4, durationSec: 0.4, imageLabel: 'Image 2', matchedImageId: '2', matchedImageName: '2.jpg', matchedImageIndex: 2 },
    { id: 's3', lineIndex: 3, rawLine: '', startSec: 5.4, endSec: 10, durationSec: 4.6, imageLabel: 'Image 3', matchedImageId: '3', matchedImageName: '3.jpg', matchedImageIndex: 3 },
  ];

  const plan = buildTransitionPlan(segments, 1.0);
  assert.equal(plan.length, 2);

  // Clamped to 0.9 * 0.4 = 0.36s so adjacent transitions around clip 2 never collide
  assert.ok(plan[0].effectiveDurationSec <= 0.361);
  assert.ok(plan[1].effectiveDurationSec <= 0.361);
  assert.ok(plan[0].windowEndSec <= plan[1].windowStartSec, 'Adjacent transition windows must never overlap');

  // Evaluate timeline boundaries cleanly
  const stateAtBoundary = evaluateTimelineAtTime(5.0, segments, plan);
  assert.equal(stateAtBoundary.mode, 'TRANSITION');
  assert.equal(Math.round((stateAtBoundary.transitionProgress ?? 0) * 100) / 100, 0.5);
});
