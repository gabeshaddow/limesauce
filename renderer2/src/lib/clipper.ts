// Clips page rules: the words and numbers the page shows, the trim that snaps to word edges while a handle is
// dragged, and what was pasted in the start box. Everything here is pure and tested (tests/clipper.test.ts).
// Where the picture goes and what is drawn on it is never worked out on the page: clipper.cjs scene() sends it
// and lib/clipDraw.ts paints it.
import type { Drawing, Keep, View, ViewPart, Wipe } from './clipDraw.ts'

export type Aspect = '9:16' | '1:1' | '16:9'
export type Reframe = 'center' | 'face' | 'manual' | 'fit' | 'stack' | 'cam' | 'square'
export type CaptionId = 'none' | 'pop' | 'yellow' | 'wordbox' | 'huge' | 'sweep' | 'softbox' | 'quiet' | 'bounce' | 'typed' | 'lime'
export interface FramePoint { cx: number; cy: number; zoom: number }
export interface ClipEdit extends FramePoint {
  aspect: Aspect; reframe: Reframe; b: FramePoint | null; captions: CaptionId; highlight: boolean; color: string | null; capSize: 's' | 'm' | 'l'; capY: number | null
  title: string; showTitle: boolean; titleLook: string; titleFor: 'all' | 'start'; cut: boolean
  /** Places that are wiped away (a logo), as shares of the whole picture. Not there when there are none. */
  hide?: HideBox[]
}
export interface HideBox { x1: number; y1: number; x2: number; y2: number }
/** Choices made before the video is read; every clip starts with them. */
export interface StartLook extends Partial<Omit<LookFields, 'layout'>> { layout?: MyLook['look']['layout'] }
type LookFields = Pick<ClipEdit, 'aspect' | 'captions' | 'highlight' | 'color' | 'capSize' | 'capY' | 'showTitle' | 'titleLook' | 'titleFor' | 'cut'> & { layout: 'auto' | 'face' | 'fit' | 'stack' | 'cam' | 'square' }
/** A look saved under a name. old = it was made on the Clips page of an older LimeSauce. */
export interface MyLook { id: string; name: string; old: boolean; look: LookFields; find: { minSeconds: number; maxSeconds: number; count: number } }
/** One clip, ready to be drawn: see clipper.cjs scene(). */
export interface ClipScene {
  ok: boolean; error?: string; file: string; start: number; end: number; duration: number; srcW: number; srcH: number; w: number; h: number
  edit: ClipEdit; view: View; keep: Keep; draw: Drawing; fontsDir: string | null; capY: number; still: number; ideas: string[]; small: boolean; people: number | null
  wipe: Wipe[]; /** Where text was found in the video itself. */ text: HideBox[]
}
export interface Box { x: number; y: number; w: number; h: number }
export interface SourceProbe { duration: number; width: number; height: number; fps: number | null; codec: string | null; hasAudio: boolean; content?: Box | null }
export interface ClipScores { hook: number; thought: number; energy: number }
export interface Clip {
  id: string; start: number; end: number; duration: number; text: string; title: string; score: number; scores: ClipScores; reason: string
  by: 'model' | 'rules'; poster: string | null; edit: ClipEdit; found: boolean; trimmed?: boolean; /** Changed by hand, so finding again keeps it. */ mine?: boolean; /** How many times a word in it was fixed. */ fixes?: number; beforeTrim?: boolean
  facts?: { energy?: { from?: 'audio' | 'pace'; loudPct?: number | null; wordsPerSecond?: number } }
  face?: { found: number; sampled: number; spread: number; cx: number; cy: number }
  /** The video itself has subtitles here. */
  sub?: boolean
  /** The frame was put on the faces that were found. */
  framed?: boolean
  /** Black bars found inside this clip. Not set on clips read before bars were looked for per clip. */
  content?: Box | null
}
export interface Transcript { words: number; engine: string | null; model: string | null; device: string | null; language: string | null; fallback: boolean; pieces: number; seconds: number }
export interface Rank { by: 'model' | 'rules'; label: string; why: string; read?: number; of?: number; seconds?: number }
export interface FindSettings { minSeconds: number; maxSeconds: number; count: number; look?: StartLook }
export interface ClipProject {
  id: string; file: string; name: string; bytes: number; probe: SourceProbe; settings: FindSettings
  status: 'queued' | 'working' | 'ready' | 'failed' | 'cancelled'; stage: string; stageIndex: number; percent: number; detail: string; eta?: number | null
  link?: string; about?: boolean; errorCode?: string
  /** The video is not where it was. */
  lost?: boolean
  /** How many changes can be taken back, and done again. */
  undo?: number; redo?: number
  error: string; note: string; clips: Clip[]; poster: string | null; transcript: Transcript | null; rank: Rank | null; considered?: number; seconds?: number
}
export interface ClipExport {
  id: string; projectId: string; clipId: string; sourceName: string; title: string; start: number; end: number; edit: ClipEdit; score?: number; fixes?: number
  status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled'; percent: number; fps?: number | null; eta?: number | null; error?: string; note?: string
  out?: string; name?: string; outBytes?: number | null; poster: string | null; width?: number; height?: number; duration?: number; codec?: string
  encoderLabel?: string; hardware?: boolean; seconds?: number; missing?: boolean; assetId?: string | null
}
export interface ClipperState { projects: ClipProject[]; exports: ClipExport[]; paused: boolean; unsaved?: boolean }
/** A caption look or a layout to pick from. sample = a short film of it, made by the export itself. */
export interface CaptionChoice { id: CaptionId; label: string; hint: string; fill: string; hi: string | null; upper?: boolean; sample: string | null }
export interface LayoutChoice { id: Reframe; label: string; hint: string; sample: string | null }
export interface HeadlineChoice { id: string; label: string; fill: string; box: string | null }
export interface ClipperStatus extends ClipperState {
  ok: boolean; available: boolean; outDir: string
  speech?: { ready: boolean; engine: string }; faces?: { ready: boolean }; links?: { ready: boolean }; model?: { running: boolean; label: string }
  encoder?: { hardware: boolean; hardwareName: string; software: boolean }; fonts?: boolean
  choices?: {
    aspects: { id: Aspect; label: string; hint: string; w: number; h: number }[]; captions: CaptionChoice[]; layouts: LayoutChoice[]; headlines: HeadlineChoice[]; safe: { top: number; bottom: number; left: number; right: number }; qualities: { id: string; label: string }[]
    limits: { minSeconds: [number, number]; maxSeconds: [number, number]; count: [number, number]; clip: [number, number] }
    find: FindSettings; edit: ClipEdit; export: { quality: string; encoder: 'hardware' | 'software' }; weights: ClipScores
  }
}
export interface Word { i: number; w: string; s: number; e: number; in: number; out: number }

