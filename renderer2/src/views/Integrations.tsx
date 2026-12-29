// Integrations & System Health (Phase 4).
// One compact list, one source of truth (cc:integrations:status). Every row:
// status dot + name, capabilities, last verified, config completeness, an
// expandable details area (evidence, missing config NAMES, error text, exact
// user action) and a Repair / Reconnect button when the main process offers a
// safe local repair. No alert(): errors stay inline.
import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { useVisibleEffect } from '../lib/visibility'
import { RefreshCw, ChevronDown, ChevronRight, ExternalLink, FolderOpen, Play, Info, AlertTriangle } from 'lucide-react'
import { Card, StatusDot, EmptyNote, SectionHeader, Pill, PillTone } from '../components/ui'
import { cc, timeAgo, type IntegrationRecord, type IntegrationStatus, type IntegrationsRepairResult } from '../lib/api'

type State =
  | { kind: 'loading' }
  | { kind: 'unavailable' }
  | { kind: 'locked' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; records: IntegrationRecord[]; at: string }

export const STATUS_LABEL: Record<IntegrationStatus, string> = {
  connected: 'Connected',
  disconnected: 'Not connected',
  needs_auth: 'Not signed in',
  error: 'Problem',
  unknown: 'Unknown',
}
export function statusDot(s: IntegrationStatus): 'ok' | 'warn' | 'bad' | 'idle' {
  if (s === 'connected') return 'ok'
  if (s === 'needs_auth') return 'warn'
  if (s === 'error') return 'bad'
  return 'idle'
}
const statusText: Record<IntegrationStatus, string> = {
  connected: 'text-ok', disconnected: 'text-faint', needs_auth: 'text-warn', error: 'text-bad', unknown: 'text-faint',
}

function repairIcon(kind: string) {
  if (kind === 'open-url') return <ExternalLink size={12} />
  if (kind === 'open-path') return <FolderOpen size={12} />
  if (kind === 'run-ipc') return <Play size={12} />
  return <Info size={12} />
}

function Row({ r, open, onToggle, onRepair, busy, result }: {
  r: IntegrationRecord
  open: boolean
  onToggle: () => void
  onRepair: () => void
  busy: boolean
  result?: IntegrationsRepairResult | null
}) {
  const dot = statusDot(r.status)
  const needsUser = r.repair?.kind === 'user-action'
  return (
    <div className="border-t border-line first:border-t-0">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2 hover:bg-elevated/40 transition-colors">
        <StatusDot state={dot} />
        <button className="text-left w-52 shrink-0 min-w-0 flex items-center gap-2" onClick={onToggle} aria-expanded={open} aria-label={`${r.name}: ${r.statusText || STATUS_LABEL[r.status]}`}>
          {open ? <ChevronDown size={12} className="text-faint shrink-0" /> : <ChevronRight size={12} className="text-faint shrink-0" />}
          <span className="min-w-0">
            <span className="block text-body font-medium text-ink truncate">{r.name}</span>
            <span className={`block text-caption ${statusText[r.status]}`}>{r.statusText || STATUS_LABEL[r.status]}</span>
          </span>
        </button>
        <div className="min-w-[180px] flex-1 flex flex-wrap gap-1">
          {r.capabilities.length === 0 && null}
          {r.capabilities.map(c => <span key={c} className="chip">{c}</span>)}
        </div>
        <div className="text-caption text-faint tabular-nums" title={r.lastVerified || ''}>{r.lastVerified ? timeAgo(r.lastVerified) : 'never'}</div>
        <div className={`text-caption ${r.configComplete ? 'text-ok' : 'text-warn'}`}>
          {r.configComplete ? 'ready to use' : `${r.missing.length || 'some'} missing`}
        </div>
        <div className="ml-auto flex items-center justify-end gap-2">
          {r.repair && !needsUser && (
            <button className="btn btn-sm" disabled={busy} onClick={onRepair} aria-label={`${r.repair.label} for ${r.name}`}>
              {busy ? <RefreshCw size={12} className="spin" /> : repairIcon(r.repair.kind)} {r.repair.label}
            </button>
          )}
          {needsUser && (
            <button className="btn btn-sm" onClick={onToggle} aria-label={`Show what to do for ${r.name}`}>
              <Info size={12} /> What to do
            </button>
          )}
        </div>
      </div>
      {open && (
        <div className="px-4 pb-3 pl-[44px] text-caption text-dim space-y-2">
          {r.evidence && <div><span className="text-faint uppercase tracking-wide text-micro mr-2">Evidence</span>{r.evidence}</div>}
          {r.missing.length > 0 && (
            <div><span className="text-faint uppercase tracking-wide text-micro mr-2">Missing</span>{r.missing.join(', ')} <span className="text-faint">(names only; values are never shown)</span></div>
          )}
          {r.error && (
            <div className="flex items-start gap-2 text-bad"><AlertTriangle size={12} className="mt-0.5 shrink-0" /><span className="break-words">{r.error}</span></div>
          )}
          {needsUser && r.repair && (
            <div className="rounded-lg border border-warn/40 bg-warn/10 px-3 py-2 text-ink">
              <div className="text-caption font-semibold text-warn mb-1">Your action: {r.repair.label}</div>
              <div className="break-words whitespace-pre-wrap">{r.repair.target}</div>
            </div>
          )}
          {result && (
            <div className={`rounded-lg border px-3 py-2 ${result.ok ? 'border-ok/40 bg-ok/10' : 'border-bad/40 bg-bad/10'}`} role="status">
              {result.ok
                ? (result.performed ? `Done: ${result.action?.label || 'repair'} ran, rechecked.` : 'Nothing to run automatically. Follow the action above.')
                : `Repair failed: ${result.error || 'unknown error'}`}
            </div>
          )}
          {r.lastVerified && <div className="text-faint text-caption">Verified {new Date(r.lastVerified).toLocaleString()}{r.durationMs != null ? ` in ${r.durationMs} ms` : ''}</div>}
        </div>
      )}
    </div>
  )
}

