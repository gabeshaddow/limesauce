import { useState } from 'react'
import { Clock, Coins, Eye, Link2, TrendingUp, Youtube } from 'lucide-react'
import { EmptyState } from '../../components/ui'
import { openSettingsOn } from '../../components/NeedsSetup'
import { FirstRead } from './FirstRead'
import { fmtNum, shortDate } from '../../lib/youtube'
import { SiqStats, subsSince } from '../../lib/studioIq'
import { focus, input, th, siq, Source, Stat, Panel, Problem, Skel, Loading } from './shared'
import { useSiq } from './hooks'
import { VideoTable } from './VideoTable'
import { GrowthCard, LiveCard, Achievements } from './ChannelCards'
import { ChannelAudit } from './YtTools'

const hour = (h: number) => `${h % 12 || 12} ${h < 12 ? 'am' : 'pm'}`
const steady = (v: number | null | undefined) => v == null ? '' : v >= 70 ? 'Very steady gaps' : v >= 35 ? 'Some gaps are longer' : 'Gaps change a lot'

// ---------- My channels ----------
export function MyChannel({ stats, updating = false, onStarted = () => {} }: { stats: SiqStats; updating?: boolean; onStarted?: () => void }) {
  const { data, err, reload } = useSiq<any>('myChannel', {}, [stats.snapshots])
  const [cid, setCid] = useState(''); const [sec, setSec] = useState(''); const [msg, setMsg] = useState('')
  const [an, setAn] = useState<any>(null)
  if (err) return <Problem text={err} onRetry={reload} />
  if (!data) return <Loading label="Loading your channel"><Skel shape="stats" /><Skel shape="panels" n={4} /></Loading>
  const c = data.channel
  if (!c) return <div className="yt-stack">{!stats.videos ? <FirstRead stats={stats} updating={updating} onStarted={onStarted} /> : <EmptyState icon={<Youtube size={16} />} title="Your channel is not here yet" body={stats.own?.id || stats.own?.handle ? 'Press Update numbers at the top. It reads your videos and Shorts.' : 'Add your YouTube channel, then press Update numbers at the top. It reads your public videos and Shorts. No sign-in is needed.'} action={stats.own?.id || stats.own?.handle ? undefined : <button className={`btn ${focus}`} onClick={() => openSettingsOn('profile')}>Add my channel</button>} />}<ChannelAudit /></div>
  const bt = data.bestTime, e = data.earnings, all = data.bestTimeAll
  const growth = c.subsGrowth ? { change: c.subsGrowth.to - c.subsGrowth.from, since: c.subsGrowth.since } : subsSince(c.history)
  return (
    <div className="yt-stack">
      <div className="yt-stats">
        <Stat label="Subscribers" value={c.subscribers != null && c.subscribers < 10000 ? c.subscribers.toLocaleString('en-US') : fmtNum(c.subscribers)} sub={growth ? `${growth.change >= 0 ? '+' : ''}${growth.change} since ${shortDate(growth.since)}` : 'Growth shows after 2 updates'} />
        <Stat label="Views on all videos" value={fmtNum(c.totalViews)} sub={`${c.longs} long, ${c.shorts} Shorts`} />
        <Stat label="Views an hour now" value={c.vphNow == null ? 'n/a' : fmtNum(c.vphNow)} sub={`Measured on ${c.vphVideos} videos`} title={stats.formulas.vph} />
        <Stat label="Normal views, long video" value={fmtNum(c.medianViews)} sub="Half get more, half get fewer" />
        <Stat label="Uploads, last 30 days" value={c.uploadsLast30} sub={c.cadenceDays == null ? '' : `About one every ${c.cadenceDays} ${c.cadenceDays === 1 ? 'day' : 'days'}`} />
        <Stat label="Steady posting" value={<>{c.consistency ?? 'n/a'}{c.consistency != null && <small className="text-body font-normal text-dim"> of 100</small>}</>} sub={steady(c.consistency)} title="100 means the same gap between every upload" />
      </div>
      <div className="yt-two">
        <Panel title="Best time to post" icon={<Clock size={16} />}>
          {bt.topQuartile ? <><p className="text-heading font-semibold">{bt.bestDays.map((d: any) => d.day).join(', ')}<span className="block text-body font-normal text-dim mt-1">around {bt.bestHours.map((h: any) => hour(h.hour)).join(', ')}, {bt.tz.replace('_', ' ')} time{bt.niche && bt.niche !== 'all niches' ? `, for ${bt.niche}` : ''}</span></p>{all?.bestDays && <p className="yt-help">Across every topic: {all.bestDays.map((d: any) => d.day).join(', ')} at {all.bestHours.map((h: any) => hour(h.hour)).join(', ')}.</p>}</> : <p className="yt-help">Needs exact upload times. They arrive each time the numbers update.</p>}
          <Source text={`${bt.topQuartile ? `From ${bt.topQuartile} of the best videos out of ${bt.sample} with an exact upload time. ` : ''}${bt.formula}`} at={bt.at} />
        </Panel>
        <Panel title="What it could be earning" icon={<Coins size={16} />}>
          {e ? <><p className="text-heading font-semibold tabular-nums">${fmtNum(e.lifetime.low)} to ${fmtNum(e.lifetime.high)}<span className="block text-body font-normal text-dim mt-1">in total so far, a rough estimate</span></p>{e.month ? <p className="yt-help tabular-nums">About ${fmtNum(e.month.low)} to ${fmtNum(e.month.high)} a month at {fmtNum(e.viewsPerDay)} views a day.</p> : null}<Source text={e.label} /></> : <p className="yt-help">No data yet.</p>}
        </Panel>
      </div>
      <div className="yt-two">
        <Panel title="Your most viewed" icon={<Eye size={16} />}><VideoTable rows={c.mostViewed} cols={['views', 'multiple', 'age']} max={8} /></Panel>
        <Panel title="Moving fastest now" icon={<TrendingUp size={16} />}>{c.trendingNow.length ? <VideoTable rows={c.trendingNow} cols={['views', 'vph', 'age']} max={8} /> : <p className="yt-help">Needs two readings of each video. Press Update numbers twice, at least 20 minutes apart.</p>}</Panel>
      </div>
      <div className="yt-two"><LiveCard /><GrowthCard title="Your growth per day" /></div>
      <Achievements stats={stats} />
      <ChannelAudit />
      <Panel title="How long people watch" icon={<Link2 size={16} />} sub="Sign in to see this. LimeSauce can only look.">
        {data.analytics.connected ? <>
          <div className="yt-toolbar"><button className={`btn ${focus}`} onClick={async () => setAn(await siq('analytics', { days: 28 }))}>Load last 28 days</button><button className={`btn btn-ghost ${focus}`} onClick={async () => { await siq('oauthDisconnect'); reload() }}>Disconnect</button></div>
          {an && (an.ok ? <><div className="yt-table-wrap"><table className="yt-table tabular-nums"><thead><tr>{an.columns.map((c: string) => <th key={c} className={th}>{c}</th>)}</tr></thead><tbody>{an.rows.map((r: any[]) => <tr key={r[0]}>{r.map((v, i) => <td key={i}>{v}</td>)}</tr>)}</tbody></table></div><Source text={an.source} at={an.at} /></> : <p className="yt-error" role="alert">{an.error}</p>)}
        </> : <>
          {!data.analytics.hasClient ? <>
            <div className="yt-toolbar"><input className={`${input} flex-1 min-w-[260px]`} value={cid} onChange={e => setCid(e.target.value)} placeholder="Client ID (...apps.googleusercontent.com)" aria-label="OAuth client ID" /><input type="password" className={`${input} w-[220px] max-w-full`} value={sec} onChange={e => setSec(e.target.value)} placeholder="Client secret" aria-label="OAuth client secret" /><button className={`btn ${focus}`} disabled={!cid.trim() || !sec.trim()} onClick={async () => { const r = await siq('oauthSetClient', { clientId: cid, clientSecret: sec }); setMsg(r.ok ? 'Saved on this PC.' : r.error); setSec(''); reload() }}>Save</button></div>
            <details className="yt-more"><summary>Where do I get these two?</summary><ol className="list-decimal pl-6 mt-2 text-body text-dim space-y-1"><li>Open Google Cloud and go to APIs and Services.</li><li>Turn on the YouTube Analytics API.</li><li>Under Credentials, make an OAuth client ID of the type Desktop app.</li><li>Paste its ID and secret here, then press Save and Connect.</li></ol></details></>
            : <div><button className={`btn ${focus}`} onClick={async () => { const r = await siq('oauthStart'); setMsg(r.ok ? 'Finish the sign-in in your browser, then open this page again.' : r.error) }}>Connect YouTube Analytics</button></div>}
          {msg && <p className="yt-help" role="status">{msg}</p>}
        </>}
      </Panel>
      <Source text={c.source} at={c.at} />
    </div>
  )
}
