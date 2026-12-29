// Memory (Obsidian vault) client — talks ONLY through the Electron bridge
// window.cc.vaultRequest against /api/memory/* routes on the local backend.
// Feature-detected: before the bridge is wired, memoryAvailable() === false.
// Writes are mtime-guarded: every write carries the mtime observed at load time,
// and the backend refuses stale writes (isStaleWrite detects the refusal).

import { asList, getVaultBridge, VaultError, vaultRequest, bridgeMissingMessage, type VaultMethod } from './vaultBridge.ts'

export interface MemoryNote {
  rel: string
  title?: string
  path?: string
  mtime?: number | string
  snippet?: string
}

export interface MemoryDoc {
  rel: string
  title?: string
  path?: string
  mtime: number | string
  content: string
  backup?: string
}

export interface MemoryWriteResult {
  ok: boolean
  mtime?: number | string
  backup?: string
  error?: string
}

/** Allowlisted /api/memory/* routes (documented for the parent's preload wiring). */
export const MEMORY_ROUTES: { method: VaultMethod; path: string; note: string }[] = [
  { method: 'GET', path: '/api/memory/search?q=', note: 'vault search' },
  { method: 'GET', path: '/api/memory/read?rel=', note: 'note content + mtime' },
  { method: 'GET', path: '/api/memory/graph', note: 'vault graph: nodes + edges from wikilinks' },
  { method: 'POST', path: '/api/memory/write', note: 'mtime-guarded write {rel,content,baseMtime}' },
]

export function memoryAvailable(): boolean {
  return getVaultBridge() !== null
}

export function memoryBridgeMissingMessage(): string {
  return bridgeMissingMessage().replace('vaultRequest)', 'vaultRequest, memory routes: ' + MEMORY_ROUTES.map(r => r.path).join(', ') + ')')
}

export const memorySearch = async (q: string): Promise<MemoryNote[]> => {
  const raw = await vaultRequest('GET', '/api/memory/search?q=' + encodeURIComponent(q))
  return normalizeNoteList(raw)
}

export const memoryRead = async (rel: string): Promise<MemoryDoc> => {
  const raw = await vaultRequest('GET', '/api/memory/read?rel=' + encodeURIComponent(rel))
  return normalizeDoc(raw)
}

// ---------------- vault graph (the brain) ----------------

export interface MemoryGraphNode {
  id: string        // vault-relative path
  title: string
  folder: string
  out: number
  in: number
  links: number     // in + out
  size: number      // bytes
}

export interface MemoryGraphEdge {
  from: string
  to: string
}

export interface MemoryGraphData {
  nodes: MemoryGraphNode[]
  edges: MemoryGraphEdge[]
  total: number
  linkCount: number
}

/** Full vault link-graph (nodes = notes, edges = resolved wikilinks/md links). */
export const memoryGraph = async (): Promise<MemoryGraphData> => {
  const raw = await vaultRequest('GET', '/api/memory/graph')
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('graph returned no data')
  const d = raw as Record<string, unknown>
  if (d.ok === false) throw new Error(String(d.error || 'graph request failed'))
  const rawNodes = Array.isArray(d.nodes) ? (d.nodes as Record<string, unknown>[]) : []
  const rawEdges = Array.isArray(d.edges) ? (d.edges as Record<string, unknown>[]) : []
  return {
    nodes: rawNodes
      .filter(n => n && n.id)
      .map(n => ({
        id: String(n.id),
        title: String(n.title || n.id),
        folder: String(n.folder || ''),
        out: Number(n.out || 0),
        in: Number(n.in || 0),
        links: Number(n.links || 0),
        size: Number(n.size || 0),
      })),
    edges: rawEdges
      .filter(e => e && e.from && e.to)
      .map(e => ({ from: String(e.from), to: String(e.to) })),
    total: Number(d.total || rawNodes.length),
    linkCount: Number(d.linkCount || rawEdges.length),
  }
}

/** Exact write contract: baseMtime = mtime observed when the note was loaded. */
export function writeBody(rel: string, content: string, baseMtime: number | string) {
  return { rel, content, baseMtime }
}

export async function memoryWrite(rel: string, content: string, baseMtime: number | string): Promise<MemoryWriteResult> {
  try {
    const raw = await vaultRequest('POST', '/api/memory/write', writeBody(rel, content, baseMtime))
    return typeof raw === 'object' && raw !== null ? (raw as MemoryWriteResult) : { ok: true }
  } catch (e) {
    // Refusals may arrive as thrown errors with a stale/conflict message.
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

/** True when the backend refused the write because the note changed on disk. */
export function isStaleWrite(r: MemoryWriteResult | string | null): boolean {
  if (!r) return false
  const msg = typeof r === 'string' ? r : r.error || (r as any).message || ''
  if (!r || (typeof r === 'object' && r.ok)) return false
  return /stale|conflict|409|changed on disk|mtime|modified since/i.test(msg)
}

// ---------------- pure normalization ----------------

const str = (v: unknown): string => (v === undefined || v === null ? '' : String(v))

export function normalizeNoteList(raw: unknown): MemoryNote[] {
  const list = asList(raw, ['items', 'notes', 'results', 'matches', 'hits'])
  if (!list) return []
  return list
    .filter((n): n is Record<string, unknown> => !!n && typeof n === 'object')
    .map((n): MemoryNote | null => {
      const rel = str(n.rel) || str(n.path) || str(n.file) || str(n.name)
      if (!rel) return null
      const title = str(n.title) || rel.replace(/\\/g, '/').split('/').pop()?.replace(/\.md$/i, '') || rel
      return {
        rel,
        title,
        path: n.path !== undefined ? (str(n.path) || undefined) : undefined,
        mtime: (n.mtime ?? n.modifiedAt) as number | string | undefined,
        snippet: n.snippet !== undefined ? str(n.snippet) : undefined,
      }
    })
    .filter((n): n is MemoryNote => n !== null)
}

export function normalizeDoc(raw: unknown): MemoryDoc {
  if (!raw || typeof raw !== 'object') throw new Error('memory read returned an empty document')
  const d = raw as Record<string, unknown>
  const content = d.content ?? d.text ?? d.markdown
  const rel = str(d.rel) || str(d.path) || str(d.file)
  const mtime = d.mtime ?? d.modifiedAt
  if (typeof content !== 'string') throw new Error('memory read returned no content')
  if (!rel) throw new Error('memory read returned no rel path')
  if (mtime === undefined) throw new Error('memory read returned no mtime, refusing to edit without a base mtime')
  if (typeof mtime !== 'number' && typeof mtime !== 'string') throw new Error('memory read returned a bad mtime type')
  return {
    rel,
    title: d.title !== undefined ? str(d.title) : undefined,
    path: d.path !== undefined ? (str(d.path) || undefined) : undefined,
    mtime,
    content,
    backup: d.backup !== undefined ? (str(d.backup) || undefined) : d.backupPath !== undefined ? (str(d.backupPath) || undefined) : undefined,
  }
}

/** Format a vault mtime (ms epoch, s epoch, or ISO string) for display. */
export function formatMtime(m: number | string | undefined | null): string {
  if (m === undefined || m === null) return 'unknown'
  if (typeof m === 'string') return m
  if (!Number.isFinite(m) || m <= 0) return 'unknown'
  const t = m < 1e12 ? m * 1000 : m // auto-scale seconds → ms
  try {
    return new Date(t).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' })
  } catch {
    return 'unknown'
  }
}

export function isVaultError(e: unknown): e is VaultError {
  return e instanceof VaultError
}
