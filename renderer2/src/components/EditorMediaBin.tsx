// The Editor's media bin: the files brought into this project. Each tile is a real frame of the file
// (cut by ffmpeg in the main process and cached), with its real length and size. Click a tile to put
// the file at the end of its lane, or drag it onto the timeline to place it where you want.
// The facts load once per file, when the tile first comes on screen.
import React, { useEffect, useRef, useState } from 'react'
import { AudioLines, FolderOpen, Loader2, Plus, X } from 'lucide-react'
import { AssetPicker } from './AssetPicker'
import { cc } from '../lib/api'
import { fileUrl } from '../lib/fileUrl'
import { baseName, fmtClock, mediaKind, sortDropped, type DropInfo } from '../lib/editorView'
import { MEDIA_DRAG_TYPE, setDragMedia } from '../lib/editorDrag'

const api = () => cc() as any
export interface BinFacts { state: 'loading' | 'ok' | 'bad'; poster: string | null; duration: number; w: number; h: number; video: boolean; audio: boolean; error?: string }
const cache = new Map<string, BinFacts>()
const waiters = new Map<string, Promise<BinFacts>>()
/** The facts of a file (a real frame, length, size), asked once and shared by every tile and the timeline. */
export function loadFacts(file: string): Promise<BinFacts> {
  const hit = cache.get(file); if (hit) return Promise.resolve(hit)
  let w = waiters.get(file)
  if (!w) {
    w = (api().editorPoster?.(file) ?? Promise.resolve(null)).then((r: any): BinFacts => {
      const f: BinFacts = r?.ok ? { state: 'ok', poster: r.poster || null, duration: r.duration || 0, w: r.w || 0, h: r.h || 0, video: !!r.video, audio: r.audio !== false } : { state: 'bad', poster: null, duration: 0, w: 0, h: 0, video: false, audio: false, error: r?.error || 'This file could not be read.' }
      cache.set(file, f); waiters.delete(file); return f
    }).catch((): BinFacts => { waiters.delete(file); return { state: 'bad', poster: null, duration: 0, w: 0, h: 0, video: false, audio: false, error: 'This file could not be read.' } })
    waiters.set(file, w!)
  }
  return w!
}
export const factsNow = (file: string) => cache.get(file) || null

function Tile({ file, uses, onAdd, onRemove }: { file: string; uses: number; onAdd: (info: DropInfo) => void; onRemove: (() => void) | null }) {
  const [facts, setFacts] = useState<BinFacts | null>(() => factsNow(file))
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (facts) return
    const el = ref.current; if (!el) return
    let dead = false
    const go = () => { void loadFacts(file).then(f => { if (!dead) setFacts(f) }) }
    if (typeof IntersectionObserver === 'undefined') { go(); return () => { dead = true } }
    const io = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) { io.disconnect(); go() } }, { rootMargin: '120px' })
    io.observe(el)
    return () => { dead = true; io.disconnect() }
  }, [file]) // eslint-disable-line react-hooks/exhaustive-deps
  const kind = mediaKind(file)
  const ok = facts?.state === 'ok'
  const info: DropInfo | null = ok ? { file, duration: facts!.duration, video: facts!.video, audio: facts!.audio } : null
  const name = baseName(file)
  return (
    <div ref={ref} className="group relative" data-bin-tile data-file={name}>
      <button type="button" disabled={!info} draggable={!!info} title={info ? `${name}. Click to add it at the end, or drag it onto the timeline.` : name}
        onClick={() => info && onAdd(info)}
        onDragStart={e => { if (!info) return; setDragMedia(info); e.dataTransfer.setData(MEDIA_DRAG_TYPE, file); e.dataTransfer.setData('text/plain', name); e.dataTransfer.effectAllowed = 'copy' }}
        onDragEnd={() => setDragMedia(null)}
        className="block w-full overflow-hidden rounded-lg border border-line bg-surface text-left transition-colors hover:border-line-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-accent)] disabled:cursor-default">
        <div className="relative grid aspect-video place-items-center bg-black">
          {ok && facts!.poster && <img src={fileUrl(facts!.poster)} alt={'A frame of ' + name} draggable={false} className="absolute inset-0 h-full w-full object-contain" data-bin-poster />}
          {ok && !facts!.poster && <AudioLines size={20} className="text-white/70" aria-label="Sound file" />}
          {!facts && <Loader2 size={14} className="animate-spin text-white/60" aria-label="Reading the file" />}
          {facts?.state === 'bad' && <span className="line-clamp-3 px-2 text-center text-caption text-white/80">{facts.error}</span>}
          {ok && <span className="absolute bottom-1 right-1 rounded bg-black/70 px-1 font-mono text-micro tabular-nums text-white">{kind === 'image' ? 'Picture' : fmtClock(facts!.duration)}</span>}
          {uses > 0 && <span className="absolute left-1 top-1 rounded bg-black/70 px-1 text-micro text-white" title="Times this file is on the timeline">on timeline{uses > 1 ? ` x${uses}` : ''}</span>}
          {info && <span className="absolute inset-0 hidden place-items-center bg-black/45 group-hover:grid" aria-hidden="true"><span className="grid h-8 w-8 place-items-center rounded-full bg-white text-black"><Plus size={16} /></span></span>}
        </div>
        <div className="px-2 py-2">
          <div className="truncate text-caption font-medium text-ink">{name}</div>
          <div className="truncate text-caption text-faint">{ok ? (facts!.video ? `${facts!.w} x ${facts!.h}${facts!.audio || kind === 'image' ? '' : ', no sound'}` : 'Sound') : kind === 'audio' ? 'Sound' : kind === 'image' ? 'Picture' : 'Video'}</div>
        </div>
      </button>
      {onRemove && <button type="button" onClick={onRemove} aria-label={'Take ' + name + ' out of the bin'} title="Take out of the bin (the file stays on this PC)"
        className="absolute right-1 top-1 grid h-6 w-6 place-items-center rounded-full bg-black/70 text-white opacity-0 hover:bg-black group-hover:opacity-100 focus-visible:opacity-100"><X size={12} /></button>}
    </div>
  )
}

