// Visual model picker: turns the raw cc:studio:model-cards fields into what a
// card shows (title, one plain line, badge, section, inputs, triggers, tips,
// preview). Pure and display-only: it never changes ids or engine routing.
import type { ModelPreviewMedia, ModelPreviewProvenance, StudioModelCardRaw } from './api.ts'
import { isAddOn, modelAge } from './modelAge.ts'
import type { ModelAge, RunsOn } from './modelAge.ts'
import { modelOneLiner, modelPresentation } from './modelPresentation.ts'

export type ModelSection = 'Make video' | 'Make image' | 'Swap and replace' | 'Style add-ons' | 'Motion and camera add-ons'
export const SECTION_ORDER: ModelSection[] = ['Make video', 'Make image', 'Swap and replace', 'Motion and camera add-ons', 'Style add-ons']
export type KindBadge = 'Model' | 'Style' | 'Add-on' | 'Workflow'
export type InputName = 'prompt' | 'start image' | 'end image' | 'reference image' | 'source video' | 'audio'
export interface CardInput { name: InputName; required: boolean }
export interface CardPreview { url: string; type: 'image' | 'video'; source: 'catalog' | 'output'; attribution?: string; thumbnailUrl?: string; width?: number; height?: number }

export interface ModelCard {
  id: string
  name: string
  title: string
  description: string
  badge: KindBadge
  /** What people on model websites call this kind of file. Shown in the details only. */
  technical: string
  /** Goes on top of a model; not a model itself. */
  addOn: boolean
  /** The model that really runs when this tile is picked, when that is not the file itself. */
  runsOn?: RunsOn
  age: ModelAge | null
  section: ModelSection
  inputs: CardInput[]
  triggers: string[]
  tags: string[]
  goodFor: string
  give: string
  get: string
  tips: string[]
  preview: CardPreview | null
  previewProvenance?: ModelPreviewProvenance
  previewMedia?: ModelPreviewMedia[]
  previewStatus?: string
  searchText: string
}

const SWAP_RE = /swap/i
const MOTION_RE = /motion|camera|turbo|(^|[^a-z])pov([^a-z]|$)|first[_\s-]?person|speech|talking|lip[_\s-]?sync/i
/* Civitai descriptions often open with chatter rather than a description. */
const JUNK_RE = /https?:|twitter|telegram|discord|takedown|follow me|consent|online|demo|surprise|hey everyone|have fun|merry|request|patreon|ko-?fi|\bdm\b|thank/i

function usableSummary(s: string): string {
  const t = (s || '').trim()
  if (t.length < 25 || JUNK_RE.test(t)) return ''
  // Mostly non-Latin text cannot be read by the user; skip it.
  const latin = (t.match(/[A-Za-z]/g) || []).length
  return latin / t.length < 0.5 ? '' : t
}

function firstSentence(s: string, max = 140): string {
  const t = s.replace(/\s+/g, ' ').trim()
  const m = /^(.{12,}?[.!?])(\s|$)/.exec(t)
  let out = m ? m[1] : t
  if (out.length > max) out = out.slice(0, max).replace(/\s+\S*$/, '') + '...'
  return out
}

export function sectionFor(raw: Pick<StudioModelCardRaw, 'name' | 'action' | 'engine' | 'own'> & { title?: string }): ModelSection {
  const own = SECTION_ORDER.find(s => s === raw.own?.section)
  if (own) return own
  const isImage = raw.engine === 'image' || raw.action === 'generate' || raw.action === 'lora'
  if (isImage) return raw.action === 'lora' ? 'Style add-ons' : 'Make image'
  if (raw.engine === 'wan22-animate' || SWAP_RE.test(raw.name)) return 'Swap and replace'
  if (raw.action === 'lora-load') return MOTION_RE.test(`${raw.name} ${raw.title || ''}`) ? 'Motion and camera add-ons' : 'Style add-ons'
  return 'Make video'
}

export function badgeFor(raw: Pick<StudioModelCardRaw, 'action' | 'role' | 'kind'>, section: ModelSection): KindBadge {
  if (raw.role === 'workflow' || /workflow/i.test(raw.kind)) return 'Workflow'
  if (raw.action === 'lora' || raw.action === 'lora-load') return raw.action === 'lora' && section === 'Style add-ons' ? 'Style' : 'Add-on'
  return 'Model'
}

