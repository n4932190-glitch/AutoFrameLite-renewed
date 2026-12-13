package com.autoframe.lite.renderer

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.graphics.RadialGradient
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Shader
import com.autoframe.lite.model.ProjectSettings
import com.autoframe.lite.model.TimelineSegment
import kotlin.math.PI
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.random.Random

enum class TransitionType(val displayName: String) {
    CROSS_DISSOLVE("Cross Dissolve"),
    FADE_TO_BLACK("Fade to Black"),
    FADE_TO_WHITE("Fade to White"),
    FLASH("Flash"),
    SLIDE_LEFT("Slide Left"),
    SLIDE_RIGHT("Slide Right"),
    SLIDE_UP("Slide Up"),
    SLIDE_DOWN("Slide Down"),
    LINEAR_WIPE("Linear Wipe"),
    CIRCLE_WIPE("Circle Wipe"),
    DIAGONAL_WIPE("Diagonal Wipe"),
    CLOCK_WIPE("Clock Wipe"),
    ZOOM_IN_TRANSITION("Zoom In Transition"),
    ZOOM_OUT_TRANSITION("Zoom Out Transition"),
    ZOOM_BLUR("Zoom Blur"),
    ZOOM_THROUGH("Zoom Through"),
    WHIP_PAN("Whip Pan"),
    SPIN("Spin"),
    CUBE("Cube"),
    PUSH("Push"),
    MOTION_BLUR("Motion Blur"),
    GAUSSIAN_BLUR("Gaussian Blur"),
    FOCUS_BLUR("Focus Blur"),
    GLITCH("Glitch"),
    PIXELATE("Pixelate"),
    SPLIT("Split"),
    MASK_REVEAL("Mask Reveal"),
    SHATTER("Shatter"),
    MOSAIC("Mosaic"),
    FILM_DISSOLVE("Film Dissolve"),
    FILM_BURN("Film Burn"),
    LIGHT_LEAK("Light Leak")
}

data class BoundaryTransition(
    val boundaryIndex: Int,
    val boundaryTimeSec: Float,
    val fromSegmentIndex: Int,
    val toSegmentIndex: Int,
    val transitionType: TransitionType,
    val requestedDurationSec: Float,
    val effectiveDurationSec: Float,
    val windowStartSec: Float,
    val windowEndSec: Float
)

sealed class TimelineEvalState {
    data class Single(val segmentIndex: Int, val segmentProgress: Float) : TimelineEvalState()
    data class Transition(
        val transition: BoundaryTransition,
        val transitionProgress: Float,
        val fromSegmentIndex: Int,
        val fromProgress: Float,
        val toSegmentIndex: Int,
        val toProgress: Float
    ) : TimelineEvalState()
}

object AllTransitionsEngine {

