// Post Studio renderer helpers: types for the cc.post(...) bridge and small pure functions the view
// and tests share (no imports, so node --test can load it). The bridge call lives in lib/postApi.ts.
// All data lives in the main process (%APPDATA%/CommandCenter); nothing here persists.
export type PostOp = 'state' | 'sources' | 'pickFile' | 'start' | 'job' | 'cancel' | 'retry' | 'rerender' | 'update' | 'approve' | 'drafts' | 'skip' | 'refresh' | 'saveAccount' | 'openPostiz' | 'showFile' | 'saveCopy'

export interface PostSource { id: string; kind: string; origin: string; file: string; url: string | null; title: string; hook: string; at?: string | null; score?: number }
export interface PostAccount { id: string; name: string; group: string; active: boolean; platforms: string[]; handles: Record<string, string>; linkInBio: string; viralStyle: string | null; note?: string }
export interface CaptionScore { total: number; hook: number; keywords: number; length: number; banned: string[]; chars: number; limit: number; withinLimit: boolean }
export interface PostVersion {
  id: string; accountId: string; account: string; platform: string; platformLabel: string; kind: 'video' | 'image'; aspect: string
  contentType: string; hook: string; gate: string; aiDisclosure: { needed: boolean; how: string | null }; rights: string
  start?: number; duration?: number; size?: number[]; zoom?: number; hookOverlay?: { text: string } | null; frames?: { at: number }[]
  output?: string; /** Every picture of a multi picture post. */ files?: string[]; url?: string | null; urls?: (string | null)[]; probe?: { w: number; h: number; duration?: number }
  variants?: { text: string; notes: string[]; score: CaptionScore }[]; captionIndex?: number; caption?: string; captionSource?: string; overlapWarning?: boolean
  schedule?: { at: string; local: string; reason: string }; state: 'planned' | 'rendered' | 'draft' | 'scheduled' | 'skipped'; selected: boolean
  postizIds?: string[]; lastError?: string; title?: string
  tags?: string[]; keyword?: string; thumbnail?: string | null; thumbnailUrl?: string | null; visibility?: string
  /** On its way to Postiz right now. */
  sending?: boolean
}
export interface PostJobSummary { id: string; status: PostJobStatus; step: string; title: string; origin: string; createdAt: string; versions: number; approved: number; drafts: number; scheduled?: { at: string; platformLabel?: string }[]; error: string | null }
export type PostJobStatus = 'queued' | 'running' | 'waiting-gpu' | 'review' | 'error' | 'cancelled'
export interface PostJob {
  id: string; status: PostJobStatus; step: string; error?: string | null; createdAt: string
  content: PostSource & { contentType?: string; duration?: number; frames?: { at: number; file: string; description?: string | null }[]; summary?: string; youtubeOnly?: boolean }
  versions: PostVersion[]; variety?: { ok: boolean; worst: { overlap: number; a: string | null; b: string | null }; overLimit: string[] }
  duplicates?: { platform: string; a: string; b: string; sameCaption: boolean; sameEdit: boolean }[]; scheduleWarnings?: string[]; captionSource?: string; notes?: string[]
}
export interface PostLogEntry { jobId: string; versionId: string; account: string; platform: string; postizIds: string[]; at?: string; state: string; caption: string; postizState?: string | null; sentAt?: string }
export interface PostState { ok: boolean; locked?: boolean; error?: string; /** The saved time zone the planner uses. */ tz?: string; accounts?: PostAccount[]; needs?: string[]; jobs?: PostJobSummary[]; postiz?: { url: string; up: boolean; hasKey: boolean }; log?: PostLogEntry[] }

export const JOB_WORDS: Record<PostJobStatus, { label: string; tone: 'ok' | 'warn' | 'bad' | 'info' | 'busy' | 'neutral' }> = {
  queued: { label: 'Queued', tone: 'neutral' }, running: { label: 'Working', tone: 'busy' }, 'waiting-gpu': { label: 'Waiting its turn', tone: 'warn' },
  review: { label: 'Ready to review', tone: 'info' }, error: { label: 'Stopped', tone: 'bad' }, cancelled: { label: 'Cancelled', tone: 'neutral' },
}
export const VERSION_WORDS: Record<PostVersion['state'], { label: string; tone: 'ok' | 'warn' | 'bad' | 'info' | 'busy' | 'neutral' }> = {
  planned: { label: 'Planned', tone: 'neutral' }, rendered: { label: 'Not sent', tone: 'neutral' }, draft: { label: 'Draft saved', tone: 'info' },
  scheduled: { label: 'Approved and scheduled', tone: 'ok' }, skipped: { label: 'Skipped', tone: 'neutral' },
}

