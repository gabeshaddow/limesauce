// Models > Get models: search Civitai and download a model straight into this PC's model library.
// The app ships no weights; this is how models arrive. A finished download is checksum-checked, gets its
// Civitai preview, and then shows in Models and in the Create picker (Figgsfield) like any other model.
// It is also the one place to get effects: Figgsfield > Effects > Get more effects opens it on the
// MiniMax H3 add-on filter (preset 'effects'), and a downloaded H3 add-on is saved as an effect card.
// Studio > Style > Get more styles opens it on styles for the model in use (preset 'styles'), and an empty Studio opens it on
// a few good first models (preset 'pictures'). "Use it in Studio" goes back with the new one picked.
import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft, Download, ExternalLink, KeyRound, Search, X } from 'lucide-react'
import { settingsApi } from '../lib/settings'
import { cc } from '../lib/api'
import { OPEN_PAGE_EVENT } from '../lib/kits'
import { requestHandoff } from '../lib/handoff'
import { useNoCard } from './SetupCheck'
import { ExplicitWarning } from './ExplicitWarning'
import { ModelAgeLine } from './ModelAgeLine'
import { ModelInbox } from './ModelInbox'
import { civitaiStylesUrl, GET_PICTURES_ROUTE, USE_MODEL } from '../lib/studioStyles'
import { EFFECT_BASE, EFFECTS_CHANGED_EVENT, effectPreset, isEffectVersion, looksAdult } from '../lib/civitaiEffects'

const focus = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent'
const control = `input ${focus}`

export interface CivImage { thumb: string; type: string; adult: boolean; width?: number; height?: number }
export interface CivVersion { id: number; name: string; baseModel: string; /** The day it came out, when Civitai's reply says so. */ publishedAt?: string; trainedWords: string[]; earlyAccess: boolean; file: { name: string; sizeMB: number; sha256: string; format: string } | null; installed: boolean; localFile?: string; runsHere: boolean; why: string; images: CivImage[] }
export interface CivModel { id: number; name: string; type: string; creator: string; url: string; downloads: number; likes: number; tags: string[]; nsfw: boolean; versions: CivVersion[]; license?: string[] }
export interface CivJob { id: string; versionId: number; state: 'queued' | 'downloading' | 'previews' | 'done' | 'error' | 'cancelled'; progress: number; received: number; total: number; speed?: number; name?: string; model?: string; version?: string; base?: string; error?: string; note?: string; previews?: number }
type CivBridge = {
  civitai?: (op: string, arg?: unknown) => Promise<{ ok: boolean; error?: string; items?: CivModel[]; nextCursor?: string | null; jobs?: CivJob[]; job?: CivJob; hasKey?: boolean; root?: string; freeMB?: number | null; reserveMB?: number }>
  onCivitaiChanged?: (cb: () => void) => () => void
  openExternal?: (url: string) => void
}
export const civBridge = (): CivBridge => (window as unknown as { cc?: CivBridge }).cc || {}
const bridge = civBridge

// Civitai base model names, most used first. "Runs here" is worked out per model from what is installed.
const BASES = ['', EFFECT_BASE, 'SD 1.5', 'SDXL 1.0', 'Pony', 'Illustrious', 'NoobAI', 'Krea 2', 'Krea 2 Turbo', 'Anima', 'Qwen 2.1', 'Wan Video 2.2 T2V-A14B', 'Wan Video 2.2 I2V-A14B', 'Wan Video 14B t2v', 'LTXV']
/** Back to the Studio with this file picked, its trigger words in the prompt and everything else as it was. */
const useInStudio = (file: string) => { requestHandoff({ to: USE_MODEL, text: file }); openPage('higgsfield') }
const openPage = (route: string) => window.dispatchEvent(new CustomEvent(OPEN_PAGE_EVENT, { detail: route }))
const ADULT_KEY = 'ls.effects.adult'
/** Picture models small enough for a PC without an NVIDIA card (local-models/slow-mode.cjs has the same rule). */
const RUNS_SLOWLY = /^(SD 1\.5|SDXL|Pony|Illustrious|NoobAI)/i
const fmtCount = (n: number) => n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? Math.round(n / 1e3) + 'k' : String(n)
const fmtMB = (mb: number) => mb >= 1024 ? (mb / 1024).toFixed(1) + ' GB' : mb + ' MB'

