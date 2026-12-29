import React, { useEffect, useRef, useState } from 'react'
import { playSlots, type PlaySlots } from '../lib/playSlots'

// Shared preview player: cached poster, lazy source, visibility and reduced-motion aware.
// At most three previews play at once across the app (playSlots); the oldest one yields.
export function LazyVideo({ src, poster, className = '', label, onError, controls = false, playOnHover = false, active = false, slots = playSlots }: { /** A gallery of tiny films brings its own, larger pool. */ slots?: PlaySlots; src: string; poster?: string; className?: string; label: string; onError?: () => void; controls?: boolean; playOnHover?: boolean; active?: boolean }) {
  const ref = useRef<HTMLVideoElement | null>(null)
  const [visible, setVisible] = useState(false)
  const [intent, setIntent] = useState(false)
  const [reduced, setReduced] = useState(() => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches)
  const [foreground, setForeground] = useState(() => typeof document === 'undefined' || !document.hidden)
  const [loaded, setLoaded] = useState(false)
  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    const motion = () => setReduced(mq?.matches || false)
    const visibility = () => setForeground(!document.hidden)
    mq?.addEventListener('change', motion); document.addEventListener('visibilitychange', visibility)
    return () => { mq?.removeEventListener('change', motion); document.removeEventListener('visibilitychange', visibility) }
  }, [])
  useEffect(() => {
    const v = ref.current
    setLoaded(false)
    if (!v) return
    if (typeof IntersectionObserver === 'undefined') { setVisible(true); return }
    const io = new IntersectionObserver(entries => setVisible(entries.some(e => e.isIntersecting)), { threshold: 0.01 })
    io.observe(v)
    return () => { io.disconnect(); v.pause() }
  }, [src])
  const wants = visible && foreground && !reduced && (!playOnHover || intent || active)
  const [granted, setGranted] = useState(false)
  useEffect(() => {
    if (!wants) { setGranted(false); return }
    setGranted(true)
    return slots.acquire(() => setGranted(false))
  }, [wants, slots])
  const playing = wants && granted
  useEffect(() => { if (playing) setLoaded(true) }, [playing])
  useEffect(() => {
    const v = ref.current
    if (!v) return
    if (playing && loaded) void v.play().catch(() => { /* autoplay refused: cached poster stays */ })
    else v.pause()
  }, [playing, loaded, src])
  return <video ref={ref} src={loaded ? src : undefined} poster={poster} muted loop playsInline preload={loaded ? 'metadata' : 'none'} controls={controls}
    tabIndex={playOnHover && controls ? 0 : undefined} onMouseEnter={() => setIntent(true)} onMouseLeave={() => setIntent(false)} onFocus={() => setIntent(true)} onBlur={() => setIntent(false)}
    onPlay={() => { if (!visible || !foreground) ref.current?.pause() }}
    onPointerDown={() => { if (controls && visible) setLoaded(true) }}
    onKeyDown={e => { if (controls && visible && (e.key === 'Enter' || e.key === ' ')) setLoaded(true) }}
    aria-label={label} data-lazy-video={loaded ? 'loaded' : 'waiting'} data-motion={reduced ? 'reduced' : 'full'} className={className} onError={onError} />
}
