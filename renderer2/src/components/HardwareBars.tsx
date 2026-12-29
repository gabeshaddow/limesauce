// GPU, VRAM, CPU and memory as thin bars behind one small button in the
// Studio's top row. Real readings from this PC every 5 s while open; a
// reading the PC does not give shows as a dash, never a made-up number.
import { useCallback, useEffect, useRef, useState } from 'react'
import { Cpu } from 'lucide-react'
import { cc, type HealthStatus } from '../lib/api'
import { usePoll } from '../lib/visibility'

function Bar({ label, pct, text, tone }: { label: string; pct: number | null; text: string; tone: 'warm' | 'cool' }) {
  return (
    <div className="hw-row" data-hw={label}>
      <span className="hw-label">{label}</span>
      <span className="hw-track" aria-hidden="true">
        {pct != null && <span className={`hw-fill hw-fill--${tone}`} style={{ width: `${Math.max(2, Math.min(100, pct))}%` }} />}
      </span>
      <span className="hw-value">{text}</span>
    </div>
  )
}

const gb = (used: number | null | undefined, total: number | null | undefined) =>
  used != null && total != null ? `${used.toFixed(1)} / ${total.toFixed(0)} GB` : '-'
const pctText = (v: number | null | undefined) => (v != null ? `${Math.round(v)}%` : '-')

/** "This PC" button in the Studio's top row; the bars open under it. Nothing is read while it is closed. */
export function HardwareBars() {
  const [h, setH] = useState<HealthStatus | null>(null)
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const load = useCallback(() => { cc().healthStatus?.({ fast: true }).then(setH).catch(() => {}) }, [])
  usePoll(load, 5000, open)
  useEffect(() => {
    if (!open) return
    const away = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false) }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); setOpen(false) } }
    document.addEventListener('pointerdown', away); document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', esc) }
  }, [open])
  return (
    <div className="hw" ref={root}>
      <button type="button" className="btn btn-sm" aria-expanded={open} onClick={() => setOpen(o => !o)} title="How busy this PC is: GPU, VRAM, CPU and RAM" data-this-pc><Cpu size={14} aria-hidden="true" /> This PC</button>
      {open && (
        <section className="hw-pop hw-rows" aria-label="This PC">
          <Bar label="Graphics card" pct={h?.gpu.usage ?? null} text={pctText(h?.gpu.usage)} tone="warm" />
          <Bar label="Graphics memory" pct={h?.gpu.vramPct ?? null} text={gb(h?.gpu.vramUsedGB, h?.gpu.vramTotalGB)} tone="cool" />
          <Bar label="CPU" pct={h?.cpu.usage ?? null} text={pctText(h?.cpu.usage)} tone="warm" />
          <Bar label="RAM" pct={h?.ram.pct ?? null} text={gb(h?.ram.usedGB, h?.ram.totalGB)} tone="cool" />
        </section>
      )}
    </div>
  )
}
