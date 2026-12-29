// Downloader page rules: the words and numbers the page shows. Pure helpers, shared by
// components/Downloader.tsx and tests/downloads.test.ts. The download rules themselves
// (qualities, yt-dlp arguments, errors) live in the main process (dl-core.cjs).
import type { DlChoice, DlStatus, DownloadJob } from './api/downloads.ts'
import { fmtBytes, fmtLeft, fmtTime } from './shrink.ts'
import { webLink } from './webLink.ts'

export { fmtBytes, fmtLeft, fmtTime }

/** Every link in a pasted block of text: one per line, or split by spaces or commas. Each link once. Same rule as the main process. */
export function splitLinks(text: string): { links: string[]; bad: string[] } {
  const links: string[] = [], bad: string[] = [], seen = new Set<string>()
  for (const raw of String(text || '').split(/[\s,]+/)) {
    const typed = raw.trim().replace(/^[<("']+|[>)"']+$/g, '')
    if (!typed) continue
    const t = webLink(typed)
    if (!t) { bad.push(typed.slice(0, 80)); continue }
    if (seen.has(t)) continue
    seen.add(t); links.push(t)
  }
  return { links, bad }
}

const SITES: [RegExp, string][] = [[/youtube\.com|youtu\.be/, 'YouTube'], [/tiktok\.com/, 'TikTok'], [/instagram\.com/, 'Instagram'], [/\/\/([^/]*\.)?(twitter|x)\.com/, 'X'], [/soundcloud\.com/, 'SoundCloud'],
  [/vimeo\.com/, 'Vimeo'], [/twitch\.tv/, 'Twitch'], [/facebook\.com|fb\.watch/, 'Facebook'], [/pinterest\./, 'Pinterest'], [/reddit\.com|redd\.it/, 'Reddit']]
export const siteOf = (url: string): string => { const u = url.toLowerCase(); return SITES.find(([re]) => re.test(u))?.[1] || '' }
/** Does this link name a playlist (or a video inside one)? Then the page offers the whole-playlist switch. */
export const looksLikePlaylist = (url: string): boolean => /[?&]list=|\/playlist\b|\/sets\/|\/album\/|\/playlists?\//i.test(url)

/** "285 MB", "about 19 MB", or "" when the site states no size. Never a made-up number. */
export function sizeLabel(c: Pick<DlChoice, 'bytes' | 'known'> | null | undefined): string {
  if (!c || !c.bytes) return ''
  return (c.known === 'exact' ? '' : 'about ') + fmtBytes(c.bytes)
}
/** The label of one quality in a menu: "1080p · MP4, H.264, 60 fps · 279 MB". */
export const choiceLine = (c: DlChoice): string => [c.label, c.detail, sizeLabel(c)].filter(Boolean).join(' · ')
/** The quality to preselect: the one used last if this link offers it, else 1080p, else the best. */
export function defaultChoice(choices: DlChoice[], last: string | null | undefined): string {
  if (!choices.length) return ''
  if (last && choices.some(c => c.id === last)) return last
  return (choices.find(c => c.id === 'v1080') || choices[0]).id
}
/** Total size of a set of picks, and whether every one of them is known. */
export function totalSize(picks: (DlChoice | undefined)[]): { bytes: number; known: number; exact: boolean } {
  let bytes = 0, known = 0, exact = true
  for (const c of picks) { if (c?.bytes) { bytes += c.bytes; known++; if (c.known !== 'exact') exact = false } }
  return { bytes, known, exact }
}

export function fmtSpeed(bps: number | null | undefined): string {
  if (bps == null || !Number.isFinite(bps) || bps <= 0) return ''
  const mb = bps / 1048576
  return mb >= 10 ? Math.round(mb) + ' MB/s' : mb >= 1 ? mb.toFixed(1) + ' MB/s' : Math.max(1, Math.round(bps / 1024)) + ' KB/s'
}
/** The line under a running row: percent, bytes, speed and time left, only the parts that are known. */
export function progressLine(j: Pick<DownloadJob, 'stage' | 'percent' | 'downloaded' | 'total' | 'speed' | 'eta' | 'kind' | 'count'>): string {
  if (j.kind === 'images') return j.count ? `${j.count} ${j.count === 1 ? 'picture' : 'pictures'} saved` : 'Looking for pictures'
  if (j.stage && j.stage !== 'Downloading') return j.percent != null && j.percent < 100 && j.stage === 'Cutting the part you picked' ? `${j.stage} · ${fmtBytes(j.downloaded)}` : j.stage
  const bytes = j.total ? `${fmtBytes(j.downloaded)} of ${fmtBytes(j.total)}` : j.downloaded ? fmtBytes(j.downloaded) : ''
  return [j.percent != null ? `${Math.floor(j.percent)}%` : '', bytes, fmtSpeed(j.speed), fmtLeft(j.eta)].filter(Boolean).join(' · ') || 'Starting'
}
/** How long a finished download took: "took 16 s", "took 2 min 5 s". */
export function tookLine(j: Pick<DownloadJob, 'startedAt' | 'finishedAt'>): string {
  if (!j.startedAt || !j.finishedAt || j.finishedAt < j.startedAt) return ''
  const s = Math.round((j.finishedAt - j.startedAt) / 1000)
  return s < 60 ? `took ${Math.max(1, s)} s` : `took ${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ''}`
}
/** A clip range as words: "0:10 to 0:20", "1:05 to the end". */
export function clipLine(c: { start: number; end: number } | null | undefined): string {
  if (!c || (!c.start && !c.end)) return ''
  return `${fmtTime(c.start)} to ${c.end ? fmtTime(c.end) : 'the end'}`
}

const LIVE: ReadonlySet<DlStatus> = new Set<DlStatus>(['queued', 'running', 'paused'])
export const isLive = (j: Pick<DownloadJob, 'status'>): boolean => LIVE.has(j.status)
const RANK: Record<string, number> = { running: 0, queued: 1, paused: 2 }
/** The queue: what runs first, then what waits (oldest first), then what is paused. History: newest first. */
export function splitJobs<T extends Pick<DownloadJob, 'status' | 'addedAt' | 'finishedAt'>>(jobs: T[]): { queue: T[]; history: T[] } {
  const queue = jobs.filter(isLive).sort((a, b) => RANK[a.status] - RANK[b.status] || a.addedAt - b.addedAt)
  const history = jobs.filter(j => !isLive(j)).sort((a, b) => (b.finishedAt || b.addedAt) - (a.finishedAt || a.addedAt))
  return { queue, history }
}
/** One line for the top of the queue: "2 downloading, 1 waiting, 1 paused". */
export function queueSummary(jobs: Pick<DownloadJob, 'status'>[]): string {
  const n = (s: DlStatus) => jobs.filter(j => j.status === s).length
  return [n('running') && `${n('running')} downloading`, n('queued') && `${n('queued')} waiting`, n('paused') && `${n('paused')} paused`].filter(Boolean).join(', ')
}
/** The name a row shows: the real title, else the file name, else the link. */
export function jobName(j: Pick<DownloadJob, 'title' | 'file' | 'url' | 'kind'>): string {
  return j.title || (j.file ? String(j.file).split(/[\\/]/).pop() || '' : '') || j.url
}
/** The note about how old the downloader program is, or '' when it is fresh. */
export function versionNote(v: { version?: string; days?: number | null; old?: boolean } | null): string {
  if (!v?.version || !v.old || v.days == null) return ''
  const months = Math.round(v.days / 30)
  return `The downloader program is ${months >= 2 ? `about ${months} months` : `${v.days} days`} old (${v.version}). Sites change often, so update it if a link stops working.`
}
export const BROWSER_NAMES: Record<string, string> = { chrome: 'Chrome', edge: 'Edge', firefox: 'Firefox', brave: 'Brave', opera: 'Opera', vivaldi: 'Vivaldi' }
