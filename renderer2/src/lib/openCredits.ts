// Open the Credits window from anywhere (App mounts one host). Apart from the list itself (lib/credits.ts), so the
// button does not bring 50 KB of names into the first script.
import type { CreditFilter } from './credits.ts'
export type CreditsRequest = { filter?: CreditFilter }
export const CREDITS_OPEN = 'ls:credits-open'
export function openCredits(opts: CreditsRequest = {}) {
  try { window.dispatchEvent(new CustomEvent(CREDITS_OPEN, { detail: opts })) } catch { /* no window */ }
}
