// Model presets in Create: trigger words at the front of the prompt, the
// creator's settings as editable defaults, and a warning when the prompt
// fights the model's look. Data comes from config/model-presets.json through
// the catalog (local-models.cjs summaryFor); the rules mirror model-presets.cjs.
import doc from '../../../config/model-presets.json' with { type: 'json' }
import { lintStyle } from './promptLint.ts'

export type ModelPresetSummary = {
  family: string | null
  familyLabel?: string | null
  kind?: string | null
  triggerWords: string[]
  promptPrefix: string
  style: string | null
  sampler?: string
  scheduler?: string
  steps?: number
  cfg?: number
  loraStrength?: number
  loraStrengthRange?: [number, number]
  width?: number | null
  height?: number | null
  aspect?: number | null
  negative?: string | null
  from?: Record<string, string>
  compatibleBases?: string[]
  preferredBase?: string
  unverified?: string[]
  /** Civitai's name for the base model ("Illustrious"), also for files that do not carry one. */
  baseName?: string
  civitaiUrl?: string
}

type RangeField = { type: 'range'; min: number; max: number; default: number; step?: number }
type EnumField = { type: 'enum'; values: readonly string[]; default: string }

const STYLE_WORDS = (doc as { styleWords?: { photo?: string[]; illustration?: string[] } }).styleWords ?? {}

// ComfyUI KSampler names offered in Create (all present in /object_info).
export const SAMPLERS = ['euler', 'euler_ancestral', 'euler_ancestral_cfg_pp', 'er_sde', 'dpmpp_2m', 'dpmpp_2m_sde', 'dpmpp_3m_sde', 'res_multistep', 'res_2m', 'lcm', 'uni_pc']
export const SCHEDULERS = ['simple', 'normal', 'karras', 'beta', 'beta57', 'sgm_uniform', 'exponential', 'bong_tangent']

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Put the model's trigger words first; drop the previous model's words if still untouched. */
export function applyTrigger(prompt: string, prevPrefix: string, nextPrefix: string): string {
  let text = String(prompt ?? '')
  if (prevPrefix && prevPrefix !== nextPrefix) {
    const re = new RegExp('^\\s*' + escape(prevPrefix) + '\\s*,?\\s*')
    if (re.test(text)) text = text.replace(re, '')
  }
  if (nextPrefix && !text.toLowerCase().includes(nextPrefix.toLowerCase())) {
    text = text.trim() ? `${nextPrefix}, ${text.replace(/^\s+/, '')}` : `${nextPrefix}, `
  }
  return text
}

/** A plain sentence when the prompt asks for the opposite look of the model, else null. Intent-aware
    (negations, the prompt's stated style, the model's trigger words): lib/promptLint.ts. */
export function styleConflict(prompt: string, style: string | null | undefined, o: { triggers?: string[]; negative?: string } = {}): { words: string[]; message: string } | null {
  return lintStyle(prompt, style, { ...o, styleWords: STYLE_WORDS })
}

/** Closest Create aspect ratio to the creator's example images. */
export function aspectFor(preset: ModelPresetSummary | undefined, options: readonly string[], fallback: string): string {
  const a = preset?.aspect ?? (preset?.width && preset?.height ? preset.width / preset.height : null)
  if (!a) return fallback
  let best = fallback, gap = Infinity
  for (const o of options) {
    const [w, h] = o.split(':').map(Number)
    if (!w || !h) continue
    const g = Math.abs(w / h - a)
    if (g < gap) { gap = g; best = o }
  }
  return gap < 0.12 ? best : fallback
}

/** Fast models are made for guidance 1 and burn the picture above 2 (same numbers as model-presets.cjs). */
export const FAST_CFG = 1.5
export const FAST_CFG_MAX = 2

/** Editable settings Create shows for an image model, defaulting to its preset. */
export function presetSettingFields(preset: ModelPresetSummary | undefined, isLora: boolean): Record<string, RangeField | EnumField> {
  if (!preset || (preset.kind && preset.kind !== 'image')) return {}
  const out: Record<string, RangeField | EnumField> = {}
  const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d)
  out.steps = { type: 'range', min: 1, max: 80, step: 1, default: Math.min(80, Math.max(1, Math.round(num(preset.steps, 20)))) }
  const cfg = Math.min(15, Math.max(0, num(preset.cfg, 4)))
  out.cfg = cfg <= FAST_CFG ? { type: 'range', min: Math.min(1, cfg), max: FAST_CFG_MAX, step: 0.5, default: cfg } : { type: 'range', min: 0, max: 15, step: 0.5, default: cfg }
  const sampler = preset.sampler && preset.sampler !== 'unverified' ? preset.sampler : 'euler'
  out.sampler = { type: 'enum', values: SAMPLERS.includes(sampler) ? SAMPLERS : [...SAMPLERS, sampler], default: sampler }
  const scheduler = preset.scheduler && preset.scheduler !== 'unverified' ? preset.scheduler : 'simple'
  out.scheduler = { type: 'enum', values: SCHEDULERS.includes(scheduler) ? SCHEDULERS : [...SCHEDULERS, scheduler], default: scheduler }
  if (isLora) {
    out.loraStrength = { type: 'range', min: 0, max: 2, step: 0.05, default: Math.min(2, Math.max(0, num(preset.loraStrength, 1))) }
    const bases = preset.compatibleBases ?? []
    if (bases.length > 1) out.baseModel = { type: 'enum', values: bases, default: preset.preferredBase && bases.includes(preset.preferredBase) ? preset.preferredBase : bases[0]! }
  }
  return out
}

/** Which look settings are away from the model's own best ones ("Best settings" puts these back). */
export const LOOK_KEYS = ['steps', 'cfg', 'sampler', 'scheduler', 'loraStrength'] as const
export function changedLook(fields: Record<string, { default?: unknown }>, values: Record<string, unknown>): string[] {
  return LOOK_KEYS.filter((k) => fields[k] && values[k] !== undefined && values[k] !== fields[k]!.default)
}

/** Settings keys sent to the engine as `settings` (everything but aspect ratio / duration). */
export const PRESET_KEYS = ['steps', 'cfg', 'sampler', 'scheduler', 'loraStrength', 'baseModel'] as const
