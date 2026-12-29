// "Send to": the one list of places a finished picture, video or sound can go, and the one way it gets
// there. components/SendTo.tsx draws it. The file is only put in the other page; that page's own button
// starts the work, so nothing is made, posted or sent from here.
// Not in the list on purpose: YouTube upload, recipes, Xport tools, captions and title packs. They cannot
// take a file from another page, or they need their own confirm step.
import { cc } from './api.ts'
import { assetsApi } from './assets.ts'
import { mediaKind } from './editorView.ts'
import { acceptsVideo } from './gif.ts'
import { OPEN_PAGE_EVENT } from './kits.ts'
import { acceptsSong, sendSongToLyrics, type SongHandoff } from './lyricStudio.ts'
import { sendFileTo } from './sendFile.ts'
import { acceptsFile, sendToShrinker } from './shrink.ts'
import { localPath, sendToUpscale, upscalablePaths } from './upscaleAction.ts'

export type MediaType = 'image' | 'video' | 'audio'
export type SendDestId = 'studio' | 'easyvideo' | 'editor' | 'clips' | 'gif' | 'upscale' | 'thumbnail' | 'lyrics' | 'cover' | 'shrink' | 'post' | 'chat'
/** What is being sent. A disk path (file) is best; a link LimeSauce made (url) is looked up when a row is
 *  clicked; id is a Library id. Without a type, the file ending decides. song: the words a track was made with. */
export interface SendItem { type?: MediaType; file?: string | null; url?: string | null; id?: string | null; title?: string; song?: Omit<SongHandoff, 'file' | 'musicFile'>; origin?: string }
export interface SendResult { ok: boolean; note: string }
type Takes = Partial<Record<MediaType, (name: string) => boolean>>
export interface SendDest { id: SendDestId; label: string; says: string; page: string | null; takes: Takes }

/** Opens one of the Music tabs from anywhere. MusicHub remembers the tab under MUSIC_TAB_KEY. */
export const MUSIC_TAB_EVENT = 'ls:music-tab'
export const MUSIC_TAB_KEY = 'ls.music.tab'

const picture = (n: string) => /\.(png|jpe?g|webp)$/i.test(n)
const video = (n: string) => mediaKind(n) === 'video'
const sound = (n: string) => mediaKind(n) === 'audio'
const bigger = (n: string) => upscalablePaths(['C:/' + n]).length > 0

export const SEND_DESTS: readonly SendDest[] = [
  { id: 'studio', label: 'Figgsfield', says: 'Use it as the reference picture.', page: 'studio', takes: { image: picture } },
  { id: 'easyvideo', label: 'Text to video', says: 'Start a video from this picture.', page: 'studio?tab=textvideo', takes: { image: picture } },
  { id: 'editor', label: 'Editor', says: 'Opens it as a new project.', page: 'editor', takes: { image: picture, video, audio: sound } },
  { id: 'clips', label: 'Clipper', says: 'Find the best moments in it.', page: 'clips', takes: { video: acceptsVideo } },
  { id: 'gif', label: 'GIF maker', says: 'Turn part of it into a loop.', page: 'tools?tool=gif', takes: { video: acceptsVideo } },
  { id: 'upscale', label: 'Make it sharper', says: 'Get a bigger, clearer copy.', page: 'upscale', takes: { image: bigger, video: bigger } },
  { id: 'thumbnail', label: 'Thumbnail maker', says: 'Cut the person out and add words.', page: 'tools?tool=thumbnail', takes: { image: n => picture(n) || /\.bmp$/i.test(n), video } },
  { id: 'lyrics', label: 'Lyric videos', says: 'Put its words on screen.', page: 'lyrics', takes: { audio: acceptsSong } },
  { id: 'cover', label: 'Song cover', says: 'Play its tune in a new style.', page: 'music', takes: { audio: sound } },
  { id: 'shrink', label: 'File shrinker', says: 'Make the file smaller.', page: 'tools?tool=shrink', takes: { image: acceptsFile, video: acceptsFile, audio: acceptsFile } },
  { id: 'post', label: 'Schedule post', says: 'Adds it to the list. Nothing is posted.', page: 'post', takes: { image: picture, video } },
  { id: 'chat', label: 'Chat', says: 'Adds it to your message. Nothing is sent yet.', page: null, takes: { image: n => typeOf(n) === 'image', video, audio: sound } },
]

