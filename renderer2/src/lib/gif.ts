// GIF maker: the page's own small rules (words and numbers). No window, no React, so they are
// unit tested (tests/gif.test.ts). Every value shown comes from the main process: ffprobe facts,
// a test encode, ffmpeg progress, or the finished file.

export type GifFormat = 'gif' | 'webp' | 'mp4'
export type GifAspect = 'original' | '1:1' | '4:5' | '9:16' | '16:9' | '4:3'
export type GifDither = 'soft' | 'dots' | 'sharp' | 'none'
export type GifSettings = {
  start: number; seconds: number; fps: number; width: number; speed: number; loops: number; boomerang: boolean
  crop: { aspect: GifAspect; cx: number; cy: number }
  caption: { text: string; position: 'top' | 'bottom'; size: 'small' | 'medium' | 'large' }
  dither: GifDither; colors: number; format: GifFormat; quality: 'high' | 'medium' | 'small'; targetMB: number
}
export type GifProbe = { width: number; height: number; duration: number; fps: number | null; codec: string | null; hasAudio: boolean }
export type GifPlan = {
  ok: boolean; error?: string; superseded?: boolean; settings?: GifSettings; width?: number; height?: number; frames?: number; seconds?: number
  crop?: { w: number; h: number; x: number; y: number }; caption?: { lines: string[]; fontSize: number; lineHeight: number; ys: number[]; border: number }
  notes?: string[]; targetBytes?: number; outName?: string; estimate?: { bytes: number; whole: boolean }; fits?: boolean | null
}
export type GifJob = { id: string; name: string; status: 'running'; stage: 'reading' | 'weighing' | 'colors' | 'drawing' | 'finishing'; percent: number; attempt: number; note: string; format: GifFormat; targetBytes?: number | null; width?: number; height?: number }
export type GifResult = {
  id: string; file: string; name: string; source: string; format: GifFormat; bytes: number; width: number; height: number; frames: number; seconds: number; fps: number
  settings: GifSettings; tries: number; targetBytes: number | null; underTarget: boolean | null; note: string; createdAt: string; took: number; poster: string | null; assetId: string | null; missing?: boolean
}

const MB = 1024 * 1024
const VIDEO_EXT = /\.(mp4|mov|m4v|webm|mkv|avi|wmv|flv|ts|mts|m2ts|mpg|mpeg|3gp)$/i
/** Files the GIF maker takes. The main process checks again and reads the real streams. */
export const acceptsVideo = (name: string) => VIDEO_EXT.test(name)
export const baseName = (f: string) => String(f || '').split(/[\\/]/).pop() || ''
export const FORMAT_LABEL: Record<GifFormat, string> = { gif: 'GIF', webp: 'WebP', mp4: 'MP4 loop' }
export const ASPECT_LABEL: Record<GifAspect, string> = { original: 'Whole picture', '1:1': 'Square', '4:5': '4:5', '9:16': '9:16', '16:9': '16:9', '4:3': '4:3' }
const RATIO: Record<GifAspect, [number, number] | null> = { original: null, '1:1': [1, 1], '4:5': [4, 5], '9:16': [9, 16], '16:9': [16, 9], '4:3': [4, 3] }

/** 1 MB = 1024 x 1024 bytes, the same unit the size limits use. */
export function fmtBytes(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n) || n < 0) return ''
  if (n >= 100 * MB) return Math.round(n / MB) + ' MB'
  if (n >= MB) return (n / MB).toFixed(1) + ' MB'
  return Math.max(1, Math.round(n / 1024)) + ' KB'
}
/** 0:07.5, 1:05.0. Tenths are kept because trim points need them. */
export function fmtClock(sec: number | null | undefined): string {
  if (sec == null || !Number.isFinite(sec) || sec < 0) return ''
  const t = Math.round(sec * 10) / 10
  const m = Math.floor(t / 60)
  return `${m}:${(t - m * 60).toFixed(1).padStart(4, '0')}`
}
export const fmtSeconds = (sec: number) => (Math.round(sec * 10) / 10).toFixed(1) + ' s'

