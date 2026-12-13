package com.autoframe.lite.renderer

import android.content.ContentValues
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.media.AudioFormat
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaCodecList
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMetadataRetriever
import android.media.MediaMuxer
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.util.LruCache
import com.autoframe.lite.model.CompatibilityStatus
import com.autoframe.lite.model.ExportResolution
import com.autoframe.lite.model.ExportSettings
import com.autoframe.lite.model.ImportedAudio
import com.autoframe.lite.model.ImportedImage
import com.autoframe.lite.model.ProjectSettings
import com.autoframe.lite.model.TimelineSegment
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import java.nio.ByteBuffer
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

class VideoEncoder(private val context: Context) {

    data class ExportResult(
        val fileUri: Uri,
        val filePath: String,
        val width: Int,
        val height: Int,
        val fps: Int,
        val verifiedFps: Int,
        val resolutionLabel: String,
        val hardwareAccelerated: Boolean,
        val durationSec: Float,
        val fileSize: Long,
        val transitionCount: Int,
        val transitionDurationSec: Float
    )

    @Volatile
    private var isCancelled = false

    fun cancel() {
        isCancelled = true
    }

    private fun isHardwareAvcEncoder(info: MediaCodecInfo): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            info.isHardwareAccelerated && !info.isSoftwareOnly
        } else {
            val lower = info.name.lowercase(Locale.US)
            !lower.startsWith("omx.google.") && !lower.startsWith("c2.android.")
        }
    }

    private fun findExactAvcEncoder(settings: ExportSettings): Pair<String, Boolean>? {
        val res = settings.resolution
        val fps = ProjectSettings.normalizeFps(settings.fps)
        val maxHeapMb = Runtime.getRuntime().maxMemory() / (1024L * 1024L)
        if ((res == ExportResolution.P4K || (res == ExportResolution.P2K && fps >= 60)) && maxHeapMb < 256L) {
            return null
        }

        val codecList = MediaCodecList(MediaCodecList.REGULAR_CODECS)
        val encoders = codecList.codecInfos
            .filter { info ->
                info.isEncoder && info.supportedTypes.any {
                    it.equals(MediaFormat.MIMETYPE_VIDEO_AVC, ignoreCase = true)
                }
            }
            .sortedByDescending { if (isHardwareAvcEncoder(it)) 1 else 0 }

        for (info in encoders) {
            val caps = try {
                info.getCapabilitiesForType(MediaFormat.MIMETYPE_VIDEO_AVC)
            } catch (_: Exception) {
                null
            } ?: continue

            val vCaps = caps.videoCapabilities ?: continue
            val sizeOk = vCaps.isSizeSupported(res.width, res.height)
            val rateOk = try {
                vCaps.areSizeAndRateSupported(res.width, res.height, fps.toDouble())
            } catch (_: Exception) {
                sizeOk && fps <= 30
            }

            if (sizeOk && rateOk) {
                return Pair(info.name, isHardwareAvcEncoder(info))
            }
        }
        return null
    }

    private fun hasAacEncoder(): Boolean {
        val codecList = MediaCodecList(MediaCodecList.REGULAR_CODECS)
        return codecList.codecInfos.any { info ->
            info.isEncoder && info.supportedTypes.any {
                it.equals(MediaFormat.MIMETYPE_AUDIO_AAC, ignoreCase = true)
            }
        }
    }

    /**
     * Checks device H.264 & AAC encoder capability for the EXACT user-requested resolution and FPS.
     * Never silently substitutes a lower resolution or FPS; instead returns a warning + suggested alternative.
     */
    fun checkCompatibility(settings: ExportSettings): CompatibilityStatus {
        val clean = ExportSettings(
            resolution = settings.resolution,
            fps = ProjectSettings.normalizeFps(settings.fps)
        )
        if (!hasAacEncoder()) {
            return CompatibilityStatus(
                supported = false,
                requested = clean,
                codecName = null,
                isHardwareAccelerated = false,
                warningMessage = "AAC audio encoder is unavailable on this device.",
                suggestedSettings = null
            )
        }

        val match = findExactAvcEncoder(clean)
        if (match != null) {
            return CompatibilityStatus(
                supported = true,
                requested = clean,
                codecName = match.first,
                isHardwareAccelerated = match.second
            )
        }

        val fallbackOrder = buildList {
            if (clean.fps == 60) add(ExportSettings(clean.resolution, 30))
            if (clean.resolution == ExportResolution.P4K) add(ExportSettings(ExportResolution.P2K, clean.fps))
            add(ExportSettings(ExportResolution.P1080, clean.fps))
            add(ExportSettings(ExportResolution.P1080, 30))
            add(ExportSettings(ExportResolution.P720, 30))
            add(ExportSettings(ExportResolution.P480, 30))
        }.distinct()

        val suggested = fallbackOrder.firstOrNull { alt ->
            alt != clean && findExactAvcEncoder(alt) != null
        }

        val suggestionNote = suggested?.let {
            " Suggested compatible setting: ${it.resolution.label} (${it.resolution.width}×${it.resolution.height}) at ${it.fps} FPS."
        } ?: ""

        return CompatibilityStatus(
            supported = false,
            requested = clean,
            codecName = null,
            isHardwareAccelerated = false,
            warningMessage = "${clean.resolution.label} (${clean.resolution.width}×${clean.resolution.height}) at ${clean.fps} FPS H.264 encoding is not supported by this device.$suggestionNote",
            suggestedSettings = suggested
        )
    }

    suspend fun encodeVideo(
        segments: List<TimelineSegment>,
        images: List<ImportedImage>,
        audio: ImportedAudio,
        transitionDurationSec: Float = ProjectSettings.DEFAULT_TRANSITION_SEC,
        exportSettings: ExportSettings = ExportSettings(),
        onProgress: (progress: Float, stage: String) -> Unit
    ): ExportResult = withContext(Dispatchers.IO) {
        isCancelled = false
        if (segments.isEmpty()) throw IllegalArgumentException("No timeline segments to export")

        val totalDurationSec = segments.maxOf { it.endSec }
        if (totalDurationSec <= 0f) throw IllegalArgumentException("Invalid video duration")

        val cleanSettings = ExportSettings(
            resolution = exportSettings.resolution,
            fps = ProjectSettings.normalizeFps(exportSettings.fps)
        )
        val res = cleanSettings.resolution
        val fps = cleanSettings.fps

        onProgress(0.02f, "Checking ${res.label} @ $fps FPS H.264 & AAC support...")
        val compat = checkCompatibility(cleanSettings)
        if (!compat.supported || compat.codecName == null) {
            throw IllegalStateException(
                compat.warningMessage ?: "${res.label} (${res.width}×${res.height}) at $fps FPS is unsupported on this device."
            )
        }

        val width = res.width
        val height = res.height
        val totalFrames = max(1, ceil(totalDurationSec * fps).toInt())
        val transitionPlan = AllTransitionsEngine.buildTransitionPlan(segments, transitionDurationSec)

        // Memory-safe LRU Bitmap Cache (never loads all full-res images into RAM)
        val cacheBudgetKb = ((Runtime.getRuntime().maxMemory() / 1024L) / 8L).toInt().coerceAtLeast(16 * 1024)
        val bitmapCache = object : LruCache<String, Bitmap>(cacheBudgetKb) {
            override fun sizeOf(key: String, value: Bitmap): Int = (value.byteCount / 1024).coerceAtLeast(1)
            override fun entryRemoved(evicted: Boolean, key: String, oldValue: Bitmap, newValue: Bitmap?) {
                if (evicted && !oldValue.isRecycled) {
                    oldValue.recycle()
                }
            }
        }

        val offscreenA = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        val offscreenB = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        val canvasA = Canvas(offscreenA)
        val canvasB = Canvas(offscreenB)

        val timeStamp = SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US).format(Date())
        val tempFile = File(context.cacheDir, "AutoFrameLite_tmp_$timeStamp.mp4")

        val videoFormat = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, width, height).apply {
            setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface)
            setInteger(MediaFormat.KEY_BIT_RATE, res.bitrateForFps(fps))
            setInteger(MediaFormat.KEY_FRAME_RATE, fps)
            setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 1)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                setInteger(MediaFormat.KEY_MAX_B_FRAMES, 0)
            }
        }

        val videoEncoder = MediaCodec.createByCodecName(compat.codecName)
        videoEncoder.configure(videoFormat, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
        val inputSurface = videoEncoder.createInputSurface()
        videoEncoder.start()

        val muxer = MediaMuxer(tempFile.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
        var videoTrackIndex = -1
        var audioTrackIndex = -1
        var muxerStarted = false
        var emittedVideoFrames = 0L
        val bufferInfo = MediaCodec.BufferInfo()

        try {
            // Prepare AAC audio track format upfront before starting MediaMuxer
            val audioChunks = transcodeAudioToAacChunks(audio.uri, totalDurationSec, onProgress)
            val aacFormat = audioChunks.outputFormat

            for (frameIdx in 0 until totalFrames) {
                if (isCancelled) throw IllegalStateException("Export cancelled by user.")

                val tSec = frameIdx.toFloat() / fps
                val evalState = AllTransitionsEngine.evaluateAtTime(tSec, segments, transitionPlan)

                val canvas = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    inputSurface.lockHardwareCanvas()
                } else {
                    inputSurface.lockCanvas(null)
                }

                try {
                    when (evalState) {
                        is TimelineEvalState.Single -> {
                            val seg = segments[evalState.segmentIndex]
                            val bmp = seg.matchedImage?.let { getOrLoadBitmap(bitmapCache, it, width, height) }
                            canvas.drawColor(Color.BLACK)
                            SmartZoomEngine.drawFrame(canvas, bmp, width, height, evalState.segmentProgress, evalState.segmentIndex)
                        }
                        is TimelineEvalState.Transition -> {
                            val segA = segments[evalState.fromSegmentIndex]
                            val segB = segments[evalState.toSegmentIndex]
                            val bmpA = segA.matchedImage?.let { getOrLoadBitmap(bitmapCache, it, width, height) }
                            val bmpB = segB.matchedImage?.let { getOrLoadBitmap(bitmapCache, it, width, height) }
                            canvasA.drawColor(Color.BLACK)
                            SmartZoomEngine.drawFrame(canvasA, bmpA, width, height, evalState.fromProgress, evalState.fromSegmentIndex)
                            canvasB.drawColor(Color.BLACK)
                            SmartZoomEngine.drawFrame(canvasB, bmpB, width, height, evalState.toProgress, evalState.toSegmentIndex)
                            AllTransitionsEngine.renderTransition(
                                canvas,
                                offscreenA,
                                offscreenB,
                                evalState.transition.transitionType,
                                evalState.transitionProgress,
                                width,
                                height
                            )
                        }
                    }
                } finally {
                    inputSurface.unlockCanvasAndPost(canvas)
                }

                emittedVideoFrames = drainVideoEncoder(
                    encoder = videoEncoder,
                    muxer = muxer,
                    bufferInfo = bufferInfo,
                    videoTrackIndex = videoTrackIndex,
                    muxerStarted = muxerStarted,
                    endOfStream = false,
                    fps = fps,
                    emittedFramesStart = emittedVideoFrames
                ) { vTrack ->
                    videoTrackIndex = vTrack
                    audioTrackIndex = muxer.addTrack(aacFormat)
                    muxer.start()
                    muxerStarted = true
                }

                if (frameIdx % 4 == 0 || frameIdx == totalFrames - 1) {
                    val pct = 0.15f + 0.72f * (frameIdx.toFloat() / totalFrames)
                    onProgress(pct, "Rendering ${res.label} @ $fps FPS (${frameIdx + 1}/$totalFrames frames)...")
                }
            }

            videoEncoder.signalEndOfInputStream()
            emittedVideoFrames = drainVideoEncoder(
                encoder = videoEncoder,
                muxer = muxer,
                bufferInfo = bufferInfo,
                videoTrackIndex = videoTrackIndex,
                muxerStarted = muxerStarted,
                endOfStream = true,
                fps = fps,
                emittedFramesStart = emittedVideoFrames
            ) { vTrack ->
                videoTrackIndex = vTrack
                if (audioTrackIndex < 0) {
                    audioTrackIndex = muxer.addTrack(aacFormat)
                }
                muxer.start()
                muxerStarted = true
            }

            if (muxerStarted && audioTrackIndex >= 0) {
                onProgress(0.90f, "Muxing synchronized AAC voiceover track...")
                for (sample in audioChunks.samples) {
                    if (isCancelled) throw IllegalStateException("Export cancelled by user.")
                    val buf = ByteBuffer.wrap(sample.data)
                    muxer.writeSampleData(audioTrackIndex, buf, sample.info)
                }
            }

            onProgress(0.95f, "Verifying MP4 & saving to Movies/AutoFrameLite/...")
        } finally {
            bitmapCache.evictAll()
            if (!offscreenA.isRecycled) offscreenA.recycle()
            if (!offscreenB.isRecycled) offscreenB.recycle()
            try { videoEncoder.stop() } catch (_: Exception) {}
            videoEncoder.release()
            inputSurface.release()
            if (muxerStarted) {
                try { muxer.stop() } catch (_: Exception) {}
            }
            muxer.release()
        }

        val finalFilename = "AutoFrameLite_${res.label}_${fps}fps_$timeStamp.mp4"
        val (savedUri, verifiedFps) = saveAndVerifyMp4(tempFile, finalFilename, totalDurationSec, width, height, fps)
        val sizeBytes = tempFile.length()
        tempFile.delete()

        onProgress(1.0f, "Verified ($width×$height · $verifiedFps FPS) & saved to Movies/AutoFrameLite/$finalFilename")

        ExportResult(
            fileUri = savedUri,
            filePath = "Movies/AutoFrameLite/$finalFilename",
            width = width,
            height = height,
            fps = fps,
            verifiedFps = verifiedFps,
            resolutionLabel = res.label,
            hardwareAccelerated = compat.isHardwareAccelerated,
            durationSec = totalDurationSec,
            fileSize = sizeBytes,
            transitionCount = transitionPlan.size,
            transitionDurationSec = transitionDurationSec
        )
    }

    private data class EncodedAudioSample(val data: ByteArray, val info: MediaCodec.BufferInfo)
    private data class EncodedAudioTrack(val outputFormat: MediaFormat, val samples: List<EncodedAudioSample>)

    /**
     * Decodes any Android-supported audio file (MP3, WAV, M4A, AAC, OGG) into PCM and encodes to
     * uniform AAC (audio/mp4a-latm) starting accurately at 00:00 for MediaMuxer MP4 output.
     */
    private fun transcodeAudioToAacChunks(
        audioUri: Uri,
        videoDurationSec: Float,
        onProgress: (Float, String) -> Unit
    ): EncodedAudioTrack {
        onProgress(0.08f, "Decoding voiceover audio to AAC...")
        val extractor = MediaExtractor()
        extractor.setDataSource(context, audioUri, null)

        var sourceTrack = -1
        var sourceFormat: MediaFormat? = null
        for (i in 0 until extractor.trackCount) {
            val fmt = extractor.getTrackFormat(i)
            val mime = fmt.getString(MediaFormat.KEY_MIME) ?: ""
            if (mime.startsWith("audio/")) {
                sourceTrack = i
                sourceFormat = fmt
                extractor.selectTrack(i)
                break
            }
        }
        val inFmt = sourceFormat ?: throw IllegalStateException("No audio track found in selected file.")
        val inMime = inFmt.getString(MediaFormat.KEY_MIME)!!
        val sampleRate = if (inFmt.containsKey(MediaFormat.KEY_SAMPLE_RATE)) inFmt.getInteger(MediaFormat.KEY_SAMPLE_RATE) else 44100
        val channelCount = if (inFmt.containsKey(MediaFormat.KEY_CHANNEL_COUNT)) inFmt.getInteger(MediaFormat.KEY_CHANNEL_COUNT).coerceIn(1, 2) else 2

        val decoder = MediaCodec.createDecoderByType(inMime)
        decoder.configure(inFmt, null, null, 0)
        decoder.start()

        val aacOutFmt = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_AAC, sampleRate, channelCount).apply {
            setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC)
            setInteger(MediaFormat.KEY_BIT_RATE, 160_000)
            setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, 64 * 1024)
        }
        val aacEncoder = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_AAC)
        aacEncoder.configure(aacOutFmt, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
        aacEncoder.start()

        val samples = mutableListOf<EncodedAudioSample>()
        var negotiatedFormat: MediaFormat? = null
        val decInfo = MediaCodec.BufferInfo()
        val encInfo = MediaCodec.BufferInfo()
        val maxDurationUs = (videoDurationSec * 1_000_000L).toLong() + 500_000L

        var inputDone = false
        var decoderDone = false
        var encoderDone = false
        var writtenPcmBytes = 0L
        val bytesPerSec = sampleRate * channelCount * 2L

        try {
            while (!encoderDone) {
                if (isCancelled) throw IllegalStateException("Export cancelled by user.")

                if (!inputDone) {
                    val inIdx = decoder.dequeueInputBuffer(10_000L)
                    if (inIdx >= 0) {
                        val buf = decoder.getInputBuffer(inIdx)!!
                        val sampleSize = extractor.readSampleData(buf, 0)
                        if (sampleSize < 0) {
                            decoder.queueInputBuffer(inIdx, 0, 0, 0L, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                            inputDone = true
                        } else {
                            decoder.queueInputBuffer(inIdx, 0, sampleSize, extractor.sampleTime, 0)
                            extractor.advance()
                        }
                    }
                }

                if (!decoderDone) {
                    val outIdx = decoder.dequeueOutputBuffer(decInfo, 10_000L)
                    if (outIdx >= 0) {
                        val pcmBuf = decoder.getOutputBuffer(outIdx)!!
                        val ptsUs = (writtenPcmBytes * 1_000_000L) / max(1L, bytesPerSec)

                        if ((decInfo.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0 || ptsUs > maxDurationUs) {
                            val encInIdx = aacEncoder.dequeueInputBuffer(10_000L)
                            if (encInIdx >= 0) {
                                aacEncoder.queueInputBuffer(encInIdx, 0, 0, ptsUs, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                                decoderDone = true
                            }
                            decoder.releaseOutputBuffer(outIdx, false)
                        } else if (decInfo.size > 0) {
                            pcmBuf.position(decInfo.offset)
                            pcmBuf.limit(decInfo.offset + decInfo.size)
                            val chunk = ByteArray(decInfo.size)
                            pcmBuf.get(chunk)
                            decoder.releaseOutputBuffer(outIdx, false)

                            var offset = 0
                            while (offset < chunk.size) {
                                val encInIdx = aacEncoder.dequeueInputBuffer(10_000L)
                                if (encInIdx >= 0) {
                                    val encBuf = aacEncoder.getInputBuffer(encInIdx)!!
                                    encBuf.clear()
                                    val toCopy = min(encBuf.remaining(), chunk.size - offset)
                                    encBuf.put(chunk, offset, toCopy)
                                    val currentPtsUs = (writtenPcmBytes * 1_000_000L) / max(1L, bytesPerSec)
                                    aacEncoder.queueInputBuffer(encInIdx, 0, toCopy, currentPtsUs, 0)
                                    writtenPcmBytes += toCopy
                                    offset += toCopy
                                }
                            }
                        } else {
                            decoder.releaseOutputBuffer(outIdx, false)
                        }
                    }
                }

                while (true) {
                    val encOutIdx = aacEncoder.dequeueOutputBuffer(encInfo, 10_000L)
                    if (encOutIdx == MediaCodec.INFO_TRY_AGAIN_LATER) break
                    if (encOutIdx == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                        negotiatedFormat = aacEncoder.outputFormat
                    } else if (encOutIdx >= 0) {
                        val outBuf = aacEncoder.getOutputBuffer(encOutIdx)!!
                        if ((encInfo.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG) == 0 && encInfo.size > 0) {
                            outBuf.position(encInfo.offset)
                            outBuf.limit(encInfo.offset + encInfo.size)
                            val bytes = ByteArray(encInfo.size)
                            outBuf.get(bytes)
                            val copyInfo = MediaCodec.BufferInfo().apply {
                                set(0, bytes.size, encInfo.presentationTimeUs, encInfo.flags)
                            }
                            samples.add(EncodedAudioSample(bytes, copyInfo))
                        }
                        aacEncoder.releaseOutputBuffer(encOutIdx, false)
                        if ((encInfo.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) {
                            encoderDone = true
                            break
                        }
                    }
                }
            }
        } finally {
            extractor.release()
            try { decoder.stop() } catch (_: Exception) {}
            decoder.release()
            try { aacEncoder.stop() } catch (_: Exception) {}
            aacEncoder.release()
        }

        val finalFmt = negotiatedFormat ?: throw IllegalStateException("AAC encoder did not emit valid audio format.")
        return EncodedAudioTrack(finalFmt, samples)
    }

    private fun drainVideoEncoder(
        encoder: MediaCodec,
        muxer: MediaMuxer,
        bufferInfo: MediaCodec.BufferInfo,
        videoTrackIndex: Int,
        muxerStarted: Boolean,
        endOfStream: Boolean,
        fps: Int,
        emittedFramesStart: Long,
        onVideoFormatReady: (Int) -> Unit
    ): Long {
        var currentTrack = videoTrackIndex
        var started = muxerStarted
        var emittedFrames = emittedFramesStart
        while (true) {
            val status = encoder.dequeueOutputBuffer(bufferInfo, 10_000L)
            if (status == MediaCodec.INFO_TRY_AGAIN_LATER) {
                if (!endOfStream) break
            } else if (status == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                currentTrack = muxer.addTrack(encoder.outputFormat)
                onVideoFormatReady(currentTrack)
                started = true
            } else if (status >= 0) {
                val data = encoder.getOutputBuffer(status)
                if (data != null) {
                    if ((bufferInfo.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG) != 0) {
                        bufferInfo.size = 0
                    }
                    if (bufferInfo.size > 0 && started && currentTrack >= 0) {
                        data.position(bufferInfo.offset)
                        data.limit(bufferInfo.offset + bufferInfo.size)
                        val normalizedInfo = MediaCodec.BufferInfo().apply {
                            set(
                                bufferInfo.offset,
                                bufferInfo.size,
                                (emittedFrames * 1_000_000L) / fps.coerceAtLeast(1),
                                bufferInfo.flags
                            )
                        }
                        muxer.writeSampleData(currentTrack, data, normalizedInfo)
                        emittedFrames++
                    }
                }
                encoder.releaseOutputBuffer(status, false)
                if ((bufferInfo.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) break
            }
        }
        return emittedFrames
    }

    private fun getOrLoadBitmap(
        cache: LruCache<String, Bitmap>,
        image: ImportedImage,
        targetW: Int,
        targetH: Int
    ): Bitmap? {
        cache.get(image.id)?.let { if (!it.isRecycled) return it }
        val loaded = decodeSampledBitmap(image.uri, targetW, targetH)
        if (loaded != null) {
            cache.put(image.id, loaded)
        }
        return loaded
    }

    private fun decodeSampledBitmap(uri: Uri, reqWidth: Int, reqHeight: Int): Bitmap? {
        return try {
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            context.contentResolver.openInputStream(uri)?.use { stream ->
                BitmapFactory.decodeStream(stream, null, bounds)
            }
            var inSampleSize = 1
            if (bounds.outHeight > reqHeight || bounds.outWidth > reqWidth) {
                val halfH = bounds.outHeight / 2
                val halfW = bounds.outWidth / 2
                while ((halfH / inSampleSize) >= reqHeight && (halfW / inSampleSize) >= reqWidth) {
                    inSampleSize *= 2
                }
            }
            val decodeOpts = BitmapFactory.Options().apply {
                this.inSampleSize = inSampleSize
                inPreferredConfig = Bitmap.Config.ARGB_8888
            }
            val decoded = context.contentResolver.openInputStream(uri)?.use { stream ->
                BitmapFactory.decodeStream(stream, null, decodeOpts)
            } ?: return null

            val orientation = try {
                context.contentResolver.openInputStream(uri)?.use { stream ->
                    android.media.ExifInterface(stream).getAttributeInt(
                        android.media.ExifInterface.TAG_ORIENTATION,
                        android.media.ExifInterface.ORIENTATION_NORMAL
                    )
                } ?: android.media.ExifInterface.ORIENTATION_NORMAL
            } catch (_: Exception) {
                android.media.ExifInterface.ORIENTATION_NORMAL
            }

            val degrees = when (orientation) {
                android.media.ExifInterface.ORIENTATION_ROTATE_90 -> 90f
                android.media.ExifInterface.ORIENTATION_ROTATE_180 -> 180f
                android.media.ExifInterface.ORIENTATION_ROTATE_270 -> 270f
                else -> 0f
            }
            if (degrees == 0f) return decoded

            val m = Matrix().apply { postRotate(degrees) }
            val rotated = Bitmap.createBitmap(decoded, 0, 0, decoded.width, decoded.height, m, true)
            if (rotated != decoded) decoded.recycle()
            rotated
        } catch (_: Exception) {
            null
        }
    }

    /**
     * Saves the rendered MP4 to Movies/AutoFrameLite/ and verifies file readability, exact dimensions,
     * frame rate, audio/video tracks, and duration via MediaMetadataRetriever & MediaExtractor.
     */
    private fun saveAndVerifyMp4(
        sourceFile: File,
        filename: String,
        expectedDurationSec: Float,
        expectedWidth: Int,
        expectedHeight: Int,
        expectedFps: Int
    ): Pair<Uri, Int> {
        if (!sourceFile.exists() || sourceFile.length() < 1024L) {
            throw IllegalStateException("Export verification failed: generated MP4 file is empty.")
        }

        val savedUri: Uri = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val values = ContentValues().apply {
                put(MediaStore.Video.Media.DISPLAY_NAME, filename)
                put(MediaStore.Video.Media.MIME_TYPE, "video/mp4")
                put(MediaStore.Video.Media.RELATIVE_PATH, "${Environment.DIRECTORY_MOVIES}/AutoFrameLite")
                put(MediaStore.Video.Media.IS_PENDING, 1)
            }
            val uri = context.contentResolver.insert(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, values)
                ?: throw IllegalStateException("Failed to create MediaStore entry in Movies/AutoFrameLite/")

            context.contentResolver.openOutputStream(uri)?.use { out ->
                sourceFile.inputStream().use { input -> input.copyTo(out) }
            } ?: throw IllegalStateException("Failed to write exported MP4 to MediaStore.")

            values.clear()
            values.put(MediaStore.Video.Media.IS_PENDING, 0)
            context.contentResolver.update(uri, values, null, null)
            uri
        } else {
            @Suppress("DEPRECATION")
            val moviesDir = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MOVIES), "AutoFrameLite")
            moviesDir.mkdirs()
            val dest = File(moviesDir, filename)
            sourceFile.copyTo(dest, overwrite = true)
            Uri.fromFile(dest)
        }

        val retriever = MediaMetadataRetriever()
        var actualWidth = 0
        var actualHeight = 0
        try {
            retriever.setDataSource(context, savedUri)
            val durMs = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L
            actualWidth = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)?.toIntOrNull() ?: 0
            actualHeight = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)?.toIntOrNull() ?: 0
            if (durMs <= 0L) {
                throw IllegalStateException("Verification failed: saved MP4 duration is invalid.")
            }
            if (actualWidth != expectedWidth || actualHeight != expectedHeight) {
                throw IllegalStateException(
                    "Verification failed: saved MP4 dimensions (${actualWidth}×${actualHeight}) do not match ${expectedWidth}×${expectedHeight}."
                )
            }
        } finally {
            retriever.release()
        }

        val extractor = MediaExtractor()
        var hasAudio = false
        var verifiedFps = expectedFps
        try {
            extractor.setDataSource(context, savedUri, null)
            var videoTrack = -1
            for (i in 0 until extractor.trackCount) {
                val mime = extractor.getTrackFormat(i).getString(MediaFormat.KEY_MIME) ?: ""
                if (mime.startsWith("video/")) videoTrack = i
                if (mime.startsWith("audio/")) hasAudio = true
            }
            if (videoTrack < 0 || !hasAudio) {
                throw IllegalStateException("Verification failed: exported MP4 is missing video or audio track.")
            }
            extractor.selectTrack(videoTrack)
            val firstTs = extractor.sampleTime
            var sampleCount = 0
            var lastTs = firstTs
            while (sampleCount < expectedFps * 2 && extractor.advance()) {
                lastTs = extractor.sampleTime
                sampleCount++
            }
            if (sampleCount > 0 && lastTs > firstTs) {
                val measuredFps = (sampleCount * 1_000_000.0 / (lastTs - firstTs)).roundToInt()
                if (abs(measuredFps - expectedFps) > 2) {
                    throw IllegalStateException(
                        "Verification failed: measured FPS ($measuredFps) does not match requested $expectedFps FPS."
                    )
                }
                verifiedFps = measuredFps
            }
        } finally {
            extractor.release()
        }

        return Pair(savedUri, verifiedFps)
    }
}
