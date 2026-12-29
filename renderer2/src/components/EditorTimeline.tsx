// The Editor's timeline: Overlay, Video, Text, Captions, Music and Sound lanes. Clips show a strip of real
// frames from their file and the real waveform of their sound. Drag a clip to move it (also between the
// Video and Overlay lanes, or between the two sound lanes), drag an edge to trim, drag a file in from the
// media bin to place it. Edges snap to other edges, the playhead and markers. Every drag is one undo step:
// the lane shows a draft while dragging and commits once on release. Only what is on screen is drawn.
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { AudioLines, Captions, Film, Layers, Music, Type, type LucideIcon } from 'lucide-react'
import type { EditorItem, EditorProject } from '../lib/api'
import { fileUrl } from '../lib/fileUrl'
import { TRACKS, captionChunks, itemEnd, itemLen, moveItemFree, moveText, projectLength, setText, snap, snapFrame, snapMove, snapPoints, speedOf, trimItemFree, KF_PROPS, fmtTc } from '../lib/editorTimeline'
import { LANE_H, LANE_HINT, laneHeight, RULER_H, baseName, clampZoom, dropPlace, followScroll, rulerLabel, rulerStep, sortDropped, startsAtZero, stripTiles, tileWidth, transitionLabel, type DropInfo, type StripFrame } from '../lib/editorView'
import { MEDIA_DRAG_TYPE, getDragMedia } from '../lib/editorDrag'

export type EditorSel = { kind: 'item' | 'text' | 'captions'; id: string } | null
export interface Wave { pps: number; peaks: number[] }
export interface Strip { frames: StripFrame[]; w: number; h: number }
const LABEL_W = 104
const LANE_ICON: Record<string, LucideIcon> = { v2: Layers, v1: Film, t1: Type, c1: Captions, a1: Music, a2: AudioLines }

/** The waveform of the part of a clip that is on screen: one bar every 2 px. */
function wavePath(w: Wave, inSec: number, speed: number, pps: number, from: number, to: number, h: number): string {
  let d = ''
  const mid = h / 2
  for (let x = Math.floor(from / 2) * 2; x < to; x += 2) {
    const a = Math.floor((inSec + (x / pps) * speed) * w.pps), b = Math.max(a + 1, Math.floor((inSec + ((x + 2) / pps) * speed) * w.pps))
    let m = 0; for (let j = a; j < b && j < w.peaks.length; j++) if (w.peaks[j] > m) m = w.peaks[j]
    const y = Math.max(0.5, m * (mid - 1))
    d += `M${x + 1} ${(mid - y).toFixed(1)}V${(mid + y).toFixed(1)}`
  }
  return d
}

