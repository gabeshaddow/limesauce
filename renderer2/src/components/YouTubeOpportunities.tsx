// YouTube > Best ideas: search a keyword, the top few video ideas, your channel at a glance, videos that are
// breaking out, then every idea ranked with its details. Ideas come from studio-iq-query.cjs opportunities(),
// your channel from channel(), breakouts from outliers(); all read what is already saved on this PC.
// Nothing is crawled on render. The one permitted refresh is an explicit click.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useMedia } from '../views/studio-iq/hooks'
import { useVisibleEffect } from '../lib/visibility'
import { AlertTriangle, ArrowRight, Check, ChevronDown, ChevronRight, Copy, FileText, Loader2, RefreshCw, Search, Target, X, Youtube } from 'lucide-react'
import { EmptyState, Pill } from './ui'
import { ago, fmtNum, shortDate } from '../lib/youtube'
import { requestHandoff } from '../lib/handoff'
import { OPEN_PAGE_EVENT } from '../lib/kits'
import { OppResult, OppRow, OppTitle, OPP_FACTOR_WORDS, OPP_FORMATS, OPP_TIMEFRAMES, oppScoreText, oppValueText, oppFreshness, oppReasons, oppSure, oppChecked, subsSince, fmtAge, SiqJob, SiqStats, SiqVideo } from '../lib/studioIq'
import { openSettingsOn } from './NeedsSetup'
import { focus, sel, siq, yt, Loading, Meter, Mult, Score, Skel, Source, Spark } from '../views/studio-iq/shared'
import { YtThumb } from '../views/studio-iq/thumbs'

const openPage = (page: string) => window.dispatchEvent(new CustomEvent(OPEN_PAGE_EVENT, { detail: page }))
/** Opens Scripts with this title and topic filled in. Nothing is written until you press Write there. */
function writeScript(t: Pick<OppTitle, 'title' | 'brief'>, r: OppRow) {
  requestHandoff({ to: 'scripts', text: t.title, settings: { niche: t.brief?.niche || r.niche || '' } })
  window.dispatchEvent(new CustomEvent(OPEN_PAGE_EVENT, { detail: 'youtube?tab=scripts' }))
}
const FIRST = 10

