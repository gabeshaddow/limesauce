// Home "Now": running jobs, what waits for the owner, today's suggested actions (event offers), goals and the
// journal from the vault. Pure helpers for the strip + bridge wrappers for cc:home.
import { cc } from './api.ts'
import { isActive, needsYou, type EngineJob } from './jobs.ts'

export interface Goal { name: string; last: string; state: string }
export interface JournalEntry { time: string; text: string }
export interface Journal { ok: boolean; error?: string; locked?: boolean; date?: string; file?: string; entries?: JournalEntry[]; yesterday?: JournalEntry[] }
interface Reply { ok: boolean; off?: boolean; locked?: boolean; error?: string; goals?: Goal[]; updated?: string | null }
type Bridge = { home?: (op: string, ...a: unknown[]) => Promise<Reply & Journal> }
const bridge = () => cc() as unknown as Bridge
const missing = { ok: false, error: 'Restart LimeSauce to load goals and the journal.' }

/** One day of the agent day note's numbers (front matter, written by scripts/daily-note.cjs). */
export interface DayNumbers { date: string; exists: boolean; yt_views: number | null; yt_subscribers: number | null; yt_top_video: string | null; yt_top_video_url: string | null; yt_top_video_views: number | null; posts_out: number | null; songs_made: number | null; renders_made: number | null; clips_made: number | null; money_moves: number | null; needs_me: number | null; agent_runs: number | null; numbers_at?: string | null }
export interface DaysReply { ok: boolean; locked?: boolean; error?: string; days?: DayNumbers[]; today?: string; note?: string; base?: string }
/** One Needs me item with its impact score and plain reason (needs-rank.cjs). */
export interface Ranked { id: string; rank: number; score: number; reason: string; title: string; kind: string; offerType?: string | null; offerId?: string | null; at?: string | null; goal?: string | null; minutes?: number; parts?: Record<string, number> }
export interface RankReply { ok: boolean; locked?: boolean; error?: string; ranked?: Ranked[]; top?: Ranked | null; count?: number }
type Bridge2 = { home?: (op: string, ...a: unknown[]) => Promise<unknown> }
const bridge2 = () => cc() as unknown as Bridge2

export const homeApi = {
  goals: () => bridge().home?.('goals') ?? Promise.resolve(missing as Reply),
  journal: () => bridge().home?.('journal') ?? Promise.resolve(missing as Journal),
  add: (text: string) => bridge().home?.('add', text) ?? Promise.resolve(missing as Journal),
  days: (n = 7) => (bridge2().home?.('days', n) as Promise<DaysReply> | undefined) ?? Promise.resolve(missing as DaysReply),
  /** Without cards: everything waiting, gathered by the main process. With Needs me board cards: those, ranked. */
  rank: (cards?: { id: string; title: string; why: string; source?: string; at?: string; offerId?: string; jobId?: string; recipeJob?: string }[]) =>
    (bridge2().home?.('rank', cards) as Promise<RankReply> | undefined) ?? Promise.resolve(missing as RankReply),
  /** The newest Idea Engine note's top ideas (read only). */
  ideas: () => (bridge2().home?.('ideas') as Promise<IdeasReply> | undefined) ?? Promise.resolve(missing as IdeasReply),
  /** Graphics card busy hours per day, sampled while the app is open. */
  gpu: () => ((cc() as unknown as { homeGpu?: () => Promise<GpuHoursReply> }).homeGpu?.() ?? Promise.resolve(missing as GpuHoursReply)),
}
export interface Idea { n: number; title: string; revenue: string | null; effort: string | null; confidence: number | null; firstStep: string | null }
export interface IdeasReply { ok: boolean; locked?: boolean; error?: string; note?: string | null; at?: string | null; total?: number; ideas?: Idea[] }
export interface GpuHoursReply { ok: boolean; locked?: boolean; error?: string; days?: { date: string; hours: number | null }[]; week?: number; weekBefore?: number | null; since?: string | null }

