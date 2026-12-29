// Intent-aware prompt linter for the Create box. Same rules as the main-process prompt-lint.cjs:
// one rule set (config/prompt-lint.json, plus styleWords from config/model-presets.json), and both
// copies run the same cases (tests/fixtures/prompt-lint-cases.json) in their tests.
// Words in "Avoid:" / "Negative:" sections, after no / not / without / never in the same clause,
// in the negative prompt or in the model's trigger words do not count, and the prompt's own stated
// style (illustrated, anime, lo-fi, painted ... or photo words for photo models) wins.
import rules from '../../../config/prompt-lint.json' with { type: 'json' }

export type PromptLintRules = { negationScopes: string[]; negationCues: string[]; intent: { drawn: string[]; photo: string[] } }
export type StyleWords = { photo?: string[]; illustration?: string[] }
export type LintOptions = { triggers?: string[]; negative?: string; styleWords?: StyleWords; rules?: PromptLintRules }

const RULES = rules as PromptLintRules
const esc = (w: string) => String(w).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const wordRe = (w: string) => new RegExp(`(^|[^a-z0-9])${esc(String(w).toLowerCase())}(?=[^a-z0-9]|$)`)

/** The parts of a prompt that are asked for: negated scopes, negated clause tails and trigger words removed. */
export function positiveText(prompt: string, { triggers = [], rules: r = RULES }: { triggers?: string[]; rules?: PromptLintRules } = {}): string {
  let text = String(prompt || '').toLowerCase()
  const tokens = ([] as string[]).concat(...(triggers || []).map((t) => String(t || '').toLowerCase().split(',')))
    .map((t) => t.trim()).filter((t) => t.length > 1).sort((a, b) => b.length - a.length)
  for (const t of tokens) text = text.replace(new RegExp(`(^|[^a-z0-9@])${esc(t)}(?=[^a-z0-9]|$)`, 'g'), '$1 ')
  const scopes = (r.negationScopes || []).slice().sort((a, b) => b.length - a.length).map(esc).join('|')
  if (scopes) text = text.replace(new RegExp(`(^|[^a-z0-9])(?:${scopes})\\s*:[^.!?\\n]*`, 'g'), '$1 ')
  const cues = (r.negationCues || []).slice().sort((a, b) => b.length - a.length).map(esc).join('|')
  const cueRe = cues ? new RegExp(`(^|[^a-z0-9])(?:${cues})(?=[^a-z0-9]|$)`) : null
  return text.split(/[,;:.!?\n()[\]]|\s+but\s+/).map((clause) => {
    if (!cueRe) return clause
    const m = cueRe.exec(clause)
    return m ? clause.slice(0, m.index) : clause
  }).join(' , ')
}

const hits = (text: string, list: string[] | undefined) => (list ?? []).filter((w) => wordRe(w).test(text))

/** A plain sentence when the prompt asks for the opposite look of the model, else null. */
export function lintStyle(prompt: string, style: string | null | undefined, o: LintOptions = {}): { words: string[]; message: string } | null {
  if (!style || !prompt) return null
  const r = o.rules ?? RULES
  const words = o.styleWords ?? {}
  const pos = positiveText(prompt, { triggers: o.triggers, rules: r })
  if (/anime|illustration|paint|cartoon/.test(style)) {
    const h = hits(pos, words.photo)
    if (!h.length || hits(pos, r.intent.drawn).length) return null
    return { words: h, message: `This model draws ${style.replace('-3d', ' (3D)')} art, but the prompt asks for a photo (${h.join(', ')}). Remove those words or pick a photo model.` }
  }
  if (style === 'photo') {
    const h = hits(pos, words.illustration)
    if (!h.length || hits(pos, r.intent.photo).length) return null
    return { words: h, message: `This model makes photos, but the prompt asks for drawn art (${h.join(', ')}). Remove those words or pick an illustration model.` }
  }
  return null
}
