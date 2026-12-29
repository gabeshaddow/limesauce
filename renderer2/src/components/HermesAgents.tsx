// Control > Agents: every Hermes agent (one per Hermes profile) with what it is doing now, its model
// (on this PC or cloud) and its last result, plus "Send a task", which runs `hermes -p <agent> -z <task>`.
import React, { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, Bot, Cpu, Cloud, RefreshCw, Send, Square } from 'lucide-react'
import { Card, CardHead, EmptyNote, StatusDot, SectionHeader } from './ui'
import { timeAgo } from '../lib/api'
import { onHandoff } from '../lib/handoff'

export interface HermesAgent {
  id: string
  description: string | null
  model: string | null
  local: boolean | null
  provider: string | null
  gateway: 'running' | 'stopped' | null
  status: 'working' | 'idle'
  now: string | null
  lastResult: { title: string | null; at: string; endReason: string | null; reply: string | null } | null
  sessionsToday: number | null
  usage?: { today: Usage; week: Usage } | null
  cap?: number | null
  overCap?: boolean
  gpu?: GpuPair | null
  error: string | null
}
export interface GpuPair { today: number; week: number }
export interface GpuInfo { since: string | null; agentJobs: GpuPair; you: GpuPair; none: GpuPair }
export interface Usage { sessions: number; input: number; output: number; cost: number | null }
export interface AgentTask { id: string; profile: string; text: string; status: 'running' | 'done' | 'failed' | 'cancelled'; startedAt: string; endedAt: string | null; output: string; error: string | null }
interface AgentsApi {
  list(): Promise<{ ok: boolean; error?: string; locked?: boolean; agents?: HermesAgent[]; tasks?: AgentTask[]; gpu?: GpuInfo | null }>
  send(a: { profile: string; text: string }): Promise<{ ok: boolean; error?: string; task?: AgentTask }>
  cancel(id: string): Promise<{ ok: boolean; error?: string }>
  setCap?(a: { profile: string; dailyTokens: number | null }): Promise<{ ok: boolean; error?: string; cap?: number | null }>
  onChanged?(cb: (tasks: AgentTask[]) => void): () => void
}
const api = (): AgentsApi | undefined => (window as unknown as { cc?: { hermesAgents?: AgentsApi } }).cc?.hermesAgents

