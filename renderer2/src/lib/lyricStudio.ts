// Lyrics videos, the page rules: word edits on the timeline, the maths of the timeline, tapping along,
// the lengths a video can have and the words the page says. No React here. Nothing is drawn here: the
// preview is a short clip made by the main process with the same code as the finished file.

export interface Word { w: string; s: number; e: number; g?: boolean }
export interface Line { words: Word[] }
export type AspectId = '9:16' | '4:5' | '1:1' | '16:9'
export interface Project {
  v: number; audio: string; title: string; artist: string; mode: 'lyrics' | 'instrumental'; lines: Line[]; text: string
  wordsFrom: 'paste' | 'heard' | 'spread' | 'none'
  /** An empty font or colour means the template's own. */
  template: string; font: string; size: number; textColor: string; accent: string
  background: { kind: 'template' | 'solid' | 'image' | 'video'; color: string; files: string[]; dim: number | null }
  visual: 'none' | 'bars' | 'wave'; aspect: AspectId; range: { start: number; end: number }; titleCard: boolean
}
export interface Plan { W: number; H: number; duration: number; start: number }
export interface Template { id: string; name: string; group: string; hint: string; colours: { text: string; accent: string }; photo: number; preview: string | null }
export interface LyricJob {
  /** Made with the older Quick reel page: only its file is known. */
  old?: boolean
  id: string; name: string; song: string; songName: string; title: string; artist: string; mode: string; style: string; styleLabel: string; aspect: string
  width: number; height: number; duration: number; status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled'; percent: number
  fps?: number | null; eta?: number | null; error?: string; out?: string; outBytes?: number | null; outDuration?: number; outFps?: number; frames?: number | null
  vcodec?: string; acodec?: string; poster?: string | null; seconds?: number; addedAt: string; endedAt?: string | null
}
export interface ListenState { status: 'idle' | 'running' | 'done' | 'failed'; file: string; detail: string; startedAt: string | null }
export type Sel = { li: number; wi: number } | null

export const MIN_WORD = 0.06
const r3 = (n: number) => Math.round(n * 1000) / 1000
const clamp = (n: number, a: number, b: number) => Math.max(a, Math.min(b, n))

// ---------------------------------------------------------------- word edits

