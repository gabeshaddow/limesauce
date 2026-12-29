// Pure helpers for the shared JobProgress row (unit-tested in tests/jobProgress.test.ts).
// One vocabulary for every long job: Fireplace one-shot, Clips, Studio IQ crawls, Post Studio.

export type JobPhase = 'running' | 'queued' | 'waiting-gpu' | 'paused' | 'starting'

/** The bar only appears once a job has run this long, so quick jobs never flash a bar. */
export const BAR_AFTER_MS = 10_000

/** ISO string, epoch ms or null -> epoch ms (null when unknown). */
export function toMs(t: string | number | null | undefined): number | null {
  if (t == null || t === '') return null
  if (typeof t === 'number') return Number.isFinite(t) ? t : null
  const n = Date.parse(t)
  return Number.isFinite(n) ? n : null
}

/** "42 s", "4 min 12 s", "1 h 03 min". Never negative. */
export function fmtElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 60) return `${s} s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m} min ${String(s % 60).padStart(2, '0')} s`
  const h = Math.floor(m / 60)
  return `${h} h ${String(m % 60).padStart(2, '0')} min`
}

/** 0..100, or null when the job does not report a percent. */
export function clampPct(p: number | null | undefined): number | null {
  if (p == null || !Number.isFinite(p)) return null
  return Math.max(0, Math.min(100, Math.round(p)))
}

/** Percent from a detail line like "Transcribing 62%" (OpenShorts log lines). */
export function pctFromText(text: string | null | undefined): number | null {
  const m = /(\d{1,3}(?:\.\d+)?)\s*%/.exec(String(text || ''))
  return m ? clampPct(Number(m[1])) : null
}

/** What the bar shows: hidden for the first 10 s, then determinate (pct) or indeterminate. */
export function barMode(elapsedMs: number | null, pct: number | null, phase: JobPhase): 'hidden' | 'determinate' | 'indeterminate' {
  if (phase !== 'running' && phase !== 'starting') return 'hidden'
  if (elapsedMs == null || elapsedMs < BAR_AFTER_MS) return 'hidden'
  return pct == null ? 'indeterminate' : 'determinate'
}

/** The waiting words shown instead of a bar: GPU wait, queue position, plain queued, paused. */
export function waitLabel(phase: JobPhase, queuePosition?: number | null): string | null {
  if (phase === 'waiting-gpu') return 'Waiting for GPU'
  if (phase === 'queued') return queuePosition ? `Queue position ${queuePosition}` : 'Queued'
  if (phase === 'paused') return 'Paused'
  return null
}

/** Map each feature's own status words onto the shared phases. */
export function phaseOf(status: string | null | undefined): JobPhase {
  switch (status) {
    case 'waiting-gpu': return 'waiting-gpu'
    case 'queued': case 'waiting': return 'queued'
    case 'paused': return 'paused'
    case 'submitting': case 'starting': return 'starting'
    default: return 'running'
  }
}
