// Radial gauge: thin ring, lime gradient stroke (status color when warning/bad), big centered number.
import React, { useId } from 'react'
import { gaugeDash } from './viz'

export function RadialGauge({ value, label, display, size = 112, tone = 'normal', sub, showLabel = true }: {
  /** 0..100, or null when there is no reading. */
  value: number | null
  label: string
  /** Text in the middle; defaults to "NN%". */
  display?: string
  size?: number
  tone?: 'normal' | 'warn' | 'bad'
  sub?: string
  /** false when the label is already written next to the gauge (it stays in the accessible name). */
  showLabel?: boolean
}) {
  const id = useId()
  const r = size / 2 - 7
  const { circumference, dash } = gaugeDash(value ?? 0, r)
  const stroke = tone === 'warn' ? 'var(--color-warn)' : tone === 'bad' ? 'var(--color-bad)' : `url(#${CSS.escape(id)})`
  const text = value == null ? '-' : display ?? `${Math.round(value)}%`
  return (
    <div className="flex flex-col items-center gap-2" role="img" aria-label={`${label}: ${value == null ? 'no reading' : text}${sub ? ', ' + sub : ''}`}>
      <div className="relative" style={{ width: size, height: size }}>
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true" className="-rotate-90">
          <defs>
            <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="var(--gauge-from)" />
              <stop offset="100%" stopColor="var(--viz-bar)" />
            </linearGradient>
          </defs>
          <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--viz-track)" strokeWidth="6" />
          {value != null && value > 0 && <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={stroke} strokeWidth="6" strokeLinecap="round"
            strokeDasharray={`${dash} ${circumference}`} className="gauge-arc" />}
        </svg>
        <span className={`absolute inset-0 grid place-items-center font-semibold text-ink ${size < 64 ? 'text-caption' : 'text-section'}`}>{text}</span>
      </div>
      {showLabel && <span className="text-caption font-medium text-dim">{label}</span>}
      {showLabel && sub && <span className="-mt-1 text-caption text-faint">{sub}</span>}
    </div>
  )
}
