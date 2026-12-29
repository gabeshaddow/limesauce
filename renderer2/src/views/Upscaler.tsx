// Upscale: images and video, two paths. Draft = Real-ESRGAN 4x (seconds per image), best quality =
// SeedVR2 7B, 7B sharp or 3B (minutes). Many files at once: each file is its own job in Mission Control's
// GPU queue (Activity), so it waits its turn, shows the VRAM it needs, and stops only on Cancel. Video is
// done in chunks of frames with shared frames crossfaded, so 4K fits on the card and nothing flickers
// where chunks meet. Files can come from the file dialog, drag and drop, or Send to on any
// output card (lib/sendTo.ts). Nothing leaves the machine; the source file is never changed.
import { MediaThumb } from '../components/MediaThumb'
import React, { useEffect, useMemo, useState } from 'react'
import { PanelExamples } from '../components/PanelExamples'
import { ArrowUpFromLine, FolderOpen, Loader2, Trash2, Upload, X } from 'lucide-react'
import { cc, type UpscalerFile, type UpscalerJob, type UpscalerList, type UpscalerEstimate } from '../lib/api'
import { fileUrl, fmtHms } from '../lib/fileUrl'
import { PageHeader, Pill, type PillTone } from '../components/ui'
import { originLabel } from '../lib/assets'
import { RunAgain } from '../components/RunAgain'
import { SendTo } from '../components/SendTo'
import { PresetsBar } from '../components/PresetsBar'
import { NeedsSetup } from '../components/NeedsSetup'
import { useComfyGet } from '../lib/getComfy'
import { JobProgress } from '../components/JobProgress'
import { BeforeAfter } from '../components/BeforeAfter'
import { PerfectLoop } from '../components/PerfectLoop'
import { phaseOf } from '../lib/jobProgress'
import { UPSCALE_OPEN_EVENT, takePendingUpscales } from '../lib/upscaleAction'

const STATE_WORD: Record<string, [string, PillTone]> = {
  running: ['Upscaling', 'busy'], queued: ['Waiting', 'neutral'], done: ['Done', 'ok'],
  error: ['Failed', 'bad'], cancelled: ['Cancelled', 'neutral'], interrupted: ['Stopped', 'warn'],
}
type PathKind = 'draft' | 'quality' | 'fast-video'
// Size choices. Images: a factor. Video: a short-edge target (4K at most) or a factor.
const SIZES: { id: string; label: string; scale?: number; resolution?: number }[] = [
  { id: 'x2', label: '2x', scale: 2 },
  { id: 'x4', label: '4x', scale: 4 },
  { id: 'r1080', label: '1080p (video)', resolution: 1080 },
  { id: 'r1440', label: '1440p (video)', resolution: 1440 },
  { id: 'r2160', label: '4K, 2160p (video)', resolution: 2160 },
]
const DEFAULT_MODEL: Record<PathKind, string> = { draft: 'esrgan', quality: '7b', 'fast-video': 'flashvsr' }

/** Old jobs can hold a raw network error: say what it means. */
const plainError = (e: string) => /fetch failed|ECONNREFUSED/i.test(e) ? 'ComfyUI, the part that does the work, was closed while this ran. Press Run again: LimeSauce starts it for you now.' : e

