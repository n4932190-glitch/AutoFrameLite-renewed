import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseTimestampToSeconds,
  formatSecondsToTimestamp,
  matchImageLabel,
  parseTimestampScript,
  ImportedImage,
} from './parser';

test('parseTimestampToSeconds parses HH:MM:SS, MM:SS, and fractions', () => {
  assert.equal(parseTimestampToSeconds('00:00:00'), 0);
  assert.equal(parseTimestampToSeconds('00:00:05'), 5);
  assert.equal(parseTimestampToSeconds('01:02:03'), 3723);
  assert.equal(parseTimestampToSeconds('00:05'), 5);
  assert.equal(parseTimestampToSeconds('1:30'), 90);
  assert.equal(parseTimestampToSeconds('00:05.5'), 5.5);
  assert.equal(parseTimestampToSeconds('invalid'), null);
  assert.equal(parseTimestampToSeconds('00:65:00'), null);
});

test('formatSecondsToTimestamp formats cleanly', () => {
  assert.equal(formatSecondsToTimestamp(5), '00:05');
  assert.equal(formatSecondsToTimestamp(5, true), '00:00:05');
  assert.equal(formatSecondsToTimestamp(3723), '01:02:03');
});

const mockImages: ImportedImage[] = [
  { id: 'img-1', name: 'opening_shot.jpg', url: 'blob:1', index: 1 },
  { id: 'img-2', name: 'ancient_ruins.png', url: 'blob:2', index: 2 },
  { id: 'img-3', name: 'archive_map.jpg', url: 'blob:3', index: 3 },
  { id: 'img-4', name: 'closing_vista.jpg', url: 'blob:4', index: 4 },
];

test('matchImageLabel preserves imported order and matches filenames', () => {
  assert.equal(matchImageLabel('Image 1', mockImages)?.id, 'img-1');
  assert.equal(matchImageLabel('Image 4', mockImages)?.id, 'img-4');
  assert.equal(matchImageLabel('ancient_ruins.png', mockImages)?.id, 'img-2');
  assert.equal(matchImageLabel('archive_map', mockImages)?.id, 'img-3');
  assert.equal(matchImageLabel('Image 5', mockImages), null);
});

test('parseTimestampScript parses valid documentary script cleanly', () => {
  const script = `00:00:00 - 00:00:05 | Image 1
00:00:05 - 00:00:09 | Image 2
00:00:09 - 00:00:14 | Image 3
00:00:14 - 00:00:18 | Image 4`;
  const result = parseTimestampScript(script, mockImages);
  assert.equal(result.isValid, true);
  assert.equal(result.errors.length, 0);
  assert.equal(result.segments.length, 4);
  assert.equal(result.totalDurationSec, 18);
});

test('parseTimestampScript validates missing images and duplicate references', () => {
  const script = `00:00:00 - 00:00:05 | Image 1
00:00:05 - 00:00:09 | Image 1
00:00:09 - 00:00:14 | Image 99`;
  const result = parseTimestampScript(script, mockImages);
  assert.equal(result.isValid, false);
  assert.ok(result.errors.some((e) => e.includes('Duplicate image reference')));
  assert.ok(result.errors.some((e) => e.includes('is missing')));
});

test('parseTimestampScript validates overlapping intervals and timing gaps', () => {
  const overlapScript = `00:00:00 - 00:00:06 | Image 1
00:00:05 - 00:00:10 | Image 2`;
  const overlap = parseTimestampScript(overlapScript, mockImages);
  assert.equal(overlap.isValid, false);
  assert.ok(overlap.errors.some((e) => e.includes('Overlap')));

  const gapScript = `00:00:00 - 00:00:03 | Image 1
00:00:05 - 00:00:09 | Image 2`;
  const gap = parseTimestampScript(gapScript, mockImages);
  assert.equal(gap.isValid, false);
  assert.ok(gap.errors.some((e) => e.includes('Timing gap')));

  const lateStartScript = `00:00:02 - 00:00:05 | Image 1
00:00:05 - 00:00:09 | Image 2`;
  const late = parseTimestampScript(lateStartScript, mockImages);
  assert.equal(late.isValid, false);
  assert.ok(late.errors.some((e) => e.includes('must start at 00:00:00')));
});
