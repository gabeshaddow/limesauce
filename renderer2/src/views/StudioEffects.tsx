// Effects tab (Phase 5B): Figgsfield-style ready-made templates. Each card is
// a saved recipe over an engine Creative Studio already runs; "Use" opens a
// minimal form and submits through the same window.cc.studioGenerate path the
// Create tab uses. Presets that cannot run say what they need instead.
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Wand2, Play, X, Loader2, AlertTriangle, CheckCircle2, Trash2, RefreshCw, Upload, Download } from 'lucide-react'
import { cc, StudioPreset, StudioPresetInput, StudioRecord } from '../lib/api'
import { SendTo } from '../components/SendTo'
import { PageHeader } from '../components/ui'
import { INPUT_LABELS, blockedLabel, canUse, chosenFile, draftFromCreate, formInputs, groupPresets, lookInstruction, missingInputs, studioPictures, type StudioPicture } from '../lib/studioPresets'
import { useDials, usePick, wordsOf } from '../figgsfield/core/choices'
import { cancelMessage, newStudioJobId } from '../lib/studioCancel'
import { OPEN_PAGE_EVENT } from '../lib/kits'
import { useVisibleEffect } from '../lib/visibility'
import { EFFECTS_CHANGED_EVENT, GET_EFFECTS_ROUTE } from '../lib/civitaiEffects'

function useReducedMotion(): boolean {
  const [r, setR] = useState(() => typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  useEffect(() => {
    if (!window.matchMedia) return
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)')
    const on = () => setR(mq.matches)
    mq.addEventListener?.('change', on)
    return () => mq.removeEventListener?.('change', on)
  }, [])
  return r
}

/** Every example fits whole inside one tall frame; the space left over is a soft blur of the same picture. */
const FRAME = 'aspect-[4/5] w-full'
const sourceLine = (p: StudioPreset) => p.exampleSource === 'studio-run' ? 'Your run with this model' : p.exampleSource === 'model-preview' ? `Model preview: ${p.exampleLabel}` : p.exampleSource === 'maker-example' ? `Maker sample: ${p.exampleLabel}` : p.exampleSource === 'look' ? p.exampleLabel || '' : ''

function Example({ preset, active }: { preset: StudioPreset; active: boolean }) {
  const reduced = useReducedMotion()
  const ref = useRef<HTMLVideoElement>(null)
  const backRef = useRef<HTMLCanvasElement>(null)
  const [failed, setFailed] = useState(false)
  const paintBack = (v: HTMLVideoElement) => { try { backRef.current?.getContext('2d')?.drawImage(v, 0, 0, 16, 20) } catch { /* the frame stays plain */ } }
  useEffect(() => {
    const v = ref.current
    if (!v) return
    if (active && !reduced) void v.play().catch(() => {})
    else { v.pause(); try { v.currentTime = 0 } catch { /* not ready */ } }
  }, [active, reduced])
  if (!preset.exampleUrl || failed || (preset.exampleKind !== 'video' && preset.exampleKind !== 'image')) {
    return (
      <div className={FRAME + " template-first-run flex flex-col items-center justify-center gap-2 text-center px-4"} data-preview-state="first-run">
        <Wand2 size={32} strokeWidth={1.4} className="text-accent" aria-hidden="true" />
        <span className="text-caption text-dim">Your first one shows here</span>
      </div>
    )
  }
  return (
    <div className={FRAME + ' relative bg-black/40 overflow-hidden'} data-effect-preview>
      {preset.exampleKind === 'video'
        ? <canvas ref={backRef} width={16} height={20} className="absolute inset-0 h-full w-full scale-110 blur-xl opacity-60" aria-hidden />
        : <img src={preset.exampleUrl} alt="" loading="lazy" className="absolute inset-0 h-full w-full scale-110 object-cover blur-xl opacity-60" aria-hidden />}
      {preset.exampleKind === 'video'
        ? <video ref={ref} src={preset.exampleUrl} muted loop playsInline preload="metadata" className="relative w-full h-full object-contain"
            onLoadedData={e => paintBack(e.currentTarget)} onSeeked={e => paintBack(e.currentTarget)} onError={() => setFailed(true)} aria-hidden />
        : <img src={preset.exampleUrl} alt="" loading="lazy" className="relative w-full h-full object-contain" onError={() => setFailed(true)} />}
      {preset.beforeUrl && (
        <figure className="absolute left-2 top-2 w-1/4 overflow-hidden rounded-lg border border-line-strong bg-elevated">
          <img src={preset.beforeUrl} alt="" loading="lazy" className="block w-full" />
          <figcaption className="py-0.5 text-center text-caption text-dim">Before</figcaption>
        </figure>
      )}
    </div>
  )
}

