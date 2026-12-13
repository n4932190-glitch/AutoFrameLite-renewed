export interface ImportedAudio {
  id: string;
  name: string;
  blob: Blob;
  url: string;
  durationSec: number;
  sizeBytes: number;
  format: 'MP3' | 'WAV' | 'M4A' | 'AAC' | 'OGG' | 'FLAC' | 'AUDIO';
  audioBuffer?: AudioBuffer;
}

export interface AudioSyncValidation {
  isValid: boolean;
  severity: 'ok' | 'warning' | 'error';
  audioDurationSec: number;
  videoDurationSec: number;
  differenceSec: number;
  statusLabel: string;
}

/**
 * Tolerance in seconds for minor container/encoder frame rounding.
 * Audio/script differences <= 1.5s are treated as synchronized without modifying the voiceover.
 */
export const AUDIO_SYNC_TOLERANCE_SEC = 1.5;

export function detectAudioFormat(
  filename: string,
  mimeType?: string
): 'MP3' | 'WAV' | 'M4A' | 'AAC' | 'OGG' | 'FLAC' | 'AUDIO' {
  const lowerName = filename.toLowerCase();
  const lowerMime = (mimeType || '').toLowerCase();

  if (lowerName.endsWith('.mp3') || lowerMime.includes('audio/mpeg') || lowerMime.includes('audio/mp3')) {
    return 'MP3';
  }
  if (lowerName.endsWith('.wav') || lowerMime.includes('audio/wav') || lowerMime.includes('audio/wave') || lowerMime.includes('audio/x-wav')) {
    return 'WAV';
  }
  if (lowerName.endsWith('.m4a') || lowerMime.includes('audio/m4a') || lowerMime.includes('audio/x-m4a') || lowerMime.includes('audio/mp4')) {
    return 'M4A';
  }
  if (lowerName.endsWith('.aac') || lowerMime.includes('audio/aac')) {
    return 'AAC';
  }
  if (lowerName.endsWith('.ogg') || lowerMime.includes('audio/ogg')) {
    return 'OGG';
  }
  if (lowerName.endsWith('.flac') || lowerMime.includes('audio/flac')) {
    return 'FLAC';
  }
  return 'AUDIO';
}

export function formatAudioDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00';
  const totalSecs = Math.round(seconds);
  const hours = Math.floor(totalSecs / 3600);
  const minutes = Math.floor((totalSecs % 3600) / 60);
  const secs = totalSecs % 60;

  const mm = minutes.toString().padStart(2, '0');
  const ss = secs.toString().padStart(2, '0');

  if (hours > 0) {
    const hh = hours.toString().padStart(2, '0');
    return `${hh}:${mm}:${ss}`;
  }
  return `${mm}:${ss}`;
}

/**
 * Validates audio vs timestamp script duration without shifting or trimming voiceover.
 * - Within tolerance (<= 1.5s): synchronized.
 * - Audio exceeds script by > 1.5s: error so voiceover is never silently cut off.
 * - Audio shorter than script by > 1.5s: error or clear mismatch warning?
 *   Reported as an error if mismatch is extreme or clear validation message so user aligns script & voiceover.
 */
