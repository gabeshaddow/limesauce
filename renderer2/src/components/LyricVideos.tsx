// The lyric videos that were made, and the ones being made now. Videos from the older Quick reel page show
// here too for as long as their files are on this PC. Taking a card off the list never deletes the file.
import React, { useMemo, useState } from 'react'
import { AlertCircle, FolderOpen, Loader2, Music2, Play, RotateCcw, Square, X } from 'lucide-react'
import { fileUrl } from '../lib/fileUrl'
import { api } from '../lib/lyricApi'
import { fmtClock, jobOrder, progressLine, resultLine, type LyricJob } from '../lib/lyricStudio'
import { SendTo } from './SendTo'

export function LyricVideos({ jobs }: { jobs: LyricJob[] }) {
  const all = useMemo(() => jobOrder(jobs), [jobs])
  const [more, setMore] = useState(false)
  if (!all.length) return null
  const shown = more ? all : all.slice(0, 6)
  return (
    <section aria-labelledby="ly-videos" className="space-y-3" data-lyric-queue>
      <div className="flex items-center gap-2">
        <h2 id="ly-videos" className="section-title">Your lyric videos</h2>
        <button type="button" className="btn btn-sm btn-ghost ml-auto" onClick={() => api('reveal')}><FolderOpen size={14} /> Open the folder</button>
      </div>
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(300px,100%),1fr))] gap-4">
        {shown.map(j => (
          <li key={j.id} className="card relative flex gap-3 p-4" data-job={j.status} data-old={j.old || undefined}>
            <div className="flex h-[104px] w-[72px] shrink-0 items-center justify-center overflow-hidden rounded-lg bg-black">
              {j.poster ? <img src={fileUrl(j.poster)} alt="" loading="lazy" className="h-full w-full object-contain" />
                : j.old && j.out ? <video src={fileUrl(j.out) + '#t=1'} muted preload="metadata" className="h-full w-full object-contain" aria-hidden="true" />
                  : j.status === 'running' || j.status === 'queued' ? <Loader2 size={16} className="animate-spin text-white/60" /> : <Music2 size={16} className="text-white/60" />}
            </div>
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <p className="truncate pr-6 text-body font-medium text-ink" title={j.name}>{j.title || j.name}</p>
              <p className="text-caption text-dim">{j.styleLabel}</p>
              {j.status === 'running' || j.status === 'queued' ? (
                <>
                  <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-elevated" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(j.percent || 0)} aria-label={`Making ${j.name}`}><div className="h-full rounded-full bg-accent transition-[width] duration-300" style={{ width: `${j.percent || 0}%` }} /></div>
                  <div className="mt-auto flex items-center gap-2"><span className="flex-1 text-caption tabular-nums text-dim">{progressLine(j)}</span><button type="button" className="btn btn-sm" onClick={() => api('cancel', j.id)}><Square size={12} /> Cancel</button></div>
                </>
              ) : (
                <>
                  <p className={`text-caption ${j.status === 'failed' ? 'text-bad' : 'text-faint'}`}>{j.status === 'failed' && <AlertCircle size={12} className="mr-1 inline" aria-hidden="true" />}{resultLine(j)}</p>
                  <div className="mt-auto flex flex-wrap items-center gap-2">
                    {j.status === 'done' && <>
                      <button type="button" className="btn btn-sm" onClick={() => api('openFile', j.id)}><Play size={12} /> Play</button>
                      <button type="button" className="btn btn-sm btn-icon" aria-label={`Show ${j.name} in its folder`} title="Show in folder" onClick={() => api('reveal', j.id)}><FolderOpen size={12} /></button>
                      {j.out && <SendTo item={{ type: 'video', file: j.out, title: j.title || j.name }} exclude={['lyrics']} />}
                    </>}
                    {(j.status === 'failed' || j.status === 'cancelled') && <button type="button" className="btn btn-sm" onClick={() => api('retry', j.id)}><RotateCcw size={12} /> Try again</button>}
                  </div>
                </>
              )}
            </div>
            {!['running', 'queued'].includes(j.status) && <button type="button" className="btn btn-sm btn-ghost btn-icon absolute right-2 top-2" aria-label={`Take ${j.name} off the list`} title="Take it off the list. The file stays." onClick={() => api('remove', j.id)}><X size={12} /></button>}
          </li>
        ))}
      </ul>
      {all.length > 6 && <button type="button" className="btn btn-sm" onClick={() => setMore(m => !m)}>{more ? 'Show fewer' : `Show all ${all.length}`}</button>}
    </section>
  )
}
