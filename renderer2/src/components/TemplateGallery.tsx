// Create template gallery. Data-driven from config/templates.json through cc:templates
// (template-launch.cjs): large cards only for task templates whose validators pass, each with its
// real example (or an honest reason). A card re-checks the template fresh, then opens its own page
// or the recipe launcher. Studio presets are not shown here; Figgsfield > Effects runs those.
import { MediaThumb } from './MediaThumb'
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { LayoutTemplate, ExternalLink, Play, Pause, RefreshCw, Sparkles, Music2 } from 'lucide-react'
import { Button, ErrorState, EmptyState, LoadingState, Pill } from './ui'
import { LazyVideo } from './LazyVideo'
import { useTheme } from '../lib/theme'
import { cc } from '../lib/api'
import {
  blockedReason, cardMedia, inputHint, isStudioTemplate, parseGallery, taskLabel, taskFromPreflight, taskSteps,
  type GalleryTemplate, type GalleryView, type TaskStep,
} from '../lib/templateGallery'
import { requestHandoff } from '../lib/handoff'
import { OPEN_PAGE_EVENT } from '../lib/kits'
import { originLabel } from '../lib/assets'
import { launchRecipe } from '../lib/recipes'
import { VirtualGrid } from './VirtualGrid'

/** Run one task card's steps: existing prefill channels, page open and recipe launcher. Nothing is queued here. */
function runTaskSteps(steps: TaskStep[]) {
  for (const st of steps) {
    if (st.kind === 'prefill') requestHandoff({ to: st.to, text: st.text })
    else if (st.kind === 'open-page') window.dispatchEvent(new CustomEvent(OPEN_PAGE_EVENT, { detail: st.page }))
    else if (st.kind === 'open-recipe') launchRecipe(st.recipeId, st.input)
  }
}

type LoadState = { status: 'loading' } | { status: 'missing' } | GalleryView
type CardRun = { state: 'idle' } | { state: 'checking' } | { state: 'opened'; note: string } | { state: 'error'; error: string }

/** `embedded`: inside another page, so no full-height scroller. `ownOnly`: draw nothing until there is a
 *  template to show. No template ships with the app, so this is the list of templates the owner imported. */
export function TemplateGallery({ embedded = false, ownOnly = false }: { embedded?: boolean; ownOnly?: boolean }) {
  const [load, setLoad] = useState<LoadState>({ status: 'loading' })
  const [task, setTask] = useState<string | null>(null)
  const [runs, setRuns] = useState<Record<string, CardRun>>({})

  const refresh = useCallback(async () => {
    const api = cc()
    if (typeof api.templates !== 'function') { setLoad({ status: 'missing' }); return }
    setLoad({ status: 'loading' })
    try { setLoad(parseGallery(await api.templates('gallery'))) }
    catch (e) { setLoad({ status: 'error', error: e instanceof Error ? e.message : String(e) }) }
  }, [])
  useEffect(() => { void refresh() }, [refresh])

  const use = useCallback(async (t: GalleryTemplate) => {
    const api = cc()
    if (typeof api.templates !== 'function') return
    setRuns(r => ({ ...r, [t.id]: { state: 'checking' } }))
    // Task adapter: fresh registry/input check, then open the existing page or recipe launcher.
    try {
      const r = taskFromPreflight(t, await api.templates('preflight', { templateId: t.id }))
      if (!r.ok) { setRuns(s => ({ ...s, [t.id]: { state: 'error', error: r.error } })); return }
      runTaskSteps(taskSteps(r.handoff))
      const pick = r.handoff.pending.length ? ` Pick ${r.handoff.pending.join(' and ')} there, then Generate.` : ' Press Generate there.'
      setRuns(s => ({ ...s, [t.id]: { state: 'opened', note: (r.handoff.mode === 'recipe' ? 'It is open. Press Start there.' : 'It is open.' + pick) } }))
    } catch (e) { setRuns(s => ({ ...s, [t.id]: { state: 'error', error: e instanceof Error ? e.message : String(e) } })) }
  }, [])

  const shown = load.status === 'ok' ? tasksOnly(load) : null
  if (ownOnly && !(shown && (shown.ready.length || shown.blocked.length))) return null
  return (
    <div className={embedded ? 'relative' : 'h-full overflow-y-auto relative z-10'} data-template-gallery>
      <div className={embedded ? 'space-y-6' : 'max-w-[1180px] mx-auto px-6 py-6 space-y-6'}>
        <header className="flex items-start gap-3 flex-wrap">
          <div className="min-w-0 flex-1">
            <h2 className="section-title"><LayoutTemplate size={16} aria-hidden="true" />{ownOnly ? 'Your templates' : 'Start from a template'}</h2>
            <p className="text-body text-dim mt-1">Pick one. Its page opens, ready to go.</p>
          </div>
          <Button variant="ghost" size="small" onClick={() => void refresh()} disabled={load.status === 'loading'} aria-label="Reload templates"><RefreshCw size={14} aria-hidden="true" />Reload</Button>
        </header>

        {load.status === 'loading' && <LoadingState label="Checking templates against your installed models" />}
        {load.status === 'missing' && (
          <EmptyState title="Templates are not loaded in this session"
            body="The template service ships with this build and starts the next time LimeSauce is restarted." />
        )}
        {load.status === 'error' && <ErrorState title="Templates could not be loaded" body={load.error} action={<Button onClick={() => void refresh()}>Try again</Button>} />}
        {load.status === 'ok' && <GalleryBody view={tasksOnly(load)} task={task} setTask={setTask} runs={runs} onUse={t => void use(t)} />}
      </div>
    </div>
  )
}

