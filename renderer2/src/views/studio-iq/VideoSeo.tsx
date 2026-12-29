import React, { useEffect, useState } from 'react'
import { Check, ChevronDown, FileSearch, RefreshCw, Target, Wrench } from 'lucide-react'
import { EmptyState, Pill } from '../../components/ui'
import { openSettingsOn } from '../../components/NeedsSetup'
import { fmtNum } from '../../lib/youtube'
import { SiqStats, SiqJob } from '../../lib/studioIq'
import { focus, siq, Source, Score, Stat, JobLine, lastJob, Panel, Problem, Skel, Loading } from './shared'
import { useSiq } from './hooks'
import { YtThumb } from './thumbs'

const FIRST = 15

// ---------- Video SEO ----------
export function VideoSeo({ jobs, refreshJobs, stats }: { jobs: SiqJob[]; refreshJobs: () => void; stats: SiqStats }) {
  const { data, err, reload } = useSiq<any>('videoSeo', {}, [stats.snapshots])
  const [open, setOpen] = useState('')
  const [more, setMore] = useState(false)
  const [worst, setWorst] = useState(false)
  const job = lastJob(jobs, 'crawl', 'enrich-own')
  useEffect(() => { if (job?.status === 'done') reload() }, [job?.status, reload])
  if (err) return <Problem text={err} onRetry={reload} />
  if (!data) return <Loading label="Loading your videos"><Skel shape="stats" n={3} /><Skel shape="table" /></Loading>
  const missing = data.rows.filter((r: any) => !r.hasMeta).length
  const scored = data.rows.filter((r: any) => r.seo?.score != null)
  const rows = worst ? [...data.rows].sort((a: any, b: any) => (a.seo?.score ?? 999) - (b.seo?.score ?? 999)) : data.rows
  const read = <button className={`btn ${missing ? 'btn-accent' : ''} ${focus}`} onClick={async () => { await siq('enrichOwn'); refreshJobs() }} disabled={job?.status === 'running'}><RefreshCw size={14} /> {missing ? `Read ${missing} new ${missing === 1 ? 'video' : 'videos'}` : 'Read again'}</button>
  const hasChannel = !!(stats.own?.id || stats.own?.handle)
  if (!data.rows.length) return <div className="yt-stack"><EmptyState icon={<FileSearch size={16} />} title="None of your long videos are here yet" body={hasChannel ? 'Press Update numbers at the top. It reads your public videos.' : 'Add your YouTube channel, then press Update numbers at the top.'} action={hasChannel ? undefined : <button className={`btn ${focus}`} onClick={() => openSettingsOn('profile')}>Add my channel</button>} /><JobLine job={job} /></div>
  return (
    <div className="yt-stack">
      <div className="yt-stats">
        <Stat label="Average SEO score" value={scored.length ? <>{Math.round(scored.reduce((s: number, r: any) => s + r.seo.score, 0) / scored.length)}<small className="text-body font-normal text-dim"> of 100</small></> : 'n/a'} sub={`${scored.length} of ${data.rows.length} videos scored`} />
        <Stat label="Well filled in" value={scored.filter((r: any) => r.seo.score >= 60).length} sub="Score 60 or more" />
        <Stat label="Room to improve" value={scored.filter((r: any) => r.seo.score < 60).length} sub="Open one to see what to change" />
      </div>
      <p className="yt-help">This score checks how well the title, description, tags, chapters and thumbnail words are filled in. It does not measure where a video shows up in search. Search rank shows that.</p>
      <JobLine job={job} />
      <Panel title="Your long videos" icon={<FileSearch size={16} />} sub={missing ? `${missing} ${missing === 1 ? 'video has' : 'videos have'} no score yet. Press the button to read ${missing === 1 ? 'its' : 'their'} title, description and tags.` : 'Press a video to see what to change.'}
        right={<><div className="yt-seg" role="group" aria-label="Order"><button type="button" aria-pressed={!worst} onClick={() => setWorst(false)}>Newest</button><button type="button" aria-pressed={worst} onClick={() => setWorst(true)}>Needs work first</button></div>{read}</>}>
        <ul className="divide-y divide-line">{rows.slice(0, more ? undefined : FIRST).map((r: any) => {
          const fixes = (r.seo?.checks || []).filter((c: any) => !c.ok), is = open === r.id
          return (
            <li key={r.id}>
              <button className={`w-full flex items-center gap-4 py-3 text-left ${focus}`} onClick={() => setOpen(is ? '' : r.id)} aria-expanded={is} disabled={!r.seo}>
                <YtThumb id={r.id} className="w-24 shrink-0" />
                <span className="flex-1 min-w-0"><span className="block text-body font-semibold text-ink">{r.title}</span><span className="yt-note block">{fmtNum(r.views)} views. {r.keyword ? `Aiming for "${r.keyword}"` : 'No keyword matched yet'}</span>
                  {fixes.length > 0 && <span className="yt-note block text-dim">To fix: {fixes.map((c: any) => c.id).join(', ')}</span>}</span>
                {r.seo ? <Score value={r.seo.score} name="SEO score" /> : <span className="yt-note">Not read yet</span>}
                <ChevronDown size={16} className={`text-faint shrink-0 ${is ? 'rotate-180' : ''} ${r.seo ? '' : 'invisible'}`} aria-hidden="true" />
              </button>
              {is && r.seo && <div className="pb-4 sm:pl-28 grid gap-3">
                <ul className="grid gap-2 text-body">{[...r.seo.checks].sort((a: any, b: any) => Number(a.ok) - Number(b.ok)).map((c: any) => <li key={c.id} className="flex gap-3 items-start">{c.ok ? <Check size={16} className="text-ok mt-0.5 shrink-0" aria-label="Good" /> : <Wrench size={16} className="text-warn mt-0.5 shrink-0" aria-label="Fix" />}<span className="flex-1"><b className="font-semibold capitalize">{c.id}</b> <span className="text-dim">{c.detail}{c.fix ? `. ${c.fix}` : ''}</span></span><span className="yt-note tabular-nums">{c.pts} of {c.max} points</span></li>)}</ul>
                <TagRanks id={r.id} jobs={jobs} refreshJobs={refreshJobs} />
              </div>}
            </li>)
        })}</ul>
        {rows.length > FIRST && <button className={`btn btn-ghost w-fit ${focus}`} aria-expanded={more} onClick={() => setMore(m => !m)}>{more ? 'Show fewer' : `Show all ${rows.length}`}</button>}
        <Source text={data.source} at={data.at}><p>{data.formula}</p></Source>
      </Panel>
    </div>
  )
}
export function TagRanks({ id, jobs, refreshJobs }: { id: string; jobs: SiqJob[]; refreshJobs: () => void }) {
  const job = lastJob(jobs, 'tagranks', id)
  return (
    <div className="grid gap-2">
      <button className={`btn btn-sm w-fit ${focus}`} onClick={async () => { await siq('tagRanks', { videoId: id }); refreshJobs() }} disabled={job?.status === 'running'} title="Searches YouTube for each tag and looks for this video"><Target size={14} /> See where its tags rank</button>
      <JobLine job={job} />
      {job?.status === 'done' && <div className="flex flex-wrap gap-2">{job.result.tags.map((t: any) => <Pill key={t.tag} tone={t.pos ? 'ok' : 'neutral'} title={t.error || `searched the top ${t.depth}`}>{t.tag}: {t.pos ? '#' + t.pos : 'not in first ' + (t.depth || 50)}</Pill>)}</div>}
    </div>
  )
}
