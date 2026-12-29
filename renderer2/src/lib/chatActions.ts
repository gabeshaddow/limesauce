import { PAGES, chatKinds, chatButton } from './capabilities.ts'
import { placeLabel } from './routeContract.ts'
// Proposed actions in the Home chat. The model may end an answer with lines like
//   ACTION: studio | Make this image | a stone cottage at dusk ...
// and a few plain rules add obvious ones (a video link -> Clips). Actions are
// only buttons: nothing runs until the owner clicks one.

export type ActionKind = 'studio' | 'music' | 'clips' | 'agent' | 'page' | 'recipe'
export interface ChatAction { kind: ActionKind; label: string; value: string }

// Page ids and labels come from the capability registry (config/capabilities.json).
export const PAGE_IDS = Object.keys(PAGES) as readonly string[]
// The names come from the route contract, the one label source; the registry only lists the ids.
export const PAGE_LABEL: Record<string, string> = Object.fromEntries(Object.keys(PAGES).map(id => [id, placeLabel(id)]))

// Button kinds = the registry's chat capabilities (gated ones such as posting are never buttons).
const KINDS = chatKinds() as ActionKind[]
const URL_RE = /https?:\/\/[^\s<>()"']+/i
const VIDEO_URL_RE = /https?:\/\/(?:www\.|m\.)?(?:youtube\.com|youtu\.be|tiktok\.com|instagram\.com|vimeo\.com|twitch\.tv|x\.com|twitter\.com)\/[^\s<>()"']+/i

export const ACTION_RULE = 'ACTION: kind | button label | value'

function cleanLabel(s: string, fallback: string): string {
  const t = s.replace(/[*_`]/g, '').replace(/\u2014/g, ',').trim()
  return (t || fallback).slice(0, 60)
}

/** Validate one action; returns null when the value does not fit its kind. */
export function validAction(a: ChatAction): ChatAction | null {
  if (!KINDS.includes(a.kind)) return null
  const value = a.value.trim().replace(/^["']|["']$/g, '')
  if (!value) return null
  if (a.kind === 'clips') { const m = value.match(URL_RE); return m ? { ...a, value: m[0].replace(/[.,;]+$/, '') } : null }
  if (a.kind === 'recipe') {
    const m = value.match(/^(long-to-shorts|release-song)\b\s*(\S+)?/i); if (!m) return null
    const id = m[1].toLowerCase(); let arg = (m[2] || '').replace(/[.,;]+$/, '')
    if (id === 'long-to-shorts' && !/^https?:\/\//i.test(arg)) return null
    if (id === 'release-song') arg = ''
    return { ...a, value: arg ? `${id} ${arg}` : id }
  }
  if (a.kind === 'page') { const id = value.toLowerCase().replace(/[^a-z]/g, ''); return (PAGE_IDS as readonly string[]).includes(id) ? { ...a, value: id } : null }
  return { ...a, value: value.slice(0, 2000) }
}

/** Pull ACTION lines out of an answer. */
export function parseActions(text: string): { body: string; actions: ChatAction[] } {
  const actions: ChatAction[] = []
  const keep: string[] = []
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = line.match(/^\s*(?:[-*]\s*)?\**ACTION\**\s*:\s*([a-z]+)\s*\|\s*([^|]*)\|\s*(.+)$/i)
    if (m) {
      const a = validAction({ kind: m[1].toLowerCase() as ActionKind, label: '', value: m[3] })
      if (a) actions.push({ ...a, label: cleanLabel(m[2], defaultLabel(a)) })
      continue
    }
    keep.push(line)
  }
  return { body: keep.join('\n').replace(/\n{3,}/g, '\n\n').trim(), actions }
}

export function defaultLabel(a: ChatAction): string {
  if (a.kind === 'page') return 'Open ' + (PAGE_LABEL[a.value] || a.value)
  if (a.kind === 'recipe') return a.value.startsWith('release-song') ? 'Release this song' : 'Long video to Shorts'
  return chatButton(a.kind)
}

/** Plain rules on the question: obvious actions the model may have missed. */
export function inferActions(question: string): ChatAction[] {
  const q = String(question || '').trim()
  const out: ChatAction[] = []
  const link = q.match(VIDEO_URL_RE)
  if (link && /clip|short|reel|tiktok|cut|viral/i.test(q)) {
    // The whole workflow first (moments, edit, captions, drafts, one review), plain Clips second.
    out.push({ kind: 'recipe', label: 'Long video to Shorts', value: 'long-to-shorts ' + link[0].replace(/[.,;]+$/, '') })
    out.push({ kind: 'clips', label: 'Run Clips on this link', value: link[0].replace(/[.,;]+$/, '') })
  }
  if (/\brelease\b/i.test(q) && /\b(song|track|single)\b/i.test(q)) out.push({ kind: 'recipe', label: 'Release this song', value: 'release-song' })
  const make = q.match(/^(?:please\s+)?(?:make|create|generate|draw|render)\s+(?:me\s+)?(?:an?\s+)?(image|picture|photo|video|clip|song|track|beat)\b[\s:,-]*(?:of|about|with|for)?\s*(.*)$/i)
  if (make && make[2]) {
    const music = /song|track|beat/i.test(make[1])
    out.push({ kind: music ? 'music' : 'studio', label: music ? 'Send to Music' : 'Send to Figgsfield', value: make[2] })
  }
  const open = q.match(/^open\s+(?:the\s+)?([a-z ]+?)(?:\s+page|\s+tab)?$/i)
  if (open) {
    const want = open[1].toLowerCase().replace(/\s+/g, '')
    const id = (PAGE_IDS as readonly string[]).find(p => p === want || PAGE_LABEL[p].toLowerCase().replace(/\s+/g, '') === want)
    if (id) out.push({ kind: 'page', label: 'Open ' + PAGE_LABEL[id], value: id })
  }
  return out
}

/** Model actions first, then rule actions, deduped by kind+value, at most 4. */
export function actionsFor(question: string, answer: string): { body: string; actions: ChatAction[] } {
  const { body, actions } = parseActions(answer)
  const seen = new Set<string>()
  const all: ChatAction[] = []
  for (const a of [...actions, ...inferActions(question)]) {
    const k = a.kind + '|' + a.value.toLowerCase()
    if (seen.has(k) || all.some(x => x.kind === a.kind && x.kind !== 'page')) continue
    seen.add(k); all.push(a)
  }
  return { body, actions: all.slice(0, 4) }
}

/** Does this prompt read like a video (for the Studio surface)? */
export function looksLikeVideo(text: string): boolean {
  return /\b(video|clip|animate|animation|motion|camera (?:pans?|moves?|push)|slow[- ]?mo|seconds?\b|loop)\b/i.test(text)
}
