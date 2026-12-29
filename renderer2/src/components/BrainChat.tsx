// Brain chat: a thinking partner that talks with the owner's vault memories.
// Modes come from config/brain-modes.json (cc:brain:modes). Every provider gets
// the same context pack (cc:brain:chat); the cloud ones stay behind the budget guard.
// It lives in Library > Knowledge. It starts on the model picked in the top bar; its own switch adds Compare.
// The chat that runs the app is ChatPanel.
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, BookOpen, Check, ChevronDown, ChevronRight, Copy, Cpu, Lightbulb, Loader2, Lock, BarChart3, RotateCcw, Save, Send, Trash2, Sparkles, Columns2, Square, ArrowRight } from 'lucide-react'
import { cc, type BrainAnswer, type BrainChatResult, type BrainMode, type BrainProvider, type BrainStreamEvent, type LlmProvider } from '../lib/api'
import { actionsFor, looksLikeVideo, type ChatAction } from '../lib/chatActions'
import { requestHandoff, onHandoff } from '../lib/handoff'
import { wordsOf } from '../figgsfield/core/drafts'
import { MarkdownLite } from './MarkdownLite'
import { citedNotes, citedStudioIq, isStudioIqPath, pathForNote, primaryAnswer, saveBody } from '../lib/brain'
import { launchRecipe } from '../lib/recipes'
import { useChatModel } from '../lib/chatModel'

interface Turn {
  question: string
  mode: string
  modeLabel: string
  provider: BrainProvider
  status: 'loading' | 'done' | 'error' | 'locked'
  error?: string
  answers: BrainAnswer[]
  context?: BrainChatResult['context']
  streamId?: string
  streamText?: string
  phase?: 'context' | 'waiting' | 'streaming'
  waitReasons?: string[]
  waitedSec?: number
  notes?: number
}

const FALLBACK_MODES: BrainMode[] = [
  { id: 'ask', label: 'Ask', hint: 'Plain questions over your memory' },
  { id: 'ideas', label: 'Ideas', hint: 'New revenue ideas from your real assets' },
  { id: 'collab', label: 'Collaborations', hint: 'Who to work with and what to make' },
  { id: 'automate', label: 'Automate this', hint: 'Recurring manual work to hand to Hermes' },
  { id: 'faster', label: 'Faster and simpler', hint: 'Cut friction from your workflows' },
  { id: 'weekly', label: 'Weekly review', hint: 'What moved, what is stuck, next week' },
  { id: 'coach', label: 'YouTube coach', hint: 'What to make next, from your saved YouTube numbers' },
]
const STARTERS: Record<string, string> = {
  ask: 'What are my current priorities and what is blocking each?',
  ideas: 'Give me revenue ideas I could start this week.',
  collab: 'Who in my network should I build something with next?',
  automate: 'What do I keep doing by hand that Hermes could run?',
  faster: 'Where am I wasting the most time in my workflows?',
  weekly: 'Run my weekly review.',
  coach: 'What should I make next?',
}
const PROVIDER_LABEL: Record<string, string> = { qwen: 'Local Qwen', chatgpt: 'ChatGPT', claude: 'Claude', gemini: 'Gemini', compare: 'Compare' }
const PROVIDER_ORDER: BrainProvider[] = ['qwen', 'chatgpt', 'claude', 'gemini', 'compare']

