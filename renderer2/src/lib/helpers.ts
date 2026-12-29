// Get helpers: the outside programs some pages need (helpers.cjs). Any page opens the window with
//   window.dispatchEvent(new CustomEvent('ls:get-helpers', { detail: { need: ['speech'], back: '#/clips' } }))
// or openGetHelpers(). useHelpers() is the status call: what is on this PC, and how far a fetch is.
import { useEffect, useRef, useState } from 'react'

export const HELPERS_OPEN = 'ls:get-helpers'
export type HelperId = 'speech' | 'ffmpeg' | 'ytdlp'
export const HELPER_IDS: HelperId[] = ['ffmpeg', 'ytdlp', 'speech']
export const VIDEO_HELPER: HelperId = 'ffmpeg'
export interface HelperModel { id: string; name: string; hint: string; bytes: number; here: boolean; half?: number }
export interface HelperItem {
  id: HelperId; name: string; program: string; version: string; what: string; use: string[]
  licence: string; licenceUrl: string; source: string; sourceUrl: string
  /** Ready to use. from: 'pc' = it was on this PC, 'app' = fetched here (Remove works). */
  ready: boolean; from: 'pc' | 'app' | null; fetched: boolean; bytes: number; half: number; restart?: boolean
  fix?: { text: string; label: string; url: string }
  model?: string | null; engineHere?: boolean; engineHalf?: number; models?: HelperModel[]
}
export interface HelperJob {
  state: 'running' | 'done' | 'failed' | 'stopped'; need: HelperId[]; model: string; item: HelperId; name: string
  step: '' | 'download' | 'check' | 'unpack' | 'start'; got: number; total: number; speed: number | null; left: number | null; error: string
}
export interface HelpersStatus { ok: boolean; job: HelperJob | null; items: HelperItem[]; error?: string }

/** Only known ids, each once; nothing usable means all of them. */
export function cleanNeed(need: unknown): HelperId[] {
  const list = (Array.isArray(need) ? need : [need]).map(String)
  const out = HELPER_IDS.filter(id => list.includes(id))
  return out.length ? out : [...HELPER_IDS]
}
/** A page inside the app to go back to, or ''. */
export function cleanBack(back: unknown): string {
  const s = String(back || '').trim()
  // '#/clips', '/clips' and plain 'clips' are all the same page.
  return s && /^#?\/?(?:\w[\w\-/?=&%.]*)?$/.test(s) ? '#/' + s.replace(/^#?\/?/, '') : ''
}
export function openGetHelpers(o: { need?: HelperId[]; back?: string } = {}) {
  window.dispatchEvent(new CustomEvent(HELPERS_OPEN, { detail: { need: o.need || HELPER_IDS, back: o.back ?? window.location.hash } }))
}

export function sizeWords(bytes: number): string {
  const mb = bytes / 1e6
  return mb >= 1000 ? `${(mb / 1000).toFixed(1)} GB` : `${Math.max(1, Math.round(mb))} MB`
}
/** What still has to come down for one helper with this listening size. A half download counts as here. */
export function bytesFor(it: HelperItem, model: string): number {
  if (!it.models) return it.fetched ? 0 : Math.max(0, it.bytes - it.half)
  const m = it.models.find(x => x.id === model) || it.models[0]
  return (it.engineHere ? 0 : it.bytes - (it.engineHalf || 0)) + (m.here ? 0 : m.bytes - (m.half || 0))
}
export function leftWords(s: number | null): string {
  if (s == null || !Number.isFinite(s) || s <= 0) return ''
  if (s < 60) return 'less than a minute left'
  const m = Math.round(s / 60)
  return m < 60 ? `about ${m} ${m === 1 ? 'minute' : 'minutes'} left` : `about ${Math.round(m / 60)} ${m < 90 ? 'hour' : 'hours'} left`
}
/** Does pressing the button carry on with the run that stopped or failed? Only when what is ticked now was part of it. */
export const carriesOn = (j: HelperJob | null, ids: HelperId[]) => !!j && (j.state === 'failed' || j.state === 'stopped') && ids.some(id => j.need.includes(id))
/** Something of it lies in the app's folder: the whole helper, a half download, or a listener without its model. */
export const canRemove = (it: HelperItem) => it.fetched || it.half > 0 || !!it.engineHere
export const percent = (j: HelperJob) => (j.total > 0 ? Math.min(100, Math.floor((j.got / j.total) * 100)) : 0)
export function jobLine(j: HelperJob): string {
  if (j.step === 'check') return `Checking the ${j.name.toLowerCase()}`
  if (j.step === 'unpack') return `Unpacking the ${j.name.toLowerCase()}`
  if (j.step === 'start') return `Trying the ${j.name.toLowerCase()} once`
  return [`${j.name}: ${sizeWords(j.got)} of ${sizeWords(j.total)}`, leftWords(j.left)].filter(Boolean).join(', ')
}

const bridge = () => ((window as unknown as { cc?: unknown }).cc || {}) as { helpers?: (op: string, a?: unknown) => Promise<HelpersStatus & { already?: boolean }>; onHelpersChanged?: (h: (s: HelpersStatus) => void) => () => void }
export const helpersCall = (op: 'status' | 'start' | 'cancel' | 'clear' | 'remove', a?: unknown) => bridge()?.helpers?.(op, a) ?? Promise.resolve({ ok: false, job: null, items: [], error: 'This needs the LimeSauce app.' } as HelpersStatus)

/** Live status, or null until it is known. */
export function useHelpers(): HelpersStatus | null {
  const [s, setS] = useState<HelpersStatus | null>(null)
  useEffect(() => {
    let live = true
    const look = () => { helpersCall('status').then(r => { if (live && r?.ok) setS(r) }).catch(() => {}) }
    look()
    const off = bridge()?.onHelpersChanged?.(r => { if (live && r?.ok) setS(r) })
    // Back from a download page: what was installed there counts at once.
    window.addEventListener('focus', look)
    return () => { live = false; off?.(); window.removeEventListener('focus', look) }
  }, [])
  return s
}
/** Runs fn when one of these helpers comes or goes, so a page that said "missing" looks again. */
export function useWhenHelpersChange(ids: HelperId[], fn: () => void) {
  const s = useHelpers()
  const now = s ? ids.map(id => (s.items.find(i => i.id === id)?.ready ? '1' : '0')).join('') : ''
  const last = useRef(''), run = useRef(fn)
  run.current = fn
  useEffect(() => { if (now && last.current && now !== last.current) run.current(); if (now) last.current = now }, [now])
}
/** The helper a failed job asks for, read from the one line each of them has (helpers.cjs SAY), or null. */
export function needFromError(text: string | null | undefined): HelperId[] | null {
  const t = String(text || '')
  if (!/Press Get helpers/.test(t)) return null
  return /word listener/.test(t) ? ['speech'] : /link helper/.test(t) ? ['ytdlp'] : ['ffmpeg']
}
