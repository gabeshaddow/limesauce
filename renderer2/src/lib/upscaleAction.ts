// Upscale action: one shared helper for every output card (Creative Studio, Clips, Fireplace,
// Editor export, Character reel), the same pattern as openInEditor. It queues the files, opens the Upscale
// page and the page adds them to its list. The queue survives the Upscale page not being mounted yet.
// The button for it is in the Send to menu (components/SendTo.tsx).
import { OPEN_PAGE_EVENT } from './kits.ts'
/** A local path from a path or a file:/// URL (media-server URLs carry no path and are skipped). */
export function localPath(p: string | null | undefined): string {
  const s = String(p || '').trim()
  if (!s) return ''
  if (/^file:\/\//i.test(s)) { try { return decodeURIComponent(s.replace(/^file:\/\/\/?/i, '')).replace(/\//g, '\\') } catch { return '' } }
  if (/^[a-z]:[\\/]/i.test(s) || s.startsWith('\\\\')) return s
  return ''
}

export const UPSCALE_OPEN_EVENT = 'cc:upscale-open'
export interface UpscaleRequest { files: string[]; origin?: string }
let pending: UpscaleRequest[] = []

const MEDIA = /\.(png|jpe?g|webp|bmp|tiff?|mp4|mov|webm|mkv|avi|m4v)$/i

/** Local image or video paths from paths or file:/// URLs (other URLs are skipped). */
export function upscalablePaths(files: (string | null | undefined)[]): string[] {
  return files.map(localPath).filter(p => !!p && MEDIA.test(p))
}

export function sendToUpscale(files: (string | null | undefined)[], opts: { origin?: string } = {}): boolean {
  const list = upscalablePaths(files)
  if (!list.length) return false
  pending.push({ files: list, ...opts })
  window.dispatchEvent(new CustomEvent(UPSCALE_OPEN_EVENT))
  window.dispatchEvent(new CustomEvent(OPEN_PAGE_EVENT, { detail: 'upscale' }))
  return true
}
export function takePendingUpscales(): UpscaleRequest[] { const p = pending; pending = []; return p }
