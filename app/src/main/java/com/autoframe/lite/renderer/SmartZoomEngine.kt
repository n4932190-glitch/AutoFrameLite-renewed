package com.autoframe.lite.renderer

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.max

enum class ZoomDirection { ZOOM_IN, ZOOM_OUT }

enum class ZoomFocus(val fx: Float, val fy: Float, val label: String) {
    CENTRE(0.5f, 0.5f, "Centre"),
    LEFT_CENTRE(0.0f, 0.5f, "Left Centre"),
    RIGHT_CENTRE(1.0f, 0.5f, "Right Centre"),
    UPPER_CENTRE(0.5f, 0.0f, "Upper Centre"),
    UPPER_LEFT(0.0f, 0.0f, "Upper Left"),
    UPPER_RIGHT(1.0f, 0.0f, "Upper Right"),
    LOWER_LEFT(0.0f, 1.0f, "Lower Left"),
    LOWER_RIGHT(1.0f, 1.0f, "Lower Right")
}

data class ZoomSpec(
    val patternIndex: Int,
    val direction: ZoomDirection,
    val focus: ZoomFocus
)

object SmartZoomEngine {
    const val MIN_ZOOM = 1.00f
    const val MAX_ZOOM = 1.25f

    private val pattern16 = listOf(
        ZoomSpec(1, ZoomDirection.ZOOM_IN, ZoomFocus.CENTRE),
        ZoomSpec(2, ZoomDirection.ZOOM_OUT, ZoomFocus.CENTRE),
        ZoomSpec(3, ZoomDirection.ZOOM_IN, ZoomFocus.LEFT_CENTRE),
        ZoomSpec(4, ZoomDirection.ZOOM_OUT, ZoomFocus.LEFT_CENTRE),
        ZoomSpec(5, ZoomDirection.ZOOM_IN, ZoomFocus.RIGHT_CENTRE),
        ZoomSpec(6, ZoomDirection.ZOOM_OUT, ZoomFocus.RIGHT_CENTRE),
        ZoomSpec(7, ZoomDirection.ZOOM_IN, ZoomFocus.UPPER_CENTRE),
        ZoomSpec(8, ZoomDirection.ZOOM_OUT, ZoomFocus.UPPER_CENTRE),
        ZoomSpec(9, ZoomDirection.ZOOM_IN, ZoomFocus.UPPER_LEFT),
        ZoomSpec(10, ZoomDirection.ZOOM_OUT, ZoomFocus.UPPER_LEFT),
        ZoomSpec(11, ZoomDirection.ZOOM_IN, ZoomFocus.UPPER_RIGHT),
        ZoomSpec(12, ZoomDirection.ZOOM_OUT, ZoomFocus.UPPER_RIGHT),
        ZoomSpec(13, ZoomDirection.ZOOM_IN, ZoomFocus.LOWER_LEFT),
        ZoomSpec(14, ZoomDirection.ZOOM_OUT, ZoomFocus.LOWER_LEFT),
        ZoomSpec(15, ZoomDirection.ZOOM_IN, ZoomFocus.LOWER_RIGHT),
        ZoomSpec(16, ZoomDirection.ZOOM_OUT, ZoomFocus.LOWER_RIGHT)
    )

    private val drawPaint = Paint(Paint.FILTER_BITMAP_FLAG or Paint.ANTI_ALIAS_FLAG)

    fun getSpec(segmentIndex: Int): ZoomSpec {
        val slot = segmentIndex.coerceAtLeast(0) % 16
        return pattern16[slot]
    }

    fun easeInOutSine(t: Float): Float {
        val c = t.coerceIn(0f, 1f)
        return (0.5 - 0.5 * cos(PI * c)).toFloat()
    }

    fun calculateScale(progress: Float, segmentIndex: Int): Float {
        val spec = getSpec(segmentIndex)
        val eased = easeInOutSine(progress)
        return if (spec.direction == ZoomDirection.ZOOM_IN) {
            MIN_ZOOM + (MAX_ZOOM - MIN_ZOOM) * eased
        } else {
            MAX_ZOOM - (MAX_ZOOM - MIN_ZOOM) * eased
        }
    }

    fun calculateDestRect(
        imgWidth: Int,
        imgHeight: Int,
        frameWidth: Int,
        frameHeight: Int,
        progress: Float,
        segmentIndex: Int
    ): RectF {
        if (imgWidth <= 0 || imgHeight <= 0 || frameWidth <= 0 || frameHeight <= 0) {
            return RectF(0f, 0f, frameWidth.toFloat(), frameHeight.toFloat())
        }
        val spec = getSpec(segmentIndex)
        val scale = calculateScale(progress, segmentIndex)
        val coverScale = max(frameWidth.toFloat() / imgWidth, frameHeight.toFloat() / imgHeight)
        val drawW = imgWidth * coverScale * scale
        val drawH = imgHeight * coverScale * scale

        val rawX = spec.focus.fx * (frameWidth - drawW)
        val rawY = spec.focus.fy * (frameHeight - drawH)
        val x = rawX.coerceIn(frameWidth - drawW, 0f)
        val y = rawY.coerceIn(frameHeight - drawH, 0f)

        return RectF(x, y, x + drawW, y + drawH)
    }

    fun drawFrame(
        canvas: Canvas,
        bitmap: Bitmap?,
        frameWidth: Int,
        frameHeight: Int,
        progress: Float,
        segmentIndex: Int
    ) {
        if (bitmap == null || bitmap.isRecycled) return
        val dest = calculateDestRect(bitmap.width, bitmap.height, frameWidth, frameHeight, progress, segmentIndex)
        canvas.drawBitmap(bitmap, null, dest, drawPaint)
    }
}
