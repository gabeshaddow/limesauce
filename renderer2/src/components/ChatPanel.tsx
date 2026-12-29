// The chat that runs the app. It sits beside every page and stays open while you move around. The work happens in
// the main process (chat-agent.cjs): this draws it, sends what you type and passes on Yes, No and Stop.
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, ArrowUp, Check, Copy, FolderOpen, Hand, Loader2, Paperclip, Square, SquarePen, X } from 'lucide-react'
import { MarkdownLite } from './MarkdownLite'
import { SendTo } from './SendTo'
import { onFileSent } from '../lib/sendFile'
import { requestHandoff } from '../lib/handoff'
import { sendSongToLyrics } from '../lib/lyricStudio'
import { OPEN_CHAT_EVENT, bridge, cardsToOpen, chatNow, setupChat, toolLine, type ChatNow, useChatModel, type ChatFile, type ChatItem, type ChatState, type ChatTool } from '../lib/chatModel'

const EMPTY: ChatState = { items: [], busy: false, status: '', warn: '' }
const STARTERS = ['Find my newest video and shrink it under 10 MB', 'Make a picture of a rainy city window at night', 'What is working on YouTube in my niche?', 'What is running right now?']

function CopyText({ text }: { text: string }) {
  const [done, setDone] = useState(false)
  return <button className="btn btn-ghost btn-icon btn-sm" aria-label={done ? 'Copied' : 'Copy'} title="Copy" onClick={() => navigator.clipboard.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1200) }).catch(() => {})}>{done ? <Check size={14} /> : <Copy size={14} />}</button>
}

function FileCard({ f }: { f: ChatFile }) {
  const [error, setError] = useState('')
  const reveal = async () => { const r = await bridge()?.chat?.('reveal', { id: f.id }); if (r && !r.ok) setError(r.error) }
  return (
    <figure className="rounded-[var(--radius-control)] border border-line overflow-hidden bg-surface">
      {f.type === 'image' && <img src={f.url} alt={f.title} loading="lazy" className="block w-full max-h-[260px] object-contain bg-bg" />}
      {f.type === 'video' && <video src={f.url} controls preload="metadata" className="block w-full max-h-[260px] bg-bg" />}
      {f.type === 'audio' && <audio src={f.url} controls preload="metadata" className="block w-full p-2" />}
      <figcaption className="flex items-center gap-2 px-3 py-2 text-caption text-dim">
        <span className="flex-1 truncate" title={f.title}>{f.title}</span>
        {f.id && <button className="btn btn-ghost btn-sm" onClick={reveal}><FolderOpen size={14} aria-hidden="true" /> Show file</button>}
        {(f.type === 'image' || f.type === 'video' || f.type === 'audio') && <SendTo item={{ type: f.type, url: f.url, id: f.id, title: f.title, origin: 'Chat' }} exclude={['chat']} className="btn btn-ghost btn-sm" />}
      </figcaption>
      {error && <p role="alert" className="px-3 pb-2 text-caption text-bad">{error}</p>}
    </figure>
  )
}

/** Goes to a card's page. The first time, the Figgsfield page is also filled in when that was asked for; the Open button never does that again. */
function openCard(t: ChatTool, onPage: (page: string) => void, first = false) {
  if (t.open?.kind === 'song') { if (first) sendSongToLyrics({ file: t.open.file }); return onPage(t.page!) }
  onPage(t.page!)
  if (t.open) requestHandoff({ to: 'studio', text: '', settings: { kind: t.open.kind, ...(first && t.open.setup ? { setup: t.open.setup } : {}) } })
}

