// Automations (Phase 6). Every Hermes cron job from jobs.json with its run
// history from cron/output/<job>/. All data comes from cc:automations:*;
// nothing here is invented. "Run now" calls `hermes cron run <id>` through the
// main process when hermes.exe exists; otherwise the row shows the manual
// command with the job id.
import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { useVisibleEffect } from '../lib/visibility'
import { AlertTriangle, Check, ChevronDown, ChevronRight, Clock3, ExternalLink, FileText, FolderOpen, Play, RefreshCw, X } from 'lucide-react'
import { Card, CardHead, EmptyNote, StatusDot, SectionHeader } from '../components/ui'
import { MarkdownLite } from '../components/MarkdownLite'
import { jobsApi } from '../lib/jobs'
import { cc, timeAgo, type AutomationJob, type AutomationRun, type AutomationRunDoc, type AutomationsListResult, type AutomationTriggerResult, type DailyItem } from '../lib/api'

type Filter = 'all' | 'failed' | 'disabled'
type State =
  | { kind: 'loading' }
  | { kind: 'unavailable' }
  | { kind: 'locked' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; data: AutomationsListResult }

export function relativeFuture(iso: string | null): string {
  if (!iso) return 'not scheduled'
  const t = Date.parse(iso)
  if (isNaN(t)) return iso
  const s = Math.round((t - Date.now()) / 1000)
  if (s <= 0) return 'due now'
  if (s < 3600) return `in ${Math.max(1, Math.round(s / 60))}m`
  if (s < 86400) return `in ${Math.round(s / 3600)}h`
  return `in ${Math.round(s / 86400)}d`
}

export function deliverLabel(d: string | null): string {
  if (!d) return 'no delivery'
  if (d === 'local') return 'local only'
  const m = /^(\w+):(.+)$/.exec(d)
  if (m) return `${m[1]} #${m[2]!.slice(-6)}`
  return d
}

export function applyFilter(jobs: AutomationJob[], f: Filter): AutomationJob[] {
  if (f === 'failed') return jobs.filter(j => j.lastStatus === 'failed')
  if (f === 'disabled') return jobs.filter(j => !j.enabled)
  return jobs
}

function dotFor(j: AutomationJob): 'ok' | 'warn' | 'bad' | 'idle' {
  if (!j.enabled) return 'idle'
  if (j.lastStatus === 'failed') return 'bad'
  if (j.lastStatus === 'never' || j.lastStatus === 'undelivered') return 'warn'
  return 'ok'
}

/** Hermes marks a paused job with state 'paused' (and enabled false after `hermes cron pause`). */
const isPaused = (j: AutomationJob) => j.state === 'paused' || !j.enabled

