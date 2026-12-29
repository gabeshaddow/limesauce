// Home bento data: every figure is derived from records the app already reads
// (daily numbers, the asset index, Hermes schedules, Post Studio). Nothing is invented:
// a missing reading stays null and the card says so.
import type { DayNumbers } from './home'
import type { Asset } from './assets'
import type { AutomationJob } from './api/automations'
import { percentChange, type Delta } from '../design/cards/viz.ts'
import type { BarDatum } from '../design/cards/CapsuleBars'
import type { CalEvent } from '../design/cards/CalendarCard'

const DOW_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const made = (d: DayNumbers) => (d.songs_made == null && d.renders_made == null && d.clips_made == null ? null : (d.songs_made ?? 0) + (d.renders_made ?? 0) + (d.clips_made ?? 0))
const sumOrNull = (a: (number | null)[]) => (a.some(v => v != null) ? a.reduce<number>((n, v) => n + (v ?? 0), 0) : null)

export interface WeekStat { value: number | null; delta: Delta | null; note: string }

/** This week vs the 7 days before, from up to 14 daily rows (oldest first). */
export function weekStats(days: DayNumbers[]): { made: WeekStat; views: WeekStat; subscribers: WeekStat } {
  const cur = days.slice(-7), prev = days.length > 7 ? days.slice(-14, -7) : []
  const week = (pick: (d: DayNumbers) => number | null): WeekStat => {
    const now = sumOrNull(cur.map(pick)), before = prev.length ? sumOrNull(prev.map(pick)) : null
    const pc = now != null && before != null ? percentChange(now, before) : null
    return { value: now, delta: pc == null ? null : { value: pc, period: 'the week before' }, note: now == null ? 'No reading in the last 7 days' : 'Last 7 days' }
  }
  const subs = cur.map(d => d.yt_subscribers)
  const lastSub = [...subs].reverse().find(v => v != null) ?? null
  const firstSub = subs.find(v => v != null) ?? null
  return {
    made: { ...week(made), note: madeBreakdown(cur) },
    views: week(d => d.yt_views),
    subscribers: {
      value: lastSub,
      delta: lastSub != null && firstSub != null && subs.filter(v => v != null).length > 1 ? { value: lastSub - firstSub, unit: 'abs', period: '7 days ago' } : null,
      note: lastSub == null ? 'No reading in the last 7 days' : 'Latest reading',
    },
  }
}

/** "3 songs, 8 images or videos, 1 clip" for the days given; the plain fallback when nothing was read. */
export function madeBreakdown(days: DayNumbers[]): string {
  const sum = (k: 'songs_made' | 'renders_made' | 'clips_made') => days.reduce((n, d) => n + (d[k] ?? 0), 0)
  if (!days.some(d => made(d) != null)) return 'No reading in the last 7 days'
  const parts = [[sum('songs_made'), 'song', 'songs'], [sum('renders_made'), 'image or video', 'images or videos'], [sum('clips_made'), 'clip', 'clips']] as const
  const said = parts.filter(([n]) => n > 0).map(([n, one, many]) => `${n} ${n === 1 ? one : many}`)
  return said.length ? said.join(', ') : 'Nothing made in the last 7 days'
}

/** Outputs made per day for the last 7 days (days with no record show 0 with a note). */
export function madeSeries(days: DayNumbers[]): BarDatum[] {
  return days.slice(-7).map(d => {
    const v = made(d)
    const day = DOW_SHORT[new Date(d.date + 'T12:00:00').getDay()]
    return { label: day, value: v ?? 0, detail: v == null ? 'no record that day' : `${d.songs_made ?? 0} songs, ${d.renders_made ?? 0} renders, ${d.clips_made ?? 0} clips` }
  })
}

/** Files the app made (not downloads or imports). */
export function isMade(a: Asset): boolean {
  return !['Downloads', 'Imports', 'Files'].includes(a.origin)
}

/** The newest made video, else the newest made image: the hero card plays it. */
export function latestHero(assets: Asset[]): Asset | null {
  const mine = assets.filter(isMade).sort((x, y) => y.mtime - x.mtime)
  return mine.find(a => a.type === 'video') || mine.find(a => a.type === 'image') || null
}

