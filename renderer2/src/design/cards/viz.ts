// Pure helpers for the card system's figures and charts (unit-tested in tests/cards-viz.test.ts).

/** 1,284 / 12.9K / 4.2M: full under 10,000, compact above. Never invents precision. */
export function compactNumber(n: number): string {
  if (!Number.isFinite(n)) return '-'
  const a = Math.abs(n)
  if (a < 10_000) return Math.round(n).toLocaleString('en-US')
  const [d, s] = a >= 1e9 ? [1e9, 'B'] : a >= 1e6 ? [1e6, 'M'] : [1e3, 'K']
  const v = n / d
  return (Math.abs(v) >= 100 ? Math.round(v).toString() : v.toFixed(1).replace(/\.0$/, '')) + s
}

export interface Delta { value: number; unit?: '%' | 'abs'; period: string; upIsGood?: boolean }
/** "+28% from last week" with a tone that is direction x whether up is good. */
export function deltaText(d: Delta): { text: string; tone: 'good' | 'bad' | 'flat'; direction: 'up' | 'down' | 'flat' } {
  const direction = d.value > 0 ? 'up' : d.value < 0 ? 'down' : 'flat'
  const mag = d.unit === 'abs' ? compactNumber(Math.abs(d.value)) : `${Math.round(Math.abs(d.value))}%`
  const sign = direction === 'up' ? '+' : direction === 'down' ? '-' : ''
  const good = d.upIsGood !== false
  const tone = direction === 'flat' ? 'flat' : (direction === 'up') === good ? 'good' : 'bad'
  return { text: direction === 'flat' ? `No change from ${d.period}` : `${sign}${mag} from ${d.period}`, tone, direction }
}

/** Percent change between two periods, or null when there is no honest base. */
export function percentChange(now: number, before: number): number | null {
  if (!Number.isFinite(now) || !Number.isFinite(before) || before <= 0) return null
  return ((now - before) / before) * 100
}

/** Heat level 0..4 (0 = nothing). Quartiles of the non-zero range, so "Best" is the top band. */
export const HEAT_LEGEND = ['Low', 'Medium', 'High', 'Best'] as const
export function heatLevel(v: number, max: number): 0 | 1 | 2 | 3 | 4 {
  if (!(v > 0) || !(max > 0)) return 0
  const r = v / max
  return r > 0.75 ? 4 : r > 0.5 ? 3 : r > 0.25 ? 2 : 1
}

/** Ring geometry for a gauge: dash length for a 0..100 value on a circle of radius r. */
export function gaugeDash(value: number, r: number): { circumference: number; dash: number } {
  const c = 2 * Math.PI * r
  const v = Math.max(0, Math.min(100, Number.isFinite(value) ? value : 0))
  return { circumference: c, dash: (v / 100) * c }
}

/** Monday-first month grid: 6 rows of 7 ISO dates, with days outside the month flagged. */
export function monthGrid(year: number, month0: number): { iso: string; day: number; inMonth: boolean }[] {
  const first = new Date(Date.UTC(year, month0, 1))
  const lead = (first.getUTCDay() + 6) % 7
  const out: { iso: string; day: number; inMonth: boolean }[] = []
  for (let i = 0; i < 42; i++) {
    const d = new Date(Date.UTC(year, month0, 1 - lead + i))
    out.push({ iso: d.toISOString().slice(0, 10), day: d.getUTCDate(), inMonth: d.getUTCMonth() === month0 })
  }
  return out
}

/** Local YYYY-MM-DD for "today" (not UTC, so late-evening dates stay right). */
export function localIso(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
