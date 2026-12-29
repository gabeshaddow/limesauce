import React, { useEffect, useState } from 'react'
import { Copy, ExternalLink, Hand, HelpCircle, MessageSquare, MessagesSquare, Reply, ThumbsDown } from 'lucide-react'
import { EmptyState } from '../../components/ui'
import { CommentTopics } from '../../components/CommentTopics'
import { SiqJob, sentimentShares } from '../../lib/studioIq'
import { focus, siq, Source, JobLine, lastJob, Panel, Problem, Skel, Loading } from './shared'
import { useSiq } from './hooks'

// ---------- Comments ----------
export function Quote({ c }: { c: any }) {
  return <li className="text-body leading-relaxed"><span className="text-ink">"{c.text}"</span> <span className="yt-note">{c.author}{c.likes ? `, ${c.likes} likes` : ''}{c.videoTitle ? `, on ${c.videoTitle}` : ''}</span>{c.url && <a className="ml-1 inline-grid size-6 -my-1 place-items-center align-middle text-faint hover:text-accent" href={c.url} target="_blank" rel="noreferrer" title="Open the comment on YouTube" aria-label="Open the comment on YouTube"><ExternalLink size={12} className="inline" /></a>}</li>
}
function QuoteList({ title, icon, sub, list, none }: { title: string; icon: React.ReactNode; sub?: string; list: any[]; none?: string }) {
  const [more, setMore] = useState(false)
  return <Panel title={title} icon={icon} sub={sub}>{list?.length ? <><ul className="space-y-3">{list.slice(0, more ? undefined : 5).map((c: any) => <Quote key={c.id} c={c} />)}</ul>{list.length > 5 && <button className={`btn btn-sm btn-ghost w-fit ${focus}`} aria-expanded={more} onClick={() => setMore(m => !m)}>{more ? 'Show fewer' : `Show all ${list.length}`}</button>}</> : <p className="yt-help">{none}</p>}</Panel>
}
export function CommentReport({ r }: { r: any }) {
  const sh = sentimentShares(r.sentiment)
  return (
    <div className="yt-stack">
      <Panel title="How people feel" icon={<MessagesSquare size={16} />} sub={`${r.analysed} comments from ${r.videos?.length || 0} videos.`}>
        {r.summary && <p className="text-body leading-relaxed">{r.summary}</p>}
        <div>
          <div className="flex h-3 gap-0.5 rounded-full overflow-hidden" role="img" aria-label={`Sentiment: ${sh.positive}% positive, ${sh.neutral}% neutral, ${sh.negative}% negative`}><div className="bg-ok" style={{ width: sh.positive + '%' }} /><div style={{ width: sh.neutral + '%', background: 'var(--viz-bar-dim)' }} /><div className="bg-bad" style={{ width: sh.negative + '%' }} /></div>
          <p className="flex flex-wrap gap-x-6 gap-y-1 text-body mt-2"><span><b className="text-ok">{sh.positive}%</b> happy</span><span><b>{sh.neutral}%</b> neither</span><span><b className="text-bad">{sh.negative}%</b> unhappy</span></p>
        </div>
        {r.fetchErrors?.length > 0 && <p className="yt-help">{r.fetchErrors.length} {r.fetchErrors.length === 1 ? 'video' : 'videos'} could not be read: {r.fetchErrors[0].error}</p>}
        <Source text={`${r.comments} comments read, ${r.analysed} analysed. Method: ${r.method}. ${r.source}`} at={r.at} />
      </Panel>
      {(r.themes || []).length > 0 && <div className="yt-group-head"><h2>What they talk about</h2></div>}
      <div className="yt-two">{(r.themes || []).map((t: any) => <Panel key={t.name} title={t.name} sub={t.summary} right={String(r.method || '').startsWith('keyword') && t.count ? <span className="yt-note tabular-nums">{t.count} comments</span> : undefined}><ul className="space-y-3">{t.quotes.slice(0, 3).map((c: any) => <Quote key={c.id} c={c} />)}</ul></Panel>)}</div>
      <div className="yt-two">
        <QuoteList title="Questions they ask" icon={<HelpCircle size={16} />} sub="Each one could be a video." list={r.questions} none="None found." />
        <QuoteList title="Things they ask for" icon={<Hand size={16} />} list={r.requests} none="None found." />
        {r.negative?.length > 0 && <QuoteList title="What they did not like" icon={<ThumbsDown size={16} />} list={r.negative} />}
      </div>
    </div>
  )
}
export function Comments({ jobs, refreshJobs, onWriteScript }: { jobs: SiqJob[]; refreshJobs: () => void; onWriteScript: () => void }) {
  const { data, err, reload } = useSiq<any>('commentReports')
  const [scope, setScope] = useState<'own' | 'outliers' | 'several'>('own')
  const [copied, setCopied] = useState('')
  const job = lastJob(jobs, 'comments', scope)
  const rjob = lastJob(jobs, 'replies', 'own')
  useEffect(() => { if (job?.status === 'done' || rjob?.status === 'done') reload() }, [job?.status, rjob?.status, reload])
  const reports: any[] = data?.reports || []
  const rep = reports.find(r => r.scope === scope)
  const replies = reports.find(r => r.scope === 'replies')
  return (
    <div className="yt-stack">
      <div className="yt-toolbar">
        <div role="group" aria-label="Whose comments" className="yt-seg">{(['own', 'outliers', 'several'] as const).map(s => <button key={s} type="button" aria-pressed={scope === s} onClick={() => setScope(s)}>{s === 'own' ? 'My videos' : s === 'outliers' ? 'Competitors\' best videos' : 'Pick videos'}</button>)}</div>
        {scope !== 'several' && <button className={`btn btn-accent ${focus}`} disabled={job?.status === 'running'} onClick={async () => { await siq('commentAnalysis', { scope }); refreshJobs() }}><MessageSquare size={14} /> {rep ? 'Read them again' : 'Read the comments'}</button>}
      </div>
      {scope === 'several' ? <CommentTopics onWriteScript={onWriteScript} /> : <>
      <JobLine job={job} />
      {err ? <Problem text={err} onRetry={reload} /> : !data ? <Loading label="Loading comments"><Skel shape="panels" n={4} /></Loading> : rep ? <CommentReport r={rep} /> : <EmptyState icon={<MessageSquare size={16} />} title="No comments read yet" body={scope === 'own' ? 'Press Read the comments. It reads your 10 videos with the most comments and groups what people say.' : 'Press Read the comments. It reads 5 videos that did at least 3 times better than their channel in the last year.'} />}
      </>}
      <Panel title="Ideas for answers" icon={<Reply size={16} />} sub="Answers you can copy. LimeSauce never posts them for you."
        right={<button className={`btn ${focus}`} disabled={rjob?.status === 'running'} onClick={async () => { await siq('commentReplies', {}); refreshJobs() }}>{replies?.drafts?.length ? 'Write new answers' : 'Write answers'}</button>}>
        <JobLine job={rjob} />
        {replies?.drafts?.length ? <ul className="yt-two">{replies.drafts.map((d: any) => <li key={d.comment.id} className="yt-tile space-y-2"><ul><Quote c={d.comment} /></ul><div className="flex items-start gap-3"><p className="flex-1 pl-3 border-l-2 border-accent text-body">{d.reply}</p><button className={`btn btn-sm ${focus}`} onClick={() => { navigator.clipboard.writeText(d.reply); setCopied(d.comment.id) }} aria-label="Copy reply"><Copy size={14} /> {copied === d.comment.id ? 'Copied' : 'Copy'}</button></div></li>)}</ul>
          : (rjob?.status === 'done' && rjob.result?.note) || replies?.note ? <p className="yt-help" role="status">{(rjob?.status === 'done' && rjob.result?.note) || replies.note}</p> : null}
        {replies && <Source text={replies.source} at={replies.at} />}
      </Panel>
    </div>
  )
}