const copy = (lines: Line[]): Line[] => lines.map(l => ({ words: l.words.map(w => ({ ...w })) }))
/** Every word in song order with where it lives. */
export function flatWords(lines: Line[]): { li: number; wi: number; word: Word }[] {
  const out: { li: number; wi: number; word: Word }[] = []
  lines.forEach((l, li) => l.words.forEach((word, wi) => out.push({ li, wi, word })))
  return out
}
/** The room a word has: from the end of the word before it to the start of the word after it. */
export function roomFor(lines: Line[], li: number, wi: number, duration: number): { min: number; max: number } {
  const flat = flatWords(lines), i = flat.findIndex(f => f.li === li && f.wi === wi)
  return { min: i > 0 ? flat[i - 1].word.e : 0, max: i >= 0 && i < flat.length - 1 ? flat[i + 1].word.s : duration }
}
/** Slide a word earlier or later. It keeps its length and stops at its neighbours. A moved word is no longer a guess. */
export function moveWord(lines: Line[], li: number, wi: number, by: number, duration: number): Line[] {
  const w = lines[li]?.words[wi]
  if (!w) return lines
  const { min, max } = roomFor(lines, li, wi, duration), len = Math.min(w.e - w.s, max - min)
  const s = clamp(w.s + by, min, Math.max(min, max - len))
  const out = copy(lines)
  out[li].words[wi] = { w: w.w, s: r3(s), e: r3(s + len) }
  return out
}
/** Drag one edge of a word. The edge stops at the neighbour and never crosses the word's other edge. */
export function trimWord(lines: Line[], li: number, wi: number, edge: 'start' | 'end', to: number, duration: number): Line[] {
  const w = lines[li]?.words[wi]
  if (!w) return lines
  const { min, max } = roomFor(lines, li, wi, duration)
  const out = copy(lines)
  out[li].words[wi] = edge === 'start' ? { w: w.w, s: r3(clamp(to, min, w.e - MIN_WORD)), e: w.e } : { w: w.w, s: w.s, e: r3(clamp(to, w.s + MIN_WORD, max)) }
  return out
}
/** Put a word's start on a moment (the playhead). Used by "Set to playhead", which is also how you tap along. */
export function startWordAt(lines: Line[], li: number, wi: number, t: number, duration: number): Line[] {
  const w = lines[li]?.words[wi]
  return w ? moveWord(lines, li, wi, t - w.s, duration) : lines
}
/** Slide this word and every word after it (or every word, from the first) by the same amount. */
export function shiftFrom(lines: Line[], li: number, wi: number, by: number, duration: number): Line[] {
  const flat = flatWords(lines), from = flat.findIndex(f => f.li === li && f.wi === wi)
  if (from < 0) return lines
  const first = flat[from].word, last = flat[flat.length - 1].word
  const lo = (from > 0 ? flat[from - 1].word.e : 0) - first.s, hi = duration - last.e
  const d = clamp(by, Math.min(0, lo), Math.max(0, hi))
  const out = copy(lines)
  for (let i = from; i < flat.length; i++) { const w = out[flat[i].li].words[flat[i].wi]; w.s = r3(w.s + d); w.e = r3(w.e + d) }
  return out
}
export const shiftAll = (lines: Line[], by: number, duration: number): Line[] => (lines.length ? shiftFrom(lines, 0, 0, by, duration) : lines)
export function setWordText(lines: Line[], li: number, wi: number, text: string): Line[] {
  const clean = text.replace(/[{}\\]/g, '').replace(/\s+/g, ' ').trim().slice(0, 60)
  if (!lines[li]?.words[wi] || !clean) return lines
  const out = copy(lines)
  out[li].words[wi].w = clean
  return out
}
export function removeWord(lines: Line[], li: number, wi: number): Line[] {
  if (!lines[li]?.words[wi]) return lines
  const out = copy(lines)
  out[li].words.splice(wi, 1)
  return out.filter(l => l.words.length)
}
/** Start a new line at this word. */
export function splitLine(lines: Line[], li: number, wi: number): Line[] {
  if (!lines[li] || wi <= 0 || wi >= lines[li].words.length) return lines
  const out = copy(lines)
  out.splice(li, 1, { words: out[li].words.slice(0, wi) }, { words: out[li].words.slice(wi) })
  return out
}
/** Join a line with the one after it. */
export function joinLine(lines: Line[], li: number): Line[] {
  if (!lines[li] || !lines[li + 1]) return lines
  const out = copy(lines)
  out.splice(li, 2, { words: [...out[li].words, ...out[li + 1].words] })
  return out
}
/** The word being sung at `t`, or the next one to come. */
export function wordAt(lines: Line[], t: number): Sel {
  let next: Sel = null
  for (let li = 0; li < lines.length; li++) for (let wi = 0; wi < lines[li].words.length; wi++) {
    const w = lines[li].words[wi]
    if (t >= w.s && t < w.e) return { li, wi }
    if (!next && w.s >= t) next = { li, wi }
  }
  return next
}
export function stepSel(lines: Line[], sel: Sel, by: 1 | -1): Sel {
  const flat = flatWords(lines)
  if (!flat.length) return null
  const i = sel ? flat.findIndex(f => f.li === sel.li && f.wi === sel.wi) : -1
  const n = flat[clamp(i + by, 0, flat.length - 1)]
  return { li: n.li, wi: n.wi }
}
export const countWords = (lines: Line[]) => lines.reduce((n, l) => n + l.words.length, 0)
export const countGuesses = (lines: Line[]) => lines.reduce((n, l) => n + l.words.filter(w => w.g).length, 0)
export const linesToText = (lines: Line[]) => lines.map(l => l.words.map(w => w.w).join(' ')).join('\n')

