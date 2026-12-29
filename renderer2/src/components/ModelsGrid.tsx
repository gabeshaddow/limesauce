import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { launchRecipe, RECIPE_TITLES } from '../lib/recipes'
import { summarizeLibrary, entriesForWorkspace, shownLabel, type LibrarySummary } from '../lib/librarySize'
import { ArrowLeft, Clock, Download, HardDrive, ImageOff, Music, Play, Puzzle, RefreshCw, Search, Star } from 'lucide-react'
import { cc, fmtGB, ModelCatalogEntry, ModelCatalogItem } from '../lib/api'
import { normalizeModel } from '../lib/normalizeModel'
import { modelPresentation, modelProvenance, modelMatchesSearch } from '../lib/modelPresentation'
import { engineFor, foundBy, engineSentence, groupEngines, ENGINE_VRAM, isUnused, lastRead, diskBreakdown, UNUSED_DAYS, EngineCard as EngineCardData, EngineExample, EngineNote } from '../lib/modelEngines'
import { useEngineExamples, presentExample } from '../lib/engineExamples'
import { usePresentFiles } from '../lib/exampleFiles'
import { openSettingsOn } from './NeedsSetup'
import { LazyVideo } from './LazyVideo'
import { ModelAgeLine } from './ModelAgeLine'
import { ModelInbox } from './ModelInbox'
import { showsAge } from '../lib/modelAge'
import { civBridge, CivitaiBrowser } from './CivitaiBrowser'
import { ExplicitWarning } from './ExplicitWarning'
import { VirtualGrid } from './VirtualGrid'

const focus = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent'

export function localComfyUrl(value: string): string | null {
  try {
    const url = new URL(value)
    return ['http:', 'https:'].includes(url.protocol) && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
      && !url.username && !url.password ? url.href : null
  } catch { return null }
}

