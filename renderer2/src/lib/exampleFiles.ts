// Which example media files are on this PC (example-files.cjs in the main process). Examples are renders
// made on one PC; elsewhere they are missing, and a missing one is left out instead of shown broken.
// One request per set of URLs, shared by every card that asks.
import { useEffect, useState } from 'react'

type Present = Record<string, string>
/** The owner's own example lists from the personal pack (example-files.cjs packLists). */
export interface PackLists { engines: Record<string, unknown>; panels: Record<string, unknown[]> }
type Bridge = { examplesPresent?: (urls: string[]) => Promise<Present>; examplesLists?: () => Promise<PackLists> }
const bridge = (): Bridge => (window as unknown as { cc?: Bridge }).cc || {}
const cache = new Map<string, Promise<Present>>()

/** Ask once per distinct list. No bridge (browser preview) means nothing is present. */
export function presentFiles(urls: string[]): Promise<Present> {
  const key = [...new Set(urls)].sort().join('\n')
  let p = cache.get(key)
  if (!p) {
    const ask = bridge().examplesPresent
    p = ask ? ask([...new Set(urls)]).catch(() => ({})) : Promise.resolve({})
    cache.set(key, p)
  }
  return p
}

const EMPTY: PackLists = { engines: {}, panels: {} }
let lists: Promise<PackLists> | null = null
/** Ask once per app run. No bridge or no pack means empty lists. */
export function packLists(): Promise<PackLists> {
  if (!lists) {
    const ask = bridge().examplesLists
    lists = ask ? ask().then(r => ({ engines: (r && r.engines) || {}, panels: (r && r.panels) || {} })).catch(() => EMPTY) : Promise.resolve(EMPTY)
  }
  return lists
}
/** Empty lists until the pack answers, then the pack's lists. */
export function usePackLists(): PackLists {
  const [v, setV] = useState<PackLists>(EMPTY)
  useEffect(() => { let alive = true; void packLists().then(r => { if (alive) setV(r) }); return () => { alive = false } }, [])
  return v
}

/** null while checking, then { asked url: url on this PC } for the files that exist. */
export function usePresentFiles(urls: string[]): Present | null {
  const key = urls.join('\n')
  const [found, setFound] = useState<Present | null>(null)
  useEffect(() => {
    let alive = true
    setFound(null)
    void presentFiles(urls).then(r => { if (alive) setFound(r) })
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  return found
}

/** Keep the examples whose media is here, with their URLs swapped for this PC's. */
export function keepPresent<T extends { url: string; poster?: string }>(list: T[], found: Present | null): T[] {
  if (!found) return []
  return list.filter(e => found[e.url]).map(e => ({ ...e, url: found[e.url], poster: e.poster ? found[e.poster] : undefined }))
}
