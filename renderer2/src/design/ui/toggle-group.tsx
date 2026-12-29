import * as React from 'react'
import { ToggleGroup as G } from 'radix-ui'
import { cn } from './cn'

// Single-choice segmented control (grid/list, Dark/Light, period).
export function Segmented<V extends string>({ value, onValueChange, items, label, className }: {
  value: V; onValueChange: (v: V) => void; label: string; className?: string
  items: { value: V; label: React.ReactNode; title?: string }[]
}) {
  return (
    <G.Root type="single" value={value} aria-label={label} onValueChange={v => { if (v) onValueChange(v as V) }}
      className={cn('inline-flex items-center gap-1 rounded-full bg-surface p-0.5 ring-1 ring-inset ring-line', className)}>
      {items.map(it => (
        <G.Item key={it.value} value={it.value} title={it.title} aria-label={it.title}
          className="ui-seg inline-flex min-h-7 items-center gap-2 rounded-full px-3 text-caption font-medium text-dim transition-colors hover:text-ink data-[state=on]:bg-elevated data-[state=on]:text-ink">
          {it.label}
        </G.Item>
      ))}
    </G.Root>
  )
}
