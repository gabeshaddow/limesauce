// Editor page helpers (ship pass). Pure: no DOM, no bridge. The page, the timeline and the export panel
// read their words, sizes and choices from here, and tests/editorView.test.ts pins them. The edit rules
// themselves (move, trim, split, undo) are in editorTimeline.ts; the render is editor-graph.cjs.
import type { EditorExportRecord, EditorItem, EditorProject, EditorText } from './api'
import { addItem, freeStart, isStill, itemEnd, itemLen, snapFrame, snapMove, snapPoints, speedOf, trackKind } from './editorTimeline.ts'

const r3 = (n: number) => Math.round(n * 1000) / 1000

// --- files -----------------------------------------------------------------------------------
const VIDEO_RE = /\.(mp4|mov|webm|mkv|avi|m4v)$/i
const AUDIO_RE = /\.(mp3|wav|flac|m4a|aac|ogg|opus)$/i
/** What a file is to the editor, by its ending: a video, a sound, a still picture, or not for here. */
export function mediaKind(file: string): 'video' | 'audio' | 'image' | null {
  return VIDEO_RE.test(file) ? 'video' : AUDIO_RE.test(file) ? 'audio' : isStill(file) ? 'image' : null
}
/** Seconds a still picture shows for when it is first put on the timeline (STILL_SEC in editor-graph.cjs). */
export const STILL_SEC = 4
/** Dropped files split into the ones the editor can use and the ones it cannot, with one plain line about those. */
export function sortDropped(paths: string[]): { good: string[]; note: string } {
  const good = [...new Set(paths.filter(f => f && mediaKind(f)))]
  const bad = [...new Set(paths.filter(f => f && !mediaKind(f)))]
  if (!bad.length) return { good, note: '' }
  const name = bad.length === 1 ? baseName(bad[0]) : `${bad.length} files`
  return { good, note: `${name} ${bad.length === 1 ? 'does' : 'do'} not work here. The editor takes videos, pictures (png, jpg, webp) and sounds.` }
}
export const baseName = (file: string) => String(file || '').split(/[\\/]/).pop() || ''
export const stem = (file: string) => baseName(file).replace(/\.[^.]+$/, '')

// --- lanes -----------------------------------------------------------------------------------
/** Lane heights in px. The Video lane is the tallest: it carries the strip of frames. */
export const LANE_H: Record<string, number> = { v2: 46, v1: 62, t1: 28, c1: 28, a1: 40, a2: 40 }
export const RULER_H = 24
/** A lane with nothing on it is a thin strip, so the picture above gets the room. It grows when something lands on it. */
export const LANE_EMPTY_H = 22
export function laneHeight(p: Pick<EditorProject, 'items' | 'texts' | 'captions'>, id: string): number {
  if (id === 'v1') return LANE_H.v1
  const used = id === 't1' ? (p.texts || []).length > 0 : id === 'c1' ? (p.captions?.words || []).length > 0 : (p.items || []).some(i => i.track === id)
  return used ? LANE_H[id] : LANE_EMPTY_H
}
export const LANE_HINT: Record<string, string> = {
  v2: 'Pictures on top of the video: a small window, a logo, a second angle.',
  v1: 'The main picture. Clips play one after another.',
  t1: 'Titles and words you type.',
  c1: 'Words made from the speech in the Video lane.',
  a1: 'Music under the whole edit.',
  a2: 'Extra sounds and voice.',
}
/** The lane a dropped file lands on: the one under the pointer when it can hold that kind, else the main lane for the kind. */
export function laneFor(kind: 'video' | 'audio', hovered: string | null): string {
  const k = hovered ? trackKind(hovered) : null
  if (kind === 'audio') return k === 'audio' ? (hovered as string) : 'a1'
  return k === 'video' || k === 'overlay' ? (hovered as string) : 'v1'
}

/** The first clip on an empty Video lane goes to the very start, so no video opens on a black gap. */
export const startsAtZero = (p: Pick<EditorProject, 'items'>, track: string) => track === 'v1' && !(p.items || []).some(i => i.track === 'v1')

