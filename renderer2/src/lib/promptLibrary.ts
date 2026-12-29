// Prompt library page rules: what kind a prompt is, search and filters, tags, the blanks
// like {subject} or [subject: a red fox], the starter prompts, saving the prompt of a run, where a prompt can be sent, and the words the page shows.
// No window and no React, so the page and the tests share one truth. The store itself is
// prompt-library.cjs in the main process; kindOf, the tag rules and the fill-in names here
// match it.
import type { PromptVersion, SavedPrompt } from './api/brain'
import { PRESET_KEYS } from './modelPresets.ts'
import { acceptedDials } from './remix.ts'

/** Longest prompt the store takes (prompt-library.cjs MAX_TEXT). */
export const MAX_PROMPT = 12000
export type PromptSettings = Record<string, string | number | boolean>
/** The facts a prompt can carry besides its words. All optional. `path` is where the saved result is now; `missing` says it is gone. */
export interface PromptFacts {
  model?: { id: string; name: string }
  settings?: PromptSettings
  preview?: { type: 'image' | 'video'; file: string; path?: string; missing?: boolean }
  source?: { url?: string; by?: string }
  fromRun?: string
}
export type LibraryPrompt = SavedPrompt & PromptFacts & { starter?: Starter }

export type PromptKind = 'image' | 'video' | 'music' | 'text'
export type KindFilter = 'all' | PromptKind
export const KIND_LABEL: Record<PromptKind, string> = { image: 'Image', video: 'Video', music: 'Music', text: 'Text' }

/** Which kind of thing a prompt makes, from its target id (image-sdxl, video-wan, music, chat ...). */
export function kindOf(target: string | null | undefined): PromptKind {
  const t = String(target || '').toLowerCase()
  if (t.startsWith('image')) return 'image'
  if (t.startsWith('video')) return 'video'
  if (t.startsWith('music')) return 'music'
  return 'text'
}

/** The target a new prompt of a kind is saved under when no model family is picked. */
export const DEFAULT_TARGET: Record<PromptKind, string> = { image: 'image-sdxl', video: 'video-wan', music: 'music', text: 'chat' }

/** The version in use (or the newest when none is marked). */
export function currentVersion(p: Pick<SavedPrompt, 'current' | 'versions'>): PromptVersion | undefined {
  return p.versions.find(v => v.v === p.current) || p.versions[p.versions.length - 1]
}

