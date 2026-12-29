// File shrinker: the page's own small rules (words and numbers). No window, no React, so they
// are unit tested (tests/shrink.test.ts). Every value shown comes from the main process:
// ffprobe facts, ffmpeg progress, or the finished file.

export type ShrinkMode = 'quality' | 'size' | 'bitrate'
export type VideoCodec = 'h264' | 'hevc' | 'av1' | 'vp9' | 'none'
export type AudioCodec = 'aac' | 'opus' | 'mp3' | 'copy' | 'none'
export type Level = 'off' | 'light' | 'medium' | 'strong'
export type CropBox = { top: number; bottom: number; left: number; right: number }
export type ShrinkFilters = { crop: { mode: 'off' | 'auto' | 'manual' } & CropBox; rotate: 0 | 90 | 180 | 270; flipH: boolean; flipV: boolean; deinterlace: boolean; denoise: Level; sharpen: Level }
export type ImageFormat = 'same' | 'jpeg' | 'png' | 'webp' | 'avif'
export type ImageOptions = { preset: string; format: ImageFormat; quality: number; maxSide: number; palette: boolean }
export type ShrinkOptions = {
  preset: string
  video: { codec: VideoCodec; encoder: 'software' | 'hardware'; mode: ShrinkMode; quality: number; targetMB: number; kbps: number; twoPass: boolean; height: number; fps: number; speed: 'fast' | 'balanced' | 'small'; hdr: 'sdr' | 'keep' }
  audio: { codec: AudioCodec; kbps: number; track: 'first' | 'all' | number; mixdown: 'source' | 'stereo' | 'mono'; normalize: boolean }
  filters: ShrinkFilters
  subs: { mode: 'keep' | 'burn' | 'drop'; track: number }
  image: ImageOptions
  trim: { start: number; end: number }
  output: { container: string; dir: string; name: string; skipBigger: boolean; location?: 'drop' | 'keep' }
}
export type SubTrack = { index: number; codec: string | null; text: boolean; language: string | null; title: string | null; forced: boolean }
export type ProbeFacts = {
  kind: 'video' | 'audio' | 'image'; container: string | null; containerLong: string | null; duration: number | null; bitrate: number | null; size: number | null
  video: { codec: string | null; profile: string | null; width: number; height: number; fps: number | null; bitrate: number | null; pixFmt: string | null; hdr: boolean; hdrKind?: 'pq' | 'hlg' | null; interlaced?: boolean } | null
  audio: { index: number; codec: string | null; channels: number | null; layout: string | null; sampleRate: number | null; bitrate: number | null; language: string | null; title: string | null }[]
  subtitles: number
  subs?: SubTrack[]
  location?: { key: string; stream: boolean }[]
}
export type ShrinkPreset = { id: string; group?: string; label: string; hint?: string; kind?: 'image'; opts: Partial<ShrinkOptions> }
export type ShrinkCaps = { video: Record<string, { software: string | null; hardware: string | null }>; audio: Record<string, string>; image?: Record<string, string>; filters?: Record<string, boolean>; hardwareName: string | null }
export type ShrinkEstimate = { bytes: number; kind: 'limit' | 'bitrate' | 'sample' | 'exact' }
export type CropResult = CropBox & { width: number; height: number; active: boolean; trimmed?: boolean }
export type ShrinkPlan = {
  ok: boolean; error?: string; notes?: string[]; duration?: number; encoderLabel?: string | null; hardware?: boolean; width?: number | null; height?: number | null; fps?: number | null
  videoKbps?: number; audioKbps?: number; passes?: number; estimate?: ShrinkEstimate | null; targetBytes?: number; feasible?: boolean; outName?: string; outDir?: string; inBytes?: number
  /** The picture size is not chosen yet: 'estimate' looks at the video and says it. */
  needsLook?: boolean
  sampled?: boolean; sampleSeconds?: number; before?: string; after?: string; stillAt?: number; superseded?: boolean; opts?: ShrinkOptions
  kind?: 'video' | 'audio' | 'image'; formatLabel?: string | null; srcWidth?: number | null; srcHeight?: number | null; crop?: CropResult | null; changes?: string[]; skip?: 'under' | null
  hdr?: { source: boolean; keep: boolean; tonemap: boolean } | null; subs?: { mode: 'keep' | 'burn' | 'drop'; track: number; kept: number } | null; sameShape?: boolean
}
export type ShrinkJob = {
  id: string; file: string; name: string; kind: 'video' | 'audio' | 'image'; inBytes: number; status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled' | 'skipped'
  percent: number; fps?: number | null; speed?: number | null; eta?: number | null; pass?: number; passes?: number; attempt?: number; note?: string; error?: string
  out?: string; outBytes?: number | null; savedPct?: number | null; targetBytes?: number | null; underTarget?: boolean | null; grew?: boolean
  encoderLabel?: string | null; poster?: string | null; outPoster?: string | null; seconds?: number; notes?: string[]; outWidth?: number | null; outHeight?: number | null
  skip?: 'under' | 'bigger' | null; triedBytes?: number | null; loudness?: { from: number | null; to: number; measured: boolean } | null; changes?: string[]
}