function PresetCard({ preset, onUse, onDelete }: { preset: StudioPreset; onUse: (p: StudioPreset) => void; onDelete?: (p: StudioPreset) => void }) {
  const [hover, setHover] = useState(false)
  const live = canUse(preset)
  const blocked = blockedLabel(preset)
  const inputs = [...preset.inputs.map(i => ({ i, req: true })), ...(preset.optional || []).filter(i => !preset.inputs.includes(i)).map(i => ({ i, req: false }))]
  return (
    <div
      data-spotlight={live ? "" : undefined}
      className={`rounded-2xl border border-line bg-surface/60 overflow-hidden flex flex-col transition-colors ${live ? 'hover:border-line-strong' : 'opacity-90'}`}
      onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}
      onFocus={() => setHover(true)} onBlur={() => setHover(false)}
      data-preset-id={preset.id}
    >
      <Example preset={preset} active={hover} />
      <div className="p-4 flex flex-col gap-2 flex-1">
        <div className="flex items-center gap-2 min-h-7">
          <span className="min-w-0 text-body font-semibold text-ink truncate" title={preset.name}>{preset.name}</span>
          {preset.user && onDelete && (
            <button className="ml-auto shrink-0 btn btn-ghost btn-sm btn-icon" title="Delete this preset" aria-label={`Delete ${preset.name}`} onClick={() => onDelete(preset)}><Trash2 size={14} /></button>
          )}
        </div>
        <p className="text-caption text-dim">{preset.description}</p>
        {sourceLine(preset) && <p className={`${preset.look ? '' : 'truncate '}text-caption text-faint`} title={sourceLine(preset)}>{sourceLine(preset)}</p>}
        <div className="flex flex-wrap gap-1">
          {inputs.map(({ i, req }) => (
            <span key={i} className={`text-caption px-2 py-0.5 rounded border ${req ? 'border-line-strong text-dim' : 'border-dashed border-line text-faint'}`}>{(preset.look && preset.inputLabels?.[i]) || INPUT_LABELS[i]}{req ? '' : ' (optional)'}</span>
          ))}
          {preset.titleText && <span className="text-caption px-2 py-0.5 rounded border border-dashed border-line text-faint">Title (optional)</span>}
        </div>
        <div className="mt-auto pt-2">
          {live ? (
            <button className="btn w-full justify-center" onClick={() => onUse(preset)} aria-label={`Use ${preset.name}`}>
              <Play size={14} /> Use
            </button>
          ) : (
            <div className="text-caption text-warn flex items-start gap-2" role="note"><AlertTriangle size={14} className="shrink-0 mt-px" /> <span className="min-w-0 line-clamp-2 [overflow-wrap:anywhere]" title={blocked || undefined}>{blocked}</span></div>
          )}
        </div>
      </div>
    </div>
  )
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result || ''))
    r.onerror = () => reject(r.error || new Error('Could not read the file.'))
    r.readAsDataURL(file)
  })
}

/** Width and height of a picture, or null when it cannot be opened as one. */
function pictureSize(src: string): Promise<{ width: number; height: number } | null> {
  return new Promise(resolve => {
    const img = new Image()
    img.onload = () => resolve(img.naturalWidth && img.naturalHeight ? { width: img.naturalWidth, height: img.naturalHeight } : null)
    img.onerror = () => resolve(null)
    img.src = src
  })
}