/** A short undo list: push a state, step back and forward. */
export interface History<T> { past: T[]; future: T[] }
export const emptyHistory = <T,>(): History<T> => ({ past: [], future: [] })
export function pushHistory<T>(h: History<T>, was: T, max = 80): History<T> { return { past: [...h.past, was].slice(-max), future: [] } }
export function undo<T>(h: History<T>, now: T): { h: History<T>; value: T } | null {
  if (!h.past.length) return null
  return { h: { past: h.past.slice(0, -1), future: [now, ...h.future] }, value: h.past[h.past.length - 1] }
}
export function redo<T>(h: History<T>, now: T): { h: History<T>; value: T } | null {
  if (!h.future.length) return null
  return { h: { past: [...h.past, now], future: h.future.slice(1) }, value: h.future[0] }
}

// ---------------------------------------------------------------- the timeline

export const ZOOMS = [20, 40, 80, 120, 180, 260, 400]
/** The zoom that shows the whole song in `width` pixels, never tighter than 8 px a second. */
export const fitZoom = (duration: number, width: number) => clamp(width / Math.max(1, duration), 8, 400)
export function stepZoom(pps: number, dir: 1 | -1): number {
  if (dir > 0) return ZOOMS.find(z => z > pps + 0.5) ?? ZOOMS[ZOOMS.length - 1]
  return [...ZOOMS].reverse().find(z => z < pps - 0.5) ?? ZOOMS[0]
}
/** Seconds between labelled ticks so labels sit at least ~70 px apart. */
export function tickStep(pps: number): number {
  for (const s of [0.5, 1, 2, 5, 10, 15, 30, 60, 120]) if (s * pps >= 70) return s
  return 300
}
/** The words that touch the stretch of the song on screen. Only these are drawn. */
export function visibleWords(lines: Line[], t0: number, t1: number): { li: number; wi: number; word: Word }[] {
  return flatWords(lines).filter(f => f.word.e >= t0 && f.word.s <= t1)
}
/** One bar per pixel column for the outline of the song: the loudest moment under that pixel, 0..1. */
export function peakColumns(peaks: ArrayLike<number>, perSec: number, t0: number, pps: number, width: number): Float32Array {
  const out = new Float32Array(Math.max(0, Math.floor(width)))
  for (let x = 0; x < out.length; x++) {
    const a = Math.floor((t0 + x / pps) * perSec), b = Math.max(a + 1, Math.floor((t0 + (x + 1) / pps) * perSec))
    let m = 0
    for (let i = a; i < b && i < peaks.length; i++) if (i >= 0 && peaks[i] > m) m = peaks[i]
    out[x] = m / 255
  }
  return out
}

// ---------------------------------------------------------------- words on the page

