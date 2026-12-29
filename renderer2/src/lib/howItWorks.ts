// What Projects and People say about themselves: a few short lines, and which shipped pictures stand beside them
// (components/HowItWorks.tsx draws it). Nothing here is saved or sent. Each line says what the code really does,
// so change a line when a tool changes; tests/howItWorks.test.ts checks them.

export const PROJECT_LINE = 'A project keeps everything for one song or video together.'
export const PERSON_LINE = 'Save someone once. LimeSauce remembers their face, voice and style.'
/** Said on the other page, so nobody has to guess which of the two they need. */
export const PROJECT_OR_PERSON = { person: 'Is it for someone?', personGo: 'Save a person', project: 'Making one video?', projectGo: 'Start a project' }

/** The strip under the choices. */
export const PROJECT_STRIP = ['Name it', 'LimeSauce makes the videos and pictures', 'You check it and share it'] as const

/** What a saved person is good for. `why` names the code that does it. */
export const PERSON_CAN: { id: 'face' | 'voice' | 'story'; say: string; why: string }[] = [
  { id: 'face', say: 'Put their face in pictures', why: 'Figgsfield takes the first face photo as its reference (views/CreativeStudio.tsx)' },
  { id: 'voice', say: 'Make a made-up person talk', why: 'Character reel takes the face and the reading voice (kits-core.cjs recipeInput, recipes-character.cjs)' },
  { id: 'story', say: 'Write scripts in their voice', why: 'YouTube Scripts reads the voice and the story (script-library.cjs kitText)' },
]

/** A made-up person for the Example card. Always drawn beside the word Example; never saved. */
export const EXAMPLE_PERSON = { name: 'Mango Moon', kind: 'artist' as const, colors: ['#B5532F', '#E9DCC3', '#6F7F45'], voice: 'Warm and funny', about: 'Sings sunny songs.' }
/** A made-up project for "Show me an example". */
export const EXAMPLE_PROJECT = 'Night drive'

/** A picture or clip LimeSauce made that ships with it: from the ready made prompts, or from the lyric video looks. */
export interface ShippedPicture { from: 'starter' | 'lyric'; id: string }
export const EXAMPLE_PICTURES = {
  song: { from: 'lyric', id: 'night-drive' },
  album: { from: 'lyric', id: 'record' },
  clips: { from: 'starter', id: 'talking-to-camera' },
  client: { from: 'starter', id: 'product-hero' },
  idea: { from: 'starter', id: 'hand-painted-anime' },
  person: { from: 'starter', id: 'photo-to-life' },
  seventies: { from: 'lyric', id: 'seventies' },
} as const satisfies Record<string, ShippedPicture>
export type ExampleId = keyof typeof EXAMPLE_PICTURES

/** The file of each example picture. One that is not on this PC is left out, and its card shows an icon. */
export function pickPictures(starters: unknown, templates: unknown): Partial<Record<ExampleId, string>> {
  const list = (v: unknown) => (Array.isArray(v) ? v : []) as { id?: string; preview?: { path?: string } | string | null }[]
  const out: Partial<Record<ExampleId, string>> = {}
  for (const [key, p] of Object.entries(EXAMPLE_PICTURES)) {
    const hit = list(p.from === 'starter' ? starters : templates).find(x => x && x.id === p.id)?.preview
    const file = typeof hit === 'string' ? hit : hit?.path
    if (file) out[key as ExampleId] = file
  }
  return out
}
