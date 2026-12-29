// Get ComfyUI: the free program that makes pictures and video (comfy-install.cjs). useComfyGet() is the status call;
// components/GetComfy.tsx is the one place that shows it.
import { useEffect, useState } from 'react'
import { leftWords, sizeWords } from './helpers.ts'

export interface ComfyFix { text: string; label: string; url: string }
export interface ComfyJob {
  state: 'running' | 'done' | 'failed' | 'stopped'; step: '' | 'download' | 'check' | 'unpack' | 'try'
  got: number; total: number; percent: number; speed: number | null; left: number | null; error: string; fix: ComfyFix | null
}
export interface ComfyPlan {
  ok: boolean; words: string; slow: boolean; fix: ComfyFix | null; bytes: number; half: number; unpacked: number
  place: string | null; picked?: boolean; manual?: boolean; error?: string
}
export interface ComfyGetStatus {
  ok: boolean; /** On this PC. restart: LimeSauce uses it after a restart. mine: LimeSauce put it there, so Remove works. */
  here: boolean; restart: boolean; mine: boolean; place: string; job: ComfyJob | null; plan: ComfyPlan | null
  version: string; licence: string; licenceUrl: string; source: string; sourceUrl: string
}
type Reply = { ok: boolean; error?: string; cancelled?: boolean; holds?: string }
export type ComfyOp = 'start' | 'cancel' | 'clear' | 'canRemove' | 'remove' | 'look' | 'pick' | 'show'

/** One bar for the whole thing: the download is most of it, then checking, unpacking and trying it out. */
export function comfyPercent(j: ComfyJob): number {
  if (j.state === 'done') return 100
  if (j.step === 'check') return 81
  if (j.step === 'unpack') return 82 + Math.floor(j.percent * 0.14)
  if (j.step === 'try') return 97
  return j.total > 0 ? Math.min(80, Math.floor((j.got / j.total) * 80)) : 0
}
/** "1.2 of 2 GB" */
export function ofWords(got: number, total: number): string {
  const n = (b: number) => (b / 1e9).toFixed(1).replace(/\.0$/, '')
  return total >= 1e9 ? `${n(got)} of ${n(total)} GB` : `${Math.round(got / 1e6)} of ${sizeWords(total)}`
}
export function comfyLine(j: ComfyJob): string {
  if (j.state === 'done') return 'Ready'
  if (j.step === 'check') return 'Checking it'
  if (j.step === 'unpack') return 'Unpacking'
  if (j.step === 'try') return 'Trying it out'
  return [`Getting it (${ofWords(j.got, j.total)})`, leftWords(j.left)].filter(Boolean).join(', ')
}
/** The words on the button: they name the size that still has to come. again: the last go failed, and its message says "press Try again". */
export const comfyButton = (p: ComfyPlan, again = false) => again ? (p.half >= p.bytes ? 'Try again' : `Try again (${sizeWords(p.bytes - p.half).replace('.0 ', ' ')}${p.half > 0 ? ' left' : ''})`) : (p.half >= p.bytes ? 'Finish setting it up' : p.half > 0 ? `Carry on (${sizeWords(p.bytes - p.half)} left)` : `Get ComfyUI (${sizeWords(p.bytes).replace('.0 ', ' ')})`)

const bridge = () => ((window as unknown as { cc?: unknown }).cc || {}) as { comfyGet?: (op: string) => Promise<unknown>; onComfyGetChanged?: (h: (s: ComfyGetStatus) => void) => () => void }
export const comfyCall = async (op: ComfyOp): Promise<Reply> => {
  try { return ((await bridge().comfyGet?.(op)) as Reply | undefined) || { ok: false, error: 'This needs the LimeSauce app.' } } catch { return { ok: false, error: 'That did not work. Try again.' } }
}

/** How it is right now. */
export const comfyNow = async () => { try { return (await bridge().comfyGet?.('status')) as ComfyGetStatus | undefined } catch { return undefined } }

/** Live status, or null until it is known. */
export function useComfyGet(): ComfyGetStatus | null {
  const [s, setS] = useState<ComfyGetStatus | null>(null)
  useEffect(() => {
    let live = true
    const take = (r: unknown) => { if (live && (r as ComfyGetStatus | undefined)?.ok) setS(r as ComfyGetStatus) }
    const look = () => { bridge().comfyGet?.('status').then(take).catch(() => {}) }
    look()
    const off = bridge().onComfyGetChanged?.(take)
    // Back from a download page or a folder: what was put there counts at once.
    window.addEventListener('focus', look)
    return () => { live = false; off?.(); window.removeEventListener('focus', look) }
  }, [])
  return s
}
