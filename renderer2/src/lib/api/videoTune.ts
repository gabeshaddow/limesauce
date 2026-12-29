// Video tune and object/text removal: part of the typed window.cc bridge (re-exported by ../api.ts)

export interface VideoTuneEdit { op: string; value: number }
export type RemoveBox = { x1: number; y1: number; x2: number; y2: number }
export interface RemoveIntent { what: 'text' | 'logo' | 'watermark' | 'object'; auto: boolean; mode: 'static' | 'track' }
export interface RemovePreview { ok: boolean; before?: string; after?: string; ms?: number; msInpaint?: number; device?: string; cold?: boolean; busy?: string | null; at?: number; width?: number; height?: number; error?: string; locked?: boolean }
export interface RemoveJobView { id: string; status: string; error?: string | null; result?: { file?: string } | null; steps?: { name: string; state: string; pct: number | null; detail: string; out?: { file?: string } | null }[] }
export type VideoRemoveCall = {
  (op: 'warm'): Promise<{ ok: boolean; device?: string; locked?: boolean }>
  (op: 'info'): Promise<{ ok: boolean; model?: boolean; hq?: { vace: string[]; minimaxRemove: string[]; wired: boolean; note: string }; error?: string; locked?: boolean }>
  (op: 'intent', o: { text: string }): Promise<{ ok: boolean; intent?: RemoveIntent | null }>
  (op: 'detect', o: { video: string }): Promise<{ ok: boolean; regions?: RemoveBox[]; frames?: { t: number; boxes: RemoveBox[] }[]; error?: string; locked?: boolean }>
  (op: 'preview', o: { video: string; regions: RemoveBox[]; at?: number }): Promise<RemovePreview>
  (op: 'start', o: { video: string; regions: RemoveBox[]; mode?: 'static' | 'track'; anchor?: number; origin?: string; what?: string }): Promise<{ ok: boolean; id?: string | null; out?: string; error?: string; locked?: boolean }>
  (op: 'cancel' | 'status', o: { id: string }): Promise<{ ok: boolean; job?: RemoveJobView; error?: string }>
}
export interface VideoTuneResult { ok: boolean; removal?: RemoveIntent; changed?: boolean; file?: string; summary?: string; edits?: VideoTuneEdit[]; reason?: string; before?: { duration: number; width: number; height: number; fps: number; hasAudio: boolean }; after?: { duration: number; width: number; height: number } | null; error?: string; locked?: boolean }

export interface VideoTuneBridge {
  videoTune?: (o: { file: string; text: string; out?: string; edits?: { op: string; value: number }[] }) => Promise<VideoTuneResult>
  videoRemove?: VideoRemoveCall
  videoTuneDraft?: (o: { file: string; edits: { op: string; value: number }[]; at?: number; height?: number; seq?: number }) => Promise<{ ok: boolean; dataUrl?: string; ms?: number; at?: number; chain?: string[]; seq?: number | null; error?: string; locked?: boolean }>
  onVideoTuneProgress?: (cb: (s: string) => void) => () => void
}