export interface DropInfo { file: string; duration: number; video: boolean; audio: boolean }
/** Where a dragged file would land: lane, start (snapped to frames and, when snapping is on, to edges) and length. */
export function dropPlace(p: EditorProject, info: DropInfo, hovered: string | null, t: number, pps: number, playhead: number, snapOn: boolean): { track: string; start: number; len: number; to: number | null } {
  const track = laneFor(info.video ? 'video' : 'audio', hovered)
  const len = Math.max(0.1, info.duration || 1)
  const fps = p.fps || 30
  if (startsAtZero(p, track)) return { track, start: 0, len, to: 0 }
  const raw = snapFrame(Math.max(0, t), fps)
  if (!snapOn) return { track, start: freeStart(p, track, raw, len), len, to: null }
  const s = snapMove(raw, len, snapPoints(p, playhead), 10 / Math.max(1, pps))
  // Never onto a clip that is already on that lane: the nearest free spot.
  const start = freeStart(p, track, Math.max(0, s.start), len)
  return { track, start, len, to: start === Math.max(0, s.start) ? s.to : null }
}
/** Put a file on the timeline at a spot (drag and drop), or at the end of its lane (a click). */
export function placeFile(p: EditorProject, info: DropInfo, at?: { track: string; start: number }): { project: EditorProject; id: string } {
  const id = 'it-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
  const track = at?.track || (info.video ? 'v1' : 'a1')
  const start = at ? (startsAtZero(p, track) ? 0 : freeStart(p, track, at.start, Math.max(0.1, info.duration || 1))) : null
  // A still has no length of its own, so it can be pulled out as long as you like (srcDur stays empty).
  const project = addItem(p, { id, source: info.file, track, ...(start == null ? {} : { start }), inSec: 0, outSec: r3(Math.max(0.1, info.duration || 1)), srcDur: isStill(info.file) ? null : info.duration || null, hasAudio: info.audio !== false, label: stem(info.file) })
  return { project, id }
}
/** Add a file to the project's media bin once. */
export function addToBin(p: EditorProject, files: string[]): EditorProject {
  const bin = [...new Set([...(p.bin || []), ...files.filter(f => mediaKind(f))])]
  return bin.length === (p.bin || []).length ? p : { ...p, bin }
}
/** The bin as the page shows it: every file brought in, plus any file on the timeline that is not in the list yet. */
export function binFiles(p: Pick<EditorProject, 'bin' | 'items'>): string[] {
  return [...new Set([...(p.bin || []), ...(p.items || []).map(i => i.source)])]
}
/** How many times a file is used on the timeline. */
export const usesOf = (p: Pick<EditorProject, 'items'>, file: string) => (p.items || []).filter(i => i.source === file).length

// --- the strip of real frames on a clip --------------------------------------------------------
export interface StripFrame { t: number; file: string }
/** The frame taken nearest to a moment of the source file. */
export function nearestFrame(frames: StripFrame[], t: number): StripFrame | null {
  let best: StripFrame | null = null; let bd = Infinity
  for (const f of frames) { const d = Math.abs(f.t - t); if (d < bd) { bd = d; best = f } }
  return best
}
/** Width of one tile for a lane height and a picture shape (never thinner than 24 px). */
export function tileWidth(laneH: number, w: number, h: number): number {
  const ratio = w > 0 && h > 0 ? w / h : 16 / 9
  return Math.max(24, Math.round(laneH * ratio))
}
/**
 * The tiles to draw on one clip: only those between `from` and `to` (px from the clip's left edge, the part
 * on screen), each with the frame nearest to the source moment under its middle. Speed is counted, so a clip
 * played twice as fast walks through its file twice as fast.
 */
export function stripTiles(o: { frames: StripFrame[]; inSec: number; speed: number; pps: number; width: number; tileW: number; from: number; to: number }): { x: number; file: string; t: number }[] {
  if (!o.frames.length || o.width <= 0 || o.tileW <= 0 || o.pps <= 0) return []
  const first = Math.max(0, Math.floor(Math.max(0, o.from) / o.tileW))
  const last = Math.min(Math.ceil(o.width / o.tileW) - 1, Math.floor(Math.min(o.width, o.to) / o.tileW))
  const out: { x: number; file: string; t: number }[] = []
  for (let i = first; i <= last; i++) {
    const mid = Math.min(o.width, (i + 0.5) * o.tileW)
    const t = r3(o.inSec + (mid / o.pps) * (o.speed || 1))
    const f = nearestFrame(o.frames, t)
    if (f) out.push({ x: i * o.tileW, file: f.file, t })
  }
  return out
}

