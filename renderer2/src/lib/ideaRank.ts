// Idea Engine ranking (tested). Thumbs come first: up, then unrated, then down. Inside each tier, real signals
// move ideas: how the owner's own similar videos did (views vs his channel median, from Studio IQ) and the Idea Ledger
// (an idea he dismissed or finished earlier sinks). With no signals the original order stays.

export interface IdeaPerf { matches: number; median: number; best: { id: string; title: string; multiple: number; views: number | null } }
export interface IdeaHistory { first: string; last: string; seen: number; status: string }
export interface IdeaMade { kind: 'recipe' | 'page'; ref: string; label: string; at: string }
export interface IdeaVideo { id: string; title: string; views: number | null; multiple: number | null; missing: boolean }
export interface IdeaChoice { id: string; title: string; publishedAt: string; views: number | null; multiple: number | null; shared: number }
export interface IdeaLink { made: IdeaMade[]; video: IdeaVideo | null; choices: IdeaChoice[] }
export interface IdeaSignal { perf: IdeaPerf | null; history: IdeaHistory | null; link?: IdeaLink | null }

export function rankScore(o: { vote?: number; perf?: IdeaPerf | null; history?: IdeaHistory | null; linked?: number | null }): { tier: number; s: number } {
  const vote = o.vote || 0
  const tier = vote > 0 ? 0 : vote < 0 ? 2 : 1
  let s = 0
  // The video the owner linked to the idea speaks for it; similar titles only when there is none.
  const m = o.linked != null && Number.isFinite(o.linked) ? o.linked : o.perf && Number.isFinite(o.perf.median) ? o.perf.median : null
  if (m != null) s += Math.max(-1, Math.min(2, Math.log2(Math.max(0.05, m))))
  if (o.history && (o.history.status === 'dismissed' || o.history.status === 'done')) s -= 3
  return { tier, s }
}

export function rankIdeas<T>(list: T[], f: { title: (x: T) => string; vote: (t: string) => number; signal: (t: string) => IdeaSignal | undefined }): T[] {
  return list.map((x, i) => { const t = f.title(x); const sg = f.signal(t); return { x, i, r: rankScore({ vote: f.vote(t), perf: sg?.perf, history: sg?.history, linked: sg?.link?.video?.multiple ?? null }) } })
    .sort((a, b) => a.r.tier - b.r.tier || b.r.s - a.r.s || a.i - b.i)
    .map(r => r.x)
}

/** "Your 3 videos like this: 2.1x your median" in plain words. */
export function perfLine(p: IdeaPerf): string {
  const n = p.matches === 1 ? 'Your 1 video like this' : `Your ${p.matches} videos like this`
  return `${n}: ${p.median}x your usual views`
}

/** "In the Idea Ledger since Oct 28, seen 3 times" / "Dismissed earlier". */
export function historyLine(h: IdeaHistory): string {
  const d = (s: string) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s); if (!m) return s; return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) }
  if (h.status === 'dismissed') return `Dismissed in the Idea Ledger on ${d(h.last)}`
  if (h.status === 'done') return `Marked done in the Idea Ledger on ${d(h.last)}`
  return h.seen > 1 ? `In the Idea Ledger since ${d(h.first)}, listed ${h.seen} times` : `In the Idea Ledger since ${d(h.first)}`
}

/** "Your video from this idea: 2.1x your usual views (12k views)". */
export function linkedLine(v: IdeaVideo): string {
  if (v.missing || v.multiple == null) return 'Your video from this idea has not been read yet. Press Update numbers on YouTube.'
  const views = v.views == null ? '' : v.views >= 1000 ? ` (${v.views >= 1e6 ? (v.views / 1e6).toFixed(1) + 'M' : Math.round(v.views / 1000) + 'k'} views)` : ` (${v.views} views)`
  return `Your video from this idea: ${v.multiple}x your usual views${views}`
}

/** "Made: Cut the Shorts, Dec 7" for the newest thing made from the idea, plus how many more. */
export function madeLine(made: IdeaMade[]): string {
  if (!made.length) return ''
  const d = new Date(made[0].at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  return `Made: ${made[0].label || (made[0].kind === 'recipe' ? 'a recipe' : 'opened a page')}, ${d}${made.length > 1 ? `, and ${made.length - 1} more` : ''}`
}