const MB = 1024 * 1024
const VIDEO_EXT = /\.(mp4|mov|m4v|webm|mkv|avi|wmv|flv|ts|mts|m2ts|mpg|mpeg|3gp)$/i
const AUDIO_EXT = /\.(mp3|wav|flac|m4a|aac|ogg|opus|wma|aif|aiff)$/i
// Still pictures. GIF is left to the GIF maker.
const IMAGE_EXT = /\.(jpe?g|png|webp|avif|bmp|tiff?)$/i
/** Files the shrinker takes. The main process checks again and reads the real streams. */
export const acceptsFile = (name: string) => VIDEO_EXT.test(name) || AUDIO_EXT.test(name) || IMAGE_EXT.test(name)
export const isPictureName = (name: string) => IMAGE_EXT.test(name)
export const baseName = (f: string) => String(f || '').split(/[\\/]/).pop() || ''

/** 1 MB = 1024 x 1024 bytes, the same unit the size limits use. */
export function fmtBytes(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n) || n < 0) return ''
  if (n >= 1024 * MB) return (n / (1024 * MB)).toFixed(2) + ' GB'
  if (n >= 100 * MB) return Math.round(n / MB) + ' MB'
  if (n >= MB) return (n / MB).toFixed(1) + ' MB'
  return Math.max(1, Math.round(n / 1024)) + ' KB'
}
export function fmtBitrate(bps: number | null | undefined): string {
  if (!bps || !Number.isFinite(bps)) return ''
  return bps >= 1e6 ? (bps / 1e6).toFixed(bps >= 1e7 ? 1 : 2) + ' Mbps' : Math.round(bps / 1000) + ' kbps'
}
/** 0:07, 1:05, 1:02:03. With `fine`, tenths of a second are kept (trim points). */
export function fmtTime(sec: number | null | undefined, fine = false): string {
  if (sec == null || !Number.isFinite(sec) || sec < 0) return ''
  const t = fine ? Math.round(sec * 10) / 10 : Math.round(sec)
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t - h * 3600 - m * 60
  const ss = fine ? s.toFixed(1).padStart(4, '0') : String(s).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`
}
/** "1:23.5", "83.5" or "1:02:03" to seconds. Anything else is null, so a typo never moves a trim point. */
export function parseTime(text: string): number | null {
  const s = String(text || '').trim()
  if (!/^\d+(?::\d{1,2}){0,2}(?:\.\d+)?$/.test(s)) return null
  const v = s.split(':').map(Number).reduce((a, p) => a * 60 + p, 0)
  return Number.isFinite(v) ? v : null
}
export function fmtLeft(sec: number | null | undefined): string {
  if (sec == null || !Number.isFinite(sec) || sec < 0) return ''
  if (sec < 60) return `${Math.max(1, Math.round(sec))} s left`
  if (sec < 3600) return `${Math.floor(sec / 60)} min ${Math.round(sec % 60)} s left`
  return `${Math.floor(sec / 3600)} h ${Math.round((sec % 3600) / 60)} min left`
}

const CODEC_NAMES: Record<string, string> = { png: 'PNG', mjpeg: 'JPEG', webp: 'WebP', bmp: 'BMP', tiff: 'TIFF', h264: 'H.264', hevc: 'HEVC (H.265)', av1: 'AV1', vp9: 'VP9', vp8: 'VP8', mpeg4: 'MPEG-4', prores: 'ProRes', aac: 'AAC', mp3: 'MP3', opus: 'Opus', vorbis: 'Vorbis', flac: 'FLAC', ac3: 'Dolby Digital', eac3: 'Dolby Digital Plus', pcm_s16le: 'PCM 16 bit', pcm_s24le: 'PCM 24 bit', alac: 'Apple Lossless' }
export const codecName = (c: string | null | undefined) => (c ? CODEC_NAMES[c] || c.toUpperCase() : '')
const CONTAINER_NAMES: Record<string, string> = { mov: 'MP4 / MOV', matroska: 'MKV / WebM', avi: 'AVI', wav: 'WAV', mp3: 'MP3', flac: 'FLAC', ogg: 'Ogg', asf: 'WMV / WMA', mpegts: 'MPEG-TS', flv: 'FLV', aiff: 'AIFF' }
const channelWord = (n: number | null, layout: string | null) => (n === 1 ? 'mono' : n === 2 ? 'stereo' : layout || (n ? `${n} channels` : ''))

/** The source facts table. A fact ffprobe did not give is left out, never guessed. */
export function factRows(p: ProbeFacts | null, bytes: number, fileName = ''): { label: string; value: string }[] {
  if (!p) return []
  const rows: { label: string; value: string }[] = []
  const ext = (fileName.match(/\.([A-Za-z0-9]+)$/)?.[1] || '').toUpperCase()
  const cont = (p.container && CONTAINER_NAMES[p.container]) || p.containerLong || ''
  // A picture is read through ffmpeg's picture pipe, whose long name ("piped png sequence") means nothing to a person.
  if (p.kind === 'image') rows.push({ label: 'File type', value: ext || codecName(p.video?.codec) })
  else if (ext || cont) rows.push({ label: 'File type', value: ext && cont && !cont.includes(ext) ? `${ext} (${cont})` : ext || cont })
  if (p.kind === 'image' && p.video) {
    const v = p.video
    if (v.width && v.height) rows.push({ label: 'Size', value: `${v.width} x ${v.height}` })
    if (/^(rgba|bgra|argb|abgr|ya\d|yuva|gbrap)/.test(v.pixFmt || '')) rows.push({ label: 'See-through parts', value: 'Yes' })
    rows.push({ label: 'File size', value: fmtBytes(bytes) })
    return rows
  }
  if (p.video) {
    const v = p.video
    const hdr = v.hdr ? (v.hdrKind === 'hlg' ? 'HDR (HLG)' : 'HDR10') : ''
    rows.push({ label: 'Picture', value: [codecName(v.codec), v.profile && v.profile !== 'unknown' ? v.profile : '', hdr, v.interlaced ? 'Interlaced' : ''].filter(Boolean).join(' · ') })
    if (v.width && v.height) rows.push({ label: 'Size on screen', value: `${v.width} x ${v.height}` })
    if (v.fps) rows.push({ label: 'Frame rate', value: `${Math.round(v.fps * 100) / 100} fps` })
  }
  if (p.duration) rows.push({ label: 'Length', value: fmtTime(p.duration) })
  if (p.bitrate) rows.push({ label: 'Bitrate', value: fmtBitrate(p.bitrate) })
  if (p.audio.length) {
    const a = p.audio[0]
    const one = [codecName(a.codec), channelWord(a.channels, a.layout), a.sampleRate ? `${Math.round(a.sampleRate / 100) / 10} kHz` : '', fmtBitrate(a.bitrate)].filter(Boolean).join(' · ')
    rows.push({ label: 'Sound', value: p.audio.length > 1 ? `${one} (+${p.audio.length - 1} more)` : one })
  } else rows.push({ label: 'Sound', value: 'None' })
  const subs = p.subs || []
  if (subs.length) rows.push({ label: 'Subtitles', value: subs.length === 1 ? subLabel(subs[0]).replace(/^Track 1 · /, '') : `${subs.length} tracks` })
  rows.push({ label: 'File size', value: fmtBytes(bytes) })
  return rows
}

/** One audio track as a menu line. */
export function trackLabel(a: ProbeFacts['audio'][number]): string {
  return [`Track ${a.index + 1}`, a.title || a.language || '', codecName(a.codec), channelWord(a.channels, a.layout)].filter(Boolean).join(' · ')
}

const SUB_NAMES: Record<string, string> = { subrip: 'SRT', srt: 'SRT', ass: 'ASS', ssa: 'SSA', mov_text: 'Text', webvtt: 'WebVTT', hdmv_pgs_subtitle: 'Picture subtitles', dvd_subtitle: 'Picture subtitles', dvb_subtitle: 'Picture subtitles' }
/** One subtitle track as a menu line. */
export function subLabel(s: SubTrack): string {
  return [`Track ${s.index + 1}`, s.title || (s.language ? s.language.toUpperCase() : ''), (s.codec && SUB_NAMES[s.codec]) || codecName(s.codec), s.forced ? 'forced' : ''].filter(Boolean).join(' · ')
}

/** What a crop takes off, in plain words. */
export function cropLine(c: CropBox | null | undefined): string {
  if (!c) return ''
  const { top: t, bottom: b, left: l, right: r } = c
  if (!(t + b + l + r)) return 'Nothing is cut off.'
  const parts: string[] = []
  if (t && t === b) parts.push(`${t} px top and bottom`); else { if (t) parts.push(`${t} px at the top`); if (b) parts.push(`${b} px at the bottom`) }
  if (l && l === r) parts.push(`${l} px left and right`); else { if (l) parts.push(`${l} px on the left`); if (r) parts.push(`${r} px on the right`) }
  return 'Cuts off ' + parts.join(', ') + '.'
}

/**
 * Whether a finished row has a picture on both sides to compare. A sound file has none, and nor
 * has a video made into sound only: its copy has no picture size.
 */
export function canCompare(j: Pick<ShrinkJob, 'status' | 'kind' | 'out' | 'outWidth'>): boolean {
  return j.status === 'done' && j.kind !== 'audio' && !!j.out && !!j.outWidth
}

/** Why a file was left as it was, for a skipped row. */
export function skipLine(j: Pick<ShrinkJob, 'skip' | 'inBytes' | 'triedBytes' | 'targetBytes'>): string {
  if (j.skip === 'under') return `Kept the original: it is already under the ${fmtBytes(j.targetBytes || 0)} limit (${fmtBytes(j.inBytes)}).`
  if (j.skip === 'bigger') return `Kept the original: the copy came out at ${fmtBytes(j.triedBytes || 0)}, not smaller than ${fmtBytes(j.inBytes)}. It was thrown away.`
  return 'Kept the original.'
}

/** Resolution choices for a source: nothing bigger than the picture already is. 0 = same as source. */
export function heightChoices(heights: number[], p: ProbeFacts | null): { value: number; label: string }[] {
  const short = p?.video ? Math.min(p.video.width, p.video.height) : 0
  return heights.filter(h => h === 0 || !short || h < short).map(h => ({ value: h, label: h === 0 ? (short ? `Same size (${short}p)` : 'Same size') : `${h}p` }))
}

/** Carry a quality number to another codec's scale, keeping its place on the slider. */
export function mapQuality(q: number, from: { min: number; max: number } | undefined, to: { min: number; max: number; def: number } | undefined): number {
  if (!to) return q
  if (!from) return to.def
  const t = (Math.min(from.max, Math.max(from.min, q)) - from.min) / (from.max - from.min)
  return Math.round(to.min + t * (to.max - to.min))
}
/** Plain word for a place on the quality slider. */
export function qualityWord(q: number, r: { min: number; max: number } | undefined): string {
  if (!r) return ''
  const t = (q - r.min) / (r.max - r.min)
  return t < 0.2 ? 'Near original' : t < 0.45 ? 'High' : t < 0.7 ? 'Medium' : 'Small file'
}

export function savedPct(inBytes: number, outBytes: number): number { return inBytes > 0 ? Math.min(outBytes > 0 ? 99 : 100, Math.round((1 - outBytes / inBytes) * 100)) : 0 }
/** How long a run took: "1.2 s" under a minute, then 1:05. */
export function fmtTook(sec: number | null | undefined): string {
  if (sec == null || !Number.isFinite(sec) || sec < 0) return ''
  return sec < 60 ? `${Math.round(sec * 10) / 10} s` : fmtTime(sec)
}

/** The size line before a run, with where the number comes from. */
export function estimateLine(plan: ShrinkPlan | null, inBytes: number): { size: string; detail: string } | null {
  const e = plan?.estimate
  if (!plan?.ok || !e) return null
  const pct = savedPct(inBytes, e.bytes)
  const change = inBytes > 0 ? (pct > 0 ? `${pct}% smaller` : pct < 0 ? `${-pct}% bigger than the original` : 'about the same size') : ''
  if (e.kind === 'limit') return { size: `Under ${fmtBytes(e.bytes)}`, detail: [inBytes > e.bytes ? change.replace('smaller', 'smaller or more') : 'The original is already under this limit', `${plan.passes === 2 ? 'Two passes' : 'One pass'}, checked after the run`].filter(Boolean).join(' · ') }
  if (e.kind === 'exact') return { size: fmtBytes(e.bytes), detail: [change, 'The real size: the picture was made with these settings'].filter(Boolean).join(' · ') }
  if (e.kind === 'bitrate') return { size: `About ${fmtBytes(e.bytes)}`, detail: [change, 'Worked out from the bitrate and the length'].filter(Boolean).join(' · ') }
  return { size: `About ${fmtBytes(e.bytes)}`, detail: [change, `Estimated from a ${plan.sampleSeconds ?? ''} second test encode of this file`.replace('  ', ' ')].filter(Boolean).join(' · ') }
}

/** The live line of a running job: percent, speed, time left, which pass. Only what ffmpeg reported. */
export function progressLine(j: Pick<ShrinkJob, 'percent' | 'fps' | 'eta' | 'pass' | 'passes' | 'attempt'>): string {
  const parts = [`${Math.floor(j.percent || 0)}%`]
  if (j.fps) parts.push(`${Math.round(j.fps)} fps`)
  if (j.eta != null && j.percent > 0) parts.push(fmtLeft(j.eta))
  if ((j.passes || 1) > 1) parts.push(`pass ${j.pass || 1} of ${j.passes}`)
  if ((j.attempt || 1) > 1) parts.push(`try ${j.attempt}`)
  return parts.filter(Boolean).join(' · ')
}

/** The result line of a finished job: before, after, what was saved, and the limit check when there was one. */
export function resultLine(j: Pick<ShrinkJob, 'inBytes' | 'outBytes' | 'savedPct' | 'targetBytes' | 'underTarget' | 'grew'>): { sizes: string; saved: string; check: string; tone: 'ok' | 'warn' } {
  const out = j.outBytes ?? 0
  const pct = j.savedPct ?? savedPct(j.inBytes, out)
  const saved = j.grew || pct <= 0 ? (out > j.inBytes ? `${Math.abs(pct)}% bigger than the original` : 'Same size as the original') : `${pct}% smaller`
  const check = j.targetBytes ? (j.underTarget ? `Under the ${fmtBytes(j.targetBytes)} limit` : `Over the ${fmtBytes(j.targetBytes)} limit`) : ''
  return { sizes: `${fmtBytes(j.inBytes)} to ${fmtBytes(out)}`, saved, check, tone: j.grew || pct <= 0 || (j.targetBytes && !j.underTarget) ? 'warn' : 'ok' }
}

/** Queue order: running first, then waiting in the order added, then finished with the newest on top. */
export function queueOrder<T extends { status: ShrinkJob['status'] }>(jobs: T[]): T[] {
  const live = jobs.filter(j => j.status === 'running').concat(jobs.filter(j => j.status === 'queued'))
  return live.concat(jobs.filter(j => j.status !== 'running' && j.status !== 'queued').reverse())
}

/** Presets by group, in the order the main process lists them. */
export function presetGroups(presets: ShrinkPreset[]): { group: string; items: ShrinkPreset[] }[] {
  const out: { group: string; items: ShrinkPreset[] }[] = []
  for (const p of presets) {
    const g = p.group || 'Other'
    const hit = out.find(o => o.group === g)
    if (hit) hit.items.push(p); else out.push({ group: g, items: [p] })
  }
  return out
}

/**
 * Lay a preset over the current options. Trim, folder, name, the filters, the subtitle choice and
 * "keep the original" are the user's own and stay. A picture preset only changes how pictures are
 * saved; a video preset leaves the picture settings alone.
 */
export function withPreset(cur: ShrinkOptions, base: ShrinkOptions, p: ShrinkPreset): ShrinkOptions {
  const own = { filters: { ...cur.filters, ...(p.opts.filters || {}) }, subs: { ...cur.subs, ...(p.opts.subs || {}) }, trim: cur.trim }
  if (p.kind === 'image') return { ...cur, ...own, image: { ...base.image, ...(p.opts.image || {}), preset: p.id } }
  return {
    preset: p.id,
    video: { ...base.video, ...(p.opts.video || {}) },
    audio: { ...base.audio, ...(p.opts.audio || {}) },
    ...own,
    image: cur.image,
    output: { ...cur.output, container: p.opts.output?.container || base.output.container },
  }
}

/** The place among the waiting files a dragged row lands on (0 runs next). */
export function dropIndex<T extends { id: string; status: ShrinkJob['status'] }>(jobs: T[], overId: string): number {
  return jobs.filter(j => j.status === 'queued').findIndex(j => j.id === overId)
}

/** Keep a trim pair sane while a handle is dragged: inside the clip, start before end, at least a tenth of a second. */
export function clampTrim(start: number, end: number, duration: number, moved: 'start' | 'end'): { start: number; end: number } {
  const d = Math.max(0, duration)
  let s = Math.min(Math.max(0, start), d), e = Math.min(Math.max(0, end || d), d)
  if (e - s < 0.1) { if (moved === 'start') s = Math.max(0, e - 0.1); else e = Math.min(d, s + 0.1) }
  const r = (n: number) => Math.round(n * 10) / 10
  return { start: r(s), end: r(e) >= r(d) ? 0 : r(e) }
}

// Another tool can hand files to the shrinker ("Send to shrinker"). Files wait here until the
// shrinker is on screen, so nothing is lost when it has not been opened yet.
const inbox: string[] = []
export const SHRINK_ADD_EVENT = 'ls:shrink-add'
export function sendToShrinker(files: string[]): void {
  inbox.push(...files.filter(Boolean))
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(SHRINK_ADD_EVENT))
}
/** Take every waiting file, once. */
export function takeShrinkInbox(): string[] { return inbox.splice(0) }