export function YouTubeOpportunities({ niches, own, onSearch, onOutliers }: { niches: { id: string; group: string }[]; own?: SiqStats['own']; onSearch: (keyword: string, start?: boolean) => void; onOutliers?: () => void }) {
  const [q, setQ] = useState('')
  const [niche, setNiche] = useState('')
  const [type, setType] = useState<'any' | 'long' | 'short'>('any')
  const [days, setDays] = useState(0)
  const [res, setRes] = useState<OppResult | null>(null)
  // The answer with no filters on: the top cards and the topic list keep still while you filter the list below.
  const [all, setAll] = useState<OppResult | null>(null)
  const [busy, setBusy] = useState(false)
  const [showAll, setShowAll] = useState(false)
  const [pick, setPick] = useState<string | null>(null)
  const [refreshJob, setRefreshJob] = useState<{ id: string; keyword: string } | null>(null)
  const [msg, setMsg] = useState('')
  const list = useRef<HTMLDivElement>(null), asked = useRef(0)
  const load = useCallback(async () => {
    const mine = ++asked.current
    setBusy(true)
    try {
      const r = await siq('opportunities', { niche, type, maxAgeDays: days }) as OppResult
      if (mine !== asked.current) return
      setRes(r); if (!niche && type === 'any' && !days) setAll(r)
    } catch (e: any) { if (mine === asked.current) setRes({ ok: false, error: String(e?.message || e) } as OppResult) } finally { if (mine === asked.current) setBusy(false) }
  }, [niche, type, days])
  useEffect(() => { load() }, [load])
  // Poll only while an explicit refresh runs; reload once when it ends.
  useVisibleEffect(() => {
    if (!refreshJob) return
    const t = setInterval(async () => {
      const r = await siq('jobs'); const j: SiqJob | undefined = (r?.jobs || []).find((x: SiqJob) => x.id === refreshJob.id)
      if (!j || j.status !== 'running') { clearInterval(t); setRefreshJob(null); if (j?.status === 'error') setMsg(j.error || 'YouTube did not answer.'); load() }
    }, 3000)
    return () => clearInterval(t)
  }, [refreshJob, load])
  const rows = res?.rows || []
  const selected = rows.find(r => r.keyword === pick) || null
  useEffect(() => { if (pick && !rows.some(r => r.keyword === pick)) setPick(null) }, [rows, pick])
  const refresh = async (keyword: string) => {
    const k = keyword.trim().toLowerCase(); if (!k) return
    setMsg('')
    const r = await siq('inspect', { keyword: k, refresh: true })
    if (r?.ok && r.id) setRefreshJob({ id: r.id, keyword: k }); else setMsg(r?.error || 'Could not start.')
  }
  const topics = useMemo(() => [...new Set([...niches.map(n => n.id), ...(all?.rows || []).map(r => r.niche).filter((x): x is string => !!x)])], [niches, all])
  const best = (all?.rows || []).filter(r => r.opportunity.score != null).slice(0, 3)
  const seeDetails = (keyword: string) => {
    if (niche || type !== 'any' || days) { setNiche(''); setType('any'); setDays(0) }
    setPick(keyword); requestAnimationFrame(() => list.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }))
  }
  const unavailable = res && !res.ok
  const shown = showAll ? rows : rows.slice(0, FIRST)
  // Wide: details stay beside the list as you scroll. Narrow: they open right under the row you pressed.
  const narrow = useMedia('(max-width: 1279px)')
  const details = selected && res && <Inspector key={selected.keyword} r={selected} res={res} refreshing={refreshJob?.keyword || null} onRefresh={() => refresh(selected.keyword)} onSearch={onSearch} onClose={() => setPick(null)} />
  // The list gets narrower when details open, so keep the row you pressed in view.
  useEffect(() => { if (pick) list.current?.querySelector('.yt-row[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest' }) }, [pick])
  return (
    <div className="yt-stack" data-view="opportunities">
      <form className="yt-search" role="search" onSubmit={e => { e.preventDefault(); if (q.trim()) onSearch(q.trim().toLowerCase(), true) }}>
        <Search size={20} aria-hidden="true" />
        <input value={q} onChange={e => setQ(e.target.value)} aria-label="Search a keyword" placeholder="Type a video topic to see if it is worth making" />
        <button type="button" className={`btn btn-ghost ${focus}`} onClick={() => onSearch('')}>Keywords I checked</button>
        <button type="submit" className={`btn btn-accent ${focus}`} disabled={!q.trim()}>Check keyword</button>
      </form>

      {unavailable ? <EmptyState icon={<Target size={16} />} title="Video ideas are not loaded yet" body={/Unknown/.test(res?.error || '') ? 'Close LimeSauce and open it again to load this page. Checking a keyword works now.' : (res?.error || 'YouTube research did not answer.')} action={<button className={`btn ${focus}`} onClick={() => load()}><RefreshCw size={14} /> Try again</button>} />
        : <div className="yt-top">
          <section aria-label="Top video ideas" className="min-w-0">
            {!all ? <Loading label="Loading your top video ideas"><Skel shape="cards" /></Loading>
              : best.length ? <div className="yt-ideas">{best.map(r => <IdeaCard key={r.keyword} r={r} onDetails={() => seeDetails(r.keyword)} />)}</div>
              : <EmptyState icon={<Target size={16} />} title="No scored ideas yet" body="Type a topic above and press Check keyword. Every topic you check is scored and shows up here." />}
          </section>
          <ChannelGlance own={own} ready={!!res} />
        </div>}

      {!unavailable && all && all.rows.length > 0 && <Breakouts topics={topics} first={best[0]?.niche || topics[0] || ''} onAll={onOutliers} />}

      {!unavailable && <div ref={list} className="yt-stack scroll-mt-4">
        <div className="yt-group-head">
          <div className="flex-1 min-w-[240px]"><h2>All ideas, best first</h2><p className="yt-help">Each topic gets an idea score from 0 to 100. Higher means more interest and an easier way in.</p></div>
          <div className="yt-toolbar" role="group" aria-label="Opportunity filters">
            {busy && res && <Loader2 size={14} className="spin text-dim" aria-label="Loading" />}
            <div className="yt-seg" role="group" aria-label="Format">{OPP_FORMATS.map(f => <button key={f.id} type="button" aria-pressed={type === f.id} onClick={() => setType(f.id)}>{f.label}</button>)}</div>
            <select className={sel} value={niche} onChange={e => setNiche(e.target.value)} aria-label="Niche">
              <option value="">All topics</option>
              {topics.map(n => <option key={n} value={n}>{n}</option>)}
            </select>
            <select className={sel} value={days} onChange={e => setDays(Number(e.target.value))} aria-label="Timeframe" title="Score each topic only on videos this new">{OPP_TIMEFRAMES.map(f => <option key={f.days} value={f.days}>{f.days ? 'Videos from the ' + f.label.toLowerCase() : 'Videos of any age'}</option>)}</select>
          </div>
        </div>
        {msg && <p className="yt-error" role="alert"><AlertTriangle size={14} className="mt-0.5 shrink-0" />{msg}</p>}
        {!res ? <Loading label="Loading every idea"><Skel shape="table" /></Loading>
          : res.state === 'empty' ? <EmptyState icon={<Target size={16} />} title={niche ? `Nothing saved for "${niche}" yet` : 'No topics checked yet'} body={niche ? `Search this topic once to fill it. ${res.refresh.budget}` : 'Type a topic at the top of this page and press Check keyword.'} action={niche ? <button className={`btn ${focus}`} disabled={!!refreshJob} onClick={() => refresh(niche)}><RefreshCw size={14} /> Search "{niche}" now</button> : undefined} />
          : <>
            {res.state === 'stale' && <p role="status" className="flex items-start gap-2 text-body text-dim"><AlertTriangle size={14} className="text-warn mt-0.5 shrink-0" /> Every result here is older than 3 days (newest {res.at ? ago(res.at) : 'unknown'}), so treat the scores as a rough guess. Open an idea and press Check again to read it fresh.</p>}
            <div className="yt-split" data-open={!!selected && !narrow}>
              <div className="bento yt-rank-list">
                <ol aria-label="Ranked opportunities">{shown.map((r, i) => <OppRowItem key={r.keyword} r={r} rank={i + 1} active={r.keyword === pick} onPick={() => setPick(p => p === r.keyword ? null : r.keyword)}>{narrow && r.keyword === pick && details}</OppRowItem>)}</ol>
                {rows.length > FIRST && <div className="p-2 border-t border-line"><button className={`btn btn-ghost w-full justify-center ${focus}`} aria-expanded={showAll} onClick={() => setShowAll(s => !s)}>{showAll ? 'Show fewer' : `Show all ${rows.length} ideas`} <ChevronDown size={14} className={showAll ? 'rotate-180' : ''} /></button></div>}
              </div>
              {!narrow && details}
            </div>
            <Source text={`${res.source}. ${res.total} ranked${res.withoutSerp ? `, ${res.withoutSerp} keyword(s) without saved search results are not ranked` : ''}. Version ${res.version}.`} at={res.at}><ul>{res.limits.map(l => <li key={l}>{l}</li>)}</ul></Source>
          </>}
      </div>}
    </div>
  )
}

