// Types and pure helpers for the YouTube Suite panels (data comes from yt-ipc.cjs in main).

export interface YtJob { id: string; kind: string; label: string; status: 'running' | 'done' | 'error' | 'cancelled'; step: string; startedAt: string; endedAt?: string; error?: string; result?: any }
export interface YtTopRow { id: string; title: string; views: number | null; channel: string; subscribers: number | null; uploadDate: string | null; duration: number | null }
export interface YtKeywordScore {
  keyword: string; score: number; demand: number; competition: number; opportunity: number; error?: string
  inputs: { results: number; medianViews: number | null; totalViews: number; medianSubscribers: number | null; channelsWithSubs: number; titleMatchRate: number; top5Dated: number; top5FreshShare: number | null; top5OldShare: number | null; smallChannelWinners: number }
  formula: string; top: YtTopRow[]; source: string; fetchedAt: string
}
export interface YtKeywordResult { seed: string; mode: string; suggestions: { keyword: string; hits: number; bestRank: number }[]; suggestQueries: number; suggestErrors: number; suggestSource: string; suggestAt: string | null; scored: YtKeywordScore[]; at: string }
export interface YtOutlierRow { id: string; title: string; views: number | null; duration: number | null; channel?: string; multiple: number | null; tier: number; viewsPerDay?: number | null; uploadDate?: string | null; channelMedian?: number | null; subscribers?: number | null }
export interface YtCompetitor { ok: boolean; error?: string; channel: { id: string; name: string; subscribers?: number | null }; median?: number | null; videosCounted?: number; medianLengthSec?: number | null; cadenceDays?: number | null; outliers?: YtOutlierRow[]; top?: YtOutlierRow[]; rss?: { ok: boolean; count?: number; error?: string }; source?: string; fetchedAt?: string }
export interface YtAuditRow { id: string; title: string; uploadDate: string | null; duration: number | null; views: number | null; width: number | null; height: number | null; fps: number | null; chapters: number; thumbText: string | null; multiple: number | null; viewsPerDay: number | null; flags: { id: string; text: string }[] }
export interface YtAudit { ok: boolean; channel: { id: string; name: string; subscribers: number | null }; rows: YtAuditRow[]; summary: { ambienceVideos: number; otherVideos: number; channelMedianViews: number | null; totalViews: number; falseFourK: number; oddResolution: number; lowFps: number; noChapters: number; tooClose: number; repeatThumbnail: number; mixedAudience: string | null }; source: string; fetchedAt: string; at: string }
export interface YtSeasonWindow { id: string; label: string; opens: string; uploadBy: string; status: 'open' | 'upcoming'; daysUntilOpen: number; daysLeft: number | null; scenes: string[]; note: string }
export interface YtTitleScore { title: string; score: number; parts: { coverage: number; length: number; specificity: number; novelty: number }; flags: string[]; closestRecent: string | null; closestSimilarity: number }
export interface YtState {
  ok: boolean; error?: string; locked?: boolean
  state: { keywords: Record<string, YtKeywordResult>; niches: Record<string, { niche: string; rows: YtOutlierRow[]; source: string; at: string }>; competitors: { channels: YtCompetitor[]; at: string } | null; audit: YtAudit | null; titles: { titles: YtTitleScore[]; source: string; at: string; brief?: string } | null; competitorList: { id: string; name: string; handle?: string }[] }
  jobs: YtJob[]; season: { today: string; windows: YtSeasonWindow[]; rule: string; source: string }; seedNiches: string[]; own: { id: string; handle: string; name: string }
  formulas: { keyword: string; title: string }
}
export interface YtPrepublish { file: string; ready: boolean; verified4k: boolean; checks: { id: string; ok: boolean; detail: string; blocking: boolean }[]; probe: { width: number; height: number; fps: number; duration: number; hasAudio: boolean }; loudness: { ok: boolean; lufs?: number; truePeak?: number | null } | null; source: string; at: string }


export function fmtNum(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return 'n/a'
  if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + 'M'
  if (n >= 1e3) return (n / 1e3).toFixed(n >= 1e4 ? 0 : 1) + 'K'
  return String(Math.round(n))
}

/** "fetched 3 h ago" style stamp; every number in the panels carries one. */
export function ago(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return 'time unknown'
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return 'time unknown'
  const m = Math.round((now - t) / 60000)
  if (m < 1) return 'just now'
  if (m < 60) return m + ' min ago'
  const h = Math.round(m / 60)
  if (h < 48) return h + ' h ago'
  return Math.round(h / 24) + ' days ago'
}

export function scoreTone(score: number): 'ok' | 'warn' | 'bad' {
  return score >= 60 ? 'ok' : score >= 40 ? 'warn' : 'bad'
}

export function tierLabel(tier: number): string { return tier ? tier + 'x+' : '' }

/** yyyymmdd -> "Oct 2" */
export function shortDate(d: string | null | undefined): string {
  if (!d) return ''
  const s = String(d)
  const t = /^\d{8}$/.test(s) ? Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8)) : Date.parse(s)
  if (!Number.isFinite(t)) return ''
  return new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
}

export const FLAG_LABEL: Record<string, string> = {
  'false-4k': 'False 4K', 'odd-resolution': 'Odd size', 'low-fps': 'Under 30 fps', 'no-chapters': 'No chapters',
  'too-close': 'Under 3 days apart', 'repeat-thumbnail': 'Repeat thumbnail', 'repeat-title': 'Repeat title',
}
