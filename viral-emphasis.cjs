'use strict';
// Emphasis detection: marks the punch words that the zooms, caption pops and SFX key off.
// Signals: numbers and money, strong words, names (capitalised mid-sentence), word length, loudness
// of the word vs the clip (audio energy), and optional marks from the local 27B.

const STRONG = new Set(['never', 'always', 'nobody', 'everybody', 'everyone', 'secret', 'truth', 'mistake', 'biggest', 'worst', 'best', 'only', 'million', 'millions', 'billion', 'crazy', 'insane', 'wrong', 'lie', 'money', 'broke', 'rich', 'free', 'first', 'last', 'real', 'wild', 'stop', 'dead', 'die', 'love', 'hate', 'fire', 'hit', 'number', 'one', 'zero', 'hundred', 'thousand', 'double', 'triple', 'every', 'whole', 'huge', 'massive', 'impossible', 'guaranteed', 'fastest', 'easiest', 'hardest']);
const STOP = new Set(['the', 'a', 'an', 'and', 'or', 'but', 'so', 'to', 'of', 'in', 'on', 'at', 'for', 'with', 'is', 'it', 'i', 'you', 'he', 'she', 'we', 'they', 'my', 'your', 'that', 'this', 'was', 'are', 'be', 'do', 'just', 'like', 'um', 'uh']);
const clean = (w) => String(w || '').replace(/^[^\w$]+|[^\w%]+$/g, '');

/** Score each word 0..1. energyAt(t) optional: dB at time t; llmWords: Set of lowercase words/phrases. */
function scoreWords(words, { energyAt = null, llmWords = null } = {}) {
  const ws = words || [];
  const energies = energyAt ? ws.map(w => energyAt((w.s + w.e) / 2)) : null;
  const eMed = energies ? [...energies].filter(Number.isFinite).sort((a, b) => a - b)[energies.length >> 1] : null;
  return ws.map((w, i) => {
    const c = clean(w.w); const lc = c.toLowerCase();
    if (!c || STOP.has(lc)) return { ...w, score: 0, why: [] };
    let s = 0; const why = [];
    if (/[\d$%]/.test(c) || /^(one|two|three|four|five|ten|hundred|thousand|million|billion)$/.test(lc)) { s += 0.45; why.push('number'); }
    if (STRONG.has(lc)) { s += 0.3; why.push('strong'); }
    const prev = ws[i - 1];
    if (/^[A-Z][a-z]/.test(c) && prev && !/[.?!]$/.test(prev.w) && lc !== 'i') { s += 0.25; why.push('name'); }
    if (c.length >= 7) s += 0.1;
    if (/!$/.test(w.w)) { s += 0.15; why.push('exclaim'); }
    if (energies && Number.isFinite(energies[i]) && eMed != null && energies[i] - eMed >= 4) { s += 0.2; why.push('loud'); }
    if (llmWords && (llmWords.has(lc) || [...llmWords].some(p => p.includes(' ') && p.split(' ').includes(lc)))) { s += 0.45; why.push('model'); }
    return { ...w, score: Math.min(1, Math.round(s * 100) / 100), why };
  });
}

/**
 * Pick emphasis marks: the best words at a target rate (per 10 s), at least minGap seconds apart.
 * Returns [{ t, s, e, w, score, why }] in time order.
 */
function pickMarks(scored, { per10s = 1.5, minGap = 1.6, minScore = 0.25, duration = null } = {}) {
  const dur = duration || (scored.length ? scored[scored.length - 1].e : 0);
  const want = Math.max(1, Math.round(dur / 10 * per10s));
  const out = [];
  for (const pass of [minScore, 0.05]) {
    for (const w of scored.filter(x => x.score >= pass).sort((a, b) => b.score - a.score || a.s - b.s)) {
      if (out.length >= want) break;
      if (out.every(m => Math.abs(m.s - w.s) >= minGap)) out.push({ t: w.s, s: w.s, e: w.e, w: clean(w.w), score: w.score, why: w.why });
    }
  }
  return out.sort((a, b) => a.t - b.t);
}

function llmPrompt(text) {
  return 'From this short video transcript, list the 3 to 8 single words that deserve on-screen emphasis (numbers, strong claims, punchlines, names). Reply only JSON {"words":["..."]}.\n' + String(text).slice(0, 4000);
}
function parseLlmWords(text) {
  try { const j = JSON.parse(String(text).slice(String(text).indexOf('{'), String(text).lastIndexOf('}') + 1)); return new Set((j.words || []).map(x => String(x).toLowerCase().replace(/[^\w$% ]/g, '').trim()).filter(Boolean)); } catch { return new Set(); }
}

module.exports = { scoreWords, pickMarks, llmPrompt, parseLlmWords, STRONG };
