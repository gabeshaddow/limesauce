// Kits in the renderer: typed bridge wrapper (preload `kits(op, ...)`, kits-core.cjs in main) and the
// small helpers the People page and the person pickers on Creative Studio, Post, scripts, shots and the recipe
// launcher share. "Kit" is the inside name; the screen says "person". One folder per singer, client or channel.
import { cc } from './api.ts'
import { focusStep, isActive, plainDetail, type EngineJob } from './jobs.ts'

export type KitKind = 'artist' | 'person' | 'account' | 'client'
/** The kinds, in the words people see. */
export const KIND_WORDS: [KitKind, string][] = [['artist', 'Singer'], ['person', 'Person'], ['client', 'Client'], ['account', 'Channel']]
export const kindWord = (k: string) => KIND_WORDS.find(([id]) => id === k)?.[1] || 'Person'
export interface KitDefaults { clipsStyle?: string | null; fireplaceArtist?: string | null; fireplaceScene?: string | null; studioModel?: string | null; studioLora?: string | null; postAccount?: string | null }
export interface KitSummary { id: string; name: string; kind: KitKind; group?: string; folder: string; about?: string; face: string | null; faces: number; hasSheet: boolean; todo: number; defaults: KitDefaults; voiceTone?: string; updatedAt?: string }
export interface KitTodo { where: string; text: string }
export interface Kit {
  id: string; name: string; kind: KitKind; group?: string; about?: string; folder: string
  faces: string[]; styleRefs: string[]
  characterSheet: { sheet: string | null; panels: string[]; from?: string | null; model?: string | null; at?: string | null; check?: string | null }
  brand: { colors: { hex: string; use?: string; note?: string }[]; fonts: string[]; logo: string }
  motionNote: string; backstory: string; findings: string
  voice: { kokoro: string; tone: string }
  defaults: KitDefaults
  uses: { skills: string[]; repos: string[] }
  files: { faces: string[]; styleRefs: string[]; logo: string | null; sheet: string | null; panels: string[] }
  todo: KitTodo[]
}
export type KitSlot = 'face' | 'styleRef' | 'logo'
interface Reply { ok: boolean; error?: string; locked?: boolean; cancelled?: boolean }
interface KitsBridge { kits?(op: string, ...args: unknown[]): Promise<any> }
const bridge = (): KitsBridge => cc() as unknown as KitsBridge
const missing = { ok: false, error: 'Restart LimeSauce to load your people.' }
/** The main process still says "kit" in its errors; people see "person". A folder or file name (kits\\x, kit.json) stays as it is. */
export const plainError = (s: string) => s.replace(/(?<![\\/\w-])kit(s?)(?![\\/\w-]|\.\w)/gi, (m, many) => { const w = many ? 'people' : 'person'; return m[0] === 'K' ? w[0].toUpperCase() + w.slice(1) : w })
/** A call that breaks answers like any other "no", in plain words, so every page that shows r.error says so. */
const broke = { ok: false, error: 'LimeSauce could not do that. Try again.' }
const call = async <T,>(op: string, ...args: unknown[]): Promise<T> => {
  const r = bridge().kits ? await Promise.resolve().then(() => bridge().kits!(op, ...args)).catch(e => { console.error('kits', op, e); return broke }) : missing
  return (r && !r.ok && r.error ? { ...r, error: plainError(r.error) } : r) as T
}

export const kitsApi = {
  available: () => !!bridge().kits,
  list: () => call<Reply & { kits?: KitSummary[]; folder?: string }>('list'),
  get: (id: string) => call<Reply & { kit?: Kit }>('get', id),
  create: (o: { name: string; kind: KitKind }) => call<Reply & { kit?: Kit }>('create', o),
  save: (id: string, patch: Record<string, unknown>) => call<Reply & { kit?: Kit }>('save', id, patch),
  /** No files = the system file dialog opens in main. */
  addFile: (id: string, slot: KitSlot, files?: string[]) => call<Reply & { kit?: Kit }>('addFile', id, slot, files || []),
  removeFile: (id: string, rel: string) => call<Reply & { kit?: Kit }>('removeFile', id, rel),
  image: (id: string, file: string) => call<Reply & { url?: string; name?: string }>('image', id, file),
  jobText: (id: string) => call<Reply & { text?: string; uses?: { skills: string[]; repos: string[] } }>('jobText', id),
  recipeInput: (id: string, recipeId: string) => call<Reply & { input?: Record<string, unknown> }>('recipeInput', id, recipeId),
  reveal: (id: string) => call<Reply>('reveal', id),
  sheet: (id: string) => call<Reply & { id?: string }>('sheet', id),
}

/** Open the Kits page from anywhere (App.tsx listens for this event). */
export const OPEN_PAGE_EVENT = 'cc:open-page'
/** Kit pickers on kept-mounted pages reload when a kit is made or saved. */
export const KITS_CHANGED_EVENT = 'cc:kits-changed'
export const kitsChanged = () => window.dispatchEvent(new Event(KITS_CHANGED_EVENT))
export function openKitsPage() { window.dispatchEvent(new CustomEvent(OPEN_PAGE_EVENT, { detail: 'kits' })) }

