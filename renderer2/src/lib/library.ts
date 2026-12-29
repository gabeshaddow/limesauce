// Library destination (redesign slice 8): My stuff / Models / Notes / People. This module is the one
// place the Outputs view and the shared AssetPicker read from: both call loadOutputs(), which reads the
// assets-core index through cc:assets (real originals/version relationships + the ffprobe cache). Studio
// outputs, clips, music and exports are filtered VIEWS of that same index, never a second store.
// Pure helpers below are unit-tested; nothing here deletes, moves or copies a file.
import { assetsApi, filterAssets, type Asset, type AssetType } from './assets.ts'
import { CAPABILITIES, needsApproval, type Capability } from './capabilities.ts'
import { destsFor } from './sendTo.ts'

/** Everything: the list is drawn a screen at a time, so a big library costs no more than a small one. */
export const ALL_FILES = 5000

/** The single Outputs source (Library Outputs + shared picker). fresh: look at the folders again now. */
export function loadOutputs(o: { types?: AssetType[]; origin?: string; q?: string; limit?: number; fresh?: boolean } = {}) {
  return assetsApi.list(o)
}

export const LIBRARY_SECTIONS = ['outputs', 'models', 'knowledge', 'kits'] as const

/** Filtered views of the one index (a filter, not a child tablist). */
export const OUTPUT_SCOPES: { id: string; label: string; match: (a: Asset) => boolean }[] = [
  { id: 'all', label: 'Anywhere', match: () => true },
  { id: 'studio', label: 'Figgsfield', match: a => a.origin === 'Creative Studio' },
  { id: 'clips', label: 'Clips', match: a => a.origin === 'Clips' },
  { id: 'music', label: 'Music', match: a => a.origin === 'Music' || a.type === 'audio' },
  { id: 'exports', label: 'Saved files', match: a => a.origin === 'Mission Control' },
]
/** The places files came from that the views above do not cover yet, so no name is offered twice. */
const IN_SCOPES = ['Creative Studio', 'Clips', 'Music', 'Mission Control']
export const moreOrigins = (origins: string[]) => origins.filter(o => !IN_SCOPES.includes(o))
export const TYPE_FILTERS: { id: string; label: string; types: AssetType[] | null }[] = [
  { id: 'all', label: 'Everything', types: null },
  { id: 'video', label: 'Videos', types: ['video'] },
  { id: 'image', label: 'Pictures', types: ['image'] },
  { id: 'audio', label: 'Songs and sounds', types: ['audio'] },
]
export const isFavorite = (a: Asset) => (a.tags || []).some(t => /^fav(ou?rite)?$/i.test(t))

/** When a file was made (its file time, the same date the Date column sorts by). Days count from local midnight. */
export const DATE_FILTERS: { id: string; label: string }[] = [
  { id: 'any', label: 'Any time' },
  { id: 'today', label: 'Today' },
  { id: '7d', label: 'Last 7 days' },
  { id: '30d', label: 'Last 30 days' },
  { id: 'older', label: 'Older' },
]
export function inDateRange(mtime: number, id: string | undefined, now = Date.now()): boolean {
  if (!id || id === 'any') return true
  const midnight = new Date(now); midnight.setHours(0, 0, 0, 0)
  const start = midnight.getTime()
  const day = 86400000
  if (id === 'today') return mtime >= start
  if (id === '7d') return mtime >= start - 6 * day
  if (id === '30d') return mtime >= start - 29 * day
  if (id === 'older') return mtime < start - 29 * day
  return true
}

export interface OutputFilter { scope?: string; type?: string; origin?: string; favorite?: boolean; q?: string; date?: string; now?: number }
export function filterOutputs(list: Asset[], f: OutputFilter = {}): Asset[] {
  const scope = OUTPUT_SCOPES.find(s => s.id === (f.scope || 'all')) || OUTPUT_SCOPES[0]
  const tf = TYPE_FILTERS.find(t => t.id === (f.type || 'all'))
  return filterAssets(list, { origin: f.origin || '', q: f.q || '' })
    .filter(a => scope.match(a) && (!tf?.types || tf.types.includes(a.type)) && (!f.favorite || isFavorite(a)) && inDateRange(a.mtime, f.date, f.now))
}

