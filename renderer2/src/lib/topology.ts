// Connection map (Settings): turns the live integration records (cc:integrations:status) into a laid-out
// tree. LimeSauce sits on the left, the hubs in the middle (This PC, the Hermes agent, Other), each service
// on the right. A record id it has never seen lands under Other, so a new check shows up with no change here.
// Pure: no React, no bridge. Run its tests with node --test tests/topology.test.ts
import type { IntegrationRecord, IntegrationStatus } from './api/system.ts'

export type Health = 'ok' | 'warn' | 'fix' | 'bad' | 'idle'
export type HubId = 'pc' | 'hermes' | 'other'

/** Services LimeSauce reaches on this computer. */
const ON_PC = ['comfyui', 'llama', 'faceless', 'obsidian', 'postiz', 'xport']
/** Accounts and chat apps that go through the Hermes agent. */
const VIA_HERMES = ['claude', 'openai', 'codex', 'discord', 'composio']

const SHORT: Record<string, string> = {
  comfyui: 'Picture engine', llama: 'Chat model', faceless: 'Voices',
  obsidian: 'Notes', postiz: 'Post scheduler', xport: 'Xport Studio', claude: 'Claude', openai: 'ChatGPT',
  codex: 'Codex', discord: 'Discord', composio: 'Composio', hermes: 'Hermes agent',
}

export const HEALTH_WORDS: Record<Health, string> = { ok: 'Connected', warn: 'Needs sign-in', fix: 'Set up, not working', bad: 'Off', idle: 'Not checked' }

export function healthOf(s: IntegrationStatus | undefined): Health {
  if (s === 'connected') return 'ok'
  if (s === 'needs_auth') return 'warn'
  if (s === 'disconnected' || s === 'error') return 'bad'
  return 'idle'
}

/** One service's state. Set up but failing is not the same as off. */
export function recordHealth(r: Pick<IntegrationRecord, 'status' | 'setUp'>): Health {
  const h = healthOf(r.status)
  return h === 'bad' && r.setUp ? 'fix' : h
}

export function shortName(r: Pick<IntegrationRecord, 'id' | 'name'>): string {
  return SHORT[r.id] || String(r.name || r.id).split(/ \(| \/ /)[0].trim() || r.id
}

export interface MapLeaf { id: string; label: string; health: Health; x: number; y: number; record: IntegrationRecord }
export interface MapHub { id: HubId; label: string; health: Health; x: number; y: number; record?: IntegrationRecord; leaves: MapLeaf[] }
export interface ConnectionMap {
  width: number; height: number
  root: { x: number; y: number; label: string }
  hubs: MapHub[]
  counts: Record<Health, number>
}

/** A hub's own colour: Hermes uses its record; This PC and Other take their best child, so one live
    service is enough to show the link is up. */
function hubHealth(leaves: MapLeaf[], own?: IntegrationRecord): Health {
  if (own) return recordHealth(own)
  if (leaves.some(l => l.health === 'ok')) return 'ok'
  if (leaves.some(l => l.health === 'warn')) return 'warn'
  if (leaves.some(l => l.health === 'fix')) return 'fix'
  if (leaves.some(l => l.health === 'bad')) return 'bad'
  return 'idle'
}

export interface LayoutOpts { width?: number; rowH?: number; hubGap?: number; pad?: number }

export function layoutConnections(records: IntegrationRecord[], opts: LayoutOpts = {}): ConnectionMap {
  const width = opts.width ?? 326, rowH = opts.rowH ?? 26, hubGap = opts.hubGap ?? 14, pad = opts.pad ?? 14
  const byId = new Map(records.map(r => [r.id, r]))
  const pick = (ids: string[]) => ids.map(id => byId.get(id)).filter((r): r is IntegrationRecord => !!r)
  const known = new Set([...ON_PC, ...VIA_HERMES, 'hermes'])
  const groups: { id: HubId; label: string; own?: IntegrationRecord; recs: IntegrationRecord[] }[] = [
    { id: 'pc', label: 'This PC', recs: pick(ON_PC) },
    { id: 'hermes', label: 'Hermes', own: byId.get('hermes'), recs: pick(VIA_HERMES) },
    { id: 'other', label: 'Other', recs: records.filter(r => !known.has(r.id)) },
  ]
  // Hermes stays on the map when its record exists, even with nothing under it.
  const shown = groups.filter(g => g.recs.length || g.own)
  // Left edges of each column: LimeSauce box, hub boxes, service dots.
  const rootX = 0, hubX = Math.round(width * 0.32), leafX = Math.round(width * 0.7)
  let y = pad
  const hubs: MapHub[] = shown.map(g => {
    const rows = Math.max(1, g.recs.length)
    const top = y
    const leaves = g.recs.map((r, i) => ({ id: r.id, label: shortName(r), health: recordHealth(r), x: leafX, y: top + i * rowH + rowH / 2, record: r }))
    y += rows * rowH + hubGap
    return { id: g.id, label: g.label, health: hubHealth(leaves, g.own), x: hubX, y: top + (rows * rowH) / 2, record: g.own, leaves }
  })
  const height = Math.max(y - hubGap + pad, 60)
  const counts: Record<Health, number> = { ok: 0, warn: 0, fix: 0, bad: 0, idle: 0 }
  for (const r of records) counts[recordHealth(r)]++
  return { width, height, root: { x: rootX, y: height / 2, label: 'LimeSauce' }, hubs, counts }
}

/** A smooth left-to-right link between two points (cubic, horizontal tangents). */
export function linkPath(x1: number, y1: number, x2: number, y2: number): string {
  const mx = Math.round((x1 + x2) / 2)
  return `M${x1} ${y1} C${mx} ${y1} ${mx} ${y2} ${x2} ${y2}`
}

/** One line for the map's heading. */
export function mapSummary(c: ConnectionMap): string {
  const total = c.counts.ok + c.counts.warn + c.counts.fix + c.counts.bad + c.counts.idle
  if (!total) return 'No connections reported yet.'
  const parts = [`${c.counts.ok} of ${total} connected`]
  if (c.counts.warn) parts.push(`${c.counts.warn} need${c.counts.warn === 1 ? 's' : ''} a sign-in`)
  if (c.counts.fix) parts.push(`${c.counts.fix} set up but not working`)
  if (c.counts.bad) parts.push(`${c.counts.bad} off`)
  return parts.join(', ') + '.'
}

/** What to tell the person about one service, in plain words. */
export function leafDetail(r: IntegrationRecord): string {
  if (r.status === 'connected') return r.evidence || 'Answering.'
  if (r.repair?.kind === 'user-action' && r.repair.target) return r.repair.target
  return r.error || r.evidence || 'No details reported.'
}
