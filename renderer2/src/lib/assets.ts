// Asset library in the renderer (assets-core.cjs in main): typed wrappers and the pure helpers the
// shared AssetPicker uses. One list of everything Mission Control made or imported.
import { cc } from './api.ts'

export type AssetType = 'video' | 'audio' | 'image'
export interface AssetProbe { duration: number | null; width: number | null; height: number | null; fps: number | null; vcodec: string | null; acodec: string | null; bitrate: number | null }
export interface Asset {
  id: string; file: string; url: string; type: AssetType; origin: string; kind: string; title: string
  size: number; mtime: number; at: string; source: { tool: string; jobId: string | null }; parents: string[]
  probe: AssetProbe | null; transcript: string | null; scores: Record<string, number>; published: { account: string; platform: string; at: string | null; ref: string | null }[]
  tags: string[]; /** What was asked for, when it was made here. */ prompt?: string; hook?: string; why?: string
}
interface Reply { ok: boolean; locked?: boolean; error?: string; cancelled?: boolean; assets?: Asset[]; /** How many there are in all, when the list was cut. */ total?: number; path?: string; asset?: Asset; probe?: AssetProbe | null; url?: string; name?: string }
type Bridge = { assets?: (op: string, ...a: unknown[]) => Promise<Reply> }
const bridge = () => cc() as unknown as Bridge
const missing: Reply = { ok: false, error: 'Restart LimeSauce to load the asset library.' }

export const assetsApi = {
  available: () => !!bridge().assets,
  list: (o: { types?: AssetType[]; origin?: string; q?: string; limit?: number; fresh?: boolean } = {}) => bridge().assets?.('list', o) ?? Promise.resolve(missing),
  probe: (id: string) => bridge().assets?.('probe', id) ?? Promise.resolve(missing),
  browse: (types: AssetType[]) => bridge().assets?.('browse', types) ?? Promise.resolve(missing),
  dataUrl: (id: string) => bridge().assets?.('dataUrl', id) ?? Promise.resolve(missing),
  reveal: (id: string) => bridge().assets?.('reveal', id) ?? Promise.resolve(missing),
  /** Download: save a copy where the owner picks (system dialog). The original stays put. */
  saveCopy: (id: string) => bridge().assets?.('saveCopy', id) ?? Promise.resolve(missing),
  /** Move to the Windows Recycle Bin (restorable there). The UI asks for a confirm click first. */
  trash: (id: string) => bridge().assets?.('trash', id) ?? Promise.resolve(missing),
  /** How it was made: the saved run or the PNG's own settings (read only). */
  madeWith: (id: string) => bridge().assets?.('madeWith', id) ?? Promise.resolve(missing),
  /** Start dragging the real file out of the app (desktop, Explorer, another app). */
  drag: (id: string) => { (cc() as unknown as { assetDrag?: (id: string) => void }).assetDrag?.(id) },
}

/** The name an origin is shown under. The stored origin keeps its old key (filters and saved files use it);
 *  on screen the app's own tools say LimeSauce and the image studio says Figgsfield, as the menu does. */
export function originLabel(o: string | undefined): string {
  if (o === 'Mission Control') return 'LimeSauce'
  if (o === 'Creative Studio' || o === 'Higgsfield') return 'Figgsfield' // the page's older names, in saved files
  if (o === 'NEXORA') return 'Character swap'
  if (o === 'Recipes') return 'Do it all for me'
  if (o === 'Upscale') return 'Make it sharper'
  return o || ''
}

/** Origins in the order the picker shows them (only the ones present). */
export const ORIGIN_ORDER = ['Recipes', 'Clips', 'Fireplace', 'Music', 'Creative Studio', 'Faceless', 'NEXORA', 'Xport', 'Mission Control', 'Imports', 'Downloads', 'Files']
export function originsOf(list: Asset[]): string[] {
  const have = new Set(list.map(a => a.origin))
  return [...ORIGIN_ORDER.filter(o => have.has(o)), ...[...have].filter(o => !ORIGIN_ORDER.includes(o))]
}

/** Filter for the picker: origin chip + search words (all must match the title, kind, prompt or where it came from: the stored origin or the name shown for it). */
export function filterAssets(list: Asset[], { origin = '', q = '' }: { origin?: string; q?: string }): Asset[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  return list.filter(a => (!origin || a.origin === origin) && words.every(w => (a.title + ' ' + a.kind + ' ' + a.origin + ' ' + originLabel(a.origin) + ' ' + (a.prompt || '')).toLowerCase().includes(w)))
}

/** One short line under a tile: kind, length, size. */
export function assetLine(a: Asset): string {
  const parts = [a.kind]
  const d = a.probe?.duration
  if (d) parts.push(d >= 60 ? `${Math.floor(d / 60)}:${String(Math.round(d % 60)).padStart(2, '0')}` : `${Math.round(d)} s`)
  if (a.probe?.width && a.probe?.height) parts.push(`${a.probe.width}x${a.probe.height}`)
  if (a.scores?.viral != null) parts.push(`score ${a.scores.viral}`)
  if (a.published?.length) parts.push('posted')
  return parts.join(' · ')
}

/** Post Studio source shape for an asset (Post keeps its own source type). */
export function asPostSource(a: Asset) {
  return { id: 'asset:' + a.id, kind: a.kind === 'clip' ? 'clip' : a.type === 'image' ? 'image' : 'file', origin: a.origin, file: a.file, url: a.url, title: a.title, hook: a.hook || '', at: a.at, score: a.scores?.viral }
}