function JobRow({ j, open, onToggle, support, onOpenRun, onRunNow, onPause, trigger, busy }: {
  j: AutomationJob
  open: boolean
  onToggle: () => void
  support: AutomationsListResult['runSupport']
  onOpenRun: (jobId: string, file: string) => void
  onRunNow: () => void
  onPause?: (action: 'pause' | 'resume') => void
  trigger: AutomationTriggerResult | null
  busy: boolean
}) {
  const [runs, setRuns] = useState<AutomationRun[] | null>(null)
  const [runsError, setRunsError] = useState<string | null>(null)
  useEffect(() => {
    if (!open || runs) return
    const api = cc()
    if (!api.automationsRuns) return
    api.automationsRuns(j.id).then(r => { if (r.ok) setRuns(r.runs); else setRunsError(r.error || 'could not list runs') }).catch(e => setRunsError(String(e?.message || e)))
  }, [open, runs, j.id])
  const statusWord = j.lastStatus === 'ok' ? 'ok' : j.lastStatus === 'failed' ? 'failed' : j.lastStatus === 'undelivered' ? 'ran, message not delivered' : 'never ran'
  const statusCls = j.lastStatus === 'ok' ? 'text-ok' : j.lastStatus === 'failed' ? 'text-bad' : 'text-warn'
  return (
    <div className="border-t border-line first:border-t-0">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2 @5xl:grid @5xl:grid-cols-[14px_minmax(170px,1.3fr)_minmax(120px,1fr)_100px_90px_minmax(90px,0.8fr)_70px_190px] hover:bg-elevated/40 transition-colors">
        <StatusDot state={dotFor(j)} />
        <button className="text-left flex-1 min-w-[240px] flex items-center gap-2 @5xl:min-w-0" onClick={onToggle} aria-expanded={open} aria-label={`${j.name}: ${statusWord}`}>
          {open ? <ChevronDown size={12} className="text-faint shrink-0" /> : <ChevronRight size={12} className="text-faint shrink-0" />}
          <span className="min-w-0">
            <span className="block text-body font-medium text-ink truncate">{j.name}{!j.enabled && <span className="ml-2 chip text-caption">disabled</span>}</span>
            <span className={`block text-caption ${statusCls}`}>{statusWord}{j.failureStreak > 1 ? ` (${j.failureStreak} in a row)` : ''}</span>
          </span>
        </button>
        <div className="text-caption text-dim truncate" title={j.scheduleExpr}>{j.schedule}</div>
        <div className="text-caption text-faint tabular-nums" title={j.lastRunAt || ''}><span className="@5xl:hidden">Last run </span>{j.lastRunAt ? timeAgo(j.lastRunAt) : 'never'}</div>
        <div className="text-caption text-faint tabular-nums" title={j.nextRunAt || ''}><span className="@5xl:hidden">Next run </span>{j.enabled ? relativeFuture(j.nextRunAt) : 'paused'}</div>
        <div className="text-caption text-faint truncate" title={j.deliver || ''}><span className="@5xl:hidden">Delivers to </span>{deliverLabel(j.deliver)}</div>
        <div className="text-caption"><span className={`chip ${j.type === 'script' ? '' : 'text-accent'}`}>{j.type === 'script' ? 'script' : 'agent'}</span></div>
        <div className="ml-auto flex items-center justify-end gap-2">
          {onPause && support.supported && (
            <button className="btn btn-sm btn-ghost" disabled={busy} onClick={() => onPause(isPaused(j) ? 'resume' : 'pause')} aria-label={`${isPaused(j) ? 'Resume' : 'Pause'} ${j.name}`}>
              {isPaused(j) ? 'Resume' : 'Pause'}
            </button>
          )}
          {support.supported ? (
            <button className="btn btn-sm" disabled={busy} onClick={onRunNow} aria-label={`Run ${j.name} now`} title={support.mechanism}>
              {busy ? <RefreshCw size={12} className="spin" /> : <Play size={12} />} Run now
            </button>
          ) : (
            <button className="btn btn-sm" onClick={onToggle} title={support.reason || ''}>Run from Hermes chat</button>
          )}
        </div>
      </div>
      {open && (
        <div className="px-4 pb-3 pl-[44px] text-caption text-dim space-y-2">
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            <span><span className="text-faint uppercase tracking-wide text-micro mr-2">Job id</span><code className="text-ink">{j.id}</code></span>
            <span><span className="text-faint uppercase tracking-wide text-micro mr-2">State</span>{j.state}</span>
            {j.script && <span><span className="text-faint uppercase tracking-wide text-micro mr-2">Script</span>{j.script}</span>}
            {j.completed != null && <span><span className="text-faint uppercase tracking-wide text-micro mr-2">Completed</span>{j.completed}</span>}
            {j.failureDeliver && <span><span className="text-faint uppercase tracking-wide text-micro mr-2">Failures to</span>{deliverLabel(j.failureDeliver)}</span>}
          </div>
          {j.promptPreview && <div className="text-faint italic truncate" title={j.promptPreview}>{j.promptPreview}</div>}
          {j.deliveryError && <div className="text-warn">The job ran. Its message did not arrive: {j.deliveryError}.</div>}
          {j.lastError && (
            <details className="rounded-lg border border-bad/40 bg-bad/10 px-3 py-2 text-bad">
              <summary className="cursor-pointer flex items-center gap-2"><AlertTriangle size={12} /> Last error (click to expand)</summary>
              <div className="mt-2 whitespace-pre-wrap break-words text-caption">{j.lastError}</div>
            </details>
          )}
          {!support.supported && (
            <div className="rounded-lg border border-warn/40 bg-warn/10 px-3 py-2 text-ink">
              <div className="text-caption font-semibold text-warn mb-1">No local trigger ({support.reason || 'unknown'})</div>
              <div>Ask Hermes in chat, or run: <code>hermes cron run {j.id}</code></div>
            </div>
          )}
          {trigger && (
            <div className={`rounded-lg border px-3 py-2 ${trigger.ok ? 'border-ok/40 bg-ok/10 text-ok' : 'border-bad/40 bg-bad/10 text-bad'}`} role="status">
              {trigger.ok ? `Queued: ${trigger.output || 'the Hermes scheduler will run it on its next tick.'}` : `Could not trigger: ${trigger.error || 'unknown error'}${trigger.manual ? ` (${trigger.manual})` : ''}`}
            </div>
          )}
          <div>
            <div className="text-faint uppercase tracking-wide text-micro mb-1">Runs ({j.runCount})</div>
            {runsError && <div className="text-bad">{runsError}</div>}
            {!runs && !runsError && <div className="text-faint">loading runs...</div>}
            {runs && runs.length === 0 && <div className="text-faint">No run output recorded for this job yet.</div>}
            {runs && runs.length > 0 && (
              <ul className="space-y-0.5">
                {runs.slice(0, 20).map(r => (
                  <li key={r.file}>
                    <button className="flex flex-wrap items-center gap-x-2 gap-y-1 w-full text-left px-2 py-1 rounded-lg hover:bg-elevated/60" onClick={() => onOpenRun(j.id, r.file)}>
                      <StatusDot state={r.status === 'failed' ? 'bad' : r.status === 'ok' ? 'ok' : 'idle'} />
                      <span className="tabular-nums text-ink">{new Date(r.at).toLocaleString()}</span>
                      <span className="text-faint">{timeAgo(r.at)}</span>
                      <span className={`chip text-caption ${r.status === 'failed' ? 'text-bad' : ''}`}>{r.status}</span>
                      <span className="chip text-caption">{r.mode}</span>
                      <span className="text-faint ml-auto">{(r.size / 1024).toFixed(1)} kB</span>
                      <FileText size={12} className="text-faint" />
                    </button>
                  </li>
                ))}
                {runs.length > 20 && <li className="text-faint px-2">{runs.length - 20} older runs not shown</li>}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

function RunPanel({ jobId, file, onClose }: { jobId: string; file: string; onClose: () => void }) {
  const [doc, setDoc] = useState<AutomationRunDoc | null>(null)
  useEffect(() => {
    setDoc(null)
    const api = cc()
    if (!api.automationsRunRead) { setDoc({ ok: false, error: 'bridge missing' }); return }
    api.automationsRunRead(jobId, file).then(setDoc).catch(e => setDoc({ ok: false, error: String(e?.message || e) }))
  }, [jobId, file])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="fixed inset-0 z-40 flex justify-end" role="dialog" aria-label={`Run ${file}`}>
      <div className="flex-1 bg-black/40" onClick={onClose} />
      <aside className="w-[min(720px,92vw)] h-full bg-surface border-l border-line flex flex-col shadow-2xl">
        <div className="flex items-center gap-2 px-4 h-12 border-b border-line shrink-0">
          <FileText size={14} className="text-accent" />
          <span className="text-body font-semibold truncate">{file}</span>
          <span className="text-caption text-faint truncate">{jobId}</span>
          {doc?.ok && <span className={`chip text-caption ${doc.status === 'failed' ? 'text-bad' : ''}`}>{doc.status}</span>}
          <div className="flex-1" />
          <button className="btn btn-sm" onClick={onClose} aria-label="Close run"><X size={12} /> Close</button>
        </div>
        <div className="flex-1 overflow-y-auto px-4 py-4">
          {!doc && <EmptyNote text="loading run..." />}
          {doc && !doc.ok && <div className="text-caption text-bad flex items-center gap-2"><AlertTriangle size={14} /> {doc.error}</div>}
          {doc && doc.ok && <MarkdownLite text={doc.content || ''} />}
          {doc && doc.ok && doc.truncated && <div className="text-caption text-faint mt-3">Output truncated at 512 kB.</div>}
        </div>
      </aside>
    </div>
  )
}

export default function Automations() {
  const [state, setState] = useState<State>({ kind: 'loading' })
  const [filter, setFilter] = useState<Filter>('all')
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const [busy, setBusy] = useState<Record<string, boolean>>({})
  const [triggers, setTriggers] = useState<Record<string, AutomationTriggerResult | null>>({})
  const [panel, setPanel] = useState<{ jobId: string; file: string } | null>(null)
  const [refreshing, setRefreshing] = useState(false)

  const load = useCallback(async () => {
    const api = cc()
    if (!api.automationsList) { setState({ kind: 'unavailable' }); return }
    setRefreshing(true)
    try {
      const r = await api.automationsList()
      if (r && r.locked) setState({ kind: 'locked' })
      else if (!r || !r.ok) setState({ kind: 'error', message: (r && r.error) || 'Could not read the Hermes schedule.' })
      else setState({ kind: 'ready', data: r })
    } catch (e: unknown) {
      setState({ kind: 'error', message: e instanceof Error ? e.message : String(e) })
    } finally { setRefreshing(false) }
  }, [])

  useVisibleEffect(() => {
    load()
    const t = setInterval(load, 30000)
    return () => clearInterval(t)
  }, [load])

  const runNow = useCallback(async (id: string) => {
    const api = cc()
    if (!api.automationsRun) return
    setBusy(b => ({ ...b, [id]: true }))
    setOpen(o => ({ ...o, [id]: true }))
    try { setTriggers(t => ({ ...t, [id]: null })); const r = await api.automationsRun(id); setTriggers(t => ({ ...t, [id]: r })) }
    catch (e: unknown) { setTriggers(t => ({ ...t, [id]: { ok: false, error: e instanceof Error ? e.message : String(e) } })) }
    finally { setBusy(b => ({ ...b, [id]: false })); setTimeout(load, 2000) }
  }, [load])

  // Pause / Resume through `hermes cron pause|resume` (jobs-ipc cc:control:cron); reversible, so no confirm.
  const pauseResume = useCallback(async (id: string, action: 'pause' | 'resume') => {
    setBusy(b => ({ ...b, [id]: true }))
    try { const r = await jobsApi.cron(id, action); setTriggers(t => ({ ...t, [id]: { ok: r.ok, error: r.error || null, output: (r as { output?: string }).output } })) }
    finally { setBusy(b => ({ ...b, [id]: false })); setTimeout(load, 1500) }
  }, [load])

  const jobs = useMemo(() => state.kind === 'ready' ? applyFilter(state.data.jobs, filter) : [], [state, filter])
  const counts = useMemo(() => {
    if (state.kind !== 'ready') return null
    const all = state.data.jobs
    return { all: all.length, failed: all.filter(j => j.lastStatus === 'failed').length, disabled: all.filter(j => !j.enabled).length, runs: all.reduce((s, j) => s + j.runCount, 0) }
  }, [state])

  return (
    <section className="px-6 pt-6 space-y-4" aria-label="Automations">
      <SectionHeader
          title="Automations"
          sub={state.kind === 'ready' ? `${state.data.jobs.length} planned jobs, ${counts?.runs || 0} runs, updated ${state.data.updatedAt ? timeAgo(state.data.updatedAt) : 'unknown'}` : 'Jobs that Hermes runs for you on a timer.'}
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-2">
                {(['all', 'failed', 'disabled'] as Filter[]).map(f => (
                  <button key={f} className="btn btn-sm" onClick={() => setFilter(f)} aria-pressed={filter === f}>
                    {f === 'all' ? 'All' : f === 'failed' ? 'Failed' : 'Disabled'}{counts ? ` ${counts[f]}` : ''}
                  </button>
                ))}
              </div>
              <button className="btn btn-sm btn-ghost" onClick={load} disabled={refreshing} aria-label="Refresh automations"><RefreshCw size={12} className={refreshing ? 'spin' : ''} /> Refresh</button>
            </div>
          }
        />
      <Card>
        {state.kind === 'ready' && (
          <div className="px-4 pt-3 pb-2 text-caption text-dim">
            {state.data.runSupport.supported
              ? <>Run now uses <code>hermes cron run &lt;job id&gt;</code>: it marks the job due and the Hermes scheduler runs it on its next tick (usually within a minute).</>
              : <>No local trigger available ({state.data.runSupport.reason}). Each row shows the command to run from Hermes chat.</>}
          </div>
        )}
        {state.kind === 'loading' && <EmptyNote text="Reading the Hermes schedule..." />}
        {state.kind === 'unavailable' && <EmptyNote text="Automations are not available in this build. Restart LimeSauce to load the new bridge." />}
        {state.kind === 'locked' && <EmptyNote text="Unlock LimeSauce to see automations (run output can quote your vault)." />}
        {state.kind === 'error' && (
          <div className="m-4 rounded-lg border border-bad/40 bg-bad/10 px-3 py-2 text-caption text-bad flex items-start gap-2" role="alert">
            <AlertTriangle size={12} className="mt-0.5 shrink-0" /><span>{state.message}</span>
            <button className="btn btn-sm ml-auto" onClick={load}>Retry</button>
          </div>
        )}
        {state.kind === 'ready' && jobs.length === 0 && <EmptyNote text={filter === 'all' ? 'Hermes has no scheduled jobs yet.' : `No ${filter} jobs.`} />}
        {state.kind === 'ready' && jobs.length > 0 && (
          <div className="@container overflow-hidden rounded-b-2xl border-t border-line">
            <div className="hidden gap-3 px-4 py-2 ui-caps @5xl:grid @5xl:grid-cols-[14px_minmax(170px,1.3fr)_minmax(120px,1fr)_100px_90px_minmax(90px,0.8fr)_70px_190px] bg-elevated/40">
              <span /><span>Job</span><span>Schedule</span><span>Last run</span><span>Next run</span><span>Delivers to</span><span>Type</span><span className="text-right">Action</span>
            </div>
            {jobs.map(j => (
              <JobRow
                key={j.id}
                j={j}
                open={!!open[j.id]}
                onToggle={() => setOpen(o => ({ ...o, [j.id]: !o[j.id] }))}
                support={state.data.runSupport}
                onOpenRun={(jobId, file) => setPanel({ jobId, file })}
                onRunNow={() => runNow(j.id)}
                onPause={(action) => pauseResume(j.id, action)}
                trigger={triggers[j.id] || null}
                busy={!!busy[j.id]}
              />
            ))}
          </div>
        )}
      </Card>
      {panel && <RunPanel jobId={panel.jobId} file={panel.file} onClose={() => setPanel(null)} />}
    </section>
  )
}
