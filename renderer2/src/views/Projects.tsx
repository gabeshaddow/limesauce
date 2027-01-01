// Projects: one song, album, set of clips, client shoot or idea, with everything made for it in one place.
// People see three steps (Start, Make, Share) and one next button; the seven stages underneath are in lib/projects.ts.
// An empty page asks "What are you making?" and shows a picture for each choice (components/HowItWorks.tsx).
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, Check, ChevronDown, ExternalLink, Link2, Plus, RefreshCw, Send, UserRound } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../design/ui/dialog'
import { PageHeader, PageLoading } from '../components/ui'
import { ChoiceCards, ColorTile, useExamplePictures, LoadFailed, ShowExample, ThreeSteps } from '../components/HowItWorks'
import { PROJECT_LINE, PROJECT_OR_PERSON, type ExampleId } from '../lib/howItWorks'
import { openKitsPage } from '../lib/kits'
import { MediaThumb } from '../components/MediaThumb'
import { Lightbox, type LightboxItem } from '../components/Lightbox'
import { cc } from '../lib/api'
import { projectsApi, runNext, stepStates, KIND_CHOICES, KIND_NAME_HINT, cleanLink, dayLabel, plainHistory, ownProjects, deliveryAction, primaryAction, type Project, type ProjectStage, type ProjectSummary, type ProjectAsset } from '../lib/projects'
import { usePoll } from '../lib/visibility'

export function Projects({ request, onNavigate }: { request?: { id?: string }; onNavigate?: (page: string) => void }) {
  const [list, setList] = useState<ProjectSummary[] | null>(null)
  // The open New project window. An empty kind asks "What are you making?" first.
  const [making, setMaking] = useState<string | null>(null)
  // Why the list could not load. Gone again as soon as a later try works.
  const [failed, setFailed] = useState('')
  const [openId, setOpenId] = useState<string | null>(request?.id || null)
  const [msg, setMsg] = useState('')
  const load = useCallback(async () => { const r = await projectsApi.list(); setFailed(r.ok ? '' : r.locked ? 'Unlock LimeSauce first.' : r.error || 'Could not load your projects.'); setList(l => r.ok ? ownProjects(r.projects || []) : (!r.locked && l) || []) }, [])
  usePoll(load, 20000)
  // A new navigation (rail click, Home card) opens that project, or the list when none is named.
  useEffect(() => { if (request) setOpenId(request.id || null) }, [request])
  if (openId) return <ProjectPage key={openId} id={openId} onBack={() => { setOpenId(null); load() }} onNavigate={onNavigate} />
  if (!list) return <PageLoading title="Projects" label="Loading your projects" />
  const empty = list.length === 0
  return (
    <div className="page"><div className="page-inner space-y-6" data-width="wide">
      <PageHeader title="Projects" sub={PROJECT_LINE} actions={<><ShowExample of="project" onStart={() => setMaking('')} />{!empty && <button className="btn btn-accent" onClick={() => setMaking('')} data-new-project><Plus size={14} /> New project</button>}</>} />
      {(failed || msg) && <div className="flex flex-wrap items-center gap-3"><p className="text-body text-dim" role="status">{failed || msg}</p>{failed && <button type="button" className="btn btn-sm" onClick={() => void load()}>Try again</button>}</div>}
      {empty && !failed && <section className="space-y-6" data-projects-empty>
        <div className="space-y-3"><h2 className="text-title font-semibold">What are you making?</h2><ChoiceCards choices={KIND_CHOICES} onPick={setMaking} /></div>
        <ThreeSteps />
        <p className="flex flex-wrap items-center gap-2 text-body text-dim"><UserRound size={16} aria-hidden="true" /> {PROJECT_OR_PERSON.person} <button type="button" className="btn btn-sm" onClick={openKitsPage}>{PROJECT_OR_PERSON.personGo}</button></p>
      </section>}
      <div className="grid gap-4 grid-cols-[repeat(auto-fill,minmax(240px,1fr))] empty:hidden" data-projects-list>
        {list.map(p => <ProjectCard key={p.id} p={p} onOpen={() => setOpenId(p.id)} onNavigate={onNavigate} onMsg={setMsg} />)}
      </div>
      <NewProject kind={making} onKind={setMaking} onClose={() => setMaking(null)} onMade={(id) => { setMaking(null); load(); setOpenId(id) }} />
    </div></div>
  )
}