/** The one channel to the main process (cc:clipper): a fixed list of actions, each answered with { ok, ... }. */
export function clipperApi(op: string, ...args: unknown[]): Promise<any> {
  const cc = typeof window !== 'undefined' ? (window as any).cc : null
  return cc?.clipper?.(op, ...args) ?? Promise.resolve({ ok: false, error: 'The Clipper is not available here. Restart LimeSauce.' })
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n))
const r2 = (n: number) => Math.round(n * 100) / 100
const r3 = (n: number) => Math.round(n * 1000) / 1000

export const VIDEO_EXT = /\.(mp4|mov|m4v|webm|mkv|avi|wmv|flv|ts|mts|m2ts|mpg|mpeg)$/i
export const acceptsVideo = (name: string) => VIDEO_EXT.test(String(name || ''))
/** Dropped files in the order they are added: videos only when there is one, so a stray image in the drop is not an error; the first one ends up on screen. */
export function dropOrder(paths: string[]): string[] {
  const vids = paths.filter(acceptsVideo)
  return (vids.length ? vids : paths.slice(0, 1)).slice(0, 12).reverse()
}
export const baseName = (p: string) => String(p || '').split(/[\\/]/).pop() || ''

// ---------- words and numbers ----------
/** Seconds as 1:02 or 1:02:03; with tenths as 1:02.5 for trim handles. */
export function fmtClock(sec: number, tenths = false): string {
  const t = Math.max(0, Number(sec) || 0)
  const whole = Math.floor(tenths ? t : Math.round(t))
  const h = Math.floor(whole / 3600), m = Math.floor((whole % 3600) / 60), s = whole % 60
  const p = (n: number) => String(n).padStart(2, '0')
  const tail = tenths ? '.' + Math.floor((t - Math.floor(t)) * 10) : ''
  return (h > 0 ? `${h}:${p(m)}:${p(s)}` : `${m}:${p(s)}`) + tail
}
/** A length in plain words: 45 seconds, 3 min 20 s, 1 h 12 min. */
export function fmtLength(sec: number): string {
  const t = Math.max(0, Math.round(Number(sec) || 0))
  if (t < 60) return `${t} second${t === 1 ? '' : 's'}`
  if (t < 3600) return `${Math.floor(t / 60)} min${t % 60 ? ` ${t % 60} s` : ''}`
  return `${Math.floor(t / 3600)} h ${Math.floor((t % 3600) / 60)} min`
}
const MB = 1024 * 1024
export function fmtBytes(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n) || n < 0) return ''
  if (n >= 1024 * MB) return (n / (1024 * MB)).toFixed(2) + ' GB'
  if (n >= 100 * MB) return Math.round(n / MB) + ' MB'
  if (n >= MB) return (n / MB).toFixed(1) + ' MB'
  return Math.max(1, Math.round(n / 1024)) + ' KB'
}
export function fmtLeft(sec: number | null | undefined): string {
  if (sec == null || !Number.isFinite(sec)) return ''
  return sec < 60 ? `about ${Math.max(1, Math.round(sec))} s left` : `about ${Math.round(sec / 60)} min left`
}

