import { useEffect, useState } from 'react'
import { MessageCircleQuestion, Send } from 'lucide-react'
import { MarkdownLite } from '../../components/MarkdownLite'
import { ago } from '../../lib/youtube'
import { SiqJob } from '../../lib/studioIq'
import { focus, siq, JobLine, Panel } from './shared'

const STARTERS = ['What should my next video be, and when should I post it?', 'Why did my best video do so well?', 'What are my competitors doing that I am not?', 'Which of my videos should I fix first?']

// ---------- Coach ----------
export function Coach({ jobs, refreshJobs }: { jobs: SiqJob[]; refreshJobs: () => void }) {
  const [q, setQ] = useState('')
  const [chat, setChat] = useState<{ role: 'user' | 'assistant'; content: string; sources?: any[]; at?: string; model?: string }[]>([])
  const [pending, setPending] = useState('')
  const [failed, setFailed] = useState('')
  const [deep, setDeep] = useState(false)
  const job = pending ? jobs.find(j => j.id === pending) : undefined
  useEffect(() => {
    if (!job || job.status === 'running') return
    if (job.status === 'done') setChat(c => [...c, { role: 'assistant', content: job.result.answer, sources: job.result.sources, at: job.result.at, model: job.result.model }])
    else setFailed(job.error || 'It stopped before it answered.')
    setPending('')
  }, [job])
  const ask = async () => {
    const text = q.trim(); if (!text || pending) return
    const hist = chat.map(m => ({ role: m.role, content: m.content }))
    setChat(c => [...c, { role: 'user', content: text }]); setQ(''); setFailed('')
    try { const r = await siq('coach', { question: text, history: hist, deep }); if (r?.id) { setPending(r.id); refreshJobs() } else setFailed(r?.error || 'Could not start.') } catch (e: any) { setFailed(String(e?.message || e)) }
  }
  return (
    <div className="yt-stack">
      {chat.map((m, i) => (
        <div key={i} className="yt-say" data-mine={m.role === 'user' || undefined}>
          {m.role === 'assistant' ? <MarkdownLite text={m.content} className="text-body leading-relaxed" /> : m.content}
          {(m.sources || m.model) && <details className="yt-how mt-3"><summary><span>What it read{m.at ? `, ${ago(m.at)}` : ''}</span></summary><div className="yt-how-body">{m.sources && <ol className="space-y-1">{m.sources.map(s => <li key={s.n} className={s.cited ? 'text-ink' : ''}>[{s.n}] {s.title}{s.cited ? ' (used in the answer)' : ''}</li>)}</ol>}{m.model && <p>Answered on this PC by {m.model}.</p>}</div></details>}
        </div>))}
      {job?.status === 'running' && <JobLine job={{ ...job, step: deep ? 'Comparing every source. This takes longer' : 'Thinking' }} />}
      {failed && <p className="yt-error" role="alert">{failed}</p>}
      <Panel title={chat.length ? undefined : 'Ask about your channel'} icon={<MessageCircleQuestion size={16} />} sub={chat.length ? undefined : 'It answers from your real numbers and shows them.'}>
        {!chat.length && <div className="flex flex-wrap gap-2">{STARTERS.map(s => <button key={s} type="button" className="yt-chip" onClick={() => setQ(s)}>{s}</button>)}</div>}
        <textarea className="yt-input w-full min-h-[84px]" value={q} onChange={e => setQ(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask() } }} placeholder="Type your question" aria-label="Question for the coach" />
        <div className="yt-toolbar">
          <label className="yt-check flex-1" title="Reads more: 30 outliers, 40 keywords, milestones, rising videos, 6 of your notes and comment themes. Shows its reasoning and next steps with targets."><input type="checkbox" checked={deep} onChange={e => setDeep(e.target.checked)} /> Think longer and read more (slower)</label>
          <button className={`btn btn-accent ${focus}`} onClick={ask} disabled={!q.trim() || !!pending}><Send size={14} /> Ask</button>
        </div>
      </Panel>
    </div>
  )
}
