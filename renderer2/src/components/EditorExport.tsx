// The Editor's export panel: pick a shape, a size, frames a second and a quality, then ffmpeg makes the
// file on this PC. Progress and the finished file are pushed from the main process; nothing here asks
// again and again. Every number shown for a finished video is read from the file itself.
import React, { useEffect, useState } from 'react'
import { AlertCircle, Check, FolderOpen, Loader2, Play, Trash2, X } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../design/ui/dialog'
import { Segmented } from '../design/ui/toggle-group'
import { SendTo } from './SendTo'
import { cc, type EditorExportJob, type EditorExportRecord, type EditorProject } from '../lib/api'
import { fileUrl } from '../lib/fileUrl'
import { projectLength } from '../lib/editorTimeline'
import { EXPORT_SHAPES, QUALITY_HINT, baseName, exportFacts, fmtClock, presetId, shapeOf, tookWord, whenWord } from '../lib/editorView'

const api = () => cc() as any
const FPS = [24, 25, 30, 50, 60]
const QUALITY = [{ id: 'best', label: 'Best' }, { id: 'good', label: 'Good' }, { id: 'small', label: 'Small file' }]

function ShapeIcon({ w, h }: { w: number; h: number }) {
  const k = 26 / Math.max(w, h)
  return <span className="grid h-8 w-8 place-items-center" aria-hidden="true"><span className="rounded border-2 border-current" style={{ width: Math.round(w * k), height: Math.round(h * k) }} /></span>
}

export function ExportRow({ x, onPlay, onSent }: { x: EditorExportRecord; onPlay: (x: EditorExportRecord) => void; onSent?: () => void }) {
  const [err, setErr] = useState('')
  return (
    <li className="flex items-center gap-3 py-2" data-export-row>
      <button type="button" disabled={x.missing} onClick={() => onPlay(x)} aria-label={'Play ' + baseName(x.outPath)} className="group relative grid h-14 w-14 shrink-0 place-items-center overflow-hidden rounded-lg bg-black focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-accent)]">
        {x.poster && <img src={fileUrl(x.poster)} alt="" draggable={false} className="h-full w-full object-contain" data-export-poster />}
        {!x.missing && <span className="absolute inset-0 hidden place-items-center bg-black/45 text-white group-hover:grid"><Play size={14} /></span>}
      </button>
      <div className="min-w-0 flex-1">
        <div className="truncate text-body font-medium text-ink" title={x.outPath}>{baseName(x.outPath)}</div>
        <div className="truncate text-caption text-faint">{x.missing ? 'This file was moved or deleted.' : exportFacts(x)}</div>
        <div className="truncate text-caption text-faint">{whenWord(x.at)}{err ? ' · ' + err : ''}</div>
      </div>
      <button type="button" className="btn btn-sm btn-ghost btn-icon" disabled={x.missing} title="Show in folder" aria-label={'Show ' + baseName(x.outPath) + ' in its folder'}
        onClick={async () => { const r = await api().editorExportReveal?.(x.id); setErr(r?.ok ? '' : r?.error || 'Could not open the folder.') }}><FolderOpen size={14} /></button>
      {!x.missing && <SendTo iconOnly className="btn btn-sm btn-ghost btn-icon" item={{ type: 'video', file: x.outPath, origin: 'Editor' }} exclude={['editor']} onSent={r => { if (r.ok) onSent?.() }} />}
      <button type="button" className="btn btn-sm btn-ghost btn-icon" title="Take off this list (the file stays)" aria-label={'Take ' + baseName(x.outPath) + ' off this list'} onClick={() => api().editorExportRemove?.(x.id)}><Trash2 size={14} /></button>
    </li>
  )
}

