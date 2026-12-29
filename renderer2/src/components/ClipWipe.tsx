// Take a logo or words out of a clip: draw a box over it on the whole picture and what is around it fills the spot.
// The box is a part of the clip's edit (hide), so nothing is made twice, it can be undone, and the video stays as it is.
import React, { useEffect, useRef, useState } from 'react'
import { Plus, ScanText, X } from 'lucide-react'
import { fileUrl } from '../lib/fileUrl'
import { paintWhole } from '../lib/clipDraw'
import { boxFrom, clipperApi as api, covers, moveBox, roomy, sizeBox, type Clip, type ClipProject, type ClipScene, type HideBox } from '../lib/clipper'

export function ClipWipe({ project, clip, scene, now, total, onTry, onSave, onAll }: { project: ClipProject; clip: Clip; scene: ClipScene; now: number; total: number; onTry(h: HideBox[] | null): void; onSave(h: HideBox[]): void; onAll(h: HideBox[]): void }) {
  const box = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null)
  const [pic, setPic] = useState<HTMLImageElement | null>(null), [live, setLive] = useState<HideBox[] | null>(null)
  const drag = useRef<{ kind: 'new' | 'move' | 'size'; i: number; x: number; y: number; from: HideBox | null; to: HideBox[] | null } | null>(null)
  const list = clip.edit.hide || [], shown = live || list, src = { w: scene.srcW, h: scene.srcH }
  const found = scene.text.map(roomy).filter(t => !covers(shown, t)), full = list.length >= 8
  useEffect(() => {
    let on = true
    void api('frame', project.id, clip.start + (now || scene.still), 1280).then(r => { if (!on || !r?.ok) return; const i = new Image(); i.onload = () => { if (on) setPic(i) }; i.src = fileUrl(r.file) })
    return () => { on = false }
  }, [project.id, clip.id, clip.start, Math.round(now * 2)]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setLive(null) }, [clip.edit.hide, clip.id])
  useEffect(() => {
    const c = canvas.current; if (!c || !pic) return
    c.width = Math.min(1280, src.w); c.height = Math.round((c.width * src.h) / src.w)
    paintWhole(c.getContext('2d')!, pic, src, scene.wipe, c.width, c.height, pic.naturalWidth / src.w)
  }, [pic, scene.wipe, src.w, src.h]) // eslint-disable-line react-hooks/exhaustive-deps

  const at = (e: React.PointerEvent) => { const r = box.current!.getBoundingClientRect(); return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height } }
  const begin = (e: React.PointerEvent, kind: 'new' | 'move' | 'size', i: number) => { if (kind === 'new' && full) return; e.stopPropagation(); box.current!.setPointerCapture(e.pointerId); drag.current = { kind, i, ...at(e), from: list[i] || null, to: null } }
  const move = (e: React.PointerEvent) => {
    const d = drag.current; if (!d) return
    const p = at(e), b = d.kind === 'new' ? boxFrom(d.x, d.y, p.x, p.y) : d.kind === 'move' ? moveBox(d.from!, p.x - d.x, p.y - d.y) : sizeBox(d.from!, p.x - d.x, p.y - d.y)
    d.to = d.kind === 'new' ? (b ? [...list, b] : null) : list.map((h, i) => (i === d.i && b ? b : h))
    setLive(d.to); onTry(d.to)
  }
  const end = () => { const d = drag.current; drag.current = null; if (d?.to) onSave(d.to); else { setLive(null); onTry(null) } }
  const keys = (i: number) => (e: React.KeyboardEvent) => {
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); e.stopPropagation(); onSave(list.filter((_, k) => k !== i)); return }
    const k = { ArrowLeft: [-0.01, 0], ArrowRight: [0.01, 0], ArrowUp: [0, -0.01], ArrowDown: [0, 0.01] }[e.key]; if (!k) return
    e.preventDefault(); e.stopPropagation(); onSave(list.map((h, j) => (j === i ? (e.shiftKey ? sizeBox : moveBox)(h, k[0], k[1]) : h)))
  }
  const place = (b: HideBox) => ({ left: `${b.x1 * 100}%`, top: `${b.y1 * 100}%`, width: `${(b.x2 - b.x1) * 100}%`, height: `${(b.y2 - b.y1) * 100}%` })
  return (
    <div className="space-y-3" data-clip-wipe>
      <p className="text-body text-dim">Draw a box over a logo or words. What is around it fills the spot.</p>
      <div ref={box} className={'relative mx-auto touch-none select-none overflow-hidden rounded-xl bg-black ' + (full ? '' : 'cursor-crosshair')} style={{ aspectRatio: `${src.w} / ${src.h}`, maxWidth: `calc(${src.h > src.w ? 58 : 40}vh * ${(src.w / src.h).toFixed(3)})` }} data-wipe-picture
        onPointerDown={e => begin(e, 'new', list.length)} onPointerMove={move} onPointerUp={end} onPointerCancel={() => { drag.current = null; setLive(null); onTry(null) }}>
        <canvas ref={canvas} className="absolute inset-0 h-full w-full" role="img" aria-label="The whole picture" />
        {found.map((t, i) => <button key={'t' + i} type="button" className="absolute rounded border-2 border-dashed border-[#ffd84a] bg-[#ffd84a]/10 outline-none hover:bg-[#ffd84a]/30 focus-visible:ring-2 focus-visible:ring-white" style={place(t)} title="Remove these words" aria-label="Remove the words found here" onPointerDown={e => e.stopPropagation()} onClick={() => { if (!full) onSave([...list, t]) }} data-wipe-found />)}
        {shown.map((b, i) => (
          <div key={i} role="group" tabIndex={0} aria-label={`Box ${i + 1}: move with the arrow keys, Shift and arrows for the size, Delete to take it away`} className="group absolute cursor-move rounded border-2 border-[#ff5f5f] outline-none focus-visible:ring-2 focus-visible:ring-white" style={place(b)} onPointerDown={e => begin(e, 'move', i)} onKeyDown={keys(i)} data-wipe-box>
            <button type="button" className={'absolute grid h-6 w-6 place-items-center rounded-full bg-[#ff5f5f] text-white shadow ' + (b.y1 < 0.08 ? '-bottom-3 ' : '-top-3 ') + (b.x2 > 0.95 ? 'left-0' : '-right-3')} aria-label={`Take box ${i + 1} away`} title="Take this box away" onPointerDown={e => e.stopPropagation()} onClick={() => onSave(list.filter((_, k) => k !== i))}><X size={14} strokeWidth={3} aria-hidden="true" /></button>
            <span className="absolute bottom-0 right-0 h-3.5 w-3.5 cursor-nwse-resize rounded-tl bg-[#ff5f5f]" onPointerDown={e => begin(e, 'size', i)} aria-hidden="true" />
          </div>
        ))}
      </div>
      {found.length > 0 && <p className="flex items-center gap-2 text-caption text-dim"><ScanText size={14} className="shrink-0" aria-hidden="true" /> The dashed boxes are words that were found in the video. Click one to remove it.</p>}
      <div className="flex flex-wrap items-center gap-2">
        <button className="btn btn-sm" disabled={full} onClick={() => onSave([...list, { x1: 0.4, y1: 0.4, x2: 0.6, y2: 0.55 }])}><Plus size={14} aria-hidden="true" /> Add a box</button>
        {total > 1 && list.length > 0 && <button className="btn btn-sm" onClick={() => onAll(list)} data-wipe-all>Remove it from all {total} clips</button>}
        {list.length > 0 && <button className="btn btn-sm btn-ghost" onClick={() => onSave([])}>Take all boxes away</button>}
      </div>
      <p className="text-caption text-faint">{full ? 'That is as many boxes as a clip can have.' : 'Works best on small things on a calm background.'}</p>
    </div>
  )
}
