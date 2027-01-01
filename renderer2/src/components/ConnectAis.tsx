// Notes > Connect AIs: one switch per AI, the folders it sees, the memory they share and what each one did.
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, BookOpen, Check, ChevronDown, Copy, Folder, FolderOpen, FolderPlus, History, KeyRound, Laptop, MessagesSquare, Plus, Share2, Undo2 } from 'lucide-react'
import { cc } from '../lib/api'
import { Segmented } from '../design/ui/toggle-group'
import { Button, Card, CardHead, EmptyNote, ErrorState, LoadingState } from './ui'
import { KEY_PAGE, MAKER, eventLine, folderLine, folderName, toggleFolder, type Access, type HubAi, type HubState } from '../lib/brainHub'

const hub = (op: string, a?: unknown): Promise<any> => (cc() as any).brainHub?.(op, a) ?? Promise.resolve({ ok: false, error: 'Restart LimeSauce, then try again.' })
const LEVELS: { value: Access; label: string }[] = [{ value: 'off', label: 'Off' }, { value: 'read', label: 'Read' }, { value: 'write', label: 'Read and save' }]
const when = (t: number) => new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
type Act = (op: string, a?: unknown, done?: string) => Promise<any>

function KeyForm({ ai, act, onClose }: { ai: HubAi; act: Act; onClose: () => void }) {
  const [value, setValue] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const save = async () => {
    if (!value.trim() || busy) return
    setBusy(true); setError('')
    // The key goes straight to the main process and is cleared here either way.
    const key = value; setValue('')
    const r = await act('set-key', { id: ai.id, key })
    setBusy(false)
    if (r?.ok) onClose(); else setError(r?.error || 'The key could not be saved.')
  }
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <input type="password" autoFocus autoComplete="off" value={value} onChange={e => setValue(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void save() }} aria-label={`${MAKER[ai.id]} API key`} placeholder={`${MAKER[ai.id]} API key`} className="input flex-1 min-w-[200px]" />
        <Button variant="primary" busy={busy} disabled={!value.trim()} onClick={() => void save()}>Save key</Button>
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
      </div>
      <p className="text-caption text-dim">Get one at {KEY_PAGE[ai.id]}. It stays on this PC and is only sent to {MAKER[ai.id]}, who may charge you per message.</p>
      {error && <p className="text-caption text-bad" role="alert">{error}</p>}
    </div>
  )
}

function Folders({ ai, all, memoryDir, act }: { ai: HubAi; all: HubState['folders']; memoryDir: string; act: Act }) {
  const names = all.map(f => f.name)
  const set = (folders: string[] | null) => void act('access', { id: ai.id, folders })
  return (
    <fieldset className="rounded-xl border border-line p-3 space-y-1" data-hub-folders={ai.id}>
      <legend className="sr-only">Folders {ai.name} can see</legend>
      <label className="flex min-h-7 items-center gap-2 text-body text-ink"><input type="checkbox" checked={!ai.folders} onChange={e => set(e.target.checked ? null : names)} />All folders, also new ones</label>
      <div className="grid gap-x-4 sm:grid-cols-2">
        {all.map(f => (
          <label key={f.name} className="flex min-h-7 min-w-0 items-center gap-2 text-body text-dim">
            <input type="checkbox" checked={!ai.folders || ai.folders.includes(f.name)} onChange={() => set(toggleFolder(ai.folders, names, f.name))} />
            <span className="truncate">{folderName(f.name)}</span><span className="text-caption text-faint tabular-nums">{f.notes}</span>
          </label>
        ))}
      </div>
      <p className="text-caption text-dim">It always sees the shared memory in {memoryDir}.</p>
    </fieldset>
  )
}