/** The places a post can go, for somebody with no accounts set up. */
export const PLACES: { id: string; label: string }[] = [
  { id: 'youtube', label: 'YouTube' }, { id: 'tiktok', label: 'TikTok' }, { id: 'instagram', label: 'Instagram' }, { id: 'facebook', label: 'Facebook' },
  { id: 'x', label: 'X' }, { id: 'threads', label: 'Threads' }, { id: 'bluesky', label: 'Bluesky' }, { id: 'linkedin', label: 'LinkedIn' }, { id: 'pinterest', label: 'Pinterest' },
]
/** The account the app makes from the ticked places (post-accounts.cjs OWN_ID). */
export const OWN_ID = 'my-posts'
const UPLOAD_PAGE: [RegExp, string][] = [
  [/^youtube/, 'https://www.youtube.com/upload'], [/^tiktok/, 'https://www.tiktok.com/upload'], [/^instagram/, 'https://www.instagram.com/'],
  [/^facebook/, 'https://www.facebook.com/reels/create'], [/^threads/, 'https://www.threads.net/'], [/^x$/, 'https://x.com/compose/post'],
  [/^bluesky/, 'https://bsky.app/'], [/^linkedin/, 'https://www.linkedin.com/feed/'], [/^pinterest/, 'https://www.pinterest.com/pin-creation-tool/'],
]
/** Where a person uploads this version by hand. */
export const uploadPage = (platform: string): string | null => UPLOAD_PAGE.find(([re]) => re.test(platform))?.[1] || null

/** Characters as platforms count them. */
export const chars = (s: string) => Array.from(s || '').length

/** Group versions by account, keeping the original order. */
export function byAccount(versions: PostVersion[]): { account: string; accountId: string; versions: PostVersion[] }[] {
  const out: { account: string; accountId: string; versions: PostVersion[] }[] = []
  for (const v of versions) {
    let g = out.find(x => x.accountId === v.accountId)
    if (!g) { g = { account: v.account, accountId: v.accountId, versions: [] }; out.push(g) }
    g.versions.push(v)
  }
  return out
}

/** Ids that can still be sent (selected, not already scheduled, skipped or on their way). */
export function sendable(versions: PostVersion[]): string[] {
  return versions.filter(v => v.selected && !v.sending && v.state !== 'scheduled' && v.state !== 'skipped').map(v => v.id)
}

