// 'Run again' and 'Save as preset' (hardening Phase 6): on every finished job card. Run again starts the
// exact same input with the same seed; Save as preset keeps it under a name in the shared presets.json,
// and the panel's preset row (PresetsBar) runs it in one click.
import React, { useState } from 'react'
import { RotateCw, BookmarkPlus, Check } from 'lucide-react'
import { automationApi, presetName, type RunRef } from '../lib/automation'

export function RunAgain({ target, title, seed, className = '', onStarted }: { target: RunRef; title?: string; seed?: number | null; className?: string; onStarted?: (id?: string) => void }) {
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const [naming, setNaming] = useState<string | null>(null)
  if (!automationApi.available()) return null
  const again = async (e: React.MouseEvent) => {
    e.stopPropagation(); setBusy(true); setMsg(null)
    try { const r = await automationApi.rerun(target); setMsg(r.ok ? (r.note || 'Started again.') : (r.locked ? 'Unlock LimeSauce first.' : r.error || 'That did not start.')); if (r.ok) onStarted?.(r.id) } finally { setBusy(false) }
  }
  const save = async () => {
    if (naming == null) return
    setBusy(true)
    try { const r = await automationApi.saveFrom(target, naming.trim() || presetName(title, seed)); setMsg(r.ok ? `Saved "${r.preset?.name}". It is in this page's presets.` : (r.error || 'Could not save.')); if (r.ok) setNaming(null) } finally { setBusy(false) }
  }
  return (
    <span className={`inline-flex items-center gap-2 flex-wrap ${className}`} onClick={(e) => e.stopPropagation()}>
      <button className="btn btn-sm" disabled={busy} onClick={again} title={`Same settings${seed != null ? ` and seed ${seed}` : ''}, one click`} data-testid="run-again"><RotateCw size={14} /> Run again</button>
      {naming == null
        ? <button className="btn btn-sm btn-ghost" disabled={busy} onClick={() => setNaming(presetName(title, seed))} data-testid="save-preset"><BookmarkPlus size={14} /> Save as preset</button>
        : <span className="inline-flex items-center gap-2">
            <input autoFocus aria-label="Preset name" className="input !min-h-7 !px-2 !text-caption w-48" value={naming} onChange={(e) => setNaming(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') save(); if (e.key === 'Escape') setNaming(null) }} />
            <button className="btn btn-sm btn-accent" disabled={busy} onClick={save} aria-label="Save preset"><Check size={14} /> Save</button>
            <button className="btn btn-sm btn-ghost" onClick={() => setNaming(null)}>Cancel</button>
          </span>}
      {msg && <span className="text-caption text-dim" role="status">{msg}</span>}
    </span>
  )
}
