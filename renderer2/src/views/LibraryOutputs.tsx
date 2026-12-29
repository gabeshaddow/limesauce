// Library > My stuff (Outputs) (redesign slice 8): everything Mission Control made or imported, from the one
// assets-core index (originals/version links + the ffprobe cache) via lib/library.ts loadOutputs(), the
// same source the shared AssetPicker reads. Studio outputs, clips, music and exports are filters of that
// index, not child tabs. Selecting a file opens ONE inspector beside the grid (no modal on a modal) with
// Send to, Attach to project, Show in folder and Save a copy, each through its existing owner.
// Download saves a copy only where the owner picks. Move to Recycle Bin is the only removal: it asks for a second
// click and the file stays restorable in the Windows Recycle Bin. A failed preview says so. Double-click or
// View full size opens the lightbox (arrow keys between files). Drag a card out to copy the file.
// (Replaces the old Studio Assets grid + modal; same data, same route id 'outputs'.)
import React, { useEffect, useMemo, useState } from 'react'
import { ArrowDown, ArrowUp, Check, Copy, ExternalLink, FolderOpen, ImageOff, LayoutGrid, List, Maximize2, Music, RefreshCw, Repeat, Search, Star, Trash2, X } from 'lucide-react'
import { assetsApi, originsOf, originLabel, assetLine, type Asset } from '../lib/assets'
import { loadOutputs, ALL_FILES, filterOutputs, moreOrigins, versionsOf, mediaState, inspectorActions, folderOf, isFavorite, OUTPUT_SCOPES, TYPE_FILTERS, DATE_FILTERS, type InspectorAction } from '../lib/library'
import { projectsApi, type ProjectSummary } from '../lib/projects'
import { sendFileTo } from '../lib/sendFile'
import { destsFor, sendMedia, type SendItem } from '../lib/sendTo'
import { sectionLabel } from '../lib/routeContract'
import { OPEN_PAGE_EVENT } from '../lib/kits'
import { cc } from '../lib/api'
import { madeRows, remixPlan, type MadeWith } from '../lib/remix'
import { requestHandoff } from '../lib/handoff'
import { PerfectLoop } from '../components/PerfectLoop'
import { Lightbox, type LightboxItem } from '../components/Lightbox'
import { MediaThumb } from '../components/MediaThumb'
import { VirtualGrid } from '../components/VirtualGrid'
import { ResultCard, type ResultLayout } from '../components/ResultCard'
import { PageHeader } from '../components/ui'
import { Segmented } from '../design/ui/toggle-group'
import { sortResults, nextSort, SORT_COLUMNS, type SortKey, type SortDir } from '../lib/resultSort'

const LAYOUT_KEY = 'ls-library-layout'
const savedLayout = (): ResultLayout => { try { return localStorage.getItem(LAYOUT_KEY) === 'list' ? 'list' : 'grid' } catch { return 'grid' } }

function fmtSize(n: number) {
  if (n >= 1024 * 1024 * 1024) return (n / 1024 / 1024 / 1024).toFixed(1) + ' GB'
  if (n >= 1024 * 1024) return Math.round(n / 1024 / 1024) + ' MB'
  return Math.max(1, Math.round(n / 1024)) + ' KB'
}

function Thumb({ a, className, controls = false }: { a: Asset; className: string; controls?: boolean }) {
  const [failed, setFailed] = useState(false)
  useEffect(() => setFailed(false), [a.url])
  const m = mediaState(a, failed)
  // Grid cards show the real thumbnail (one small cached picture, made once), not the whole file;
  // a video plays while pointed at. The inspector below keeps the real player.
  if (!controls && a.file && m.kind === 'show') return <MediaThumb file={a.file} kind={a.type === 'image' || a.type === 'video' || a.type === 'audio' ? a.type : undefined} alt={a.title} className={className} />
  if (m.kind === 'unavailable') return (
    <div className={`flex flex-col items-center justify-center gap-1 bg-elevated/60 px-3 text-center ${className}`} data-media-state="unavailable">
      <ImageOff size={16} className="text-faint" aria-hidden="true" />
      <span className="text-caption text-faint">{m.reason}</span>
    </div>
  )
  if (a.type === 'image') return <img src={m.url} alt={a.title} loading="lazy" className={`object-cover ${className}`} onError={() => setFailed(true)} />
  if (a.type === 'video') return (
    <video src={m.url} muted preload="metadata" playsInline controls={controls} className={`object-cover ${className}`} onError={() => setFailed(true)}
      onMouseEnter={e => { if (!controls) e.currentTarget.play().catch(() => {}) }} onMouseLeave={e => { if (!controls) e.currentTarget.pause() }} />
  )
  return controls
    ? <div className={`flex flex-col items-center justify-center gap-3 bg-elevated/60 ${className}`}><Music size={24} className="text-faint" /><audio src={m.url} controls preload="metadata" onError={() => setFailed(true)} /></div>
    : <div className={`flex items-center justify-center bg-elevated/60 ${className}`}><Music size={20} className="text-faint" /></div>
}

