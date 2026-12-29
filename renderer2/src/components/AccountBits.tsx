// Small shared pieces for account rows and tiles: the real picture (or the initial when none was fetched)
// and the history line.
import React, { useMemo, useState } from 'react'
import { fileUrl } from '../lib/fileUrl'
import { fmtCount, fmtDay, fmtDayTime, sparkPath, sparkPoints, type Account } from '../lib/accounts'

/** The account's real picture, saved on this PC by the updater. With none, a plain initial: never a stock face. */
export function AccountAvatar({ account, size = 40 }: { account: Account; size?: number }) {
  const [broken, setBroken] = useState('')
  const src = account.avatarFile && broken !== account.avatarFile ? fileUrl(account.avatarFile) + '?t=' + encodeURIComponent(account.lastSuccessAt || '') : ''
  const initial = (account.label || account.name || account.handle || '?').trim().charAt(0).toUpperCase()
  return (
    <span className="relative grid flex-none place-items-center overflow-hidden rounded-full border border-line bg-elevated text-dim" style={{ width: size, height: size, fontSize: Math.max(11, Math.round(size * 0.4)) }} data-avatar={src ? 'picture' : 'initial'}>
      {src ? <img src={src} alt="" width={size} height={size} className="h-full w-full object-cover" onError={() => setBroken(account.avatarFile)} /> : <span aria-hidden="true" className="font-semibold">{initial}</span>}
    </span>
  )
}

/**
 * History line: one series, drawn only from real readings and only when there are at least two.
 * Hover (or arrow keys when focused) shows the reading under the pointer: its date and its count.
 */
export function Sparkline({ account, width = 132, height = 36, large = false }: { account: Account; width?: number; height?: number; large?: boolean }) {
  const pts = useMemo(() => sparkPoints(account.spark, width, height, large ? 6 : 3), [account.spark, width, height, large])
  const [hover, setHover] = useState<number | null>(null)
  if (!pts) return null
  const first = pts[0], last = pts[pts.length - 1]
  // A history shorter than two days is labelled with times, so both ends do not read as the same date.
  const short = Date.parse(last.at) - Date.parse(first.at) < 2 * 86400000
  const label = (iso: string) => (short && large ? fmtDayTime(iso) : short ? new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : fmtDay(iso))
  const at = hover == null ? null : pts[hover]
  const nearest = (clientX: number, el: SVGSVGElement) => {
    const box = el.getBoundingClientRect()
    const x = ((clientX - box.left) / box.width) * width
    let best = 0
    for (let i = 1; i < pts.length; i++) if (Math.abs(pts[i].x - x) < Math.abs(pts[best].x - x)) best = i
    return best
  }
  const summary = `${account.platformLabel} ${account.handle}: ${fmtCount(first.followers)} ${account.word} on ${fmtDay(first.at)}, ${fmtCount(last.followers)} on ${fmtDay(last.at)}, from ${pts.length} readings.`
  return (
    <span className="inline-flex flex-col items-stretch gap-1" data-spark={account.id} data-spark-points={pts.length}>
      <svg role="img" aria-label={summary} tabIndex={0} viewBox={`0 0 ${width} ${height}`} width={large ? '100%' : width} height={height} preserveAspectRatio="none"
        className="block cursor-crosshair overflow-visible rounded-[var(--radius-sm)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        onMouseMove={e => setHover(nearest(e.clientX, e.currentTarget))} onMouseLeave={() => setHover(null)} onBlur={() => setHover(null)}
        onKeyDown={e => {
          if (e.key === 'ArrowLeft') { e.preventDefault(); setHover(h => Math.max(0, (h == null ? pts.length - 1 : h) - 1)) }
          if (e.key === 'ArrowRight') { e.preventDefault(); setHover(h => Math.min(pts.length - 1, (h == null ? 0 : h) + 1)) }
        }}>
        {large && <line x1={0} x2={width} y1={height - 0.5} y2={height - 0.5} stroke="var(--viz-grid, var(--color-line))" strokeWidth={1} vectorEffect="non-scaling-stroke" />}
        <path d={sparkPath(pts)} fill="none" stroke="var(--color-accent)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
        {at && <line x1={at.x} x2={at.x} y1={0} y2={height} stroke="var(--color-line-strong)" strokeWidth={1} vectorEffect="non-scaling-stroke" />}
        {/* The marker is a zero-length round stroke, so it stays a circle when the chart is stretched to its box. */}
        <line x1={(at || last).x} x2={(at || last).x} y1={(at || last).y} y2={(at || last).y} stroke="var(--color-surface)" strokeWidth={large ? 11 : 10} strokeLinecap="round" vectorEffect="non-scaling-stroke" />
        <line x1={(at || last).x} x2={(at || last).x} y1={(at || last).y} y2={(at || last).y} stroke="var(--color-accent)" strokeWidth={large ? 7 : 6} strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      </svg>
      <span className="flex justify-between gap-2 text-caption leading-none tabular-nums text-faint" aria-hidden="true" data-spark-label>
        {at ? <span className="text-dim">{label(at.at)}: {fmtCount(at.followers)}</span> : <><span>{label(first.at)}</span><span>{label(last.at)}</span></>}
      </span>
    </span>
  )
}
