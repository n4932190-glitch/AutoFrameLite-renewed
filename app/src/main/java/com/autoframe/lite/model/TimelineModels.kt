package com.autoframe.lite.model

import android.content.Context
import android.net.Uri
import kotlin.math.roundToInt

data class ImportedImage(
    val id: String,
    val uri: Uri,
    val name: String,
    val index: Int // 1-based selection order
)

data class ImportedAudio(
    val uri: Uri,
    val name: String,
    val durationMs: Long,
    val sizeBytes: Long
) {
    val durationSec: Float get() = durationMs / 1000f
}

data class TimelineSegment(
    val id: String,
    val lineIndex: Int,
    val rawLine: String,
    val startSec: Float,
    val endSec: Float,
    val durationSec: Float,
    val imageLabel: String,
    val matchedImage: ImportedImage?
)

data class ParseResult(
    val segments: List<TimelineSegment>,
    val errors: List<String>,
    val totalDurationSec: Float,
    val matchedCount: Int,
    val totalImagesCount: Int,
    val isValid: Boolean
)

data class AudioSyncValidation(
    val isValid: Boolean,
    val message: String
)

enum class ExportResolution(
    val label: String,
    val width: Int,
    val height: Int,
    val baseBitrate30Fps: Int
) {
    P480("480p", 854, 480, 2_500_000),
    P720("720p", 1280, 720, 5_000_000),
    P1080("1080p", 1920, 1080, 8_000_000),
    P2K("2K", 2560, 1440, 14_000_000),
    P4K("4K", 3840, 2160, 22_000_000);

    fun bitrateForFps(fps: Int): Int {
        val factor = when {
            fps >= 60 -> 1.45f
            fps <= 25 -> 0.9f
            else -> 1.0f
        }
        return (baseBitrate30Fps * factor).roundToInt()
    }

    companion object {
        val DEFAULT = P1080
        fun fromLabel(label: String?): ExportResolution =
            entries.find { it.label.equals(label, ignoreCase = true) } ?: DEFAULT
    }
}

val EXPORT_FPS_OPTIONS = listOf(24, 25, 30, 60)

data class ExportSettings(
    val resolution: ExportResolution = ExportResolution.P1080,
    val fps: Int = 30
)

data class CompatibilityStatus(
    val supported: Boolean,
    val requested: ExportSettings,
    val codecName: String?,
    val isHardwareAccelerated: Boolean,
    val warningMessage: String? = null,
    val suggestedSettings: ExportSettings? = null
)

data class ExportProfile(
    val label: String,
    val width: Int,
    val height: Int,
    val fps: Int,
    val bitrate: Int
)

object ProjectSettings {
    private const val PREFS_NAME = "autoframe_lite_prefs"
    private const val KEY_TRANSITION_DURATION = "transition_duration_sec"
    private const val KEY_EXPORT_RESOLUTION = "export_resolution"
    private const val KEY_EXPORT_FPS = "export_fps"
    const val MIN_TRANSITION_SEC = 0.1f
    const val MAX_TRANSITION_SEC = 1.0f
    const val DEFAULT_TRANSITION_SEC = 0.5f
    const val DEFAULT_EXPORT_FPS = 30

    fun normalizeDuration(sec: Float): Float {
        val clamped = sec.coerceIn(MIN_TRANSITION_SEC, MAX_TRANSITION_SEC)
        return (clamped * 10f).roundToInt() / 10f
    }

    fun normalizeFps(fps: Int): Int {
        return if (fps in EXPORT_FPS_OPTIONS) fps else DEFAULT_EXPORT_FPS
    }

    fun loadTransitionDuration(context: Context): Float {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val raw = prefs.getFloat(KEY_TRANSITION_DURATION, DEFAULT_TRANSITION_SEC)
        return normalizeDuration(raw)
    }

    fun saveTransitionDuration(context: Context, sec: Float): Float {
        val normalized = normalizeDuration(sec)
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putFloat(KEY_TRANSITION_DURATION, normalized)
            .apply()
        return normalized
    }

    fun loadExportSettings(context: Context): ExportSettings {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val res = ExportResolution.fromLabel(prefs.getString(KEY_EXPORT_RESOLUTION, ExportResolution.DEFAULT.label))
        val fps = normalizeFps(prefs.getInt(KEY_EXPORT_FPS, DEFAULT_EXPORT_FPS))
        return ExportSettings(resolution = res, fps = fps)
    }

    fun saveExportSettings(context: Context, settings: ExportSettings): ExportSettings {
        val clean = ExportSettings(
            resolution = settings.resolution,
            fps = normalizeFps(settings.fps)
        )
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_EXPORT_RESOLUTION, clean.resolution.label)
            .putInt(KEY_EXPORT_FPS, clean.fps)
            .apply()
        return clean
    }
}
