import React, { useEffect, useRef, useState } from 'react'
import { FileQuestion, Film, ImageOff, Music } from 'lucide-react'
import { thumbCache, thumbKind, thumbRef, sourceLabel, emptyLabel, motionStill, type ThumbKind, type ThumbResult } from '../lib/thumbs'
import { fileUrl } from '../lib/fileUrl'
import { playSlots } from '../lib/playSlots'
import { useViewVisible } from '../lib/visibility'

// The one card preview for a real local file. It asks the main process for a thumbnail only once the
// card is near the screen, shows the real picture (a frame, the picture itself, the song's cover art or
// a picture of its sound wave), and for a video plays the real file while the pointer is on it. With
// nothing real to show it is an honest, quiet tile that says so. It never shows a stand-in picture.

const ICONS: Record<ThumbKind, typeof Film> = { video: Film, image: ImageOff, audio: Music, other: FileQuestion }

export function MediaThumb({ file, kind: kindIn, alt, className = '', width = 320, hoverPlay = true, fit = 'cover', faces = false, label = true, playing = false }: {
  /** A local path, a file:/// URL, or a URL from this PC's media server or ComfyUI. A web link gets the empty tile. */
  file: string | null | undefined
  kind?: ThumbKind
  alt: string
  className?: string
  /** The width the thumbnail is made at (snapped to 160, 320, 480 or 720). At 160 or less the empty tile shows only its icon. */
  width?: number
  /** A video plays (muted, looped) while pointed at or focused. */
  hoverPlay?: boolean
  fit?: 'cover' | 'contain'
  /** A tall picture in a wide card keeps its upper part, where the face is, instead of its middle. */
  faces?: boolean | 'lower'
  /** Says "Sound wave" or "Cover art" in a corner when the picture is not of the thing itself. */
  label?: boolean
  /** Play now, for example when the card around it is hovered. */
  playing?: boolean
}) {
  const ref = thumbRef(file)
  const path = ref ? ref.key : null
  const kind = kindIn || thumbKind(path || file)
  // A URL the page can already show (this PC's media server, or a blob/data/web URL a page made itself):
  // when no thumbnail can be made from it, the real thing is shown as it is, never a stand-in.
  const raw = String(file || '')
  const direct = ref?.play || (!ref && /^(blob:|data:|https?:)/i.test(raw) ? raw : '')
  const box = useRef<HTMLDivElement | null>(null)
  const [near, setNear] = useState(false)
  const [res, setRes] = useState<ThumbResult | undefined>(() => (path ? thumbCache().peek(path, width) : undefined))
  const [broken, setBroken] = useState(false)
  const [rawBroken, setRawBroken] = useState(false)
  const [hover, setHover] = useState(false)
  const [slot, setSlot] = useState(false)
  // The app's own Reduced motion choice counts as much as the system's.
  const reduced = motionStill()
  // A kept-alive page that is hidden, or a minimized window, plays nothing (and holds no play slot).
  const shown = useViewVisible()

  useEffect(() => { setBroken(false); setRawBroken(false); setRes(path ? thumbCache().peek(path, width) : undefined) }, [path, width])
  useEffect(() => {
    const el = box.current
    if (!el || near) return
    if (typeof IntersectionObserver === 'undefined') { setNear(true); return }
    const io = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) { setNear(true); io.disconnect() } }, { rootMargin: '300px 0px' })
    io.observe(el)
    return () => io.disconnect()
  }, [near])
  useEffect(() => {
    if (!near || !path || res || kind === 'other') return
    let live = true
    void thumbCache().get(path, width).then(r => { if (live) setRes(r) })
    return () => { live = false }
  }, [near, path, width, res, kind])

  const wantPlay = kind === 'video' && !!(path || direct) && hoverPlay && !reduced && shown && (hover || playing)
  useEffect(() => {
    if (!wantPlay) { setSlot(false); return }
    setSlot(true)
    return playSlots.acquire(() => setSlot(false))
  }, [wantPlay])

  const pic = res?.file && !broken ? fileUrl(res.file) : ''
  const Icon = ICONS[kind]
  const waiting = !!path && kind !== 'other' && (!near || !res)
  // A picture or clip the page can draw is shown as it is when no smaller copy could be made (no video helper on this PC yet).
  const itself = path && (kind === 'image' ? /\.(png|jpe?g|webp|gif|bmp)$/i : kind === 'video' ? /\.(mp4|webm)$/i : /$^/).test(path) && !/not there/i.test(res?.error || '') ? fileUrl(path) : ''
  const fallback = !pic && !waiting && !rawBroken && (kind === 'image' || kind === 'video') ? direct || itself : ''
  const tag = label ? sourceLabel(res?.source ?? null) : ''
  const objectFit = fit === 'contain' ? 'object-contain' : faces === 'lower' ? 'object-cover object-[50%_25%]' : faces ? 'object-cover object-[50%_20%]' : 'object-cover'

  return (
    <div ref={box} className={`relative overflow-hidden bg-elevated/60 ${className}`} data-thumb={pic ? (res?.source || 'picture') : fallback ? 'direct' : waiting ? 'waiting' : 'empty'} data-thumb-kind={kind}
      onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)} onFocus={() => setHover(true)} onBlur={() => setHover(false)}>
      {pic && res?.source === 'wave' ? (
        <div role="img" aria-label={alt} className="absolute inset-x-3 inset-y-[22%] bg-[var(--color-dim)]"
          style={{ WebkitMaskImage: `url("${pic}")`, maskImage: `url("${pic}")`, WebkitMaskSize: '100% 100%', maskSize: '100% 100%', WebkitMaskRepeat: 'no-repeat', maskRepeat: 'no-repeat' }} />
      ) : pic ? (
        <img src={pic} alt={alt} loading="lazy" decoding="async" draggable={false} className={`absolute inset-0 h-full w-full ${objectFit}`} onError={() => setBroken(true)} />
      ) : fallback && kind === 'image' ? (
        <img src={fallback} alt={alt} loading="lazy" decoding="async" draggable={false} className={`absolute inset-0 h-full w-full ${objectFit}`} onError={() => setRawBroken(true)} />
      ) : fallback ? (
        <video src={fallback} muted playsInline preload="metadata" aria-label={alt} className={`absolute inset-0 h-full w-full ${objectFit}`} onError={() => setRawBroken(true)} />
      ) : waiting ? (
        <div className="absolute inset-0 animate-pulse motion-reduce:animate-none bg-elevated/40" aria-hidden="true" />
      ) : (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 px-2 text-center" role="img" aria-label={`${alt}: ${emptyLabel(kind, res?.error)}`}>
          <Icon size={16} className="text-faint" aria-hidden="true" />
          {width > 160 && <span className="text-caption text-faint">{emptyLabel(kind, res?.error)}</span>}
        </div>
      )}
      {wantPlay && slot && (path || direct) && (
        <video src={direct || fileUrl(path!)} poster={pic || undefined} muted loop autoPlay playsInline preload="none" aria-hidden="true" tabIndex={-1}
          className={`absolute inset-0 h-full w-full ${objectFit}`} onError={() => setSlot(false)} />
      )}
      {tag && pic && <span className="absolute bottom-1 left-1 rounded bg-surface/85 px-2 py-0.5 text-micro text-dim">{tag}</span>}
    </div>
  )
}
