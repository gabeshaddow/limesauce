// The easy "Make a video" page's own small rules (words, the saved form, which video is in front).
// No window, no React, so they are unit tested (tests/easyVideo.test.ts).
import type { EasyVideoJob, EasyVideoQuality, EasyVideoRequest, EasyVideoSeconds, EasyVideoShape, EasyVideoStatus } from './api/easyVideo.ts'
import type { FreeVideoStatus } from './api/studio.ts'

export type EasyForm = { words: string; seconds: EasyVideoSeconds; shape: EasyVideoShape; picture: string; quality: EasyVideoQuality }

export const FORM_KEY = 'ls.easyVideo.form'
export const MAX_WORDS = 1500
export const SECONDS: EasyVideoSeconds[] = [5, 10, 15]
export const SHAPES: { id: EasyVideoShape; label: string; use: string; w: number; h: number }[] = [
  { id: 'wide', label: 'Wide', use: 'like a TV', w: 48, h: 27 },
  { id: 'tall', label: 'Tall', use: 'like a phone', w: 22, h: 39 },
  { id: 'square', label: 'Square', use: 'same on all sides', w: 33, h: 33 },
]
export const IDEAS = [
  'A puppy runs through a field of yellow flowers on a sunny day',
  'A paper boat sails down a rainy street at night',
  'A rocket flies past the moon and lands on a red planet',
  'A dragon made of clouds flies slowly over a city',
]

export const emptyForm = (): EasyForm => ({ words: '', seconds: 5, shape: 'wide', picture: '', quality: 'fast' })
const secondsOf = (v: unknown): EasyVideoSeconds => (SECONDS as unknown[]).includes(v) ? v as EasyVideoSeconds : 5
const shapeOf = (v: unknown): EasyVideoShape => SHAPES.some(s => s.id === v) ? v as EasyVideoShape : 'wide'

/** The saved form. Anything broken or unknown falls back to the normal choice. */
export function readForm(raw: string | null | undefined): EasyForm {
  try {
    const f = JSON.parse(String(raw || ''))
    if (!f || typeof f !== 'object') return emptyForm()
    return {
      words: typeof f.words === 'string' ? f.words.slice(0, MAX_WORDS) : '',
      seconds: secondsOf(f.seconds), shape: shapeOf(f.shape),
      picture: typeof f.picture === 'string' ? f.picture : '',
      quality: f.quality === 'best' ? 'best' : 'fast',
    }
  } catch { return emptyForm() }
}

export function requestOf(f: EasyForm): EasyVideoRequest {
  return { prompt: f.words.trim(), seconds: f.seconds, shape: f.shape, quality: f.quality, ...(f.picture ? { picture: f.picture } : {}) }
}

/** "Make another like this": the form with everything this video was made from. */
export function formFrom(j: EasyVideoJob): EasyForm {
  return { words: (j.prompt || '').slice(0, MAX_WORDS), seconds: secondsOf(j.seconds), shape: shapeOf(j.shape), picture: j.picture || '', quality: j.quality === 'best' ? 'best' : 'fast' }
}

export const isActive = (j: EasyVideoJob | null | undefined) => j?.status === 'queued' || j?.status === 'running'
const at = (j: EasyVideoJob) => { const n = typeof j.createdAt === 'number' ? j.createdAt : Date.parse(j.createdAt); return Number.isFinite(n) ? n : 0 }
export const newestFirst = (jobs: EasyVideoJob[] | null | undefined) => [...(jobs || [])].sort((a, b) => at(b) - at(a))

/** When the page opens: the video being made now, else the one that waits next, else none (the form shows). */
export function jobInFront(jobs: EasyVideoJob[]): string | null {
  const old = newestFirst(jobs).reverse()
  return (old.find(j => j.status === 'running') || old.find(j => j.status === 'queued'))?.id || null
}

export function stageWords(j: EasyVideoJob): string {
  return (j.stage || '').trim() || (j.status === 'queued' ? 'Waiting for its turn' : 'Making your video')
}

/** A whole percent from 0 to 100, or null when nobody knows. */
export function percentOf(j: EasyVideoJob): number | null {
  return typeof j.percent === 'number' && Number.isFinite(j.percent) ? Math.max(0, Math.min(100, Math.floor(j.percent))) : null
}

