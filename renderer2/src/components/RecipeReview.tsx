// The one review screen a recipe ends on (opened from Agents > Needs me): every output playing, its
// length and size, captions and drafts, titles and thumbnail for a song. "Looks good" files it under
// Done; posting still happens only with Approve in Post.
import { createPortal } from 'react-dom'
import { Check, ExternalLink, X } from 'lucide-react'
import { useState } from 'react'
import { Pill } from './ui'
import { RunAgain } from './RunAgain'
import { clock, recipesApi, type RecipeReview } from '../lib/recipes'
import { fileUrl } from '../lib/fileUrl'
import { SendTo } from './SendTo'

export function RecipeReviewDialog({ r, onClose, onOpenPage }: { r: RecipeReview; onClose: () => void; onOpenPage?: (page: string) => void }) {
  const [msg, setMsg] = useState('')
  const rv = r.review
  const done = async () => { const x = await recipesApi.reviewed(r.jobId); if (x.ok) onClose(); else setMsg(x.error || 'Could not save.') }
  return createPortal(
    <div className="fixed inset-0 z-[70] bg-black/60 grid place-items-center p-6" role="dialog" aria-modal="true" aria-label={'Review ' + rv.title} onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="card w-full max-w-[1000px] max-h-[88vh] flex flex-col" data-recipe-review={r.jobId}>
        <div className="flex items-center gap-2 px-4 py-3 border-b border-line">
          <div className="flex-1 min-w-0"><h2 className="text-heading font-semibold truncate">{rv.title}</h2><div className="text-caption text-faint">{rv.account}{rv.style ? ' · ' + rv.style : ''}</div></div>
          <button className="btn btn-ghost btn-icon" onClick={onClose} aria-label="Close" title="Close"><X size={16} /></button>
        </div>
        <div className="overflow-y-auto p-4 space-y-4">
          <div className="grid gap-4 items-start" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))' }}>
            {rv.items.map(it => (
              <figure key={it.file} className="rounded-lg border border-line bg-elevated overflow-hidden" data-review-item>
                <video src={it.url} controls preload="metadata" className="w-full bg-black" style={{ aspectRatio: it.probe?.width && it.probe?.height ? `${it.probe.width}/${it.probe.height}` : '9/16', maxHeight: 360 }} />
                <figcaption className="p-3 space-y-2">
                  <div className="text-caption text-ink line-clamp-2">{it.title}</div>
                  <div className="text-caption text-faint">{[it.kind, clock(it.probe?.duration), it.probe?.width ? `${it.probe.width}x${it.probe.height}` : '', it.score != null ? `moment score ${it.score}` : ''].filter(Boolean).join(' · ')}</div>
                  <div className="flex flex-wrap items-center gap-2">
                    {it.captions && <Pill tone="ok">Captions editable</Pill>}
                    {it.postJobId && <Pill tone="info">Drafts made</Pill>}
                    <SendTo item={{ file: it.file, title: it.title, origin: rv.title || 'Recipe' }} onSent={s => { if (s.ok) onClose() }} />
                  </div>
                </figcaption>
              </figure>
            ))}
          </div>
          {rv.package && (
            <div className="grid md:grid-cols-[260px_1fr] gap-4">
              {rv.package.thumbnail && <img src={fileUrl(rv.package.thumbnail)} alt="Thumbnail" className="rounded-lg border border-line w-full" />}
              <div className="space-y-2 text-body">
                <div className="field-label">Titles</div>
                <ol className="list-decimal pl-4 space-y-1">{rv.package.titles.map(t => <li key={t} className="select-text">{t}</li>)}</ol>
                {rv.package.titleNote && <div className="text-faint text-caption">{rv.package.titleNote}</div>}
                <div className="field-label pt-2">Description</div>
                <pre className="whitespace-pre-wrap text-dim text-caption font-sans select-text">{rv.package.description}</pre>
              </div>
            </div>
          )}
          {rv.from && <p className="text-caption text-dim">From the breakout <a className="underline" href={rv.from.url} target="_blank" rel="noreferrer">{rv.from.title}</a> ({rv.from.channel}, {rv.from.views.toLocaleString()} views).</p>}
          <p className="text-caption text-dim">{rv.note}</p>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2 px-4 py-3 border-t border-line">
          {msg && <span className="text-caption text-bad mr-auto">{msg}</span>}
          {onOpenPage && <button className="btn" onClick={() => { onClose(); onOpenPage('post') }}><ExternalLink size={14} /> Approve drafts in Schedule post</button>}
          <RunAgain target={{ jobId: r.jobId }} title={r.title} />
          <button className="btn btn-accent" onClick={done} data-review-done><Check size={14} /> Looks good</button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