/** The project's own newest picture or video (projects-core cover()). With none, or one that cannot load, the shipped
 *  example for this kind, marked Example, so the card is never empty. */
function Cover({ cover, title, kind }: { cover: ProjectSummary['cover']; title: string; kind: string }) {
  const [failed, setFailed] = useState(false)
  useEffect(() => setFailed(false), [cover?.url])
  const none = !cover || failed, example = useExamplePictures(none)[kind as ExampleId]
  if (none && example) return <span className="relative block" data-cover="example">
    <MediaThumb className="aspect-video w-full" file={example} alt="" width={480} label={false} faces />
    <span className="absolute left-2 top-2 rounded bg-surface px-2 py-0.5 text-micro font-semibold text-ink">Example</span>
  </span>
  if (none) return <ColorTile id={kind} size={40} className="aspect-video w-full" />
  const video = cover.video || (cover.type === 'video' ? cover.url : '')
  return video
    ? <MediaThumb className="aspect-video w-full" file={video} kind="video" alt={title} width={480} label={false} faces />
    : <img className="aspect-video w-full object-cover bg-elevated" src={cover.url} alt="" loading="lazy" data-cover={cover.from || 'image'} onError={() => setFailed(true)} />
}

/** Start, Make, Share. The word and a tick say it too, not only the colour. */
function StepBar({ stage, small }: { stage: ProjectStage; small?: boolean }) {
  const steps = stepStates(stage), now = steps.findIndex(s => s.state === 'now')
  return (
    <ol className="grid grid-cols-3 gap-2" aria-label={now < 0 ? 'All three steps are done' : `Step ${now + 1} of 3: ${steps[now].label}`} data-steps={now < 0 ? 'done' : steps[now].id}>
      {steps.map(s => <li key={s.id} aria-current={s.state === 'now' ? 'step' : undefined} data-state={s.state}>
        <span className={`block rounded-full ${small ? 'h-1' : 'h-2'} ${s.state === 'done' ? 'bg-accent' : s.state === 'now' ? 'bg-accent/50' : 'bg-line'}`} />
        <span className={`mt-1 flex items-center gap-1 ${small ? 'text-caption' : 'text-section'} ${s.state === 'now' ? 'font-semibold text-ink' : s.state === 'done' ? 'text-dim' : 'text-faint'}`}>{s.state === 'done' && <Check size={12} className="text-accent" aria-hidden="true" />}{s.label}</span>
      </li>)}
    </ol>
  )
}

function ProjectCard({ p, onOpen, onNavigate, onMsg }: { p: ProjectSummary; onOpen: () => void; onNavigate?: (page: string) => void; onMsg: (s: string) => void }) {
  return (
    <div className="card overflow-hidden" data-clickable data-project={p.id}>
      <button className="block w-full text-left" onClick={onOpen} aria-label={`Open ${p.title}`}>
        <Cover cover={p.cover} title={p.title} kind={p.kind} />
        <span className="block truncate px-3 pt-3 text-section font-semibold" title={p.title}>{p.title}</span>
      </button>
      <div className="space-y-3 p-3 pt-2"><StepBar stage={p.stage} small /><NextButton p={p} small onNavigate={onNavigate} onMsg={onMsg} onOpen={onOpen} /></div>
    </div>
  )
}

function NextButton({ p, small, onNavigate, onMsg, onOpen }: { p: Pick<ProjectSummary, 'id' | 'next'>; small?: boolean; onNavigate?: (page: string) => void; onMsg: (s: string) => void; onOpen?: () => void }) {
  const [busy, setBusy] = useState(false)
  const go = async () => {
    if (p.next.kind === 'link' && onOpen) { onOpen(); return }
    setBusy(true); try { onMsg(await runNext(p, { open: onNavigate })) } finally { setBusy(false) }
  }
  const a = primaryAction(p)
  return <button className={`btn ${small ? 'btn-sm' : 'btn-accent'} ${small ? 'w-full justify-center' : 'btn-lg'}`} onClick={go} disabled={busy} title={a.why} data-next={a.kind}>{busy && <RefreshCw size={14} className="animate-spin motion-reduce:animate-none" />} {a.label} {!busy && <ArrowRight size={14} aria-hidden="true" />}</button>
}