function ToolCard({ t, onPage }: { t: ChatTool; onPage: (page: string) => void }) {
  const live = t.status === 'running' || t.status === 'waiting'
  const answer = (yes: boolean) => bridge()?.chat?.('ask', { id: t.id, yes })
  return (
    <div className="chat-tool" data-status={t.status} data-tool={t.name}>
      <div className="flex items-center gap-2 min-w-0">
        <span className="shrink-0">{live ? <Loader2 size={14} className="spin text-accent" /> : t.status === 'ask' ? <Hand size={14} className="text-warn" /> : t.status === 'done' ? <Check size={14} className="text-accent" /> : t.status === 'error' ? <AlertTriangle size={14} className="text-bad" /> : <X size={14} className="text-faint" />}</span>
        <span className="text-body font-medium shrink-0">{t.label}</span>
        {t.status !== 'error' && t.status !== 'ask' && <span className="flex-1 min-w-0 truncate text-caption text-dim" title={toolLine(t)}>{toolLine(t)}</span>}
        {live && t.step !== '' && <button className="btn btn-ghost btn-sm" onClick={() => bridge()?.chat?.('stop', { id: t.id })}>Stop</button>}
        {t.page && (t.status === 'done' || (live && t.open)) && <button className="btn btn-ghost btn-sm" onClick={() => openCard(t, onPage)}>Open</button>}
      </div>
      {t.status === 'error' && <p role="alert" className="text-caption text-bad mt-2 break-words">{t.error}</p>}
      {t.ask && (
        <div className="mt-2 space-y-2" role="group" aria-label={t.ask.title}>
          <p className="text-body">{t.ask.title}</p>
          {t.ask.lines.map((l, i) => <p key={i} className="chat-exact">{l}</p>)}
          {t.ask.note && <p className="text-caption text-dim">{t.ask.note}</p>}
          <div className="flex gap-2"><button className="btn btn-sm btn-accent" onClick={() => answer(true)}>Yes, go ahead</button><button className="btn btn-sm" onClick={() => answer(false)}>No</button></div>
        </div>
      )}
      {t.lines.length > 0 && <ol className="mt-2 space-y-2">{t.lines.map((l, i) => <li key={i} className="chat-exact flex gap-1"><span className="flex-1">{l}</span><CopyText text={l} /></li>)}</ol>}
      {t.files.length > 0 && <div className={`mt-2 grid gap-2 ${t.files.length > 1 ? 'grid-cols-2' : ''}`}>{t.files.map((f, i) => <FileCard key={f.id || i} f={f} />)}</div>}
    </div>
  )
}

function Turn({ item, last, state, onPage }: { item: ChatItem; last: boolean; state: ChatState; onPage: (page: string) => void }) {
  if (item.role === 'user') {
    return (
      <div className="flex flex-col items-end gap-1">
        {item.text && <div className="chat-mine">{item.text}</div>}
        {!!item.files?.length && <p className="text-caption text-dim">{item.files.map((f) => f.title).join(', ')}</p>}
      </div>
    )
  }
  return (
    <div className="space-y-2 min-w-0" data-answer>
      {(item.tools || []).map((t) => <ToolCard key={t.id} t={t} onPage={onPage} />)}
      {item.text && <MarkdownLite text={item.text} className="text-body leading-relaxed break-words" />}
      {last && state.busy && state.status && <p role="status" className="flex items-center gap-2 text-caption text-dim"><Loader2 size={14} className="spin text-accent" /> {state.status}</p>}
      {item.stopped && <p className="text-caption text-faint">Stopped.</p>}
      {item.error && <p role="alert" className="text-body text-bad break-words">{item.error}</p>}
      {item.text && !(last && state.busy) && <div className="flex items-center gap-1 text-caption text-faint"><span className="truncate">{item.model}{item.online ? ', online' : ''}</span><CopyText text={item.text} /></div>}
    </div>
  )
}

