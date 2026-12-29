// The one way the Lyrics videos page talks to the main process (lyric-studio.cjs, channel cc:lyric).
import type { AspectId, LyricJob, ListenState, Template } from './lyricStudio'

export const bridge = () => (window as any).cc
export const api = (op: string, ...args: any[]): Promise<any> => bridge()?.lyric?.(op, ...args) ?? Promise.resolve({ ok: false, error: 'Lyrics videos are not available here.' })

export interface Status {
  available: boolean; canListen: boolean; outDir: string; jobs: LyricJob[]; listen: ListenState
  groups: string[]; templates: Template[]; fonts: { id: string; label: string; file: string | null; family: string }[]
  aspects: { id: AspectId; w: number; h: number; label: string; hint: string }[]
}
