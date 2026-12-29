// Shared "remove text / logo / object" step for Fireplace tune and Clips (video-remove.cjs).
// Mark a box on the frame (or let the text finder find the text), see one frame removed in about a second,
// then render the whole video through the same LaMa code as a jobs-core job with progress and Cancel.
// The original file is never touched: the result is a new removed_<name>.mp4 next to it.
import React, { useEffect, useRef, useState } from 'react'
import { useVisibleEffect } from '../lib/visibility'
import { Loader2, ScanText, Eraser, X, Check, AlertCircle, Square, Move } from 'lucide-react'
import { cc, type RemoveBox, type RemoveIntent, type RemoveJobView } from '../lib/api'
import { fileUrl } from '../lib/kits'
import { SendTo } from './SendTo'

const clamp01 = (n: number) => Math.max(0, Math.min(1, n))

/** Drag to draw boxes on a frame; boxes are fractions of the frame. */
export function BoxDraw({ src, boxes, onAdd, onRemove, label }: { src: string; boxes: RemoveBox[]; onAdd?: (b: RemoveBox) => void; onRemove?: (i: number) => void; label: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const start = useRef<{ x: number; y: number } | null>(null)
  const [draft, setDraft] = useState<RemoveBox | null>(null)
  const pt = (e: React.PointerEvent) => { const r = ref.current!.getBoundingClientRect(); return { x: clamp01((e.clientX - r.left) / r.width), y: clamp01((e.clientY - r.top) / r.height) } }
  return (
    // the box layer must be exactly the image (no letterbox), or box fractions drift from the frame
    <div ref={ref} className="relative inline-block align-top select-none rounded-lg overflow-hidden border border-line bg-black max-w-full" style={onAdd ? { cursor: 'crosshair', touchAction: 'none' } : undefined}
      onPointerDown={onAdd ? (e) => { start.current = pt(e); (e.currentTarget as Element).setPointerCapture?.(e.pointerId) } : undefined}
      onPointerMove={onAdd ? (e) => { if (start.current) { const p = pt(e); setDraft({ x1: Math.min(start.current.x, p.x), y1: Math.min(start.current.y, p.y), x2: Math.max(start.current.x, p.x), y2: Math.max(start.current.y, p.y) }) } } : undefined}
      onPointerUp={onAdd ? () => { if (draft && draft.x2 - draft.x1 > 0.01 && draft.y2 - draft.y1 > 0.01) onAdd(draft); start.current = null; setDraft(null) } : undefined}
      data-testid="remove-frame">
      <img src={src} alt={label} draggable={false} className="block max-w-full w-auto h-auto max-h-[46vh]" />
      {[...boxes, ...(draft ? [draft] : [])].map((b, i) => (
        <div key={i} className="absolute border-2 border-red-400 bg-red-400/15" style={{ left: `${b.x1 * 100}%`, top: `${b.y1 * 100}%`, width: `${(b.x2 - b.x1) * 100}%`, height: `${(b.y2 - b.y1) * 100}%`, pointerEvents: onRemove && i < boxes.length ? 'auto' : 'none' }}>
          {onRemove && i < boxes.length && (
            <button className="absolute -top-2.5 -right-2.5 rounded-full bg-red-500 text-white w-6 h-6 grid place-items-center" aria-label={`Remove box ${i + 1}`} title="Remove this box" onPointerDown={(e) => e.stopPropagation()} onClick={() => onRemove(i)}><X size={12} /></button>
          )}
        </div>
      ))}
    </div>
  )
}

/** One-frame before/after through the shared removal (the same code the full render runs). */
export function useRemovePreview() {
  const [pv, setPv] = useState<{ before: string; after: string; ms: number; device: string; at: number } | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const run = async (video: string, regions: RemoveBox[], at?: number) => {
    setBusy(true); setErr('')
    try {
      const r = await cc().videoRemove?.('preview', { video, regions, at })
      if (!r?.ok) { setErr(r?.error || 'The preview failed.'); return }
      setPv({ before: r.before!, after: r.after!, ms: r.ms || 0, device: r.device || '', at: r.at || 0 })
    } catch (e: any) { setErr(String(e?.message || e).slice(0, 200)) } finally { setBusy(false) }
  }
  return { pv, busy, err, run, clear: () => setPv(null) }
}

export function PreviewPair({ pv }: { pv: { before: string; after: string; ms: number; device: string; at: number } }) {
  return (
    <div data-testid="remove-preview">
      <div className="grid grid-cols-2 gap-2">
        <figure><figcaption className="text-caption text-faint mb-1">Before ({pv.at.toFixed(1)} s)</figcaption><img src={pv.before} alt="Frame before removal" className="w-full rounded-lg border border-line" /></figure>
        <figure><figcaption className="text-caption text-faint mb-1">After (preview)</figcaption><img src={pv.after} alt="Frame after removal" className="w-full rounded-lg border border-line" /></figure>
      </div>
      <p className="text-caption text-faint mt-1" data-testid="remove-preview-ms">Preview took {(pv.ms / 1000).toFixed(2)} s on the {pv.device === 'cpu' ? 'CPU (the GPU is busy)' : 'GPU'}. The full render runs the same code on every frame.</p>
    </div>
  )
}

export function RemoveRegion({ file, intent, origin, onUse, onClose }: { file: string; intent?: RemoveIntent | null; origin: string; onUse?: (file: string) => void; onClose?: () => void }) {
  const [frame, setFrame] = useState<{ src: string; at: number } | null>(null)
  const [at, setAt] = useState(1)
  const [boxes, setBoxes] = useState<RemoveBox[]>([])
  const [mode, setMode] = useState<'static' | 'track'>(intent?.mode || 'static')
  const [detecting, setDetecting] = useState(false)
  const [msg, setMsg] = useState('')
  const [err, setErr] = useState('')
  const [job, setJob] = useState<{ id: string | null; out: string } | null>(null)
  const [jv, setJv] = useState<RemoveJobView | null>(null)
  const pvw = useRemovePreview()
  const autoDone = useRef(false)

  // start the LaMa worker now, so the first preview does not pay the model load
  useEffect(() => { void cc().videoRemove?.('warm') }, [])
  // the frame to draw on: one still through the tune draft path (no edits)
  useEffect(() => {
    let live = true
    cc().videoTuneDraft?.({ file, edits: [], at, height: 720 }).then(r => { if (live && r?.ok && r.dataUrl) setFrame({ src: r.dataUrl, at }) }).catch(() => {})
    return () => { live = false }
  }, [file, at])

  const detect = async () => {
    setDetecting(true); setErr(''); setMsg('Finding text and logos with the local vision model')
    try {
      const r = await cc().videoRemove?.('detect', { video: file })
      if (!r?.ok) { setErr(r?.error || 'The text finder failed.'); setMsg(''); return }
      const found = r.regions || []
      setBoxes(found); setMsg(found.length ? `Found ${found.length} region${found.length === 1 ? '' : 's'}. Adjust the boxes if needed, then preview.` : 'No burned-in text found. Draw a box around it instead.')
      if (found.length) void pvw.run(file, found, at)
    } catch (e: any) { setErr(String(e?.message || e).slice(0, 200)); setMsg('') } finally { setDetecting(false) }
  }
  useEffect(() => { if (intent?.auto && !autoDone.current) { autoDone.current = true; void detect() } }, [intent]) // eslint-disable-line react-hooks/exhaustive-deps

  // job progress through jobs-core (status poll + the shared jobs change event)
  useVisibleEffect(() => {
    if (!job?.id) return
    let live = true
    const poll = async () => { const r = await cc().videoRemove?.('status', { id: job.id! }); if (live && r?.ok && r.job) setJv(r.job) }
    void poll()
    const t = setInterval(poll, 1000)
    const off = (cc() as any).onJobsChanged?.(() => void poll())
    return () => { live = false; clearInterval(t); if (typeof off === 'function') off() }
  }, [job?.id])

  const start = async () => {
    setErr('')
    const r = await cc().videoRemove?.('start', { video: file, regions: boxes, mode, anchor: frame?.at ?? at, origin, what: intent?.what || 'region' })
    if (!r?.ok) { setErr(r?.error || 'Could not start the removal.'); return }
    setJob({ id: r.id || null, out: r.out || '' }); setJv(null)
  }
  const cancel = async () => { if (job?.id) await cc().videoRemove?.('cancel', { id: job.id }) }

  const step = jv?.steps?.[0]
  const running = !!job && (!jv || ['queued', 'running', 'waiting-gpu', 'retrying'].includes(jv.status))
  const done = jv?.status === 'done'
  const outFile = (step?.out && step.out.file) || job?.out || ''

  return (
    <div className="rounded-xl border border-line bg-elevated/30 p-4 space-y-3" data-testid="remove-region">
      <div className="flex items-center gap-2 text-body font-semibold text-ink">
        <Eraser size={14} /> Remove {intent?.what || 'text or an object'}
        {onClose && <button className="ml-auto btn btn-sm btn-ghost btn-icon" onClick={onClose} aria-label="Close removal" title="Close"><X size={12} /></button>}
      </div>
      <p className="text-caption text-faint">Drag a box over what should go, or let the text finder mark burned-in text. It all happens on this PC, and the original stays as it is.</p>
      <div className="flex flex-wrap items-center gap-2">
        <button className="btn btn-sm" disabled={detecting || running} onClick={() => void detect()}>{detecting ? <Loader2 size={12} className="animate-spin" /> : <ScanText size={12} />} Find text automatically</button>
        <div className="flex items-center gap-1" role="group" aria-label="Region type">
          <button className="btn btn-sm" aria-pressed={mode === 'static'} onClick={() => setMode('static')} title="Fixed position on every frame: logos, watermarks, captions, overlays"><Square size={12} /> Fixed overlay</button>
          <button className="btn btn-sm" aria-pressed={mode === 'track'} onClick={() => setMode('track')} title="A moving object: the box follows it from this frame across the video"><Move size={12} /> Moving object</button>
        </div>
        <label className="text-caption text-faint flex items-center gap-2">Frame at
          <input type="number" min={0} step={0.5} value={at} onChange={e => setAt(Math.max(0, Number(e.target.value) || 0))} className="input w-16 !min-h-7 !px-2" aria-label="Frame time in seconds" /> s</label>
        {boxes.length > 0 && <button className="btn btn-sm" onClick={() => { setBoxes([]); pvw.clear() }}>Clear boxes</button>}
      </div>
      {frame ? <BoxDraw src={frame.src} boxes={boxes} label="Frame to mark" onAdd={(b) => { setBoxes(bs => [...bs, b]); pvw.clear() }} onRemove={(i) => { setBoxes(bs => bs.filter((_, j) => j !== i)); pvw.clear() }} />
        : <div className="h-24 grid place-items-center text-caption text-faint border border-dashed border-line rounded-lg"><Loader2 size={12} className="animate-spin" /></div>}
      {msg && <p className="text-caption text-dim" role="status">{msg}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <button className="btn btn-sm" disabled={!boxes.length || pvw.busy || running} onClick={() => void pvw.run(file, boxes, frame?.at ?? at)} data-testid="remove-preview-btn">{pvw.busy ? <Loader2 size={12} className="animate-spin" /> : <Eraser size={12} />} Preview one frame</button>
        <button className={`btn btn-sm ${done ? '' : 'btn-accent'}`} disabled={!boxes.length || running} onClick={() => void start()} data-testid="remove-start-btn">Remove in the full video</button>
        {running && <button className="btn btn-sm" onClick={() => void cancel()} data-testid="remove-cancel-btn"><X size={12} /> Cancel</button>}
      </div>
      {pvw.err && <p role="alert" className="text-caption text-bad flex gap-1"><AlertCircle size={12} className="mt-0.5" />{pvw.err}</p>}
      {pvw.pv && <PreviewPair pv={pvw.pv} />}
      {job && (
        <div className="text-caption" data-testid="remove-progress" role="status">
          {running && <div className="flex items-center gap-2"><Loader2 size={12} className="animate-spin" /><span>{step?.detail || 'Queued…'}</span>{step?.pct != null && <span className="text-faint">{Math.round(step.pct)}%</span>}</div>}
          {running && step?.pct != null && <div className="h-1.5 rounded-full bg-line mt-1 overflow-hidden"><div className="h-full bg-accent" style={{ width: `${step.pct}%` }} /></div>}
          {jv?.status === 'cancelled' && <p className="text-warn">Cancelled. The original is untouched.</p>}
          {(jv?.status === 'error' || jv?.status === 'interrupted') && <p className="text-bad">{jv.error || 'The removal failed.'}</p>}
        </div>
      )}
      {done && outFile && (
        <div className="space-y-2" data-testid="remove-done">
          <video src={fileUrl(outFile)} muted loop playsInline controls className="rounded-lg border border-line max-h-[200px]" aria-label="Video with the region removed" />
          <div className="flex gap-2">
            {onUse && <button className="btn btn-sm btn-accent" onClick={() => onUse(outFile)}><Check size={12} /> Use this version</button>}
            <SendTo item={{ type: 'video', file: outFile }} />
            {onClose && <button className="btn btn-sm" onClick={onClose}><X size={12} /> Keep original</button>}
          </div>
        </div>
      )}
      {err && <p role="alert" className="text-caption text-bad flex gap-1"><AlertCircle size={12} className="mt-0.5" />{err}</p>}
    </div>
  )
}