export function CivitaiBrowser({ onBack, preset, presetBase = '', onEffectAdded }: { onBack: () => void; preset?: 'effects' | 'styles' | 'pictures'; presetBase?: string; onEffectAdded?: () => void }) {
  const noCard = useNoCard()
  const effects = preset === 'effects', styles = preset === 'styles', pictures = preset === 'pictures'
  const [query, setQuery] = useState('')
  const [type, setType] = useState<'both' | 'Checkpoint' | 'LORA'>(effects ? 'LORA' : 'both')
  const [base, setBase] = useState(effects ? EFFECT_BASE : '')
  const [sort, setSort] = useState('Most Downloaded')
  // The effect list is not cut down to what runs here: it is the full MiniMax H3 add-on list, as it always was.
  const [runsOnly, setRunsOnly] = useState(!effects)
  // A hand-off that arrives while the browser is already open applies the same filter.
  useEffect(() => { if (effects) { setType('LORA'); setBase(EFFECT_BASE); setRunsOnly(false) } }, [effects])
  // Add-ons that change the look, not the ones for one person or one pose.
  const [looksOnly, setLooksOnly] = useState(true)
  useEffect(() => {
    if (!styles && !pictures) return
    setQuery(''); setType(styles ? 'LORA' : 'Checkpoint'); setBase(styles ? presetBase : ''); setRunsOnly(true); setLooksOnly(true)
  }, [styles, pictures, presetBase])
  const [starters, setStarters] = useState<{ items: (CivModel & { good?: string })[]; error: string } | null>(null)
  const loadStarters = useCallback(async () => { setStarters(null); const r = await bridge().civitai?.('starters'); setStarters({ items: r?.items || [], error: r?.ok ? '' : r?.error || 'Civitai did not answer.' }) }, [])
  useEffect(() => { if (pictures) void loadStarters() }, [pictures, loadStarters])
  const [added, setAdded] = useState<Record<number, string>>({})
  const wanted = useRef(new Map<number, CivModel>())
  const [items, setItems] = useState<CivModel[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [jobs, setJobs] = useState<CivJob[]>([])
  const [hasKey, setHasKey] = useState<boolean | null>(null)
  const [keyOpen, setKeyOpen] = useState(false)
  const [keyText, setKeyText] = useState('')
  const [keyMsg, setKeyMsg] = useState('')
  const [blurAdult, setBlurAdult] = useState(false)
  const [settingsRead, setSettingsRead] = useState(false)
  const seq = useRef(0)
  // Adult effects stay out of the list until this is ticked; the choice is kept.
  const [showAdult, setShowAdult] = useState(() => { try { return localStorage.getItem(ADULT_KEY) === '1' } catch { return false } })
  const toggleAdult = (on: boolean) => { setShowAdult(on); try { localStorage.setItem(ADULT_KEY, on ? '1' : '0') } catch { /* kept for this visit only */ } }
  const hideAdult = base === EFFECT_BASE && (!showAdult || blurAdult)

  const styleSearch = type === 'LORA' && base !== EFFECT_BASE && looksOnly
  const search = useCallback(async (more = false) => {
    const api = bridge().civitai
    if (!api) { setError('Restart LimeSauce to load the Civitai browser.'); return }
    const my = ++seq.current
    setLoading(true); setError('')
    const r = await api('search', { query: query.trim(), types: type === 'both' ? ['Checkpoint', 'LORA'] : type === 'LORA' && base !== EFFECT_BASE ? ['LORA', 'LoCon', 'DoRA'] : [type], base: base || undefined, fits: type === 'LORA', tag: styleSearch ? 'style' : undefined, sort, cursor: more ? cursor : undefined, limit: 24,
      // Effects: adult add-ons and pictures are left out of the list unless 'Show adult effects' is ticked.
      ...(base === EFFECT_BASE ? { sfw: hideAdult } : {}) })
    if (my !== seq.current) return
    setLoading(false)
    if (!r.ok) { setError(r.error || 'Civitai did not answer.'); return }
    setItems(prev => more ? [...prev, ...(r.items || [])] : (r.items || []))
    setCursor(r.nextCursor || null)
  }, [query, type, base, sort, cursor, hideAdult, styleSearch])

  const loadJobs = useCallback(async () => { const r = await bridge().civitai?.('list'); if (r?.ok) setJobs(r.jobs || []) }, [])
  // The first search waits for the preview setting, so an effect search never lists adult add-ons by mistake.
  useEffect(() => { if (settingsRead) void search(false) }, [type, base, sort, settingsRead, hideAdult, styleSearch]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    void bridge().civitai?.('keyStatus').then(r => setHasKey(!!r?.hasKey))
    void settingsApi.read().then(s => setBlurAdult(!!s.preview && s.preview.maxLevel !== 'adult')).catch(() => setBlurAdult(true)).finally(() => setSettingsRead(true))
    void loadJobs()
    const off = bridge().onCivitaiChanged?.(() => void loadJobs())
    return () => { off?.() }
  }, [loadJobs])
  // Poll while something is downloading so the progress bar moves.
  const active = jobs.some(j => ['queued', 'downloading', 'previews'].includes(j.state))
  useEffect(() => { if (!active) return; const t = setInterval(() => void loadJobs(), 800); return () => clearInterval(t) }, [active, loadJobs])

  // An effect (a MiniMax H3 add-on) becomes an effect card in Figgsfield > Effects, under My presets.
  const saveEffect = useCallback(async (m: CivModel, versionId: number, fileName: string) => {
    const v = m.versions.find(x => x.id === versionId)
    const r = await cc().studioPresetSave?.(effectPreset({ modelName: m.name, versionId, fileName, trainedWords: v?.trainedWords || [], creator: m.creator }) as never)
    setAdded(a => ({ ...a, [versionId]: r?.ok ? 'Added to your effects.' : (r?.error || 'Downloaded, but the effect card could not be saved.') }))
    if (r?.ok) { onEffectAdded?.(); window.dispatchEvent(new CustomEvent(EFFECTS_CHANGED_EVENT)) }
  }, [onEffectAdded])
  // When an effect download this screen started finishes, save its card without another click.
  useEffect(() => {
    for (const j of jobs) {
      const m = wanted.current.get(j.versionId)
      if (!m || j.state !== 'done' || !j.name) continue
      wanted.current.delete(j.versionId)
      void saveEffect(m, j.versionId, j.name)
    }
  }, [jobs, saveEffect])
  const download = async (m: CivModel, v: CivVersion) => {
    if (isEffectVersion(m.type, v.baseModel)) wanted.current.set(v.id, m)
    const r = await bridge().civitai?.('download', { versionId: v.id })
    if (r && !r.ok) { wanted.current.delete(v.id); setError(r.error || 'Download did not start.') }
    void loadJobs()
  }
  const cancel = async (id: string) => { await bridge().civitai?.('cancel', { id }); void loadJobs() }
  const saveKey = async (clear = false) => {
    const r = await bridge().civitai?.('setKey', { key: clear ? '' : keyText })
    setKeyText('')
    if (!r?.ok) { setKeyMsg(r?.error || 'Not saved.'); return }
    setHasKey(!!r.hasKey); setKeyMsg(r.hasKey ? 'Saved, encrypted on this PC.' : 'Key removed.'); if (r.hasKey) setKeyOpen(false)
  }
  const jobFor = (v: CivVersion) => jobs.find(j => j.versionId === v.id)
  const listed = hideAdult ? items.filter(m => !looksAdult(m)).map(m => ({ ...m, versions: m.versions.map(v => ({ ...v, images: v.images.filter(i => !i.adult) })) })) : items
  const modelsFor = (b: string) => { setType('Checkpoint'); setBase(b); setQuery(''); window.scrollTo?.(0, 0) }
  const bases = BASES.includes(base) ? BASES : [...BASES, base]
  const shown = runsOnly ? listed.filter(m => m.versions.some(v => v.runsHere)) : listed

  return <div className="page"><div className="page-inner" data-width="wide" data-civitai-browser>
    <header className="page-head mb-4">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap gap-2 mb-2">
          {effects && <button className={`btn btn-sm ${focus}`} onClick={() => window.dispatchEvent(new CustomEvent(OPEN_PAGE_EVENT, { detail: 'higgsfield?tab=effects' }))} data-back-to-effects><ArrowLeft size={14} /> Back to effects</button>}
          {(styles || pictures) && <button className={`btn btn-sm ${focus}`} onClick={() => openPage('higgsfield')} data-back-to-studio><ArrowLeft size={14} /> Back to Studio</button>}
          <button className={`btn btn-sm ${focus}`} onClick={onBack}>{!preset && <ArrowLeft size={14} />} Your models</button>
        </div>
        <h1 className="page-title">{effects ? 'Get more effects' : styles && type === 'Checkpoint' ? 'Get a picture model' : styles ? 'Get more styles' : pictures ? 'Get your first model' : 'Get models from Civitai'}</h1>
        <p className="page-sub">{effects
          ? 'Free video effects from Civitai. Pick one and download it.'
          : styles && type === 'Checkpoint' ? <>A style needs one of these. Download one.</>
          : styles ? <>A style changes how your pictures look. {presetBase ? <>These work with your <strong className="text-ink">{presetBase}</strong> model.</> : 'Pick one that works with your model.'} <a className={`underline ${focus}`} href={civitaiStylesUrl(presetBase)} target="_blank" rel="noreferrer" data-open-civitai>Open Civitai</a></>
          : pictures ? 'A model makes your pictures. Not sure? Take the first.'
          : "Pick a model. It downloads to this PC."}</p>
        {noCard && <p className="mt-2 max-w-[70ch] text-caption text-warn" role="note" data-no-card>{noCard}</p>}
      </div>
      <button className={`btn shrink-0 ${focus}`} onClick={() => setKeyOpen(o => !o)} aria-expanded={keyOpen} data-civitai-key-state={hasKey ? 'set' : 'none'}><KeyRound size={14} /> {hasKey ? 'Civitai key saved' : 'Add Civitai key'}</button>
    </header>
    <ModelInbox className="mb-4" />
    <ExplicitWarning blurred className="mb-4" />

    {keyOpen && <div className="mb-4 p-4 rounded-2xl border border-line bg-surface text-body space-y-3">
      <p className="text-dim">Some models need you signed in to Civitai. Make a free API key at civitai.com (Account settings, API keys) and paste it here. It is encrypted on this PC and only sent to Civitai.</p>
      <div className="flex flex-wrap gap-2">
        <input type="password" autoComplete="off" aria-label="Civitai API key" placeholder="Paste your Civitai API key" value={keyText} onChange={e => setKeyText(e.target.value)} className={`${control} flex-1 min-w-60`} />
        <button className={`btn ${focus}`} disabled={!keyText.trim()} onClick={() => void saveKey()}>Save key</button>
        {hasKey && <button className={`btn ${focus}`} onClick={() => void saveKey(true)}>Remove key</button>}
      </div>
      {keyMsg && <p role="status" className="text-dim">{keyMsg}</p>}
    </div>}

    {jobs.length > 0 && <section aria-label="Downloads" className="mb-4 space-y-2">
      {jobs.slice(0, 6).map(j => <div key={j.id} className="p-3 rounded-xl border border-line bg-surface text-caption" data-civitai-job={j.state}>
        <div className="flex items-center gap-2">
          <span className="font-medium truncate flex-1">{j.model || j.name || 'Model'}{j.version ? ` · ${j.version}` : ''}</span>
          <span className="text-dim shrink-0">{j.state === 'downloading' ? `${Math.round(j.progress * 100)}%${j.total ? ` of ${fmtMB(Math.round(j.total / 1048576))}` : ''}${j.speed ? ` · ${fmtMB(Math.round(j.speed / 1048576))}/s` : ''}` : j.state === 'previews' ? 'Getting its preview' : j.state === 'queued' ? 'Starting' : j.state === 'done' ? (j.note || `In your library${j.previews ? ` with ${j.previews} preview${j.previews === 1 ? '' : 's'}` : ''}`) : j.state === 'cancelled' ? 'Cancelled' : 'Failed'}</span>
          {j.state === 'done' && j.name && j.base !== EFFECT_BASE && <button className={`btn btn-sm ${focus}`} onClick={() => useInStudio(j.name!)} data-use-job={j.versionId}>Use it in Studio</button>}
          {['queued', 'downloading'].includes(j.state) && <button className={`btn btn-sm btn-icon ${focus}`} onClick={() => void cancel(j.id)} title="Cancel download" aria-label="Cancel download"><X size={14} /></button>}
        </div>
        {['queued', 'downloading', 'previews'].includes(j.state) && <div className="mt-2 h-1.5 rounded-full bg-elevated overflow-hidden"><div className="h-full bg-accent transition-[width]" style={{ width: `${Math.max(2, j.progress * 100)}%` }} /></div>}
        {j.state === 'error' && <p className="mt-1 text-bad">{j.error}</p>}
      </div>)}
    </section>}

    {pictures && <section className="mb-6" aria-label="Good first models" data-starters>
      {!starters && <p role="status" className="p-6 text-dim text-body">Asking Civitai…</p>}
      {starters?.error && <div role="alert" className="p-3 rounded-xl border border-bad/30 text-bad text-body flex items-center gap-3">{starters.error}<button className={`btn btn-sm ${focus}`} onClick={() => void loadStarters()}>Try again</button></div>}
      {!!starters?.items.length && <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,190px),1fr))] gap-4">
        {starters.items.map((m, i) => <CivCard noCard={!!noCard} key={m.id} m={m} good={m.good} first={i === 0} blurAdult={blurAdult} jobFor={jobFor} onDownload={v => void download(m, v)} added={added} onAddEffect={(v, file) => void saveEffect(m, v.id, file)} />)}
      </div>}
      <h2 className="mt-6 text-section font-semibold">More picture models</h2>
    </section>}

    <form className="flex flex-wrap gap-2 mb-4" onSubmit={e => { e.preventDefault(); void search(false) }} aria-label="Civitai search">
      <label className="relative flex-1 min-w-56"><Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-dim" aria-hidden="true" /><input type="search" aria-label="Search Civitai" placeholder={base === EFFECT_BASE ? 'Search effects: dance, zoom, anime, cinematic' : type === 'LORA' ? 'Search styles: ink, clay, film, pixel' : 'Search Civitai: realistic, anime, a style…'} value={query} onChange={e => setQuery(e.target.value)} className={`${control} w-full !pl-8`} /></label>
      <select aria-label="Model type" value={type} onChange={e => setType(e.target.value as typeof type)} className={control}><option value="both">Models and styles</option><option value="Checkpoint">Models</option><option value="LORA">Styles and add-ons</option></select>
      <select aria-label="Base model" value={base} onChange={e => setBase(e.target.value)} className={control}>{bases.map(b => <option key={b} value={b}>{b || 'Any base model'}</option>)}</select>
      <select aria-label="Sort" value={sort} onChange={e => setSort(e.target.value)} className={control}><option>Most Downloaded</option><option>Highest Rated</option><option>Newest</option></select>
      <label className="flex min-h-8 items-center gap-2 text-body text-dim px-1"><input type="checkbox" checked={runsOnly} onChange={e => setRunsOnly(e.target.checked)} /> Only ones that run here</label>
      {type === 'LORA' && base !== EFFECT_BASE && <label className="flex min-h-8 items-center gap-2 text-body text-dim px-1"><input type="checkbox" checked={looksOnly} onChange={e => setLooksOnly(e.target.checked)} data-looks-only /> Only styles</label>}
      {base === EFFECT_BASE && !blurAdult && <label className="flex min-h-8 items-center gap-2 text-body text-dim px-1"><input type="checkbox" checked={showAdult} onChange={e => toggleAdult(e.target.checked)} data-show-adult /> Show adult effects</label>}
      <button type="submit" className={`btn btn-accent ${focus}`} disabled={loading}>Search</button>
    </form>

    {error && <div role="alert" className="mb-4 p-3 rounded-xl border border-bad/30 text-bad text-body">{error}</div>}
    {!loading && !error && shown.length === 0 && items.length > 0 && runsOnly && type === 'LORA' && base !== EFFECT_BASE ? <div className="p-6 text-dim text-body flex flex-wrap items-center gap-3" data-needs-model>Styles go on top of a picture model, and you do not have one for these yet.<button className={`btn btn-sm ${focus}`} onClick={() => { if (base) modelsFor(base); else window.location.hash = '#/' + GET_PICTURES_ROUTE }}>Get a picture model</button></div>
      : !loading && !error && shown.length === 0 && <p className="p-6 text-dim text-body">{items.length && runsOnly ? 'None of these run here yet. Untick "Only ones that run here" to see them all.' : 'No models found. Try other words.'}</p>}

    <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,260px),1fr))] gap-4" aria-label="Civitai models">
      {shown.map(m => <CivCard noCard={!!noCard} key={m.id} m={m} onModelsFor={modelsFor} blurAdult={blurAdult} jobFor={jobFor} onDownload={v => void download(m, v)} added={added} onAddEffect={(v, file) => void saveEffect(m, v.id, file)} />)}
    </div>
    <div className="mt-6 flex justify-center">
      {loading ? <p role="status" className="text-dim text-caption">Asking Civitai…</p> : cursor && <button className={`btn ${focus}`} onClick={() => void search(true)}>Load more</button>}
    </div>
  </div></div>
}