/** Phone update settings moved to Control > Settings (slice 12); `onOpenSettings` links there. */
export default function Integrations({ onOpenSettings }: { onOpenSettings?: () => void } = {}) {
  const [state, setState] = useState<State>({ kind: 'loading' })
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const [busy, setBusy] = useState<Record<string, boolean>>({})
  const [results, setResults] = useState<Record<string, IntegrationsRepairResult | null>>({})
  const [refreshing, setRefreshing] = useState(false)

  const load = useCallback(async (force = false) => {
    const api = cc()
    if (!api.integrationsStatus) { setState({ kind: 'unavailable' }); return }
    setRefreshing(true)
    try {
      const r = await api.integrationsStatus({ force })
      if (r && (r as { locked?: boolean }).locked) setState({ kind: 'locked' })
      else if (!r || !r.ok) setState({ kind: 'error', message: (r && r.error) || 'Status check failed' })
      else setState({ kind: 'ready', records: r.records || [], at: r.at || new Date().toISOString() })
    } catch (e: unknown) {
      setState({ kind: 'error', message: e instanceof Error ? e.message : String(e) })
    } finally { setRefreshing(false) }
  }, [])

  useVisibleEffect(() => {
    load()
    const t = setInterval(() => load(), 20000)
    return () => clearInterval(t)
  }, [load])

  const repair = useCallback(async (id: string) => {
    const api = cc()
    if (!api.integrationsRepair) return
    setBusy(b => ({ ...b, [id]: true }))
    setOpen(o => ({ ...o, [id]: true }))
    try {
      const r = await api.integrationsRepair(id)
      setResults(x => ({ ...x, [id]: r }))
      if (r && r.record) {
        const rec = r.record
        setState(s => s.kind === 'ready' ? { ...s, records: s.records.map(x => x.id === rec.id ? rec : x) } : s)
      }
    } catch (e: unknown) {
      setResults(x => ({ ...x, [id]: { ok: false, error: e instanceof Error ? e.message : String(e) } }))
    } finally { setBusy(b => ({ ...b, [id]: false })) }
  }, [])

  const summary = useMemo(() => {
    if (state.kind !== 'ready') return null
    const n: Record<IntegrationStatus, number> = { connected: 0, disconnected: 0, needs_auth: 0, error: 0, unknown: 0 }
    for (const r of state.records) n[r.status]++
    return n
  }, [state])

  return (
    <section className="space-y-4" aria-label="Services and keys">
      <SectionHeader
        title="Services and keys"
        sub={state.kind === 'ready' ? `${state.records.length} services, checked ${timeAgo(state.at)}. Checking is free.` : 'Every service LimeSauce talks to.'}
        actions={
          <button className="btn btn-sm" onClick={() => load(true)} disabled={refreshing} aria-label="Re-check all integrations now">
            <RefreshCw size={12} className={refreshing ? 'spin' : ''} /> Re-check
          </button>
        }
      />
      {summary && <div className="flex flex-wrap gap-2">{(Object.keys(summary) as IntegrationStatus[]).filter(k => summary[k] > 0).map(k => (
        <Pill key={k} tone={statusDot(k) === 'idle' ? 'neutral' : statusDot(k) as PillTone}>{STATUS_LABEL[k]} {summary[k]}</Pill>
      ))}</div>}
      {onOpenSettings && (
        <p className="text-caption text-dim">Phone updates, model previews and appearance are in <button className="btn btn-sm btn-ghost" onClick={onOpenSettings} data-open-settings>Settings</button></p>
      )}
      <Card>
        {state.kind === 'loading' && <EmptyNote text="Checking every service (each check times out after 2 seconds)..." />}
        {state.kind === 'unavailable' && <EmptyNote text="Integrations status is not available in this build. Restart LimeSauce to load the new bridge." />}
        {state.kind === 'locked' && <EmptyNote text="Unlock LimeSauce to see integration status (it includes vault diagnostics)." />}
        {state.kind === 'error' && (
          <div className="m-4 rounded-lg border border-bad/40 bg-bad/10 px-3 py-2 text-caption text-bad flex items-start gap-2" role="alert">
            <AlertTriangle size={12} className="mt-0.5 shrink-0" /><span>{state.message}</span>
            <button className="btn btn-sm ml-auto" onClick={() => load(true)}>Retry</button>
          </div>
        )}
        {state.kind === 'ready' && state.records.length === 0 && <EmptyNote text="No services reported." />}
        {state.kind === 'ready' && state.records.length > 0 && (
          <div className="overflow-hidden rounded-2xl">
            {state.records.map(r => (
              <Row
                key={r.id}
                r={r}
                open={!!open[r.id]}
                onToggle={() => setOpen(o => ({ ...o, [r.id]: !o[r.id] }))}
                onRepair={() => repair(r.id)}
                busy={!!busy[r.id]}
                result={results[r.id]}
              />
            ))}
          </div>
        )}
      </Card>
    </section>
  )
}
