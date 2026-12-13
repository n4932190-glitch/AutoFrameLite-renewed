export interface ImportedImage {
  id: string;
  name: string;
  url: string;
  index: number; // 1-based order
  width?: number;
  height?: number;
}

export interface TimelineSegment {
  id: string;
  lineIndex: number;
  rawLine: string;
  startSec: number;
  endSec: number;
  durationSec: number;
  imageLabel: string;
  matchedImageId: string | null;
  matchedImageName: string | null;
  matchedImageIndex: number | null;
}

export interface ParseResult {
  segments: TimelineSegment[];
  errors: string[];
  totalDurationSec: number;
  matchedCount: number;
  totalImagesCount: number;
  isValid: boolean;
}

/**
 * Parses timestamp strings such as:
 * - HH:MM:SS (e.g. "00:00:05", "01:23:45")
 * - MM:SS (e.g. "00:05", "1:30")
 * - Optional fractions (e.g. "00:05.5", "1:30,2")
 */
export function parseTimestampToSeconds(raw: string): number | null {
  if (!raw) return null;
  const clean = raw.trim().replace(',', '.');
  const parts = clean.split(':');

  if (parts.length === 3) {
    if (!/^\d+$/.test(parts[0]) || !/^\d+$/.test(parts[1]) || !/^\d+(\.\d+)?$/.test(parts[2])) {
      return null;
    }
    const hours = parseInt(parts[0], 10);
    const minutes = parseInt(parts[1], 10);
    const seconds = parseFloat(parts[2]);
    if (isNaN(hours) || isNaN(minutes) || isNaN(seconds)) return null;
    if (minutes < 0 || minutes >= 60 || seconds < 0 || seconds >= 60 || hours < 0) return null;
    return hours * 3600 + minutes * 60 + seconds;
  } else if (parts.length === 2) {
    if (!/^\d+$/.test(parts[0]) || !/^\d+(\.\d+)?$/.test(parts[1])) {
      return null;
    }
    const minutes = parseInt(parts[0], 10);
    const seconds = parseFloat(parts[1]);
    if (isNaN(minutes) || isNaN(seconds)) return null;
    if (seconds < 0 || seconds >= 60 || minutes < 0) return null;
    return minutes * 60 + seconds;
  }
  return null;
}

/**
 * Formats seconds into HH:MM:SS or MM:SS for display
 */
export function formatSecondsToTimestamp(totalSec: number, alwaysIncludeHours = false): string {
  const rounded = Math.max(0, Math.round(totalSec));
  const h = Math.floor(rounded / 3600);
  const m = Math.floor((rounded % 3600) / 60);
  const s = rounded % 60;
  const pad = (n: number) => n.toString().padStart(2, '0');
  if (h > 0 || alwaysIncludeHours) {
    return `${pad(h)}:${pad(m)}:${pad(s)}`;
  }
  return `${pad(m)}:${pad(s)}`;
}

/**
 * Match a script image label to an imported image:
 * 1. Exact filename match (case-insensitive, with or without extension)
 * 2. "Image X", "Img X", "#X", or direct number "X" matching 1-based imported order
 */