/** Only task templates (they open a page or a recipe). Studio presets run from Figgsfield > Effects. */
function tasksOnly(v: Extract<GalleryView, { status: 'ok' }>): Extract<GalleryView, { status: 'ok' }> {
  // A blocked studio preset has no action, so the check is on what the template is, not on its button.
  const keep = (t: GalleryTemplate) => !isStudioTemplate(t)
  const ready = v.ready.filter(keep), blocked = v.blocked.filter(keep)
  const tasks = v.tasks.filter(task => [...ready, ...blocked].some(t => t.task === task))
  return { ...v, ready, blocked, tasks }
}

function GalleryBody({ view, task, setTask, runs, onUse }: { view: Extract<GalleryView, { status: 'ok' }>; task: string | null; setTask: (t: string | null) => void; runs: Record<string, CardRun>; onUse: (t: GalleryTemplate) => void }) {
  const ready = view.ready.filter(t => !task || t.task === task)
  const blocked = view.blocked.filter(t => !task || t.task === task)
  if (!view.ready.length && !view.blocked.length) return <EmptyState title="No templates yet" body="Templates you import show here once their checks pass." />
  return <>
    {view.tasks.length > 1 && (
      <div role="group" aria-label="Filter templates by task" className="flex gap-2 flex-wrap">
        <button type="button" className={`btn btn-sm ${task === null ? '' : 'btn-ghost'}`} aria-pressed={task === null} onClick={() => setTask(null)}>All</button>
        {view.tasks.map(t => <button key={t} type="button" className={`btn btn-sm ${task === t ? '' : 'btn-ghost'}`} aria-pressed={task === t} onClick={() => setTask(t)}>{taskLabel(t)}</button>)}
      </div>
    )}
    {ready.length
      ? <VirtualGrid items={ready} getKey={t => t.id} minColWidth={300} gap={16} estimateRowHeight={380} ariaLabel="Ready templates"
          renderItem={t => <TemplateCard t={t} preference={view.preference} run={runs[t.id] || { state: 'idle' }} onUse={onUse} />} />
      : <EmptyState title="No template is ready to run right now" body={view.blocked.length ? 'Each one below says what it needs first.' : 'Nothing matches this filter.'} />}
    {blocked.length > 0 && (
      <section aria-label="Templates that need something first" className="space-y-2">
        <h3 className="text-body font-semibold text-dim">Needs something first</h3>
        <ul className="divide-y divide-line rounded-xl border border-line">
          {blocked.map(t => (
            <li key={t.id} className="px-4 py-3 flex items-start gap-3" data-template-blocked={t.id}>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 flex-wrap"><span className="text-body font-medium text-ink">{t.name}</span><Pill>{taskLabel(t.task)}</Pill></div>
                <p className="text-caption text-faint mt-0.5">{t.summary}</p>
                <p className="text-caption text-warn mt-1" data-blocked-reason>{blockedReason(t)}</p>
              </div>
            </li>
          ))}
        </ul>
      </section>
    )}
  </>
}