function CivCard({ stay = false, noCard, m, good, first, onModelsFor, blurAdult, jobFor, onDownload, added, onAddEffect }: { /** Shown in the setup window: a finished model says so and does not leave for Studio. */ stay?: boolean; noCard: boolean; m: CivModel; good?: string; first?: boolean; onModelsFor?: (base: string) => void; blurAdult: boolean; jobFor: (v: CivVersion) => CivJob | undefined; onDownload: (v: CivVersion) => void; added: Record<number, string>; onAddEffect: (v: CivVersion, fileName: string) => void }) {
  const [vi, setVi] = useState(() => Math.max(0, m.versions.findIndex(v => v.runsHere)))
  const [reveal, setReveal] = useState(false)
  const [plan, setPlan] = useState(false)
  const v = m.versions[vi] || m.versions[0]
  if (!v) return null
  // An effect is a moving thing: prefer the still of its video example when Civitai has one.
  const effect = isEffectVersion(m.type, v.baseModel)
  const img = (effect && v.images.find(i => i.type === 'video')) || v.images[0]
  const job = jobFor(v)
  const file = job?.name || v.localFile || v.file?.name || ''
  const busy = job && ['queued', 'downloading', 'previews'].includes(job.state)
  const hide = !!img?.adult && blurAdult && !reveal
  return <article className="rounded-2xl border border-line bg-surface overflow-hidden flex flex-col" data-civitai-model={m.id}>
    <button type="button" className={`relative ${good ? 'aspect-[4/3]' : 'aspect-[3/4]'} bg-elevated overflow-hidden ${focus}`} onClick={() => hide && setReveal(true)} aria-label={hide ? 'Show this adult preview' : `${m.name} preview`}>
      {/* thumb is always a still picture (civitai-store thumbUrl turns a video into one frame), so it is drawn as an image. */}
      {/* The whole picture is shown, so no face is cut off; a blurred copy of it fills the room that is left. */}
      {img && <img src={img.thumb} alt="" aria-hidden="true" loading="lazy" className="absolute inset-0 h-full w-full object-cover blur-xl scale-125 opacity-60" />}
      {img ? <img src={img.thumb} alt="" loading="lazy" className={`relative h-full w-full object-contain ${hide ? 'blur-xl scale-110' : ''}`} /> : <span className="absolute inset-0 grid place-items-center text-dim text-caption">No preview on Civitai</span>}
      {hide && <span className="absolute inset-0 grid place-items-center text-caption text-white/90">Adult preview. Click to show.</span>}
      <span className="absolute top-2 left-2 px-2 py-0.5 rounded bg-black/60 text-white text-micro">{first ? 'Best first pick' : m.type === 'Checkpoint' ? 'Model' : effect ? 'Effect' : m.tags.some(t => /^styles?$/i.test(t)) ? 'Style' : 'Add-on'}</span>
    </button>
    <div className="p-4 flex flex-col gap-2 flex-1 text-caption">
      <h3 className="font-semibold text-section line-clamp-2" title={m.name}>{m.name}</h3>
      {good && <p>{good}</p>}
      <p className="text-dim">{v.baseModel || 'Unknown base'} · {fmtCount(m.downloads)} downloads{m.creator ? ` · ${m.creator}` : ''}</p>
      {v.publishedAt && <ModelAgeLine model={{ name: v.file?.name || m.name, base: v.baseModel || 'unknown', kind: m.type === 'Checkpoint' ? 'Checkpoint' : 'LoRA', publishedAt: v.publishedAt }} />}
      {m.versions.length > 1 && <select aria-label="Version" value={vi} onChange={e => setVi(Number(e.target.value))} className={control}>{m.versions.map((x, i) => <option key={x.id} value={i}>{x.name} · {x.baseModel}</option>)}</select>}
      {v.trainedWords.length > 0 && <p className="text-faint truncate" title={v.trainedWords.join(', ')}>Trigger: {v.trainedWords.slice(0, 3).join(', ')}</p>}
      <p className={v.runsHere && !noCard ? 'text-ok' : 'text-warn'}>{v.runsHere ? (noCard ? (RUNS_SLOWLY.test(v.baseModel || '') ? 'Runs here, may be slow' : 'Made for an NVIDIA card') : 'Runs here') : v.why}{!v.runsHere && m.type !== 'Checkpoint' && !effect && onModelsFor && v.baseModel && <> <button className={`min-h-6 underline ${focus}`} onClick={() => onModelsFor(v.baseModel)}>Get one</button></>}</p>
      <div className="mt-auto pt-1 flex items-center gap-2">
        {v.installed || job?.state === 'done'
          ? (effect && !added[v.id]
            ? <button className={`btn btn-sm ${focus}`} onClick={() => onAddEffect(v, file)} data-add-effect={v.id}>Add to effects</button>
            : v.runsHere && !effect && file && !stay ? <button className={`btn btn-sm ${focus}`} onClick={() => useInStudio(file)} data-use-in-studio={v.id}>Use it in Studio</button>
            : <span className="btn btn-sm" aria-disabled="true">In your library</span>)
          : <button className={`btn btn-sm ${focus}`} disabled={!v.file || !!busy} onClick={() => setPlan(p => !p)} aria-expanded={plan} data-civitai-download={v.id}>{!good && <Download size={14} />} {busy ? `${Math.round((job?.progress || 0) * 100)}%` : v.file ? `Download · ${fmtMB(v.file.sizeMB)}` : 'No file'}</button>}
        <a className={`btn btn-sm btn-icon ml-auto shrink-0 ${focus}`} title="Open on Civitai" href={`${m.url}?modelVersionId=${v.id}`} target="_blank" rel="noreferrer" aria-label="Open on Civitai"><ExternalLink size={14} /></a>
      </div>
      {plan && !busy && !v.installed && job?.state !== 'done' && v.file && <InstallPlan m={m} v={v} onGo={() => { setPlan(false); onDownload(v) }} onClose={() => setPlan(false)} />}
      {added[v.id] && <p className="text-ok" role="status">{added[v.id]}</p>}
      {v.earlyAccess && <p className="text-faint">Early access on Civitai: it may need a key and a purchase there.</p>}
      {job?.state === 'error' && <p className="text-bad">{job.error}</p>}
    </div>
  </article>
}

