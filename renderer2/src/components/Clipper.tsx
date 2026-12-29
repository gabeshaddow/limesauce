// Clips: a long video or a link in, short clips out, all on this PC. This page only shows what the main process
// reports (clipper.cjs): one box to start, the steps while a video is read, then a wall of clips that play the way
// they will be saved. Nothing here polls; every change is pushed. Changing one clip is in ClipperEditor.tsx.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, Check, ChevronDown, Download, Film, FolderOpen, Link2, Loader2, MoreHorizontal, Pause, Pencil, Play, Plus, RotateCcw, Eraser, Redo2, Scissors, SlidersHorizontal, Trash2, Undo2, Upload, Volume2, X } from 'lucide-react'
import { AssetPicker } from './AssetPicker'
import { ClipperEditor } from './ClipperEditor'
import { ClipperShow, LookGallery } from './ClipLooks'
import { MyLooks, useMyLooks } from './ClipMyLooks'
import { RemoveRegion } from './RemoveRegion'
import { ClipStage, useScene } from './ClipStage'
import { PageHeader } from './ui'
import { SendTo, SendToItems } from './SendTo'
import { Switch } from '../design/ui/switch'
import { Segmented } from '../design/ui/toggle-group'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '../design/ui/dropdown-menu'
import { Popover, PopoverContent, PopoverTrigger } from '../design/ui/popover'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../design/ui/dialog'
import { type Asset } from '../lib/assets'
import { fileUrl } from '../lib/fileUrl'
import { onFileSent } from '../lib/sendFile'
import { HELPER_IDS, useWhenHelpersChange } from '../lib/helpers'
import {
  acceptsVideo, allNeeds, asNeed, batchLine, clipOrder, clipperApi as api, dropOrder, exportLine, exportOf, exportOrder, fmtClock, fmtLeft, isPicked, lengthId, LENGTHS, NEED_LINE, readPaste,
  scoreRows, scoreWord, sourceLine, stageSteps, stillNeeds, transcriptLine, rankLine, waitingLine,
  type Aspect, type CaptionId, type Clip, type ClipExport, type ClipperState, type ClipperStatus, type ClipProject, type FindSettings, type Need, type StartLook,
} from '../lib/clipper'

const bridge = () => (window as any).cc
/** Opens the setup window on what is missing, and comes back here after. */
export const getHelpers = (need: Need[]) => window.dispatchEvent(new CustomEvent('ls:get-helpers', { detail: { need, back: 'clips' } }))

function NeedLine({ need, status, waiting = [] }: { need: Need; status: ClipperStatus | null; waiting?: string[] }) {
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-elevated px-4 py-3" role="alert" data-clips-need={need}>
      <AlertCircle size={16} className="shrink-0 text-warn" aria-hidden="true" />
      <p className="min-w-0 flex-1 text-body">{NEED_LINE[need]}{waiting.length > 0 && <span className="block text-caption text-dim" data-clips-waiting>{waitingLine(waiting)}</span>}</p>
      <button className="btn btn-accent btn-sm" onClick={() => getHelpers(allNeeds(need, status))}><Download size={14} aria-hidden="true" /> Get helpers</button>
    </div>
  )
}

/** One export as a row: the list under the wall, for finished files and for anything that went wrong. */
function ExportRow({ job, onErase }: { job: ClipExport; onErase?(): void }) {
  const [msg, setMsg] = useState('')
  const act = (op: string) => api(op, job.id).then(r => setMsg(r?.ok ? '' : r?.error || 'That did not work.')).catch(e => setMsg(String(e?.message || e)))
  const done = job.status === 'done' && !job.missing && !!job.out, live = job.status === 'running' || job.status === 'queued'
  return (
    <li className="flex flex-wrap items-center gap-3 px-4 py-3" data-clip-export={job.status}>
      <div className="min-w-[13rem] flex-1">
        <div className="truncate text-body font-medium" title={job.out || job.title}>{job.status === 'done' && job.name ? job.name : job.title}</div>
        <div className={'text-caption tabular-nums ' + (job.status === 'failed' ? 'text-bad' : 'text-dim')}>
          {job.status === 'failed' ? job.error || 'This clip could not be made.' : job.status === 'cancelled' ? job.error || 'Stopped' : job.missing ? 'The file was moved or deleted.' : exportLine(job)}
        </div>
        {job.note && <div className="text-caption text-faint">{job.note}</div>}
        {msg && <div className="text-caption text-bad" role="alert">{msg}</div>}
      </div>
      <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
        {done && <>
          <button className="btn btn-sm" onClick={() => act('open')}><Play size={14} aria-hidden="true" /> Play</button>
          <button className="btn btn-sm btn-icon" title="Show in folder" aria-label={'Show ' + (job.name || job.title) + ' in its folder'} onClick={() => act('reveal')}><FolderOpen size={14} /></button>
          {onErase && <button className="btn btn-sm btn-icon" title="Remove something with AI" aria-label={'Remove something from ' + (job.name || job.title) + ' with AI'} onClick={onErase} data-clip-erase><Eraser size={14} /></button>}
          <SendTo item={{ type: 'video', file: job.out, title: job.name || job.title, origin: 'Clips' }} exclude={['clips']} />
        </>}
        {live && <button className="btn btn-sm" onClick={() => act('cancelExport')}><X size={14} aria-hidden="true" /> Stop</button>}
        {(job.status === 'failed' || job.status === 'cancelled') && <button className="btn btn-sm" onClick={() => act('retryExport')}><RotateCcw size={14} aria-hidden="true" /> Try again</button>}
        {!live && <button className="btn btn-sm btn-ghost btn-icon" title="Take off the list. The file stays." aria-label={'Take ' + job.title + ' off the list'} onClick={() => act('removeExport')}><Trash2 size={14} /></button>}
      </div>
    </li>
  )
}

