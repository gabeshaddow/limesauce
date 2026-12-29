import { useState } from 'react'
import { Plus, Table2, X } from 'lucide-react'
import { EmptyState, Pill } from '../../components/ui'
import { fmtNum } from '../../lib/youtube'
import { SiqStats, fmtDur, perDay, subsSince } from '../../lib/studioIq'
import { focus, input, th, siq, plain, Source, Panel, Problem, Skel, Loading, Spark } from './shared'
import { useSiq } from './hooks'
import { VideoTable } from './VideoTable'

// ---------- Competitors ----------
export function ChannelCard({ c }: { c: any }) {
  const subs = (c.history || []).map((h: any) => h.subscribers)
  return (
    <Panel title={<a className="yt-link" href={'https://www.youtube.com/channel/' + c.id} target="_blank" rel="noreferrer">{c.name}</a>}
      right={<>
        <span className="text-body text-dim">{fmtNum(c.subscribers)} subscribers</span>
        {c.subsGrowth && <Pill tone={c.subsGrowth.to >= c.subsGrowth.from ? 'ok' : 'bad'} title={`since ${c.subsGrowth.since}`}>{c.subsGrowth.to - c.subsGrowth.from >= 0 ? '+' : ''}{fmtNum(c.subsGrowth.to - c.subsGrowth.from)}</Pill>}
        <Spark values={subs} label="Subscriber history" w={80} h={20} />
      </>}>
      {c.newUploads.length > 0 && <div className="space-y-2"><h3 className="yt-sub">New in the last 2 weeks</h3><VideoTable rows={c.newUploads} cols={['views', 'multiple', 'vph', 'age', 'length']} max={5} /></div>}
      <div className="space-y-2"><h3 className="yt-sub">What works best for them</h3><VideoTable rows={c.best} cols={['views', 'multiple', 'vph', 'age', 'length']} max={5} /></div>
      <Source text={c.source} at={c.at} />
    </Panel>
  )
}
export function GrowthCell({ id }: { id: string }) {
  const { data } = useSiq<any>('growth', { id }, [id])
  return <td className="yt-num text-dim" title={data ? `views ${perDay(data.viewsPerDay)}, ${data.readings} readings over ${data.spanHours} h` : ''}>{data ? perDay(data.subsPerDay) : ''}</td>
}

export function Competitors({ stats }: { stats: SiqStats }) {
  const { data, err, reload } = useSiq<any>('competitors', {}, [stats.snapshots])
  const [id, setId] = useState('')
  const [msg, setMsg] = useState('')
  if (err) return <Problem text={err} onRetry={reload} />
  if (!data) return <Loading label="Loading competitors"><Skel shape="table" /><Skel shape="panels" n={4} /></Loading>
  const rows = [data.own, ...data.channels].filter(Boolean)
  const add = async () => { const r = await siq('addCompetitor', { id: id.trim() }); setMsg(r.ok ? 'Added. Press Update numbers to read its videos.' : r.error); if (r.ok) { setId(''); reload() } }
  return (
    <div className="yt-stack">
      <Panel title="Side by side" icon={<Table2 size={16} />} sub={data.own ? 'You are in the first row.' : undefined}>
        <div className="yt-table-wrap"><table className="yt-table">
          <thead><tr><th className={th}>Channel</th><th className={`${th} yt-num`}>Subscribers</th><th className={`${th} yt-num`}>Growth</th><th className={`${th} yt-num`} title="Measured from our daily readings">A day</th><th className={`${th} yt-num`} title="The middle one of its long videos">Normal views</th><th className={`${th} yt-num`}>Views an hour</th><th className={`${th} yt-num`}>Uploads, 30 days</th><th className={`${th} yt-num`}>Posts every</th><th className={`${th} yt-num`} title="100 = very regular gaps between uploads">Steady</th><th className={`${th} yt-num`}>Normal length</th><th className={th}><span className="sr-only">Stop tracking</span></th></tr></thead>
          <tbody>{rows.map((c: any) => (
            <tr key={c.id}>
              <td className="font-semibold whitespace-nowrap">{c.name}{c.role === 'own' && <span className="text-accent font-normal"> (you)</span>}</td>
              <td className="yt-num">{fmtNum(c.subscribers)}</td>
              <td className="yt-num text-dim">{(() => { const g = c.subsGrowth || subsSince(c.history); return g ? <span title={`since ${g.since.slice(0, 10)}`}>{g.to - g.from >= 0 ? '+' : ''}{fmtNum(g.to - g.from)}</span> : 'n/a' })()}</td>
              <GrowthCell id={c.id} />
              <td className="yt-num">{fmtNum(c.medianViews)}</td>
              <td className="yt-num">{c.vphNow == null ? 'n/a' : fmtNum(c.vphNow)}</td>
              <td className="yt-num">{c.uploadsLast30}</td>
              <td className="yt-num">{c.cadenceDays == null ? 'n/a' : c.cadenceDays + ' d'}</td>
              <td className="yt-num">{c.consistency ?? 'n/a'}</td>
              <td className="yt-num">{fmtDur(c.medianLengthSec)}</td>
              <td>{c.role === 'competitor' && <button className={`btn btn-sm btn-ghost btn-icon ${focus}`} title="Stop tracking" aria-label={`Stop tracking ${c.name}`} onClick={async () => { await siq('removeCompetitor', { id: c.id }); reload() }}><X size={14} /></button>}</td>
            </tr>))}</tbody>
        </table></div>
        <Source text="Read from the numbers saved on this PC. Growth needs two updates." at={data.at}><p>{plain(stats.formulas.vph)}</p></Source>
      </Panel>
      {!data.channels.length && <EmptyState title="No competitors yet" body="Add a channel that makes videos like yours. Paste its channel id below and press Track." />}
      <div className="yt-toolbar"><input className={`${input} w-[320px] max-w-full`} value={id} onChange={e => setId(e.target.value)} placeholder="Channel id, it starts with UC" aria-label="Competitor channel id" /><button className={`btn ${focus}`} onClick={add} disabled={!id.trim()}><Plus size={14} /> Track this channel</button><span className="yt-note" role="status">{msg || 'On the channel page: More, Share channel, Copy channel ID.'}</span></div>
      <div className="yt-two" data-wide>{data.channels.map((c: any) => <ChannelCard key={c.id} c={c} />)}</div>
    </div>
  )
}
