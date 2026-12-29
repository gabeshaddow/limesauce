// The one setup window (components/WelcomeOverlay.tsx): opened on the first start, from Home, Settings and the profile menu.
import { useCallback, useEffect, useState } from 'react'

export const SETUP_OPEN = 'ls:open-setup'
export const PARTS = ['you', 'helpers', 'pictures', 'chat', 'accounts', 'extras', 'done'] as const
export type PartId = typeof PARTS[number]
export const PART_NAMES: Record<PartId, string> = { you: 'You', helpers: 'Helpers', pictures: 'Pictures and video', chat: 'Chat', accounts: 'Accounts', extras: 'Extras', done: 'Finish' }
/** Opens the window, on one part when it is named. */
export function openSetup(part?: PartId) { window.dispatchEvent(new CustomEvent(SETUP_OPEN, { detail: part || '' })) }

const PART_KEY = 'ls-setup-part'
export const cleanPart = (v: unknown): PartId | '' => ((PARTS as readonly string[]).includes(String(v)) ? (v as PartId) : '')
/** Closed half way: the next opening starts on the same part. */
export const readPart = (): PartId => { try { return cleanPart(localStorage.getItem(PART_KEY)) || 'you' } catch { return 'you' } }
export const savePart = (p: PartId) => { try { localStorage.setItem(PART_KEY, p === 'done' ? 'you' : p) } catch { /* private mode */ } }

export type State = { kind: 'ready' | 'working' | 'some' | 'empty'; words: string }
export interface Facts {
  name: string; helpersReady: number; helpersAll: number; helpersPercent: number | null
  comfy: boolean; comfyPercent: number | null; model: boolean; modelPercent: number | null
  chat: boolean; chatPercent: number | null; accounts: number; extras: number
}
/** What the list on the left says about each part. */
export function partState(id: PartId, f: Facts): State {
  const ready = (words = 'Ready'): State => ({ kind: 'ready', words }), some = (words: string): State => ({ kind: 'some', words }), empty: State = { kind: 'empty', words: 'Not set up' }
  const working = (n: number): State => ({ kind: 'working', words: `Getting it, ${n}%` })
  switch (id) {
    case 'you': return f.name.trim() ? ready(f.name.trim()) : { kind: 'empty', words: 'Your name' }
    case 'helpers': return f.helpersPercent != null ? working(f.helpersPercent) : f.helpersAll > 0 && f.helpersReady === f.helpersAll ? ready() : f.helpersReady ? some(`${f.helpersReady} of ${f.helpersAll} ready`) : empty
    case 'pictures': return f.comfyPercent != null ? working(f.comfyPercent) : f.modelPercent != null ? working(f.modelPercent) : f.comfy && f.model ? ready() : f.comfy ? some('Needs a model') : f.model ? some('Needs ComfyUI') : empty
    case 'chat': return f.chatPercent != null ? working(f.chatPercent) : f.chat ? ready() : empty
    case 'accounts': return f.accounts ? ready(f.accounts === 1 ? '1 added' : `${f.accounts} added`) : { kind: 'empty', words: 'None added' }
    case 'extras': return f.extras ? ready(f.extras === 1 ? '1 connected' : `${f.extras} connected`) : { kind: 'empty', words: 'Optional' }
    default: return { kind: 'empty', words: '' }
  }
}

type Job = { state: string; progress: number }
/** Is a picture model coming down right now, and how far? Asks again only while one is. */
export function useModelDownload(): number | null {
  const [at, setAt] = useState<number | null>(null)
  const look = useCallback(async () => {
    const r = await (window as any).cc?.civitai?.('list').catch(() => null)
    const j = ((r?.jobs || []) as Job[]).find(x => ['queued', 'downloading', 'previews'].includes(x.state))
    setAt(j ? Math.min(99, Math.round((j.progress || 0) * 100)) : null)
  }, [])
  useEffect(() => { void look(); const off = (window as any).cc?.onCivitaiChanged?.(() => void look()); return () => off?.() }, [look])
  const busy = at != null
  useEffect(() => { if (!busy) return; const t = setInterval(() => void look(), 1500); return () => clearInterval(t) }, [busy, look])
  return at
}

/** Sent when the Postiz key was saved or removed, so an open Schedule post page looks again. */
export const POSTIZ_KEY_CHANGED = 'ls:postiz-key'
/** notesRestart: a notes folder was picked and opens after a restart. postingUp: Postiz answers right now. channel: the profile has an artist, account or channel. */
export interface ExtrasNow { broll: boolean; notes: boolean; notesRestart: boolean; posting: boolean; postingPasted: boolean; postingUp: boolean; channel: boolean; phone: boolean; hermes: boolean }
export function useExtras() {
  const [now, setNow] = useState<ExtrasNow>({ broll: false, notes: false, notesRestart: false, posting: false, postingPasted: false, postingUp: false, channel: false, phone: false, hermes: false })
  const look = useCallback(async () => {
    const w = (window as any).cc
    const [b, v, p, n, o] = await Promise.all([w?.broll?.('keyStatus'), w?.vaultSetup?.('status'), w?.post?.('state'), w?.notify?.('status'), w?.owner?.('get')].map(x => Promise.resolve(x).catch(() => null)))
    const me = o?.owner
    setNow({ broll: !!(b?.pexels || b?.pixabay), notes: !!v?.found, notesRestart: !!v?.restart, posting: !!p?.postiz?.hasKey, postingPasted: !!p?.postiz?.pasted, postingUp: !!p?.postiz?.up,
      channel: !!(me?.artist || me?.mainAccount || me?.youtube?.id || me?.youtube?.handle), hermes: !!n?.hermes, phone: !!(n?.hermes && n?.configured && n?.settings?.enabled) })
  }, [])
  useEffect(() => { void look() }, [look])
  return { now, look }
}
