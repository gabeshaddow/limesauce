// Knowledge relock settings (kept on this PC in local storage).
// Unlock once and Knowledge stays open, also after a restart, unless one of these asks for a relock.
// minutes: relock after this many idle minutes (0 = never). onBlur: relock when the window loses focus.
export type Relock = { minutes: number; onBlur: boolean }
export const RELOCK_KEY = 'ls-knowledge-relock'
export const RELOCK_DEFAULT: Relock = { minutes: 0, onBlur: false }
export const RELOCK_MINUTES = [0, 2, 5, 10, 30, 60]
export const IDLE_EVENTS = ['pointerdown', 'pointermove', 'keydown', 'wheel'] as const

/** Parse a stored value; anything odd falls back to the defaults. */
export function parseRelock(raw: string | null | undefined): Relock {
  try {
    const v = JSON.parse(String(raw ?? ''))
    const minutes = Number(v?.minutes)
    return {
      minutes: Number.isFinite(minutes) && minutes >= 0 && minutes <= 240 ? Math.round(minutes) : RELOCK_DEFAULT.minutes,
      onBlur: typeof v?.onBlur === 'boolean' ? v.onBlur : RELOCK_DEFAULT.onBlur,
    }
  } catch { return { ...RELOCK_DEFAULT } }
}
export function readRelock(): Relock {
  try { return parseRelock(localStorage.getItem(RELOCK_KEY)) } catch { return { ...RELOCK_DEFAULT } }
}
export const RELOCK_EVENT = 'cc:knowledge-relock'
/** Should an unlock last across restarts? Only when nothing here asks for a relock. */
export const staysOpen = (r: Relock) => r.minutes === 0 && !r.onBlur
/** Tell the main process to keep Knowledge open, or to ask again next time. */
export function syncRemember() { void window.cc?.securityRemember?.(staysOpen(readRelock())) }
export function writeRelock(r: Relock) {
  try { localStorage.setItem(RELOCK_KEY, JSON.stringify(parseRelock(JSON.stringify(r)))) } catch { /* private mode */ }
  if (typeof window !== 'undefined' && window.dispatchEvent) window.dispatchEvent(new Event(RELOCK_EVENT))
}
