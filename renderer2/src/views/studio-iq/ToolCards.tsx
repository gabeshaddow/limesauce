import { useState } from 'react'
import { Copy, Film, Gauge, Loader2, Search } from 'lucide-react'
import { fmtNum } from '../../lib/youtube'
import { videoIdFrom } from '../../lib/studioIq'
import { focus, input, siq, Source, Stat, runJob, Panel } from './shared'

// ---------- Tools ----------
export function WatchCard() {
  const [link, setLink] = useState(''); const [d, setD] = useState<any>(null); const [busy, setBusy] = useState(false); const [err, setErr] = useState('')
  const go = async () => { const id = videoIdFrom(link); if (!id) { setErr('Paste a YouTube link or video id.'); return } setBusy(true); setErr(''); try { setD(await runJob('watch', { videoId: id })) } catch (e: any) { setErr(String(e?.message || e)) } setBusy(false) }
  const m = d?.metrics
  return (
    <Panel title="Check the first 60 seconds" icon={<Gauge size={16} />} sub="Find slow bits at the start and fix them.">
      <div className="flex gap-2"><input className={`${input} flex-1`} value={link} onChange={e => setLink(e.target.value)} placeholder="YouTube link or video id (yours or a competitor's)" aria-label="Video to watch" /><button className={`btn ${focus}`} disabled={busy || !link.trim()} onClick={go}>{busy ? <Loader2 size={14} className="spin" /> : <Search size={14} />} Watch</button></div>
      {err && <p className="yt-error" role="alert">{err}</p>}
      {d && m && <>
        <p className="text-body font-semibold">{d.title} <span className="text-faint font-normal">{d.channel}, {fmtNum(d.views)} views</span></p>
        <div className="yt-stats">
          <Stat label="Hook score" value={<span className={m.hookScore >= 70 ? 'text-ok' : m.hookScore >= 45 ? 'text-warn' : 'text-bad'}>{m.hookScore}</span>} sub={m.kind} title={m.formula} />
          <Stat label="Shot changes" value={m.cuts} sub={`first at ${m.firstCut ?? 'none'} s, ${m.cutsPerMin}/min`} />
          <Stat label="First words" value={m.speechStart == null ? 'none' : m.speechStart + ' s'} sub={`${m.captionLines} caption lines`} />
          <Stat label="Loudness" value={m.volume?.meanDb == null ? 'n/a' : m.volume.meanDb + ' dB'} sub={`silent start ${m.silentStartSec} s`} />
        </div>
        {m.risks.length > 0 && <ul className="text-body space-y-1">{m.risks.map((r: any, i: number) => <li key={i}><span className="text-warn">{r.t} s, {r.rule}:</span> {r.why}</li>)}</ul>}
        {d.frames?.some((f: any) => f.description) && <div className="text-body text-dim space-y-1">{d.frames.map((f: any) => f.description && <p key={f.at}><span className="text-faint">Frame at {f.at} s:</span> {f.description}</p>)}</div>}
        {d.verdict && <div className="text-body space-y-1"><p><b>Hook:</b> {d.verdict.hook}</p>{d.verdict.fixes?.length > 0 && <ol className="list-decimal pl-6 space-y-1">{d.verdict.fixes.map((f: string) => <li key={f}>{f}</li>)}</ol>}</div>}
        <Source text={`${d.source}. Vision: ${d.vision}. ${m.formula}`} at={d.at} />
      </>}
      {!d && <Source text="Reads only the opening (360p) and YouTube's captions, measures cuts, silences and loudness, describes two frames with the vision model on this PC and asks the chat model on this PC for fixes. These are rules, not a retention model: retention data is private to each channel." />}
    </Panel>
  )
}

export function BrollCard() {
  const [q, setQ] = useState(''); const [d, setD] = useState<any>(null); const [busy, setBusy] = useState(false); const [msg, setMsg] = useState('')
  const find = async () => { setBusy(true); setD(await siq('broll', { q, limit: 12 })); setBusy(false) }
  return (
    <Panel title="Find a clip you already have" icon={<Film size={16} />} sub="Search your own pictures and videos.">
      <div className="flex gap-2"><input className={`${input} flex-1`} value={q} onChange={e => setQ(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && q.trim()) find() }} placeholder="What should be on screen" aria-label="What should be on screen" /><button className={`btn ${focus}`} disabled={busy || !q.trim()} onClick={find}><Search size={14} /> Find</button></div>
      {d?.ok && <>
        {d.hits.length ? <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">{d.hits.map((h: any) => (
          <div key={h.file} className="rounded-xl border border-line overflow-hidden min-w-0">
            {h.kind === 'image' ? <img src={h.url} alt="" title={h.caption} className="w-full object-cover bg-elevated block" style={{ height: 96 }} onError={e => { (e.target as HTMLImageElement).style.visibility = 'hidden' }} /> : <div className="w-full bg-elevated grid place-items-center text-caption text-faint" style={{ height: 96 }}>video</div>}
            <div className="p-2 space-y-1"><p className="text-caption line-clamp-2" title={h.caption}>{h.caption}</p><div className="flex items-center gap-1"><span className="yt-note flex-1 truncate" title={`Found from its ${h.captionFrom}`}>{h.score}% match</span><button className={`btn btn-sm btn-ghost btn-icon ${focus}`} title="Copy file path" aria-label="Copy file path" onClick={() => { navigator.clipboard?.writeText(h.file); setMsg('Path copied.') }}><Copy size={14} /></button></div></div>
          </div>))}</div> : <p className="yt-help">Nothing in your media matches those words.</p>}
        <div className="flex items-start gap-3 flex-wrap"><Source text={`${d.source}. ${d.library} files (${Object.entries(d.byCaption || {}).map(([k, n]) => `${n} by ${k}`).join(', ')})`} at={d.at} />{(d.byCaption?.name || 0) > 0 && <button className={`btn btn-sm btn-ghost ${focus}`} onClick={async () => { await siq('brollDescribe', { max: 12 }); setMsg('Describing up to 12 unnamed files with the vision model on this PC (waits while the graphics card is busy).') }}>Describe unnamed files</button>}{msg && <span className="yt-note" role="status">{msg}</span>}</div>
      </>}
      {d && !d.ok && <p className="yt-error">{d.error}</p>}
    </Panel>
  )
}
