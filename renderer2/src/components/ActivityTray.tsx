// Top bar Activity tray: how many jobs run and how many wait for the owner, one click to the full list.
import React, { useEffect, useRef, useState } from 'react'
import { Bell } from 'lucide-react'
import { Popover, PopoverTrigger, PopoverContent } from '../design/ui/popover'
import { Tooltip } from '../design/ui/tooltip'
import { useBoardSources } from './useBoardSources'
import { Pill } from './ui'
import { useJobs } from './ActivityList'
import { traySummary, trayLabel, focusStep, jobWord, isActive, needsAttention, elapsed, jobsApi, justFinished, waitsLine, type EngineJob } from '../lib/jobs'
import { ambient } from '../lib/ambient'
import { recipesApi, reviewWhy, type RecipeReview } from '../lib/recipes'
import { RecipeReviewDialog } from './RecipeReview'

export function ActivityTray({ onOpen, onOpenPage, onOpenJob, onOpenNeeds, footer }: { onOpen: () => void; onOpenPage?: (page: string) => void; onOpenJob?: (jobId: string) => void; onOpenNeeds?: () => void; footer?: React.ReactNode }) {
  const { jobs } = useJobs()
  const [open, setOpen] = useState(false)
  // Finished recipes wait for one review: they count as "need you" and open their review in one click.
  const [reviews, setReviews] = useState<RecipeReview[]>([])
  const [openReview, setOpenReview] = useState<RecipeReview | null>(null)
  const doneKey = jobs.filter(j => j.kind.startsWith('recipe:') && j.status === 'done').map(j => j.id).join(',')
  const loadReviews = () => { recipesApi.reviews().then(r => setReviews((r.reviews || []).filter(x => !x.reviewed))).catch(() => {}) }
  useEffect(loadReviews, [doneKey])
  // The bell counts exactly what the Needs me board shows as waiting.
  const { board, load: loadBoard } = useBoardSources()
  // A job that finishes flashes the pill lime for a moment, like a download landing (pop sound only if UI sounds are on).
  const prevActive = useRef<Set<string> | null>(null)
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const now = new Set(jobs.filter(isActive).map(j => j.id))
    if (prevActive.current && justFinished(prevActive.current, jobs).length) { setReady(true); ambient.blip('pop') }
    prevActive.current = now
  }, [jobs])
  useEffect(() => { if (!ready) return; const t = window.setTimeout(() => setReady(false), 2400); return () => window.clearTimeout(t) }, [ready])
  const base = traySummary(jobs)
  const waiting = base.waiting + reviews.length
  const t = { ...base, waiting, label: trayLabel(base.running, waiting) }
  // Stopped jobs resolve from the tray: Retry from the failed step (or Resume), or Dismiss.
  const [rowMsg, setRowMsg] = useState<Record<string, string>>({})
  const [rowBusy, setRowBusy] = useState<string | null>(null)
  const act = async (j: EngineJob, what: 'retry' | 'dismiss') => {
    setRowBusy(j.id)
    try {
      const f = focusStep(j)
      const r = what === 'dismiss' ? await jobsApi.dismiss(j.id)
        : j.status === 'error' && f ? await jobsApi.retry(j.id, f.name) : await jobsApi.resume(j.id)
      setRowMsg(m => ({ ...m, [j.id]: r.ok ? (what === 'dismiss' ? 'Dismissed' : 'Started again') : (r.error || 'That did not work.') }))
    } finally { setRowBusy(null) }
  }
  const needs = board.waiting.length
  const shown = jobs.filter(j => isActive(j) || needsAttention(j)).slice(0, 6)
  return (
    <div className="flex items-center gap-2">
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger aria-label={`Activity: ${t.label}`} data-activity-pill
        className={`activity-pill ${t.running ? 'is-running' : ''}`} data-ready={ready || undefined}>
        <span aria-hidden="true" className="activity-dot" />
        <span className={ready ? 'text-ink font-semibold' : t.waiting ? 'text-warn' : t.running ? 'text-ink' : 'text-dim'} aria-live="polite">{ready ? 'Sauce ready.' : t.label}</span>
      </PopoverTrigger>
      <PopoverContent aria-label="Activity" className="w-[min(360px,calc(100vw-32px))] p-2 space-y-1">
          {reviews.slice(0, 4).map(r => (
            <button key={r.jobId} onClick={() => { setOpen(false); setOpenReview(r) }} className="w-full text-left rounded-[var(--radius-control)] px-2 py-2 hover:bg-elevated" data-tray-review={r.jobId}>
              <div className="flex items-center gap-2"><span className="text-caption font-medium truncate flex-1">{r.review.title || r.title}</span><Pill tone="warn">Review</Pill></div>
              <div className="text-caption text-faint truncate">{reviewWhy(r)}</div>
            </button>
          ))}
          {shown.length === 0 && !reviews.length && <p className="text-caption text-dim p-2">{needs ? `Nothing running. ${waitsLine(needs)}.` : 'All quiet.'}</p>}
          {shown.map(j => { const f = focusStep(j); const w = jobWord(j.status); const stopped = needsAttention(j); return (
            <div key={j.id} className="rounded-[var(--radius-control)] hover:bg-elevated" data-tray-job={j.id}>
              <button onClick={() => { setOpen(false); (onOpenJob ? onOpenJob(j.id) : onOpen()) }} className="w-full text-left px-2 py-2" title="Open this job">
                <div className="flex items-center gap-2"><span className="text-caption font-medium truncate flex-1">{j.title}</span><Pill tone={w.tone}>{w.label}</Pill></div>
                <div className="text-caption text-faint truncate">{f ? f.label : ''}{f?.detail ? ': ' + f.detail : ''}{isActive(j) ? ` · ${elapsed(j.createdAt)}` : ''}</div>
              </button>
              {stopped && (
                <div className="flex items-center gap-2 px-2 pb-2">
                  <button className="btn btn-sm" disabled={rowBusy === j.id} onClick={() => act(j, 'retry')}>{j.status === 'error' ? 'Retry' : 'Resume'}</button>
                  <button className="btn btn-sm btn-ghost" disabled={rowBusy === j.id} onClick={() => act(j, 'dismiss')}>Dismiss</button>
                  {rowMsg[j.id] && <span className="text-caption text-dim truncate" role="status">{rowMsg[j.id]}</span>}
                </div>
              )}
            </div>
          ) })}
          <p className="text-caption text-faint px-2">The bell shows everything that waits for you.</p>
          <div className="flex gap-2 pt-1">
            <button className="btn btn-sm flex-1" onClick={() => { setOpen(false); onOpen() }}>See what is running</button>
            {onOpenNeeds && <button className="btn btn-sm flex-1" onClick={() => { setOpen(false); onOpenNeeds() }}>See what waits</button>}
          </div>
          {footer && <div className="border-t border-line pt-2 mt-1">{footer}</div>}
      </PopoverContent>
    </Popover>
      {onOpenNeeds && (
        <Tooltip label="Waiting for you" side="bottom">
          <button className="btn btn-ghost btn-icon relative" onClick={onOpenNeeds} aria-label={needs ? `Waiting for you: ${needs}` : 'Waiting for you: nothing'} data-needs-bell>
            <Bell size={16} aria-hidden="true" />
            {needs > 0 && <span aria-hidden="true" className="badge-count">{needs > 99 ? '99+' : needs}</span>}
          </button>
        </Tooltip>
      )}
      {openReview && <RecipeReviewDialog r={openReview} onClose={() => { setOpenReview(null); loadReviews(); void loadBoard() }} onOpenPage={onOpenPage} />}
    </div>
  )
}
