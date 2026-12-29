// The profile name (greeting, rail profile). One source: the owner profile (owner.json, Settings > Profile)
// on this PC. localStorage keeps the last value so the first paint has it; empty until set, so the public
// build never shows someone else's name.
import { useSyncExternalStore } from 'react'

const KEY = 'ls-profile-name'
const listeners = new Set<() => void>()
type Owner = Record<string, unknown> & { name?: string }
type Bridge = { owner?: (op: 'get' | 'set', a?: unknown) => Promise<{ ok: boolean; owner?: Owner }> }
const bridge = (): Bridge => (globalThis as unknown as { window?: { cc?: Bridge } }).window?.cc || {}

export function cleanName(v: unknown): string {
  return typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, 40) : ''
}
export function getProfileName(): string {
  try { return cleanName(localStorage.getItem(KEY)) } catch { return '' }
}
function store(n: string) {
  try { n ? localStorage.setItem(KEY, n) : localStorage.removeItem(KEY) } catch {}
  listeners.forEach(l => l())
}
/** Re-read the name from the owner profile (after Settings > Profile saves, and once at start). */
export function refreshProfileName(): Promise<void> {
  const ask = bridge().owner
  if (!ask) return Promise.resolve()
  return ask('get').then(r => { if (r && r.ok && r.owner) store(cleanName(r.owner.name)) }).catch(() => {})
}
/** Save the name into the owner profile. Only the name is sent: main.js keeps the rest as saved. */
export function setProfileName(v: string) {
  const n = cleanName(v)
  store(n)
  const ask = bridge().owner
  if (!ask) return
  void ask('set', { owner: { name: n } }).catch(() => {})
}
export function initialOf(name: string): string {
  return name ? name[0].toUpperCase() : '?'
}
let started = false
export function useProfileName(): string {
  if (!started) { started = true; void refreshProfileName() }
  return useSyncExternalStore(cb => { listeners.add(cb); return () => { listeners.delete(cb) } }, getProfileName, () => '')
}
