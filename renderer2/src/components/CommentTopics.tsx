// YouTube > Comments > Several videos (upgrade 13): pick 5 to 10 videos (Studio IQ outliers or pasted links),
// read their public comments (yt-dlp, capped, rate-limited), let the local 27B group them into the topics
// people ask for, ranked by rules against the owner's findings and his own channel results. "Write a script" opens
// the Script tool prefilled. Every quote is a real comment; nothing is posted.
import React, { useEffect, useState } from 'react'
import { AlertTriangle, ExternalLink, FileText, Loader2, MessageSquare, RefreshCw } from 'lucide-react'
import { EmptyState, Pill } from './ui'
import { requestHandoff } from '../lib/handoff'
import { commentTopics, waitTask, idsFromText, nicheFor, CtReport, Pickable } from '../lib/researchTools'

const focus = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent'
const input = `input ${focus}`

export function CommentTopics({ onWriteScript }: { onWriteScript: () => void }) {
  const [rows, setRows] = useState<Pickable[] | null>(null)
  const [picked, setPicked] = useState<string[]>([])
  const [links, setLinks] = useState('')
  const [cap, setCap] = useState(150)
  const [busy, setBusy] = useState(false)
  const [step, setStep] = useState('')
  const [err, setErr] = useState('')
  const [rep, setRep] = useState<CtReport | null>(null)
  useEffect(() => { commentTopics.list().then(r => { if (r.ok && r.reports?.length) setRep(r.reports[0]); else if (!r.ok) setErr(r.locked ? 'Unlock LimeSauce to read comments.' : (r.error || '')) }) }, [])
  const ids = [...new Set([...picked, ...idsFromText(links)])].slice(0, 10)
  const go = async () => {
    if (busy) return
    setBusy(true); setErr(''); setStep('Starting')
    try {
      const r = await commentTopics.research({ videos: picked, links, maxPerVideo: cap })
      if (!r.ok || !r.taskId) { setErr(r.error || 'Could not start.'); return }
      const t = await waitTask(commentTopics.task, r.taskId, setStep)
      if (t.status === 'done' && t.result?.report) setRep(t.result.report)
      else setErr(t.error || 'It stopped.')
    } finally { setBusy(false); setStep('') }
  }
  const writeScript = (name: string, niche: string) => { requestHandoff({ to: 'scripts', text: name, settings: { niche } }); onWriteScript() }
  return (
    <div className="space-y-4">
      <p className="text-body text-dim max-w-[84ch]">Pick 5 to 10 videos. Their public comments are read with yt-dlp (logged out, up to {cap} each, one request a second), the local chat model groups what people ask for, and each topic is ranked against your findings and your channel's best videos. Nothing is posted.</p>
      <div className="flex items-center gap-2 flex-wrap">
        <button className={`btn ${focus}`} onClick={async () => { const r = await commentTopics.candidates(false); if (r.ok) setRows(r.rows || []); else setErr(r.error || 'YouTube research did not answer.') }}><RefreshCw size={14} /> Show breakout videos</button>
        <label className="text-body text-dim flex items-center gap-2">Up to <select className={input} value={cap} onChange={e => setCap(Number(e.target.value))} aria-label="Comments per video">{[60, 100, 150, 200].map(n => <option key={n} value={n}>{n}</option>)}</select> comments a video</label>
      </div>
      {rows && <ul className="max-h-52 overflow-y-auto" aria-label="Videos to pick">{rows.map(r => <li key={r.id}><label className="flex min-h-7 items-center gap-2 text-body cursor-pointer"><input type="checkbox" checked={picked.includes(r.id)} disabled={!picked.includes(r.id) && ids.length >= 10} onChange={e => setPicked(p => e.target.checked ? [...p, r.id] : p.filter(x => x !== r.id))} /><span className="tabular-nums text-accent w-14 shrink-0">{Math.round(r.multiple)}x</span><span className="flex-1 truncate" title={r.title}>{r.title}</span><span className="hidden sm:block text-caption text-faint w-32 truncate">{r.niche}</span></label></li>)}</ul>}
      <textarea className={`${input} w-full min-h-16 !py-2`} value={links} onChange={e => setLinks(e.target.value)} placeholder="Or paste YouTube links, one per line" aria-label="YouTube links for comments" />
      <div className="flex items-center gap-2 flex-wrap">
        <button className={`btn btn-accent ${focus}`} disabled={busy || ids.length < 2} onClick={go}><MessageSquare size={14} /> Read comments and find topics ({ids.length} of 10)</button>
        {ids.length > 0 && ids.length < 5 && <span className="text-caption text-warn">5 or more videos give steadier topics.</span>}
      </div>
      {busy && <p className="text-body text-dim flex items-center gap-2" role="status"><Loader2 size={14} className="spin" /> {step}</p>}
      {err && <p className="text-body text-bad flex items-center gap-2" role="alert"><AlertTriangle size={14} className="shrink-0" /> {err}</p>}
      {!rep ? <EmptyState icon={<MessageSquare size={16} />} title="No topics yet" body="Pick videos above and press Read comments and find topics." /> : (
        <section className="space-y-3" aria-label="Comment topics">
          <p className="text-caption text-dim">{rep.comments.toLocaleString()} comments read on {rep.videos.length} videos, {rep.sampled} sent to the model. Grouped by {rep.method}. {new Date(rep.at).toLocaleString()}.</p>
          {rep.errors.length > 0 && <p className="text-caption text-warn">{rep.errors.map(e => e.error).join(' ')}</p>}
          <ol className="space-y-2">{rep.topics.map((t, i) => {
            const niche = nicheFor(t)
            return (
              <li key={i} className="rounded-xl border border-line p-3 space-y-2" data-topic={t.name}>
                <div className="flex items-start gap-2 flex-wrap">
                  <span className="text-body tabular-nums text-faint w-5">{i + 1}.</span>
                  <h4 className="text-section font-semibold flex-1 min-w-0">{t.name}</h4>
                  <Pill tone="info" title={`demand ${t.parts.demand} x spread ${t.parts.spread} + channel fit ${t.parts.channelFit} + findings fit ${t.parts.findingsFit}`}>score {t.score}</Pill>
                </div>
                {t.ask && <p className="text-body">{t.ask}</p>}
                <ul className="text-caption text-dim list-disc pl-4">{t.why.map((w, k) => <li key={k}>{w}</li>)}</ul>
                <ul className="space-y-1">{t.quotes.map(q => <li key={q.id} className="text-caption border-l-2 border-line pl-2">"{q.text.slice(0, 240)}" <span className="text-faint">{q.likes} likes, on "{q.videoTitle.slice(0, 50)}"</span> <a className="inline-grid size-6 -my-1 place-items-center align-middle text-faint hover:text-ink" href={q.url} target="_blank" rel="noreferrer" title="Open the comment on YouTube" aria-label="Open the comment on YouTube"><ExternalLink size={14} /></a></li>)}</ul>
                <div className="flex gap-2 flex-wrap items-center">
                  {t.make && <span className="text-body text-dim flex-1 min-w-[180px]">Idea: {t.make}</span>}
                  <button className={`btn btn-sm ${focus}`} onClick={() => writeScript(t.make || t.name, niche)}><FileText size={14} /> Write a script</button>
                </div>
              </li>
            )
          })}</ol>
          <p className="text-caption text-faint">{rep.formula}</p>
          <p className="text-caption text-faint">{rep.source}</p>
        </section>
      )}
    </div>
  )
}
