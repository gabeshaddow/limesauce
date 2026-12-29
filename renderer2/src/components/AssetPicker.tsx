// The one asset picker: everything Mission Control made or imported, newest first, filtered by type.
// Used by Clips (a long video), Fireplace (still, tracks), Post (a finished piece) and Creative Studio
// (a reference image). "From disk" is the fallback; picked files join the library.
import { MediaThumb } from './MediaThumb'
import { mediaRef } from '../lib/thumbs'
import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { FolderOpen, Library, Music2, X } from 'lucide-react'
import { assetsApi, assetLine, originLabel, filterAssets, originsOf, type Asset, type AssetType } from '../lib/assets'
import { ALL_FILES, loadOutputs } from '../lib/library'

// Renders a tile's media at the file's real aspect ratio so vertical (9:16)
// clips and renders are not sliced to fit a landscape box. Start from the probe
// (ffprobe dimensions) when present so the true shape shows immediately instead
// of a square placeholder. The picture is the shared cached thumbnail, shown whole
// (contain), so a frame is never cut off to fit the grid.
export function AssetThumb({ a }: { a: Asset }) {
  const w = a.probe?.width, h = a.probe?.height
  const ar = w && h ? w / h : null
  return (
    <div className="bg-black/40 grid place-items-center overflow-hidden" style={{ aspectRatio: ar ?? '1 / 1' }}>
      <MediaThumb file={mediaRef(a.file, a.url)} kind={a.type} alt="" fit="contain" className="w-full h-full" />
    </div>
  )
}

export function AssetPicker({ types, label = 'From my files', title = 'Pick a file', multiple = false, onPick, className = 'btn btn-sm' }: {
  types: AssetType[]; label?: string; title?: string; multiple?: boolean; onPick: (assets: Asset[]) => void; className?: string
}) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" className={className} onClick={() => setOpen(true)} data-asset-picker={types.join(',')}><Library size={14} /> {label}</button>
      {open && <AssetPickerDialog types={types} title={title} multiple={multiple} onClose={() => setOpen(false)} onPick={(a) => { setOpen(false); onPick(a) }} />}
    </>
  )
}

/** Cards drawn at a time. Search and the filters look through all of them. */
const STEP = 60

export function AssetPickerDialog({ types, title, multiple, onClose, onPick }: { types: AssetType[]; title: string; multiple: boolean; onClose: () => void; onPick: (a: Asset[]) => void }) {
  const [list, setList] = useState<Asset[] | null>(null)
  const [err, setErr] = useState('')
  const [origin, setOrigin] = useState('')
  const [q, setQ] = useState('')
  const [sel, setSel] = useState<string[]>([])
  const [drawn, setDrawn] = useState(STEP)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let live = true
    loadOutputs({ types, limit: ALL_FILES }).then(r => { if (!live) return; if (r.ok) setList(r.assets || []); else { setList([]); setErr(r.locked ? 'Unlock LimeSauce first.' : r.error || 'Could not read the library.') } })
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', esc)
    box.current?.focus()
    return () => { live = false; window.removeEventListener('keydown', esc) }
  }, [])
  const shown = useMemo(() => filterAssets(list || [], { origin, q }), [list, origin, q])
  const origins = useMemo(() => originsOf(list || []), [list])
  const choose = (a: Asset) => {
    if (!multiple) { onPick([a]); return }
    setSel(s => s.includes(a.id) ? s.filter(x => x !== a.id) : [...s, a.id])
  }
  const fromDisk = async () => {
    const r = await assetsApi.browse(types)
    if (r.ok && r.assets?.length) onPick(multiple ? r.assets : [r.assets[0]])
    else if (!r.cancelled && r.error) setErr(r.error)
  }
  return createPortal(
    <div className="fixed inset-0 z-[70] bg-black/60 grid place-items-center p-6" role="dialog" aria-modal="true" aria-label={title} onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div ref={box} tabIndex={-1} className="card w-full max-w-[920px] max-h-[82vh] flex flex-col outline-none" data-asset-dialog>
        <div className="flex flex-wrap items-center gap-2 px-4 py-3 border-b border-line">
          <h2 className="text-heading font-semibold flex-1 min-w-[140px]">{title}</h2>
          <input className="input w-[220px] max-w-full" placeholder="Search" value={q} onChange={e => setQ(e.currentTarget.value)} aria-label="Search files" />
          <button className="btn" onClick={fromDisk}><FolderOpen size={14} /> From disk</button>
          <button className="btn btn-ghost btn-icon" onClick={onClose} title="Close" aria-label="Close"><X size={16} /></button>
        </div>
        {origins.length > 1 && (
          <div className="flex flex-wrap gap-2 px-4 pt-3">
            <button className="btn btn-sm" aria-pressed={!origin} onClick={() => setOrigin('')}>All</button>
            {origins.map(o => <button key={o} className="btn btn-sm" aria-pressed={origin === o} onClick={() => setOrigin(o)}>{originLabel(o)}</button>)}
          </div>
        )}
        <div className="overflow-y-auto p-4">
          {list === null && <div className="text-dim text-body">Reading your files...</div>}
          {list && !shown.length && <div className="text-dim text-body">{err || 'Nothing here yet. Use From disk.'}</div>}
          {/* Each item lives on its own: a large card with real aspect and real
              whitespace, not a wall of cropped thumbnails. Columns stay few so a
              tile is a card you can read, and the gap gives every card room. */}
          {list && shown.length > 0 && (
            <div className="columns-1 gap-4 sm:columns-2 lg:columns-3">
              {shown.slice(0, drawn).map(a => (
                <button key={a.id} type="button" onClick={() => choose(a)} title={a.file} data-asset-id={a.id}
                  aria-pressed={sel.includes(a.id)} className="mb-4 block w-full break-inside-avoid text-left rounded-xl border border-line bg-elevated hover:border-accent/60 overflow-hidden aria-pressed:border-accent">
                  <AssetThumb a={a} />
                  <div className="px-3 py-2">
                    <div className="text-body text-ink truncate">{a.title}</div>
                    <div className="text-caption text-faint truncate">{originLabel(a.origin)} · {assetLine(a)}</div>
                  </div>
                </button>
              ))}
            </div>
          )}
          {shown.length > drawn && <button className="btn mx-auto mt-2 flex" onClick={() => setDrawn(n => n + STEP)} data-asset-more>Show {Math.min(STEP, shown.length - drawn)} more of {shown.length.toLocaleString()}</button>}
        </div>
        {multiple && (
          <div className="flex items-center justify-end gap-2 px-4 py-3 border-t border-line">
            <span className="text-caption text-dim">{sel.length} picked</span>
            <button className="btn btn-accent" disabled={!sel.length} onClick={() => onPick((list || []).filter(a => sel.includes(a.id)))}>Use these</button>
          </div>
        )}
      </div>
    </div>,
    document.body,
  )
}
