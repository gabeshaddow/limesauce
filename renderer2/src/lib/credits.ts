// Credits: everyone whose work LimeSauce runs, ships or learned from (config/credits.json, guarded by
// tests/credits-guard.test.cjs). Pure helpers for the Credits window, plus the event that opens it.
import data from '../../../config/credits.json' with { type: 'json' }

export type CreditKind = 'uses' | 'inspired' | 'reference'
export interface Credit {
  kind: CreditKind
  name: string
  by: string
  licence: string
  url: string
  use: string
  version?: string
  within?: string
  limits?: string
}
export interface CreditGroup { title: string; items: Credit[] }

const RAW = data as unknown as { kinds: Record<CreditKind, string>; groups: { title: string; items: (Credit & { code?: string[] })[] }[] }
/** The groups as shown: the code signals the guard test reads are left out. */
export const CREDIT_GROUPS: CreditGroup[] = RAW.groups.map(g => ({
  title: g.title,
  items: g.items.map(({ code: _code, ...c }) => c),
}))
export const KIND_WORDS: Record<CreditKind, string> = RAW.kinds

export type CreditFilter = 'all' | CreditKind | 'limits'
export const FILTERS: { id: CreditFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'uses', label: 'Used in the app' },
  { id: 'limits', label: 'Licence limits' },
  { id: 'inspired', label: 'Ideas' },
  { id: 'reference', label: 'Look references' },
]

function matches(c: Credit, words: string[]): boolean {
  if (!words.length) return true
  const hay = [c.name, c.by, c.licence, c.use, c.version || '', c.within || '', c.limits || ''].join(' ').toLowerCase()
  return words.every(w => hay.includes(w))
}

/** Groups with only the credits that pass the filter and every search word; empty groups are dropped. */
export function filterCredits(groups: CreditGroup[], query: string, filter: CreditFilter): CreditGroup[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  return groups
    .map(g => ({
      title: g.title,
      items: g.items.filter(c => (filter === 'all' || (filter === 'limits' ? !!c.limits : c.kind === filter)) && matches(c, words)),
    }))
    .filter(g => g.items.length > 0)
}

/** How many credits of each kind, for the Settings summary. */
export function countCredits(groups: CreditGroup[] = CREDIT_GROUPS): { total: number; uses: number; limits: number; ideas: number } {
  const all = groups.flatMap(g => g.items)
  return {
    total: all.length,
    uses: all.filter(c => c.kind === 'uses').length,
    limits: all.filter(c => !!c.limits).length,
    ideas: all.filter(c => c.kind !== 'uses').length,
  }
}

/** One line under a credit's name: who made it and its licence. */
export function creditLine(c: Credit): string {
  return ['by ' + c.by, c.licence, c.version ? 'version ' + c.version : ''].filter(Boolean).join(', ')
}

export { CREDITS_OPEN, openCredits } from './openCredits.ts'
