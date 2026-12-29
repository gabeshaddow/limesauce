import { useState } from 'react'
import { Copy, FileText, Smartphone, TrendingUp, X } from 'lucide-react'
import { requestHandoff } from '../../lib/handoff'
import { OPEN_PAGE_EVENT } from '../../lib/kits'
import { EmptyState } from '../../components/ui'
import { fmtNum } from '../../lib/youtube'
import { SiqStats, SiqJob, LENGTH_BUCKETS } from '../../lib/studioIq'
import { focus, input, sel, siq, plain, Source, JobLine, lastJob, Panel, Problem, Skel, Loading } from './shared'
import { useSiq } from './hooks'
import { VideoTable } from './VideoTable'

/** What made an outlier work, as a format the owner can reuse. Text only; nothing is sent anywhere. */
function StealPanel({ job, onClose }: { job?: SiqJob; onClose: () => void }) {
  const r = job?.status === 'done' ? job.result : null
  const toScripts = () => {
    if (!r) return
    requestHandoff({ to: 'scripts', text: [r.brief, r.titles?.length ? 'Title ideas: ' + r.titles.join(' | ') : ''].filter(Boolean).join('\n') })
    window.dispatchEvent(new CustomEvent(OPEN_PAGE_EVENT, { detail: 'youtube?tab=scripts' }))
  }
  return (
    <Panel title={r ? 'What made it work: ' + r.title : 'What made it work'} icon={<TrendingUp size={16} />} data-steal-format aria-live="polite"
      right={<button className={`btn btn-sm btn-ghost btn-icon ${focus}`} onClick={onClose} title="Close" aria-label="Close"><X size={14} /></button>}>
      {!job ? <p className="yt-help">Starting</p> : <JobLine job={job} />}
      {r && <>
        <div className="yt-two">
          <dl className="grid gap-3 text-body">
            <div><dt className="yt-note">How it starts</dt><dd>{r.hook}</dd></div>
            <div><dt className="yt-note">How the title is built</dt><dd>{r.titlePattern}</dd></div>
            {r.length && <div><dt className="yt-note">Length</dt><dd>{r.length}</dd></div>}
            <div><dt className="yt-note">Why it worked</dt><dd className="text-dim">{r.why}</dd></div>
          </dl>
          <div className="grid gap-4">
            {r.structure?.length > 0 && <div><h3 className="yt-sub">In this order</h3><ol className="list-decimal pl-6 mt-1 space-y-1 text-body text-dim">{r.structure.map((s: string, i: number) => <li key={i}>{s}</li>)}</ol></div>}
            {r.titles?.length > 0 && <div><h3 className="yt-sub">Titles you could use</h3><ul className="mt-1 space-y-1 text-body">{r.titles.map((t: string) => <li key={t} className="flex items-center gap-2"><span className="flex-1">{t}</span><button className={`btn btn-sm btn-ghost btn-icon ${focus}`} onClick={() => navigator.clipboard.writeText(t)} title="Copy title" aria-label={`Copy ${t}`}><Copy size={14} /></button></li>)}</ul></div>}
          </div>
        </div>
        <button className={`btn w-fit ${focus}`} onClick={toScripts}><FileText size={14} /> Write a script in this format</button>
        <Source text={r.source} at={r.at} />
      </>}
    </Panel>
  )
}

