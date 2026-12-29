// Live caption editor: pure track edits, undo/redo history, and the few caption rules the UI needs to mirror
// main (chunking, profanity, safe zones). The ASS itself is always built in main by the same function the
// engine burns with (cc:captions:ass), so the preview never drifts from the output.

export interface CaptionWord { id: number; w: string; orig: string; s: number; e: number; emph: boolean; mask: boolean | null; color?: string }
export interface CaptionStyleOptions {
  style?: 'pop' | 'bounce' | 'karaoke' | 'typewriter' | 'phrase' | 'box' | 'sweep' | 'none'
  font?: string; size?: number; wordsPerLine?: number; positionPct?: number; uppercase?: boolean
  color?: string; highlight?: string; emphasisColor?: string; emphasisScale?: number; strokeColor?: string; stroke?: number; shadow?: number
  profanity?: boolean; emoji?: boolean; maxChars?: number; [k: string]: unknown
}
export interface CaptionTrack {
  v: 1; W: number; H: number; platform: 'all' | 'tiktok' | 'reels' | 'shorts'; duration: number
  styleId: string | null; styleName: string | null; enabled: boolean; captions: CaptionStyleOptions
  words: CaptionWord[]; lineStarts: number[]; hook: { text: string; seconds: number } | null; cta: { text: string; seconds: number } | null
  /** output times of the jump cuts: a caption line never runs across one */
  cuts?: number[]
}
export interface CaptionsJob { id: string; video: string; state: 'queued' | 'running' | 'done' | 'failed' | 'cancelled'; progress: number; queuedAt: number; startedAt: number | null; finishedAt: number | null; error: string | null; seconds: number | null; changes: string[] }
export interface CaptionsVersion { n: number; at: number; changes: string[] }
export interface CaptionsOpenReply { ok: boolean; locked?: boolean; error?: string; needsRerun?: boolean; video?: string; nocap?: string; track?: CaptionTrack; versions?: CaptionsVersion[]; source?: string; ass?: string }

export const ANIMATIONS: { id: NonNullable<CaptionStyleOptions['style']>; label: string }[] = [
  { id: 'pop', label: 'Pop' }, { id: 'karaoke', label: 'Karaoke' }, { id: 'bounce', label: 'Bounce' },
  { id: 'typewriter', label: 'Typewriter' }, { id: 'phrase', label: 'Phrase' }, { id: 'box', label: 'Boxed word' },
  { id: 'sweep', label: 'Karaoke sweep' }, { id: 'none', label: 'Off' },
]

// Mirrors viral-captions.cjs (parity tested in renderer2/tests/liveCaptions.test.ts).
export const SAFE: Record<'tiktok' | 'reels' | 'shorts', { top: number; bottom: number; right: number; left: number }> = {
  tiktok: { top: 0.125, bottom: 0.34, right: 0.11, left: 0.055 },
  reels: { top: 0.11, bottom: 0.17, right: 0.12, left: 0.04 },
  shorts: { top: 0.10, bottom: 0.20, right: 0.13, left: 0.05 },
}
/** Same clamp as viral-captions safePosition(): caption centre (percent from top) kept inside the safe zone. */
export function safePosition(positionPct: number, platform: string = 'all', sizeFrac = 0.06, lines = 2): number {
  const z = platform in SAFE ? SAFE[platform as keyof typeof SAFE] : { top: Math.max(...Object.values(SAFE).map(v => v.top)), bottom: Math.max(...Object.values(SAFE).map(v => v.bottom)) }
  const half = sizeFrac * lines * 0.6 * 100
  return Math.max(z.top * 100 + half, Math.min((1 - z.bottom) * 100 - half, positionPct))
}
const PROFANE = ['fuck', 'shit', 'bitch', 'nigga', 'nigger', 'pussy', 'dick', 'cunt', 'motherfucker', 'asshole', 'hoe']
export const isProfane = (w: string) => { const lc = w.toLowerCase().replace(/[^a-z]/g, ''); return PROFANE.some(p => lc.startsWith(p)) }
export const maskAll = (w: string) => w.replace(/[a-z]/gi, (c, i) => (i === 0 ? c : '*'))
/** Is this word masked in the burned captions? */
export const isMasked = (t: CaptionTrack, i: number) => { const w = t.words[i]; return w.mask === true || (w.mask == null && !!t.captions.profanity && isProfane(w.w)) }
/** Text as it shows on screen (case and mask applied). */
export function shownText(t: CaptionTrack, i: number): string {
  let s = isMasked(t, i) ? maskAll(t.words[i].w) : t.words[i].w
  if (t.captions.uppercase !== false) s = s.toUpperCase()
  return s
}

