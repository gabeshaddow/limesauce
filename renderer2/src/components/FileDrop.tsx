import React, { useState } from 'react'
import { FileVideo, Image as ImageIcon, Upload, X } from 'lucide-react'
import { cc } from '../lib/api'
import { AssetPicker } from './AssetPicker'
import { MediaThumb } from './MediaThumb'

// One big "drop it here" box for a page that starts from a file. It says what to drop, takes a dropped
// file, a picked one or one from the Library, and then shows the file it got.

const KINDS = {
  video: { what: 'a video', test: /\.(mp4|mov|m4v|webm|mkv|avi)$/i, Icon: FileVideo, types: ['video'] as const },
  image: { what: 'a photo', test: /\.(png|jpe?g|webp|bmp)$/i, Icon: ImageIcon, types: ['image'] as const },
}

export function FileDrop({ kind, file, onFile, hint, title, accept, primary = false, compact = false }: {
  kind: keyof typeof KINDS
  file: string
  onFile: (file: string) => void
  hint?: string
  title?: string
  /** For a page that takes fewer kinds of file, and what it says about the others. */
  accept?: { test: RegExp; no: string }
  /** The choose button leads the page (lime) until a file is here. */
  primary?: boolean
  compact?: boolean
}) {
  const [over, setOver] = useState(false)
  const [err, setErr] = useState('')
  const k = KINDS[kind]
  const take = (p: string | undefined) => {
    if (!p) return
    if (!k.test.test(p)) { setErr(`That is not ${k.what}. Try another file.`); return }
    if (accept && !accept.test.test(p)) { setErr(accept.no); return }
    setErr(''); onFile(p)
  }
  const choose = async () => { const r = await cc().mediaPick?.(kind); if (r?.ok) take(r.paths?.[0]); else if (r?.error) setErr(r.error) }
  return (
    <div data-file-drop={kind}
      className={`rounded-xl border-2 border-dashed transition-colors ${over ? 'border-accent bg-accent/5' : 'border-line-strong'}`}
      onDragOver={e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setOver(true) } }}
      onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false) }}
      onDrop={e => { e.preventDefault(); setOver(false); take(Array.from(e.dataTransfer.files || []).map(f => cc().pathForFile?.(f) || '').find(Boolean)) }}>
      {file ? (
        <div className="flex flex-wrap items-center gap-4 p-4">
          <MediaThumb file={file} alt="The file you added" width={320} label={false} className="h-24 w-40 shrink-0 rounded-lg" />
          <p className="min-w-32 flex-1 truncate text-body font-medium" title={file}>{file.split(/[\\/]/).pop()}</p>
          <button type="button" className="btn btn-sm" onClick={() => { void choose() }}>Change</button>
          <button type="button" className="btn btn-sm btn-ghost btn-icon" onClick={() => onFile('')} aria-label="Remove this file" title="Remove"><X size={14} aria-hidden="true" /></button>
        </div>
      ) : (
        <div className={`grid place-items-center px-6 text-center ${compact ? 'py-6' : 'py-12'}`}>
          <Upload size={compact ? 20 : 24} className={over ? 'text-accent' : 'text-dim'} aria-hidden="true" />
          <h3 className="mt-3 text-section font-semibold">{title || `Drop ${k.what} here`}</h3>
          {hint && <p className="mt-1 max-w-[48ch] text-body text-dim">{hint}</p>}
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            <button type="button" className={primary ? 'btn btn-accent' : 'btn'} onClick={() => { void choose() }}><k.Icon size={14} aria-hidden="true" /> Choose {k.what}</button>
            <AssetPicker types={[...k.types]} label="From the Library" title={`Pick ${k.what}`} className="btn" onPick={a => take(a[0]?.file)} />
          </div>
        </div>
      )}
      {err && <p role="alert" className="px-4 pb-3 text-center text-caption text-bad">{err}</p>}
    </div>
  )
}