export function fmtClock(sec: number, fine = false): string {
  const t = Math.max(0, Number(sec) || 0), m = Math.floor(t / 60), s = t - m * 60
  return fine ? `${m}:${s.toFixed(2).padStart(5, '0')}` : `${m}:${String(Math.floor(s)).padStart(2, '0')}`
}
/** "1:23.45" or "83.45" typed by hand -> seconds, or null when it is not a time. */
export function parseClock(text: string): number | null {
  const m = String(text).trim().match(/^(?:(\d+):)?(\d+(?:[.,]\d+)?)$/)
  if (!m) return null
  const v = (Number(m[1]) || 0) * 60 + Number(m[2].replace(',', '.'))
  return Number.isFinite(v) ? v : null
}
export function fmtBytes(n: number | null | undefined): string {
  const v = Number(n) || 0
  return v >= 1e9 ? (v / 1e9).toFixed(2) + ' GB' : v >= 1e6 ? (v / 1e6).toFixed(1) + ' MB' : v >= 1e3 ? Math.round(v / 1e3) + ' KB' : v + ' B'
}
export function wordsLine(lines: Line[]): string {
  const n = countWords(lines), g = countGuesses(lines)
  if (!n) return 'No words yet.'
  const base = `${n} ${n === 1 ? 'word' : 'words'} in ${lines.length} ${lines.length === 1 ? 'line' : 'lines'}.`
  return g ? `${base} ${g} ${g === 1 ? 'is a guess' : 'are guesses'}, shown with a dashed edge. Move them into place.` : base
}
export function matchLine(r: { how: string; matched: number; total: number }): string {
  if (r.how === 'heard') return `${r.total} words were heard and put on the timeline.`
  if (r.how === 'spread') return `${r.total} words are in. The timing is a guess. Tap along under Fix words to set it.`
  if (r.matched === r.total) return `All ${r.total} words were found in the singing.`
  return `${r.matched} of ${r.total} words were found in the singing. ${r.total - r.matched === 1 ? 'The other one is a guess, and you can fix it' : `The other ${r.total - r.matched} are a guess, and you can fix them`} under Fix words.`
}
export function progressLine(j: LyricJob): string {
  if (j.status === 'queued') return 'Waiting its turn'
  if (j.status !== 'running') return ''
  const bits = [`${Math.floor(j.percent || 0)}%`]
  if (j.eta != null && j.percent > 2) bits.push(j.eta < 60 ? `${j.eta} s left` : `${Math.ceil(j.eta / 60)} min left`)
  return bits.join(' · ')
}
export function resultLine(j: LyricJob): string {
  if (j.status === 'failed') return j.error || 'It did not work.'
  if (j.status === 'cancelled') return j.error || 'Cancelled. No file was left behind.'
  if (j.status !== 'done') return ''
  return [j.width ? `${j.width} x ${j.height}` : '', j.outDuration != null ? fmtClock(j.outDuration) : '', fmtBytes(j.outBytes), j.seconds != null ? `made in ${j.seconds} s` : ''].filter(Boolean).join(' · ')
}
/** Newest first, with anything running or waiting on top. */
export function jobOrder(jobs: LyricJob[]): LyricJob[] {
  const live = (j: LyricJob) => (j.status === 'running' ? 0 : j.status === 'queued' ? 1 : 2)
  return [...jobs].sort((a, b) => live(a) - live(b) || String(b.addedAt).localeCompare(String(a.addedAt)))
}
export const acceptsSong = (name: string) => /\.(mp3|wav|flac|m4a|aac|ogg|opus|wma|aif|aiff|mp4|mov|m4v|webm|mkv)$/i.test(name)

/**
 * Where a key was pressed. 'typing': in a text box, the key belongs to the box. 'control': on a button, a
 * link or a choice, where Space and Enter press it and the arrows move it, so the page's own shortcuts
 * stand back. 'free': anywhere else (the timeline, the page itself).
 */
export function keyZone(el: { tagName?: string; isContentEditable?: boolean; getAttribute?: (name: string) => string | null } | null | undefined): 'typing' | 'control' | 'free' {
  if (!el) return 'free'
  const tag = String(el.tagName || '').toUpperCase()
  if (tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable) return 'typing'
  if (tag === 'INPUT') { const type = String(el.getAttribute?.('type') || 'text').toLowerCase(); return ['range', 'checkbox', 'radio', 'color', 'button', 'submit'].includes(type) ? 'control' : 'typing' }
  if (tag === 'BUTTON' || tag === 'A' || tag === 'SUMMARY') return 'control'
  const role = String(el.getAttribute?.('role') || '').toLowerCase()
  return ['button', 'tab', 'radio', 'switch', 'checkbox', 'slider', 'link', 'menuitem', 'option', 'combobox'].includes(role) ? 'control' : 'free'
}

// A song handed over by the Music page waits here until the Lyrics page takes it.
export interface SongHandoff { file?: string; musicFile?: string; lyrics?: string; title?: string; instrumental?: boolean }
export const LYRIC_SONG_EVENT = 'ls:lyric-song'
let waitingSong: SongHandoff | null = null
export function sendSongToLyrics(s: SongHandoff): void {
  waitingSong = s
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(LYRIC_SONG_EVENT))
}
export function takeSong(): SongHandoff | null { const s = waitingSong; waitingSong = null; return s }

// ---------------------------------------------------------------- the length of the video

