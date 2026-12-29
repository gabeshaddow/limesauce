// Idea Engine 'Make it' buttons as data (tested): which tool each idea opens, prefilled.
import type { HandoffTarget } from './handoff.ts'

export interface MakeItAction { label: string; to?: HandoffTarget; text?: string; page?: string; recipe?: { id: string; input: Record<string, unknown> } }

/** Ideas about songs, albums or releases also get "Make the song in Music". */
export const MUSIC_RE = /\b(song|songs|album|albums|single|ep|beat|beats|track|tracks|lyric|lyrics|jazz club|release|releases|playlist)\b/i

/** Make it: prefill the right tool with this idea and open it. Nothing starts until the owner presses that tool's own button. */
export function makeItActions(item: { group: string; title: string; angle?: string | null; firstStep?: string | null; recipe?: { id: string; input: Record<string, unknown> } | null }): MakeItAction[] {
  const t = item.title
  // Library ideas point at one real file: the recipe launcher opens on it with an estimate, nothing runs yet.
  if (item.recipe) {
    const label = item.recipe.id === 'release-song' ? 'Release it' : item.recipe.id === 'long-to-shorts' ? 'Cut the Shorts' : item.recipe.id === 'variants' ? 'Make versions' : 'Open the recipe'
    return [{ label, recipe: item.recipe }]
  }
  if (item.group === 'faceless') return [
    { label: 'Write the script', to: 'scripts', text: t, page: 'youtube?tab=scripts' },
  ]
  const plan: MakeItAction = { label: 'Plan it with an agent', to: 'agents', text: 'Plan this idea and draft the first step for my approval. Do not post, send or spend anything.\nIdea: ' + t + (item.firstStep ? '\nFirst step noted: ' + item.firstStep : ''), page: 'control?tab=schedule' }
  if (item.group === 'music' || MUSIC_RE.test(t)) return [{ label: 'Make the song in Music', to: 'music', text: t, page: 'music' }, plan]
  return [plan]
}