/** A photo look can start from a picture made in Studio, so the result knows what it was made from. */
function PickFromStudio({ picked, onPick }: { picked: StudioPicture | null; onPick: (p: StudioPicture) => void }) {
  const [list, setList] = useState<StudioPicture[] | null>(null)
  const [open, setOpen] = useState(false)
  const history = cc().studioHistory
  if (!history) return null
  const toggle = () => {
    setOpen(o => !o)
    if (!list) history().then(h => setList(studioPictures(h)), () => setList([]))
  }
  return (
    <div className="flex flex-col gap-2">
      <button type="button" className="btn btn-sm self-start" aria-expanded={open} onClick={toggle}>Or use a picture from Studio</button>
      {open && !list && <span className="text-caption text-faint">Loading your pictures…</span>}
      {open && list && !list.length && <span className="text-caption text-faint">No Studio pictures yet.</span>}
      {open && !!list?.length && (
        <div className="grid grid-cols-4 sm:grid-cols-6 gap-2 max-h-48 overflow-y-auto p-0.5">
          {list.map(p => (
            <button key={p.of} type="button" title={p.name} aria-label={`Use ${p.name}`} aria-pressed={picked?.of === p.of} onClick={() => onPick(p)}
              className={`aspect-square overflow-hidden rounded-lg border ${picked?.of === p.of ? 'border-accent' : 'border-line hover:border-line-strong'}`}>
              <img src={p.url} alt="" loading="lazy" className="h-full w-full object-cover" />
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function UseForm({ preset, onClose }: { preset: StudioPreset; onClose: () => void }) {
  const [prompt, setPrompt] = useState(preset.defaultPrompt || '')
  const [files, setFiles] = useState<Partial<Record<StudioPresetInput, File>>>({})
  // Photo looks only: a Studio picture in place of a file, and the title on the movie poster.
  const [fromStudio, setFromStudio] = useState<StudioPicture | null>(null)
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<StudioRecord | null>(null)
  // Id of the run in flight, so Cancel stops exactly that ComfyUI prompt.
  const jobRef = useRef<string | null>(null)
  // 'reading' while the chosen files are read, before the engine knows this run, then 'sent'. 'stopped' is a Cancel pressed while reading.
  const stageRef = useRef('')
  const [cancelling, setCancelling] = useState(false)
  const cancel = async () => {
    const id = jobRef.current
    if (!id || cancelling) return
    setCancelling(true)
    if (stageRef.current === 'reading') { stageRef.current = 'stopped'; return }
    const r = await cc().studioCancel?.(id)
    if (!r?.ok) { setCancelling(false); setError(cancelMessage(r)) }
  }
  const fields = formInputs(preset)
  const missing = missingInputs(preset, { prompt, image: !!files.image || !!fromStudio, video: !!files.video, audio: !!files.audio })

  const submit = async () => {
    if (missing.length || !preset.modelId) return
    setBusy(true); setError(null); setResult(null); setCancelling(false)
    const jobId = newStudioJobId('effect')
    jobRef.current = jobId
    stageRef.current = 'reading'
    try {
      const image = fromStudio ? { url: fromStudio.url } : files.image ? await chosenFile(files.image, readAsDataUrl) : null
      const video = files.video ? await chosenFile(files.video, readAsDataUrl) : null
      let size: { width: number; height: number } | null = null
      if (preset.look) {
        const local = fromStudio || !files.image ? null : URL.createObjectURL(files.image)
        size = await pictureSize(local || fromStudio?.url || '')
        if (local) URL.revokeObjectURL(local)
        if (!size) throw new Error('That file could not be opened as a picture, so nothing was made. Use a JPG, PNG or WebP photo.')
      }
      if (stageRef.current === 'stopped') { setError('Cancelled. Nothing was made.'); return }
      stageRef.current = 'sent'
      const res = await cc().studioGenerate(preset.look && size ? {
        id: preset.modelId, prompt: lookInstruction(preset, { title, add: prompt }), image,
        edit: { of: fromStudio?.of || '', ratio: `${size.width} / ${size.height}`, look: preset.name },
        jobId,
      } : {
        id: preset.modelId, prompt, image, video,
        aspectRatio: preset.settings.aspectRatio, duration: preset.settings.duration,
        ...(typeof preset.settings.loraStrength === 'number' ? { loraStrength: preset.settings.loraStrength } : {}),
        jobId,
      })
      if ((res as { cancelled?: boolean } | undefined)?.cancelled) setError('Cancelled. Nothing was made.')
      else if (!res?.ok || !res.record) setError(res?.error || 'The local engine did not return a result.')
      else setResult(res.record)
    } catch (e: any) {
      setError(e?.message || String(e))
    } finally {
      jobRef.current = null
      setBusy(false)
      setCancelling(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-label={`Use ${preset.name}`} onKeyDown={e => { if (e.key === 'Escape') onClose() }}>
      <div className="w-full max-w-[560px] max-h-[90vh] overflow-y-auto rounded-2xl border border-line-strong bg-elevated p-6 flex flex-col gap-4">
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1 space-y-1">
            <h2 className="text-heading font-semibold text-ink">{preset.name}</h2>
            <p className="text-body text-dim">{preset.description}</p>
          </div>
          <button className="shrink-0 btn btn-ghost btn-icon" aria-label="Close" title={busy ? 'Close. It keeps running; cancel it any time from Activity at the top.' : 'Close'} onClick={onClose}><X size={16} /></button>
        </div>
        {fields.filter(f => f.input !== 'prompt').map(({ input, required }) => (
          <label key={input} className="group relative flex flex-col gap-2 text-caption">
            <span className="field-label">{preset.inputLabels?.[input] || INPUT_LABELS[input]}{required ? '' : ' (optional)'}</span>
            <span className="flex items-center gap-2">
              <span className="btn btn-sm shrink-0 group-has-[:focus-visible]:outline-2 group-has-[:focus-visible]:outline-offset-2 group-has-[:focus-visible]:outline-accent"><Upload size={14} /> Choose file</span>
              <span className="min-w-0 text-faint truncate">{input === 'image' && fromStudio ? `From Studio: ${fromStudio.name}` : files[input]?.name || 'nothing chosen'}</span>
              <input
                type="file"
                className="sr-only"
                accept={input === 'image' ? 'image/*' : input === 'video' ? 'video/*' : 'audio/*'}
                onChange={e => { const f = e.target.files?.[0]; setError(null); setFiles(prev => ({ ...prev, [input]: f || undefined })); if (input === 'image') setFromStudio(null); e.target.value = '' /* so the same file can be chosen again */ }}
              />
            </span>
          </label>
        ))}
        {preset.look && <PickFromStudio picked={fromStudio} onPick={p => { setFromStudio(p); setError(null) }} />}
        {preset.titleText && (
          <label className="flex flex-col gap-2 text-caption">
            <span className="field-label">Title (optional)</span>
            <input value={title} onChange={e => setTitle(e.target.value)} maxLength={60} placeholder={preset.titleText} className="input w-full" />
            <span className="text-caption text-faint">Without one, the poster says {preset.titleText}.</span>
          </label>
        )}
        <label className="flex flex-col gap-2 text-caption">
          <span className="field-label">{preset.look ? 'Anything to add (optional)' : <>Prompt{fields.find(f => f.input === 'prompt')?.required ? '' : ' (optional, pre-filled from the template)'}</>}</span>
          <textarea value={prompt} onChange={e => setPrompt(e.target.value)} rows={preset.look ? 2 : 6} maxLength={preset.look ? 1000 : undefined} className="input w-full !py-2" />
        </label>
        <div className="text-caption text-faint">
          {preset.look ? (
            <>You get a new picture. Your photo stays as it is. Takes about 10 to 20 seconds once the model is loaded. The first one takes longer. Made on this PC with Qwen-Image 2.1, licensed for non-commercial use. Results also appear in Studio and in Jobs and History.</>
          ) : (
            <>Runs locally on {preset.model.replace(/\.safetensors$/i, '')}
              {preset.settings.aspectRatio ? ` · ${preset.settings.aspectRatio}` : ''}
              {preset.settings.duration ? ` · ${preset.settings.duration}s` : ''}. Results also appear in Jobs and History.</>
          )}
          {preset.tips ? <div className="mt-2 text-dim">{preset.tips}</div> : null}
        </div>
        {error && <div className="text-caption text-warn flex gap-2" role="alert"><AlertTriangle size={14} className="shrink-0 mt-px" /> {error}</div>}
        {result && (
          <div className="flex flex-col gap-2">
            <div className="text-caption text-ok flex gap-2 items-center"><CheckCircle2 size={14} /> Done: {result.media.map(m => m.filename).join(', ')}</div>
            {result.media[0] && (result.media[0].type === 'video'
              ? <video src={result.media[0].url} controls muted className="w-full rounded-lg" />
              : <img src={result.media[0].url} alt="Result" className="w-full rounded-lg" />)}
            {result.media[0] && <div><SendTo item={{ url: result.media[0].url, title: result.media[0].filename, origin: 'Figgsfield' }} /></div>}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <button className="btn btn-accent" disabled={busy || missing.length > 0} onClick={() => void submit()}>
            {busy ? <><Loader2 size={14} className="animate-spin" /> Generating…</> : <><Wand2 size={14} /> Generate</>}
          </button>
          {busy && <button className="btn" onClick={() => void cancel()} disabled={cancelling}>{cancelling ? 'Cancelling…' : 'Cancel'}</button>}
          {missing.length > 0 && <span className="text-caption text-faint">Add: {missing.map(m => (preset.inputLabels?.[m] || INPUT_LABELS[m]).toLowerCase()).join(', ')}</span>}
        </div>
      </div>
    </div>
  )
}

export function StudioEffects() {
  const [presets, setPresets] = useState<StudioPreset[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [using, setUsing] = useState<StudioPreset | null>(null)

  const load = useCallback(async () => {
    const api = cc()
    if (!api.studioPresets) { setError('Effects bridge is not available yet. Restart LimeSauce to load it.'); setPresets([]); return }
    try { setPresets(await api.studioPresets()); setError(null) } catch (e: any) { setError(e?.message || String(e)); setPresets([]) }
  }, [])
  // Read again each time the page comes into view: it stays open behind the other Figgsfield views, so a half filled form is kept.
  useVisibleEffect(() => { void load() }, [load])
  // An effect added in Library > Models > Get models (where 'Get more effects' goes) shows here at once.
  useEffect(() => { const h = () => void load(); window.addEventListener(EFFECTS_CHANGED_EVENT, h); return () => window.removeEventListener(EFFECTS_CHANGED_EVENT, h) }, [load])

  const remove = async (p: StudioPreset) => {
    if (!cc().studioPresetDelete) return
    await cc().studioPresetDelete!(p.id)
    void load()
  }

  const groups = groupPresets(presets || [])
  const liveCount = (presets || []).filter(canUse).length
  return (
    <div className="page-inner space-y-6">
      <PageHeader title="Effects" sub={<>Pick a look, add your picture, press Generate.{presets ? ` ${liveCount} of ${presets.length} ready.` : ''}</>} actions={<>
        <button className="btn btn-accent" onClick={() => window.dispatchEvent(new CustomEvent(OPEN_PAGE_EVENT, { detail: GET_EFFECTS_ROUTE }))} title="Opens Models, Get models, on the MiniMax H3 effect list" data-get-effects-open><Download size={14} /> Get more effects</button>
        <button className="btn btn-icon" onClick={() => void load()} title="Refresh" aria-label="Refresh"><RefreshCw size={16} /></button>
      </>} />
      {error && <div className="text-body text-warn" role="alert">{error}</div>}
      {!presets && <div className="text-body text-dim" role="status">Loading templates…</div>}
      {groups.map(g => (
        <section key={g.category} className="space-y-3" aria-label={g.category}>
          <h2 className="section-title">{g.category} <span className="text-caption font-normal text-faint tabular-nums">{g.presets.length}</span></h2>
          <div className="grid gap-4 grid-cols-[repeat(auto-fill,minmax(240px,1fr))]">
            {g.presets.map(p => <PresetCard key={p.id} preset={p} onUse={setUsing} onDelete={p.user ? remove : undefined} />)}
          </div>
        </section>
      ))}
      {presets && !groups.some(g => g.category === 'My presets') && (
        <section className="space-y-2" aria-label="My presets">
          <h2 className="section-title">My presets</h2>
          <div className="text-body text-dim">None yet. In Studio, set up a model and prompt, then press Save as preset in the bar at the top.</div>
        </section>
      )}
      {using && <UseForm preset={using} onClose={() => setUsing(null)} />}
    </div>
  )
}

/** "Save as preset" for the Create tab: snapshots the selected model, prompt and
    aspect/duration settings into %APPDATA%/CommandCenter/studio-presets-user.json
    through the bridge. The saved preset shows under My presets in Effects. */
export function SaveAsPresetButton({ onSaved }: { onSaved?: () => void }) {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const api = cc()
  if (!api.studioPresetSave || !api.studioModelCards) return null

  const save = async () => {
    setBusy(true); setMsg(null)
    try {
      const { model, surface } = usePick.getState()
      if (!model) throw new Error('Pick a model in Create first.')
      const prompt = wordsOf(surface).getState().text
      const settings = useDials.getState().byModel[model] || {}
      const raw = (await api.studioModelCards!()).find(c => c.id === model)
      if (!raw) throw new Error('The selected model is not in the catalog any more.')
      const res = await api.studioPresetSave!(draftFromCreate({ name, raw, prompt, settings }))
      if (!res?.ok) throw new Error(res?.error || 'Could not save the preset.')
      setMsg({ ok: true, text: `Saved "${res.preset?.name}". Find it in Effects under My presets.` })
      setName('')
      onSaved?.()
      setTimeout(() => { setOpen(false); setMsg(null) }, 2500)
    } catch (e: any) {
      setMsg({ ok: false, text: e?.message || String(e) })
    } finally { setBusy(false) }
  }

  return (
    <div className="relative">
      <button className="btn btn-sm" onClick={() => setOpen(o => !o)} aria-expanded={open} title="Save the current model, prompt and settings as a reusable preset">
        <Wand2 size={14} /> Save as preset
      </button>
      {open && (
        <div className="absolute right-0 top-full mt-2 z-50 w-[300px] rounded-xl border border-line-strong bg-elevated p-3 flex flex-col gap-2 shadow-xl" role="dialog" aria-label="Save as preset">
          <div className="text-caption text-dim">Saves the selected model, the current prompt and its aspect / length settings.</div>
          <input autoFocus value={name} onChange={e => setName(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && name.trim()) void save(); if (e.key === 'Escape') setOpen(false) }} placeholder="Preset name" className="input w-full" />
          <div className="flex gap-2 items-center">
            <button className="btn btn-accent btn-sm" disabled={busy || !name.trim()} onClick={() => void save()}>{busy ? <Loader2 size={14} className="animate-spin" /> : null} Save</button>
            <button className="btn btn-sm" onClick={() => setOpen(false)}>Cancel</button>
          </div>
          {msg && <div className={`text-caption ${msg.ok ? 'text-ok' : 'text-warn'}`} role="status">{msg.text}</div>}
        </div>
      )}
    </div>
  )
}
