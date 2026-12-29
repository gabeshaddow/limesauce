// Before/after demo clips for the two Xport Pro cards, taken from xportstudio.com/assets/demo (Dec 7).
// Each take has the original recording first, then the same take converted into each voice.
// Voice conversion shows Xport's built-in voices; Train shows voices trained in Xport (the site's "Custom").

export interface DemoVoice { id: string; label: string; file: string }
export interface DemoTake { id: 'song' | 'voiceover'; label: string; voices: DemoVoice[] }

const take = (id: DemoTake['id'], label: string, prefix: string, voices: [string, string][]): DemoTake => ({
  id, label, voices: [{ id: 'original', label: 'Original', file: `${prefix}-original.m4a` }, ...voices.map(([v, l]) => ({ id: v, label: l, file: `${prefix}-${v}.m4a` }))],
})

const BUILT_IN: [string, string][] = [['orion', 'Orion'], ['atlas', 'Atlas'], ['iris', 'Iris']]
const TRAINED_SONG: [string, string][] = [['aribat', 'Female'], ['telephone', 'Telephone'], ['latenight', 'Cartoon'], ['anime', 'Anime']]
const TRAINED_SPOKEN: [string, string][] = [['aribat', 'Female'], ['telephone', 'Telephone'], ['latenight', 'Cartoon']]

export const XPORT_DEMOS: Record<string, DemoTake[]> = {
  voice: [take('song', 'Song', 'sung', BUILT_IN), take('voiceover', 'Voiceover', 'spoken', BUILT_IN)],
  train: [take('song', 'Song', 'sung', TRAINED_SONG), take('voiceover', 'Voiceover', 'spoken', TRAINED_SPOKEN)],
}

/** Every clip file a card's demo uses. */
export const demoFiles = (card: string): string[] => [...new Set((XPORT_DEMOS[card] || []).flatMap(t => t.voices.map(v => v.file)))]