// --- ruler, zoom, scrolling --------------------------------------------------------------------
export const ZOOM_MIN = 6, ZOOM_MAX = 600
export const clampZoom = (pps: number) => Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, Number(pps) || 40))
/** Zoom that shows the whole edit in a lane of this width, with a little room after the end. */
export function zoomToFit(total: number, widthPx: number): number {
  return clampZoom(Math.max(1, widthPx - 24) / Math.max(1, total * 1.04))
}
/** Seconds between ruler numbers, so they sit about 70 px or more apart. */
export function rulerStep(pps: number): number {
  for (const s of [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600]) if (s * pps >= 70) return s
  return 1200
}
export function rulerLabel(s: number, step: number): string {
  const m = Math.floor(s / 60), sec = s - m * 60
  if (step < 1) return m ? `${m}:${sec.toFixed(1).padStart(4, '0')}` : `${sec.toFixed(step < 0.25 ? 1 : 2).replace(/0$/, '')}s`
  return m ? `${m}:${String(Math.round(sec)).padStart(2, '0')}` : `${Math.round(sec)}s`
}
/** While playing: the scroll position that keeps the playhead on screen (it pages forward near the right edge). */
export function followScroll(x: number, scrollLeft: number, viewW: number): number {
  if (viewW <= 0) return scrollLeft
  if (x < scrollLeft) return Math.max(0, x - 40)
  if (x > scrollLeft + viewW - 60) return Math.max(0, x - 80)
  return scrollLeft
}
/** The monitor fitted into its box, keeping the project's shape. */
export function monitorSize(boxW: number, boxH: number, w: number, h: number): { width: number; height: number } {
  if (!(boxW > 0 && boxH > 0 && w > 0 && h > 0)) return { width: 0, height: 0 }
  const k = Math.min(boxW / w, boxH / h)
  return { width: Math.floor(w * k), height: Math.floor(h * k) }
}

// --- text styles and transitions ---------------------------------------------------------------
export interface TextStyle { id: string; label: string; hint: string; patch: Pick<EditorText, 'x' | 'y' | 'size' | 'box'> }
/** Ready-made places and sizes for typed text. Each is only numbers the export already draws, so what you pick is what you get. */
export const TEXT_STYLES: TextStyle[] = [
  { id: 'title', label: 'Title', hint: 'Big, near the top', patch: { x: 0.5, y: 0.18, size: 0.1, box: false } },
  { id: 'middle', label: 'Middle', hint: 'Big, in the centre', patch: { x: 0.5, y: 0.5, size: 0.085, box: false } },
  { id: 'lower', label: 'Lower third', hint: 'Medium, on a dark bar near the bottom', patch: { x: 0.5, y: 0.8, size: 0.055, box: true } },
  { id: 'sub', label: 'Subtitle', hint: 'Small, on a dark bar at the bottom', patch: { x: 0.5, y: 0.9, size: 0.042, box: true } },
]
export function textStyleOf(t: Pick<EditorText, 'x' | 'y' | 'size' | 'box'>): string | null {
  const near = (a: number, b: number) => Math.abs(a - b) < 0.0051
  return TEXT_STYLES.find(s => near(s.patch.x, t.x) && near(s.patch.y, t.y) && near(s.patch.size, t.size) && s.patch.box === t.box)?.id || null
}
export const TEXT_COLORS = ['#ffffff', '#111111', '#b6ff3b', '#ffd60a', '#ff5a5f', '#5ac8fa']

export type TransitionId = '' | 'dip' | 'crossfade' | 'slide'
/** How a clip on the Video lane comes in. The ids are the ones the render knows. */
export const TRANSITION_CHOICES: { id: TransitionId; label: string; hint: string }[] = [
  { id: '', label: 'Cut', hint: 'Straight from one clip to the next' },
  { id: 'dip', label: 'Fade', hint: 'Fades to black, then up into this clip' },
  { id: 'crossfade', label: 'Cross dissolve', hint: 'The clip before melts into this one' },
  { id: 'slide', label: 'Slide', hint: 'This clip slides in from the right' },
]
export const transitionLabel = (id: string | null | undefined) => TRANSITION_CHOICES.find(c => c.id === (id || ''))?.label || 'Cut'
/** A transition needs a clip right before it on the Video lane. The first clip can only fade up from black. */
export function transitionNote(p: Pick<EditorProject, 'items'>, it: EditorItem): string {
  if (it.track !== 'v1') return 'Transitions are for clips on the Video lane. Use the fades below for this one.'
  const before = p.items.some(x => x.track === 'v1' && x.id !== it.id && Math.abs(itemEnd(x) - it.start) < 0.05)
  return before ? '' : 'No clip touches the start of this one, so a transition comes in from black.'
}

