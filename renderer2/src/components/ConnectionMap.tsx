// Settings > Connections: a live map of what LimeSauce is wired to. Drawn from the same records as
// Health > Integrations (cc:integrations:status), laid out by lib/topology.ts, refreshed every minute
// while visible. Shape and colour both carry the state (filled = connected, diamond = needs a sign-in,
// triangle = set up but not working, hollow = off) so it never relies on colour alone. Pick a service to read what it needs.
import React, { useCallback, useMemo, useState } from 'react'
import { ExternalLink, FolderOpen, RefreshCw } from 'lucide-react'
import { cc, timeAgo, type IntegrationRecord } from '../lib/api'
import { usePoll } from '../lib/visibility'
import { HEALTH_WORDS, layoutConnections, leafDetail, linkPath, mapSummary, shortName, recordHealth, type Health } from '../lib/topology'

const STROKE: Record<Health, string> = { ok: 'var(--color-ok)', warn: 'var(--color-warn)', fix: 'var(--color-bad)', bad: 'var(--color-bad)', idle: 'var(--color-line-strong)' }
const DASH: Record<Health, string | undefined> = { ok: undefined, warn: '5 3', fix: '5 3', bad: '2 4', idle: '2 4' }
const ROOT_W = 70, HUB_W = 78, BOX_H = 26

type Load = { kind: 'loading' } | { kind: 'unavailable' } | { kind: 'error'; message: string } | { kind: 'ready'; records: IntegrationRecord[]; at?: string }

function Mark({ x, y, health }: { x: number; y: number; health: Health }) {
  const c = STROKE[health]
  if (health === 'ok') return <circle cx={x} cy={y} r={5} fill={c} stroke="var(--color-surface)" strokeWidth={2} />
  if (health === 'warn') return <path d={`M${x} ${y - 6}L${x + 6} ${y}L${x} ${y + 6}L${x - 6} ${y}Z`} fill={c} stroke="var(--color-surface)" strokeWidth={2} />
  if (health === 'fix') return <path d={`M${x} ${y - 6}L${x + 6} ${y + 5}L${x - 6} ${y + 5}Z`} fill={c} stroke="var(--color-surface)" strokeWidth={2} />
  if (health === 'bad') return <circle cx={x} cy={y} r={4.5} fill="var(--color-surface)" stroke={c} strokeWidth={2} />
  return <line x1={x - 4} y1={y} x2={x + 4} y2={y} stroke={c} strokeWidth={2} strokeLinecap="round" />
}

function Link({ d, health }: { d: string; health: Health }) {
  return (
    <g>
      <path d={d} fill="none" stroke={STROKE[health]} strokeWidth={health === 'ok' ? 2 : 1.5} strokeDasharray={DASH[health]} opacity={health === 'ok' ? 0.85 : 0.6} />
      {health === 'ok' && <path d={d} fill="none" stroke={STROKE[health]} strokeWidth={2} className="conn-flow" />}
    </g>
  )
}

