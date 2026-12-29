// The one setup window. It asks for everything LimeSauce can connect, in one place: who you are, the free helpers,
// ComfyUI and a first model, a chat model, your accounts, and the optional extras. The list on the left shows what is
// ready. Every part can be skipped, in any order, and a download carries on while you move to the next part.
// It opens by itself once per PC (localStorage flag) and again from Home, Settings and the profile menu.
// Nothing asks for a payment or a password, and nothing is fetched until a button is pressed.
import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CheckCircle2, Circle, CircleDot, ExternalLink, FolderOpen, FolderPlus, Loader2, MonitorPlay, RotateCw, Star } from 'lucide-react'
import maker from '../../../config/maker.json' with { type: 'json' }
import type { XportApi, XportPromoReply } from '../lib/xport'
import { promoOff } from '../lib/xport'
import { Dialog, DialogContent, DialogTitle } from '../design/ui/dialog'
import { GithubMark, XMark } from './ProfileMenu'
import { Button } from './ui'
import { LimeMark } from './brand/LimeSauceLogo'
import { AddAccount, usePlatforms } from './AddAccount'
import { AccountAvatar } from './AccountBits'
import { HelpersPanel } from './GetHelpers'
import { GetComfy } from './GetComfy'
import { GetModels } from './GetModels'
import { AiKey, takesKey } from './ModelPicker'
import { KeySetup } from './BrollKeys'
import { OwnerProfile } from './OwnerProfile'
import { PhoneUpdates } from './PhoneUpdates'
import { useSetupCheck } from './SetupCheck'
import { ExplicitWarning } from './ExplicitWarning'
import { MAKES, countWord, fmtCount, stateWords, suggestedPlatforms, useAccounts, type MakeId } from '../lib/accounts'
import { HELPER_IDS, percent, useHelpers } from '../lib/helpers'
import { comfyPercent, useComfyGet } from '../lib/getComfy'
import { bridge, useChatModel, type ChatModelGroup } from '../lib/chatModel'
import { pullPercent, pulling, useModelPull } from '../lib/modelPull'
import { getProfileName, setProfileName } from '../lib/profile'
import { PARTS, PART_NAMES, POSTIZ_KEY_CHANGED, partState, readPart, savePart, useExtras, useModelDownload, type Facts, type PartId } from '../lib/setupWindow'
import { cc } from '../lib/api'
import { markWelcomeSeen } from '../lib/welcomeSeen'

const StarterModels = lazy(() => import('./CivitaiBrowser').then(m => ({ default: m.StarterModels })))
const CivitaiKey = lazy(() => import('./CivitaiBrowser').then(m => ({ default: m.CivitaiKey })))

// Same escape hatch as XportRoom: the xport bridge is not part of CCApi.
const api = (): XportApi | undefined => (window as unknown as { cc?: { xport?: XportApi } }).cc?.xport

function LinkRow({ data, href, iconEl, title, sub }: { data: string; href: string; iconEl: React.ReactNode; title: string; sub?: string }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" data-welcome={data}
      className="flex items-center gap-3 rounded-[var(--radius-sm)] border border-line bg-bg/40 px-3 py-2 transition-colors hover:border-line-strong">
      <span className="grid h-6 w-6 flex-none place-items-center text-dim">{iconEl}</span>
      <span className="min-w-0 flex-1 text-left">
        <span className="block truncate text-body font-medium text-ink">{title}</span>
        {sub && <span className="block text-caption text-faint">{sub}</span>}
      </span>
      <ExternalLink size={14} className="flex-none text-faint" aria-hidden="true" />
    </a>
  )
}

function Chip({ on, onClick, children, ...rest }: { on: boolean; onClick: () => void; children: React.ReactNode } & Record<`data-${string}`, string>) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} {...rest}
      className={'min-h-8 rounded-[var(--radius-sm)] border px-3 text-body transition-colors ' + (on ? 'border-accent bg-elevated font-semibold text-ink' : 'border-line bg-surface text-dim hover:border-line-strong hover:text-ink')}>
      {children}
    </button>
  )
}

const Head = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <div>
    <h2 tabIndex={-1} data-step-title className="font-display text-title font-semibold text-ink outline-none">{title}</h2>
    <p className="mt-1 max-w-[62ch] text-body text-dim">{children}</p>
  </div>
)

