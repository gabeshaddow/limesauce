// Heatmap: one lime hue, four steps (Low / Medium / High / Best) plus empty.
// One tab stop; arrow keys move between cells; the focused/hovered cell shows its value.
import React, { useId, useState } from 'react'
import { heatLevel, HEAT_LEGEND } from './viz'

export function Heatmap({ rows, cols, values, label, describe, colLabelEvery = 1, summary, cell = 10 }: {
  /** Height of a cell in px. */
  cell?: number
  rows: string[]
  cols: string[]
  /** values[row][col] */
  values: number[][]
  label: string
  /** Text for one cell, e.g. (3, 'Mon', '14:00') => '3 outputs, Mon 14:00'. */
  describe: (v: number, row: string, col: string) => string
  colLabelEvery?: number
  /** Status line before anyone hovers or focuses a cell; defaults to the busiest cell. */
  summary?: string
}) {
  const max = Math.max(0, ...values.flat())
  const [at, setAt] = useState<[number, number]>([0, 0])
  const [hover, setHover] = useState<[number, number] | null>(null)
  const [touched, setTouched] = useState(false)
  const show = hover ?? at
  const capId = useId()
  const key = (e: React.KeyboardEvent) => {
    const [r, c] = at
    const n: [number, number] | null = e.key === 'ArrowRight' ? [r, Math.min(cols.length - 1, c + 1)] : e.key === 'ArrowLeft' ? [r, Math.max(0, c - 1)]
      : e.key === 'ArrowDown' ? [Math.min(rows.length - 1, r + 1), c] : e.key === 'ArrowUp' ? [Math.max(0, r - 1), c] : null
    if (!n) return
    e.preventDefault(); setAt(n); setHover(null); setTouched(true)
  }
  const v = values[show[0]]?.[show[1]] ?? 0
  let best: [number, number] = [0, 0]
  values.forEach((r, ri) => r.forEach((x, ci) => { if (x > (values[best[0]]?.[best[1]] ?? 0)) best = [ri, ci] }))
  const idle = !touched && !hover
  const status = idle ? (summary ?? (max > 0 ? `Busiest: ${describe(values[best[0]][best[1]], rows[best[0]], cols[best[1]])}` : 'Nothing made in this window yet.')) : describe(v, rows[show[0]], cols[show[1]])
  return (
    <figure className="m-0">
      <div className="heatmap" style={{ gridTemplateColumns: `auto repeat(${cols.length}, minmax(0, 1fr))`, '--heat-cell': cell + 'px' } as React.CSSProperties}
        role="grid" aria-label={label} tabIndex={0} onKeyDown={key} onFocus={() => setTouched(true)} onBlur={() => setTouched(false)} onMouseLeave={() => setHover(null)}
        aria-activedescendant={`${capId}-${at[0]}-${at[1]}`}>
        {rows.map((r, ri) => (
          <div role="row" key={r} className="contents">
            <span role="rowheader" className="heat-rowlabel">{r}</span>
            {cols.map((c, ci) => {
              const val = values[ri]?.[ci] ?? 0
              const on = !idle && show[0] === ri && show[1] === ci
              return <span key={c} id={`${capId}-${ri}-${ci}`} role="gridcell" aria-label={describe(val, r, c)}
                className={on ? 'heat-cell is-on' : 'heat-cell'} data-level={heatLevel(val, max)}
                onMouseEnter={() => setHover([ri, ci])} />
            })}
          </div>
        ))}
        <span aria-hidden="true" />
        {cols.map((c, i) => <span key={c} aria-hidden="true" className="heat-collabel">{i % colLabelEvery === 0 ? c : ''}</span>)}
      </div>
      <figcaption className="mt-1 flex items-center justify-between gap-3 text-caption text-faint">
        <span role="status" className="min-w-0 truncate text-dim" title={status}>{status}</span>
        <span className="flex shrink-0 items-center gap-0.5" role="img" aria-label={`Colors from ${HEAT_LEGEND[0]} to ${HEAT_LEGEND[HEAT_LEGEND.length - 1]}`} title={HEAT_LEGEND.join(', ')}>
          {HEAT_LEGEND.map((l, i) => <span key={l} className="heat-swatch" data-level={i + 1} />)}
        </span>
      </figcaption>
    </figure>
  )
}
