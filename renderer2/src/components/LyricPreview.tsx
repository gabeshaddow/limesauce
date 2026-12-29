// The big preview of the Lyrics videos page: a few real seconds of the video with the person's own words,
// drawn by the same code as the finished file. While a new one is being drawn the old one keeps playing.
import React, { useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Loader2, Pause, Play, Volume2, VolumeX } from 'lucide-react'
import { fileUrl } from '../lib/fileUrl'
import { useViewVisible } from '../lib/visibility'
import { useReducedMotion } from './LyricGallery'
import { fmtClock } from '../lib/lyricStudio'

export interface Clip { file: string; start: number; end: number }

export function LyricPreview({ clip, sample, busy, shape, message, onStep }: {
  /** The person's own video. Without one the picked template's own sample shows. */
  clip: Clip | null; sample: string | null; busy: boolean; shape: { w: number; h: number }; message: React.ReactNode; onStep: ((by: 1 | -1) => void) | null
}) {
  const src = clip?.file || sample || ''
  const [shown, setShown] = useState('')
  const [sound, setSound] = useState(false)
  const reduced = useReducedMotion(), page = useViewVisible()
  const [held, setHeld] = useState(reduced)      // paused by hand, or from the start with reduced motion
  const el = useRef<HTMLVideoElement>(null)
  useEffect(() => { if (reduced) setHeld(true) }, [reduced])
  const playing = !held && page
  useEffect(() => { const v = el.current; if (!v) return; if (playing) void v.play().catch(() => {}); else v.pause() }, [playing, shown])
  const box = clip ? shape : { w: 9, h: 16 }
  const layers = [...new Set([shown, src].filter(Boolean))]
  return (
    <div data-lyric-preview={clip ? 'mine' : 'sample'}>
      <div className="flex items-center justify-center">
        <div className="relative overflow-hidden rounded-2xl border border-line bg-black shadow-[var(--shadow-card)]" style={{ aspectRatio: `${box.w} / ${box.h}`, width: `min(100%, calc(max(280px, min(54vh, 100vh - 385px, 560px)) * ${box.w / box.h}))` }}>
          {layers.map(f => (
            <video key={f} ref={f === (shown || src) ? el : undefined} src={fileUrl(f)} muted={!sound || !clip || f !== shown} loop playsInline autoPlay={playing} preload="auto" aria-label={clip ? 'Preview of your video' : 'Preview of the template'}
              onLoadedData={e => { setShown(f === src ? src : shown); if (!playing) { const v = e.currentTarget; v.currentTime = v.duration * 0.42 } }}
              className="absolute inset-0 h-full w-full object-contain" style={{ opacity: f === shown ? 1 : 0 }} />
          ))}
          {busy && <span className="absolute left-2 top-2 inline-flex items-center gap-2 rounded-full bg-black/70 px-2 py-1 text-caption text-white" role="status"><Loader2 size={12} className="animate-spin" /> Drawing</span>}
        </div>
      </div>
      <div className="mt-2 flex min-h-8 items-center justify-center gap-2">
        {clip && onStep && <button type="button" className="btn btn-sm btn-icon" aria-label="Earlier part of the video" title="Earlier part" onClick={() => onStep(-1)}><ChevronLeft size={14} /></button>}
        <button type="button" className="btn btn-sm btn-icon" aria-label={held ? 'Play the preview' : 'Pause the preview'} title={held ? 'Play' : 'Pause'} onClick={() => setHeld(h => !h)}>{held ? <Play size={14} /> : <Pause size={14} />}</button>
        {clip && <button type="button" className="btn btn-sm btn-icon" aria-label={sound ? 'Turn the sound off' : 'Turn the sound on'} title={sound ? 'Sound off' : 'Sound on'} aria-pressed={sound} onClick={() => { setSound(s => !s); setHeld(false) }}>{sound ? <Volume2 size={14} /> : <VolumeX size={14} />}</button>}
        {clip && onStep && <button type="button" className="btn btn-sm btn-icon" aria-label="Later part of the video" title="Later part" onClick={() => onStep(1)}><ChevronRight size={14} /></button>}
        {clip && <span className="ml-1 text-caption tabular-nums text-faint">{fmtClock(clip.start)} to {fmtClock(clip.end)} of the song</span>}
      </div>
      {message && <div className="mt-1 text-center text-caption text-dim" data-lyric-preview-note>{message}</div>}
    </div>
  )
}
