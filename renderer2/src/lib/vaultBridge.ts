// Local vault bridge: window.cc.vaultRequest(method, path, body?) -> main's in-process
// vault-graph.cjs (/api/memory/graph, search, read, write, create). No network, no NEXORA.

export type VaultMethod = 'GET' | 'POST'

type Bridge = (method: VaultMethod, path: string, body?: unknown) => Promise<unknown>

export class VaultError extends Error {
  code: string
  constructor(message: string, code = 'error') {
    super(message)
    this.code = code
  }
}

/** Feature-detect the bridge. Null outside Electron (tests, plain browser preview). */
export function getVaultBridge(): Bridge | null {
  try {
    const f = (globalThis as any)?.window?.cc?.vaultRequest
    return typeof f === 'function' ? ((f as Bridge).bind((globalThis as any).window.cc)) : null
  } catch {
    return null
  }
}

export function bridgeMissingMessage(): string {
  return 'The vault bridge (window.cc.vaultRequest) is not available. Open this page inside the app.'
}

function extractMessage(e: unknown): string {
  if (e instanceof Error) return e.message
  if (typeof e === 'string') return e
  if (e && typeof e === 'object') {
    const o = e as any
    if (typeof o.message === 'string') return o.message
    if (typeof o.error === 'string') return o.error
    try { return JSON.stringify(e) } catch { return 'request failed' }
  }
  return 'request failed'
}

export async function vaultRequest<T = unknown>(method: VaultMethod, path: string, body?: unknown): Promise<T> {
  const bridge = getVaultBridge()
  if (!bridge) throw new VaultError(bridgeMissingMessage(), 'no-bridge')
  try {
    return (await bridge(method, path, body)) as T
  } catch (e) {
    throw new VaultError(extractMessage(e), e instanceof VaultError ? e.code : 'request')
  }
}

export function asList(raw: unknown, keys: string[] = ['items', 'results', 'notes', 'notes_list']): unknown[] | null {
  if (Array.isArray(raw)) return raw
  if (raw && typeof raw === 'object') {
    for (const k of keys) {
      const v = (raw as any)[k]
      if (Array.isArray(v)) return v
    }
  }
  return null
}