function Meters({ r }: { r: OppRow }) {
  return <>{(['demand', 'supplyGap', 'winnability'] as const).map(k => <Meter key={k} label={OPP_FACTOR_WORDS[k].label} help={OPP_FACTOR_WORDS[k].help} value={r.highlights[k]} />)}</>
}

function IdeaCard({ r, onDetails }: { r: OppRow; onDetails: () => void }) {
  const o = r.opportunity, sure = oppSure(o), lead = r.top[0], title = r.titles[0]
  return (
    <article className="card yt-idea" data-idea={r.keyword}>
      {lead && <a href={yt(lead.id)} target="_blank" rel="noreferrer" className={focus} title={`Ranked #${lead.pos} when checked: ${lead.title || lead.id}`} aria-label={`Open the video that ranked ${lead.pos === 1 ? 'first' : '#' + lead.pos} when checked: ${lead.title || lead.id}`}><YtThumb id={lead.id} label={`Ranked ${lead.pos === 1 ? 'first' : '#' + lead.pos} when checked`} className="!rounded-none" /></a>}
      <div className="yt-idea-body">
        <div className="yt-idea-head"><Score value={o.score} name="Idea score" title={`Idea score. ${sure.label}. ${sure.help}`} /><div className="min-w-0"><h3>{r.keyword}</h3><p className="yt-note">Idea score, out of 100</p></div></div>
        <p className="yt-idea-why">{oppReasons(r)[0]}</p>
        <div className="yt-meters"><Meters r={r} /></div>
        <p className="yt-note" title={`${sure.help} Read ${new Date(r.at).toLocaleString()}.`}>{sure.label}. {oppChecked(r)}.</p>
        <div className="yt-idea-foot">
          {title && <button className={`btn ${focus}`} onClick={() => writeScript(title, r)} title={`Opens Scripts with "${title.title}" filled in. Nothing is written until you press Write there.`}><FileText size={14} /> Write the script</button>}
          <button className={`btn btn-ghost ${focus}`} onClick={onDetails}>Details</button>
        </div>
      </div>
    </article>
  )
}

