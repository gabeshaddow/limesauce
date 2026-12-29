// Older clips, caption styles and the caption window: part of the typed window.cc bridge (re-exported by ../api.ts).
// The Clips page itself talks to its maker through lib/clipper.ts.

export interface ViralTarget { lo?: number; hi?: number; median?: number }
export interface ViralStyle {
  id: string; name: string; genre: string; description: string; accounts: string[]; builtin?: boolean; edited?: boolean
  render: Record<string, any>; targets: Record<string, ViralTarget>; targetOverrides?: Record<string, ViralTarget>; effectiveTargets?: Record<string, ViralTarget>
  measured?: { clips: number; channels?: number } | null
}
export interface TextRegion { x1: number; y1: number; x2: number; y2: number; frames?: number; on?: boolean }
/** A job of the older link maker. The page only lists its finished clips (components/OldClips.tsx). */
export interface ClipsJob {
  id: string; label: string; sourceTitle: string | null
  clips: { title: string; file: string | null; fileUrl: string | null; exists: boolean }[]
}

export interface ClipsBridge {
  clipsJobsList?(): Promise<{ ok: boolean; locked?: boolean; error?: string; jobs?: ClipsJob[] }>
  clipsJobsReveal?(id: string, clipIndex?: number | null): Promise<{ ok: boolean; locked?: boolean; error?: string }>
  viralStylesList?(): Promise<{ ok: boolean; locked?: boolean; error?: string; styles?: ViralStyle[]; accounts?: Record<string, string> }>
  captionsOpen?(video: string): Promise<import('../liveCaptions').CaptionsOpenReply>
  captionsStatus?(video: string): Promise<{ ok: boolean; locked?: boolean; error?: string; live?: boolean; versions?: number }>
  captionsAss?(track: import('../liveCaptions').CaptionTrack): Promise<{ ok: boolean; locked?: boolean; error?: string; ass?: string }>
  captionsSave?(video: string, track: import('../liveCaptions').CaptionTrack): Promise<{ ok: boolean; locked?: boolean; error?: string; needsRerun?: boolean; jobId?: string; changes?: string[] }>
  captionsCancel?(jobId: string): Promise<{ ok: boolean; locked?: boolean; error?: string; state?: string }>
  captionsUndo?(video: string): Promise<{ ok: boolean; locked?: boolean; error?: string; track?: import('../liveCaptions').CaptionTrack; versions?: import('../liveCaptions').CaptionsVersion[] }>
  captionsJobs?(): Promise<{ ok: boolean; locked?: boolean; error?: string; jobs?: import('../liveCaptions').CaptionsJob[] }>
  captionsFonts?(): Promise<{ ok: boolean; locked?: boolean; error?: string; fonts?: { file: string; family: string; lineEm?: number | null; data: string }[] }>
  captionsBackfill?(video: string): Promise<{ ok: boolean; locked?: boolean; error?: string; needsRerun?: boolean; rebuilt?: boolean }>
  onCaptionsChanged?(cb: (jobs: import('../liveCaptions').CaptionsJob[]) => void): () => void
}