function Row({ ai, s, act, status, warn, children }: { ai: HubAi; s: HubState; act: Act; status: string; warn?: boolean; children?: React.ReactNode }) {
  const [open, setOpen] = useState(false)
  // The first switch from Off on an online AI is asked about once more: from then on notes leave this PC.
  const [ask, setAsk] = useState<Access | null>(null)
  const pick = (access: Access) => { if (access !== 'off' && ai.access === 'off' && MAKER[ai.id]) setAsk(access); else { setAsk(null); void act('access', { id: ai.id, access }) } }
  const usable = ai.online === undefined ? !!ai.connected : true
  return (
    <li className="space-y-3 border-t border-line px-4 py-3 first:border-t-0" data-hub-ai={ai.id}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="min-w-[180px] flex-1">
          <div className="text-body font-semibold text-ink">{ai.name}</div>
          <div className={`text-caption ${warn ? 'text-warn' : 'text-dim'}`}>{status}</div>
        </div>
        {usable && ai.access !== 'off' && <Button size="small" variant="ghost" aria-expanded={open} onClick={() => setOpen(v => !v)}><Folder size={14} aria-hidden="true" />{folderLine(ai.folders, s.folders.length)}<ChevronDown size={12} aria-hidden="true" className={open ? 'rotate-180' : ''} /></Button>}
        {usable && <Segmented<Access> label={`What ${ai.name} may do with your notes`} value={ask || ai.access} onValueChange={pick} items={LEVELS} />}
        {children}
      </div>
      {ask && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-warn/40 p-3" role="alertdialog" aria-label={`Let ${ai.name} see your notes?`}>
          <p className="min-w-[220px] flex-1 text-body text-ink">{ai.name} runs online. The notes it looks at are sent to {MAKER[ai.id]}. You can pick the folders next.</p>
          <Button size="small" variant="primary" onClick={() => { const access = ask; setAsk(null); setOpen(true); void act('access', { id: ai.id, access }) }}>Turn it on</Button>
          <Button size="small" onClick={() => setAsk(null)}>Keep it off</Button>
        </div>
      )}
      {usable && open && ai.access !== 'off' && <Folders ai={ai} all={s.folders} memoryDir={s.memoryDir} act={act} />}
    </li>
  )
}

function ChatRow({ ai, s, act }: { ai: HubAi; s: HubState; act: Act }) {
  const [key, setKey] = useState(false)
  const status = !ai.online ? 'Private. Nothing leaves this PC.' : ai.ready ? (ai.ownKey ? 'Ready, with your own key' : 'Ready') : 'Not set up yet'
  return <>
    <Row ai={ai} s={s} act={act} status={status} warn={!!ai.online && !ai.ready && ai.access !== 'off'}>
      {ai.online && !ai.ready && !key && <Button size="small" onClick={() => setKey(true)}><KeyRound size={14} aria-hidden="true" />Add key</Button>}
      {ai.ownKey && <Button size="small" variant="ghost" onClick={() => void act('drop-key', { id: ai.id }, `The ${ai.name} key was removed.`)}>Remove key</Button>}
    </Row>
    {key && <li className="px-4 pb-3"><KeyForm ai={ai} act={act} onClose={() => setKey(false)} /></li>}
  </>
}

function AppRow({ ai, s, act, onText }: { ai: HubAi; s: HubState; act: Act; onText: (t: string) => void }) {
  const [busy, setBusy] = useState(false), [ask, setAsk] = useState(false)
  const run = async (f: () => Promise<any>) => { setBusy(true); try { return await f() } finally { setBusy(false) } }
  const connect = () => run(async () => { setAsk(false); await act('connect', { id: ai.id }, `${ai.name} is connected and may read your notes. Close it and open it again so it sees them.`) })
  const again = () => run(async () => { const r = await act('add-app', { id: ai.id }); if (r?.ok) onText(r.text) })
  const status = ai.connected ? (ai.seenAt ? `Connected, last used ${when(ai.seenAt)}` : 'Connected, not used yet') : ai.found ? 'On this PC, not connected' : 'Not found on this PC'
  return <>
    <Row ai={ai} s={s} act={act} status={status}>
      {ai.custom && <Button size="small" variant="ghost" busy={busy} onClick={() => void again()}>New key</Button>}
      {ai.connected ? <Button size="small" busy={busy} onClick={() => void run(() => act('disconnect', { id: ai.id }, `${ai.name} can not see your notes any more.`))}>Disconnect</Button>
        : ai.found && !ask && <Button size="small" busy={busy} onClick={() => setAsk(true)}>Connect</Button>}
    </Row>
    {ask && <li className="px-4 pb-3"><div className="flex flex-wrap items-center gap-2 rounded-xl border border-warn/40 p-3" role="alertdialog" aria-label={`Connect ${ai.name}?`}>
      <p className="min-w-[220px] flex-1 text-body text-ink">This adds LimeSauce to the settings of {ai.name} and lets it read your notes. What it reads is sent to {MAKER[ai.id]}.</p>
      <Button size="small" variant="primary" onClick={() => void connect()}>Connect</Button><Button size="small" onClick={() => setAsk(false)}>Cancel</Button>
    </div></li>}
  </>
}

