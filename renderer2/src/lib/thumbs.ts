// Real thumbnails for local files, from the one main-process service (media-thumbs.cjs).
// A card asks once, when it first comes on screen; the answer is kept for the session so
// scrolling back, switching pages or a second card for the same file never asks again.

export type ThumbKind = 'video' | 'image' | 'audio' | 'other'
export type ThumbSource = 'frame' | 'image' | 'cover' | 'wave' | null
export type ThumbResult = { ok: boolean; kind?: ThumbKind; file?: string | null; source?: ThumbSource; error?: string; locked?: boolean }

const VIDEO = /\.(mp4|mov|m4v|mkv|webm|avi|wmv|flv|mpg|mpeg|ts|mts|m2ts|3gp|ogv)$/i
const IMAGE = /\.(png|jpe?g|webp|gif|bmp|tiff?|avif|heic|jfif)$/i
const AUDIO = /\.(mp3|wav|m4a|aac|flac|ogg|oga|opus|wma|aiff?)$/i

/** The kind of a file from its name (the same lists the main process uses). A ComfyUI /view URL is read by its filename. */
export function thumbKind(file: string | null | undefined): ThumbKind {
  const raw = String(file || '')
  const named = /[?&]filename=([^&#]+)/i.exec(raw)
  const f = named ? decodeURIComponent(named[1]) : raw.replace(/[?#].*$/, '')
  if (VIDEO.test(f)) return 'video'
  if (IMAGE.test(f)) return 'image'
  if (AUDIO.test(f)) return 'audio'
  return 'other'
}

/** A local path the service can read: a Windows or POSIX absolute path, or a file:/// URL turned back into one. */
export function localPath(ref: string | null | undefined): string | null {
  const s = String(ref || '').trim()
  if (!s) return null
  if (/^file:\/\//i.test(s)) {
    try { return decodeURIComponent(s.replace(/^file:\/\/\/?/i, '')).replace(/^\/([A-Za-z]:)/, '$1') } catch { return null }
  }
  if (/^[A-Za-z]:[\\/]/.test(s) || s.startsWith('\\\\') || s.startsWith('/')) return s
  return null
}

/** Plain words under a thumbnail when it is not a picture of the thing itself. */
export function sourceLabel(source: ThumbSource): string {
  if (source === 'wave') return 'Sound wave'
  return ''
}

/** Words for the empty tile: what the thing is, and why there is no picture. */
export function emptyLabel(kind: ThumbKind, error?: string): string {
  if (error && /not there/i.test(error)) return 'File is missing'
  if (kind === 'other') return 'No preview for this kind of file'
  return 'No preview yet'
}

const LOCAL_SERVER = /^https?:\/\/(?:127\.0\.0\.1|localhost):\d+\//i

/**
 * What a card holds, as something the thumbnail service can read: a local path (or file:/// URL) or a
 * URL from this PC's own media server or ComfyUI. `play` is what a video element plays on hover.
 * A web link is never sent: its picture is not this app's to make.
 */
export function thumbRef(ref: string | null | undefined): { key: string; play: string } | null {
  const p = localPath(ref)
  if (p) return { key: p, play: '' }
  const s = String(ref || '').trim()
  return LOCAL_SERVER.test(s) ? { key: s, play: s } : null
}

/**
 * Of a card's file and URL, the one a thumbnail can be made from or shown as it is: a local path, this
 * PC's own media server or ComfyUI, or a URL the page can show. Some records keep only a bare file name
 * in `file` (Creative Studio outputs: "Studio_00004_.png"), which on its own leads nowhere, so the URL wins.
 */
export function mediaRef(...refs: (string | null | undefined)[]): string {
  const usable = (r: string) => !!thumbRef(r) || /^(blob:|data:|https?:)/i.test(r)
  const list = refs.map(r => String(r || '').trim()).filter(Boolean)
  return list.find(usable) || list[0] || ''
}

/**
 * True when previews must stay still: the app's own Reduced motion choice (theme.tsx sets
 * data-motion="static" on the page) or the system setting. Either one stops hover playback.
 */
export function motionStill(doc: { documentElement?: { getAttribute(n: string): string | null } } | undefined = typeof document !== 'undefined' ? document : undefined,
  mm: ((q: string) => { matches: boolean }) | undefined = typeof matchMedia !== 'undefined' ? matchMedia : undefined): boolean {
  if (doc?.documentElement?.getAttribute('data-motion') === 'static') return true
  return !!mm && mm('(prefers-reduced-motion: reduce)').matches
}

type Getter = (file: string, o?: { width?: number }) => Promise<ThumbResult>

/**
 * A session cache in front of the service. Failed asks are kept too, so a broken file is not asked
 * again and again, but only for `failMs`: a file that was still being written (a result that has just
 * landed) or was missing for a moment gets a fresh ask the next time its card comes on screen.
 */
export function createThumbCache(get: Getter | undefined, max = 2000, { failMs = 30000, now = () => Date.now() }: { failMs?: number; now?: () => number } = {}) {
  const done = new Map<string, ThumbResult>()
  const failedAt = new Map<string, number>()
  const asking = new Map<string, Promise<ThumbResult>>()
  const keyOf = (file: string, width: number) => file.toLowerCase() + '|' + width
  const fresh = (k: string): ThumbResult | undefined => {
    const hit = done.get(k)
    if (hit && failedAt.has(k) && now() - (failedAt.get(k) || 0) > failMs) { done.delete(k); failedAt.delete(k); return undefined }
    return hit
  }
  return {
    peek(file: string, width = 320): ThumbResult | undefined { return fresh(keyOf(file, width)) },
    async get(file: string, width = 320): Promise<ThumbResult> {
      const k = keyOf(file, width)
      const hit = fresh(k)
      if (hit) return hit
      const run = asking.get(k)
      if (run) return run
      if (!get) return { ok: false, file: null, error: 'Not available here.' }
      const p = get(file, { width }).then(r => (r && typeof r === 'object' ? r : { ok: false, file: null }), () => ({ ok: false, file: null, error: 'No preview yet' } as ThumbResult))
        .then(r => {
          if (!r.locked) {
            done.set(k, r)
            if (!r.file && r.kind !== 'other') failedAt.set(k, now()); else failedAt.delete(k)
            if (done.size > max) { const first = done.keys().next().value as string; done.delete(first); failedAt.delete(first) }
          }
          asking.delete(k); return r
        })
      asking.set(k, p)
      return p
    },
    forget(file?: string) { if (!file) { done.clear(); failedAt.clear(); return } for (const k of [...done.keys()]) if (k.startsWith(file.toLowerCase() + '|')) { done.delete(k); failedAt.delete(k) } },
  }
}

let shared: ReturnType<typeof createThumbCache> | null = null
/** The app's one cache, bound to window.cc.thumbGet. */
export function thumbCache() {
  if (!shared) {
    const cc = (typeof window !== 'undefined' ? (window as unknown as { cc?: { thumbGet?: Getter } }).cc : undefined)
    shared = createThumbCache(cc?.thumbGet ? (f, o) => cc.thumbGet!(f, o) : undefined)
  }
  return shared
}
