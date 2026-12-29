// Control > Settings > Templates: show or hide each Create template, move it up or down,
// and add or remove template folders (a folder holds template.json and an optional preview file).
// Built-in templates can be hidden but never changed or deleted.
import React, { useCallback, useEffect, useState } from 'react'
import { ArrowDown, ArrowUp, FolderPlus } from 'lucide-react'
import { Button, ErrorState, LoadingState } from './ui'
import { Switch } from './fields'
import { cc } from '../lib/api'

type Row = { id: string; name: string; enabled: boolean; imported: boolean }
type Folder = { path: string; ids: string[]; error?: string }
type State = { kind: 'loading' } | { kind: 'missing' } | { kind: 'error'; message: string } | { kind: 'ready'; rows: Row[]; folders: Folder[] }
type PrefArgs = { id?: string; on?: boolean; ids?: string[]; path?: string }

const errOf = (r: unknown) => (r && typeof r === 'object' && 'error' in r ? String((r as { error: unknown }).error) : 'That did not work.')
const okOf = (r: unknown) => !!(r && typeof r === 'object' && (r as { ok?: unknown }).ok)

export function TemplateManager() {
  const [state, setState] = useState<State>({ kind: 'loading' })
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)

  const refresh = useCallback(async () => {
    const api = cc()
    if (typeof api.templates !== 'function' || typeof api.templatePrefs !== 'function') { setState({ kind: 'missing' }); return }
    try {
      const [g, f] = await Promise.all([api.templates('gallery', { all: true }), api.templatePrefs('folders')])
      if (!okOf(g)) { setState({ kind: 'error', message: errOf(g) }); return }
      const list = ((g as { templates?: unknown[] }).templates || []) as Array<Record<string, unknown>>
      const rows = list.map(t => ({ id: String(t.id), name: String(t.name || t.id), enabled: t.enabled !== false, imported: !!t.imported }))
      const folders = okOf(f) ? ((f as { folders?: Folder[] }).folders || []) : []
      setState({ kind: 'ready', rows, folders })
    } catch (e) { setState({ kind: 'error', message: e instanceof Error ? e.message : String(e) }) }
  }, [])
  useEffect(() => { void refresh() }, [refresh])

  const act = async (op: 'enable' | 'order' | 'remove' | 'import', args?: PrefArgs) => {
    const api = cc()
    if (typeof api.templatePrefs !== 'function') return
    setBusy(true); setNote('')
    try {
      const r = await api.templatePrefs(op, args)
      if (!okOf(r)) { if (!(r as { canceled?: boolean } | null)?.canceled) setNote(errOf(r)) }
      else if (op === 'import') {
        const a = r as { added?: string[]; note?: string }
        const n = a.added?.length || 0
        setNote(`Added ${n} template${n === 1 ? '' : 's'}.${a.note ? ' ' + a.note : ''}`)
      }
    } catch (e) { setNote(e instanceof Error ? e.message : String(e)) }
    setBusy(false)
    await refresh()
  }

  if (state.kind === 'loading') return <LoadingState label="Reading templates" />
  if (state.kind === 'missing') return <p className="text-caption text-faint">Restart the app to manage templates here.</p>
  if (state.kind === 'error') return <ErrorState title="Templates could not be read" body={state.message} action={<Button size="small" onClick={() => void refresh()}>Try again</Button>} />

  const rows = state.rows
  const move = (i: number, by: number) => {
    const ids = rows.map(r => r.id)
    const j = i + by
    if (j < 0 || j >= ids.length) return
    ;[ids[i], ids[j]] = [ids[j], ids[i]]
    void act('order', { ids })
  }
  const shown = rows.filter(r => r.enabled).length

  return (
    <div className="space-y-3">
      <p className="text-caption text-faint">{shown} of {rows.length} shown in Create.</p>
      <ul className="divide-y divide-line rounded-lg border border-line" aria-label="Templates">
        {rows.map((r, i) => (
          <li key={r.id} className="flex items-center gap-2 px-3 py-2">
            <div className="flex shrink-0 items-center">
              <button type="button" className="grid h-6 w-6 place-items-center rounded text-faint hover:text-ink disabled:opacity-30" aria-label={`Move ${r.name} up`} title="Move up" disabled={busy || i === 0} onClick={() => move(i, -1)}><ArrowUp size={14} aria-hidden="true" /></button>
              <button type="button" className="grid h-6 w-6 place-items-center rounded text-faint hover:text-ink disabled:opacity-30" aria-label={`Move ${r.name} down`} title="Move down" disabled={busy || i === rows.length - 1} onClick={() => move(i, 1)}><ArrowDown size={14} aria-hidden="true" /></button>
            </div>
            <p className={'min-w-0 flex-1 truncate text-caption ' + (r.enabled ? 'text-ink' : 'text-faint')}>
              {r.name}{r.imported && <span className="ml-2 text-caption text-dim">from a folder</span>}
            </p>
            <Switch on={r.enabled} disabled={busy} label={`Show ${r.name}`} onChange={on => void act('enable', { id: r.id, on })} />
          </li>
        ))}
      </ul>
      <div className="space-y-2">
        {state.folders.map(f => (
          <div key={f.path} className="flex items-center gap-2 text-caption">
            <p className="min-w-0 flex-1 truncate text-dim" title={f.path}>{f.path}</p>
            <span className={f.error ? 'text-bad' : 'text-faint'}>{f.error || `${f.ids.length} template${f.ids.length === 1 ? '' : 's'}`}</span>
            <Button variant="ghost" size="small" disabled={busy} onClick={() => void act('remove', { path: f.path })}>Remove</Button>
          </div>
        ))}
        <Button size="small" disabled={busy} onClick={() => void act('import')}><FolderPlus size={12} aria-hidden="true" /> Add a template folder</Button>
        {note && <p className="text-caption text-dim" role="status">{note}</p>}
      </div>
    </div>
  )
}