export type Tone = 'ok' | 'warn' | 'dim'
/** One word for a score, so the number is never the only signal. */
export function scoreWord(score: number): string { return score >= 75 ? 'Strong' : score >= 58 ? 'Good' : score >= 42 ? 'Fair' : 'Weak' }
export function scoreTone(score: number): Tone { return score >= 58 ? 'ok' : score >= 42 ? 'warn' : 'dim' }

export interface ScoreRow { id: keyof ClipScores; label: string; value: number; source: string }
/** The three parts of a score, each with where its number comes from. Nothing is shown as measured unless it is. */
export function scoreRows(clip: Pick<Clip, 'scores' | 'by' | 'facts' | 'beforeTrim'>): ScoreRow[] {
  const read = clip.by === 'model' ? (clip.beforeTrim ? 'Read by the local model before your trim' : 'Read by the local model') : 'Worked out by rules from the words'
  const energy = clip.facts?.energy?.from === 'pace' ? 'Measured from how fast the words come' : 'Measured from the sound and the pace of the words'
  return [
    { id: 'hook', label: 'Hook', value: clip.scores.hook, source: read },
    { id: 'thought', label: 'Complete thought', value: clip.scores.thought, source: read },
    { id: 'energy', label: 'Energy', value: clip.scores.energy, source: energy },
  ]
}

