// One-click automation in the renderer (hardening Phase 6): Run again, Save as preset, the shared presets
// (presets.json, one view per panel) and the health check. Bridge wrappers live here, not in api.ts.
import { cc } from './api.ts'

export type PresetPanel = 'studio' | 'studio-effects' | 'clips' | 'clips-run' | 'music' | 'upscale' | 'editor' | 'recipe' | 'job'
/** What to run again: a panel's own record or job id, or any job in the job engine (Agents > Live). */
export type RunRef = { panel: PresetPanel; id: string } | { jobId: string }
export interface SavedPreset { panel: PresetPanel; id: string; name: string; input: Record<string, unknown>; seed?: number | null; fromJob?: string; createdAt: string; updatedAt: string; builtin?: boolean }
export interface AutoReply { ok: boolean; locked?: boolean; error?: string | null; note?: string; id?: string; seed?: number | null; panel?: PresetPanel; preset?: SavedPreset; presets?: SavedPreset[]; input?: Record<string, unknown>; title?: string }

export type HealthStatus = 'ok' | 'warn' | 'bad'
export interface HealthFix { kind: 'start-services' | 'page' | 'external' | 'siq' | 'gateway' | 'llm-load' | 'ollama' | 'chat-setup'; label: string; page?: string; only?: string }
export interface HealthItem { id: string; name: string; status: HealthStatus; text: string; /** missing: never set up here. resting: off, starts by itself. starting: on its way. */ state?: 'missing' | 'resting' | 'starting'; /** Addresses, ports and process numbers: shown under Details. */ tech?: string; /** What a person has to do, in order. */ steps?: string[]; fix: HealthFix | null; details?: { file: string; pages: string[]; text: string; renamedTo?: string[] }[] }
/** How a fix is going, or how the last one went. */
export interface HealthWork { state: 'working' | 'done' | 'failed'; text: string; tech?: string }
export interface FixAllReply { ok: boolean; locked?: boolean; error?: string; fixed?: string[]; failed?: { name: string; error?: string }[] }
export interface HealthCheckReply { ok: boolean; locked?: boolean; error?: string; pending?: boolean; at?: string; ms?: number; counts?: Record<HealthStatus, number>; items?: HealthItem[]; work?: Record<string, HealthWork> }

type Bridge = {
  automation?: (op: string, ...a: unknown[]) => Promise<AutoReply>
  healthCheck?: (op: string, ...a: unknown[]) => Promise<HealthCheckReply & AutoReply & { page?: string }>
  onHealthChanged?: (cb: (r: HealthCheckReply) => void) => () => void
}
const bridge = () => cc() as unknown as Bridge
const missing = { ok: false, error: 'Restart LimeSauce to load Run again and presets.' }

export const automationApi = {
  available: () => !!bridge().automation,
  rerun: (ref: RunRef) => bridge().automation?.('rerun', ref) ?? Promise.resolve(missing as AutoReply),
  inputOf: (ref: RunRef) => bridge().automation?.('inputOf', ref) ?? Promise.resolve(missing as AutoReply),
  saveFrom: (ref: RunRef, name: string) => bridge().automation?.('saveFrom', ref, name) ?? Promise.resolve(missing as AutoReply),
  presets: (panel: PresetPanel) => bridge().automation?.('presets', panel) ?? Promise.resolve(missing as AutoReply),
  runPreset: (panel: PresetPanel, id: string) => bridge().automation?.('runPreset', panel, id) ?? Promise.resolve(missing as AutoReply),
  removePreset: (panel: PresetPanel, id: string) => bridge().automation?.('removePreset', panel, id) ?? Promise.resolve(missing as AutoReply),
}

export const healthApi = {
  available: () => !!bridge().healthCheck,
  run: () => bridge().healthCheck?.('run') ?? Promise.resolve({ ok: false, error: 'Restart LimeSauce to load the health check.' } as HealthCheckReply),
  last: () => bridge().healthCheck?.('last') ?? Promise.resolve({ ok: false, error: 'Restart LimeSauce to load the health check.' } as HealthCheckReply),
  fix: (id: string) => bridge().healthCheck?.('fix', id) ?? Promise.resolve({ ok: false, error: 'Restart LimeSauce to load the health check.' }),
  fixAll: () => (bridge().healthCheck?.('fixAll') ?? Promise.resolve({ ok: false, error: 'Restart LimeSauce to load the health check.' })) as Promise<FixAllReply>,
  onChanged: (cb: (r: HealthCheckReply) => void) => bridge().onHealthChanged?.(cb) ?? (() => {}),
}

/** A short default name for a preset saved from a run ("Cabin at dusk, seed 991"). */
export function presetName(title: string | undefined, seed?: number | null): string {
  const t = String(title || 'My preset').replace(/^[^:]{1,24}:\s*/, '').trim().slice(0, 50) || 'My preset'
  return seed != null ? `${t}, seed ${seed}` : t
}