/** datetime-local value (local time) from an ISO string, and back. */
export function toLocalInput(iso?: string): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (isNaN(d.getTime())) return ''
  const p = (n: number) => String(n).padStart(2, '0')
  return `${String(d.getFullYear()).padStart(4, '0')}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}
/** null while the year is still being typed (the first digit of 2027 reads as year 0002). */
export function fromLocalInput(v: string): string | null {
  const d = new Date(v)
  return isNaN(d.getTime()) || d.getFullYear() < 2000 ? null : d.toISOString()
}
/** The boxes use this PC's clock. When the saved zone reads differently, the same moment there; otherwise ''. */
export function zoneNote(at?: string, tz?: string): string {
  const d = new Date(at || '')
  if (!tz || isNaN(d.getTime())) return ''
  try {
    const say = (timeZone?: string) => d.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short', timeZone })
    return say(tz) === say() ? '' : `${say(tz)} in ${tz}`
  } catch { return '' }
}

/** The upload card: what a YouTube post has and what is still missing. */
export type UploadRow = { id: 'video' | 'title' | 'description' | 'tags' | 'thumbnail' | 'time' | 'postiz'; label: string; state: 'ok' | 'missing' | 'optional' | 'check'; detail: string }
export const uploadVersions = (vs: PostVersion[]) => vs.filter(v => v.platform === 'youtube-long' || v.platform === 'youtube-shorts')

const plainName = (s: string) => s.toLowerCase().replace(/[_\s]+/g, '')
const clock = (sec: number) => {
  const s = Math.round(sec), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, two = (n: number) => String(n).padStart(2, '0')
  return h ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`
}
function titleProblem(title: string): string {
  if (!title.trim()) return 'Type a title'
  if (/[<>]/.test(title)) return 'YouTube does not take < or > in a title'
  return chars(title) > 100 ? 'Over 100 characters' : ''
}
/** Files are often named after their title, so this only asks for a look and never blocks. */
function isFileName(title: string, sourceFile: string): boolean {
  const stem = (sourceFile.split(/[\\/]/).pop() || '').replace(/\.[^.]+$/, '')
  return !!stem && plainName(title) === plainName(stem)
}
export function uploadRows(v: PostVersion, o: { now: number; sourceFile: string; postiz?: { up: boolean; hasKey: boolean } }): UploadRow[] {
  const made = !!v.url && v.state !== 'planned'
  const size = v.probe ? `${v.probe.w}x${v.probe.h}` : '', sec = v.probe?.duration || v.duration || 0
  const title = titleProblem(v.title || '')
  const tags = (v.tags || []).length
  const at = v.schedule ? Date.parse(v.schedule.at) : NaN
  const timeOk = Number.isFinite(at) && at >= o.now + 5 * 60000
  const row = (id: UploadRow['id'], label: string, state: UploadRow['state'], detail: string): UploadRow => ({ id, label, state, detail })
  return [
    made ? row('video', 'Video', 'ok', [size, sec ? clock(sec) : ''].filter(Boolean).join(', ') || 'Ready') : row('video', 'Video', 'missing', 'Still being made'),
    title ? row('title', 'Title', 'missing', title) : isFileName(v.title || '', o.sourceFile) ? row('title', 'Title', 'check', 'This is the same as the file name') : row('title', 'Title', 'ok', `${chars(v.title || '')} characters`),
    (v.caption || '').trim() ? row('description', 'Description', 'ok', `${chars(v.caption || '')} characters`) : row('description', 'Description', 'missing', 'Write a description'),
    tags ? row('tags', 'Tags', 'ok', `${tags} ${tags === 1 ? 'tag' : 'tags'}`) : row('tags', 'Tags', 'optional', 'No tags yet'),
    v.platform === 'youtube-shorts' ? row('thumbnail', 'Thumbnail', 'ok', 'Shorts use a frame from the video')
      : v.thumbnail ? row('thumbnail', 'Thumbnail', 'ok', 'Picked') : row('thumbnail', 'Thumbnail', 'optional', 'None yet. YouTube will use a frame.'),
    // No scheduler: the person uploads it, so there is no time to set.
    ...(!o.postiz?.hasKey ? [] : [timeOk ? row('time', 'Time', 'ok', new Date(at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })) : row('time', 'Time', 'missing', 'Pick a time at least 5 minutes from now'),
      !o.postiz.up ? row('postiz', 'Postiz', 'missing', 'Postiz is not running')
      : row('postiz', 'Postiz', 'ok', 'Connected')]),
  ]
}
/** A draft has no fixed time, so only the time may be missing. Tags and a thumbnail are never needed. */
export const blocksDraft = (rows: UploadRow[]) => rows.some(r => r.state === 'missing' && r.id !== 'time')
export const blocksSchedule = (rows: UploadRow[]) => rows.some(r => r.state === 'missing')

/** One plain sentence for the result of Approve or Save as drafts. */
export function resultLine(kind: 'approve' | 'drafts', r: { ok: boolean; error?: string; needsKey?: boolean; results?: { id: string; ok: boolean; error?: string | null }[] }): string {
  if (r.needsKey) return 'Postiz is not connected yet. Create your Postiz account and API key first (see the steps above).'
  if (!r.results) return r.error || 'Nothing was sent.'
  const ok = r.results.filter(x => x.ok).length
  const bad = r.results.filter(x => !x.ok)
  const verb = kind === 'approve' ? 'scheduled in Postiz' : 'saved as drafts in Postiz'
  const head = ok ? `${ok} ${ok === 1 ? 'version' : 'versions'} ${verb}.` : `Nothing ${verb}.`
  return bad.length ? `${head} ${bad.length} not sent: ${[...new Set(bad.map(b => b.error || 'unknown problem'))].slice(0, 2).join(' ')}` : head
}
