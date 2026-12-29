// File shrinker: its own small app inside Tools. A source pane with a real frame and the real
// facts of the file, a preset list, Video / Audio / Filters / Trim / Output settings (Picture /
// Filters / Output for a still picture), the size before the run, and a queue with live progress,
// drag to reorder and an original-against-copy compare after the run. The work is done by ffmpeg in the main process
// (file-shrinker.cjs); this page only shows what it reports. The original file is never changed.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, ArrowDown, ArrowUp, CheckCircle2, ChevronRight, CircleSlash, Columns2, Copy, FilePlus2, FolderOpen, FolderPlus, GripVertical, Loader2, Music2, Pause, Play, RotateCcw, Shrink, Trash2, Upload, X } from 'lucide-react'
import { AssetPicker } from './AssetPicker'
import { SendTo } from './SendTo'
import { Segmented } from '../design/ui/toggle-group'
import { Switch } from '../design/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../design/ui/tabs'
import { type Asset } from '../lib/assets'
import { fileUrl } from '../lib/kits'
import { ambient } from '../lib/ambient'
import { useWhenHelpersChange } from '../lib/helpers'
import { HelpersNote } from './GetHelpers'
import {
  baseName, canCompare as hasCompare, clampTrim, cropLine, dropIndex, estimateLine, factRows, fmtBytes, fmtTime, fmtTook, heightChoices, mapQuality, parseTime, presetGroups, progressLine,
  qualityWord, queueOrder, resultLine, SHRINK_ADD_EVENT, skipLine, subLabel, takeShrinkInbox, trackLabel, withPreset,
  type ImageFormat, type Level, type ProbeFacts, type ShrinkCaps, type ShrinkFilters, type ShrinkJob, type ShrinkOptions, type ShrinkPlan, type ShrinkPreset,
} from '../lib/shrink'

const bridge = () => (window as any).cc
const api = (op: string, ...args: any[]): Promise<any> => bridge()?.shrink?.(op, ...args) ?? Promise.resolve({ ok: false, error: 'The shrinker is not available here.' })

type Status = {
  available: boolean; outDir: string; caps: ShrinkCaps; presets: ShrinkPreset[]; saved: ShrinkPreset[]; defaults: ShrinkOptions
  quality: Record<string, { min: number; max: number; def: number }>; containers: Record<string, { label: string; video: string[]; audio: string[] }>
  heights: number[]; fpsChoices: number[]; audioKbps: number[]; imageFormats: Record<string, string>; imageSides: number[]; loudness: { I: number }
}
/** Crop and turn belong to one file, like its trim. */
type Look = Pick<ShrinkFilters, 'crop' | 'rotate' | 'flipH' | 'flipV'>
type Draft = { file: string; name: string; bytes: number; probe: ProbeFacts; poster: string; trim: { start: number; end: number }; outName: string; look: Look }
const NO_LOOK: Look = { crop: { mode: 'off', top: 0, bottom: 0, left: 0, right: 0 }, rotate: 0, flipH: false, flipV: false }

const CODEC_LABEL: Record<string, string> = { h264: 'H.264', hevc: 'HEVC', av1: 'AV1', vp9: 'VP9' }
const AUDIO_LABEL: Record<string, string> = { aac: 'AAC', opus: 'Opus', mp3: 'MP3' }
const img = (f: string) => fileUrl(f)

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-2 @md:grid-cols-[132px_minmax(0,1fr)] @md:items-start">
      <div className="field-label @md:pt-2">{label}</div>
      <div className="min-w-0 space-y-2">{children}{hint && <p className="text-caption text-faint">{hint}</p>}</div>
    </div>
  )
}

/** A real frame of the file at `t`, asked for a moment after the handle stops moving. */
function useFrame(file: string, t: number, on: boolean) {
  const [src, setSrc] = useState('')
  useEffect(() => {
    if (!on || !file) return
    let live = true
    const id = setTimeout(() => { api('frame', file, { t, width: 480 }).then(r => { if (live && r?.ok) setSrc(r.file) }).catch(() => {}) }, 140)
    return () => { live = false; clearTimeout(id) }
  }, [file, t, on])
  return src
}

function TimeBox({ value, label, onCommit }: { value: number; label: string; onCommit: (sec: number) => void }) {
  const [text, setText] = useState(fmtTime(value, true))
  useEffect(() => { setText(fmtTime(value, true)) }, [value])
  const commit = () => { const v = parseTime(text); if (v == null) setText(fmtTime(value, true)); else onCommit(v) }
  return <input className="input w-[92px] tabular-nums" value={text} aria-label={label} onChange={e => setText(e.target.value)} onBlur={commit} onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} />
}

function TrimPanel({ draft, active, onChange }: { draft: Draft; active: boolean; onChange: (t: { start: number; end: number }) => void }) {
  const d = draft.probe.duration || 0
  const start = draft.trim.start
  const end = draft.trim.end || d
  const isVideo = draft.probe.kind === 'video'
  const a = useFrame(draft.file, start, active && isVideo)
  const b = useFrame(draft.file, Math.max(0, end - 0.05), active && isVideo)
  const set = (s: number, e: number, moved: 'start' | 'end') => onChange(clampTrim(s, e, d, moved))
  const whole = !draft.trim.start && !draft.trim.end
  return (
    <div className="space-y-4" data-shrink-trim>
      {isVideo && (
        <div className="grid grid-cols-2 gap-4">
          {[{ src: a, label: 'Starts here', t: start }, { src: b, label: 'Ends here', t: end }].map(f => (
            <figure key={f.label} className="min-w-0">
              <div className="aspect-video overflow-hidden rounded-lg bg-black">{f.src && <img src={img(f.src)} alt={`${f.label}, at ${fmtTime(f.t, true)}`} className="h-full w-full object-contain" />}</div>
              <figcaption className="mt-2 text-caption text-dim">{f.label} · <span className="tabular-nums">{fmtTime(f.t, true)}</span></figcaption>
            </figure>
          ))}
        </div>
      )}
      <Field label="Start">
        <div className="flex items-center gap-3">
          <input type="range" min={0} max={d} step={0.1} value={start} aria-label="Start of the part to keep" onChange={e => set(Number(e.target.value), end, 'start')} className="min-w-0 flex-1 accent-[var(--color-accent)]" />
          <TimeBox value={start} label="Start time" onCommit={v => set(v, end, 'start')} />
        </div>
      </Field>
      <Field label="End">
        <div className="flex items-center gap-3">
          <input type="range" min={0} max={d} step={0.1} value={end} aria-label="End of the part to keep" onChange={e => set(start, Number(e.target.value), 'end')} className="min-w-0 flex-1 accent-[var(--color-accent)]" />
          <TimeBox value={end} label="End time" onCommit={v => set(start, v, 'end')} />
        </div>
      </Field>
      <div className="flex flex-wrap items-center gap-3">
        <p className="text-body text-dim flex-1 min-w-0" role="status">{whole ? `The whole file is kept (${fmtTime(d)}).` : `Keeps ${fmtTime(start, true)} to ${fmtTime(end, true)}: ${fmtTime(end - start, true)} of ${fmtTime(d)}.`}</p>
        <button className="btn btn-sm" disabled={whole} onClick={() => onChange({ start: 0, end: 0 })}>Keep the whole file</button>
      </div>
      <p className="text-caption text-faint">Trim is set for each file on its own. Drag a handle and the picture shows the exact frame.</p>
    </div>
  )
}