/** The few good first models with their downloads, for the setup window. It stays there: nothing here opens another page. */
export function StarterModels() {
  const noCard = useNoCard()
  const [list, setList] = useState<{ items: (CivModel & { good?: string })[]; error: string } | null>(null)
  const [jobs, setJobs] = useState<CivJob[]>([])
  const [blur, setBlur] = useState(true)
  const [error, setError] = useState('')
  const load = useCallback(async () => { setList(null); const r = await bridge().civitai?.('starters').catch(() => null); setList({ items: r?.items || [], error: r?.ok ? '' : r?.error || 'Civitai did not answer.' }) }, [])
  const loadJobs = useCallback(async () => { const r = await bridge().civitai?.('list').catch(() => null); if (r?.ok) setJobs(r.jobs || []) }, [])
  useEffect(() => {
    void load(); void loadJobs()
    void settingsApi.read().then(s => setBlur(!!s.preview && s.preview.maxLevel !== 'adult')).catch(() => {})
    const off = bridge().onCivitaiChanged?.(() => void loadJobs())
    return () => { off?.() }
  }, [load, loadJobs])
  const active = jobs.some(j => ['queued', 'downloading', 'previews'].includes(j.state))
  useEffect(() => { if (!active) return; const t = setInterval(() => void loadJobs(), 800); return () => clearInterval(t) }, [active, loadJobs])
  const download = async (v: CivVersion) => { setError(''); const r = await bridge().civitai?.('download', { versionId: v.id }); if (r && !r.ok) setError(r.error || 'Download did not start.'); void loadJobs() }
  if (!list) return <p role="status" className="text-caption text-dim">Asking Civitai for good first models.</p>
  return <div className="space-y-3" data-setup-starters>
    {(list.error || error) && <div role="alert" className="flex flex-wrap items-center gap-3 text-caption text-bad">{list.error || error}{list.error && <button className={`btn btn-sm ${focus}`} onClick={() => void load()}>Try again</button>}</div>}
    <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,190px),1fr))] gap-4">
      {list.items.map((m, i) => <CivCard stay noCard={!!noCard} key={m.id} m={m} good={m.good} first={i === 0} blurAdult={blur} jobFor={v => jobs.find(j => j.versionId === v.id)} onDownload={v => void download(v)} added={{}} onAddEffect={() => {}} />)}
    </div>
    {jobs.filter(j => ['queued', 'downloading'].includes(j.state)).map(j => <p key={j.id} className="flex items-center gap-2 text-caption text-dim" role="status"><span className="flex-1 truncate">{j.model || j.name || 'Model'}: {Math.round(j.progress * 100)}%. You can go on, it carries on.</span><button className={`btn btn-sm ${focus}`} onClick={() => void bridge().civitai?.('cancel', { id: j.id }).then(loadJobs)}>Stop</button></p>)}
  </div>
}

