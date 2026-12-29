// The two ways to make a song, and the one choice between them on Music: Best or Quick.
export type SongMaker = 'songs' | 'acestep'
export interface SongMakerInfo { id: SongMaker; name: string; says: string; time: string; needs: string }
export const SONG_MAKERS: readonly SongMakerInfo[] = [
  { id: 'songs', name: 'Best', says: 'Sounds the best. Up to 6 minutes.', time: 'Takes a few minutes or more.', needs: 'Needs a 7 GB model.' },
  { id: 'acestep', name: 'Quick', says: 'Good for trying ideas. Up to 5 minutes.', time: 'Takes about a minute.', needs: 'Needs a 10 GB model.' },
]
const MODEL: Record<SongMaker, (id: string) => boolean> = { songs: id => id !== 'music-acestep' && id !== 'music-sfx', acestep: id => id === 'music-acestep' }

export interface MadeSong { modelId?: string; ts?: number; status?: string; timings?: { total?: number } | null }
const clock = (s: number) => s < 60 ? Math.round(s) + ' seconds' : Math.floor(s / 60) + ' min' + (Math.round(s % 60) ? ' ' + Math.round(s % 60) + ' s' : '')

/** How long the newest finished song really took on this PC, or null when none was timed. */
export function lastTook(list: MadeSong[], maker: SongMaker): string | null {
  const done = list.filter(t => MODEL[maker](String(t.modelId || '')) && t.status !== 'error' && Number(t.timings?.total) > 0).sort((a, b) => (b.ts || 0) - (a.ts || 0))[0]
  return done ? 'Your last one took ' + clock(Number(done.timings!.total)) + '.' : null
}

/** The Music tab a link opens: music?tab=quick, sfx or xport. A plain Music link keeps the tab you left open. */
export const musicTabOf = (tab: string | undefined | null): SongMaker | 'sfx' | 'xport' | null => tab === 'quick' ? 'acestep' : tab === 'sfx' || tab === 'xport' ? tab : null
