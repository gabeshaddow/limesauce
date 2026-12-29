import { useState } from 'react'
import { Bell, Search, TrendingUp } from 'lucide-react'
import { SiqStats } from '../../lib/studioIq'
import { sel, th, plain, Source, Panel, Problem, Skel, Loading } from './shared'
import { useSiq } from './hooks'
import { VideoTable } from './VideoTable'

/** Keyword score then and now, with the date of the earlier check on hover. */
function KeywordMoves({ rows }: { rows: any[] }) {
  return (
    <div className="yt-table-wrap"><table className="yt-table">
      <thead><tr><th className={th}>Keyword</th><th className={`${th} yt-num`}>Keyword score</th><th className={`${th} yt-num`} title="Change in the middle view count of the top 20 videos">Views, top 20</th></tr></thead>
      <tbody>{rows.map(k => <tr key={k.keyword}><td className="w-full">{k.keyword}</td><td className="yt-num" title={k.since ? `Compared with the check on ${k.since.slice(0, 10)}` : undefined}>{k.scoreFrom} to <b>{k.scoreTo}</b></td><td className={`yt-num ${k.medianViewsChange > 0 ? 'text-ok' : k.medianViewsChange < 0 ? 'text-bad' : 'text-dim'}`}>{k.medianViewsChange == null ? 'n/a' : (k.medianViewsChange > 0 ? '+' : '') + k.medianViewsChange + '%'}</td></tr>)}</tbody>
    </table></div>
  )
}

// ---------- Trends ----------
export function Trends({ stats }: { stats: SiqStats }) {
  const [niche, setNiche] = useState('')
  const { data, err, reload } = useSiq<any>('trends', { niche }, [stats.snapshots])
  const [topics, setTopics] = useState<string[]>([])
  const [more, setMore] = useState(false)
  if (err) return <Problem text={err} onRetry={reload} />
  if (!data) return <Loading label="Loading what is rising"><Skel shape="panels" /><Skel shape="table" /></Loading>
  // Your own topics, plus every topic the rising keywords belong to.
  const seen = [...new Set([...stats.niches.map(n => n.id), ...topics, ...data.risingKeywords.map((k: any) => k.niche), ...data.risingVideos.map((v: any) => v.niche)].filter(Boolean))] as string[]
  if (seen.length > topics.length && !niche) setTopics(seen)
  const rows = data.risingVideos
  // The saved list is sorted by change but also holds keywords that stayed the same or fell.
  const up = data.risingKeywords.filter((k: any) => k.scoreTo > k.scoreFrom), rest = data.risingKeywords.filter((k: any) => !(k.scoreTo > k.scoreFrom))
  return (
    <div className="yt-stack">
      <div className="yt-toolbar"><select className={sel} value={niche} onChange={e => setNiche(e.target.value)} aria-label="Niche"><option value="">All topics</option>{(niche ? topics : seen).map(n => <option key={n} value={n}>{n}</option>)}</select></div>
      {data.note && <p className="yt-help">{data.note}</p>}
      <Panel title="Videos picking up speed" icon={<TrendingUp size={16} />} sub="New videos getting the most views right now.">
        {rows.length ? <><VideoTable rows={rows} max={more ? 50 : 8} cols={['channel', 'views', 'multiple', 'vph', 'pct', 'age', 'length']} />{rows.length > 8 && <button className="btn btn-ghost w-fit" aria-expanded={more} onClick={() => setMore(m => !m)}>{more ? 'Show fewer' : `Show all ${Math.min(50, rows.length)}`}</button>}</> : <p className="yt-help">This needs two readings of the same video at least 20 minutes apart. Press Update numbers now, and again later.</p>}
        <Source text={data.source} at={data.at}><p>{plain(stats.formulas.vph)}</p>{stats.formulas.vphPercentile && <p>{plain(stats.formulas.vphPercentile)}</p>}</Source>
      </Panel>
      <div className="yt-two">
        <Panel title="Keywords on the way up" icon={<Search size={16} />} sub="Their score went up since an earlier check.">
          {up.length ? <KeywordMoves rows={up} /> : data.risingKeywords.length ? <p className="yt-help">None of these keywords went up.</p>
            : <p className="yt-help">Keywords need two checks to show a direction. Each Update numbers scores the ones you track again.</p>}
          {rest.length > 0 && <details className="yt-more"><summary>{rest.length} {rest.length === 1 ? 'keyword' : 'keywords'} that stayed the same or went down</summary><div className="mt-3"><KeywordMoves rows={rest} /></div></details>}
          {data.newSuggestions.length > 0 && <div className="space-y-2"><h3 className="yt-sub">New in YouTube's suggestions this week</h3><div className="flex flex-wrap gap-2">{data.newSuggestions.map((s: any) => <span key={s.seed + s.keyword} className="yt-chip" title={`First seen ${s.first.slice(0, 10)} under "${s.seed}"`}>{s.keyword}</span>)}</div></div>}
          <Source text={stats.formulas.keyword} at={data.at} />
        </Panel>
        <Panel title="Alerts" icon={<Bell size={16} />} sub="New things that are taking off.">
          {data.alerts.length ? <ul className="yt-list max-h-[420px] overflow-y-auto pr-1">{data.alerts.map((a: any) => <li key={a.key} className="flex gap-3"><span className="yt-note tabular-nums whitespace-nowrap pt-px">{a.at.slice(5, 10)}</span>{a.url ? <a className="yt-link flex-1" href={a.url} target="_blank" rel="noreferrer">{a.text}</a> : <span className="flex-1">{a.text}</span>}</li>)}</ul> : <p className="yt-help">No alerts yet. LimeSauce looks every morning at 7:30 and writes one for each new breakout or rising keyword.</p>}
        </Panel>
      </div>
    </div>
  )
}
