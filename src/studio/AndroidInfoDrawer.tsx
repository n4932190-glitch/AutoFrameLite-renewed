import React, { useState } from 'react';
import { X } from 'lucide-react';

interface AndroidInfoDrawerProps {
  open: boolean;
  onClose: () => void;
}

const FILES = [
  {
    id: 'screen',
    label: 'AutoFrameLiteScreen.kt',
    path: '/app/src/main/java/com/autoframe/lite/ui/AutoFrameLiteScreen.kt',
    summary:
      '3-input Jetpack Compose UI (Add Images, Add Audio, Add Timestamp Script), Export Settings (480p/720p/1080p/2K/4K and 24/25/30/60 FPS with SharedPreferences persistence), Device Compatibility warnings, Export Summary, Transition Duration (0.1s–1.0s), live preview, and EXPORT VIDEO action.',
  },
  {
    id: 'encoder',
    label: 'VideoEncoder.kt',
    path: '/app/src/main/java/com/autoframe/lite/renderer/VideoEncoder.kt',
    summary:
      'MediaCodecList exact resolution & FPS capability verification (`areSizeAndRateSupported`), hardware-first H.264 + AAC transcoding & MediaMuxer MP4 export, strict no-silent-downgrade guard, Movies/AutoFrameLite/ MediaStore saving, and MediaMetadataRetriever dimension/FPS verification.',
  },
  {
    id: 'zoom',
    label: 'SmartZoomEngine.kt',
    path: '/app/src/main/java/com/autoframe/lite/renderer/SmartZoomEngine.kt',
    summary:
      '16-image repeating zoom pattern (1.00x–1.25x smooth sine easing across 8 focus points) scaling and cropping cleanly to the selected resolution with zero black borders.',
  },
  {
    id: 'transitions',
    label: 'AllTransitionsEngine.kt',
    path: '/app/src/main/java/com/autoframe/lite/renderer/AllTransitionsEngine.kt',
    summary:
      'All 32 documentary transitions, Shuffle Bag cycle protection preventing repeats until all 32 are used and preventing adjacent boundary collisions, plus 0.1s–1.0s duration clamping.',
  },
  {
    id: 'parser',
    label: 'TimestampScriptParser.kt',
    path: '/app/src/main/java/com/autoframe/lite/parser/TimestampScriptParser.kt',
    summary:
      'Strict local parser validating missing images, duplicate image references, invalid timestamps, overlaps, chronological ordering, and audio duration synchronization without silently altering the script.',
  },
] as const;

export const AndroidInfoDrawer: React.FC<AndroidInfoDrawerProps> = ({ open, onClose }) => {
  const [activeTab, setActiveTab] = useState<(typeof FILES)[number]['id']>('screen');
  if (!open) return null;

  const activeFile = FILES.find((f) => f.id === activeTab) ?? FILES[0];

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Native Android Architecture"
    >
      <div className="w-full max-w-3xl bg-[#13161F] border border-white/10 rounded-xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-white/10">
          <div>
            <h2 className="text-base font-semibold text-white">Native Android Project Files</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Kotlin & Jetpack Compose source files inside /app
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Android architecture dialog"
            className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-white/5 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-5 pt-3 flex flex-wrap gap-1.5 border-b border-white/10 pb-3">
          {FILES.map((file) => (
            <button
              key={file.id}
              type="button"
              onClick={() => setActiveTab(file.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-mono whitespace-nowrap cursor-pointer transition-colors ${
                activeTab === file.id
                  ? 'bg-blue-600 text-white'
                  : 'bg-slate-900 text-slate-300 hover:text-white'
              }`}
            >
              {file.label}
            </button>
          ))}
        </div>

        <div className="p-5 space-y-3">
          <div className="text-xs font-mono text-blue-400">{activeFile.path}</div>
          <p className="text-sm text-slate-300 leading-relaxed">{activeFile.summary}</p>
        </div>
      </div>
    </div>
  );
};