export function Upscaler() {
  const [meta, setMeta] = useState<UpscalerList | null>(null)
  const [jobs, setJobs] = useState<UpscalerJob[]>([])
  const [files, setFiles] = useState<(UpscalerFile & { origin?: string })[]>([])
  const [ests, setEsts] = useState<Record<string, (Partial<UpscalerEstimate> & { ok: boolean; error?: string }) | undefined>>({})
  const [pathKind, setPathKind] = useState<PathKind>('draft')
  const [model, setModel] = useState('esrgan')
  const [sizeId, setSizeId] = useState('x2')
  // Keep skin texture: on by default (photos and portraits). Off = Max sharp, the raw model output.
  const [keepTexture, setKeepTexture] = useState(true)
  // Smoother motion: RIFE doubles a video's frames after the upscale (30 fps becomes 60). Off by default.
  const [smooth, setSmooth] = useState(false)
  const [err, setErr] = useState('')
  const [starting, setStarting] = useState(false)
  const [openId, setOpenId] = useState<string | null>(null)
  const [dragOver, setDragOver] = useState(false)
  const size = SIZES.find(s => s.id === sizeId) || SIZES[0]

  const load = async () => {
    const r = await cc().upscalerList?.()
    if (!r) { setErr('Restart LimeSauce once to load the upscaler.'); return }
    if (r.locked) { setErr('Locked: unlock LimeSauce first.'); return }
    setMeta(r); setJobs(r.jobs || [])
  }
  const addPaths = async (paths: string[], origin?: string) => {
    if (!paths.length) return
    const r = await cc().upscalerProbe?.(paths)
    if (!r?.ok) { setErr(r?.error || 'Could not read those files.'); return }
    const good = (r.files || []).filter(f => f.ok), odd = (r.files || []).filter(f => !f.ok)
    const names = odd.map(f => f.path.split(/[\\/]/).pop()).join(', ')
    setErr(odd.length ? `This works with photos and videos. ${names} ${odd.length === 1 ? 'is' : 'are'} not one it can open.` : '')
    setFiles(prev => {
      const have = new Set(prev.map(f => f.path))
      return [...prev, ...good.filter(f => !have.has(f.path)).map(f => ({ ...f, origin }))]
    })
  }
  useEffect(() => {
    load()
    const take = () => { for (const q of takePendingUpscales()) addPaths(q.files, q.origin) }
    take()
    window.addEventListener(UPSCALE_OPEN_EVENT, take)
    const off = cc().onUpscalerChanged?.((j) => setJobs(j))
    return () => { window.removeEventListener(UPSCALE_OPEN_EVENT, take); off?.() }
  }, [])

  // The estimate shown before running: time and VRAM for each file with the chosen settings.
  useEffect(() => {
    let live = true
    const good = files.filter(f => f.ok)
    Promise.all(good.map(async f => [f.path, await cc().upscalerEstimate?.({ source: f.path, model, scale: size.scale, resolution: size.resolution })] as const)).then(list => {
      if (!live) return
      const m: typeof ests = {}
      for (const [p, e] of list) m[p] = e
      setEsts(m)
    })
    return () => { live = false }
  }, [files, model, sizeId])

  const comfy = useComfyGet()
  const latest = useMemo(() => [...jobs].sort((a, b) => b.ts - a.ts), [jobs])
  const live = latest.filter(j => ['running', 'queued'].includes(j.status))
  const shown = latest.find(j => j.id === openId) || live[0] || latest[0]
  const models = meta?.models ? Object.entries(meta.models).filter(([k, m]) => k !== 'vae' && m.path === pathKind) : []
  const installed = (k: string) => !!meta?.models?.[k]?.installed && (pathKind !== 'quality' || !!meta?.models?.vae?.installed)
  const choosePath = (p: PathKind) => {
    setPathKind(p)
    const own = Object.entries(meta?.models || {}).filter(([k, m]) => k !== 'vae' && m.path === p)
    setModel(own.find(([k, m]) => k === DEFAULT_MODEL[p] && m.installed)?.[0] || own.find(([, m]) => m.installed)?.[0] || DEFAULT_MODEL[p])
  }
  // Which of the three ways can run here. Checked before a file is dropped, so nobody sets it all up for nothing.
  const canRun = (p: PathKind) => !!meta?.models && Object.entries(meta.models).some(([k, m]) => k !== 'vae' && m.path === p && m.installed) && (p !== 'quality' || !!meta.models.vae?.installed)
  const nothingHere = !!meta?.models && !(['draft', 'quality', 'fast-video'] as const).some(canRun)
  useEffect(() => { if (!meta?.models || canRun(pathKind)) return; const p = (['draft', 'quality', 'fast-video'] as const).find(canRun); if (p) choosePath(p) }, [meta])
  const ready = files.filter(f => f.ok && (pathKind !== 'fast-video' || f.media === 'video') && ests[f.path]?.ok !== false)
  const total = ready.reduce((a, f) => a + (Number(ests[f.path]?.seconds) || 0), 0)
  const vramGb = ready.length ? ests[ready[0].path]?.vramGb : null

  const pick = async () => {
    setErr('')
    const r = await cc().upscalerPick?.()
    if (r && !r.ok && r.error) { setErr(r.error); return }
    const paths = (r?.files || []).map(f => f.path)
    if (paths.length) addPaths(paths)
  }
  const onDrop = (e: React.DragEvent) => {
    e.preventDefault(); setDragOver(false)
    const paths = Array.from(e.dataTransfer.files || []).map(f => cc().pathForFile?.(f) || '').filter(Boolean)
    if (paths.length) addPaths(paths)
  }
  const start = async () => {
    if (!ready.length || starting) return
    setErr(''); setStarting(true)
    const r = await cc().upscalerStartBatch?.({ sources: ready.map(f => f.path), model, scale: size.scale, resolution: size.resolution, texture: keepTexture ? 'keep' : 'max', rife: smooth ? 2 : 0, priority: ready.length > 1 ? 'normal' : 'high', origin: ready[0].origin })
    setStarting(false)
    if (!r?.ok) { setErr(r?.error || 'Could not start.'); return }
    const failed = (r.results || []).filter(x => !x.ok)
    if (failed.length) setErr(failed.map(x => `${(x.source || '').split('\\').pop()}: ${x.error}`).join(' '))
    const first = (r.results || []).find(x => x.ok && x.job)
    if (first?.job) setOpenId(first.job.id)
    setFiles(prev => prev.filter(f => failed.some(x => x.source === f.path)))
  }
  const act = async (p: Promise<{ ok: boolean; error?: string } | undefined> | undefined) => { const r = await p; if (r && !r.ok) setErr(r.error || 'Failed.'); load() }

  return (
    <div className="page">
      <div className="page-inner space-y-6" data-width="wide">
        <PageHeader title="Make it sharper" meta={<PresetsBar panel="upscale" />}
          sub="Make a picture or video clearer. Your file never changes." />

        {nothingHere && (comfy?.here && !comfy.restart && !comfy.job
          ? <NeedsSetup need="model" why="This needs a model that makes things sharper." />
          : <NeedsSetup need="engine" why="This needs ComfyUI, the free app that does the drawing, and a model." />)}

        <div
          className={`rounded-2xl border-2 p-4 space-y-4 ${dragOver ? 'border-accent bg-accent/5' : files.length ? 'border-line' : 'border-dashed border-line-strong'}`}
          onDragOver={(e) => { e.preventDefault(); setDragOver(true) }} onDragLeave={() => setDragOver(false)} onDrop={onDrop}
          data-testid="upscale-drop"
        >
          <div className={files.length ? 'flex flex-wrap items-center gap-2' : 'grid place-items-center gap-3 px-6 py-8 text-center'}>
            {!files.length && <>
              <Upload size={32} className={dragOver ? 'text-accent' : 'text-dim'} aria-hidden="true" />
              <div><h2 className="text-heading font-semibold">Drop a photo or video here</h2><p className="mt-1 text-body text-dim">It comes back bigger and sharper.</p></div>
            </>}
            <button className={`btn ${files.length ? '' : 'btn-accent'}`} onClick={pick}><FolderOpen size={14} /> {files.length ? 'Add more' : 'Choose files'}</button>
            {files.length > 0 && <button className="btn btn-ghost" onClick={() => setFiles([])}>Clear the list</button>}
          </div>
          {files.length > 0 && (
            <ul className="space-y-2 text-caption" aria-label="Files to make sharper">
              {files.map(f => {
                const e = ests[f.path]
                return (
                  <li key={f.path} className="flex flex-wrap items-center gap-2">
                    <MediaThumb file={f.path} alt="" width={160} label={false} className="h-9 w-16 shrink-0 rounded-lg" />
                    <span className="min-w-0 truncate max-w-[42ch]" title={f.path}>{f.path.split('\\').pop()}</span>
                    {f.ok ? <span className="text-faint tabular-nums">{f.w}x{f.h}{f.media === 'video' ? ` · ${fmtHms(f.duration || 0)} · ${f.frames} frames` : ''}{f.origin ? ` · from ${originLabel(f.origin)}` : ''}</span> : <span className="text-bad">{f.error}</span>}
                    {e?.ok && <span className="text-dim tabular-nums">to {e.outW}x{e.outH} · {e.seconds == null ? 'time not known yet' : `about ${fmtHms(e.seconds)}`}</span>}
                    {e && !e.ok && <span className="text-warn">{e.error}</span>}
                    <button className="btn btn-sm btn-ghost btn-icon ml-auto" title="Take off the list" onClick={() => setFiles(prev => prev.filter(x => x.path !== f.path))} aria-label={'Remove ' + f.path.split('\\').pop()}><X size={14} /></button>
                  </li>
                )
              })}
            </ul>
          )}
          {/* The choices show once there is something to upscale. */}
          {files.length > 0 && <div className="flex flex-wrap items-center gap-4 text-body">
            <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Quality">
              <button className="btn" aria-pressed={pathKind === 'draft'} disabled={!canRun('draft')} onClick={() => choosePath('draft')} title={canRun('draft') ? 'Fast, and keeps the picture as it is' : 'Not on this PC yet'}>Quick</button>
              <button className="btn" aria-pressed={pathKind === 'quality'} disabled={!canRun('quality')} onClick={() => choosePath('quality')} title={canRun('quality') ? 'Rebuilds fine detail. Takes minutes' : 'Not on this PC yet'}>Best quality</button>
              <button className="btn" aria-pressed={pathKind === 'fast-video'} disabled={!canRun('fast-video')} onClick={() => choosePath('fast-video')} title={canRun('fast-video') ? 'Quick, for video only' : 'Not on this PC yet'}>Quick video</button>
            </div>
            <label className="flex items-center gap-2">
              <span className="text-dim">Size</span>
              <select className="input" value={sizeId} onChange={e => setSizeId(e.target.value)} aria-label="Size">
                {SIZES.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
              </select>
            </label>
            <label className="flex min-h-6 items-center gap-2" title="On: the photo's own fine detail (skin pores, fine hair) is blended back, so faces look natural, not waxy. Off: Max sharp, the model's own look.">
              <input type="checkbox" checked={keepTexture} onChange={e => setKeepTexture(e.target.checked)} aria-label="Keep skin texture" />
              <span className="text-dim">Keep skin texture</span>
              {!keepTexture && <span className="text-faint">(Max sharp)</span>}
            </label>
            <label className="flex min-h-6 items-center gap-2" title="Videos only. After the upscale, RIFE adds a frame between every two frames, so 30 fps becomes 60. Same length, smoother motion. Photos ignore it.">
              <input type="checkbox" checked={smooth} onChange={e => setSmooth(e.target.checked)} aria-label="Smoother motion" data-rife />
              <span className="text-dim">Smoother motion</span>
              {smooth && <span className="text-faint">(2x frames, videos)</span>}
            </label>
            <button className="btn btn-accent" disabled={!ready.length || starting || !installed(model)} onClick={start}>
              {starting ? <Loader2 size={14} className="spin" /> : <ArrowUpFromLine size={14} />} {ready.length > 1 ? `Make ${ready.length} files sharper` : 'Make it sharper'}
            </button>
          </div>}
          {files.length > 0 && models.length > 1 && <details className="text-caption">
            <summary className="cursor-pointer py-1 text-dim hover:text-ink">More choices</summary>
            <label className="mt-2 flex items-center gap-2">
              <span className="text-dim">Model</span>
              <select className="input min-w-0" value={model} onChange={e => setModel(e.target.value)} aria-label="Model">
                {models.map(([k, m]) => <option key={k} value={k} disabled={!installed(k)}>{m.label}{installed(k) ? '' : ' (not installed)'}</option>)}
              </select>
            </label>
          </details>}
          {ready.length > 0 && installed(model) && (
            <div className="text-caption text-dim" data-testid="upscale-estimate">
              {ready.some(f => ests[f.path]?.seconds == null) ? 'The first one shows how long it takes' : `About ${fmtHms(total)} in total`}{vramGb != null ? `, needs about ${vramGb} GB of video memory` : ''}. {ready.length > 1 ? 'They go one after another.' : 'It waits if your PC is busy.'}
            </div>
          )}
          {err && <div className="rounded-lg border border-bad/40 text-bad px-3 py-2 text-caption">{err}</div>}
        </div>

        {!live.length && !files.length && <PanelExamples panel="upscale" compact title="What it can do" sub="Pick one, then drop your file above." onUse={(ex) => {
          const s = ex.settings as { resolution?: number; model?: string; texture?: 'keep' | 'max' }
          if (s.resolution) setSizeId('r' + s.resolution)
          if (s.model) { setPathKind('quality'); setModel(s.model) }
          if (s.texture) setKeepTexture(s.texture !== 'max')
        }} />}
        {live.length > 1 && <div className="text-caption text-dim mb-2">{live.length} files to do. One at a time.</div>}
        {shown && <JobCard job={shown} act={act} />}
        {latest.length > 1 && (
          <div className="flex flex-wrap gap-2" aria-label="Earlier upscales">
            {latest.slice(0, 16).map(j => (
              <button key={j.id} className="btn btn-sm" aria-pressed={shown?.id === j.id} onClick={() => setOpenId(j.id)} title={j.source}>
                <MediaThumb file={j.status === 'done' && j.outFile ? j.outFile : j.source} alt="" width={160} hoverPlay={false} label={false} className="h-5 w-9 shrink-0 rounded" />
                {(j.source || '').split('\\').pop()?.slice(0, 24)} · {STATE_WORD[j.status]?.[0] || j.status}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

function JobCard({ job, act }: { job: UpscalerJob; act: (p: Promise<{ ok: boolean; error?: string } | undefined> | undefined) => void }) {
  const live = ['running', 'queued'].includes(job.status)
  const [word, tone] = STATE_WORD[job.status] || [job.status, 'neutral' as PillTone]
  const name = (job.source || '').split('\\').pop() || job.source
  const label = (job.model === 'flashvsr' ? 'FlashVSR+ Turbo' : job.model.startsWith('esrgan') ? 'Real-ESRGAN' : 'SeedVR2 ' + job.model.toUpperCase()) + (job.model === 'flashvsr' ? '' : job.texture === 'max' ? ' · Max sharp' : ' · skin texture kept') + (job.rife ? ' · smoother motion' : '')
  const stats = [
    job.gpuMs != null ? `GPU time ${fmtHms(Math.round(job.gpuMs / 1000))}` : '',
    job.vramPeakMb != null ? `video memory peak ${(job.vramPeakMb / 1024).toFixed(1)} GB` : '',
  ].filter(Boolean).join(' · ')
  return (
    <div className="card p-4 space-y-3" data-testid="upscale-job">
      <div className="flex flex-wrap items-center gap-2 text-caption">
        <Pill tone={tone}>{word}</Pill>
        <span className="min-w-0 font-medium truncate max-w-[38ch]" title={job.source}>{name}</span>
        <span className="text-faint">{job.w}x{job.h} to {job.outW}x{job.outH} · {label} · {job.path === 'fast-video' ? 'fast video' : job.path === 'draft' ? 'quick' : 'best quality'}</span>
        <span className="flex-1" />
        {['done', 'error', 'cancelled', 'interrupted'].includes(job.status) && <RunAgain target={{ panel: 'upscale', id: job.id }} seed={job.seed} title={'Make it sharper: ' + name} />}
        
        <button className="btn btn-sm" onClick={() => act(cc().upscalerShowFile?.(job.id))} disabled={!job.outFile}><FolderOpen size={14} /> Show file</button>
        {job.status === 'done' && job.outFile && <SendTo item={{ file: job.outFile, origin: 'Upscale' }} exclude={['upscale']} />}
        {!live && <button className="btn btn-sm btn-ghost btn-icon" onClick={() => act(cc().upscalerRemove?.(job.id))} aria-label="Remove from list" title="Remove from list"><Trash2 size={14} /></button>}
      </div>
      {live && (
        <JobProgress
          stage={job.status === 'queued' ? (job.phase || 'Waiting for the GPU') : /^Starting/.test(job.phase || '') ? job.phase! : `Upscaling${job.chunks && job.chunks > 1 ? ` in ${job.chunks} parts` : ''}`}
          title={name}
          phase={phaseOf(job.status)}
          pct={job.pct || null}
          startedAt={job.startedAt}
          detail={job.estimate ? `${job.estimate.seconds == null ? 'Time not calibrated yet' : `About ${fmtHms(job.estimate.seconds)} on this GPU`}${job.estimate.vramGb != null ? `, needs about ${job.estimate.vramGb} GB of video memory` : ''}. It waits in the GPU queue and never stops anyone else's work.` : undefined}
          onCancel={() => act(cc().upscalerCancel?.(job.id))}
        />
      )}
      {job.status === 'interrupted' && <div className="text-caption text-warn">{job.phase}</div>}
      {job.error && <div className="rounded-lg border border-bad/40 text-bad px-3 py-2 text-caption">{plainError(job.error)}</div>}
      {job.status === 'done' && job.outFile && (
        <div className="space-y-3 border-t border-line pt-3">
          {job.beforeFile && job.afterFile && <BeforeAfter before={fileUrl(job.beforeFile)} after={fileUrl(job.afterFile)} outW={job.outW} outH={job.outH} label={job.media === 'video' ? 'Before and after, middle frame' : 'Before and after'} />}
          {job.media === 'video' && <video src={fileUrl(job.outFile)} controls preload="metadata" className="w-full max-h-[420px] rounded-lg border border-line bg-black" aria-label="Upscaled video" />}
          <div className="text-caption text-dim">
            {job.outW}x{job.outH}{job.media === 'video' ? `, ${fmtHms(job.duration)}${job.audio ? ', sound kept' : ''}` : ''}{stats ? ' · ' + stats : ''}
          </div>
          {job.media === 'video' && (
            <div className="space-y-2 pt-1">
              <div className="text-caption font-medium text-dim">Perfect loop</div>
              <PerfectLoop file={job.outFile} kind="video" />
            </div>
          )}
        </div>
      )}
    </div>
  )
}
