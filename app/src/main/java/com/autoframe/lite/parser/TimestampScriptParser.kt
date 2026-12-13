package com.autoframe.lite.parser

import com.autoframe.lite.model.AudioSyncValidation
import com.autoframe.lite.model.ImportedAudio
import com.autoframe.lite.model.ImportedImage
import com.autoframe.lite.model.ParseResult
import com.autoframe.lite.model.TimelineSegment
import kotlin.math.abs
import kotlin.math.max

object TimestampScriptParser {

    private const val AUDIO_TOLERANCE_SEC = 1.5f

    fun parseTimestampToSeconds(raw: String): Float? {
        val clean = raw.trim().replace(',', '.')
        val parts = clean.split(":")
        return try {
            when (parts.size) {
                3 -> {
                    val h = parts[0].toInt()
                    val m = parts[1].toInt()
                    val s = parts[2].toFloat()
                    if (h < 0 || m < 0 || m >= 60 || s < 0f || s >= 60f) null
                    else h * 3600f + m * 60f + s
                }
                2 -> {
                    val m = parts[0].toInt()
                    val s = parts[1].toFloat()
                    if (m < 0 || s < 0f || s >= 60f) null
                    else m * 60f + s
                }
                else -> null
            }
        } catch (_: Exception) {
            null
        }
    }

    fun formatSeconds(sec: Float, includeHours: Boolean = false): String {
        val totalSec = sec.toInt().coerceAtLeast(0)
        val h = totalSec / 3600
        val m = (totalSec % 3600) / 60
        val s = totalSec % 60
        return if (h > 0 || includeHours) {
            String.format("%02d:%02d:%02d", h, m, s)
        } else {
            String.format("%02d:%02d", m, s)
        }
    }

    fun matchImage(label: String, images: List<ImportedImage>): ImportedImage? {
        val trimmed = label.trim()
        if (trimmed.isEmpty() || images.isEmpty()) return null

        val lowerLabel = trimmed.lowercase()
        for (img in images) {
            val imgLower = img.name.lowercase()
            val noExt = imgLower.substringBeforeLast('.')
            if (imgLower == lowerLabel || noExt == lowerLabel) {
                return img
            }
        }

        val numberRegex = Regex("""^(?:image|img|pic|picture)?\s*#?\s*(\d+)$""", RegexOption.IGNORE_CASE)
        val match = numberRegex.find(trimmed)
        if (match != null) {
            val index = match.groupValues[1].toIntOrNull()
            if (index != null) {
                images.find { it.index == index }?.let { return it }
                if (index in 1..images.size) return images[index - 1]
            }
        }

        return null
    }