export function ChatPanel({ open, onOpen, onClose, onPage, onNow }: { onNow: (now: ChatNow) => void; open: boolean; onOpen: () => void; onClose: () => void; onPage: (page: string) => void }) {
  const api = bridge()
  const model = useChatModel()
  const none = model?.ready === false
  const noModel = useRef(none); noModel.current = none
  const [state, setState] = useState<ChatState>(EMPTY)
  const [text, setText] = useState('')
  const [files, setFiles] = useState<ChatFile[]>([])
  const [note, setNote] = useState('')
  const [over, setOver] = useState(false)
  const box = useRef<HTMLTextAreaElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  // Pages the chat opened before this window started are not opened again.
  const opened = useRef<Set<string> | null>(null)
  const page = useRef(onPage); page.current = onPage

  const take = useCallback((s: any) => {
    if (!s?.items) return
    const next = cardsToOpen(s, opened.current)
    opened.current = next.seen
    for (const t of next.open) openCard(t, page.current, true)
    setState({ items: s.items, busy: !!s.busy, status: s.status || '', warn: s.warn || '', locked: !!s.locked })
  }, [])
  useEffect(() => {
    if (!api?.chat) return
    api.chat('state').then(take).catch(() => {})
    return api.onChat?.(take)
  }, [api, take])

  const send = useCallback(async (words: string, with_: ChatFile[] = []) => {
    if (!words.trim() && !with_.length) return false
    stick.current = true; setNote('')
    try {
      // What the Figgsfield page is set to goes along, so "make a video" uses the model and dials on screen.
      const create = await import('../figgsfield/core/chatSetup').then((m) => m.createSnapshot()).catch(() => null)
      const r = await bridge()?.chat?.('send', { text: words, files: with_.map((f) => f.id), page: window.location.hash.replace(/^#\/?/, ''), create })
      // An answer that failed says so in the chat. Only a message that was not taken is said here.
      if (r?.refused) { setNote(r.error); setText((t) => (t.trim() ? t + '\n' + words : words)); setFiles((f) => [...f, ...with_.filter((n) => !f.some((x) => x.id === n.id))]) }
    } catch (e: any) { setNote(e?.message || String(e)) }
    return true
  }, [])
  const submit = () => { if (state.busy || none) return; const t = text, f = files; if (!t.trim() && !f.length) return; setText(''); setFiles([]); send(t, f) }

  useEffect(() => {
    const h = (e: Event) => { const t = String((e as CustomEvent).detail || ''); onOpen(); if (t) { if (noModel.current) setText(t); else send(t) } setTimeout(() => box.current?.focus(), 60) }
    window.addEventListener(OPEN_CHAT_EVENT, h)
    return () => window.removeEventListener(OPEN_CHAT_EVENT, h)
  }, [onOpen, send])
  // A question waiting for a yes or no opens the panel, so nothing waits out of sight.
  const now = chatNow(state), asking = state.items.flatMap((i) => i.tools || []).find((t) => t.ask)?.ask?.title || ''
  useEffect(() => { onNow(now); if (now === 'ask') onOpen() }, [now, onNow, onOpen])
  const lastAnswer = !state.busy && state.items.length ? state.items[state.items.length - 1].text : ''
  useEffect(() => { const el = list.current; if (el && stick.current) el.scrollTop = el.scrollHeight }, [state, open])
  useEffect(() => { const el = box.current; if (el) { el.style.height = 'auto'; el.style.height = Math.min(el.scrollHeight, 160) + 'px' } }, [text, open])

  const attach = async (paths: string[]) => {
    if (!paths.length) return
    const r = await api.chat('attach', { files: paths })
    if (r?.files?.length) setFiles((f) => [...f, ...r.files.filter((n: ChatFile) => !f.some((x) => x.id === n.id))].slice(0, 12))
    setNote(r?.error || ''); box.current?.focus()
  }
  // A file from a Send to menu waits in the message box, like a dropped one. Nothing is sent until Send is pressed.
  const sentFile = useRef((_f: string) => {}); sentFile.current = (f) => { onOpen(); void attach([f]) }
  useEffect(() => onFileSent('chat', (f) => sentFile.current(f)), [])
  const drop = (e: React.DragEvent) => { e.preventDefault(); setOver(false); attach([...(e.dataTransfer.files || [])].map((f) => api?.pathForFile?.(f) || '').filter(Boolean)) }

  if (!open) return null
  return (
    <aside className="chat-panel" aria-label="Chat" data-chat-panel data-over={over || undefined}
      onDragOver={(e) => { e.preventDefault(); setOver(true) }} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false) }} onDrop={drop}>
      <div className="flex items-center gap-1 h-12 pl-4 pr-2 shrink-0 border-b border-line">
        <h2 className="flex-1 text-heading font-semibold">Chat</h2>
        {(state.items.length > 0 || state.locked) && <button className="btn btn-ghost btn-sm" onClick={() => { api.chat('clear'); setNote('') }} title="Clears this chat and stops what it started"><SquarePen size={14} aria-hidden="true" /> New chat</button>}
        <button className="btn btn-ghost btn-icon" onClick={onClose} title="Close chat" aria-label="Close chat"><X size={16} /></button>
      </div>
      <p className="sr-only" role="status" aria-live="polite">{asking ? 'The chat asks: ' + asking : lastAnswer}</p>
      <div ref={list} className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 py-4 space-y-6" onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60 }}>
        {state.locked && <p className="text-body text-dim">This chat has words from your notes, and your notes are locked. Unlock them in Notes, or start a new chat. A new chat clears this one.</p>}
        {none && (
          <div className="card space-y-2 p-4" data-chat-none>
            <p className="text-body font-medium text-ink">No chat model yet</p>
            <p className="text-body text-dim">{model?.missing === 'signin' ? 'The model you picked needs you to sign in first. Pick another one, or get a free one that runs on this PC.' : model?.missing === 'off' ? 'Chat models run in Ollama, a free program, and it is not running. If you have it, open it. If not, press Set up chat.' : 'The chat needs a model that can answer. You can get a free one that runs on this PC. All other pages work without it.'}</p>
            <button className="btn btn-accent" onClick={setupChat} data-setup-chat>Set up chat</button>
          </div>
        )}
        {!none && !state.items.length && !state.locked && (
          <div className="space-y-3 pt-2">
            <p className="text-body text-dim">Say what you want. The chat can find your files, make pictures, videos, songs and thumbnails, fill in the Figgsfield page, stop what is being made, find and save prompts, shrink, convert, upscale, download, cut clips, draft posts and open any page. Pictures and videos use the model set on Figgsfield and show there. It never posts, buys or deletes.</p>
            <div className="flex flex-col items-start gap-2">{STARTERS.map((s) => <button key={s} className="btn btn-sm !whitespace-normal text-left !h-auto py-2" onClick={() => send(s)}>{s}</button>)}</div>
          </div>
        )}
        {state.items.map((i, n) => <Turn key={i.id} item={i} last={n === state.items.length - 1} state={state} onPage={onPage} />)}
      </div>
      <div className="shrink-0 px-3 pb-3 pt-2 space-y-2">
        {(note || state.warn) && <p role="alert" className="text-caption text-warn">{note || state.warn}</p>}
        <div className="chat-box">
          {files.length > 0 && <div className="flex flex-wrap gap-2 px-2 pt-2">{files.map((f) => <span key={f.id} className="chip !normal-case max-w-full"><span className="truncate">{f.title}</span><button className="-my-1 -mr-2 grid size-6 shrink-0 place-items-center rounded hover:text-ink" title="Remove" aria-label={'Remove ' + f.title} onClick={() => setFiles((l) => l.filter((x) => x.id !== f.id))}><X size={12} /></button></span>)}</div>}
          <textarea ref={box} rows={1} value={text} aria-label="Message" placeholder={over ? 'Drop it here' : 'Ask, or say what to make'} onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit() } }} />
          <div className="flex items-center gap-1 px-2 pb-2">
            <button className="btn btn-ghost btn-icon btn-sm" aria-label="Add files" title="Add files, or drop them here" onClick={async () => { const r = await api.chat('pick'); attach(r?.files || []) }}><Paperclip size={16} /></button>
            <span className="flex-1 min-w-0 text-caption text-faint" data-chat-where>{none ? 'No chat model yet' : model ? (model.online ? `Goes online to ${model.label}: your messages, what the chat reads, your Figgsfield settings` : `${model.label}, on this PC`) : ''}</span>
            {state.busy ? <button className="btn btn-icon btn-sm" aria-label="Stop the answer" title="Stop" onClick={() => api.chat('stop')}><Square size={14} /></button>
              : <button className="btn btn-accent btn-icon btn-sm" aria-label="Send" title="Send" disabled={none || (!text.trim() && !files.length)} onClick={submit}><ArrowUp size={16} /></button>}
          </div>
        </div>
      </div>
    </aside>
  )
}
