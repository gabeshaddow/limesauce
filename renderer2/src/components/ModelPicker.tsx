// The chat model button in the top bar. One choice for the whole app: the chat, the brain chat and the
// writing helpers use it. Picture, video and music models are picked on their own pages.
import React, { useCallback, useEffect, useState } from 'react'
import { Check, ChevronDown, Cloud, Cpu, Download, Loader2 } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '../design/ui/popover'
import { SETUP_CHAT_EVENT, bridge, useChatModel, type ChatModelGroup } from '../lib/chatModel'
import { pulling, pullPercent, useModelPull } from '../lib/modelPull'
import { BestTag, GetModels, PullStatus } from './GetModels'

const STATE = { ready: 'Ready', loaded: 'In memory', off: 'Off' } as const

/** The owner's own key for an online AI. */
const KEYS = { claude: ['anthropic', 'Anthropic'], chatgpt: ['openai', 'OpenAI'], gemini: ['gemini', 'Google'] } as const
export const takesKey = (id: string): id is keyof typeof KEYS => id in KEYS
export function AiKey({ who, onSaved }: { who: keyof typeof KEYS; onSaved: () => void }) {
  const [id, maker] = KEYS[who]
  const [open, setOpen] = useState(false)
  const [value, setValue] = useState('')
  const [error, setError] = useState('')
  const save = async () => {
    if (!value.trim()) return
    // The key goes straight to the main process and is cleared here either way.
    const r = await bridge()?.llmSetKey?.(id, value)
    setValue('')
    if (!r?.ok) { setError(r?.error || 'The key could not be saved.'); return }
    setOpen(false); onSaved()
  }
  if (!open) return <button className="btn btn-sm mx-2 mb-1" onClick={() => { setOpen(true); setError('') }}>Add key</button>
  return (
    <div className="px-2 pb-2 space-y-2">
      <div className="flex gap-2">
        <input type="password" autoFocus autoComplete="off" value={value} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') save() }}
          aria-label={maker + ' API key'} placeholder={maker + ' API key'} className="input flex-1 min-w-0" />
        <button className="btn btn-accent" disabled={!value.trim()} onClick={save}>Save</button>
      </div>
      <p className="text-caption text-faint">Kept on this PC. It is only sent to {maker}, who may charge you per message.</p>
      {error && <p className="text-caption text-bad" role="alert">{error}</p>}
    </div>
  )
}

