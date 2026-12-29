// Command palette grouping and keyboard helpers (unit-tested in tests/palette.test.ts).
// Sections: Recent (what you ran last), Pages (every rail page), Actions (things that do something).

/** keywords: extra words the search matches but the row does not show. */
export interface PaletteItemLike { label: string; hint?: string; keywords?: string; kind?: 'page' | 'action' }
export type SectionKey = 'recent' | 'pages' | 'actions' | 'close'
export interface PaletteSection<T> { key: SectionKey; label: string; items: T[] }

export const RECENT_MAX = 5
export const RECENT_KEY = 'cc-palette-recent-v1'

/** Stable id for an item, used for the Recent list. */
export function itemId(item: PaletteItemLike): string {
  return (item.kind || 'action') + ':' + item.label
}

/**
 * How well an item matches the typed text. 0 = no match. Every typed word must appear in
 * the label or hint; label hits beat hint hits, and a label that starts with the text wins.
 */
export function matchScore(item: PaletteItemLike, term: string): number {
  const t = term.trim().toLowerCase()
  if (!t) return 1
  const label = item.label.toLowerCase()
  const hay = label + ' ' + (item.hint || '').toLowerCase() + ' ' + (item.keywords || '').toLowerCase()
  const words = t.split(/\s+/).filter(Boolean)
  if (!words.every(w => hay.includes(w))) return 0
  let score = 1
  if (label.startsWith(t)) score += 6
  else if (label.split(/[\s\-·:]+/).some(w => w.startsWith(words[0]))) score += 4
  else if (label.includes(words[0])) score += 2
  score += words.filter(w => label.includes(w)).length
  // A whole everyday word ("resize") is a better sign than the same letters inside a hint.
  const known = new Set((item.keywords || '').toLowerCase().split(/[\s,]+/))
  if (words.every(w => known.has(w))) score += 2
  return score
}

function rank<T extends PaletteItemLike>(items: T[], term: string): T[] {
  if (!term.trim()) return items
  return items
    .map((it, i) => ({ it, i, s: matchScore(it, term) }))
    .filter(x => x.s > 0)
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map(x => x.it)
}

/** Small words people type around what they mean: "how do I make a lyric video" is looked up as "lyric video". */
const SMALL = new Set('a an the my me i we our your this that it is are of for from in into on to with and or how do does can could where what which want need would like please make making made create get find show open put some'.split(' '))
export const plainTerm = (term: string): string => term.toLowerCase().replace(/[?!.,"]/g, ' ').split(/\s+/).filter(w => w && !SMALL.has(w)).join(' ')

/** Places that fit most of a sentence, best first. At least half of its words must fit, and never on one word out of many. */
function closest<T extends PaletteItemLike>(items: T[], term: string): T[] {
  const words = term.split(' ').filter(w => w.length > 2)
  if (words.length < 2) return []
  return items
    .map((it, i) => { const hit = words.filter(w => matchScore(it, w) > 0); return { it, i, n: hit.length, s: hit.reduce((n, w) => n + matchScore(it, w), 0) } })
    .filter(x => x.n * 2 >= words.length)
    .sort((a, b) => b.n - a.n || b.s - a.s || a.i - b.i)
    .slice(0, 4).map(x => x.it)
}

/** Recent first, then Pages, then Actions; an item appears once. Empty sections are dropped. */
export function buildSections<T extends PaletteItemLike>(pages: T[], actions: T[], recent: string[], term: string): PaletteSection<T>[] {
  const all = [...pages.map(p => ({ ...p, kind: 'page' as const })), ...actions.map(a => ({ ...a, kind: a.kind || ('action' as const) }))] as T[]
  const byId = new Map(all.map(it => [itemId(it), it]))
  const recentItems = rank(recent.map(id => byId.get(id)).filter((x): x is T => !!x), term)
  const shown = new Set(recentItems.map(itemId))
  const pageItems = rank(all.filter(it => it.kind === 'page' && !shown.has(itemId(it))), term)
  const actionItems = rank(all.filter(it => it.kind !== 'page' && !shown.has(itemId(it))), term)
  const out: PaletteSection<T>[] = []
  if (recentItems.length) out.push({ key: 'recent', label: 'Recent', items: recentItems })
  if (pageItems.length) out.push({ key: 'pages', label: 'Pages', items: pageItems })
  if (actionItems.length) out.push({ key: 'actions', label: 'Actions', items: actionItems })
  if (!out.length && term.trim()) {
    // A whole sentence was typed: look again without its small words, then for what comes nearest.
    const plain = plainTerm(term)
    if (plain && plain !== term.trim().toLowerCase()) return buildSections(pages, actions, recent, plain)
    const near = closest(all, plain)
    if (near.length) out.push({ key: 'close', label: 'Closest places', items: near })
  }
  return out
}

/** Most recent first, no duplicates, capped. */
export function pushRecent(recent: string[], id: string, max = RECENT_MAX): string[] {
  return [id, ...recent.filter(r => r !== id)].slice(0, max)
}

/** Arrow keys wrap around the list. */
export function wrapIndex(i: number, delta: number, n: number): number {
  if (n <= 0) return 0
  return ((i + delta) % n + n) % n
}

/** PageDown / PageUp jump to the first row of the next / previous group. */
export function jumpGroup(sel: number, starts: number[], dir: 1 | -1): number {
  if (!starts.length) return sel
  if (dir === 1) { const next = starts.find(s => s > sel); return next ?? starts[0] }
  const prev = [...starts].reverse().find(s => s < sel)
  return prev ?? starts[starts.length - 1]
}

export function loadRecent(storage: Pick<Storage, 'getItem'> | null | undefined): string[] {
  try { const v = JSON.parse(storage?.getItem(RECENT_KEY) || '[]'); return Array.isArray(v) ? v.filter(x => typeof x === 'string').map(x => x.replace(/^page:Higgsfield\b/, 'page:Figgsfield')).slice(0, RECENT_MAX) : [] } catch { return [] }
}
