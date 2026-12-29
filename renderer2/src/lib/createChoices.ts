// The big choices on Create, in the order they show: what it is called, at most six words about it, where it goes and
// which example shows on it. The examples ship with the app (config/starter-previews and config/lyric-previews) and
// were really made with LimeSauce. Names of pages come from the route contract, the one source for them.
import { place } from './routeContract.ts'

export interface CreateChoice { id: string; label: string; hint: string; /** What pick() opens. */ to: string; /** Folder and file under config/. */ example: string; /** A tall or close picture keeps its upper part; 'lower' when the face sits further down in it. */ faces?: boolean | 'lower' }
const page = (id: string, hint: string, example: string, faces: boolean | 'lower' = false): CreateChoice => ({ id, label: place(id).label || id, hint, to: id, example, faces })

export const CREATE_CHOICES: readonly CreateChoice[] = [
  { id: 'pictures', label: 'Pictures', hint: 'Say it. See it.', to: 'studio', example: 'starter-previews/hand-painted-anime.jpg' },
  { id: 'video', label: 'Video', hint: 'Say what happens. Watch it move.', to: 'freevideo', example: 'starter-previews/tracking-shot.mp4' },
  { id: 'songs', label: 'Songs', hint: 'Make a song or a sound.', to: 'music', example: 'lyric-previews/record.mp4', faces: true },
  page('lyrics', 'Put moving words on a song.', 'lyric-previews/scroll.mp4'),
  page('clips', 'Turn one long video into shorts.', 'starter-previews/talking-to-camera.mp4', 'lower'),
  page('editor', 'Cut and join your videos.', 'starter-previews/retro-home-video.mp4'),
  page('broll', 'Find videos and photos to use.', 'starter-previews/aerial-reveal.mp4'),
  page('upscale', 'Fix a blurry picture or video.', 'starter-previews/photo-to-life.mp4', true),
]

/** The folder the shipped examples are in, read off the path of any starter prompt's example. '' when there is none. */
export function examplesRoot(starters: readonly { preview?: { path?: string } }[] | null | undefined): string {
  const p = (starters || []).find(s => s?.preview?.path)?.preview?.path || ''
  const m = /^(.*)[\\/]starter-previews[\\/][^\\/]+$/.exec(p)
  return m ? m[1].replace(/\\/g, '/') : ''
}
export const examplePath = (root: string, example: string): string | null => (root ? root + '/' + example : null)
