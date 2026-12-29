import { useCallback, useEffect, useRef, useState } from 'react'
import { BarChart3, ListVideo, RefreshCw, Search, Sparkles } from 'lucide-react'
import { Pill, EmptyState } from '../../components/ui'
import { ago, fmtNum } from '../../lib/youtube'
import { SiqStats, SiqJob, SiqKeyword, levelWord } from '../../lib/studioIq'
import { focus, input, siq, Source, Score, Stat, JobLine, lastJob, Panel, Skel, Loading, Spark, Problem } from './shared'
import { VideoTable } from './VideoTable'
import { InterestCard } from './InterestCard'

const MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const monthName = (ym: string) => MONTH[Number(ym.slice(5, 7)) - 1] || ym

// ---------- Keywords ----------
/** `autoStart`: you pressed Check keyword on Best ideas, so a keyword we have never read is searched right away. */
export function Keywords({ stats, jobs, refreshJobs, initial, autoStart = false }: { stats: SiqStats; jobs: SiqJob[]; refreshJobs: () => void; initial?: string; autoStart?: boolean }) {
  // Opens on the keyword you searched, else your own first niche, else empty.
  const start = initial || stats.niches?.[0]?.id || ''
  const [q, setQ] = useState(start)
  const [cur, setCur] = useState(start)
  const [kw, setKw] = useState<SiqKeyword | null>(null)
  const [err, setErr] = useState('')
  const [loadedFor, setLoadedFor] = useState('')
  const [list, setList] = useState<{ keyword: string; score: number; tracked: number; niche: string | null }[]>([])
  const [more, setMore] = useState(false)
  const [tab, setTab] = useState<'related' | 'matching' | 'questions'>('matching')
  const load = useCallback(async (k: string) => {
    setErr('')
    try {
      if (!k.trim()) setKw(null)
      else { const r = await siq('keyword', { keyword: k }); if (r?.ok) { setKw(r); setLoadedFor(k) } else setErr(r?.error || 'Could not load this keyword.') }
      const l = await siq('keywords'); if (l?.ok) setList(l.keywords)
    } catch (e: any) { setErr(String(e?.message || e)) }
  }, [])
  useEffect(() => { load(cur) }, [cur, load])
  const job = lastJob(jobs, 'inspect', cur.toLowerCase().trim())
  useEffect(() => { if (job?.status === 'done') load(cur) }, [job?.status, cur, load])
  const inspect = async (k: string, refresh = false) => { const kk = k.toLowerCase().trim(); if (!kk) return; setQ(kk); setCur(kk); await siq('inspect', { keyword: kk, refresh }); refreshJobs() }
  const started = useRef(false)
  useEffect(() => { if (autoStart && kw && loadedFor === start && !kw.found && !started.current) { started.current = true; void inspect(start) } }, [autoStart, kw, loadedFor])
  const sugg = kw?.[tab] || []
  const waiting = !!cur.trim() && !err && (!kw || loadedFor !== cur)
  const busiest = Math.max(1, ...(kw?.uploadsByMonth || []).map(x => x.uploads))
  const history = kw?.history || [], last = history[history.length - 1]?.score
  return (
    <div className="yt-stack">
      <form className="yt-search" role="search" onSubmit={e => { e.preventDefault(); if (job?.status !== 'running') inspect(q) }}>
        <Search size={20} aria-hidden="true" />
        <input id="siq-kw" aria-label="Keyword" value={q} onChange={e => setQ(e.target.value)} placeholder="Type a keyword" />
        {kw?.found && <button type="button" className={`btn btn-ghost ${focus}`} onClick={() => inspect(cur, true)} disabled={job?.status === 'running'} title="Searches YouTube again now (about 10 requests, one a second)"><RefreshCw size={14} /> Check again</button>}
        <button type="button" className={`btn btn-accent ${focus}`} onClick={() => inspect(q)} disabled={!q.trim() || job?.status === 'running'}>Check keyword</button>
      </form>
      {list.length > 0 && <div className="yt-toolbar" role="group" aria-label="Keywords you checked"><span className="yt-note">Already checked, with keyword score</span>{list.slice(0, more ? 30 : 8).map(k => <button key={k.keyword} onClick={() => { setQ(k.keyword); setCur(k.keyword) }} aria-pressed={k.keyword === cur} className="yt-chip">{k.keyword} <b className="tabular-nums">{k.score}</b></button>)}{list.length > 8 && <button className={`btn btn-sm btn-ghost ${focus}`} onClick={() => setMore(m => !m)}>{more ? 'Show fewer' : 'Show more'}</button>}</div>}
      <JobLine job={job} />
      {!cur.trim() ? <EmptyState icon={<Search size={16} />} title="Type a keyword to check" body="You get a score, how many people search for it, how hard it is to rank and the videos at the top of search." />
        : err ? <Problem text={err} onRetry={() => load(cur)} />
        : waiting ? <Loading label="Loading this keyword"><Skel shape="stats" n={5} /><Skel shape="panels" /></Loading>
        : !kw?.found ? (job?.status === 'running' ? <Skel shape="panels" /> : <EmptyState icon={<Search size={16} />} title={`"${cur}" has not been checked yet`} body="This searches YouTube for it, reads the top 20 videos and how big their channels are, then gives it a score. It takes about 15 seconds." action={<button className={`btn ${focus}`} onClick={() => inspect(cur)}><Search size={14} /> Check "{cur}"</button>} />)
        : <>
          <div className="grid gap-4 lg:grid-cols-[minmax(260px,auto)_1fr]">
            <div className="flex items-center gap-4 bento p-4">
              <Score value={kw.score} size="lg" title={kw.formula} name="Keyword score" />
              <div className="space-y-2 min-w-0">
                <h2 className="text-heading font-semibold">{kw.keyword}</h2>
                <p className="yt-help"><b className="font-semibold text-ink">Keyword score</b>, out of 100. Higher is better.</p>
                <div className="flex flex-wrap gap-2">
                  {kw.niche && <Pill tone="neutral">{kw.niche}</Pill>}
                  {(kw as any).controversial?.length > 0 && <Pill tone="warn" title="May get limited ads under YouTube's advertiser-friendly guidelines">Sensitive: {(kw as any).controversial.join(', ')}</Pill>}
                </div>
              </div>
            </div>
            <div className="yt-stats">
              <Stat label="Searches a month" value={fmtNum(kw.searchVolumeEst ?? null)} sub="Rough estimate" title={kw.formula?.split('\n').find(l => l.startsWith('Est.'))} />
              <Stat label="Interest" value={<>{kw.demand} <small className="text-body font-normal text-dim">{levelWord(kw.demand)}</small></>} sub={`YouTube suggests it ${kw.suggestDepth} ways`} title="From 0 to 100. Views and age of the top 20 videos, and how often YouTube suggests this phrase" />
              <Stat label="How crowded it is" value={<span className={kw.competition! >= 70 ? 'text-bad' : kw.competition! >= 45 ? 'text-warn' : 'text-ok'}>{kw.competition} <small className="text-body font-normal text-dim">{levelWord(kw.competition)}</small></span>} sub={`Typical channel: ${fmtNum(kw.inputs?.medianSubscribers ?? null)} subscribers`} title="From 0 to 100, lower is easier. How big the ranking channels are and how well their titles match" />
              <Stat label="Normal views, top 20" value={fmtNum(kw.inputs?.medianViews ?? null)} sub={`${kw.inputs?.titleMatchRate}% use these exact words. ${kw.inputs?.smallChannelWinners} small ${kw.inputs?.smallChannelWinners === 1 ? 'channel' : 'channels'} doing well`} />
            </div>
          </div>
          <p className="yt-help !max-w-none" data-score-difference>The keyword score is not the idea score you see on Best ideas, so the two numbers can be far apart. This one looks at views and how big the ranking channels are. The idea score looks at views a day, how old the ranking videos are and if channels under 10,000 subscribers do well.</p>
          <Source text={kw.formula} at={kw.at} />
          <div className="yt-two">
            <Panel title="Similar keywords" icon={<Sparkles size={16} />} sub="What YouTube suggests. Press one to check it.">
              <div className="yt-seg w-fit" role="group" aria-label="Keyword lists">{(['matching', 'related', 'questions'] as const).map(t => <button key={t} type="button" aria-pressed={tab === t} onClick={() => setTab(t)}>{t === 'matching' ? 'Same words' : t === 'related' ? 'Related' : 'Questions'} {(kw[t] || []).length}</button>)}</div>
              {sugg.length ? <ul className="text-body max-h-72 overflow-y-auto divide-y divide-line">{sugg.map(s => (
                <li key={s.keyword} className="flex items-center gap-3 py-2 pr-1"><button className={`flex-1 text-left truncate hover:text-accent ${focus}`} onClick={() => inspect(s.keyword)} title="Check this keyword">{s.keyword}</button><span className="yt-note tabular-nums" title="How many suggestion lists it was in">in {s.hits} {s.hits === 1 ? 'list' : 'lists'}</span>{s.score != null ? <Score value={s.score} size="sm" name="Keyword score" title="Keyword score" /> : <span className="yt-note w-[34px] text-center">new</span>}</li>))}</ul>
                : <p className="yt-help">Nothing in this list yet.</p>}
              <Source text="YouTube search suggestions" at={kw.at} />
            </Panel>
            <Panel title="When the top videos were uploaded" icon={<BarChart3 size={16} />} sub="Many new ones? People want it right now.">
              {(kw.uploadsByMonth || []).length ? <div className="yt-bars" role="img" aria-label={`Uploads in the top 20 by month: ${(kw.uploadsByMonth || []).map(m => `${m.month} ${m.uploads}`).join(', ')}`}>
                {(kw.uploadsByMonth || []).map(m => <div key={m.month} title={`${m.month}: ${m.uploads} of the top 20, ${fmtNum(m.views)} views`}><i style={{ height: `${Math.max(2, m.uploads / busiest * 68)}px` }} /><span>{monthName(m.month)}</span></div>)}
              </div> : <p className="yt-help">No upload dates for these videos yet.</p>}
              {history.length >= 2 && <div className="flex flex-wrap items-center gap-3 text-body text-dim"><Spark values={history.map(h => h.score)} label="Keyword score each time it was checked" w={160} h={30} /><span>Keyword score at each check: {history[0]!.score} at the first, {last} at the last of {history.length}.{last !== kw.score && ` It is ${kw.score} now because we learned more about the same videos and channels after that check.`}</span></div>}
              <Source text={`Upload dates of the top 20 videos. Checked ${history.length} time(s) since ${history[0]?.at?.slice(0, 10) || 'today'}`} at={kw.at} />
            </Panel>
          </div>
          <InterestCard keyword={kw.keyword || cur} />
          <Panel title="Videos at the top of search" icon={<ListVideo size={16} />} sub={kw.at ? `As we saw it ${ago(kw.at)}.` : undefined}>
            <VideoTable rows={kw.top || []} pos cols={['channel', 'subs', 'views', 'multiple', 'vph', 'age', 'length']} />
            <Source text={kw.source} at={kw.at} />
          </Panel>
        </>}
    </div>
  )
}
