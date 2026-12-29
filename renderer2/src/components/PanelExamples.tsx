import React, { useState } from 'react'
import { Check, Wand2 } from 'lucide-react'
import { LazyVideo } from './LazyVideo'
import { panelExamples, type PanelExample, type PanelId } from '../lib/panelExamples'
import { usePresentFiles, keepPresent, usePackLists } from '../lib/exampleFiles'
export type { PanelExample, PanelId } from '../lib/panelExamples'

// Empty-state examples for the creative panels: 3 to 6 renders made on this PC per panel (none elsewhere). Images and muted looping
// videos capped at 720p, lazy, paused off-screen. 'Use this' hands the example's settings to the panel.
export function PanelExamples({ panel, title = 'Examples made on this PC', sub, onUse, compact = false }: { panel: PanelId; title?: string; sub?: string; onUse: (ex: PanelExample) => void; compact?: boolean }) {
  const all = panelExamples(panel, usePackLists().panels)
  // Examples are renders made on one PC: only the ones whose files are here are shown.
  const found = usePresentFiles(all.flatMap(e => e.poster ? [e.url, e.poster] : [e.url]))
  const list = keepPresent(all, found)
  const [used, setUsed] = useState('')
  if (!list.length) return null
  return (
    <section className="space-y-3" data-panel-examples={panel} aria-label={title}>
      <div>
        <h3 className="text-section font-semibold text-ink">{title}</h3>
        {sub && <p className="text-body text-dim mt-1">{sub}</p>}
      </div>
      <div className={`grid gap-4 ${compact ? 'grid-cols-[repeat(auto-fill,minmax(160px,1fr))]' : 'grid-cols-[repeat(auto-fill,minmax(200px,1fr))]'}`}>
        {list.map(ex => <ExampleCard key={ex.id} ex={ex} used={used === ex.id} onUse={() => { onUse(ex); setUsed(ex.id) }} />)}
      </div>
    </section>
  )
}

function ExampleCard({ ex, used, onUse }: { ex: PanelExample; used: boolean; onUse: () => void }) {
  const [failed, setFailed] = useState(false)
  const hover = [ex.prompt && `Prompt: ${ex.prompt}`, ex.model && `Model: ${ex.model}`].filter(Boolean).join('\n')
  return (
    <article className="rounded-[var(--radius-card)] border border-line bg-surface overflow-hidden flex flex-col transition-colors hover:border-line-strong" data-panel-example={ex.id}>
      <div className="relative aspect-video bg-black overflow-hidden" title={hover || undefined}>
        {failed && ex.poster
          ? <img src={ex.poster} alt={ex.title} loading="lazy" decoding="async" className="h-full w-full object-cover" />
          : ex.type === 'video'
            ? <LazyVideo src={ex.url} poster={ex.poster} label={ex.title} className="h-full w-full object-cover" onError={() => setFailed(true)} />
            : <img src={ex.url} alt={ex.title} loading="lazy" decoding="async" className="h-full w-full object-cover" onError={() => setFailed(true)} />}
        <span className="absolute left-2 top-2 rounded px-2 py-0.5 text-micro font-medium bg-black/70 text-white">Made here</span>
      </div>
      <div className="p-4 flex flex-col gap-3 flex-1">
        <p className="text-body line-clamp-2 flex-1">{ex.title}</p>
        <button type="button" className="btn btn-sm self-start" onClick={onUse} data-use-preset={ex.id}>
          {used ? <Check size={14} aria-hidden="true" /> : <Wand2 size={14} aria-hidden="true" />}{used ? 'Picked' : 'Use this'}
        </button>
      </div>
    </article>
  )
}