/** The export of a clip, over its picture: a ring that fills up. */
function Ring({ percent }: { percent: number | null }) {
  const c = 2 * Math.PI * 26
  return (
    <div className="absolute inset-0 grid place-items-center bg-black/55" role="progressbar" aria-label="Saving this clip" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.floor(percent || 0)}>
      <svg viewBox="0 0 64 64" className={'h-20 w-20 -rotate-90 ' + (percent == null ? 'opacity-60' : '')} aria-hidden="true">
        <circle cx="32" cy="32" r="26" fill="none" stroke="rgba(255,255,255,.25)" strokeWidth="5" />
        <circle cx="32" cy="32" r="26" fill="none" stroke="var(--color-lime-400)" strokeWidth="5" strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - (percent || 0) / 100)} className="transition-[stroke-dashoffset] duration-300 motion-reduce:transition-none" />
      </svg>
      <span className="absolute text-body font-semibold text-white tabular-nums">{percent == null ? 'Next' : `${Math.floor(percent)}%`}</span>
    </div>
  )
}

function ClipCard({ project, clip, rank, job, playing, sound, onHover, onSound, onEdit, onExport, onRemove }: {
  project: ClipProject; clip: Clip; rank: number; job: ClipExport | null; playing: boolean; sound: boolean
  onHover(on: boolean): void; onSound(): void; onEdit(): void; onExport(): void; onRemove(): void
}) {
  const scene = useScene(project, clip)
  const [title, setTitle] = useState(clip.title), [why, setWhy] = useState(false)
  useEffect(() => { setTitle(clip.title) }, [clip.title])
  const saveTitle = () => { const t = title.trim(); if (!t) { setTitle(clip.title); return } if (t !== clip.title) void api('setClip', project.id, clip.id, { edit: { title: t } }) }
  const live = job && (job.status === 'running' || job.status === 'queued'), done = job?.status === 'done'
  const length = scene ? scene.duration : clip.duration
  return (
    <li className="group min-w-0" data-clip-card={clip.id}>
      <div className="relative aspect-[9/16] overflow-hidden rounded-2xl bg-black ring-1 ring-line" onMouseEnter={() => onHover(true)} onMouseLeave={() => onHover(false)}>
        <div className="absolute inset-0 grid place-items-center">
          <ClipStage project={project} clip={clip} scene={scene} playing={playing} muted={!sound} className={clip.edit.aspect === '9:16' ? 'h-full w-full' : 'w-full'} />
        </div>
        <button className="absolute inset-0 rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent" onClick={onSound} onFocus={() => onHover(true)} onBlur={() => onHover(false)}
          aria-label={sound ? 'Stop ' + clip.title : 'Play ' + clip.title + ' with sound'} aria-pressed={sound} data-clip-play />
        <button className="absolute left-2 top-2 flex items-baseline gap-1 rounded-lg bg-black/70 px-2 py-1 text-white" onClick={() => setWhy(w => !w)} aria-expanded={why} aria-label={`Score ${clip.score} out of 100, ${scoreWord(clip.score)}. Why?`} title="Why this score?">
          <span className="text-body font-semibold tabular-nums" style={{ color: clip.score >= 58 ? 'var(--color-lime-400)' : '#ffd84a' }}>{clip.score}</span><span className="text-caption text-white/80">{scoreWord(clip.score)}</span>
        </button>
        <span className="pointer-events-none absolute right-2 top-2 rounded-lg bg-black/70 px-2 py-1 text-caption font-medium text-white tabular-nums">{fmtClock(length)}</span>
        {!playing && !live && <span className="pointer-events-none absolute left-1/2 top-1/2 grid h-12 w-12 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-black/45 text-white opacity-0 transition-opacity group-hover:opacity-100 motion-reduce:transition-none"><Play size={20} className="ml-0.5" aria-hidden="true" /></span>}
        {playing && <span className="pointer-events-none absolute bottom-2 right-2 grid h-7 w-7 place-items-center rounded-full bg-black/60 text-white">{sound ? <Pause size={14} aria-hidden="true" /> : <Volume2 size={14} aria-hidden="true" />}</span>}
        {why && (
          <div className="absolute inset-x-2 top-11 space-y-2 rounded-xl bg-black/85 p-3 text-white" data-clip-why>
            {clip.reason && <p className="text-caption">{clip.reason}</p>}
            {scoreRows(clip).map(r => (
              <div key={r.id} title={r.source}>
                <div className="flex justify-between text-caption"><span>{r.label}</span><span className="tabular-nums">{r.value}</span></div>
                <div className="mt-0.5 h-1 rounded-full bg-white/20"><div className="h-full rounded-full bg-lime-400" style={{ width: `${r.value}%` }} /></div>
              </div>
            ))}
          </div>
        )}
        {live && <Ring percent={job.status === 'running' ? job.percent || 0 : null} />}
        {done && <span className="pointer-events-none absolute bottom-2 left-2 flex items-center gap-1 rounded-lg bg-lime-400 px-2 py-1 text-caption font-semibold text-black" data-clip-saved><Check size={12} strokeWidth={3} aria-hidden="true" /> Saved</span>}
      </div>
      <textarea className="mt-2 block w-full resize-none rounded-lg border border-transparent bg-transparent px-1 py-0.5 text-body font-semibold outline-none [field-sizing:content] hover:border-line focus:border-line-strong focus:bg-elevated" rows={1} maxLength={90} value={title}
        aria-label={`Title of clip ${rank}`} title="Click to change the title" spellCheck={false} onChange={e => setTitle(e.target.value.replace(/\n/g, ' '))} onBlur={saveTitle} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur() } if (e.key === 'Escape') { setTitle(clip.title); e.currentTarget.blur() } }} />
      <div className="mt-2 flex items-center gap-2">
        <button className="btn btn-sm flex-1" onClick={onEdit} data-clip-edit><Pencil size={14} aria-hidden="true" /> Edit</button>
        {live ? <button className="btn btn-sm flex-1" onClick={() => api('cancelExport', job.id)}><X size={14} aria-hidden="true" /> Stop</button>
          : done ? <button className="btn btn-sm flex-1" onClick={() => api('reveal', job.id)}><FolderOpen size={14} aria-hidden="true" /> Show file</button>
            : <button className="btn btn-sm flex-1" onClick={onExport} data-clip-export-one><Download size={14} aria-hidden="true" /> Save</button>}
        <DropdownMenu>
          <DropdownMenuTrigger asChild><button className="btn btn-sm btn-ghost btn-icon" aria-label={'More for ' + clip.title} data-clip-more><MoreHorizontal size={14} /></button></DropdownMenuTrigger>
          <DropdownMenuContent className="w-60" align="end">
            {done ? <>
              <DropdownMenuItem onSelect={() => { void api('open', job.id) }}><Play size={14} aria-hidden="true" /> Play the saved file</DropdownMenuItem>
              <DropdownMenuItem onSelect={onExport}><Download size={14} aria-hidden="true" /> Save it again</DropdownMenuItem>
              <DropdownMenuSeparator />
              <SendToItems item={{ type: 'video', file: job.out, title: job.name || clip.title, origin: 'Clips' }} exclude={['clips']} />
            </> : <DropdownMenuLabel>Save the clip to send it on</DropdownMenuLabel>}
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={onRemove}><Trash2 size={14} aria-hidden="true" /> Remove this clip</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {job?.status === 'failed' && <p className="mt-1 text-caption text-bad" role="alert">{job.error || 'This clip could not be made.'}</p>}
    </li>
  )
}

