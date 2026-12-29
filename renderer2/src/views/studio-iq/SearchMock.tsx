import { useState } from 'react'
import { Image, Search } from 'lucide-react'
import { fmtNum } from '../../lib/youtube'
import { SiqJob, fmtAge, placeOwn, videoIdFrom } from '../../lib/studioIq'
import { focus, input, sel, siq, Source, JobLine, lastJob, Panel } from './shared'

export function SearchMock({ jobs, refreshJobs, seed = '' }: { jobs: SiqJob[]; refreshJobs: () => void; seed?: string }) {
  const [kw, setKw] = useState(seed)
  const [vid, setVid] = useState('')
  const [file, setFile] = useState<{ thumb: string; title: string } | null>(null)
  const [title, setTitle] = useState('')
  const [pos, setPos] = useState(3)
  const [label, setLabel] = useState('')
  const job = label ? lastJob(jobs, 'searchmock', label) : undefined
  const res = job?.status === 'done' ? job.result : null
  const ownCard = file ? { id: 'local-file', title: title || file.title, channel: 'You', views: null, ageDays: 0, duration: null, thumb: file.thumb } : res?.own ? { ...res.own, title: title || res.own.title } : null
  const rows = res ? placeOwn(res.results, ownCard, pos) : []
  const meta = (r: any) => [r.views != null ? fmtNum(r.views) + ' views' : null, r.ageDays != null ? fmtAge(r.ageDays) + ' ago' : null].filter(Boolean).join(' . ')
  const onFile = (f?: File | null) => { if (!f) return; const rd = new FileReader(); rd.onload = () => setFile({ thumb: String(rd.result), title: f.name.replace(/\.[^.]+$/, '') }); rd.readAsDataURL(f) }
  return (
    <Panel title="See your thumbnail in a real search page" icon={<Image size={15} />} sub="See your picture next to the real top videos.">
      <div className="yt-toolbar">
        <input className={`${input} w-[180px] flex-1`} value={kw} onChange={e => setKw(e.target.value)} aria-label="Keyword" placeholder="Keyword" />
        <input className={`${input} w-[200px] flex-1`} value={vid} onChange={e => setVid(e.target.value)} aria-label="Your video link or id" placeholder="Your video link or id" />
        <label className={`btn ${focus}`}>Or pick an image<input type="file" accept="image/*" className="hidden" onChange={e => onFile(e.target.files?.[0])} /></label>
        {file && <button className={`btn btn-ghost ${focus}`} onClick={() => setFile(null)}>Clear image</button>}
        <input className={`${input} w-[220px] flex-1`} value={title} onChange={e => setTitle(e.target.value)} aria-label="Title to show" placeholder="Title to show (optional)" />
        <label className="flex items-center gap-2 text-body text-dim">Place <select className={sel} value={pos} onChange={e => setPos(Number(e.target.value))} aria-label="Position">{[1, 2, 3, 4, 5].map(n => <option key={n} value={n}>{n}</option>)}</select></label>
        <button className={`btn ${focus}`} disabled={!kw.trim() || job?.status === 'running'} onClick={async () => { const id = videoIdFrom(vid) || ''; const l = kw.toLowerCase().trim() + ':' + id; setLabel(l); await siq('searchMock', { keyword: kw, ownVideoId: id }); refreshJobs() }}><Search size={14} /> Show</button>
      </div>
      <JobLine job={job} />
      {res && <div className="grid gap-4 lg:grid-cols-[1fr_auto]">
        <div className="space-y-3 rounded-xl bg-[#0f0f0f] p-3" aria-label="Mock search results">{rows.map((r: any) => <div key={r.id} className={`flex gap-3 ${r.own ? 'outline outline-2 outline-accent rounded-xl' : ''}`}>
          {r.thumb ? <img src={r.thumb} alt="" width={360} height={202} className="rounded-xl object-cover shrink-0" style={{ width: 360, height: 202 }} /> : <div className="rounded-xl bg-white/10 shrink-0" style={{ width: 360, height: 202 }} />}
          <div className="min-w-0 pt-1"><div className="text-[17px] leading-snug text-white line-clamp-2" style={{ fontFamily: 'Roboto, Arial, sans-serif' }}>{r.title}</div><div className="text-[12px] text-[#aaa] mt-1">{meta(r)}</div><div className="text-[12px] text-[#aaa] mt-2">{r.channel}</div></div>
        </div>)}</div>
        <div className="space-y-2 rounded-xl bg-[#0f0f0f] p-2 w-[402px]" aria-label="Mock Up next column">{rows.map((r: any) => <div key={r.id} className={`flex gap-2 ${r.own ? 'outline outline-2 outline-accent rounded-lg' : ''}`}>
          {r.thumb ? <img src={r.thumb} alt="" className="rounded-lg object-cover shrink-0" style={{ width: 168, height: 94 }} /> : <div className="rounded-lg bg-white/10 shrink-0" style={{ width: 168, height: 94 }} />}
          <div className="min-w-0"><div className="text-[14px] leading-tight text-white line-clamp-2" style={{ fontFamily: 'Roboto, Arial, sans-serif' }}>{r.title}</div><div className="text-[12px] text-[#aaa] mt-1 truncate">{r.channel}</div><div className="text-[12px] text-[#aaa]">{meta(r)}</div></div>
        </div>)}</div>
      </div>}
      {res && <Source text={res.source} at={res.at} />}
    </Panel>
  )
}
