// Home "Now" strip: what waits for the owner, today's suggestions from the event bus, and his goals
// and journal from the vault. One glance, one click per item; no explaining paragraphs.
import { useEffect, useState } from 'react'
import { Pill } from './ui'
import { useJobs } from './ActivityList'
import { recipesApi } from '../lib/recipes'
import { eventsApi, runOffer, OFFER_SOURCE, type Offer } from '../lib/events'
import { homeApi, nowSummary, topGoals, numbersStrip, trendBars, type Goal, type Journal, type DaysReply, type Ranked } from '../lib/home'

export function NowStrip({ onOpenPlace, onOpenNote }: { onOpenPlace?: (rail: string) => void; onOpenNote?: (rel: string) => void }) {
  const { jobs } = useJobs()
  const [reviews, setReviews] = useState(0)
  const [offers, setOffers] = useState<Offer[]>([])
  const [goals, setGoals] = useState<Goal[]>([])
  const [ownNotes, setOwnNotes] = useState(false) // Goals and Journal: only with the owner's own vault layout
  const [journal, setJournal] = useState<Journal | null>(null)
  const [line, setLine] = useState('')
  const [msg, setMsg] = useState('')
  const [next, setNext] = useState<{ top: Ranked | null; count: number } | null>(null)
  useEffect(() => {
    homeApi.rank().then(r => setNext(r.ok ? { top: r.top || null, count: r.count || 0 } : null)).catch(() => {})
    recipesApi.reviews().then(r => setReviews((r.reviews || []).filter(x => !x.reviewed).length)).catch(() => {})
    eventsApi.list().then(r => setOffers(r.offers || [])).catch(() => {})
    homeApi.goals().then(r => { setGoals(r.goals || []); setOwnNotes(!r.off) }).catch(() => {})
    homeApi.journal().then(setJournal).catch(() => {})
    return eventsApi.onChanged(setOffers)
  }, [])
  const n = nowSummary(jobs, reviews, offers.length)
  const add = async (text: string) => {
    const r = await homeApi.add(text)
    if (r.ok) { setJournal(r); setLine('') } else setMsg(r.locked ? 'Unlock LimeSauce first.' : r.error || 'Could not save.')
  }
  const take = async (o: Offer) => { setMsg(await runOffer(o, { open: onOpenPlace })); setOffers(x => x.filter(y => y.id !== o.id)) }
  const entries = journal?.entries || []
  const topOffer = next?.top?.offerId ? offers.find(o => o.id === next.top!.offerId) : undefined
  // Nothing waiting, nothing suggested, no notes of his own: the whole strip stays away.
  if (!next?.top && !offers.length && !ownNotes && n.label === 'Nothing running' && !msg) return null
  return (
    <section aria-label="Now" className="space-y-3" data-now-strip>
      <div className="flex items-center gap-2">
        <h2 className="section-title flex-1">Now</h2>
        <button className="btn btn-ghost btn-sm" onClick={() => onOpenPlace?.('fleet')} data-now-open>{n.label}</button>
      </div>
      {next?.top && (
        <div className="card p-4 flex flex-wrap items-start gap-3" aria-label="Do this next" data-do-next={next.top.id}>
          <div className="flex-1 min-w-[200px] space-y-1">
            <div className="field-label">Do this next{next.count > 1 ? ` (1 of ${next.count} waiting)` : ''}</div>
            <div className="text-body font-medium line-clamp-2" title={next.top.title}>{next.top.title}</div>
            <div className="text-caption text-dim" data-do-next-reason>{next.top.reason}</div>
          </div>
          <div className="flex flex-col gap-2 shrink-0">
            {topOffer && <button className="btn btn-sm btn-accent" onClick={() => take(topOffer)}>{topOffer.button}</button>}
            <button className="btn btn-sm" onClick={() => onOpenPlace?.('fleet')}>See what waits</button>
          </div>
        </div>
      )}
      <div className="grid gap-4 grid-cols-[repeat(auto-fit,minmax(240px,1fr))]">
        {offers.length > 0 && <div className="card p-4 space-y-3" aria-label="Suggested today">
          <h3 className="text-body font-semibold text-ink">Suggested today</h3>
          {offers.slice(0, 3).map(o => (
            <div key={o.id} className="space-y-2" data-now-offer={o.id}>
              <div className="text-caption line-clamp-2" title={o.why}>{o.title}</div>
              <div className="flex flex-wrap items-center gap-2"><Pill tone="neutral">{OFFER_SOURCE[o.type] || 'Offer'}</Pill><button className="btn btn-sm" onClick={() => take(o)}>{o.button}</button></div>
            </div>
          ))}
        </div>}
        {ownNotes && <div className="card p-4 space-y-2" aria-label="Goals">
          <h3 className="text-body font-semibold text-ink">Goals</h3>
          {goals.length === 0 && <p className="text-caption text-faint">Add a Now table to Current Priorities in the vault.</p>}
          {topGoals(goals).map(g => <div key={g.name} className="text-caption truncate" title={g.state}>{g.name}<span className="text-faint"> · {g.state.split(/[.:]/)[0]}</span></div>)}
        </div>}
        {ownNotes && <div className="card p-4 space-y-2" aria-label="Journal">
          <h3 className="text-body font-semibold text-ink">Journal {journal?.date || ''}</h3>
          {(entries.length ? entries.slice(-3) : journal?.yesterday || []).map((e, i) => <div key={i} className={`text-caption truncate ${entries.length ? '' : 'text-faint'}`} title={e.text}>{e.time} {e.text}</div>)}
          <input className="input w-full" placeholder="Add a line, Enter saves" value={line} aria-label="Add a journal line"
            onChange={e => setLine(e.currentTarget.value)} onKeyDown={e => { const t = e.currentTarget.value.trim(); if (e.key === 'Enter' && t) { e.preventDefault(); add(t) } }} />
        </div>}
      </div>
      {msg && <p className="text-caption text-dim" role="status">{msg}</p>}
    </section>
  )
}