function TemplateCard({ t, preference, run, onUse }: { t: GalleryTemplate; preference: string; run: CardRun; onUse: (t: GalleryTemplate) => void }) {
  const { reducedMotion } = useTheme()
  const [active, setActive] = useState(false)
  const [failed, setFailed] = useState(false)
  const media = cardMedia(t.preview, { active, reducedMotion, preference })
  const prov = t.preview.state === 'available' ? t.preview.provenance : null
  return (
    <article data-spotlight className="rounded-2xl border border-line bg-surface overflow-hidden flex flex-col h-full transition-colors hover:border-accent/40 focus-within:border-accent/60"
      onMouseEnter={() => setActive(true)} onMouseLeave={() => setActive(false)} onFocus={() => setActive(true)} onBlur={() => setActive(false)}
      data-template-card={t.id} aria-label={t.name}>
      {/* No example yet: a slim strip, not a big empty box (minimum space until there is something real to show). */}
      <div className="relative bg-elevated" style={((media.kind === 'none' && t.preview.state !== 'own') || failed) ? { height: 56 } : { aspectRatio: '4 / 3' }}>
        {media.kind === 'image' && !failed && <img src={media.src} alt={`Example output for ${t.name}`} loading="lazy" decoding="async" className="absolute inset-0 w-full h-full object-cover" onError={() => setFailed(true)} />}
        {media.kind === 'video' && !failed && (reducedMotion
          ? <img src={media.still} alt={`Example still for ${t.name}`} loading="lazy" decoding="async" className="absolute inset-0 w-full h-full object-cover" onError={() => setFailed(true)} />
          : <LazyVideo src={media.src} poster={media.still} playOnHover active={media.play} label={`Example clip for ${t.name}, plays muted on hover`} className="absolute inset-0 w-full h-full object-cover" onError={() => setFailed(true)} />)}
        {media.kind === 'video' && !failed && <span className="absolute left-2 top-2 chip !text-micro flex items-center gap-1" aria-hidden="true"><Play size={12} />Video</span>}
        {t.preview.state === 'own' && !failed && <OwnPreview p={t.preview} name={t.name} active={active} reducedMotion={reducedMotion} onError={() => setFailed(true)} />}
        {((media.kind === 'none' && t.preview.state !== 'own') || failed) && <FirstRunTile task={t.task} name={t.name} state={failed ? 'load-failed' : t.preview.state} />}
      </div>
      <div className="p-4 flex flex-col gap-2 flex-1">
        <div className="flex items-center gap-2 flex-wrap"><h3 className="text-body font-semibold text-ink">{t.name}</h3><Pill>{taskLabel(t.task)}</Pill>{(t.badges || []).includes('hot') && <Pill tone="warn" title="One of your three most used templates in the last 14 days">Hot</Pill>}{(t.badges || []).includes('new') && <Pill tone="ok" title="Added from a template folder in the last 14 days">New</Pill>}{(t.badges || []).includes('gpu') && <Pill title="Runs on this PC's graphics card">GPU</Pill>}</div>
        <p className="text-caption text-dim">{t.summary}</p>
        <p className="text-caption text-faint">{inputHint(t)}</p>
        {(t.notes || []).map(n => <p key={n} className="text-caption text-dim" data-template-note>{n}</p>)}
        {t.preview.state === 'own' && !failed && (
          <p className="text-caption text-faint" data-own-example={t.preview.assetId || ''}>Example: your own {originLabel(t.preview.origin)} output · {t.preview.title}</p>
        )}
        {prov && (
          <p className="text-caption text-faint" data-provenance={prov.recordId}>
            Example from the Civitai model gallery{prov.creator ? <> · creator {prov.creator.username}</> : null}{prov.uploader ? <> · posted by {prov.uploader.username}</> : null} · model {prov.modelId} v{prov.versionId}
            {prov.sourceUrl && <> · <a href={prov.sourceUrl} target="_blank" rel="noreferrer" className="underline inline-flex items-center gap-0.5">source<ExternalLink size={12} aria-hidden="true" /></a></>}
          </p>
        )}
        <div className="flex-1" />
        <Button className="w-full justify-center" busy={run.state === 'checking'} onClick={() => onUse(t)} aria-label={`${t.action?.kind === 'open-recipe' ? 'Start recipe' : 'Open task'} ${t.name}`}>
          {run.state === 'checking' ? 'Checking…' : t.action?.kind === 'open-recipe' ? 'Start recipe' : 'Open task'}
        </Button>
        <div aria-live="polite" className="min-h-[1em]">
          {run.state === 'opened' && <p className="text-caption text-ok" role="status">{run.note}</p>}
          {run.state === 'error' && <p className="text-caption text-warn" role="alert">{run.error}</p>}
        </div>
      </div>
    </article>
  )
}

