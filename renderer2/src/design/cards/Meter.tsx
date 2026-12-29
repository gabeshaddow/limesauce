// One reading as a slim line: name, bar, value. Takes a quarter of the room of a ring.
import React from 'react'

export function Meter({ label, value, text, title, tone = 'normal' }: { label: string; /** 0 to 100, or null when there is no reading. */ value: number | null; text?: string; title?: string; tone?: 'normal' | 'warn' | 'bad' }) {
  const said = text ?? (value == null ? '-' : `${Math.round(value)}%`)
  return (
    <div className="meter" title={title ? `${label}: ${title}` : undefined}>
      <span className="truncate text-dim">{label}</span>
      <span className="meter-track" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value == null ? undefined : Math.round(value)} aria-valuetext={value == null ? 'No reading' : title || said}>
        <span className="meter-fill block" data-tone={tone} style={{ width: `${Math.max(0, Math.min(100, value ?? 0))}%` }} />
      </span>
      <span className="text-right tabular-nums text-ink">{said}</span>
    </div>
  )
}
