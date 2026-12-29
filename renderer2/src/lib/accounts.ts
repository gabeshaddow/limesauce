// Accounts: the window's side of cc:accounts (accounts-ipc.cjs). One shared store for Home, the Accounts
// panel and the Welcome steps: it loads once and then follows the event stream, so nothing polls.
// Every number shown comes from a reading that was really fetched, with the time it was fetched. No reading
// means no number: the words below say why in plain language.
import { useSyncExternalStore } from 'react'

export type AccountStatus = 'waiting' | 'fine' | 'needs_key' | 'could_not_read' | 'rate_limited'
export interface Change { delta: number; since: string; full: boolean }
export interface Account {
  id: string; platform: string; platformLabel: string; handle: string; label: string; name: string; url: string
  word: string; viewsWord: string
  followers: number | null; views: number | null; likes: number | null; posts: number | null
  precision: 'exact' | 'rounded' | null; source: string | null
  lastSuccessAt: string | null; attemptedAt: string | null; nextAt: string | null
  status: AccountStatus; error: string | null; stale: boolean
  change: { day: Change | null; week: Change | null; month: Change | null }
  readings: number; spark: { at: string; followers: number }[]
  pausedUntil: string | null; avatarFile: string; busy: boolean; hasKey: boolean
}
export interface Totals { accounts: number; read: number; rounded?: number; followers: number | null; weekDelta: number | null; weekFrom: number; oldestReadAt: string | null }
export interface Platform { id: string; label: string; word: string; viewsWord: string; handleHint: string; reads: string; hasPublic: boolean; hasKey: boolean; keyScope: 'platform' | 'account' | null; keyName: string; keyWhy: string; keyHelp: string }
export interface Snapshot { ok: boolean; at?: string; accounts: Account[]; totals: Totals; offline: boolean; trash: { id: string; platform: string; handle: string; removedAt: string }[]; platformKeys: Record<string, boolean>; error?: string; locked?: boolean; id?: string; removedId?: string; checked?: number; skipped?: { id: string; reason: string }[] }
type Reply = Partial<Snapshot> & { ok: boolean; error?: string; platforms?: Platform[]; readings?: { at: string; followers: number }[] }
type Bridge = { accounts?: (op: string, a?: unknown) => Promise<Reply>; onAccountsChanged?: (cb: (s: Snapshot) => void) => () => void }
const bridge = (): Bridge => (globalThis as unknown as { window?: { cc?: Bridge } }).window?.cc || {}
const MISSING: Reply = { ok: false, error: 'Accounts are not loaded in this window. Restart LimeSauce.' }

// ---------- words ----------
const NUM = new Intl.NumberFormat('en-US')
export const fmtCount = (n: number | null | undefined): string => (n == null ? '' : NUM.format(n))
/** A big total in short form for a headline: 1,204 stays, 12,400 -> 12.4K, 3,100,000 -> 3.1M. */
export function fmtShort(n: number | null | undefined): string {
  if (n == null) return ''
  if (n < 10000) return NUM.format(n)
  const [div, unit] = n >= 1e9 ? [1e9, 'B'] : n >= 1e6 ? [1e6, 'M'] : [1e3, 'K']
  const v = n / div
  return (v >= 100 ? Math.round(v).toString() : (Math.floor(v * 10) / 10).toString()) + unit
}
export const signed = (n: number): string => (n >= 0 ? '+' : '') + NUM.format(n)
/** "just now", "12 min ago", "3 h ago", "yesterday", then the date. */
export function fmtAgo(iso: string | null | undefined, now = Date.now()): string {
  const t = iso ? Date.parse(iso) : NaN
  if (!Number.isFinite(t)) return 'never'
  const min = Math.round((now - t) / 60000)
  if (min < 1) return 'just now'
  if (min < 60) return `${min} min ago`
  const h = Math.round(min / 60)
  if (h < 24) return `${h} h ago`
  if (h < 48) return 'yesterday'
  return new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}
export const fmtClock = (iso: string | null | undefined): string => {
  const t = iso ? Date.parse(iso) : NaN
  return Number.isFinite(t) ? new Date(t).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : ''
}
export const fmtDay = (iso: string): string => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
/** A moment named the short way: the time when it was in the last day, the date when it is older. */
export const fmtWhen = (iso: string, now = Date.now()): string => (now - Date.parse(iso) < 86400000 ? fmtClock(iso) : fmtDay(iso))
export const fmtDayTime = (iso: string): string => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