export interface LicenceInfo { line: string; url?: string; status: string }
export function licenceKey(p: string): string { return String(p || '').replace(/\//g, '\\').toLowerCase() }
export function ModelPreview({ model, busy, onUse, favorite = false, onFavorite, licence }: { model: ModelCatalogEntry; busy: string | null; onUse: () => void; favorite?: boolean; onFavorite?: () => void; licence?: LicenceInfo | null }) {
  const [failed, setFailed] = useState(false)
  useEffect(() => setFailed(false), [model.previewUrl])
  const presentation = modelPresentation(model)
  const provenance = modelProvenance(model)
  const hasPreview = Boolean(model.previewUrl) && !failed
  const madeHere = /render|your song/i.test(model.previewSource || '')
  return <div className="flex flex-col h-full" data-model-card={model.id} data-preview-state={hasPreview ? 'media' : 'fallback'}>
    <div className="relative bg-elevated overflow-hidden group">
      {hasPreview ? <div className="relative aspect-[4/5] min-h-[350px]">
        {model.previewType === 'audio'
          ? <div className="h-full flex flex-col justify-center px-4 gap-4"><Music size={24} className="text-faint" aria-hidden="true" /><p className="text-body text-dim">{model.previewSource || 'Author’s song example'}{madeHere || /your song/i.test(model.previewSource || '') ? ' · made on this PC' : ' · not generated on this PC'}</p><audio src={model.previewUrl} controls preload="metadata" aria-label={`Song example for ${presentation.label}`} className="w-full" onError={() => setFailed(true)} /></div>
          : model.previewType === 'video'
          ? <LazyVideo src={model.previewUrl!} poster={model.previewMedia?.[0]?.thumbnailUrl} playOnHover controls label={`Source example for ${presentation.label}`} className="h-full w-full object-contain" onError={() => setFailed(true)} />
          : <img src={model.previewUrl} alt={madeHere ? `${model.previewSource} with ${presentation.label}` : `Source model-page example for ${presentation.label}; not generated on this PC`} loading="lazy" decoding="async" className="h-full w-full object-contain" onError={() => setFailed(true)} />}
        {model.previewType === 'video' && !model.previewMedia?.[0]?.thumbnailUrl && <p className="absolute inset-x-3 bottom-12 rounded-lg bg-surface px-3 py-2 text-caption text-dim pointer-events-none">Cached still unavailable · hover or focus to preview legacy video.</p>}
        <div className="absolute top-3 left-3 right-3 flex flex-wrap gap-1 pointer-events-none"><span className="px-2 py-1 rounded bg-black/75 text-white text-micro font-semibold">{presentation.category}</span>{model.base && <span className="px-2 py-1 rounded bg-black/75 text-white text-micro font-semibold">{model.base}</span>}{onFavorite && <button type="button" onClick={onFavorite} aria-pressed={favorite} aria-label={(favorite ? 'Remove ' : 'Add ') + presentation.label + (favorite ? ' from favorites' : ' to favorites')} title={favorite ? 'Remove from favorites' : 'Add to favorites'} className={`ml-auto pointer-events-auto rounded-lg p-2 bg-black/60 transition-colors ${favorite ? 'text-warn' : 'text-white/80 hover:text-warn'} ${focus}`}><Star size={14} fill={favorite ? 'currentColor' : 'none'} aria-hidden="true" /></button>}</div>
      </div> : <FilePlaceholder model={model} category={presentation.category} failed={failed} favorite={favorite} onFavorite={onFavorite} label={presentation.label} />}
    </div>
    <div className="px-4 py-4 flex flex-col flex-1 border-t border-line">
      <h2 className="text-section font-semibold break-words">{presentation.label}</h2>
      <p className="text-caption font-mono text-faint mt-1 break-all" title={model.path}>{presentation.technicalName}</p>
      <p className="text-caption text-dim leading-relaxed mt-2">{fileSentence(model, presentation.purpose)}</p>
      {showsAge(model) && <ModelAgeLine model={model} className="mt-2" />}
      <div className="mt-auto pt-4 flex items-center justify-between gap-2">
        <span className="flex items-center gap-2 text-caption text-dim"><HardDrive size={12} aria-hidden="true" />{fmtGB(model.bytes)} · installed</span>
        {presentation.canUse
          ? <button onClick={onUse} disabled={!!busy} aria-label={`${presentation.actionLabel}: ${presentation.label}`} className={`btn disabled:opacity-50 disabled:cursor-not-allowed ${focus}`}><Play size={14} aria-hidden="true" />{busy === model.id ? 'Opening…' : presentation.actionLabel}</button>
          : model.recipe
            ? <button onClick={() => launchRecipe(model.recipe!)} data-model-status="part" aria-label={`Open ${RECIPE_TITLES[model.recipe] || model.recipe} recipe`} className={`btn ${focus}`}><Play size={14} aria-hidden="true" />{presentation.actionLabel}</button>
            : <span data-model-status={model.status || 'part'} className="text-caption text-faint text-right">{presentation.actionLabel}</span>}
      </div>
      {model.downloadCount !== undefined && <div className="mt-2 text-caption text-faint" title={model.popularitySource ? `${model.popularitySource}; checked ${model.popularityCheckedAt || 'unknown'}` : 'No verified popularity count available'}>{`${model.downloadCount.toLocaleString()} source downloads`}</div>}
      {licence && <p className="text-caption text-dim mt-1 break-words" data-model-licence={licence.status}>{licence.line}{licence.url && <> · <a href={licence.url} target="_blank" rel="noreferrer" className="underline">source</a></>}</p>}
      {hasPreview && <p className="text-caption text-faint mt-1 break-words">{model.previewSource || 'Source model-page example'} · {madeHere ? 'made on this PC' : 'cached locally · not generated here'}</p>}
      {model.previewProvenance && <p className="mt-2 text-caption text-dim">Creator: {provenance.creator} · Uploader: {provenance.uploader}</p>}
      {(model.previewProvenance || hasPreview) && <details className="mt-3 border-t border-line pt-3 text-caption text-dim" data-model-provenance={model.previewProvenance?.schemaVersion || 'missing'}>
        <summary className={`cursor-pointer ${focus}`}>{provenance.verification} · {provenance.cache}</summary>
        <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 break-words">
          <dt>Model creator</dt><dd>{provenance.creator}</dd>
          <dt>Media uploader</dt><dd>{provenance.uploader}</dd>
          <dt>Identity</dt><dd>{provenance.identity}</dd>
          <dt>Rating</dt><dd>{provenance.rating}</dd>
          <dt>Fetched</dt><dd>{provenance.checked}</dd>
          {provenance.sha256 && <><dt>SHA256</dt><dd className="font-mono break-all">{provenance.sha256}</dd></>}
        </dl>
        {provenance.sourceUrl && <a href={provenance.sourceUrl} target="_blank" rel="noopener noreferrer" className={`mt-2 inline-block underline ${focus}`}>Official model/version source</a>}
        {!model.previewUrl && <p className="mt-2">No safe exact-source preview available. This record remains in your library.</p>}
        {model.previewType === 'video' && !model.previewMedia?.[0]?.thumbnailUrl && <p className="mt-2">Legacy video: verified server thumbnail unavailable.</p>}
      </details>}
      {!presentation.canUse && model.blocker && <p className="text-caption text-dim mt-2 leading-relaxed">{model.blocker}</p>}
    </div>
  </div>
}

/** A file with no preview of its own: the example of the engine it is part of (labelled so), else a
 *  neutral tile that says what the file is. Never a blank slot. */
function FilePlaceholder({ model, category, label, failed, favorite, onFavorite }: { model: ModelCatalogEntry; category: string; label: string; failed: boolean; favorite: boolean; onFavorite?: () => void }) {
  const [exFailed, setExFailed] = useState(false)
  const engEx = useEngineExamples()
  const found = usePresentFiles(engEx.urls)
  const eng = engineFor(model)
  const ex = eng && !exFailed ? presentExample(engEx.examples[eng.id], found) : undefined
  const note = eng ? engEx.notes[eng.id] : undefined
  const star = onFavorite && <button type="button" onClick={onFavorite} aria-pressed={favorite} aria-label={(favorite ? 'Remove ' : 'Add ') + label + (favorite ? ' from favorites' : ' to favorites')} title={favorite ? 'Remove from favorites' : 'Add to favorites'} className={`ml-auto pointer-events-auto rounded-lg p-2 bg-black/60 transition-colors ${favorite ? 'text-warn' : 'text-white/80 hover:text-warn'} ${focus}`}><Star size={14} fill={favorite ? 'currentColor' : 'none'} aria-hidden="true" /></button>
  if (eng && ex && model.role === 'dependency') {
    const what = `Example from ${eng.label}; this file is one part of it`
    return <div className="relative aspect-[4/5] min-h-[350px]" data-example-slot={model.id} data-preview-kind="engine">
      {ex.type === 'video'
        ? <LazyVideo src={ex.url} label={what} className="h-full w-full object-cover" onError={() => setExFailed(true)} />
        : ex.type === 'audio'
          ? <div className="h-full flex flex-col justify-center gap-3 px-4"><Music size={24} className="text-faint" aria-hidden="true" /><audio src={ex.url} controls preload="metadata" aria-label={what} className="w-full" onError={() => setExFailed(true)} /></div>
          : <img src={ex.url} alt={what} loading="lazy" decoding="async" className="h-full w-full object-cover" onError={() => setExFailed(true)} />}
      <div className="absolute top-3 left-3 right-3 flex flex-wrap gap-1 pointer-events-none"><span className="px-2 py-1 rounded bg-black/75 text-white text-micro font-semibold">{category}</span>{star}</div>
      <p className="absolute inset-x-0 bottom-0 bg-black/75 px-3 py-2 text-caption text-white">{what}.</p>
    </div>
  }
  return <div className="aspect-[4/3] p-4 flex flex-col gap-3 justify-between bg-gradient-to-br from-elevated to-surface" data-example-slot={model.id} data-preview-kind="note">
    <div className="flex items-start justify-between gap-3"><span className="text-caption font-semibold text-accent">{category}</span>{star}</div>
    <div className="flex items-end gap-3"><Puzzle size={32} className="text-faint shrink-0" aria-hidden="true" />
      <p className="text-caption text-dim">{failed ? 'The preview file could not load (it moved or was deleted).' : model.role !== 'dependency' ? model.previewSource || 'Creator preview unavailable: no safe exact-file source media cached.' : note?.text || `Helper file${eng ? ` for ${eng.label}` : ''}: it works inside an engine and makes no picture of its own.`}</p></div>
  </div>
}

/** One plain sentence per file: the engine it belongs to, else the catalog's own first sentence. */
function fileSentence(model: ModelCatalogEntry, purpose: string): string {
  const e = engineFor(model)
  if (e) return `Part of ${e.label}. ${engineSentence(e)}`
  const first = String(purpose || '').split(/(?<=\.)\s/)[0]
  return first || 'No description yet.'
}

const EXAMPLE_TAG: Record<string, string> = { own: 'Your render', new: 'Made on this PC', creator: 'Creator example' }

/** Example slot: image, muted looping video or a song, tagged by who made it, prompt on hover. Notes replace media when there is none. */
export function ExampleSlot({ id, label, example: asked, note }: { id: string; label: string; example: EngineExample | null; note: EngineNote | null }) {
  const [failed, setFailed] = useState(false)
  // Only an example whose file is on this PC is shown; elsewhere the slot shows its note or stays empty.
  const found = usePresentFiles(useEngineExamples().urls)
  const example = presentExample(asked, found) || null
  const source = example?.source || 'own'
  const tag = EXAMPLE_TAG[source] || EXAMPLE_TAG.own
  const who = source === 'creator' ? `Creator example for ${label}, not made on this PC` : `Example made on this PC with ${label}`
  const hover = example ? [example.prompt && `Prompt: ${example.prompt}`, example.model && `Model: ${example.model}`].filter(Boolean).join('\n') : ''
  return <div className="group relative aspect-video bg-elevated overflow-hidden" data-example-slot={id} data-example-source={example && !failed ? source : note ? note.kind : 'empty'} title={hover || undefined}>
    {example && !failed
      ? <>
        {example.type === 'video'
          ? <LazyVideo src={example.url} label={who} className="h-full w-full object-cover" onError={() => setFailed(true)} />
          : example.type === 'audio'
            ? <div className="h-full flex flex-col justify-center gap-3 px-4"><Music size={24} className="text-faint" aria-hidden="true" /><audio src={example.url} controls preload="metadata" aria-label={who} className="w-full" onError={() => setFailed(true)} /></div>
            : <img src={example.url} alt={who} loading="lazy" decoding="async" className={`h-full w-full ${source === 'creator' ? 'object-contain' : 'object-cover'}`} onError={() => setFailed(true)} />}
        <span className={`absolute left-2 top-2 rounded px-2 py-0.5 text-micro font-medium ${source === 'creator' ? 'bg-black/70 text-amber-200' : 'bg-black/70 text-white'}`}>{tag}</span>
        {example.prompt && example.type !== 'audio' && <p className="pointer-events-none absolute inset-x-0 bottom-0 bg-black/75 px-3 py-2 text-caption text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 line-clamp-3">{example.prompt}</p>}
        {example.prompt && example.type === 'audio' && <p className="absolute inset-x-0 bottom-0 px-4 pb-3 text-caption text-dim line-clamp-2">{example.prompt}</p>}
      </>
      : <div className="h-full grid place-items-center text-center px-4"><div>
        {note?.kind === 'pending' ? <Clock size={20} className="mx-auto text-faint" aria-hidden="true" /> : note ? <Puzzle size={24} className="mx-auto text-faint" aria-hidden="true" /> : <ImageOff size={20} className="mx-auto text-faint" aria-hidden="true" />}
        <p className="mt-2 text-caption text-dim">{failed ? 'Example could not load (the file moved or was deleted).' : note ? note.text : 'No example yet.'}</p>
      </div></div>}
  </div>
}

/** One card per engine (several files). Top: a real example made on this PC, or a clearly empty slot. */
export function EngineCard({ card, onOpen }: { card: EngineCardData<ModelCatalogEntry>; onOpen?: () => void }) {
  const { engine, files, bytes, ready, example, note } = card
  return <article data-engine={engine.id} className="rounded-2xl border border-line bg-surface overflow-hidden hover:border-line-strong transition-colors flex flex-col">
    <ExampleSlot id={engine.id} label={engine.label} example={example} note={note} />
    <div className="p-4 flex flex-col gap-2 flex-1">
      <h2 className="text-section font-semibold">{engine.label}</h2>
      <p className="text-body text-dim leading-relaxed">{engineSentence(engine)}</p>
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-caption text-faint" data-engine-facts>
        {ENGINE_VRAM[engine.id] && <span title={ENGINE_VRAM[engine.id].measured ? 'Measured or seen on this graphics card' : 'Estimated from the model size and settings'}>Graphics memory: about {ENGINE_VRAM[engine.id].gb} GB{ENGINE_VRAM[engine.id].measured ? '' : ' (estimate)'}</span>}
        {(() => { const t = lastRead(files); return t ? <span>Last read {new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}</span> : null })()}
        {isUnused(files) && <span className="text-warn" data-unused>Not read in {UNUSED_DAYS} days</span>}
      </div>
      <details className="text-caption text-dim">
        <summary className={`cursor-pointer ${focus}`}>{files.length} {files.length === 1 ? 'file' : 'files'} · {fmtGB(bytes)}</summary>
        <ul className="mt-2 space-y-1">{files.map(f => <li key={f.id} className="font-mono text-caption text-faint break-all" title={f.path}>{f.name}</li>)}</ul>
      </details>
      {onOpen && ready && <div className="mt-auto pt-2"><button onClick={onOpen} className={`btn btn-sm ${focus}`}><Play size={14} aria-hidden="true" />Try it in Figgsfield</button></div>}
    </div>
  </article>
}

/** Where the disk goes, by engine, plus the engines not read from disk in 60 days (candidates to move or delete; nothing is deleted here). */
function DiskUse({ cards, loose }: { cards: EngineCardData<ModelCatalogEntry>[]; loose: ModelCatalogEntry[] }) {
  const rows = diskBreakdown(cards, loose)
  const total = rows.reduce((s, r) => s + r.bytes, 0)
  const unused = cards.filter(c => isUnused(c.files))
  const unusedBytes = unused.reduce((s, c) => s + c.bytes, 0)
  if (!total) return null
  return (
    <details className="mb-4 rounded-2xl border border-line bg-surface px-4 py-3" data-disk-use>
      <summary className={`cursor-pointer text-body text-dim ${focus}`}>
        Disk use: {fmtGB(total)} in {rows.length} groups{unused.length ? ` · ${unused.length} ${unused.length === 1 ? 'engine' : 'engines'} (${fmtGB(unusedBytes)}) not read in ${UNUSED_DAYS} days` : ''}
      </summary>
      <ul className="mt-3 space-y-2" aria-label="Disk use by engine">
        {rows.map(r => (
          <li key={r.id} className="grid grid-cols-[minmax(0,14rem)_1fr_4.5rem] items-center gap-3 text-caption">
            <span className="truncate text-ink">{r.label}{unused.some(c => c.engine.id === r.id) && <span className="ml-2 text-warn">unused</span>}</span>
            <span className="h-1.5 rounded-full bg-elevated overflow-hidden" aria-hidden="true"><span className="block h-full rounded-full bg-accent/70" style={{ width: Math.max(1, r.bytes / rows[0].bytes * 100) + '%' }} /></span>
            <span className="text-right tabular-nums text-dim">{fmtGB(r.bytes)}</span>
          </li>
        ))}
      </ul>
      <p className="mt-3 text-caption text-faint">"Not read in {UNUSED_DAYS} days" uses the time Windows last saw each file read. A virus scan or a hash check also counts as a read, so an engine can look used when it was not, never the other way round. Nothing is deleted from here.</p>
    </details>
  )
}

function ComfySurface({ session, onBack }: { session: { url: string; name: string }; onBack: () => void }) {
  const ref = useRef<(HTMLWebViewElement & { stop(): void }) | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  useEffect(() => {
    const guest = ref.current
    if (!guest) return
    const ready = () => setLoading(false)
    const failure = (event: Event) => {
      const e = event as Event & { errorCode?: number; errorDescription?: string; isMainFrame?: boolean }
      if (e.errorCode === -3 || e.isMainFrame === false) return
      setLoading(false)
      setError(e.errorDescription || 'Could not load local ComfyUI. Return to the library and try Use again.')
    }
    // Main must enforce navigation before requests; this renderer guard is a fallback.
    const navigation = (event: Event) => {
      const e = event as Event & { url?: string; isMainFrame?: boolean }
      if (e.isMainFrame === false || !e.url || localComfyUrl(e.url)) return
      try { guest.stop() } catch { /* Guest may not be ready; unmount it below. */ }
      setError('Blocked non-local navigation. Return to the library to reopen local ComfyUI.')
      setLoading(false)
    }
    guest.addEventListener('did-finish-load', ready)
    guest.addEventListener('did-fail-load', failure)
    guest.addEventListener('did-start-navigation', navigation)
    return () => {
      guest.removeEventListener('did-finish-load', ready)
      guest.removeEventListener('did-fail-load', failure)
      guest.removeEventListener('did-start-navigation', navigation)
    }
  }, [session.url])
  return <section className="h-full flex flex-col bg-bg" aria-label="Local ComfyUI">
    <div className="flex items-center gap-3 flex-wrap p-3 border-b border-line bg-surface">
      <button onClick={onBack} className={`btn ${focus}`}><ArrowLeft size={14} /> Library</button>
      <div className="min-w-0 flex-1"><h1 className="text-heading font-semibold truncate">ComfyUI · {session.name}</h1><p className="text-caption text-dim truncate">{session.url}</p></div>
      {loading && <span role="status" className="text-caption text-dim">Loading local ComfyUI…</span>}
    </div>
    {error ? <div role="alert" className="p-4 text-body text-bad">{error}</div> : <div style={{ position: 'relative', flex: 1, minHeight: 0 }}><webview ref={(el: any) => { ref.current = el }} src={session.url} partition="persist:cc-comfy" webpreferences="contextIsolation=yes,nodeIntegration=no,sandbox=yes" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }} /></div>}
  </section>
}

