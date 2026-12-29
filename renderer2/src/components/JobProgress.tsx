// The one progress row every long job uses: stage name, a percent bar once the job has
// run 10 s, elapsed time, the queue position or "Waiting for GPU", and Cancel.
// Cancel only stops the job when pressed; this component never cancels on unmount.
import React, { useEffect, useState } from 'react'
import { useTicker } from '../lib/visibility'
import { Clock, Loader2, Pause, Square } from 'lucide-react'
import { barMode, clampPct, fmtElapsed, toMs, waitLabel, type JobPhase } from '../lib/jobProgress'

export function JobProgress({ stage, title, phase = 'running', pct, startedAt, queuePosition, detail, onCancel, cancelLabel = 'Cancel', actions, className }: {
  /** What it is doing right now, in plain words. */
  stage: string
  /** Optional job name shown before the stage. */
  title?: string
  phase?: JobPhase
  pct?: number | null
  startedAt?: string | number | null
  queuePosition?: number | null
  /** Second line: a short note (offline engine, GPU reasons...). */
  detail?: React.ReactNode
  onCancel?: () => unknown
  cancelLabel?: string
  /** Extra buttons next to Cancel. */
  actions?: React.ReactNode
  className?: string
}) {
  const start = toMs(startedAt)
  const now = useTicker(1000, start != null)
  const [cancelling, setCancelling] = useState(false)
  const elapsed = start == null ? null : Math.max(0, now - start)
  const p = clampPct(pct)
  const mode = barMode(elapsed, p, phase)
  const wait = waitLabel(phase, queuePosition)
  const Icon = phase === 'waiting-gpu' || phase === 'queued' ? Clock : phase === 'paused' ? Pause : Loader2
  const cancel = async () => {
    if (!onCancel || cancelling) return
    setCancelling(true)
    try { await onCancel() } finally { setCancelling(false) }
  }
  return (
    <div className={`job-progress ${className || ''}`} data-phase={phase}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 min-w-0">
        <Icon size={14} className={`shrink-0 ${phase === 'running' || phase === 'starting' ? 'spin text-accent' : phase === 'waiting-gpu' ? 'text-warn' : 'text-dim'}`} aria-hidden="true" />
        <p className="flex-1 min-w-[160px] truncate text-body" role="status" aria-live="polite" title={[title, stage].filter(Boolean).join(': ')}>
          {title && <span className="font-semibold text-ink">{title}<span className="text-faint font-normal"> · </span></span>}
          <span className="text-ink">{stage}</span>
          {wait && <span className={phase === 'waiting-gpu' ? 'text-warn' : 'text-dim'}> · {wait}</span>}
        </p>
        {mode === 'determinate' && <span className="text-caption text-dim tabular-nums shrink-0">{p}%</span>}
        {elapsed != null && <span className="text-caption text-faint tabular-nums shrink-0" title="Time since the job started">{fmtElapsed(elapsed)}</span>}
        {actions}
        {onCancel && <button type="button" className="btn btn-sm shrink-0" disabled={cancelling} onClick={cancel}>{cancelling ? <Loader2 size={12} className="spin" /> : <Square size={12} />} {cancelling ? 'Cancelling' : cancelLabel}</button>}
      </div>
      {mode !== 'hidden' && (
        <div className="job-progress-track" role="progressbar" aria-label={stage} aria-valuemin={0} aria-valuemax={100} aria-valuenow={mode === 'determinate' ? p! : undefined} aria-valuetext={mode === 'determinate' ? `${p}%` : 'working, no percent reported'}>
          <div className={mode === 'determinate' ? 'job-progress-fill' : 'job-progress-indeterminate'} style={mode === 'determinate' ? { width: `${p}%` } : undefined} />
        </div>
      )}
      {detail && <div className="text-caption text-dim mt-2">{detail}</div>}
    </div>
  )
}