export type Tone = 'ok' | 'warn' | 'bad' | 'neutral' | 'busy'
/** The state of one account in plain words, and what to do about it. */
export function stateWords(a: Account, now = Date.now()): { label: string; tone: Tone; detail: string } {
  if (a.busy) return { label: 'Checking now', tone: 'busy', detail: 'Reading the latest numbers.' }
  if (a.status === 'needs_key') return { label: 'Needs your key', tone: 'warn', detail: a.error || `${a.platformLabel} needs your own key before it can be read.` }
  if (a.status === 'rate_limited') {
    const until = a.pausedUntil && Date.parse(a.pausedUntil) > now ? ` It will be checked again after ${fmtClock(a.pausedUntil)}.` : ' It will be checked again soon.'
    return { label: 'Asked to slow down', tone: 'warn', detail: `${a.platformLabel} asked us to slow down.${until}` }
  }
  if (a.status === 'could_not_read') return { label: 'Could not read', tone: 'bad', detail: (a.error || 'The last check did not work.') + (a.followers != null ? ' The number shown is from the last good read.' : '') }
  if (a.status === 'waiting' || a.followers == null) return { label: 'Not read yet', tone: 'neutral', detail: 'The first read has not finished yet.' }
  if (a.stale) return { label: 'Old number', tone: 'warn', detail: `Last read ${fmtAgo(a.lastSuccessAt, now)}. It will be checked again soon.` }
  return { label: 'Fine', tone: 'ok', detail: `Read ${fmtAgo(a.lastSuccessAt, now)} from the ${sourceWords(a.source)}.` + (a.precision === 'rounded' ? ` ${a.platformLabel} rounds this number.` : '') }
}
/** Where a number came from, in plain words. */
export const sourceWords = (source: string | null | undefined): string => (source === 'official API' ? 'official API' : source === 'public API' ? 'public API' : source === 'Studio IQ snapshot' ? 'saved history' : 'public page')
/** The word after a count: "followers", or "subscribers, rounded" when the platform only gives a rounded number. */
export const countWord = (a: Pick<Account, 'word' | 'precision'>): string => a.word + (a.precision === 'rounded' ? ', rounded' : '')
/**
 * One cell of the Day, Week, Month row. A full period reads "+12 in 7 days". When the readings have a gap, so the
 * nearest older reading is further back than the period, it names that real date. A history shorter than the
 * period says so.
 */
export function periodWords(c: Change | null | undefined, days: number, latestAt: string | null | undefined, now = Date.now()): string {
  if (!c) return ''
  if (c.full) return changeWords(c, days, now)
  const latest = latestAt ? Date.parse(latestAt) : NaN
  return Number.isFinite(latest) && latest - Date.parse(c.since) > days * 86400000 ? changeWords(c, days, now) : ''
}
/** The change line for one period: "+12 in 7 days", or "+12 since Dec 12" when the history is shorter. */
export function changeWords(c: Change | null | undefined, days: number, now = Date.now()): string {
  if (!c) return ''
  return c.full ? `${signed(c.delta)} in ${days === 1 ? 'a day' : `${days} days`}` : `${signed(c.delta)} since ${fmtWhen(c.since, now)}`
}
/** What the Home strip says above the tiles. Counts only what was really read. */
export function totalsWords(t: Totals): { value: string; label: string; note: string } {
  if (!t.accounts) return { value: '', label: '', note: '' }
  if (t.followers == null) return { value: '', label: '', note: `${t.accounts === 1 ? '1 account' : `${t.accounts} accounts`}, none read yet` }
  const from = t.read === t.accounts ? `across ${t.accounts === 1 ? '1 account' : `${t.accounts} accounts`}` : `from ${t.read} of ${t.accounts} accounts`
  const week = t.weekDelta == null ? '' : `${signed(t.weekDelta)} this week` + (t.weekFrom < t.read ? ` (${t.weekFrom} of ${t.read} with a week of history)` : '')
  // A total that holds numbers the platform rounded is not exact, and says so.
  const rounded = t.rounded ? `, ${t.rounded === t.read ? (t.read === 1 ? 'rounded by the platform' : 'all rounded by the platform') : `${t.rounded} rounded by the platform`}` : ''
  return { value: fmtCount(t.followers), label: `followers and subscribers ${from}${rounded}`, note: week }
}
export const displayName = (a: Account): string => a.label || a.name || '@' + a.handle
/** The handle the way the platform writes it. */
export const handleText = (a: Account): string => (a.platform === 'linkedin' ? 'Page ' + a.handle : a.platform === 'bluesky' || a.platform === 'pinterest' || a.platform === 'facebook' ? a.handle : '@' + a.handle)

// ---------- chart ----------
export interface SparkPoint { x: number; y: number; at: string; followers: number }
/**
 * Points for the small history line. Null with fewer than two real readings: one point is not a trend,
 * so no line is drawn. X follows real time, so a gap in the readings shows as a gap in time.
 */