/** Seven small bars for the Home numbers strip: height 0-100 relative to the week's highest value; null stays empty. */
export function trendBars(values: (number | null)[]): (number | null)[] {
  const max = Math.max(0, ...values.filter((v): v is number => v != null))
  return values.map(v => (v == null ? null : max > 0 ? Math.max(4, Math.round((v / max) * 100)) : 4))
}
/** The numbers strip: per number, the last 7 values, the latest value and the week's total or change. */
export interface StripRow { key: string; label: string; values: (number | null)[]; latest: number | null; note: string }
export function numbersStrip(days: DayNumbers[]): StripRow[] {
  const last = days.slice(-7)
  const vals = (k: keyof DayNumbers) => last.map(d => (d[k] == null ? null : Number(d[k])))
  const sum = (a: (number | null)[]) => a.reduce<number>((n, v) => n + (v ?? 0), 0)
  const lastVal = (a: (number | null)[]) => [...a].reverse().find(v => v != null) ?? null
  const made = last.map(d => (d.songs_made == null && d.renders_made == null && d.clips_made == null ? null : (d.songs_made ?? 0) + (d.renders_made ?? 0) + (d.clips_made ?? 0)))
  const subs = vals('yt_subscribers'); const firstSub = subs.find(v => v != null); const lastSub = lastVal(subs)
  const n = (v: number) => v.toLocaleString('en-US')
  return [
    { key: 'views', label: 'Views', values: vals('yt_views'), latest: lastVal(vals('yt_views')), note: `${n(sum(vals('yt_views')))} in 7 days` },
    { key: 'subs', label: 'Subscribers', values: subs, latest: lastSub, note: firstSub != null && lastSub != null ? `${lastSub - firstSub >= 0 ? '+' : ''}${lastSub - firstSub} in 7 days` : '' },
    { key: 'made', label: 'Made', values: made, latest: lastVal(made), note: `${n(sum(made))} in 7 days (songs, renders, clips)` },
    { key: 'posts', label: 'Posts out', values: vals('posts_out'), latest: lastVal(vals('posts_out')), note: `${n(sum(vals('posts_out')))} in 7 days` },
    { key: 'needs', label: 'Waiting for you', values: vals('needs_me'), latest: lastVal(vals('needs_me')), note: 'waiting at the last note' },
  ]
}
/** Needs me column in impact order: ranked ids first (by rank), anything the ranker did not see keeps its place after. */
export function orderByRank<T extends { id: string }>(items: T[], ranked: Ranked[]): (T & { rankInfo?: Ranked })[] {
  const by = new Map(ranked.map(r => [r.id, r]))
  return items.map((it, i) => ({ it, r: by.get(it.id), i }))
    .sort((a, b) => (a.r ? a.r.rank : 1e9 + a.i) - (b.r ? b.r.rank : 1e9 + b.i))
    .map(({ it, r }) => ({ ...it, rankInfo: r }))
}

export interface NowCounts { running: EngineJob[]; waiting: number; reviews: number; offers: number; label: string }
/** One line for the strip: "2 running, 3 wait for you, 2 suggestions". */
export function nowSummary(jobs: EngineJob[], reviews: number, offers: number): NowCounts {
  const running = jobs.filter(j => isActive(j) && j.kind !== 'post')
  const waiting = jobs.filter(needsYou).length + reviews
  const parts = [running.length ? `${running.length} running` : 'Nothing running', waiting ? `${waiting} ${waiting === 1 ? 'job needs' : 'jobs need'} you` : '', offers ? `${offers} ${offers === 1 ? 'suggestion' : 'suggestions'}` : ''].filter(Boolean)
  return { running, waiting, reviews, offers, label: parts.join(', ') }
}

/** Goals worth a glance: active rows first, at most n. */
export function topGoals(goals: Goal[], n = 5): Goal[] {
  const waitingOnOwner = (g: Goal) => /(waiting on|pending) (me|you|owner)\b/i.test(g.state) || /\b(?:[Ww]aiting on|[Pp]ending) [A-Z][a-z]+\b/.test(g.state)
  return [...goals].sort((a, b) => Number(waitingOnOwner(b)) - Number(waitingOnOwner(a))).slice(0, n)
}
