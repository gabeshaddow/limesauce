// Full-size viewer for stills and clips: fit or 100%, wheel and
// +/- zoom, arrow keys between items, Esc to close, Download (copies into
// Downloads/Mission Control/Saved), Show file, and Use this. Videos play at
// full size with native controls. No animation, so reduced motion is respected.
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Download, FolderOpen, Check, X, ZoomIn, ZoomOut } from 'lucide-react'
import { createPortal } from 'react-dom'
import { cc } from '../lib/api'

export interface LightboxItem {
  /** URL the renderer can load (file:/// or the ComfyUI /view URL). */
  src: string
  kind: 'image' | 'video'
  /** File on disk when known (Download and Show file need it, or a ComfyUI URL main can resolve). */
  path?: string
  label?: string
  detail?: string
}

export function Lightbox({ items, index, onIndex, onClose, onUse, useLabel = 'Use this', onDownload, onShow }: {
  items: LightboxItem[]
  index: number
  onIndex: (i: number) => void
  onClose: () => void
  onUse?: (item: LightboxItem, i: number) => void
  useLabel?: string
  /** Override Download / Show file for this item (the Library uses its own asset actions). Return a note to show. */
  onDownload?: (item: LightboxItem, i: number) => Promise<string>
  onShow?: (item: LightboxItem, i: number) => Promise<string>
}) {
  const item = items[index]
  const [fit, setFit] = useState(true)
  const [zoom, setZoom] = useState(1)
  const [note, setNote] = useState('')
  const closeRef = useRef<HTMLButtonElement>(null)
  const go = useCallback((d: number) => { if (items.length > 1) { onIndex((index + d + items.length) % items.length); setNote('') } }, [index, items.length, onIndex])

  useEffect(() => { closeRef.current?.focus() }, [])
  useEffect(() => { setFit(true); setZoom(1) }, [index])
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onClose() }
      else if (e.key === 'ArrowRight') { e.preventDefault(); go(1) }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1) }
      else if (e.key === '+' || e.key === '=') { setFit(false); setZoom(z => Math.min(8, z * 1.25)) }
      else if (e.key === '-') { setFit(false); setZoom(z => Math.max(0.1, z / 1.25)) }
      else if (e.key === '0') { setFit(f => !f); setZoom(1) }
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [go, onClose])
  if (!item) return null

  const ref = item.path || item.src
  const download = async () => {
    if (onDownload) { setNote(await onDownload(item, index)); return }
    const r = await cc().mediaSave?.(ref)
    setNote(!r ? 'Restart LimeSauce once to load Download.' : r.ok ? 'Saved to ' + r.path : (r.error || 'Could not save.'))
  }
  const show = async () => {
    if (onShow) { setNote(await onShow(item, index)); return }
    const r = await cc().mediaShowFile?.(ref)
    if (!r?.ok) setNote(r?.error || 'Restart LimeSauce once to load Show file.')
  }

  // Portal to <body> so no page's stacking context (or the app header) can sit above it.
  return createPortal(
    <div className="fixed inset-0 z-[80] bg-black/85 flex flex-col" role="dialog" aria-modal="true" aria-label={item.label || 'Full size view'}
      onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="flex items-center gap-2 flex-wrap px-3 py-2 min-h-12 shrink-0 text-caption text-white/90 bg-black/40">
        <span className="truncate flex-1 min-w-[140px]" title={item.path || item.src}>
          {item.label || (item.kind === 'video' ? 'Loop clip' : 'Still')}{items.length > 1 ? ` (${index + 1} of ${items.length})` : ''}{item.detail ? ' · ' + item.detail : ''}
        </span>
        {item.kind === 'image' && <>
          <button className="btn btn-sm" onClick={() => { setFit(f => !f); setZoom(1) }} title="Fit or 100% (0)">{fit ? '100%' : 'Fit'}</button>
          <button className="btn btn-sm btn-icon" onClick={() => { setFit(false); setZoom(z => Math.max(0.1, z / 1.25)) }} title="Zoom out (-)" aria-label="Zoom out (-)"><ZoomOut size={14} /></button>
          <button className="btn btn-sm btn-icon" onClick={() => { setFit(false); setZoom(z => Math.min(8, z * 1.25)) }} title="Zoom in (+)" aria-label="Zoom in (+)"><ZoomIn size={14} /></button>
        </>}
        <button className="btn btn-sm" onClick={download}><Download size={14} /> Download</button>
        <button className="btn btn-sm" onClick={show}><FolderOpen size={14} /> Show file</button>
        {onUse && <button className="btn btn-sm btn-accent" onClick={() => onUse(item, index)}><Check size={14} /> {useLabel}</button>}
        <button ref={closeRef} className="btn btn-sm btn-icon" onClick={onClose} title="Close (Esc)" aria-label="Close (Esc)"><X size={14} /></button>
      </div>
      {note && <div className="px-3 py-1 text-caption text-white/80 bg-black/50">{note}</div>}
      <div className={`flex-1 min-h-0 relative ${fit ? 'flex items-center justify-center' : 'overflow-auto'}`}
        onWheel={e => { if (item.kind !== 'image') return; setFit(false); setZoom(z => Math.min(8, Math.max(0.1, z * (e.deltaY < 0 ? 1.1 : 1 / 1.1)))) }}
        onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
        {item.kind === 'video'
          ? <video key={item.src} src={item.src} controls autoPlay loop className="max-w-full max-h-full" />
          : fit
            ? <img src={item.src} alt={item.label || 'Still'} className="max-w-full max-h-full object-contain" />
            : <img src={item.src} alt={item.label || 'Still'} style={{ width: 'auto', maxWidth: 'none', transform: `scale(${zoom})`, transformOrigin: '0 0' }} />}
        {items.length > 1 && <>
          <button className="absolute left-2 top-1/2 -translate-y-1/2 btn btn-icon" onClick={() => go(-1)} title="Previous (left arrow)" aria-label="Previous (left arrow)"><ChevronLeft size={16} /></button>
          <button className="absolute right-2 top-1/2 -translate-y-1/2 btn btn-icon" onClick={() => go(1)} title="Next (right arrow)" aria-label="Next (right arrow)"><ChevronRight size={16} /></button>
        </>}
      </div>
    </div>,
    document.body,
  )
}