/** Version relationships from the index itself: what this file was made from, and what was made from it.
 *  A parent that is not (or no longer) indexed stays visible as a reference, never dropped. */
export function versionsOf(a: Asset, list: Asset[]): { originals: (Asset | { ref: string })[]; derived: Asset[] } {
  const byId = new Map(list.map(x => [x.id, x] as const))
  return {
    originals: (a.parents || []).map(p => byId.get(p) || { ref: p }),
    derived: list.filter(x => x.id !== a.id && (x.parents || []).includes(a.id)),
  }
}

/** Library media is local: file:// or the app's loopback media server. Anything else is not cached and is
 *  shown as unavailable with its source, so opening Library never makes a network call. */
export function isLocalMedia(url: string | null | undefined): boolean {
  const u = String(url || '')
  return /^file:\/\//i.test(u) || /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//i.test(u)
}
export type MediaState = { kind: 'show'; url: string } | { kind: 'unavailable'; reason: string }
/** A failed load is reported, never replaced by another picture. */
export function mediaState(a: Pick<Asset, 'url' | 'type'>, failed: boolean): MediaState {
  if (failed) return { kind: 'unavailable', reason: 'This file cannot be shown. It may have been moved or deleted.' }
  if (!isLocalMedia(a.url)) return { kind: 'unavailable', reason: 'This file is not on this computer.' }
  return { kind: 'show', url: a.url }
}

// Exact media type, or "file" (this registry's word for a footage file: clips.findMoments takes url|file).
const accepts = (type: string, t: AssetType) => String(type).split('|').some(x => x === t || x === 'asset' || (x === 'file' && t === 'video'))
/** Capabilities from the real registry that take this kind of file as a source, without the outbound
 *  (approval-gated) ones and Post. Send to does not use this: it lists pages that take the file itself (lib/sendTo.ts). */
export function tasksFor(a: Pick<Asset, 'type'>, caps: Capability[] = CAPABILITIES): Capability[] {
  return caps.filter(c => c.page && c.page !== 'post' && !needsApproval(c) && (c.inputs || []).some(i => i.required && accepts(i.type, a.type)))
}

export type InspectorActionId = 'refine' | 'use' | 'post' | 'attach' | 'show' | 'export' | 'loop'
export interface InspectorAction { id: InspectorActionId; label: string; enabled: boolean; reason?: string; via: string }
/** The one inspector's actions, same order for every output. Each names the existing owner it uses. */
export function inspectorActions(a: Asset, o: { local: boolean; projects: number }): InspectorAction[] {
  const some = destsFor({ type: a.type, file: a.file, id: a.id }).length > 0
  const actions: InspectorAction[] = [
    { id: 'use', label: 'Send to', enabled: o.local && some, reason: !o.local ? 'The file is not on this computer.' : some ? undefined : 'No tool here takes this file.', via: 'sendTo' },
    ...(a.type !== 'audio' ? [{ id: 'post' as const, label: 'Schedule a post', enabled: o.local, reason: o.local ? undefined : 'The file is not on this computer.', via: 'post' }] : []),
    { id: 'attach', label: 'Add to project', enabled: o.projects > 0, reason: o.projects > 0 ? undefined : 'Make a project first in Projects.', via: 'projects' },
    { id: 'show', label: 'Show in folder', enabled: o.local, reason: o.local ? undefined : 'The file is not on this computer.', via: 'assets' },
    { id: 'export', label: 'Save a copy', enabled: o.local, reason: o.local ? 'Pick where the copy goes. The original stays where it is.' : 'The file is not on this computer.', via: 'assets' },
  ]
  // Music outputs also offer the one perfect-loop readout (Slice 11) on the unified cc:loop surface.
  if (a.type === 'audio') actions.push({ id: 'loop', label: 'Perfect loop', enabled: o.local, reason: o.local ? undefined : 'The file is not on this computer.', via: 'loop' })
  return actions
}

/** Folder of a local file path (fallback for Show file when the bridge lacks select-in-folder). */
export function folderOf(file: string): string {
  const s = String(file || '').replace(/\\/g, '/')
  const i = s.lastIndexOf('/')
  return i > 0 ? s.slice(0, i) : s
}
