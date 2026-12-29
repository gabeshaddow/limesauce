'use strict';
// Auto-title safety (DIRECTIVE-PRODUCTION-HARDENING Phase 5). One shared word list (config/title-safety-words.json)
// for every auto-written title and hook: Clips (OpenShorts titles and the local 27B rewrite), yt-pack titles,
// Post captions and Faceless titles. Lyrics inside a clip and the swear masking in burned captions are never
// touched: this only checks the text Mission Control writes ON TOP of a video.
//
// Matching, no paid service: lower case, accents and look-alike letters folded, leetspeak (0 o, 1 i/l, 3 e,
// 4 a, 5 s, 7 t, @ a, $ s, ! i), repeated letters (fuuuck), masked letters (f*ck, n****), spaced letters
// (f u c k, f.u.c.k) and compounds (prefix and inside lists). Whole-token matching keeps "class", "Scunthorpe",
// "cocktail" and "raccoon" clean.
const fs = require('node:fs');
const path = require('node:path');

const LIST_FILE = path.join(__dirname, 'config', 'title-safety-words.json');
const LEET = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '8': 'b', '9': 'g', '@': 'a', '$': 's', '!': 'i', '|': 'i', '+': 't', '€': 'e' };
// Cyrillic and Greek look-alikes that slip past a plain a-z check.
const HOMO = { 'а': 'a', 'е': 'e', 'о': 'o', 'р': 'p', 'с': 'c', 'у': 'y', 'х': 'x', 'і': 'i', 'ј': 'j', 'к': 'k', 'м': 'm', 'т': 't', 'в': 'b', 'н': 'h', 'α': 'a', 'ο': 'o', 'ι': 'i', 'κ': 'k', 'ν': 'v' };
const MASK = /[*#%]/;
const fold = (s) => s.replace(/(.)\1+/g, '$1');

let cached = null;
function loadList(file = LIST_FILE) {
  if (file === LIST_FILE && cached) return cached;
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const out = { words: new Map(), prefixes: [], inside: [], byLen: new Map(), folded: new Map() };
  for (const category of ['slur', 'explicit']) {
    const c = raw[category] || {};
    for (const w of c.words || []) {
      const k = String(w).toLowerCase(); if (!out.words.has(k)) out.words.set(k, category);
      if (!out.byLen.has(k.length)) out.byLen.set(k.length, []); out.byLen.get(k.length).push(k);
      const f = fold(k); if (!out.folded.has(f)) out.folded.set(f, { word: k, category });
    }
    for (const p of c.prefixes || []) out.prefixes.push({ p: String(p).toLowerCase(), category });
    for (const p of c.inside || []) out.inside.push({ p: String(p).toLowerCase(), category });
  }
  if (file === LIST_FILE) cached = out;
  return out;
}

/** Base fold: lower case, accents off, look-alike letters to a-z. Keeps leet symbols for the next step. */
function baseFold(text) {
  return Array.from(String(text || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()).map((ch) => HOMO[ch] || ch).join('');
}
const hasLetter = (t) => /[a-z]/.test(t);
/** Leet variants of one token (1 can be i or l). Tokens with no letter at all (100, 2024) stay as they are. */
function leetVariants(t) {
  if (!hasLetter(t)) return [t];
  const a = Array.from(t).map((ch) => LEET[ch] || ch).join('');
  const b = Array.from(t).map((ch) => (ch === '1' ? 'l' : LEET[ch] || ch)).join('');
  return a === b ? [a] : [a, b];
}

/** Tokens with their spans in the original text. Runs of single letters (f u c k, f.u.c.k) are joined. */
function tokenize(text) {
  const src = baseFold(text);
  const toks = [];
  const re = /[a-z0-9*#%@$!|+€]+/g; let m;
  while ((m = re.exec(src))) {
    let s = m.index, v = m[0];
    // Edge punctuation that is not a letter in disguise: a trailing ! or a leading # (hashtag).
    if (/[a-z0-9][!|]+$/.test(v)) v = v.replace(/[!|]+$/, '');
    while (v.length > 1 && v[0] === '#') { v = v.slice(1); s++; }
    toks.push({ t: v, start: s, end: s + v.length });
  }
  const out = [];
  for (let i = 0; i < toks.length; i++) {
    if (toks[i].t.length === 1 && /[a-z@$!0-9*]/.test(toks[i].t)) {
      let j = i; while (j + 1 < toks.length && toks[j + 1].t.length === 1 && toks[j + 1].start - toks[j].end <= 2) j++;
      if (j - i >= 2) { out.push({ t: toks.slice(i, j + 1).map((x) => x.t).join(''), start: toks[i].start, end: toks[j].end, spaced: true }); i = j; continue; }
    }
    out.push(toks[i]);
  }
  return out;
}

/** One token against the list: { word, category, how } or null. */
function matchToken(raw, L) {
  for (const t of leetVariants(raw)) {
    if (MASK.test(t)) {
      // Masked letters: each * # % stands for one letter; needs a real first letter and a second real letter or two masks.
      if (!/^[a-z]/.test(t) || ((t.match(/[a-z]/g) || []).length < 2 && (t.match(/[*#%]/g) || []).length < 2)) continue;
      const re = new RegExp('^' + t.replace(/[*#%]/g, '[a-z]') + '$');
      for (const w of L.byLen.get(t.length) || []) if (re.test(w)) return { word: w, category: L.words.get(w), how: 'masked' };
      continue;
    }
    if (L.words.has(t)) return { word: t, category: L.words.get(t), how: 'word' };
    // Stretched letters: fold every run only for whole words longer than the list word (coon never matches con);
    // runs of 3 or more cut to 1 and to 2 letters for prefixes and compounds (night never matches nigg).
    const hit = L.folded.get(fold(t));
    if (hit && t.length > hit.word.length) return { word: hit.word, category: hit.category, how: 'repeats' };
    const vs = [...new Set([t, t.replace(/(.)\1{2,}/g, '$1'), t.replace(/(.)\1{2,}/g, '$1$1')])];
    for (const v of vs.slice(1)) if (L.words.has(v)) return { word: v, category: L.words.get(v), how: 'repeats' };
    for (const x of L.prefixes) if (vs.some((v) => v.startsWith(x.p))) return { word: x.p, category: x.category, how: 'prefix' };
    for (const x of L.inside) if (vs.some((v) => v.includes(x.p))) return { word: x.p, category: x.category, how: 'inside' };
  }
  return null;
}

/** Check one text. { ok, flags: [{ word, category, how, text, start, end }] } */
function check(text, { list = null } = {}) {
  const L = list || loadList();
  const flags = [];
  for (const tok of tokenize(text)) {
    const m = matchToken(tok.t, L);
    if (m) flags.push({ ...m, how: tok.spaced ? 'spaced' : m.how, text: String(text).slice(tok.start, tok.end), start: tok.start, end: tok.end });
  }
  return { ok: flags.length === 0, flags };
}
const isSafe = (text, o) => check(text, o).ok;

/** For reports: first letter then stars (never print a slur in a doc). */
const mask = (word) => { const w = String(word || ''); return w ? w[0] + '*'.repeat(Math.max(1, w.length - 1)) : ''; };
/** A text with every flagged word masked, for before/after tables. */
function maskText(text, o) {
  const r = check(text, o); let s = String(text || '');
  for (const f of [...r.flags].sort((a, b) => b.start - a.start)) s = s.slice(0, f.start) + mask(s.slice(f.start, f.end)) + s.slice(f.end);
  return s;
}

/** Remove flagged words and tidy the gaps. '' when fewer than `minWords` words are left. */
function scrub(text, { minWords = 3, list = null } = {}) {
  const r = check(text, { list }); if (r.ok) return String(text || '').trim();
  let s = String(text || '');
  for (const f of [...r.flags].sort((a, b) => b.start - a.start)) s = s.slice(0, f.start) + s.slice(f.end);
  s = s.replace(/\s+([,.!?'’])/g, '$1').replace(/(^|\s)[,.;:]+(?=\s|$)/g, '$1').replace(/\b(a|an|the)\s+([.!?]|$)/gi, '$2').replace(/\s{2,}/g, ' ').replace(/^[\s,.;:!?-]+/, '').trim();
  const words = s.split(/\s+/).filter((w) => /[a-z0-9]/i.test(w));
  return words.length >= minWords ? s : '';
}

const firstSentence = (s) => {
  const t = String(s || '').replace(/(^|\s)#[\p{L}\p{N}_]+/gu, ' ').replace(/https?:\S+/g, ' ').replace(/\s+/g, ' ').trim();
  const m = t.match(/^(.{8,140}?[.!?])(\s|$)/); return (m ? m[1] : t.slice(0, 120)).trim();
};

/**
 * Pick the best safe text from candidates ordered best first. Safe candidates win in order; when every one is
 * flagged, the first candidate that still reads after scrubbing its flagged words. Never returns flagged text.
 * -> { text, index, fellBack, scrubbed, flagged: [{ index, words }] }
 */
function pickSafe(candidates, { max = 120, minWords = 3, list = null } = {}) {
  const cands = (candidates || []).map((c) => String(c || '').trim()).filter(Boolean);
  const flagged = [];
  for (let i = 0; i < cands.length; i++) {
    const r = check(cands[i], { list });
    if (r.ok) return { text: cands[i].slice(0, max), index: i, fellBack: i > 0, scrubbed: false, flagged };
    flagged.push({ index: i, words: r.flags.map((f) => f.word), categories: [...new Set(r.flags.map((f) => f.category))] });
  }
  for (let i = 0; i < cands.length; i++) {
    const s = scrub(cands[i], { minWords, list });
    if (s && isSafe(s, { list })) return { text: s.slice(0, max), index: i, fellBack: true, scrubbed: true, flagged };
  }
  return { text: '', index: -1, fellBack: true, scrubbed: false, flagged };
}

/**
 * Clip copy (title + hook): the model's or OpenShorts' copy, with alternatives as the next-best candidates,
 * then the other field and the first sentence of the descriptions and the 'why'. Descriptions are reported,
 * not changed (they may quote lyrics). -> { title, hook, safety }
 */
function safeClipCopy(copy = {}, { altTitles = [], altHooks = [], at = new Date().toISOString() } = {}) {
  const extra = [copy.tiktok, copy.instagram, copy.why].map(firstSentence).filter((s) => s && s.split(/\s+/).length >= 3);
  const t = pickSafe([copy.title, ...altTitles, copy.hook, ...altHooks, ...extra], { max: 100 });
  const h = pickSafe([copy.hook, ...altHooks, copy.title, ...altTitles, ...extra], { max: 120 });
  const descFlags = ['tiktok', 'instagram'].filter((k) => copy[k] && !isSafe(copy[k]));
  const changed = (t.text || '') !== String(copy.title || '').trim() || (h.text || '') !== String(copy.hook || '').trim();
  const safety = {
    checkedAt: at, changed,
    flagged: [...new Set([...t.flagged, ...h.flagged].flatMap((f) => f.words))].map(mask),
    title: { fellBack: !!(t.fellBack && copy.title), scrubbed: t.scrubbed, from: t.index },
    hook: { fellBack: !!(h.fellBack && copy.hook), scrubbed: h.scrubbed, from: h.index },
    ...(changed ? { original: { title: copy.title || '', hook: copy.hook || '' } } : {}),
    ...(descFlags.length ? { descriptionsFlagged: descFlags } : {}),
  };
  return { title: t.text, hook: h.text, safety };
}

/** Manual text from the owner. Flagged text needs allowFlagged; the warning always says what was flagged. */
function manual(text, { allowFlagged = false } = {}) {
  const r = check(text);
  if (r.ok) return { ok: true, text: String(text || ''), override: false };
  const words = [...new Set(r.flags.map((f) => mask(f.word)))].join(', ');
  const warning = `This has a flagged word (${words}). Titles and hooks with slurs or explicit words can lose reach, ads and age gate the video.`;
  if (!allowFlagged) return { ok: false, flagged: true, error: warning + ' Use it anyway to keep it.', warning };
  return { ok: true, text: String(text || ''), override: true, warning };
}

module.exports = { check, isSafe, scrub, pickSafe, safeClipCopy, manual, mask, maskText, tokenize, loadList, firstSentence, LIST_FILE };
