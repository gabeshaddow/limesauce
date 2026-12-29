// Shared local media and loop helpers (media-ipc.cjs, loop-ipc.cjs): part of the typed window.cc bridge (re-exported by ../api.ts)

export interface MediaBridge {
  /** Native file picker for an image, audio or video file. */
  mediaPick?: (kind: 'image' | 'audio' | 'video' | 'any') => Promise<{ ok: boolean; paths?: string[]; error?: string }>
  /** Resolve a media-server or ComfyUI /view URL to its local file path. */
  mediaResolve?: (url: string) => Promise<{ ok: boolean; path?: string; error?: string }>
  /** Copy a still or clip into Downloads/Mission Control/Saved (path, file:/// or ComfyUI /view URL). */
  mediaSave?: (ref: string) => Promise<{ ok: boolean; path?: string; already?: boolean; error?: string; locked?: boolean }>
  mediaShowFile?: (ref: string) => Promise<{ ok: boolean; path?: string; error?: string; locked?: boolean }>
  /** The disk path behind a result link, for Send to. LimeSauce media folders and files the owner picked only. */
  mediaPath?: (ref: string) => Promise<{ ok: boolean; path?: string; error?: string; locked?: boolean }>
  // Slice 11 unified loop surface (loop-ipc.cjs): 'perfect' / 'measure' / 'classify'.
  loop?: (op: 'perfect' | 'measure' | 'classify', payload?: Record<string, unknown>) => Promise<any>
  /** Resolve a ComfyUI output /view URL to its local file path, or null if it isn't on disk. */
  comfyLocalPath?: (url: string) => Promise<string | null>
  onLoopProgress?: (cb: (s: string) => void) => () => void
  /** One real thumbnail of a local file (media-thumbs.cjs): a video frame, a smaller picture, cover art or a sound wave. */
  thumbGet?: (file: string, o?: { width?: number }) => Promise<import('../thumbs').ThumbResult>
  thumbStats?: () => Promise<{ ok: boolean; files?: number; bytes?: number; limit?: number; dir?: string; locked?: boolean }>
  thumbClear?: () => Promise<{ ok: boolean; removed?: number; locked?: boolean }>
}