export function sparkPoints(spark: { at: string; followers: number }[], width: number, height: number, pad = 3): SparkPoint[] | null {
  const rows = (spark || []).filter(r => Number.isFinite(Date.parse(r.at)) && Number.isSafeInteger(r.followers))
  if (rows.length < 2) return null
  const t0 = Date.parse(rows[0].at), t1 = Date.parse(rows[rows.length - 1].at)
  const lo = Math.min(...rows.map(r => r.followers)), hi = Math.max(...rows.map(r => r.followers))
  const w = width - pad * 2, h = height - pad * 2
  return rows.map((r, i) => ({
    x: pad + (t1 === t0 ? (i / (rows.length - 1)) * w : ((Date.parse(r.at) - t0) / (t1 - t0)) * w),
    y: hi === lo ? pad + h / 2 : pad + h - ((r.followers - lo) / (hi - lo)) * h,
    at: r.at, followers: r.followers,
  }))
}
export const sparkPath = (pts: SparkPoint[]): string => pts.map((p, i) => `${i ? 'L' : 'M'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ')

// ---------- onboarding choices ----------
export const MAKES = [
  { id: 'clips', label: 'Short clips', page: 'create?tab=clips' },
  { id: 'lyrics', label: 'Lyric videos', page: 'lyrics' },
  { id: 'music', label: 'Music', page: 'music' },
  { id: 'images', label: 'Images', page: 'higgsfield' },
  { id: 'video', label: 'Video', page: 'higgsfield' },
] as const
export type MakeId = typeof MAKES[number]['id']
/** Platforms offered first for what the person makes. All nine stay pickable; this only orders them. */
export function suggestedPlatforms(makes: string[]): string[] {
  const all = ['youtube', 'tiktok', 'instagram', 'x', 'threads', 'facebook', 'linkedin', 'bluesky', 'pinterest']
  const first = new Set<string>()
  if (makes.includes('clips') || makes.includes('video')) ['youtube', 'tiktok', 'instagram'].forEach(p => first.add(p))
  if (makes.includes('music') || makes.includes('lyrics')) ['youtube', 'tiktok', 'instagram'].forEach(p => first.add(p))
  if (makes.includes('images')) ['instagram', 'pinterest', 'x'].forEach(p => first.add(p))
  return [...all.filter(p => first.has(p)), ...all.filter(p => !first.has(p))]
}

// ---------- the shared store ----------
const EMPTY: Snapshot = { ok: false, accounts: [], totals: { accounts: 0, read: 0, followers: null, weekDelta: null, weekFrom: 0, oldestReadAt: null }, offline: false, trash: [], platformKeys: {} }
let snap: Snapshot = EMPTY
let loaded = false
let loadError = ''
let started = false
const listeners = new Set<() => void>()
const tell = () => listeners.forEach(l => l())
/** Take a reply that carries the whole list (every op returns one) as the new truth. */
function take(r: Reply | null | undefined) {
  if (r && Array.isArray(r.accounts) && r.totals) { snap = { ...EMPTY, ...(r as Snapshot), ok: true }; loaded = true; loadError = ''; tell() }
}
function start() {
  if (started) return
  started = true
  bridge().onAccountsChanged?.(s => take(s))
  void accountsApi.list()
}
async function call(op: string, a?: unknown): Promise<Reply> {
  const ask = bridge().accounts
  if (!ask) { loaded = true; loadError = MISSING.error!; tell(); return MISSING }
  try {
    const r = await ask(op, a)
    take(r)
    if (!r.ok && op === 'list') { loaded = true; loadError = r.error || 'The account list could not be read.'; tell() }
    return r
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e)
    if (op === 'list') { loaded = true; loadError = error; tell() }
    return { ok: false, error }
  }
}
export const accountsApi = {
  available: () => !!bridge().accounts,
  list: () => call('list'),
  platforms: async (): Promise<Platform[]> => (await call('platforms')).platforms || [],
  add: (platform: string, handle: string, label = '') => call('add', { platform, handle, label }),
  rename: (id: string, label: string) => call('rename', { id, label }),
  reorder: (ids: string[]) => call('reorder', { ids }),
  remove: (id: string) => call('remove', { id }),
  restore: (id: string) => call('restore', { id }),
  refresh: (id = '') => call('refresh', { id }),
  history: (id: string) => call('history', { id }),
  /** The key goes straight to the main process and is never kept in the window. */
  setKey: (target: { id: string } | { platform: string }, key: string) => call('setKey', { ...target, key }),
  clearKey: (target: { id: string } | { platform: string }) => call('clearKey', target),
}
export interface AccountsState { snap: Snapshot; loaded: boolean; error: string }
let state: AccountsState = { snap, loaded, error: loadError }
const getState = (): AccountsState => {
  if (state.snap !== snap || state.loaded !== loaded || state.error !== loadError) state = { snap, loaded, error: loadError }
  return state
}
const SERVER: AccountsState = { snap: EMPTY, loaded: false, error: '' }
/** The live account list. Loads once, then follows pushes from the main process. */
export function useAccounts(): AccountsState {
  start()
  return useSyncExternalStore(cb => { listeners.add(cb); return () => { listeners.delete(cb) } }, getState, () => SERVER)
}

// ---------- opening the panel from anywhere ----------
export const ACCOUNTS_OPEN = 'ls:accounts-open'
/** Open the Accounts panel (App mounts one host). `add` opens it straight on the Add account step. */
export function openAccounts(opts: { add?: boolean; platform?: string } = {}) {
  try { window.dispatchEvent(new CustomEvent(ACCOUNTS_OPEN, { detail: opts })) } catch { /* no window */ }
}