export function matchImageLabel(
  label: string,
  images: ImportedImage[]
): ImportedImage | null {
  const trimmed = label.trim();
  if (!trimmed || images.length === 0) return null;

  const lowerLabel = trimmed.toLowerCase();
  for (const img of images) {
    const imgLower = img.name.toLowerCase();
    const nameWithoutExt = imgLower.replace(/\.[^/.]+$/, '');
    if (imgLower === lowerLabel || nameWithoutExt === lowerLabel) {
      return img;
    }
  }

  const numberMatch = trimmed.match(/^(?:image|img|pic|picture)?\s*#?\s*(\d+)$/i);
  if (numberMatch && numberMatch[1]) {
    const idx = parseInt(numberMatch[1], 10);
    const foundByIndex = images.find((img) => img.index === idx);
    if (foundByIndex) return foundByIndex;
    if (idx >= 1 && idx <= images.length) {
      return images[idx - 1];
    }
  }

  return null;
}

/**
 * Parses and strictly validates the multiline timestamp script.
 * Does NOT silently alter timestamps or fix errors.
 * Validates:
 * - Missing images
 * - Duplicate image references
 * - Invalid timestamps / unrecognized lines
 * - End time <= start time
 * - Overlapping intervals
 * - Timing errors (timeline must start at 00:00:00 and be continuous without black-frame gaps)
 */
export function parseTimestampScript(
  scriptText: string,
  images: ImportedImage[]
): ParseResult {
  const lines = scriptText.split('\n');
  const segments: TimelineSegment[] = [];
  const errors: string[] = [];

  const nonEmptyLines = lines
    .map((line, idx) => ({ raw: line, lineIndex: idx + 1 }))
    .filter((item) => item.raw.trim().length > 0 && !item.raw.trim().startsWith('#'));

  if (nonEmptyLines.length === 0) {
    return {
      segments: [],
      errors: ['Timestamp script is empty. Paste lines in format: 00:00:00 - 00:00:05 | Image 1'],
      totalDurationSec: 0,
      matchedCount: 0,
      totalImagesCount: images.length,
      isValid: false,
    };
  }

  const seenImageIds = new Map<string, number>();

  for (const { raw, lineIndex } of nonEmptyLines) {
    const line = raw.trim();

    let timePart = '';
    let labelPart = '';

    if (line.includes('|')) {
      const parts = line.split('|');
      if (parts.length > 2) {
        errors.push(`Line ${lineIndex}: Too many "|" separators in "${line}".`);
        continue;
      }
      timePart = parts[0].trim();
      labelPart = parts[1].trim();
    } else {
      errors.push(`Line ${lineIndex}: Invalid format "${line}". Use "00:00:00 - 00:00:05 | Image 1".`);
      continue;
    }

    if (!labelPart) {
      errors.push(`Line ${lineIndex}: Missing image reference after "|" for "${timePart}".`);
      continue;
    }

    const timeSplit = timePart.split(/\s*(?:-|–|—|->|\bto\b)\s*/);
    if (timeSplit.length !== 2) {
      errors.push(`Line ${lineIndex}: Invalid timestamp range "${timePart}". Expected "START - END".`);
      continue;
    }

    const startSec = parseTimestampToSeconds(timeSplit[0]);
    const endSec = parseTimestampToSeconds(timeSplit[1]);

    if (startSec === null) {
      errors.push(`Line ${lineIndex}: Invalid start timestamp "${timeSplit[0]}". Use HH:MM:SS or MM:SS.`);
      continue;
    }

    if (endSec === null) {
      errors.push(`Line ${lineIndex}: Invalid end timestamp "${timeSplit[1]}". Use HH:MM:SS or MM:SS.`);
      continue;
    }

    if (endSec <= startSec) {
      errors.push(
        `Line ${lineIndex}: End time (${formatSecondsToTimestamp(endSec, true)}) must be after start time (${formatSecondsToTimestamp(startSec, true)}).`
      );
      continue;
    }

    const matched = matchImageLabel(labelPart, images);
    if (!matched) {
      if (images.length === 0) {
        errors.push(`Line ${lineIndex}: No images imported yet to match "${labelPart}".`);
      } else {
        errors.push(`Line ${lineIndex}: Image "${labelPart}" is missing (${images.length} images imported).`);
      }
    } else {
      const previousLine = seenImageIds.get(matched.id);
      if (previousLine !== undefined) {
        errors.push(
          `Line ${lineIndex}: Duplicate image reference "${labelPart}" (Image ${matched.index} already used on Line ${previousLine}).`
        );
      } else {
        seenImageIds.set(matched.id, lineIndex);
      }
    }

    segments.push({
      id: `seg_${lineIndex}_${startSec}_${endSec}`,
      lineIndex,
      rawLine: raw,
      startSec,
      endSec,
      durationSec: endSec - startSec,
      imageLabel: labelPart,
      matchedImageId: matched ? matched.id : null,
      matchedImageName: matched ? matched.name : null,
      matchedImageIndex: matched ? matched.index : null,
    });
  }

  // Sort copy for interval validation without mutating user script order silently
  const chronological = [...segments].sort((a, b) => a.startSec - b.startSec);

  if (chronological.length > 0) {
    // Check chronological order mismatch in user's script
    for (let i = 0; i < segments.length - 1; i++) {
      if (segments[i].startSec > segments[i + 1].startSec) {
        errors.push(
          `Line ${segments[i + 1].lineIndex}: Timestamps are out of chronological order (${formatSecondsToTimestamp(segments[i + 1].startSec, true)} starts before previous line ${formatSecondsToTimestamp(segments[i].startSec, true)}).`
        );
      }
    }

    if (Math.abs(chronological[0].startSec) > 0.05) {
      errors.push(
        `Line ${chronological[0].lineIndex}: Timeline must start at 00:00:00 (currently starts at ${formatSecondsToTimestamp(chronological[0].startSec, true)}).`
      );
    }

    for (let i = 0; i < chronological.length - 1; i++) {
      const curr = chronological[i];
      const next = chronological[i + 1];
      if (curr.endSec > next.startSec + 0.001) {
        errors.push(
          `Overlap between Line ${curr.lineIndex} (ends ${formatSecondsToTimestamp(curr.endSec, true)}) and Line ${next.lineIndex} (starts ${formatSecondsToTimestamp(next.startSec, true)}).`
        );
      } else if (next.startSec - curr.endSec > 0.05) {
        errors.push(
          `Timing gap between Line ${curr.lineIndex} (ends ${formatSecondsToTimestamp(curr.endSec, true)}) and Line ${next.lineIndex} (starts ${formatSecondsToTimestamp(next.startSec, true)}). Intervals must be continuous.`
        );
      }
    }
  }

  const matchedCount = segments.filter((s) => s.matchedImageId !== null).length;
  const totalDurationSec = chronological.length > 0 ? Math.max(...chronological.map((s) => s.endSec)) : 0;
  const isValid = errors.length === 0 && chronological.length > 0 && matchedCount === chronological.length;

  return {
    segments: chronological,
    errors,
    totalDurationSec,
    matchedCount,
    totalImagesCount: images.length,
    isValid,
  };
}
