// Video editor: part of the typed window.cc bridge (re-exported by ../api.ts)
import type { UpscalerPick } from './upscaler.ts'

// Video editor (Maestro-style timeline; editor-core.cjs + editor-ipc.cjs)
export interface EditorClip { id: string; source: string; inSec: number; outSec: number; label: string }
/** Editor text track item: x/y are the centre (0-1), size is a fraction of the canvas short side. */
export interface EditorText { id: string; text: string; startSec: number; endSec: number; x: number; y: number; size: number; color: string; box: boolean }
export type EditorKfProp = 'x' | 'y' | 'scale' | 'rotation' | 'opacity' | 'volume'
/** Keyframes per property: t is seconds from the item's start; x/y are fractions of the canvas, rotation in degrees. */
export type EditorKf = Partial<Record<EditorKfProp, { t: number; v: number }[]>>
export interface EditorTransition { type: 'crossfade' | 'dip' | 'slide'; dur: number }
export interface EditorTake { source: string; inSec: number; outSec: number; label: string; at: number }
/** A timeline item: a range [inSec, outSec) of a source placed at `start` on a track (v1 video, v2 overlay, a1 music). */
export interface EditorItem { id: string; track: string; source: string; label: string; start: number; inSec: number; outSec: number; volume: number; muted: boolean; srcDur?: number | null; hasAudio?: boolean; kf: EditorKf; tin: EditorTransition | null; takes: EditorTake[]; speed?: number; fadeIn?: number; fadeOut?: number }
export interface EditorMarker { id: string; t: number; name: string }
/** A live draft preview (Leftovers c): the same graph as a real run, fewer steps and a 512 px canvas. */
export interface EditorCaptions { enabled: boolean; styleId: string | null; words: { w: string; s: number; e: number }[] }
export interface EditorProject { v: number; id: string; name: string; ts: number; width: number; height: number; fps: number; clips?: EditorClip[]; items: EditorItem[]; texts?: EditorText[]; captions?: EditorCaptions; loudness?: number; preset?: string | null; markers?: EditorMarker[]; bin?: string[] }
/** A finished export, kept in the list on disk. Every number is read from the finished file. */
export interface EditorExportRecord { id: string; projectId: string; project: string; at: number; outPath: string; outW: number; outH: number; outFps: number; duration: number; bytes: number; tookMs: number; preset: string | null; quality: string; poster: string | null; missing?: boolean }
export interface EditorMediaInfo { ok: boolean; w?: number; h?: number; fps?: number; duration?: number; audio?: boolean; video?: boolean; error?: string }
export interface EditorExportChoices { ok: boolean; presets?: { id: string; label: string; width: number; height: number }[]; fps?: number[]; quality?: { id: string; label: string }[]; folder?: string }
export interface EditorHistoryJson { undo: unknown[]; redo: unknown[] }
export interface EditorProjectMeta { id: string; name: string; ts: number; clipCount: number; duration: number; width: number; height: number; fps: number; cover?: string | null }
export interface EditorExportJob {
  id: string; projectId: string; project: string
  status: 'running' | 'done' | 'error' | 'cancelled'
  pct: number; detail: string; outPath: string | null; outW?: number | null; outH?: number | null; duration?: number | null
  error: string | null; startedAt: number; finishedAt: number | null
  jobId?: string; preset?: string | null; loudness?: { target: number; measuredIn: number | null }
  outFps?: number | null; bytes?: number | null; tookMs?: number | null; quality?: string | null
}

