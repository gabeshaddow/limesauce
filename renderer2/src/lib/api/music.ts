// Music generation: part of the typed window.cc bridge (re-exported by ../api.ts)

export interface MusicBridge {
  studioMusicGenerate?(payload: { style: string; lyrics?: string; instrumental?: boolean; seconds?: number; seed?: number; jobId?: string; plan?: 'full' | 'melody' | 'off'; abc?: string; coverPath?: string; remixOf?: string | null; model?: 'int8'; temperature?: number; cfgScale?: number; topP?: number }): Promise<{ ok: boolean; record?: unknown; error?: string; cancelled?: boolean }>
  musicHistory?(): Promise<unknown[]>
  musicStatus?(): Promise<{ ok: boolean; ready?: boolean; need?: 'engine' | 'model' | null; why?: string; model?: string | null; precision?: string | null; fallback?: boolean; int8?: boolean; cover?: boolean; maxSeconds?: number; defaultSeconds?: number; error?: string }>
}
