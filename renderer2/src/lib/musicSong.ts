// Music Generator helpers (pure, tested in tests/musicSong.test.ts).

export type Plan = 'full' | 'melody' | 'off'

/** The three YuE2 plan modes in plain words. */
export const PLAN_CHOICES: { id: Plan; label: string; says: string }[] = [
  { id: 'full', label: 'Melody and chords', says: 'Writes the tune and chords first. Best for most songs.' },
  { id: 'melody', label: 'Melody only', says: 'Writes only the tune first.' },
  { id: 'off', label: 'No plan', says: 'Fastest. You cannot change the notes later.' },
]

export const SONG_PARTS = ['Intro', 'Verse', 'Pre-Chorus', 'Chorus', 'Bridge', 'Interlude', 'Outro'] as const

const TAG = /^\s*\[[^\]]+\]\s*$/

/** True when the lyrics already use [section] tags. */
export function hasSongParts(lyrics: string): boolean {
  return String(lyrics || '').split(/\r?\n/).some((l) => TAG.test(l))
}

/**
 * One-click song structure. Empty lyrics get a full song layout to fill in. Lyrics without tags get
 * their paragraphs labelled Verse, Chorus, Verse, Chorus, Bridge, Chorus..., wrapped in an Intro and
 * an Outro. Lyrics that already have tags are left alone.
 */
export function addSongParts(lyrics: string): string {
  const text = String(lyrics || '').replace(/\r\n?/g, '\n').trim()
  if (!text) return '[Intro]\n\n[Verse]\n\n\n[Chorus]\n\n\n[Verse]\n\n\n[Chorus]\n\n\n[Bridge]\n\n\n[Chorus]\n\n\n[Outro]\n'
  if (hasSongParts(text)) return text + '\n'
  const paras = text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean)
  const order = ['Verse', 'Chorus', 'Verse', 'Chorus', 'Bridge', 'Chorus']
  const parts = paras.map((p, i) => `[${i < order.length ? order[i] : i % 2 ? 'Chorus' : 'Verse'}]\n${p}`)
  return ['[Intro]', ...parts, '[Outro]'].join('\n\n') + '\n'
}

/** Seconds as m:ss. */
export function fmtLength(sec: number): string {
  const s = Math.max(0, Math.round(Number(sec) || 0))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

export interface TrackLike { prompt?: string; settings?: { instrumental?: boolean } | null }

export function trackIsInstrumental(t: TrackLike | null | undefined): boolean {
  if (!t) return false
  if (t.settings && typeof t.settings.instrumental === 'boolean') return t.settings.instrumental
  return /\[instrumental\]\s*$/i.test(String(t.prompt || ''))
}

/** File name for a saved score, next to the audio name. */
export function scoreFileName(audioName: string | undefined): string {
  const base = String(audioName || 'track').replace(/\.[^.]+$/, '')
  return base + '.abc'
}

/** Plain words for how a track was planned. */
export function planWords(plan: string | undefined | null): string {
  switch (plan) {
    case 'full': return 'melody and chords'
    case 'melody': return 'melody only'
    case 'cover': return 'cover score'
    case 'score': return 'your score'
    case 'off': return 'no plan'
    default: return ''
  }
}