const SHAPES: { value: Aspect; label: string; title: string }[] = [{ value: '9:16', label: 'Tall', title: 'Tall, for TikTok, Reels and Shorts' }, { value: '1:1', label: 'Square', title: 'Square, for feeds' }, { value: '16:9', label: 'Wide', title: 'Wide, for YouTube' }]

/** One line of the reading steps, with a tick, a spinner or a dot. */
function Steps({ project }: { project: ClipProject }) {
  return (
    <ol className="space-y-2">
      {stageSteps(project).map(s => (
        <li key={s.label} className={'flex items-center gap-3 text-body ' + (s.state === 'now' ? 'font-medium text-ink' : s.state === 'done' ? 'text-dim' : 'text-faint')} aria-current={s.state === 'now' ? 'step' : undefined}>
          <span className={'grid h-5 w-5 shrink-0 place-items-center rounded-full ' + (s.state === 'done' ? 'bg-accent text-bg' : 'border border-line-strong')} aria-hidden="true">
            {s.state === 'done' ? <Check size={12} strokeWidth={3} /> : s.state === 'now' ? <Loader2 size={12} className="spin" /> : null}
          </span>{s.label}
        </li>
      ))}
    </ol>
  )
}

const HEADER = <PageHeader title="Clips" sub="Turn a long video into short ones." />