export function EditorExport({ project, open, onOpenChange, job, exports, onStart, onCancel }: {
  project: EditorProject; open: boolean; onOpenChange: (v: boolean) => void; job: EditorExportJob | null; exports: EditorExportRecord[]
  onStart: (o: { preset: string; fps: number; quality: string }) => Promise<string>; onCancel: () => void
}) {
  const [shape, setShape] = useState(() => shapeOf(project.width, project.height))
  const [big, setBig] = useState<'1080' | '4k'>('1080')
  const [fps, setFps] = useState(() => (FPS.includes(project.fps) ? project.fps : 30))
  const [quality, setQuality] = useState('good')
  const [err, setErr] = useState('')
  const [starting, setStarting] = useState(false)
  const [playing, setPlaying] = useState<EditorExportRecord | null>(null)
  useEffect(() => { if (open) { setShape(shapeOf(project.width, project.height)); setFps(FPS.includes(project.fps) ? project.fps : 30); setErr(''); setPlaying(null) } }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  const total = projectLength(project)
  const mine = job && job.projectId === project.id ? job : null
  const running = job?.status === 'running'
  const done = mine?.status === 'done' && mine.outPath ? exports.find(x => x.outPath === mine.outPath) || null : null
  const others = exports.filter(x => x !== done)
  const sh = EXPORT_SHAPES.find(s => s.id === shape) || EXPORT_SHAPES[0]
  const start = async () => {
    setErr(''); setStarting(true)
    const e = await onStart({ preset: presetId(shape, big === '4k'), fps, quality })
    setStarting(false); setErr(e)
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100vh-48px)] w-[min(680px,calc(100vw-32px))] overflow-y-auto" data-testid="editor-export-panel">
        <DialogTitle>Export</DialogTitle>
        <DialogDescription>Makes one video file on this PC. {fmtClock(total)} long. Nothing is posted or sent.</DialogDescription>

        <div className="mt-4 space-y-4">
          <div>
            <div className="field-label">Shape</div>
            <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3" role="group" aria-label="Shape">
              {EXPORT_SHAPES.map(s => (
                <button key={s.id} type="button" aria-pressed={shape === s.id} onClick={() => setShape(s.id)} data-shape={s.id}
                  className={'flex items-center gap-3 rounded-lg border px-3 py-2 text-left transition-colors ' + (shape === s.id ? 'border-[var(--color-ink)] bg-elevated text-ink' : 'border-line text-dim hover:border-line-strong')}>
                  <ShapeIcon w={s.w} h={s.h} />
                  <span className="min-w-0"><span className="block text-body font-semibold text-ink">{s.label} <span className="font-normal text-faint">{s.ratio}</span></span><span className="block truncate text-caption text-faint">{s.use}</span></span>
                </button>
              ))}
            </div>
          </div>
          <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
            <div>
              <div className="field-label">Size</div>
              <Segmented className="mt-2" label="Size" value={big} onValueChange={setBig} items={[{ value: '1080', label: '1080' }, { value: '4k', label: '4K' }]} />
            </div>
            <div>
              <div className="field-label">Frames a second</div>
              <Segmented className="mt-2" label="Frames a second" value={String(fps)} onValueChange={v => setFps(Number(v))} items={FPS.map(f => ({ value: String(f), label: String(f) }))} />
            </div>
            <div>
              <div className="field-label">Quality</div>
              <Segmented className="mt-2" label="Quality" value={quality} onValueChange={setQuality} items={QUALITY.map(q => ({ value: q.id, label: q.label }))} />
            </div>
          </div>
          <p className="text-caption text-faint" data-export-summary>
            {sh.label}, {big === '4k' ? (sh.w > sh.h ? '3840 x 2160' : sh.w === sh.h ? '2160 x 2160' : '2160 x 3840') : (sh.w > sh.h ? '1920 x 1080' : sh.w === sh.h ? '1080 x 1080' : '1080 x 1920')}, {fps} frames a second. {QUALITY_HINT[quality]} The sound is set to the loudness that video sites expect.
          </p>

          {running ? (
            <div className="rounded-lg border border-line p-3" role="status" data-export-running>
              <div className="flex items-center gap-2 text-caption text-ink"><Loader2 size={14} className="animate-spin" aria-hidden="true" /><span className="min-w-0 flex-1 truncate">Making {job!.project}: {job!.detail || 'starting'}</span><span className="tabular-nums text-dim">{Math.round(job!.pct || 0)}%</span>
                <button type="button" className="btn btn-sm" onClick={onCancel} data-testid="editor-export-cancel"><X size={14} /> Cancel</button></div>
              <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-elevated" aria-hidden="true"><div className="h-full rounded-full bg-accent transition-[width] duration-200" style={{ width: `${Math.max(2, Math.min(100, job!.pct || 0))}%` }} /></div>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              <button type="button" className="btn btn-accent" disabled={starting || total <= 0} onClick={start} data-testid="editor-export-start">{starting && <Loader2 size={14} className="animate-spin" />}Export video</button>
              {total <= 0 && <span className="text-caption text-faint">Put a clip on the Video lane first.</span>}
              {mine?.status === 'cancelled' && <span className="text-caption text-dim" role="status">Export cancelled. No file was left behind.</span>}
              {mine?.status === 'error' && <span className="flex items-center gap-2 text-caption text-bad" role="alert"><AlertCircle size={14} aria-hidden="true" />{mine.error || 'The export failed.'}</span>}
              {err && <span className="text-caption text-bad" role="alert">{err}</span>}
            </div>
          )}

          {done && (
            <div className="rounded-lg border border-line p-3" data-export-done>
              <div className="flex items-center gap-2 text-caption font-semibold text-ok"><Check size={14} aria-hidden="true" /> Done{mine?.tookMs ? ', ' + tookWord(mine.tookMs) : ''}</div>
              <ul><ExportRow x={done} onPlay={setPlaying} onSent={() => onOpenChange(false)} /></ul>
            </div>
          )}
          {playing && !playing.missing && (
            <div className="overflow-hidden rounded-lg bg-black" data-export-player>
              <video key={playing.outPath} src={fileUrl(playing.outPath)} controls autoPlay playsInline className="mx-auto max-h-[46vh] w-auto" />
            </div>
          )}
          {others.length > 0 && (
            <div>
              <div className="field-label">Videos you exported</div>
              <ul className="mt-2 divide-y divide-[var(--color-line)]" data-export-list>{others.slice(0, 12).map(x => <ExportRow key={x.id} x={x} onPlay={setPlaying} onSent={() => onOpenChange(false)} />)}</ul>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
