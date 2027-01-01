// Studio generation (ComfyUI), presets, history, FreeVideo: part of the typed window.cc bridge (re-exported by ../api.ts)
import type { ModelPreviewMedia, ModelPreviewProvenance } from './models.ts'
import type { OwnModelShow } from './models.ts'
import type { TextRegion } from './clips.ts'

export interface StudioMedia { url: string; type: 'image' | 'video'; filename: string }
export interface StudioRecord {
  id: string | null
  ts: number
  modelId: string
  modelName: string
  modelTitle?: string
  prompt: string
  usedImage: boolean
  usedLastImage?: boolean
  media: StudioMedia[]
  status: 'success' | 'error' | 'running'
  error?: string
  /** The picture engine's own words, when `error` puts them more plainly. */
  errorDetail?: string
  /** Set when a run the app had given up on was found finished in ComfyUI /history or the output folder. */
  repaired?: { at: number; from?: string; by?: string } | null
}
/** Jobs and History row: an engine-log record plus where it came from. */
export interface StudioHistoryRecord extends StudioRecord {
  source: 'engine' | 'studio-ui'
  /** The id the run was started with (the Studio tile's request id). */
  jobId?: string
  uiId?: string
  favorite?: boolean
  ratio?: string
  surface?: 'image' | 'video'
  usedVideo?: boolean
  /** The picture this one was changed from; url only while that file is still there. */
  editOf?: { id: string; filename?: string; subfolder?: string; url?: string }
}
/** Change a picture from words: the Studio row it starts from ('' for a photo from disk), and its shape as a CSS ratio.
 *  look: the name of a photo look. History shows it, and its instruction is sent exactly as written. */