/** The Civitai key: optional, for models whose maker asks for a sign-in. */
export function CivitaiKey() {
  const [has, setHas] = useState(false)
  const [text, setText] = useState('')
  const [msg, setMsg] = useState('')
  useEffect(() => { void bridge().civitai?.('keyStatus').then(r => setHas(!!r?.hasKey)).catch(() => {}) }, [])
  const save = async () => { const key = text; setText(''); const r = await bridge().civitai?.('setKey', { key }); if (r?.ok) setHas(!!r.hasKey); setMsg(r?.ok ? 'Saved, encrypted on this PC.' : r?.error || 'Not saved.') }
  return <div className="space-y-2 text-caption" data-setup-civitai-key>
    <p className="text-dim">{has ? 'Your Civitai key is saved.' : 'Some models ask you to be signed in. Make a free key at civitai.com (Account settings, API keys) and paste it here.'}</p>
    <form className="flex flex-wrap gap-2" onSubmit={e => { e.preventDefault(); void save() }}>
      <input type="password" autoComplete="off" aria-label="Civitai API key" placeholder={has ? 'Paste a new key' : 'Paste your Civitai API key'} value={text} onChange={e => setText(e.target.value)} className={`${control} flex-1 min-w-60`} />
      <button className={`btn ${focus}`} disabled={!text.trim()}>Save key</button>
    </form>
    {msg && <p role="status" className="text-dim">{msg}</p>}
  </div>
}

