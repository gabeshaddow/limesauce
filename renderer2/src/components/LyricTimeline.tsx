// The timeline of the Lyrics videos page: the real outline of the song with every word as a block
// you can slide and stretch. Only the stretch on screen is drawn. The playhead is moved straight on
// the page (no React work) while the song plays.
import React, { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Minus, Plus, Scan } from 'lucide-react'
import { fitZoom, fmtClock, moveWord, peakColumns, shiftFrom, stepZoom, tickStep, trimWord, visibleWords, type Line, type Sel } from '../lib/lyricStudio'

export interface TimelineHandle { setTime: (t: number, follow?: boolean) => void }
type Drag = { li: number; wi: number; mode: 'move' | 'start' | 'end' | 'push'; x0: number; from: Line[]; moved: boolean }

const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim()

export const LyricTimeline = React.forwardRef<TimelineHandle, {
  duration: number; peaks: Uint8Array | null; perSec: number; lines: Line[]; beats: number[]; range: { start: number; end: number }; sel: Sel; showWords: boolean
  onSeek: (t: number) => void; onSelect: (s: Sel) => void; onEdit: (lines: Line[], phase: 'start' | 'move' | 'end') => void
}>(function LyricTimeline({ duration, peaks, perSec, lines, beats, range, sel, showWords, onSeek, onSelect, onEdit }, ref) {
  const scroller = useRef<HTMLDivElement>(null)
  const wave = useRef<HTMLCanvasElement>(null)
  const head = useRef<HTMLDivElement>(null)
  const drag = useRef<Drag | null>(null)
  const time = useRef(0)
  const [pps, setPps] = useState(80)
  const [view, setView] = useState({ left: 0, width: 800 })
  const [theme, setTheme] = useState(0)
  const total = Math.max(1, Math.ceil(duration * pps))

  const measure = useCallback(() => { const el = scroller.current; if (el) setView(v => (v.left === el.scrollLeft && v.width === el.clientWidth ? v : { left: el.scrollLeft, width: el.clientWidth })) }, [])
  useLayoutEffect(() => {
    measure()
    const el = scroller.current
    if (!el) return
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    // The outline is drawn in the page's own colours, so it is drawn again when the theme changes.
    const mo = new MutationObserver(() => setTheme(n => n + 1))
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class'] })
    return () => { ro.disconnect(); mo.disconnect() }
  }, [measure])
  // A new song starts zoomed so a line of words is easy to grab, with the playhead on screen at that zoom.
  const opening = useRef(0)
  useEffect(() => { if (duration > 0 && scroller.current) { opening.current = Math.max(fitZoom(duration, scroller.current.clientWidth), duration > 90 ? 120 : 180); setPps(opening.current) } }, [duration])

  const place = useCallback((t: number, follow = false) => {
    time.current = t
    if (head.current) head.current.style.transform = `translateX(${t * pps}px)`
    const el = scroller.current
    if (follow && el) { const x = t * pps; if (x < el.scrollLeft + 40 || x > el.scrollLeft + el.clientWidth - 80) el.scrollLeft = Math.max(0, x - el.clientWidth * 0.25) }
  }, [pps])
  useImperativeHandle(ref, () => ({ setTime: place }), [place])
  useEffect(() => { const first = opening.current === pps; if (first) opening.current = 0; place(time.current, first) }, [place, pps])

  // The outline of the song: one bar per pixel of the part on screen.
  useEffect(() => {
    const c = wave.current
    if (!c) return
    const dpr = window.devicePixelRatio || 1, w = Math.max(1, view.width), h = 72
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr) }
    const g = c.getContext('2d')
    if (!g) return
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.clearRect(0, 0, w, h)
    const t0 = view.left / pps
    // The part of the song that will be in the video is drawn brighter than the rest.
    const inStart = range.start, inEnd = range.end > range.start ? range.end : duration
    const bright = css('--color-dim') || '#888', soft = css('--color-line') || '#444', beat = css('--color-faint') || '#666'
    if (peaks) {
      const cols = peakColumns(peaks, perSec, t0, pps, w)
      for (let x = 0; x < cols.length; x++) {
        const t = t0 + x / pps
        if (t > duration) break
        const bar = Math.max(1, cols[x] * (h - 10))
        g.fillStyle = t >= inStart && t <= inEnd ? bright : soft
        g.fillRect(x, (h - bar) / 2, 1, bar)
      }
    }
    if (pps >= 40) {
      g.fillStyle = beat
      g.globalAlpha = 0.5
      for (const b of beats) { const x = (b - t0) * pps; if (x >= 0 && x <= w) g.fillRect(Math.round(x), h - 5, 1, 5) }
      g.globalAlpha = 1
    }
  }, [peaks, perSec, pps, view, beats, range.start, range.end, duration, theme])

  const shown = useMemo(() => (showWords ? visibleWords(lines, view.left / pps - 1, (view.left + view.width) / pps + 1) : []), [lines, view, pps, showWords])
  const ticks = useMemo(() => {
    const step = tickStep(pps), out: number[] = []
    for (let t = Math.floor(view.left / pps / step) * step; t <= Math.min(duration, (view.left + view.width) / pps); t += step) out.push(Math.round(t * 100) / 100)
    return out
  }, [pps, view, duration])
  const lineSpans = useMemo(() => (showWords ? lines.map((l, li) => ({ li, s: l.words[0].s, e: l.words[l.words.length - 1].e })).filter(l => l.e >= view.left / pps - 1 && l.s <= (view.left + view.width) / pps + 1) : []), [lines, view, pps, showWords])

  const timeAt = (clientX: number) => { const el = scroller.current!; const r = el.getBoundingClientRect(); return Math.max(0, Math.min(duration, (clientX - r.left + el.scrollLeft) / pps)) }
  const zoom = (next: number) => {
    const el = scroller.current
    const centre = el ? (time.current * pps >= el.scrollLeft && time.current * pps <= el.scrollLeft + el.clientWidth ? time.current : (el.scrollLeft + el.clientWidth / 2) / pps) : 0
    setPps(next)
    requestAnimationFrame(() => { if (el) { el.scrollLeft = Math.max(0, centre * next - el.clientWidth / 2); measure() } })
  }

  const down = (e: React.PointerEvent, li: number, wi: number, mode: Drag['mode']) => {
    e.stopPropagation()
    if (e.button !== 0) return
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    drag.current = { li, wi, mode: mode === 'move' && e.shiftKey ? 'push' : mode, x0: e.clientX, from: lines, moved: false }
    onSelect({ li, wi })
  }
  const moveTo = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d) return
    const dx = e.clientX - d.x0
    if (!d.moved && Math.abs(dx) < 3) return
    if (!d.moved) { d.moved = true; onEdit(d.from, 'start') }
    const by = dx / pps, w = d.from[d.li].words[d.wi]
    const next = d.mode === 'move' ? moveWord(d.from, d.li, d.wi, by, duration) : d.mode === 'push' ? shiftFrom(d.from, d.li, d.wi, by, duration) : trimWord(d.from, d.li, d.wi, d.mode, (d.mode === 'start' ? w.s : w.e) + by, duration)
    onEdit(next, 'move')
  }
  const up = (e: React.PointerEvent) => {
    const d = drag.current
    drag.current = null
    try { (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId) } catch { /* already released */ }
    if (d?.moved) onEdit(lines, 'end')
  }

  return (
    <div className="flex min-h-0 flex-col" data-lyric-timeline>
      <div className="flex flex-wrap items-center gap-2 pb-2">
        <span className="min-w-0 flex-1 basis-64 text-caption text-faint">{showWords ? 'Drag a word to slide it, drag its edge to stretch it. Hold Shift while dragging to push every word after it too.' : 'The outline of the song. Click to move the playhead.'}</span>
        <button type="button" className="btn btn-sm btn-icon shrink-0" aria-label="Zoom out" title="Zoom out" onClick={() => zoom(stepZoom(pps, -1))}><Minus size={14} /></button>
        <button type="button" className="btn btn-sm btn-icon shrink-0" aria-label="Zoom in" title="Zoom in" onClick={() => zoom(stepZoom(pps, 1))}><Plus size={14} /></button>
        <button type="button" className="btn btn-sm shrink-0" title="Show the whole song" onClick={() => zoom(fitZoom(duration, (scroller.current?.clientWidth || 800) - 4))}><Scan size={14} /> Whole song</button>
      </div>
      <div ref={scroller} className="relative overflow-x-auto overflow-y-hidden rounded-lg border border-line bg-bg" style={{ height: showWords ? 172 : 112 }} onScroll={measure} tabIndex={0} aria-label="Song timeline"
        onWheel={e => { if (e.ctrlKey) { e.preventDefault(); zoom(stepZoom(pps, e.deltaY < 0 ? 1 : -1)) } }}>
        <div className="relative h-full" style={{ width: total }} onPointerDown={e => { if (e.button === 0) { onSeek(timeAt(e.clientX)); onSelect(null) } }}>
          {/* ruler */}
          {ticks.map(t => (
            <div key={t} className="pointer-events-none absolute top-0 h-full border-l border-line/60" style={{ left: t * pps }}>
              <span className="absolute left-1 top-0.5 text-micro tabular-nums text-faint">{fmtClock(t, tickStep(pps) < 1)}</span>
            </div>
          ))}
          <canvas ref={wave} className="pointer-events-none absolute" style={{ left: view.left, top: 18, width: view.width, height: 72 }} aria-hidden="true" />
          {/* each line of the lyrics as a thin bar, so you can see where lines begin and end */}
          {lineSpans.map(l => <div key={'l' + l.li} className="pointer-events-none absolute h-[3px] rounded-full bg-line" style={{ left: l.s * pps, width: Math.max(2, (l.e - l.s) * pps), top: 98 }} />)}
          {shown.map(({ li, wi, word }) => {
            const on = sel?.li === li && sel?.wi === wi, w = Math.max(6, (word.e - word.s) * pps)
            return (
              <div key={li + ':' + wi} data-word={li + ':' + wi} data-guess={word.g ? '' : undefined} role="button" aria-label={`${word.w}, ${fmtClock(word.s, true)} to ${fmtClock(word.e, true)}${word.g ? ', a guess' : ''}`} aria-pressed={on}
                className={`absolute flex h-9 cursor-grab touch-none select-none items-center overflow-hidden rounded-lg border text-caption active:cursor-grabbing ${on ? 'z-10 border-accent bg-elevated text-ink' : word.g ? 'border-dashed border-faint bg-surface text-dim' : 'border-line bg-surface text-ink'}`}
                style={{ left: word.s * pps, width: w, top: 108 }}
                onPointerDown={e => down(e, li, wi, 'move')} onPointerMove={moveTo} onPointerUp={up} onPointerCancel={up}>
                <span className="absolute inset-y-0 left-0 w-[6px] cursor-ew-resize" onPointerDown={e => down(e, li, wi, 'start')} onPointerMove={moveTo} onPointerUp={up} onPointerCancel={up} />
                <span className="pointer-events-none truncate px-2">{word.w}</span>
                <span className="absolute inset-y-0 right-0 w-[6px] cursor-ew-resize" onPointerDown={e => down(e, li, wi, 'end')} onPointerMove={moveTo} onPointerUp={up} onPointerCancel={up} />
              </div>
            )
          })}
          <div ref={head} className="pointer-events-none absolute left-0 top-0 z-20 h-full w-px bg-accent" style={{ transform: 'translateX(0px)' }} data-playhead />
        </div>
      </div>
    </div>
  )
})
