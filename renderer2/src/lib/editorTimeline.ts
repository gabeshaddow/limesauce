// Editor timeline model (Phase 4): pure edit operations on the multi-track project, snapping, frame math
// and a command-pattern undo/redo history with no step limit. No DOM; unit-tested in
// tests/editorTimeline.test.ts. The main process (editor-graph.cjs) renders the same shape.
import type { EditorItem, EditorKfProp, EditorMarker, EditorProject, EditorText, EditorTransition } from './api'

export const TRACKS: { id: string; kind: 'video' | 'overlay' | 'text' | 'captions' | 'audio'; name: string }[] = [
  { id: 'v2', kind: 'overlay', name: 'Overlay' },
  { id: 'v1', kind: 'video', name: 'Video' },
  { id: 't1', kind: 'text', name: 'Text' },
  { id: 'c1', kind: 'captions', name: 'Captions' },
  { id: 'a1', kind: 'audio', name: 'Music' },
  { id: 'a2', kind: 'audio', name: 'Sound' },
]
/** How big a clip must be so it covers the whole frame. 1 is "the whole picture is in view". */
export function fillScale(p: { width: number; height: number }, src: { w: number; h: number }): number {
  const x = p.width / src.w, y = p.height / src.h
  return Math.min(4, Math.ceil(Math.max(x, y) / Math.min(x, y) * 1000) / 1000)
}
export const KF_PROPS: EditorKfProp[] = ['x', 'y', 'scale', 'rotation', 'opacity', 'volume']
export const KF_DEFAULT: Record<EditorKfProp, number> = { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1, volume: 1 }
export const trackKind = (id: string) => TRACKS.find(t => t.id === id)?.kind || null
const r3 = (n: number) => Math.round(n * 1000) / 1000
let seq = 0
export const newId = (p: string) => `${p}-${Date.now().toString(36)}${(++seq).toString(36)}${Math.random().toString(36).slice(2, 5)}`

