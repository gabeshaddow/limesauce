import { useCallback, useState } from 'react'
import { useVisibleEffect } from '../../lib/visibility'
import { Activity, Award, Loader2, RefreshCw, TrendingUp } from 'lucide-react'
import { fmtNum } from '../../lib/youtube'
import { SiqStats, perDay } from '../../lib/studioIq'
import { focus, th, yt, Source, Stat, runJob, Panel, Problem, Skel } from './shared'
import { useSiq } from './hooks'

export function GrowthCard({ id, title = 'Growth per day' }: { id?: string; title?: string }) {
  const { data, err, reload } = useSiq<any>('growth', id ? { id } : {}, [id])
  if (err) return <Problem text={err} onRetry={reload} />
  if (!data) return <Skel shape="panels" n={1} />
  return (
    <Panel title={title} icon={<TrendingUp size={16} />}>
      <div className="yt-stats">
        <Stat label="Subscribers" value={perDay(data.subsPerDay)} sub={data.subs ? `${fmtNum(data.subs.from)} to ${fmtNum(data.subs.to)}` : ''} title={data.formula} />
        <Stat label="Views gained" value={perDay(data.viewsPerDay)} sub={`over ${Math.round(data.spanHours / 24) || 1} ${Math.round(data.spanHours / 24) > 1 ? 'days' : 'day'}`} title={data.formula} />
        <Stat label="Times read" value={data.readings} sub={data.since ? `since ${data.since.slice(0, 10)}` : ''} />
      </div>
      {data.days.length > 1 && <details className="yt-more"><summary>Day by day, last {Math.min(14, data.days.length)} days</summary><div className="yt-table-wrap mt-3"><table className="yt-table"><thead><tr><th className={th}>Day</th><th className={`${th} yt-num`}>Subscribers</th><th className={`${th} yt-num`}>Change</th><th className={`${th} yt-num`}>Views gained</th><th className={`${th} yt-num`}>Videos measured</th></tr></thead>
        <tbody>{data.days.slice(-14).map((d: any) => <tr key={d.day}><td className="whitespace-nowrap">{d.day}</td><td className="yt-num">{fmtNum(d.subscribers)}</td><td className="yt-num">{d.subsChange == null ? '' : (d.subsChange > 0 ? '+' : '') + d.subsChange}</td><td className="yt-num">{d.viewsGained == null ? '' : fmtNum(d.viewsGained)}</td><td className="yt-num text-dim">{d.videosMeasured ?? ''}</td></tr>)}</tbody></table></div></details>}
      <Source text={`${data.source}. ${data.note} ${data.formula || ''}`} at={data.at} />
    </Panel>
  )
}

export function LiveCard() {
  const [d, setD] = useState<any>(null); const [busy, setBusy] = useState(false); const [err, setErr] = useState(''); const [auto, setAuto] = useState(false)
  const check = useCallback(async () => { setBusy(true); setErr(''); try { setD(await runJob('live', {})) } catch (e: any) { setErr(String(e?.message || e)) } setBusy(false) }, [])
  useVisibleEffect(() => { if (!auto) return; const t = setInterval(check, 10 * 60000); return () => clearInterval(t) }, [auto, check])
  return (
    <Panel title="Live views" icon={<Activity size={16} />} sub="See the views of your newest videos right now."
      right={<button className={`btn ${focus}`} disabled={busy} onClick={check}>{busy ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />} Check now</button>}>
      <label className="yt-check w-fit"><input type="checkbox" checked={auto} onChange={e => setAuto(e.target.checked)} /> Check every 10 minutes while this page is open</label>
      {err && <p className="yt-error" role="alert">{err}</p>}
      {d && <><div className="yt-table-wrap"><table className="yt-table"><thead><tr><th className={th}>Video</th><th className={`${th} yt-num`}>Views</th><th className={`${th} yt-num`}>An hour, now</th><th className={`${th} yt-num`}>An hour, since upload</th><th className={th}>Count from</th></tr></thead>
        <tbody>{d.videos.slice(0, 10).map((x: any) => <tr key={x.id}><td className="w-full"><a className="yt-video-title" href={yt(x.id)} target="_blank" rel="noreferrer">{x.title}</a>{x.upcoming && <span className="yt-note"> (premiere)</span>}</td><td className="yt-num">{fmtNum(x.views)}</td><td className="yt-num" title={x.since ? `since ${x.minutes} min ago` : 'needs a reading 10+ minutes older'}>{x.vph == null ? 'n/a' : fmtNum(x.vph)}</td><td className="yt-num">{x.lifetimeVph == null ? 'n/a' : fmtNum(x.lifetimeVph)}</td><td className="text-dim whitespace-nowrap">{x.countFrom}</td></tr>)}</tbody></table></div>
        <Source text={`${d.source}. ${d.note}`} at={d.at} /></>}
    </Panel>
  )
}

export function Achievements({ stats }: { stats: SiqStats }) {
  const { data, err, reload } = useSiq<any>('achievements', {}, [stats.snapshots])
  if (err) return <Problem text={err} onRetry={reload} />
  if (!data) return <Skel shape="panels" n={1} />
  const done = data.achievements.filter((a: any) => a.reached), next = data.achievements.filter((a: any) => !a.reached)
  return (
    <Panel title="Milestones" icon={<Award size={16} />} sub={`${done.length} reached so far. These are next.`}>
      {next.length > 0 && <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{next.map((a: any) => <div key={a.id} className="yt-tile"><div className="flex justify-between gap-2 text-body"><b className="font-semibold">{a.label}</b><span className="text-dim tabular-nums">{a.progress ?? 0}%</span></div><div className="h-1.5 rounded-full bg-elevated overflow-hidden my-2" role="progressbar" aria-valuenow={a.progress ?? 0} aria-valuemin={0} aria-valuemax={100} aria-label={a.label}><div className="h-full rounded-full" style={{ width: (a.progress ?? 0) + '%', background: 'var(--viz-bar)' }} /></div><div className="yt-note">{a.detail}</div></div>)}</div>}
      <details className="yt-more"><summary>See the {done.length} you reached</summary><div className="flex flex-wrap gap-2 mt-3">{done.map((a: any) => <span key={a.id} title={a.detail} className="yt-chip">{a.label}{a.at && !a.before ? `, ${a.at.slice(0, 10)}` : ''}</span>)}</div></details>
      <Source text={data.source + (data.historyStart ? `; our history starts ${data.historyStart.slice(0, 10)}` : '')} at={data.at} />
    </Panel>
  )
}