export interface StudioEdit { of: string; ratio?: string; look?: string }
export interface StudioHistoryImportStatus {
  done: boolean
  at?: string
  received?: number
  imported?: number
  merged?: number
  skipped?: number
  invalid?: number
  total?: number
  alreadyDone?: boolean
}
export type StudioInput = { name: string; dataBase64: string } | { url: string }
export interface StudioGeneratePayload {
  id: string
  prompt: string
  /** The file's bytes, or the local link of an earlier result (the engine finds the file). */
  image?: StudioInput | null
  /** End frame: the clip finishes on this picture (MiniMax H3 only). */
  lastImage?: StudioInput | null
  /** True when image is the exact first frame, not a loose reference. */
  frames?: boolean
  video?: StudioInput | null
  aspectRatio?: string
  duration?: number
  /** H3 style LoRA strength (default 0.9); a motion repair add-on works best around 0.45. */
  loraStrength?: number
  /** Your own id for this run, so Cancel (studioCancel) can find it. */
  jobId?: string
  /** Set: `prompt` says what should be different in `image`. */
  edit?: StudioEdit
}
/** A Studio generation running right now (cc:studio:active). */
export interface StudioActiveJob {
  jobId: string
  promptId: string | null
  modelId: string
  modelTitle: string
  prompt: string
  /** What it makes. Null when its model is not in the list. */
  kind?: 'image' | 'video' | 'audio' | null
  /** "16:9", or a CSS ratio for a changed picture. */
  ratio?: string | null
  duration?: number | null
  startedAt: number
  cancelling: boolean
  /** Live heartbeat state from main: queue position, node, step (comfy-wait.cjs). */
  wait?: import('../studioWait').StudioWait | import('../studioWait').EarlyWait | null
  /** What a chat model is doing on the graphics card meanwhile. */
  chat?: import('../studioWait').ChatOnCard
}
export interface StudioCancelResult {
  ok: boolean
  /** removed = taken out of the ComfyUI queue; interrupted = stopped while running; before-queue = stopped before ComfyUI got it; not-in-queue = it had already finished. */
  state?: 'removed' | 'interrupted' | 'before-queue' | 'not-in-queue'
  error?: string
}
/** Raw per-model fields behind the visual model picker (cc:studio:model-cards). */
export interface StudioModelCardRaw {
  id: string
  name: string
  title: string
  kind: string
  base: string
  baseCkpt?: string
  action?: string
  modelFamily?: string
  role?: string
  /** See ModelCatalogEntry. */
  publishedAt?: string
  runsOn?: { family: string; label: string; notLoaded?: boolean }
  own?: OwnModelShow
  compatible: boolean
  engine: 'image' | 'h3' | 'wan' | 'wan22-animate' | 'wan22-i2v' | null
  previewUrl?: string
  previewType?: 'image' | 'video' | 'audio'
  previewSource?: string
  previewProvenance?: ModelPreviewProvenance
  previewMedia?: ModelPreviewMedia[]
  usageHint: string
  notes: string
  civitaiSummary: string
  tags: string[]
  triggers: string[]
  example: { ts: number; filename: string; subfolder?: string; type: 'image' | 'video'; prompt: string; url?: string } | null
}
export type StudioPresetInput = 'prompt' | 'image' | 'video' | 'audio'
/** Effects tab template, validated against the live catalog (cc:studio:presets). */
export interface StudioPreset {
  id: string
  name: string
  category: string
  description: string
  engine: string
  model: string
  modelId?: string
  inputs: StudioPresetInput[]
  optional?: StudioPresetInput[]
  inputLabels?: Partial<Record<StudioPresetInput, string>>
  defaultPrompt?: string
  settings: { aspectRatio?: string; duration?: number; loraStrength?: number }
  tips?: string
  runsFrom?: string
  status: 'live' | 'blocked'
  needs?: string
  user?: boolean
  /** A photo look: `instruction` changes one photo; titleText is the part of it the Title box replaces. */
  look?: boolean
  instruction?: string
  titleText?: string
  beforeUrl?: string | null
  examplePath: string | null
  exampleKind: 'image' | 'video' | 'audio' | 'file' | null
  exampleUrl: string | null
  exampleSource?: 'studio-run' | 'model-preview' | 'maker-example' | 'look'
  exampleLabel?: string
  examplePage?: string
}
/** A model maker's own sample clip, cut small and labelled (cc:examples:get). Pending while it is first fetched. */
export interface MakerExample { ok: boolean; pending?: boolean; url?: string; label?: string; page?: string; error?: string }
export interface StudioPresetDraft {
  name: string
  description?: string
  engine: string
  model: string
  inputs: StudioPresetInput[]
  optional?: StudioPresetInput[]
  defaultPrompt: string
  settings: { aspectRatio?: string; duration?: number }
}
export interface StudioGenerateResult { ok: boolean; record?: StudioRecord; error?: string; cancelled?: boolean }
export interface StudioMaximizeResult { ok: boolean; text?: string; error?: string }
export interface StudioFetchResult { ok: boolean; dataUrl?: string; error?: string }
export interface StudioEngineStatus {
  comfy: boolean
  llm: boolean
  comfyVersion?: string | null
  device?: string | null
  vramTotal?: number | null
  vramFree?: number | null
  queuePending?: number
  /** Checkpoint/unet name of the job ComfyUI is running right now, if any. */
  runningModel?: string | null
  /** Last model this studio generated with successfully. */
  lastModel?: string | null
  lastModelAt?: number | null
  llmModel?: string | null
  cost?: string
}


/** Live ComfyUI generation progress (from the main-process WS bridge). */
export interface ComfyProgress {
  active: boolean
  phase: 'idle' | 'queued' | 'running' | 'sampling' | 'finishing'
  step: number | null
  max: number | null
  pct: number | null
  etaSec: number | null
  promptId: string | null
  updatedAt: number | null
}

/** FreeVideo engine readiness and any setup task in flight (from the FreeVideo node's /freevideo/setup). */
export interface FreeVideoStatus {
  ok: boolean
  /** FreeVideo's own screen, when the main process gives it. Never built in the renderer. */
  workspaceUrl?: string
  /** Whether LimeSauce's own engine is answering. */
  comfy: boolean
  comfyVersion?: string | null
  engine?: {
    ready: boolean
    detail?: string
    task?: {
      status: string
      action?: string | null
      fraction?: number | null
      remainingSeconds?: number | null
      group?: { id: string; done: number; total: number } | null
    } | null
  } | null
}

export interface StudioDraftResult { ok: boolean; cancelled?: boolean; cached?: boolean; error?: string; locked?: boolean; id?: string; modelId?: string; image?: string | null; filename?: string | null; promptId?: string; settings?: Record<string, unknown>; draft?: { steps: number; fullSteps: number; width: number; height: number; fullWidth: number; fullHeight: number }; timing?: { gpuWaitMs?: number; renderMs?: number; totalMs?: number } }