/** Real time left in words. Nothing at all when the time is not known. */
export function leftWords(eta: number | null | undefined): string {
  if (typeof eta !== 'number' || !Number.isFinite(eta) || eta <= 0) return ''
  if (eta < 60) return 'Less than a minute left'
  const m = Math.round(eta / 60)
  if (m < 60) return `About ${m} ${m === 1 ? 'minute' : 'minutes'} left`
  const h = Math.floor(m / 60), r = m % 60
  return `About ${h} ${h === 1 ? 'hour' : 'hours'}${r ? ` ${r} min` : ''} left`
}

/** The video shape closest to a picture's own (width over height). */
export function shapeFor(ratio: number): EasyVideoShape {
  const far = (s: EasyVideoShape) => Math.abs(Math.log(ratio / videoRatio(s)))
  return SHAPES.map(s => s.id).sort((a, b) => far(a) - far(b))[0]
}
/** Width over height of the video each shape makes (easy-video-core.cjs SHAPES). */
const videoRatio = (s: EasyVideoShape) => s === 'wide' ? 1344 / 768 : s === 'tall' ? 768 / 1344 : 1
/** True when a picture loses a part you would notice in this shape. */
export const cutsPicture = (ratio: number, shape: EasyVideoShape) => Math.abs(Math.log(ratio / videoRatio(shape))) > 0.08

/** The one line above the form about a video that is not on the screen: one that just ended, else the one being made. */
export function newsOf(jobs: EasyVideoJob[], ended: string | null): { id: string; text: string; button: string; good?: boolean } | null {
  const e = ended && jobs.find(j => j.id === ended)
  if (e && e.status === 'done') return { id: e.id, text: 'Your video is ready.', button: 'Watch it', good: true }
  if (e && e.status === 'failed') return { id: e.id, text: 'Your video did not work.', button: 'See why' }
  const j = jobs.find(x => x.id === jobInFront(jobs))
  if (!j) return null
  const pct = percentOf(j)
  return { id: j.id, text: j.status === 'queued' ? 'Your video is waiting for its turn.' : `Your video is being made${pct != null ? `, ${pct}%` : ''}.`, button: 'Show it' }
}

export const shapeWord = (s: string) => SHAPES.find(x => x.id === s)?.label || 'Wide'
export const factsLine = (j: EasyVideoJob) => [`${j.seconds} seconds`, shapeWord(j.shape), j.quality === 'best' ? 'Nicer picture' : ''].filter(Boolean).join(' · ')

/** Width over height: the real file's when known, else the shape that was picked. */
export function ratioOf(j: Pick<EasyVideoJob, 'width' | 'height' | 'shape'>): number {
  if (j.width && j.height) return j.width / j.height
  return j.shape === 'tall' ? 9 / 16 : j.shape === 'square' ? 1 : 16 / 9
}

/** Only pages on this PC may show inside the full FreeVideo view. */
export function isLocalUrl(value: string | null | undefined): boolean {
  try {
    const url = new URL(String(value || ''))
    return ['http:', 'https:'].includes(url.protocol) && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  } catch { return false }
}

/**
 * The address of the full FreeVideo, or '' when it must not be shown yet. FreeVideo itself has to answer:
 * its setup report always carries `task` (or says ready). When only another program answers, there is
 * neither, and showing the page would show that program's raw screen instead.
 */
export function workspaceOf(ev: EasyVideoStatus | null | undefined, fv: FreeVideoStatus | null | undefined): string {
  const url = ev?.workspaceUrl || fv?.workspaceUrl || ''
  const answers = fv ? !!fv.comfy && !!fv.engine && (!!fv.engine.ready || !!fv.engine.task) : ev?.engine === 'ready'
  return answers && isLocalUrl(url) ? url : ''
}

/** What FreeVideo is doing before it is ready, for the line above its screen. */
export function setupWords(fv: FreeVideoStatus | null | undefined): string {
  const e = fv?.engine
  if (!e || e.ready) return ''
  if (e.task?.status !== 'running') return 'FreeVideo needs to finish setting up. Press Settings on its screen.'
  const pct = typeof e.task.fraction === 'number' ? ` · ${Math.round(e.task.fraction * 100)}%` : ''
  const left = leftWords(e.task.remainingSeconds)
  return `Setting up${pct}${left ? ` · ${left}` : ''}`
}
