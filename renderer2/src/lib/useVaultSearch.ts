// Ctrl+K note search over the local vault index (vault-graph.cjs via window.cc.vaultRequest).
import { useEffect, useState } from 'react'
import { memorySearch } from './memory'

export interface SearchHit {
  source: string
  ref: string
  path?: string
  title: string
  snippet?: string
}

/** A vault-relative .md path that is safe to open, else null. */
export function sourceNotePath(hit: SearchHit): string | null {
  const path = hit.path || hit.ref
  if (hit.source !== 'vault' || !path || /(^[\/]|^[a-z]:|(^|[\/])\.\.([\/]|$))/i.test(path) || !/\.md$/i.test(path)) return null
  return path
}

export async function vaultSearch(query: string): Promise<SearchHit[]> {
  const term = query.trim()
  if (!term) return []
  const notes = await memorySearch(term)
  return notes.map(n => ({ source: 'vault', ref: n.rel, path: n.path || n.rel, title: n.title || n.rel, snippet: n.snippet }))
}

export function useVaultSearch(query: string, enabled = true) {
  const term = query.trim()
  const [state, setState] = useState<{ term: string; hits: SearchHit[]; busy: boolean; error: string | null }>({ term: '', hits: [], busy: false, error: null })
  useEffect(() => {
    if (!enabled || !term) { setState({ term, hits: [], busy: false, error: null }); return }
    let cancelled = false
    setState({ term, hits: [], busy: true, error: null })
    const timer = setTimeout(async () => {
      try {
        const hits = await vaultSearch(term)
        if (!cancelled) setState({ term, hits, busy: false, error: null })
      } catch (error) {
        if (!cancelled) setState({ term, hits: [], busy: false, error: error instanceof Error ? error.message : String(error) })
      }
    }, 180)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [term, enabled])
  // Never expose results for a previous query, even before the effect runs.
  return state.term === term && enabled ? state : { term, hits: [], busy: enabled && !!term, error: null }
}