/** The one Library inspector. Replaces its own content on a new selection; Escape/Close returns to the grid. */
function Inspector({ a, all, projects, onSelect, onClose, onView, onTrashed }: { a: Asset; all: Asset[]; projects: ProjectSummary[]; onSelect: (a: Asset) => void; onClose: () => void; onView: () => void; onTrashed: (a: Asset) => void }) {
  const [confirmTrash, setConfirmTrash] = useState(false)
  const [trashing, setTrashing] = useState(false)
  const [msg, setMsg] = useState('')
  const [copied, setCopied] = useState(false)
  const [projectId, setProjectId] = useState('')
  const [useOpen, setUseOpen] = useState(false)
  const [loopOpen, setLoopOpen] = useState(false)
  useEffect(() => { setMsg(''); setUseOpen(false); setLoopOpen(false); setConfirmTrash(false) }, [a.id])
  // How it was made: the saved run (model, prompt, seed, settings) or the settings ComfyUI wrote into the PNG.
  const [made, setMade] = useState<MadeWith | null>(null)
  useEffect(() => {
    let live = true
    setMade(null)
    void Promise.resolve(assetsApi.madeWith(a.id)).then(r => { if (live) setMade((r || null) as MadeWith | null) }).catch(() => {})
    return () => { live = false }
  }, [a.id])
  const rows = useMemo(() => madeRows(made), [made])
  const plan = useMemo(() => remixPlan(made), [made])
  const remix = () => {
    if (!plan) return
    requestHandoff({ to: plan.to, text: plan.text, settings: plan.settings })
    window.dispatchEvent(new CustomEvent(OPEN_PAGE_EVENT, { detail: plan.page }))
    setMsg(plan.page === 'music' ? 'Music is open with the same words and style. Press the big button there.' : 'Figgsfield is open with the same words and settings. Press Generate there.')
  }
  const trash = async () => {
    if (!confirmTrash) { setConfirmTrash(true); return }
    setTrashing(true)
    const r = await assetsApi.trash(a.id)
    setTrashing(false); setConfirmTrash(false)
    if (r?.ok) onTrashed(a); else setMsg(r?.error || 'Could not move it to the Recycle Bin.')
  }
  const local = /^file:\/\//i.test(a.url) || /^[a-z]:[\\/]/i.test(a.file)
  const actions = inspectorActions(a, { local, projects: projects.length })
  const versions = useMemo(() => versionsOf(a, all), [a, all])
  const item: SendItem = { type: a.type, file: a.file, id: a.id, title: a.title, origin: 'library' }

  const show = async () => {
    const r = await assetsApi.reveal(a.id)
    if (r?.ok) return
    // This session's bridge may not allow select-in-folder yet: open the containing folder instead.
    try { await cc().openPath(folderOf(a.file)); setMsg('Opened the folder that holds this file.') } catch { setMsg(r?.error || 'Could not open the folder.') }
  }
  const run = async (x: InspectorAction) => {
    setMsg('')
    if (x.id === 'use') { setUseOpen(o => !o); return }
    if (x.id === 'loop') { setLoopOpen(o => !o); return }
    // Post puts the file in its picked list. Writing drafts and posting stay behind the buttons there.
    if (x.id === 'post') { sendFileTo('post', a.file); window.dispatchEvent(new CustomEvent(OPEN_PAGE_EVENT, { detail: 'post' })); return }
    if (x.id === 'show') { await show(); return }
    if (x.id === 'export') {
      const r = await assetsApi.saveCopy(a.id)
      setMsg(r?.ok ? 'Saved a copy to ' + r.path : r?.cancelled ? '' : r?.error || 'Could not save a copy.')
      return
    }
    if (x.id === 'attach') {
      const id = projectId || projects[0]?.id
      if (!id) return
      const r = await projectsApi.attachAsset(id, { file: a.file })
      setMsg(r.ok ? `Added to ${projects.find(p => p.id === id)?.title || 'the project'}. The file stays where it is.` : r.locked ? 'Unlock LimeSauce first.' : r.error || 'Could not add it.')
    }
  }
  const copy = async () => { try { await navigator.clipboard.writeText(a.file); setCopied(true); setTimeout(() => setCopied(false), 1500) } catch { /* clipboard unavailable */ } }

  return (
    <aside className="w-full lg:w-[340px] shrink-0 rounded-2xl border border-line bg-surface overflow-hidden self-start lg:sticky lg:top-0" aria-label={`About ${a.title}`} data-library-inspector={a.id}
      onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }}>
      <div className="flex items-center justify-between gap-2 pl-4 pr-2 py-2 border-b border-line">
        <h2 className="text-section font-semibold truncate min-w-0" title={a.title}>{a.title}</h2>
        <button className="btn btn-sm btn-ghost btn-icon shrink-0" title="Close" aria-label="Close" onClick={onClose}><X size={14} /></button>
      </div>
      <div className="bg-black/40"><Thumb a={a} className="w-full max-h-[240px] min-h-[140px]" controls /></div>
      <div className="p-4 space-y-3 text-caption">
        <p className="text-dim">{assetLine(a)} · {fmtSize(a.size)}</p>
        <p className="text-faint">From {originLabel(a.origin)}{a.source?.tool && a.source.tool !== a.origin ? ` · ${originLabel(a.source.tool)}` : ''}</p>
        {a.probe && <p className="text-faint">{[a.probe.vcodec, a.probe.acodec, a.probe.fps ? a.probe.fps + ' pictures a second' : null].filter(Boolean).join(' · ')}</p>}
        <p className="text-faint break-all flex items-start gap-1">{a.file}<button className="-my-1 grid size-6 shrink-0 place-items-center rounded text-faint hover:text-ink" onClick={() => void copy()} title="Copy path" aria-label="Copy path">{copied ? <Check size={14} /> : <Copy size={14} />}</button></p>
        {(versions.originals.length > 0 || versions.derived.length > 0) && (
          <div className="space-y-1" data-versions>
            {versions.originals.length > 0 && <p className="text-faint">Made from: {versions.originals.map((o, i) => 'ref' in o
              ? <span key={i} className="break-all">{/^https?:/i.test(o.ref) ? <a href={o.ref} target="_blank" rel="noreferrer" className="underline inline-flex min-h-6 items-center gap-1">source<ExternalLink size={12} /></a> : 'a file that is no longer here'}{i < versions.originals.length - 1 ? ', ' : ''}</span>
              : <button key={i} className="underline min-h-6 text-left" onClick={() => onSelect(o)}>{o.title}{i < versions.originals.length - 1 ? ', ' : ''}</button>)}</p>}
            {versions.derived.length > 0 && <p className="text-faint">Made from this: {versions.derived.slice(0, 6).map((d, i) => <button key={d.id} className="underline min-h-6 text-left" onClick={() => onSelect(d)}>{d.title}{i < Math.min(versions.derived.length, 6) - 1 ? ', ' : ''}</button>)}{versions.derived.length > 6 ? ` +${versions.derived.length - 6}` : ''}</p>}
          </div>
        )}
        {rows.length > 0 && (
          <details className="rounded-xl border border-line" data-made-with open>
            <summary className="px-3 py-2 cursor-pointer text-ink font-medium">How it was made</summary>
            <dl className="px-3 pb-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
              {rows.map(([k, v]) => <React.Fragment key={k}><dt className="text-faint">{k}</dt><dd className="text-dim break-words line-clamp-4" title={v}>{v}</dd></React.Fragment>)}
            </dl>
            {plan && <div className="px-3 pb-3"><button className="btn btn-sm w-full justify-center" onClick={remix} data-action="remix" title="Opens the page with these settings. You press the button."><RefreshCw size={14} /> Make another like this</button></div>}
          </details>
        )}
        <div className="space-y-2">
        <div className="grid grid-cols-2 gap-2" role="group" aria-label="Actions">
          {actions.map((x, i) => (
            <button key={x.id} className={`btn btn-sm justify-center ${i === 0 ? 'btn-accent' : ''}`} disabled={!x.enabled} title={x.reason || undefined} data-action={x.id} onClick={() => void run(x)}>
              {x.id === 'show' && <FolderOpen size={14} />}{x.id === 'loop' && <Repeat size={14} />}{x.label}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-2">
          {a.type !== 'audio' && <button className="btn btn-sm justify-center" onClick={onView} data-action="view"><Maximize2 size={14} /> View full size</button>}
          <button className={`btn btn-sm justify-center ${confirmTrash ? '!border-bad/60 !text-bad' : ''}`} onClick={() => void trash()} disabled={trashing} data-action="trash"
            title="Moves the file to the Windows Recycle Bin, where you can restore it" onBlur={() => setConfirmTrash(false)}>
            <Trash2 size={14} /> {trashing ? 'Moving...' : confirmTrash ? 'Click again to confirm' : 'Move to Recycle Bin'}
          </button>
        </div>
        </div>
        {useOpen && (
          <ul className="overflow-hidden rounded-xl border border-line divide-y divide-line" aria-label="Send to">
            {destsFor(item).map(d => <li key={d.id}><button className="w-full text-left px-3 py-2 hover:bg-elevated" data-send-dest={d.id} onClick={() => { void sendMedia(d.id, item).then(r => setMsg(r.note)) }}>{d.label}<span className="block text-caption text-faint">{d.says}</span></button></li>)}
          </ul>
        )}
        {loopOpen && a.type === 'audio' && (
          <div>
            <PerfectLoop file={a.file} kind="music" />
          </div>
        )}
        {projects.length > 0 && (
          <label className="flex items-center gap-2 text-faint">Project
            <select className="input min-w-0 flex-1" value={projectId || projects[0].id} onChange={e => setProjectId(e.currentTarget.value)} aria-label="Project to add this to">
              {projects.map(p => <option key={p.id} value={p.id}>{p.title}</option>)}
            </select>
          </label>
        )}
        {msg && <p className="text-dim" role="status">{msg}</p>}
      </div>
    </aside>
  )
}

export function LibraryOutputs() {
  const [assets, setAssets] = useState<Asset[]>([])
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [total, setTotal] = useState(0)
  const [looking, setLooking] = useState(false)
  const [scope, setScope] = useState('all')
  const [typeId, setTypeId] = useState('all')
  const [origin, setOrigin] = useState('')
  const [favorite, setFavorite] = useState(false)
  const [date, setDate] = useState('any')
  const [moreOpen, setMoreOpen] = useState(false)
  const moreOn = (scope !== 'all' ? 1 : 0) + (origin ? 1 : 0) + (date !== 'any' ? 1 : 0)
  const [q, setQ] = useState('')
  const [open, setOpen] = useState<Asset | null>(null)
  const [viewing, setViewing] = useState<number | null>(null)
  const [projects, setProjects] = useState<ProjectSummary[]>([])
  const [layout, setLayoutState] = useState<ResultLayout>(savedLayout)
  const [sent, setSent] = useState('')
  const [sort, setSort] = useState<{ key: SortKey; dir: SortDir }>({ key: 'date', dir: 'desc' })
  const setLayout = (v: ResultLayout) => { setLayoutState(v); try { localStorage.setItem(LAYOUT_KEY, v) } catch { /* private mode */ } }

  const load = async (fresh = false) => {
    setError(null); setLooking(true)
    const r = await loadOutputs({ limit: ALL_FILES, fresh })
    if (r?.ok) { setAssets(r.assets || []); setTotal(r.total ?? r.assets?.length ?? 0) }
    else setError(r?.locked ? 'Unlock LimeSauce first.' : r?.error || 'Your files could not be read. Press Refresh to try again.')
    setLoaded(true); setLooking(false)
  }
  useEffect(() => { void load(); projectsApi.list().then(r => { if (r.ok) setProjects(r.projects || []) }).catch(() => {}) }, [])

  const origins = useMemo(() => moreOrigins(originsOf(assets)), [assets])
  const shown = useMemo(() => sortResults(filterOutputs(assets, { scope, type: typeId, origin, favorite, q, date }), sort.key, sort.dir), [assets, scope, typeId, origin, favorite, q, date, sort])
  const hasFavorites = useMemo(() => assets.some(isFavorite), [assets])
  const chip = (on: boolean) => `chip ${on ? '!border-accent/60 !bg-accent/20 !text-ink' : ''}`
  // The lightbox walks the visible pictures and videos in the current order (songs play in the inspector).
  const viewable = useMemo(() => shown.filter(a => a.type !== 'audio'), [shown])
  const lightItems = useMemo<LightboxItem[]>(() => viewable.map(a => ({ src: a.url, kind: a.type === 'video' ? 'video' : 'image', path: a.file, label: a.title, detail: `${originLabel(a.origin)} · ${fmtSize(a.size)}` })), [viewable])
  const view = (a: Asset) => { const i = viewable.findIndex(x => x.id === a.id); if (i >= 0) setViewing(i) }
  const trashed = (a: Asset) => { setAssets(list => list.filter(x => x.id !== a.id)); setOpen(null); setSent(`Moved ${a.title} to the Recycle Bin. Restore it from there if you need it.`) }

  return (
    <div className="page" data-library-outputs>
      <div className="page-inner space-y-4" data-width="wide">
        <PageHeader title={sectionLabel('outputs')}
          sub={!loaded ? 'Looking for your files…' : total > assets.length ? `The newest ${assets.length.toLocaleString()} of ${total.toLocaleString()}.` : shown.length < assets.length ? `${shown.length.toLocaleString()} of ${assets.length.toLocaleString()} things.` : `${assets.length.toLocaleString()} ${assets.length === 1 ? 'thing' : 'things'} you made or saved.`}
          actions={<>
          <label className="relative min-w-0">
            <Search size={14} aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 text-faint" />
            <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search my stuff" aria-label="Search my stuff"
              className="input w-[220px] max-w-full !pl-8" />
          </label>
          <Segmented label="Layout" className="border-0 p-0.5 ring-1 ring-inset ring-line" value={layout} onValueChange={setLayout} items={[{ value: 'grid', label: <LayoutGrid size={14} aria-hidden />, title: 'Grid' }, { value: 'list', label: <List size={14} aria-hidden />, title: 'List' }]} />
          <button className="btn" onClick={() => void load(true)} disabled={looking} aria-label="Look for new files"><RefreshCw size={14} className={looking ? 'spin' : ''} /> Refresh</button>
          </>} />

        {/* Filters over the one index (not tabs). What kind of thing is always here; where from and when wait behind More. */}
        <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Show">
          {TYPE_FILTERS.map(t => <button key={t.id} onClick={() => setTypeId(t.id)} aria-pressed={typeId === t.id} className={chip(typeId === t.id)} data-type={t.id}>{t.label}</button>)}
          {hasFavorites && <button onClick={() => setFavorite(f => !f)} aria-pressed={favorite} className={chip(favorite)}><Star size={12} /> Favorites</button>}
          <button onClick={() => setMoreOpen(o => !o)} aria-expanded={moreOpen} className={chip(!moreOpen && moreOn > 0)} data-more-filters>{moreOpen ? 'Less' : 'More'}{!moreOpen && moreOn > 0 ? ` (${moreOn} on)` : ''}</button>
        </div>
        {moreOpen && <>
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Made when">
            <span className="text-caption text-dim">When</span>
            {DATE_FILTERS.map(d => <button key={d.id} onClick={() => setDate(d.id)} aria-pressed={date === d.id} className={chip(date === d.id)} data-date={d.id}>{d.label}</button>)}
          </div>
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Made where">
            <span className="text-caption text-dim">Where</span>
            {OUTPUT_SCOPES.map(s => <button key={s.id} onClick={() => { setScope(s.id); setOrigin('') }} aria-pressed={!origin && scope === s.id} className={chip(!origin && scope === s.id)} data-scope={s.id}>{s.label}</button>)}
            {origins.map(o => <button key={o} onClick={() => { setOrigin(origin === o ? '' : o); setScope('all') }} aria-pressed={origin === o} className={chip(origin === o)}>{originLabel(o)}</button>)}
          </div>
        </>}
        </div>

        {error && <p className="text-body text-warn" role="alert">{error}</p>}
        {sent && <p className="text-body text-dim" role="status">{sent}</p>}

        <div className="flex flex-col lg:flex-row gap-4 items-start">
          <div className="result-list flex-1 min-w-0 w-full">
            {shown.length === 0 && !error ? (
              <div className="border border-dashed border-line-strong rounded-2xl p-10 text-center" data-library-empty>
                <p className="text-section font-semibold text-ink">{loaded && assets.length === 0 ? 'Nothing here yet.' : 'Nothing matches.'}</p>
                <p className="text-body text-dim mt-1">
                  {loaded && assets.length === 0
                    ? 'Everything you make shows up here.'
                    : 'Press the button to see everything again.'}
                </p>
                {loaded && (assets.length === 0
                  ? <button className="btn btn-accent mt-4" onClick={() => window.dispatchEvent(new CustomEvent(OPEN_PAGE_EVENT, { detail: 'create' }))}>Make something</button>
                  : <button className="btn mt-4" onClick={() => { setScope('all'); setTypeId('all'); setOrigin(''); setFavorite(false); setDate('any'); setQ('') }}>Show everything</button>)}
              </div>
            ) : (
              <>
              {layout === 'list' && (
                <div className="result-list-head" role="group" aria-label="Sort the list">
                  {SORT_COLUMNS.map(c => {
                    const on = sort.key === c.key
                    return (
                      <button key={c.key} type="button" className={c.key === 'name' ? 'result-sort' : 'result-sort result-col'} aria-pressed={on} onClick={() => setSort(s => nextSort(s, c.key))}
                        aria-label={`Sort by ${c.label}${on ? (sort.dir === 'asc' ? ', ascending' : ', descending') : ''}`}>
                        {c.label}{on && (sort.dir === 'asc' ? <ArrowUp size={12} aria-hidden /> : <ArrowDown size={12} aria-hidden />)}
                      </button>
                    )
                  })}
                </div>
              )}
              <VirtualGrid key={layout} items={shown} getKey={a => a.id} minColWidth={layout === 'grid' ? 200 : 100000} gap={layout === 'grid' ? 16 : 8} estimateRowHeight={layout === 'grid' ? 170 : 54} ariaLabel="Your files"
                renderItem={a => (
                  <ResultCard a={a} layout={layout} selected={open?.id === a.id} onOpen={() => setOpen(a)} onView={() => view(a)} sizeText={fmtSize(a.size)}
                    thumb={<Thumb a={a} className="w-full h-full" />} />
                )} />
              </>
            )}
          </div>
          {open && <Inspector a={open} all={assets} projects={projects} onSelect={setOpen} onClose={() => setOpen(null)} onView={() => view(open)} onTrashed={trashed} />}
        </div>
      </div>
      {viewing !== null && lightItems[viewing] && (
        <Lightbox items={lightItems} index={viewing} onIndex={i => { setViewing(i); setOpen(viewable[i] || null) }} onClose={() => setViewing(null)}
          onDownload={async (_it, i) => { const r = await assetsApi.saveCopy(viewable[i].id); return r?.ok ? 'Saved a copy to ' + (r as { path?: string }).path : r?.cancelled ? '' : r?.error || 'Could not save a copy.' }}
          onShow={async (_it, i) => { const r = await assetsApi.reveal(viewable[i].id); return r?.ok ? '' : r?.error || 'Could not open the folder.' }} />
      )}
    </div>
  )
}