export function BrainChat({ ask, compact, onOpenPlace, persist, onConnect }: { /** Opens Connect AIs. */ onConnect?: () => void; ask?: { text: string; n: number }; compact?: boolean; onOpenPlace?: (rail: string) => void; persist?: boolean } = {}) {
  const api = cc() as any
  const available = !!api?.brainChat
  const [modes, setModes] = useState<BrainMode[]>(FALLBACK_MODES)
  const [modesNote, setModesNote] = useState('')
  const [mode, setMode] = useState('ask')
  const [provider, setProvider] = useState<BrainProvider>('qwen')
  // The model picked in the top bar decides who answers, until this chat's own switch is used.
  const picked = useChatModel()
  useEffect(() => { if (picked) setProvider(picked.kind === 'local' ? 'qwen' : picked.kind) }, [picked?.kind])
  const [providers, setProviders] = useState<LlmProvider[]>([])
  const [turns, setTurns] = useState<Turn[]>([])
  const [input, setInput] = useState('')
  const bodyRef = useRef<HTMLDivElement>(null)
  const loadProviders = useCallback(() => { api?.llmProviders?.().then((p: LlmProvider[]) => setProviders(Array.isArray(p) ? p : [])).catch(() => {}) }, [api])
  // The Claude key form: the key goes straight to the main process (llm-keys.json in the data dir) and is never kept here.
  const [keyOpen, setKeyOpen] = useState(false)
  const [keyValue, setKeyValue] = useState('')
  const [keyError, setKeyError] = useState('')
  const saveKey = async () => {
    if (!keyValue.trim()) return
    setKeyError('')
    const r = await api?.llmSetKey?.('anthropic', keyValue)
    setKeyValue('')
    if (!r || !r.ok) { setKeyError(r?.error || 'Could not save the key.'); return }
    setKeyOpen(false); loadProviders()
  }

  useEffect(() => {
    if (!available) return
    api.brainModes?.().then((r: any) => {
      if (r?.ok && r.modes?.length) setModes(r.modes)
      else if (r?.error) setModesNote(r.error + ' Using built-in modes.')
    }).catch(() => {})
    loadProviders()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [available])
  useEffect(() => { bodyRef.current?.scrollTo({ top: bodyRef.current.scrollHeight, behavior: 'auto' }) }, [turns])
  // Streaming: pieces and status for the running turn arrive on one channel, matched by streamId.
  useEffect(() => {
    if (!api?.onBrainStream) return
    return api.onBrainStream((ev: BrainStreamEvent) => setTurns(prev => prev.map(t => {
      if (t.streamId !== ev.id || t.status !== 'loading') return t
      if (ev.type === 'delta') return { ...t, phase: 'streaming', streamText: (t.streamText || '') + (ev.piece || '') }
      if (ev.state === 'context') return { ...t, phase: t.phase === 'streaming' ? t.phase : 'context', notes: ev.notes }
      if (ev.state === 'waiting') return t.phase === 'streaming' ? t : { ...t, phase: 'waiting', waitReasons: ev.reasons || [], waitedSec: ev.waitedSec }
      if (ev.state === 'streaming') return { ...t, phase: 'streaming' }
      return t
    })))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [available])

  const claude = providers.find(p => p.id === 'claude')
  const qwen = providers.find(p => p.id === 'qwen')
  const chatgpt = providers.find(p => p.id === 'chatgpt')
  const geminiOff = providers.some(p => p.id === 'gemini' && p.status !== 'online')
  const claudeNeedsKey = claude?.status === 'needs-key'
  const chatgptOff = !!chatgpt && chatgpt.status !== 'online'
  const busy = turns.some(t => t.status === 'loading')
  // Saved history (Home only): load once the app is unlocked, merge in front of anything asked meanwhile, then save
  // finished turns (main keeps the last 50 in brain-chat-history.json). Nothing is saved before the load succeeded,
  // so a locked start never overwrites the file with an empty list.
  const historyLoaded = useRef(false)
  const canPersist = !!persist && !!api?.brainHistory
  useEffect(() => {
    if (!canPersist) return
    let stop = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const tryLoad = async () => {
      try {
        const r = await api.brainHistory('load')
        if (stop) return
        if (r?.ok) { historyLoaded.current = true; if (r.turns?.length) setTurns(prev => [...(r.turns as Turn[]), ...prev]); return }
      } catch { /* retry below */ }
      if (!stop) timer = setTimeout(tryLoad, 5000)
    }
    tryLoad()
    return () => { stop = true; if (timer) clearTimeout(timer) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canPersist])
  useEffect(() => {
    if (!canPersist || !historyLoaded.current || busy || !turns.length) return // Clear deletes the file itself
    // Turns only change on discrete events while nothing is streaming, so save right away (hiding the chat
    // unmounts it, and a debounce would drop the last answer).
    api.brainHistory('save', turns).catch(() => {})
  }, [turns, busy, canPersist, api])
  const clearAll = () => { setTurns([]); if (canPersist) api.brainHistory('clear').catch(() => {}) }
  const running = turns.find(t => t.status === 'loading')
  const stop = () => { if (running?.streamId) api.brainStop?.(running.streamId) }
  const modeObj = modes.find(m => m.id === mode) || modes[0]

  const send = useCallback(async (text?: string) => {
    const q = (text ?? input).trim()
    if (!q || busy || !available) return
    setInput('')
    // History: prior questions plus the answer that carried each turn forward.
    const history: { role: 'user' | 'assistant'; content: string; by?: string }[] = []
    for (const t of turns) {
      const a = primaryAnswer(t.answers, t.provider)
      if (t.status === 'done' && a?.content) history.push({ role: 'user', content: t.question, by: a.provider }, { role: 'assistant', content: a.content, by: a.provider })
    }
    const streamId = 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
    const turn: Turn = { question: q, mode: modeObj.id, modeLabel: modeObj.label, provider, status: 'loading', answers: [], streamId, streamText: '' }
    setTurns(prev => [...prev, turn])
    const finish = (patch: Partial<Turn>) => setTurns(prev => prev.map((t, i) => (i === prev.length - 1 ? { ...t, ...patch } : t)))
    try {
      const r: BrainChatResult = await api.brainChat({ messages: [...history, { role: 'user', content: q }], mode: modeObj.id, provider, streamId })
      // Stopped: keep what had arrived so far as the answer.
      const stopped = r?.answers?.find(a => a.stopped)
      if (stopped) setTurns(prev => prev.map((t, i) => (i === prev.length - 1 ? { ...t, status: 'done', answers: r.answers!.map(a => (a.stopped ? { ...a, ok: !!t.streamText, content: (t.streamText || '') , error: t.streamText ? undefined : 'Stopped before any answer came back.' } : a)), context: r.context } : t)))
      else if (r?.locked) finish({ status: 'locked', error: 'LimeSauce is locked. Unlock it to let the Brain read your vault.' })
      else if (!r?.answers?.length) finish({ status: 'error', error: r?.error || 'No answer came back.', context: r?.context })
      else finish({ status: r.ok ? 'done' : 'error', answers: r.answers, context: r.context, error: r.ok ? undefined : r.error })
    } catch (e: any) {
      finish({ status: 'error', error: e?.message || String(e) })
    }
  }, [input, busy, available, turns, modeObj, provider, api])

  const sendRef = useRef(send); sendRef.current = send
  // 'Send to Brain chat' from the library on other pages.
  useEffect(() => onHandoff('brain', h => sendRef.current(h.text)), // eslint-disable-next-line react-hooks/exhaustive-deps
    [])
  // Questions handed in from outside (the Home bar) are sent as soon as they arrive.
  const lastAsk = useRef(0)
  useEffect(() => {
    if (ask && ask.n !== lastAsk.current && ask.text.trim()) { lastAsk.current = ask.n; send(ask.text) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ask?.n])

  if (!available) {
    return <div className="p-4 text-caption text-dim">Brain chat needs the desktop app bridge. Restart LimeSauce to load it.</div>
  }

  return (
    <div className="h-full flex flex-col min-h-0">
      {/* Mode chips + provider switch */}
      <div className="flex flex-wrap items-center gap-2 pb-2 border-b border-line">
        {modes.map(m => (
          <button key={m.id} title={m.hint} aria-pressed={mode === m.id} onClick={() => setMode(m.id)}
            className={`chip !normal-case cursor-pointer transition-colors ${mode === m.id ? '!border-accent/60 !text-accent bg-accent/10' : 'hover:text-ink'}`}>
            {m.id === 'ideas' ? <Lightbulb size={12} /> : m.id === 'collab' ? <Sparkles size={12} /> : null}{m.label}
          </button>
        ))}
        <div className="ml-auto flex flex-wrap items-center gap-0.5 p-0.5 rounded-2xl border border-line bg-elevated" role="radiogroup" aria-label="Model">
          {PROVIDER_ORDER.map(p => {
            const off = p === 'chatgpt' ? chatgptOff : p === 'gemini' ? geminiOff : p !== 'qwen' && claudeNeedsKey
            return (
              <button key={p} role="radio" aria-checked={provider === p} onClick={() => setProvider(p)}
                data-brain-provider={p}
                title={p === 'qwen' ? (qwen?.detail || 'Local llama.cpp') : p === 'chatgpt' ? (chatgpt?.detail || 'Your ChatGPT sign-in in Hermes, budget guarded') : p === 'gemini' ? 'Google Gemini on your own key, budget guarded' : p === 'claude' ? (claude?.detail || 'Anthropic API, budget guarded') : 'Send to the local model and Claude and show the answers side by side'}
                className={`flex items-center gap-1 h-7 px-3 rounded-full text-caption font-medium ${provider === p ? 'bg-accent/15 text-accent' : 'text-dim hover:text-ink'} ${off ? 'opacity-60' : ''}`}>
                {p === 'compare' ? <Columns2 size={12} /> : <Cpu size={12} />}{PROVIDER_LABEL[p]}
              </button>
            )
          })}
        </div>
      </div>
      {modesNote && <div className="text-caption text-warn mt-2">{modesNote}</div>}
      {(provider === 'claude' || provider === 'compare') && claudeNeedsKey && (
        <div className="mt-2 text-caption text-warn" data-brain-key>
          <div className="flex items-center gap-2 flex-wrap"><AlertTriangle size={14} className="shrink-0" /> Claude is not set up on this PC, so nothing is sent to it. Sign in to Claude in Hermes, or add your own Anthropic key.
            {!keyOpen && <button className="btn btn-sm" onClick={() => { setKeyOpen(true); setKeyError('') }}>Add key</button>}
          </div>
          {keyOpen && (
            <div className="mt-2 space-y-2">
              <div className="flex flex-wrap gap-2">
                <input type="password" value={keyValue} onChange={e => setKeyValue(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') saveKey() }} placeholder="Anthropic API key" aria-label="Anthropic API key" autoComplete="off"
                  className="input flex-1 min-w-[180px]" />
                <button className="btn btn-accent" disabled={!keyValue.trim()} onClick={saveKey}>Save key</button>
                <button className="btn" onClick={() => { setKeyOpen(false); setKeyValue(''); setKeyError('') }}>Cancel</button>
              </div>
              <p className="text-faint">Kept on this PC, in the app data folder. It is only ever sent to Anthropic.</p>
              {keyError && <p className="text-bad" role="alert">{keyError}</p>}
            </div>
          )}
        </div>
      )}
      {provider === 'chatgpt' && chatgptOff && (
        <div className="mt-2 text-caption text-warn flex items-center gap-2" data-brain-chatgpt-off><AlertTriangle size={14} className="shrink-0" /> ChatGPT is not signed in on this PC, so nothing is sent to it. Sign in to ChatGPT in Hermes or add your OpenAI key in Connect AIs, then pick it again.</div>
      )}
      {provider === 'gemini' && geminiOff && <div className="mt-2 text-caption text-warn flex items-center gap-2"><AlertTriangle size={14} className="shrink-0" /> Gemini has no key yet, so nothing is sent to it.{onConnect && <button className="btn btn-sm" onClick={onConnect}>Add key</button>}</div>}
      {provider !== 'qwen' && <p className="mt-2 text-caption text-faint">{provider === 'chatgpt' ? 'ChatGPT' : provider === 'gemini' ? 'Gemini' : 'Claude'} runs in the cloud. Its cost is not counted here, so it is refused while a spending or token limit is set.</p>}

      {/* Conversation */}
      <div ref={bodyRef} className="flex-1 min-h-0 overflow-y-auto py-3 space-y-4">
        {turns.length === 0 && (
          <div className="h-full flex flex-col items-center justify-center gap-3 text-center">
            <h2 className="text-heading font-semibold">Talk with your memories</h2>
            <div className="text-body text-dim max-w-[460px]">{modeObj.hint}. Answers cite your notes as [[Note Name]], keep verified facts apart from suggestions, and never send anything for you.</div>
            <button className="chip !normal-case cursor-pointer hover:text-ink" onClick={() => send(STARTERS[modeObj.id] || STARTERS.ask)}>{STARTERS[modeObj.id] || STARTERS.ask}</button>
          </div>
        )}
        {turns.map((t, i) => <TurnView key={i} turn={t} onOpenPlace={onOpenPlace} onConnect={onConnect} />)}
      </div>

      {/* Composer */}
      <div className="pt-3 border-t border-line flex flex-wrap items-center gap-2">
        <input value={input} onChange={e => setInput(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') send() }} disabled={busy}
          placeholder={`${modeObj.label}: ask your brain (Enter to send)`} aria-label="Ask your brain"
          className="input flex-1 min-w-[180px]" />
        {turns.length > 0 && (canPersist
          ? <button className="btn" title="Clear this conversation and its saved history" disabled={busy} onClick={clearAll}><Trash2 size={14} /> Clear</button>
          : <button className="btn btn-icon" title="New conversation" aria-label="New conversation" disabled={busy} onClick={() => setTurns([])}><RotateCcw size={16} /></button>)}
        {busy && running?.streamId
          ? <button className="btn" onClick={stop} aria-label="Stop" title="Stop this answer"><Square size={14} /> Stop</button>
          : <button className="btn btn-accent btn-icon" disabled={busy || !input.trim()} onClick={() => send()} title="Send" aria-label="Send">{busy ? <Loader2 size={16} className="spin" /> : <Send size={16} />}</button>}
      </div>
    </div>
  )
}

function TurnView({ turn, onOpenPlace, onConnect }: { onConnect?: () => void; turn: Turn; onOpenPlace?: (rail: string) => void }) {
  const [open, setOpen] = useState(false)
  const sources = turn.context?.sources || []
  return (
    <div className="space-y-2 fade-up">
      <div className="flex justify-end">
        <div className="max-w-[80%] px-4 py-2 rounded-2xl rounded-br-lg text-body border border-accent/30 bg-accent/12 text-ink whitespace-pre-wrap">
          <span className="block text-caption text-dim mb-1">{turn.modeLabel} · {PROVIDER_LABEL[turn.provider]}</span>{turn.question}
        </div>
      </div>
      {turn.status === 'loading' && turn.streamText && (
        <div className="rounded-2xl rounded-bl-lg border border-line bg-elevated p-4 min-w-0" aria-live="polite">
          <MarkdownLite text={actionsFor(turn.question, turn.streamText).body} className="text-body leading-relaxed" />
        </div>
      )}
      {turn.status === 'loading' && <StatusLine turn={turn} />}
      {turn.status === 'locked' && <div className="text-caption text-warn flex items-center gap-2"><Lock size={14} className="shrink-0" /> {turn.error}</div>}
      {turn.status === 'error' && !turn.answers.length && <div role="alert" className="text-caption text-bad flex items-center gap-2"><AlertTriangle size={14} className="shrink-0" /> {turn.error}</div>}
      {turn.answers.length > 0 && (
        <div className={`grid gap-3 ${turn.answers.length > 1 ? 'md:grid-cols-2' : ''}`}>
          {turn.answers.map(a => <AnswerCard key={a.provider} turn={turn} answer={a} onOpenPlace={onOpenPlace} onConnect={onConnect} />)}
        </div>
      )}
      {turn.context && (
        <div className="text-caption">
          <button className="flex min-h-6 items-center gap-1 text-left text-faint hover:text-ink" onClick={() => setOpen(v => !v)} aria-expanded={open}>
            {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />} Context used: {sources.length} notes, {turn.context.tokens} of {turn.context.budget} tokens{turn.context.dropped.length ? `, ${turn.context.dropped.length} left out for budget` : ''}
          </button>
          {open && (
            <div className="mt-2 rounded-xl border border-line bg-elevated/40 p-3 space-y-2">
              {turn.context.chunks.map(c => (
                <div key={c.id}>
                  <div className="text-dim">{c.label} <span className="text-faint">· {c.tokens} tokens{c.trimmed ? ' · trimmed' : ''}</span></div>
                  {c.paths.map(p => isStudioIqPath(p)
                    ? (onOpenPlace
                      ? <button key={p} className="block min-h-6 text-left text-accent hover:underline truncate max-w-full pl-3" title="Open YouTube" onClick={() => onOpenPlace('studioiq')}><BarChart3 size={12} className="inline mr-1 -mt-0.5" />{p.replace(/^Studio IQ/, 'YouTube')}</button>
                      : <div key={p} className="text-dim truncate max-w-full pl-3"><BarChart3 size={12} className="inline mr-1 -mt-0.5" />{p}</div>)
                    : (
                    <button key={p} className="block min-h-6 text-left text-accent hover:underline truncate max-w-full pl-3" title="Open in Obsidian" onClick={() => (cc() as any).obsidianOpen(p)}>
                      <BookOpen size={12} className="inline mr-1 -mt-0.5" />{p}
                    </button>
                  ))}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

/** One small line under a running answer: what the local model is doing right now. */
function StatusLine({ turn }: { turn: Turn }) {
  const who = turn.provider === 'compare' ? 'both models' : turn.provider === 'claude' ? 'Claude' : turn.provider === 'chatgpt' ? 'ChatGPT' : turn.provider === 'gemini' ? 'Gemini' : 'the local model'
  let text = 'Reading your notes'
  if (turn.phase === 'context') text = `Read ${turn.notes ?? 0} notes, asking ${who}`
  if (turn.phase === 'waiting') text = `Waiting for the local model${turn.waitReasons?.length ? ': ' + turn.waitReasons.join(', ') : ''}. Nothing is cancelled, it answers when it is free${turn.waitedSec ? ` (${turn.waitedSec}s so far)` : ''}.`
  if (turn.phase === 'streaming') text = 'Writing'
  return (
    <div className={`flex items-center gap-2 text-caption ${turn.phase === 'waiting' ? 'text-warn' : 'text-dim'}`} role="status">
      <Loader2 size={14} className="spin text-accent" /> {text}
    </div>
  )
}

/** Proposed actions as buttons. Nothing runs until the owner clicks one. */
function ActionButtons({ actions, onOpenPlace }: { actions: ChatAction[]; onOpenPlace: (rail: string) => void }) {
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState('')
  const run = async (a: ChatAction) => {
    if (busy) return
    setMsg(null)
    try {
      if (a.kind === 'studio') {
        const video = looksLikeVideo(a.value)
        ;wordsOf(video ? 'video' : 'image').getState().write(a.value)
        onOpenPlace('studio')
        setMsg({ ok: true, text: `Opened Figgsfield with the ${video ? 'video' : 'image'} prompt filled in. Pick a model and press Generate.` })
      } else if (a.kind === 'music') {
        requestHandoff({ to: 'music', text: a.value }); onOpenPlace('music')
        setMsg({ ok: true, text: 'Opened Music with the style filled in.' })
      } else if (a.kind === 'recipe') {
        // The recipe launcher shows the estimate and waits for Start.
        launchRecipe(a.value)
        setMsg({ ok: true, text: 'Opened the recipe. Check the estimate and press Start.' })
      } else if (a.kind === 'agent') {
        // Agent dispatch moves to Control > Agents & Automations (Hermes) in v3. Nothing is sent from here.
        await navigator.clipboard.writeText(a.value)
        setMsg({ ok: true, text: 'Copied the task. Send it to an agent in Activity, under Agents.' })
      } else if (a.kind === 'page') {
        onOpenPlace(a.value)
      } else if (a.kind === 'clips') {
        const api = cc() as any
        if (!api.capabilities) throw new Error('Clips needs the desktop app bridge.')
        setBusy(a.value)
        // Through the capability registry (input and approval checks in main).
        const r = await api.capabilities('invoke', 'clips.findMoments', { video: a.value }, { caller: 'chat' })
        if (r?.locked) setMsg({ ok: false, text: 'Locked. Unlock LimeSauce first.' })
        else if (!r?.ok) setMsg({ ok: false, text: r?.error || 'Clips could not start.' })
        else setMsg({ ok: true, text: r.job?.status === 'waiting' ? 'Queued in Clips. It starts when the video before it is done.' : 'Clips started on this link. Open Clips to watch it.' })
      }
    } catch (e: any) { setMsg({ ok: false, text: e?.message || String(e) }) } finally { setBusy('') }
  }
  return (
    <div className="mt-4 pt-3 border-t border-line">
      <div className="text-caption text-faint mb-2">Next steps (nothing runs until you click)</div>
      <div className="flex flex-wrap gap-2">
        {actions.map((a, i) => (
          <button key={i} className="btn btn-sm" disabled={!!busy} title={a.value} onClick={() => run(a)} data-action={a.kind}>
            {busy === a.value ? <Loader2 size={14} className="spin" /> : <ArrowRight size={14} />} {a.label}
          </button>
        ))}
        {msg?.ok && msg.text.startsWith('Clips') && <button className="btn btn-sm btn-ghost" onClick={() => onOpenPlace('clips')}>Open Clips</button>}
      </div>
      {msg && <div className={`mt-2 text-caption ${msg.ok ? 'text-ok' : 'text-bad'}`}>{msg.text}</div>}
    </div>
  )
}

function AnswerCard({ turn, answer, onOpenPlace, onConnect }: { onConnect?: () => void; turn: Turn; answer: BrainAnswer; onOpenPlace?: (rail: string) => void }) {
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState('')
  const sources = turn.context?.sources || []
  const label = answer.provider === 'claude' ? 'Claude' : answer.provider === 'chatgpt' ? 'ChatGPT' : answer.provider === 'gemini' ? 'Gemini' : 'Local Qwen'
  const cited = answer.ok ? citedNotes(answer.content || '') : []
  const siqCited = answer.ok ? citedStudioIq(answer.content || '') : []
  const parsed = actionsFor(turn.question, answer.content || '')

  const act = async (kind: 'save' | 'copy') => {
    if (busy) return
    setBusy(kind); setMsg(null)
    const api = cc() as any
    try {
      if (kind === 'copy') {
        await navigator.clipboard.writeText(answer.content || '')
        setMsg({ ok: true, text: 'Copied.' })
      } else if (kind === 'save') {
        if (!api.obsidianCreate) throw new Error('Saving needs the desktop app bridge.')
        const r = await api.obsidianCreate(saveBody({ question: turn.question, answer: answer.content || '', mode: turn.mode, modeLabel: turn.modeLabel, provider: label, providerModel: answer.providerModel, sources }))
        if (r?.locked) setMsg({ ok: false, text: 'Locked. Unlock LimeSauce to save to the vault.' })
        else if (!r?.ok) setMsg({ ok: false, text: r?.error || 'Save failed.' })
        else setMsg({ ok: true, text: 'Saved to ' + r.rel })
      }
    } catch (e: any) { setMsg({ ok: false, text: e?.message || String(e) }) } finally { setBusy('') }
  }

  return (
    <div className="rounded-2xl rounded-bl-lg border border-line bg-elevated p-4 min-w-0">
      <div className="flex items-center gap-2 mb-2 text-caption text-faint">
        <Cpu size={14} className="shrink-0" /> Answered by {label}{answer.providerModel ? ` · ${answer.providerModel}` : ''}{answer.ms ? ` · ${(answer.ms / 1000).toFixed(1)}s` : ''}{answer.stopped ? ' · stopped' : ''}
      </div>
      {answer.ok ? (
        <>
          <MarkdownLite text={parsed.body || '(empty answer)'} className="text-body leading-relaxed" />
          {!!answer.saved?.length && <p className="mt-3 flex flex-wrap items-center gap-2 text-caption text-dim"><Save size={12} aria-hidden="true" />Saved to the shared memory: {answer.saved.map(x => x.title).join(', ')}{onConnect && <button className="btn btn-sm btn-ghost" onClick={onConnect}>See or undo</button>}</p>}
          {(cited.length > 0 || siqCited.length > 0) && (
            <div className="mt-3 flex flex-wrap gap-2 text-caption">
              {siqCited.map(n => {
                const known = sources.includes('Studio IQ: ' + n)
                return known && onOpenPlace
                  ? <button key={'siq:' + n} className="chip !normal-case cursor-pointer hover:text-ink" title="Open YouTube" onClick={() => onOpenPlace('studioiq')}><BarChart3 size={12} /> YouTube: {n}</button>
                  : <span key={'siq:' + n} className={`chip !normal-case ${known ? '' : 'opacity-70'}`} title={known ? 'From your saved YouTube numbers' : 'Not in the context pack, check before trusting'}><BarChart3 size={12} /> YouTube: {n}{known ? '' : '?'}</span>
              })}
              {cited.map(n => {
                const p = pathForNote(n, sources)
                return p
                  ? <button key={n} className="chip !normal-case cursor-pointer hover:text-ink" title={'Open ' + p} onClick={() => (cc() as any).obsidianOpen(p)}>[[{n}]]</button>
                  : <span key={n} className="chip !normal-case opacity-70" title="Not in the context pack, check before trusting">[[{n}]]?</span>
              })}
            </div>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            <button className="btn btn-sm" disabled={!!busy} onClick={() => act('save')}>{busy === 'save' ? <Loader2 size={14} className="spin" /> : <Save size={14} />} Save to vault</button>
            <button className="btn btn-sm" disabled={!!busy} onClick={() => act('copy')}>{msg?.text === 'Copied.' ? <Check size={14} /> : <Copy size={14} />} Copy</button>
          </div>
          {msg && <div className={`mt-2 text-caption ${msg.ok ? 'text-ok' : 'text-bad'}`}>{msg.text}</div>}
          {onOpenPlace && parsed.actions.length > 0 && <ActionButtons actions={parsed.actions} onOpenPlace={onOpenPlace} />}
        </>
      ) : (
        <div role="alert" className={`text-caption flex items-start gap-2 ${answer.needsKey || answer.blocked || answer.noAccess ? 'text-warn' : 'text-bad'}`}>
          {answer.needsKey || answer.blocked || answer.noAccess ? <Lock size={14} className="mt-px shrink-0" /> : <AlertTriangle size={14} className="mt-px shrink-0" />}
          <span>{answer.noAccess ? '' : answer.needsKey ? 'No key: ' : answer.blocked ? 'Blocked by budget guard: ' : 'Error: '}{answer.error}</span>
          {answer.noAccess && onConnect && <button className="btn btn-sm" onClick={onConnect}>Open Connect AIs</button>}
        </div>
      )}
    </div>
  )
}

export default BrainChat
