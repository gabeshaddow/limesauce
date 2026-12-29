// Studio generation Cancel helpers shared by Fireplace and Creative Studio.
// The backend (studio-jobs.cjs) only removes or interrupts the ComfyUI job a
// generation queued itself, matched by prompt_id; these helpers make the id the
// renderer sends and turn the result into plain words.

export type StudioCancelState = 'removed' | 'interrupted' | 'before-queue' | 'not-in-queue'
export interface StudioCancelReply { ok: boolean; state?: StudioCancelState; error?: string }

/** A unique id for one generation run, sent as `jobId` with studioGenerate. */
export function newStudioJobId(prefix = 'studio'): string {
  const safe = String(prefix || 'studio').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'studio'
  return `${safe}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

/** One plain sentence for the result of pressing Cancel. */
export function cancelMessage(r: StudioCancelReply | null | undefined): string {
  if (!r) return 'Cancel is not available in this version of the app. Restart LimeSauce to get it.'
  if (!r.ok) return 'Could not cancel: ' + (r.error || 'unknown reason') + '.'
  switch (r.state) {
    case 'removed': return 'Cancelled. It was taken out of the ComfyUI queue before it started.'
    case 'interrupted': return 'Cancelled. ComfyUI stopped it.'
    case 'before-queue': return 'Cancelled before it reached ComfyUI.'
    case 'not-in-queue': return 'It had already finished, so there was nothing to cancel.'
    default: return 'Cancelled.'
  }
}

/** Running Studio jobs, newest first. */
export function sortActive<T extends { startedAt: number }>(jobs: T[] | null | undefined): T[] {
  return [...(jobs || [])].sort((a, b) => b.startedAt - a.startedAt)
}
