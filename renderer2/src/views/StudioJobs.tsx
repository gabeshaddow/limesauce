import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { useVisibleEffect } from '../lib/visibility'
import { RefreshCw, AlertTriangle, CheckCircle2, Loader2, Image as ImageIcon, Film } from 'lucide-react'
import { Card, PageHeader } from '../components/ui'
import { cc, timeAgo, StudioHistoryRecord, StudioHistoryImportStatus, StudioActiveJob } from '../lib/api'
import { JobProgress } from '../components/JobProgress'
import { cancelMessage, sortActive } from '../lib/studioCancel'
import { waitLine } from '../lib/studioWait'
import { loadRows } from '../figgsfield/core/runStore'
import { Clapperboard } from 'lucide-react'
import { RunAgain } from '../components/RunAgain'
import { SendTo } from '../components/SendTo'
import { PresetsBar } from '../components/PresetsBar'
import { MediaThumb } from '../components/MediaThumb'

type Filter = 'all' | 'completed' | 'failed' | 'running'

const FILTERS: { id: Filter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'completed', label: 'Completed' },
  { id: 'failed', label: 'Failed' },
  { id: 'running', label: 'Running' },
]

const SOURCE_LABEL: Record<StudioHistoryRecord['source'], string> = {
  engine: 'Engine log',
  'studio-ui': 'Studio UI import',
}

/** Runs the one-time IndexedDB -> engine log import. Safe to call on every
    mount: the main process answers alreadyDone once the marker exists. */
export async function runHistoryImportOnce(): Promise<StudioHistoryImportStatus | null> {
  const api = cc()
  if (!api.studioHistoryImportStatus || !api.studioHistoryImport) return null
  try {
    const status = await api.studioHistoryImportStatus()
    if (status?.done) return status
    const records = await loadRows().catch(() => [])
    return await api.studioHistoryImport(records)
  } catch {
    return null
  }
}