function OtherApp({ act, text, setText }: { act: Act; text: string; setText: (t: string) => void }) {
  const [name, setName] = useState(''), [open, setOpen] = useState(false), [copied, setCopied] = useState(false)
  const add = async () => { if (!name.trim()) return; const r = await act('add-app', { name }); if (r?.ok) { setText(r.text); setName(''); setOpen(false) } }
  if (text) return (
    <div className="space-y-2 border-t border-line px-4 py-3">
      <p className="text-body text-ink">Paste this into the MCP settings of that app. It holds a key that opens your notes, so do not share it. It is shown only once.</p>
      <pre className="max-h-48 overflow-auto rounded-lg border border-line bg-elevated p-3 text-caption text-dim" data-hub-text>{text}</pre>
      <div className="flex gap-2"><Button size="small" variant="primary" onClick={() => { void navigator.clipboard.writeText(text).then(() => setCopied(true)) }}>{copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}{copied ? 'Copied' : 'Copy'}</Button><Button size="small" onClick={() => { setText(''); setCopied(false) }}>Done</Button></div>
    </div>
  )
  return (
    <div className="border-t border-line px-4 py-3">
      {!open ? <Button size="small" variant="ghost" onClick={() => setOpen(true)}><Plus size={14} aria-hidden="true" />Add another app</Button> : (
        <div className="flex flex-wrap items-center gap-2">
          <input autoFocus value={name} onChange={e => setName(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void add() }} maxLength={40} placeholder="Name of the app" aria-label="Name of the app" className="input flex-1 min-w-[180px]" />
          <Button variant="primary" disabled={!name.trim()} onClick={() => void add()}>Add</Button><Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
          <p className="w-full text-caption text-dim">Works with any app on this PC that takes MCP servers. It may read your notes until you change that.</p>
        </div>
      )}
    </div>
  )
}