/** True for a value the kit does not know yet. */
export const isTodo = (v: unknown): boolean => v == null || v === '' || (typeof v === 'string' && /^TODO\b/i.test(v.trim()))
/** A kit default that is really set, else undefined. */
export const known = (v: unknown): string | undefined => (isTodo(v) ? undefined : String(v))
/** The colours typed on the card. One that is there already keeps what was noted about it; `bad` is the first word that is not a colour code. */
export function readColors(text: string, had: Kit['brand']['colors'] = []): { colors: Kit['brand']['colors']; bad: string } {
  const typed = text.split(/[,\s]+/).filter(Boolean)
  const hexes = typed.map(t => (t.startsWith('#') ? t : '#' + t).toUpperCase())
  const bad = hexes.findIndex(h => !/^#([0-9A-F]{3,4}|[0-9A-F]{6}|[0-9A-F]{8})$/.test(h))
  return { bad: bad < 0 ? '' : typed[bad], colors: hexes.map(hex => had.find(c => c.hex.toUpperCase() === hex) || { hex }) }
}
/** Their colours as the Thumbnail maker draws them behind the words: the same sum as thumb-maker.cjs theirLook (tests/personTools.test.ts holds them together). */
export function theirLook(colors: Kit['brand']['colors']): { ink: string; grad: [string, string] } | null {
  const hex6 = (c: { hex: string }) => { let h = String(c.hex || '').replace('#', ''); if (/^[0-9a-f]{3,4}$/i.test(h)) h = [...h.slice(0, 3)].map(x => x + x).join(''); return /^([0-9a-f]{6}|[0-9a-f]{8})$/i.test(h) ? '#' + h.slice(0, 6).toUpperCase() : '' }
  const rgb = (h: string) => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16))
  const light = (h: string) => rgb(h).map(v => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)).reduce((n, v, i) => n + v * [0.2126, 0.7152, 0.0722][i], 0)
  const mix = (h: string, to: number, t: number) => '#' + rgb(h).map(v => Math.round(v + (to - v) * t).toString(16).padStart(2, '0')).join('').toUpperCase()
  const all = colors.filter(hex6); if (!all.length) return null
  const bg = hex6(all.find(c => /background/i.test(c.use || '')) || all[0])
  return 1.05 / (light(bg) + 0.05) >= (light(bg) + 0.05) / (light('#0A0F0A') + 0.05) ? { ink: '#FFFFFF', grad: [bg, mix(bg, 0, 0.3)] } : { ink: '#0A0F0A', grad: [mix(bg, 255, 0.2), bg] }
}

const MOVES = 'How it moves: '
/** The line about a person's movement as it stands in a video prompt, or '' when nothing is saved. */
export const motionLine = (note: unknown): string => { const s = (known(note) || '').replace(/\s+/g, ' ').trim(); return s && MOVES + s }
/**
 * The video prompt with this person's movement as its last line, and an empty line after it for what is typed next.
 * `before` is the line that was added for the person before them: only exactly that text goes. Words typed after it,
 * and a line somebody changed, stay.
 */
export const withMotion = (text: string, line: string, before = ''): string => {
  const at = before ? ('\n' + text).indexOf('\n' + before) : -1, end = at + before.length
  const mine = at >= 0 && !/^[\p{L}\p{N}]/u.test(text.slice(end))
  if (!mine && !line) return text
  const rest = mine ? [text.slice(0, at).trimEnd(), text.slice(end).trimStart()].filter(Boolean).join('\n') : text
  return line ? [rest.trimEnd(), line].filter(Boolean).join('\n') + '\n' : rest
}

const SHEET_JOB = 'kit:character-sheet'
/** The job that is making this person's pictures from every side right now (workhorse-ipc.cjs starts it). */
export const sheetJobOf = (jobs: EngineJob[], kitId: string) => jobs.find(j => j.kind === SHEET_JOB && isActive(j) && (j as EngineJob & { input?: { kitId?: string } }).input?.kitId === kitId)
/** Why the pictures from every side did not come, in plain words. '' = still being made. */
export function sheetStopped(job: EngineJob | undefined): string {
  if (!job) return 'LimeSauce cannot find that job any more. Press the button to try again.'
  if (isActive(job)) return ''
  if (job.status === 'done') return 'It finished, but no new pictures came. Press the button to try again.'
  if (job.status === 'cancelled') return 'You stopped it. Press the button to start again.'
  if (job.status === 'interrupted') return 'LimeSauce closed before the pictures were done. Press the button to start again.'
  if (job.status === 'paused') return 'It is paused. Press the button to start again.'
  const raw = plainError(plainDetail(job.error || focusStep(job)?.detail)).trim()
  const why = /stayed busy/i.test(raw) ? 'The graphics card was busy for too long.' : !raw || raw.length > 160 || /[{}\\]|refused|produced no|layout|python|^\w*Error\b/i.test(raw) ? 'The drawing program could not finish them.' : raw.replace(/[^.!?]$/, '$&.')
  return `The pictures were not made. ${why}${/try/i.test(why) ? '' : ' Press the button to try again.'}`
}
/** The file name of a kit file path, for labels. */
export const baseName = (p: string) => String(p || '').split(/[\\/]/).pop() || ''
export const fileUrl = (p: string) => 'file:///' + encodeURI(String(p || '').replace(/\\/g, '/')).replace(/#/g, '%23').replace(/\?/g, '%3F')
/** One line saying what a kit will set on a page (only values the kit really has). */
export function kitApplies(k: Pick<KitSummary, 'defaults' | 'faces'>, page: 'clips' | 'studio' | 'post'): string {
  const d = k.defaults || {}
  const parts = page === 'clips' ? [known(d.clipsStyle) && `the ${d.clipsStyle} look`, known(d.postAccount) && `extras for ${d.postAccount}`]
    : page === 'studio' ? [k.faces > 0 && 'their face', known(d.studioLora) && `style ${d.studioLora}`, !known(d.studioLora) && known(d.studioModel) && `model ${d.studioModel}`]
        : [known(d.postAccount) && `account ${d.postAccount}`]
  const s = parts.filter(Boolean).join(', ')
  return s ? `Adds ${s}.` : 'Nothing saved for this page yet.'
}