export function inputsFor(raw: Pick<StudioModelCardRaw, 'name' | 'engine'>, section: ModelSection): CardInput[] {
  if (raw.engine === 'image') return [{ name: 'prompt', required: true }, { name: 'reference image', required: false }]
  if (raw.engine === 'wan22-animate') return [{ name: 'source video', required: true }, { name: 'reference image', required: true }, { name: 'prompt', required: false }]
  if (section === 'Swap and replace') return [{ name: 'source video', required: true }, { name: 'reference image', required: true }, { name: 'prompt', required: true }]
  if (raw.engine === 'wan22-i2v') return [{ name: 'start image', required: true }, { name: 'prompt', required: true }, { name: 'end image', required: false }]
  if (raw.engine === 'wan') return [{ name: 'prompt', required: true }, { name: 'start image', required: false }, { name: 'source video', required: false }]
  return [{ name: 'prompt', required: true }, { name: 'reference image', required: false }, { name: 'source video', required: false }]
}

function getFor(raw: StudioModelCardRaw): string {
  if (raw.engine === 'image') return 'A still image (PNG)'
  if (raw.engine === 'wan22-animate') return 'An MP4 clip, 3 to 8 seconds, 384px'
  if (raw.engine === 'wan22-i2v') return 'An MP4 clip without sound, 3 to 5 seconds, 720p'
  if (raw.engine === 'wan') return 'An MP4 clip, 3 to 8 seconds, 480p'
  if (raw.engine === 'h3') return 'An MP4 clip, 5 to 15 seconds, up to 1280x704'
  return 'Output depends on its workflow'
}

/** One plain line: hand-written > documented purpose > local notes > author summary > honest generic. */
export function describeCard(raw: StudioModelCardRaw, section: ModelSection): string {
  const hand = modelOneLiner(raw)
  if (hand) return hand
  const pres = modelPresentation({ name: raw.name, own: raw.own, title: raw.title, kind: raw.kind, base: raw.base, role: raw.role as any, action: raw.action, compatible: raw.compatible })
  if (!/not verified|has not been verified/i.test(pres.purpose) && pres.category !== 'Unverified model') {
    const p = firstSentence(pres.purpose)
    if (!/^Modifies a compatible|^Creates (still images|video) using/.test(p)) return p
  }
  if (raw.notes) return firstSentence(raw.notes)
  const summary = usableSummary(raw.civitaiSummary)
  if (summary) return firstSentence(summary)
  const base = raw.base || 'its base model'
  switch (section) {
    case 'Style add-ons': return `Style add-on for ${base}. Changes the look; exact effect not documented.`
    case 'Motion and camera add-ons': return `Motion add-on for ${base}. Exact effect not documented.`
    case 'Swap and replace': return 'Replaces a person in a video. Exact effect not documented.'
    case 'Make image': return 'Makes still images from a prompt.'
    default: return 'Makes video from a prompt.'
  }
}

const ownExample = (label = '') => /^your /i.test(label)
const httpsUrl = (value?: string) => { try { const u = new URL(value || ''); return u.protocol === 'https:' && !u.username && !u.password ? u.href : undefined } catch { return undefined } }

export interface PreviewCredit { from: 'creator' | 'own' | 'page'; line: string; label: string; url?: string }

/** Whose picture this is, in plain words. Only a picture that came with Civitai provenance is called the creator's. */
export function previewCredit(card: Pick<ModelCard, 'preview' | 'previewProvenance' | 'previewMedia'>): PreviewCredit | null {
  const p = card.preview
  if (!p) return null
  if (p.source === 'output') return { from: 'own', line: 'Your own newest result with this model', label: 'Made on this PC. It is not the creator\u2019s picture.' }
  const label = p.attribution || 'Source not recorded'
  if (card.previewProvenance) return { from: 'creator', line: 'Example from the model\u2019s Civitai page', label, url: httpsUrl(card.previewProvenance.sourceUrl) }
  if (ownExample(label)) return { from: 'own', line: 'Your own render with this model', label: 'Made on this PC. It is not the creator\u2019s picture.' }
  return { from: 'page', line: 'Example from the model\u2019s own page, not made on this PC', label, url: httpsUrl(card.previewMedia?.[0]?.sourceUrl) }
}

/** What a tile says when there is no picture: what the model makes, in a few plain words. */
export function makesLine(card: Pick<ModelCard, 'section' | 'get'>): string {
  const picture = /^A still image/.test(card.get)
  switch (card.section) {
    case 'Make image': return 'Makes pictures'
    case 'Swap and replace': return 'Swaps the person in a video'
    case 'Motion and camera add-ons': return 'Changes how a video moves'
    case 'Style add-ons': return picture ? 'Changes the look of a picture' : 'Changes the look of a video'
    default: return 'Makes video'
  }
}

/** The creator has pictures, but Civitai or the preview setting holds them back: nothing else may stand in for them. */
const HELD_BACK = /^Creator preview (gated|adult-only)|^Creator preview unavailable: no verified safe creator media/