export function Clipper() {
  const [status, setStatus] = useState<ClipperStatus | null>(null)
  const [state, setState] = useState<ClipperState>({ projects: [], exports: [], paused: false })
  const [locked, setLocked] = useState(false)
  const [selId, setSelId] = useState('')
  const [fresh, setFresh] = useState(false)
  const [editing, setEditing] = useState('')
  const [find, setFind] = useState<FindSettings>({ minSeconds: 20, maxSeconds: 60, count: 8 })
  const [look, setLook] = useState<StartLook>({ aspect: '9:16', captions: 'pop', cut: false, showTitle: true })
  const [quality, setQuality] = useState('standard')
  const [text, setText] = useState('')
  const [drag, setDrag] = useState(false)
  const [adding, setAdding] = useState(false)
  const [err, setErr] = useState('')
  const [need, setNeed] = useState<Need | null>(null)
  const [waiting, setWaiting] = useState<string[]>([]) // videos given before the helper was here
  const retried = useRef(new Set<string>()) // each is tried by itself once, never in a circle
  const [hoverId, setHoverId] = useState('')
  const [soundId, setSoundId] = useState('')
  const [removed, setRemoved] = useState('')
  const [told, setTold] = useState('')
  const [eraser, setEraser] = useState(false), [erasing, setErasing] = useState<ClipExport | null>(null)
  const mineLooks = useMyLooks()
  const box = useRef<HTMLInputElement>(null)

  const ask = useCallback(() => api('status').then((s: any) => {
    if (s?.locked) { setLocked(true); return null }
    if (!s?.ok) { setErr(s?.error || 'The clip maker could not start.'); return null }
    setStatus(s); setState({ projects: s.projects || [], exports: s.exports || [], paused: !!s.paused, unsaved: !!s.unsaved })
    return s as ClipperStatus
  }).catch(e => { setErr(String(e?.message || e)); return null }), [])
  useEffect(() => {
    let live = true
    void ask().then(s => { if (live && s?.choices) { setFind(s.choices.find); setQuality(s.choices.export.quality) } })
    const off = bridge()?.onClipperChanged?.((s: ClipperState) => { if (live) setState(s) })
    // back from the setup window: what was missing may be here now
    const again = () => { if (live) void ask().then(s => { if (s) setNeed(null) }) }
    window.addEventListener('focus', again)
    return () => { live = false; off?.(); window.removeEventListener('focus', again) }
  }, [ask])
  // a helper came or went (the Get helpers window): look again, whichever way it changed
  useWhenHelpersChange(HELPER_IDS, () => { void ask().then(s => { if (s) setNeed(null) }) })

  // the strong way to remove something needs the picture tools; without them the box in the clip editor does it
  useEffect(() => { void bridge()?.videoRemove?.('info')?.then((r: any) => setEraser(!!r?.ok)).catch(() => {}) }, [])

  const settings = useMemo(() => ({ ...find, look }), [find, look])
  const took = (r: any) => {
    if (r?.ok) { setTold(r.already ? 'You already have clips from this video, so here they are. To get other ones, press the button with the sliders and pick a length.' : ''); setSelId(r.id); setFresh(false); setEditing(''); setText(''); setNeed(null); return true }
    const n = asNeed(r?.code)
    if (n) setNeed(n); else setErr(r?.locked ? 'Unlock LimeSauce first.' : r?.error || 'That video could not be added.')
    return false
  }
  const add = useCallback(async (file: string) => {
    setErr(''); setNeed(null)
    if (!acceptsVideo(file)) { setErr('That is not a video. Pick an MP4, MOV, MKV or WebM file.'); return }
    setAdding(true)
    try { const r = await api('add', file, settings); took(r); if (asNeed(r?.code) && !retried.current.has(file)) setWaiting(w => w.includes(file) ? w : [...w, file]) } catch (e: any) { setErr(String(e?.message || e)) } finally { setAdding(false) }
  }, [settings]) // eslint-disable-line react-hooks/exhaustive-deps
  // A video handed over by another tool ("Send to" in the Downloader) is added here. Reading it is the one thing that starts by itself, as dropping it would.
  const ready = !!status
  useEffect(() => (ready ? onFileSent('clips', f => { void add(f) }) : undefined), [ready, add])
  // the helper is here now: read what was waiting for it
  const canRead = !!status?.available && !!status?.speech?.ready
  useEffect(() => {
    if (!canRead || !waiting.length) return
    const files = waiting; setWaiting([]); files.forEach(f => retried.current.add(f))
    void (async () => { for (const f of files) await add(f) })()
  }, [canRead, waiting, add])
  const go = async () => {
    const p = readPaste(text)
    setErr(''); setNeed(null)
    if (p.kind === 'file') return add(p.value)
    if (p.kind === 'none') { setErr(p.value ? 'That is not a link to a video. Copy the link from your browser and paste it here.' : 'Paste a link first, or pick a video from this PC.'); box.current?.focus(); return }
    setAdding(true)
    try { took(await api('addLink', p.value, settings)) } catch (e: any) { setErr(String(e?.message || e)) } finally { setAdding(false) }
  }
  const findAgain = async () => { if (!project) return; setErr(''); const f = await api('pickFile'); if (!f?.ok) return; const r = await api('relink', project.id, f.file); if (!r?.ok) setErr(r?.error || 'That did not work.') }
  const pickFile = async () => { const r = await api('pickFile'); if (r?.ok) void add(r.file) }
  const onDrop = (e: DragEvent) => {
    e.preventDefault(); setDrag(false)
    // Every dropped video is taken, one after the other; they are read in a queue.
    const data = e.dataTransfer!, paths = [...(data.files || [])].map(f => bridge()?.pathForFile?.(f) || '').filter(Boolean)
    if (!paths.length) { const t = data.getData('text'); if (t) { setText(t); setFresh(true) } else setErr('That did not come through as a file. Pick it with the button instead.'); return }
    void (async () => { for (const p of dropOrder(paths)) await add(p) })()
  }

  // the whole window takes a dropped video, not only the part the cards cover
  const dropRef = useRef(onDrop); dropRef.current = onDrop
  useEffect(() => {
    const over = (e: DragEvent) => { if (e.dataTransfer?.types.some(t => t === 'Files' || t === 'text/uri-list')) { e.preventDefault(); setDrag(true) } }
    const leave = (e: DragEvent) => { if (!e.relatedTarget) setDrag(false) }
    const drop = (e: DragEvent) => { setDrag(false); if (!e.defaultPrevented && e.dataTransfer?.types.some(t => t === 'Files' || t === 'text/uri-list')) dropRef.current(e) }
    window.addEventListener('dragover', over); window.addEventListener('dragleave', leave); window.addEventListener('drop', drop)
    return () => { window.removeEventListener('dragover', over); window.removeEventListener('dragleave', leave); window.removeEventListener('drop', drop) }
  }, [])

  const stepRef = useRef<(again: boolean) => void>(() => {})
  useEffect(() => {
    if (editing) return // the clip editor has its own keys
    const key = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null, k = e.key.toLowerCase()
      if (!(e.ctrlKey || e.metaKey) || e.altKey || (k !== 'z' && k !== 'y') || (t && (/INPUT|TEXTAREA|SELECT/.test(t.tagName) || t.isContentEditable))) return
      e.preventDefault(); stepRef.current(k === 'y' || e.shiftKey)
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [editing])

  const project = useMemo(() => (fresh ? null : state.projects.find(p => p.id === selId) || state.projects[0] || null), [state.projects, selId, fresh])
  const clips = useMemo(() => (project ? clipOrder(project.clips) : []), [project])
  const editClip = project && editing ? project.clips.find(c => c.id === editing) || null : null
  useEffect(() => { setRemoved(''); setHoverId(''); setSoundId('') }, [project?.id, editing])

  if (locked) return <div className="space-y-6">{HEADER}<section className="card p-6 text-body text-dim">Unlock LimeSauce to make clips and see the ones you made.</section></div>
  if (!status) return <div className="space-y-6">{HEADER}<section className="card flex items-center gap-2 p-6 text-body text-dim" role="status">{err ? <><AlertCircle size={14} className="text-bad" aria-hidden="true" />{err}</> : <><Loader2 size={14} className="spin" aria-hidden="true" /> Opening Clips</>}</section></div>

  const choices = status.choices!, looks = choices.captions
  const showDir = looks[0]?.sample ? looks[0].sample.replace(/\/[^/]+$/, '') : null
  const missing: Need | null = need || (!status.available ? 'ffmpeg' : !status.speech?.ready ? 'speech' : null)
  const batch = project ? batchLine(state.exports, project.id) : null
  const working = !!project && (project.status === 'working' || project.status === 'queued')
  const playing = soundId || hoverId
  const doExport = async (ids: string[]) => {
    if (!project || !ids.length) return
    setErr('')
    const r = await api('export', project.id, ids, { quality, encoder: status.encoder?.hardware ? 'hardware' : 'software' })
    if (!r?.ok) setErr(r?.error || 'The clips could not be saved.')
  }
  const step = async (again: boolean) => { if (!project) return; setRemoved(''); setErr(''); const r = await api('undo', project.id, again).catch(() => null); if (!r?.ok) setErr(r?.error || 'That did not work.') }
  stepRef.current = again => { if (project?.status === 'ready' && (again ? project.redo : project.undo)) void step(again) }
  const toSave = clips.filter(c => { const j = exportOf(c, state.exports); return !j || j.status === 'failed' })
  const saveAll = () => doExport(toSave.map(c => c.id))
  const allLook = clips.length && clips.every(c => c.edit.captions === clips[0].edit.captions) ? clips[0].edit.captions : null
  const allCut = clips.length > 0 && clips.every(c => c.edit.cut), allHead = clips.length > 0 && clips.every(c => c.edit.showTitle)
  const changeAll = async (edit: Partial<Clip['edit']>) => { if (!project) return; const r = await api('setAll', project.id, edit); if (!r?.ok) setErr(r?.error || 'That did not work.') }
  const takeOff = async () => { if (!project) return; setErr(''); const r = await api('remove', project.id); if (r?.ok) { setSelId(''); setTold('') } else setErr(r?.error || 'That did not work.') }
  const pickLength = (id: string) => { const l = LENGTHS.find(x => x.id === id)!; return { ...find, minSeconds: l.min, maxSeconds: l.max } }
  const mine = project ? state.exports.filter(e => e.projectId === project.id) : []

  const startBox = (
    <div className="space-y-6" data-clips-start>
      <div className={'rounded-2xl border bg-surface p-4 transition-colors motion-reduce:transition-none @2xl:p-6 ' + (drag ? 'border-accent' : 'border-line')} data-clipper-drop>
        <form className="flex flex-wrap items-stretch gap-2" onSubmit={e => { e.preventDefault(); void go() }}>
          <label className="flex min-h-10 min-w-[240px] flex-1 items-center gap-3 rounded-lg border border-line-strong bg-bg px-4 focus-within:border-accent">
            <Link2 size={16} className="shrink-0 text-faint" aria-hidden="true" />
            <input ref={box} className="min-w-0 flex-1 bg-transparent text-body text-ink outline-none placeholder:text-faint" value={text} onChange={e => setText(e.target.value)} placeholder="Paste a video link" aria-label="Link to a long video" spellCheck={false} data-clips-link />
            {text && <button type="button" className="grid h-6 w-6 shrink-0 place-items-center rounded-lg text-faint hover:text-ink" onClick={() => { setText(''); box.current?.focus() }} aria-label="Clear the link" title="Clear the link"><X size={14} /></button>}
          </label>
          <button type="submit" className={`btn ${text.trim() ? 'btn-accent' : ''} btn-lg`} disabled={adding || !text.trim()} data-clips-go>{adding ? <Loader2 size={16} className="spin" aria-hidden="true" /> : <Scissors size={16} aria-hidden="true" />} Get clips</button>
        </form>
        <div className="my-4 flex items-center gap-3 text-caption text-faint" aria-hidden="true"><span className="h-px flex-1 bg-line" />or<span className="h-px flex-1 bg-line" /></div>
        <div className="flex flex-wrap items-center justify-center gap-2">
          <button className={`btn ${text.trim() ? '' : 'btn-accent'} btn-lg`} onClick={pickFile} disabled={adding} data-clipper-pick><Upload size={16} aria-hidden="true" /> Pick a video from this PC</button>
          <AssetPicker types={['video']} label="From my Library" title="Pick a long video to cut into clips" className="btn btn-lg" onPick={([a]: Asset[]) => { if (a) void add(a.file) }} />
          <span className="text-caption text-dim">You can also drop it anywhere on this page.</span>
        </div>
        {(missing || err) && <div className="mt-4">{missing ? <NeedLine need={missing} status={status} waiting={waiting} /> : <p className="flex items-start gap-2 text-body text-bad" role="alert"><AlertCircle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />{err}</p>}</div>}
        <div className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-3 border-t border-line pt-4">
          <div className="flex items-center gap-3"><span className="text-body text-dim">Shape</span><Segmented label="Shape" value={look.aspect || '9:16'} onValueChange={v => setLook(l => ({ ...l, aspect: v }))} items={SHAPES} /></div>
          <div className="flex items-center gap-3"><span className="text-body text-dim">Length</span><Segmented label="Length" value={lengthId(find)} onValueChange={v => setFind(pickLength(v))} items={LENGTHS.map(l => ({ value: l.id, label: l.label, title: l.hint }))} /></div>
          <label className="flex items-center gap-2 text-body text-dim"><Switch checked={!!look.showTitle} onCheckedChange={v => setLook(l => ({ ...l, showTitle: v }))} aria-label="Headline on top" /> Headline on top</label>
          <label className="flex items-center gap-2 text-body text-dim"><Switch checked={!!look.cut} onCheckedChange={v => setLook(l => ({ ...l, cut: v }))} aria-label="Cut the quiet parts" /> Cut the quiet parts</label>
        </div>
        {mineLooks.looks.length > 0 && <div className="mt-6"><h2 className="section-title mb-3">My looks</h2><MyLooks looks={mineLooks.looks} choices={choices} picked={l => isPicked(l, look, find)} onPick={l => { setLook({ ...l.look }); setFind(f => ({ ...f, ...l.find })) }} /></div>}
        <h2 className="section-title mb-3 mt-6">Pick how the words look</h2>
        <LookGallery looks={looks} value={look.captions || 'pop'} onPick={(id: CaptionId) => setLook(l => ({ ...l, captions: id }))} className="grid-cols-4 @2xl:grid-cols-6 @5xl:grid-cols-11" />
      </div>
      <ClipperShow dir={showDir} />
    </div>
  )

  // once a video is open the page is its clips: the big title and the words under it make room
  const editOpen = !!project && clips.some(c => c.id === editing)
  return (
    <section className="space-y-6" data-clipper>
      {project ? <h1 className="sr-only">Clips</h1> : HEADER}
      {state.unsaved && <div className="flex items-center gap-3 rounded-lg bg-elevated px-4 py-2 text-body" role="alert" data-clips-unsaved><AlertCircle size={14} className="shrink-0 text-warn" aria-hidden="true" /><span>Your last change could not be saved, so it would be gone after a restart. Make some room on your disk, then change anything to try again.</span></div>}
      {state.projects.length > 0 && !editOpen && (
        <div className="flex items-center gap-2 overflow-x-auto pb-1" role="group" aria-label="Your videos" data-clips-videos>
          <button className="btn h-10 shrink-0" aria-pressed={!project} onClick={() => { setFresh(true); setEditing(''); setErr(''); setTold('') }} data-clips-new><Plus size={14} aria-hidden="true" /> New video</button>
          {state.projects.map(p => (
            <button key={p.id} className={'flex h-10 max-w-[230px] shrink-0 items-center gap-2 rounded-lg border bg-surface pl-2 pr-3 text-caption ' + (project?.id === p.id ? 'border-accent text-ink' : 'border-line text-dim hover:text-ink')} aria-pressed={project?.id === p.id} title={p.name}
              onClick={() => { setSelId(p.id); setFresh(false); setEditing(''); setErr(''); setTold('') }}>
              <span className="grid h-8 w-12 shrink-0 place-items-center overflow-hidden rounded bg-black">{p.poster ? <img src={fileUrl(p.poster)} alt="" className="h-full w-full object-cover" /> : <Film size={14} className="text-white/60" aria-hidden="true" />}</span>
              <span className="truncate">{p.name}</span>{(p.status === 'working' || p.status === 'queued') && <Loader2 size={12} className="spin shrink-0" aria-label="Being read" />}
            </button>
          ))}
        </div>
      )}

      {!project ? startBox : editClip ? (
        <ClipperEditor project={project} clip={editClip} status={status} job={exportOf(editClip, state.exports)} index={clips.findIndex(c => c.id === editClip.id) + 1} total={clips.length}
          onClose={() => setEditing('')} onExport={() => doExport([editClip.id])} onStep={d => { const n = clips[clips.findIndex(c => c.id === editClip.id) + d]; if (n) setEditing(n.id) }} />
      ) : (
        <>
          {project.status === 'ready' && project.note && clips.length > 0 && <p className="text-body text-dim" role="status">{project.note}</p>}
          {told && project.status === 'ready' && <p className="text-body text-dim" role="status" data-clips-told>{told}</p>}
          {(missing || err) && (missing ? <NeedLine need={missing} status={status} waiting={waiting} /> : <p className="flex items-start gap-2 text-body text-bad" role="alert"><AlertCircle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />{err}</p>)}
          {project.status !== 'ready' && (
            <div className="grid overflow-hidden rounded-2xl border border-line bg-surface @3xl:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]" data-clipper-source={project.status}>
              <div className="relative aspect-video bg-black">
                {project.poster ? <img src={fileUrl(project.poster)} alt="A picture from this video" className={'absolute inset-0 h-full w-full object-contain ' + (working ? 'opacity-70' : '')} /> : <div className="absolute inset-0 grid place-items-center text-white/40"><Film size={32} aria-hidden="true" /></div>}
              </div>
              <div className="flex min-w-0 flex-col p-4">
                <h2 className="truncate text-heading font-semibold" title={project.link || project.file}>{project.name}</h2>
                {project.probe.duration > 0 && <p className="text-caption text-dim">{sourceLine(project)}</p>}
                {working ? (
                  <div className="mt-6 flex flex-1 flex-col" data-clipper-progress>
                    <Steps project={project} />
                    <div className="mt-6 h-2 overflow-hidden rounded-full bg-elevated" role="progressbar" aria-label={'Reading ' + project.name} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.floor(project.percent)}>
                      <div className="h-full rounded-full bg-accent transition-[width] duration-500 motion-reduce:transition-none" style={{ width: `${project.percent}%` }} />
                    </div>
                    <div className="mt-2 flex items-center gap-3">
                      <p className="min-w-0 flex-1 text-caption text-dim tabular-nums" role="status">{project.status === 'queued' ? 'Waiting for the video before it' : [`${Math.floor(project.percent)}%`, project.detail, fmtLeft(project.eta)].filter(Boolean).join(' · ')}</p>
                      <button className="btn btn-sm" onClick={() => api('cancel', project.id)} data-clipper-cancel><X size={14} aria-hidden="true" /> Stop</button>
                    </div>
                  </div>
                ) : (
                  <div className="mt-4 space-y-3">
                    {stillNeeds(asNeed(project.errorCode), status) ? <NeedLine need={asNeed(project.errorCode)!} status={status} />
                      : asNeed(project.errorCode) ? <p className="text-body text-dim" role="status">What was missing is on this PC now. Press Try again.</p>
                      : <p className={'flex items-start gap-2 text-body ' + (project.status === 'failed' ? 'text-bad' : 'text-dim')} role={project.status === 'failed' ? 'alert' : undefined}>{project.status === 'failed' && <AlertCircle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />}{project.error || 'Stopped.'}</p>}
                    <div className="flex gap-2">
                      <button className="btn btn-accent" onClick={() => void api('retry', project.id).then(r => { if (!r?.ok) { const n = asNeed(r?.code); if (n) setNeed(n); else setErr(r?.error || 'That did not work.') } })}><RotateCcw size={14} aria-hidden="true" /> Try again</button>
                      <button className="btn btn-ghost" onClick={() => void takeOff()}><Trash2 size={14} aria-hidden="true" /> Remove</button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {project.status === 'ready' && (
            <div className="sticky top-0 z-20 -mx-1 flex flex-wrap items-center gap-2 rounded-xl border border-line bg-surface/95 px-3 py-2 shadow-card backdrop-blur" data-clipper-bar>
              <div className="min-w-[200px] flex-1">
                <h2 className="truncate text-section font-semibold" title={project.name}>{clips.length === 1 ? '1 clip' : `${clips.length} clips`} <span className="text-body font-normal text-dim">from {project.name}</span></h2>
                {batch && <div className="mt-1 flex items-center gap-2" role="status" data-clips-batch><div className="h-1.5 w-40 overflow-hidden rounded-full bg-elevated"><div className="h-full rounded-full bg-accent transition-[width] duration-300 motion-reduce:transition-none" style={{ width: `${batch.percent}%` }} /></div><span className="text-caption text-dim">{batch.label}</span></div>}
              </div>
              {(!!project.undo || !!project.redo) && <div className="flex items-center"><button className="btn btn-icon btn-ghost" disabled={!project.undo} onClick={() => void step(false)} aria-label="Undo" title="Undo the last change to your clips" data-clips-undo-all><Undo2 size={16} /></button><button className="btn btn-icon btn-ghost" disabled={!project.redo} onClick={() => void step(true)} aria-label="Do it again" title="Do it again"><Redo2 size={16} /></button></div>}
              <Popover>
                <PopoverTrigger asChild><button className="btn" disabled={!clips.length} data-clips-looks><Pencil size={14} aria-hidden="true" /> Look of the words <ChevronDown size={12} aria-hidden="true" /></button></PopoverTrigger>
                <PopoverContent align="end" className="max-h-[75vh] w-[min(640px,92vw)] space-y-4 overflow-y-auto p-4">
                  <p className="text-caption text-dim">Changes every clip of this video.{mineLooks.looks.length === 0 && ' To keep a look for later, open a clip and press My looks.'}</p>
                  {mineLooks.looks.length > 0 && <div><p className="mb-2 text-body font-medium">My looks</p><MyLooks looks={mineLooks.looks} choices={choices} onPick={l => { void api('useLook', project.id, l.id).then(r => { if (r?.ok) setTold(`All ${r.count} clips have the look ${r.name} now.`); else setErr(r?.error || 'That did not work.') }) }} /></div>}
                  <LookGallery looks={looks} value={allLook} onPick={id => void changeAll({ captions: id })} className="grid-cols-6" />
                  <div className="flex flex-wrap gap-x-6 gap-y-2 border-t border-line pt-3">
                    <label className="flex items-center gap-2 text-body text-dim"><Switch checked={allHead} onCheckedChange={v => void changeAll({ showTitle: v })} aria-label="Headline on every clip" /> Headline on top</label>
                    <label className="flex items-center gap-2 text-body text-dim"><Switch checked={allCut} onCheckedChange={v => void changeAll({ cut: v })} aria-label="Cut the quiet parts of every clip" /> Cut the quiet parts</label>
                  </div>
                </PopoverContent>
              </Popover>
              <Popover>
                <PopoverTrigger asChild><button className="btn btn-icon" title="Length and quality" aria-label="Length and quality" data-clips-settings><SlidersHorizontal size={14} /></button></PopoverTrigger>
                <PopoverContent align="end" className="w-[330px] space-y-4 p-4">
                  <div><div className="mb-2 text-body font-medium">Find clips again</div>
                    <Segmented label="Length" value={lengthId(find)} onValueChange={v => setFind(pickLength(v))} items={LENGTHS.map(l => ({ value: l.id, label: l.label, title: l.hint }))} />
                    <button className="btn btn-sm mt-2" onClick={() => { void api('refind', project.id, find).then(r => { if (r?.ok) { setTold(''); setErr('') } else setErr(r?.error || 'That did not work.') }) }}><RotateCcw size={14} aria-hidden="true" /> Find again</button>
                    <p className="mt-2 text-caption text-dim">Takes a few seconds. Clips you changed stay.</p></div>
                  <div className="border-t border-line pt-3"><div className="mb-2 text-body font-medium">Picture quality</div>
                    <Segmented label="Picture quality" value={quality} onValueChange={setQuality} items={choices.qualities.map(q => ({ value: q.id, label: q.label }))} /></div>
                  <div className="space-y-1 border-t border-line pt-3 text-caption text-faint"><p>{transcriptLine(project.transcript)}</p><p>{rankLine(project)}</p></div>
                  <button className="btn btn-sm btn-ghost" onClick={() => void takeOff()} title="The video and your saved clips stay on this PC."><Trash2 size={14} aria-hidden="true" /> Take this video off the page</button>
                </PopoverContent>
              </Popover>
              {batch ? <button className="btn" onClick={() => api('cancelAll')}><X size={14} aria-hidden="true" /> Stop saving</button>
                : toSave.length ? <button className="btn btn-accent" onClick={saveAll} data-clipper-export><Download size={14} aria-hidden="true" /> {clips.length === 1 ? 'Save clip' : toSave.length === clips.length ? 'Save all clips' : `Save the other ${toSave.length}`}</button>
                  : clips.length > 0 && <button className="btn btn-accent" onClick={() => api('reveal')}><FolderOpen size={14} aria-hidden="true" /> Open the folder</button>}
            </div>
          )}

          {project.lost && <div className="flex flex-wrap items-center gap-3 rounded-lg bg-elevated px-4 py-2 text-body" role="alert" data-clips-lost><AlertCircle size={14} className="shrink-0 text-warn" aria-hidden="true" /><span className="min-w-0 flex-1">{project.name} was moved, renamed or deleted, so its clips cannot be played or saved. Your changes are safe.</span><button className="btn btn-sm" onClick={() => void findAgain()}>Show where it is</button></div>}
          {project.status === 'ready' && !project.lost && clips.length > 0 && clips.filter(c => c.sub && c.edit.captions !== 'none').length * 2 > clips.length && <div className="flex flex-wrap items-center gap-3 rounded-lg bg-elevated px-4 py-2 text-body" role="status" data-clips-sub><span className="min-w-0 flex-1">This video already has words in the picture, so there are two lines of words now.</span><button className="btn btn-sm" onClick={() => void changeAll({ captions: 'none' })}>Turn ours off</button></div>}

          {removed && <div className="flex items-center gap-3 rounded-lg bg-elevated px-4 py-2 text-body" role="status">Clip removed.<button className="btn btn-sm" onClick={() => api('putBack', project.id).then(() => setRemoved(''))} data-clips-undo>Put it back</button></div>}

          {clips.length > 0 ? (
            <ul className="grid grid-cols-[repeat(auto-fill,minmax(196px,1fr))] gap-x-4 gap-y-6" data-clipper-grid>
              {clips.map((c, i) => (
                <ClipCard key={c.id} project={project} clip={c} rank={i + 1} job={exportOf(c, state.exports)} playing={playing === c.id} sound={soundId === c.id}
                  onHover={on => setHoverId(h => (on ? c.id : h === c.id ? '' : h))} onSound={() => setSoundId(s => (s === c.id ? '' : c.id))}
                  onEdit={() => setEditing(c.id)} onExport={() => doExport([c.id])} onRemove={() => { void api('removeClip', project.id, c.id); setRemoved(c.id) }} />
              ))}
            </ul>
          ) : project.status === 'ready' && <p className="card p-6 text-body text-dim">{project.note || 'No clips were found in this video.'}</p>}

          {mine.length > 0 && project.status === 'ready' && (
            <details className="card overflow-hidden" data-clipper-queue open={mine.some(e => e.status === 'failed')}>
              <summary className="cursor-pointer px-4 py-3 text-body font-medium">Saved clips <span className="font-normal text-faint">{mine.filter(e => e.status === 'done').length}</span></summary>
              <ul className="max-h-[440px] divide-y divide-line/60 overflow-y-auto border-t border-line">{exportOrder(mine).map(e => <ExportRow key={e.id} job={e} onErase={eraser ? () => setErasing(e) : undefined} />)}</ul>
              <div className="flex flex-wrap items-center gap-2 border-t border-line px-4 py-2 text-caption text-faint"><span className="flex-1">They are also in your Library. Clearing this list never deletes a file.</span><button className="btn btn-sm btn-ghost" onClick={() => api('clearExports')}>Clear the list</button></div>
            </details>
          )}
        </>
      )}
      <Dialog open={!!erasing} onOpenChange={o => { if (!o) setErasing(null) }}>
        <DialogContent className="max-h-[88vh] w-[min(760px,calc(100vw-32px))] overflow-y-auto" data-clips-eraser>
          <DialogTitle>Remove something from this clip</DialogTitle>
          <DialogDescription>The AI paints what was behind it. This makes a new file and takes a while. To only cover a small logo, use Remove in the clip editor.</DialogDescription>
          {erasing?.out && <div className="mt-4"><RemoveRegion file={erasing.out} origin="Clips" /></div>}
        </DialogContent>
      </Dialog>
      {drag && project && <div className="pointer-events-none fixed inset-0 z-50 grid place-items-center bg-black/60" aria-hidden="true"><span className="rounded-2xl border-2 border-dashed border-accent bg-surface px-10 py-8 text-title font-semibold">Drop it to make clips</span></div>}
    </section>
  )
}