/** Who ranked the clips, said plainly. */
export function rankLine(p: Pick<ClipProject, 'rank' | 'considered'>): string {
  const r = p.rank
  if (!r) return ''
  const pool = p.considered ? ` out of ${p.considered} possible moments` : ''
  if (r.by === 'model') return `Ranked by the local model (${r.label})${pool}. It read ${r.read} of the best ${r.of}${r.seconds ? ` in ${r.seconds} s` : ''}. Energy is measured from the sound.`
  return `Ranked by LimeSauce rules${pool}.${r.why ? ' ' + r.why : ''}`
}
const ENGINE_WORD: Record<string, string> = { whisperx: 'WhisperX', 'fw-turbo': 'faster-whisper', 'fw-small': 'faster-whisper small', 'stable-ts': 'stable-ts', 'whisper.cpp': 'The free word listener' }
const LANG_WORD: Record<string, string> = { en: 'English', es: 'Spanish', fr: 'French', de: 'German', pt: 'Portuguese', it: 'Italian', nl: 'Dutch', ja: 'Japanese', ko: 'Korean', zh: 'Chinese', hi: 'Hindi', ar: 'Arabic', ru: 'Russian' }
/** What wrote the words down, from the engine's own report. */
export function transcriptLine(t: Transcript | null): string {
  if (!t) return ''
  const eng = t.engine ? ENGINE_WORD[t.engine] || t.engine : 'The speech model'
  const where = t.device === 'cuda' ? 'on the graphics card' : t.device === 'cpu' ? 'on the processor' : ''
  const lang = t.language ? LANG_WORD[t.language] || t.language : ''
  return [`${t.words.toLocaleString('en-US')} words`, [eng, where].filter(Boolean).join(' '), lang, t.seconds ? `written down in ${fmtLength(t.seconds)}` : ''].filter(Boolean).join(' · ')
}
export function sourceLine(p: Pick<ClipProject, 'probe' | 'bytes'>): string {
  return [fmtLength(p.probe.duration), `${p.probe.width} x ${p.probe.height}`, fmtBytes(p.bytes), p.probe.content ? 'black bars found and left out' : ''].filter(Boolean).join(' · ')
}

export const STAGES = ['Getting the video', 'Getting the sound', 'Writing down the words', 'Finding the best moments', 'Framing the clips']
export type StepState = 'done' | 'now' | 'todo'
/** The steps, without the download one when the video was already on this PC. */
export function stageSteps(p: Pick<ClipProject, 'status' | 'stageIndex' | 'link'>): { label: string; state: StepState }[] {
  return STAGES.map((label, i): { label: string; state: StepState } => ({ label, state: p.status === 'ready' || i < p.stageIndex ? 'done' : i === p.stageIndex && p.status === 'working' ? 'now' : 'todo' })).slice(p.link ? 0 : 1)
}
export function progressLine(p: Pick<ClipProject, 'status' | 'stage' | 'percent' | 'detail' | 'eta'>): string {
  if (p.status === 'queued') return 'Waiting for the video before it'
  return [p.stage, `${Math.floor(p.percent)}%`, p.detail, fmtLeft(p.eta)].filter(Boolean).join(' · ')
}
export function exportLine(e: ClipExport): string {
  if (e.status === 'queued') return 'Waiting'
  if (e.status === 'running') return [`${Math.floor(e.percent || 0)}%`, e.fps ? `${Math.round(e.fps)} frames a second` : '', e.eta != null && e.percent > 0 ? fmtLeft(e.eta) : '', e.encoderLabel || ''].filter(Boolean).join(' · ')
  if (e.status === 'done') return [e.width && e.height ? `${e.width} x ${e.height}` : '', e.duration ? fmtLength(e.duration) : '', fmtBytes(e.outBytes), e.encoderLabel || '', e.seconds != null ? `took ${e.seconds < 60 ? e.seconds + ' s' : fmtLength(e.seconds)}` : ''].filter(Boolean).join(' · ')
  return ''
}
/** Finished first is wrong for a queue: what is running, then waiting, then newest finished. */
export function exportOrder(list: ClipExport[]): ClipExport[] {
  const rank = (e: ClipExport) => (e.status === 'running' ? 0 : e.status === 'queued' ? 1 : 2)
  return list.map((e, i) => ({ e, i })).sort((a, b) => rank(a.e) - rank(b.e) || (rank(a.e) === 2 ? b.i - a.i : a.i - b.i)).map(x => x.e)
}
export function exportLabel(n: number, total: number): string { return n === 0 ? 'Pick clips to export' : n === 1 ? 'Export 1 clip' : n === total ? `Export all ${n} clips` : `Export ${n} clips` }
export function excerpt(text: string, max = 150): string {
  const t = String(text || '').replace(/\s+/g, ' ').trim()
  return t.length <= max ? t : t.slice(0, max).replace(/\s+\S*$/, '') + '...'
}
/** Keep the two length boxes a real band: at least five seconds apart, inside the limits. */
export function fixFind(s: FindSettings, limits: { minSeconds: [number, number]; maxSeconds: [number, number]; count: [number, number] }): FindSettings {
  let min = clamp(Math.round(Number(s.minSeconds) || limits.minSeconds[0]), ...limits.minSeconds)
  let max = clamp(Math.round(Number(s.maxSeconds) || limits.maxSeconds[0]), ...limits.maxSeconds)
  if (max < min + 5) max = Math.min(limits.maxSeconds[1], min + 5)
  if (max < min + 5) min = max - 5
  return { minSeconds: min, maxSeconds: max, count: clamp(Math.round(Number(s.count) || 1), ...limits.count) }
}
export const sameFind = (a: FindSettings, b: FindSettings) => a.minSeconds === b.minSeconds && a.maxSeconds === b.maxSeconds && a.count === b.count

