package com.autoframe.lite.ui

import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.MediaMetadataRetriever
import android.media.MediaPlayer
import android.net.Uri
import android.provider.OpenableColumns
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.autoframe.lite.model.CompatibilityStatus
import com.autoframe.lite.model.EXPORT_FPS_OPTIONS
import com.autoframe.lite.model.ExportResolution
import com.autoframe.lite.model.ExportSettings
import com.autoframe.lite.model.ImportedAudio
import com.autoframe.lite.model.ImportedImage
import com.autoframe.lite.model.ProjectSettings
import com.autoframe.lite.parser.TimestampScriptParser
import com.autoframe.lite.renderer.AllTransitionsEngine
import com.autoframe.lite.renderer.SmartZoomEngine
import com.autoframe.lite.renderer.TimelineEvalState
import com.autoframe.lite.renderer.VideoEncoder
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlin.math.roundToInt

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AutoFrameLiteScreen() {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()

    var selectedImages by remember { mutableStateOf<List<ImportedImage>>(emptyList()) }
    var selectedAudio by remember { mutableStateOf<ImportedAudio?>(null) }
    var scriptText by remember { mutableStateOf("") }
    var transitionDurationSec by remember {
        mutableFloatStateOf(ProjectSettings.loadTransitionDuration(context))
    }
    var exportSettings by remember {
        mutableStateOf(ProjectSettings.loadExportSettings(context))
    }
    var compatibilityStatus by remember { mutableStateOf<CompatibilityStatus?>(null) }
    var isCheckingCompatibility by remember { mutableStateOf(true) }

    var isExporting by remember { mutableStateOf(false) }
    var exportProgress by remember { mutableFloatStateOf(0f) }
    var exportStage by remember { mutableStateOf("") }
    var exportResult by remember { mutableStateOf<VideoEncoder.ExportResult?>(null) }
    var exportError by remember { mutableStateOf<String?>(null) }
    var activeEncoder by remember { mutableStateOf<VideoEncoder?>(null) }

    // Synchronized preview state
    var isPreviewPlaying by remember { mutableStateOf(false) }
    var previewTimeSec by remember { mutableFloatStateOf(0f) }
    var mediaPlayer by remember { mutableStateOf<MediaPlayer?>(null) }

    val parseResult = remember(scriptText, selectedImages) {
        TimestampScriptParser.parse(scriptText, selectedImages)
    }
    val audioSync = remember(selectedAudio, parseResult.totalDurationSec) {
        TimestampScriptParser.validateAudioSync(selectedAudio, parseResult.totalDurationSec)
    }
    val transitionPlan = remember(parseResult.segments, transitionDurationSec) {
        if (parseResult.isValid) AllTransitionsEngine.buildTransitionPlan(parseResult.segments, transitionDurationSec)
        else emptyList()
    }

    LaunchedEffect(exportSettings) {
        isCheckingCompatibility = true
        val status = withContext(Dispatchers.IO) {
            VideoEncoder(context).checkCompatibility(exportSettings)
        }
        compatibilityStatus = status
        isCheckingCompatibility = false
    }

    val isCompatible = compatibilityStatus?.supported == true
    val allReady = selectedImages.isNotEmpty() && selectedAudio != null && parseResult.isValid && audioSync.isValid

    DisposableEffect(selectedAudio) {
        onDispose {
            mediaPlayer?.release()
            mediaPlayer = null
            isPreviewPlaying = false
        }
    }

    // Preview clock synchronized with audio player
    LaunchedEffect(isPreviewPlaying, allReady, parseResult.totalDurationSec) {
        if (!isPreviewPlaying || !allReady || parseResult.totalDurationSec <= 0f) return@LaunchedEffect
        while (isActive && isPreviewPlaying) {
            val mp = mediaPlayer
            val t = if (mp != null && mp.isPlaying) mp.currentPosition / 1000f else previewTimeSec + 0.033f
            if (t >= parseResult.totalDurationSec) {
                previewTimeSec = 0f
                mp?.pause()
                mp?.seekTo(0)
                isPreviewPlaying = false
                break
            }
            previewTimeSec = t
            delay(33L)
        }
    }

    // Step 1: Add Images (preserves selection order + attempts persistable URI access)
    val imagePickerLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.PickMultipleVisualMedia()
    ) { uris ->
        if (uris.isNotEmpty()) {
            selectedImages = uris.mapIndexed { idx, uri ->
                try {
                    context.contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
                } catch (_: Exception) {}

                var name = "Image_${idx + 1}.jpg"
                try {
                    context.contentResolver.query(uri, null, null, null, null)?.use { cursor ->
                        val col = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                        if (col != -1 && cursor.moveToFirst()) {
                            name = cursor.getString(col) ?: name
                        }
                    }
                } catch (_: Exception) {}

                ImportedImage("img_${idx + 1}_${System.currentTimeMillis()}", uri, name, idx + 1)
            }
            exportResult = null
            exportError = null
        }
    }

    // Step 2: Add Audio (persistent OpenDocument access for reliable decoding & export)
    val audioPickerLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenDocument()
    ) { uri: Uri? ->
        if (uri != null) {
            try {
                context.contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
            } catch (_: Exception) {}

            mediaPlayer?.release()
            mediaPlayer = null
            isPreviewPlaying = false
            previewTimeSec = 0f

            var name = "voiceover.mp3"
            var size = 0L
            try {
                context.contentResolver.query(uri, null, null, null, null)?.use { cursor ->
                    val nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    val sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE)
                    if (nameIdx != -1 && cursor.moveToFirst()) name = cursor.getString(nameIdx) ?: name
                    if (sizeIdx != -1 && cursor.moveToFirst()) size = cursor.getLong(sizeIdx)
                }
            } catch (_: Exception) {}

            var durationMs = 0L
            val retriever = MediaMetadataRetriever()
            try {
                retriever.setDataSource(context, uri)
                durationMs = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L
            } catch (_: Exception) {
            } finally {
                retriever.release()
            }

            selectedAudio = ImportedAudio(uri, name, durationMs, size)
            exportResult = null
            exportError = null
        }
    }

    // Step 3 helper: Import .txt timestamp script
    val scriptPickerLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenDocument()
    ) { uri: Uri? ->
        if (uri != null) {
            try {
                context.contentResolver.openInputStream(uri)?.bufferedReader()?.use { reader ->
                    scriptText = reader.readText()
                }
                exportResult = null
            } catch (_: Exception) {}
        }
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = {
                    Text(
                        text = "AutoFrame Lite",
                        style = MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.Bold)
                    )
                }
            )
        }
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .padding(horizontal = 16.dp, vertical = 12.dp)
                .verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(16.dp)
        ) {
            // STEP 1 — ADD IMAGES
            Card(
                shape = RoundedCornerShape(14.dp),
                modifier = Modifier.fillMaxWidth()
            ) {
                Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column {
                            Text("1. Add Images", style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold))
                            Text(
                                text = if (selectedImages.isEmpty()) "Select images in sequence" else "${selectedImages.size} images imported",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                        Button(
                            onClick = {
                                imagePickerLauncher.launch(
                                    PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)
                                )
                            }
                        ) {
                            Text(if (selectedImages.isEmpty()) "Add Images" else "Replace")
                        }
                    }

                    if (selectedImages.isNotEmpty()) {
                        LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            items(selectedImages) { img ->
                                Surface(
                                    shape = RoundedCornerShape(8.dp),
                                    color = MaterialTheme.colorScheme.surface,
                                    tonalElevation = 1.dp
                                ) {
                                    Column(modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp)) {
                                        Text("Image ${img.index}", style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.Bold))
                                        Text(img.name, style = MaterialTheme.typography.bodySmall, maxLines = 1)
                                    }
                                }
                            }
                        }
                    }
                }
            }

            // STEP 2 — ADD AUDIO
            Card(
                shape = RoundedCornerShape(14.dp),
                modifier = Modifier.fillMaxWidth()
            ) {
                Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text("2. Add Audio", style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold))
                            val audioSub = selectedAudio?.let {
                                "${it.name} · ${TimestampScriptParser.formatSeconds(it.durationSec, true)}"
                            } ?: "Import voiceover audio (MP3, WAV, M4A, AAC)"
                            Text(audioSub, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        Button(onClick = { audioPickerLauncher.launch(arrayOf("audio/*")) }) {
                            Text(if (selectedAudio == null) "Add Audio" else "Replace")
                        }
                    }
                }
            }

            // STEP 3 — ADD TIMESTAMP SCRIPT
            Card(
                shape = RoundedCornerShape(14.dp),
                modifier = Modifier.fillMaxWidth()
            ) {
                Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text("3. Add Timestamp Script", style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold))
                        OutlinedButton(onClick = { scriptPickerLauncher.launch(arrayOf("text/plain")) }) {
                            Text("Import .txt")
                        }
                    }
                    OutlinedTextField(
                        value = scriptText,
                        onValueChange = {
                            scriptText = it
                            exportResult = null
                        },
                        placeholder = {
                            Text("00:00:00 - 00:00:05 | Image 1\n00:00:05 - 00:00:09 | Image 2")
                        },
                        modifier = Modifier.fillMaxWidth().height(140.dp),
                        textStyle = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace)
                    )
                }
            }

            // AUTOMATIC PREVIEW + TRANSITION DURATION CONTROL (ONLY SETTING)
            Card(
                shape = RoundedCornerShape(14.dp),
                modifier = Modifier.fillMaxWidth()
            ) {
                Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text("Automatic Documentary Preview", style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold))

                    DocumentaryPreviewCanvas(
                        isReady = allReady,
                        segments = parseResult.segments,
                        transitions = transitionPlan,
                        timeSec = previewTimeSec
                    )

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        FilledTonalButton(
                            enabled = allReady && !isExporting,
                            onClick = {
                                if (isPreviewPlaying) {
                                    mediaPlayer?.pause()
                                    isPreviewPlaying = false
                                } else {
                                    val audio = selectedAudio ?: return@FilledTonalButton
                                    if (mediaPlayer == null) {
                                        mediaPlayer = MediaPlayer().apply {
                                            setDataSource(context, audio.uri)
                                            prepare()
                                        }
                                    }
                                    mediaPlayer?.seekTo((previewTimeSec * 1000).toInt())
                                    mediaPlayer?.start()
                                    isPreviewPlaying = true
                                }
                            }
                        ) {
                            Text(if (isPreviewPlaying) "Pause" else "Preview")
                        }

                        Text(
                            text = "${TimestampScriptParser.formatSeconds(previewTimeSec)} / ${TimestampScriptParser.formatSeconds(parseResult.totalDurationSec)}",
                            style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace)
                        )
                    }

                    HorizontalDivider()

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text("Transition Duration", style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium))
                        Text(
                            text = String.format("%.1fs", transitionDurationSec),
                            style = MaterialTheme.typography.bodyMedium.copy(fontFamily = FontFamily.Monospace, fontWeight = FontWeight.Bold),
                            color = MaterialTheme.colorScheme.primary
                        )
                    }

                    Slider(
                        value = transitionDurationSec,
                        onValueChange = { raw ->
                            val snapped = ((raw * 10f).roundToInt() / 10f).coerceIn(0.1f, 1.0f)
                            transitionDurationSec = ProjectSettings.saveTransitionDuration(context, snapped)
                            exportResult = null
                        },
                        valueRange = 0.1f..1.0f,
                        steps = 8,
                        enabled = !isExporting
                    )
                }
            }

            // EXPORT SETTINGS (Resolution + FPS + Device Compatibility Check)
            Card(
                shape = RoundedCornerShape(14.dp),
                modifier = Modifier.fillMaxWidth()
            ) {
                Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text("Export Settings", style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold))
                        val statusLabel = when {
                            isCheckingCompatibility -> "Checking encoder..."
                            compatibilityStatus?.isHardwareAccelerated == true -> "H.264 HW Ready"
                            isCompatible -> "H.264 Ready"
                            else -> "Unsupported"
                        }
                        Text(
                            text = statusLabel,
                            style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
                            color = if (isCompatible || isCheckingCompatibility) MaterialTheme.colorScheme.onSurfaceVariant
                            else MaterialTheme.colorScheme.error
                        )
                    }

                    // Video Resolution selector (480p, 720p, 1080p, 2K, 4K)
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(
                            text = "Video Resolution (${exportSettings.resolution.width} × ${exportSettings.resolution.height})",
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(6.dp)
                        ) {
                            ExportResolution.entries.forEach { res ->
                                val selected = exportSettings.resolution == res
                                OutlinedButton(
                                    onClick = {
                                        exportSettings = ProjectSettings.saveExportSettings(
                                            context,
                                            exportSettings.copy(resolution = res)
                                        )
                                        exportResult = null
                                        exportError = null
                                    },
                                    enabled = !isExporting,
                                    shape = RoundedCornerShape(10.dp),
                                    contentPadding = PaddingValues(horizontal = 4.dp, vertical = 8.dp),
                                    colors = ButtonDefaults.outlinedButtonColors(
                                        containerColor = if (selected) MaterialTheme.colorScheme.primary else Color.Transparent,
                                        contentColor = if (selected) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurface
                                    ),
                                    modifier = Modifier.weight(1f)
                                ) {
                                    Text(
                                        text = res.label,
                                        style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.Bold),
                                        maxLines = 1
                                    )
                                }
                            }
                        }
                    }

                    // Frame Rate selector (24, 25, 30, 60 FPS)
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(
                            text = "Frame Rate",
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(6.dp)
                        ) {
                            EXPORT_FPS_OPTIONS.forEach { fpsOption ->
                                val selected = exportSettings.fps == fpsOption
                                OutlinedButton(
                                    onClick = {
                                        exportSettings = ProjectSettings.saveExportSettings(
                                            context,
                                            exportSettings.copy(fps = fpsOption)
                                        )
                                        exportResult = null
                                        exportError = null
                                    },
                                    enabled = !isExporting,
                                    shape = RoundedCornerShape(10.dp),
                                    contentPadding = PaddingValues(horizontal = 4.dp, vertical = 8.dp),
                                    colors = ButtonDefaults.outlinedButtonColors(
                                        containerColor = if (selected) MaterialTheme.colorScheme.primary else Color.Transparent,
                                        contentColor = if (selected) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurface
                                    ),
                                    modifier = Modifier.weight(1f)
                                ) {
                                    Text(
                                        text = "$fpsOption FPS",
                                        style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.Bold),
                                        maxLines = 1
                                    )
                                }
                            }
                        }
                    }

                    val compat = compatibilityStatus
                    if (!isCheckingCompatibility && compat != null && !compat.supported) {
                        Surface(
                            shape = RoundedCornerShape(10.dp),
                            color = MaterialTheme.colorScheme.errorContainer.copy(alpha = 0.45f)
                        ) {
                            Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                Text(
                                    text = compat.warningMessage ?: "Selected configuration is unsupported on this device.",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.error
                                )
                                compat.suggestedSettings?.let { suggested ->
                                    FilledTonalButton(
                                        onClick = {
                                            exportSettings = ProjectSettings.saveExportSettings(context, suggested)
                                            exportResult = null
                                            exportError = null
                                        },
                                        enabled = !isExporting
                                    ) {
                                        Text("Use ${suggested.resolution.label} · ${suggested.fps} FPS")
                                    }
                                }
                            }
                        }
                    }
                }
            }

            // VALIDATION STATUS
            Card(
                colors = CardDefaults.cardColors(
                    containerColor = if (allReady) MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.35f)
                    else MaterialTheme.colorScheme.errorContainer.copy(alpha = 0.35f)
                ),
                shape = RoundedCornerShape(14.dp),
                modifier = Modifier.fillMaxWidth()
            ) {
                Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Icon(
                            imageVector = if (allReady) Icons.Default.CheckCircle else Icons.Default.Warning,
                            contentDescription = null,
                            tint = if (allReady) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.error
                        )
                        Text(
                            text = if (allReady) "Ready to Export Documentary Video" else "Validation Required",
                            style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.Bold)
                        )
                    }

                    parseResult.errors.forEach { err ->
                        Text("• $err", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                    }
                    if (!audioSync.isValid) {
                        Text("• ${audioSync.message}", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                    } else if (allReady) {
                        Text("• ${audioSync.message}", style = MaterialTheme.typography.bodySmall)
                    }
                }
            }

            // EXPORT SUMMARY
            Card(
                shape = RoundedCornerShape(14.dp),
                modifier = Modifier.fillMaxWidth()
            ) {
                Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text("Export Summary", style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.Bold))
                    Text(
                        text = "Selected Resolution: ${exportSettings.resolution.label} (${exportSettings.resolution.width} × ${exportSettings.resolution.height})",
                        style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace)
                    )
                    Text(
                        text = "Selected FPS: ${exportSettings.fps} FPS",
                        style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace)
                    )
                    Text(
                        text = "Output Format: MP4 · Video Codec: H.264 · Audio Codec: AAC",
                        style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
            }

            // PROMINENT SINGLE CTA: EXPORT VIDEO
            Button(
                onClick = {
                    val audio = selectedAudio ?: return@Button
                    if (!allReady || !isCompatible || isExporting) return@Button
                    mediaPlayer?.pause()
                    isPreviewPlaying = false
                    isExporting = true
                    exportProgress = 0f
                    exportError = null
                    exportResult = null

                    scope.launch {
                        val encoder = VideoEncoder(context)
                        activeEncoder = encoder
                        try {
                            exportResult = encoder.encodeVideo(
                                segments = parseResult.segments,
                                images = selectedImages,
                                audio = audio,
                                transitionDurationSec = transitionDurationSec,
                                exportSettings = exportSettings
                            ) { pct, stage ->
                                exportProgress = pct
                                exportStage = stage
                            }
                        } catch (e: Exception) {
                            exportError = e.localizedMessage ?: "Export failed."
                        } finally {
                            isExporting = false
                            activeEncoder = null
                        }
                    }
                },
                enabled = allReady && isCompatible && !isCheckingCompatibility && !isExporting,
                modifier = Modifier.fillMaxWidth().height(56.dp),
                shape = RoundedCornerShape(14.dp)
            ) {
                if (isExporting) {
                    Text("EXPORTING (${(exportProgress * 100).toInt()}%)")
                } else {
                    Text(
                        text = "EXPORT VIDEO (${exportSettings.resolution.label} · ${exportSettings.fps} FPS)",
                        style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Bold)
                    )
                }
            }

            if (isExporting) {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    LinearProgressIndicator(progress = { exportProgress }, modifier = Modifier.fillMaxWidth())
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        Text(exportStage, style = MaterialTheme.typography.bodySmall)
                        TextButton(onClick = { activeEncoder?.cancel() }) {
                            Text("Cancel", color = MaterialTheme.colorScheme.error)
                        }
                    }
                }
            }

            exportError?.let { msg ->
                Text(msg, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
            }

            exportResult?.let { res ->
                Card(
                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.tertiaryContainer.copy(alpha = 0.5f)),
                    shape = RoundedCornerShape(14.dp),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text("Video Exported & Verified!", style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.Bold))
                        Text("Saved to: ${res.filePath}", style = MaterialTheme.typography.bodySmall)
                        Text(
                            text = "Resolution: ${res.width}×${res.height} (${res.resolutionLabel}) · ${res.verifiedFps} FPS · H.264 / AAC · Duration: ${String.format("%.1f", res.durationSec)}s",
                            style = MaterialTheme.typography.bodySmall
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun DocumentaryPreviewCanvas(
    isReady: Boolean,
    segments: List<com.autoframe.lite.model.TimelineSegment>,
    transitions: List<com.autoframe.lite.renderer.BoundaryTransition>,
    timeSec: Float
) {
    val context = LocalContext.current
    val previewW = 640
    val previewH = 360

    val previewBitmaps = remember(segments) { mutableStateMapOf<String, Bitmap>() }
    val offA = remember { Bitmap.createBitmap(previewW, previewH, Bitmap.Config.ARGB_8888) }
    val offB = remember { Bitmap.createBitmap(previewW, previewH, Bitmap.Config.ARGB_8888) }
    val offComposite = remember { Bitmap.createBitmap(previewW, previewH, Bitmap.Config.ARGB_8888) }

    LaunchedEffect(segments) {
        val neededIds = segments.mapNotNull { it.matchedImage?.id }.toSet()
        previewBitmaps.keys.filter { it !in neededIds }.forEach { id ->
            previewBitmaps.remove(id)?.recycle()
        }
        segments.forEach { seg ->
            val img = seg.matchedImage ?: return@forEach
            if (!previewBitmaps.containsKey(img.id)) {
                try {
                    val opts = BitmapFactory.Options().apply { inSampleSize = 2 }
                    context.contentResolver.openInputStream(img.uri)?.use { stream ->
                        BitmapFactory.decodeStream(stream, null, opts)?.let { bmp ->
                            previewBitmaps[img.id] = bmp
                        }
                    }
                } catch (_: Exception) {}
            }
        }
    }

    DisposableEffect(Unit) {
        onDispose {
            previewBitmaps.values.forEach { if (!it.isRecycled) it.recycle() }
            previewBitmaps.clear()
            if (!offA.isRecycled) offA.recycle()
            if (!offB.isRecycled) offB.recycle()
            if (!offComposite.isRecycled) offComposite.recycle()
        }
    }

    Box(
        modifier = Modifier
            .fillMaxWidth()
            .aspectRatio(16f / 9f)
    ) {
        Canvas(modifier = Modifier.fillMaxSize()) {
            drawRect(Color(0xFF0D1017))
            if (!isReady || segments.isEmpty()) return@Canvas

            val native = drawContext.canvas.nativeCanvas
            val w = size.width.toInt().coerceAtLeast(1)
            val h = size.height.toInt().coerceAtLeast(1)

            when (val eval = AllTransitionsEngine.evaluateAtTime(timeSec, segments, transitions)) {
                is TimelineEvalState.Single -> {
                    val bmp = segments[eval.segmentIndex].matchedImage?.let { previewBitmaps[it.id] }
                    SmartZoomEngine.drawFrame(native, bmp, w, h, eval.segmentProgress, eval.segmentIndex)
                }
                is TimelineEvalState.Transition -> {
                    val bmpA = segments[eval.fromSegmentIndex].matchedImage?.let { previewBitmaps[it.id] }
                    val bmpB = segments[eval.toSegmentIndex].matchedImage?.let { previewBitmaps[it.id] }
                    val cA = android.graphics.Canvas(offA)
                    val cB = android.graphics.Canvas(offB)
                    cA.drawColor(android.graphics.Color.BLACK)
                    SmartZoomEngine.drawFrame(cA, bmpA, previewW, previewH, eval.fromProgress, eval.fromSegmentIndex)
                    cB.drawColor(android.graphics.Color.BLACK)
                    SmartZoomEngine.drawFrame(cB, bmpB, previewW, previewH, eval.toProgress, eval.toSegmentIndex)
                    val cOut = android.graphics.Canvas(offComposite)
                    AllTransitionsEngine.renderTransition(
                        cOut, offA, offB, eval.transition.transitionType, eval.transitionProgress, previewW, previewH
                    )
                    native.drawBitmap(offComposite, null, android.graphics.RectF(0f, 0f, w.toFloat(), h.toFloat()), null)
                }
            }
        }
    }
}