export function validateAudioVideoSync(
  audioDurationSec: number,
  videoDurationSec: number,
  toleranceSec: number = AUDIO_SYNC_TOLERANCE_SEC
): AudioSyncValidation {
  const safeAudio = Math.max(0, audioDurationSec);
  const safeVideo = Math.max(0, videoDurationSec);
  const diff = safeAudio - safeVideo;
  const absDiff = Math.abs(diff);

  if (safeAudio <= 0) {
    return {
      isValid: false,
      severity: 'error',
      audioDurationSec: safeAudio,
      videoDurationSec: safeVideo,
      differenceSec: diff,
      statusLabel: 'Unable to read voiceover duration. Import a valid MP3, WAV, M4A, or AAC audio file.',
    };
  }

  if (safeVideo <= 0) {
    return {
      isValid: false,
      severity: 'warning',
      audioDurationSec: safeAudio,
      videoDurationSec: safeVideo,
      differenceSec: diff,
      statusLabel: `Voiceover loaded (${safeAudio.toFixed(1)}s). Waiting for valid timestamp script.`,
    };
  }

  if (absDiff <= toleranceSec) {
    return {
      isValid: true,
      severity: 'ok',
      audioDurationSec: safeAudio,
      videoDurationSec: safeVideo,
      differenceSec: diff,
      statusLabel: `Voiceover (${safeAudio.toFixed(1)}s) is synchronized with script timeline (${safeVideo.toFixed(1)}s).`,
    };
  }

  if (diff > toleranceSec) {
    return {
      isValid: false,
      severity: 'error',
      audioDurationSec: safeAudio,
      videoDurationSec: safeVideo,
      differenceSec: diff,
      statusLabel: `Audio/video mismatch: voiceover (${safeAudio.toFixed(1)}s) is ${diff.toFixed(1)}s longer than script (${safeVideo.toFixed(1)}s). Extend your script so the voiceover is not cut off.`,
    };
  }

  return {
    isValid: false,
    severity: 'error',
    audioDurationSec: safeAudio,
    videoDurationSec: safeVideo,
    differenceSec: diff,
    statusLabel: `Audio/video mismatch: voiceover (${safeAudio.toFixed(1)}s) is ${absDiff.toFixed(1)}s shorter than script (${safeVideo.toFixed(1)}s). Align your timestamp script or audio track.`,
  };
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export async function decodeAudioBlob(blob: Blob): Promise<{ audioBuffer: AudioBuffer; durationSec: number }> {
  if (typeof window === 'undefined') {
    throw new Error('Audio decoding is only supported in browser environments');
  }

  const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
  if (!AudioContextClass) {
    throw new Error('Web Audio API is not supported in this browser.');
  }

  const audioCtx = new AudioContextClass();
  try {
    const arrayBuffer = await blob.arrayBuffer();
    const audioBuffer = await audioCtx.decodeAudioData(arrayBuffer);
    return {
      audioBuffer,
      durationSec: audioBuffer.duration,
    };
  } finally {
    try {
      if (audioCtx.state !== 'closed') {
        await audioCtx.close();
      }
    } catch {}
  }
}

/**
 * Generates a realistic spoken-cadence ambient documentary sample audio track (18s default)
 * encoded as PCM 16-bit stereo WAV so users/tests can verify end-to-end audio sync immediately.
 */
export function generateSampleAudio(durationSec = 18): ImportedAudio {
  const sampleRate = 44100;
  const numChannels = 2;
  const totalSamples = Math.floor(sampleRate * durationSec);

  const byteRate = sampleRate * numChannels * 2;
  const blockAlign = numChannels * 2;
  const dataSize = totalSamples * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  writeString(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeString(view, 8, 'WAVE');
  writeString(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeString(view, 36, 'data');
  view.setUint32(40, dataSize, true);

  const chords = [
    [220.0, 261.63, 329.63, 392.0],  // Am7
    [174.61, 220.0, 261.63, 349.23], // Fmaj7
    [130.81, 196.0, 246.94, 329.63], // Cmaj7
    [146.83, 220.0, 293.66, 392.0],  // Dm11
  ];

  let offset = 44;
  const beatSec = 60 / 90;
  const noteDurationSec = beatSec / 2;

  for (let i = 0; i < totalSamples; i++) {
    const t = i / sampleRate;
    const chordIndex = Math.floor(t / (beatSec * 4)) % chords.length;
    const currentChord = chords[chordIndex];
    const noteIndex = Math.floor(t / noteDurationSec) % currentChord.length;
    const freq = currentChord[noteIndex];

    const noteTime = t % noteDurationSec;
    const envelope = Math.exp(-noteTime * 3.8);

    const fundamental = Math.sin(2 * Math.PI * freq * t);
    const harmonic2 = 0.25 * Math.sin(2 * Math.PI * freq * 2 * t);
    const pad = 0.22 * Math.sin(2 * Math.PI * (currentChord[0] / 2) * t);

    const fadeOut = t > durationSec - 0.6 ? Math.max(0, (durationSec - t) / 0.6) : 1.0;
    const fadeIn = t < 0.25 ? t / 0.25 : 1.0;

    const mixed = ((fundamental + harmonic2) * envelope * 0.4 + pad * 0.3) * fadeIn * fadeOut;

    const leftSample = Math.max(-1, Math.min(1, mixed * 0.9));
    const rightSample = Math.max(-1, Math.min(1, mixed * 0.9));

    view.setInt16(offset, Math.floor(leftSample * 32767), true);
    view.setInt16(offset + 2, Math.floor(rightSample * 32767), true);
    offset += 4;
  }

  const blob = new Blob([buffer], { type: 'audio/wav' });
  const url = URL.createObjectURL(blob);

  return {
    id: `sample_audio_${Date.now()}`,
    name: 'Documentary_Voiceover_Bed.wav',
    blob,
    url,
    durationSec,
    sizeBytes: blob.size,
    format: 'WAV',
  };
}

function writeString(view: DataView, offset: number, str: string) {
  for (let i = 0; i < str.length; i++) {
    view.setUint8(offset + i, str.charCodeAt(i));
  }
}