/** Your channel in one card, from what is already saved. Asked for after the ideas, so it never holds them up. */
function ChannelGlance({ own, ready }: { own?: SiqStats['own']; ready: boolean }) {
  const [c, setC] = useState<any>(null), [none, setNone] = useState('')
  const id = own?.id || ''
  useEffect(() => {
    if (!id) { setNone('Add your channel and its numbers show here. No sign-in is needed.'); return }
    if (!ready) return
    let live = true
    siq('channel').then(r => { if (!live) return; if (r?.ok) { setC(r); setNone('') } else setNone('Your channel is not read yet. Press Update numbers at the top.') }).catch(() => { if (live) setNone('Your channel numbers did not load.') })
    return () => { live = false }
  }, [id, ready])
  const change = c ? subsSince(c.history) : null
  return (
    <section className="card yt-channel" aria-label="Your channel at a glance" data-channel-glance>
      <header className="flex items-center gap-3"><span className="icon-chip" aria-hidden="true"><Youtube size={16} /></span><div className="min-w-0"><h2 className="section-title">Your channel</h2>{(c?.name || own?.name) && <p className="yt-note truncate">{c?.name || own?.name}</p>}</div></header>
      {none ? <p className="yt-help">{none}</p> : !c ? <div className="grid gap-3" aria-busy="true"><span className="skeleton h-12 rounded-lg" /><span className="skeleton h-8 rounded-lg" /><span className="skeleton h-28 rounded-lg" /></div> : <>
        <div>
          <div className="flex items-baseline gap-2"><span className="stat-value">{c.subscribers == null ? 'n/a' : c.subscribers < 10000 ? c.subscribers.toLocaleString('en-US') : fmtNum(c.subscribers)}</span><span className="text-body text-dim">subscribers</span></div>
          {change && <p className="text-body mt-1"><b className={change.change > 0 ? 'text-ok' : change.change < 0 ? 'text-bad' : 'text-dim'}>{change.change > 0 ? '+' : ''}{change.change.toLocaleString('en-US')}</b> <span className="text-dim">since {shortDate(change.since)}</span></p>}
        </div>
        {change && <Spark values={(c.history || []).map((h: any) => h.subscribers)} label={`Subscribers went from ${change.from} to ${change.to}`} w={250} h={76} />}
        <dl>
          <div><dt>Views on all videos</dt><dd>{fmtNum(c.totalViews)}</dd></div>
          <div title="The middle one of all your long videos: half got more, half got fewer."><dt>Normal views, long video</dt><dd>{fmtNum(c.medianViews)}</dd></div>
          <div title={`Measured on ${c.vphVideos} of your videos.`}><dt>Views an hour now</dt><dd>{c.vphNow == null ? 'n/a' : fmtNum(c.vphNow)}</dd></div>
          <div><dt>Uploads, last 30 days</dt><dd>{c.uploadsLast30}</dd></div>
        </dl>
        <p className="yt-note">{c.at ? `Updated ${ago(c.at)}` : ''}</p>
      </>}
      <button className={`btn mt-auto w-full justify-center ${focus}`} onClick={() => id ? openPage('youtube?tab=channels') : openSettingsOn('profile')}>{id ? 'Open My channels' : 'Add my channel'} <ArrowRight size={14} /></button>
    </section>
  )
}