/** `handoff` comes from another page: `q` opens the files list searched for that text (Home's bar),
 *  `get: 'effects'` opens the Civitai browser on the effect filter (Figgsfield > Effects > Get more effects).
 *  `get: 'styles'` opens it on styles for one base model (Studio > Style > Get more styles) and `get: 'pictures'` on
 *  first picture models (the empty Studio). A new request object re-applies it. */
const HELPER_CARD = /^(helpers|unused-addons|spare-llm)$/
export interface ModelsRequest { q?: string; get?: 'effects' | 'styles' | 'pictures'; base?: string }
export function ModelsGrid({ workspace = 'models', embedded = false, onStudio, handoff, onEffectAdded }: { workspace?: string; embedded?: boolean; onStudio?: (id: string) => void; handoff?: ModelsRequest; onEffectAdded?: () => void }) {
  const [catalog, setCatalog] = useState<ModelCatalogEntry[]>([])
  const [getModels, setGetModels] = useState(false)
  const [loading, setLoading] = useState(true)
  const [catalogError, setCatalogError] = useState('')
  const [library, setLibrary] = useState<LibrarySummary>({ files: 0, bytes: 0 })
  const [useError, setUseError] = useState('')
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState('all')
  const [availability, setAvailability] = useState('all')
  const [preview, setPreview] = useState('all')
  const [family, setFamily] = useState('all')
  const [sort, setSort] = useState('popular')
  const filtersOn = [kind !== 'all', availability !== 'all', preview !== 'all', sort !== 'popular'].filter(Boolean).length
  const [favorites, setFavorites] = useState<string[]>([])
  const [moreFilters, setMoreFilters] = useState(false)
  const [favOnly, setFavOnly] = useState(false)
  const [showFiles, setShowFiles] = useState(workspace !== 'models')
  const [helpers, setHelpers] = useState(false)
  const [getPreset, setGetPreset] = useState<'effects' | 'styles' | 'pictures' | undefined>(undefined)
  const [getBase, setGetBase] = useState('')
  useEffect(() => {
    if (!handoff) return
    if (handoff.get === 'effects') { setGetPreset('effects'); setGetModels(true); return }
    if (handoff.get) { setGetPreset(handoff.get); setGetBase(handoff.base || ''); setGetModels(true); return }
    if (typeof handoff.q === 'string') { setGetModels(false); setShowFiles(true); setKind('all'); setAvailability('all'); setPreview('all'); setFamily('all'); setFavOnly(false); setQuery(handoff.q); return }
    // Plain Models in the side bar is your own list. While something downloads, its progress stays on screen.
    if (!getModels) return
    let on = true
    void Promise.resolve(civBridge().civitai?.('list')).then(r => { if (on && !r?.jobs?.some(j => ['queued', 'downloading', 'previews'].includes(j.state))) { setGetModels(false); setGetPreset(undefined); void refresh() } }).catch(() => {})
    return () => { on = false }
  }, [handoff]) // eslint-disable-line react-hooks/exhaustive-deps
  const [busy, setBusy] = useState<string | null>(null)
  const busyRef = useRef(false)
  const request = useRef(0)
  const alive = useRef(true)
  const [session, setSession] = useState<{ url: string; name: string } | null>(null)
  // Licences: looked up only on click (hashes and file names leave this PC, nothing else).
  type LicBridge = { modelLicences?: (op: string, arg?: unknown) => Promise<{ ok: boolean; byPath?: Record<string, LicenceInfo>; running?: boolean; done?: number; total?: number; current?: string | null; error?: string }> }
  const lic = (cc() as unknown as LicBridge).modelLicences
  const [licences, setLicences] = useState<Record<string, LicenceInfo>>({})
  const [licRun, setLicRun] = useState<{ running: boolean; done: number; total: number; current?: string | null } | null>(null)
  const loadLicences = useCallback(async () => { const r = await lic?.('list'); if (r?.ok && r.byPath) setLicences(r.byPath) }, [lic])
  useEffect(() => { void loadLicences() }, [loadLicences])
  useEffect(() => {
    if (!licRun?.running) return
    const t = setInterval(async () => { const r = await lic?.('status'); if (!r?.ok) return; setLicRun({ running: !!r.running, done: r.done || 0, total: r.total || 0, current: r.current }); void loadLicences() }, 2000)
    return () => clearInterval(t)
  }, [licRun?.running, lic, loadLicences])
  const refresh = useCallback(async () => {
    const version = ++request.current
    setLoading(true); setCatalogError('')
    try {
      if (!cc().modelsCatalog) throw new Error('The local model catalog bridge is unavailable.')
      const result = await cc().modelsCatalog()
      if (!Array.isArray(result)) throw new Error('The local model catalog returned an invalid response.')
      if (alive.current && version === request.current) { const all = result.map(normalizeModel); setLibrary(summarizeLibrary(all)); setCatalog(workspace === 'models' ? all : entriesForWorkspace(all, workspace)) }
    } catch (e) {
      if (alive.current && version === request.current) setCatalogError(e instanceof Error ? e.message : String(e))
    } finally { if (alive.current && version === request.current) setLoading(false) }
  }, [workspace])
  useEffect(() => { alive.current = true; refresh(); return () => { alive.current = false; request.current++ } }, [refresh])
  // Persisted favorites (starred models) — loaded once from the main-process store.
  useEffect(() => {
    let live = true
    cc().favoritesList?.().then(f => { if (live && Array.isArray(f)) setFavorites(f) }).catch(() => { /* bridge unavailable */ })
    return () => { live = false }
  }, [])
  const toggleFavorite = useCallback(async (model: ModelCatalogEntry) => {
    if (!cc().favoritesToggle) return
    try { const next = await cc().favoritesToggle(model.id); if (Array.isArray(next)) setFavorites(next) } catch { /* keep current list */ }
  }, [])
  const kinds = useMemo(() => [...new Set(catalog.map(m => m.kind))].sort(), [catalog])
  const models = useMemo(() => catalog.filter(m => {
    return modelMatchesSearch(m, query) && (kind === 'all' || m.kind === kind)
      && (family === 'all' || m.modelFamily === family)
      && (availability === 'all' || m.compatible === (availability === 'compatible'))
      && (preview === 'all' || (preview === 'none' ? !m.previewUrl : Boolean(m.previewUrl) && (m.previewType || 'image') === preview))
      && (!favOnly || favorites.includes(m.id))
  }).sort((a,b) => sort === 'name' ? a.name.localeCompare(b.name) : sort === 'ready' ? Number(b.compatible)-Number(a.compatible) || a.name.localeCompare(b.name) : (b.downloadCount ?? -1)-(a.downloadCount ?? -1) || Number(Boolean(b.previewUrl))-Number(Boolean(a.previewUrl)) || a.name.localeCompare(b.name)), [catalog, query, kind, availability, preview, family, sort, favOnly, favorites])
  // Every filtered entry gets a card. Helper files (parts other models read) wait behind one button, and a search finds them.
  const helperCount = models.filter(m => m.role === 'dependency').length
  const hideHelpers = workspace === 'models' && !helpers && !query.trim() && helperCount > 0 && helperCount < models.length
  const cards = hideHelpers ? models.filter(m => m.role !== 'dependency') : models
  const total = useMemo(() => catalog.reduce((sum, m) => sum + m.bytes, 0), [catalog])
  const engEx = useEngineExamples()
  const engines = useMemo(() => groupEngines(catalog.filter(m => foundBy(m, query)), engEx.examples, engEx.notes), [catalog, query, engEx])
  // The first models a new person gets have no card of their own yet. An empty "What you can make" would hide them, so their files show instead.
  const noCards = workspace === 'models' && !loading && catalog.length > 0 && !query.trim() && !engines.cards.some(c => !HELPER_CARD.test(c.engine.id))
  useEffect(() => { if (noCards) setShowFiles(true) }, [noCards])
  const studioFile = (card: EngineCardData<ModelCatalogEntry>) => card.files.find(f => f.compatible && ['generate', 'lora', 'load', 'lora-load'].includes(String(f.action)))
  const useModel = async (model: ModelCatalogEntry) => {
    if (busyRef.current || !model.compatible) return
    busyRef.current = true; setBusy(model.id); setUseError('')
    try {
      if (!cc().useModel) throw new Error('This needs the newest LimeSauce. Close it and open it again.')
      const result = await cc().useModel(model.id)
      if (!result?.ok) throw new Error(result?.error || 'ComfyUI could not use this model.')
      const url = result.url ? localComfyUrl(result.url) : null
      if (!url) throw new Error('ComfyUI did not open. Try again.')
      if (alive.current) setSession({ url, name: model.name })
    } catch (e) { if (alive.current) setUseError(`${model.name}: ${e instanceof Error ? e.message : String(e)}`) }
    finally { busyRef.current = false; if (alive.current) setBusy(null) }
  }
  // One-click models go straight to the Studio (prompt box + references + gallery):
  // image generation/LoRA, and video engines (photo/video reference in, clips out).
  const useOrStudio = (model: ModelCatalogEntry) => {
    if (onStudio && model.compatible && (model.action === 'generate' || model.action === 'lora' || model.action === 'load' || model.action === 'lora-load')) { onStudio(model.id); return }
    useModel(model)
  }
  const clearFilters = () => { setQuery(''); setKind('all'); setAvailability('all'); setPreview('all'); setFamily('all'); setFavOnly(false) }
  const title = workspace === 'models' ? 'Models' : workspace === 'music' ? 'Music models' : workspace === 'tools' ? 'Language models & support files' : 'Photo/video models for this project'
  if (session) return <ComfySurface session={session} onBack={() => setSession(null)} />
  if (getModels) return <CivitaiBrowser preset={getPreset} presetBase={getBase} onEffectAdded={onEffectAdded} onBack={() => { setGetModels(false); setGetPreset(undefined); void refresh() }} />
  const control = `input ${focus}`
  return <div className={embedded ? 'relative z-10' : 'page'}><div className={embedded ? 'py-4' : 'page-inner'} data-width={embedded ? undefined : 'wide'}>
    <header className="page-head mb-6">
      <div className="min-w-0 flex-1">{embedded ? <h2 className="text-heading font-semibold tracking-tight">{title}</h2> : <h1 className="page-title">{title}</h1>}<p className="page-sub">{workspace === 'models' ? 'A model is the brain that makes your pictures.' : loading ? 'Looking at your models…' : shownLabel({ files: catalog.length, bytes: total }, library)}</p></div>
      {workspace === 'models' && !embedded && <button onClick={() => { setGetPreset(!loading && !catalogError && !catalog.length ? 'pictures' : undefined); setGetModels(true) }} className={`btn btn-accent shrink-0 ${focus}`} data-get-models><Download size={14} /> Get models</button>}
      <button onClick={refresh} disabled={loading || !!busy} className={`btn shrink-0 disabled:opacity-50 disabled:cursor-not-allowed ${focus}`}><RefreshCw size={14} /> Refresh</button>
    </header>
    {workspace !== 'music' && <ModelInbox className="mb-4" onAdded={() => void refresh()} />}
    <ExplicitWarning className="mb-4" />
    {workspace === 'models' && !embedded && <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label="What to show">
      <button type="button" onClick={() => setShowFiles(false)} aria-pressed={!showFiles} className={`btn ${focus}`} data-models-view="make">What you can make</button>
      <button type="button" onClick={() => setShowFiles(true)} aria-pressed={showFiles} className={`btn ${focus}`} data-models-view="files">All files</button>
    </div>}
    {workspace === 'models' && !showFiles ? <>
      <label className="relative block mb-4"><Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-dim" aria-hidden="true" /><input type="search" aria-label="Search what you can make" placeholder="Search: loop, anime, song…" value={query} onChange={e => setQuery(e.target.value)} className={`${control} w-full !pl-8`} /></label>
      {catalogError && <div role="alert" className="mb-4 p-3 rounded-xl border border-bad/30 text-bad text-body">{catalogError} Try Refresh.</div>}
      {!loading && catalog.length > 0 && <DiskUse cards={engines.cards} loose={engines.loose} />}
      {loading && catalog.length === 0 ? <div role="status" className="p-6 text-dim text-body">Looking at your models…</div> : <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,280px),1fr))] gap-4" aria-label="Engines">
        {engines.cards.filter(c => !!query.trim() || !HELPER_CARD.test(c.engine.id)).map(card => { const f = studioFile(card); return <EngineCard key={card.engine.id} card={card} onOpen={f && onStudio ? () => onStudio(f.id) : undefined} /> })}
      </div>}
      {!loading && !catalogError && catalog.length === 0 && <div className="mx-auto max-w-[46ch] py-12 text-center" data-no-models>
        <h2 className="text-heading font-semibold text-ink">No models on this PC yet</h2>
        <p className="mt-2 text-body leading-relaxed text-dim">Get one and start making pictures. After that you do not need the internet.</p>
        <div className="mt-4 flex flex-wrap justify-center gap-2">
          <button type="button" className={`btn btn-accent ${focus}`} onClick={() => { setGetPreset('pictures'); setGetModels(true) }}><Download size={14} aria-hidden="true" /> Get your first model</button>
          <button type="button" className={`btn ${focus}`} onClick={() => openSettingsOn('setup')}>I already have models</button>
        </div>
      </div>}
      {!loading && catalog.length > 0 && !!query.trim() && engines.cards.length === 0 && <p className="py-12 text-center text-dim text-body">Nothing here matches. Try one word, like song or anime.</p>}
      {!loading && engines.loose.length > 0 && <p className="mt-4 text-caption text-faint">{engines.loose.length} more {engines.loose.length === 1 ? 'file is' : 'files are'} not on a card. <button className={`min-h-6 underline ${focus}`} onClick={() => setShowFiles(true)}>Show all files</button></p>}
    </> : <>
    <div className="flex flex-wrap gap-2 mb-4" aria-label="Model filters">
      <label className="relative flex-1 min-w-48"><Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-dim" aria-hidden="true" /><input type="search" aria-label="Search local models" placeholder="Search your files" value={query} onChange={e => setQuery(e.target.value)} className={`${control} w-full !pl-8`} /></label>
      <div className="flex flex-wrap gap-2" aria-label="Output type">
        {(workspace === 'models' ? ['all','image','video'] : ['all',...new Set(catalog.map(m=>m.modelFamily || 'unknown'))]).map(value => <button key={value} onClick={() => setFamily(value)} aria-pressed={family===value} className={`btn ${focus}`}>{value==='all'?'All':value==='image'?'Photo':value==='video'?'Video':value==='music'?'Music':value==='language'?'Language':'Support'}</button>)}
      </div>
      <button type="button" onClick={() => setFavOnly(v => !v)} aria-pressed={favOnly} className={`btn shrink-0 ${focus}`}><Star size={14} fill={favOnly ? 'currentColor' : 'none'} aria-hidden="true" />Favorites{favorites.length > 0 ? ` · ${favorites.length}` : ''}</button>
      <button type="button" className={`btn shrink-0 ${focus}`} aria-expanded={moreFilters} onClick={() => setMoreFilters(v => !v)} data-more-filters>More filters{filtersOn ? ` · ${filtersOn}` : ''}</button>
    </div>
    {moreFilters && <div className="flex flex-wrap gap-2 mb-4" aria-label="More model filters">
      <select aria-label="Sort models" value={sort} onChange={e => setSort(e.target.value)} className={control}><option value="popular">Most popular</option><option value="name">Name</option><option value="ready">Ready to use first</option></select>
      <select aria-label="Model kind" value={kind} onChange={e => setKind(e.target.value)} className={control}><option value="all">All kinds</option>{kinds.map(value => <option key={value} value={value}>{value}</option>)}</select>
      <select aria-label="Model compatibility" value={availability} onChange={e => setAvailability(e.target.value)} className={control}><option value="all">Ready or not</option><option value="compatible">Ready</option><option value="blocked">Not ready</option></select>
      <select aria-label="Preview type" value={preview} onChange={e => setPreview(e.target.value)} className={control}><option value="all">All previews</option><option value="image">Images</option><option value="video">Video previews</option>{workspace === 'music' && <option value="audio">Audio</option>}<option value="none">No example</option></select>
    </div>}
    {moreFilters && <div className="flex flex-wrap gap-2 mb-4" aria-label="Model category shortcuts">
      {['all', ...kinds].map(value => <button key={value} onClick={() => setKind(value)} aria-pressed={kind === value} className={`btn btn-sm ${focus}`}>{value === 'all' ? 'All models' : value}</button>)}
    </div>}
    {catalogError && <div role="alert" className="mb-4 p-3 rounded-xl border border-bad/30 text-bad text-body">{catalogError} Try Refresh.{catalog.length > 0 && ' These are from last time.'}</div>}
    {useError && <div role="alert" className="mb-4 p-3 rounded-xl border border-bad/30 text-bad text-body">{useError}</div>}
    {!loading && <div className="mb-3 flex flex-wrap items-center gap-2 text-caption text-dim"><p role="status">Showing {cards.length} of {catalog.length} files</p>
      {(hideHelpers || (helpers && helperCount > 0)) && <button type="button" className={`btn btn-sm btn-ghost ${focus}`} onClick={() => setHelpers(v => !v)} data-helper-files>{helpers ? 'Hide helper files' : `Show ${helperCount} helper files`}</button>}
      {lic && moreFilters && <>
        <button className={`btn btn-sm ${focus}`} disabled={!!licRun?.running} data-licence-lookup title="Sends each file's SHA256 to Civitai and, if Civitai has no match, its file name to Hugging Face. Nothing else leaves this PC."
          onClick={async () => { const r = await lic('start', { paths: models.map(m => m.path) }); if (r?.ok) setLicRun({ running: !!r.running, done: r.done || 0, total: r.total || 0 }) }}>
          {licRun?.running ? `Looking up licences ${licRun.done} of ${licRun.total}${licRun.current ? ' (' + licRun.current + ')' : ''}` : 'Look up licences'}</button>
        <span className="text-faint">{Object.keys(licences).length} checked. Sends file hashes to Civitai and names to Hugging Face, only when you click.</span>
      </>}
    </div>}
    {loading && catalog.length === 0 ? <div role="status" className="p-6 text-dim text-body">Looking at your models…</div> : <VirtualGrid items={cards} getKey={model => model.id} minColWidth={280} gap={16} estimateRowHeight={400} ariaLabel="Local model library"
      renderItem={model => <article data-spotlight data-model-family={model.modelFamily} data-model-role={model.role} title={model.path} className="rounded-2xl border border-line bg-surface overflow-hidden hover:border-line-strong transition-colors">
        <ModelPreview model={model} busy={busy} onUse={() => useOrStudio(model)} favorite={favorites.includes(model.id)} onFavorite={() => toggleFavorite(model)} licence={licences[licenceKey(model.path)] || null} />
      </article>} />}

    {!loading && models.length === 0 && <div className="py-12 text-center text-dim text-body"><p>{favOnly && favorites.length === 0 ? 'No favorites yet. Press the star on a card.' : catalog.length ? 'No models match these filters.' : catalogError ? 'Your models could not be read.' : 'No models yet. Press Get models.'}</p>{catalog.length > 0 && <button onClick={clearFilters} className={`btn mt-3 ${focus}`}>Clear filters</button>}</div>}
    </>}
  </div></div>
}