export default function ConnectAis({ onOpenNote }: { onOpenNote: (rel: string) => void }) {
  const [s, setS] = useState<HubState | null>(null), [error, setError] = useState('')
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null), [text, setText] = useState(''), [all, setAll] = useState(false), [restart, setRestart] = useState(false)
  const n = useRef(0)
  const load = useCallback(async () => {
    const mine = ++n.current
    const r = await hub('state').catch((e: any) => ({ ok: false, error: e?.message || String(e) }))
    if (mine !== n.current) return
    if (r?.ok) { setS(r); setError('') } else setError(r?.locked ? 'Notes are locked. Unlock them to see this page.' : r?.error || 'This page could not be read.')
  }, [])
  useEffect(() => {
    void load()
    let t: ReturnType<typeof setTimeout>
    const off = (cc() as any).onBrainHub?.(() => { clearTimeout(t); t = setTimeout(() => void load(), 250) })
    window.addEventListener('focus', load)
    return () => { clearTimeout(t); off?.(); window.removeEventListener('focus', load) }
  }, [load])
  const act: Act = useCallback(async (op, a, done) => {
    setMsg(null)
    const r = await hub(op, a).catch((e: any) => ({ ok: false, error: e?.message || String(e) }))
    if (!r?.ok) { if (op !== 'set-key') setMsg({ ok: false, text: r?.error || 'That did not work.' }) } else if (done || r.note) setMsg({ ok: true, text: r.note || done })
    await load()
    return r
  }, [load])
  const vault = async (op: 'pick' | 'create' | 'restart') => {
    const r = await cc().vaultSetup?.(op); if (!r || r.cancelled || op === 'restart') return
    setMsg(r.ok ? { ok: true, text: `Saved: ${r.path}. Restart LimeSauce to use it.` } : { ok: false, text: r.error || 'That did not work.' }); if (r.ok) setRestart(true)
  }

  if (error) return <ErrorState title="Connect AIs is not available" body={error} action={<Button onClick={() => void load()}>Try again</Button>} />
  if (!s) return <LoadingState label="Looking for your AIs" />
  const log = all ? s.log : s.log.slice(0, 8)
  return (
    <div className="max-w-[960px] space-y-6" data-connect-ais>
      <p className="max-w-3xl text-body text-dim">Your AIs can share one memory. What one saves, the others can read, unless it may come from a folder you kept from them. You decide who sees your notes. No AI can change or delete them; what it saves becomes a new note in {s.memoryDir}.</p>
      {msg && <p role={msg.ok ? 'status' : 'alert'} className={`text-body ${msg.ok ? 'text-ok' : 'text-bad'}`}>{msg.text}</p>}
      {s.broken && <p role="alert" className="text-body text-warn">The list of who may see your notes could not be read, so every AI is off. Set them again below.</p>}
      {(s.error || !s.writable) && (
        <Card className="p-4 space-y-3">
          <p className="flex items-start gap-2 text-body text-ink"><AlertTriangle size={16} className="shrink-0 text-warn" aria-hidden="true" />{s.error ? 'There is no notes folder yet. Pick one or make a new one first.' : 'AIs can read, but not save yet. Pick your notes folder once, so LimeSauce can make its own folder in it.'}</p>
          <div className="flex flex-wrap gap-2">
            <Button size="small" onClick={() => void vault('pick')}><FolderOpen size={14} aria-hidden="true" />Pick my notes folder</Button>
            {s.error && <Button size="small" onClick={() => void vault('create')}><FolderPlus size={14} aria-hidden="true" />Make a new one</Button>}
            {restart && <Button size="small" variant="primary" onClick={() => void vault('restart')}>Restart LimeSauce</Button>}
          </div>
        </Card>
      )}
      <Card>
        <CardHead icon={<MessagesSquare size={16} />} title="AIs in LimeSauce" sub="The ones that answer in the chat" />
        <ul>{s.chats.map(a => <ChatRow key={a.id} ai={a} s={s} act={act} />)}</ul>
      </Card>
      <Card>
        <CardHead icon={<Laptop size={16} />} title="Other apps on this PC" sub="They use your notes while LimeSauce is open" />
        <ul>{s.apps.map(a => <AppRow key={a.id} ai={a} s={s} act={act} onText={setText} />)}</ul>
        <OtherApp act={act} text={text} setText={setText} />
        <p className="border-t border-line px-4 py-3 text-caption text-dim">The ChatGPT and Gemini websites can not open a folder on your PC, so use their apps here.</p>
      </Card>
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <Card>
          <CardHead icon={<Share2 size={16} />} title="Shared memory" sub={s.memories.length ? `${s.memories.length === 60 ? 'The newest 60' : s.memories.length} saved` : 'Nothing saved yet'} />
          {!s.memories.length ? <EmptyNote text="Set an AI to Read and save, then tell it something to remember." /> : (
            <ul className="max-h-96 overflow-y-auto">{s.memories.map(m => (
              <li key={m.rel} className="border-t border-line first:border-t-0">
                <button type="button" className="w-full px-4 py-2 text-left hover:bg-elevated/60" onClick={() => onOpenNote(m.rel)}>
                  <span className="flex items-center gap-2 text-body font-semibold text-ink"><BookOpen size={14} aria-hidden="true" className="shrink-0 text-faint" /><span className="truncate">{m.title}</span></span>
                  <span className="block truncate text-caption text-dim">{m.text}</span>
                  <span className="block text-caption text-faint">{[m.by, when(m.at)].filter(Boolean).join(', ')}</span>
                </button>
                {!!m.hiddenFrom?.length && (
                  <div className="flex flex-wrap items-center gap-2 px-4 pb-2">
                    <span className="min-w-0 flex-1 text-caption text-dim">Not shown to {m.hiddenFrom.join(', ')}. It may hold something from a folder you kept from them.</span>
                    <Button size="small" onClick={() => void act('share', { rel: m.rel }, 'Shared. Every AI that is on can read it now.')} aria-label={`Share with all: ${m.title}`}>Share with all</Button>
                  </div>
                )}
              </li>
            ))}</ul>
          )}
        </Card>
        <Card>
          <CardHead icon={<History size={16} />} title="History" sub="What each AI read and saved" />
          {!log.length ? <EmptyNote text="No AI has used your notes from here yet." /> : (
            <ul className="max-h-96 overflow-y-auto">{log.map(e => (
              <li key={e.id} className="flex items-center gap-2 border-t border-line px-4 py-2 first:border-t-0">
                <span className="min-w-0 flex-1"><span className="block break-words text-body text-ink">{eventLine(e)}</span><span className="block text-caption text-faint">{when(e.at)}{e.undone ? ', undone' : ''}</span></span>
                {e.op === 'save' && !e.undone && !e.archive && <Button size="small" onClick={() => void act('undo', { id: e.id }, 'Undone. The note is in the backups folder.')} aria-label={`Undo: ${eventLine(e)}`}><Undo2 size={14} aria-hidden="true" />Undo</Button>}
              </li>
            ))}</ul>
          )}
          {s.log.length > 8 && <div className="border-t border-line px-4 py-2"><Button size="small" variant="ghost" onClick={() => setAll(v => !v)}>{all ? 'Show less' : 'Show more'}</Button></div>}
        </Card>
      </div>
    </div>
  )
}
