// Stat card, one line high: icon, what it counts, the number and how it changed ("+28% from last week").
import React from 'react'
import { ArrowUpRight, TrendingUp, TrendingDown, Minus } from 'lucide-react'
import { SourceInfo } from './BentoCard'
import { compactNumber, deltaText, type Delta } from './viz'
import { cn } from '../ui/cn'

export function StatCard({ label, icon, value, unit, delta, note, source, onViewAll, className }: {
  label: string
  icon: React.ReactNode
  /** null = no reading; shown as an honest dash, never a made-up zero. */
  value: number | null
  unit?: string
  delta?: Delta | null
  /** Shown when there is no delta, e.g. "4,055 in 7 days". */
  note?: string
  source?: string
  onViewAll?: () => void
  className?: string
}) {
  const d = delta ? deltaText(delta) : null
  const Arrow = d?.direction === 'up' ? TrendingUp : d?.direction === 'down' ? TrendingDown : Minus
  return (
    <section className={cn('bento flex items-center gap-3 py-2 pl-4 pr-3', className)} aria-label={label}>
      <span className="icon-chip" aria-hidden="true">{icon}</span>
      <div className="min-w-0 flex-1">
        <h2 className="truncate text-caption font-medium text-dim">{label}</h2>
        <p className="flex min-w-0 items-baseline gap-2">
          <span className="font-display text-heading font-semibold text-ink">{value == null ? '-' : compactNumber(value)}{unit && value != null ? <span className="text-caption font-medium text-dim"> {unit}</span> : null}</span>
          {d ? <span className={cn('flex min-w-0 items-center gap-1 truncate text-caption font-medium', d.tone === 'good' ? 'text-accent' : d.tone === 'bad' ? 'text-bad' : 'text-faint')}><Arrow size={12} aria-hidden="true" className="shrink-0" />{d.text}</span>
            : note ? <span className="min-w-0 truncate text-caption text-faint" title={note}>{note}</span> : null}
        </p>
      </div>
      <span className="flex shrink-0">
        {source && <SourceInfo text={source} />}
        {onViewAll && <button type="button" className="btn btn-ghost btn-icon btn-sm text-dim" aria-label={`Open: ${label}`} title="Open" onClick={onViewAll}><ArrowUpRight size={14} aria-hidden="true" /></button>}
      </span>
    </section>
  )
}
