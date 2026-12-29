// One result card for the Library grid and list. Clicking the card opens the inspector; on hover or keyboard
// focus it offers one menu: Download (save a copy where the owner picks), Open folder, Send to.
// A finished download flashes the card lime once. Drag a card out to copy the file to the desktop or
// Explorer; double-click for full size. Nothing here moves, deletes or changes the original.
import React, { useEffect, useRef, useState } from 'react'
import { Download, FolderOpen, MoreHorizontal } from 'lucide-react'
import { assetsApi, assetLine, originLabel, type Asset } from '../lib/assets'
import { folderOf } from '../lib/library'
import { SendToItems } from './SendTo'
import { cc } from '../lib/api'
import { ambient } from '../lib/ambient'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../design/ui/dropdown-menu'

export type ResultLayout = 'grid' | 'list'

const shortDate = (ms: number) => { const d = new Date(ms); return Number.isFinite(d.getTime()) ? d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' }) : '' }

export function ResultCard({ a, selected, layout, thumb, sizeText, onOpen, onView }: {
  a: Asset
  selected: boolean
  layout: ResultLayout
  thumb: React.ReactNode
  sizeText: string
  onOpen: () => void
  /** Double-click: open full size. */
  onView?: () => void
}) {
  const [flash, setFlash] = useState(false)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const say = (text: string) => { setNote(text); window.clearTimeout(timer.current); timer.current = window.setTimeout(() => { setNote(''); setFlash(false) }, 2600) }

  const download = async () => {
    setBusy(true)
    try {
      const r = await assetsApi.saveCopy(a.id)
      if (r?.ok) { setFlash(true); ambient.blip('pop'); say('Saved a copy. Original untouched.') }
      else if (!r?.cancelled) say(r?.error || 'Could not save a copy.')
    } finally { setBusy(false) }
  }
  const openFolder = async () => {
    const r = await assetsApi.reveal(a.id)
    if (r?.ok) return
    try { await cc().openPath(folderOf(a.file)) } catch { say(r?.error || 'Could not open the folder.') }
  }

  // One menu per row: save a copy, show the file, or send it to another page.
  const actions = (
    <div className={`result-actions ${layout === 'list' ? 'is-list' : ''}`} role="group" aria-label={`Actions for ${a.title}`}>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" className="result-act" aria-busy={busy} title="Download, open folder, send to" aria-label={`Actions for ${a.title}`} data-result-menu>
            <MoreHorizontal size={14} aria-hidden /><span className="sr-only">Actions</span>
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="max-h-[70vh] w-60 overflow-y-auto">
          <DropdownMenuItem onSelect={() => void download()} disabled={busy}><Download size={14} aria-hidden /> {busy ? 'Saving' : 'Download a copy'}</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void openFolder()}><FolderOpen size={14} aria-hidden /> Open folder</DropdownMenuItem>
          <SendToItems item={{ type: a.type, file: a.file, id: a.id, title: a.title, origin: 'library' }} onSent={r => say(r.note)} />
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )

  const status = note ? <p className="result-note" role="status">{note}</p> : <span className="sr-only" role="status" />

  if (layout === 'list') return (
    <div className="result-card is-list group" draggable onDragStart={e => { e.preventDefault(); assetsApi.drag(a.id) }} onDoubleClick={onView} title="Drag out to copy the file. Double-click for full size." data-asset-id={a.id} data-selected={selected || undefined} data-flash={flash || undefined}>
      <button type="button" onClick={onOpen} aria-pressed={selected} className="result-open flex items-center gap-3 min-w-0 flex-1 text-left">
        <span className="result-thumb-list">{thumb}</span>
        <span className="result-cols">
          <span className="min-w-0">
            <span className="block text-body font-medium truncate">{a.title}</span>
            <span className="block text-caption text-faint truncate">{originLabel(a.origin)} · {assetLine(a)}</span>
          </span>
          <span className="result-col capitalize">{a.type}</span>
          <span className="result-col tabular-nums">{sizeText}</span>
          <span className="result-col tabular-nums">{shortDate(a.mtime)}</span>
        </span>
      </button>
      {actions}
      {status}
    </div>
  )

  return (
    <div className="result-card group" draggable onDragStart={e => { e.preventDefault(); assetsApi.drag(a.id) }} onDoubleClick={onView} title="Drag out to copy the file. Double-click for full size." data-asset-id={a.id} data-selected={selected || undefined} data-flash={flash || undefined}>
      <button type="button" onClick={onOpen} aria-pressed={selected} className="result-open block w-full text-left">
        <span className="relative block aspect-video overflow-hidden">{thumb}</span>
        <span className="block px-3 py-2 min-w-0">
          <span className="block text-body font-medium text-ink truncate">{a.title}</span>
          <span className="block text-caption text-faint truncate">{originLabel(a.origin)} · {assetLine(a)}</span>
        </span>
      </button>
      {actions}
      {status}
    </div>
  )
}
