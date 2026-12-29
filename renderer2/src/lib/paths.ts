// Machine roots for the renderer. Resolved once from the main process
// (cc:paths, backed by paths.cjs) so no view hardcodes a user folder.
import { useEffect, useState } from 'react'
import { cc, CcPaths } from './api'

let cached: CcPaths | null = null
let pending: Promise<CcPaths | null> | null = null

export function loadPaths(): Promise<CcPaths | null> {
  if (cached) return Promise.resolve(cached)
  if (!pending) {
    pending = Promise.resolve()
      .then(() => (cc().paths ? cc().paths!() : Promise.resolve(null)))
      .then(p => { cached = p || null; return cached })
      .catch(() => null)
      .finally(() => { pending = null })
  }
  return pending
}

export function usePaths(): CcPaths | null {
  const [paths, setPaths] = useState<CcPaths | null>(cached)
  useEffect(() => { let on = true; loadPaths().then(p => { if (on) setPaths(p) }); return () => { on = false } }, [])
  return paths
}