/** Videos from the last two weeks that beat their channel by a lot, for one topic at a time. */
function Breakouts({ topics, first, onAll }: { topics: string[]; first: string; onAll?: () => void }) {
  const [topic, setTopic] = useState(first)
  const [d, setD] = useState<{ rows: SiqVideo[]; total: number; source?: string; at?: string; formulas?: Record<string, string> } | null>(null)
  const [err, setErr] = useState('')
  const [near, setNear] = useState(false)
  const box = useRef<HTMLElement>(null)
  // Read only when it is about to be on screen: the first screen never waits for it.
  useEffect(() => { const io = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) { setNear(true); io.disconnect() } }, { rootMargin: '200px' }); if (box.current) io.observe(box.current); return () => io.disconnect() }, [])
  useEffect(() => {
    if (!near) return
    let live = true; setD(null); setErr('')
    siq('outliers', { niche: topic, type: 'all', maxAgeDays: 14, minMultiple: 3, sort: 'views', breakoutsOnly: true, limit: 5 }).then(r => { if (live) { if (r?.ok) setD(r); else setErr(r?.error || 'Could not load.') } }).catch(e => { if (live) setErr(String(e?.message || e)) })
    return () => { live = false }
  }, [topic, near])
  return (
    <section ref={box} className="yt-stack" aria-label="Breaking out now" data-breakouts>
      <div className="yt-group-head">
        <div className="flex-1 min-w-[240px]"><h2>Breaking out now</h2><p className="yt-help">Uploaded in the last two weeks and already far above what the channel normally gets.</p></div>
        {topics.length > 0 && <select className={sel} value={topic} onChange={e => setTopic(e.target.value)} aria-label="Topic for breakout videos"><option value="">All topics</option>{topics.map(t => <option key={t} value={t}>{t}</option>)}</select>}
        {onAll && <button className={`btn ${focus}`} onClick={onAll}>See all breakout videos <ArrowRight size={14} /></button>}
      </div>
      {err ? <p className="yt-error" role="alert">{err}</p>
        : !d ? <div className="yt-videos" aria-hidden="true">{[0, 1, 2, 3, 4].map(i => <span key={i} className="skeleton rounded-xl" style={{ height: 176 }} />)}</div>
        : d.rows.length ? <div className="yt-videos">{d.rows.map(v => (
          <a key={v.id} className="yt-video" href={yt(v.id, v.platform)} target="_blank" rel="noreferrer">
            <YtThumb id={v.id} label={v.isShort ? 'Short' : undefined} />
            <span className="yt-video-title" title={v.title}>{v.title}</span>
            <span className="yt-note"><span className="yt-video-beat"><Mult v={v} /> its normal views</span><br />{v.channel}, {fmtNum(v.views)} views, {fmtAge(v.ageDays)} old</span>
          </a>))}</div>
        : <p className="yt-help">No video on this topic is breaking out right now. Pick another topic, or see all breakout videos.</p>}
      {d && d.rows.length > 0 && <Source text={d.source} at={d.at}>{[d.formulas?.breakout, d.formulas?.outlier].filter(Boolean).map(t => <p key={t}>{t}</p>)}</Source>}
    </section>
  )
}

