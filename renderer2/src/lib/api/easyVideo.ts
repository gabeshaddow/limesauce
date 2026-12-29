// The easy "Make a video" page (easy-video in the main process, channel cc:easyvideo): part of the
// typed window.cc bridge (re-exported by ../api.ts)

export type EasyVideoSeconds = 5 | 10 | 15
export type EasyVideoShape = 'wide' | 'tall' | 'square'
export type EasyVideoQuality = 'fast' | 'best'
export type EasyVideoEngine = 'off' | 'starting' | 'ready' | 'setup' | 'error'

export interface EasyVideoRequest { prompt: string; seconds: EasyVideoSeconds; shape: EasyVideoShape; picture?: string; quality?: EasyVideoQuality }
export interface EasyVideoJob {
  id: string
  status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled'
  /** What it is doing now, in plain words. */
  stage?: string
  percent?: number | null
  /** Seconds left, only when it comes from real progress. */
  eta?: number | null
  prompt: string
  seconds: number
  shape: EasyVideoShape
  quality?: EasyVideoQuality
  picture?: string
  file?: string
  width?: number
  height?: number
  error?: string
  createdAt: string | number
  /** Seconds the video took to make. */
  took?: number
}
export interface EasyVideoStatus { ok: boolean; engine?: EasyVideoEngine; text?: string; workspaceUrl?: string; jobs?: EasyVideoJob[]; error?: string; locked?: boolean }
export interface EasyVideoReply { ok: boolean; id?: string; file?: string; cancelled?: boolean; error?: string; locked?: boolean }

export type EasyVideoCall = {
  (op: 'status'): Promise<EasyVideoStatus>
  (op: 'start', request: EasyVideoRequest): Promise<EasyVideoReply>
  (op: 'cancel' | 'retry' | 'remove' | 'open' | 'reveal', id: string): Promise<EasyVideoReply>
  (op: 'pickPicture'): Promise<EasyVideoReply>
}

export interface EasyVideoBridge {
  easyVideo?: EasyVideoCall
  onEasyVideoChanged?: (cb: (s: { jobs: EasyVideoJob[] }) => void) => () => void
}