// ---- fill-in names ----
// A blank is {name}, [name] or [name: what to use when nothing is typed]. Same rule as prompt-library.cjs.
const VAR_RE = /\{([A-Za-z][A-Za-z0-9_ -]{0,39})\}|\[(\p{L}[\p{L}\p{N}_ '&\/-]{0,39})(?::([^\[\]\n]{0,300}))?\](?!\()/gu
/** The words alone, or a saved version, which knows where its words came from. */
export type Words = string | null | undefined | (Pick<PromptVersion, 'text'> & Partial<Pick<PromptVersion, 'source' | 'plain'>>)
const wordsOf = (w: Words): string => (typeof w === 'string' ? w : w?.text || '')
const isPlain = (w: Words): boolean => !!w && typeof w === 'object' && (w.plain === true || ['run', 'import', 'built in'].includes(w.source || ''))
const NOT_A_DEFAULT = /^\d*\.\d+$|[^\d\s]\s*:\s*\d*\.?\d+\s*$/
/** [name: words] is only a blank where it was meant as one: not in older prompts, in the words of a run or in a file from
 *  elsewhere, and never for [Shot 1: ...] or prompt switching like [cat:dog:0.5]. Those stay as written. */
function blankMatches(w: Words): RegExpMatchArray[] {
  const plain = isPlain(w)
  return [...wordsOf(w).matchAll(VAR_RE)].filter(m => m[3] === undefined || !(plain || /\d\s*$/.test(m[2]) || NOT_A_DEFAULT.test(m[3])))
}
export interface Blank { name: string; value: string }
/** The blanks in a prompt, once each, in the order they first appear. `value` is the default, or ''. */
export function blanksOf(text: Words): Blank[] {
  const out = new Map<string, Blank>()
  for (const m of blankMatches(text)) {
    const name = (m[1] || m[2]).trim(); const value = (m[3] || '').trim(); const was = out.get(name.toLowerCase())
    if (!was) out.set(name.toLowerCase(), { name, value }); else if (!was.value) was.value = value
  }
  return [...out.values()]
}
/** The fill-in names in a prompt, like {subject} or [subject], in the order they first appear. */
export function variablesOf(text: Words): string[] { return blanksOf(text).map(b => b.name) }
/** Puts values in place of the blanks. One with no value takes its default; with no default it stays as it is. */
export function fillVariables(text: Words, values: Record<string, string>): string { return textPieces(text, values).map(p => p.text).join('') }
/** What the record itself holds under a key. A prompt or a fill-in name can be called "constructor"; a plain lookup would then find JavaScript's own, not ours. */
export function own<T>(rec: Record<string, T> | null | undefined, key: string): T | undefined {
  return rec && Object.prototype.hasOwnProperty.call(rec, key) ? rec[key] : undefined
}
/** Names that still have no value and no default. */
export function unfilled(text: Words, values: Record<string, string>): string[] {
  return blanksOf(text).filter(b => !b.value && !String(own(values, b.name) ?? own(values, b.name.toLowerCase()) ?? '').trim()).map(b => b.name)
}
/** `auto`: nothing was typed, so the default is shown. */
export interface TextPiece { text: string; name?: string; filled?: boolean; auto?: boolean }
/** The prompt cut into plain words and fill-in names, so the page can mark the names. A filled name shows its value, else its default. */
export function textPieces(text: Words, values: Record<string, string> = {}): TextPiece[] {
  const out: TextPiece[] = []; const s = wordsOf(text); let last = 0
  const map = new Map(Object.entries(values).map(([k, v]) => [k.trim().toLowerCase(), String(v ?? '')]))
  const defaults = new Map(blanksOf(text).map(b => [b.name.toLowerCase(), b.value]))
  for (const m of blankMatches(text)) {
    const i = m.index ?? 0
    if (i > last) out.push({ text: s.slice(last, i) })
    const name = (m[1] || m[2]).trim()
    const v = map.get(name.toLowerCase()); const d = defaults.get(name.toLowerCase())
    out.push(v && v.trim() ? { text: v, name, filled: true } : d ? { text: d, name, filled: false, auto: true } : { text: m[0], name, filled: false })
    last = i + m[0].length
  }
  if (last < s.length) out.push({ text: s.slice(last) })
  return out
}

// ---- tags ----
/** Tags as typed: trimmed, no '#' or commas, no repeats (case ignored), at most 12 of 32 characters. */
export function parseTags(input: string | readonly string[] | null | undefined): string[] {
  const list = Array.isArray(input) ? input : typeof input === 'string' ? input.split(',') : []
  const out: string[] = []; const seen = new Set<string>()
  for (const raw of list) {
    const t = String(raw ?? '').replace(/[#,]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 32).trim()
    if (!t || seen.has(t.toLowerCase())) continue
    seen.add(t.toLowerCase()); out.push(t)
    if (out.length >= 12) break
  }
  return out
}
type Tagged = SavedPrompt & { tags?: string[]; favorite?: boolean }
/** Every tag in use with how many prompts carry it, most used first, then by name. */
export function tagCounts(prompts: readonly Tagged[]): { tag: string; count: number }[] {
  const m = new Map<string, { tag: string; count: number }>()
  for (const p of prompts) for (const t of p.tags || []) { const k = t.toLowerCase(); const e = m.get(k); if (e) e.count++; else m.set(k, { tag: t, count: 1 }) }
  return [...m.values()].sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
}

// ---- search and filters ----
export interface PromptFilter { q?: string; kind?: KindFilter; tag?: string | null; favorites?: boolean }
/**
 * The prompts that match, newest change first. Every word typed must be somewhere in the name,
 * the text in use, a tag, the target, or the feature that uses it. A name match ranks above a text match.
 */
export function filterPrompts<T extends Tagged>(prompts: readonly T[], f: PromptFilter = {}): T[] {
  const words = String(f.q || '').toLowerCase().split(/\s+/).filter(Boolean)
  const tag = f.tag ? f.tag.toLowerCase() : null
  const kind = f.kind && f.kind !== 'all' ? f.kind : null
  const scored: { p: T; rank: number }[] = []
  for (const p of prompts) {
    if (kind && kindOf(p.target) !== kind) continue
    if (f.favorites && !p.favorite) continue
    if (tag && !(p.tags || []).some(t => t.toLowerCase() === tag)) continue
    let rank = 0
    if (words.length) {
      const title = p.title.toLowerCase()
      const cur = currentVersion(p)
      const rest = [cur?.text || '', cur?.negative || '', (p.tags || []).join(' '), p.target, KIND_LABEL[kindOf(p.target)], p.feature || '', (p as LibraryPrompt).model?.name || '', (p as LibraryPrompt).starter?.goodFor || ''].join('\n').toLowerCase()
      let ok = true
      for (const w of words) { if (title.includes(w)) rank += 2; else if (rest.includes(w)) rank += 1; else { ok = false; break } }
      if (!ok) continue
    }
    scored.push({ p, rank })
  }
  return scored.sort((a, b) => b.rank - a.rank || String(b.p.updatedAt).localeCompare(String(a.p.updatedAt))).map(x => x.p)
}
export const hasFilter = (f: PromptFilter): boolean => !!(String(f.q || '').trim() || (f.kind && f.kind !== 'all') || f.tag || f.favorites)

/** The row the arrow keys land on: stays inside the list, and starts at the top (or bottom) when nothing is picked. */
export function moveIndex(index: number, delta: number, count: number): number {
  if (count <= 0) return -1
  if (index < 0) return delta < 0 ? count - 1 : 0
  return Math.max(0, Math.min(count - 1, index + delta))
}
/**
 * The card an arrow key moves to in a grid, from where the cards sit on screen: Left and Right go one along,
 * Up and Down go to the nearest card in the next row. -1 when there is none that way.
 */
export function gridMove(cards: readonly { left: number; top: number }[], index: number, key: string): number {
  const at = cards[index]
  if (!at) return -1
  if (key === 'ArrowRight') return index + 1 < cards.length ? index + 1 : -1
  if (key === 'ArrowLeft') return index - 1
  const down = key === 'ArrowDown'
  if (!down && key !== 'ArrowUp') return -1
  const beyond = cards.map((c, i) => ({ ...c, i })).filter(c => (down ? c.top > at.top + 4 : c.top < at.top - 4))
  if (!beyond.length) return -1
  const row = down ? Math.min(...beyond.map(c => c.top)) : Math.max(...beyond.map(c => c.top))
  return beyond.filter(c => Math.abs(c.top - row) <= 4).reduce((a, b) => (Math.abs(b.left - at.left) < Math.abs(a.left - at.left) ? b : a)).i
}
/** Which prompt stays picked after the list changes: the same one if it is still shown, else the row that took its place. */
export function keepSelection(ids: readonly string[], selected: string | null, previousIndex = 0): string | null {
  if (!ids.length) return null
  if (selected && ids.includes(selected)) return selected
  return ids[Math.max(0, Math.min(ids.length - 1, previousIndex))]
}

// ---- where a prompt can go ----
export type UseTargetId = 'higgsfield-image' | 'higgsfield-video' | 'music'
export interface UseTarget { id: UseTargetId; label: string; hint: string }
export const USE_TARGETS: Record<UseTargetId, UseTarget> = {
  'higgsfield-image': { id: 'higgsfield-image', label: 'Figgsfield', hint: 'Fills the image prompt in Figgsfield and opens it.' },
  'higgsfield-video': { id: 'higgsfield-video', label: 'Figgsfield video', hint: 'Fills the video prompt in Figgsfield and opens it.' },
  music: { id: 'music', label: 'Music', hint: 'Fills the style box in Music and opens it.' },
}
/** The places a prompt of this kind can be sent, the natural one first. Only pages that take a prompt and wait for
 *  your own click to run are listed (a chat would send it to a model at once, so it is left to Copy). */
export function useTargets(kind: PromptKind): UseTarget[] {
  const order: Record<PromptKind, UseTargetId[]> = {
    image: ['higgsfield-image', 'higgsfield-video'],
    video: ['higgsfield-video', 'higgsfield-image'],
    music: ['music'],
    text: ['higgsfield-image', 'higgsfield-video', 'music'],
  }
  return order[kind].map(id => USE_TARGETS[id])
}

// ---- starters: prompts that ship with the app (config/prompt-starters.json) ----
export interface Starter { id: string; title: string; kind: 'image' | 'video'; group: string; target: string; model?: string; goodFor: string; needs: string; tip: string; settings?: PromptSettings; text: string
  /** A shipped picture made with these words as they are, and the model that made it. */
  preview?: PromptFacts['preview']; previewModel?: string }
export interface Guide { by: string; title: string; url: string }
/** The kind of model a starter is written for, as its card names it. A model with an empty id and one of these names means "any of that kind". */
const WRITTEN_FOR: Record<string, string> = { 'image-sdxl': 'SDXL', 'image-flux': 'Krea or Flux', 'image-qwen': 'Qwen-Image', 'video-wan': 'Wan 2.2', 'video-h3': 'MiniMax H3', 'video-ltx': 'LTX' }
const starterModel = (s: Starter) => (WRITTEN_FOR[s.target] ? { model: { id: '', name: WRITTEN_FOR[s.target] } } : {})
/** A starter in the shape of a library prompt, so the same cards and rules work on it. It is not in the owner's store. */
export function starterPrompt(s: Starter): LibraryPrompt {
  return { id: 'starter:' + s.id, title: s.title, target: s.target, feature: null, evaluator: null, createdAt: '', updatedAt: '', current: 1, tags: [s.group], favorite: false,
    versions: [{ v: 1, text: s.text, source: 'starter', date: '', approved: true, score: null }], ...(s.settings ? { settings: s.settings } : {}), ...(s.preview ? { preview: s.preview } : {}), ...starterModel(s), starter: s }
}
/** What "Save a copy" sends to the store. */
export function starterCopy(s: Starter) {
  return { title: s.title, target: s.target, text: s.text, settings: s.settings, ...starterModel(s), tags: [s.group], source: 'starter', note: 'Saved from a starter.' }
}

// ---- the page: two tabs, and the pills under them ----
export type LibraryTab = 'mine' | 'starters'
/** The two rule texts the app itself uses (prompt-ipc.cjs seeds). They are the app's, so they never count as the person's own prompts. */
const OWN_RULES = ['yt-title-rules', 'clips-caption']
export const isBuiltIn = (p: Pick<SavedPrompt, 'id' | 'feature'>): boolean => !!p.feature || OWN_RULES.includes(p.id)
/** The tab the page opens on. With nothing saved it is always the ready made ones, so the page is never empty. */
export function openingTab(saved: number, last: string | null | undefined): LibraryTab { return !saved || last === 'starters' ? 'starters' : 'mine' }
const GROUP_ORDER = ['Pictures', 'Loops', 'From a photo', 'People talking', 'Camera moves', 'Styles']
/** The groups the ready made prompts really have, with how many are in each. A new group goes last. */
export function starterGroups(starters: readonly LibraryPrompt[]): { group: string; count: number }[] {
  const m = new Map<string, number>()
  for (const p of starters) if (p.starter?.group) m.set(p.starter.group, (m.get(p.starter.group) || 0) + 1)
  const at = (g: string) => { const i = GROUP_ORDER.indexOf(g); return i < 0 ? GROUP_ORDER.length : i }
  return [...m].map(([group, count]) => ({ group, count })).sort((a, b) => at(a.group) - at(b.group))
}
/** The kinds the saved prompts really have, with how many of each. */
export function kindCounts(prompts: readonly Pick<SavedPrompt, 'target'>[]): { kind: PromptKind; count: number }[] {
  return (Object.keys(KIND_LABEL) as PromptKind[]).map(kind => ({ kind, count: prompts.filter(p => kindOf(p.target) === kind).length })).filter(k => k.count > 0)
}
/** Any one of the cards shown, and not the one opened last when there is another. */
export function surprisePick(ids: readonly string[], last: string | null, rnd: () => number = Math.random): string | null {
  const pool = ids.length > 1 ? ids.filter(i => i !== last) : ids
  return pool.length ? pool[Math.min(pool.length - 1, Math.floor(rnd() * pool.length))] : null
}

// ---- cards ----
/** The prompts for a picker: ones that make pictures or videos, favourites first, then the best match or the newest. */
export function pickerList<T extends LibraryPrompt>(prompts: readonly T[], f: { q?: string; kind?: 'all' | 'image' | 'video' } = {}): T[] {
  const hit = filterPrompts(prompts, { q: f.q, kind: f.kind || 'all' }).filter(p => !p.feature && (kindOf(p.target) === 'image' || kindOf(p.target) === 'video') && currentVersion(p))
  return [...hit.filter(p => p.favorite), ...hit.filter(p => !p.favorite)]
}
type RunPicture = { url: string; type: 'image' | 'video'; file: string }
export interface CardPicture { file: string; url: string; type: 'image' | 'video' }
/** The real picture for a card: the one saved with the prompt, else the newest real run that used it, else null. */
export function cardPicture(p: PromptFacts, runs?: { items: RunPicture[] } | null): CardPicture | null {
  if (p.preview?.path) return { file: p.preview.path, url: '', type: p.preview.type }
  const r = runs?.items?.[0]
  return r ? { file: r.file, url: r.url, type: r.type } : null
}
const SETTING_WORD: Record<string, (v: string | number | boolean) => string> = {
  aspectRatio: v => String(v), duration: v => v + ' s', steps: v => v + ' steps', cfg: v => 'guidance ' + v, guidance: v => 'guidance ' + v, loraStrength: v => 'strength ' + v,
}
/** Settings in one short line: "16:9, 5 s, 20 steps, guidance 4". */
export function settingsLine(s: PromptSettings | null | undefined): string {
  return Object.entries(s || {}).filter(([, v]) => String(v).length <= 60)
    .map(([k, v]) => own(SETTING_WORD, k)?.(v) ?? `${k.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()} ${typeof v === 'boolean' ? (v ? 'on' : 'off') : v}`).join(', ')
}

// ---- use a prompt in Studio ----
type StudioModel = { id: string; label: string; surface: 'image' | 'video'; settings: Parameters<typeof acceptedDials>[0]; isLora?: boolean; roles?: { end?: number }; preset?: { negative?: string | null } }
/**
 * What using a picked prompt changes in Studio: the model, the settings that model takes, the Avoid words when it takes
 * them, and plain words about anything that could not be used. The current model stays if it makes the same kind of thing. No model at all
 * means there is nothing on this PC to run the prompt with, so nothing is filled in.
 */
export function studioPlan<M extends StudioModel>(p: { kind: 'image' | 'video'; model?: { id: string; name: string }; settings?: PromptSettings; negative?: string }, models: readonly M[], currentId: string): { model: M | null; settings: Record<string, unknown>; negative: string; note: string } {
  const fits = models.filter(m => m.surface === p.kind)
  const current = fits.find(m => m.id === currentId)
  // A starter names a kind of model, not one file: the picked model stays when it is of that kind.
  const family = p.model && !p.model.id ? Object.keys(WRITTEN_FOR).find(t => WRITTEN_FOR[t] === p.model!.name) : undefined
  const ofKind = family ? fits.filter(m => targetForModel(p.kind, m.id + ' ' + m.label) === family) : []
  // Of several, the maker's own model comes before one somebody else trained further: the fast set first, then the one that takes frames.
  const whole = ofKind.filter(m => !m.isLora)
  const saved = family ? ofKind.find(m => m === current) || whole.find(m => /openvdn/i.test(m.label)) || whole.find(m => m.roles?.end) || whole[0] || ofKind[0]
    : p.model && fits.find(m => (p.model!.id ? m.id === p.model!.id : m.label === p.model!.name))
  const model = saved || current || fits[0] || null
  if (!model) return { model, settings: {}, negative: '', note: `There is no ${p.kind === 'video' ? 'video' : 'picture'} model ready on this PC, so the prompt was not filled in.` }
  const settings = acceptedDials(model.settings, p.settings)
  const notes: string[] = []
  if (p.model && !saved) {
    // Steps, guidance and the like were right for the saved model only. The shape and the length still count.
    for (const k of PRESET_KEYS) delete settings[k]
    const name = p.model.name || 'The saved model'
    const then = current ? 'your current model stays' : model.label + ' is picked'
    const other = p.model.id ? models.find(m => m.id === p.model!.id) : undefined
    notes.push(other ? `${name} makes ${other.surface === 'video' ? 'videos' : 'pictures'}, so ${then}.`
      : family ? `This prompt is written for ${name}, which is not on this PC or not ready, so ${then}.`
        : `${name} is not on this PC or not ready, so ${then}.`)
  }
  if (p.kind === 'video' && typeof p.settings?.duration === 'number' && settings.duration === undefined) notes.push(`${model.label} cannot make ${p.settings.duration} seconds, so the length was not changed.`)
  // Video models here, and fast picture models, run without Avoid words.
  const avoid = (p.negative || '').trim()
  const takes = model.surface === 'image' && model.preset?.negative !== null
  if (avoid && !takes) notes.push(`${model.label} does not take Avoid words, so they were left out.`)
  return { model, settings, negative: takes ? avoid : '', note: notes.join(' ') }
}

// ---- save the prompt of a finished run ----
/** A Studio run, as its history keeps it (RunRow in figgsfield/core/runRows.ts fits as it is). */
export interface RunToSave { id: string; requestId?: string; prompt: string; kind?: 'image' | 'video'; surface?: 'image' | 'video'; modelId?: string; modelLabel?: string; settings?: Record<string, unknown> | null; ratio?: string; urls?: readonly string[]; editOf?: unknown }
type LibCall = (op: string, ...args: unknown[]) => Promise<any>
export interface SaveRunResult { ok: boolean; existed?: boolean; prompt?: LibraryPrompt; message: string }

/** The prompt family a model belongs to, from its name. */
export function targetForModel(kind: 'image' | 'video', name: string | null | undefined): string {
  const n = String(name || '').toLowerCase()
  if (kind === 'video') return /h3|hailuo|minimax/.test(n) ? 'video-h3' : /ltx/.test(n) ? 'video-ltx' : 'video-wan'
  return /qwen/.test(n) ? 'image-qwen' : /flux|krea/.test(n) ? 'image-flux' : 'image-sdxl'
}
/** What a run becomes in the library. The picture is only pointed at; the main process turns the link into one that lasts. */
export function runToPrompt(run: RunToSave) {
  const url = run.urls?.[0] || ''
  const kind = run.kind || run.surface || 'image'
  const settings: Record<string, unknown> = { ...(run.settings || {}) }
  const ratio = String(run.ratio || '').replace(/\s/g, '').replace('/', ':')
  if (settings.aspectRatio === undefined && /^\d{1,2}:\d{1,2}$/.test(ratio)) settings.aspectRatio = ratio
  const name = run.modelLabel || run.modelId || ''
  return {
    title: titleFrom(run.prompt), target: targetForModel(kind, `${run.modelId || ''} ${run.modelLabel || ''}`), text: run.prompt, source: 'run',
    fromRun: run.requestId || run.id.split('#')[0], settings, ...(name ? { model: { id: run.modelId || '', name } } : {}), ...(url ? { preview: { url, type: kind } } : {}),
  }
}
/**
 * For a "Save prompt" button: puts the run's words, model, settings and picture in the prompt library.
 * The same run is never saved twice. Nothing is generated or sent. `message` is ready to show. Never throws.
 */
export async function savePromptFromRun(run: RunToSave, lib: LibCall | undefined = (globalThis as any).window?.cc?.promptLib): Promise<SaveRunResult> {
  if (!String(run?.prompt || '').trim()) return { ok: false, message: 'This run has no prompt to save.' }
  // Used later without its picture, "remove the hat" would make something unrelated.
  if (run.editOf) return { ok: false, message: 'These words change a picture and mean nothing without it, so they were not saved. Press Recreate to use them again.' }
  if (!lib) return { ok: false, message: 'The prompt library is not available. Restart LimeSauce once.' }
  let r: any
  try { r = await lib('save', runToPrompt(run)) } catch (e: any) { return { ok: false, message: 'Could not save the prompt. ' + (e?.message || String(e)) } }
  if (r?.locked) return { ok: false, message: 'Locked. Unlock LimeSauce first.' }
  if (!r?.ok) return { ok: false, message: r?.error || 'Could not save the prompt.' }
  if (r.existed) return { ok: true, existed: true, prompt: r.prompt, message: 'This prompt is already in your library.' }
  return { ok: true, prompt: r.prompt, message: r.pictureMissing ? 'Prompt saved. Its picture could not be found, so the card has none.' : 'Prompt saved.' }
}

// ---- words ----
/** "today 14:05", "yesterday", "12 Dec", or "12 Dec 2025" for another year. */
export function whenWord(iso: string, now: Date = new Date()): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const diff = Math.round((day(now) - day(d)) / 86400000)
  if (diff === 0) return `today ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  if (diff === 1) return 'yesterday'
  const base = `${d.getDate()} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()]}`
  return d.getFullYear() === now.getFullYear() ? base : `${base} ${d.getFullYear()}`
}
const plural = (n: number, one: string, many = one + 's') => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`
/** The count line above the list. */
export function countLine(shown: number, total: number, filtered: boolean): string {
  if (!total) return 'No prompts yet'
  return filtered ? `${shown.toLocaleString('en-US')} of ${plural(total, 'prompt')}` : plural(total, 'prompt')
}
/** What an import did, in one line. */
export function importLine(r: { added?: number; updated?: number; skipped?: number; invalid?: number }): string {
  const parts: string[] = []
  if (r.added) parts.push(`${plural(r.added, 'prompt')} added`)
  if (r.updated) parts.push(`${plural(r.updated, 'prompt')} gained new versions or tags`)
  if (r.skipped) parts.push(`${r.skipped.toLocaleString('en-US')} already here`)
  if (r.invalid) parts.push(`${plural(r.invalid, 'entry', 'entries')} could not be read`)
  return parts.length ? parts.join(', ') + '.' : 'That file had no prompts in it.'
}
/** The line under a prompt's pictures: how many real runs used it. */
export function runsLine(runs: number, pictures: number): string {
  if (!runs) return ''
  const made = `Made with this prompt: ${plural(runs, 'run')}`
  if (!pictures) return made + '. The files are no longer on this PC.'
  return pictures < runs ? `${made}, newest ${pictures} shown.` : made + '.'
}
/** The small facts line on a list row. */
export function rowFacts(p: Tagged, now: Date = new Date()): string {
  const cur = currentVersion(p)
  const bits = [KIND_LABEL[kindOf(p.target)]]
  if (p.feature) bits.push('Built in')
  if (p.versions.length > 1 && cur) bits.push(`v${cur.v} of ${p.versions.length}`)
  const when = whenWord(p.updatedAt, now)
  if (when) bits.push(when)
  return bits.join(' · ')
}
/** A name for a prompt saved without one: its first words. */
export function titleFrom(text: string): string {
  const t = String(text || '').replace(/\s+/g, ' ').trim()
  if (t.length <= 48) return t
  const cut = t.slice(0, 48); const sp = cut.lastIndexOf(' ')
  return (sp > 20 ? cut.slice(0, sp) : cut).replace(/[\s,.;:]+$/, '')
}