function OppRowItem({ r, rank, active, onPick, children }: { r: OppRow; rank: number; active: boolean; onPick: () => void; children?: React.ReactNode }) {
  const o = r.opportunity, sure = oppSure(o)
  return (
    <li>
      <button className="yt-row" aria-pressed={active} onClick={onPick} data-keyword={r.keyword}>
        <span className="yt-row-rank text-body text-faint tabular-nums">{rank}</span>
        <Score value={o.score} name="Idea score" title={`Idea score. ${sure.label}. ${sure.help}`} />
        <span className="min-w-0">
          <span className="block text-section font-semibold text-ink">{r.keyword}</span>
          <span className="block text-body text-dim">{oppReasons(r)[0]}</span>
          <span className="yt-note block mt-1" title={sure.help}><span className={r.stale ? 'text-warn' : ''}>{oppChecked(r)}</span> · {sure.label}</span>
        </span>
        <span className="yt-row-meters"><Meters r={r} /></span>
        <ChevronRight size={16} className="text-faint" aria-hidden="true" />
      </button>
      {children}
    </li>
  )
}

function Inspector({ r, res, refreshing, onRefresh, onSearch, onClose }: { r: OppRow; res: OppResult; refreshing: string | null; onRefresh: () => void; onSearch: (k: string) => void; onClose: () => void }) {
  const o = r.opportunity, sure = oppSure(o)
  return (
    <aside className="bento yt-panel !gap-4" aria-label={`Opportunity details for ${r.keyword}`}>
      <div className="flex items-start gap-4">
        <Score value={o.score} size="lg" name="Idea score" />
        <div className="flex-1 min-w-0">
          <h3 className="text-heading font-semibold">{r.keyword}</h3>
          <p className="yt-help mt-1">{o.score != null ? `Idea score ${o.score} of 100` : oppScoreText(o)}. {sure.label}. {oppChecked(r)}.</p>
        </div>
        <button className={`btn btn-sm btn-ghost btn-icon ${focus}`} onClick={onClose} title="Close details" aria-label="Close details"><X size={14} /></button>
      </div>
      {o.reasons.length > 0 && <p className="flex gap-2 text-body text-dim"><AlertTriangle size={14} className="text-warn mt-0.5 shrink-0" />No score yet. {o.reasons.join(' ')}</p>}
      <div className="grid grid-cols-3 gap-4"><Meters r={r} /></div>
      <section aria-label="Why it may be winnable" className="space-y-2">
        <h4 className="yt-sub">Why this could work</h4>
        <ul className="list-disc pl-6 text-body text-dim space-y-1">{oppReasons(r).map(w => <li key={w}>{w}</li>)}</ul>
      </section>
      <Titles r={r} />
      <section aria-label="Top five competing videos" className="space-y-3">
        <h4 className="yt-sub">What showed up in search {ago(r.at)}</h4>
        {r.top.length ? <ul className="space-y-3">{r.top.map(t => (
          <li key={t.id} className="flex gap-3 items-center">
            <YtThumb id={t.id} className="w-28 shrink-0" label={'#' + t.pos} />
            <span className="min-w-0 flex-1">
              <a className="yt-video-title text-body" href={yt(t.id)} target="_blank" rel="noreferrer" title={t.title || ''}>{t.title || t.id}</a>
              <span className="yt-note block">{t.channel || 'unknown channel'}, {t.subscribers == null ? 'subscribers unknown' : fmtNum(t.subscribers) + ' subscribers'}{t.subscribersAt ? ` (${ago(t.subscribersAt)})` : t.subscribers != null ? ' (date unknown)' : ''}</span>
              <span className="yt-note block">{t.views == null ? 'views unknown' : fmtNum(t.views) + ' views' + (t.viewsExact === false ? ' (rounded)' : '')}, {t.ageDays == null ? 'age unknown' : (t.publishedExact ? '' : 'about ') + fmtAge(t.ageDays) + ' old'}{t.channelMedianMultiple != null ? `, ${t.channelMedianMultiple}x what the channel normally gets` : ''}</span>
            </span>
          </li>))}</ul> : <p className="yt-help">No results left after the format and age filters.</p>}
      </section>
      <div className="yt-toolbar">
        <button className={`btn ${focus}`} onClick={() => onSearch(r.keyword)}><Search size={14} /> More about this keyword</button>
        <button className={`btn btn-ghost ${focus}`} disabled={!!refreshing} onClick={onRefresh} title={res.refresh.budget}><RefreshCw size={14} className={refreshing ? 'spin' : ''} /> {refreshing ? `Checking "${refreshing}"` : 'Check again'}</button>
      </div>
      <details className="yt-how" data-factor-details>
        <summary>How this is worked out</summary>
        <div className="yt-how-body">
          <p>{o.version}, {o.confidence} confidence, {o.coverage}% coverage. Search results {oppFreshness(r)} ({new Date(r.at).toLocaleString()}).</p>
          <ul>{r.why.map(w => <li key={w}>{w}</li>)}</ul>
          <table className="w-full tabular-nums" aria-label="Factor formula">
            <thead><tr className="text-faint text-left"><th className="font-normal">Reading, and how it becomes 0 to 100</th><th className="font-normal text-right">0 to 100</th><th className="font-normal text-right">Weight</th><th className="font-normal text-right">Adds</th></tr></thead>
            <tbody>{o.panel.map(f => <React.Fragment key={f.key}>
              <tr className="border-t border-line"><td className="py-2 pr-2 font-semibold text-ink">{OPP_FACTOR_WORDS[f.key].label} <span className="font-normal text-faint">({f.label})</span></td><td className="text-right text-ink">{oppValueText(f.value)}</td><td className="text-right">x {f.weight}</td><td className="text-right text-ink">{f.contribution == null ? '' : f.contribution}</td></tr>
              {f.parts.map(p => <tr key={p.key}><td className="pl-3 pr-2 py-0.5">{p.label}: <span className="text-ink">{oppValueText(p.raw)}</span> <span className="text-faint">({p.transform})</span></td><td className="text-right">{oppValueText(p.value)}</td><td className="text-right text-faint">x {p.weight}</td><td /></tr>)}
            </React.Fragment>)}</tbody>
          </table>
          <p>{o.rounding} {o.measuredVolume.reason}</p>
          <p>What the score does not know:</p><ul>{o.missing.map(m => <li key={m}>{m}</li>)}</ul>
          <p>{o.formula}</p>
        </div>
      </details>
    </aside>
  )
}

