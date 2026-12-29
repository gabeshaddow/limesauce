// Clips made by the older link maker, which left the page. The files are still on this PC and can be played,
// found and sent on; nothing here can change or delete them.
import React, { useState } from 'react'
import { FolderOpen } from 'lucide-react'
import { SendTo } from './SendTo'
import { fileUrl } from '../lib/fileUrl'
import { useVisibleEffect } from '../lib/visibility'
import type { ClipsJob } from '../lib/api/clips'

const cc = () => (window as any).cc
export function OldClips() {
  const [jobs, setJobs] = useState<ClipsJob[]>([])
  const [open, setOpen] = useState(false)
  // Read again each time Clips is shown: a recipe can still make clips here.
  useVisibleEffect(() => { let live = true; void cc()?.clipsJobsList?.().then((r: { ok: boolean; jobs?: ClipsJob[] }) => { if (live && r?.ok) setJobs(r.jobs || []) }).catch(() => {}); return () => { live = false } }, [])
  const rows = jobs.flatMap(j => j.clips.map((c, i) => ({ job: j, c, i })).filter(x => x.c.exists && x.c.file))
  const gone = jobs.reduce((n, j) => n + j.clips.filter(c => c.file && !c.exists).length, 0)
  if (!rows.length && !gone) return null
  return (
    <details className="card overflow-hidden" onToggle={e => setOpen(e.currentTarget.open)} data-old-clips>
      <summary className="cursor-pointer px-4 py-3 text-body font-medium">Older clips <span className="font-normal text-faint">{rows.length}</span></summary>
      {open && rows.length > 0 && <ul className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-4 border-t border-line p-4">
        {rows.slice(0, 120).map(({ job, c, i }) => (
          <li key={job.id + i} className="min-w-0">
            <video src={c.fileUrl || fileUrl(c.file!)} preload="metadata" controls playsInline className="aspect-[9/16] w-full rounded-xl bg-black object-contain" aria-label={'Older clip ' + (c.title || i + 1)} />
            <p className="mt-2 truncate text-caption" title={c.title || job.label}>{c.title || job.sourceTitle || job.label}</p>
            <div className="mt-2 flex gap-2">
              <button className="btn btn-sm btn-icon" onClick={() => void cc()?.clipsJobsReveal?.(job.id, i)} title="Show in folder" aria-label="Show this clip in its folder"><FolderOpen size={14} /></button>
              <SendTo item={{ type: 'video', file: c.file!, title: c.title || 'Clip', origin: 'Clips' }} exclude={['clips']} iconOnly className="btn btn-sm btn-icon" />
            </div>
          </li>
        ))}
      </ul>}
      {open && gone > 0 && <p className="border-t border-line px-4 py-3 text-caption text-dim">{gone === 1 ? '1 older clip is' : `${gone} older clips are`} not in the folder any more. The file was moved or deleted.</p>}
    </details>
  )
}
