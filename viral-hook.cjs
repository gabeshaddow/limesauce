'use strict';
// Hook builder: split the transcript into sentences, score each as an opening line (local 27B when
// available, a transparent heuristic otherwise), and plan a cold open when the best line is not already
// at the start. Also trims opening dead air so speech starts inside the preset's target.

const { maskWord } = require('./viral-captions.cjs');
const PROFANE = /\b(n[i1]gg|fuck|shit|bitch)/i;
const STRONG = /\b(never|nobody|everyone|secret|truth|mistake|why|how|stop|biggest|worst|best|only|million|billion|crazy|insane|wrong|lie|lied|money|broke|rich|free|first|last|nobody|real|actually|wild|can't|won't|don't)\b/i;
const HOOKY_START = /^(this|here'?s|the reason|if you|you|nobody|i (was|got|made|lost|never)|stop|why|how|what)\b/i;

/** Sentences from timed words: end at . ? ! or a pause over 0.7 s, max 30 words. */
function sentences(words) {
  const out = [];
  let cur = [];
  const flush = () => { if (cur.length) out.push({ i0: words.indexOf(cur[0]), i1: words.indexOf(cur[cur.length - 1]), s: cur[0].s, e: cur[cur.length - 1].e, text: cur.map(w => w.w).join(' ').replace(/\s+([,.?!])/g, '$1').trim() }); cur = []; };
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    cur.push(w);
    const next = words[i + 1];
    if (/[.?!]["']?$/.test(w.w) || (next && next.s - w.e > 0.45) || cur.length >= 16) flush();
  }
  flush();
  return out;
}

/** 0-100 heuristic: short, punchy, a number or a strong word, a question, hooky first words. */
function heuristicScore(sen) {
  const n = sen.text.split(/\s+/).length;
  const dur = sen.e - sen.s;
  let s = 40;
  if (n >= 4 && n <= 16) s += 15; else if (n > 24) s -= 15; else if (n < 4) s -= 20;
  if (dur > 0 && dur <= 5) s += 5;
  if (/[\d$%]/.test(sen.text)) s += 12;
  if (STRONG.test(sen.text)) s += 12;
  if (/\?$/.test(sen.text)) s += 8;
  if (HOOKY_START.test(sen.text)) s += 8;
  if (/^(and|but|so|um|uh|like)\b/i.test(sen.text)) s -= 12;
  if (PROFANE.test(sen.text.split(/\s+/).slice(0, 2).join(' '))) s -= 20; // do not open on a slur or curse
  return Math.max(0, Math.min(100, s));
}

/** Prompt for the local model; it returns JSON scores per sentence index. */
function llmPrompt(sens) {
  return 'Score each line 0-100 as the FIRST line of a viral short video (stops the scroll, makes sense alone, creates curiosity). '
    + 'Reply only JSON like {"scores":[{"i":0,"score":80}]}.\n' + sens.map((s, i) => `${i}: ${s.text}`).join('\n');
}
function parseLlmScores(text, n) {
  try {
    const j = JSON.parse(String(text).slice(String(text).indexOf('{'), String(text).lastIndexOf('}') + 1));
    const out = new Array(n).fill(null);
    for (const x of j.scores || []) if (Number.isInteger(x.i) && x.i >= 0 && x.i < n && Number.isFinite(Number(x.score))) out[x.i] = Math.max(0, Math.min(100, Number(x.score)));
    return out;
  } catch { return new Array(n).fill(null); }
}

/**
 * Plan the opening. segs: kept segments (source time) from the pacing pass. Returns { hook, coldOpen,
 * segments (reordered when cold open), title }.
 * opts: { llmScores, coldOpen (bool), maxHookSeconds, minGain (score margin over the current opener) }
 */
function planHook(words, segs, { llmScores = null, coldOpen = true, maxHookSeconds = 4.5, minGain = 15, titleWords = 7 } = {}) {
  const sens = sentences(words || []);
  if (!sens.length) return { hook: null, coldOpen: false, segments: segs, title: null, sentences: [] };
  const scored = sens.map((s, i) => ({ ...s, idx: i, score: llmScores && llmScores[i] != null ? Math.round(llmScores[i] * 0.7 + heuristicScore(s) * 0.3) : heuristicScore(s) }));
  const first = scored[0];
  const pool = scored.filter(s => s.e - s.s <= maxHookSeconds && s.idx > 0 && s.e - s.s >= 0.8);
  const best = pool.sort((a, b) => b.score - a.score)[0];
  const title = (s) => { const w = s.text.replace(/[.?!]+$/, '').split(/\s+/).map(maskWord); return w.slice(0, titleWords).join(' ') + (w.length > titleWords ? '...' : ''); };
  // never open on (or title with) a slur or curse when a clean line exists
  const firstBad = PROFANE.test(first.text.split(/\s+/).slice(0, 3).join(' '));
  if (!coldOpen || !best || (!firstBad && best.score < first.score + minGain)) {
    const t = firstBad && best && !PROFANE.test(best.text) ? best : first;
    return { hook: t, coldOpen: false, segments: segs, title: title(t), sentences: scored };
  }
  // cold open: play the hook sentence first, then the clip from the top (the line plays again in context)
  const pre = 0.04, post = 0.12;
  const hookSeg = { start: Math.round((best.s - pre) * 1000) / 1000, end: Math.round((best.e + post) * 1000) / 1000, coldOpen: true };
  return { hook: best, coldOpen: true, segments: [hookSeg, ...segs], title: title(best), sentences: scored };
}

/** Trim dead air before the first word down to maxLeadIn seconds. */
function trimLeadIn(segs, words, maxLeadIn = 0.25) {
  if (!segs.length || !words || !words.length) return segs;
  const firstWord = words.find(w => w.s >= segs[0].start - 1e-6);
  if (!firstWord) return segs;
  const lead = firstWord.s - segs[0].start;
  if (lead <= maxLeadIn) return segs;
  return [{ ...segs[0], start: Math.round((firstWord.s - maxLeadIn) * 1000) / 1000 }, ...segs.slice(1)];
}

module.exports = { sentences, heuristicScore, llmPrompt, parseLlmScores, planHook, trimLeadIn };
