// Before/after slider: the result under, the source on top clipped to the left of the handle.
// Fit shows both at the box size; 100% shows the result at its real pixel size (the source is stretched
// to the same size, so the two line up) inside a scroll box that starts at the middle.
import React, { useEffect, useRef, useState } from 'react'

export function BeforeAfter({ before, after, outW, outH, label = 'Before and after' }: { before: string; after: string; outW?: number | null; outH?: number | null; label?: string }) {
  const [pos, setPos] = useState(50)
  const [zoom, setZoom] = useState<'fit' | '100'>('fit')
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const b = box.current
    if (zoom === '100' && b && outW && outH) { b.scrollLeft = Math.max(0, (outW - b.clientWidth) / 2); b.scrollTop = Math.max(0, (outH - b.clientHeight) / 2) }
  }, [zoom, outW, outH])
  const full = zoom === '100' && !!outW && !!outH
  const size: React.CSSProperties = full ? { width: outW!, height: outH! } : { width: '100%', height: '100%', objectFit: 'contain' }
  return (
    <div className="space-y-2" data-testid="before-after">
      <div className="flex items-center gap-2 text-caption">
        <span className="text-dim">{label}</span>
        <span className="flex-1" />
        <button className="btn btn-sm" aria-pressed={zoom === 'fit'} onClick={() => setZoom('fit')}>Fit</button>
        <button className="btn btn-sm" aria-pressed={zoom === '100'} onClick={() => setZoom('100')} disabled={!outW}>100%</button>
      </div>
      <div className="relative">
      <div ref={box} className="relative rounded-lg border border-line bg-black overflow-auto" style={{ height: 420 }}>
        <div className="relative" style={full ? { width: outW!, height: outH! } : { width: '100%', height: '100%' }}>
          <img src={after} alt="After" draggable={false} className="absolute inset-0 select-none" style={size} />
          <img src={before} alt="Before" draggable={false} className="absolute inset-0 select-none" style={{ ...size, clipPath: `inset(0 ${100 - pos}% 0 0)` }} />
          <div className="absolute top-0 bottom-0 w-px bg-white/80 pointer-events-none" style={{ left: `${pos}%` }} />
        </div>
      </div>
      <span className="absolute top-2 left-2 text-micro px-2 py-0.5 rounded bg-black/60 text-white pointer-events-none">Before</span>
      <span className="absolute top-2 right-4 text-micro px-2 py-0.5 rounded bg-black/60 text-white pointer-events-none">After</span>
      </div>
      <input type="range" min={0} max={100} value={pos} onChange={e => setPos(Number(e.target.value))} className="w-full" aria-label="Move the line between before and after" />
    </div>
  )
}