export interface EditorBridge {
  // Video editor (Maestro-style timeline)
  editorList?: () => Promise<{ ok: boolean; projects?: EditorProjectMeta[]; export?: EditorExportJob | null; error?: string; locked?: boolean }>
  editorCreate?: (o: { name?: string }) => Promise<{ ok: boolean; project?: EditorProject; error?: string }>
  editorOpen?: (id: string) => Promise<{ ok: boolean; project?: EditorProject; recovery?: { at: number; project: EditorProject; history: EditorHistoryJson | null } | null; history?: EditorHistoryJson | null; error?: string }>
  editorSave?: (p: EditorProject) => Promise<{ ok: boolean; project?: EditorProject; error?: string }>
  editorDelete?: (id: string) => Promise<{ ok: boolean; error?: string }>
  editorPickMedia?: () => Promise<UpscalerPick>
  editorProbe?: (p: string) => Promise<UpscalerPick>
  editorFrame?: (p: EditorProject, t: number, height?: number) => Promise<{ ok: boolean; dataUrl?: string; ms?: number; t?: number; frame?: number; error?: string }>
  editorExport?: (o: { id: string; preset?: string | null; loudness?: number; fps?: number; quality?: string }) => Promise<{ ok: boolean; job?: EditorExportJob; error?: string }>
  editorThumbs?: (source: string, count?: number) => Promise<EditorMediaInfo & { frames?: { t: number; file: string }[] }>
  editorPoster?: (source: string) => Promise<EditorMediaInfo & { poster?: string | null }>
  editorPickMany?: () => Promise<{ ok: boolean; files?: ({ path: string } & EditorMediaInfo)[]; error?: string }>
  editorExportChoices?: () => Promise<EditorExportChoices>
  editorExports?: () => Promise<{ ok: boolean; exports?: EditorExportRecord[]; folder?: string }>
  editorExportRemove?: (id: string) => Promise<{ ok: boolean; exports?: EditorExportRecord[] }>
  editorExportReveal?: (id: string) => Promise<{ ok: boolean; path?: string; error?: string }>
  onEditorExports?: (cb: (list: EditorExportRecord[]) => void) => () => void
  editorCancelExport?: () => Promise<{ ok: boolean; error?: string }>
  editorShowExport?: (id: string) => Promise<{ ok: boolean; path?: string; error?: string }>
  onEditorExport?: (cb: (job: EditorExportJob | null) => void) => () => void
  editorCreateFrom?: (o: { files: string[]; name?: string }) => Promise<{ ok: boolean; project?: EditorProject; error?: string }>
  editorAutosave?: (p: EditorProject, history: EditorHistoryJson | null) => Promise<{ ok: boolean; at?: number; error?: string }>
  editorDiscardRecovery?: (id: string) => Promise<{ ok: boolean }>
  editorProxies?: () => Promise<{ ok: boolean; proxies?: { source: string; state: string; pct: number; path: string | null; error: string | null; ms: number | null }[] }>
  editorSilences?: (source: string, o?: { margin?: number; threshold?: number }) => Promise<{ ok: boolean; keeps?: [number, number][]; error?: string }>
  editorWave?: (source: string) => Promise<{ ok: boolean; pps?: number; duration?: number; peaks?: number[]; cached?: boolean; ms?: number; error?: string }>
  editorBeats?: (p: EditorProject, source?: string) => Promise<{ ok: boolean; tempo?: number; duration?: number; beats?: number[]; downbeats?: number[]; ms?: number; error?: string }>
  editorCaptionStyle?: (p: EditorProject) => Promise<{ ok: boolean; enabled?: boolean; size?: number; positionPct?: number; color?: string; strokeColor?: string | null; stroke?: number; font?: string; style?: string; error?: string }>
  editorStyles?: () => Promise<{ ok: boolean; styles?: { id: string; name: string; description: string }[] }>
  editorPresets?: () => Promise<{ ok: boolean; presets?: { id: string; label: string; width: number; height: number }[] }>
  editorPreview?: (p: EditorProject, start: number, seconds: number, height?: number) => Promise<{ ok: boolean; path?: string; start?: number; seconds?: number; ms?: number; cached?: boolean; cancelled?: boolean; error?: string }>
  editorCancelPreview?: () => Promise<{ ok: boolean }>
  editorTranscribe?: (o: { id: string }) => Promise<{ ok: boolean; jobId?: string; words?: number; error?: string }>
  editorRegen?: (o: { projectId: string; itemId: string; prompt: string }) => Promise<{ ok: boolean; jobId?: string; error?: string }>
  editorUseTake?: (o: { projectId: string; itemId: string; index: number }) => Promise<{ ok: boolean; project?: EditorProject; error?: string }>
  onEditorProxy?: (cb: (s: { source: string; state: string; pct: number }) => void) => () => void
  onEditorCaptions?: (cb: (s: { projectId: string; words: { w: string; s: number; e: number }[]; styleId: string | null }) => void) => () => void
  onEditorCaptionsJob?: (cb: (s: { projectId: string; jobId: string; status: string; error?: string }) => void) => () => void
  onEditorRegenJob?: (cb: (s: { projectId: string; itemId: string; jobId: string; status: string; error?: string }) => void) => () => void
  onEditorChanged?: (cb: (s: { projectId: string; reason: string; itemId?: string }) => void) => () => void
}