/** Preview: the catalog's local preview, else the newest real output made with it (labelled as yours), else none.
 *  When the creator's pictures exist but are held back, the slot stays empty on purpose. */
export function previewFor(raw: StudioModelCardRaw): CardPreview | null {
  if (raw.previewUrl && (raw.previewType === 'image' || raw.previewType === 'video')) return { url: raw.previewUrl, type: raw.previewType, source: 'catalog', ...(raw.previewSource ? { attribution: raw.previewSource } : {}), ...(raw.previewMedia?.[0]?.thumbnailUrl ? { thumbnailUrl: raw.previewMedia[0].thumbnailUrl } : {}), ...(raw.previewMedia?.[0]?.width && raw.previewMedia[0].height ? { width: raw.previewMedia[0].width, height: raw.previewMedia[0].height } : {}) }
  if (raw.previewSource && HELD_BACK.test(raw.previewSource)) return null
  if (raw.example?.url) return { url: raw.example.url, type: raw.example.type, source: 'output' }
  return null
}

/** Which model an add-on runs on, in one line. The app picks that model by itself. */
export function runsOnLine(runsOn: RunsOn, addOn: boolean): string {
  if (runsOn.notLoaded) return `Runs ${runsOn.label}. This ${addOn ? 'add-on' : 'file'} is not used yet.`
  return `Runs on ${runsOn.label}`
}

export function deriveModelCard(raw: StudioModelCardRaw, label?: string): ModelCard {
  const section = sectionFor(raw)
  const badge = badgeFor(raw, section)
  const inputs = inputsFor(raw, section)
  const title = label || modelPresentation({ name: raw.name, own: raw.own, title: raw.title, kind: raw.kind }).label
  const description = describeCard(raw, section)
  const tips: string[] = []
  if (raw.usageHint) tips.push(raw.usageHint)
  if (raw.triggers.length && !raw.usageHint) tips.push(`Put ${raw.triggers.slice(0, 2).map(t => `"${t}"`).join(' or ')} in the prompt.`)
  // A video add-on runs on the model the app picks for it, which is shown on its own line: baseCkpt is not the one that runs.
  if (badge !== 'Model' && raw.baseCkpt && raw.engine === 'image') tips.push(`Runs on top of ${raw.baseCkpt.replace(/\.safetensors$/i, '')}; you do not need to pick the base.`)
  if (raw.engine === 'wan22-animate') tips.push('Needs both a source video and a reference photo, and takes a long time.')
  if (section === 'Swap and replace' && raw.engine === 'h3') tips.push('Attach the source video and the reference photo before you generate.')
  const req = inputs.filter(i => i.required).map(i => i.name)
  const opt = inputs.filter(i => !i.required).map(i => i.name)
  const give = req.join(' + ') + (opt.length ? ` (optional: ${opt.join(', ')})` : '')
  return {
    id: raw.id, name: raw.name, title, description, badge, technical: badge === 'Workflow' ? 'Workflow' : isAddOn(raw) ? 'LoRA' : 'Base model', addOn: isAddOn(raw), runsOn: raw.runsOn, age: modelAge(raw), section, inputs,
    triggers: raw.triggers, tags: raw.tags,
    goodFor: description, give, get: getFor(raw), tips,
    preview: previewFor(raw), previewStatus: raw.previewSource, previewProvenance: raw.previewProvenance, previewMedia: raw.previewMedia,
    searchText: [title, raw.name, raw.title, description, section, badge, isAddOn(raw) ? 'lora' : 'base model', ...raw.tags, ...raw.triggers].join(' ').toLowerCase(),
  }
}

/** Group cards in the fixed section order, dropping empty sections. */
export function groupCards<T extends { section: ModelSection }>(cards: T[]): { section: ModelSection; cards: T[] }[] {
  return SECTION_ORDER.map(section => ({ section, cards: cards.filter(c => c.section === section) })).filter(g => g.cards.length)
}

/** The same groups, real models first and add-ons after them. A block with nothing in it is left out. */
export function groupBlocks<T extends { section: ModelSection; addOn: boolean }>(cards: T[]): { addOns: boolean; count: number; groups: { section: ModelSection; cards: T[] }[] }[] {
  return [false, true].map(addOns => { const mine = cards.filter(c => c.addOn === addOns); return { addOns, count: mine.length, groups: groupCards(mine) } }).filter(b => b.count)
}

export function matchesQuery(card: Pick<ModelCard, 'searchText'>, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  return q.split(/\s+/).every(w => card.searchText.includes(w))
}