/** Opens Schedule post, where you pick what goes out and where. This button never makes or approves anything. */
function DeliveryButton({ p, onNavigate }: { p: Pick<ProjectSummary, 'next' | 'counts'>; onNavigate?: (page: string) => void }) {
  const d = deliveryAction(p)
  if (!d) return null
  return <button className="btn btn-lg" disabled={!d.enabled} title={d.reason || 'You pick what goes out. Nothing posts until you say OK.'} data-delivery onClick={() => onNavigate?.(d.page)}><Send size={14} /> {d.label}</button>
}

/** The tiny form: what it is (often picked already), then its name, then Make. */
function NewProject({ kind, onKind, onMade, onClose }: { kind: string | null; onKind: (kind: string) => void; onMade: (id: string) => void; onClose: () => void }) {
  const [title, setTitle] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const open = kind !== null
  // The button that opened it gets the focus back when nothing was made.
  const from = useRef<HTMLElement | null>(null), was = useRef(false)
  if (open && !was.current) from.current = document.activeElement as HTMLElement | null
  was.current = open
  const name = useCallback((el: HTMLInputElement | null) => { el?.focus() }, [])
  useEffect(() => { if (open) { setTitle(''); setErr('') } }, [open])
  const make = async () => {
    if (!title.trim() || busy || !kind) return
    setBusy(true)
    try { const r = await projectsApi.create(title.trim(), kind); if (r.ok && r.project) onMade(r.project.id); else setErr(r.error || 'Could not make it.') } finally { setBusy(false) }
  }
  const label = KIND_CHOICES.find(([id]) => id === kind)?.[1]
  return (
    <Dialog open={open} onOpenChange={o => { if (!o) onClose() }}>
      <DialogContent className={`flex max-h-[88vh] flex-col gap-4 overflow-y-auto ${kind ? 'w-[min(420px,calc(100vw-32px))]' : 'w-[min(880px,calc(100vw-32px))]'}`} data-new-project-form
        onCloseAutoFocus={e => { e.preventDefault(); if (from.current?.isConnected) from.current.focus() }}>
        {!kind ? <><DialogTitle>What are you making?</DialogTitle><DialogDescription className="sr-only">Pick one.</DialogDescription><ChoiceCards choices={KIND_CHOICES} onPick={onKind} /></> : <>
          <div className="flex items-center gap-3"><ColorTile id={kind} className="h-12 w-12 rounded-xl" /><div><DialogTitle>What is it called?</DialogTitle><DialogDescription className="!mt-0">{label}</DialogDescription></div></div>
          <form className="flex gap-2" onSubmit={e => { e.preventDefault(); void make() }}>
            <input ref={name} className="input min-w-0 flex-1 !min-h-10" placeholder={`Like ${KIND_NAME_HINT[kind] || KIND_NAME_HINT.song}`} value={title} maxLength={120} onChange={e => setTitle(e.currentTarget.value)} aria-label="Project name" />
            <button type="submit" className="btn btn-accent btn-lg" disabled={!title.trim() || busy} data-make-project>Make</button>
          </form>
          {err && <p className="text-caption text-bad" role="alert">{err}</p>}
        </>}
      </DialogContent>
    </Dialog>
  )
}