export function ModelPicker() {
  const now = useChatModel()
  const [open, setOpen] = useState(false)
  const [groups, setGroups] = useState<ChatModelGroup[] | null>(null)
  const [error, setError] = useState('')
  const [getting, setGetting] = useState(false)
  const job = useModelPull(), busy = pulling(job), local = groups?.find((g) => g.id === 'local')
  const load = useCallback(async () => {
    try { const r = await bridge()?.chatModel?.('list'); if (r?.ok) { setGroups(r.groups); setError(''); return r.groups as ChatModelGroup[] } else setError(r?.error || 'The models could not be listed.') }
    catch (e: any) { setError(e?.message || String(e)) }
  }, [])
  // Ollama was off and is on now: show the models that are here, not the ones to download.
  const wake = useCallback(async () => { if ((await load())?.find((g) => g.id === 'local')?.models.length) setGetting(false) }, [load])
  useEffect(() => { if (open && now?.ready && local?.ready === false) wake() }, [open, now?.ready, local?.ready, wake])
  // A finished download shows up in the open list by itself.
  useEffect(() => { if (job?.status === 'done') load() }, [job?.status, load])
  const pick = async (id: string) => {
    const r = await bridge()?.chatModel?.('set', id)
    if (r && r.ok === false) { setError(r.error || 'That model could not be picked.'); return }
    if (job?.status === 'done' && id === 'local:' + job.name) bridge()?.chatModel?.('pull-clear')
    setOpen(false)
  }
  useEffect(() => { const h = () => { setError(''); setGetting(true); setOpen(true); load() }; window.addEventListener(SETUP_CHAT_EVENT, h); return () => window.removeEventListener(SETUP_CHAT_EVENT, h) }, [load])
  const none = now?.ready === false
  const label = none ? 'Set up chat' : now?.label || 'Chat model'
  const Icon = now?.online && !none ? Cloud : Cpu
  return (
    <Popover open={open} onOpenChange={(o) => { setOpen(o); if (o) { setGetting(none); setError(''); load() } else if (job?.status === 'done') bridge()?.chatModel?.('pull-clear') }}>
      <PopoverTrigger asChild>
        <button className="model-button" aria-label={(none ? 'Set up chat' : 'Chat model: ' + (now?.label || 'not picked')) + (busy ? ', downloading another model' : '')} title={none ? 'No chat model on this PC yet' : 'Chat model'} data-model-picker data-none={none || undefined}>
          <Icon size={16} aria-hidden="true" className={now?.online || none ? 'text-dim' : 'text-accent'} />
          <span className={(none ? '' : 'hidden xl:inline ') + 'truncate max-w-[180px]'}>{label}</span>
          {busy && job && <span className="text-caption text-accent tabular-nums inline-flex items-center gap-1" title={'Downloading ' + job.label}><Download size={12} aria-hidden="true" />{pullPercent(job)}%</span>}
          <ChevronDown size={14} aria-hidden="true" className="hidden xl:inline text-faint" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[340px] max-w-[calc(100vw-24px)] max-h-[min(70vh,560px)] overflow-y-auto p-2" aria-label="Chat model">
        {error && <p role="alert" className="p-3 text-body text-bad">{error}</p>}
        {getting ? <GetModels off={local?.ready === false} installed={local?.installed} onCheck={wake} job={job} onBack={() => { setGetting(false); load() }} onUse={pick} /> : <>
        {!groups && !error && <p className="flex items-center gap-2 p-3 text-body text-dim"><Loader2 size={14} className="spin" /> Looking for models</p>}
        {(groups || []).map((g) => (
          <section key={g.id} aria-label={g.label} className="pb-2">
            <div className="px-2 pt-2 pb-1">
              <h3 className="text-body font-semibold">{g.label}</h3>
              <p className="text-caption text-faint">{g.note}</p>
            </div>
            {g.models.map((m) => {
              const on = now?.id === m.id, off = !g.ready || m.state === 'off'
              return (
                <button key={m.id} aria-pressed={on} disabled={off} onClick={() => pick(m.id)} data-model={m.id} className="model-row">
                  <span className="w-4 shrink-0 text-accent">{on && <Check size={14} aria-hidden="true" />}</span>
                  <span className="flex-1 min-w-0"><span className="flex items-center gap-2 text-body"><span className="truncate">{m.label}</span>{m.best && <BestTag>{m.best}</BestTag>}</span>{m.detail && <span className="block truncate text-caption text-faint">{m.detail}</span>}</span>
                  {g.id === 'local' && <span className={`text-caption shrink-0 ${m.state === 'loaded' ? 'text-accent' : 'text-faint'}`}>{STATE[m.state]}</span>}
                </button>
              )
            })}
            {g.id === 'local' && job && <PullStatus job={job} onUse={pick} />}
            {g.id === 'local' && <button className="model-row" onClick={() => { setError(''); setGetting(true) }} data-get-more><span className="w-4 shrink-0 text-accent"><Download size={14} aria-hidden="true" /></span><span className="flex-1 min-w-0"><span className="block text-body">Get more models</span>{g.best && <span className="block text-caption text-dim" data-best-to-get>Best for this PC: {g.best.label}</span>}</span></button>}
            {takesKey(g.id) && !g.ready && <AiKey who={g.id} onSaved={load} />}
          </section>
        ))}
        {groups && <p className="px-2 py-2 border-t border-line text-caption text-faint">For chat and writing. Pictures, videos and music use the models picked on their own pages.</p>}
        </>}
      </PopoverContent>
    </Popover>
  )
}
