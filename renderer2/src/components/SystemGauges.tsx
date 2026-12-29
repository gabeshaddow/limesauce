// GPU, VRAM, memory and disk, read live from this PC every 5 s while visible: slim lines on Home, rings on Health.
import { useCallback, useState } from 'react'
import { RadialGauge } from '../design/cards/RadialGauge'
import { Meter } from '../design/cards/Meter'
import { cc, type HealthStatus } from '../lib/api'
import { usePoll } from '../lib/visibility'
import { severityTone } from '../lib/homeBento'

function useReadings() {
  const [h, setH] = useState<HealthStatus | null>(null)
  const load = useCallback(() => { cc().healthStatus?.().then(setH).catch(() => {}) }, [])
  usePoll(load, 5000)
  return h
}
const gb = (used?: number | null, total?: number | null) => (used != null && total != null ? `${used.toFixed(0)} of ${total.toFixed(0)} GB` : undefined)

export function SystemMeters() {
  const h = useReadings()
  return (
    <div className="@container min-w-0 flex-1"><div className="grid grid-cols-2 gap-x-4 gap-y-1 @3xl:grid-cols-4">
      <Meter label="Card" value={h?.gpu.usage ?? null} tone={severityTone(h?.gpu.severity)} title={h?.gpu.tempC != null ? `${Math.round(h.gpu.tempC)}°C` : undefined} />
      <Meter label="Card memory" value={h?.gpu.vramPct ?? null} tone={severityTone(h?.gpu.severity)} title={gb(h?.gpu.vramUsedGB, h?.gpu.vramTotalGB)} />
      <Meter label="Memory" value={h?.ram.pct ?? null} tone={severityTone(h?.ram.severity)} title={gb(h?.ram.usedGB, h?.ram.totalGB)} />
      <Meter label="Disk" value={h?.disk.pct ?? null} tone={severityTone(h?.disk.severity)} title={h?.disk.freeGB != null ? `${Math.round(h.disk.freeGB)} GB free` : undefined} />
    </div></div>
  )
}

export function SystemGauges({ size = 96, columns = 4 }: { size?: number; columns?: 2 | 4 }) {
  const h = useReadings()
  return (
    <div className={columns === 4 ? 'grid grid-cols-2 gap-y-4 sm:grid-cols-4' : 'grid grid-cols-2 gap-x-2 gap-y-4'}>
      <RadialGauge size={size} label="Graphics card" value={h?.gpu.usage ?? null} tone={severityTone(h?.gpu.severity)}
        sub={h?.gpu.tempC != null ? `${Math.round(h.gpu.tempC)}°C` : undefined} />
      <RadialGauge size={size} label="Graphics memory" value={h?.gpu.vramPct ?? null} tone={severityTone(h?.gpu.severity)}
        sub={h?.gpu.vramUsedGB != null && h.gpu.vramTotalGB != null ? `${h.gpu.vramUsedGB.toFixed(0)} of ${h.gpu.vramTotalGB.toFixed(0)} GB` : undefined} />
      <RadialGauge size={size} label="Memory" value={h?.ram.pct ?? null} tone={severityTone(h?.ram.severity)}
        sub={h?.ram.usedGB != null && h.ram.totalGB != null ? `${h.ram.usedGB.toFixed(0)} of ${h.ram.totalGB.toFixed(0)} GB` : undefined} />
      <RadialGauge size={size} label="Disk" value={h?.disk.pct ?? null} tone={severityTone(h?.disk.severity)}
        sub={h?.disk.freeGB != null ? `${Math.round(h.disk.freeGB)} GB free` : undefined} />
    </div>
  )
}