type OwnPreviewData = Extract<GalleryTemplate['preview'], { state: 'own' }>

/** Your newest real output from this template's tool. Video shows its first frame and plays muted on
 *  hover; a song gets a play button. Labelled "Your render" so it never reads as a model example. */
function OwnPreview({ p, name, active, reducedMotion, onError }: { p: OwnPreviewData; name: string; active: boolean; reducedMotion: boolean; onError: () => void }) {
  const aud = useRef<HTMLAudioElement>(null)
  const [playing, setPlaying] = useState(false)
  const badge = <span className="absolute left-2 top-2 chip !text-micro flex items-center gap-1" aria-hidden="true">{p.type === 'video' && <Play size={12} />}Your render</span>
  if (p.type === 'image') return <><MediaThumb file={p.url} kind="image" alt={`Your own output for ${name}: ${p.title}`} className="absolute inset-0 w-full h-full" label={false} />{badge}</>
  if (p.type === 'video') return <>
    <MediaThumb file={p.url} kind="video" alt={`Your own output for ${name}, plays muted on hover`} className="absolute inset-0 w-full h-full" playing={active && !reducedMotion} hoverPlay label={false} />
    {badge}
  </>
  const toggle = () => { const a = aud.current; if (!a) return; if (a.paused) void a.play().catch(onError); else a.pause() }
  return (
    <div className="absolute inset-0 template-audio-tile flex flex-col items-center justify-center gap-3 px-6 text-center">
      <Music2 size={24} className="text-accent" aria-hidden="true" />
      <button type="button" className="btn !rounded-full" onClick={toggle} aria-label={`${playing ? 'Pause' : 'Play'} your song ${p.title}`}>
        {playing ? <Pause size={14} /> : <Play size={14} />}{playing ? 'Pause' : 'Play'}
      </button>
      <p className="text-caption text-dim truncate max-w-full">{p.title}</p>
      <audio ref={aud} src={p.url} preload="none" onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)} onError={onError} />
      {badge}
    </div>
  )
}

/** No output from this tool yet: a designed tile (never a grey box) that says the first run fills it. */
function FirstRunTile({ task, name, state }: { task: string; name: string; state: string }) {
  return (
    <div className="absolute inset-0 template-first-run flex items-center gap-3 px-4" data-preview-state={state} aria-label={`${name}: no example yet`}>
      <Sparkles size={16} className="text-accent shrink-0" aria-hidden="true" />
      <p className="text-caption font-semibold text-ink">{taskLabel(task)}</p>
      <p className="text-caption text-dim truncate">Your first run becomes this preview.</p>
    </div>
  )
}