export function EditorTimeline({ project, playhead, pps, sel, waves, strips, snapOn, playing, onSeek, onSelect, onCommit, onZoom, onDropFile, onRefused, onDropPaths }: {
  project: EditorProject; playhead: number; pps: number; sel: EditorSel; waves: Record<string, Wave>; strips: Record<string, Strip>; snapOn: boolean; playing: boolean
  onSeek: (t: number) => void; onSelect: (s: EditorSel) => void; onCommit: (label: string, next: EditorProject) => void; onZoom: (pps: number) => void
  onDropFile: (info: DropInfo, at: { track: string; start: number }) => void; onRefused: (note: string) => void; onDropPaths: (paths: string[], at: { track: string | null; start: number }) => void
}) {
  const [draft, setDraftState] = useState<EditorProject | null>(null)
  const draftRef = useRef<EditorProject | null>(null)
  const setDraft = (d: EditorProject | null) => { draftRef.current = d; setDraftState(d) }
  const [snapAt, setSnapAt] = useState<number | null>(null)
  const [ghost, setGhost] = useState<{ track: string | null; start: number; len: number } | null>(null)
  const [view, setView] = useState({ left: 0, width: 1200 })
  const scroller = useRef<HTMLDivElement>(null)
  const p = draft || project
  const fps = p.fps || 30
  const total = Math.max(projectLength(p), ...((p.texts || []).map(t => t.endSec)), ...p.items.map(itemEnd), 5)
  const width = Math.max(view.width, Math.ceil((total + 6) * pps))
  const chunks = useMemo(() => captionChunks(p.captions?.words || []), [p.captions?.words])
  // While a file is dragged in, every lane is full size, so it is easy to hit.
  const laneH = (id: string) => (ghost ? LANE_H[id] : laneHeight(p, id))
  const lanesH = TRACKS.reduce((s, t) => s + laneH(t.id), 0)
  const end = projectLength(p)

  // What part of the timeline is on screen (only that part is drawn). One update per screen frame while scrolling.
  useEffect(() => {
    const el = scroller.current; if (!el) return
    let raf = 0
    const read = () => { raf = 0; setView(v => (v.left === el.scrollLeft && v.width === el.clientWidth ? v : { left: el.scrollLeft, width: el.clientWidth })) }
    const ask = () => { if (!raf) raf = requestAnimationFrame(read) }
    el.addEventListener('scroll', ask, { passive: true })
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(ask) : null
    ro?.observe(el); read()
    return () => { el.removeEventListener('scroll', ask); ro?.disconnect(); if (raf) cancelAnimationFrame(raf) }
  }, [])
  // While it plays, keep the playhead on screen.
  useEffect(() => {
    const el = scroller.current; if (!el || !playing) return
    const next = followScroll(playhead * pps, el.scrollLeft, el.clientWidth)
    if (next !== el.scrollLeft) el.scrollLeft = next
  }, [playhead, playing, pps])

  const tAt = (clientX: number) => {
    const el = scroller.current!; const r = el.getBoundingClientRect()
    return Math.max(0, (clientX - r.left + el.scrollLeft) / pps)
  }
  const laneAt = (x: number, y: number) => (document.elementFromPoint(x, y) as HTMLElement | null)?.closest('[data-lane]')?.getAttribute('data-lane') || null

  type Mode = 'move' | 'in' | 'out' | 'tmove' | 'tin' | 'tout' | 'scrub'
  const begin = (e: React.PointerEvent, mode: Mode, id = '') => {
    if (e.button !== 0) return
    e.stopPropagation(); e.preventDefault()
    const x0 = e.clientX, y0 = e.clientY, orig = project
    const pts = snapOn ? snapPoints(orig, playhead, id || null) : []
    const thr = 8 / pps
    let moved = false
    if (mode === 'scrub') onSeek(snapFrame(tAt(e.clientX), fps))
    const onMove = (ev: PointerEvent) => {
      const dt = (ev.clientX - x0) / pps
      if (Math.abs(ev.clientX - x0) > 2 || Math.abs(ev.clientY - y0) > 4) moved = true
      if (mode === 'scrub') { onSeek(snapFrame(tAt(ev.clientX), fps)); return }
      if (!moved) return
      if (mode === 'move' || mode === 'in' || mode === 'out') {
        const it = orig.items.find(i => i.id === id)!; if (!it) return
        if (mode === 'move') {
          const s = snapMove(snapFrame(it.start + dt, fps), itemLen(it), pts, thr)
          const lane = laneAt(ev.clientX, ev.clientY)
          setSnapAt(s.to); setDraft(moveItemFree(orig, id, s.start, lane || undefined))
        } else {
          const edge = mode === 'in' ? it.start : itemEnd(it)
          const s = snap(snapFrame(edge + dt, fps), pts, thr)
          setSnapAt(s.to); setDraft(trimItemFree(orig, id, mode, s.t, 1 / fps))
        }
      } else {
        const tx = (orig.texts || []).find(t => t.id === id); if (!tx) return
        if (mode === 'tmove') { const s = snapMove(snapFrame(tx.startSec + dt, fps), tx.endSec - tx.startSec, pts, thr); setSnapAt(s.to); setDraft(moveText(orig, id, s.start)) }
        else if (mode === 'tin') { const s = snap(snapFrame(tx.startSec + dt, fps), pts, thr); setSnapAt(s.to); setDraft(setText(orig, id, { startSec: Math.min(tx.endSec - 1 / fps, Math.max(0, s.t)) })) }
        else { const s = snap(snapFrame(tx.endSec + dt, fps), pts, thr); setSnapAt(s.to); setDraft(setText(orig, id, { endSec: Math.max(tx.startSec + 1 / fps, s.t) })) }
      }
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp)
      setSnapAt(null)
      const d = draftRef.current
      setDraft(null)
      if (d && moved) onCommit(mode === 'move' || mode === 'tmove' ? 'Move' : 'Trim', d)
    }
    window.addEventListener('pointermove', onMove); window.addEventListener('pointerup', onUp)
  }

  // Ctrl + wheel zooms around the pointer. React's wheel listener is passive, so this one is added by hand.
  const zoomRef = useRef({ pps, onZoom }); zoomRef.current = { pps, onZoom }
  useEffect(() => {
    const el = scroller.current; if (!el) return
    const h = (e: WheelEvent) => {
      if (!e.ctrlKey) return
      e.preventDefault()
      const { pps: z, onZoom: set } = zoomRef.current
      const r = el.getBoundingClientRect(); const x = e.clientX - r.left
      const t = (x + el.scrollLeft) / z
      const next = clampZoom(z * (e.deltaY < 0 ? 1.2 : 1 / 1.2))
      set(next)
      requestAnimationFrame(() => { el.scrollLeft = Math.max(0, t * next - x) })
    }
    el.addEventListener('wheel', h, { passive: false })
    return () => el.removeEventListener('wheel', h)
  }, [])

  // Dragging a file in: from the media bin (its length is known, so the landing spot is drawn) or from a folder.
  const dragKind = (e: React.DragEvent) => (e.dataTransfer.types.includes(MEDIA_DRAG_TYPE) ? 'bin' : e.dataTransfer.types.includes('Files') ? 'files' : null)
  const onDragOver = (e: React.DragEvent) => {
    const kind = dragKind(e); if (!kind) return
    e.preventDefault(); e.dataTransfer.dropEffect = 'copy'
    const lane = laneAt(e.clientX, e.clientY), t = tAt(e.clientX)
    const info = kind === 'bin' ? getDragMedia() : null
    if (info) { const d = dropPlace(project, info, lane, t, pps, playhead, snapOn); setGhost({ track: d.track, start: d.start, len: d.len }); setSnapAt(d.to) }
    else setGhost({ track: null, start: startsAtZero(project, lane || 'v1') ? 0 : snapFrame(t, fps), len: 0 })
  }
  const endDrag = () => { setGhost(null); setSnapAt(null) }
  const onDrop = (e: React.DragEvent) => {
    const kind = dragKind(e); if (!kind) return
    e.preventDefault()
    const lane = laneAt(e.clientX, e.clientY), t = tAt(e.clientX)
    endDrag()
    const info = kind === 'bin' ? getDragMedia() : null
    if (info) { const d = dropPlace(project, info, lane, t, pps, playhead, snapOn); onDropFile(info, { track: d.track, start: d.start }); return }
    const { good, note } = sortDropped([...(e.dataTransfer.files || [])].map(f => (window as any).cc?.pathForFile?.(f) || ''))
    onRefused(note)
    if (good.length) onDropPaths(good, { track: lane, start: snapFrame(t, fps) })
  }

  const step = rulerStep(pps)
  const ticks: number[] = []
  for (let s = Math.max(0, Math.floor(view.left / pps / step) * step); s * pps <= view.left + view.width + 40; s = Math.round((s + step) * 1000) / 1000) ticks.push(s)

  const itemBox = (it: EditorItem) => {
    const left = it.start * pps, w = Math.max(4, itemLen(it) * pps)
    if (left > view.left + view.width + 200 || left + w < view.left - 200) return null
    const isSel = sel?.kind === 'item' && sel.id === it.id
    const kind = TRACKS.find(t => t.id === it.track)?.kind
    const h = LANE_H[it.track] - 6
    const wave = waves[it.source], strip = kind !== 'audio' ? strips[it.source] : undefined
    const from = Math.max(0, view.left - left - 120), to = Math.min(w, view.left + view.width - left + 120)
    const sp = speedOf(it)
    const tiles = strip ? stripTiles({ frames: strip.frames, inSec: it.inSec, speed: sp, pps, width: w, tileW: tileWidth(h, strip.w, strip.h), from, to }) : []
    const tw = strip ? tileWidth(h, strip.w, strip.h) : 0
    const hasSound = it.hasAudio !== false && !it.muted
    const waveH = kind === 'audio' ? h : Math.round(h * 0.34)
    // A fade is drawn as the clip thinning out towards its edge: to black on a picture, to the lane on a sound.
    const fadeTint = kind === 'audio' ? 'var(--color-surface)' : 'rgb(0 0 0 / 0.78)'
    const kfTimes = isSel ? [...new Set(KF_PROPS.flatMap(k => (it.kf?.[k] || []).map(x => x.t)))] : []
    const name = it.label || baseName(it.source)
    return (
      <div key={it.id} data-testid="editor-item" data-item={it.id} data-track={it.track} role="button" tabIndex={0} aria-pressed={isSel}
        aria-label={`${name}, ${fmtTc(it.start, fps)} to ${fmtTc(itemEnd(it), fps)}`}
        className={'absolute top-[3px] overflow-hidden rounded-lg border select-none cursor-grab active:cursor-grabbing focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--color-accent)] ' + (kind === 'audio' ? 'bg-elevated ' : 'bg-black ') + (isSel ? 'z-[1] border-transparent ring-2 ring-[var(--color-ink)] ring-offset-1 ring-offset-[var(--color-surface)] ' : 'border-line-strong ') + (it.muted && kind === 'audio' ? 'opacity-50' : '')}
        style={{ left, width: w, height: h }}
        onPointerDown={(e) => { onSelect({ kind: 'item', id: it.id }); begin(e, 'move', it.id) }}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); onSelect({ kind: 'item', id: it.id }); onSeek(it.start) } }}
        title={`${name}: ${fmtTc(it.start, fps)} to ${fmtTc(itemEnd(it), fps)}`}>
        {tiles.map(tile => <img key={tile.x} src={fileUrl(tile.file)} alt="" draggable={false} decoding="async" className="pointer-events-none absolute top-0 h-full object-cover" style={{ left: tile.x, width: tw }} data-strip-tile />)}
        {wave && wave.peaks.length > 0 && hasSound && to > from && (
          <svg className={'pointer-events-none absolute bottom-0 left-0 ' + (kind === 'audio' ? 'text-dim' : 'text-white')} width={w} height={waveH} aria-hidden="true" data-wave>
            {kind !== 'audio' && <rect x={from} y={0} width={to - from} height={waveH} fill="rgb(0 0 0 / 0.55)" />}
            <path d={wavePath(wave, it.inSec, sp, pps, from, to, waveH)} stroke="currentColor" strokeWidth={1.2} opacity={kind === 'audio' ? 0.9 : 0.8} />
          </svg>
        )}
        {(it.fadeIn || 0) > 0 && <div className="pointer-events-none absolute inset-y-0 left-0" style={{ width: Math.min(w, (it.fadeIn || 0) * pps), background: `linear-gradient(to right, ${fadeTint}, transparent)` }} data-fade="in" />}
        {(it.fadeOut || 0) > 0 && <div className="pointer-events-none absolute inset-y-0 right-0" style={{ width: Math.min(w, (it.fadeOut || 0) * pps), background: `linear-gradient(to left, ${fadeTint}, transparent)` }} data-fade="out" />}
        <div className="pointer-events-none absolute left-1 top-1 flex max-w-[calc(100%-8px)] items-center gap-1">
          {it.tin && <span className="shrink-0 rounded bg-white px-1 text-micro font-semibold text-black">{transitionLabel(it.tin.type)}</span>}
          <span className={'truncate rounded px-1 text-micro font-medium ' + (kind === 'audio' ? 'text-ink' : 'bg-black/65 text-white')}>{name}{sp !== 1 ? ` · ${sp}x` : ''}{it.muted && kind !== 'audio' ? ' · muted' : ''}</span>
          {it.takes?.length ? <span className="shrink-0 rounded bg-black/65 px-1 text-micro text-white">take {it.takes.length + 1}</span> : null}
        </div>
        {kfTimes.map(t => <span key={t} className="pointer-events-none absolute bottom-0.5 h-2 w-2 rotate-45 border border-black/60 bg-white" style={{ left: t * pps - 4 }} aria-hidden="true" />)}
        <div className="absolute inset-y-0 left-0 w-2 cursor-ew-resize hover:bg-white/40" onPointerDown={(e) => { onSelect({ kind: 'item', id: it.id }); begin(e, 'in', it.id) }} data-trim="in" />
        <div className="absolute inset-y-0 right-0 w-2 cursor-ew-resize hover:bg-white/40" onPointerDown={(e) => { onSelect({ kind: 'item', id: it.id }); begin(e, 'out', it.id) }} data-trim="out" />
      </div>
    )
  }

  return (
    <div className="flex min-h-0 select-none overflow-hidden rounded-[var(--radius-panel)] border border-line bg-surface" data-testid="editor-timeline"
      onPointerDownCapture={() => { const el = document.activeElement; if (el instanceof HTMLElement && /^(INPUT|TEXTAREA)$/.test(el.tagName)) el.blur() }}>
      <div className="shrink-0 border-r border-line" style={{ width: LABEL_W }}>
        <div className="border-b border-line" style={{ height: RULER_H }} />
        {TRACKS.map(t => { const Icon = LANE_ICON[t.id]; return (
          <div key={t.id} className="flex items-center gap-2 border-b border-line px-3 text-caption font-medium text-dim last:border-b-0" style={{ height: laneH(t.id) }} title={LANE_HINT[t.id]}>
            <Icon size={14} className="shrink-0 text-faint" aria-hidden="true" /><span className="truncate">{t.name}</span>
          </div>
        ) })}
      </div>
      <div ref={scroller} className="relative min-w-0 flex-1 overflow-x-auto overflow-y-hidden" onDragOver={onDragOver} onDragLeave={(e) => { if (e.currentTarget === e.target) endDrag() }} onDrop={onDrop} data-editor-scroller>
        <div className="relative" style={{ width, height: RULER_H + lanesH }}>
          <div className="relative cursor-col-resize border-b border-line" style={{ height: RULER_H }} onPointerDown={(e) => begin(e, 'scrub')} data-testid="editor-ruler" aria-label="Timeline ruler. Drag to move the playhead.">
            {ticks.map(s => <div key={s} className="pointer-events-none absolute top-0 h-full border-l border-line pl-1 pt-1 font-mono text-micro tabular-nums text-faint" style={{ left: s * pps }}>{rulerLabel(s, step)}</div>)}
            {(p.markers || []).map(m => <div key={m.id} className="pointer-events-none absolute bottom-0 h-2.5 w-0 border-l-2 border-[var(--color-warn)]" style={{ left: m.t * pps }} title={m.name} data-testid="editor-ruler-marker" />)}
          </div>
          {TRACKS.map(t => (
            <div key={t.id} data-lane={t.id} className="relative border-b border-line last:border-b-0" style={{ height: laneH(t.id) }} onPointerDown={(e) => { onSelect(t.kind === 'captions' && chunks.length ? { kind: 'captions', id: 'c1' } : null); begin(e, 'scrub') }}>
              {(t.kind === 'video' || t.kind === 'overlay' || t.kind === 'audio') && p.items.filter(it => it.track === t.id).map(itemBox)}
              {t.kind === 'text' && (p.texts || []).map(x => {
                const isSel = sel?.kind === 'text' && sel.id === x.id
                return (
                  <div key={x.id} data-testid="editor-text-item" role="button" tabIndex={0} aria-pressed={isSel} aria-label={'Text: ' + x.text}
                    className={'absolute bottom-[3px] top-[3px] cursor-grab truncate rounded-lg border bg-elevated px-2 text-micro font-medium text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--color-accent)] ' + (isSel ? 'border-[var(--color-ink)] ring-1 ring-[var(--color-ink)]' : 'border-line-strong')}
                    style={{ left: x.startSec * pps, width: Math.max(6, (x.endSec - x.startSec) * pps) }}
                    onPointerDown={(e) => { onSelect({ kind: 'text', id: x.id }); begin(e, 'tmove', x.id) }}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); onSelect({ kind: 'text', id: x.id }); onSeek(x.startSec) } }}>
                    {x.text}
                    <div className="absolute inset-y-0 left-0 w-2 cursor-ew-resize hover:bg-[color-mix(in_srgb,var(--color-ink)_25%,transparent)]" onPointerDown={(e) => { onSelect({ kind: 'text', id: x.id }); begin(e, 'tin', x.id) }} />
                    <div className="absolute inset-y-0 right-0 w-2 cursor-ew-resize hover:bg-[color-mix(in_srgb,var(--color-ink)_25%,transparent)]" onPointerDown={(e) => { onSelect({ kind: 'text', id: x.id }); begin(e, 'tout', x.id) }} />
                  </div>
                )
              })}
              {t.kind === 'captions' && chunks.filter(c => c.e * pps > view.left - 100 && c.s * pps < view.left + view.width + 100).map(c => (
                <div key={c.from} className={'absolute bottom-[3px] top-[3px] cursor-pointer truncate rounded border px-1 text-micro ' + (p.captions?.enabled ? 'border-line-strong bg-elevated text-ink ' : 'border-line bg-surface text-faint ') + (sel?.kind === 'captions' ? 'ring-1 ring-[var(--color-ink)]' : '')}
                  style={{ left: c.s * pps, width: Math.max(3, (c.e - c.s) * pps) }}
                  onPointerDown={(e) => { e.stopPropagation(); onSelect({ kind: 'captions', id: 'c1' }); onSeek(snapFrame(c.s, fps)) }} title={c.text} data-caption-chunk>{c.text}</div>
              ))}
              {ghost && ghost.track === t.id && ghost.len > 0 && <div className="pointer-events-none absolute bottom-[3px] top-[3px] rounded-lg border-2 border-dashed border-accent bg-[color-mix(in_srgb,var(--color-accent)_14%,transparent)]" style={{ left: ghost.start * pps, width: Math.max(6, ghost.len * pps) }} data-drop-ghost />}
            </div>
          ))}
          {ghost && ghost.len === 0 && <div className="pointer-events-none absolute bottom-0 w-0.5 bg-accent" style={{ left: ghost.start * pps, top: RULER_H }} data-drop-ghost />}
          {/* What sticks out past the last picture (music, mostly) is not in the video, so it is dimmed. */}
          {end > 0 && total > end + 0.05 && <div className="pointer-events-none absolute bottom-0 border-l border-dashed border-line-strong bg-[color-mix(in_srgb,var(--color-surface)_62%,transparent)]" style={{ left: end * pps, width: Math.max(0, width - end * pps), top: RULER_H }} data-testid="editor-end"><span className="sticky left-2 ml-2 mt-1 inline-block rounded bg-elevated px-2 text-caption text-dim">The video ends here</span></div>}
          {snapAt != null && <div className="pointer-events-none absolute bottom-0 top-0 w-px bg-accent" style={{ left: snapAt * pps }} data-testid="editor-snap-line" />}
          <div className="pointer-events-none absolute bottom-0 top-0 w-px bg-[var(--color-ink)]" style={{ left: playhead * pps }} data-testid="editor-playhead" data-t={playhead}>
            <div className="absolute -left-[5px] top-0 h-[9px] w-[11px] bg-[var(--color-ink)] [clip-path:polygon(0_0,100%_0,50%_100%)]" />
          </div>
        </div>
      </div>
    </div>
  )
}