/** One real frame of the file with these filters on it, made by ffmpeg with the run's own filters. */
function useFilterStill(file: string, opts: ShrinkOptions | null, on: boolean) {
  const [still, setStill] = useState<{ file: string; t: number; width: number; height: number; original: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const key = on && file && opts ? JSON.stringify([file, opts.filters, opts.subs, opts.video.hdr, opts.video.height, opts.video.codec, opts.image, opts.trim]) : ''
  useEffect(() => {
    if (!key || !opts) return
    let live = true
    setBusy(true)
    const id = setTimeout(async () => {
      const r = await api('preview', file, opts, { width: 960 }).catch((e: any) => ({ ok: false, error: String(e?.message || e) }))
      if (!live) return
      if (!r?.ok) { setBusy(false); setError(r?.error || 'The picture could not be made.'); return }
      // The original side is the same moment of the same file, without the filters.
      const o = await api('frame', file, { t: r.t, width: 960 }).catch(() => null)
      if (!live) return
      setBusy(false); setError('')
      setStill({ file: r.file, t: r.t, width: r.width, height: r.height, original: o?.ok ? o.file : '' })
    }, 260)
    return () => { live = false; clearTimeout(id) }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  return { still: key ? still : null, busy: !!key && busy, error: key ? error : '' }
}

function NumBox({ value, label, onChange }: { value: number; label: string; onChange: (n: number) => void }) {
  return (
    <label className="flex items-center gap-2 text-caption text-dim">
      <span className="w-12 shrink-0">{label}</span>
      <input type="number" className="input w-[84px] tabular-nums" min={0} step={2} value={value} aria-label={`Pixels to cut off, ${label.toLowerCase()}`} onChange={e => onChange(Math.max(0, Math.round(Number(e.target.value) || 0)))} />
    </label>
  )
}

const LEVEL_ITEMS: { value: Level; label: string }[] = [{ value: 'off', label: 'Off' }, { value: 'light', label: 'Light' }, { value: 'medium', label: 'Medium' }, { value: 'strong', label: 'Strong' }]

/** The Filters section: crop, turn and flip, deinterlace, denoise and sharpen. Crop and turn belong to the file; the rest to the batch. */
function FiltersPanel({ draft, opts, plan, still, onLook, onFilters }: {
  draft: Draft; opts: ShrinkOptions; plan: ShrinkPlan | null; still: { busy: boolean; error: string }
  onLook: (p: Partial<Look>) => void; onFilters: (p: Partial<ShrinkFilters>) => void
}) {
  const [finding, setFinding] = useState('')
  const pic = draft.probe.kind === 'image'
  const c = draft.look.crop
  const v = draft.probe.video
  if (!v) return <p className="text-body text-dim">This is a sound file, so there is no picture to filter.</p>
  if (opts.video.codec === 'none' && !pic) return <p className="text-body text-dim">The picture is dropped and only the sound is kept, so there is nothing to filter.</p>
  const setCrop = (p: Partial<Look['crop']>) => onLook({ crop: { ...c, ...p } })
  const findNow = async () => {
    setFinding('Looking for black bars')
    const r = await api('detectCrop', draft.file).catch((e: any) => ({ ok: false, error: String(e?.message || e) }))
    if (!r?.ok) return setFinding(r?.error || 'The black bars could not be found.')
    if (!r.found) return setFinding(r.doubt ? 'The picture is too dark to tell where the bars are.' : 'No black bars were found in this file.')
    setFinding(''); setCrop({ mode: 'manual', top: r.top, bottom: r.bottom, left: r.left, right: r.right })
  }
  const shown = plan?.ok && plan.crop ? plan.crop : null
  return (
    <div className="space-y-4" data-shrink-filters>
      <Field label="Crop" hint={c.mode === 'auto' ? (pic ? 'Looks at the picture for plain black edges.' : 'Looks at four parts of the file for black bars, so a dark scene never cuts into the picture.') : c.mode === 'manual' ? 'Pixels to cut off each side.' : undefined}>
        <Segmented label="Crop" value={c.mode} onValueChange={m => setCrop({ mode: m })}
          items={[{ value: 'off', label: 'Off' }, { value: 'auto', label: 'Find black bars' }, { value: 'manual', label: 'By hand' }]} />
        {c.mode === 'manual' && (
          <div className="grid grid-cols-2 gap-2 pt-1 max-w-[360px]">
            <NumBox label="Top" value={c.top} onChange={n => setCrop({ top: n })} />
            <NumBox label="Bottom" value={c.bottom} onChange={n => setCrop({ bottom: n })} />
            <NumBox label="Left" value={c.left} onChange={n => setCrop({ left: n })} />
            <NumBox label="Right" value={c.right} onChange={n => setCrop({ right: n })} />
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          {c.mode !== 'off' && shown && <span className="text-caption text-dim" role="status" data-shrink-crop>{cropLine(shown)}{shown.active ? ` Leaves ${shown.width} x ${shown.height}.` : ''}</span>}
          {c.mode === 'manual' && <button className="btn btn-sm" onClick={findNow}>Fill in the black bars</button>}
          {finding && <span className="text-caption text-faint" role="status">{finding}</span>}
        </div>
      </Field>
      <Field label="Turn">
        <div className="flex flex-wrap items-center gap-3">
          <Segmented label="Turn clockwise" value={String(draft.look.rotate)} onValueChange={r => onLook({ rotate: Number(r) as Look['rotate'] })}
            items={[{ value: '0', label: 'None' }, { value: '90', label: '90°' }, { value: '180', label: '180°' }, { value: '270', label: '270°' }]} />
          <label className="flex items-center gap-2 text-body text-dim"><Switch checked={draft.look.flipH} onCheckedChange={x => onLook({ flipH: x })} aria-label="Mirror left to right" /> Mirror</label>
          <label className="flex items-center gap-2 text-body text-dim"><Switch checked={draft.look.flipV} onCheckedChange={x => onLook({ flipV: x })} aria-label="Flip upside down" /> Upside down</label>
        </div>
      </Field>
      {!pic && (
        <Field label="Deinterlace" hint={v.interlaced ? 'This file is interlaced, so it shows comb lines on movement. Turn this on to make clean full frames.' : 'For old TV and camcorder video with comb lines on movement. This file is not marked as interlaced.'}>
          <label className="flex items-center gap-2 text-body text-dim"><Switch checked={opts.filters.deinterlace} onCheckedChange={x => onFilters({ deinterlace: x })} aria-label="Deinterlace" /> {opts.filters.deinterlace ? 'On' : 'Off'}</label>
        </Field>
      )}
      <Field label="Remove noise" hint="Smooths grain. A cleaner picture also makes a smaller file.">
        <Segmented label="Remove noise" value={opts.filters.denoise} onValueChange={l => onFilters({ denoise: l })} items={LEVEL_ITEMS} />
      </Field>
      <Field label="Sharpen" hint="Brings back edges after a resize. Too much makes the file bigger.">
        <Segmented label="Sharpen" value={opts.filters.sharpen} onValueChange={l => onFilters({ sharpen: l })} items={LEVEL_ITEMS} />
      </Field>
      <p className="text-caption text-faint" role="status">{still.busy ? 'Making the picture with these filters' : still.error ? still.error : 'The picture above is a real frame of this file, made by ffmpeg with these filters.'}{pic ? '' : ' Crop and turn are set for each file on its own.'}</p>
    </div>
  )
}

/** After a run: the same moment of the original and of the smaller copy, as two real frames. */
function CompareView({ job }: { job: ShrinkJob }) {
  const [t, setT] = useState<number | null>(null)
  const [pos, setPos] = useState<number | null>(null)
  const [c, setC] = useState<any>(null)
  const [split, setSplit] = useState(50)
  const [busy, setBusy] = useState(true)
  useEffect(() => {
    let live = true
    setBusy(true)
    const id = setTimeout(() => {
      api('compare', job.id, { t, width: 960 }).then(r => { if (!live) return; setC(r); setBusy(false); if (r?.ok && pos == null) setPos(r.t) }).catch(e => { if (live) { setC({ ok: false, error: String(e?.message || e) }); setBusy(false) } })
    }, t == null ? 0 : 200)
    return () => { live = false; clearTimeout(id) }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job.id, t])
  if (c && !c.ok) return <p className="px-4 pb-3 text-caption text-bad" role="alert">{c.error}</p>
  if (!c) return <p className="px-4 pb-3 text-caption text-dim flex items-center gap-2" role="status"><Loader2 size={12} className="spin" aria-hidden="true" /> Reading a frame of each file</p>
  const tag = (s: string, right = false) => <span className={'absolute top-2 rounded bg-black/60 px-2 py-0.5 text-micro text-white ' + (right ? 'right-2' : 'left-2')}>{s}</span>
  return (
    <div className="px-4 pb-4 space-y-2" data-shrink-compare>
      {c.sameShape ? (
        <div className="relative w-full overflow-hidden rounded-lg bg-black" style={{ aspectRatio: `${c.outSize[0]} / ${c.outSize[1]}`, maxHeight: 420 }}>
          <img src={img(c.after)} alt="The smaller copy" className="absolute inset-0 h-full w-full object-contain" />
          <img src={img(c.before)} alt="The original, at the same moment" className="absolute inset-0 h-full w-full object-contain" style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }} />
          <div className="absolute top-0 bottom-0 w-px bg-white/80 pointer-events-none" style={{ left: `${split}%` }} />
          {tag('Original')}{tag('Smaller copy', true)}
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-2">
          {[{ f: c.before, l: 'Original', s: c.inSize }, { f: c.after, l: 'Smaller copy', s: c.outSize }].map(x => (
            <figure key={x.l} className="relative overflow-hidden rounded-lg bg-black aspect-video">
              <img src={img(x.f)} alt={x.l} className="absolute inset-0 h-full w-full object-contain" />{tag(x.l)}
              <figcaption className="absolute bottom-2 left-2 rounded bg-black/60 px-2 py-0.5 text-micro text-white tabular-nums">{x.s[0]} x {x.s[1]}</figcaption>
            </figure>
          ))}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-3">
        {c.sameShape && <input type="range" min={0} max={100} value={split} onChange={e => setSplit(Number(e.target.value))} aria-label="Move the line between the original and the smaller copy" className="min-w-0 flex-1 accent-[var(--color-accent)]" />}
        {!c.still && c.duration > 0 && (
          <label className="flex min-w-0 flex-1 items-center gap-2 text-caption text-dim">
            <span className="shrink-0">At <span className="tabular-nums">{fmtTime(pos ?? c.t, true)}</span></span>
            <input type="range" min={0} max={Math.max(0, c.duration - 0.05)} step={0.1} value={pos ?? c.t} onChange={e => { setPos(Number(e.target.value)); setT(Number(e.target.value)) }} aria-label="Moment to compare" className="min-w-0 flex-1 accent-[var(--color-accent)]" />
            {busy && <Loader2 size={12} className="spin shrink-0" aria-hidden="true" />}
          </label>
        )}
      </div>
      <p className="text-caption text-faint tabular-nums">Original {fmtBytes(c.inBytes)}, {c.inSize[0]} x {c.inSize[1]} · Smaller copy {fmtBytes(c.outBytes)}, {c.outSize[0]} x {c.outSize[1]} · Both read from the files on disk.</p>
    </div>
  )
}

function QueueRow({ job, place, waiting, onDragStart, onDropOn }: { job: ShrinkJob; place: number; waiting: number; onDragStart: (id: string) => void; onDropOn: (id: string) => void }) {
  const [open, setOpen] = useState(false)
  const [msg, setMsg] = useState('')
  const [copied, setCopied] = useState(false)
  const act = (op: string) => api(op, job.id).then(r => { setMsg(r?.ok ? '' : r?.error || 'That did not work.'); return !!r?.ok }).catch(e => { setMsg(String(e?.message || e)); return false })
  const thumb = job.outPoster || job.poster
  const res = job.status === 'done' ? resultLine(job) : null
  const queued = job.status === 'queued'
  const canCompare = hasCompare(job)
  return (
    <li data-shrink-job={job.status}
      draggable={queued} onDragStart={e => { if (!queued) return; e.dataTransfer.setData('text/x-shrink-job', job.id); e.dataTransfer.effectAllowed = 'move'; onDragStart(job.id) }}
      onDragOver={e => { if (queued && e.dataTransfer.types.includes('text/x-shrink-job')) { e.preventDefault(); e.stopPropagation() } }}
      onDrop={e => { if (!queued || !e.dataTransfer.types.includes('text/x-shrink-job')) return; e.preventDefault(); e.stopPropagation(); onDropOn(job.id) }}>
    <div className="flex flex-wrap items-center gap-3 px-4 py-3">
      {queued && <GripVertical size={14} className="shrink-0 cursor-grab text-faint" aria-hidden="true" />}
      <div className="h-[54px] w-24 shrink-0 overflow-hidden rounded-lg bg-black grid place-items-center">
        {thumb ? <img src={img(thumb)} alt={job.status === 'done' ? 'A frame of the smaller copy' : 'A frame of the file'} loading="lazy" className="h-full w-full object-contain" />
          : job.kind === 'audio' ? <Music2 size={16} className="text-faint" aria-hidden="true" /> : null}
      </div>
      <div className="min-w-[11rem] flex-1">
        <div className="truncate text-body font-medium" title={job.status === 'done' && job.out ? job.out : job.file}>{job.status === 'done' && job.out ? baseName(job.out) : job.name}</div>
        {queued && <div className="text-caption text-faint">Waiting · {place === 0 ? 'runs next' : `${place + 1} in line`} · {fmtBytes(job.inBytes)}</div>}
        {job.status === 'running' && (
          <div className="mt-1">
            <div className="h-1.5 rounded-full bg-elevated overflow-hidden" role="progressbar" aria-label={'Shrinking ' + job.name} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.floor(job.percent || 0)}>
              <div className="h-full bg-accent transition-[width] duration-300 motion-reduce:transition-none" style={{ width: `${job.percent || 0}%` }} />
            </div>
            <div className="mt-1 text-caption text-dim tabular-nums">{progressLine(job)}{job.encoderLabel ? ' · ' + job.encoderLabel : ''}</div>
            {job.note && <div className="text-caption text-faint">{job.note}</div>}
          </div>
        )}
        {res && (
          <div className="text-caption text-dim">
            <span className="tabular-nums">{res.sizes}</span> · <span className={res.tone === 'ok' ? 'text-ok font-semibold' : 'text-warn font-semibold'}>{res.saved}</span>
            {res.check && <> · {res.check}</>}
            <span className="text-faint">{job.encoderLabel ? ' · ' + job.encoderLabel : ''}{job.seconds != null ? ` · took ${fmtTook(job.seconds)}` : ''}</span>
            {job.loudness && <span className="text-faint"> · {job.loudness.measured && job.loudness.from != null ? `sound evened out from ${Math.round(job.loudness.from * 10) / 10} to ${job.loudness.to} LUFS` : `sound evened out to ${job.loudness.to} LUFS`}</span>}
          </div>
        )}
        {job.status === 'skipped' && <div className="text-caption text-dim" data-shrink-skip={job.skip || ''}>{skipLine(job)}</div>}
        {job.status === 'failed' && <div className="text-caption text-bad break-words">{job.error || 'This file could not be shrunk.'}</div>}
        {job.status === 'cancelled' && <div className="text-caption text-faint">{job.error || 'Cancelled'}</div>}
        {msg && <div className="text-caption text-bad" role="alert">{msg}</div>}
      </div>
      <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
        {queued && waiting > 1 && <>
          <button className="btn btn-sm btn-ghost btn-icon" disabled={place === 0} aria-label={'Run ' + job.name + ' sooner'} title="Sooner" onClick={() => api('move', job.id, place - 1)}><ArrowUp size={12} /></button>
          <button className="btn btn-sm btn-ghost btn-icon" disabled={place === waiting - 1} aria-label={'Run ' + job.name + ' later'} title="Later" onClick={() => api('move', job.id, place + 1)}><ArrowDown size={12} /></button>
        </>}
        {(job.status === 'running' || job.status === 'queued') && <button className="btn btn-sm" onClick={() => act('cancel')}><X size={12} aria-hidden="true" /> Cancel</button>}
        {job.status === 'skipped' && <CircleSlash size={14} className="text-faint" aria-hidden="true" />}
        {job.status === 'done' && <>
          <CheckCircle2 size={14} className="text-ok" aria-hidden="true" />
          {canCompare && <button className="btn btn-sm" aria-expanded={open} onClick={() => setOpen(o => !o)}><Columns2 size={12} aria-hidden="true" /> Compare</button>}
          <button className="btn btn-sm" title="Then press Ctrl V in Discord, a mail or a folder" onClick={async () => { if (await act('copy')) { setCopied(true); setTimeout(() => setCopied(false), 2500) } }}><Copy size={12} aria-hidden="true" /> <span aria-live="polite">{copied ? 'Copied' : 'Copy file'}</span></button>
          <button className="btn btn-sm" onClick={() => act('open')}><Play size={12} aria-hidden="true" /> Open</button>
          <button className="btn btn-sm" onClick={() => act('reveal')}><FolderOpen size={12} aria-hidden="true" /> Show in folder</button>
          {job.out && <SendTo item={{ file: job.out }} exclude={['shrink']} />}
        </>}
        {(job.status === 'failed' || job.status === 'cancelled') && <button className="btn btn-sm" onClick={() => act('retry')}><RotateCcw size={12} aria-hidden="true" /> Try again</button>}
        {job.status !== 'running' && job.status !== 'queued' && <button className="btn btn-sm btn-ghost btn-icon" title="Remove from the list. The file stays." aria-label="Remove from the list" onClick={() => act('remove')}><Trash2 size={12} /></button>}
      </div>
    </div>
    {open && canCompare && <CompareView job={job} />}
    </li>
  )
}

/** Shrink video, audio and picture files on this PC with ffmpeg. */
export function FileShrinker() {
  const [status, setStatus] = useState<Status | null>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'missing' | 'locked'>('loading')
  const [jobs, setJobs] = useState<ShrinkJob[]>([])
  const [paused, setPaused] = useState(false)
  const [drafts, setDrafts] = useState<Draft[]>([])
  const draftsRef = useRef(drafts); draftsRef.current = drafts
  const [sel, setSel] = useState('')
  const [opts, setOpts] = useState<ShrinkOptions | null>(null)
  const [tab, setTab] = useState('video')
  const [plan, setPlan] = useState<ShrinkPlan | null>(null)
  const [sizing, setSizing] = useState(false)
  const [split, setSplit] = useState(50)
  const [err, setErr] = useState('')
  const [adding, setAdding] = useState(false)
  const [over, setOver] = useState(false)
  const [naming, setNaming] = useState<string | null>(null)
  const [round, setRound] = useState(0)
  const [info, setInfo] = useState('')
  const [showOriginal, setShowOriginal] = useState(false)
  const [advanced, setAdvanced] = useState(false)
  // True once a picture preset or setting was picked by hand: then nothing changes it but another pick.
  const imagePicked = useRef(false)
  const doneCount = useRef(0)
  const dragId = useRef('')

  const [look, setLook] = useState(0)
  useWhenHelpersChange(['ffmpeg'], () => setLook(n => n + 1))
  useEffect(() => {
    let live = true
    api('status').then(r => {
      if (!live) return
      if (r?.locked) return setState('locked')
      if (!r?.ok || !r.available) { setJobs(r?.jobs || []); return setState('missing') }
      setStatus(r); setOpts(r.defaults); setJobs(r.jobs || []); setPaused(!!r.paused); setState('ready')
      doneCount.current = (r.jobs || []).filter((j: ShrinkJob) => j.status === 'done').length
    }).catch(() => live && setState('missing'))
    // The queue is pushed from the main process when it changes. Nothing is polled.
    const off = bridge()?.onShrinkChanged?.((s: { jobs: ShrinkJob[]; paused: boolean }) => {
      setJobs(s.jobs || []); setPaused(!!s.paused)
      const n = (s.jobs || []).filter(j => j.status === 'done').length
      if (n > doneCount.current) ambient.blip('pop')
      doneCount.current = n
    })
    return () => { live = false; off?.() }
  }, [look])

  const cur = drafts.find(d => d.file === sel) || drafts[0] || null
  const jobOpts = useCallback((d: Draft): ShrinkOptions => ({ ...opts!, trim: d.trim, filters: { ...opts!.filters, ...d.look }, output: { ...opts!.output, name: d.outName } }), [opts])

  const addFiles = useCallback(async (files: string[]) => {
    const fresh = [...new Set(files)].filter(Boolean)
    if (!fresh.length) return
    setAdding(true); setErr('')
    const bad: string[] = []
    const made: Draft[] = []
    for (const f of fresh) {
      const r = await api('probe', f).catch((e: any) => ({ ok: false, error: String(e?.message || e) }))
      if (!r?.ok) { bad.push(`${baseName(f)}: ${r?.error || 'could not be read'}`); continue }
      made.push({ file: r.file, name: r.name, bytes: r.bytes, probe: r.probe, poster: '', trim: { start: 0, end: 0 }, outName: '', look: NO_LOOK })
    }
    setDrafts(old => [...old, ...made.filter(m => !old.some(o => o.file === m.file))])
    if (made[0]) setSel(s => s || made[0].file)
    // A PNG saved again as PNG hardly gets smaller, so a first PNG starts on Small WebP. A picked preset is kept.
    if (!imagePicked.current && !draftsRef.current.length && made[0]?.probe.kind === 'image' && made[0].probe.video?.codec === 'png') setOpts(o => {
      const webp = o && status?.presets.find(p => p.id === 'webp-small')
      return o && webp && status && o.image.preset === status.defaults.image.preset ? withPreset(o, status.defaults, webp) : o
    })
    if (bad.length) setErr(bad.length === 1 ? bad[0] : `${bad.length} files could not be used. ${bad[0]}`)
    setAdding(false)
    // The picture of each file is one real frame, made after the row is already on screen.
    for (const m of made) api('frame', m.file, { width: 960 }).then(r => { if (r?.ok) setDrafts(old => old.map(o => (o.file === m.file ? { ...o, poster: r.file } : o))) }).catch(() => {})
  }, [status])

  // Files handed over by another tool, or by a link, land in the same list as picked files.
  useEffect(() => {
    if (state !== 'ready') return
    const take = (e?: Event) => { const extra = (e as CustomEvent | undefined)?.detail?.files; addFiles([...takeShrinkInbox(), ...(Array.isArray(extra) ? extra.map(String) : [])]) }
    take()
    window.addEventListener(SHRINK_ADD_EVENT, take)
    return () => window.removeEventListener(SHRINK_ADD_EVENT, take)
  }, [state, addFiles])

  const pick = async () => { const r = await api('pickFiles'); if (r?.ok) addFiles(r.files) }
  // A folder is read in the main process, with its subfolders, into the files the shrinker can take.
  const fromScan = (r: any) => {
    if (!r?.ok) return setErr(r?.error || 'The folder could not be read.')
    if (!r.files.length) return setErr('No video, audio or picture files were found there.')
    setInfo([`${r.files.length} ${r.files.length === 1 ? 'file' : 'files'} found`, r.skipped ? `${r.skipped} other ${r.skipped === 1 ? 'file was' : 'files were'} left out` : '', r.capped ? `only the first ${r.max} are taken` : ''].filter(Boolean).join(', ') + '.')
    addFiles(r.files)
  }
  const pickFolder = async () => { const r = await api('pickInputFolder'); if (!r?.cancelled) fromScan(r) }
  const drop = async (e: React.DragEvent) => {
    e.preventDefault(); setOver(false)
    if (!e.dataTransfer.types.includes('Files')) return
    const paths = Array.from(e.dataTransfer.files || []).map(f => bridge()?.pathForFile?.(f) || '').filter(Boolean)
    if (!paths.length) return
    setInfo(''); fromScan(await api('scan', paths).catch((x: any) => ({ ok: false, error: String(x?.message || x) })))
  }
  const removeDraft = (file: string) => { setDrafts(old => old.filter(o => o.file !== file)); if (sel === file) setSel('') }
  const patchDraft = (file: string, p: Partial<Draft>) => setDrafts(old => old.map(o => (o.file === file ? { ...o, ...p } : o)))
  // Laid over the newest look of the file, so two quick changes never undo each other.
  const patchLook = (file: string, p: Partial<Look>) => setDrafts(old => old.map(o => (o.file === file ? { ...o, look: { ...o.look, ...p } } : o)))

  // Any hand change makes the settings "Custom"; picking a preset names them again.
  const setVideo = (p: Partial<ShrinkOptions['video']>) => setOpts(o => o && ({ ...o, preset: '', video: { ...o.video, ...p } }))
  const setAudio = (p: Partial<ShrinkOptions['audio']>) => setOpts(o => o && ({ ...o, preset: '', audio: { ...o.audio, ...p } }))
  const setOutput = (p: Partial<ShrinkOptions['output']>, custom = true) => setOpts(o => o && ({ ...o, preset: custom ? '' : o.preset, output: { ...o.output, ...p } }))
  const setFilters = (p: Partial<ShrinkFilters>) => setOpts(o => o && ({ ...o, filters: { ...o.filters, ...p } }))
  const setSubs = (p: Partial<ShrinkOptions['subs']>) => setOpts(o => o && ({ ...o, subs: { ...o.subs, ...p } }))
  const setImage = (p: Partial<ShrinkOptions['image']>) => { imagePicked.current = true; setOpts(o => o && ({ ...o, image: { ...o.image, ...p, preset: '' } })) }

  // The plan is plain maths and comes back at once. A quality setting has no size to work out,
  // and a size limit does not say how big the picture can stay, so a short look at the real file follows, only after the settings have stopped moving.
  const planKey = cur && opts ? JSON.stringify([cur.file, cur.trim, cur.outName, cur.look, opts.video, opts.audio, opts.output, opts.filters, opts.subs, opts.image, round]) : ''
  useEffect(() => {
    if (!cur || !opts) { setPlan(null); setSizing(false); return }
    let live = true
    let t2: ReturnType<typeof setTimeout> | undefined
    const o = jobOpts(cur)
    const t1 = setTimeout(async () => {
      const p: ShrinkPlan = await api('plan', cur.file, o).catch((e: any) => ({ ok: false, error: String(e?.message || e) }))
      if (!live) return
      setPlan(p)
      if (!p.ok || (p.estimate && !p.needsLook)) return setSizing(false)
      setSizing(true)
      t2 = setTimeout(async () => {
        const e: ShrinkPlan = await api('estimate', cur.file, o).catch((x: any) => ({ ok: false, error: String(x?.message || x) }))
        if (!live || e?.superseded) return
        setSizing(false)
        if (e.ok) setPlan(e); else setPlan(old => (old ? { ...old, notes: [...(old.notes || []), e.error || 'The size could not be estimated.'] } : old))
      }, 650)
    }, 120)
    return () => { live = false; clearTimeout(t1); if (t2) clearTimeout(t2) }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planKey])

  const start = async () => {
    if (!drafts.length || !opts) return
    setErr('')
    const r = await api('add', drafts.map(d => ({ file: d.file, opts: jobOpts(d) }))).catch((e: any) => ({ ok: false, error: String(e?.message || e) }))
    if (r?.locked) return setState('locked')
    const failed: { file: string; error: string }[] = r?.errors || []
    if (failed.length) setErr(`${baseName(failed[0].file)}: ${failed[0].error}`)
    else if (!r?.ok) setErr(r?.error || 'The files could not be added.')
    setDrafts(old => old.filter(o => failed.some(f => f.file === o.file)))
    // Starting the queue drops any size test still running, so a file that stayed behind is sized again.
    setSel(''); setRound(n => n + 1)
  }

  const isPic = cur?.probe.kind === 'image'
  // A picture is shown the picture presets, everything else the video and sound ones.
  const allPresets = useMemo(() => {
    if (!status) return []
    const mine = (p: ShrinkPreset) => (p.kind === 'image') === !!isPic
    const yours = status.saved.filter(mine)
    return [...presetGroups(status.presets.filter(mine)), ...(yours.length ? [{ group: 'Yours', items: yours }] : [])]
  }, [status, isPic])
  const applyPreset = (p: ShrinkPreset) => { if (p.kind === 'image') imagePicked.current = true; if (opts && status) setOpts(withPreset(opts, status.defaults, p)) }
  const savePreset = async () => {
    if (!naming?.trim() || !opts) return
    const r = await api('savePreset', naming, opts, isPic ? 'image' : 'media')
    if (!r?.ok) return setErr(r?.error || 'The preset could not be saved.')
    setStatus(s => s && ({ ...s, saved: r.saved })); setOpts(o => o && (isPic ? { ...o, image: { ...o.image, preset: r.id } } : { ...o, preset: r.id })); setNaming(null)
  }
  const tabs = isPic ? ['picture', 'filters', 'output'] : ['video', 'audio', 'filters', 'trim', 'output']
  const shownTab = tabs.includes(tab) ? tab : tabs[0]
  const filterStill = useFilterStill(cur?.file || '', cur && opts ? jobOpts(cur) : null, advanced && shownTab === 'filters' && !!cur?.probe.video && (isPic || opts?.video.codec !== 'none'))
  const deletePreset = async (id: string) => { const r = await api('deletePreset', id); if (r?.ok) setStatus(s => s && ({ ...s, saved: r.saved })) }

  const head = (
    <header className="flex flex-wrap items-start gap-3 pb-2">
      <div className="min-w-0 flex-1">
        <h1 className="page-title">File shrinker</h1>
        <p className="page-sub text-dim mt-2 max-w-[70ch]">Make video, audio and picture files smaller on this PC. The original is never changed.</p>
      </div>
      {state === 'ready' && <button className="btn btn-sm" onClick={() => api('reveal', null)}><FolderOpen size={12} aria-hidden="true" /> Shrunk folder</button>}
    </header>
  )
  if (state === 'loading') return <section className="space-y-4" aria-label="File shrinker" data-shrinker>{head}<p className="text-body text-dim flex items-center gap-2" role="status"><Loader2 size={14} className="spin" aria-hidden="true" /> Checking what this PC can encode</p></section>
  if (state === 'locked') return <section className="space-y-4" aria-label="File shrinker" data-shrinker>{head}<p className="text-body text-dim">Unlock LimeSauce to shrink files.</p></section>
  if (state === 'missing' || !status || !opts) return <section className="space-y-4" aria-label="File shrinker" data-shrinker>{head}<HelpersNote need={['ffmpeg']}>Making files smaller needs a free video and sound helper. It is not on this PC yet.</HelpersNote></section>

  const v = opts.video, a = opts.audio
  const audioOnly = v.codec === 'none' || cur?.probe.kind === 'audio'
  const codecs = Object.keys(status.caps.video)
  const qr = status.quality[v.codec]
  const hw = v.codec !== 'none' ? status.caps.video[v.codec]?.hardware : null
  const cont = status.containers[opts.output.container]
  const est = cur ? estimateLine(plan, cur.bytes) : null
  const facts = cur ? factRows(cur.probe, cur.bytes, cur.name) : []
  const hasAB = !!(plan?.before && plan?.after)
  const sideBySide = hasAB && plan?.sameShape === false
  const onFilters = advanced && shownTab === 'filters' && !!filterStill.still
  const waitingIds = jobs.filter(j => j.status === 'queued').map(j => j.id)
  const moveTo = (overId: string) => { const id = dragId.current; dragId.current = ''; const to = dropIndex(jobs, overId); if (id && id !== overId && to >= 0) api('move', id, to) }
  const img2 = opts.image
  const longSide = cur?.probe.video ? Math.max(cur.probe.video.width, cur.probe.video.height) : 0
  const subs = cur?.probe.subs || []
  const order = queueOrder(jobs)
  const live = jobs.filter(j => j.status === 'running' || j.status === 'queued').length
  const finished = jobs.length - live
  const presetId = isPic ? opts.image.preset : opts.preset
  const picked = [...status.presets, ...status.saved].find(p => p.id === presetId)
  const presetName = picked?.label || 'Custom'
  const presetHint = picked?.hint || (picked ? '' : 'your own settings from Advanced')

  return (
    <section className="@container space-y-4" aria-label="File shrinker" data-shrinker
      onDragOver={e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setOver(true) } }} onDragLeave={e => { if (e.currentTarget === e.target) setOver(false) }} onDrop={drop}>
      {head}

      {!drafts.length ? (
        <div className={'card grid place-items-center px-6 py-12 text-center transition-colors ' + (over ? 'border-accent' : '')} data-shrink-empty>
          <Upload size={24} className="text-faint" aria-hidden="true" />
          <h3 className="mt-3 text-section font-semibold">Drop a video or picture here</h3>
          <p className="mt-1 text-body text-dim max-w-[52ch]">Then press Convert. Sound files, many files and whole folders work too. You get a smaller copy; the original stays.</p>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            <button className="btn btn-accent" onClick={pick} disabled={adding}>{adding ? <Loader2 size={14} className="spin" aria-hidden="true" /> : <FilePlus2 size={14} aria-hidden="true" />} Pick files</button>
            <button className="btn" onClick={pickFolder} disabled={adding}><FolderPlus size={14} aria-hidden="true" /> Pick a folder</button>
            <AssetPicker types={['video', 'audio', 'image']} multiple label="From the Library" title="Pick files to shrink" className="btn" onPick={(as: Asset[]) => addFiles(as.map(x => x.file))} />
          </div>
          <p className="mt-4 text-caption text-faint">{status.caps.hardwareName ? 'Your graphics card can speed this up.' : 'This PC does the work with its processor. That is a little slower, the result is the same.'}</p>
        </div>
      ) : (
        <>
            {/* Presets first, like a converter: one click picks how small, and Convert does the rest. */}
            <div className="card p-4 space-y-3" data-shrink-presets>
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1"><h3 className="text-section font-semibold">Preset</h3><span className="text-caption text-dim" role="status">{presetName}{presetHint ? ': ' + presetHint : ''}</span></div>
              <div className="flex flex-wrap gap-x-6 gap-y-3">
                {allPresets.map(g => (
                  <div key={g.group} role="group" aria-label={g.group} className="min-w-0">
                    <div className="ui-caps pb-2">{g.group}</div>
                    <div className="flex flex-wrap gap-2">
                      {g.items.map(p => (
                        <span key={p.id} className="inline-flex items-center">
                          <button type="button" className="btn btn-sm" aria-pressed={p.id === presetId} title={p.hint} onClick={() => applyPreset(p)} data-preset={p.id}>{p.label}</button>
                          {g.group === 'Yours' && <button className="btn btn-sm btn-ghost btn-icon" aria-label={'Delete the preset ' + p.label} title="Delete this preset" onClick={() => deletePreset(p.id)}><Trash2 size={12} /></button>}
                        </span>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
            <div className="card overflow-hidden grid @2xl:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]" data-shrink-source>
              <div className="min-w-0 bg-black flex flex-col">
              <div className="flex-1 grid items-center"><div className="relative aspect-video w-full">
                {onFilters ? (
                  <>
                    {/* The edge of the new frame is outlined, so a crop is not mistaken for black bars. */}
                    <div className="absolute inset-0 flex items-center justify-center p-2"><img src={img(showOriginal && filterStill.still!.original ? filterStill.still!.original : filterStill.still!.file)} alt={showOriginal ? 'The same frame of the original' : 'A frame with these filters'} className="max-h-full max-w-full object-contain outline outline-1 outline-white/50" data-shrink-filter-still /></div>
                    <span className="absolute top-2 left-2 rounded bg-black/60 px-2 py-0.5 text-micro text-white">{showOriginal ? 'Original' : 'With these filters'}{isPic ? '' : ` · ${fmtTime(filterStill.still!.t, true)}`} · <span className="tabular-nums">{showOriginal ? `${cur?.probe.video?.width} x ${cur?.probe.video?.height}` : `${filterStill.still!.width} x ${filterStill.still!.height}`}</span></span>
                    {filterStill.busy && <Loader2 size={14} className="spin absolute top-2 right-2 text-white" aria-hidden="true" />}
                  </>
                ) : sideBySide ? (
                  <div className="absolute inset-0 grid grid-cols-2 gap-px">
                    {[{ f: plan!.before!, l: 'Original' }, { f: plan!.after!, l: 'Smaller copy' }].map(x => (
                      <div key={x.l} className="relative"><img src={img(x.f)} alt={x.l === 'Original' ? 'A frame of the original' : 'The same frame with these settings'} className="absolute inset-0 h-full w-full object-contain" /><span className="absolute top-2 left-2 rounded bg-black/60 px-2 py-0.5 text-micro text-white">{x.l}</span></div>
                    ))}
                  </div>
                ) : hasAB ? (
                  <>
                    <img src={img(plan!.after!)} alt="A frame with these settings" className="absolute inset-0 h-full w-full object-contain" />
                    <img src={img(plan!.before!)} alt="The same frame of the original" className="absolute inset-0 h-full w-full object-contain" style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }} />
                    <div className="absolute top-0 bottom-0 w-px bg-white/80 pointer-events-none" style={{ left: `${split}%` }} />
                    <span className="absolute top-2 left-2 rounded bg-black/60 px-2 py-0.5 text-micro text-white">Original</span>
                    <span className="absolute top-2 right-2 rounded bg-black/60 px-2 py-0.5 text-micro text-white">Smaller copy</span>
                  </>
                ) : cur?.poster ? <img src={img(cur.poster)} alt={cur.probe.kind === 'audio' ? 'The waveform of this file' : 'A frame of this file'} className="absolute inset-0 h-full w-full object-contain" />
                  : <div className="absolute inset-0 grid place-items-center text-caption text-white/60" role="status">Reading a frame</div>}
              </div>
              </div>
              {onFilters && (
                <div className="flex items-center gap-3 bg-surface border-t border-line px-4 py-2">
                  <span className="text-caption text-dim flex-1 min-w-0">{showOriginal ? 'The original, at the same moment' : 'A real frame through the filters the run will use'}</span>
                  <button className="btn btn-sm" aria-pressed={showOriginal} disabled={!filterStill.still?.original} onClick={() => setShowOriginal(x => !x)}>{showOriginal ? 'Show with filters' : 'Show the original'}</button>
                </div>
              )}
              {hasAB && !onFilters && !sideBySide && (
                <div className="flex items-center gap-3 bg-surface border-t border-line px-4 py-2">
                  <span className="text-caption text-dim shrink-0">{isPic ? 'Compare' : `Compare at ${fmtTime(plan!.stillAt ?? 0, true)}`}</span>
                  <input type="range" min={0} max={100} value={split} onChange={e => setSplit(Number(e.target.value))} aria-label="Move the line between the original and the smaller copy" className="min-w-0 flex-1 accent-[var(--color-accent)]" />
                </div>
              )}
              </div>
              <div className="min-w-0 p-4 space-y-3">
                {drafts.length > 1 ? (
                  <div className="flex flex-wrap gap-2" role="group" aria-label="Files to shrink">
                    {drafts.map(d => (
                      <span key={d.file} className="inline-flex items-center">
                        <button className="btn btn-sm max-w-[220px]" aria-pressed={d.file === cur?.file} onClick={() => setSel(d.file)} title={d.file}><span className="truncate">{d.name}</span></button>
                        <button className="btn btn-sm btn-ghost btn-icon" aria-label={'Take out ' + d.name} title="Take out of this batch" onClick={() => removeDraft(d.file)}><X size={12} /></button>
                      </span>
                    ))}
                  </div>
                ) : null}
                <div className="flex items-start gap-3">
                  <h3 className="min-w-0 flex-1 truncate text-section font-semibold" title={cur?.file}>{cur?.name}</h3>
                  {drafts.length === 1 && <button className="btn btn-sm btn-ghost" onClick={() => removeDraft(cur!.file)}><X size={12} aria-hidden="true" /> Take out</button>}
                </div>
                <dl className="grid grid-cols-2 gap-x-6 gap-y-2 @3xl:grid-cols-3" data-shrink-facts>
                  {facts.map(f => <div key={f.label} className="min-w-0"><dt className="ui-caps">{f.label}</dt><dd className="mt-0.5 text-body break-words">{f.value}</dd></div>)}
                </dl>
                <div className="flex flex-wrap gap-2 pt-1">
                  <button className="btn btn-sm" onClick={pick} disabled={adding}>{adding ? <Loader2 size={12} className="spin" aria-hidden="true" /> : <FilePlus2 size={12} aria-hidden="true" />} Add files</button>
                  <button className="btn btn-sm" onClick={pickFolder} disabled={adding}><FolderPlus size={12} aria-hidden="true" /> Add a folder</button>
                  <AssetPicker types={['video', 'audio', 'image']} multiple label="From the Library" title="Pick files to shrink" className="btn btn-sm" onPick={(as: Asset[]) => addFiles(as.map(x => x.file))} />
                </div>
              </div>
            </div>

          <div className="card z-10 flex flex-wrap items-center gap-4 p-4 [@media(min-height:780px)]:sticky [@media(min-height:780px)]:bottom-2" data-shrink-summary>
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline gap-2"><span className="ui-caps">Size after</span>{drafts.length > 1 && <span className="min-w-0 truncate text-caption text-faint">{cur?.name}</span>}</div>
              {plan && !plan.ok ? <p className="mt-1 text-body text-bad" role="alert">{plan.error}</p>
                : est ? <><div className="mt-0.5 text-heading font-semibold tracking-tight tabular-nums" data-shrink-estimate>{est.size}</div><p className="text-caption text-dim">{est.detail}</p></>
                  : <p className="mt-1 text-body text-dim flex items-center gap-2" role="status">{sizing && <Loader2 size={14} className="spin" aria-hidden="true" />}{sizing ? 'Encoding a few seconds of this file to estimate the size' : 'Working it out'}</p>}
              {plan?.ok && (
                <p className="mt-1 text-caption text-faint">
                  {[plan.encoderLabel, plan.width && plan.height ? `${plan.width} x ${plan.height}` : '', plan.videoKbps ? `${plan.videoKbps} kbps picture` : '', plan.audioKbps ? `${plan.audioKbps} kbps sound` : ''].filter(Boolean).join(' · ')}
                </p>
              )}
              {plan?.ok && plan.needsLook && sizing && <p className="mt-1 flex items-center gap-2 text-caption text-dim" role="status"><Loader2 size={12} className="spin" aria-hidden="true" />Looking at your video to pick the best picture size</p>}
              {plan?.ok && (plan.notes || []).map(n => <p key={n} className="mt-1 text-caption text-warn flex gap-2"><AlertCircle size={12} className="mt-0.5 shrink-0" aria-hidden="true" />{n}</p>)}
            </div>
            <button className="btn btn-accent btn-lg" onClick={start} disabled={!!plan && !plan.ok} data-shrink-start><Shrink size={16} aria-hidden="true" /> {drafts.length === 1 ? 'Convert' : `Convert ${drafts.length} files`}</button>
          </div>

          <details className="card group" open={advanced} onToggle={e => setAdvanced(e.currentTarget.open)} data-shrink-advanced>
            <summary className="flex cursor-pointer list-none items-center gap-2 p-4 text-section font-semibold [&::-webkit-details-marker]:hidden"><ChevronRight size={14} className="text-faint transition-transform group-open:rotate-90" aria-hidden="true" /> Advanced <span className="text-body font-normal text-faint">{isPic ? 'Format, quality, filters, name and folder' : 'Codec, sound, filters, trim, name and folder'}</span></summary>
            <div className="border-t border-line">
          <div className="@container p-4 min-w-0" data-shrink-settings>
            <Tabs value={shownTab} onValueChange={setTab}>
              <TabsList aria-label="Settings">
                {isPic ? <TabsTrigger value="picture">Picture</TabsTrigger> : <>
                  <TabsTrigger value="video">Video</TabsTrigger>
                  <TabsTrigger value="audio">Audio</TabsTrigger>
                </>}
                <TabsTrigger value="filters">Filters</TabsTrigger>
                {!isPic && <TabsTrigger value="trim">Trim</TabsTrigger>}
                <TabsTrigger value="output">Output</TabsTrigger>
              </TabsList>

              {isPic && (
                <TabsContent value="picture" className="mt-4 space-y-4" data-shrink-picture>
                  <Field label="Save as" hint={img2.format === 'avif' ? 'The smallest files. Old apps may not open it.' : img2.format === 'webp' ? 'Smaller than JPEG at the same look. Keeps see-through parts.' : img2.format === 'png' ? 'No loss at all. Best for screenshots and drawings.' : img2.format === 'jpeg' ? 'Opens anywhere. No see-through parts.' : 'Keeps the file type of each picture.'}>
                    <Segmented label="Picture format" value={img2.format} onValueChange={f => setImage({ format: f as ImageFormat })}
                      items={[{ value: 'same' as ImageFormat, label: 'Same type' }, ...Object.entries(status.imageFormats || {}).map(([k, l]) => ({ value: k as ImageFormat, label: l }))]} />
                  </Field>
                  {!(img2.format === 'png' || (img2.format === 'same' && cur?.probe.video?.codec === 'png')) ? (
                    <Field label="Quality">
                      <div className="flex flex-wrap items-center gap-3">
                        <span className="text-caption text-faint shrink-0">Smaller file</span>
                        <input type="range" min={1} max={100} step={1} value={img2.quality} onChange={e => setImage({ quality: Number(e.target.value) })} aria-label="Picture quality" className="min-w-32 flex-1 accent-[var(--color-accent)]" />
                        <span className="text-caption text-faint shrink-0">Better picture</span>
                        <span className="text-caption text-dim tabular-nums shrink-0 w-[36px] text-right">{img2.quality}</span>
                      </div>
                    </Field>
                  ) : (
                    <Field label="Colours" hint="Cutting a PNG down to 256 colours makes it much smaller. Fine for screenshots and drawings, not for photos.">
                      <label className="flex items-center gap-2 text-body text-dim"><Switch checked={img2.palette} onCheckedChange={x => setImage({ palette: x })} aria-label="Cut down to 256 colours" /> Cut down to 256 colours</label>
                    </Field>
                  )}
                  <Field label="Longest side">
                    <select className="input w-[232px]" value={img2.maxSide} aria-label="Longest side" onChange={e => setImage({ maxSide: Number(e.target.value) })}>
                      {(status.imageSides || [0]).filter(n => n === 0 || !longSide || n < longSide).map(n => <option key={n} value={n}>{n === 0 ? (longSide ? `Same size (${longSide} px)` : 'Same size') : `${n} px`}</option>)}
                    </select>
                  </Field>
                </TabsContent>
              )}

              <TabsContent value="filters" className="mt-4">
                {cur && <FiltersPanel draft={cur} opts={opts} plan={plan} still={filterStill} onLook={p => patchLook(cur.file, p)} onFilters={setFilters} />}
              </TabsContent>

              <TabsContent value="video" className="mt-4 space-y-4">
                {audioOnly ? (
                  <div className="flex flex-wrap items-center gap-3">
                    <p className="text-body text-dim flex-1 min-w-0">{cur?.probe.kind === 'audio' ? 'This is a sound file, so there is no picture to set.' : 'The picture is dropped and only the sound is kept.'}</p>
                    {cur?.probe.kind !== 'audio' && codecs[0] && <button className="btn btn-sm" onClick={() => setOpts(o => o && ({ ...o, preset: '', video: { ...o.video, codec: codecs[0] as any }, output: { ...o.output, container: 'mp4' } }))}>Keep the picture</button>}
                  </div>
                ) : (
                  <>
                    <Field label="Codec" hint={v.codec === 'h264' ? 'Plays everywhere.' : v.codec === 'hevc' ? 'Smaller than H.264 at the same quality. Plays on most newer devices.' : v.codec === 'av1' ? 'The smallest files. Older devices may not play it.' : 'For WebM on the web.'}>
                      <Segmented label="Video codec" value={v.codec} onValueChange={c => setOpts(o => o && ({ ...o, preset: '', video: { ...o.video, codec: c, quality: mapQuality(o.video.quality, status.quality[o.video.codec], status.quality[c]) } }))}
                        items={codecs.map(c => ({ value: c as any, label: CODEC_LABEL[c] || c }))} />
                    </Field>
                    <Field label="Encoder" hint={plan?.ok && plan.encoderLabel ? `Using ${plan.encoderLabel}.${hw ? '' : ' No graphics card encoder passed its test for this codec.'}` : undefined}>
                      <Segmented label="Encoder" value={hw ? v.encoder : 'software'} onValueChange={e => setVideo({ encoder: e })}
                        items={[{ value: 'software', label: 'Processor', title: 'Slower, smallest files' }, ...(hw ? [{ value: 'hardware' as const, label: 'Graphics card', title: 'Much faster, bigger files at the same quality' }] : [])]} />
                    </Field>
                    <Field label="Size by">
                      <Segmented label="How the size is set" value={v.mode} onValueChange={m => setVideo({ mode: m })}
                        items={[{ value: 'quality', label: 'Quality' }, { value: 'size', label: 'Size limit' }, { value: 'bitrate', label: 'Bitrate' }]} />
                      {v.mode === 'quality' && qr && (
                        <div className="flex flex-wrap items-center gap-3 pt-1">
                          <span className="text-caption text-faint shrink-0">Better picture</span>
                          <input type="range" min={qr.min} max={qr.max} step={1} value={v.quality} onChange={e => setVideo({ quality: Number(e.target.value) })} aria-label="Quality" aria-valuetext={`${qualityWord(v.quality, qr)}, ${v.quality}`} className="min-w-32 flex-1 accent-[var(--color-accent)]" />
                          <span className="text-caption text-faint shrink-0">Smaller file</span>
                          <span className="text-caption text-dim tabular-nums shrink-0 w-[104px] text-right">{qualityWord(v.quality, qr)} · {v.quality}</span>
                        </div>
                      )}
                      {v.mode === 'size' && (
                        <div className="flex flex-wrap items-center gap-2 pt-1">
                          <input type="number" className="input w-[96px] !min-h-7 tabular-nums" min={1} step={1} value={v.targetMB} aria-label="Size limit in megabytes" onChange={e => setVideo({ targetMB: Math.max(1, Number(e.target.value) || 1) })} />
                          <span className="text-body text-dim">MB</span>
                          {[10, 25, 50, 100, 500].map(n => <button key={n} className="btn btn-sm" aria-pressed={v.targetMB === n} onClick={() => setVideo({ targetMB: n })}>{n}</button>)}
                        </div>
                      )}
                      {v.mode === 'bitrate' && (
                        <div className="flex flex-wrap items-center gap-3 pt-1">
                          <input type="number" className="input w-[110px] tabular-nums" min={50} step={50} value={v.kbps} aria-label="Video bitrate in kbps" onChange={e => setVideo({ kbps: Math.max(50, Number(e.target.value) || 50) })} />
                          <span className="text-body text-dim">kbps</span>
                          <label className="flex items-center gap-2 text-body text-dim"><Switch checked={v.twoPass} onCheckedChange={c => setVideo({ twoPass: c })} aria-label="Two passes" /> Two passes</label>
                        </div>
                      )}
                    </Field>
                    <Field label="Picture size">
                      <div className="flex flex-wrap gap-2">
                        <select className="input w-[232px]" value={v.height} aria-label="Resolution" onChange={e => setVideo({ height: Number(e.target.value) })}>
                          {heightChoices(status.heights, cur?.probe || null).map(h => <option key={h.value} value={h.value}>{h.label}</option>)}
                        </select>
                        <select className="input w-[232px]" value={v.fps} aria-label="Frame rate" onChange={e => setVideo({ fps: Number(e.target.value) })}>
                          {status.fpsChoices.map(f => <option key={f} value={f}>{f === 0 ? `Same frame rate${cur?.probe.video?.fps ? ` (${Math.round(cur.probe.video.fps * 100) / 100} fps)` : ''}` : `${f} fps`}</option>)}
                        </select>
                      </div>
                    </Field>
                    <Field label="Speed" hint="Slower runs squeeze the file a little more at the same quality.">
                      <Segmented label="Encoding speed" value={v.speed} onValueChange={s => setVideo({ speed: s })} items={[{ value: 'fast', label: 'Fast' }, { value: 'balanced', label: 'Balanced' }, { value: 'small', label: 'Smallest file' }]} />
                    </Field>
                    {cur?.probe.video?.hdr && (
                      <Field label="HDR" hint={v.hdr === 'keep' ? (v.codec === 'hevc' || v.codec === 'av1' ? 'Kept as 10-bit HDR with its brightness numbers. Looks right on HDR screens only.' : 'HDR can only be kept in HEVC or AV1. Pick one of those under Codec.') : 'The bright HDR colours are mapped to normal ones, so the copy looks right on every screen.'}>
                        <Segmented label="HDR" value={v.hdr} onValueChange={h => setVideo({ hdr: h })} items={[{ value: 'sdr', label: 'Map to normal (SDR)' }, { value: 'keep', label: 'Keep HDR' }]} />
                      </Field>
                    )}
                  </>
                )}
              </TabsContent>

              <TabsContent value="audio" className="mt-4 space-y-4">
                {cur && !cur.probe.audio.length ? <p className="text-body text-dim">This file has no sound.</p> : (
                  <>
                    <Field label="Sound" hint={a.codec === 'copy' ? 'The sound is copied bit for bit. Nothing is lost and nothing is saved.' : a.codec === 'none' ? 'The copy will be silent.' : undefined}>
                      <Segmented label="Sound" value={a.codec} onValueChange={c => setAudio({ codec: c })}
                        items={[...Object.keys(status.caps.audio).filter(c => audioOnly || !cont || cont.audio.includes(c)).map(c => ({ value: c as any, label: AUDIO_LABEL[c] || c })),
                          ...(audioOnly ? [] : [{ value: 'copy' as const, label: 'Keep as it is' }, { value: 'none' as const, label: 'No sound' }])]} />
                    </Field>
                    {a.codec !== 'copy' && a.codec !== 'none' && (
                      <Field label="Bitrate" hint={plan?.ok && plan.audioKbps && plan.audioKbps < a.kbps ? `This size limit lowers it to ${plan.audioKbps} kbps for this file.` : undefined}>
                        <select className="input w-[160px]" value={a.kbps} aria-label="Audio bitrate" onChange={e => setAudio({ kbps: Number(e.target.value) })}>
                          {status.audioKbps.map(k => <option key={k} value={k}>{k} kbps</option>)}
                        </select>
                      </Field>
                    )}
                    {cur && cur.probe.audio.length > 1 && a.codec !== 'none' && (
                      <Field label="Tracks">
                        <select className="input w-full max-w-[420px]" value={String(a.track)} aria-label="Audio tracks" onChange={e => setAudio({ track: e.target.value === 'all' || e.target.value === 'first' ? e.target.value : Number(e.target.value) })}>
                          <option value="first">First track only</option>
                          {!audioOnly && <option value="all">All {cur.probe.audio.length} tracks</option>}
                          {cur.probe.audio.slice(1).map(t => <option key={t.index} value={t.index}>{trackLabel(t)}</option>)}
                        </select>
                      </Field>
                    )}
                    {a.codec !== 'none' && (
                      <>
                        <Field label="Channels" hint={a.mixdown !== 'source' ? 'Only ever fewer channels: a mono file stays mono.' : undefined}>
                          <Segmented label="Channels" value={a.mixdown} onValueChange={m => setAudio({ mixdown: m })} items={[{ value: 'source', label: 'As the file has them' }, { value: 'stereo', label: 'Stereo' }, { value: 'mono', label: 'Mono' }]} />
                        </Field>
                        <Field label="Loudness" hint={`Measures the sound first (EBU R128), then moves all of it to ${status.loudness?.I ?? -16} LUFS, the level most apps play at.${a.codec === 'copy' ? ' The sound is then made fresh, not copied.' : ''}`}>
                          <label className="flex items-center gap-2 text-body text-dim"><Switch checked={a.normalize} onCheckedChange={x => setAudio({ normalize: x })} aria-label="Even out the loudness" /> Even out the loudness</label>
                        </Field>
                      </>
                    )}
                  </>
                )}
              </TabsContent>

              <TabsContent value="trim" className="mt-4">
                {cur && <TrimPanel draft={cur} active={advanced && tab === 'trim'} onChange={t => patchDraft(cur.file, { trim: t })} />}
              </TabsContent>

              <TabsContent value="output" className="mt-4 space-y-4">
                {!audioOnly && !isPic && (
                  <Field label="File type" hint={opts.output.container === 'mp4' ? 'Plays everywhere.' : opts.output.container === 'mkv' ? 'Holds anything. Not every phone plays it.' : opts.output.container === 'webm' ? 'For the web. Needs VP9 or AV1 with Opus sound.' : 'For Apple apps and editors.'}>
                    <Segmented label="File type" value={opts.output.container} onValueChange={c => setOutput({ container: c })} items={Object.entries(status.containers).map(([id, c]) => ({ value: id, label: c.label }))} />
                  </Field>
                )}
                {!audioOnly && !isPic && subs.length > 0 && (
                  <Field label="Subtitles" hint={opts.subs.mode === 'burn' ? 'Drawn into the picture, so they always show and cannot be turned off.' : opts.subs.mode === 'keep' ? (opts.output.container === 'mkv' ? 'Every track is kept as it is.' : 'Text subtitles are kept as tracks you can turn on and off. Picture subtitles need MKV.') : 'The copy has no subtitles.'}>
                    <Segmented label="Subtitles" value={opts.subs.mode} onValueChange={m => setSubs({ mode: m })} items={[{ value: 'keep', label: 'Keep' }, { value: 'burn', label: 'Burn in' }, { value: 'drop', label: 'Leave out' }]} />
                    {opts.subs.mode === 'burn' && (
                      <select className="input w-full max-w-[420px]" value={opts.subs.track} aria-label="Subtitle track to burn in" onChange={e => setSubs({ track: Number(e.target.value) })}>
                        {subs.map(t => <option key={t.index} value={t.index} disabled={!t.text}>{subLabel(t)}{t.text ? '' : ' (cannot be burned in)'}</option>)}
                      </select>
                    )}
                  </Field>
                )}
                {!isPic && <Field label="Place" hint={opts.output.location === 'keep' ? 'The copy still says where it was filmed.' : 'Phones write where a video was filmed into the file. The copy leaves that out. Title and date stay.'}>
                  <label className="flex items-center gap-2 text-body text-dim"><Switch checked={opts.output.location !== 'keep'} onCheckedChange={x => setOutput({ location: x ? 'drop' : 'keep' }, false)} aria-label="Take out where it was filmed" /> Take out where it was filmed</label>
                </Field>}
                <Field label="Not smaller" hint={opts.output.skipBigger ? 'A file already under its size limit is left alone, and a copy that comes out no smaller is thrown away. A copy you changed (trim, crop, filters, sound) is always kept.' : 'A copy is always made, even when it comes out bigger.'}>
                  <label className="flex items-center gap-2 text-body text-dim"><Switch checked={opts.output.skipBigger} onCheckedChange={x => setOutput({ skipBigger: x }, false)} aria-label="Keep the original when the copy would not be smaller" /> Keep the original when the copy would not be smaller</label>
                </Field>
                <Field label="Folder">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="min-w-0 flex-1 truncate text-body text-dim" title={opts.output.dir || status.outDir}>{opts.output.dir || status.outDir}</span>
                    <button className="btn btn-sm" onClick={async () => { const r = await api('pickFolder'); if (r?.ok) setOutput({ dir: r.dir }, false) }}>Change</button>
                    {opts.output.dir && <button className="btn btn-sm btn-ghost" onClick={() => setOutput({ dir: '' }, false)}>Use the Shrunk folder</button>}
                  </div>
                </Field>
                {cur && (
                  <Field label="Name" hint={`Saved as ${plan?.ok && plan.outName ? plan.outName : ''}. A file that is already there is never written over.`}>
                    <input className="input w-full max-w-[420px]" value={cur.outName} maxLength={120} placeholder={plan?.ok && plan.outName ? plan.outName.replace(/\.[^.]+$/, '') : 'Name of the smaller copy'} aria-label="Name of the smaller copy" onChange={e => patchDraft(cur.file, { outName: e.target.value })} />
                  </Field>
                )}
              </TabsContent>
            </Tabs>
          </div>
              <div className="border-t border-line p-4">
                {naming == null ? <button className="btn btn-sm" onClick={() => setNaming('')}>Save these settings as a preset</button> : (
                  <form className="flex gap-2" onSubmit={e => { e.preventDefault(); savePreset() }}>
                    <input className="input min-w-0 flex-1" autoFocus value={naming} maxLength={40} placeholder="Preset name" aria-label="Preset name" onChange={e => setNaming(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') setNaming(null) }} />
                    <button className="btn" disabled={!naming.trim()}>Save</button>
                  </form>
                )}
              </div>
            </div>
          </details>
        </>
      )}

      {info && !err && <p className="text-caption text-dim" role="status">{info}</p>}
      {err && <p className="text-caption text-bad flex items-start gap-2" role="alert"><AlertCircle size={12} className="mt-0.5 shrink-0" aria-hidden="true" />{err}</p>}

      {jobs.length > 0 && (
        <div className="card overflow-hidden" data-shrink-queue>
          <div className="flex flex-wrap items-center gap-2 px-4 py-3 border-b border-line">
            <h3 className="text-section font-semibold flex-1">Queue <span className="font-normal text-faint">{live ? `${live} to go` : `${finished} finished`}</span></h3>
            {(live > 0 || paused) && <button className="btn btn-sm" aria-pressed={paused} onClick={() => api('pause', !paused)} title={paused ? 'Start the next file' : 'The file that is running finishes, then the queue waits'}>{paused ? <Play size={12} aria-hidden="true" /> : <Pause size={12} aria-hidden="true" />} {paused ? 'Go on' : 'Pause after this file'}</button>}
            {finished > 0 && <button className="btn btn-sm btn-ghost" onClick={() => api('clear')}>Clear finished</button>}
          </div>
          <ul className="divide-y divide-line/60 max-h-[560px] overflow-y-auto">{order.map(j => <QueueRow key={j.id} job={j} place={waitingIds.indexOf(j.id)} waiting={waitingIds.length} onDragStart={id => { dragId.current = id }} onDropOn={moveTo} />)}</ul>
          <p className="px-4 py-2 border-t border-line text-caption text-faint">{waitingIds.length > 1 ? 'Drag a waiting file to change the order. ' : ''}Finished copies are also in your Library. Clearing the list never deletes a file.</p>
        </div>
      )}
      <p className="text-caption text-faint">Everything runs on this PC. Nothing is uploaded.</p>
    </section>
  )
}
