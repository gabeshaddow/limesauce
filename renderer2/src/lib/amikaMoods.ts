// What Amika does and says. Her model ships with dozens of emotion motions in its folder but only
// registers two, so we register a few groups ourselves from the files in her pinned download.
// Pure data and logic here; the drawing lives in components/Amika.tsx.
import type { EngineJob } from './jobs'

export type Mood = 'idle' | 'happy' | 'proud' | 'surprise' | 'playful' | 'shy' | 'worried' | 'sad' | 'talk'

/** Motion files per mood, all from AmikaV4's own folder. */
export const MOOD_MOTIONS: Record<Mood, string[]> = {
  idle: ['idle1', 'idle2', 'idle3', 'idle4', 'idle5', 'idle6', 'idle7', 'idle8'],
  happy: ['happy1', 'happy1.1', 'happy2', 'happy2.1', 'happy3'],
  proud: ['proud1', 'proud1.2', 'proud1.3'],
  surprise: ['surprise1', 'surprise1.1', 'surprise2'],
  playful: ['playful1', 'playful1.1', 'playful1.2'],
  shy: ['shy1', 'shy1.1', 'shy2'],
  worried: ['worried1', 'worried1.1', 'worried2'],
  sad: ['sad1', 'sad1.1', 'sad2'],
  talk: ['mumbling', 'mumbling1.1', 'neutral1', 'neutral1.1'],
}

/** A face to wear with the mood, from her model's expression list. Cleared after the line. */
export const MOOD_FACE: Partial<Record<Mood, string>> = {
  happy: 'Mouth_Happy', proud: 'StarEyes', surprise: 'Shocked', playful: 'Mouth_wwww', shy: 'Blush', worried: 'Awkward', sad: 'Tears',
}

/** Adds the mood groups to her model settings (the parsed model3.json). Keeps her own groups. */
export function withMoodMotions(settings: any): any {
  const refs = { ...(settings.FileReferences || {}) }
  const motions = { ...(refs.Motions || {}) }
  for (const [mood, files] of Object.entries(MOOD_MOTIONS)) {
    const group = mood === 'idle' ? 'Idle' : mood
    if (!motions[group]) motions[group] = files.map(f => ({ File: `${f}.motion3.json`, FadeInTime: 0.4, FadeOutTime: 0.4 }))
  }
  return { ...settings, FileReferences: { ...refs, Motions: motions } }
}

export interface Line { mood: Mood; text: string; action?: { label: string; href: string } }

/** What she says when you click her. True things about this app only. */
export const POKE_LINES: Line[] = [
  { mood: 'happy', text: 'Hi! Press Ctrl K to find any page or start something new.' },
  { mood: 'playful', text: 'Everything you make lands in My stuff.', action: { label: 'Open My stuff', href: '#/outputs' } },
  { mood: 'proud', text: 'Figgsfield has effects you can run on this PC. Start ComfyUI first.', action: { label: 'Open Figgsfield', href: '#/higgsfield' } },
  { mood: 'shy', text: 'Need a new model? Models has a Civitai search built in.', action: { label: 'Open Models', href: '#/models' } },
  { mood: 'surprise', text: 'Ask the box under me anything, or say what you want to make.' },
  { mood: 'playful', text: 'Activity shows what is running and what waits for you.', action: { label: 'Open Activity', href: '#/control' } },
]

const short = (s: string, n = 90) => (s.length > n ? s.slice(0, n - 3).trimEnd() + '...' : s)

/**
 * Compares the last job states she saw with the new list and returns what to say, newest news
 * first: a failure beats a finish beats a start. `seen` is updated in place.
 */
export function jobNews(seen: Map<string, string>, jobs: EngineJob[], first: boolean): Line | null {
  let fail: Line | null = null, done: Line | null = null, start: Line | null = null
  for (const j of jobs) {
    const before = seen.get(j.id)
    seen.set(j.id, j.status)
    if (first || before === j.status) continue
    const title = short(j.title || 'Your job', 50)
    if ((j.status === 'error' || j.status === 'interrupted') && !j.dismissed) {
      fail = { mood: 'sad', text: `${title} stopped.${j.error ? ' ' + short(j.error) : ''}`, action: { label: 'Open Activity', href: '#/control' } }
    } else if (j.status === 'done' && before) {
      done = { mood: 'proud', text: `${title} is done!`, action: { label: 'Open My stuff', href: '#/outputs' } }
    } else if (j.status === 'running' && (!before || before === 'queued' || before === 'waiting-gpu')) {
      start = { mood: 'playful', text: `Working on ${title}.` }
    }
  }
  return fail || done || start
}
