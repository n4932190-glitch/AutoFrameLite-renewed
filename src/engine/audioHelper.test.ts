import test from 'node:test';
import assert from 'node:assert/strict';
import {
  detectAudioFormat,
  formatAudioDuration,
  validateAudioVideoSync,
  formatFileSize,
} from './audioHelper';

test('detectAudioFormat detects MP3, WAV, M4A, AAC, OGG, FLAC', () => {
  assert.equal(detectAudioFormat('narration.mp3'), 'MP3');
  assert.equal(detectAudioFormat('voiceover.wav'), 'WAV');
  assert.equal(detectAudioFormat('doc_audio.m4a'), 'M4A');
  assert.equal(detectAudioFormat('clip.aac'), 'AAC');
  assert.equal(detectAudioFormat('track.ogg'), 'OGG');
  assert.equal(detectAudioFormat('track.flac'), 'FLAC');
});

test('formatAudioDuration formats seconds to MM:SS and HH:MM:SS', () => {
  assert.equal(formatAudioDuration(0), '00:00');
  assert.equal(formatAudioDuration(18), '00:18');
  assert.equal(formatAudioDuration(65), '01:05');
  assert.equal(formatAudioDuration(3661), '01:01:01');
});

test('validateAudioVideoSync accepts matching audio/script durations within tolerance', () => {
  const exact = validateAudioVideoSync(18.0, 18.0);
  assert.equal(exact.isValid, true);
  assert.equal(exact.severity, 'ok');

  const close = validateAudioVideoSync(18.8, 18.0);
  assert.equal(close.isValid, true);
  assert.equal(close.severity, 'ok');
});

test('validateAudioVideoSync flags longer or shorter voiceovers clearly without silently trimming', () => {
  const longer = validateAudioVideoSync(25.0, 18.0);
  assert.equal(longer.isValid, false);
  assert.equal(longer.severity, 'error');
  assert.match(longer.statusLabel, /7\.0s longer/);

  const shorter = validateAudioVideoSync(10.0, 18.0);
  assert.equal(shorter.isValid, false);
  assert.equal(shorter.severity, 'error');
  assert.match(shorter.statusLabel, /8\.0s shorter/);
});

test('formatFileSize formats readable byte labels', () => {
  assert.equal(formatFileSize(500), '500 B');
  assert.equal(formatFileSize(2048), '2.0 KB');
  assert.equal(formatFileSize(3.5 * 1024 * 1024), '3.5 MB');
});
