// The template cards of the Lyrics videos page: tall moving previews, in groups. Every preview is a real
// lyric video made by the same code (scripts/lyric-previews.cjs). Only the cards on screen play, and none
// play when Windows is set to reduce motion: then each card shows a still from its own preview.
import React, { useEffect, useRef, useState } from 'react'
import { Check } from 'lucide-react'
import { fileUrl } from '../lib/fileUrl'
import { useViewVisible } from '../lib/visibility'
import type { Template } from '../lib/lyricStudio'

/** True while the person asks for less motion. */
export function useReducedMotion(): boolean {
  const [on, setOn] = useState(() => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches)
  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    const change = () => setOn(!!mq?.matches)
    mq?.addEventListener('change', change)
    return () => mq?.removeEventListener('change', change)
  }, [])
  return on
}

/** A small silent loop. It loads when it first comes near the screen and plays only while it is on it. */
function Loop({ src, label }: { src: string; label: string }) {
  const ref = useRef<HTMLVideoElement>(null)
  const page = useViewVisible(), still = useReducedMotion()
  const [near, setNear] = useState(false)
  const [on, setOn] = useState(false)
  useEffect(() => {
    const v = ref.current
    if (!v) return
    const io = new IntersectionObserver(es => { for (const e of es) { setOn(e.isIntersecting); if (e.isIntersecting) setNear(true) } }, { threshold: 0.15 })
    io.observe(v)
    return () => io.disconnect()
  }, [])
  const play = on && page && !still
  useEffect(() => {
    const v = ref.current
    if (!v || !near) return
    if (play) void v.play().catch(() => { /* the first frame stays */ }); else v.pause()
  }, [play, near])
  // A still from the part where the words are up, never an empty first frame.
  const seek = () => { const v = ref.current; if (v && !play && v.duration > 0) v.currentTime = v.duration * 0.42 }
  return <video ref={ref} src={near ? fileUrl(src) : undefined} muted loop playsInline preload={near ? 'auto' : 'none'} aria-label={label} onLoadedMetadata={seek} data-lyric-loop={play ? 'playing' : 'still'} className="absolute inset-0 h-full w-full object-cover" />
}

export function LyricGallery({ groups, templates, value, onPick }: { groups: string[]; templates: Template[]; value: string; onPick: (id: string) => void }) {
  const [group, setGroup] = useState('All')
  const shown = group === 'All' ? groups : [group]
  return (
    <div data-lyric-gallery>
      <div className="flex flex-wrap gap-2" role="group" aria-label="Kinds of template">
        {['All', ...groups].map(g => <button key={g} type="button" className="btn btn-sm rounded-full" aria-pressed={group === g} onClick={() => setGroup(g)}>{g}</button>)}
      </div>
      <div className="mt-4 space-y-6">
        {shown.map(g => (
          <section key={g} aria-label={g}>
            {group === 'All' && <h3 className="mb-2 text-body font-semibold text-dim">{g}</h3>}
            <div className="grid grid-cols-2 gap-4 @lg:grid-cols-4">
              {templates.filter(t => t.group === g).map(t => {
                const on = t.id === value
                return (
                  <button key={t.id} type="button" onClick={() => onPick(t.id)} aria-pressed={on} title={t.hint} data-lyric-template={t.id} className="group min-w-0 text-left">
                    <span className={`relative block aspect-[9/16] overflow-hidden rounded-xl border-2 bg-elevated transition-[border-color,transform] duration-150 ${on ? 'border-accent' : 'border-transparent group-hover:border-line-strong'}`}>
                      {t.preview && <Loop src={t.preview} label={`${t.name}: ${t.hint}`} />}
                      {on && <span className="absolute right-2 top-2 grid h-6 w-6 place-items-center rounded-full bg-[var(--action-fill)] text-[var(--action-ink)]"><Check size={14} strokeWidth={3} aria-hidden="true" /></span>}
                    </span>
                    <span className={`mt-2 block truncate text-caption font-medium ${on ? 'text-ink' : 'text-dim group-hover:text-ink'}`}>{t.name}</span>
                  </button>
                )
              })}
            </div>
          </section>
        ))}
      </div>
    </div>
  )
}
