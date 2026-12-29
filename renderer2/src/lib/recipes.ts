// Recipes in the renderer: bridge wrappers, the launch event (palette, Home chat and pages open the one
// launcher), and pure helpers for the estimate line and the review card.
import { cc } from './api.ts'

export interface RecipeInput { name: string; type: string; required?: boolean; label: string }
export interface Recipe { id: string; title: string; says: string; inputs: RecipeInput[]; defaults: Record<string, unknown>; uses?: { skills: string[]; repos: string[] } }
export interface Estimate { ok: boolean; error?: string; recipe: string; input: Record<string, unknown>; minutes: number; gpuMinutes: number; diskMb: number; steps: string[]; waitsForGpu: boolean; gpuNote: string | null; sourceSeconds: number | null }
export interface ReviewItem { file: string; url: string; title: string; kind: string; score?: number | null; styleScore?: number | null; captions?: string | null; postJobId?: string | null; probe?: { duration: number | null; width: number | null; height: number | null } | null }
export interface RecipeReview {
  jobId: string; title: string; at?: string; reviewed: boolean
  review: { recipe: string; title: string; account: string; style?: string; items: ReviewItem[]; drafts: { id: string; status: string; versions: number; error: string | null }[]; package?: { titles: string[]; description: string | null; thumbnail: string | null; thumbScore?: number | null; titleNote?: string | null }; from?: { title: string; channel: string; url: string; views: number }; note: string }
}
interface Reply { ok: boolean; locked?: boolean; error?: string; recipes?: Recipe[]; reviews?: RecipeReview[]; id?: string }
type Bridge = { recipes?: (op: string, ...a: unknown[]) => Promise<Reply & Partial<Estimate>> }
const bridge = () => cc() as unknown as Bridge
const missing = { ok: false, error: 'Restart LimeSauce to load recipes.' }

export const recipesApi = {
  available: () => !!bridge().recipes,
  list: () => bridge().recipes?.('list') ?? Promise.resolve(missing as Reply),
  estimate: (id: string, input: Record<string, unknown>) => (bridge().recipes?.('estimate', id, input) ?? Promise.resolve(missing)) as Promise<Estimate>,
  start: (id: string, input: Record<string, unknown>) => bridge().recipes?.('start', id, input) ?? Promise.resolve(missing as Reply),
  reviews: () => bridge().recipes?.('reviews') ?? Promise.resolve(missing as Reply),
  reviewed: (jobId: string) => bridge().recipes?.('reviewed', jobId) ?? Promise.resolve(missing as Reply),
}

export const RECIPE_IDS = ['long-to-shorts', 'release-song', 'character-reel'] as const
export const RECIPE_TITLES: Record<string, string> = { 'long-to-shorts': 'Long video to shorts', 'release-song': 'Release a song', 'character-reel': 'A talking character' }
export const RECIPE_HINTS: Record<string, string> = {
  'long-to-shorts': 'one long video in, short videos with words out',
  'release-song': 'your newest song in, a lyric video and clips out',
  'character-reel': 'a made-up person says your words on video',
}
// Raw video to finished edit (R3A): started from the Editor page, so it is not in RECIPE_IDS (the palette list).
RECIPE_TITLES['raw-to-edit'] = 'Tidy up my video'
RECIPE_HINTS['raw-to-edit'] = 'cuts the pauses, fixes the colour and adds words'
// 10 versions, keep the winner (R4A): started from the Editor page and from a recipe review.
RECIPE_TITLES['variants'] = 'Make 10 versions'
RECIPE_HINTS['variants'] = 'try 10 versions of one video and keep the best one'

/** Whether the launcher has what it needs to show an estimate. */
export function launcherReady(id: string, input: Record<string, unknown>): boolean {
  if (id === 'long-to-shorts') return !!String(input.video || '').trim()
  if (id === 'release-song') return !!input.song
  // Character reel: lines typed or a script from the library (the estimate says when the face is not confirmed fictional).
  if (id === 'character-reel') return !!String(input.script || '').trim() || !!input.scriptId
  if (id === 'raw-to-edit') return !!String(input.video || '').trim()
  if (id === 'variants') return !!String(input.video || '').trim() || !!String(input.editorProjectId || '').trim()
  return true
}

/** Open the one recipe launcher from anywhere (App.tsx hosts it). */
export const LAUNCH_EVENT = 'cc:recipe-launch'
export function launchRecipe(id: string, input: Record<string, unknown> = {}, meta: { idea?: string } = {}) {
  window.dispatchEvent(new CustomEvent(LAUNCH_EVENT, { detail: { id, input, meta } }))
}

/** "About 20 min, 18 of them on the GPU, 520 MB" in plain words. */
export function estimateLine(e: Pick<Estimate, 'minutes' | 'gpuMinutes' | 'diskMb'>): string {
  const disk = e.diskMb >= 1000 ? `${(e.diskMb / 1000).toFixed(1)} GB` : `${e.diskMb} MB`
  return `About ${e.minutes} min, ${e.gpuMinutes} of them on the GPU, ${disk} of space`
}

/** One line for the Needs me card. */
export function reviewWhy(r: RecipeReview): string {
  const v = r.review.items.length
  // Raw video to finished edit lands in the Editor and has no drafts list.
  const list = r.review.drafts || []
  const drafts = list.reduce((n, d) => n + (d.versions || 0), 0)
  const failed = list.filter(d => d.status === 'error').length
  return `Ready to review: ${v} video${v === 1 ? '' : 's'}, ${drafts} draft${drafts === 1 ? '' : 's'}${failed ? `, ${failed} draft job${failed === 1 ? '' : 's'} failed` : ''}`
}

/** Post jobs a recipe review already covers (so Needs me does not list them twice). */
export function coveredPostJobs(reviews: RecipeReview[]): Set<string> {
  return new Set(reviews.filter(r => !r.reviewed).flatMap(r => (r.review.drafts || []).map(d => d.id)))
}

/** Seconds as 0:20 / 1:05. */
export const clock = (s?: number | null) => (s == null ? '' : `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`)