/** What a download will do before it starts: its size, where it goes, the room left, and the creator's license. */
export function InstallPlan({ m, v, onGo, onClose }: { m: CivModel; v: CivVersion; onGo: () => void; onClose: () => void }) {
  const [space, setSpace] = useState<{ root?: string; freeMB?: number | null; reserveMB?: number } | null>(null)
  useEffect(() => { void bridge().civitai?.('space').then(r => setSpace(r && r.ok ? r : {})).catch(() => setSpace({})) }, [])
  const size = v.file?.sizeMB || 0
  const free = space?.freeMB ?? null
  const fits = free === null || size + (space?.reserveMB || 1024) <= free
  return <div className="mt-1 rounded-xl border border-line bg-elevated p-3 space-y-2 text-caption" data-install-plan={v.id} role="group" aria-label="Before you download">
    <p className="font-semibold text-body">Before you download</p>
    <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-1">
      <dt className="text-dim">Size</dt><dd>{fmtMB(size)}</dd>
      <dt className="text-dim">Goes to</dt><dd className="truncate" title={space?.root || ''}>{space ? (space.root || 'Your model library') : 'Checking'}</dd>
      <dt className="text-dim">Free space</dt><dd className={fits ? '' : 'text-bad'}>{!space ? 'Checking' : free === null ? 'Unknown' : `${fmtMB(free)} now, ${fmtMB(Math.max(0, free - size))} after`}</dd>
    </dl>
    {!fits && <p className="text-bad">Not enough room. Free some space, or pick another model library folder in Settings.</p>}
    <div>
      <p className="text-dim">License from the creator</p>
      <ul className="list-disc ml-4">{(m.license?.length ? m.license : ['Civitai does not list license terms for this model.']).map(l => <li key={l}>{l}</li>)}</ul>
      <a className={`underline text-dim ${focus}`} href={`${m.url}?modelVersionId=${v.id}`} target="_blank" rel="noreferrer">Full terms on Civitai</a>
    </div>
    <div className="flex flex-wrap items-center gap-2 pt-1">
      <button className={`btn btn-sm ${focus}`} disabled={!space || !fits} onClick={onGo} data-civitai-confirm={v.id}><Download size={14} /> Download {fmtMB(size)}</button>
      <button className={`btn btn-sm ${focus}`} onClick={onClose}>Not now</button>
    </div>
  </div>
}
