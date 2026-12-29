// "Send to": one tool hands a file on this PC to another tool. The other tool may not be on
// screen yet, so the file waits here until that tool asks for it. Nothing runs by itself:
// the file (or link) is only put in the other tool's picker, and its own button starts the work.
export type FileTarget = 'gif' | 'clips' | 'post' | 'editor' | 'thumbnail' | 'easyvideo' | 'cover' | 'chat' | 'downloader' | 'scrapling'
export const SEND_FILE_EVENT = 'ls:send-file'

const waiting = new Map<FileTarget, string>()

export function sendFileTo(to: FileTarget, file: string): void {
  if (!file) return
  waiting.set(to, file)
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(SEND_FILE_EVENT, { detail: { to } }))
}
/** Take the waiting file for this tool, once. */
export function takeSentFile(to: FileTarget): string | null {
  const f = waiting.get(to) || null
  waiting.delete(to)
  return f
}
/** Subscribe a tool: apply() gets a waiting file now, and each file sent while the tool is open. */
export function onFileSent(to: FileTarget, apply: (file: string) => void): () => void {
  const take = (direct?: string) => { const f = takeSentFile(to) || direct; if (f) apply(f) }
  take()
  if (typeof window === 'undefined') return () => {}
  // The event may also carry the file itself, for a sender that is not part of this bundle.
  const h = (e: Event) => { const d = (e as CustomEvent<{ to: FileTarget; file?: string }>).detail; if (d?.to === to) take(typeof d.file === 'string' ? d.file : undefined) }
  window.addEventListener(SEND_FILE_EVENT, h)
  return () => window.removeEventListener(SEND_FILE_EVENT, h)
}