/** Keep the picked part inside the file, at least `min` and at most `max` seconds long. The handle that moved wins. */
export function clampRange(start: number, end: number, duration: number, moved: 'start' | 'end', min = 0.2, max = 60): { start: number; end: number } {
  const d = Math.max(0, duration)
  const lo = Math.min(min, d)
  let s = Math.max(0, Math.min(Number.isFinite(start) ? start : 0, d))
  let e = Math.max(0, Math.min(Number.isFinite(end) ? end : d, d))
  if (moved === 'start') {
    s = Math.min(s, Math.max(0, d - lo))
    if (e - s < lo) e = Math.min(d, s + lo)
    if (e - s > max) e = s + max
  } else {
    e = Math.max(e, lo)
    if (e - s < lo) s = Math.max(0, e - lo)
    if (e - s > max) s = e - max
  }
  const r = (n: number) => Math.round(n * 100) / 100
  return { start: r(s), end: r(e) }
}
/** Slide the whole picked part without changing its length. */
export function slideRange(start: number, end: number, by: number, duration: number): { start: number; end: number } {
  const len = end - start
  const s = Math.max(0, Math.min(start + by, Math.max(0, duration - len)))
  return { start: Math.round(s * 100) / 100, end: Math.round((s + len) * 100) / 100 }
}
/** Where on the strip a pointer is, as a time. */
export function timeAt(x: number, left: number, width: number, duration: number): number {
  if (!(width > 0) || !(duration > 0)) return 0
  return Math.max(0, Math.min(duration, ((x - left) / width) * duration))
}

/** The kept part of the picture as percents of the whole, for the frame drawn over the preview. Matches the main process. */
export function cropBox(srcW: number, srcH: number, aspect: GifAspect, cx: number, cy: number): { left: number; top: number; width: number; height: number; free: 'x' | 'y' | null } {
  const a = RATIO[aspect]
  if (!a || !(srcW > 0) || !(srcH > 0)) return { left: 0, top: 0, width: 100, height: 100, free: null }
  let w = srcW, h = srcH
  if (srcW / srcH > a[0] / a[1]) w = (srcH * a[0]) / a[1]; else h = (srcW * a[1]) / a[0]
  const c = (v: number) => Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0.5))
  const free = srcW - w > 1 ? 'x' : srcH - h > 1 ? 'y' : null
  return { left: ((srcW - w) * c(cx)) / srcW * 100, top: ((srcH - h) * c(cy)) / srcH * 100, width: (w / srcW) * 100, height: (h / srcH) * 100, free }
}
/** How wide the kept part is in source pixels, an even number: the widest the result can be. Matches the main process. */
export function cropWidth(srcW: number, srcH: number, aspect: GifAspect): number {
  const even = (n: number) => Math.max(2, Math.floor(n / 2) * 2)
  const a = RATIO[aspect]
  const w = a && srcW / srcH > a[0] / a[1] ? (srcH * a[0]) / a[1] : srcW
  return Math.min(even(w), even(srcW))
}
/** Dragging the frame by a share of the preview moves cx or cy by the matching share of the free room. */
export function dragCrop(box: { width: number; height: number; free: 'x' | 'y' | null }, cx: number, cy: number, dxPct: number, dyPct: number): { cx: number; cy: number } {
  const c = (v: number) => Math.max(0, Math.min(1, v))
  if (box.free === 'x') return { cx: c(cx + dxPct / Math.max(0.001, 100 - box.width)), cy }
  if (box.free === 'y') return { cx, cy: c(cy + dyPct / Math.max(0.001, 100 - box.height)) }
  return { cx, cy }
}

/** How long the result plays and how many frames it has, from the settings alone (the plan confirms it). */
export function outFacts(s: Pick<GifSettings, 'seconds' | 'speed' | 'fps' | 'boomerang'>): { seconds: number; frames: number } {
  const play = s.seconds / (s.speed || 1)
  const one = Math.max(1, Math.round(play * s.fps))
  return { seconds: Math.round(play * (s.boomerang ? 2 : 1) * 100) / 100, frames: one * (s.boomerang ? 2 : 1) }
}
export const loopWord = (loops: number) => (loops === 0 ? 'Loops forever' : loops === 1 ? 'Plays once' : `Plays ${loops} times`)

