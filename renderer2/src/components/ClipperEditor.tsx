// Clips, changing one clip. The big picture plays exactly what will be saved. On the right: the words, the
// layout and the headline. Below: the strip of the video with two handles for where the clip starts and ends.
// Every change is kept on the clip by the main process; nothing is rendered until the clip is saved as a file.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, ArrowLeft, Bookmark, ChevronDown, ChevronLeft, ChevronRight, Copy, Download, FolderOpen, Keyboard, Loader2, Pause, Play, Redo2, ScanFace, Trash2, Undo2, Volume2, VolumeX, X } from 'lucide-react'
import { ClipStage, useScene, type StageHandle } from './ClipStage'
import { LayoutGallery, LookGallery } from './ClipLooks'
import { MyLooks, SaveLook, useMyLooks } from './ClipMyLooks'
import { ClipWipe } from './ClipWipe'
import { Segmented } from '../design/ui/toggle-group'
import { Switch } from '../design/ui/switch'
import { Popover, PopoverContent, PopoverTrigger } from '../design/ui/popover'
import { fileUrl } from '../lib/fileUrl'
import { toPlay } from '../lib/clipDraw'
import {
  clipperApi as api, dragFrame, dragTrim, fmtClock, roomy, scoreWord, timeAt, trimWindow, wordInside,
  type Aspect, type Clip, type ClipEdit, type ClipExport, type ClipperStatus, type ClipProject, type ClipScene, type FramePoint, type HideBox, type Word,
} from '../lib/clipper'

const COLOURS = [null, '#FFE14A', '#B6F23A', '#4DE1FF', '#FF5FA8', '#FF7A3C', '#A78BFF', '#FFFFFF']
const HIDDEN = '\u200B'

const KEYS: [string, string][] = [['Space', 'Play or pause'], ['Left, Right', 'One second back or on'], ['Shift + Left, Right', 'A tiny step'], ['I', 'The clip starts here'], ['O', 'The clip ends here'], ['N, B', 'Next clip, clip before'], ['Ctrl + Z', 'Undo'], ['Ctrl + Y', 'Do it again'], ['Ctrl + S', 'Save the clip'], ['Esc', 'All clips']]

function Block({ title, children, right }: { title: string; children: React.ReactNode; right?: React.ReactNode }) {
  return <section className="space-y-2"><div className="flex min-h-7 items-center gap-2"><h3 className="section-title flex-1">{title}</h3>{right}</div>{children}</section>
}

/** The words that are said. Click one to write it the way it should be. */
function WordList({ project, words, clip, now, onSeek, onFixed }: { project: ClipProject; words: Word[]; clip: Clip; now: number; onSeek(t: number): void; onFixed(): void }) {
  const [open, setOpen] = useState<number | null>(null), [text, setText] = useState(''), [every, setEvery] = useState(false), [err, setErr] = useState('')
  const list = words.filter(w => wordInside(w, clip.start, clip.end))
  const at = clip.start + now
  const start = (w: Word) => { setOpen(w.i); setText(w.w === HIDDEN ? '' : w.w); setEvery(false); setErr(''); onSeek(w.s - clip.start + 0.06) }
  const save = async (value: string) => {
    if (open == null) return
    const r = await api('fixWord', project.id, open, value, every)
    if (r?.ok) { setOpen(null); onFixed() } else setErr(r?.error || 'That word could not be changed.')
  }
  return (
    <div className="max-h-64 overflow-y-auto rounded-xl border border-line bg-bg p-3 leading-[2.1]" data-word-list>
      {list.length === 0 && <p className="text-body text-dim">Nobody speaks in this clip.</p>}
      {list.map(w => open === w.i ? (
        <form key={w.i} className="my-1 block rounded-lg border border-accent bg-surface p-3 leading-normal" onSubmit={e => { e.preventDefault(); void save(text) }} data-word-form>
          <div className="flex gap-2">
            <input autoFocus className="input min-w-0 flex-1" value={text} onChange={e => setText(e.target.value)} onFocus={e => e.target.select()} onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(null) } }} aria-label="Write the word the right way" maxLength={60} />
            <button className="btn btn-accent" type="submit">Fix it</button>
            <button className="btn btn-icon btn-ghost" type="button" onClick={() => setOpen(null)} aria-label="Leave it" title="Leave it"><X size={14} /></button>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
            <label className="flex items-center gap-2 text-caption text-dim"><Switch checked={every} onCheckedChange={setEvery} aria-label="Fix it everywhere in this video" /> Everywhere in this video</label>
            <button type="button" className="min-h-6 text-caption text-dim underline-offset-2 hover:text-ink hover:underline" onClick={() => void save('')}>Do not show this word</button>
          </div>
          {err && <p className="mt-1 text-caption text-bad" role="alert">{err}</p>}
        </form>
      ) : (
        <button key={w.i} type="button" onClick={() => start(w)} title="Click to fix this word"
          className={'mr-0.5 rounded px-1 py-0.5 text-body outline-none hover:bg-elevated focus-visible:ring-2 focus-visible:ring-accent ' + (at >= w.s && at < w.e + 0.05 ? 'bg-accent text-bg hover:bg-accent' : w.w === HIDDEN ? 'text-faint line-through' : 'text-ink')}>
          {w.w === HIDDEN ? 'hidden' : w.w}
        </button>
      ))}
    </div>
  )
}

