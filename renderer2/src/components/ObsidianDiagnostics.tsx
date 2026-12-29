import React, { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, CheckCircle2, Database, FolderOpen, RefreshCw } from 'lucide-react'
import { cc, type ObsidianDiag, type ObsidianSyncState } from '../lib/api'
import { Card, CardHead, StatusDot } from './ui'
import { formatMtime } from '../lib/memory'

type State =
  | { kind: 'loading' }
  | { kind: 'unavailable' }
  | { kind: 'locked' }
  | { kind: 'ready'; diag: ObsidianDiag; at: number }
  | { kind: 'error'; message: string }

function syncLabel(s?: ObsidianSyncState): string {
  if (!s) return 'Not reported'
  if (!s.present) return s.error === 'not found' ? 'Never ran (no state file)' : 'Unreadable: ' + (s.error || 'unknown error')
  return `${formatMtime(s.mtime ?? undefined)} (${s.entries} entr${s.entries === 1 ? 'y' : 'ies'})`
}

function Row({ label, value, tone }: { label: string; value: React.ReactNode; tone?: 'ok' | 'warn' | 'bad' | 'idle' }) {
  return (
    <div className="flex flex-wrap items-start gap-x-3 gap-y-1 py-2 border-t border-line first:border-t-0">
      <div className="w-[150px] shrink-0 text-micro uppercase tracking-wide text-faint">{label}</div>
      <div className="flex-1 min-w-[200px] text-caption text-dim break-words flex items-start gap-2">
        {tone && <StatusDot state={tone} className="mt-1 shrink-0" />}
        <span className="min-w-0">{value}</span>
      </div>
    </div>
  )
}

