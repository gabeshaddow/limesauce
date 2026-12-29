// Studio styles: which style (a small add-on file) runs on which model, where "Get more styles" goes, and
// what changes when a style moves to another model. Pure, so the picker, the composer and the tests agree.
// There is one Civitai browser (components/CivitaiBrowser.tsx); the routes below open it already filtered.
import { FAST_CFG_MAX } from './modelPresets.ts'
import type { ModelPresetSummary } from './modelPresets.ts'

/** The browser on styles that work with this base model ('' = with any model on this PC). */
export const getStylesRoute = (base = '') => 'models?get=styles' + (base ? '&base=' + encodeURIComponent(base) : '')
/** The browser on picture models, first picks on top. */
export const GET_PICTURES_ROUTE = 'models?get=pictures'
/** The same list on Civitai's own website. */
export const civitaiStylesUrl = (base = '') => 'https://civitai.com/models?types=LORA&tag=style' + (base ? '&baseModels=' + encodeURIComponent(base) : '')

/** "Use it in Studio": the page picks the model by its file name, so it works right after a download. */
export const USE_MODEL = 'studio-model' as const

type Field = { type: string; default?: unknown; max?: number }
export interface StyleModel {
  id: string
  label: string
  surface: 'image' | 'video'
  file?: string
  base?: string
  isLora?: boolean
  settings: Record<string, Field>
  preset?: Pick<ModelPresetSummary, 'compatibleBases' | 'preferredBase' | 'promptPrefix' | 'triggerWords'>
}

/** The file of the model a style runs on right now: the one you picked, else its best match. Null for a plain model. */
export function styleBaseFile(style: StyleModel, values: Record<string, unknown> = {}): string | null {
  if (!style.isLora) return null
  const all = style.preset?.compatibleBases ?? []
  if (typeof values.baseModel === 'string' && all.includes(values.baseModel)) return values.baseModel
  return style.preset?.preferredBase ?? all[0] ?? null
}

export const fitsOn = (style: StyleModel, file: string | null | undefined) =>
  !!file && !!style.isLora && ((style.preset?.compatibleBases ?? []).includes(file) || style.preset?.preferredBase === file)

/** Picture styles split into the ones for this model and the ones that need another model of yours. */
export function splitStyles<T extends StyleModel>(models: T[], file: string | null | undefined): { fits: T[]; others: T[] } {
  const styles = models.filter(m => m.surface === 'image' && m.isLora)
  return { fits: styles.filter(s => fitsOn(s, file)), others: styles.filter(s => !fitsOn(s, file)) }
}

const RUN_KEYS = ['steps', 'cfg', 'sampler', 'scheduler'] as const
const fast = (m?: StyleModel) => { const c = m?.settings.cfg; return !!c && typeof c.max === 'number' && c.max <= FAST_CFG_MAX }

/** The settings a style starts from on this model. A fast model needs its own few steps, whatever the style was made with. */
export function styleFields<T extends Record<string, Field>>(style: StyleModel & { settings: T }, base: StyleModel | undefined, usual: StyleModel | undefined): T {
  if (!base || fast(base) === fast(usual)) return style.settings
  const out: Record<string, Field> = { ...style.settings }
  for (const k of RUN_KEYS) if (out[k] && base.settings[k]) out[k] = { ...out[k], default: base.settings[k]!.default }
  return out as T
}

/** What to save when a style is put on `next`. `clear` = settings that go back to the style's own. */
export function moveStyle(style: StyleModel, now: StyleModel | undefined, next: StyleModel, usual: StyleModel | undefined): { set: Record<string, unknown>; clear: string[] } {
  const set: Record<string, unknown> = style.settings.baseModel && next.file ? { baseModel: next.file } : {}
  if (fast(next) === fast(now)) return { set, clear: [] }
  if (fast(next) === fast(usual)) return { set, clear: [...RUN_KEYS] }
  const f = styleFields(style, next, usual)
  for (const k of RUN_KEYS) if (f[k]) set[k] = f[k]!.default
  return { set, clear: [] }
}

/** The style's other words that are not in the prompt yet: offered as buttons, never put in by themselves. */
export function moreWords(preset: StyleModel['preset'], prompt: string): string[] {
  const text = prompt.toLowerCase(), first = (preset?.promptPrefix || '').toLowerCase()
  return (preset?.triggerWords ?? []).filter(w => w.length <= 40 && w.toLowerCase() !== first && !text.includes(w.toLowerCase())).slice(0, 4)
}

/** Put one of those words after the words the prompt starts with. */
export function addWord(prompt: string, first: string, word: string): string {
  const at = first && prompt.toLowerCase().startsWith(first.toLowerCase()) ? prompt.slice(0, first.length) : ''
  const rest = prompt.slice(at.length).replace(/^\s*,?\s*/, '')
  return [at, word, rest].filter(Boolean).join(', ') + (rest ? '' : ', ')
}
