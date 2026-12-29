// Library > How it was made > Remix. One output file's saved run (or the ComfyUI PNG's own graph) becomes
// the same model, prompt, seed and settings in Creative Studio or the Music Generator. Nothing generates
// until the owner presses Generate there. The engine values the composer has no dial for (seed, negative,
// steps, cfg, sampler, scheduler) are pinned here and ride along with the next run of that model.

export interface MadeWith {
  ok: boolean
  from: 'run' | 'png' | null
  tool?: 'create' | 'music'
  modelId?: string | null
  model?: string | null
  checkpoint?: string | null
  prompt?: string
  negative?: string | null
  seed?: number | null
  steps?: number | null
  cfg?: number | null
  sampler?: string | null
  scheduler?: string | null
  width?: number | null
  height?: number | null
  aspectRatio?: string | null
  duration?: number | null
  lyrics?: string | null
  instrumental?: boolean | null
  seconds?: number | null
  engine?: string | null
  composer?: Record<string, unknown> | null
  /** Set when this picture was made by changing another one from words. */
  editOf?: { id: string; filename: string | null } | null
  at?: string | null
  error?: string
}

/** The rows "How it was made" shows, in plain words. Only values that were really saved. */
export function madeRows(m: MadeWith | null): Array<[string, string]> {
  if (!m || !m.ok || !m.from) return []
  const rows: Array<[string, string]> = []
  const add = (k: string, v: unknown) => { if (v !== null && v !== undefined && v !== '') rows.push([k, String(v)]) }
  add('Model', m.model || m.checkpoint)
  if (m.model && m.checkpoint && m.checkpoint !== m.model) add('Checkpoint', m.checkpoint)
  if (m.tool === 'music') {
    add('Style', m.prompt)
    add('Lyrics', m.instrumental ? 'Instrumental' : m.lyrics ? m.lyrics.split('\n').filter(Boolean).length + ' lines' : null)
    add('Length', m.seconds ? m.seconds + ' s' : null)
    add('Engine', m.modelId === 'music-yue2' ? 'YuE2' : null)
  } else {
    add('Prompt', m.prompt)
    add('Negative', m.negative)
  }
  add('Changed from', m.editOf?.filename)
  add('Seed', m.seed)
  add('Steps', m.steps)
  add('CFG', m.cfg)
  add('Sampler', [m.sampler, m.scheduler].filter(Boolean).join(' / ') || null)
  add('Size', m.width && m.height ? `${m.width} x ${m.height}` : null)
  add('Ratio', m.aspectRatio || (m.composer && typeof m.composer.aspectRatio === 'string' ? m.composer.aspectRatio : null))
  add('Duration', m.duration ? m.duration + ' s' : m.composer && typeof m.composer.duration === 'number' ? m.composer.duration + ' s' : null)
  add('Read from', m.from === 'run' ? 'the saved run' : 'the settings saved inside the PNG')
  return rows
}

export interface RemixPin { modelId: string | null; label: string; engine: Record<string, unknown> }
export interface RemixPlan { page: 'higgsfield' | 'music'; to: 'creative' | 'music'; text: string; settings: Record<string, unknown> }

const ENGINE_KEYS = ['seed', 'negative', 'steps', 'cfg', 'sampler', 'scheduler'] as const

/** What Remix sends, or null when there is nothing to remix from. */
export function remixPlan(m: MadeWith | null): RemixPlan | null {
  if (!m || !m.ok || !m.from) return null
  // The words alone, without the picture they changed, would make something unrelated.
  if (m.editOf) return null
  if (m.tool === 'music') {
    // YuE2 is the one song engine, so a song from any engine remixes there.
    return { page: 'music', to: 'music', text: m.prompt || '', settings: { lyrics: m.lyrics || '', instrumental: !!m.instrumental, seconds: m.seconds ?? null, seed: m.seed ?? null } }
  }
  if (!m.prompt && m.seed == null) return null
  // A run of a known studio model restores every engine value; a bare PNG (model not in the studio) only
  // its seed and negative, since steps and sampler belong to the model that made it.
  const known = m.from === 'run' && !!m.modelId
  const engine: Record<string, unknown> = {}
  for (const k of ENGINE_KEYS) {
    if (!known && k !== 'seed' && k !== 'negative') continue
    const v = m[k]
    if (v !== null && v !== undefined && v !== '') engine[k] = v
  }
  return { page: 'higgsfield', to: 'creative', text: m.prompt || '', settings: { modelId: known ? m.modelId : null, composer: m.composer || null, engine, label: m.model || m.checkpoint || '' } }
}

/** The pinned values as one line, e.g. "seed 42, 20 steps, CFG 3". */
export function pinLine(p: RemixPin | null): string {
  if (!p) return ''
  const e = p.engine
  return [e.seed != null ? `seed ${e.seed}` : '', e.steps != null ? `${e.steps} steps` : '', e.cfg != null ? `CFG ${e.cfg}` : '', e.sampler ? String(e.sampler) : '', e.negative ? 'negative prompt' : ''].filter(Boolean).join(', ')
}

/** The engine values a run sends: the pin wins when it belongs to this model (or to any model, for a bare PNG's seed). */
export function withPin(modelId: string, settings: Record<string, unknown>, p: RemixPin | null): Record<string, unknown> {
  if (!p || (p.modelId !== null && p.modelId !== modelId)) return settings
  return { ...settings, ...p.engine }
}

// ---- the pin itself: one at a time, for this session ----
export const REMIX_PIN_EVENT = 'cc:remix-pin'
let pin: RemixPin | null = null
export function getRemixPin(): RemixPin | null { return pin }
export function setRemixPin(p: RemixPin | null): void {
  pin = p && Object.keys(p.engine).length ? p : null
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(REMIX_PIN_EVENT, { detail: pin }))
}

/** Best settings: this model's pinned look values go too, or they would still win over the dials. Seed and negative stay. */
export function unpinLook(modelId: string, keys: readonly string[]): void {
  if (!pin || pin.modelId !== modelId) return
  setRemixPin({ ...pin, engine: Object.fromEntries(Object.entries(pin.engine).filter(([k]) => !keys.includes(k))) })
}

/** The Avoid words of a prompt just put in the box, kept for its runs like a remix's. Without any, the ones an earlier prompt or remix left go. */
export function pinAvoid(model: { id: string; label: string }, negative: string): void {
  const mine = pin && (pin.modelId === null || pin.modelId === model.id) ? pin : null
  const { negative: before, ...rest } = mine?.engine ?? {}
  if (negative) setRemixPin({ modelId: model.id, label: model.label, engine: { ...rest, negative } })
  else if (mine && before !== undefined) setRemixPin({ ...mine, engine: rest })
}

type Field = { type: 'enum'; values: readonly string[] } | { type: 'range'; min: number; max: number } | { type: string }
/** Only the saved dials this model's composer accepts, each checked on its own. A saved run may carry
 *  engine-side values (e.g. 30 steps where the composer allows 4 to 8); those stay out of the composer
 *  and still reach the engine through the pin. */
export function acceptedDials(fields: Record<string, Field>, raw: Record<string, unknown> | null | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(raw || {})) {
    const f = fields[k]
    if (!f) continue
    if (f.type === 'enum' && typeof v === 'string' && (f as { values: readonly string[] }).values.includes(v)) out[k] = v
    else if (f.type === 'range' && typeof v === 'number' && v >= (f as { min: number }).min && v <= (f as { max: number }).max) out[k] = v
    else if (f.type === 'boolean' && typeof v === 'boolean') out[k] = v
  }
  return out
}