export type LengthId = '15' | '30' | '60' | 'all'
export const LENGTHS: { value: LengthId; label: string }[] = [{ value: '15', label: '15 s' }, { value: '30', label: '30 s' }, { value: '60', label: '60 s' }, { value: 'all', label: 'Whole song' }]
/** Which length a part of the song is, or null when it was set by hand to something else. */
export function lengthOf(range: { start: number; end: number }, duration: number): LengthId | null {
  if (!(range.end > range.start)) return range.start > 0.01 ? null : 'all'
  const n = range.end - range.start
  if (range.start < 0.05 && range.end > duration - 0.05) return 'all'
  return LENGTHS.find(l => l.value !== 'all' && Math.abs(Number(l.value) - n) < 0.06)?.value ?? null
}
/** The start and end of the video in seconds of the song. */
export const spanOf = (range: { start: number; end: number }, duration: number) => ({ start: range.start, end: range.end > range.start ? range.end : duration })
/** The same length of video, from another moment of the song. */
export function moveRange(range: { start: number; end: number }, start: number, duration: number): { start: number; end: number } {
  const { start: a, end } = spanOf(range, duration), len = end - a, s = clamp(start, 0, Math.max(0, duration - len))
  return { start: r3(s), end: r3(Math.min(duration, s + len)) }
}
/** How many of the words are sung inside a part of the song. */
export const wordsInside = (lines: Line[], span: { start: number; end: number }) => lines.reduce((n, l) => n + l.words.filter(w => w.e > span.start && w.s < span.end).length, 0)
/** The outline of the whole song as `count` bars from 0 to 1, for the small strip in the bottom bar. */
export function stripBars(peaks: ArrayLike<number>, count: number): number[] {
  const per = peaks.length / count
  return Array.from({ length: count }, (_, i) => { let sum = 0, n = 0; for (let k = Math.floor(i * per); k < Math.max(Math.floor(i * per) + 1, Math.floor((i + 1) * per)) && k < peaks.length; k++) { sum += peaks[k]; n++ } return n ? Math.min(1, sum / n / 170) : 0 })
}

// ---------------------------------------------------------------- tap along

/**
 * Tap when a line starts: the line's words are laid out from that moment at the pace of ordinary singing. A line
 * that still ran is cut short, and a later line that is now too early waits its turn until it is tapped too.
 */
export function tapLine(lines: Line[], li: number, t: number, duration: number): Line[] {
  if (!lines[li]) return lines
  const out = copy(lines)
  const letters = (w: string) => Math.max(2, w.length) + 1
  const lay = (l: Line, s: number, len: number, guess: boolean) => {
    const sum = l.words.reduce((n, w) => n + letters(w.w), 0)
    let at = s
    for (const w of l.words) { const d = len * letters(w.w) / sum; w.s = r3(at); w.e = r3(Math.max(at + MIN_WORD, at + d * 0.94)); if (guess) w.g = true; else delete w.g; at += d }
  }
  const tight = (l: Line) => l.words.length * MIN_WORD * 1.1 + 0.02
  const room = out.slice(0, li).reduce((n, l) => n + tight(l), 0)
  const at = clamp(t, room, Math.max(room, duration - out[li].words.length * MIN_WORD - 0.1))
  const prev = out[li - 1]
  if (prev) {
    // The line before now has its true length: from its own tap to this one, but never slower than people sing.
    const s = Math.min(prev.words[0].s, at - tight(prev))
    lay(prev, s, Math.min(at - s - 0.02, prev.words.length * 0.62), false)
    // Two very quick taps: the lines further back make room.
    for (let k = li - 2; k >= 0; k--) {
      const l = out[k], next = out[k + 1].words[0].s
      if (l.words[l.words.length - 1].e <= next) break
      const from = Math.min(l.words[0].s, next - tight(l))
      lay(l, from, next - from - 0.02, !!l.words[0].g)
    }
  }
  lay(out[li], at, Math.min(duration - at, out[li].words.length * 0.42), false)
  // Lines that are not tapped yet keep their order after this one.
  let floor = out[li].words[out[li].words.length - 1].e
  for (let k = li + 1; k < out.length; k++) {
    const l = out[k], len = l.words[l.words.length - 1].e - l.words[0].s
    if (l.words[0].s >= floor) break
    const s = Math.min(floor + 0.1, Math.max(0, duration - 0.1))
    lay(l, s, Math.max(l.words.length * MIN_WORD * 1.1, Math.min(len, Math.max(0.1, duration - s))), true)
    floor = l.words[l.words.length - 1].e
  }
  return out
}