// Same table and fit as viral-captions FONT_EM / fitChars (character width per ASS font size, measured).
const FONT_EM: Record<string, [number, number]> = { anton: [0.238, 0.235], 'montserrat extrabold': [0.409, 0.346], 'noto serif': [0.452, 0.373], impact: [0.358, 0.334], georgia: [0.580, 0.451], 'segoe script': [0.428, 0.347] }
// Short font names and the older names saved clips may hold, as in viral-captions fontFamily().
const SHORT_FONTS: Record<string, { family: string; label: string }> = { heavy: { family: 'Impact', label: 'Heavy (Impact)' }, bookish: { family: 'Georgia', label: 'Bookish (Georgia)' }, handwritten: { family: 'Segoe Script', label: 'Handwritten (Segoe Script)' } }
const OLD_FONT_NAMES: Record<string, string> = { 'brat-sans': 'heavy', brat: 'heavy', 'narrow-serif': 'bookish', serif: 'bookish', magicsing: 'handwritten', 'magic-sing': 'handwritten', script: 'handwritten' }
const shortFont = (name: string) => SHORT_FONTS[OLD_FONT_NAMES[name] || name]
/** The font's name as the page shows it: a plain label for a short or older name. */
export const fontLabel = (name: string): string => shortFont(name)?.label || name
/** The font family to draw a font option with. */
export const fontFamily = (name?: string): string => (name && shortFont(name)?.family) || name || 'Anton'
export function fitChars(c: CaptionStyleOptions, W = 1080, px = 106, platform = 'all'): number {
  const z = platform in SAFE ? SAFE[platform as keyof typeof SAFE] : { left: Math.max(...Object.values(SAFE).map(v => v.left)), right: Math.max(...Object.values(SAFE).map(v => v.right)) }
  const usable = W * (1 - z.left - z.right) * 0.92
  const scx = Math.max(20, Math.min(200, Number(c.scaleX) || 100)) / 100
  const emphasis = 1 + Math.max(0, (Number(c.emphasisScale) || 125) - 100) / 100 / 3
  const f = fontFamily(c.font).toLowerCase()
  const k = Object.keys(FONT_EM).find(n => f.startsWith(n))
  const em = (k ? FONT_EM[k] : [0.42, 0.36])[c.uppercase !== false ? 0 : 1]
  const per = (px * em * scx + (Number(c.spacing) || 0)) * emphasis
  return Math.max(6, Math.floor(usable / Math.max(1, per)))
}
/** Same grouping as viral-captions chunk() with lineParams() (line words, wrap width, safe-width fit, jump cuts). */
export function chunkStarts(words: { w: string; s: number; e: number }[], c: CaptionStyleOptions, platform = 'all', cuts: number[] = [], W = 1080, H = 1920): number[] {
  const px = Math.round(H * (c.size || 0.055))
  const wordsPerLine = Math.max(1, Math.min(8, Number(c.lineWords) || c.wordsPerLine || 3)), maxGap = 0.45
  const ww = Number(c.wrapWidth)
  const maxChars = c.maxChars || (Number.isFinite(ww) && ww > 0 ? Math.max(3, Math.round(fitChars(c, W, px, platform) * Math.max(30, Math.min(200, ww)) / 100)) : Math.min(wordsPerLine * 7, fitChars(c, W, px, platform)))
  const cutBetween = (a: { s: number }, b: { s: number }) => cuts.some(t => t > a.s + 1e-3 && t <= b.s + 1e-3)
  const starts: number[] = []; let cur: number[] = []
  const flush = () => { if (cur.length) { starts.push(cur[0]); cur = [] } }
  for (let i = 0; i < words.length; i++) {
    const w = words[i]
    const chars = cur.map(k => words[k].w).join(' ').length + (cur.length ? 1 : 0) + w.w.length
    if (cur.length && (cur.length >= wordsPerLine || chars > maxChars || w.s - words[cur[cur.length - 1]].e > maxGap || cutBetween(words[cur[cur.length - 1]], w))) flush()
    cur.push(i)
    if (/[.?!,]$/.test(w.w)) flush()
  }
  flush()
  return starts
}

export interface CaptionLine { index: number; start: number; end: number; s: number; e: number }
/** Lines as word index ranges [start, end). */
export function linesOf(t: CaptionTrack): CaptionLine[] {
  const st = [...new Set(t.lineStarts)].filter(n => n >= 0 && n < t.words.length).sort((a, b) => a - b)
  if (!st.length || st[0] !== 0) st.unshift(0)
  return st.map((a, k) => { const b = k + 1 < st.length ? st[k + 1] : t.words.length; return { index: k, start: a, end: b, s: t.words[a]?.s ?? 0, e: t.words[b - 1]?.e ?? 0 } }).filter(l => l.end > l.start)
}
export const lineOfWord = (t: CaptionTrack, i: number) => linesOf(t).find(l => i >= l.start && i < l.end) || null