/** The size line under the settings: always called an estimate, and plain about a limit. */
export function sizeLine(plan: GifPlan | null, sizing: boolean, targetMB: number): { size: string; detail: string; tone: 'plain' | 'ok' | 'warn' } | null {
  if (!plan || !plan.ok || !plan.estimate) return sizing ? { size: 'Working out the size', detail: 'A few real frames are being made with these settings.', tone: 'plain' } : null
  const weight = fmtBytes(plan.estimate.bytes)
  const about = 'About ' + weight
  const how = plan.estimate.whole ? 'Worked out by making the whole part once.' : 'An estimate from a short test of the real video.'
  if (!targetMB) return { size: about, detail: how, tone: 'plain' }
  // The limit the run will really be held to (the main process keeps it between 0.25 and 100 MB).
  const limit = fmtBytes(plan.targetBytes && plan.targetBytes > 0 ? plan.targetBytes : targetMB * MB)
  if (plan.fits) return { size: about, detail: `Under your ${limit} limit as it is. ${how}`, tone: 'ok' }
  return { size: `Under ${limit}`, detail: `As set it would be about ${weight}, so it will be made smaller until the finished file is under ${limit}.`, tone: 'warn' }
}
/** One line for a run in progress. */
export function stageLine(j: Pick<GifJob, 'stage' | 'percent' | 'attempt' | 'format'>): string {
  const again = j.attempt > 1 ? `Try ${j.attempt}: ` : ''
  if (j.stage === 'weighing') return 'Weighing a few test frames'
  if (j.stage === 'colors') return again + 'Pass 1 of 2, picking the best colors'
  if (j.stage === 'drawing') return again + (j.format === 'gif' ? `Pass 2 of 2, drawing the frames, ${j.percent}%` : `Making the file, ${j.percent}%`)
  if (j.stage === 'finishing') return 'Finishing'
  return 'Reading the video'
}
/** The facts shown under a finished file. All of them are read from the file or the run. */
export function resultFacts(r: Pick<GifResult, 'bytes' | 'width' | 'height' | 'frames' | 'seconds' | 'fps' | 'format' | 'settings' | 'took'>): { label: string; value: string }[] {
  return [
    { label: 'Size', value: fmtBytes(r.bytes) },
    { label: 'Picture', value: `${r.width} x ${r.height}` },
    { label: 'Length', value: `${fmtSeconds(r.seconds)}, ${r.frames} frames at ${r.fps} a second` },
    { label: 'Type', value: FORMAT_LABEL[r.format] + (r.format === 'mp4' ? '' : ', ' + loopWord(r.settings?.loops ?? 0).toLowerCase()) },
    { label: 'Took', value: fmtSeconds(r.took) },
  ]
}
export function limitLine(r: Pick<GifResult, 'bytes' | 'targetBytes' | 'underTarget' | 'note'>): string {
  if (!r.targetBytes) return ''
  return `${fmtBytes(r.bytes)} is under your ${fmtBytes(r.targetBytes)} limit.${r.note ? ' ' + r.note : ''}`
}
/** "today 14:05", "7 Dec": short, for the recent list. */
export function whenWord(iso: string, now = new Date()): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  if (d.toDateString() === now.toDateString()) return 'today ' + hm
  return `${d.getDate()} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()]}`
}
/** Width choices that make sense for this picture: nothing wider than the crop, and the crop's own width as "Full". */
export function widthChoices(choices: number[], cropW: number | null): { value: number; label: string }[] {
  const max = cropW && cropW > 0 ? Math.floor(cropW / 2) * 2 : Infinity
  const list = choices.filter(w => w <= max).map(w => ({ value: w, label: `${w} px` }))
  if (Number.isFinite(max) && max <= 1280 && !list.some(l => l.value === max)) list.push({ value: max, label: `Full, ${max} px` })
  return list.length ? list : [{ value: Math.max(120, Number.isFinite(max) ? max : 480), label: 'Full' }]
}
