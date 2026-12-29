// Effects tab helpers (Phase 5B): pure functions over validated presets from
// cc:studio:presets, so the view stays thin and the rules are testable.
import type { StudioHistoryRecord, StudioModelCardRaw, StudioPreset, StudioPresetDraft, StudioPresetInput } from './api.ts'
import { deriveModelCard } from './modelCards.ts'

export const INPUT_LABELS: Record<StudioPresetInput, string> = {
  prompt: 'Prompt',
  image: 'Image',
  video: 'Video',
  audio: 'Audio track',
}

/** "Use" is offered only for live presets with a resolved catalog id. */
export function canUse(p: StudioPreset): boolean {
  return p.status === 'live' && Boolean(p.modelId)
}

/** Plain status line for a card that cannot run. */
export function blockedLabel(p: StudioPreset): string | null {
  if (canUse(p)) return null
  if (p.runsFrom) return `Runs from ${p.runsFrom}`
  return `Needs ${p.needs || 'setup'}`
}

/** Which required inputs are still missing before submit. */
export function missingInputs(p: StudioPreset, given: { prompt?: string; image?: boolean; video?: boolean; audio?: boolean }): StudioPresetInput[] {
  return p.inputs.filter(i => (i === 'prompt' ? !(given.prompt || '').trim() : !given[i]))
}

/** Inputs the form shows: required first, then optional, prompt always last and always shown. */
export function formInputs(p: StudioPreset): { input: StudioPresetInput; required: boolean }[] {
  const req = p.inputs.filter(i => i !== 'prompt').map(input => ({ input, required: true }))
  const opt = (p.optional || []).filter(i => i !== 'prompt' && !p.inputs.includes(i)).map(input => ({ input, required: false }))
  return [...req, ...opt, { input: 'prompt' as const, required: p.inputs.includes('prompt') }]
}

/** Built-ins grouped by category (file order), then My presets last. */
export function groupPresets(list: StudioPreset[]): { category: string; presets: StudioPreset[] }[] {
  const order: string[] = []
  const by = new Map<string, StudioPreset[]>()
  for (const p of list) {
    const cat = p.user ? 'My presets' : p.category || 'Other'
    if (!by.has(cat)) { by.set(cat, []); if (cat !== 'My presets') order.push(cat) }
    by.get(cat)!.push(p)
  }
  if (by.has('My presets')) order.push('My presets')
  return order.map(category => ({ category, presets: by.get(category)! }))
}

const CARD_INPUT_TO_PRESET: Record<string, StudioPresetInput> = {
  prompt: 'prompt', 'start image': 'image', 'reference image': 'image', 'source video': 'video', audio: 'audio',
}

/** Turn the current Create state into a preset draft (saved through the bridge). */
export function draftFromCreate(opts: { name: string; raw: StudioModelCardRaw; prompt: string; settings: Record<string, unknown> }): StudioPresetDraft & { optional: StudioPresetInput[] } {
  const card = deriveModelCard(opts.raw)
  const req = new Set<StudioPresetInput>(), opt = new Set<StudioPresetInput>()
  for (const i of card.inputs) {
    const mapped = CARD_INPUT_TO_PRESET[i.name]
    if (!mapped) continue
    ;(i.required ? req : opt).add(mapped)
  }
  for (const r of req) opt.delete(r)
  const settings: StudioPresetDraft['settings'] = {}
  if (typeof opts.settings.aspectRatio === 'string') settings.aspectRatio = opts.settings.aspectRatio
  if (typeof opts.settings.duration === 'number') settings.duration = opts.settings.duration
  return {
    name: opts.name.trim(),
    description: `${card.title}: ${card.description}`.slice(0, 200),
    engine: opts.raw.engine || '',
    model: opts.raw.name,
    inputs: [...req],
    optional: [...opt],
    defaultPrompt: opts.prompt,
    settings,
  }
}

/** The words a photo look sends: the tested instruction, with the owner's title in place of the sample one and
    anything they added at the end. */
export function lookInstruction(p: StudioPreset, own: { title?: string; add?: string } = {}): string {
  // The title stands between double quotes in the instruction, so it cannot hold one itself.
  const title = (own.title || '').replace(/["\u201c\u201d\u201e]/g, "'").replace(/\s+/g, ' ').trim()
  const words = p.titleText && title ? (p.instruction || '').replace(p.titleText, () => title) : p.instruction || ''
  const add = (own.add || '').trim()
  return add ? `${words} ${add}` : words
}

export interface StudioPicture { of: string; url: string; name: string }
/** The newest finished pictures in Studio that are still there, to pick a photo from. `of` is their row in the Studio grid. */
export function studioPictures(history: StudioHistoryRecord[], max = 24): StudioPicture[] {
  const out: StudioPicture[] = []
  for (const r of history) {
    const id = (r.uiId || r.jobId || r.id || '').split('#')[0]
    const m = r.media[0] as (StudioHistoryRecord['media'][number] & { missing?: boolean }) | undefined
    if (r.status !== 'success' || !id || !m?.url || m.missing || m.type !== 'image' || /\.(mp4|webm|mov|gif)$/i.test(m.filename || m.url)) continue
    out.push({ of: `${id}#0`, url: m.url, name: r.prompt || m.filename })
    if (out.length >= max) break
  }
  return out
}

/** A chosen file as studioGenerate takes it. An empty or unreadable one stops here, so a run never goes on without it. */
export async function chosenFile(file: { name: string }, read: (f: any) => Promise<string>): Promise<{ name: string; dataBase64: string }> {
  const data = dataUrlToPayload(await read(file).catch(() => ''), file.name)
  if (!data?.dataBase64) throw new Error(`"${file.name}" is empty or could not be read, so nothing was made. Choose it again or pick another file.`)
  return data
}

/** data: URL -> the {name, dataBase64} shape studioGenerate takes. */
export function dataUrlToPayload(dataUrl: string, fallbackName: string): { name: string; dataBase64: string } | null {
  const m = /^data:([^;,]+);base64,(.*)$/s.exec(dataUrl)
  if (!m) return null
  const ext = /png/.test(m[1]) ? 'png' : /webp/.test(m[1]) ? 'webp' : /jpe?g/.test(m[1]) ? 'jpg' : /mp4/.test(m[1]) ? 'mp4' : /webm/.test(m[1]) ? 'webm' : /quicktime/.test(m[1]) ? 'mov' : fallbackName.split('.').pop() || 'bin'
  return { name: `effect-${Date.now()}.${ext}`, dataBase64: m[2] }
}
