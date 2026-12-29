// Calendar + events: a Monday-first month with dots on days that have events, the chosen day's
// events listed below, and a lime Create button. Events come from the caller (real data only).
import React, { useMemo, useState } from 'react'
import { ChevronLeft, ChevronRight, Plus } from 'lucide-react'
import { monthGrid, localIso } from './viz'
import { cn } from '../ui/cn'

export interface CalEvent { date: string; title: string; time?: string; detail?: string; onOpen?: () => void }
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const DOW = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su']

export function CalendarView({ events, onCreate, createLabel = 'Create', empty = 'Nothing scheduled.' }: {
  events: CalEvent[]
  onCreate?: (date: string) => void
  createLabel?: string
  empty?: string
}) {
  const today = localIso()
  const [cursor, setCursor] = useState(() => ({ y: Number(today.slice(0, 4)), m: Number(today.slice(5, 7)) - 1 }))
  const [day, setDay] = useState(today)
  const grid = useMemo(() => monthGrid(cursor.y, cursor.m), [cursor])
  const byDay = useMemo(() => { const m = new Map<string, CalEvent[]>(); for (const e of events) m.set(e.date, [...(m.get(e.date) || []), e]); return m }, [events])
  const shift = (n: number) => setCursor(c => { const d = new Date(c.y, c.m + n, 1); return { y: d.getFullYear(), m: d.getMonth() } })
  const list = byDay.get(day) || []
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-1">
        <span className="flex-1 text-body font-semibold text-ink">{MONTHS[cursor.m]} {cursor.y}</span>
        <button type="button" className="btn btn-ghost btn-icon btn-sm" onClick={() => shift(-1)} aria-label="Previous month"><ChevronLeft size={16} aria-hidden="true" /></button>
        <button type="button" className="btn btn-ghost btn-icon btn-sm" onClick={() => shift(1)} aria-label="Next month"><ChevronRight size={16} aria-hidden="true" /></button>
      </div>
      <div className="grid grid-cols-7 gap-y-1 text-center" role="grid" aria-label={`${MONTHS[cursor.m]} ${cursor.y}`}>
        {DOW.map(d => <span key={d} role="columnheader" className="text-micro font-medium text-faint">{d}</span>)}
        {grid.map(c => {
          const has = byDay.has(c.iso)
          return (
            <button key={c.iso} type="button" role="gridcell" aria-selected={c.iso === day} onClick={() => setDay(c.iso)}
              aria-label={`${c.iso}${has ? `, ${byDay.get(c.iso)!.length} scheduled` : ''}`}
              className={cn('cal-day', !c.inMonth && 'is-out', c.iso === today && 'is-today', c.iso === day && 'is-on')}>
              {c.day}{has && <span className="cal-dot" aria-hidden="true" />}
            </button>
          )
        })}
      </div>
      <div className="flex flex-col gap-2 max-h-[260px] overflow-y-auto pr-1" aria-live="polite">
        {list.length === 0 ? <p className="text-caption text-faint">{empty}</p> : list.map((e, i) => (
          <button key={i} type="button" className="event-row" onClick={e.onOpen} disabled={!e.onOpen}>
            <span className="event-bar" aria-hidden="true" />
            <span className="min-w-0 flex-1 text-left">
              <span className="block truncate text-body font-medium text-ink">{e.title}</span>
              {(e.time || e.detail) && <span className="block truncate text-caption text-faint">{[e.time, e.detail].filter(Boolean).join(' · ')}</span>}
            </span>
          </button>
        ))}
      </div>
      {onCreate && <button type="button" className="btn w-full justify-center" onClick={() => onCreate(day)}><Plus size={16} aria-hidden="true" />{createLabel}</button>}
    </div>
  )
}