/** One thing to connect inside a part: its name, whether it is here, and what to do. */
function Item({ name, ok, words, children, data }: { name: string; ok: boolean; words: string; children?: React.ReactNode; data: string }) {
  return (
    <section className="space-y-3 rounded-[var(--radius-card)] border border-line p-4" data-setup-item={data} data-ok={ok} aria-label={name}>
      <div className="flex items-start gap-3">
        {ok ? <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-ok" aria-hidden="true" /> : <Circle size={16} className="mt-0.5 shrink-0 text-faint" aria-hidden="true" />}
        <div className="min-w-0 flex-1"><h3 className="text-body font-semibold text-ink">{name}</h3><p className="text-caption text-dim">{words}</p></div>
      </div>
      {children}
    </section>
  )
}

/** An optional thing, closed until it is wanted. */
function Extra({ name, on, line, children, data }: { name: string; on: boolean; line: string; children: React.ReactNode; data: string }) {
  const [open, setOpen] = useState(false)
  return (
    <details className="rounded-[var(--radius-card)] border border-line" open={open} onToggle={e => setOpen(e.currentTarget.open)} data-setup-extra={data} data-ok={on}>
      <summary className="flex min-h-10 cursor-pointer items-center gap-3 px-4 py-3">
        {on ? <CheckCircle2 size={16} className="shrink-0 text-ok" aria-hidden="true" /> : <Circle size={16} className="shrink-0 text-faint" aria-hidden="true" />}
        <span className="min-w-0 flex-1"><span className="block text-body font-semibold text-ink">{name}</span><span className="block text-caption text-dim">{line}</span></span>
        <span className="shrink-0 text-caption text-dim underline underline-offset-2">{open ? 'Close' : on ? 'Change' : 'Set up'}</span>
      </summary>
      {open && <div className="border-t border-line p-4">{children}</div>}
    </details>
  )
}

function ChatPart() {
  const now = useChatModel(), job = useModelPull()
  const [groups, setGroups] = useState<ChatModelGroup[] | null>(null)
  const [error, setError] = useState('')
  const load = useCallback(async () => {
    try { const r = await bridge()?.chatModel?.('list'); if (r?.ok) { setGroups(r.groups); setError('') } else setError(r?.error || 'The chat models could not be listed.') } catch (e: any) { setError(e?.message || String(e)) }
  }, [])
  useEffect(() => { void load(); window.addEventListener('focus', load); return () => window.removeEventListener('focus', load) }, [load, job?.status])
  const use = async (id: string) => {
    const r = await bridge()?.chatModel?.('set', id)
    if (r?.ok === false) { setError(r.error || 'That model could not be picked.'); return }
    if (job?.status === 'done') void bridge()?.chatModel?.('pull-clear')
    void load()
  }
  const local = groups?.find(g => g.id === 'local'), online = (groups || []).filter(g => g.id !== 'local'), ready = !!now && now.ready !== false
  return (
    <div className="space-y-4">
      {ready && <p className="flex items-center gap-2 text-body text-ok" role="status" data-chat-ready><CheckCircle2 size={16} aria-hidden="true" />Chat is ready with {now!.label}.</p>}
      {error && <p role="alert" className="text-caption text-bad">{error}</p>}
      <section className="space-y-1 rounded-[var(--radius-card)] border border-line p-4" aria-label="On this PC">
        <h3 className="text-body font-semibold text-ink">On this PC, free and private</h3>
        {!groups ? <p className="flex items-center gap-2 text-caption text-dim"><Loader2 size={12} className="spin" aria-hidden="true" />Looking for models</p>
          : ready && now!.kind === 'local' ? <details><summary className="min-h-6 cursor-pointer text-caption text-dim">Get another model</summary><GetModels job={job} off={local?.ready === false} installed={local?.installed} onCheck={load} onUse={use} /></details>
          : <GetModels job={job} off={local?.ready === false} installed={local?.installed} onCheck={load} onUse={use} />}
      </section>
      {online.map(g => (
        <section key={g.id} className="space-y-2 rounded-[var(--radius-card)] border border-line p-4" aria-label={g.label} data-setup-chat={g.id}>
          <h3 className="text-body font-semibold text-ink">{g.label}</h3>
          <p className="text-caption text-dim">{g.note}</p>
          {g.ready && g.models[0] && now?.kind !== g.id && <button type="button" className="btn btn-sm" onClick={() => void use(g.models[0].id)}>Use {g.models[0].label}</button>}
          {takesKey(g.id) && !g.ready && <div className="-mx-2"><AiKey who={g.id} onSaved={load} /></div>}
        </section>
      ))}
    </div>
  )
}

function PostingKey({ on, pasted, onSaved }: { on: boolean; /** The key was pasted here, so it can be removed here. */ pasted: boolean; onSaved: () => void }) {
  const [key, setKey] = useState('')
  const [msg, setMsg] = useState('')
  const put = async (k: string) => {
    setKey('')
    const r = await (window as any).cc?.post?.('setKey', k).catch((e: any) => ({ ok: false, error: e?.message }))
    setMsg(r?.ok ? (k ? 'Saved, encrypted on this PC.' : 'The key was removed.') : r?.error || 'Not saved.')
    if (r?.ok) { onSaved(); window.dispatchEvent(new Event(POSTIZ_KEY_CHANGED)) }
  }
  return (
    <div className="space-y-3 text-body text-dim">
      <ol className="list-decimal space-y-1 pl-6">
        <li>Install Postiz, a free program that runs on your own PC. <button type="button" className="underline underline-offset-2 hover:text-ink" onClick={() => void cc().openExternal('https://docs.postiz.com')}>The Postiz guide</button> shows how. This is the longest step here.</li>
        <li>Connect your channels in Postiz.</li>
        <li>In Postiz, open Settings, copy the Public API key and paste it here.</li>
      </ol>
      <form className="flex flex-wrap gap-2" onSubmit={e => { e.preventDefault(); void put(key) }}>
        <input type="password" autoComplete="off" className="input min-w-[200px] flex-1" aria-label="Postiz API key" placeholder={on ? 'Paste a new key' : 'Paste the Postiz key'} value={key} onChange={e => setKey(e.target.value)} />
        <button className="btn" disabled={!key.trim()}>Save key</button>
        {pasted && <button type="button" className="btn btn-ghost" onClick={() => void put('')} data-setup-posting-remove>Remove key</button>}
      </form>
      {msg && <p role="status" className="text-caption">{msg}</p>}
      <p className="text-caption text-faint">Nothing is ever posted without your click. Without Postiz you can still make every version and upload it yourself.</p>
    </div>
  )
}

function Notes({ onRestart }: { onRestart: () => void }) {
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const act = async (op: 'pick' | 'create') => {
    const r = await cc().vaultSetup?.(op)
    if (!r || r.cancelled) return
    setMsg(r.ok ? { ok: true, text: `Saved: ${r.path}. It opens after the restart at the end.` } : { ok: false, text: r.error || 'That did not work.' })
    if (r.ok) onRestart()
  }
  return (
    <div className="space-y-3">
      <p className="text-body text-dim">Search your notes and ask the chat about them. It reads a folder of plain notes, like an Obsidian vault. Nothing is uploaded unless you let an online AI read them, in Notes, Connect AIs. No AI can change them.</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn btn-sm" onClick={() => void act('pick')} data-setup-notes-pick><FolderOpen size={12} aria-hidden="true" />Pick my notes folder</button>
        <button type="button" className="btn btn-sm" onClick={() => void act('create')} data-setup-notes-create><FolderPlus size={12} aria-hidden="true" />Make a new one</button>
      </div>
      {msg && <p role="status" className={'text-caption break-words ' + (msg.ok ? 'text-ok' : 'text-bad')}>{msg.text}</p>}
    </div>
  )
}

export function WelcomeOverlay({ onClose, onOpenPlace, start }: { onClose: () => void; onOpenPlace?: (place: string) => void; /** The part to open on; without one, where it was left. */ start?: PartId | '' }) {
  const [part, setPart] = useState<PartId>(() => start || readPart())
  const [promo, setPromo] = useState<XportPromoReply | null>(null)
  const [name, setName] = useState(() => getProfileName())
  const [makes, setMakes] = useState<MakeId[]>([])
  const [added, setAdded] = useState<string[]>([])
  const [notesSet, setNotesSet] = useState(false)
  const [early, setEarly] = useState(false) // the models are looked at before ComfyUI is here
  const [helperSet, setHelperSet] = useState(false)
  const [profileSaved, setProfileSaved] = useState(false)
  const bodyRef = useRef<HTMLDivElement>(null)
  const platforms = usePlatforms()
  const { snap } = useAccounts()
  const { r: check, run } = useSetupCheck()
  const helpers = useHelpers(), chat = useChatModel(), pull = useModelPull(), modelAt = useModelDownload()
  const { now: extras, look } = useExtras()
  const comfyGet = useComfyGet(), getting = comfyGet?.job?.state === 'running'
  useEffect(() => {
    let live = true
    api()?.promo?.().then(r => { if (live && r) setPromo(r) }).catch(() => {})
    return () => { live = false }
  }, [])
  useEffect(() => { if (start) setPart(start) }, [start])
  // Coming back from a download page or a folder looks again by itself; so does a model that just arrived.
  useEffect(() => { const again = () => void run(); window.addEventListener('focus', again); return () => window.removeEventListener('focus', again) }, [run])
  useEffect(() => { if (modelAt == null) void run() }, [modelAt == null, run]) // eslint-disable-line react-hooks/exhaustive-deps
  // ComfyUI came or went: look again, so its line is never old.
  const comfyIs = comfyGet ? `${comfyGet.here} ${comfyGet.restart}` : '', comfyWas = useRef('')
  useEffect(() => { if (comfyWas.current && comfyIs !== comfyWas.current) void run(); if (comfyIs) comfyWas.current = comfyIs }, [comfyIs, run])
  // Each part starts at its top with the keyboard on its heading, so a screen reader hears where it is.
  useEffect(() => { savePart(part); bodyRef.current?.scrollTo(0, 0); bodyRef.current?.querySelector<HTMLElement>('[data-step-title]')?.focus({ preventScroll: true }) }, [part])

  const comfy = check?.items?.find(i => i.id === 'comfyui'), model = check?.items?.find(i => i.id === 'models'), card = check?.items?.find(i => i.id === 'gpu')
  const running = helpers?.job?.state === 'running'
  // A notes folder picked in an earlier visit still waits for its restart.
  const notesWait = notesSet || extras.notesRestart
  const facts: Facts = {
    name, helpersReady: helpers?.items.filter(i => i.ready).length || 0, helpersAll: helpers?.items.length || 0, helpersPercent: running ? percent(helpers!.job!) : null,
    comfy: !!comfy?.ok, comfyPercent: getting ? comfyPercent(comfyGet!.job!) : null, model: !!model?.ok, modelPercent: modelAt, chat: !!chat && chat.ready !== false, chatPercent: pulling(pull) ? pullPercent(pull!) : null,
    accounts: snap.accounts.length, extras: [extras.broll, extras.notes || notesWait, extras.channel, extras.posting, extras.phone].filter(Boolean).length,
  }
  const state = partState(part, facts), at = PARTS.indexOf(part)
  const downloading = facts.helpersPercent != null || getting || facts.modelPercent != null || facts.chatPercent != null
  const restart = notesWait || helperSet || profileSaved || !!comfy?.restart || !!helpers?.items.some(i => i.restart)
  const goalInfo = MAKES.find(m => m.id === makes[0])
  const ordered = useMemo(() => { const order = suggestedPlatforms(makes); return [...platforms].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id)) }, [platforms, makes])
  const livePromo = promo?.promo

  /** Save the name and, when the profile has no line yet, what they make. Both stay on this PC. */
  const saveYou = async () => {
    setProfileName(name)
    const ask = cc().owner
    if (!ask) return
    try {
      const owner = (await ask('get'))?.owner
      if (!owner) return
      const about = owner.about || (makes.length ? 'Makes ' + makes.map(m => MAKES.find(x => x.id === m)!.label.toLowerCase()).join(', ') + '.' : '')
      const next = { ...owner, name: name.trim().slice(0, 80) || owner.name, about }
      if (next.name !== owner.name || next.about !== owner.about) await ask('set', { owner: next })
    } catch { /* the profile can be filled in later in Settings */ }
  }
  const go = (p: PartId) => { if (part === 'you') void saveYou(); setPart(p) }
  const close = () => { if (part === 'you') void saveYou(); markWelcomeSeen(); onClose() }
  const finish = (place?: string) => { savePart('you'); close(); if (place && onOpenPlace) onOpenPlace(place) }
  const restartNow = () => { savePart('you'); markWelcomeSeen(); void cc().vaultSetup?.('restart') }
  const toggle = (v: MakeId) => setMakes(l => (l.includes(v) ? l.filter(x => x !== v) : [...l, v]))

  return (
    <Dialog open onOpenChange={o => { if (!o) close() }}>
      <DialogContent aria-describedby={undefined} data-welcome data-welcome-step={part} overlayClassName="z-[95]"
        className="z-[95] flex h-[min(720px,calc(100vh-32px))] w-[min(980px,calc(100vw-32px))] overflow-hidden p-0"
        onOpenAutoFocus={e => { e.preventDefault(); bodyRef.current?.querySelector<HTMLElement>('[data-step-title]')?.focus() }}
        onPointerDownOutside={e => e.preventDefault()} onInteractOutside={e => e.preventDefault()}>
        <nav aria-label="Setup parts" className="flex w-48 shrink-0 flex-col gap-1 overflow-y-auto border-r border-line p-3 sm:w-60">
          <div className="flex items-center gap-2 px-3 pb-3 pt-2"><LimeMark size={24} /><DialogTitle className="pr-0 text-section">Set up LimeSauce</DialogTitle></div>
          {PARTS.map(p => {
            const s = partState(p, facts)
            const Icon = s.kind === 'ready' ? CheckCircle2 : s.kind === 'working' ? Loader2 : s.kind === 'some' ? CircleDot : Circle
            return (
              <button key={p} type="button" aria-current={p === part ? 'step' : undefined} onClick={() => go(p)} data-setup-part={p} data-state={s.kind}
                className={'flex min-h-10 shrink-0 items-center gap-3 rounded-[var(--radius-control)] px-3 py-1 text-left transition-colors ' + (p === part ? 'bg-elevated text-ink' : 'text-dim hover:bg-elevated/60 hover:text-ink')}>
                <Icon size={16} aria-hidden="true" className={'shrink-0 ' + (s.kind === 'ready' ? 'text-ok' : s.kind === 'working' ? 'spin text-accent' : s.kind === 'some' ? 'text-warn' : 'text-faint')} />
                <span className="min-w-0 flex-1"><span className={'block truncate text-body ' + (p === part ? 'font-semibold' : '')}>{PART_NAMES[p]}</span>{s.words && <span className="block truncate text-caption tabular-nums text-faint">{s.words}</span>}</span>
              </button>
            )
          })}
        </nav>

        <div className="flex min-w-0 flex-1 flex-col">
          <div ref={bodyRef} className="min-h-0 flex-1 space-y-4 overflow-y-auto p-6 pr-12" data-setup-body={part}>
            {part === 'you' && <>
              <Head title="Welcome to LimeSauce"><span className="font-medium text-ink">100% free, forever.</span> No account, no Pro tier, no paywall. Connect what you want in this one window and skip the rest. You can open it again any time.</Head>
              <div className="space-y-2">
                <label htmlFor="welcome-name" className="field-label block">Your name</label>
                <input id="welcome-name" className="input w-full max-w-[360px]" value={name} maxLength={40} autoComplete="off" placeholder="Your name" onChange={e => setName(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') go('helpers') }} data-welcome-name />
              </div>
              <fieldset>
                <legend className="field-label">What do you want to make first?</legend>
                <div className="mt-2 flex flex-wrap gap-2">
                  {MAKES.map(m => <Chip key={m.id} on={makes.includes(m.id)} onClick={() => toggle(m.id)} data-make={m.id}>{m.label}</Chip>)}
                </div>
                <p className="mt-2 text-caption text-faint">Pick any. The first one opens when you finish. Your answers stay on this PC.</p>
              </fieldset>
              <ExplicitWarning always />
            </>}

            {part === 'helpers' && <>
              <Head title="Get the free helpers">Three small programs that cut video, read links and write down words. Clips, the Editor and lyric videos need them. One button gets all of them.</Head>
              <HelpersPanel inline need={HELPER_IDS} onRestart={() => setHelperSet(true)} />
            </>}

            {part === 'pictures' && <>
              <Head title="Pictures and video">Two free downloads. Then you make pictures and videos on your own PC.</Head>
              {card && facts.comfy && <p className={'text-caption ' + (card.ok ? 'text-dim' : 'text-warn')} data-setup-card-line>{card.text}</p>}
              <Item data="comfyui" name="1. ComfyUI" ok={facts.comfy && !getting} words={facts.comfy && !getting ? comfy?.restart ? 'It is on this PC.' : 'Ready. It starts by itself.' : 'The free program that does the work.'}>
                <GetComfy inWindow />
              </Item>
              <Item data="model" name="2. Your first model" ok={facts.model} words={model?.ok ? model.text : facts.comfy && !getting ? 'The file that draws your pictures. Not sure? Take the first one.' : 'The file that draws your pictures. It comes next.'}>
                {!model?.ok && (facts.comfy || getting || modelAt != null || early ? <>
                  <ExplicitWarning blurred />
                  <Suspense fallback={<p className="text-caption text-dim" role="status">Loading</p>}><StarterModels /></Suspense>
                </> : <button type="button" className="btn btn-sm" onClick={() => setEarly(true)} data-setup-model-early>Pick one now</button>)}
                <details><summary className="min-h-6 cursor-pointer text-caption text-dim">Add a Civitai key (optional)</summary><div className="pt-2"><Suspense fallback={null}><CivitaiKey /></Suspense></div></details>
              </Item>
            </>}

            {part === 'chat' && <>
              <Head title="Pick a chat model">The chat answers questions, writes titles and scripts, and can make things in the app for you.</Head>
              <ChatPart />
            </>}

            {part === 'accounts' && <>
              <Head title="Add your accounts">Home then shows your real follower counts. Add as many as you like. Nothing is ever posted, and no password is asked for.</Head>
              {snap.accounts.some(a => !added.includes(a.id)) && (
                <ul className="divide-y divide-line rounded-[var(--radius-sm)] border border-line" data-welcome-accounts>
                  {snap.accounts.filter(a => !added.includes(a.id)).map(a => (
                    <li key={a.id} className="flex items-center gap-3 px-3 py-2">
                      <AccountAvatar account={a} size={24} />
                      <span className="min-w-0 flex-1 truncate text-body text-ink">{a.platformLabel} {a.handle}</span>
                      <span className="text-caption tabular-nums text-dim">{a.followers != null ? `${fmtCount(a.followers)} ${countWord(a)}` : stateWords(a).label}</span>
                    </li>
                  ))}
                </ul>
              )}
              <AddAccount platforms={ordered} onAdded={id => setAdded(l => [...l, id])} />
            </>}

            {part === 'extras' && <>
              <Head title="Extras">All optional. Open the ones you want.</Head>
              <Extra data="broll" name="Free video clips and photos" on={extras.broll} line={extras.broll ? 'Connected.' : 'Search Pexels and Pixabay for shots to put in your videos. Needs a free key.'}><KeySetup onSaved={() => void look()} /></Extra>
              <Extra data="notes" name="Your notes" on={extras.notes || notesWait} line={notesWait ? 'Saved. Opens after the restart at the end.' : extras.notes ? 'Connected.' : 'Search them and ask the chat about them.'}><Notes onRestart={() => setNotesSet(true)} /></Extra>
              <Extra data="channel" name="Your channel and links" on={extras.channel} line={profileSaved ? 'Saved. Used after the restart at the end.' : extras.channel ? 'Filled in.' : 'Fills in your name, channel and links for YouTube research and posts.'}><OwnerProfile onSaved={() => { setProfileSaved(true); void look() }} /></Extra>
              <Extra data="posting" name="Posting at a set time" on={extras.posting} line={extras.posting ? (extras.postingUp ? 'Connected.' : 'Key saved. Postiz is not running.') : 'Schedule posts through Postiz, a free program on your PC. Takes longer to set up.'}><PostingKey on={extras.posting} pasted={extras.postingPasted} onSaved={() => void look()} /></Extra>
              {extras.hermes && <Extra data="phone" name="Messages to your phone" on={extras.phone} line={extras.phone ? 'Connected.' : 'A Discord message when something is done.'}><PhoneUpdates bare /></Extra>}
            </>}

            {part === 'done' && <>
              <Head title={name.trim() ? `You are set, ${name.trim()}` : 'You are set'}>{downloading ? 'Downloads carry on while you use LimeSauce.' : 'Here is what is connected. Anything you skipped is one click away here, on Home and in Settings.'}</Head>
              <ul className="divide-y divide-line rounded-[var(--radius-sm)] border border-line" data-setup-summary>
                {PARTS.filter(p => p !== 'you' && p !== 'done').map(p => {
                  const s = partState(p, facts)
                  return (
                    <li key={p} className="flex min-h-10 items-center gap-3 px-3 py-1">
                      <span className="flex-1 text-body text-ink">{PART_NAMES[p]}</span>
                      <span className={'text-caption tabular-nums ' + (s.kind === 'ready' ? 'text-ok' : 'text-dim')}>{s.words}</span>
                      {s.kind !== 'ready' && s.kind !== 'working' && <button type="button" className="btn btn-sm" onClick={() => go(p)} aria-label={'Set up ' + PART_NAMES[p]}>Set up</button>}
                    </li>
                  )
                })}
              </ul>
              {restart && <p className="text-body text-dim" role="status" data-setup-restart>{downloading ? 'LimeSauce needs one restart to use what you just set up. Do it when the download is finished: a restart now would stop it.' : 'One restart is needed to use what you just set up. It takes a few seconds.'}</p>}
              <div className="grid gap-2 sm:grid-cols-2" data-welcome-links>
                {maker.github && (
                  <LinkRow data="github" href={`https://github.com/${maker.github}`} iconEl={<GithubMark size={14} />}
                    title="Follow the work on GitHub" sub={`@${maker.github}${maker.name ? ' · ' + maker.name : ''}`} />
                )}
                {maker.starUrl && (
                  <LinkRow data="star" href={maker.starUrl} iconEl={<Star size={14} />}
                    title="Star the repo on GitHub" sub={maker.starUrl.replace(/^https:\/\/github\.com\//, '')} />
                )}
                {maker.x && (
                  <LinkRow data="x" href={`https://x.com/${maker.x}`} iconEl={<XMark size={12} />}
                    title="More from Xport Audio" sub={`@${maker.x} on X`} />
                )}
                <LinkRow data="xport" href={promo?.downloadUrl || 'https://xportstudio.com'} iconEl={<MonitorPlay size={14} />}
                  title="Xport Studio"
                  sub={livePromo ? `LimeSauce users get ${promoOff(livePromo)} Pro with code ${livePromo.code}` : 'The full studio behind these free tools'} />
              </div>
            </>}
          </div>

          <div className="flex flex-wrap items-center gap-2 border-t border-line px-6 py-3">
            {at > 0 && <Button variant="ghost" onClick={() => go(PARTS[at - 1])} data-welcome-back>Back</Button>}
            {part !== 'done' && <button type="button" className="min-h-6 px-2 text-caption text-faint underline-offset-2 hover:text-dim hover:underline" onClick={close} data-welcome-skip-all>{at === 0 ? 'Skip setup' : 'Finish later'}</button>}
            <span className="flex-1" />
            {part !== 'done'
              ? <Button variant={part === 'you' || state.kind === 'ready' || state.kind === 'working' ? 'primary' : undefined} onClick={() => go(PARTS[at + 1])} data-welcome-next>{part === 'you' || state.kind === 'ready' || state.kind === 'working' ? 'Continue' : state.kind === 'some' ? 'Continue without it' : 'Skip this part'}</Button>
              : restart && !downloading
                ? <><Button onClick={() => finish(goalInfo?.page)} data-welcome-home>Restart later</Button><Button variant="primary" onClick={restartNow} data-welcome-restart><RotateCw size={14} aria-hidden="true" />Restart LimeSauce</Button></>
                : <>{goalInfo && onOpenPlace && <Button onClick={() => finish()} data-welcome-home>Stay on Home</Button>}<Button variant="primary" onClick={() => finish(goalInfo?.page)} data-welcome-finish>{goalInfo && onOpenPlace ? `Open ${goalInfo.label}` : 'Start using LimeSauce'}</Button></>}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