const clone = (t: CaptionTrack): CaptionTrack => ({ ...t, captions: { ...t.captions }, words: t.words.map(w => ({ ...w })), lineStarts: [...t.lineStarts], hook: t.hook ? { ...t.hook } : null, cta: t.cta ? { ...t.cta } : null, ...(t.cuts ? { cuts: [...t.cuts] } : {}) })
const r3 = (x: number) => Math.round(x * 1000) / 1000

export function setWordText(t: CaptionTrack, i: number, text: string): CaptionTrack {
  const v = text.replace(/[\r\n]+/g, ' ').trim()
  if (!v || !t.words[i] || t.words[i].w === v) return t
  const n = clone(t); n.words[i].w = v.slice(0, 60); return n
}
export function toggleEmphasis(t: CaptionTrack, i: number): CaptionTrack {
  if (!t.words[i]) return t
  const n = clone(t); n.words[i].emph = !n.words[i].emph; return n
}
/** Flip whether this word is masked; an explicit choice that wins over the profanity setting. */
export function toggleMask(t: CaptionTrack, i: number): CaptionTrack {
  if (!t.words[i]) return t
  const n = clone(t); const was = isMasked(t, i)
  const auto = !!t.captions.profanity && isProfane(t.words[i].w)
  n.words[i].mask = !was === auto ? null : !was
  return n
}
/** Start a new caption line at word i. */
export function splitAt(t: CaptionTrack, i: number): CaptionTrack {
  if (i <= 0 || i >= t.words.length || t.lineStarts.includes(i)) return t
  const n = clone(t); n.lineStarts = [...n.lineStarts, i].sort((a, b) => a - b); return n
}
/** Merge the line holding word i with the next line. */
export function mergeWithNext(t: CaptionTrack, i: number): CaptionTrack {
  const ls = linesOf(t); const k = ls.findIndex(l => i >= l.start && i < l.end)
  if (k < 0 || k + 1 >= ls.length) return t
  const n = clone(t); n.lineStarts = n.lineStarts.filter(s => s !== ls[k + 1].start); return n
}
const MIN_WORD = 0.04
/** Move one edge of a word ('s' or 'e') or the whole word ('both') by delta seconds, kept in order. */
export function nudgeWord(t: CaptionTrack, i: number, edge: 's' | 'e' | 'both', delta: number): CaptionTrack {
  const w = t.words[i]; if (!w || !delta) return t
  const prev = t.words[i - 1], next = t.words[i + 1]
  const lo = prev ? prev.s + 0.02 : 0, hi = next ? next.s - 0.02 : t.duration
  const n = clone(t); const x = n.words[i]
  if (edge === 's') x.s = r3(Math.min(x.e - MIN_WORD, Math.max(lo, x.s + delta)))
  else if (edge === 'e') x.e = r3(Math.max(x.s + MIN_WORD, Math.min((next ? next.e : t.duration + 0.5), x.e + delta)))
  else { const d = Math.max(lo - x.s, Math.min(hi - x.s, delta)); x.s = r3(x.s + d); x.e = r3(x.e + d) }
  return n
}
/** Shift a whole caption line in time, kept between its neighbours. */
export function nudgeLine(t: CaptionTrack, i: number, delta: number): CaptionTrack {
  const l = lineOfWord(t, i); if (!l || !delta) return t
  const before = t.words[l.start - 1], after = t.words[l.end]
  const first = t.words[l.start], last = t.words[l.end - 1]
  const d = Math.max((before ? before.s + 0.02 : 0) - first.s, Math.min((after ? after.s - 0.02 : t.duration) - last.s, delta))
  if (!d) return t
  const n = clone(t)
  for (let k = l.start; k < l.end; k++) { n.words[k].s = r3(n.words[k].s + d); n.words[k].e = r3(n.words[k].e + d) }
  return n
}
const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** Find and replace inside words. Returns the new track and how many words changed. */
export function findReplace(t: CaptionTrack, find: string, repl: string, { wholeWord = true, matchCase = false } = {}): { track: CaptionTrack; count: number } {
  const f = find.trim(); if (!f) return { track: t, count: 0 }
  const re = new RegExp(wholeWord ? `(^|[^\\w'])${escRe(f)}(?=$|[^\\w'])` : escRe(f), matchCase ? 'g' : 'gi')
  let count = 0; const n = clone(t)
  n.words.forEach(w => { const v = wholeWord ? w.w.replace(re, (_m, p1) => p1 + repl) : w.w.replace(re, repl); if (v !== w.w && v.trim()) { w.w = v.trim(); count++ } })
  return { track: count ? n : t, count }
}
export function countMatches(t: CaptionTrack, find: string, opts: { wholeWord?: boolean; matchCase?: boolean } = {}): number { return findReplace(t, find, '\u0000x', opts).count }
/** Change caption style options; a new words-per-line re-chunks the lines (hand splits are reset). */
export function setStyle(t: CaptionTrack, patch: Partial<CaptionStyleOptions>, rechunk = false): CaptionTrack {
  const n = clone(t); n.captions = { ...n.captions, ...patch }
  if (rechunk || ('wordsPerLine' in patch && patch.wordsPerLine !== t.captions.wordsPerLine)) n.lineStarts = chunkStarts(n.words, n.captions, n.platform, n.cuts || [], n.W, n.H)
  return n
}
/** Switch to another style's caption look (keeps the words and timing). */
export function applyPreset(t: CaptionTrack, preset: { id: string; name: string; captions: CaptionStyleOptions }): CaptionTrack {
  const n = clone(t); n.captions = { ...preset.captions }; n.styleId = preset.id; n.styleName = preset.name
  n.lineStarts = chunkStarts(n.words, n.captions, n.platform, n.cuts || [], n.W, n.H)
  return n
}
export const setTrackField = <K extends 'platform' | 'enabled' | 'hook' | 'cta'>(t: CaptionTrack, k: K, v: CaptionTrack[K]): CaptionTrack => { const n = clone(t); n[k] = v; return n }