/** The whole picture with a box for every part of the clip. Drag a box, or move it with the arrow keys. */
function FrameBoxes({ project, clip, scene, now, onTry, onSave }: { project: ClipProject; clip: Clip; scene: ClipScene; now: number; onTry(e: Partial<ClipEdit> | null): void; onSave(e: Partial<ClipEdit>): void }) {
  const box = useRef<HTMLDivElement>(null), drag = useRef<{ id: string; x: number; y: number; from: FramePoint; to?: Partial<ClipEdit> } | null>(null)
  const [pic, setPic] = useState(clip.poster), [held, setHeld] = useState('')
  const src = { w: scene.srcW, h: scene.srcH }, edit = scene.edit
  useEffect(() => { let live = true; void api('frame', project.id, clip.start + (now || scene.still), 960).then(r => { if (live && r?.ok) setPic(r.file) }); return () => { live = false } }, [project.id, clip.id, clip.start]) // eslint-disable-line react-hooks/exhaustive-deps
  const two = edit.reframe === 'stack' || edit.reframe === 'cam'
  const pointOf = (id: string): FramePoint => { const p = scene.view.parts.find(x => x.id === id)!; const z = id === 'b' && edit.b ? edit.b.zoom : edit.zoom; return { cx: (p.sx + p.sw / 2) / src.w, cy: (p.sy + p.sh / 2) / src.h, zoom: z } }
  const change = (id: string, to: FramePoint): Partial<ClipEdit> => (two ? (id === 'b' ? { b: to } : { ...to }) : { reframe: edit.reframe === 'square' ? 'square' : 'manual', ...to })
  const move = (id: string, from: FramePoint, dx: number, dy: number) => change(id, { ...from, ...dragFrame(from, scene.view.parts.find(x => x.id === id)!, src, dx, dy) })
  const names = two ? ['Top', 'Bottom'] : ['In the clip']
  if (edit.reframe === 'fit') return <p className="text-caption text-dim">The whole picture is in the clip, so there is nothing to move.</p>
  return (
    <div className="space-y-3">
      <div ref={box} className="relative select-none overflow-hidden rounded-xl bg-black" style={{ aspectRatio: `${src.w} / ${src.h}` }} data-frame-boxes>
        {pic && <img src={fileUrl(pic)} alt="The whole picture" draggable={false} className="absolute inset-0 h-full w-full opacity-55" />}
        {scene.view.parts.map((p, i) => (
          <div key={p.id} role="group" tabIndex={0} aria-label={`${names[i] || 'Part'}: drag, or move with the arrow keys`} data-frame-box={p.id}
            className={'absolute cursor-move touch-none overflow-hidden rounded border-2 outline-none focus-visible:ring-2 focus-visible:ring-white ' + (i ? 'border-[#4de1ff]' : 'border-lime-400') + (held === p.id ? ' z-10' : '')}
            style={{ left: `${(p.sx / src.w) * 100}%`, top: `${(p.sy / src.h) * 100}%`, width: `${(p.sw / src.w) * 100}%`, height: `${(p.sh / src.h) * 100}%` }}
            onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); drag.current = { id: p.id, x: e.clientX, y: e.clientY, from: pointOf(p.id) }; setHeld(p.id) }}
            onPointerMove={e => { const d = drag.current, r = box.current?.getBoundingClientRect(); if (!d || !r) return; d.to = move(d.id, d.from, (e.clientX - d.x) / r.width, (e.clientY - d.y) / r.height); onTry(d.to) }}
            onPointerUp={() => { const d = drag.current; drag.current = null; setHeld(''); if (d?.to) onSave(d.to) }} onPointerCancel={() => { drag.current = null; setHeld(''); onTry(null) }}
            onKeyDown={e => { const k = { ArrowLeft: [-0.02, 0], ArrowRight: [0.02, 0], ArrowUp: [0, -0.02], ArrowDown: [0, 0.02] }[e.key]; if (!k) return; e.preventDefault(); e.stopPropagation(); onSave(move(p.id, pointOf(p.id), k[0], k[1])) }}>
            {pic && <img src={fileUrl(pic)} alt="" draggable={false} className="pointer-events-none absolute max-w-none" style={{ width: `${(src.w / p.sw) * 100}%`, left: `${(-p.sx / p.sw) * 100}%`, top: `${(-p.sy / p.sh) * 100}%` }} />}
            <span className={'absolute left-1 top-1 rounded px-2 text-caption font-semibold text-black ' + (i ? 'bg-[#4de1ff]' : 'bg-lime-400')}>{names[i]}</span>
          </div>
        ))}
      </div>
      {scene.view.parts.map((p, i) => {
        const from = pointOf(p.id)
        return (
          <label key={p.id} className="flex items-center gap-3 text-caption text-dim"><span className="w-24 shrink-0">{two ? `${names[i]}, closer` : 'Closer'}</span>
            <input type="range" min={1} max={4} step={0.05} value={from.zoom} className="min-w-0 flex-1 accent-[var(--color-accent)]" aria-label={`${names[i]}: how close`}
              onChange={e => onTry(change(p.id, { ...from, zoom: Number(e.target.value) }))} onPointerUp={e => onSave(change(p.id, { ...from, zoom: Number(e.currentTarget.value) }))} onKeyUp={e => onSave(change(p.id, { ...from, zoom: Number(e.currentTarget.value) }))} />
          </label>
        )
      })}
    </div>
  )
}

