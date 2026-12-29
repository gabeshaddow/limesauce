// Sort for the Library results list (the classic results table: name, type, size, date). Pure.
export type SortKey = 'name' | 'type' | 'size' | 'model' | 'date'
export type SortDir = 'asc' | 'desc'
export interface Sortable { title: string; type: string; size: number; mtime: number; source?: { tool?: string } | null }

export const SORT_COLUMNS: { key: SortKey; label: string; first: SortDir }[] = [
  { key: 'name', label: 'Name', first: 'asc' },
  { key: 'type', label: 'Type', first: 'asc' },
  { key: 'size', label: 'Size', first: 'desc' },
  { key: 'date', label: 'Date', first: 'desc' },
]

const text = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
const value = (x: Sortable, k: SortKey): string | number =>
  k === 'name' ? x.title : k === 'type' ? x.type : k === 'size' ? x.size : k === 'model' ? (x.source?.tool || '') : x.mtime

/** A new sorted array. Ties fall back to newest first so the order never jumps around. Empty models sort last. */
export function sortResults<T extends Sortable>(list: T[], key: SortKey, dir: SortDir): T[] {
  const sign = dir === 'asc' ? 1 : -1
  return [...list].sort((a, b) => {
    const va = value(a, key), vb = value(b, key)
    if (key === 'model' && !va !== !vb) return va ? -1 : 1
    const c = typeof va === 'number' && typeof vb === 'number' ? va - vb : text(String(va), String(vb))
    return c !== 0 ? c * sign : b.mtime - a.mtime
  })
}

/** Clicking a column: same column flips direction, a new column starts at its natural first direction. */
export function nextSort(cur: { key: SortKey; dir: SortDir }, key: SortKey): { key: SortKey; dir: SortDir } {
  if (cur.key === key) return { key, dir: cur.dir === 'asc' ? 'desc' : 'asc' }
  return { key, dir: SORT_COLUMNS.find(c => c.key === key)!.first }
}
