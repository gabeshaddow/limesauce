// Real YouTube thumbnails, read the same way the idea details always did: the engine looks in its own
// cache on this PC first, then asks YouTube for the public picture (opportunityThumbs, five at a time).
// A picture is asked for only once it is about to be on screen. No picture means a plain tile, never a stand-in.
import { useEffect, useRef, useState } from 'react'
import { Play } from 'lucide-react'
import { siq } from './shared'

const known = new Map<string, string | null>()
const waiting = new Map<string, Set<(v: string | null) => void>>()
let queue: string[] = []
let busy = false

async function drain() {
  if (busy) return
  busy = true
  try {
    await new Promise(r => setTimeout(r, 40)) // let one screen of cards ask together
    while (queue.length) {
      const ids = queue.splice(0, 5)
      let got: Record<string, string | null> = {}, answered = false
      try { const r = await siq('opportunityThumbs', { ids }); answered = !!r?.ok; got = (r?.ok && r.thumbs) || {} } catch { /* the plain tile stays */ }
      for (const id of ids) {
        const v = got[id] || null
        if (answered) known.set(id, v) // no answer is not "no picture": the next card asks again
        for (const fn of waiting.get(id) || []) fn(v)
        waiting.delete(id)
      }
    }
  } finally { busy = false }
}
function ask(id: string, fn: (v: string | null) => void) {
  const set = waiting.get(id)
  if (set) { set.add(fn) } else { waiting.set(id, new Set([fn])); queue.push(id); void drain() }
  return () => { waiting.get(id)?.delete(fn) }
}

export function YtThumb({ id, className = '', label }: { id: string; className?: string; label?: string }) {
  const [src, setSrc] = useState<string | null | undefined>(() => known.get(id))
  const box = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (known.has(id)) { setSrc(known.get(id)); return }
    setSrc(undefined)
    let off: (() => void) | undefined
    const io = new IntersectionObserver(es => { if (!es.some(e => e.isIntersecting)) return; io.disconnect(); off = ask(id, setSrc) }, { rootMargin: '120px' })
    if (box.current) io.observe(box.current)
    return () => { io.disconnect(); off?.() }
  }, [id])
  return (
    <span ref={box} className={`yt-thumb ${className}`} data-thumb={src ? 'ready' : src === undefined ? 'waiting' : 'none'}>
      {src ? <img src={src} alt="" onError={() => { known.set(id, null); setSrc(null) }} /> : <Play size={16} aria-hidden="true" />}
      {label && <span className="yt-thumb-label">{label}</span>}
    </span>
  )
}
