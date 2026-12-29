// Studio IQ (local vidIQ clone): types and pure helpers for the view. All data
// comes from studio-iq-server.cjs through cc().siq(name, args); nothing here is
// example data.

export interface SiqVideo {
  id: string; title: string; channel: string | null; channelId: string; subscribers: number | null; views: number | null
  duration: number | null; isShort: boolean; lang: string | null; niche: string | null; publishedAt: string | null; publishedExact: boolean
  ageDays: number | null; vph: number | null; vphHours: number | null; lifetimeVph: number | null; vphPct: number | null
  multiple: number | null; tier: number; channelMedian: number | null; breakout: boolean; snaps: number; snapAt: string | null; platform: string; pos?: number | null
}
export interface SiqJob { id: string; kind: string; label: string; status: 'running' | 'done' | 'error' | 'cancelled'; step: string; startedAt: string; endedAt?: string; error?: string; result?: any }
export interface SiqStats {
  ok: boolean; error?: string; locked?: boolean
  channels: number; discovered: number; videos: number; snapshots: number; keywords: number; keywordsScored: number; snapped: number; withVph: number
  oldest: string | null; newest: string | null; suggestions: number; serpRows: number; ideas: number
  jobs: SiqJob[]; niches: { id: string; group: string }[]; competitors: { id: string; name: string }[]; own: { id: string; handle: string; name: string }
  formulas: Record<string, string>; source: string; at: string | null
  /** Set while the index is being read for the first time after an update: how many videos are ready. */
  building?: { done: number; total: number } | null
}
export interface SiqSugg { keyword: string; hits: number; score: number | null }
export interface SiqKeyword {
  ok: boolean; error?: string; keyword: string; found: boolean; tracked?: boolean; niche?: string | null; score?: number; demand?: number; competition?: number; opportunity?: number
  searchVolumeEst?: number; suggestDepth?: number; inputs?: Record<string, number | null>; formula?: string; top?: SiqVideo[]
  related?: SiqSugg[]; matching?: SiqSugg[]; questions?: SiqSugg[]; history?: { at: string; score: number; medianViews: number | null }[]
  uploadsByMonth?: { month: string; uploads: number; views: number }[]; source?: string; at?: string | null
}

export const SIQ_TABS = [
  { id: 'keywords', label: 'Keywords' }, { id: 'ideas', label: 'Ideas' }, { id: 'outliers', label: 'Outliers' }, { id: 'trends', label: 'Trends' },
  { id: 'competitors', label: 'Competitors' }, { id: 'channel', label: 'My channels' }, { id: 'seo', label: 'Video SEO' }, { id: 'captions', label: 'Captions and titles' }, { id: 'ranks', label: 'Rank tracker' },
  { id: 'comments', label: 'Comments' }, { id: 'scripts', label: 'Scripts' }, { id: 'coach', label: 'Coach' }, { id: 'tools', label: 'Tools' },
] as const
export type SiqTab = typeof SIQ_TABS[number]['id']
/** Second trim (less is more): four tabs up front, the rest behind More. */
export const SIQ_MAIN: readonly SiqTab[] = ['keywords', 'channel', 'competitors', 'ideas']
export const SIQ_MAIN_LABELS: Partial<Record<SiqTab, string>> = { keywords: 'Search', channel: 'My channel' }
export const siqLabel = (id: SiqTab) => SIQ_MAIN_LABELS[id] || SIQ_TABS.find(t => t.id === id)!.label
export function siqTabRows(active: SiqTab, more: boolean): { main: SiqTab[]; rest: SiqTab[] } {
  const rest = SIQ_TABS.map(t => t.id).filter(id => !SIQ_MAIN.includes(id))
  // The active tab stays visible even when More is closed.
  return { main: [...SIQ_MAIN, ...(!more && rest.includes(active) ? [active] : [])], rest: more ? rest : [] }
}