function ProjectPage({ id, onBack, onNavigate }: { id: string; onBack: () => void; onNavigate?: (page: string) => void }) {
  const [p, setP] = useState<Project | null>(null)
  const [msg, setMsg] = useState('')
  // Why it could not be read. Gone again as soon as a later try works.
  const [failed, setFailed] = useState('')
  const [more, setMore] = useState(false)
  const load = useCallback(async () => { const r = await projectsApi.get(id); setFailed(r.ok ? '' : r.locked ? 'Unlock LimeSauce first.' : r.error || 'Could not load this project.'); if (r.ok && r.project) setP(r.project) }, [id])
  usePoll(load, 15000)
  if (!p && failed) return <LoadFailed title="Project" back="Projects" why={failed} onBack={onBack} onRetry={load} />
  if (!p) return <PageLoading title="Project" label="Loading your project" />
  const addLink = async (link: string) => { const u = cleanLink(link); if (!u) { setMsg('That is not a link. Copy it from the top of your browser.'); return false } const r = await projectsApi.addLink(p.id, u); setMsg(r.ok ? 'Link added.' : r.error || 'Could not add it.'); if (r.ok) load(); return r.ok }
  const next = primaryAction(p)
  return (
    <div className="page"><div className="page-inner space-y-6" data-width="wide" data-project-page={p.id}>
      <button className="btn btn-ghost btn-sm mb-2" onClick={onBack}><ArrowLeft size={14} /> Projects</button>
      <PageHeader title={p.title} sub={p.kindLabel} />
      <section className="card space-y-4 p-4" aria-label="Next step">
        <StepBar stage={p.stage} />
        <div className="flex flex-wrap items-center gap-3">
          {p.next.kind === 'link' ? <LinkForm onAdd={addLink} main /> : <NextButton p={p} onNavigate={onNavigate} onMsg={(s) => { setMsg(s); load() }} />}
          <DeliveryButton p={p} onNavigate={onNavigate} />
          <span className="text-body text-dim">{next.why}</span>
        </div>
        {(failed || msg) && <p className="text-caption text-dim" role="status">{failed || msg}</p>}
      </section>
      <Stuff assets={p.assets} />
      <section>
        <button type="button" className="btn btn-ghost" aria-expanded={more} onClick={() => setMore(m => !m)} data-project-more><ChevronDown size={14} className={`transition-transform motion-reduce:transition-none ${more ? 'rotate-180' : ''}`} aria-hidden="true" /> More</button>
        {more && <div className="mt-3 grid gap-6 lg:grid-cols-2">
          <div className="space-y-6">
            <div className="space-y-2"><h2 className="section-title">Links</h2>
              {p.links.map(l => <a key={l.url} className="flex min-h-6 items-center gap-2 text-body text-accent" href={l.url} target="_blank" rel="noreferrer"><Link2 size={14} className="shrink-0" aria-hidden="true" /><span className="truncate">{l.label}</span><ExternalLink size={12} className="shrink-0" aria-hidden="true" /></a>)}
              {p.next.kind !== 'link' && <LinkForm onAdd={addLink} />}
            </div>
            {p.results.some(r => r.why) && <div className="space-y-2" aria-label="What worked"><h2 className="section-title">What worked</h2>
              {p.results.filter(r => r.why).slice(0, 4).map((r, i) => <p key={i} className="text-body text-dim">{r.why}</p>)}</div>}
            <p className="text-caption text-faint select-text">Project number: {p.id}</p>
          </div>
          <div className="space-y-2"><h2 className="section-title">What happened</h2>
            <ol className="space-y-2" aria-label="What happened" data-timeline>
              {p.timeline.map((t, i) => (
                <li key={i} className="flex items-baseline gap-3 text-body" data-stage={t.stage}>
                  <span className="w-12 shrink-0 text-caption text-faint tabular-nums">{dayLabel(t.at)}</span>
                  <span className={`min-w-0 break-words ${t.bad ? 'text-bad' : ''}`}>{plainHistory(t.label)}</span>
                  {t.url && <a className="inline-flex min-h-6 items-center gap-1 text-caption text-accent" href={t.url} target="_blank" rel="noreferrer">Open <ExternalLink size={12} /></a>}
                  {t.page && <button className="btn btn-ghost btn-sm" onClick={() => onNavigate?.(t.page!)}>Open</button>}
                </li>
              ))}
            </ol>
          </div>
        </div>}
      </section>
    </div></div>
  )
}