/** The strip of the video under the clip, with a handle at each end. */
function TrimStrip({ project, clip, words, now, onSeek, onSave }: { project: ClipProject; clip: Clip; words: Word[]; now: number; onSeek(t: number): void; onSave(p: { start?: number; end?: number; free?: boolean }): void }) {
  const dur = project.probe.duration
  const win = useMemo(() => trimWindow(clip.start, clip.end, dur), [clip.id, clip.start, clip.end, dur])
  const [frames, setFrames] = useState<{ t: number; file: string }[]>([]), [range, setRange] = useState<{ start: number; end: number } | null>(null)
  const track = useRef<HTMLDivElement>(null), held = useRef<'start' | 'end' | null>(null)
  useEffect(() => { let live = true; void api('strip', project.id, win.from, win.to, 12).then(r => { if (live && r?.ok) setFrames(r.frames) }); return () => { live = false } }, [project.id, win.from, win.to])
  const a = range?.start ?? clip.start, b = range?.end ?? clip.end
  const pct = (t: number) => Math.min(100, Math.max(0, ((t - win.from) / (win.to - win.from)) * 100))
  const tAt = (e: React.PointerEvent) => { const r = track.current!.getBoundingClientRect(); return timeAt(e.clientX, r.left, r.width, win.from, win.to) }
  const moved = (e: React.PointerEvent) => { const k = held.current!, t = tAt(e); return dragTrim(k === 'start' ? t : a, k === 'end' ? t : b, k, words, dur, [1, 600], !e.altKey) }
  const up = (e: React.PointerEvent) => {
    const k = held.current; if (!k) return
    const r = moved(e); held.current = null; setRange(null)
    onSave(k === 'start' ? { start: r.start, free: !r.snapped } : { end: r.end, free: !r.snapped })
  }
  const key = (k: 'start' | 'end') => (e: React.KeyboardEvent) => {
    const d = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0; if (!d) return
    e.preventDefault(); e.stopPropagation()
    if (e.shiftKey) return onSave(k === 'start' ? { start: clip.start + d * 0.1, free: true } : { end: clip.end + d * 0.1, free: true })
    const edges = words.map(w => (k === 'start' ? w.in : w.out)), from = k === 'start' ? clip.start : clip.end
    const next = d > 0 ? edges.find(t => t > from + 0.05) : [...edges].reverse().find(t => t < from - 0.05)
    if (next != null) onSave(k === 'start' ? { start: next } : { end: next })
  }
  return (
    <section className="rounded-2xl border border-line bg-surface p-4" aria-label="Where the clip starts and ends">
      <div className="mb-2 flex flex-wrap items-center gap-2 text-caption text-dim tabular-nums"><span className="flex-1">Drag the green ends to make the clip longer or shorter.</span>
        <button className="btn btn-sm" disabled={clip.end - clip.start - now < 1 || now < 0.05} onClick={() => { onSave({ start: clip.start + now }); onSeek(0) }} title="Cut off what is before this moment (I)" data-trim-here="start">Start here</button><button className="btn btn-sm" disabled={now < 1} onClick={() => onSave({ end: clip.start + now })} title="Cut off what is after this moment (O)" data-trim-here="end">End here</button>
        <span>{fmtClock(a, true)} to {fmtClock(b, true)}</span></div>
      <div ref={track} className="relative h-16 touch-none select-none rounded-lg bg-black" onPointerDown={e => { if (!held.current) { const t = tAt(e); if (t >= clip.start && t <= clip.end) onSeek(t - clip.start) } }}
        onPointerMove={e => { if (held.current) { const r = moved(e); setRange({ start: r.start, end: r.end }) } }} onPointerUp={up} onPointerCancel={() => { held.current = null; setRange(null) }} data-editor-strip>
        <div className="absolute inset-0 flex overflow-hidden rounded-lg">{frames.map(f => <img key={f.t} src={fileUrl(f.file)} alt="" draggable={false} className="h-full min-w-0 flex-1 object-cover" />)}</div>
        <div className="pointer-events-none absolute inset-y-0 left-0 rounded-l-lg bg-black/70" style={{ width: `${pct(a)}%` }} />
        <div className="pointer-events-none absolute inset-y-0 right-0 rounded-r-lg bg-black/70" style={{ width: `${100 - pct(b)}%` }} />
        <div className="pointer-events-none absolute inset-y-0 border-y-[3px] border-lime-400" style={{ left: `${pct(a)}%`, width: `${pct(b) - pct(a)}%` }} />
        <div className="pointer-events-none absolute inset-y-0 w-0.5 bg-white" style={{ left: `${pct(clip.start + now)}%` }} />
        {(['start', 'end'] as const).map(k => (
          <div key={k} role="slider" tabIndex={0} aria-label={k === 'start' ? 'Start of the clip' : 'End of the clip'} aria-valuemin={0} aria-valuemax={Math.round(dur)} aria-valuenow={Math.round(k === 'start' ? a : b)} aria-valuetext={fmtClock(k === 'start' ? a : b, true)} title="Drag, or use the arrow keys. Hold Shift for tiny steps."
            className={'absolute inset-y-0 grid w-4 cursor-ew-resize place-items-center bg-lime-400 outline-none focus-visible:ring-2 focus-visible:ring-white ' + (k === 'start' ? 'rounded-l-lg' : 'rounded-r-lg')}
            style={{ left: `${pct(k === 'start' ? a : b)}%`, transform: k === 'start' ? 'translateX(-100%)' : undefined }} onKeyDown={key(k)} data-trim-handle={k}
            onPointerDown={e => { e.preventDefault(); e.stopPropagation(); e.currentTarget.focus(); track.current!.setPointerCapture(e.pointerId); held.current = k }}><span className="h-6 w-0.5 rounded bg-black/60" aria-hidden="true" /></div>
        ))}
      </div>
    </section>
  )
}