export function fmtDur(sec: number | null | undefined): string {
  if (sec == null || !Number.isFinite(sec)) return 'n/a'
  const s = Math.round(sec)
  if (s < 60) return s + 's'
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60)
  return h ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m ${String(s % 60).padStart(2, '0')}s`
}

export function fmtAge(days: number | null | undefined): string {
  if (days == null || !Number.isFinite(days)) return 'n/a'
  if (days < 1) return Math.max(1, Math.round(days * 24)) + 'h'
  if (days < 60) return Math.round(days) + 'd'
  if (days < 730) return Math.round(days / 30) + 'mo'
  return Math.round(days / 365) + 'y'
}

/** Length filter buckets used by Outliers (seconds). */
export const LENGTH_BUCKETS: { id: string; label: string; min: number; max: number }[] = [
  { id: 'any', label: 'Any length', min: 0, max: 0 }, { id: 'short', label: 'Under 4 min', min: 0, max: 240 },
  { id: 'mid', label: '4 to 20 min', min: 240, max: 1200 }, { id: 'long', label: '20 to 60 min', min: 1200, max: 3600 }, { id: 'xl', label: '1 h and longer', min: 3600, max: 0 },
]

/** SVG polyline points for a small trend line; empty when fewer than two numbers. */
export function sparkPoints(values: (number | null)[], w = 120, h = 28): string {
  const v = values.filter((x): x is number => x != null && Number.isFinite(x))
  if (v.length < 2) return ''
  const lo = Math.min(...v), hi = Math.max(...v), span = hi - lo || 1
  return v.map((x, i) => `${Math.round(i / (v.length - 1) * w)},${Math.round(h - (x - lo) / span * (h - 2) - 1)}`).join(' ')
}

/** Rank change label: lower position is better. */
export function rankDelta(current: number | null, previous: number | null): { text: string; tone: 'ok' | 'bad' | 'neutral' } {
  if (current == null && previous == null) return { text: 'not ranked', tone: 'neutral' }
  if (current == null) return { text: 'dropped out', tone: 'bad' }
  if (previous == null) return { text: 'new', tone: 'ok' }
  const d = previous - current
  return d === 0 ? { text: 'no change', tone: 'neutral' } : d > 0 ? { text: `up ${d}`, tone: 'ok' } : { text: `down ${-d}`, tone: 'bad' }
}

export function vphLabel(v: SiqVideo): string {
  if (v.vph == null) return v.snaps < 2 ? 'needs 2 snapshots' : 'n/a'
  return `${v.vph >= 100 ? Math.round(v.vph) : v.vph}/h`
}

/** Sentiment shares (rounded, summing to 100) for the comments bar. */
export function sentimentShares(s: { positive?: number; neutral?: number; negative?: number; mixed?: number } | null | undefined): { positive: number; neutral: number; negative: number } {
  const p = s?.positive || 0, n = (s?.neutral || 0) + (s?.mixed || 0), g = s?.negative || 0
  const t = p + n + g
  if (!t) return { positive: 0, neutral: 0, negative: 0 }
  const pp = Math.round(p / t * 100), gg = Math.round(g / t * 100)
  return { positive: pp, negative: gg, neutral: Math.max(0, 100 - pp - gg) }
}

export interface EmbedOpts { video: string; start?: string; end?: string; autoplay?: boolean; mute?: boolean; loop?: boolean; controls?: boolean; captions?: boolean; ccLang?: string; privacy?: boolean; sameChannelRelated?: boolean; responsive?: boolean; width?: number; title?: string }
/** Video id from an id or any youtube.com / youtu.be / shorts / embed URL. */
export function videoIdFrom(s: string): string | null {
  const t = String(s || '').trim()
  if (/^[\w-]{11}$/.test(t)) return t
  const m = /(?:youtu\.be\/|[?&]v=|\/shorts\/|\/embed\/|\/live\/)([\w-]{11})/.exec(t)
  return m ? m[1] : null
}
/** "1:23", "83", "1:02:03" -> seconds. */
export function toSeconds(s?: string): number | null {
  const t = String(s || '').trim()
  if (!t) return null
  if (!/^\d+(:\d{1,2}){0,2}$/.test(t)) return null
  return t.split(':').map(Number).reduce((a, x) => a * 60 + x, 0)
}
/** Advanced embed: the iframe code YouTube's share box does not offer (end time, loop, captions, privacy mode, responsive). */
export function embedCode(o: EmbedOpts): { ok: boolean; error?: string; src?: string; html?: string } {
  const id = videoIdFrom(o.video)
  if (!id) return { ok: false, error: 'Paste a YouTube link or an 11-character video id.' }
  const p = new URLSearchParams()
  const st = toSeconds(o.start), en = toSeconds(o.end)
  if (o.start && st == null) return { ok: false, error: 'Start time looks wrong. Use 1:23 or seconds.' }
  if (o.end && en == null) return { ok: false, error: 'End time looks wrong. Use 1:23 or seconds.' }
  if (st != null && en != null && en <= st) return { ok: false, error: 'End must be after start.' }
  if (st) p.set('start', String(st))
  if (en) p.set('end', String(en))
  if (o.autoplay) { p.set('autoplay', '1'); p.set('mute', '1') } else if (o.mute) p.set('mute', '1')
  if (o.loop) { p.set('loop', '1'); p.set('playlist', id) }
  if (o.controls === false) p.set('controls', '0')
  if (o.captions) { p.set('cc_load_policy', '1'); if (o.ccLang) p.set('cc_lang_pref', o.ccLang) }
  if (o.sameChannelRelated !== false) p.set('rel', '0')
  p.set('playsinline', '1')
  const host = o.privacy !== false ? 'https://www.youtube-nocookie.com' : 'https://www.youtube.com'
  const qs = p.toString()
  const src = `${host}/embed/${id}${qs ? '?' + qs : ''}`
  const title = (o.title || 'YouTube video player').replace(/"/g, '&quot;')
  const allow = 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share'
  const w = Math.max(200, Math.min(3840, Math.round(o.width || 560))), h = Math.round(w * 9 / 16)
  const iframe = (style: string) => `<iframe ${style}src="${src}" title="${title}" frameborder="0" allow="${allow}" referrerpolicy="strict-origin-when-cross-origin" allowfullscreen></iframe>`
  const html = o.responsive !== false
    ? `<div style="position:relative;width:100%;aspect-ratio:16/9">${iframe('style="position:absolute;inset:0;width:100%;height:100%" ')}</div>`
    : iframe(`width="${w}" height="${h}" `)
  return { ok: true, src, html }
}

/** Put the owner's card into the real results at a 1-based position (clamped), never twice. */
export function placeOwn<T extends { id: string }>(results: T[], own: T | null, pos: number): (T & { own?: boolean })[] {
  const rest = results.filter(r => !own || r.id !== own.id)
  if (!own) return rest
  const i = Math.max(0, Math.min(rest.length, Math.round(pos) - 1))
  return [...rest.slice(0, i), { ...own, own: true }, ...rest.slice(i)]
}

/** Weekly Google Trends points -> monthly averages (newest `months`), for the interest bars. */
export function monthlyInterest(points: { week: string; value: number; partial?: boolean }[], months = 24): { month: string; value: number }[] {
  const m = new Map<string, number[]>()
  for (const p of points || []) { if (p.partial) continue; const k = String(p.week).slice(0, 7); const a = m.get(k) || []; a.push(Number(p.value) || 0); m.set(k, a) }
  return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0])).slice(-months).map(([month, v]) => ({ month, value: Math.round(v.reduce((s, x) => s + x, 0) / v.length) }))
}
/** "+12/day" style label for a measured rate; null when there is not enough history. */
export function perDay(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return 'n/a'
  const r = Math.abs(v) >= 100 ? Math.round(v) : Math.round(v * 10) / 10
  return (r > 0 ? '+' : '') + r.toLocaleString('en-US') + '/day'
}

// ---------- Ranked opportunities (redesign slice 9) ----------
// Types mirror studio-iq-query.cjs opportunities() / yt-score.cjs opportunity-v1. Nothing here invents
// numbers: null stays null and is shown as unknown, never as 0.
export interface OppPart { key: string; label: string; raw: number | string | null; transform: string; weight: number; value: number | null }
export interface OppFactor { key: 'demand' | 'supplyGap' | 'winnability'; label: string; weight: number; value: number | null; contribution: number | null; parts: OppPart[] }
export interface OppProfile {
  keyword: string; version: string; status: 'scored' | 'unscored'; score: number | null; display: string; confidence: 'insufficient' | 'low' | 'medium'
  coverage: number; stale: boolean; observedAt: number | null; reasons: string[]; panel: OppFactor[]; missing: string[]; rounding: string; formula: string
  measuredVolume: { value: null; status: string; reason: string }; limits: string[]
  /** How many of the search results each reading rests on. */
  evidence?: { sampleSize: number; dated: number; sized: number; oldRelevantShare: number | null }
}
export interface OppTop {
  pos: number; id: string; title: string | null; channel: string | null; channelId: string | null; views: number | null; viewsAt: string; viewsExact: boolean | null
  subscribers: number | null; subscribersAt: string | null; publishedAt: string | null; publishedExact: boolean; ageDays: number | null; duration: number | null; isShort: boolean
  channelMedianMultiple: number | null; source: string
}
export interface VideoBrief {
  kind: 'yt-opportunity-brief'; version: 1; topic: string; niche: string | null; format: 'short' | 'long' | 'any'; title: string; titleCharacters: number; hook: string; keyword: string
  outline: string[]; projectId: string | null; provenance: Record<string, unknown> & { source: string; createdAt: string }
}
export interface OppTitle { title: string; characters: number; keyword: string; profile: string; hook: string; score: number; flags: string[]; formula: string; source: string; brief?: VideoBrief }
export interface OppRow {
  keyword: string; niche: string | null; at: string; ageHours: number; stale: boolean; sample: { serp: number; afterFilters: number }
  opportunity: OppProfile; display: string; highlights: { demand: number | null; supplyGap: number | null; winnability: number | null; measuredVolume: null }
  why: string[]; top: OppTop[]; titleProfile: string; titles: OppTitle[]
}
export interface OppResult {
  ok: boolean; error?: string; rows: OppRow[]; total: number; withoutSerp: number; state: 'empty' | 'stale' | 'ready'
  filters: { niche: string | null; type: 'any' | 'short' | 'long'; maxAgeDays: number | null }; version: string
  refresh: { call: 'inspect'; args: { keyword: string; refresh: true }; label: string; budget: string }; limits: string[]; source: string; at: string | null
  jobs?: SiqJob[]
}
export const OPP_FORMATS = [{ id: 'any', label: 'Any format' }, { id: 'long', label: 'Long-form' }, { id: 'short', label: 'Shorts' }] as const
export const OPP_TIMEFRAMES = [{ days: 0, label: 'Any age' }, { days: 30, label: 'Last 30 days' }, { days: 90, label: 'Last 90 days' }, { days: 365, label: 'Last 12 months' }] as const

/** Score text: a number only when scored; otherwise the literal 'Unscored'. */
export function oppScoreText(o: Pick<OppProfile, 'score'> | null | undefined): string { return o && o.score != null && Number.isFinite(o.score) ? String(o.score) : 'Unscored' }
/** Factor value text: unknown is 'unknown', never 0. */
export function oppValueText(v: number | string | null | undefined): string { return v == null || (typeof v === 'number' && !Number.isFinite(v)) ? 'unknown' : String(v) }
export function oppFreshness(r: Pick<OppRow, 'ageHours' | 'stale'>): string {
  const h = r.ageHours
  const age = h < 1 ? 'under an hour old' : h < 48 ? `${Math.round(h)} h old` : `${Math.round(h / 24)} days old`
  return r.stale ? `stale, ${age}` : age
}

// ---------- Plain words for the YouTube pages ----------
// These only say in simple words what a number already says. The raw readings stay in "How this is worked out".

export type LevelWord = 'High' | 'Medium' | 'Low' | 'Unknown'
/** A 0 to 100 reading as one word. A missing reading is Unknown, never Low. */
export function levelWord(v: number | null | undefined): LevelWord {
  if (v == null || !Number.isFinite(v)) return 'Unknown'
  return v >= 70 ? 'High' : v >= 45 ? 'Medium' : 'Low'
}
export const OPP_FACTOR_WORDS: Record<OppFactor['key'], { label: string; help: string }> = {
  demand: { label: 'Interest', help: 'How many views a day videos on this topic get, and how often YouTube suggests it as you type.' },
  supplyGap: { label: 'Room for you', help: 'High when the videos that show up are old or do not match the search well.' },
  winnability: { label: 'Small channels win', help: 'High when channels under 10,000 subscribers already get good views here.' },
}
const partOf = (o: OppProfile, factor: OppFactor['key'], key: string) => o.panel.find(f => f.key === factor)?.parts.find(p => p.key === key)?.raw ?? null
/** Upload dates needed before what they show may be the first reason on a card. Below this it comes last. */
const ENOUGH_DATED = 8
/** Every reason the readings support, strongest first. Says only what was measured, and on how many videos. */
export function oppReasons(r: Pick<OppRow, 'opportunity' | 'why'>): string[] {
  const o = r.opportunity, out: { s: number; t: string }[] = []
  const wins = /^(\d+) of (\d+)$/.exec(String(partOf(o, 'winnability', 'smallWins') ?? ''))
  if (wins && Number(wins[2]) >= 3 && Number(wins[1]) > 0) {
    const n = Number(wins[1]), of = Number(wins[2])
    out.push({ s: n / of >= 0.3 ? 2 + n / of : n / of, t: `${n} of the ${of} channels we could size here ${n === 1 ? 'is' : 'are'} small (under 10,000 subscribers) and still ${n === 1 ? 'gets' : 'get'} more views than ${n === 1 ? 'it has' : 'they have'} subscribers.` })
  }
  const old = partOf(o, 'supplyGap', 'stale'), dated = o.evidence?.dated ?? 0, enough = dated >= ENOUGH_DATED
  if (typeof old === 'number' && old >= 0.5 && dated > 0) {
    const n = Math.round(old * dated)
    out.push(enough ? { s: 1 + old, t: `${n} of the ${dated} videos we could date are over 2 years old, so a new one can stand out.` }
      : { s: 0.1, t: `We could only date ${dated} of these videos. ${n} of them ${n === 1 ? 'is' : 'are'} over 2 years old.` })
  }
  const perDayViews = partOf(o, 'demand', 'velocity')
  if (typeof perDayViews === 'number' && perDayViews >= 1) out.push({ s: !enough ? 0.2 : perDayViews >= 1000 ? 1.4 : 0.5, t: `A typical video on this gets about ${Math.round(perDayViews).toLocaleString('en-US')} views a day${dated ? `, going by the ${dated} we could date` : ''}.` })
  const list = out.sort((a, b) => b.s - a.s).map(x => x.t)
  return list.length ? list : (o.score == null && o.reasons.length ? o.reasons : r.why).slice(0, 3)
}
/** How far to trust a score, in plain words. The exact confidence and coverage go in the tooltip. */
export function oppSure(o: Pick<OppProfile, 'confidence' | 'coverage'>): { label: string; tone: 'ok' | 'warn' | 'bad'; help: string } {
  const help = `Confidence: ${o.confidence}. We had ${o.coverage}% of the readings the score asks for.`
  return o.confidence === 'medium' ? { label: 'Good amount of data', tone: 'ok', help } : o.confidence === 'low' ? { label: 'Rough guess', tone: 'warn', help } : { label: 'Not enough data', tone: 'bad', help }
}
export function oppChecked(r: Pick<OppRow, 'ageHours' | 'stale'>): string {
  const h = r.ageHours
  const when = h < 1 ? 'in the last hour' : h < 48 ? `${Math.round(h)} ${Math.round(h) === 1 ? 'hour' : 'hours'} ago` : `${Math.round(h / 24)} days ago`
  return `${r.stale ? 'Old data, checked' : 'Checked'} ${when}`
}
/** First and last known value of a channel's subscriber history, for "+22 since Oct 18". Null when there is nothing to compare. */
export function subsSince(history: { at: string; subscribers: number | null }[] | null | undefined): { from: number; to: number; change: number; since: string } | null {
  const known = (history || []).filter((h): h is { at: string; subscribers: number } => h.subscribers != null && Number.isFinite(h.subscribers))
  if (known.length < 2) return null
  const a = known[0]!, b = known[known.length - 1]!
  return { from: a.subscribers, to: b.subscribers, change: b.subscribers - a.subscribers, since: a.at }
}
