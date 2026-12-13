import test from 'node:test';
import assert from 'node:assert/strict';
import { Muxer, ArrayBufferTarget } from 'mp4-muxer';
import {
  EXPORT_RESOLUTIONS,
  EXPORT_FPS_OPTIONS,
  DEFAULT_RESOLUTION_ID,
  DEFAULT_FPS,
  normalizeExportSettings,
  getResolutionSpec,
  getH264CandidatesForSettings,
  inspectMp4Container,
  checkDeviceExportCompatibility,
} from './videoRenderer';

test('Export defaults and all 5 resolutions + 4 FPS options match spec', () => {
  assert.equal(DEFAULT_RESOLUTION_ID, '1080p');
  assert.equal(DEFAULT_FPS, 30);

  assert.deepEqual(
    EXPORT_RESOLUTIONS.map((r) => [r.id, r.width, r.height]),
    [
      ['480p', 854, 480],
      ['720p', 1280, 720],
      ['1080p', 1920, 1080],
      ['2K', 2560, 1440],
      ['4K', 3840, 2160],
    ]
  );

  assert.deepEqual([...EXPORT_FPS_OPTIONS], [24, 25, 30, 60]);
});

test('normalizeExportSettings handles valid and invalid persisted values safely', () => {
  assert.deepEqual(normalizeExportSettings(null, null), { resolutionId: '1080p', fps: 30 });
  assert.deepEqual(normalizeExportSettings('bad', 99), { resolutionId: '1080p', fps: 30 });
  assert.deepEqual(normalizeExportSettings('4K', 60), { resolutionId: '4K', fps: 60 });
  assert.deepEqual(normalizeExportSettings('480p', 24), { resolutionId: '480p', fps: 24 });
});

test('H.264 encoder candidates prioritize hardware acceleration and never substitute resolution/FPS', () => {
  for (const res of EXPORT_RESOLUTIONS) {
    for (const fps of EXPORT_FPS_OPTIONS) {
      const candidates = getH264CandidatesForSettings(res.id, fps);
      assert.ok(candidates.length > 0);
      assert.equal(candidates[0].hardwareAcceleration, 'prefer-hardware');
      for (const c of candidates) {
        assert.equal(c.width, res.width);
        assert.equal(c.height, res.height);
        assert.equal(c.fps, fps);
        assert.equal(c.muxerCodec, 'avc');
      }
    }
  }
});

test('checkDeviceExportCompatibility fails explicitly rather than silently downgrading in headless Node', async () => {
  const report = await checkDeviceExportCompatibility({ resolutionId: '4K', fps: 60 });
  assert.equal(report.supported, false);
  assert.deepEqual(report.requested, { resolutionId: '4K', fps: 60 });
  assert.ok(report.warningMessage && report.warningMessage.length > 10);
});

test('inspectMp4Container verifies exact width, height, FPS, video, and audio tracks from muxed MP4 bytes', () => {
  const spec = getResolutionSpec('2K');
  const fps = 60;
  const durationSec = 2;
  const totalFrames = durationSec * fps;

  const muxer = new Muxer({
    target: new ArrayBufferTarget(),
    video: { codec: 'avc', width: spec.width, height: spec.height },
    audio: { codec: 'aac', numberOfChannels: 2, sampleRate: 48000 },
    fastStart: 'in-memory',
  });

  const frameUs = Math.round(1_000_000 / fps);
  const dummyKeyFrame = new Uint8Array([0x00, 0x00, 0x00, 0x02, 0x65, 0x88]);
  const dummyDelta = new Uint8Array([0x00, 0x00, 0x00, 0x02, 0x41, 0x9a]);

  for (let i = 0; i < totalFrames; i++) {
    muxer.addVideoChunkRaw(
      i % 30 === 0 ? dummyKeyFrame : dummyDelta,
      i % 30 === 0 ? 'key' : 'delta',
      i * frameUs,
      frameUs,
      i === 0
        ? {
            decoderConfig: {
              codec: 'avc1.640033',
              description: new Uint8Array([
                0x01, 0x64, 0x00, 0x33, 0xff, 0xe1, 0x00, 0x04, 0x67, 0x64, 0x00, 0x33, 0x01, 0x00,
                0x04, 0x68, 0xee, 0x3c, 0x80,
              ]),
            },
          }
        : undefined
    );
  }

  // Minimal AAC chunk
  muxer.addAudioChunkRaw(
    new Uint8Array([0x21, 0x10, 0x04, 0x60]),
    'key',
    0,
    Math.round((1024 / 48000) * 1_000_000),
    {
      decoderConfig: {
        codec: 'mp4a.40.2',
        numberOfChannels: 2,
        sampleRate: 48000,
        description: new Uint8Array([0x11, 0x90]),
      },
    }
  );

  muxer.finalize();

  const inspected = inspectMp4Container(muxer.target.buffer);
  assert.equal(inspected.isIsoMp4, true);
  assert.equal(inspected.hasVideo, true);
  assert.equal(inspected.hasAudio, true);
  assert.equal(inspected.width, 2560);
  assert.equal(inspected.height, 1440);
  assert.equal(Math.round(inspected.fps), 60);
  assert.equal(inspected.videoSampleCount, totalFrames);
  assert.ok(Math.abs(inspected.durationSec - durationSec) < 0.05);
});
