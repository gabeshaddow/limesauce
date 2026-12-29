'use strict';
// Intent-aware prompt linter (Phase 0 hardening, issue c). Main-process copy of the rules in
// config/prompt-lint.json; the Create box runs renderer2/src/lib/promptLint.ts on the same rule set,
// and both must pass the same cases (tests/fixtures/prompt-lint-cases.json).
//
// A warning needs the conflicting word to be meant: words inside an "Avoid:" / "Negative:" section,
// after a "no / not / without / never" in the same clause, in the negative prompt, or inside the
// model's own trigger words do not count. And the prompt's own stated style wins: an anime model
// with a prompt that says "illustrated lo-fi anime-style" is not asked for a photo, whatever photo
// words appear elsewhere. Same the other way for photo models.
const RULES = require('./config/prompt-lint.json');

const esc = (w) => String(w).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wordRe = (w) => new RegExp(`(^|[^a-z0-9])${esc(String(w).toLowerCase())}(?=[^a-z0-9]|$)`);

/** The parts of a prompt that are asked for: negated scopes, negated clause tails and trigger words removed. */
function positiveText(prompt, { triggers = [], rules = RULES } = {}) {
  let text = String(prompt || '').toLowerCase();
  // The model's own trigger words are put there by the app, not the writer's stated style.
  const tokens = [].concat(...(triggers || []).map((t) => String(t || '').toLowerCase().split(',')))
    .map((t) => t.trim()).filter((t) => t.length > 1).sort((a, b) => b.length - a.length);
  for (const t of tokens) text = text.replace(new RegExp(`(^|[^a-z0-9@])${esc(t)}(?=[^a-z0-9]|$)`, 'g'), '$1 ');
  // "Avoid: a, b and c." drops the rest of that sentence or line.
  const scopes = (rules.negationScopes || []).slice().sort((a, b) => b.length - a.length).map(esc).join('|');
  if (scopes) text = text.replace(new RegExp(`(^|[^a-z0-9])(?:${scopes})\\s*:[^.!?\\n]*`, 'g'), '$1 ');
  // In each clause, everything after a negation cue is negated ("no people, no photorealism").
  const cues = (rules.negationCues || []).slice().sort((a, b) => b.length - a.length).map(esc).join('|');
  const cueRe = cues ? new RegExp(`(^|[^a-z0-9])(?:${cues})(?=[^a-z0-9]|$)`) : null;
  return text.split(/[,;:.!?\n()[\]]|\s+but\s+/).map((clause) => {
    if (!cueRe) return clause;
    const m = cueRe.exec(clause);
    return m ? clause.slice(0, m.index) : clause;
  }).join(' , ');
}

const hits = (text, list) => (list || []).filter((w) => wordRe(w).test(text));

/**
 * { words, message } when the prompt asks for the opposite look of the model, else null.
 * style: the model's look (anime, illustration, paint, cartoon, anime-3d, photo).
 * o: { triggers: the model's trigger words, negative: the negative prompt (never linted), styleWords, rules }.
 */
function styleConflict(prompt, style, o = {}) {
  if (!style || !prompt) return null;
  const rules = o.rules || RULES;
  const words = o.styleWords || {};
  const pos = positiveText(prompt, { triggers: o.triggers, rules });
  if (/anime|illustration|paint|cartoon/.test(style)) {
    const h = hits(pos, words.photo);
    if (!h.length || hits(pos, rules.intent.drawn).length) return null;
    return { words: h, message: `This model draws ${style.replace('-3d', ' (3D)')} art, but the prompt asks for a photo (${h.join(', ')}). Remove those words or pick a photo model.` };
  }
  if (style === 'photo') {
    const h = hits(pos, words.illustration);
    if (!h.length || hits(pos, rules.intent.photo).length) return null;
    return { words: h, message: `This model makes photos, but the prompt asks for drawn art (${h.join(', ')}). Remove those words or pick an illustration model.` };
  }
  return null;
}

module.exports = { styleConflict, positiveText, RULES };