/** Obsidian diagnostics: connectivity, vault location, counts, syncs, index state, errors. */
export default function ObsidianDiagnostics({ compact }: { compact?: boolean }) {
  const [state, setState] = useState<State>({ kind: 'loading' })
  const [open, setOpen] = useState(!compact)

  const load = useCallback(async () => {
    const api = cc()
    if (!api.obsidianDiag) { setState({ kind: 'unavailable' }); return }
    setState({ kind: 'loading' })
    try {
      const d = await api.obsidianDiag()
      if (d && (d as any).locked) { setState({ kind: 'locked' }); return }
      if (!d || typeof d !== 'object') throw new Error('diagnostics returned no data')
      // An error answer is not a report: show its message instead of drawing a report with holes in it.
      if ((d as any).ok === false || typeof (d as any).vaultPath !== 'string') throw new Error((d as any).error || 'The vault check did not answer.')
      setState({ kind: 'ready', diag: d, at: Date.now() })
    } catch (e: any) {
      setState({ kind: 'error', message: e?.message || String(e) })
    }
  }, [])

  useEffect(() => { load() }, [load])

  const retry = (
    <button className="btn btn-sm" onClick={load} disabled={state.kind === 'loading'}>
      <RefreshCw size={14} className={state.kind === 'loading' ? 'animate-spin' : ''} /> {state.kind === 'loading' ? 'checking' : 'Retry'}
    </button>
  )

  let headline: { tone: 'ok' | 'warn' | 'bad' | 'idle'; text: string } = { tone: 'idle', text: 'checking the vault' }
  if (state.kind === 'unavailable') headline = { tone: 'bad', text: 'Diagnostics bridge not wired (cc.obsidianDiag missing). Restart LimeSauce to load the new preload.' }
  else if (state.kind === 'locked') headline = { tone: 'warn', text: 'Locked. Unlock LimeSauce to read the vault.' }
  else if (state.kind === 'error') headline = { tone: 'bad', text: 'Diagnostics failed: ' + state.message }
  else if (state.kind === 'ready') {
    const d = state.diag
    if (!d.exists) headline = { tone: 'bad', text: 'Vault missing' }
    else if (!d.ok) headline = { tone: 'bad', text: 'Vault found but indexing failed' }
    else headline = { tone: 'ok', text: `Connected: ${d.noteCount} notes in vault "${d.vaultName}"` }
  }

  return (
    <Card>
      <CardHead
        icon={<Database size={14} />}
        title="Obsidian diagnostics"
        sub={state.kind === 'ready' ? 'checked ' + formatMtime(state.at) : undefined}
        right={
          <div className="flex items-center gap-2">
            {compact && (
              <button className="btn btn-sm" onClick={() => setOpen(o => !o)}>{open ? 'Hide' : 'Details'}</button>
            )}
            {retry}
          </div>
        }
      />
      <div className="px-4 pb-4">
        <div className={`flex items-center gap-2 text-body ${headline.tone === 'ok' ? 'text-ok' : headline.tone === 'bad' ? 'text-bad' : headline.tone === 'warn' ? 'text-warn' : 'text-dim'}`}>
          {headline.tone === 'ok' ? <CheckCircle2 size={14} className="shrink-0" /> : <AlertTriangle size={14} className="shrink-0" />}
          <span>{headline.text}</span>
        </div>

        {state.kind === 'ready' && !state.diag.exists && (
          <div className="mt-3 rounded-xl border p-3 border-bad/40 text-body text-dim">
            <div className="text-bad font-semibold mb-1">What to do</div>
            <div>{state.diag.error || `The folder ${state.diag.vaultPath} does not exist.`}</div>
            <div className="mt-2">Paths tried, in order:</div>
            <ul className="list-disc ml-6 mt-1 font-mono text-caption">{(state.diag.triedPaths || []).map(p => <li key={p}>{p}</li>)}</ul>
            <div className="mt-2">Fix: move the vault back to one of these paths, or set the <span className="font-mono">OBSIDIAN_VAULT_PATH</span> environment variable to the vault folder, then restart LimeSauce and press Retry.</div>
          </div>
        )}

        {state.kind === 'ready' && open && (
          <div className="mt-2">
            <Row label="Vault" value={<span className="font-mono text-caption">{state.diag.vaultPath}</span>} tone={state.diag.exists ? 'ok' : 'bad'} />
            <Row label="Vault name" value={state.diag.vaultName} />
            <Row label="Notes" value={state.diag.exists ? `${state.diag.noteCount} markdown notes` : 'unknown (vault missing)'} />
            {state.diag.exists && Object.keys(state.diag.folderCounts || {}).length > 0 && (
              <Row label="Folders" value={
                <div className="flex flex-wrap gap-1">
                  {Object.entries(state.diag.folderCounts).sort((a, b) => a[0].localeCompare(b[0])).map(([f, n]) => (
                    <span key={f} className="chip !normal-case"><FolderOpen size={12} className="inline mr-1" />{f} <span className="text-faint">{n}</span></span>
                  ))}
                </div>
              } />
            )}
            <Row label="Index" value={
              state.diag.indexedAt
                ? `built ${formatMtime(state.diag.indexedAt)} in ${state.diag.lastIndexBuildMs ?? '?'} ms, age ${Math.round((state.diag.indexAgeMs ?? 0) / 1000)} s (rebuilds on vault change or every 60 s)`
                : 'not built yet'
            } tone={state.diag.indexedAt ? 'ok' : 'idle'} />
            <Row label="Graph build" value={state.diag.lastGraphBuildMs === null ? 'not built this session' : `${state.diag.lastGraphBuildMs} ms`} />
            <Row label="Claude memory sync" value={syncLabel(state.diag.lastClaudeSync)} tone={state.diag.lastClaudeSync?.present ? 'ok' : 'warn'} />
            <Row label="Export ingest" value={syncLabel(state.diag.lastExportIngest)} tone={state.diag.lastExportIngest?.present ? 'ok' : 'warn'} />
            <Row label="Last error" value={state.diag.lastError ? `${formatMtime(state.diag.lastError.at)}: ${state.diag.lastError.message}` : 'none'} tone={state.diag.lastError ? 'warn' : 'ok'} />
            {state.diag.error && state.diag.exists && <Row label="Problem" value={state.diag.error} tone="bad" />}
          </div>
        )}
      </div>
    </Card>
  )
}
