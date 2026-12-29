// Live preview timing (Editor monitor, Remove text).

/** Latency samples kept on window for the harness (edit type -> ms list). */
export function recordLatency(kind: string, ms: number): void {
  try {
    const w = window as unknown as { __ccLiveTimings?: Record<string, number[]> }
    const t = (w.__ccLiveTimings ||= {})
    ;(t[kind] ||= []).push(Math.round(ms))
  } catch { /* no window (tests) */ }
}
