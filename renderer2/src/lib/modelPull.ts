// Downloading a chat model from the model menu: the words and numbers it shows.
import { useEffect, useState } from 'react'
import { bridge } from './chatModel.ts'

export interface PullJob { name: string; label: string; status: 'starting' | 'downloading' | 'checking' | 'done' | 'stopped' | 'error'; done: number; total: number; error: string; over?: boolean; update?: boolean }
export type Fit = '' | 'fits' | 'slow' | 'big'
export interface ModelPick { name: string; label: string; note: string; bytes: number; fit: Fit; have: boolean; best?: string }
export interface ModelFound { name: string; label: string; bytes: number; fit: Fit; have: boolean }

export const FIT: Record<Fit, string> = { '': '', fits: 'Fits your graphics card', slow: 'Bigger than your graphics card, so slower', big: 'Too big to run on this PC' }
export const gb = (b: number) => { const n = b / 1e9; return (n >= 10 ? Math.round(n) : Math.round(n * 10) / 10).toLocaleString('en-US') + ' GB' }
export const pulling = (j: PullJob | null) => !!j && (j.status === 'starting' || j.status === 'downloading' || j.status === 'checking')
/** 100 is kept for a finished download. */
export const pullPercent = (j: PullJob) => (j.status === 'done' ? 100 : j.total ? Math.min(99, Math.floor((j.done / j.total) * 100)) : 0)
export function pullLine(j: PullJob): string {
  if (j.status === 'error') return j.error
  if (j.status === 'done') return 'Ready. It is in your list now.'
  if (j.status === 'stopped') return j.done ? `Stopped at ${gb(j.done)}. Continue picks up from there.` : 'Stopped.'
  if (j.status === 'checking') return 'Checking the files'
  if (j.status === 'starting' || !j.done) return 'Starting'
  return `${gb(j.done)} of ${gb(j.total)}, ${pullPercent(j)}%. You can close this menu.`
}

export function useModelPull(): PullJob | null {
  const [job, setJob] = useState<PullJob | null>(null)
  useEffect(() => {
    const api = bridge(); let on = true, live = false
    const off = api?.onModelPull?.((j: PullJob | null) => { live = true; setJob(j) })
    api?.chatModel?.('pull-now').then((r: any) => { if (on && !live && r?.job) setJob(r.job) }).catch(() => {})
    return () => { on = false; off?.() }
  }, [])
  return job
}