// ---------- trim ----------
/** The stretch of the video the trim strip shows: the clip with room on both sides to grow into. */
export function trimWindow(start: number, end: number, duration: number): { from: number; to: number } {
  const pad = clamp((end - start) * 0.4, 8, 30)
  return { from: Math.max(0, r2(start - pad)), to: Math.min(duration, r2(end + pad)) }
}
/** Pointer position on the strip to a time in the video. */
export function timeAt(clientX: number, left: number, width: number, from: number, to: number): number {
  return width > 0 ? clamp(from + ((clientX - left) / width) * (to - from), from, to) : from
}
/** Move t to the nearest word edge of that kind when one is within reach. Mirrors clip-core's snapTime. */
export function snapEdge(t: number, words: Word[], kind: 'start' | 'end', reach = 0.6): { t: number; snapped: boolean; word: number | null } {
  let best: { t: number; i: number; d: number } | null = null
  for (let i = 0; i < words.length; i++) {
    const at = kind === 'end' ? words[i].out : words[i].in
    const d = Math.abs(at - t)
    if (d <= reach && (!best || d < best.d)) best = { t: at, i, d }
    if (at - t > reach) break
  }
  return best ? { t: best.t, snapped: true, word: best.i } : { t: r2(t), snapped: false, word: null }
}
/** A trim while a handle moves: snapped to words, never shorter or longer than the limits, inside the video. */
export function dragTrim(start: number, end: number, moved: 'start' | 'end', words: Word[], duration: number, limits: [number, number] = [1, 600], snap = true): { start: number; end: number; snapped: boolean } {
  let s = clamp(start, 0, duration), e = clamp(end, 0, duration), snapped = false
  if (snap) { const r = snapEdge(moved === 'start' ? s : e, words, moved); snapped = r.snapped; if (moved === 'start') s = r.t; else e = r.t }
  if (moved === 'start') s = clamp(s, Math.max(0, e - limits[1]), Math.max(0, e - limits[0]))
  else e = clamp(e, Math.min(duration, s + limits[0]), Math.min(duration, s + limits[1]))
  return { start: r2(s), end: r2(e), snapped }
}
/** Is this word inside the clip? Used to dim the words outside it. */
export const wordInside = (w: Pick<Word, 's' | 'e'>, start: number, end: number) => w.s >= start - 0.05 && w.s < end && w.e <= end + 0.3

// ---------- shapes ----------
export const ASPECT_SIZE: Record<Aspect, { w: number; h: number }> = { '9:16': { w: 1080, h: 1920 }, '1:1': { w: 1080, h: 1080 }, '16:9': { w: 1920, h: 1080 } }
/** Dragging a frame over the whole picture: how far the pointer moved becomes the new middle of that frame, kept inside the picture. */
export function dragFrame(from: { cx: number; cy: number }, part: Pick<ViewPart, 'sw' | 'sh'>, src: { w: number; h: number }, dx: number, dy: number): { cx: number; cy: number } {
  const hw = part.sw / src.w / 2, hh = part.sh / src.h / 2
  return { cx: r3(clamp(from.cx + dx, hw, 1 - hw)), cy: r3(clamp(from.cy + dy, hh, 1 - hh)) }
}

