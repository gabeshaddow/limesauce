// Upscaler: part of the typed window.cc bridge (re-exported by ../api.ts)

// Upscale (images and video; draft Real-ESRGAN 4x or best-quality SeedVR2; upscaler.cjs in the main process)
export interface UpscalerJob {
  id: string; ts: number; source: string; media?: 'image' | 'video'; origin?: string | null
  w: number; h: number; fps: number; duration: number; frames?: number; audio: boolean
  model: string; path?: 'draft' | 'quality' | 'fast-video'; scale?: number | null; resolution: number | null; seed: number
  texture?: 'keep' | 'max'
  rife?: number
  status: 'queued' | 'running' | 'done' | 'error' | 'cancelled' | 'interrupted'
  pct: number; promptId: string | null; engineJobId?: string | null; outFile: string | null; outW: number | null; outH: number | null
  beforeFile?: string | null; afterFile?: string | null; chunks?: number
  gpuMs?: number | null; totalMs?: number | null; vramBeforeMb?: number | null; vramPeakMb?: number | null
  estimate?: UpscalerEstimate | null
  error: string | null; startedAt: number; finishedAt: number | null; etaSec: number | null; phase: string | null
}
export interface UpscalerEstimate { outW: number; outH: number; shortEdge: number; factor: number; vramGb: number | null; seconds: number | null; prompts: number; path: 'draft' | 'quality' | 'fast-video'; kind: string; unmeasured?: boolean }
export interface UpscalerModelInfo { file: string; label?: string; path?: 'draft' | 'quality' | 'fast-video'; licence?: string; installed: boolean }
export interface UpscalerList { ok: boolean; jobs?: UpscalerJob[]; models?: Record<string, UpscalerModelInfo>; outDir?: string; error?: string; locked?: boolean }
export interface UpscalerFile { ok: boolean; path: string; media?: 'image' | 'video'; w?: number; h?: number; fps?: number; frames?: number; duration?: number; audio?: boolean; error?: string }
export interface UpscalerPick { ok: boolean; files?: UpscalerFile[]; error?: string; locked?: boolean }
/** texture: 'keep' = Keep skin texture (default, the source's fine detail blended back), 'max' = Max sharp (the raw model output). */
export interface UpscalerStartOpts { source: string; model?: string; scale?: number; resolution?: number; seed?: number; priority?: 'high' | 'normal' | 'low'; origin?: string; texture?: 'keep' | 'max'; rife?: 0 | 2 }

export interface UpscalerBridge {
  // Upscale images and video (Real-ESRGAN draft or SeedVR2, local ComfyUI)
  upscalerList?: () => Promise<UpscalerList>
  upscalerPick?: () => Promise<UpscalerPick>
  upscalerStart?: (o: UpscalerStartOpts) => Promise<{ ok: boolean; job?: UpscalerJob; error?: string }>
  upscalerStartBatch?: (o: Omit<UpscalerStartOpts, 'source'> & { sources: string[] }) => Promise<{ ok: boolean; results?: { ok: boolean; job?: UpscalerJob; source?: string; error?: string }[]; error?: string }>
  upscalerProbe?: (paths: string[]) => Promise<UpscalerPick>
  upscalerEstimate?: (o: UpscalerStartOpts) => Promise<{ ok: boolean; error?: string } & Partial<UpscalerEstimate>>
  upscalerResolve?: (url: string) => Promise<{ ok: boolean; path?: string; error?: string }>
  upscalerCancel?: (id: string) => Promise<{ ok: boolean; error?: string }>
  upscalerRemove?: (id: string) => Promise<{ ok: boolean }>
  upscalerShowFile?: (id: string) => Promise<{ ok: boolean; path?: string; error?: string }>
  onUpscalerChanged?: (cb: (jobs: UpscalerJob[]) => void) => () => void
}
