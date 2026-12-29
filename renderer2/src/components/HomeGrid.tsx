// The Home boxes: drag one from anywhere on it, pull its corner to resize it. The rest make room while you do, and
// the rows always fill to the edge (lib/homeLayout.ts). The keyboard does the same from the two small handles.
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { GripHorizontal } from 'lucide-react'
import { COLS, GAP, ROW, boxOf, changed, createLayout, landings, mergeShown, nudge, pickLanding, roomOf, sizeAt, sized, type Card, type Place, type Size, type Sizes } from '../lib/homeLayout'

export type HomeSlot = Card & { title: string; node: (rows: number) => React.ReactNode }

const still = () => document.documentElement.getAttribute('data-motion') === 'static' || !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
/** The nearest parent that scrolls, so a box can be carried past the bottom of the window. */
const scroller = (el: HTMLElement | null): HTMLElement | null => { for (let p = el?.parentElement || null; p; p = p.parentElement) if (/auto|scroll/.test(getComputedStyle(p).overflowY)) return p; return null }

type Held = { id: string; order: string[] }

export function HomeGrid({ slots, order, sizes, onOrder, onSizes }: {
  /** The cards with something to show, in any order. */
  slots: HomeSlot[]
  order: string[]
  sizes: Sizes
  onOrder: (order: string[]) => void
  onSizes: (sizes: Sizes) => void
}) {
  const grid = useRef<HTMLDivElement>(null)
  const els = useRef(new Map<string, HTMLDivElement>())
  const [wide, setWide] = useState(1200)
  const [held, setHeld] = useState<Held | null>(null)
  const [pull, setPull] = useState<{ id: string; size: Size } | null>(null)
  const [said, setSaid] = useState('')
  const by = useMemo(() => new Map(slots.map(s => [s.id, s])), [slots])

  useLayoutEffect(() => {
    const el = grid.current; if (!el) return
    // Another page is open: it measures 0 then, keeps the last width, and lets go of a box being carried.
    const read = () => { const w = el.clientWidth; if (w) setWide(w); else stop.current?.() }
    read()
    const o = new ResizeObserver(read); o.observe(el)
    return () => o.disconnect()
  }, [])

  const room = roomOf(wide)
  const cards = slots.map(s => sized({ id: s.id, w: s.w, h: s.h, minW: s.minW, minH: s.minH, maxH: s.maxH }, pull?.id === s.id ? pull.size : sizes[s.id], room))
  const sign = JSON.stringify(cards)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const layout = useMemo(() => createLayout(cards), [sign])
  const shown = order.filter(id => by.has(id))
  const now = (held?.order || shown).filter(id => by.has(id))
  const places = useMemo(() => layout(now), [layout, now.join()])
  const at = (id: string) => places.find(p => p.id === id)

  // Boxes slide to their new place, but only when the owner moved something. Nothing moves by itself.
  const last = useRef(new Map<string, Place>())
  const slide = useRef(false)
  useLayoutEffect(() => {
    const was = last.current
    last.current = new Map(places.map(p => [p.id, p]))
    if (!slide.current || still()) return
    for (const p of places) {
      const old = was.get(p.id), el = els.current.get(p.id)
      if (!old || !el || p.id === drag.current?.id) continue
      const a = boxOf(old, wide), b = boxOf(p, wide)
      if (a.x !== b.x || a.y !== b.y) el.animate([{ transform: `translate(${a.x - b.x}px, ${a.y - b.y}px)` }, { transform: 'none' }], { duration: 220, easing: 'cubic-bezier(.2,.8,.2,1)' })
    }
    if (!drag.current && !pulling.current) slide.current = false
  }, [places, wide])

  /* ---------- drag ---------- */
  // live: everything the window listeners need, so a render in the middle of a drag never leaves them with old values.
  const live = useRef({ places, wide, layout, shown, order, sizes, cards }); live.current = { places, wide, layout, shown, order, sizes, cards }
  const drag = useRef<{ id: string; x: number; y: number; fx: number; fy: number; lands: ReturnType<typeof landings>; order: string[] } | null>(null)
  const pulling = useRef(false)
  const stop = useRef<(() => void) | null>(null)
  useEffect(() => () => stop.current?.(), [])

  /** Keeps the lifted box under the pointer, wherever its place is now. */
  const follow = useCallback(() => {
    const d = drag.current, el = d && els.current.get(d.id), p = d && live.current.places.find(q => q.id === d.id), g = grid.current
    if (!d || !el || !p || !g) return
    const r = g.getBoundingClientRect(), b = boxOf(p, live.current.wide)
    el.style.transform = `translate(${d.x - r.left - d.fx * b.w - b.x}px, ${d.y - r.top - d.fy * b.h - b.y}px) scale(1.02)`
  }, [])
  useLayoutEffect(follow, [places, wide, follow])

  const press = (e: React.PointerEvent, id: string, handle = false) => {
    if (e.button !== 0 || !e.isPrimary || drag.current || stop.current || (e.pointerType === 'touch' && !handle)) return
    const el = els.current.get(id), g = grid.current
    // The info bubble of a box sits elsewhere on the page, but its presses arrive here too.
    if (!el || !g || !el.contains(e.target as Node)) return
    const r = el.getBoundingClientRect(), x0 = e.clientX, y0 = e.clientY, me = e.pointerId, box = scroller(g)
    let frame = 0
    const think = () => {
      const d = drag.current; if (!d) return
      const gr = g.getBoundingClientRect(), p = live.current.places.find(q => q.id === id)
      const hit = p && pickLanding(d.lands, boxOf(p, live.current.wide), d.x - gr.left, d.y - gr.top)
      if (hit && hit.order.join() !== d.order.join()) { d.order = hit.order; slide.current = true; setHeld({ id, order: hit.order }) }
      follow()
    }
    // Near the top or bottom edge the page scrolls along.
    const edge = () => {
      const d = drag.current; if (!d || !box) return
      const b = box.getBoundingClientRect(), by = d.y < b.top + 56 ? -1 : d.y > b.bottom - 56 ? 1 : 0
      if (by) { const t = box.scrollTop; box.scrollTop += by * 12; if (box.scrollTop !== t) think() }
      frame = requestAnimationFrame(edge)
    }
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== me) return
      if (!drag.current) {
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 6) return
        const { shown, layout, wide } = live.current
        drag.current = { id, x: ev.clientX, y: ev.clientY, fx: (x0 - r.left) / r.width, fy: (y0 - r.top) / r.height, lands: landings(shown, id, layout, wide), order: shown }
        window.getSelection()?.removeAllRanges(); document.body.style.userSelect = 'none'
        setHeld({ id, order: shown }); frame = requestAnimationFrame(edge)
      }
      drag.current.x = ev.clientX; drag.current.y = ev.clientY
      ev.preventDefault(); think()
    }
    const end = (keep: boolean, down = false) => {
      cancelAnimationFrame(frame)
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', off); window.removeEventListener('keydown', key, true); window.removeEventListener('blur', off)
      stop.current = null
      const d = drag.current; if (!d) return
      drag.current = null; document.body.style.userSelect = ''
      // The click that follows a drop belongs to the drag, not to the button under it. After Escape the mouse is still down, so wait for it.
      const eat = (c: MouseEvent) => { c.preventDefault(); c.stopPropagation() }
      const free = () => window.setTimeout(() => window.removeEventListener('click', eat, true), 0)
      window.addEventListener('click', eat, { capture: true, once: true }); if (down) window.addEventListener('pointerup', free, { once: true }); else free()
      const box = els.current.get(id) || el, from = box.style.transform; box.style.transform = ''
      if (from && !still()) box.animate([{ transform: from }, { transform: 'none' }], { duration: 200, easing: 'cubic-bezier(.2,.8,.2,1)' })
      slide.current = !keep
      if (keep && d.order.join() !== live.current.shown.join()) onOrder(mergeShown(live.current.order, d.order))
      setHeld(null)
    }
    const up = (ev: PointerEvent) => { if (ev.pointerId === me) end(true) }
    const off = () => end(false)
    const key = (ev: KeyboardEvent) => { if (ev.key === 'Escape' && drag.current) { ev.preventDefault(); ev.stopPropagation(); end(false, true) } }
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', off); window.addEventListener('keydown', key, true); window.addEventListener('blur', off)
    stop.current = off
  }

  /* ---------- resize ---------- */
  const resize = (e: React.PointerEvent, id: string, left: boolean) => {
    e.stopPropagation()
    if (e.button !== 0 || !e.isPrimary || drag.current || stop.current) return
    e.preventDefault()
    const from = live.current.places.find(p => p.id === id)!, start = boxOf(from, live.current.wide), before = live.current.sizes[id], x0 = e.clientX, y0 = e.clientY, me = e.pointerId
    const card = live.current.cards.find(c => c.id === id)!
    let size: Required<Size> = { w: from.w, h: from.h }
    pulling.current = true
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== me) return
      const next = sizeAt(start.w + (left ? x0 - ev.clientX : ev.clientX - x0), start.h + ev.clientY - y0, live.current.wide, card)
      if (size.w === next.w && size.h === next.h) return
      size = next; slide.current = true; setPull({ id, size: changed(before, from, size) })
    }
    const end = (keep: boolean) => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', off); window.removeEventListener('keydown', key, true); window.removeEventListener('blur', off)
      stop.current = null; pulling.current = false; slide.current = !keep
      if (keep && (size.w !== from.w || size.h !== from.h)) onSizes({ ...live.current.sizes, [id]: changed(before, from, size) })
      setPull(null)
    }
    const up = (ev: PointerEvent) => { if (ev.pointerId === me) end(true) }
    const off = () => end(false)
    const key = (ev: KeyboardEvent) => { if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); end(false) } }
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', off); window.addEventListener('keydown', key, true); window.addEventListener('blur', off)
    stop.current = off
  }

  const arrow = (k: string): [number, number] | null => (k === 'ArrowLeft' ? [-1, 0] : k === 'ArrowRight' ? [1, 0] : k === 'ArrowUp' ? [0, -1] : k === 'ArrowDown' ? [0, 1] : null)
  const moveKey = (e: React.KeyboardEvent, s: HomeSlot) => {
    const a = arrow(e.key); if (!a) return
    e.preventDefault()
    const next = nudge(order, s.id, (a[0] + a[1]) as -1 | 1, shown)
    if (next === order) return
    slide.current = true; onOrder(next)
    setSaid(`${s.title}: place ${next.filter(id => by.has(id)).indexOf(s.id) + 1} of ${shown.length}`)
  }
  const sizeKey = (e: React.KeyboardEvent, s: HomeSlot) => {
    const a = arrow(e.key), p = at(s.id), c = cards.find(x => x.id === s.id)!; if (!a || !p) return
    e.preventDefault()
    const step = room === 'full' ? 1 : 6
    const next = { w: Math.min(COLS, Math.max(c.minW, p.w + a[0] * step)), h: Math.min(s.maxH, Math.max(s.minH, p.h + a[1])) }
    if (next.w === p.w && next.h === p.h) return
    slide.current = true; onSizes({ ...sizes, [s.id]: changed(sizes[s.id], p, next) })
    setSaid(`${s.title}: ${next.w} of ${COLS} wide, ${next.h} high`)
  }

  return (
    <div ref={grid} data-home-bento data-room={room} data-busy={held || pull ? '' : undefined} className="home-grid" style={{ gridAutoRows: ROW, gap: GAP }} onDragStart={e => e.preventDefault()}>
      {/* The DOM follows the reading order, so Tab does too. */}
      {places.map(p => { const s = by.get(p.id)!, left = p.col > 0 && p.col + p.w === COLS, up = held?.id === p.id; return (
        <React.Fragment key={p.id}>
          <div ref={el => { if (el) els.current.set(p.id, el); else els.current.delete(p.id) }} data-card={p.id} className="home-slot group"
            data-lifted={up || undefined} data-pulled={pull?.id === p.id || undefined}
            style={{ gridColumn: `${p.col + 1} / span ${p.w}`, gridRow: `${p.row + 1} / span ${p.h}` }}
            onPointerDown={e => press(e, p.id)}>
            {s.node(p.h)}
            <button type="button" className="home-grip" data-move={p.id} aria-label={`Move ${s.title}. Drag it, or use the arrow keys.`} title="Drag to move"
              onPointerDown={e => { e.stopPropagation(); press(e, p.id, true) }} onKeyDown={e => moveKey(e, s)}>
              <GripHorizontal size={14} aria-hidden="true" />
            </button>
            {(room !== 'one' || s.maxH > s.minH) && <button type="button" className="home-corner" data-size={p.id} data-side={left ? 'left' : 'right'}
              aria-label={`Resize ${s.title}. Pull the corner, or use the arrow keys.`} title="Pull to resize"
              onPointerDown={e => resize(e, p.id, left)} onKeyDown={e => sizeKey(e, s)} />}
          </div>
          {up && <div aria-hidden="true" className="home-target" style={{ gridColumn: `${p.col + 1} / span ${p.w}`, gridRow: `${p.row + 1} / span ${p.h}` }} />}
        </React.Fragment>) })}
      <span className="sr-only" role="status" aria-live="polite">{said}</span>
    </div>
  )
}