export function ClipperEditor({ project, clip, status, job, index, total, onClose, onExport, onStep }: {
  project: ClipProject; clip: Clip; status: ClipperStatus; job: ClipExport | null; index: number; total: number; onClose(): void; onExport(): void; onStep(d: 1 | -1): void
}) {
  const [tab, setTab] = useState<'words' | 'layout' | 'headline' | 'wipe'>('words')
  const [trying, setTrying] = useState<Partial<ClipEdit> | null>(null)
  const scene = useScene(project, clip, trying)
  const [words, setWords] = useState<Word[]>([]), [playing, setPlaying] = useState(false), [muted, setMuted] = useState(false), [now, setNow] = useState(0)
  const [buttons, setButtons] = useState(false), [err, setErr] = useState(''), [told, setTold] = useState(''), [busy, setBusy] = useState(false)
  const [title, setTitle] = useState(clip.edit.title)
  const mine = useMyLooks()
  const stage = useRef<StageHandle | null>(null), root = useRef<HTMLDivElement>(null)
  const choices = status.choices!, edit = scene?.edit || clip.edit
  const readWords = useCallback(() => { const w = trimWindow(clip.start, clip.end, project.probe.duration); void api('words', project.id, w.from, w.to).then(r => { if (r?.ok) setWords(r.words) }) }, [project.id, clip.id, clip.start, clip.end, project.probe.duration])
  useEffect(readWords, [readWords])
  useEffect(() => { setTitle(clip.edit.title) }, [clip.id, clip.edit.title])
  useEffect(() => { setPlaying(false); setNow(0); setTold(''); setErr(''); setTrying(null); root.current?.focus() }, [clip.id])
  const save = async (patch: Record<string, unknown>) => {
    setErr(''); setTold('')
    if (patch.start != null || patch.end != null || (patch.edit as { reframe?: string } | undefined)?.reframe) setBusy(true)
    const r = await api('setClip', project.id, clip.id, patch).catch(e => ({ ok: false, error: String(e?.message || e) }))
    setBusy(false); setTrying(null)
    if (!r?.ok) setErr(r?.error || 'That change was not saved.')
  }
  const setEdit = (e: Partial<ClipEdit> & { reframe?: string }) => save({ edit: e })
  const step = async (again: boolean) => {
    setErr(''); setTold(''); setTrying(null)
    const r = await api('undo', project.id, again).catch(() => null)
    if (!r?.ok) { setTold(r?.error || 'That did not work.'); return }
    if (r.words) readWords()
    if (r.clipId !== clip.id) setTold(again ? 'Done again, on your other clips too.' : 'Taken back, on your other clips too.')
  }
  const useLook = async (id: string, all: boolean) => { setErr(''); setBusy(true); const r = await api('useLook', project.id, id, all ? null : clip.id).catch(() => null); setBusy(false); if (r?.ok) setTold(all ? `All ${r.count} clips have the look ${r.name} now.` : `This clip has the look ${r.name} now.`); else setErr(r?.error || 'That did not work.') }
  const hideAll = async (hide: HideBox[]) => { const r = await api('setAll', project.id, { hide }); if (r?.ok) setTold(`It is gone from all ${r.count} clips.`); else setErr(r?.error || 'That did not work.') }
  const seek = (t: number) => { setPlaying(false); stage.current?.seek(t); setNow(t) }
  const all = async () => { const r = await api('applyAll', project.id, clip.id); setTold(r?.ok ? `The words, headline and shape now look the same on all ${r.count} clips.` : ''); if (!r?.ok) setErr(r?.error || 'That did not work.') }
  const live = job && (job.status === 'running' || job.status === 'queued'), done = job?.status === 'done'
  const seam = edit.reframe === 'stack' || edit.reframe === 'cam'

  /** The keys work wherever the focus is, also when the button that had it is off or gone now. */
  const keys = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement
    const k = e.key.toLowerCase(), typing = /TEXTAREA|SELECT/.test(t.tagName) || (t.tagName === 'INPUT' && (t as HTMLInputElement).type !== 'range'), len = clip.end - clip.start
    if (e.defaultPrevented || typing || e.altKey || t.closest?.('[role=dialog], [role=menu], [role=listbox]')) return // a menu or window on top has its own keys
    if (e.ctrlKey || e.metaKey) {
      if (k === 'z') { e.preventDefault(); void step(e.shiftKey) }
      else if (k === 'y') { e.preventDefault(); void step(true) }
      else if (k === 's') { e.preventDefault(); if (!live && !done) onExport() }
      return
    }
    if (e.key === ' ' && t.tagName !== 'BUTTON') { e.preventDefault(); setPlaying(p => !p) }
    else if (e.key === 'Escape') { e.preventDefault(); onClose() } // or the app would leave Clips as well
    else if (/^(radio|slider|tab)$/.test(t.getAttribute('role') || '') || t.tagName === 'INPUT') return // the arrows belong to it
    else if (k === 'arrowleft' || k === 'arrowright') { e.preventDefault(); seek(Math.min(len - 0.05, Math.max(0, now + (k === 'arrowleft' ? -1 : 1) * (e.shiftKey ? 0.1 : 1)))) }
    else if (k === 'i' && now > 0.05 && len - now >= 1) void save({ start: clip.start + now }).then(() => seek(0))
    else if (k === 'o' && now >= 1) void save({ end: clip.start + now })
    else if (k === 'n' && index < total) onStep(1)
    else if (k === 'b' && index > 1) onStep(-1)
  }
  const keysRef = useRef(keys); keysRef.current = keys
  useEffect(() => { const on = (e: KeyboardEvent) => keysRef.current(e); document.addEventListener('keydown', on); return () => document.removeEventListener('keydown', on) }, [])

  return (
    <div ref={root} tabIndex={-1} className="space-y-4 outline-none" data-clipper-editor={clip.id}>
      <div className="flex flex-wrap items-center gap-2">
        <button className="btn" onClick={onClose} data-editor-back><ArrowLeft size={14} aria-hidden="true" /> All clips</button>
        <div className="flex items-center gap-1"><button className="btn btn-icon btn-ghost" disabled={index <= 1} onClick={() => onStep(-1)} aria-label="The clip before" title="The clip before (B)"><ChevronLeft size={16} /></button><span className="text-caption text-dim tabular-nums">{index} of {total}</span><button className="btn btn-icon btn-ghost" disabled={index >= total} onClick={() => onStep(1)} aria-label="The next clip" title="The next clip (N)"><ChevronRight size={16} /></button></div>
        <h2 className="min-w-[160px] flex-1 truncate text-section font-semibold" title={clip.reason}>{clip.title} <span className="text-body font-normal text-dim">{clip.score}, {scoreWord(clip.score).toLowerCase()}</span></h2>
        <div className="flex items-center"><button className="btn btn-icon btn-ghost" disabled={!project.undo} onClick={() => void step(false)} aria-label="Undo" title="Undo (Ctrl + Z)" data-editor-undo><Undo2 size={16} /></button><button className="btn btn-icon btn-ghost" disabled={!project.redo} onClick={() => void step(true)} aria-label="Do it again" title="Do it again (Ctrl + Y)" data-editor-redo><Redo2 size={16} /></button>
          <Popover><PopoverTrigger asChild><button className="btn btn-icon btn-ghost" aria-label="Keys" title="Keys" data-editor-keys><Keyboard size={16} /></button></PopoverTrigger>
            <PopoverContent align="end" className="w-[330px] p-4"><dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-caption">{KEYS.map(([k, v]) => <React.Fragment key={k}><dt className="font-semibold">{k}</dt><dd className="text-dim">{v}</dd></React.Fragment>)}</dl></PopoverContent></Popover></div>
        <Popover><PopoverTrigger asChild><button className="btn" data-editor-looks><Bookmark size={14} aria-hidden="true" /> My looks <ChevronDown size={12} aria-hidden="true" /></button></PopoverTrigger>
          <PopoverContent align="end" className="max-h-[70vh] w-[min(520px,92vw)] space-y-4 overflow-y-auto p-4">
            <div><p className="mb-2 text-caption text-dim">Keep the words, colour, headline, layout and clip length of this clip.</p><SaveLook projectId={project.id} clipId={clip.id} /></div>
            {mine.err && <p className="text-caption text-bad" role="alert">{mine.err}</p>}
            {mine.looks.length > 0 && <div className="border-t border-line pt-3"><p className="mb-2 text-body font-medium">Put a look on this clip</p><MyLooks looks={mine.looks} choices={choices} clip={{ projectId: project.id, clipId: clip.id }} onPick={l => void useLook(l.id, false)} /></div>}
          </PopoverContent></Popover>
        {total > 1 && <button className="btn" onClick={() => void all()} title="Same words, headline style and shape on every clip. Titles and layouts stay their own." data-editor-all><Copy size={14} aria-hidden="true" /> Use this look on all</button>}
        {live ? <span className="btn pointer-events-none" role="status"><Loader2 size={14} className="spin" aria-hidden="true" /> {job.status === 'running' ? `Saving ${Math.floor(job.percent || 0)}%` : 'Next in line'}</span>
          : done ? <button className="btn" onClick={() => api('reveal', job.id)}><FolderOpen size={14} aria-hidden="true" /> Saved, show file</button> : null}
        {!live && !done && <button className="btn btn-accent" onClick={onExport} data-editor-export><Download size={14} aria-hidden="true" /> Save clip</button>}
      </div>
      {err && <p className="flex items-start gap-2 text-body text-bad" role="alert"><AlertCircle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />{err}</p>}
      {told && <p className="text-body text-ok" role="status">{told}</p>}

      <div className="grid gap-6 @3xl:grid-cols-[minmax(230px,auto)_minmax(0,1fr)]">
        <div className="min-w-0">
          <div className="mx-auto" style={{ width: edit.aspect === '9:16' ? 'min(100%, calc(max(52vh, 340px) * 9 / 16))' : 'min(100%, 40cqw)' }}>
            <button className="block w-full rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-accent" onClick={() => setPlaying(p => !p)} aria-label={playing ? 'Pause' : 'Play'} data-editor-stage>
              <ClipStage key={clip.id} project={project} clip={clip} scene={scene} playing={playing} muted={muted} buttons={buttons && edit.aspect === '9:16'} handle={stage} onTime={setNow} className="rounded-2xl" />
            </button>
            <div className="mt-2 flex items-center gap-2">
              <button className="btn btn-icon" onClick={() => setPlaying(p => !p)} aria-label={playing ? 'Pause' : 'Play'} title={playing ? 'Pause' : 'Play'}>{playing ? <Pause size={16} /> : <Play size={16} />}</button>
              <button className="btn btn-icon btn-ghost" onClick={() => setMuted(m => !m)} aria-label={muted ? 'Sound on' : 'Sound off'} title={muted ? 'Sound on' : 'Sound off'}>{muted ? <VolumeX size={16} /> : <Volume2 size={16} />}</button>
              <span className="flex-1 text-right text-caption text-dim tabular-nums">{fmtClock(scene ? toPlay(now, scene.keep) : now)} / {fmtClock(scene?.duration ?? clip.duration)}{busy && <Loader2 size={12} className="spin ml-2 inline" aria-label="Saving" />}</span>
            </div>
            {edit.aspect === '9:16' && <label className="mt-2 flex items-center gap-2 text-caption text-dim"><Switch checked={buttons} onCheckedChange={setButtons} aria-label="Show the phone buttons" /> Show the phone's buttons</label>}
          </div>
        </div>

        <div className="relative min-w-0 @3xl:min-h-[440px]"><div className="space-y-6 rounded-2xl border border-line bg-surface p-4 @3xl:absolute @3xl:inset-0 @3xl:overflow-y-auto @4xl:p-4">
          <Segmented label="What to change" value={tab} onValueChange={v => { setTab(v); setTrying(null) }} items={[{ value: 'words', label: 'Words' }, { value: 'layout', label: 'Layout' }, { value: 'headline', label: 'Headline' }, { value: 'wipe', label: 'Remove', title: 'Remove a logo or words from the picture' }]} />

          {tab === 'words' && <>
            {clip.sub && edit.captions !== 'none' && <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line bg-bg p-3" data-clip-sub><p className="min-w-0 flex-1 text-body">This video already has words in the picture.</p><button className="btn btn-sm" onClick={() => void setEdit({ captions: 'none' })}>Turn ours off</button>{!!scene?.text.length && <button className="btn btn-sm" onClick={() => void setEdit({ hide: [...(edit.hide || []), ...scene.text.filter(t => t.x2 - t.x1 > 0.2 && Math.abs((t.x1 + t.x2) / 2 - 0.5) < 0.08).map(roomy)] })}>Remove the old ones</button>}</div>}
            {edit.captions !== 'none' && <Block title="Fix a word" right={<span className="text-caption text-dim">Click a wrong word</span>}>
                <WordList project={project} words={words} clip={clip} now={now} onSeek={seek} onFixed={readWords} />
              </Block>}
            <Block title="Look"><LookGallery looks={choices.captions} value={edit.captions} onPick={id => void setEdit({ captions: id })} className="grid-cols-4 @4xl:grid-cols-6 @5xl:grid-cols-8" /></Block>
            {edit.captions !== 'none' && <>
              <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
                <div className="flex items-center gap-3"><span className="text-body text-dim">Size</span><Segmented label="Size of the words" value={edit.capSize} onValueChange={v => void setEdit({ capSize: v })} items={[{ value: 's', label: 'Small' }, { value: 'm', label: 'Medium' }, { value: 'l', label: 'Big' }]} /></div>
                <div className="flex items-center gap-2" role="radiogroup" aria-label="Colour of the words"><span className="mr-1 text-body text-dim">Colour</span>
                  {COLOURS.map(c => <button key={c || 'own'} role="radio" aria-checked={edit.color === c} aria-label={c ? 'Colour ' + c : 'The colour of this look'} title={c ? undefined : 'The colour of this look'} onClick={() => void setEdit({ color: c })}
                    className={'grid h-7 w-7 place-items-center rounded-full border ' + (edit.color === c ? 'border-accent ring-2 ring-accent' : 'border-line-strong')} style={{ background: c || choices.captions.find(l => l.id === edit.captions)?.hi || choices.captions.find(l => l.id === edit.captions)?.fill }}>{!c && <span className="text-micro font-semibold text-black">auto</span>}</button>)}</div>
              </div>
              <label className="flex items-center gap-3 text-body text-dim"><span className="w-28 shrink-0">Higher or lower</span>
                <input type="range" min={0.1} max={0.92} step={0.01} className="min-w-0 flex-1 accent-[var(--color-accent)]" aria-label="Higher or lower" value={edit.capY ?? scene?.capY ?? 0.6}
                  onChange={e => setTrying({ capY: Number(e.target.value) })} onPointerUp={e => void setEdit({ capY: Number(e.currentTarget.value) })} onKeyUp={e => void setEdit({ capY: Number(e.currentTarget.value) })} />
                <button className="btn btn-sm btn-ghost" disabled={edit.capY == null} onClick={() => void setEdit({ capY: null })}>Reset</button></label>
            </>}
          </>}

          {tab === 'layout' && <>
            <Block title="Layout" right={scene?.people === 0 ? <span className="text-caption text-dim">No face was found in this clip</span> : undefined}><LayoutGallery layouts={choices.layouts} value={edit.reframe} onPick={id => void setEdit({ reframe: id })} className="grid-cols-5" />
              {!status.faces?.ready && edit.reframe !== 'fit' && <p className="text-body text-dim" data-clip-no-faces>LimeSauce cannot look for faces right now. Drag the frame below onto the person.</p>}</Block>
            <div className="flex flex-wrap items-center gap-3"><span className="text-body text-dim">Shape</span><Segmented label="Shape" value={edit.aspect} onValueChange={(v: Aspect) => void setEdit({ aspect: v })} items={[{ value: '9:16', label: 'Tall' }, { value: '1:1', label: 'Square' }, { value: '16:9', label: 'Wide' }]} /></div>
            <Block title={seam ? 'What each half shows' : 'What the clip shows'} right={edit.reframe === 'manual' && (scene?.people || 0) > 0 ? <button className="btn btn-sm" onClick={() => void setEdit({ reframe: 'face' })}><ScanFace size={14} aria-hidden="true" /> Follow the face again</button> : undefined}>
              {scene && <FrameBoxes project={project} clip={clip} scene={scene} now={now} onTry={setTrying} onSave={e => void setEdit(e)} />}
            </Block>
            {scene?.small && <p className="text-caption text-dim">This video is small, so the clip is made a little bigger to fill the phone.</p>}
          </>}

          {tab === 'headline' && <>
            <Block title="Headline" right={<Switch checked={edit.showTitle} onCheckedChange={v => void setEdit({ showTitle: v })} aria-label="Show the headline" />}>
              <textarea className="input w-full resize-none !py-2" style={{ height: 'auto' }} rows={2} maxLength={90} value={title} aria-label="Headline" onChange={e => { const t = e.target.value.replace(/\n/g, ' '); setTitle(t); setTrying({ title: t, showTitle: true }) }}
                onBlur={() => { if (title.trim() !== clip.edit.title) void setEdit({ title: title.trim(), showTitle: !!title.trim() }); else setTrying(null) }} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur() } }} data-editor-title />
              {!!scene?.ideas.length && <div className="space-y-2"><p className="text-caption text-dim">Also said in this clip</p><div className="flex flex-wrap gap-2">{scene.ideas.map(t => <button key={t} className="rounded-lg border border-line bg-bg px-3 py-2 text-left text-caption hover:border-line-strong" onClick={() => void setEdit({ title: t, showTitle: true })}>{t}</button>)}</div></div>}
            </Block>
            <Block title="Style"><div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Headline style">
              {choices.headlines.map(h => <button key={h.id} role="radio" aria-checked={edit.titleLook === h.id} onClick={() => void setEdit({ titleLook: h.id, showTitle: true })}
                className={'grid h-14 min-w-28 place-items-center rounded-xl bg-[#4b4f58] px-3 ' + (edit.titleLook === h.id ? 'ring-[3px] ring-accent' : 'ring-1 ring-line hover:ring-line-strong')}><span className="rounded px-2 py-0.5 text-caption font-bold" style={{ color: h.fill, background: h.box || undefined, textShadow: h.box ? undefined : '0 0 3px #000, 0 0 2px #000' }}>{h.label}</span></button>)}
            </div></Block>
            <div className="flex items-center gap-3"><span className="text-body text-dim">Show it</span><Segmented label="How long the headline shows" value={edit.titleFor} onValueChange={v => void setEdit({ titleFor: v })} items={[{ value: 'all', label: 'The whole time' }, { value: 'start', label: 'First 4 seconds' }]} /></div>
          </>}

          {tab === 'wipe' && <Block title="Remove a logo or words">{scene && <ClipWipe project={project} clip={clip} scene={scene} now={now} total={total} onTry={h => setTrying(h ? { hide: h } : null)} onSave={h => void setEdit({ hide: h })} onAll={h => void hideAll(h)} />}</Block>}

          <div className="flex flex-wrap items-center gap-3 border-t border-line pt-4">
            <label className="flex flex-1 items-center gap-2 text-body text-dim"><Switch checked={edit.cut} onCheckedChange={v => void setEdit({ cut: v })} aria-label="Cut the quiet parts" /> Cut the quiet parts</label>
            <button className="btn btn-sm btn-ghost" onClick={() => { onClose(); void api('removeClip', project.id, clip.id) }}><Trash2 size={14} aria-hidden="true" /> Remove this clip</button>
          </div>
        </div></div>
      </div>
      <TrimStrip project={project} clip={clip} words={words} now={now} onSeek={seek} onSave={p => void save(p)} />
    </div>
  )
}
