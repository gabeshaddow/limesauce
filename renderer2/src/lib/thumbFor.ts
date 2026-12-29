// "Make a thumbnail" on the upload card asks Thumbnail maker for a picture for one post. The request waits
// here until it is used or cleared, because that page may not be on screen yet. Nothing starts by itself.
export type ThumbFor = { jobId: string; versionId: string; title: string; file: string }
export const THUMB_FOR_EVENT = 'ls:thumb-for'

let waiting: ThumbFor | null = null

export function askThumbnailFor(x: ThumbFor): void {
  waiting = x
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(THUMB_FOR_EVENT))
}
export function clearThumbnailAsk(): void { waiting = null }
/** apply() gets the waiting request now, and each new one while the page is open. */
export function onThumbnailAsked(apply: (x: ThumbFor) => void): () => void {
  const give = () => { if (waiting) apply(waiting) }
  give()
  if (typeof window === 'undefined') return () => {}
  window.addEventListener(THUMB_FOR_EVENT, give)
  return () => window.removeEventListener(THUMB_FOR_EVENT, give)
}
