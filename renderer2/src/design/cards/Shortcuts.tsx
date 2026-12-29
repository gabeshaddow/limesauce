// Shortcuts: one row of small tiles that open the top tools.
import React from 'react'

export interface Shortcut { id: string; label: string; icon: React.ReactNode; onOpen: () => void; hint?: string }

export function Shortcuts({ items, columns = items.length }: { items: Shortcut[]; columns?: number }) {
  return (
    <div className="grid h-full gap-1" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
      {items.map(s => (
        <button key={s.id} type="button" className="shortcut-tile" onClick={s.onOpen} title={s.hint} data-shortcut={s.id}>
          <span className="icon-chip" aria-hidden="true">{s.icon}</span>
          <span className="truncate text-caption font-medium text-ink">{s.label}</span>
        </button>
      ))}
    </div>
  )
}