    private val basePaint = Paint(Paint.FILTER_BITMAP_FLAG or Paint.ANTI_ALIAS_FLAG)
    private val alphaPaint = Paint(Paint.FILTER_BITMAP_FLAG or Paint.ANTI_ALIAS_FLAG)
    private val overlayPaint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val screenPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        xfermode = PorterDuffXfermode(PorterDuff.Mode.SCREEN)
    }

    fun generateShuffleBagSequence(boundaryCount: Int, seed: Long = 20261213L): List<TransitionType> {
        if (boundaryCount <= 0) return emptyList()
        val rng = Random(seed)
        val allTypes = TransitionType.entries.toList()
        val result = ArrayList<TransitionType>(boundaryCount)
        val bag = ArrayDeque<TransitionType>()
        var lastUsed: TransitionType? = null

        for (i in 0 until boundaryCount) {
            if (bag.isEmpty()) {
                val shuffled = allTypes.shuffled(rng).toMutableList()
                if (lastUsed != null && shuffled.first() == lastUsed && shuffled.size > 1) {
                    val swapIdx = 1 + rng.nextInt(shuffled.size - 1)
                    val tmp = shuffled[0]
                    shuffled[0] = shuffled[swapIdx]
                    shuffled[swapIdx] = tmp
                }
                bag.addAll(shuffled)
            }
            val next = bag.removeFirst()
            result.add(next)
            lastUsed = next
        }

        return result
    }

    fun buildTransitionPlan(
        segments: List<TimelineSegment>,
        requestedDurationSec: Float = ProjectSettings.DEFAULT_TRANSITION_SEC
    ): List<BoundaryTransition> {
        if (segments.size < 2) return emptyList()
        val cleanRequested = ProjectSettings.normalizeDuration(requestedDurationSec)
        val seed = segments.foldIndexed(1337L) { idx, acc, seg ->
            acc * 31L + (seg.endSec * 100f).toLong() + idx * 17L
        }
        val sequence = generateShuffleBagSequence(segments.size - 1, seed)
        val plan = ArrayList<BoundaryTransition>(segments.size - 1)

        for (i in 0 until segments.size - 1) {
            val segA = segments[i]
            val segB = segments[i + 1]
            val maxSafeA = segA.durationSec * 0.9f
            val maxSafeB = segB.durationSec * 0.9f
            val effective = min(cleanRequested, min(maxSafeA, maxSafeB)).coerceAtLeast(0.04f)
            val half = effective / 2f
            val boundaryTime = segA.endSec
            plan.add(
                BoundaryTransition(
                    boundaryIndex = i,
                    boundaryTimeSec = boundaryTime,
                    fromSegmentIndex = i,
                    toSegmentIndex = i + 1,
                    transitionType = sequence[i],
                    requestedDurationSec = cleanRequested,
                    effectiveDurationSec = effective,
                    windowStartSec = boundaryTime - half,
                    windowEndSec = boundaryTime + half
                )
            )
        }
        return plan
    }

    fun evaluateAtTime(
        tSec: Float,
        segments: List<TimelineSegment>,
        transitions: List<BoundaryTransition>
    ): TimelineEvalState {
        if (segments.isEmpty()) return TimelineEvalState.Single(0, 0f)

        for (tr in transitions) {
            if (tSec in tr.windowStartSec..tr.windowEndSec) {
                val segA = segments[tr.fromSegmentIndex]
                val segB = segments[tr.toSegmentIndex]
                val trProg = ((tSec - tr.windowStartSec) / tr.effectiveDurationSec).coerceIn(0f, 1f)
                val progA = ((tSec - segA.startSec) / max(0.01f, segA.durationSec)).coerceIn(0f, 1f)
                val progB = ((tSec - segB.startSec) / max(0.01f, segB.durationSec)).coerceIn(0f, 1f)
                return TimelineEvalState.Transition(tr, trProg, tr.fromSegmentIndex, progA, tr.toSegmentIndex, progB)
            }
        }

        for (i in segments.indices) {
            val seg = segments[i]
            if (tSec >= seg.startSec && (tSec < seg.endSec || i == segments.lastIndex)) {
                val prog = ((tSec - seg.startSec) / max(0.01f, seg.durationSec)).coerceIn(0f, 1f)
                return TimelineEvalState.Single(i, prog)
            }
        }
        return TimelineEvalState.Single(segments.lastIndex, 1f)
    }

    private fun ease(t: Float): Float {
        val c = t.coerceIn(0f, 1f)
        return c * c * (3f - 2f * c)
    }

    fun renderTransition(
        canvas: Canvas,
        frameA: Bitmap,
        frameB: Bitmap,
        type: TransitionType,
        rawProgress: Float,
        w: Int,
        h: Int
    ) {
        val p = rawProgress.coerceIn(0f, 1f)
        val e = ease(p)
        val wf = w.toFloat()
        val hf = h.toFloat()

        canvas.save()
        when (type) {
            TransitionType.CROSS_DISSOLVE -> {
                canvas.drawBitmap(frameA, 0f, 0f, basePaint)
                alphaPaint.alpha = (e * 255).roundToInt().coerceIn(0, 255)
                canvas.drawBitmap(frameB, 0f, 0f, alphaPaint)
            }

            TransitionType.FILM_DISSOLVE -> {
                canvas.drawBitmap(frameA, 0f, 0f, basePaint)
                alphaPaint.alpha = (e.pow(0.85f) * 255).roundToInt().coerceIn(0, 255)
                canvas.drawBitmap(frameB, 0f, 0f, alphaPaint)
                val lift = (sin(p * PI) * 36.0).toInt().coerceIn(0, 255)
                if (lift > 1) {
                    screenPaint.color = Color.argb(lift, 255, 224, 180)
                    canvas.drawRect(0f, 0f, wf, hf, screenPaint)
                }
            }

            TransitionType.FADE_TO_BLACK -> {
                if (p < 0.5f) {
                    canvas.drawBitmap(frameA, 0f, 0f, basePaint)
                    overlayPaint.color = Color.argb((ease(p * 2f) * 255).roundToInt(), 0, 0, 0)
                } else {
                    canvas.drawBitmap(frameB, 0f, 0f, basePaint)
                    overlayPaint.color = Color.argb(((1f - ease((p - 0.5f) * 2f)) * 255).roundToInt(), 0, 0, 0)
                }
                canvas.drawRect(0f, 0f, wf, hf, overlayPaint)
            }

            TransitionType.FADE_TO_WHITE -> {
                if (p < 0.5f) {
                    canvas.drawBitmap(frameA, 0f, 0f, basePaint)
                    overlayPaint.color = Color.argb((ease(p * 2f) * 255).roundToInt(), 255, 255, 255)
                } else {
                    canvas.drawBitmap(frameB, 0f, 0f, basePaint)
                    overlayPaint.color = Color.argb(((1f - ease((p - 0.5f) * 2f)) * 255).roundToInt(), 255, 255, 255)
                }
                canvas.drawRect(0f, 0f, wf, hf, overlayPaint)
            }

            TransitionType.FLASH -> {
                canvas.drawBitmap(if (p < 0.45f) frameA else frameB, 0f, 0f, basePaint)
                val flashAlpha = (sin(p * PI).toFloat().coerceAtLeast(0f).pow(0.7f) * 235).roundToInt().coerceIn(0, 255)
                overlayPaint.color = Color.argb(flashAlpha, 255, 255, 250)
                canvas.drawRect(0f, 0f, wf, hf, overlayPaint)
            }

            TransitionType.SLIDE_LEFT -> {
                val dx = e * wf
                canvas.drawBitmap(frameA, -dx, 0f, basePaint)
                canvas.drawBitmap(frameB, wf - dx, 0f, basePaint)
            }

            TransitionType.SLIDE_RIGHT -> {
                val dx = e * wf
                canvas.drawBitmap(frameA, dx, 0f, basePaint)
                canvas.drawBitmap(frameB, dx - wf, 0f, basePaint)
            }

            TransitionType.SLIDE_UP -> {
                val dy = e * hf
                canvas.drawBitmap(frameA, 0f, -dy, basePaint)
                canvas.drawBitmap(frameB, 0f, hf - dy, basePaint)
            }

            TransitionType.SLIDE_DOWN -> {
                val dy = e * hf
                canvas.drawBitmap(frameA, 0f, dy, basePaint)
                canvas.drawBitmap(frameB, 0f, dy - hf, basePaint)
            }

            TransitionType.PUSH -> {
                val dx = e * wf
                canvas.drawBitmap(frameA, -dx * 0.85f, 0f, basePaint)
                overlayPaint.color = Color.argb((e * 90).roundToInt(), 0, 0, 0)
                canvas.drawRect(0f, 0f, wf - dx, hf, overlayPaint)
                canvas.drawBitmap(frameB, wf - dx, 0f, basePaint)
            }

            TransitionType.LINEAR_WIPE -> {
                canvas.drawBitmap(frameA, 0f, 0f, basePaint)
                canvas.clipRect(0f, 0f, e * wf, hf)
                canvas.drawBitmap(frameB, 0f, 0f, basePaint)
            }

            TransitionType.CIRCLE_WIPE -> {
                canvas.drawBitmap(frameA, 0f, 0f, basePaint)
                val r = (hypot(wf / 2f, hf / 2f) + 2f) * e
                val path = Path().apply { addCircle(wf / 2f, hf / 2f, r, Path.Direction.CW) }
                canvas.clipPath(path)
                canvas.drawBitmap(frameB, 0f, 0f, basePaint)
            }

            TransitionType.DIAGONAL_WIPE -> {
                canvas.drawBitmap(frameA, 0f, 0f, basePaint)
                val sweep = e * (wf + hf) * 1.1f
                val path = Path().apply {
                    moveTo(0f, 0f)
                    lineTo(sweep, 0f)
                    lineTo(0f, sweep)
                    close()
                }
                canvas.clipPath(path)
                canvas.drawBitmap(frameB, 0f, 0f, basePaint)
            }

            TransitionType.CLOCK_WIPE -> {
                canvas.drawBitmap(frameA, 0f, 0f, basePaint)
                val r = hypot(wf, hf)
                val path = Path().apply {
                    moveTo(wf / 2f, hf / 2f)
                    arcTo(wf / 2f - r, hf / 2f - r, wf / 2f + r, hf / 2f + r, -90f, e * 360f, false)
                    close()
                }
                canvas.clipPath(path)
                canvas.drawBitmap(frameB, 0f, 0f, basePaint)
            }

            TransitionType.ZOOM_IN_TRANSITION -> {
                drawScaled(canvas, frameA, 1f + e * 0.35f, wf, hf, 255)
                drawScaled(canvas, frameB, 1.25f - e * 0.25f, wf, hf, (e * 255).roundToInt())
            }

            TransitionType.ZOOM_OUT_TRANSITION -> {
                drawScaled(canvas, frameB, 1.2f - e * 0.2f, wf, hf, 255)
                drawScaled(canvas, frameA, 1f + e * 0.45f, wf, hf, ((1f - e) * 255).roundToInt())
            }

            TransitionType.ZOOM_BLUR -> {
                val intensity = sin(p * PI).toFloat()
                val scaleA = 1f + e * 0.35f
                val scaleB = 1.25f - e * 0.25f
                drawScaled(canvas, frameA, scaleA, wf, hf, 255)
                if (intensity > 0.05f) {
                    for (k in 1..3) {
                        drawScaled(canvas, frameA, scaleA + k * 0.04f * intensity, wf, hf, (55 * intensity * (1f - e)).roundToInt())
                    }
                }
                drawScaled(canvas, frameB, scaleB, wf, hf, (e * 255).roundToInt())
                if (intensity > 0.05f) {
                    for (k in 1..3) {
                        drawScaled(canvas, frameB, scaleB + k * 0.04f * intensity, wf, hf, (55 * intensity * e).roundToInt())
                    }
                }
            }

            TransitionType.ZOOM_THROUGH -> {
                drawScaled(canvas, frameA, 1f + e * 0.65f, wf, hf, 255)
                drawScaled(canvas, frameB, 1.45f - e * 0.45f, wf, hf, (e.pow(0.8f) * 255).roundToInt())
            }

            TransitionType.WHIP_PAN -> {
                val dx = e * wf
                val streak = sin(p * PI).toFloat()
                canvas.drawBitmap(frameA, -dx, 0f, basePaint)
                canvas.drawBitmap(frameB, wf - dx, 0f, basePaint)
                if (streak > 0.05f) {
                    alphaPaint.alpha = (72 * streak).roundToInt().coerceIn(0, 255)
                    canvas.drawBitmap(frameA, -dx - wf * 0.06f, 0f, alphaPaint)
                    canvas.drawBitmap(frameB, wf - dx + wf * 0.06f, 0f, alphaPaint)
                }
            }

            TransitionType.SPIN -> {
                canvas.drawBitmap(frameB, 0f, 0f, basePaint)
                val boost = 1f + sin(p * PI).toFloat() * 1.1f
                canvas.save()
                canvas.translate(wf / 2f, hf / 2f)
                canvas.rotate(e * 90f)
                canvas.scale(boost, boost)
                alphaPaint.alpha = ((1f - e) * 255).roundToInt().coerceIn(0, 255)
                canvas.drawBitmap(frameA, -wf / 2f, -hf / 2f, alphaPaint)
                canvas.restore()
            }

            TransitionType.CUBE -> {
                val seam = ((1f - e) * wf).roundToInt()
                if (seam > 1) {
                    canvas.drawBitmap(frameA, Rect(0, 0, w, h), RectF(0f, 0f, seam.toFloat(), hf), basePaint)
                    overlayPaint.color = Color.argb((e * 105).roundToInt(), 0, 0, 0)
                    canvas.drawRect(0f, 0f, seam.toFloat(), hf, overlayPaint)
                }
                if (w - seam > 1) {
                    canvas.drawBitmap(frameB, Rect(0, 0, w, h), RectF(seam.toFloat(), 0f, wf, hf), basePaint)
                    overlayPaint.color = Color.argb(((1f - e) * 105).roundToInt(), 0, 0, 0)
                    canvas.drawRect(seam.toFloat(), 0f, wf, hf, overlayPaint)
                }
            }

            TransitionType.MOTION_BLUR -> {
                val blur = sin(p * PI).toFloat()
                canvas.drawBitmap(frameA, 0f, 0f, basePaint)
                for (i in 1..4) {
                    alphaPaint.alpha = (40 * blur * (1f - e)).roundToInt().coerceIn(0, 255)
                    canvas.drawBitmap(frameA, -i * 18f * blur, 0f, alphaPaint)
                }
                alphaPaint.alpha = (e * 255).roundToInt().coerceIn(0, 255)
                canvas.drawBitmap(frameB, 0f, 0f, alphaPaint)
                for (i in 1..4) {
                    alphaPaint.alpha = (40 * blur * e).roundToInt().coerceIn(0, 255)
                    canvas.drawBitmap(frameB, i * 18f * blur, 0f, alphaPaint)
                }
            }

            TransitionType.GAUSSIAN_BLUR, TransitionType.FOCUS_BLUR -> {
                val peak = sin(p * PI).toFloat()
                val factor = max(1, (1 + peak * 24).roundToInt())
                val src = if (p < 0.5f) frameA else frameB
                val sw = max(8, w / factor)
                val sh = max(6, h / factor)
                val small = Bitmap.createScaledBitmap(src, sw, sh, true)
                val scale = 1f + peak * 0.06f
                drawScaled(canvas, small, scale, wf, hf, 255)
                small.recycle()
                if (type == TransitionType.FOCUS_BLUR && peak > 0.1f) {
                    overlayPaint.color = Color.argb((peak * 50).roundToInt(), 255, 255, 255)
                    canvas.drawRect(0f, 0f, wf, hf, overlayPaint)
                }
            }

            TransitionType.GLITCH -> {
                val intensity = sin(p * PI).toFloat()
                val base = if (p < 0.5f) frameA else frameB
                canvas.drawBitmap(base, 0f, 0f, basePaint)
                val bands = 10
                val bandH = h / bands
                for (b in 0 until bands) {
                    val pseudo = sin((b + 1) * 19.37 + p * 43.1).toFloat()
                    val src = if (pseudo > (0.5f - p) * 1.4f) frameB else frameA
                    val shiftX = (pseudo * intensity * wf * 0.06f).roundToInt()
                    val sy = b * bandH
                    val sh = if (b == bands - 1) h - sy else bandH
                    val srcRect = Rect(0, sy, w, sy + sh)
                    canvas.drawBitmap(src, srcRect, RectF(0f, sy.toFloat(), wf, (sy + sh).toFloat()), basePaint)
                    alphaPaint.alpha = 215
                    canvas.drawBitmap(src, srcRect, RectF(shiftX.toFloat(), sy.toFloat(), wf + shiftX, (sy + sh).toFloat()), alphaPaint)
                }
            }

            TransitionType.PIXELATE -> {
                val peak = sin(p * PI).toFloat()
                val factor = 1 + (peak * 36).roundToInt()
                val src = if (p < 0.5f) frameA else frameB
                if (factor <= 1) {
                    canvas.drawBitmap(src, 0f, 0f, basePaint)
                } else {
                    val sw = max(8, w / factor)
                    val sh = max(6, h / factor)
                    val tiny = Bitmap.createScaledBitmap(src, sw, sh, false)
                    val crispPaint = Paint().apply { isFilterBitmap = false }
                    canvas.drawBitmap(tiny, null, RectF(0f, 0f, wf, hf), crispPaint)
                    tiny.recycle()
                }
            }

            TransitionType.SPLIT -> {
                canvas.drawBitmap(frameB, 0f, 0f, basePaint)
                val halfW = w / 2
                val shift = e * halfW
                canvas.drawBitmap(frameA, Rect(0, 0, halfW, h), RectF(-shift, 0f, halfW - shift, hf), basePaint)
                canvas.drawBitmap(frameA, Rect(halfW, 0, w, h), RectF(halfW + shift, 0f, wf + shift, hf), basePaint)
            }

            TransitionType.MASK_REVEAL -> {
                canvas.drawBitmap(frameA, 0f, 0f, basePaint)
                val rx = e * wf * 1.1f
                val ry = e * hf * 1.1f
                val path = Path().apply {
                    moveTo(wf / 2f, hf / 2f - ry)
                    lineTo(wf / 2f + rx, hf / 2f)
                    lineTo(wf / 2f, hf / 2f + ry)
                    lineTo(wf / 2f - rx, hf / 2f)
                    close()
                }
                canvas.clipPath(path)
                canvas.drawBitmap(frameB, 0f, 0f, basePaint)
            }

            TransitionType.SHATTER -> {
                canvas.drawBitmap(frameB, 0f, 0f, basePaint)
                val cols = 6
                val rows = 4
                val cw = wf / cols
                val ch = hf / rows
                for (r in 0 until rows) {
                    for (c in 0 until cols) {
                        val idx = r * cols + c
                        val delay = ((idx * 7) % 11) / 28f
                        val localP = ((p - delay) / (1f - delay)).coerceIn(0f, 1f)
                        if (localP >= 1f) continue
                        val dx = (c + 0.5f - cols / 2f) * localP * wf * 0.25f
                        val dy = (r + 0.5f - rows / 2f) * localP * hf * 0.25f + localP * localP * hf * 0.2f
                        val tileScale = max(0.1f, 1f - localP * 0.35f)
                        canvas.save()
                        val cx = c * cw + cw / 2f + dx
                        val cy = r * ch + ch / 2f + dy
                        canvas.translate(cx, cy)
                        canvas.rotate((if (idx % 2 == 0) 1f else -1f) * localP * 26f)
                        canvas.scale(tileScale, tileScale)
                        alphaPaint.alpha = ((1f - ease(localP)) * 255).roundToInt().coerceIn(0, 255)
                        val srcRect = Rect((c * cw).toInt(), (r * ch).toInt(), ((c + 1) * cw).toInt(), ((r + 1) * ch).toInt())
                        canvas.drawBitmap(frameA, srcRect, RectF(-cw / 2f, -ch / 2f, cw / 2f, ch / 2f), alphaPaint)
                        canvas.restore()
                    }
                }
            }

            TransitionType.MOSAIC -> {
                canvas.drawBitmap(frameA, 0f, 0f, basePaint)
                val cols = 8
                val rows = 5
                val cw = wf / cols
                val ch = hf / rows
                for (r in 0 until rows) {
                    for (c in 0 until cols) {
                        val threshold = ((c * 13 + r * 29) % (cols * rows)).toFloat() / (cols * rows)
                        if (e >= threshold) {
                            val tileP = min(1f, (e - threshold) * 4f)
                            alphaPaint.alpha = (tileP * 255).roundToInt().coerceIn(0, 255)
                            val srcRect = Rect((c * cw).toInt(), (r * ch).toInt(), ((c + 1) * cw).toInt(), ((r + 1) * ch).toInt())
                            canvas.drawBitmap(frameB, srcRect, RectF(c * cw, r * ch, (c + 1) * cw, (r + 1) * ch), alphaPaint)
                        }
                    }
                }
            }

            TransitionType.FILM_BURN -> {
                canvas.drawBitmap(frameA, 0f, 0f, basePaint)
                alphaPaint.alpha = (e * 255).roundToInt().coerceIn(0, 255)
                canvas.drawBitmap(frameB, 0f, 0f, alphaPaint)
                val intensity = sin(p * PI).toFloat()
                val gx = wf * (0.2f + 0.6f * p)
                screenPaint.shader = RadialGradient(
                    gx, hf * 0.4f, wf * 0.85f,
                    intArrayOf(
                        Color.argb((215 * intensity).roundToInt().coerceIn(0, 255), 255, 210, 120),
                        Color.argb((140 * intensity).roundToInt().coerceIn(0, 255), 255, 95, 30),
                        Color.TRANSPARENT
                    ),
                    floatArrayOf(0f, 0.45f, 1f),
                    Shader.TileMode.CLAMP
                )
                canvas.drawRect(0f, 0f, wf, hf, screenPaint)
                screenPaint.shader = null
            }

            TransitionType.LIGHT_LEAK -> {
                canvas.drawBitmap(frameA, 0f, 0f, basePaint)
                alphaPaint.alpha = (e * 255).roundToInt().coerceIn(0, 255)
                canvas.drawBitmap(frameB, 0f, 0f, alphaPaint)
                val intensity = sin(p * PI).toFloat()
                screenPaint.shader = LinearGradient(
                    wf * (p - 0.3f), 0f, wf * (p + 0.5f), hf,
                    intArrayOf(
                        Color.TRANSPARENT,
                        Color.argb((165 * intensity).roundToInt().coerceIn(0, 255), 255, 196, 110),
                        Color.argb((115 * intensity).roundToInt().coerceIn(0, 255), 255, 130, 80),
                        Color.TRANSPARENT
                    ),
                    floatArrayOf(0f, 0.35f, 0.65f, 1f),
                    Shader.TileMode.CLAMP
                )
                canvas.drawRect(0f, 0f, wf, hf, screenPaint)
                screenPaint.shader = null
            }
        }
        canvas.restore()
    }

    private fun drawScaled(canvas: Canvas, src: Bitmap, scale: Float, wf: Float, hf: Float, alpha: Int) {
        val dw = wf * scale
        val dh = hf * scale
        val dx = (wf - dw) / 2f
        val dy = (hf - dh) / 2f
        alphaPaint.alpha = alpha.coerceIn(0, 255)
        canvas.drawBitmap(src, null, RectF(dx, dy, dx + dw, dy + dh), alphaPaint)
    }
}
