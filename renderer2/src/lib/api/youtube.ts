// YouTube tools, the captions file and the upload folder: part of the typed window.cc bridge (re-exported by ../api.ts)

export interface YoutubeBridge {
  captionsFile?: (videoPath: string) => Promise<{ ok: boolean; file?: string; tail?: string; error?: string }>
  uploadPack?: (payload: { slug: string; title: string; description: string; tags: string; notes?: string; srt?: string }) => Promise<{ ok: boolean; folder?: string; srtFile?: string | null; error?: string }>
  openYoutubeStudio?: () => Promise<boolean>
  ytState?: () => Promise<import('../youtube').YtState>
  ytJobs?: () => Promise<{ ok: boolean; jobs: import('../youtube').YtJob[] }>
  ytCancel?: (id: string) => Promise<{ ok: boolean; error?: string }>
  ytKeywords?: (seed: string, o?: { mode?: 'quick' | 'full'; scoreTop?: number }) => Promise<{ ok: boolean; id?: string; error?: string }>
  ytNiche?: (niche: string) => Promise<{ ok: boolean; id?: string; error?: string }>
  ytCompetitors?: (o?: { fresh?: boolean }) => Promise<{ ok: boolean; id?: string; error?: string }>
  ytSetCompetitors?: (list: { id: string; name: string; handle?: string }[]) => Promise<{ ok: boolean; error?: string }>
  ytAudit?: (o?: { fresh?: boolean }) => Promise<{ ok: boolean; id?: string; error?: string }>
  ytTitles?: (o: { kind: 'fireplace' | 'faceless'; brief: string; keywords?: string[]; recent?: string[]; verified4k?: boolean }) => Promise<{ ok: boolean; id?: string; error?: string }>
  ytScoreTitle?: (title: string, o?: { keywords?: string[]; verified4k?: boolean }) => Promise<import('../youtube').YtTitleScore & { ok: boolean }>
  ytChapters?: (tracks: { title: string; duration: number }[], totalSec: number) => Promise<{ ok: boolean; text: string; valid: boolean; reason: string }>
  ytPrepublish?: (o: { file: string; title?: string; description?: string; tags?: string[]; thumbnailText?: string; tracks?: { title: string; duration: number }[]; chaptersText?: string; tier4k?: boolean }) => Promise<{ ok: boolean; id?: string; error?: string }>
  onYtChanged?: (cb: (jobs: import('../youtube').YtJob[]) => void) => () => void
  thumbScore?: (file: string, o?: { words?: string; verified4k?: boolean; recent?: string[] }) => Promise<{ ok: boolean; score?: number; parts?: { readability: number; words: number; honesty: number }; flags?: string[]; formula?: string; luma?: { mean: number; rms: number }; error?: string; locked?: boolean }>
}