export function ConnectionMap({ onOpenHealth }: { onOpenHealth?: () => void }) {
  const [load, setLoad] = useState<Load>({ kind: 'loading' })
  const [busy, setBusy] = useState(false)
  const [sel, setSel] = useState<string | null>(null)
  const fetchMap = useCallback(async (force = false) => {
    const api = cc()
    if (!api.integrationsStatus) { setLoad({ kind: 'unavailable' }); return }
    setBusy(true)
    try {
      const r = await api.integrationsStatus({ force })
      if (r?.ok) setLoad({ kind: 'ready', records: r.records || [], at: r.at })
      else setLoad({ kind: 'error', message: r?.locked ? 'Unlock to see connections.' : (r?.error || 'The check did not answer.') })
    } catch (e: any) {
      setLoad({ kind: 'error', message: e?.message || String(e) })
    } finally { setBusy(false) }
  }, [])
  usePoll(() => fetchMap(false), 60000)

  const map = useMemo(() => load.kind === 'ready' ? layoutConnections(load.records) : null, [load])
  const picked = load.kind === 'ready' ? load.records.find(r => r.id === sel) || null : null

  if (load.kind === 'unavailable') return <p className="text-caption text-faint">The connection check is not available in this window.</p>

  return (
    <div className="space-y-2" data-connection-map>
      <div className="flex items-center gap-2">
        <p className="text-caption text-dim flex-1" role="status" aria-live="polite">
          {load.kind === 'loading' ? 'Checking connections.' : load.kind === 'error' ? load.message : map ? mapSummary(map) : ''}
          {load.kind === 'ready' && load.at && <span className="text-faint"> Checked {timeAgo(load.at)}.</span>}
        </p>
        <button type="button" className="btn btn-sm btn-ghost btn-icon" disabled={busy} onClick={() => void fetchMap(true)} aria-label="Check connections again" title="Check again">
          <RefreshCw size={14} aria-hidden="true" className={busy ? 'animate-spin' : ''} />
        </button>
      </div>

      {map && map.hubs.length > 0 && (
        <div className="rounded-[var(--radius-menu)] border border-line bg-bg p-3">
          <svg viewBox={`-2 0 ${map.width + 4} ${map.height}`} width="100%" role="group" aria-label={'Connection map. ' + mapSummary(map)} className="mx-auto block max-w-[400px] overflow-visible">
            {map.hubs.map(h => (
              <g key={'l-' + h.id}>
                <Link d={linkPath(map.root.x + ROOT_W, map.root.y, h.x, h.y)} health={h.health} />
                {h.leaves.map(l => <Link key={l.id} d={linkPath(h.x + HUB_W, h.y, l.x - 7, l.y)} health={l.health} />)}
              </g>
            ))}

            <g aria-hidden="true">
              <rect x={map.root.x} y={map.root.y - BOX_H / 2} width={ROOT_W} height={BOX_H} rx={BOX_H / 2} fill="var(--action-fill)" />
              <text x={map.root.x + ROOT_W / 2} y={map.root.y} dy="0.35em" textAnchor="middle" fontSize={11} fontWeight={600} fill="var(--action-ink)">{map.root.label}</text>
            </g>

            {map.hubs.map(h => {
              const clickable = !!h.record
              const on = clickable && sel === h.record!.id
              return (
                <g key={'h-' + h.id} data-hub={h.id}
                  {...(clickable ? { role: 'button', tabIndex: 0, 'aria-pressed': on, 'aria-label': `${h.label}: ${HEALTH_WORDS[h.health]}`,
                    onClick: () => setSel(on ? null : h.record!.id),
                    onKeyDown: (e: React.KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSel(on ? null : h.record!.id) } },
                    className: 'conn-node cursor-pointer' } : { 'aria-hidden': true })}>
                  <rect x={h.x} y={h.y - BOX_H / 2} width={HUB_W} height={BOX_H} rx={8}
                    fill={on ? 'var(--color-elevated)' : 'var(--color-surface)'} stroke={on ? 'var(--color-line-strong)' : 'var(--color-line)'} />
                  <Mark x={h.x + 13} y={h.y} health={h.health} />
                  <text x={h.x + 24} y={h.y} dy="0.35em" fontSize={11} fontWeight={600} fill="var(--color-ink)">{h.label}</text>
                </g>
              )
            })}

            {map.hubs.flatMap(h => h.leaves).map(l => {
              const on = sel === l.id
              return (
                <g key={'n-' + l.id} data-node={l.id} data-health={l.health} role="button" tabIndex={0} aria-pressed={on}
                  aria-label={`${l.label}: ${l.record.statusText || HEALTH_WORDS[l.health]}`} className="conn-node cursor-pointer"
                  onClick={() => setSel(on ? null : l.id)}
                  onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSel(on ? null : l.id) } }}>
                  <rect x={l.x - 12} y={l.y - 11} width={map.width - l.x + 12} height={22} rx={8}
                    fill={on ? 'var(--color-elevated)' : 'transparent'} className="conn-hit" />
                  <Mark x={l.x} y={l.y} health={l.health} />
                  <text x={l.x + 11} y={l.y} dy="0.35em" fontSize={11} fontWeight={on ? 600 : 400}
                    fill={l.health === 'ok' ? 'var(--color-ink)' : 'var(--color-dim)'}>{l.label}</text>
                </g>
              )
            })}
          </svg>
        </div>
      )}

      {map && (
        <ul className="flex flex-wrap gap-x-3 gap-y-1 text-caption text-faint" aria-label="Map key">
          {(['ok', 'warn', 'fix', 'bad'] as Health[]).map(h => (
            <li key={h} className="flex items-center gap-2">
              <svg width="12" height="12" viewBox="-6 -6 12 12" aria-hidden="true"><Mark x={0} y={0} health={h} /></svg>
              {HEALTH_WORDS[h]}{map.counts[h] ? ` (${map.counts[h]})` : ''}
            </li>
          ))}
        </ul>
      )}

      {picked && <Detail r={picked} onOpenHealth={onOpenHealth} />}
      {map && !picked && <p className="text-caption text-faint">Pick a service to see what it needs. Nothing here signs in or connects anything for you.</p>}
    </div>
  )
}

function Detail({ r, onOpenHealth }: { r: IntegrationRecord; onOpenHealth?: () => void }) {
  const h = recordHealth(r)
  const rep = r.repair
  return (
    <div className="rounded-[var(--radius-menu)] border border-line p-3 space-y-2" data-connection-detail={r.id}>
      <p className="text-body flex items-center gap-2">
        <svg width="12" height="12" viewBox="-6 -6 12 12" aria-hidden="true"><Mark x={0} y={0} health={h} /></svg>
        <span className="font-medium text-ink">{shortName(r)}</span>
        <span className="text-faint text-caption">{r.statusText || HEALTH_WORDS[h]}</span>
      </p>
      <p className="text-caption text-dim break-words">{leafDetail(r)}</p>
      {r.missing.length > 0 && <p className="text-caption text-faint">Missing: {r.missing.join(', ')}</p>}
      <div className="flex flex-wrap gap-2 pt-1">
        {rep?.kind === 'open-url' && <button type="button" className="btn btn-sm" onClick={() => void cc().openExternal(rep.target)}><ExternalLink size={12} aria-hidden="true" />{rep.label}</button>}
        {rep?.kind === 'open-path' && <button type="button" className="btn btn-sm" onClick={() => void cc().openPath(rep.target)}><FolderOpen size={12} aria-hidden="true" />{rep.label}</button>}
        {onOpenHealth && <button type="button" className="btn btn-sm btn-ghost" onClick={onOpenHealth}>See if it is working</button>}
      </div>
    </div>
  )
}