const typeOf = (n: string): MediaType | null => mediaKind(n) || (acceptsVideo(n) ? 'video' : /\.(png|jpe?g|webp|gif|bmp|tiff?|avif)$/i.test(n) ? 'image' : null)
/** The file name behind an item. A ComfyUI link carries it in ?filename=, other links in their path. */
function nameOf(item: SendItem): string {
  const s = String(item.file || item.url || '')
  if (/^https?:/i.test(s)) { try { const u = new URL(s); return u.searchParams.get('filename') || u.pathname } catch { return '' } }
  return s
}
const servedHere = (url?: string | null) => /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//i.test(url || '')

/** The places that take this file, in the order the menu shows them. Never offers one that would refuse it. */
export function destsFor(item: SendItem, exclude: readonly SendDestId[] = []): SendDest[] {
  const name = nameOf(item)
  const type = item.type || typeOf(name)
  if (!type) return []
  // Figgsfield shows its reference from a link, so a bare disk path is not enough for it.
  return SEND_DESTS.filter(d => !exclude.includes(d.id) && !!d.takes[type]?.(name) && (d.id !== 'studio' || servedHere(item.url) || !!item.id))
}

/** The file on this PC. Only asked for on a click: looking a link up reads the output folder. */
export async function resolvePath(item: SendItem): Promise<{ ok: boolean; path?: string; error?: string }> {
  const path = localPath(item.file) || localPath(item.url)
  if (path) return { ok: true, path }
  if (!item.url) return { ok: false, error: 'That file is not on this PC.' }
  const find = cc().mediaPath
  if (!find) return { ok: false, error: 'Restart LimeSauce to send this file.' }
  const r = await find(item.url)
  return r?.ok && r.path ? { ok: true, path: r.path } : { ok: false, error: r?.locked ? 'Unlock LimeSauce first.' : r?.error || 'That file is not on this PC any more.' }
}

/** The picture becomes the one reference for image and video, the same as picking a kit does. */
async function setReference(item: SendItem): Promise<string> {
  const r = servedHere(item.url) ? { ok: true, url: item.url! } : await assetsApi.dataUrl(item.id!)
  if (!r.ok || !r.url) return (r as { error?: string }).error || 'That picture could not be read.'
  const { setReferenceEverywhere } = await import('../figgsfield/core/drafts')
  setReferenceEverywhere(r.url)
  return ''
}

/** Hand the file over, then open the page. If the file cannot be found the page stays where it is. */
export async function sendMedia(id: SendDestId, item: SendItem): Promise<SendResult> {
  const dest = SEND_DESTS.find(d => d.id === id)!
  try {
    if (id === 'studio') {
      const error = await setReference(item)
      if (error) return { ok: false, note: error }
    } else {
      const r = await resolvePath(item)
      if (!r.ok || !r.path) return { ok: false, note: r.error || 'That file is not on this PC.' }
      const path = r.path
      if (id === 'shrink') sendToShrinker([path])
      else if (id === 'lyrics') sendSongToLyrics({ ...item.song, file: path })
      else if (id === 'upscale') {
        // This one opens its own page.
        return sendToUpscale([path], { origin: item.origin }) ? { ok: true, note: 'Sent to Make it sharper.' } : { ok: false, note: 'Make it sharper cannot use this kind of file.' }
      } else {
        if (id === 'cover') { try { localStorage.setItem(MUSIC_TAB_KEY, 'songs') } catch { /* the event below still switches it */ } }
        sendFileTo(id, path)
        if (id === 'cover') window.dispatchEvent(new CustomEvent(MUSIC_TAB_EVENT, { detail: 'songs' }))
      }
    }
    if (dest.page) window.dispatchEvent(new CustomEvent(OPEN_PAGE_EVENT, { detail: dest.page }))
    return { ok: true, note: `Sent to ${dest.label}.` }
  } catch (e) { return { ok: false, note: String((e as Error)?.message || e) } }
}
