// A panel's saved presets (hardening Phase 6): one row of chips from the shared presets.json. A chip runs
// the preset in one click with its exact settings and seed. Presets are made with 'Save as preset' on a
// finished job card of the same page.
import React, { useCallback, useEffect, useState } from 'react'
import { Play, X, Bookmark } from 'lucide-react'
import { automationApi, type PresetPanel, type SavedPreset } from '../lib/automation'
import { usePoll } from '../lib/visibility'

export function PresetsBar({ panel, label = 'Your presets', className = '' }: { panel: PresetPanel; label?: string; className?: string }) {
  const [list, setList] = useState<SavedPreset[] | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const load = useCallback(() => { automationApi.presets(panel).then(r => setList(r.ok ? r.presets || [] : [])).catch(() => setList([])) }, [panel])
  usePoll(load, 15000, automationApi.available())
  // Nothing saved yet: no empty row. Save as preset sits on every finished job.
  if (!automationApi.available() || list == null || (list.length === 0 && !msg)) return null
  const run = async (p: SavedPreset) => { setBusy(p.id); setMsg(null); try { const r = await automationApi.runPreset(panel, p.id); setMsg(r.ok ? (r.note || `Started "${p.name}".`) : (r.error || 'That did not start.')) } finally { setBusy(null) } }
  const remove = async (p: SavedPreset) => { const r = await automationApi.removePreset(panel, p.id); if (r.ok) { setMsg(`Removed "${p.name}".`); load() } }
  return (
    <div className={`flex items-center gap-2 flex-wrap text-caption ${className}`} aria-label={label} data-testid={`presets-${panel}`}>
      <span className="text-faint inline-flex items-center gap-1"><Bookmark size={12} /> {label}:</span>
      {list.slice(0, 12).map(p => (
        <span key={p.id} className="inline-flex items-center rounded-lg border border-line">
          <button className="px-2 h-6 inline-flex items-center gap-1 hover:text-accent" disabled={busy === p.id} onClick={() => run(p)} title={`Run "${p.name}"${p.seed != null ? ` (seed ${p.seed})` : ''}`}><Play size={12} /> {p.name}</button>
          {!p.builtin && <button className="grid h-6 w-6 place-items-center text-faint hover:text-bad" onClick={() => remove(p)} aria-label={`Remove preset ${p.name}`} title="Remove this preset"><X size={12} /></button>}
        </span>
      ))}
      {msg && <span className="text-dim" role="status">{msg}</span>}
    </div>
  )
}
