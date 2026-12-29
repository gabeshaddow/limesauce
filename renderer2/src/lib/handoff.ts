// Hand text from the Home chat (or the enhancer) to another page. The page may
// not be mounted yet, so the request is kept for a few seconds and read when it
// mounts, as well as announced with a window event for pages already open.
export const HANDOFF_EVENT = 'cc:handoff'
const KEEP_MS = 15000

export type HandoffTarget = 'agents' | 'music' | 'brain' | 'scripts' | 'creative' | 'studio' | 'studio-model' | 'easyvideo'
export interface Handoff { to: HandoffTarget; text: string; scene?: string; settings?: Record<string, unknown>; at: number }

const pending = new Map<HandoffTarget, Handoff>()

export function requestHandoff(h: Omit<Handoff, 'at'>): void {
  const full = { ...h, at: Date.now() }
  pending.set(h.to, full)
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(HANDOFF_EVENT, { detail: full }))
}

/** Take (and clear) a fresh request for this page. */
export function takeHandoff(to: HandoffTarget, now: number = Date.now()): Handoff | null {
  const h = pending.get(to)
  if (!h) return null
  pending.delete(to)
  return now - h.at < KEEP_MS ? h : null
}

/** Subscribe a page: calls apply() for a pending request now and for each new one. */
export function onHandoff(to: HandoffTarget, apply: (h: Handoff) => void): () => void {
  const first = takeHandoff(to)
  if (first) apply(first)
  if (typeof window === 'undefined') return () => {}
  const h = (e: Event) => { const d = (e as CustomEvent<Handoff>).detail; if (d && d.to === to) { const t = takeHandoff(to); if (t) apply(t) } }
  window.addEventListener(HANDOFF_EVENT, h)
  return () => window.removeEventListener(HANDOFF_EVENT, h)
}