/** Speed per item, 0.25x to 4x (editor-graph.cjs retimes the picture with setpts and the sound with atempo). */
export const SPEED_MIN = 0.25, SPEED_MAX = 4
export const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4]
export const speedOf = (it: Pick<EditorItem, 'speed'>) => { const s = Number(it.speed); return Number.isFinite(s) && s > 0 ? Math.max(SPEED_MIN, Math.min(SPEED_MAX, s)) : 1 }
/** Timeline length: the source range played at the item's speed. */
export const itemLen = (it: EditorItem) => Math.max(0, it.outSec - it.inSec) / speedOf(it)
export const itemEnd = (it: EditorItem) => r3(it.start + itemLen(it))
/** Picture length: the end of the last video or overlay item (music never extends the picture). */
export function projectLength(p: Pick<EditorProject, 'items'>): number {
  let end = 0
  for (const it of p.items || []) if (trackKind(it.track) !== 'audio') end = Math.max(end, itemEnd(it))
  if (!end) for (const it of p.items || []) end = Math.max(end, itemEnd(it))
  return r3(end)
}
/** Frame-accurate time: the start of the frame that contains t. */
export const frameOf = (t: number, fps: number) => Math.max(0, Math.floor(t * fps + 1e-6))
export const snapFrame = (t: number, fps: number) => r3(Math.round(Math.max(0, t) * fps) / fps)
export const fmtTc = (t: number, fps: number) => {
  const f = frameOf(t, fps); const s = Math.floor(f / fps); const ff = f % fps
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}.${String(ff).padStart(2, '0')}`
}
const compatible = (from: string, to: string) => {
  const a = trackKind(from), b = trackKind(to)
  if (a === 'audio' || b === 'audio') return a === b
  return (a === 'video' || a === 'overlay') && (b === 'video' || b === 'overlay')
}

// --- snapping -------------------------------------------------------------------------
/** Edges an item can snap to: 0, the playhead, every other item's start/end, text/caption edges, and the beat markers. */
export function snapPoints(p: EditorProject, playhead: number, exclude: string | null = null): number[] {
  const pts = new Set<number>([0, r3(playhead)])
  for (const it of p.items || []) if (it.id !== exclude) { pts.add(r3(it.start)); pts.add(itemEnd(it)) }
  for (const t of p.texts || []) if (t.id !== exclude) { pts.add(t.startSec); pts.add(t.endSec) }
  for (const m of p.markers || []) pts.add(r3(m.t)) // beat grid (Detect beats) — cuts snap to the beat
  return [...pts].sort((a, b) => a - b)
}
/** Nearest point within `threshold` seconds, else t unchanged. */
export function snap(t: number, points: number[], threshold: number): { t: number; to: number | null } {
  let best: number | null = null; let bd = threshold
  for (const q of points) { const d = Math.abs(q - t); if (d <= bd) { bd = d; best = q } }
  return best == null ? { t, to: null } : { t: best, to: best }
}
/** Snap a moving item by whichever of its two edges lands closest to a point. */
export function snapMove(start: number, len: number, points: number[], threshold: number): { start: number; to: number | null } {
  const a = snap(start, points, threshold), b = snap(start + len, points, threshold)
  const da = a.to == null ? Infinity : Math.abs(a.to - start), db = b.to == null ? Infinity : Math.abs(b.to - (start + len))
  if (da === Infinity && db === Infinity) return { start, to: null }
  return da <= db ? { start: a.t, to: a.to } : { start: r3(b.t - len), to: b.to }
}

// --- operations (pure: each returns a new project) ---------------------------------------
const mapItems = (p: EditorProject, fn: (it: EditorItem) => EditorItem | null): EditorProject => ({ ...p, items: p.items.map(fn).filter(Boolean) as EditorItem[] })
/** A still picture (png, jpg, webp). The same endings as STILL_EXT in editor-graph.cjs. */
export const isStill = (file: string) => /\.(png|jpe?g|webp)$/i.test(String(file || ''))
export const findItem = (p: EditorProject, id: string) => p.items.find(i => i.id === id) || null

export function addItem(p: EditorProject, it: Partial<EditorItem> & { source: string; outSec: number }): EditorProject {
  const track = it.track && trackKind(it.track) ? it.track : 'v1'
  const end = Math.max(0, ...p.items.filter(x => x.track === track).map(itemEnd))
  const item: EditorItem = { id: it.id || newId('it'), track, source: it.source, label: it.label || '', start: it.start ?? end, inSec: it.inSec || 0, outSec: it.outSec, volume: it.volume ?? 1, muted: !!it.muted, srcDur: it.srcDur ?? null, hasAudio: it.hasAudio ?? true, kf: it.kf || {}, tin: it.tin || null, takes: it.takes || [] }
  return { ...p, items: [...p.items, item] }
}
/** Move an item in time and/or to another compatible track (video <-> overlay, audio <-> audio). */
export function moveItem(p: EditorProject, id: string, start: number, track?: string): EditorProject {
  return mapItems(p, it => it.id !== id ? it : { ...it, start: r3(Math.max(0, start)), track: track && compatible(it.track, track) ? track : it.track, tin: track && track !== 'v1' ? null : it.tin })
}
// --- one clip at a time on a lane (found in review) ---------------------------------------------
// A clip dragged onto another clip of its lane used to sit on top of it: the one below was hidden and both
// sounds played in the export. A move now lands in the nearest free spot, and a trimmed edge stops at its
// neighbour. To show two pictures at once, use the Overlay lane; for two sounds, the two sound lanes.
const LANE_EPS = 0.0005
/** The start nearest to `want` where an item this long does not sit on another item of the lane. */
export function freeStart(p: EditorProject, track: string, want: number, len: number, skipId: string | null = null): number {
  const others = p.items.filter(i => i.track === track && i.id !== skipId).map(i => [i.start, itemEnd(i)] as const)
  const free = (s: number) => s >= 0 && !others.some(([a, b]) => s < b - LANE_EPS && s + len > a + LANE_EPS)
  const w = r3(Math.max(0, want))
  if (free(w)) return w
  let best = w, bd = Infinity
  for (const c of [0, ...others.map(o => o[1]), ...others.map(o => r3(o[0] - len))]) {
    if (!free(c)) continue
    const d = Math.abs(c - w)
    if (d < bd - 1e-9 || (Math.abs(d - bd) <= 1e-9 && c > best)) { best = c; bd = d }
  }
  return r3(best)
}
/** Move an item, and never onto another item of the lane it lands on. */
export function moveItemFree(p: EditorProject, id: string, start: number, track?: string): EditorProject {
  const moved = moveItem(p, id, start, track)
  const it = findItem(moved, id); if (!it) return moved
  const s = freeStart(moved, it.track, it.start, itemLen(it), id)
  return s === it.start ? moved : mapItems(moved, x => (x.id === id ? { ...x, start: s } : x))
}
/** Trim an edge; it stops at the next (or the previous) item of its lane. */
export function trimItemFree(p: EditorProject, id: string, edge: 'in' | 'out', t: number, minLen = 1 / 30): EditorProject {
  const it = findItem(p, id); if (!it) return p
  const others = p.items.filter(i => i.track === it.track && i.id !== id)
  let to = t
  if (edge === 'out') {
    const next = Math.min(Infinity, ...others.filter(o => o.start >= itemEnd(it) - LANE_EPS).map(o => o.start))
    to = Math.min(t, next)
  } else {
    const prev = Math.max(0, ...others.filter(o => itemEnd(o) <= it.start + LANE_EPS).map(o => itemEnd(o)))
    to = Math.max(t, prev)
  }
  return trimItem(p, id, edge, to, minLen)
}
/** Trim an edge to timeline time t. 'in' moves the start and the source in-point together. */
export function trimItem(p: EditorProject, id: string, edge: 'in' | 'out', t: number, minLen = 1 / 30): EditorProject {
  return mapItems(p, it => {
    if (it.id !== id) return it
    if (edge === 'in') {
      const maxStart = itemEnd(it) - minLen
      const sp = speedOf(it)
      let ns = Math.min(maxStart, Math.max(0, t))
      let nIn = it.inSec + (ns - it.start) * sp
      // A still picture has no start to run out of: pulling its left edge just shows it for longer.
      if (nIn < 0 && isStill(it.source)) return { ...it, start: r3(ns), inSec: 0, outSec: r3((itemEnd(it) - ns) * sp), kf: shiftKf(it.kf, it.start - ns) }
      if (nIn < 0) { ns -= nIn / sp; nIn = 0 }
      const shift = ns - it.start
      return { ...it, start: r3(ns), inSec: r3(nIn), kf: shiftKf(it.kf, -shift) }
    }
    let nOut = it.inSec + Math.max(minLen, t - it.start) * speedOf(it)
    if (it.srcDur) nOut = Math.min(nOut, it.srcDur)
    return { ...it, outSec: r3(nOut) }
  })
}
function shiftKf(kf: EditorItem['kf'], by: number): EditorItem['kf'] {
  const out: EditorItem['kf'] = {}
  for (const k of KF_PROPS) { const l = kf?.[k]; if (l && l.length) out[k] = l.map(x => ({ t: r3(x.t + by), v: x.v })).filter(x => x.t >= 0) }
  return out
}
/** Split one item at timeline time t into two items (keyframes follow their half). Returns the new right id. */
export function splitItem(p: EditorProject, id: string, t: number): { project: EditorProject; rightId: string | null } {
  const it = findItem(p, id)
  if (!it || !(t > it.start + 0.01 && t < itemEnd(it) - 0.01)) return { project: p, rightId: null }
  const cut = r3(t - it.start)
  const srcCut = cut * speedOf(it)
  const left: EditorItem = { ...it, outSec: r3(it.inSec + srcCut), kf: Object.fromEntries(KF_PROPS.map(k => [k, (it.kf?.[k] || []).filter(x => x.t <= cut)]).filter(([, l]) => (l as unknown[]).length)) }
  const right: EditorItem = { ...it, id: newId('it'), start: r3(t), inSec: r3(it.inSec + srcCut), tin: null, kf: shiftKf(it.kf, -cut) }
  const items: EditorItem[] = []
  for (const x of p.items) { if (x.id === id) items.push(left, right); else items.push(x) }
  return { project: { ...p, items }, rightId: right.id }
}
/** Split every item under the playhead (or only the given ids). */
export function splitAt(p: EditorProject, t: number, ids?: string[]): EditorProject {
  let q = p
  for (const it of p.items) if ((!ids || ids.includes(it.id)) && t > it.start && t < itemEnd(it)) q = splitItem(q, it.id, t).project
  return q
}
/**
 * Cut silences: keep only the given parts of one item (seconds of its SOURCE, from auto-editor). The kept parts
 * play back to back from where the item started, and later items on the same track move left by what was cut.
 * Keyframes are dropped on the pieces (they no longer line up). Returns the project unchanged when nothing is cut.
 */
export function keepOnly(p: EditorProject, id: string, keeps: [number, number][]): { project: EditorProject; cutSec: number; pieces: number } {
  const it = findItem(p, id); if (!it) return { project: p, cutSec: 0, pieces: 0 }
  const sp = speedOf(it)
  const parts = keeps.map(([a, b]) => [Math.max(a, it.inSec), Math.min(b, it.outSec)] as [number, number]).filter(([a, b]) => b - a >= 0.05)
  if (!parts.length) return { project: p, cutSec: 0, pieces: 0 }
  const kept = parts.reduce((s, [a, b]) => s + (b - a), 0)
  const cut = r3((it.outSec - it.inSec - kept) / sp)
  if (cut < 0.05) return { project: p, cutSec: 0, pieces: 0 }
  let at = it.start
  const pieces: EditorItem[] = parts.map(([a, b], i) => { const x: EditorItem = { ...it, id: i === 0 ? it.id : newId('it'), start: r3(at), inSec: r3(a), outSec: r3(b), tin: i === 0 ? it.tin : null, kf: {} }; at += (b - a) / sp; return x })
  const end = itemEnd(it)
  const items: EditorItem[] = []
  for (const x of p.items) {
    if (x.id === id) items.push(...pieces)
    else items.push(x.track === it.track && x.start >= end - 0.001 ? { ...x, start: r3(x.start - cut) } : x)
  }
  return { project: { ...p, items }, cutSec: cut, pieces: pieces.length }
}
/** Lift: remove and leave the gap. */
export const removeItem = (p: EditorProject, id: string): EditorProject => mapItems(p, it => (it.id === id ? null : it))
/** Ripple delete: remove and pull every later item on the same track left by its length. */
export function rippleDelete(p: EditorProject, id: string): EditorProject {
  const it = findItem(p, id); if (!it) return p
  const len = itemLen(it), end = itemEnd(it)
  const q = mapItems(p, x => x.id === id ? null : x.track === it.track && x.start >= end - 0.001 ? { ...x, start: r3(x.start - len) } : x)
  return it.track === 'v1' ? shiftTexts(q, end, -len) : q
}
/** Titles after a change of length on the Video lane move with the pictures they were put on. */
function shiftTexts(p: EditorProject, from: number, by: number): EditorProject {
  if (!by || !(p.texts || []).some(x => x.startSec >= from - 0.001)) return p
  return { ...p, texts: (p.texts || []).map(x => { if (x.startSec < from - 0.001) return x; const s = r3(Math.max(0, x.startSec + by)); return { ...x, startSec: s, endSec: r3(s + x.endSec - x.startSec) } }) }
}
/**
 * Captions belong to the speech, not to the clock: when clips on the Video lane move, get cut, split, change
 * speed or go away, every caption word goes to the new place of the moment it was spoken, and a word whose
 * moment is no longer in the edit goes too. `before` is the project the words fitted. Undo brings all back.
 */
export function captionsFollow(before: EditorProject, after: EditorProject): EditorProject {
  const c = after.captions
  if (!c || !c.words.length || c !== before.captions) return after
  const lane = (p: EditorProject) => p.items.filter(i => i.track === 'v1')
  const a = lane(before), b = lane(after)
  if (same(a, b)) return after
  const eps = 0.02
  const words = c.words.flatMap(w => {
    const mid = (w.s + w.e) / 2
    const from = a.find(i => mid >= i.start - eps && mid < itemEnd(i) + eps)
    if (!from) return [w] // over a gap: it belongs to no clip, so it stays
    const src = from.inSec + (mid - from.start) * speedOf(from)
    const holds = (i: EditorItem) => i.source === from.source && src >= i.inSec - eps && src <= i.outSec + eps
    if (b.some(i => i.id === from.id && i.source !== from.source)) return [w] // a new take in the same place
    // The clip itself, plus any new piece of the same file that plays this moment (a split, a copy).
    return b.filter(i => holds(i) && (i.id === from.id || !a.some(x => x.id === i.id))).map(to => {
      const at = to.start + (src - to.inSec) / speedOf(to), half = ((w.e - w.s) / 2) * (speedOf(from) / speedOf(to))
      return { ...w, s: r3(Math.max(to.start, at - half)), e: r3(Math.min(itemEnd(to), at + half)) }
    })
  }).sort((x, y) => x.s - y.s)
  return same(words, c.words) ? after : { ...after, captions: { ...c, words } }
}
/** Duplicate: a copy right after the item on the same track; later items on that track move right to make room. */
export function duplicateItem(p: EditorProject, id: string): { project: EditorProject; copyId: string | null } {
  const it = findItem(p, id); if (!it) return { project: p, copyId: null }
  const len = itemLen(it), end = itemEnd(it)
  const copy: EditorItem = { ...it, id: newId('it'), start: end, tin: null }
  const items: EditorItem[] = []
  for (const x of p.items) {
    items.push(x.id !== id && x.track === it.track && x.start >= end - 0.001 ? { ...x, start: r3(x.start + len) } : x)
    if (x.id === id) items.push(copy)
  }
  const q = { ...p, items }
  return { project: it.track === 'v1' ? shiftTexts(q, end, len) : q, copyId: copy.id }
}
export const setItem = (p: EditorProject, id: string, patch: Partial<EditorItem>): EditorProject => mapItems(p, it => (it.id === id ? { ...it, ...patch } : it))
/** Change an item's speed: it keeps its start and source range, its length becomes range / speed, its
 *  keyframes stretch with it, and later items on the same track move by the change (ripple). */
export function setSpeed(p: EditorProject, id: string, speed: number): EditorProject {
  const it = findItem(p, id); if (!it) return p
  const ns = r3(Math.max(SPEED_MIN, Math.min(SPEED_MAX, Number(speed) || 1)))
  const os = speedOf(it); if (Math.abs(ns - os) < 1e-6) return p
  const oldEnd = itemEnd(it)
  const ratio = os / ns
  const kf: EditorItem['kf'] = {}
  for (const k of KF_PROPS) { const l = it.kf?.[k]; if (l && l.length) kf[k] = l.map(x => ({ t: r3(x.t * ratio), v: x.v })) }
  const next: EditorItem = { ...it, kf }
  if (ns === 1) delete next.speed; else next.speed = ns
  const delta = r3(itemEnd(next) - oldEnd)
  const q = mapItems(p, x => x.id === id ? next : x.track === it.track && x.start >= oldEnd - 0.001 ? { ...x, start: r3(Math.max(0, x.start + delta)) } : x)
  return it.track === 'v1' ? shiftTexts(q, oldEnd, delta) : q
}
/** Fades (seconds) at the start and end of an item: the picture and the sound fade together. Never longer than the item. */
export const FADE_MAX = 10
export function setFades(p: EditorProject, id: string, f: { fadeIn?: number; fadeOut?: number }): EditorProject {
  return mapItems(p, it => {
    if (it.id !== id) return it
    const len = itemLen(it)
    const fix = (v: number | undefined, other: number) => Math.max(0, Math.min(FADE_MAX, Math.max(0, len - other), r3(Number(v) || 0)))
    const fadeIn = f.fadeIn !== undefined ? fix(f.fadeIn, it.fadeOut || 0) : it.fadeIn || 0
    const fadeOut = f.fadeOut !== undefined ? fix(f.fadeOut, fadeIn) : Math.min(it.fadeOut || 0, Math.max(0, len - fadeIn))
    const next: EditorItem = { ...it }
    if (fadeIn > 0) next.fadeIn = r3(fadeIn); else delete next.fadeIn
    if (fadeOut > 0) next.fadeOut = r3(fadeOut); else delete next.fadeOut
    return next
  })
}
export const setTransition = (p: EditorProject, id: string, tin: EditorTransition | null): EditorProject => mapItems(p, it => (it.id === id && it.track === 'v1' ? { ...it, tin } : it))

// --- keyframes ------------------------------------------------------------------------------
export function valueAt(it: EditorItem, prop: EditorKfProp, tLocal: number): number {
  const l = it.kf?.[prop]
  if (!l || !l.length) return KF_DEFAULT[prop]
  if (tLocal <= l[0].t) return l[0].v
  for (let i = 1; i < l.length; i++) if (tLocal < l[i].t) { const a = l[i - 1], b = l[i]; return a.v + (b.v - a.v) * (tLocal - a.t) / (b.t - a.t) }
  return l[l.length - 1].v
}
export function setKeyframe(p: EditorProject, id: string, prop: EditorKfProp, tLocal: number, v: number): EditorProject {
  return mapItems(p, it => {
    if (it.id !== id) return it
    const t = r3(Math.max(0, Math.min(itemLen(it), tLocal)))
    const l = (it.kf?.[prop] || []).filter(x => Math.abs(x.t - t) > 0.0005)
    return { ...it, kf: { ...it.kf, [prop]: [...l, { t, v: r3(v) }].sort((a, b) => a.t - b.t) } }
  })
}
export function removeKeyframe(p: EditorProject, id: string, prop: EditorKfProp, tLocal: number): EditorProject {
  return mapItems(p, it => {
    if (it.id !== id) return it
    const l = (it.kf?.[prop] || []).filter(x => Math.abs(x.t - tLocal) > 0.0005)
    const kf = { ...it.kf }; if (l.length) kf[prop] = l; else delete kf[prop]
    return { ...it, kf }
  })
}

// --- markers (M adds one at the playhead, named; jump to one from the list or with Shift+M) -----------
export const markersOf = (p: Pick<EditorProject, 'markers'>): EditorMarker[] => [...(p.markers || [])].sort((a, b) => a.t - b.t)
/** Add a marker at t (frame-snapped). A marker already on that frame is not doubled. */
export function addMarker(p: EditorProject, t: number, name?: string): { project: EditorProject; id: string } {
  const fps = p.fps || 30
  const at = snapFrame(t, fps)
  const near = markersOf(p).find(m => Math.abs(m.t - at) < 0.5 / fps)
  if (near) return { project: p, id: near.id }
  const id = newId('mk')
  const n = (p.markers || []).length + 1
  return { project: { ...p, markers: markersOf({ markers: [...(p.markers || []), { id, t: at, name: (name || `Marker ${n}`).slice(0, 60) }] }) }, id }
}
export const renameMarker = (p: EditorProject, id: string, name: string): EditorProject => ({ ...p, markers: (p.markers || []).map(m => (m.id === id ? { ...m, name: name.replace(/[\r\n]/g, ' ').slice(0, 60) || m.name } : m)) })
export const removeMarker = (p: EditorProject, id: string): EditorProject => ({ ...p, markers: (p.markers || []).filter(m => m.id !== id) })
/** The next marker after t (wraps to the first), or null when there are none. */
export function nextMarker(p: Pick<EditorProject, 'markers'>, t: number): EditorMarker | null {
  const l = markersOf(p); if (!l.length) return null
  return l.find(m => m.t > t + 0.001) || l[0]
}

// --- text track ------------------------------------------------------------------------------
export const addText = (p: EditorProject, t: EditorText): EditorProject => ({ ...p, texts: [...(p.texts || []), t] })
export const setText = (p: EditorProject, id: string, patch: Partial<EditorText>): EditorProject => ({ ...p, texts: (p.texts || []).map(x => (x.id === id ? { ...x, ...patch } : x)) })
export const removeText = (p: EditorProject, id: string): EditorProject => ({ ...p, texts: (p.texts || []).filter(x => x.id !== id) })
/** Split a text at time t into two texts with the same words and look. */
export function splitText(p: EditorProject, id: string, t: number): EditorProject {
  const x = (p.texts || []).find(y => y.id === id)
  if (!x || !(t > x.startSec + 0.05 && t < x.endSec - 0.05)) return p
  return { ...p, texts: (p.texts || []).flatMap(y => (y.id === id ? [{ ...y, endSec: r3(t) }, { ...y, id: newId('tx'), startSec: r3(t) }] : [y])) }
}
/** Cut a clip or a text so it starts (or ends) at time t: the keys Q and W. */
export function trimTo(p: EditorProject, sel: { kind: string; id: string }, edge: 'in' | 'out', t: number): EditorProject {
  if (sel.kind === 'item') { const it = findItem(p, sel.id); return it && t > it.start && t < itemEnd(it) ? trimItemFree(p, sel.id, edge, t) : p }
  const x = (p.texts || []).find(y => y.id === sel.id)
  return x && t > x.startSec && t < x.endSec ? setText(p, sel.id, edge === 'in' ? { startSec: r3(t) } : { endSec: r3(t) }) : p
}
export function moveText(p: EditorProject, id: string, start: number): EditorProject {
  return { ...p, texts: (p.texts || []).map(x => x.id !== id ? x : { ...x, startSec: r3(Math.max(0, start)), endSec: r3(Math.max(0, start) + (x.endSec - x.startSec)) }) }
}

// --- command-pattern history ----------------------------------------------------------------
// A command is the pair of patches between two project states: fwd turns before into after, back turns
// after into before. Patches touch only what changed (items and texts by id, plus changed top-level
// fields), so a long history stays small. There is no step limit.
export interface Patch { top?: Record<string, unknown>; items?: Record<string, EditorItem | null>; texts?: Record<string, EditorText | null>; itemOrder?: string[]; textOrder?: string[] }
export interface Command { label: string; at: number; fwd: Patch; back: Patch }
const TOP_KEYS = ['name', 'width', 'height', 'fps', 'loudness', 'preset', 'captions', 'markers', 'bin'] as const
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
// A project saved before the media bin existed has none; that is the same as an empty one, not a change.
const topOf = (p: EditorProject, k: (typeof TOP_KEYS)[number]): unknown => (k === 'bin' ? p.bin || [] : (p as any)[k])
function diffList<T extends { id: string }>(a: T[], b: T[]): { fwd: Record<string, T | null>; back: Record<string, T | null>; changed: boolean; orderChanged: boolean } {
  const am = new Map(a.map(x => [x.id, x])), bm = new Map(b.map(x => [x.id, x]))
  const fwd: Record<string, T | null> = {}, back: Record<string, T | null> = {}
  for (const [id, x] of am) if (!bm.has(id)) { fwd[id] = null; back[id] = x }
  for (const [id, y] of bm) { const x = am.get(id); if (!x) { fwd[id] = y; back[id] = null } else if (!same(x, y)) { fwd[id] = y; back[id] = x } }
  const orderChanged = !same(a.map(x => x.id), b.map(x => x.id))
  return { fwd, back, changed: Object.keys(fwd).length > 0 || orderChanged, orderChanged }
}
export function diff(a: EditorProject, b: EditorProject): { fwd: Patch; back: Patch } | null {
  const fwd: Patch = {}, back: Patch = {}
  for (const k of TOP_KEYS) if (!same(topOf(a, k), topOf(b, k))) { (fwd.top ||= {})[k] = topOf(b, k); (back.top ||= {})[k] = topOf(a, k) }
  const di = diffList(a.items || [], b.items || [])
  if (di.changed) { fwd.items = di.fwd; back.items = di.back; if (di.orderChanged || Object.values(di.fwd).some(v => v === null) || Object.values(di.back).some(v => v === null)) { fwd.itemOrder = b.items.map(x => x.id); back.itemOrder = a.items.map(x => x.id) } }
  const dt = diffList(a.texts || [], b.texts || [])
  if (dt.changed) { fwd.texts = dt.fwd; back.texts = dt.back; fwd.textOrder = (b.texts || []).map(x => x.id); back.textOrder = (a.texts || []).map(x => x.id) }
  return Object.keys(fwd).length ? { fwd, back } : null
}
function applyList<T extends { id: string }>(list: T[], m: Record<string, T | null> | undefined, order: string[] | undefined): T[] {
  if (!m) return list
  const out = list.filter(x => !(x.id in m) || m[x.id] !== null).map(x => (x.id in m ? (m[x.id] as T) : x))
  for (const [id, v] of Object.entries(m)) if (v && !list.some(x => x.id === id)) out.push(v)
  if (order) { const pos = new Map(order.map((id, i) => [id, i])); out.sort((a, b) => (pos.get(a.id) ?? 1e9) - (pos.get(b.id) ?? 1e9)) }
  return out
}
export function applyPatch(p: EditorProject, patch: Patch): EditorProject {
  return { ...p, ...(patch.top || {}), items: applyList(p.items || [], patch.items, patch.itemOrder), texts: applyList(p.texts || [], patch.texts, patch.textOrder) } as EditorProject
}
export interface HistoryState { undo: Command[]; redo: Command[] }
export const emptyHistory = (): HistoryState => ({ undo: [], redo: [] })
/** Record the step before -> after. Returns the new history (redo cleared) or the same one when nothing changed. */
export function record(h: HistoryState, label: string, before: EditorProject, after: EditorProject): HistoryState {
  const d = diff(before, after)
  if (!d) return h
  return { undo: [...h.undo, { label, at: Date.now(), ...d }], redo: [] }
}
export function undo(h: HistoryState, p: EditorProject): { history: HistoryState; project: EditorProject; label: string } | null {
  const c = h.undo[h.undo.length - 1]; if (!c) return null
  return { history: { undo: h.undo.slice(0, -1), redo: [...h.redo, c] }, project: applyPatch(p, c.back), label: c.label }
}
export function redo(h: HistoryState, p: EditorProject): { history: HistoryState; project: EditorProject; label: string } | null {
  const c = h.redo[h.redo.length - 1]; if (!c) return null
  return { history: { undo: [...h.undo, c], redo: h.redo.slice(0, -1) }, project: applyPatch(p, c.fwd), label: c.label }
}

// --- shortcuts -------------------------------------------------------------------------------
export type EditorAction = 'shuttleBack' | 'stop' | 'shuttleFwd' | 'split' | 'ripple' | 'lift' | 'undo' | 'redo' | 'zoomIn' | 'zoomOut' | 'frameBack' | 'frameFwd' | 'playPause' | 'duplicate' | 'marker' | 'nextMarker' | 'trimIn' | 'trimOut' | 'toStart' | 'toEnd' | 'letGo'
/** Key -> action (J/K/L shuttle, S or Ctrl+B split, Del ripple delete, Shift+Del lift, Ctrl+D duplicate, Ctrl+Z/Y, +/- zoom, arrows step a frame, Space plays). */
export function actionFor(e: { key: string; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean }): EditorAction | null {
  const k = e.key.toLowerCase(); const mod = !!(e.ctrlKey || e.metaKey)
  if (mod && k === 'z') return e.shiftKey ? 'redo' : 'undo'
  if (mod && k === 'y') return 'redo'
  if (mod && k === 'd') return 'duplicate'
  if (mod && k === 'b') return 'split'
  if (mod) return null
  if (k === 'j') return 'shuttleBack'
  if (k === 'k') return 'stop'
  if (k === 'l') return 'shuttleFwd'
  if (k === 's') return 'split'
  if (k === 'q') return 'trimIn'
  if (k === 'w') return 'trimOut'
  if (k === 'home') return 'toStart'
  if (k === 'end') return 'toEnd'
  if (k === 'escape') return 'letGo'
  if (k === 'm') return e.shiftKey ? 'nextMarker' : 'marker'
  if (k === 'delete' || k === 'backspace') return e.shiftKey ? 'lift' : 'ripple'
  if (k === '+' || k === '=') return 'zoomIn'
  if (k === '-' || k === '_') return 'zoomOut'
  if (k === 'arrowleft') return 'frameBack'
  if (k === 'arrowright') return 'frameFwd'
  if (k === ' ') return 'playPause'
  return null
}
/** J/L shuttle: pressing the same direction again doubles the speed (1, 2, 4, 8); the other way restarts at 1. */
export function nextShuttle(cur: number, dir: 1 | -1): number {
  if (Math.sign(cur) !== dir) return dir
  return Math.max(-8, Math.min(8, cur * 2))
}

/** Caption lines for the track lane: groups of words split at gaps over 0.6 s or every 4 words. */
export function captionChunks(words: { w: string; s: number; e: number }[], per = 4): { s: number; e: number; text: string; from: number }[] {
  const out: { s: number; e: number; text: string; from: number }[] = []
  let cur: { s: number; e: number; text: string; from: number } | null = null; let n = 0
  words.forEach((w, i) => {
    if (!cur || n >= per || w.s - cur.e > 0.6) { if (cur) out.push(cur); cur = { s: w.s, e: w.e, text: w.w, from: i }; n = 1 }
    else { cur.e = w.e; cur.text += ' ' + w.w; n += 1 }
  })
  if (cur) out.push(cur)
  return out
}