export const HEAT_ROWS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
export const HEAT_COLS = ['0', '3', '6', '9', '12', '15', '18', '21']
/** When you make things: day of week x 3-hour band, over the last `weeks` weeks of made files. */
export function creationHeat(assets: Asset[], now: number, weeks = 8): { values: number[][]; total: number } {
  const values = HEAT_ROWS.map(() => HEAT_COLS.map(() => 0))
  const from = now - weeks * 7 * 86400000
  let total = 0
  for (const a of assets) {
    if (!isMade(a) || a.mtime < from || a.mtime > now) continue
    const d = new Date(a.mtime)
    values[(d.getDay() + 6) % 7][Math.floor(d.getHours() / 3)]++
    total++
  }
  return { values, total }
}

/** The part of a Schedule post job summary (post-ipc.cjs) the calendar needs. */
export interface PostJobLite { id?: string; title?: string; scheduled?: { at: string; platformLabel?: string }[] }
const isoDay = (iso: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? null : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
const hhmm = (iso: string) => { const d = new Date(iso); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` }

/** Calendar events: the next run of each enabled Hermes schedule, and every scheduled post. */
export function calendarEvents(jobs: AutomationJob[], posts: PostJobLite[]): CalEvent[] {
  const out: CalEvent[] = []
  for (const j of jobs) {
    if (!j.enabled || !j.nextRunAt) continue
    const day = isoDay(j.nextRunAt); if (!day) continue
    out.push({ date: day, title: j.name, time: hhmm(j.nextRunAt), detail: 'Scheduled job' })
  }
  for (const p of posts) for (const v of Array.isArray(p.scheduled) ? p.scheduled : []) {
    const day = isoDay(v.at); if (!day) continue
    out.push({ date: day, title: p.title || 'Post', time: hhmm(v.at), detail: v.platformLabel || 'Post' })
  }
  return out.sort((a, b) => (a.date + (a.time || '')).localeCompare(b.date + (b.time || '')))
}

/** Gauge tone from the health severity words. */
export function severityTone(s: string | undefined): 'normal' | 'warn' | 'bad' {
  return s === 'red' ? 'bad' : s === 'amber' ? 'warn' : 'normal'
}

/** A running job's progress from its steps: finished steps plus the running step's own percent. */
export function jobPercent(steps: { state: string; pct?: number | null }[]): number | null {
  if (!steps.length) return null
  const done = steps.filter(s => s.state === 'done' || s.state === 'skipped').length
  const cur = steps.find(s => s.state === 'running')
  const part = cur && typeof cur.pct === 'number' ? Math.max(0, Math.min(100, cur.pct)) / 100 : 0
  return Math.round(((done + part) / steps.length) * 100)
}

/** A signed whole number for a change line: +4, -2, +0. */
export const signed = (n: number) => (n >= 0 ? '+' : '') + n.toLocaleString('en-US')

/** What was made in the last 7 days, from the files themselves: counts per kind and the newest pieces. */
export interface WeekMade { total: number; parts: string[]; recent: Asset[] }
export function weekMade(assets: Asset[], now: number, show = 4): WeekMade {
  const since = now - 7 * 86400000
  const mine = assets.filter(a => isMade(a) && a.mtime >= since).sort((x, y) => y.mtime - x.mtime)
  const n = (t: Asset['type']) => mine.filter(a => a.type === t).length
  const parts = ([[n('video'), 'video', 'videos'], [n('image'), 'image', 'images'], [n('audio'), 'song', 'songs']] as const)
    .filter(([c]) => c > 0).map(([c, one, many]) => `${c} ${c === 1 ? one : many}`)
  return { total: mine.length, parts, recent: mine.slice(0, show) }
}

/** The start tiles do not vanish the moment the first video is made: a new person still needs them to find the rest. */
export const keepStart = (assets: unknown[] | null): boolean => !!assets && assets.length > 0 && assets.length < 6