// ---------- Outliers ----------
export function Outliers({ stats, jobs, refreshJobs }: { stats: SiqStats; jobs: SiqJob[]; refreshJobs: () => void }) {
  const [f, setF] = useState({ niche: '', type: 'long', len: 'any', age: 365, lang: '', minMultiple: 3, sort: 'multiple', breakoutsOnly: false })
  const b = LENGTH_BUCKETS.find(x => x.id === f.len)!
  const args = { niche: f.niche, type: f.type, minDur: b.min, maxDur: b.max, maxAgeDays: f.age, lang: f.lang, minMultiple: f.minMultiple, sort: f.sort, breakoutsOnly: f.breakoutsOnly, limit: 80 }
  const [more, setMore] = useState(false)
  const { data, err, reload } = useSiq<any>('outliers', args, [stats.snapshots])
  const set = (k: string, v: unknown) => setF(s => ({ ...s, [k]: v }))
  const [tt, setTt] = useState('https://www.tiktok.com/@lofigirl')
  const ttJob = lastJob(jobs, 'social', tt)
  const [stealId, setStealId] = useState('')
  const fmtJob = stealId ? lastJob(jobs, 'format', stealId) : undefined
  const steal = async (id: string) => { setStealId(id); window.requestAnimationFrame(() => document.querySelector('[data-steal-format]')?.scrollIntoView({ block: 'center', behavior: 'smooth' })); await siq('stealFormat', { id, niche: f.niche || stats.niches?.[0]?.id || '' }); refreshJobs() }
  return (
    <div className="yt-stack">
      <div className="yt-toolbar" role="group" aria-label="Outlier filters">
        <select className={sel} value={f.niche} onChange={e => set('niche', e.target.value)} aria-label="Niche"><option value="">All topics</option>{(data?.niches || stats.niches.map(n => n.id)).map((n: string) => <option key={n} value={n}>{n}</option>)}</select>
        <select className={sel} value={f.type} onChange={e => set('type', e.target.value)} aria-label="Format"><option value="all">Long and Shorts</option><option value="long">Long only</option><option value="shorts">Shorts only</option></select>
        <select className={sel} value={f.len} onChange={e => set('len', e.target.value)} aria-label="Length">{LENGTH_BUCKETS.map(x => <option key={x.id} value={x.id}>{x.label}</option>)}</select>
        <select className={sel} value={f.age} onChange={e => set('age', Number(e.target.value))} aria-label="Age"><option value={7}>Last 7 days</option><option value={30}>Last 30 days</option><option value={90}>Last 90 days</option><option value={365}>Last year</option><option value={0}>Any age</option></select>
        <select className={sel} value={f.lang} onChange={e => set('lang', e.target.value)} aria-label="Language (from the title)"><option value="">Any language</option>{(data?.langs || []).map((l: string) => <option key={l} value={l}>{l}</option>)}</select>
        <select className={sel} value={f.minMultiple} onChange={e => set('minMultiple', Number(e.target.value))} aria-label="Minimum outlier"><option value={0}>Any number of views</option><option value={2}>2x its channel or more</option><option value={3}>3x its channel or more</option><option value={5}>5x its channel or more</option><option value={10}>10x its channel or more</option></select>
        <select className={sel} value={f.sort} onChange={e => set('sort', e.target.value)} aria-label="Sort"><option value="multiple">Biggest jump first</option><option value="vph">Fastest right now first</option><option value="lifetimeVph">Fastest since upload first</option><option value="views">Most views first</option><option value="newest">Newest first</option></select>
        <label className="yt-check" title={data?.formulas?.breakout || stats.formulas.breakout}><input type="checkbox" checked={f.breakoutsOnly} onChange={e => set('breakoutsOnly', e.target.checked)} /> Breakouts only</label>
      </div>
      {stealId && <StealPanel job={fmtJob} onClose={() => setStealId('')} />}
      {err ? <Problem text={err} onRetry={reload} /> : !data ? <Loading label="Loading outliers"><Skel shape="table" /></Loading> : !data.rows.length
        ? <EmptyState icon={<TrendingUp size={16} />} title="Nothing matches these filters" body={`There are ${fmtNum(stats.videos)} videos saved on this PC. Try a longer time, a lower jump or any length. Update numbers at the top adds new ones.`} />
        : <Panel title={`${data.total.toLocaleString('en-US')} videos beat their channel`} icon={<TrendingUp size={16} />} sub="Press Why it worked to learn from it." right={<button className={`btn ${focus}`} onClick={async () => { const r = await siq('exportCsv', args); if (!r?.ok) return; const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([r.csv], { type: 'text/csv' })); a.download = r.filename; a.click(); URL.revokeObjectURL(a.href) }}>Save as a spreadsheet</button>}>
          <VideoTable rows={data.rows} cols={['channel', 'subs', 'views', 'multiple', 'vph', 'pct', 'age', 'length']} max={more ? 80 : 20} rowAction={{ label: 'Why it worked', run: r => steal(r.id) }} />
          {data.rows.length > 20 && <button className={`btn btn-ghost w-fit ${focus}`} aria-expanded={more} onClick={() => setMore(m => !m)}>{more ? 'Show fewer' : `Show the first ${data.rows.length}`}</button>}
          <Source text={data.source} at={data.at}>{Object.values(data.formulas || {}).map((t: any) => <p key={t}>{plain(t)}</p>)}</Source>
        </Panel>}
      <Panel title="TikTok too" icon={<Smartphone size={16} />} sub="Paste a TikTok profile to see its best videos.">
        <div className="yt-toolbar"><input className={`${input} flex-1 min-w-[260px]`} value={tt} onChange={e => setTt(e.target.value)} aria-label="TikTok profile link" /><button className={`btn ${focus}`} onClick={async () => { await siq('social', { url: tt }); refreshJobs() }} disabled={ttJob?.status === 'running'}>Find outliers</button></div>
        <JobLine job={ttJob} />
        {ttJob?.status === 'done' && <><div className="yt-table-wrap"><table className="yt-table"><tbody>{ttJob.result.rows.slice(0, 10).map((r: any) => <tr key={r.id}><td className="w-full"><a className="yt-video-title" href={r.url} target="_blank" rel="noreferrer">{r.title || '(no caption)'}</a></td><td className="yt-num">{fmtNum(r.views)} views</td><td className="yt-num">{r.multiple}x</td></tr>)}</tbody></table></div><Source text={ttJob.result.source} at={ttJob.result.at} /></>}
        <p className="yt-note">Instagram profiles need a login to read, so they do not work here.</p>
      </Panel>
    </div>
  )
}