const name = (id: string) => (id === 'default' ? 'Main agent' : id.charAt(0).toUpperCase() + id.slice(1))
const fmtTok = (n: number) => (n >= 1e6 ? (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + 'M' : n >= 1000 ? Math.round(n / 1000) + 'k' : String(n))
const tokens = (u: Usage) => u.input + u.output
/** GPU minutes in plain words: "under a minute", "12 min", "2 h 5 min". */
export const fmtGpu = (m: number) => { if (m <= 0) return 'none'; if (m < 1) return 'under a minute'; const r = Math.round(m); return r < 60 ? r + ' min' : Math.floor(r / 60) + ' h' + (r % 60 ? ' ' + (r % 60) + ' min' : '') }

/** Tokens and runs from Hermes' own state.db, spend only when Hermes recorded a real cost, and the daily cap. */
function AgentUsage({ a, onSaved }: { a: HermesAgent; onSaved: () => void }) {
  const [draft, setDraft] = useState(a.cap ? String(a.cap) : '')
  const [msg, setMsg] = useState('')
  useEffect(() => setDraft(a.cap ? String(a.cap) : ''), [a.cap])
  const u = a.usage
  const save = async (value: number | null) => {
    const x = api(); if (!x?.setCap) { setMsg('Restart LimeSauce to set caps.'); return }
    const r = await x.setCap({ profile: a.id, dailyTokens: value })
    setMsg(r.ok ? (r.cap ? 'Cap saved.' : 'Cap cleared.') : r.error || 'Could not save the cap.')
    if (r.ok) onSaved()
  }
  const spend = (c: number | null) => (c == null ? (a.local ? 'no spend, runs on this PC' : 'spend not recorded by Hermes') : '$' + c.toFixed(2))
  return (
    <div className="mt-2 rounded-lg border border-line px-3 py-2 text-caption space-y-2" data-agent-usage>
      {u ? (
        <div className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
          <span className="text-faint">Today</span><span className="text-ink tabular-nums">{fmtTok(tokens(u.today))} tokens in {u.today.sessions} run{u.today.sessions === 1 ? '' : 's'}, {spend(u.today.cost)}</span>
          <span className="text-faint">7 days</span><span className="text-dim tabular-nums">{fmtTok(tokens(u.week))} tokens in {u.week.sessions} run{u.week.sessions === 1 ? '' : 's'}, {spend(u.week.cost)}</span>
          {a.gpu !== undefined && <><span className="text-faint">GPU</span><span className="text-dim tabular-nums" data-agent-gpu>{a.gpu ? `${fmtGpu(a.gpu.today)} today, ${fmtGpu(a.gpu.week)} in 7 days` : 'none on this PC, its model runs in the cloud'}</span></>}
        </div>
      ) : <p className="text-faint">No usage recorded yet.</p>}
      <p className="text-faint">{a.cap != null ? `Cap: ${a.cap.toLocaleString('en-US')} tokens a day.` : 'Caps are in tokens a day.'} A cap stops Send a task here. Hermes' own planned jobs keep running.</p>
      {a.overCap && <p className="text-warn">Over today's cap: Send a task waits until tomorrow or a higher cap.</p>}
      <form className="flex flex-wrap items-center gap-2" onSubmit={e => { e.preventDefault(); void save(draft.trim() ? Number(draft.replace(/[, ]/g, '')) : null) }}>
        <label className="text-faint whitespace-nowrap" htmlFor={'cap-' + a.id}>Cap a day</label>
        <input id={'cap-' + a.id} className="input !min-h-7 w-[5.5rem] min-w-0 !px-2 !text-caption tabular-nums" inputMode="numeric" placeholder="No cap" aria-describedby={'cap-unit-' + a.id} value={draft} onChange={e => setDraft(e.target.value)} />
        <span id={'cap-unit-' + a.id} className="sr-only">tokens</span>
        <button type="submit" className="btn btn-sm btn-ghost">Save</button>
        {a.cap != null && <button type="button" className="btn btn-sm btn-ghost" onClick={() => void save(null)}>Clear</button>}
      </form>
      {msg && <p className="text-faint" role="status">{msg}</p>}
    </div>
  )
}

const endWord = (r: string | null) => (!r ? '' : /complete|done|finished|exit_ok/.test(r) ? 'finished' : /reap|interrupt|cancel|kill/.test(r) ? 'stopped early' : r.replace(/_/g, ' '))

export function HermesAgents() {
  const [agents, setAgents] = useState<HermesAgent[] | null>(null)
  const [tasks, setTasks] = useState<AgentTask[]>([])
  const [gpu, setGpu] = useState<GpuInfo | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [target, setTarget] = useState('default')
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [sendErr, setSendErr] = useState('')

  const load = useCallback(async () => {
    const x = api(); if (!x) { setError('Agents need the latest LimeSauce. Restart the app.'); return }
    setLoading(true)
    try {
      const r = await x.list()
      if (!r.ok) setError(r.locked ? 'Unlock LimeSauce to see your agents.' : r.error || 'Could not read Hermes.')
      else { setError(''); setAgents(r.agents || []); setTasks(r.tasks || []); setGpu(r.gpu || null) }
    } catch (e) { setError(String((e as Error)?.message || e)) }
    setLoading(false)
  }, [])
  useEffect(() => { void load() }, [load])
  // An idea's "Plan it with an agent" fills the task box; sending still takes the owner's click.
  useEffect(() => onHandoff('agents', h => { setTarget('default'); setText(h.text) }), [])
  useEffect(() => api()?.onChanged?.(t => { setTasks(t); void load() }), [load])

  const send = async () => {
    const x = api(); if (!x || !text.trim()) return
    setSending(true); setSendErr('')
    const r = await x.send({ profile: target, text: text.trim() })
    if (r.ok) setText('')
    else setSendErr(r.error || 'Could not send the task.')
    setSending(false)
    void load()
  }

  const running = tasks.filter(t => t.status === 'running')
  return (
    <section className="px-6 pt-4 space-y-4" aria-label="Agents" data-hermes-agents>
      <SectionHeader
        title="Agents"
        sub="Your Hermes helpers and what they are doing."
        actions={<button className="btn btn-sm btn-ghost" onClick={load} disabled={loading} aria-label="Refresh agents"><RefreshCw size={12} className={loading ? 'spin' : ''} /> Refresh</button>}
      />
      {error && (
        <div className="rounded-lg border border-bad/40 bg-bad/10 px-3 py-2 text-caption text-bad flex items-start gap-2" role="alert">
          <AlertTriangle size={12} className="mt-0.5 shrink-0" /><span>{error}</span>
        </div>
      )}
      {!agents && !error && <EmptyNote text="Reading Hermes..." />}
      {agents && (
        <div className="grid gap-4 grid-cols-[repeat(auto-fill,minmax(260px,1fr))]">
          {agents.map(a => (
            <Card key={a.id} className="p-4">
              <div className="flex items-start gap-3">
                <StatusDot state={a.status === 'working' ? 'ok' : 'idle'} className="mt-2" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <h3 className="text-body font-semibold text-ink">{name(a.id)}</h3>
                    <span className={`chip text-caption ${a.status === 'working' ? 'text-accent' : ''}`}>{a.status === 'working' ? 'Working' : 'Idle'}</span>
                  </div>
                  {a.description && <p className="mt-1 text-caption text-dim">{a.description}</p>}
                  <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-faint">
                    {a.model && <span className="flex items-center gap-1" title={a.provider || ''}>{a.local === false ? <Cloud size={12} /> : <Cpu size={12} />}{a.model}{a.local === true ? ' · this PC' : a.local === false ? ' · cloud' : ''}</span>}
                    {a.gateway && <span>Gateway {a.gateway === 'running' ? 'on' : 'off'}</span>}
                    {a.sessionsToday != null && !a.usage && <span>{a.sessionsToday} runs in 24 hours</span>}
                  </div>
                  {a.now && <div className="mt-2 text-caption text-ink"><span className="text-faint">Now: </span>{a.now}</div>}
                  {a.lastResult && (
                    <div className="mt-2 rounded-lg border border-line bg-elevated/40 px-3 py-2 text-caption">
                      <div className="text-faint">Last: {a.lastResult.title || 'a session'}, {endWord(a.lastResult.endReason)} {timeAgo(a.lastResult.at)}</div>
                      {a.lastResult.reply && <div className="mt-1 text-dim line-clamp-3 whitespace-pre-line">{a.lastResult.reply}</div>}
                    </div>
                  )}
                  {!a.error && <AgentUsage a={a} onSaved={() => void load()} />}
                  {a.error && <div className="mt-2 text-caption text-bad">Could not read its history: {a.error}</div>}
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}
      {agents && gpu && (
        <div className="rounded-lg border border-line px-3 py-2 text-caption text-dim space-y-1" data-gpu-split>
          <p><Cpu size={12} className="inline -mt-0.5 mr-1" /><span className="text-ink">GPU time today:</span> jobs agents started in LimeSauce {fmtGpu(gpu.agentJobs.today)}, your own jobs {fmtGpu(gpu.you.today)}, nobody we can name {fmtGpu(gpu.none.today)}.</p>
          <p className="text-faint">Hermes does not record GPU use, so LimeSauce measures the card once a minute and shares each busy minute among whoever was running then: agents whose model runs on this PC and jobs on the GPU. A minute with several is split evenly. "Nobody we can name" is other programs, Brain chat and anything outside these. It counts only while LimeSauce is open{gpu.since ? `, since ${new Date(gpu.since).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}` : ', and counting started with this version'}.</p>
        </div>
      )}
      {agents && agents.length > 0 && (
        <Card>
          <CardHead icon={<Send size={14} />} title="Send a task" sub="Nothing is posted, sent or spent without you." />
          <div className="px-4 pb-4 space-y-3">
            <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Agent">
              {agents.map(a => (
                <button key={a.id} role="radio" aria-checked={target === a.id} className="btn btn-sm" onClick={() => setTarget(a.id)}>
                  <Bot size={12} aria-hidden="true" />{name(a.id)}
                </button>
              ))}
            </div>
            <textarea className="input w-full !min-h-20 !py-2" placeholder={`What should ${name(target)} do?`} value={text} onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void send() }} aria-label="Task" />
            <div className="flex flex-wrap items-center gap-2">
              <button className="btn btn-accent" onClick={send} disabled={sending || !text.trim()}><Send size={12} /> {sending ? 'Sending...' : 'Send task'}</button>
              <span className="text-caption text-faint">Ctrl+Enter sends</span>
              {sendErr && <span className="text-caption text-bad">{sendErr}</span>}
            </div>
          </div>
        </Card>
      )}
      {tasks.length > 0 && (
        <Card>
          <CardHead icon={<Bot size={14} />} title="Your tasks" sub={running.length ? `${running.length} running` : 'Most recent first'} />
          <div className="border-t border-line">
            {tasks.slice(0, 8).map(t => (
              <div key={t.id} className="border-b border-line last:border-b-0 px-4 py-2">
                <div className="flex items-center gap-2 text-caption">
                  <StatusDot state={t.status === 'done' ? 'ok' : t.status === 'failed' ? 'bad' : t.status === 'running' ? 'warn' : 'idle'} />
                  <span className="font-medium text-ink">{name(t.profile)}</span>
                  <span className="text-dim truncate flex-1">{t.text}</span>
                  <span className="text-faint text-caption shrink-0">{t.status === 'running' ? 'running, started ' + timeAgo(t.startedAt) : t.status + ' ' + timeAgo(t.endedAt || t.startedAt)}</span>
                  {t.status === 'running' && <button className="btn btn-sm" onClick={() => void api()?.cancel(t.id).then(load)} aria-label={`Stop task for ${name(t.profile)}`}><Square size={12} /> Stop</button>}
                </div>
                {t.output && <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap text-caption text-dim font-sans">{t.output}</pre>}
                {t.error && <div className="mt-1 text-caption text-bad">{t.error}</div>}
              </div>
            ))}
          </div>
        </Card>
      )}
    </section>
  )
}