export function StudioJobs() {
  const [rows, setRows] = useState<StudioHistoryRecord[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [filter, setFilter] = useState<Filter>('all')
  const [imported, setImported] = useState<StudioHistoryImportStatus | null>(null)

  const load = useCallback(async () => {
    const api = cc()
    if (!api.studioHistory) { setError('History bridge is not available (restart LimeSauce to load the new bridge).'); setRows([]); return }
    try {
      setRows(await api.studioHistory())
      setError(null)
    } catch (e: any) {
      setError(e?.message || String(e))
      setRows([])
    }
  }, [])

  useEffect(() => {
    let live = true
    void (async () => {
      const result = await runHistoryImportOnce()
      if (!live) return
      setImported(result)
      await load()
    })()
    return () => { live = false }
  }, [load])

  // Running generations straight from the engine, each with its own Cancel.
  const [active, setActive] = useState<StudioActiveJob[]>([])
  const [cancelNote, setCancelNote] = useState('')
  useVisibleEffect(() => {
    const api = cc()
    if (!api.studioActive) return
    let live = true, before = 0
    const tick = async () => {
      try {
        const list = sortActive(await api.studioActive!())
        if (!live) return
        setActive(list)
        if (list.length < before) void load() // a run finished or was cancelled
        before = list.length
      } catch { /* engine bridge busy; try again next tick */ }
    }
    void tick()
    const t = setInterval(tick, 3000)
    return () => { live = false; clearInterval(t) }
  }, [load])
  const cancelJob = async (jobId: string) => {
    const r = await cc().studioCancel?.(jobId)
    setCancelNote(cancelMessage(r))
  }

  const counts = useMemo(() => {
    const all = rows || []
    return {
      all: all.length,
      completed: all.filter(r => r.status === 'success').length,
      failed: all.filter(r => r.status === 'error').length,
      running: all.filter(r => r.status === 'running').length,
    }
  }, [rows])

  const visible = useMemo(() => {
    const all = rows || []
    if (filter === 'completed') return all.filter(r => r.status === 'success')
    if (filter === 'failed') return all.filter(r => r.status === 'error')
    if (filter === 'running') return all.filter(r => r.status === 'running')
    return all
  }, [rows, filter])

  return (
    <div className="page-inner space-y-6">
      <PageHeader title="History" sub="Every picture and video you made here." />
      <Card>
        <div className="p-4 space-y-3">
          <PresetsBar panel="studio" />
          <div className="flex flex-wrap items-center gap-2">
            {FILTERS.map(f => (
              <button key={f.id} onClick={() => setFilter(f.id)} className="btn btn-sm" aria-pressed={filter === f.id}>
                {f.label} <span className="text-faint ml-1">{counts[f.id]}</span>
              </button>
            ))}
            <div className="flex-1" />
            <button className="btn btn-sm" onClick={() => void load()}><RefreshCw size={12} /> Refresh</button>
          </div>

          {imported && imported.done && !imported.alreadyDone && ((imported.imported ?? 0) + (imported.merged ?? 0) > 0) && (
            <div className="text-caption text-dim rounded-lg border border-line bg-elevated/60 px-3 py-2">
              Brought in your history from the older Studio: {imported.imported ?? 0} new, {imported.merged ?? 0} already here{imported.skipped ? `, ${imported.skipped} still running and left out` : ''}. This happens once.
            </div>
          )}
          {error && <div className="text-caption text-warn">{error}</div>}
          {active.length > 0 && (
            <section aria-label="Running now" className="space-y-2">
              <h2 className="section-title">Running now</h2>
              {active.map(j => (
                <JobProgress
                  key={j.jobId}
                  title={j.modelTitle || j.modelId || 'Studio run'}
                  stage={j.cancelling ? 'Cancelling' : j.wait && ['chat', 'line', 'room'].includes(j.wait.phase) ? waitLine(j.wait) || 'Getting ready' : j.promptId ? 'In ComfyUI' : 'Getting ready'}
                  phase={j.promptId ? 'running' : 'starting'}
                  startedAt={j.startedAt}
                  detail={j.prompt ? <span className="truncate block" title={j.prompt}>{j.prompt}</span> : undefined}
                  onCancel={() => cancelJob(j.jobId)}
                />
              ))}
            </section>
          )}
          {cancelNote && <div className="text-caption text-dim" role="status">{cancelNote}</div>}

          {rows === null ? (
            <div className="text-caption text-faint flex items-center gap-2"><Loader2 size={12} className="animate-spin" /> Loading history…</div>
          ) : visible.length === 0 ? (
            <div className="py-6 text-center text-caption text-dim" data-jobs-empty={filter}>
              {counts.all === 0 ? 'Nothing made yet. Make a picture or a video in the Studio tab and it shows up here, with the settings that made it.'
                : filter === 'failed' ? 'Nothing failed.' : filter === 'running' ? 'Nothing is being made right now.' : 'Nothing finished yet.'}
            </div>
          ) : (
            <ul className="divide-y divide-line">
              {visible.map((r, i) => <JobRow key={(r.id || r.uiId || 'row') + ':' + r.ts + ':' + i} r={r} />)}
            </ul>
          )}
        </div>
      </Card>
    </div>
  )
}

function JobRow({ r }: { r: StudioHistoryRecord }) {
  const first = r.media[0]
  // The engine log has mislabeled some video outputs as type 'image' (a .mp4 in an
  // image slot). Trust the file extension over the label: a video URL rendered in an
  // <img> can never decode and shows as a broken tile.
  const looksLikeVideo = /\.(mp4|mov|webm|mkv|avi|m4v|ogv|wmv)(\?|$)/i.test(first?.url || first?.filename || '')
  const isVideo = first?.type === 'video' || r.surface === 'video' || looksLikeVideo
  // Only a run that reached ComfyUI has an id, and its exact request is saved.
  const againId = r.source === 'engine' ? r.id : null
  return (
    <li className="py-3 flex gap-3">
      <div className="w-16 h-16 rounded-lg bg-elevated border border-line overflow-hidden grid place-items-center shrink-0">
        {first?.url && first.filename ? (
          <MediaThumb file={first.url} kind={isVideo ? 'video' : 'image'} alt="" width={160} label={false} className="w-full h-full" />
        ) : (
          <span className="text-faint">{isVideo ? <Film size={16} /> : <ImageIcon size={16} />}</span>
        )}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2 text-caption">
          <StatusPill status={r.status} />
          <span className="chip !text-caption" title="Where this record came from">{SOURCE_LABEL[r.source] || r.source}</span>
          {r.favorite && <span className="chip !text-caption">Favorite</span>}
          <span className="text-faint">{timeAgo(r.ts)}</span>
        </div>
        <div className="text-body font-medium mt-1 truncate" title={r.modelTitle || r.modelName}>{r.modelTitle || r.modelName || r.modelId}</div>
        <div className="text-caption text-dim mt-0.5 line-clamp-2" title={r.prompt}>{r.prompt || <span className="text-faint">(no prompt)</span>}</div>
        {r.status === 'error' && (
          <div className="text-caption text-warn mt-1 break-words"><AlertTriangle size={12} className="inline mr-1" />{r.error || 'It stopped without saying why. Try again.'}
            {r.errorDetail && <details className="mt-0.5 text-faint"><summary className="cursor-pointer w-fit hover:text-dim">What the engine said</summary><span className="break-words">{r.errorDetail}</span></details>}
          </div>
        )}
        {r.media.length > 0 && (
          <div className="text-caption text-faint mt-1 truncate">{r.media.map(m => m.filename).filter(Boolean).join(', ') || 'media file name unknown'}</div>
        )}
        {(r.status === 'success' || (r.status === 'error' && againId)) && (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {againId && <RunAgain target={{ panel: 'studio', id: againId }} title={r.prompt} seed={(r as { settings?: { seed?: number } }).settings?.seed ?? null} />}
            {r.status === 'success' && first?.url && <SendTo item={{ url: first.url, title: r.prompt || first.filename, origin: 'Figgsfield' }} />}
          </div>
        )}
      </div>
    </li>
  )
}

function StatusPill({ status }: { status: StudioHistoryRecord['status'] }) {
  if (status === 'success') return <span className="inline-flex items-center gap-1 text-ok"><CheckCircle2 size={12} /> Completed</span>
  if (status === 'error') return <span className="inline-flex items-center gap-1 text-warn"><AlertTriangle size={12} /> Failed</span>
  return <span className="inline-flex items-center gap-1 text-dim"><Loader2 size={12} className="animate-spin" /> Running</span>
}
