// Capsule bar chart: rounded bars from one baseline, the selected bar lit, the rest dim,
// a floating value pill over the selected (or hovered/focused) bar. Keyboard: arrows move.
import React, { useId, useState } from 'react'
import { compactNumber } from './viz'

export interface BarDatum { label: string; value: number; detail?: string }

export function CapsuleBars({ data, selected, height = 132, unit = '', label, format = compactNumber }: {
  data: BarDatum[]
  /** Index lit by default; the last (most recent) bar when omitted. */
  selected?: number
  height?: number
  unit?: string
  /** Accessible name of the chart, e.g. "Outputs made per day, last 7 days". */
  label: string
  format?: (n: number) => string
}) {
  const base = selected ?? data.length - 1
  const [active, setActive] = useState<number | null>(null)
  const on = active ?? base
  const max = Math.max(1, ...data.map(d => d.value))
  const id = useId()
  const move = (e: React.KeyboardEvent, i: number) => {
    const n = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? data.length - 1 : -1
    if (n < 0 || n >= data.length) return
    e.preventDefault(); setActive(n)
    ;(e.currentTarget.parentElement?.children[n] as HTMLElement | undefined)?.focus()
  }
  if (!data.length) return null
  return (
    <figure className="m-0">
      <div role="group" aria-label={label} className="capsule-bars" style={{ height }} onMouseLeave={() => setActive(null)}>
        {data.map((d, i) => {
          const h = d.value > 0 ? Math.max(8, (d.value / max) * (height - 34)) : 4
          const lit = i === on
          return (
            <div key={i} tabIndex={i === on ? 0 : -1} className="capsule-col" aria-label={`${d.label}: ${format(d.value)}${unit ? ' ' + unit : ''}${d.detail ? ', ' + d.detail : ''}`}
              onMouseEnter={() => setActive(i)} onFocus={() => setActive(i)} onKeyDown={e => move(e, i)}>
              {lit && <span className="capsule-pill" aria-hidden="true">{format(d.value)}{unit ? ' ' + unit : ''}</span>}
              <span aria-hidden="true" className={lit ? 'capsule-bar is-lit' : 'capsule-bar'} style={{ height: h }} />
            </div>
          )
        })}
      </div>
      <div className="capsule-axis" aria-hidden="true">{data.map((d, i) => <span key={i} className={i === on ? 'text-ink' : ''}>{d.label}</span>)}</div>
      <div className="sr-only"><table aria-labelledby={id}>
        <caption id={id}>{label}</caption>
        <tbody>{data.map((d, i) => <tr key={i}><th scope="row">{d.label}</th><td>{format(d.value)}{unit ? ' ' + unit : ''}</td></tr>)}</tbody>
      </table></div>
    </figure>
  )
}