export interface StudioBridge {
  studioGenerate(payload: StudioGeneratePayload): Promise<StudioGenerateResult>
  studioGallery(): Promise<StudioRecord[]>
  studioActive?(): Promise<StudioActiveJob[]>
  studioCancel?(jobId: string): Promise<StudioCancelResult>
  /** Stop Ollama's chat models until nothing is rendering (chat-card.cjs). */
  studioPicturesFirst?(): Promise<{ ok: boolean; error?: string }>
  studioDraft?(o: { id: string; prompt: string; aspectRatio?: string; settings?: Record<string, unknown> }): Promise<StudioDraftResult>
  studioDraftCancel?(): Promise<{ ok: boolean; cancelled?: boolean }>
  studioModelCards?(): Promise<StudioModelCardRaw[]>
  studioPresets?(): Promise<StudioPreset[]>
  studioPresetSave?(preset: StudioPresetDraft): Promise<{ ok: boolean; preset?: StudioPreset; error?: string }>
  studioPresetDelete?(id: string): Promise<{ ok: boolean; removed?: number; error?: string }>
  studioHistory?(): Promise<StudioHistoryRecord[]>
  studioHistoryImportStatus?(): Promise<StudioHistoryImportStatus>
  studioHistoryImport?(records: unknown[]): Promise<StudioHistoryImportStatus & { ok: boolean }>
  studioMaximizePrompt?(prompt: string, kind: string): Promise<StudioMaximizeResult>
  studioFetchMedia?(url: string): Promise<StudioFetchResult>
  /** Told when a file a page saved is in the downloads folder, or did not get there. Returns the way to stop. */
  onFileSaved?(cb: (one: { url: string; ok: boolean; name: string }) => void): () => void
  makerExample?(id: string): Promise<MakerExample>
  freevideoStatus?(): Promise<FreeVideoStatus>
  freevideoStart?(): Promise<{ ok: boolean; version?: string | null; error?: string }>
  freevideoOpen?(): Promise<{ ok: boolean; url?: string; error?: string }>
  studioStatus?(): Promise<StudioEngineStatus>
  studioProgress?(): Promise<ComfyProgress>
  onStudioProgress?(cb: (p: ComfyProgress) => void): () => void
  studioFindText?: (ref: string) => Promise<{ ok: boolean; needsModel?: boolean; noFinder?: boolean; locked?: boolean; error?: string; file?: string; regions?: (TextRegion & { label?: string })[]; ms?: number }>
  studioTextModel?: (op?: 'get' | 'stop') => Promise<{ ok: boolean; error?: string; ready?: boolean; total?: number; got?: number; state?: 'idle' | 'loading' | 'checking' | 'failed' }>
  studioRemoveText?: (ref: string, regions: TextRegion[]) => Promise<{ ok: boolean; locked?: boolean; error?: string; file?: string; out?: string; ms?: number; modelSeconds?: number; device?: string }>
  siq?: (name: string, args?: Record<string, unknown>) => Promise<any>
  /** Create template gallery (template-launch.cjs). Optional: absent until main/preload carrying cc:templates is loaded. */
  templates?: (op: 'gallery' | 'list' | 'preflight' | 'launch', request?: { templateId: string; values?: Record<string, unknown> } | { all?: boolean }) => Promise<unknown>
  /** Idea Engine: the vault's Idea Engine notes (read only) and thumbs feedback (idea-feedback.cjs). */
  ideas?: (op: 'engine' | 'votes' | 'vote' | 'sources' | 'signals' | 'made' | 'linkVideo', args?: Record<string, unknown>) => Promise<any>
  /** Control > Settings > Templates (template-prefs.cjs): show or hide, order, and template folders. */
  templatePrefs?: (op: 'folders' | 'enable' | 'order' | 'remove' | 'import', args?: { id?: string; on?: boolean; ids?: string[]; path?: string }) => Promise<unknown>
  siqCopyToken?: () => Promise<{ ok: boolean; error?: string }>
  siqOpenExtension?: () => Promise<{ ok: boolean; dir?: string }>
}