function LinkForm({ onAdd, main }: { onAdd: (link: string) => Promise<boolean>; main?: boolean }) {
  const [link, setLink] = useState('')
  const [busy, setBusy] = useState(false)
  const add = async () => { if (!link.trim() || busy) return; setBusy(true); try { if (await onAdd(link)) setLink('') } finally { setBusy(false) } }
  return <form className="flex min-w-0 max-w-[480px] flex-1 basis-72 gap-2" aria-label="Published link" onSubmit={e => { e.preventDefault(); void add() }}>
    <input className={`input min-w-0 flex-1 ${main ? '!min-h-10' : ''}`} placeholder="https://youtu.be/..." value={link} onChange={e => setLink(e.currentTarget.value)} aria-label="Paste your video link" />
    <button type="submit" className={main ? 'btn btn-accent btn-lg' : 'btn'} disabled={!link.trim() || busy}>Add link</button>
  </form>
}

/** Everything in the project as pictures, newest first. A video plays while you point at it; pressing one opens it big. */
function Stuff({ assets }: { assets: ProjectAsset[] }) {
  const [all, setAll] = useState(false)
  const list = assets.slice().sort((a, b) => Number(!!a.missing) - Number(!!b.missing) || String(b.at || '').localeCompare(String(a.at || '')))
  const shown = all ? list : list.slice(0, 12)
  const [big, setBig] = useState<number | null>(null)
  const seen = shown.filter(a => !a.missing && a.type !== 'audio')
  const items: LightboxItem[] = seen.map(a => ({ src: a.url, kind: a.type === 'video' ? 'video' : 'image', path: a.file, label: a.title }))
  // The button that opened the big view gets the focus back.
  const from = useRef<HTMLElement | null>(null)
  const close = () => { setBig(null); from.current?.focus() }
  return (
    <section className="space-y-3" data-project-stuff>
      <h2 className="section-title">In this project</h2>
      {!list.length && <p className="text-body text-dim">Nothing here yet. What you make shows up here.</p>}
      <ul className="grid gap-3 grid-cols-[repeat(auto-fill,minmax(160px,1fr))] empty:hidden">
        {shown.map(a => <li key={a.id} className="min-w-0" title={a.title}>
          {a.missing ? <div className="grid aspect-video place-items-center rounded-lg border border-line bg-elevated text-caption text-faint">File moved</div>
            : <button type="button" className="block w-full rounded-lg text-left transition-transform hover:brightness-110 active:scale-[0.98] motion-reduce:transition-none motion-reduce:active:scale-100" aria-label={a.type === 'audio' ? `Play ${a.title}` : `Open ${a.title}`} data-open-stuff={a.type}
                onClick={e => { from.current = e.currentTarget; if (a.type === 'audio') void cc().openPath(a.file); else setBig(seen.indexOf(a)) }}>
                <MediaThumb file={a.file} alt="" width={320} faces className="aspect-video w-full rounded-lg" /></button>}
          <span className="mt-1 block truncate text-caption text-dim">{a.title}</span>
        </li>)}
      </ul>
      {list.length > shown.length && <button className="btn btn-sm" onClick={() => setAll(true)}>Show all {list.length}</button>}
      {big !== null && items[big] && <Lightbox items={items} index={big} onIndex={setBig} onClose={close} />}
    </section>
  )
}

/** Home: the newest projects with their next step (one click each). */
export function ProjectsStrip({ onOpenProject, onNavigate }: { onOpenProject: (id?: string) => void; onNavigate?: (page: string) => void }) {
  const [list, setList] = useState<ProjectSummary[]>([])
  const [msg, setMsg] = useState('')
  useEffect(() => { projectsApi.list().then(r => setList(ownProjects(r.projects || []))).catch(() => {}) }, [])
  if (!list.length) return null
  return (
    <section aria-label="Projects" className="space-y-2" data-home-projects>
      <div className="flex items-center gap-2"><h2 className="section-title flex-1">Projects</h2><button className="btn btn-ghost btn-sm" onClick={() => onOpenProject()}>All projects</button></div>
      <div className="grid gap-4 grid-cols-[repeat(auto-fill,minmax(220px,1fr))]">
        {list.slice(0, 4).map(p => <ProjectCard key={p.id} p={p} onOpen={() => onOpenProject(p.id)} onNavigate={onNavigate} onMsg={setMsg} />)}
      </div>
      {msg && <p className="text-caption text-dim" role="status">{msg}</p>}
    </section>
  )
}