/** Word under a play time: the last word that started at or before t (null before the first word). */
export function wordAt(t: CaptionTrack, time: number): number {
  let k = -1
  for (let i = 0; i < t.words.length; i++) { if (t.words[i].s <= time + 1e-3) k = i; else break }
  return k
}

// ---- undo / redo ----
export interface History { past: CaptionTrack[]; present: CaptionTrack; future: CaptionTrack[] }
export const history = (t: CaptionTrack): History => ({ past: [], present: t, future: [] })
export function commit(h: History, next: CaptionTrack, limit = 200): History {
  if (next === h.present) return h
  return { past: [...h.past, h.present].slice(-limit), present: next, future: [] }
}
export const undo = (h: History): History => (h.past.length ? { past: h.past.slice(0, -1), present: h.past[h.past.length - 1], future: [h.present, ...h.future] } : h)
export const redo = (h: History): History => (h.future.length ? { past: [...h.past, h.present], present: h.future[0], future: h.future.slice(1) } : h)

/** Short list of what differs from the saved track (shown next to Save). */
export function pendingChanges(saved: CaptionTrack, cur: CaptionTrack): string[] {
  const out: string[] = []
  let text = 0, em = 0, mask = 0, timing = 0
  const n = Math.min(saved.words.length, cur.words.length)
  for (let i = 0; i < n; i++) {
    const a = saved.words[i], b = cur.words[i]
    if (a.w !== b.w) text++
    if (!!a.emph !== !!b.emph) em++
    if (a.mask !== b.mask) mask++
    if (Math.abs(a.s - b.s) > 0.005 || Math.abs(a.e - b.e) > 0.005) timing++
  }
  if (text) out.push(`${text} word${text === 1 ? '' : 's'} fixed`)
  if (em) out.push(`${em} emphasis change${em === 1 ? '' : 's'}`)
  if (mask) out.push(`${mask} mask change${mask === 1 ? '' : 's'}`)
  if (timing) out.push(`${timing} timing nudge${timing === 1 ? '' : 's'}`)
  if (JSON.stringify([...saved.lineStarts].sort((a, b) => a - b)) !== JSON.stringify([...cur.lineStarts].sort((a, b) => a - b))) out.push('lines split or merged')
  if (JSON.stringify(saved.captions) !== JSON.stringify(cur.captions) || saved.platform !== cur.platform || saved.enabled !== cur.enabled) out.push('style changed')
  if (JSON.stringify(saved.hook) !== JSON.stringify(cur.hook) || JSON.stringify(saved.cta) !== JSON.stringify(cur.cta)) out.push('title or end card changed')
  return out
}

/** base64 -> bytes for the fonts JASSUB loads (sent once by main). */
export function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64); const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}
export const fmtSec = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(2).padStart(5, '0')}`