/** Plain words for a health status. */
export const HEALTH_WORDS: Record<HealthStatus, { label: string; tone: 'ok' | 'warn' | 'bad' }> = {
  ok: { label: 'Works', tone: 'ok' }, warn: { label: 'Look here', tone: 'warn' }, bad: { label: 'Not working', tone: 'bad' },
}
/** The word on one line: something never set up is not a fault, and an engine at rest is fine. */
export function healthWord(it: Pick<HealthItem, 'status' | 'state'>): { label: string; tone: 'ok' | 'warn' | 'bad' | 'busy' | 'neutral' } {
  return it.state === 'missing' ? { label: 'Not set up', tone: 'neutral' } : it.state === 'resting' ? { label: 'Resting', tone: 'neutral' } : it.state === 'starting' ? { label: 'Starting', tone: 'busy' } : HEALTH_WORDS[it.status]
}

/** Fixes LimeSauce can do alone; the others open a page (health-check.cjs AUTO). */
const AUTO_FIX: HealthFix['kind'][] = ['start-services', 'siq', 'gateway', 'llm-load', 'ollama']
export const needsLook = (i: HealthItem) => i.status !== 'ok' && i.state !== 'missing' && i.state !== 'starting'
export const canAutoFix = (i: HealthItem) => needsLook(i) && !!i.fix && AUTO_FIX.includes(i.fix.kind)

/** The one big answer on top of the page. */
export function healthAnswer(items: HealthItem[]): { tone: 'ok' | 'warn' | 'busy'; title: string; sub: string; fixable: number } {
  const look = items.filter(needsLook), fixable = look.filter(canAutoFix).length, going = items.filter(i => i.state === 'starting').length
  if (look.length) return { tone: 'warn', fixable, title: `${look.length} ${look.length === 1 ? 'thing needs' : 'things need'} you`, sub: fixable === look.length ? 'LimeSauce can fix it. Press the button.' : fixable ? 'LimeSauce can fix some of it. The rest is below.' : 'See what to do below.' }
  if (going) return { tone: 'busy', fixable, title: 'Almost ready', sub: `${going} ${going === 1 ? 'thing is' : 'things are'} starting.` }
  // Not set up is no fault, but it cannot make things either, so it is named.
  const todo = items.filter(i => i.state === 'missing' && i.fix).map(i => i.name)
  if (todo.length) return { tone: 'ok', fixable, title: 'What you set up works', sub: `Not set up yet: ${todo.join(', ')}.` }
  return { tone: 'ok', fixable, title: 'Everything works', sub: 'You can make things now.' }
}

/** Items that need attention first, then the rest in check order. */
/** A service the job engine can start and stop (lib/jobs HealthService), as far as the health list needs it. */
export interface HealthSvc { id: string; name: string; up: boolean; state?: 'live' | 'off' | 'starting'; can?: { start: boolean; stop: boolean; restart: boolean } }
export interface HealthRow { item: HealthItem; service?: HealthSvc }
/** Checks and services that only exist on a PC with the personal pack. */
const PERSONAL_CHECKS = ['router', 'llm', 'backup-llm', 'gateway', 'postiz']
const PERSONAL_SERVICES = ['router', 'backup-llm', 'postiz']
/** Off until something needs them: never a fault. The old router is retired, so it is only listed while it is on. */
const REST = ['backup-llm', 'openshorts']
/** Not listed while off unless a check knows them: nobody set them up here. */
const SET_UP_FIRST = [...PERSONAL_SERVICES, 'openshorts']

/**
 * One health list: every check, with its service's Start, Restart and Stop on the same line. A
 * service with no check of its own (the backup brain) gets a line too. On a PC without the personal
 * pack, a personal service that is not running is left out: it was never set up there.
 */
export function healthRows(items: HealthItem[], services: HealthSvc[] = []): HealthRow[] {
  const byId = new Map(services.map(s => [s.id, s]))
  const pack = items.some(i => PERSONAL_CHECKS.includes(i.id))
  const extra: HealthItem[] = services
    .filter(s => !items.some(i => i.id === s.id))
    .filter(s => s.id !== 'router' || s.up)
    .filter(s => pack || s.up || s.state === 'starting' || !SET_UP_FIRST.includes(s.id))
    .map(s => {
      const st = s.state || (s.up ? 'live' : 'off')
      return { id: s.id, name: s.name, status: st === 'off' && !REST.includes(s.id) ? 'bad' : 'ok', ...(st === 'starting' ? { state: 'starting' } : st === 'off' && REST.includes(s.id) ? { state: 'resting' } : {}), text: st === 'live' ? 'Ready.' : st === 'starting' ? 'Starting. This can take a minute.' : REST.includes(s.id) ? 'Off. Not needed now.' : 'It is off.', fix: null } as HealthItem
    })
  return sortHealth([...items, ...extra]).map(item => ({ item, service: byId.get(item.id) }))
}

export function healthCounts(rows: HealthRow[]): Record<HealthStatus | 'missing', number> {
  const n: Record<HealthStatus | 'missing', number> = { ok: 0, warn: 0, bad: 0, missing: 0 }
  for (const r of rows) n[r.item.state === 'missing' ? 'missing' : r.item.status] += 1
  return n
}

export function sortHealth(items: HealthItem[]): HealthItem[] {
  const rank: Record<HealthStatus, number> = { bad: 0, warn: 1, ok: 2 }
  return items.map((it, i) => ({ it, i })).sort((a, b) => rank[a.it.status] - rank[b.it.status] || a.i - b.i).map(x => x.it)
}
