// Shared form primitives (redesign slice 12). One switch, one segmented choice and one colour field
// for every settings surface: Clips caption/hook settings, the live caption style panel and the
// Control > Settings sheet. Token classes only (border-line, bg-elevated, accent); motion respects
// both the OS setting and the app's reduced-motion choice through the global data-motion rule.
import React from 'react'
import { HEX_COLOR, colorInputValue, normalizeHex } from '../lib/fields.ts'

/** On/off control. role=switch + aria-checked; the label is the accessible name. */
export function Switch({ on, onChange, label, disabled }: { on: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)}
      className={`relative w-9 h-5 rounded-full border before:absolute before:-inset-1 before:content-[''] transition-colors motion-reduce:transition-none disabled:opacity-50 ${on ? 'bg-accent/70 border-accent/70' : 'bg-elevated border-line-strong'}`}>
      <span className={`absolute top-0.5 w-3.5 h-3.5 rounded-full bg-white shadow transition-[left] motion-reduce:transition-none ${on ? 'left-[18px]' : 'left-0.5'}`} />
    </button>
  )
}

/** One-of-several choice (radiogroup). A value, not navigation: never use it to switch pages. */
export function Seg<T extends string>({ value, options, onChange, label, disabled }: { value: T; options: { id: T; label: string; hint?: string }[]; onChange: (v: T) => void; label: string; disabled?: boolean }) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex flex-wrap rounded-lg bg-elevated p-0.5 ring-1 ring-inset ring-line">
      {options.map(o => (
        <button type="button" key={o.id} role="radio" aria-checked={value === o.id} title={o.hint} disabled={disabled} onClick={() => onChange(o.id)}
          className={`min-h-7 px-3 rounded text-caption font-medium transition-colors motion-reduce:transition-none disabled:opacity-50 ${value === o.id ? 'bg-accent/20 text-ink' : 'text-dim hover:text-ink'}`}>
          {o.label}
        </button>
      ))}
    </div>
  )
}

/**
 * Colour picker shared by the caption forms. Writes upper-case #RRGGBB (what the caption engines store).
 * `fallback` is shown when the stored value is not a valid hex colour (the live caption panel shows white);
 * without it the stored value is passed through unchanged, exactly as the Clips form always did.
 * `showValue` renders the hex readout chip used by the Clips form.
 */
export function ColorField({ value, onChange, label, fallback, showValue, caption }: {
  value: string; onChange: (v: string) => void; label: string; fallback?: string; showValue?: boolean; caption?: React.ReactNode
}) {
  const shown = colorInputValue(value, fallback)
  const input = <input type="color" value={shown} onChange={e => onChange(normalizeHex(e.target.value))} aria-label={label}
    className={showValue ? 'w-6 h-6 bg-transparent border-0 p-0 cursor-pointer' : 'w-7 h-6 rounded border border-line bg-transparent'} />
  if (showValue) {
    return (
      <label className="inline-flex items-center gap-2 rounded-lg border border-line bg-elevated pl-1 pr-2 py-0.5 cursor-pointer">
        {input}
        <span className="text-caption text-dim tabular-nums">{value}</span>
      </label>
    )
  }
  return <label className="inline-flex items-center gap-2 text-caption text-dim">{caption}{input}</label>
}

export { HEX_COLOR }
