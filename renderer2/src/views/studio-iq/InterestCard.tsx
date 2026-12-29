import { useEffect, useState } from 'react'
import { Loader2, RefreshCw, TrendingUp } from 'lucide-react'
import { monthlyInterest } from '../../lib/studioIq'
import { focus, Panel, Source, runJob } from './shared'

export function InterestCard({ keyword }: { keyword: string }) {
  const [d, setD] = useState<any>(null); const [busy, setBusy] = useState(false); const [err, setErr] = useState('')
  useEffect(() => { setD(null); setErr('') }, [keyword])
  const load = async (refresh = false) => { setBusy(true); setErr(''); try { setD(await runJob('interest', { keyword, refresh })) } catch (e: any) { setErr(String(e?.message || e)) } setBusy(false) }
  const bars = d ? monthlyInterest(d.points, 24) : []
  const s = d?.summary
  return (
    <Panel title="Is interest going up or down?" icon={<TrendingUp size={16} />} sub="How much people looked for this. From Google Trends."
      right={<button className={`btn ${focus}`} disabled={busy || !keyword} onClick={() => load(!!d)}>{busy ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />} {d ? 'Read again' : 'Read Google Trends'}</button>}>
      {err && <p className="yt-error" role="alert">{err}</p>}
      {d && <>
        <div className="yt-bars" role="img" aria-label="Search interest by month, last 24 months (bars scaled to the busiest month shown)">{bars.map(b => <div key={b.month} title={`${b.month}: ${b.value} of 100`}><i style={{ height: `${Math.max(2, b.value / Math.max(1, ...bars.map(x => x.value)) * 88)}px` }} /></div>)}</div>
        <div className="flex justify-between yt-note"><span>{bars[0]?.month}</span><span>{bars[bars.length - 1]?.month}</span></div>
        {s && <p className="text-body">Last 3 months: <b>{s.last3Months}</b> of 100 ({s.direction}{s.changeVsPrevious != null ? `, ${s.changeVsPrevious >= 0 ? '+' : ''}${s.changeVsPrevious}% on the 3 months before` : ''}{s.changeVsLastYear != null ? `, ${s.changeVsLastYear >= 0 ? '+' : ''}${s.changeVsLastYear}% on a year ago` : ''}). Busiest week {s.peak?.week}. Best months: {(s.bestMonths || []).join(', ')}.</p>}
        {d.rising?.length > 0 && <div className="flex flex-wrap items-center gap-2"><span className="yt-note">Rising searches</span>{d.rising.slice(0, 8).map((r: any) => <span key={r.query} className="yt-chip">{r.query} <b className="text-ok">{r.value}</b></span>)}</div>}
        {d.top?.length > 0 && <p className="text-body text-dim">People also search: {d.top.slice(0, 8).map((r: any) => r.query).join(', ')}</p>}
        <Source text={`${d.source}. ${d.scale}`} at={d.at} />
      </>}
      {!d && <p className="yt-note">Nothing is read until you press the button. 100 means the busiest week. It takes about 10 seconds and is kept for 3 days.</p>}
    </Panel>
  )
}