// ---------- the start box ----------
/** What was typed or pasted: a web link, a file on this PC, or neither. */
export function readPaste(text: string): { kind: 'link' | 'file' | 'none'; value: string } {
  const t = String(text || '').trim().replace(/^["']+|["']+$/g, '')
  const link = /https?:\/\/[^\s<>"']+/i.exec(t)
  if (link) return { kind: 'link', value: link[0].replace(/[),.;]+$/, '') }
  if (/^[a-z]:[\\/]/i.test(t) || t.startsWith('\\\\')) return { kind: 'file', value: t }
  if (/^(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)+\/\S+$/i.test(t)) return { kind: 'link', value: 'https://' + t }
  return { kind: 'none', value: t }
}
export const LENGTHS = [
  { id: 'short', label: 'Short', hint: '10 to 30 seconds', min: 10, max: 30 },
  { id: 'medium', label: 'Medium', hint: '20 to 60 seconds', min: 20, max: 60 },
  { id: 'long', label: 'Long', hint: '1 to 2 minutes', min: 60, max: 120 },
] as const
export const lengthId = (f: Pick<FindSettings, 'minSeconds' | 'maxSeconds'>) => LENGTHS.find(l => l.min === f.minSeconds && l.max === f.maxSeconds)?.id || 'medium'
/** Which small program is missing for what was asked, for the one line and its button. */
export type Need = 'speech' | 'ffmpeg' | 'ytdlp'
export const NEED_LINE: Record<Need, string> = {
  ffmpeg: 'Cutting clips needs a free video helper. It is not on this PC yet.',
  speech: 'Finding clips needs a free word listener. It is not on this PC yet.',
  ytdlp: 'Clips from a link need a free link helper. It is not on this PC yet.',
}
/** Everything a kind of video needs that is not here yet, so one press of the button gets it all. */
export const allNeeds = (first: Need, s: { available?: boolean; speech?: { ready: boolean }; links?: { ready: boolean } } | null): Need[] =>
  [...new Set<Need>([first, ...(!s?.available ? ['ffmpeg' as const] : []), ...(!s?.speech?.ready ? ['speech' as const] : []), ...(first === 'ytdlp' && !s?.links?.ready ? ['ytdlp' as const] : [])])]
/** Is what a failed video asked for still missing? It may have been fetched since. */
export const stillNeeds = (n: Need | null, s: { available?: boolean; speech?: { ready: boolean }; links?: { ready: boolean } } | null): boolean =>
  !!n && !(n === 'ffmpeg' ? s?.available : n === 'speech' ? s?.speech?.ready : s?.links?.ready)
/** What a video given too early is told: it is kept, and read by itself once the helper is here. */
export const waitingLine = (files: string[]): string => files.length === 1 ? `${baseName(files[0])} is waiting. It is read as soon as the helper is here.` : files.length ? `${files.length} videos are waiting. They are read as soon as the helper is here.` : ''
export const asNeed = (code: unknown): Need | null => (code === 'speech' || code === 'ffmpeg' || code === 'ytdlp' ? code : null)

// ---------- one clip and its export ----------
/** The newest export of a clip that still matches what the clip looks like now, or the one being made. */
export function exportOf(clip: Pick<Clip, 'id' | 'start' | 'end' | 'edit' | 'fixes'>, exports: ClipExport[]): ClipExport | null {
  const mine = exports.filter(e => e.clipId === clip.id)
  const busy = mine.find(e => e.status === 'running' || e.status === 'queued')
  if (busy) return busy
  const last = mine[mine.length - 1]
  if (!last || last.status === 'cancelled') return null
  return last.status === 'failed' || (!last.missing && (last.fixes || 0) === (clip.fixes || 0) && last.start === clip.start && last.end === clip.end && JSON.stringify(last.edit) === JSON.stringify(clip.edit)) ? last : null
}
/** How far a whole batch is: the finished ones and the part of the running one. */
export function batchLine(exports: ClipExport[], projectId: string): { left: number; percent: number; label: string } | null {
  const live = exports.filter(e => e.projectId === projectId && (e.status === 'running' || e.status === 'queued'))
  if (!live.length) return null
  const run = live.find(e => e.status === 'running')
  return { left: live.length, percent: run ? run.percent : 0, label: live.length === 1 ? 'Saving 1 clip' : `Saving, ${live.length} clips to go` }
}

// ---------- selection ----------
export function toggleId(list: string[], id: string): string[] { return list.includes(id) ? list.filter(x => x !== id) : [...list, id] }
/** Clips in the order the page shows them: best score first, the person's own clips after the found ones on a tie. */
export function clipOrder(clips: Clip[]): Clip[] { return [...clips].sort((a, b) => b.score - a.score || a.start - b.start) }

// ---------- wiping something away ----------
const inside = (b: HideBox): HideBox => { const w = Math.min(1, b.x2 - b.x1), h = Math.min(1, b.y2 - b.y1), x = clamp(b.x1, 0, 1 - w), y = clamp(b.y1, 0, 1 - h); return { x1: r3(x), y1: r3(y), x2: r3(x + w), y2: r3(y + h) } }
/** A box from the two corners of a drag. null = a click, or too small to be meant. */
export function boxFrom(ax: number, ay: number, bx: number, by: number): HideBox | null {
  const b = { x1: r3(clamp(Math.min(ax, bx), 0, 1)), y1: r3(clamp(Math.min(ay, by), 0, 1)), x2: r3(clamp(Math.max(ax, bx), 0, 1)), y2: r3(clamp(Math.max(ay, by), 0, 1)) }
  return b.x2 - b.x1 >= 0.012 && b.y2 - b.y1 >= 0.012 ? b : null
}
export const moveBox = (b: HideBox, dx: number, dy: number): HideBox => inside({ x1: b.x1 + dx, y1: b.y1 + dy, x2: b.x2 + dx, y2: b.y2 + dy })
export const sizeBox = (b: HideBox, dx: number, dy: number): HideBox => ({ ...b, x2: r3(clamp(b.x2 + dx, b.x1 + 0.012, 1)), y2: r3(clamp(b.y2 + dy, b.y1 + 0.012, 1)) })
/** A found line of text with a little room around it, so no edge of a letter stays. */
export const roomy = (b: HideBox): HideBox => ({ x1: r3(clamp(b.x1 - 0.012, 0, 1)), y1: r3(clamp(b.y1 - 0.012, 0, 1)), x2: r3(clamp(b.x2 + 0.012, 0, 1)), y2: r3(clamp(b.y2 + 0.012, 0, 1)) })
export const covers = (list: HideBox[], b: HideBox): boolean => list.some(h => h.x1 <= b.x1 + 0.01 && h.x2 >= b.x2 - 0.01 && h.y1 <= b.y1 + 0.01 && h.y2 >= b.y2 - 0.01)

// ---------- my looks ----------
/** What a saved look does, in a few words. */
export function lookLine(l: MyLook, choices: Pick<NonNullable<ClipperStatus['choices']>, 'captions' | 'layouts'>): string {
  const words = choices.captions.find(c => c.id === l.look.captions)?.label, size = l.look.capSize === 'l' ? ', big' : l.look.capSize === 's' ? ', small' : ''
  return [words ? words + size : 'No words', l.look.layout === 'auto' ? '' : choices.layouts.find(x => x.id === l.look.layout)?.label, l.look.aspect === '1:1' ? 'Square shape' : l.look.aspect === '16:9' ? 'Wide' : '', l.look.showTitle ? 'Headline' : '', `${l.find.count} clips of ${l.find.minSeconds} to ${l.find.maxSeconds} s`].filter(Boolean).join(' \u00B7 ')
}
const LOOK_KEYS = ['aspect', 'captions', 'highlight', 'color', 'capSize', 'capY', 'showTitle', 'titleLook', 'titleFor', 'cut', 'layout'] as const
/** Is this the look that is picked for the next video? */
export const isPicked = (l: MyLook, look: StartLook, find: FindSettings): boolean => LOOK_KEYS.every(k => look[k] === l.look[k]) && sameFind({ ...find }, { ...l.find })
