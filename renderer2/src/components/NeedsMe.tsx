// Agents > Needs me: one board for everything that waits for the owner (failed job steps, agent approvals,
// Post drafts to review, failed scheduled jobs) plus what is running and
// a short backlog of ideas (breakouts). Each card opens the place where the action happens.
import React, { useEffect, useMemo, useState } from 'react'
import { Inbox, RotateCcw } from 'lucide-react'
import { Pill, EmptyState } from './ui'
import { BOARD_COLUMNS, BoardItem, jobsApi, waitsLine, type BoardColumn } from '../lib/jobs'
import { type RecipeReview } from '../lib/recipes'
import { RecipeReviewDialog } from './RecipeReview'
import { eventsApi, runOffer } from '../lib/events'
import { homeApi, orderByRank, type Ranked } from '../lib/home'
import { useBoardSources } from './useBoardSources'

export function NeedsMe({ onOpenPage }: { onOpenPage?: (page: string) => void }) {
  const { recipeReviews, offers, setOffers, load, board: board0 } = useBoardSources()
  const [msg, setMsg] = useState<string | null>(null)
  const [showAll, setShowAll] = useState<Partial<Record<BoardColumn, boolean>>>({})
  const [openReview, setOpenReview] = useState<RecipeReview | null>(null)
  // Upgrade 12: "Waiting for you" in impact order (Current Priorities goals, money, growth, age, effort), one plain reason each.
  const [ranked, setRanked] = useState<Ranked[]>([])
  const waitKey = board0.waiting.map(w => w.id).join('|')
  useEffect(() => {
    if (!board0.waiting.length) { setRanked([]); return }
    homeApi.rank(board0.waiting.map(w => ({ id: w.id, title: w.title, why: w.why, source: w.source, at: w.at, offerId: w.offerId, jobId: w.jobId, recipeJob: w.recipeJob })))
      .then(r => setRanked(r.ok ? r.ranked || [] : [])).catch(() => setRanked([]))
  }, [waitKey])
  const board = useMemo(() => ({ ...board0, waiting: orderByRank(board0.waiting, ranked) }), [board0, ranked])
  const top = board.waiting[0]?.rankInfo ? board.waiting[0] : null
  const offerOf = (it: BoardItem) => offers.find(o => o.id === it.offerId)
  const takeOffer = async (it: BoardItem) => { const o = offerOf(it); if (!o) return; setMsg(await runOffer(o, { open: onOpenPage })); setOffers(x => x.filter(y => y.id !== o.id)) }
  const skipOffer = async (it: BoardItem) => { if (!it.offerId) return; const r = await eventsApi.dismiss(it.offerId); if (r.ok) setOffers(x => x.filter(y => y.id !== it.offerId)); else setMsg(r.error || 'Could not hide it.') }
  const hideSchedules = async (it: BoardItem) => {
    const rs = await Promise.all((it.scheduleIds || []).map(id => jobsApi.dismiss('cron:' + id)))
    setMsg(rs.find(r => !r.ok)?.error || 'Hidden. It comes back if a later run goes wrong again.')
    await load()
  }
  const open = async (it: BoardItem) => {
    setMsg(null)
    if (it.offerId) { const o = offerOf(it); if (o?.link) window.open(o.link, '_blank'); else if (o?.page && onOpenPage) onOpenPage(o.page); return }
    if (it.recipeJob) { const r = recipeReviews.find(x => x.jobId === it.recipeJob); if (r) setOpenReview(r); return }
    if (it.jobId && it.step) { onOpenPage?.('activity'); return }
    if (it.page && onOpenPage) onOpenPage(it.page)
  }
  const retry = async (it: BoardItem) => {
    if (!it.jobId || !it.step) return
    const r = await jobsApi.retry(it.jobId, it.step)
    setMsg(r.ok ? (r.note || 'Started again from that step.') : (r.error || 'Could not retry.'))
  }
  const total = board.waiting.length
  const clear = !total && !board.doing.length && !board.backlog.length && !board.done.length
  return (
    <section className="px-6 pt-4 space-y-4" aria-label="Waiting for you">
      {!clear && <p className="text-body text-dim">{total ? waitsLine(total) + '.' : 'Nothing waits for you.'}</p>}
      {msg && <p className="text-caption text-dim" role="status">{msg}</p>}
      {top && (
        <button className="w-full text-left card p-4" onClick={() => open(top)} aria-label="Do this next" data-do-next={top.id}>
          <div className="field-label">Do this next</div>
          <div className="text-body font-medium truncate">{top.title}</div>
          <div className="text-caption text-dim" data-do-next-reason>{top.rankInfo?.reason}</div>
        </button>
      )}
      {!clear && <div className="grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-4">
        {BOARD_COLUMNS.map(c => (
          <div key={c.id} className="rounded-2xl border border-line bg-surface/40 p-3 space-y-3 min-h-[120px]" aria-label={c.label}>
            <div className="flex items-center gap-2"><h2 className="section-title flex-1">{c.label}</h2><span className="text-caption text-faint tabular-nums">{board[c.id].length}</span></div>
            {board[c.id].length === 0 && <p className="text-caption text-faint">Empty</p>}
            {(showAll[c.id] ? board[c.id] : board[c.id].slice(0, 12)).map((it, idx) => { const ri = (it as { rankInfo?: Ranked }).rankInfo; return (
              <div key={it.id} className={`rounded-xl border bg-elevated/50 p-3 space-y-2 ${c.id === 'waiting' && idx === 0 && ri ? 'border-accent/70 ring-1 ring-accent/40' : 'border-line'}`} data-rank={ri?.rank}>
                {c.id === 'waiting' && idx === 0 && ri && <div className="text-caption font-medium text-accent">Do this next</div>}
                <button className="w-full text-left" onClick={() => open(it)}>
                  <div className="flex items-center gap-2"><span className={`text-body font-medium flex-1 ${it.scheduleIds ? 'line-clamp-3' : 'truncate'}`} title={it.title}>{it.title}</span><Pill tone="neutral">{it.source}</Pill></div>
                  <p className={`text-caption text-dim break-words ${it.scheduleIds ? 'line-clamp-4' : 'line-clamp-2'}`} title={it.why}>{it.why}</p>
                  {ri && <p className="text-caption text-ink/80" data-rank-reason>{ri.reason}</p>}
                </button>
                {it.offerId && <div className="flex gap-2" data-offer={it.offerId}><button className="btn btn-sm" onClick={() => takeOffer(it)}>{it.button || 'Start'}</button><button className="btn btn-ghost btn-sm" onClick={() => skipOffer(it)}>Not now</button></div>}
                {it.jobId && it.step && <button className="btn btn-sm" onClick={() => retry(it)}><RotateCcw size={12} /> Try again</button>}
                {it.scheduleIds && <button className="btn btn-ghost btn-sm" onClick={() => hideSchedules(it)} aria-label={`Hide: ${it.title}`} data-hide-schedule={it.id}>Hide</button>}
              </div>
            ) })}
            {board[c.id].length > 12 && !showAll[c.id] && <button className="btn btn-ghost btn-sm w-full" onClick={() => setShowAll(s => ({ ...s, [c.id]: true }))}>Show all {board[c.id].length}</button>}
          </div>
        ))}
      </div>}
      {openReview && <RecipeReviewDialog r={openReview} onClose={() => { setOpenReview(null); load() }} onOpenPage={onOpenPage} />}
      {clear && <EmptyState icon={<Inbox size={16} />} title="Nothing waits for you" body="Things that need your OK show up here." />}
    </section>
  )
}
