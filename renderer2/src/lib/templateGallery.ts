// Create template gallery (redesign slice 7): pure helpers over the cc:templates gallery reply
// (template-launch.cjs). Templates are DATA (config/templates.json); nothing here names a template,
// so adding one needs no component change. Main owns validation and preview exposure; these helpers
// fail closed again on the renderer side and never substitute media.

export type TemplateIssue = { code: string; field: string | null; message: string }
export type TemplateProvenance = {
  recordId: string; source: 'civitai'; sha256: string; modelId: number; versionId: number
  creator: { username: string; sourceUrl: string } | null
  uploader: { username: string; sourceUrl: string } | null
  sourceUrl: string | null; fetchedAt: string | null
}
export type TemplatePreview =
  | { state: 'available'; type: 'image' | 'video'; url: string; stillUrl: string; level: string; preference: string; width?: number | null; height?: number | null; provenance: TemplateProvenance }
  | { state: 'none' | 'hidden' | 'unavailable' | 'first-run'; reason: string; why?: string | null; from?: string }
  /** The newest real output this template's own tool made (Library), labelled as the user's render. */
  | { state: 'own'; type: 'image' | 'video' | 'audio'; url: string; assetId: string | null; title: string; origin: string; at: string | null }
export type TemplateInputSpec = { name: string; type: string; source: boolean; label?: string; ask?: boolean }
export type GalleryTemplate = {
  id: string; name: string; task: string; summary: string; modelId: string | null
  target: { capabilityId: string; presetId?: string; engineId?: string; modelName?: string; recipeId?: string }
  requiredInputs: TemplateInputSpec[]; optionalInputs: TemplateInputSpec[]
  defaults: Record<string, unknown>; ready: boolean; issues: TemplateIssue[]
  /** Non-blocking facts from the fresh preflight (e.g. the local engine starts on launch). */
  notes?: string[]
  action: TemplateAction | null
  /** How the template runs (slice 8 task adapters): the Studio composer, an existing task workspace,
   *  the existing recipe launcher, or unusable (registry says nothing can run it). */
  mode?: 'studio' | 'workspace' | 'recipe' | 'unusable'
  preview: TemplatePreview
  /** Real facts only: hot = among the 3 most used here (3+ uses in 14 days); new = added from a template folder in the last 14 days; gpu = runs on the graphics card. */
  badges?: Array<'hot' | 'new' | 'gpu'>
}
export type TemplateAction =
  | { kind: 'use-template'; templateId: string; trigger: 'click' }
  | { kind: 'open-task'; templateId: string; capabilityId: string; page: string; trigger: 'click' }
  | { kind: 'open-recipe'; templateId: string; capabilityId: string; recipeId: string; trigger: 'click' }
/** Source-free task handoff from a fresh task preflight (template-launch.cjs prepareTask). */
export type TaskHandoff = {
  schemaVersion: 1; kind: 'task'; mode: 'workspace' | 'recipe'; templateId: string; task: string | null; capabilityId: string
  page: string | null; recipeId: string | null; defaults: Record<string, unknown>; sources: Record<string, { assetId: string; type: string }>; pending: string[]
}

export type GalleryView =
  | { status: 'ok'; ready: GalleryTemplate[]; blocked: GalleryTemplate[]; tasks: string[]; preference: string; documentVersion: number | null; omitted: number }
  | { status: 'error'; error: string }

const RANK: Record<string, number> = { safe: 1, soft: 2 }
const obj = (v: unknown): v is Record<string, any> => v !== null && typeof v === 'object' && !Array.isArray(v)

/** Exposable only when the rating is known and within the persisted ceiling (unknown ceiling = safe). */
export function levelAllowed(level: unknown, preference: unknown): boolean {
  const ceiling = typeof preference === 'string' && RANK[preference] ? preference : 'safe'
  return typeof level === 'string' && RANK[level] !== undefined && RANK[level] <= RANK[ceiling]
}

/** A card gets the one-click action only when main says ready AND the action is the matching click action with no issues. */
export function isLaunchable(t: GalleryTemplate): boolean {
  return t.ready === true && t.issues.length === 0 && obj(t.action) && t.action.kind === 'use-template' && t.action.templateId === t.id && t.action.trigger === 'click' && typeof t.modelId === 'string' && t.modelId.length > 0
}

