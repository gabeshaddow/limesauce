// 'Remove text' on a Creative Studio image (issue e): the local vision model finds the text, you untick what
// should stay or drag a box around anything it missed, the local LaMa model removes it, and a before/after
// slider shows the result. The cleaned image is a new file next to the original.
import { useEffect, useRef, useState } from 'react'
import { cc, type TextRegion } from '../../../lib/api'
import { fileUrl } from '../../../lib/fileUrl'
import { recordLatency } from '../../../lib/livePreview'
import { buttonClass } from '../controls'
import { SendTo } from '../../../components/SendTo'
import './viewer.css'

type Region = TextRegion & { label?: string; on: boolean }
const api = () => cc() as any

export function RemoveText({ url }: { url: string }) {
  const [phase, setPhase] = useState<'idle' | 'model' | 'finding' | 'found' | 'removing' | 'done'>('idle')
  const [regions, setRegions] = useState<Region[]>([])
  const [err, setErr] = useState('')
  const [note, setNote] = useState('')
  const [result, setResult] = useState<{ out: string; ms: number } | null>(null)
  const [split, setSplit] = useState(50)
  const [draw, setDraw] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const [got, setGot] = useState(-1) // percent of the model download, -1 = not started

  const find = async () => {
    setErr(''); setNote(''); setResult(null); setPhase('finding')
    const t0 = performance.now()
    const r = await api().studioFindText?.(url).catch((e: any) => ({ ok: false, error: String(e?.message || e) }))
    if (!r) { setErr('Restart LimeSauce once to use Remove text.'); setPhase('idle'); return }
    if (r.needsModel) { setPhase('model'); setGot(-1); return }
    if (!r.ok) { setErr(r.error || 'Could not look for text.'); setPhase('idle'); return }
    recordLatency('studioFindText', performance.now() - t0)
    setRegions((r.regions || []).map((x: Region) => ({ ...x, on: true })))
    setNote(r.noFinder ? 'LimeSauce could not look for the text by itself. Drag a box around it.' : r.regions?.length ? `Found ${r.regions.length} text area${r.regions.length === 1 ? '' : 's'} in ${((r.ms || 0) / 1000).toFixed(1)} s. Untick what should stay, or drag a box around anything missed.` : 'No text found. Drag a box around the text to remove it.')
    setPhase('found')
  }
  // The model download runs in main; this only asks how far it is, so leaving the picture does not stop it.
  useEffect(() => {
    if (phase !== 'model') return
    let gone = false
    const look = async () => {
      const s = await cc().studioTextModel?.().catch(() => null); if (gone || !s) return
      if (s.ready) { void find(); return }
      if (s.state === 'failed') { setErr(s.error || 'The download did not work.'); setGot(-1) }
      else setGot(s.state === 'loading' || s.state === 'checking' ? Math.floor(100 * (s.got || 0) / (s.total || 1)) : -1)
    }
    void look(); const t = window.setInterval(() => void look(), 700)
    return () => { gone = true; window.clearInterval(t) }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase])
  const getModel = async () => { setErr(''); setGot(0); const r = await cc().studioTextModel?.('get').catch(() => null); if (!r?.ok) { setErr(r?.error || 'The download did not start.'); setGot(-1) } }
  const stopModel = () => { void cc().studioTextModel?.('stop'); setGot(-1) }
  const remove = async () => {
    const on = regions.filter(r => r.on).map(({ x1, y1, x2, y2 }) => ({ x1, y1, x2, y2 }))
    if (!on.length) { setErr('Pick at least one text area.'); return }
    setErr(''); setPhase('removing')
    const t0 = performance.now()
    const r = await api().studioRemoveText?.(url, on).catch((e: any) => ({ ok: false, error: String(e?.message || e) }))
    if (!r?.ok) { setErr(r?.error || 'The removal failed.'); setPhase('found'); return }
    const ms = performance.now() - t0
    recordLatency('studioRemoveText', ms)
    setResult({ out: r.out, ms }); setSplit(50); setPhase('done')
  }
  const frac = (e: React.PointerEvent) => { const b = box.current!.getBoundingClientRect(); return { x: Math.max(0, Math.min(1, (e.clientX - b.left) / b.width)), y: Math.max(0, Math.min(1, (e.clientY - b.top) / b.height)) } }
  const canDraw = phase === 'found'

  return (
    <section className="fg-part" data-testid="remove-text">
      <h3 className="fg-caps">Remove text</h3>
      {phase === 'idle' && <button type="button" className={buttonClass("plain")} onClick={() => void find()}>Find text in this image</button>}
      {phase === 'model' && <div className="space-y-2">
        <p className="fg-small-note" role="status">{got < 0 ? 'This needs a small free model, 206 MB. You download it once.' : `Downloading, ${got}%`}</p>
        {got < 0 ? <button type="button" className={buttonClass("plain")} onClick={() => void getModel()}>Download the model</button>
          : <button type="button" className={buttonClass("small")} onClick={stopModel}>Stop</button>}
      </div>}
      {phase === 'finding' && <p className="fg-small-note">Looking for text with the local vision model...</p>}
      {(phase === 'found' || phase === 'removing') && (
        <div className="space-y-2">
          <div ref={box} className="relative w-full select-none touch-none" style={{ cursor: canDraw ? 'crosshair' : 'default' }}
            onPointerDown={e => { if (!canDraw || e.target !== e.currentTarget.querySelector('img')) return; const p = frac(e); (e.currentTarget as Element).setPointerCapture(e.pointerId); setDraw({ x0: p.x, y0: p.y, x1: p.x, y1: p.y }) }}
            onPointerMove={e => { if (draw) { const p = frac(e); setDraw({ ...draw, x1: p.x, y1: p.y }) } }}
            onPointerUp={() => { if (draw) { const r = { x1: Math.min(draw.x0, draw.x1), y1: Math.min(draw.y0, draw.y1), x2: Math.max(draw.x0, draw.x1), y2: Math.max(draw.y0, draw.y1) }; if (r.x2 - r.x1 > 0.01 && r.y2 - r.y1 > 0.01) setRegions(l => [...l, { ...r, label: 'drawn', on: true }]); setDraw(null) } }}>
            <img src={url} alt="Image to clean" className="w-full rounded-lg block" draggable={false} />
            {regions.map((r, i) => (
              <button key={i} type="button" title={r.on ? `Keep "${r.label || 'text'}"` : `Remove "${r.label || 'text'}"`} onClick={() => setRegions(l => l.map((x, j) => j === i ? { ...x, on: !x.on } : x))}
                className="absolute rounded-sm" style={{ left: `${r.x1 * 100}%`, top: `${r.y1 * 100}%`, width: `${(r.x2 - r.x1) * 100}%`, height: `${(r.y2 - r.y1) * 100}%`, border: `2px ${r.on ? 'solid #ff5a5a' : 'dashed rgba(255,255,255,0.6)'}`, background: r.on ? 'rgba(255,90,90,0.18)' : 'transparent' }} />
            ))}
            {draw && <div className="absolute border-2 border-dashed border-amber-300 pointer-events-none" style={{ left: `${Math.min(draw.x0, draw.x1) * 100}%`, top: `${Math.min(draw.y0, draw.y1) * 100}%`, width: `${Math.abs(draw.x1 - draw.x0) * 100}%`, height: `${Math.abs(draw.y1 - draw.y0) * 100}%` }} />}
          </div>
          {note && <p className="fg-small-note">{note}</p>}
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className={buttonClass("plain")} disabled={phase === 'removing' || !regions.some(r => r.on)} onClick={() => void remove()}>{phase === 'removing' ? 'Removing with LaMa...' : `Remove ${regions.filter(r => r.on).length || ''} text area${regions.filter(r => r.on).length === 1 ? '' : 's'}`}</button>
            <button type="button" className={buttonClass("small")} onClick={() => { setPhase('idle'); setRegions([]); setNote('') }}>Cancel</button>
          </div>
        </div>
      )}
      {phase === 'done' && result && (
        <div className="space-y-2">
          <div className="relative w-full overflow-hidden rounded-lg select-none" data-testid="before-after">
            <img src={fileUrl(result.out)} alt="After" className="w-full block" draggable={false} />
            <img src={url} alt="Before" className="absolute inset-0 w-full h-full" style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }} draggable={false} />
            <div className="absolute inset-y-0 w-0.5 bg-white pointer-events-none" style={{ left: `${split}%` }} />
            <span className="absolute left-2 top-2 rounded bg-black/70 px-2 text-micro text-white">Before</span>
            <span className="absolute right-2 top-2 rounded bg-black/70 px-2 text-micro text-white">After</span>
            <input type="range" min={0} max={100} value={split} onChange={e => setSplit(Number(e.target.value))} aria-label="Before and after" className="absolute inset-0 w-full h-full opacity-0 cursor-ew-resize" />
          </div>
          <p className="fg-small-note">Saved as a new file next to the original in {(result.ms / 1000).toFixed(1)} s: {result.out.split(/[\\/]/).pop()}</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={buttonClass("small")} onClick={() => api().openPath?.(result.out)}>Open the new file</button>
            <SendTo className={buttonClass("small")} item={{ type: 'image', file: result.out, origin: 'Figgsfield' }} />
            <button type="button" className={buttonClass("small")} onClick={() => { setPhase('found'); setResult(null) }}>Adjust and run again</button>
          </div>
        </div>
      )}
      {err && <p role="alert" className="text-caption text-bad">{err}</p>}
    </section>
  )
}
