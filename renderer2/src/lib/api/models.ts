// Model catalog and previews: part of the typed window.cc bridge (re-exported by ../api.ts)

export interface ModelPreviewPerson { username: string; sourceUrl: string }
export interface ModelPreviewRating {
  level: 'safe' | 'soft' | 'adult' | 'blocked' | 'unknown'
  endpoint: 'model-gallery' | 'images'
  raw: { nsfwLevel?: number | string; browsingLevel?: number; nsfw?: boolean }
}
export interface ModelPreviewMedia {
  type: 'image' | 'video'
  url?: string
  thumbnailUrl?: string
  mime?: string
  sourceUrl?: string
  modelId?: number
  versionId?: number
  width?: number
  height?: number
  uploader: ModelPreviewPerson | null
  rating?: ModelPreviewRating
}
export interface ModelPreviewProvenance {
  schemaVersion: number
  source: 'civitai'
  sha256: string
  modelId?: number
  versionId?: number
  creator: ModelPreviewPerson | null
  sourceUrl?: string
  preference?: 'safe' | 'soft' | 'adult'
  stale: boolean
  fetchedAt?: string
  refresh?: { checkedAt: number; status?: number | 'error'; retryAt?: number }
}
/** Words and place for one file from the owner's own model-presets.json (model-presets.cjs `show`). Read it, never change it. */
export interface OwnModelShow { label?: string; purpose?: string; line?: string; engine?: string; section?: string }

export interface ModelCatalogEntry {
  id: string
  name: string
  title?: string
  base?: string
  modelFamily?: 'image' | 'video' | 'music' | 'language' | 'unknown'
  role?: 'model' | 'dependency' | 'workflow'
  workspaces?: string[]
  downloadCount?: number
  popularitySource?: string
  popularityCheckedAt?: string
  path: string
  bytes: number
  /** When Windows last saw the file read (NTFS last access). A scan also counts, so this can only under-report "unused". */
  lastReadAt?: string
  kind: string
  description: string
  previewUrl?: string
  previewType?: 'image' | 'video' | 'audio'
  previewSource?: string
  previewProvenance?: ModelPreviewProvenance
  previewMedia?: ModelPreviewMedia[]
  compatible: boolean
  blocker?: string
  workflowPath?: string
  /** Can start and end on pictures you pick (MiniMax H3 with its first and last frame files, Wan 2.2 photo to video). */
  frames?: boolean
  /** Cannot run without a start picture (Wan 2.2 photo to video). */
  needsPicture?: boolean
  /** Changes a picture from words (Qwen-Image 2.1). */
  edits?: boolean
  action?: string
  size?: number
  baseCkpt?: string
  /** The day this exact version came out on Civitai, when Civitai said so. Never the download day. */
  publishedAt?: string
  /** The model that really runs when this one is picked, when that is not the file itself (local-models/routing.cjs runsOnFor). */
  runsOn?: { family: string; label: string; notLoaded?: boolean }
  /** local-models.cjs settleStatus: ready = runs here; part = loaded by partOf's engine; unusable = notUsable says why. */
  status?: 'ready' | 'part' | 'unusable'
  partOf?: string
  notUsable?: string
  runsAs?: string
  /** Recipe id that uses this part (e.g. character-reel); the card offers to open it. */
  recipe?: string
  own?: OwnModelShow
}

export type ModelCatalogItem = ModelCatalogEntry | { name: string; bytes: number }
export interface UseModelResult { ok: boolean; url?: string; error?: string }

export interface ModelsBridge {
  modelsCatalog(): Promise<ModelCatalogItem[]>
  useModel(id: string): Promise<UseModelResult>
  favoritesList(): Promise<string[]>
  favoritesToggle(id: string): Promise<string[]>
}
