// One person picker (a kit inside) for Creative Studio, Post, scripts, shots, the Thumbnail maker and the recipe launcher.
// Picking one hands the whole kit to the page, which applies only the values the kit really has.
import { useCallback, useEffect, useState } from 'react'
import { kitsApi, kitApplies, KITS_CHANGED_EVENT, type Kit, type KitSummary } from '../lib/kits'

export function KitPicker({ value, onPick, page, label = 'Who is it for?', className = '' }: {
  value?: string | null
  onPick: (kit: Kit | null, summary: KitSummary | null) => void
  page?: 'clips' | 'studio' | 'post' | 'thumbnail'
  label?: string
  className?: string
}) {
  const [kits, setKits] = useState<KitSummary[] | null>(null)
  const [sel, setSel] = useState<string>(value || '')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const load = useCallback(() => { kitsApi.list().then(r => setKits(r.ok ? r.kits || [] : [])).catch(() => setKits([])) }, [])
  useEffect(() => { load(); window.addEventListener(KITS_CHANGED_EVENT, load); return () => window.removeEventListener(KITS_CHANGED_EVENT, load) }, [load])
  useEffect(() => { if (value !== undefined) setSel(value || '') }, [value])
  const pick = async (id: string) => {
    const had = sel
    setSel(id); setErr('')
    if (!id) { onPick(null, null); return }
    setBusy(true)
    try { const r = await kitsApi.get(id)
      // The page keeps the person it had, and so does this box.
      if (r.ok && r.kit) onPick(r.kit, (kits || []).find(k => k.id === id) || null); else { setSel(had); setErr(r.error || 'Could not load this person.') } } finally { setBusy(false) }
  }
  // Nothing to pick, nothing to show. People are saved in Library, People; a link here would throw away the open form.
  if (!kitsApi.available() || !kits || !kits.length) return null
  const chosen = (kits || []).find(k => k.id === sel)
  return (
    <div className={`flex items-center gap-2 text-caption ${className}`} data-kit-picker={page || 'any'}>
      <label className="field-label !mb-0" htmlFor={`kit-${page || 'any'}`}>{label}</label>
      <select id={`kit-${page || 'any'}`} value={sel} disabled={busy} onFocus={load} onChange={e => pick(e.currentTarget.value)}
          className="input !min-h-7 !px-2 !text-caption max-w-[220px]" aria-label={label}>
          <option value="">{sel ? 'Nobody' : 'Pick a person'}</option>
          {kits.map(k => <option key={k.id} value={k.id}>{k.name}</option>)}
      </select>
      {err && <span className="text-bad" role="alert">{err}</span>}
      {chosen && page && page !== 'thumbnail' && <span className="text-faint truncate" data-kit-applies>{kitApplies(chosen, page)}</span>}
    </div>
  )
}
