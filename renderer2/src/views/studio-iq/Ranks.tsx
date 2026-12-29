import { useEffect, useState } from 'react'
import { ListOrdered, Plus, RefreshCw, Target, X } from 'lucide-react'
import { Pill, EmptyState } from '../../components/ui'
import { ago } from '../../lib/youtube'
import { SiqJob, rankDelta } from '../../lib/studioIq'
import { focus, input, th, siq, yt, Source, JobLine, lastJob, Panel, Problem, Skel, Loading, Spark, Stat } from './shared'
import { useSiq } from './hooks'
import { YtThumb } from './thumbs'

// ---------- Rank tracker ----------
export function Ranks({ jobs, refreshJobs }: { jobs: SiqJob[]; refreshJobs: () => void }) {
  const { data, err, reload } = useSiq<any>('ranks')
  const [k, setK] = useState('')
  const [msg, setMsg] = useState('')
  const job = lastJob(jobs, 'ranks')
  useEffect(() => { if (job?.status === 'done') reload() }, [job?.status, reload])
  if (err) return <Problem text={err} onRetry={reload} />
  if (!data) return <Loading label="Loading your ranks"><Skel shape="stats" n={3} /><Skel shape="table" /></Loading>
  const list: any[] = data.keywords
  const found = list.filter(r => r.current), up = list.filter(r => r.current && r.previous && r.current < r.previous).length, down = list.filter(r => r.previous && (!r.current || r.current > r.previous)).length
  const track = async () => { const r = await siq('addRank', { keyword: k }); if (r && r.ok === false) { setMsg(r.error || 'Could not add it.'); return } setMsg(''); setK(''); reload() }
  return (
    <div className="yt-stack">
      {list.length > 0 && <div className="yt-stats">
        <Stat label="Keywords you track" value={list.length} sub={list[0]?.lastAt ? `Last checked ${ago(list[0].lastAt)}` : 'Not checked yet'} />
        <Stat label="You show up for" value={found.length} sub={`In the first ${Math.max(...list.map(r => r.searchedDepth || 0)) || 50} results`} />
        <Stat label="In the first 10" value={list.filter(r => r.current && r.current <= 10).length} sub="Where most people look" />
        <Stat label="Moved since last time" value={<><span className="text-ok">{up} up</span>, <span className={down ? 'text-bad' : ''}>{down} down</span></>} />
      </div>}
      <form className="yt-toolbar" onSubmit={e => { e.preventDefault(); if (k.trim()) void track() }}>
        <input className={`${input} flex-1 min-w-[220px]`} value={k} onChange={e => setK(e.target.value)} placeholder="A search you want your videos to show up for" aria-label="Keyword to track" />
        <button type="submit" className={`btn ${focus}`} disabled={!k.trim()}><Plus size={14} /> Track it</button>
        <button type="button" className={`btn btn-accent ${focus}`} onClick={async () => { await siq('checkRanks'); refreshJobs() }} disabled={job?.status === 'running' || !list.length}><RefreshCw size={14} /> Check now</button>
      </form>
      {msg && <p className="yt-error" role="alert">{msg}</p>}
      <JobLine job={job} />
      {job?.status === 'done' && job.result?.failed > 0 && <p className="yt-error" role="alert">{job.result.failed === 1 ? '1 keyword could not be checked. Its old place is shown.' : `${job.result.failed} keywords could not be checked. Their old places are shown.`}</p>}
      {!list.length ? <EmptyState icon={<Target size={16} />} title="No keywords tracked yet" body="Type a search you want your videos to show up for and press Track it. Then press Check now. After that it is checked every morning at 7:30." />
        : <Panel title="Your place in search" icon={<ListOrdered size={16} />} sub="Number 1 is the top. Lower is better.">
          <div className="yt-table-wrap"><table className="yt-table"><thead><tr><th className={th}>Keyword</th><th className={`${th} yt-num`}>Place now</th><th className={th}>Change</th><th className={th}>History</th><th className={th}>Your video</th><th className={th}><span className="sr-only">Stop tracking</span></th></tr></thead><tbody>{list.map((r: any) => {
            const d = rankDelta(r.current, r.previous), last = r.history[r.history.length - 1], mine = last?.videos?.[0]
            const line = r.history.map((h: any) => h.best == null ? null : -h.best)
            return <tr key={r.keyword}>
              <td className="font-semibold min-w-[160px]">{r.keyword}</td>
              <td className="yt-num">{r.current ? <b className="text-lead">#{r.current}</b> : <span className="text-dim">{r.runs ? `not in first ${r.searchedDepth || 50}` : 'not checked'}</span>}</td>
              <td className="whitespace-nowrap"><Pill tone={d.tone}>{d.text}</Pill></td>
              <td className="min-w-[116px] whitespace-nowrap">{line.filter((x: any) => x != null).length > 1 ? <Spark values={line} label={`Place in search over ${r.runs} checks`} w={100} h={24} /> : <span className="yt-note">{r.runs} {r.runs === 1 ? 'check' : 'checks'}</span>}</td>
              <td className="w-full">{mine ? <div className="yt-video-cell"><YtThumb id={mine.id} /><a className="yt-video-title" href={yt(mine.id)} target="_blank" rel="noreferrer" title={mine.title}>{mine.title}</a></div> : <span className="text-faint">None yet</span>}</td>
              <td><button className={`btn btn-sm btn-ghost btn-icon ${focus}`} title="Stop tracking" aria-label={`Stop tracking ${r.keyword}`} onClick={async () => { await siq('removeRank', { keyword: r.keyword }); reload() }}><X size={14} /></button></td>
            </tr>
          })}</tbody></table></div>
          <Source text={data.source} at={list[0]?.lastAt} />
        </Panel>}
    </div>
  )
}
