// Media URLs that outlive an app launch.
//
// The main process serves ComfyUI outputs and model previews from a local
// media server: http://127.0.0.1:PORT/output-HASH.ext (HASH = file identity)
// and http://127.0.0.1:PORT/HASH.ext (model previews). The port is fixed
// (37840) but falls back to the next free one, and older launches used a random
// port, so any URL saved in the renderer (Create tray history, media stores,
// uploads) can point at a dead port. These helpers rewrite such URLs to the
// live port by file identity, map paths under the old model library
// (OneDrive/Desktop/models moved to ~/models) to the new root, and repair any
// <img>/<video>/<audio> that still fails with a stale URL.

export const MEDIA_PORT_DEFAULT = 37840

let livePort = MEDIA_PORT_DEFAULT

export function mediaPortNow(): number { return livePort }
export function setMediaPort(port: unknown): void {
  const n = Number(port)
  if (!Number.isInteger(n) || n <= 0 || n > 65535 || n === livePort) return
  livePort = n
  for (const tell of portListeners) tell()
}

const portListeners = new Set<() => void>()
/** Runs when the live port turns out to be another one than links were fixed for so far. */
export function onMediaPort(tell: () => void): void { portListeners.add(tell) }

const MEDIA_RE = /^http:\/\/(?:127\.0\.0\.1|localhost):(\d+)\/((?:output-)?[0-9a-f]{20}\.[a-z0-9]+)((?:[?#].*)?)$/i
const LEGACY_MODELS_RE = /^(file:\/\/\/[A-Za-z]:\/Users\/[^/]+\/)OneDrive\/Desktop\/models\//i

/** One URL with a stale media-server port or old model root rewritten. Other URLs come back unchanged. */
export function fixMediaUrl(url: string, port: number = livePort): string {
  if (typeof url !== 'string' || !url) return url
  const m = MEDIA_RE.exec(url)
  if (m) return Number(m[1]) === port ? url : `http://127.0.0.1:${port}/${m[2]}${m[3] || ''}`
  if (LEGACY_MODELS_RE.test(url)) return url.replace(LEGACY_MODELS_RE, '$1models/')
  return url
}

/** Walks saved JSON (records, stores) and rewrites every media string. Returns the same object when nothing changed. */
export function fixMediaDeep<T>(value: T, port: number = livePort): T {
  if (typeof value === 'string') return fixMediaUrl(value, port) as unknown as T
  if (Array.isArray(value)) {
    let changed = false
    const out = value.map(v => { const n = fixMediaDeep(v, port); if (n !== v) changed = true; return n })
    return (changed ? out : value) as unknown as T
  }
  if (value && typeof value === 'object') {
    let changed = false
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const n = fixMediaDeep(v, port); if (n !== v) changed = true; out[k] = n
    }
    return (changed ? out : value) as T
  }
  return value
}

/** Renderer keys that persist media URLs. */
export const MEDIA_STORAGE_KEYS = ['openhiggsfield.history.v1', 'openhiggsfield.imageMedia.v1', 'openhiggsfield.videoMedia.v1', 'openhiggsfield.uploads.v1']

/** Rewrites saved localStorage records in place. Returns the keys it changed. */
export function migrateStoredMedia(storage: Pick<Storage, 'getItem' | 'setItem'> | undefined, port: number = livePort, keys: string[] = MEDIA_STORAGE_KEYS): string[] {
  const changed: string[] = []
  if (!storage) return changed
  for (const key of keys) {
    let raw: string | null = null
    try { raw = storage.getItem(key) } catch { continue }
    if (!raw) continue
    let parsed: unknown
    try { parsed = JSON.parse(raw) } catch { continue }
    const fixed = fixMediaDeep(parsed, port)
    if (fixed !== parsed) {
      try { storage.setItem(key, JSON.stringify(fixed)); changed.push(key) } catch { /* quota */ }
    }
  }
  return changed
}

const REPAIRED = 'data-media-repaired'

/** Capture-phase error listener: a media element that failed on a stale URL gets the fixed one, once. */
export function installMediaRepair(doc: Document = document): () => void {
  const onError = (ev: Event) => {
    const el = ev.target as HTMLElement | null
    if (!el || !(el instanceof HTMLImageElement || el instanceof HTMLMediaElement || el instanceof HTMLSourceElement)) return
    if (el.getAttribute(REPAIRED)) return
    const src = el.getAttribute('src') || ''
    const fixed = fixMediaUrl(src)
    if (!src || fixed === src) return
    el.setAttribute(REPAIRED, '1')
    el.setAttribute('src', fixed)
    const media = el instanceof HTMLSourceElement ? el.parentElement : el
    if (media instanceof HTMLMediaElement) { try { media.load() } catch { /* detached */ } }
  }
  doc.addEventListener('error', onError, true)
  return () => doc.removeEventListener('error', onError, true)
}

/** Startup: ask main for the live port, migrate saved records, install the repair listener. */
export async function initMedia(): Promise<void> {
  installMediaRepair()
  try {
    const cc = (window as unknown as { cc?: { mediaPort?: () => Promise<number> } }).cc
    if (cc?.mediaPort) {
      // The server binds asynchronously; a 0 answer means not yet listening.
      for (let i = 0; i < 10; i++) {
        const p = await cc.mediaPort()
        if (p) { setMediaPort(p); break }
        await new Promise(r => setTimeout(r, 300))
      }
    }
  } catch { /* older main process: keep the default */ }
  try { migrateStoredMedia(typeof localStorage === 'undefined' ? undefined : localStorage) } catch { /* denied store */ }
}