function Titles({ r }: { r: OppRow }) {
  const [copied, setCopied] = useState<string | null>(null)
  const [msg, setMsg] = useState('')
  const copy = async (t: OppTitle) => { try { await navigator.clipboard.writeText(t.title); setCopied(t.title); setTimeout(() => setCopied(null), 1500) } catch { setMsg('Copy failed.') } }
  if (!r.titles.length) return null
  return (
    <section aria-label="Scored titles" className="space-y-2">
      <h4 className="yt-sub">Titles to start from</h4>
      <ul className="space-y-2">{r.titles.map(t => (
        <li key={t.title} className="yt-tile flex flex-wrap items-center gap-3">
          <Score value={t.score} size="sm" name="Title score" title={`Title score. ${t.formula}`} />
          <span className="flex-1 min-w-[180px]"><span className="block text-body text-ink">{t.title}</span><span className="yt-note block" title={`Keyword "${t.keyword}", hook ${t.hook}`}>{t.characters} characters{t.flags.length ? '. ' + t.flags.join(' ') : ''}</span></span>
          <span className="flex gap-2">
            <button className={`btn btn-sm btn-ghost btn-icon ${focus}`} onClick={() => copy(t)} title="Copy title" aria-label={`Copy title: ${t.title}`}>{copied === t.title ? <Check size={14} /> : <Copy size={14} />}</button>
            <button className={`btn btn-sm ${focus}`} onClick={() => writeScript(t, r)} title="Opens Scripts with this title filled in. Nothing is written until you press Write there."><FileText size={14} /> Write the script</button>
          </span>
        </li>))}</ul>
      <Source text={`${r.titles[0]?.source}. Profile ${r.titleProfile}. ${r.titles[0]?.formula || ''}`} />
      {msg && <p className="yt-error" role="alert">{msg}</p>}
    </section>
  )
}
