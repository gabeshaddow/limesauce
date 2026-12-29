// Agents > Live: every job from the job engine with its exact step. Click a step for its log;
// a stopped job offers "Retry from this step" (never re-runs the whole workflow).
import React, { useEffect, useMemo, useState } from 'react'
import { RotateCcw, Square, Play, ExternalLink, Activity } from 'lucide-react'
import { Pill, EmptyState } from './ui'
import { EngineJob, JobStep, jobsApi, jobWord, stepWord, focusStep, isActive, needsAttention, elapsed, jobMediaFile, plainDetail } from '../lib/jobs'
import { MediaThumb } from './MediaThumb'
import { RunAgain } from './RunAgain'

/** Jobs Run again can start (engine jobs keep their full input; these modules keep theirs). */
const RERUN_KINDS = new Set(['clips'])

/** Live job list from jobs-core: first load + push stream. */
export function useJobs(): { jobs: EngineJob[]; ready: boolean; error: string | null } {
  const [jobs, setJobs] = useState<EngineJob[]>([])
  const [ready, setReady] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    jobsApi.list().then(r => { if (!live) return; if (r.ok) setJobs(r.jobs || []); else setError(r.locked ? null : r.error || null); setReady(true) }).catch(e => { if (live) { setError(String(e?.message || e)); setReady(true) } })
    const off = jobsApi.onChanged(l => { if (live) setJobs(l) })
    return () => { live = false; off() }
  }, [])
  return { jobs, ready, error }
}

/** A step's log, without lines that only repeat its plain-words detail ("Error: <detail>"). */
const logLines = (s: { detail?: string; log?: string[] }) => {
  const d = (s.detail || '').trim()
  return (s.log || []).filter(l => { const t = l.trim(); return t && t !== d && t !== 'Error: ' + d })
}
const chipCls: Record<string, string> = {
  done: 'border-ok/40 text-ok', running: 'border-accent text-accent', 'waiting-gpu': 'border-warn/50 text-warn', retrying: 'border-warn/50 text-warn',
  error: 'border-bad/60 text-bad', interrupted: 'border-warn/50 text-warn', cancelled: 'border-line text-faint', pending: 'border-line text-faint', skipped: 'border-line text-faint',
}

function JobCard({ job, onOpenPage }: { job: EngineJob; onOpenPage?: (page: string) => void }) {
  const focus = focusStep(job)
  const [sel, setSel] = useState<string | null>(null)
  const [points, setPoints] = useState<string[] | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const step: JobStep | null = job.steps.find(s => s.name === (sel || focus?.name)) || null
  const stopped = needsAttention(job) || job.status === 'cancelled'
  useEffect(() => { if (stopped) jobsApi.points(job.id).then(r => setPoints(r.steps || [])).catch(() => setPoints([])); else setPoints(null) }, [job.id, stopped, job.status])
  const act = async (fn: () => Promise<{ ok: boolean; error?: string | null; note?: string }>) => {
    setBusy(true); setMsg(null)
    try { const r = await fn(); setMsg(r.ok ? (r.note || null) : (r.error || 'That did not work.')) } finally { setBusy(false) }
  }
  const w = jobWord(job.status)
  const started = job.steps.find(s => s.startedAt)?.startedAt || job.createdAt
  const made = jobMediaFile(job)
  return (
    <article className="rounded-2xl border border-line bg-surface/60 p-4 space-y-3" data-job={job.id}>
      <div className="flex items-center gap-2 flex-wrap">
        {made && <MediaThumb file={made} alt={'What this job made: ' + job.title} width={160} label={false} className="h-9 w-16 shrink-0 rounded-lg" />}
        <h3 className="text-body font-semibold flex-1 min-w-[180px] truncate">{job.title}</h3>
        <Pill tone={w.tone}>{w.label}</Pill>
        {isActive(job) && started && <span className="text-caption text-faint tabular-nums">{elapsed(started)}</span>}
        {isActive(job) && <button className="btn btn-sm btn-ghost" disabled={busy} onClick={() => act(() => jobsApi.cancel(job.id))}><Square size={12} /> Cancel</button>}
        {(job.status === 'interrupted' || job.status === 'paused') && <button className="btn btn-sm" disabled={busy} onClick={() => act(() => jobsApi.resume(job.id))}><Play size={12} /> Resume</button>}
        {needsAttention(job) && <button className="btn btn-sm btn-ghost" disabled={busy} onClick={() => act(() => jobsApi.dismiss(job.id))} title="Hide it here. Nothing is deleted">Dismiss</button>}
        {job.page && onOpenPage && <button className="btn btn-sm btn-ghost btn-icon" onClick={() => onOpenPage(job.page!)} aria-label={`Open the page for ${job.title}`} title="Open its page"><ExternalLink size={14} aria-hidden="true" /></button>}
      </div>
      <div className="flex flex-wrap gap-1" role="list" aria-label="Steps">
        {job.steps.map(s => (
          <button key={s.name} role="listitem" onClick={() => setSel(s.name)} aria-pressed={step?.name === s.name} title={`${s.label}: ${stepWord(s.state).label}`}
            className={`px-2 h-6 rounded-lg border text-caption ${chipCls[s.state] || 'border-line text-faint'} ${step?.name === s.name ? 'bg-elevated font-medium' : ''}`}>
            {s.label}{s.state === 'running' && s.pct != null ? ` ${Math.round(s.pct)}%` : ''}
          </button>
        ))}
      </div>
      {step && (
        <div className="rounded-xl border border-line bg-elevated/50 p-3 space-y-2">
          <div className="flex items-center gap-2"><span className="text-caption font-medium flex-1">{step.label}</span><Pill tone={stepWord(step.state).tone}>{stepWord(step.state).label}</Pill></div>
          {step.detail && <p className="text-caption text-dim break-words">{plainDetail(step.detail)}</p>}
          {logLines(step).length > 0 && <pre className="text-caption text-faint whitespace-pre-wrap max-h-40 overflow-auto">{logLines(step).join('\n')}</pre>}
          {stopped && points && points.includes(step.name) && (
            <button className="btn btn-sm" disabled={busy} onClick={() => act(() => jobsApi.retry(job.id, step.name))}><RotateCcw size={12} /> Retry from this step</button>
          )}
          {stopped && points && !points.includes(step.name) && points.length > 0 && <p className="text-caption text-faint">This job can restart from: {points.map(p => job.steps.find(s => s.name === p)?.label || p).join(', ')}.</p>}
        </div>
      )}
      {job.status === 'waiting-gpu' && (job as EngineJob & { queue?: { text?: string } }).queue?.text && <p className="text-caption text-warn" data-testid="queue-reason">{(job as EngineJob & { queue?: { text?: string } }).queue!.text}</p>}
      {job.status === 'done' && (job.source === 'engine' || RERUN_KINDS.has(job.kind)) && <RunAgain target={{ jobId: job.id }} title={job.title} />}
      {msg && <p className="text-caption text-dim" role="status">{msg}</p>}
    </article>
  )
}