// --- export ------------------------------------------------------------------------------------
export interface ExportShape { id: string; label: string; ratio: string; use: string; w: number; h: number }
/** The three shapes, each at 1080 or 4K. Ids match editor-graph.cjs PRESETS (`<shape>-1080`, `<shape>-4k`). */
export const EXPORT_SHAPES: ExportShape[] = [
  { id: '9x16', label: 'Vertical', ratio: '9:16', use: 'Shorts, Reels, TikTok', w: 9, h: 16 },
  { id: '1x1', label: 'Square', ratio: '1:1', use: 'Feed posts', w: 1, h: 1 },
  { id: '16x9', label: 'Wide', ratio: '16:9', use: 'YouTube, screens', w: 16, h: 9 },
]
export const presetId = (shape: string, big: boolean) => `${shape}-${big ? '4k' : '1080'}`
export const QUALITY_HINT: Record<string, string> = {
  best: 'Cleanest picture, biggest file, slowest to make.',
  good: 'Clean picture, a normal file size. Right for most posts.',
  small: 'A smaller file. Fine detail can look soft.',
}
/** The shape a project already has, for the first pick in the export panel. */
export function shapeOf(w: number, h: number): string {
  if (w === h) return '1x1'
  return h > w ? '9x16' : '16x9'
}
export function fmtBytes(n: number): string {
  const b = Math.max(0, Number(n) || 0)
  if (b >= 1024 ** 3) return (b / 1024 ** 3).toFixed(2) + ' GB'
  if (b >= 1024 ** 2) return (b / 1024 ** 2).toFixed(b >= 100 * 1024 ** 2 ? 0 : 1) + ' MB'
  if (b >= 1024) return Math.round(b / 1024) + ' KB'
  return b + ' B'
}
export function fmtClock(sec: number): string {
  const t = Math.max(0, Number(sec) || 0)
  const m = Math.floor(t / 60), s = Math.floor(t % 60)
  return `${m}:${String(s).padStart(2, '0')}`
}
/** One line of facts about a finished export, all read from the file itself. */
export function exportFacts(x: Pick<EditorExportRecord, 'outW' | 'outH' | 'outFps' | 'duration' | 'bytes'>): string {
  return [`${x.outW} x ${x.outH}`, x.outFps ? `${Math.round(x.outFps * 100) / 100} frames a second` : '', fmtClock(x.duration), x.bytes ? fmtBytes(x.bytes) : ''].filter(Boolean).join(' · ')
}
export function whenWord(at: number, now = Date.now()): string {
  const s = Math.max(0, (now - at) / 1000)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  const d = Math.floor(s / 86400)
  return d === 1 ? 'yesterday' : `${d} days ago`
}
/** "Took 4 s" for the done line. */
export function tookWord(ms: number | null | undefined): string {
  const s = Math.max(0, Number(ms) || 0) / 1000
  if (!s) return ''
  return s < 60 ? `made in ${s < 10 ? s.toFixed(1) : Math.round(s)} s` : `made in ${Math.floor(s / 60)} min ${Math.round(s % 60)} s`
}

// --- small words -------------------------------------------------------------------------------
export function savedWord(state: 'saved' | 'saving' | 'error'): string {
  return state === 'saving' ? 'Saving' : state === 'error' ? 'Not saved' : 'Saved'
}
/** The selected item's one-line summary for the inspector head. */
export function itemLine(it: EditorItem, fps: number): string {
  const len = itemLen(it), sp = speedOf(it)
  return `${len.toFixed(2)} s on the timeline${sp !== 1 ? `, at ${sp}x` : ''} · from ${it.inSec.toFixed(2)} to ${it.outSec.toFixed(2)} s of the file · ${Math.round(len * fps)} frames`
}
/** The keys, for the help popover. One list, so the page and the test agree. */
export const KEY_HELP: [keys: string, does: string][] = [
  ['Space', 'Play or pause'],
  ['J  K  L', 'Back, stop, forward. Press again to go faster'],
  ['Left  Right', 'One frame back or forward'],
  ['Home  End', 'Go to the start or the end'],
  ['S or Ctrl+B', 'Split at the playhead'],
  ['Q  W', 'Cut off everything before, or after, the playhead'],
  ['Delete', 'Remove and close the gap'],
  ['Shift+Delete', 'Remove and leave the gap'],
  ['Ctrl+D', 'Duplicate'],
  ['Ctrl+Z  Ctrl+Y', 'Undo, redo'],
  ['+  -', 'Zoom in, zoom out'],
  ['M  Shift+M', 'Add a marker, jump to the next one'],
  ['Tab, Enter', 'Go to a clip, pick it'],
  ['Alt+Left  Right', 'Move the picked clip one frame. Add Shift for one second'],
  ['Esc', 'Let go of the clip'],
]

/**
 * Words that fit the picture: the same rule the export uses (editor-graph.cjs wrapText), so the quick text
 * on the monitor breaks its lines where the exported video will. A line break the user typed is kept.
 */
export function wrapText(text: string, W: number, H: number, size: number): string {
  const px = Math.max(1, size * Math.min(W, H))
  const max = Math.max(6, Math.floor((0.9 * W) / (px * 0.64)))
  const out: string[] = []
  for (const para of String(text || '').replace(/\r/g, '').split('\n')) {
    let line = ''
    for (const word of para.split(/[ \t]+/).filter(Boolean)) {
      if (line && (line + ' ' + word).length > max) { out.push(line); line = word } else line = line ? line + ' ' + word : word
    }
    out.push(line)
  }
  return out.join('\n')
}
