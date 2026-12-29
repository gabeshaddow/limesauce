// The one choice of chat model (the button beside search), and the one way to open the chat from anywhere.
import { useEffect, useState } from 'react'
import type { CreateSetup } from '../figgsfield/core/chatSetup'

export interface ChatModelRow { id: string; label: string; detail: string; state: 'ready' | 'loaded' | 'off'; best?: string; tools?: boolean }
export interface ChatModelGroup { id: 'local' | 'chatgpt' | 'claude' | 'gemini'; label: string; note: string; ready: boolean; /** Ollama is on this PC, on or off. */ installed?: boolean; paid?: boolean; best?: { name: string; label: string } | null; models: ChatModelRow[] }
export interface ChatModelNow { id: string; kind: ChatModelGroup['id']; model: string; label: string; online: boolean; /** false: nothing can answer yet, so no name is shown and Set up chat is offered. */ ready?: boolean; missing?: 'none' | 'off' | 'signin' }

export interface ChatFile { id: string | null; title: string; type: string; url: string; size?: number }
/** What a card shows on its page: work on the Figgsfield page, or a song put into Lyrics videos. */
export interface ChatOpen { kind: 'image' | 'video' | 'song'; setup?: CreateSetup; file?: string }
/** Tools that only take the owner to a page. */
const GOES = ['open_page', 'lyric_video', 'get_styles']
export interface ChatTool {
  id: string; name: string; label: string; status: 'running' | 'waiting' | 'ask' | 'done' | 'error' | 'stopped' | 'refused'
  step: string; summary: string; error: string; files: ChatFile[]; lines: string[]; page: string | null
  /** Set on a card that shows its work on the Figgsfield page: what it makes, and what to fill in there. */
  open?: ChatOpen | null
  ask: { title: string; lines: string[]; note?: string } | null
}
export interface ChatItem { id: string; role: 'user' | 'assistant'; text: string; files?: ChatFile[]; model?: string; online?: boolean; tools?: ChatTool[]; error?: string; stopped?: boolean; at: number }
export interface ChatState { items: ChatItem[]; busy: boolean; status: string; warn: string; locked?: boolean }

export const bridge = () => (typeof window === 'undefined' ? null : (window as any).cc) as any

export const OPEN_CHAT_EVENT = 'cc:open-chat'
/** Open the chat panel. With text, the text is sent right away. */
export function openChat(text = '') { window.dispatchEvent(new CustomEvent(OPEN_CHAT_EVENT, { detail: text })) }

export const SETUP_CHAT_EVENT = 'ls:setup-chat'
/** Opens the chat model menu in the top bar on the page that gets one. */
export function setupChat() { window.dispatchEvent(new CustomEvent(SETUP_CHAT_EVENT)) }

export function useChatModel(): ChatModelNow | null {
  const [now, setNow] = useState<ChatModelNow | null>(null)
  useEffect(() => {
    const api = bridge(); let on = true
    const look = () => api?.chatModel?.('get').then((r: any) => { if (on && r?.current) { last = r.current; setNow(r.current) } }).catch(() => {})
    let last: ChatModelNow | null = null
    look()
    // While nothing can answer, coming back to the window looks again: the person may just have started Ollama.
    const again = () => { if (last?.ready === false) look() }
    window.addEventListener('focus', again)
    // Ollama can also be slow to start, or busy, while this window stays in front.
    const timer = setInterval(() => { if (!document.hidden) again() }, 8000)
    const off = api?.onChatModel?.((s: any) => { const c = s?.current || s; if (c?.id) { last = c; setNow(c) } })
    return () => { on = false; clearInterval(timer); off?.(); window.removeEventListener('focus', again) }
  }, [])
  return now
}

/**
 * The cards whose page opens now, each one once. Pictures and videos open Figgsfield once per answer, when the first
 * one is accepted: the next in line can start many minutes later, when the owner is busy somewhere else. `seen` is null until the first look at a chat: what is in it then was
 * started before this window, so it is only remembered. A locked chat shows no cards, so it does not count as a look.
 */
export function cardsToOpen(s: { items: ChatItem[]; locked?: boolean }, seen: Set<string> | null): { open: ChatTool[]; seen: Set<string> | null } {
  if (s.locked) return { open: [], seen }
  const makes = (t: ChatTool) => !!t.open && !t.open.setup && t.open.kind !== 'song'
  if (!seen) return { open: [], seen: new Set(s.items.flatMap((i) => [...(i.tools || []).map((t) => t.id), ...((i.tools || []).some(makes) ? ['answer:' + i.id] : [])])) }
  const next = new Set(seen), open: ChatTool[] = []
  for (const i of s.items) for (const t of i.tools || []) {
    const goes = t.page && (GOES.includes(t.name) ? t.status === 'done' : !!t.open && ['waiting', 'running', 'done'].includes(t.status))
    if (!goes || next.has(t.id)) continue
    next.add(t.id)
    if (makes(t)) { if (next.has('answer:' + i.id)) continue; next.add('answer:' + i.id) }
    open.push(t)
  }
  return { open, seen: next.size > seen.size ? next : seen }
}

/** What a tool card says next to its name. */
export function toolLine(t: ChatTool): string {
  if (t.status === 'error') return t.error
  if (t.status === 'stopped') return t.error || 'Stopped'
  if (t.status === 'refused') return t.summary || 'You said no'
  if (t.status === 'done') return t.summary || 'Done'
  if (t.status === 'ask') return 'Needs your OK'
  return t.step || 'Working'
}
/** What the button in the top bar shows while the panel is closed. */
export type ChatNow = '' | 'working' | 'ask'
export const CHAT_NOW: Record<ChatNow, string> = { '': '', working: ', working', ask: ', needs your answer' }
export function chatNow(s: ChatState): ChatNow {
  const t = s.items.flatMap((i) => i.tools || [])
  if (t.some((x) => x.status === 'ask')) return 'ask'
  return s.busy || t.some((x) => x.status === 'running' || x.status === 'waiting') ? 'working' : ''
}