export function ActivityList({ onOpenPage, focus, focusKey }: { onOpenPage?: (page: string) => void; focus?: string | null; focusKey?: unknown }) {
  const { jobs, ready, error } = useJobs()
  const [showDone, setShowDone] = useState(false)
  const groups = useMemo(() => ({
    now: jobs.filter(isActive), stopped: jobs.filter(j => needsAttention(j)), done: jobs.filter(j => !isActive(j) && !needsAttention(j)),
  }), [jobs])
  // Opened from the tray: show that exact job (open the finished list if it is there) and mark it.
  useEffect(() => {
    if (!focus || !ready) return
    if (groups.done.some(j => j.id === focus)) setShowDone(true)
    const t = setTimeout(() => {
      const el = document.querySelector(`[data-job="${CSS.escape(focus)}"]`) as HTMLElement | null
      if (!el) return
      el.scrollIntoView({ block: 'center', behavior: 'smooth' })
      el.classList.add('ring-2', 'ring-accent/70')
      setTimeout(() => el.classList.remove('ring-2', 'ring-accent/70'), 2500)
    }, 60)
    return () => clearTimeout(t)
  }, [focus, focusKey, ready]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!jobsApi.available()) return <div className="px-6 pt-4"><EmptyState icon={<Activity size={16} />} title="Close LimeSauce and open it again" body="Then your list shows here." /></div>
  return (
    <section className="px-6 pt-4 space-y-4" aria-label="Running">
      {error && <p className="text-caption text-bad">{error}</p>}
      {ready && !error && jobs.length === 0 && <EmptyState icon={<Activity size={16} />} title="Nothing here yet" body="When you make something, you can watch it here." />}
      {groups.stopped.length > 1 && <div className="flex justify-end"><button className="btn btn-sm btn-ghost" data-dismiss-all title="Hides them here. Nothing is deleted" onClick={() => { for (const j of groups.stopped) void jobsApi.dismiss(j.id) }}>Dismiss all {groups.stopped.length} that did not finish</button></div>}
      {[...groups.now, ...groups.stopped].map(j => <JobCard key={j.id} job={j} onOpenPage={onOpenPage} />)}
      {groups.done.length > 0 && <button className="btn btn-sm" onClick={() => setShowDone(v => !v)} aria-expanded={showDone}>{showDone ? 'Hide' : 'Show'} finished ({groups.done.length})</button>}
      {showDone && groups.done.slice(0, 20).map(j => <JobCard key={j.id} job={j} onOpenPage={onOpenPage} />)}
    </section>
  )
}