/** A task-adapter card is clickable only when main says ready, no issues, and the action is a matching
 *  click action that opens a workspace page or the recipe launcher (never a generation by itself). */
export function isTaskLaunchable(t: GalleryTemplate): boolean {
  const a = t.action as Record<string, unknown> | null
  if (t.ready !== true || t.issues.length !== 0 || !obj(a) || a.templateId !== t.id || a.trigger !== 'click') return false
  if (a.kind === 'open-task') return t.mode === 'workspace' && typeof a.page === 'string' && a.page.length > 0 && a.capabilityId === t.target.capabilityId
  if (a.kind === 'open-recipe') return t.mode === 'recipe' && typeof a.recipeId === 'string' && a.recipeId === t.target.recipeId
  return false
}
export const isRunnable = (t: GalleryTemplate) => isLaunchable(t) || isTaskLaunchable(t)

function validTemplate(t: unknown): t is GalleryTemplate {
  return obj(t) && typeof t.id === 'string' && typeof t.name === 'string' && typeof t.task === 'string' && typeof t.summary === 'string'
    && Array.isArray(t.issues) && Array.isArray(t.requiredInputs) && Array.isArray(t.optionalInputs) && obj(t.defaults) && obj(t.target) && obj(t.preview)
}

/** Split the gallery reply: large visual cards only for validated templates, honest rows for the rest. */
export function parseGallery(reply: unknown): GalleryView {
  if (!obj(reply)) return { status: 'error', error: 'The template service did not answer.' }
  if (reply.locked) return { status: 'error', error: 'LimeSauce is locked. Unlock it to load templates.' }
  if (reply.ok !== true) return { status: 'error', error: typeof reply.error === 'string' && reply.error ? reply.error : 'Templates could not be loaded.' }
  const list = Array.isArray(reply.templates) ? reply.templates : []
  const ready: GalleryTemplate[] = [], blocked: GalleryTemplate[] = []
  for (const t of list) {
    if (!validTemplate(t)) continue
    ;(isRunnable(t) ? ready : blocked).push(t)
  }
  const tasks = [...new Set([...ready, ...blocked].map(t => t.task))]
  return { status: 'ok', ready, blocked, tasks, preference: typeof reply.preference === 'string' && RANK[reply.preference] ? reply.preference : 'safe', documentVersion: typeof reply.documentVersion === 'number' ? reply.documentVersion : null, omitted: Number(reply.omitted) || 0 }
}

export type CardMedia =
  | { kind: 'image'; src: string }
  | { kind: 'video'; still: string; src: string; play: boolean }
  | { kind: 'none'; reason: string }

/** What the card shows. Images show the creator image; video entries show the server still and play
 *  the muted loop only while hovered/focused, visible and with motion allowed. Anything else is an honest reason. */
export function cardMedia(p: TemplatePreview, o: { active: boolean; visible?: boolean; reducedMotion: boolean; preference: string }): CardMedia {
  if (p.state !== 'available') return { kind: 'none', reason: ('reason' in p && p.reason) || 'Preview unavailable.' }
  if (!levelAllowed(p.level, o.preference) || !levelAllowed(p.level, p.preference)) return { kind: 'none', reason: `Preview hidden by your preview preference (${RANK[o.preference] ? o.preference : 'safe'}).` }
  if (typeof p.stillUrl !== 'string' || !p.stillUrl) return { kind: 'none', reason: 'Preview unavailable: the example still is missing.' }
  if (p.type === 'image') return { kind: 'image', src: p.url || p.stillUrl }
  if (p.type === 'video' && typeof p.url === 'string' && p.url) return { kind: 'video', still: p.stillUrl, src: p.url, play: o.active && o.visible !== false && !o.reducedMotion }
  return { kind: 'none', reason: 'Preview unavailable: unsupported media type.' }
}