export function EditorMediaBin({ files, usesOf, busy, onImport, onAddFiles, onRefused, onAdd, onRemove }: {
  files: string[]; usesOf: (file: string) => number; busy: boolean
  onImport: () => void; onAddFiles: (paths: string[]) => void; onRefused: (note: string) => void; onAdd: (info: DropInfo) => void; onRemove: (file: string) => void
}) {
  const [over, setOver] = useState(false)
  const drop = (e: React.DragEvent) => {
    setOver(false)
    if (!e.dataTransfer.types.includes('Files')) return
    e.preventDefault()
    const { good, note } = sortDropped([...(e.dataTransfer.files || [])].map(f => (window as any).cc?.pathForFile?.(f) || ''))
    onRefused(note)
    if (good.length) onAddFiles(good)
  }
  return (
    <aside className={'flex h-full min-h-0 flex-col rounded-[var(--radius-panel)] border bg-surface ' + (over ? 'border-accent' : 'border-line')} aria-label="Media" data-testid="editor-bin"
      onDragOver={e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setOver(true) } }} onDragLeave={e => { if (e.currentTarget === e.target) setOver(false) }} onDrop={drop}>
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-3 py-2">
        <h2 className="mr-auto w-full text-body xl:w-auto font-semibold text-ink">Media <span className="font-normal text-faint">{files.length || ''}</span></h2>
        <button type="button" className="btn btn-sm" onClick={onImport} disabled={busy} data-testid="editor-import">{busy ? <Loader2 size={12} className="animate-spin" /> : <FolderOpen size={12} />} Import</button>
        <AssetPicker types={['video', 'image', 'audio']} multiple label="My files" title="Pick videos, pictures or sounds" onPick={list => onAddFiles(list.map(a => a.file))} className="btn btn-sm btn-ghost" />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {files.length === 0 ? (
          <div className="grid h-full place-items-center px-4 text-center">
            <div>
              <p className="text-body font-medium text-ink">No media yet</p>
              <p className="mt-1 text-caption text-faint">Drop videos, pictures or sounds here, or press Import. Your files are never changed.</p>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            {files.map(f => <Tile key={f} file={f} uses={usesOf(f)} onAdd={onAdd} onRemove={usesOf(f) === 0 ? () => onRemove(f) : null} />)}
          </div>
        )}
      </div>
    </aside>
  )
}
