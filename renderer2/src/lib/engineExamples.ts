// Real example per engine card on the Models page (see modelEngines.ts).
// config/model-examples.json holds creator samples and notes (one entry per engine id); the owner's own
// renders come from the personal pack at run time and win per engine. Only local file:/// URLs are ever shown; source says who made it: 'own' = the owner's render on this PC, 'new' = a short test
// render made on this PC for the card, 'creator' = sample shipped with the model (labelled so).
// 'pending' and 'none' carry a plain note instead of media.
import data from '../../../config/model-examples.json' with { type: 'json' }
import { useMemo } from 'react'
import type { EngineExample, EngineNote } from './modelEngines.ts'
import { usePackLists } from './exampleFiles.ts'

interface RawEntry { source?: string; type?: string; url?: string; prompt?: string; model?: string; note?: string }

const MEDIA = new Set(['own', 'new', 'creator'])
const TYPES = new Set(['image', 'video', 'audio'])

/** Split the raw JSON into media examples and notes, dropping anything malformed. */
export function parseExamples(raw: Record<string, RawEntry> = {}): { examples: Record<string, EngineExample>; notes: Record<string, EngineNote> } {
  const examples: Record<string, EngineExample> = {}
  const notes: Record<string, EngineNote> = {}
  for (const [id, e] of Object.entries(raw || {})) {
    if (!e || typeof e !== 'object') continue
    const source = String(e.source || '')
    if (MEDIA.has(source) && e.url && TYPES.has(String(e.type))) {
      examples[id] = { url: e.url, type: e.type as EngineExample['type'], source: source as EngineExample['source'], prompt: e.prompt, model: e.model }
    } else if ((source === 'pending' || source === 'none') && e.note) {
      notes[id] = { kind: source, text: e.note }
    }
  }
  return { examples, notes }
}

const parsed = parseExamples((data as { examples?: Record<string, RawEntry> }).examples)
export const ENGINE_EXAMPLES: Record<string, EngineExample> = parsed.examples
export const ENGINE_NOTES: Record<string, EngineNote> = parsed.notes
/** Every engine example URL, asked about in one go (lib/exampleFiles.ts) so missing files are left out. */
export const ENGINE_EXAMPLE_URLS: string[] = Object.values(parsed.examples).map(e => e.url)

/** Config examples with the pack's own renders on top, plus every URL to ask about. */
export function mergeExamples(pack: Record<string, unknown> = {}) {
  const p = parseExamples({ ...((data as { examples?: Record<string, RawEntry> }).examples || {}), ...(pack as Record<string, RawEntry>) })
  return { ...p, urls: Object.values(p.examples).map(e => e.url) }
}
/** Engine examples for this run: config now, the pack's once it answers. */
export function useEngineExamples() {
  const { engines } = usePackLists()
  return useMemo(() => mergeExamples(engines), [engines])
}

/** The example with its URL for this PC, or undefined when its file is not here. */
export function presentExample(ex: EngineExample | undefined | null, found: Record<string, string> | null): EngineExample | undefined {
  return ex && found && found[ex.url] ? { ...ex, url: found[ex.url] } : undefined
}
