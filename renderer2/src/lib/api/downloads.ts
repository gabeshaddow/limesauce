// Downloads: part of the typed window.cc bridge (re-exported by ../api.ts)

export type DlStatus = 'queued' | 'running' | 'paused' | 'done' | 'failed' | 'cancelled'
/** One row of the Downloader: a download that waits, runs or is finished (downloader.cjs). */
export interface DownloadJob {
  id: string; url: string; kind: 'video' | 'audio' | 'images'; choiceId: string; choiceLabel: string
  title: string; channel: string; duration: number | null; thumb: string; platform: string
  status: DlStatus; stage: string; percent: number | null; speed: number | null; eta: number | null
  downloaded: number; total: number | null; totalKnown?: 'exact' | 'about' | null; count?: number
  file: string | null; bytes: number | null; missing?: boolean; inLibrary?: boolean
  error: string | null; errorCode: string | null; canUpdate?: boolean; wantsSignIn?: boolean; note?: string; detail?: string
  opts?: { subs?: { lang: string; auto: boolean } | null; clip?: { start: number; end: number } | null; outDir?: string }
  addedAt: number; startedAt: number | null; finishedAt: number | null
}
/** One quality a link really offers. bytes is the size the site states (exact), worked out (about) or not known (null). */
export interface DlChoice { id: string; kind: 'video' | 'audio'; label: string; detail: string; height: number | null; bytes: number | null; known: 'exact' | 'about' | null; parts: number }
export interface DlSub { lang: string; auto: boolean; label: string }
export interface DlVideoInfo {
  type: 'video'; id: string; url: string; title: string; channel: string; duration: number | null; thumbnail: string; thumbFile?: string; site: string
  live: boolean; upcoming: boolean; inPlaylist: boolean; subs: DlSub[]; choices: DlChoice[]
}
export interface DlPlaylistEntry { id: string; url: string; title: string; channel: string; duration: number | null; thumbnail: string }
export interface DlPlaylistInfo { type: 'playlist'; id: string; url: string; title: string; channel: string; site: string; count: number; total: number; entries: DlPlaylistEntry[] }
export type DlInfo = DlVideoInfo | DlPlaylistInfo
export interface DlReply { ok: boolean; error?: string; code?: string; locked?: boolean; cancelled?: boolean; canUpdate?: boolean; wantsSignIn?: boolean }
export interface DlStatusReply extends DlReply { available?: boolean; imagesAvailable?: boolean; jobs?: DownloadJob[]; outDir?: string; customFolder?: boolean; concurrency?: number; cookies?: string; browsers?: string[] }
export interface DlVersion extends DlReply { version?: string; days?: number | null; old?: boolean }

export interface DownloadsBridge {
  /** The Downloader's one channel: 'status', 'info', 'add', 'pause', 'resume', 'cancel', 'retry', 'open', 'reveal', 'update'... */
  dl?(op: string, ...args: unknown[]): Promise<any>
  /** 'how' says if this copy can update itself; 'start' opens the update window and closes LimeSauce. */
  updateApp?(op: 'how' | 'start'): Promise<{ ok: boolean; error?: string; way?: 'git' | 'zip' | null; why?: string; running?: number }>
  updatesCheck?(o?: { force?: boolean }): Promise<{ ok: boolean; error?: string; app?: { name: string; version: string | null }; tools?: { id: string; name: string; present: boolean; local: string | null; latest: string | null; behind: boolean; page: string; canUpdate: boolean }[]; at?: string }>
  onDlChanged?(cb: (jobs: DownloadJob[]) => void): () => void
}