    fun parse(scriptText: String, images: List<ImportedImage>): ParseResult {
        val lines = scriptText.lines()
        val parsedSegments = mutableListOf<TimelineSegment>()
        val errors = mutableListOf<String>()

        val validLines = lines.mapIndexed { idx, line -> idx + 1 to line }
            .filter { (_, line) -> line.trim().isNotEmpty() && !line.trim().startsWith("#") }

        if (validLines.isEmpty()) {
            return ParseResult(
                segments = emptyList(),
                errors = listOf("Timestamp script is empty. Expected format: 00:00:00 - 00:00:05 | Image 1"),
                totalDurationSec = 0f,
                matchedCount = 0,
                totalImagesCount = images.size,
                isValid = false
            )
        }

        val seenImageIds = mutableMapOf<String, Int>()

        for ((lineIndex, rawLine) in validLines) {
            val line = rawLine.trim()
            if (!line.contains("|")) {
                errors.add("Line $lineIndex: Invalid format \"$line\". Use \"00:00:00 - 00:00:05 | Image 1\".")
                continue
            }

            val parts = line.split("|")
            if (parts.size != 2) {
                errors.add("Line $lineIndex: Unexpected \"|\" separators in \"$line\".")
                continue
            }

            val timePart = parts[0].trim()
            val labelPart = parts[1].trim()

            if (labelPart.isEmpty()) {
                errors.add("Line $lineIndex: Missing image reference after \"|\".")
                continue
            }

            val timeSplit = timePart.split(Regex("""\s*(?:-|–|—|->|\bto\b)\s*"""))
            if (timeSplit.size != 2) {
                errors.add("Line $lineIndex: Invalid timestamp range \"$timePart\".")
                continue
            }

            val startSec = parseTimestampToSeconds(timeSplit[0])
            val endSec = parseTimestampToSeconds(timeSplit[1])

            if (startSec == null) {
                errors.add("Line $lineIndex: Invalid start timestamp \"${timeSplit[0]}\".")
                continue
            }
            if (endSec == null) {
                errors.add("Line $lineIndex: Invalid end timestamp \"${timeSplit[1]}\".")
                continue
            }
            if (endSec <= startSec) {
                errors.add("Line $lineIndex: End time (${formatSeconds(endSec, true)}) must be after start time (${formatSeconds(startSec, true)}).")
                continue
            }

            val matched = matchImage(labelPart, images)
            if (matched == null) {
                if (images.isEmpty()) {
                    errors.add("Line $lineIndex: No images imported yet for \"$labelPart\".")
                } else {
                    errors.add("Line $lineIndex: Missing image \"$labelPart\" (${images.size} images imported).")
                }
            } else {
                val prevLine = seenImageIds[matched.id]
                if (prevLine != null) {
                    errors.add("Line $lineIndex: Duplicate reference to \"$labelPart\" (already used on Line $prevLine).")
                } else {
                    seenImageIds[matched.id] = lineIndex
                }
            }

            parsedSegments.add(
                TimelineSegment(
                    id = "seg_${lineIndex}_${startSec}_${endSec}",
                    lineIndex = lineIndex,
                    rawLine = rawLine,
                    startSec = startSec,
                    endSec = endSec,
                    durationSec = endSec - startSec,
                    imageLabel = labelPart,
                    matchedImage = matched
                )
            )
        }

        val chronological = parsedSegments.sortedBy { it.startSec }

        if (chronological.isNotEmpty()) {
            for (i in 0 until parsedSegments.size - 1) {
                if (parsedSegments[i].startSec > parsedSegments[i + 1].startSec) {
                    errors.add(
                        "Line ${parsedSegments[i + 1].lineIndex}: Timestamps are out of chronological order."
                    )
                }
            }

            if (abs(chronological.first().startSec) > 0.05f) {
                errors.add(
                    "Line ${chronological.first().lineIndex}: Timeline must start at 00:00:00 (currently starts at ${formatSeconds(chronological.first().startSec, true)})."
                )
            }

            for (i in 0 until chronological.size - 1) {
                val curr = chronological[i]
                val next = chronological[i + 1]
                if (curr.endSec > next.startSec + 0.001f) {
                    errors.add(
                        "Overlap between Line ${curr.lineIndex} (ends ${formatSeconds(curr.endSec, true)}) and Line ${next.lineIndex} (starts ${formatSeconds(next.startSec, true)})."
                    )
                } else if (next.startSec - curr.endSec > 0.05f) {
                    errors.add(
                        "Timing gap between Line ${curr.lineIndex} (ends ${formatSeconds(curr.endSec, true)}) and Line ${next.lineIndex} (starts ${formatSeconds(next.startSec, true)})."
                    )
                }
            }
        }

        val matchedCount = chronological.count { it.matchedImage != null }
        val totalDuration = chronological.maxOfOrNull { it.endSec } ?: 0f
        val isValid = errors.isEmpty() && chronological.isNotEmpty() && matchedCount == chronological.size

        return ParseResult(
            segments = chronological,
            errors = errors,
            totalDurationSec = totalDuration,
            matchedCount = matchedCount,
            totalImagesCount = images.size,
            isValid = isValid
        )
    }

    fun validateAudioSync(audio: ImportedAudio?, scriptDurationSec: Float): AudioSyncValidation {
        if (audio == null) {
            return AudioSyncValidation(false, "Import a voiceover audio file in Step 2.")
        }
        val audioSec = audio.durationSec
        if (audioSec <= 0f) {
            return AudioSyncValidation(false, "Unable to read duration of \"${audio.name}\".")
        }
        if (scriptDurationSec <= 0f) {
            return AudioSyncValidation(false, "Voiceover (${String.format("%.1f", audioSec)}s) loaded. Waiting for valid timestamp script.")
        }
        val diff = audioSec - scriptDurationSec
        val absDiff = abs(diff)
        if (absDiff <= AUDIO_TOLERANCE_SEC) {
            return AudioSyncValidation(true, "Audio (${String.format("%.1f", audioSec)}s) is synchronized with script (${String.format("%.1f", scriptDurationSec)}s).")
        }
        return if (diff > 0f) {
            AudioSyncValidation(false, "Audio/video mismatch: voiceover (${String.format("%.1f", audioSec)}s) is ${String.format("%.1f", diff)}s longer than script (${String.format("%.1f", scriptDurationSec)}s). Extend your script so voiceover is not cut off.")
        } else {
            AudioSyncValidation(false, "Audio/video mismatch: voiceover (${String.format("%.1f", audioSec)}s) is ${String.format("%.1f", absDiff)}s shorter than script (${String.format("%.1f", scriptDurationSec)}s).")
        }
    }
}