const INPUT_WORDS: Record<string, string> = { image: 'an image', video: 'a video', audio: 'an audio track', song: 'a song', prompt: 'a prompt', text: 'text' }
/** One-line reason a template is not launchable, from the validator's own issues. */
export function blockedReason(t: GalleryTemplate): string {
  const missing = t.issues.filter(i => i.code === 'MISSING_INPUT' && i.field).map(i => INPUT_WORDS[i.field as string] || i.field)
  if (missing.length) return `Needs ${[...new Set(missing)].join(' and ')} you select first.`
  const first = t.issues[0]
  if (first) return first.message || first.code
  return t.ready ? 'Template is not runnable from this gallery yet.' : 'Validator did not mark this template ready.'
}

/** Required/optional input hint for the card, in plain words. */
export function inputHint(t: GalleryTemplate): string {
  const req = t.requiredInputs.filter(i => i.source).map(i => i.label || INPUT_WORDS[i.name] || i.name)
  const opt = t.optionalInputs.filter(i => i.source).map(i => i.label || INPUT_WORDS[i.name] || i.name)
  if (req.length) return `Needs ${req.join(', ')}.`
  if (opt.length) return `Runs on defaults; optional ${opt.join(', ')} in the composer.`
  return 'Runs on its saved defaults.'
}

export function taskLabel(task: string): string {
  return task ? task.charAt(0).toUpperCase() + task.slice(1) : 'Other'
}

/** A studio preset template (ready or blocked). Figgsfield > Effects runs these; the Create gallery never lists them. */
export function isStudioTemplate(t: GalleryTemplate): boolean {
  return t.mode === 'studio' || t.action?.kind === 'use-template' || t.target?.capabilityId === 'studio.make'
}

/** Validate a fresh task preflight reply against the card that asked; partial or mismatched replies start nothing. */
export function taskFromPreflight(t: GalleryTemplate, reply: unknown): { ok: true; handoff: TaskHandoff } | { ok: false; error: string } {
  if (!obj(reply)) return { ok: false, error: 'The template check did not answer.' }
  if (reply.locked) return { ok: false, error: 'LimeSauce is locked.' }
  if (reply.ok !== true) {
    const issues = Array.isArray(reply.issues) ? reply.issues : []
    return { ok: false, error: (issues[0]?.message as string) || (typeof reply.error === 'string' && reply.error) || 'The task is not ready.' }
  }
  const h = reply.handoff
  const a = t.action
  if (!obj(h) || h.schemaVersion !== 1 || h.kind !== 'task' || h.templateId !== t.id || h.capabilityId !== t.target.capabilityId || !obj(h.defaults) || !obj(h.sources) || !Array.isArray(h.pending) || !a)
    return { ok: false, error: 'The task check returned an incomplete handoff; nothing was opened.' }
  if (a.kind === 'open-task' && (h.mode !== 'workspace' || h.page !== a.page)) return { ok: false, error: 'The task page changed; reload templates.' }
  if (a.kind === 'open-recipe' && (h.mode !== 'recipe' || h.recipeId !== a.recipeId)) return { ok: false, error: 'The recipe changed; reload templates.' }
  if (a.kind === 'use-template') return { ok: false, error: 'Studio templates launch in the composer.' }
  return { ok: true, handoff: h as unknown as TaskHandoff }
}

/** Existing page prefill channels (lib/handoff.ts) for a task's typed default. Only capabilities whose page
 *  already listens get a prefill; everything else just opens its page (the Pick step is there). */
const PREFILL: Record<string, { to: 'music'; field: string }> = {
  'music.make': { to: 'music', field: 'style' },
}
export type TaskStep =
  | { kind: 'prefill'; to: 'music'; text: string }
  | { kind: 'open-page'; page: string }
  | { kind: 'open-recipe'; recipeId: string; input: Record<string, unknown> }
/** What one click on a ready task card does, as data (tested): prefill + open page, or open the recipe
 *  launcher (estimate, then its own Start click). Never a generate/approve/publish step. */
export function taskSteps(h: TaskHandoff): TaskStep[] {
  if (h.mode === 'recipe' && h.recipeId) return [{ kind: 'open-recipe', recipeId: h.recipeId, input: { ...h.defaults } }]
  const steps: TaskStep[] = []
  const p = PREFILL[h.capabilityId]
  const text = p ? h.defaults[p.field] : undefined
  if (p && typeof text === 'string' && text.trim()) steps.push({ kind: 'prefill', to: p.to, text })
  if (h.page) steps.push({ kind: 'open-page', page: h.page })
  return steps
}
