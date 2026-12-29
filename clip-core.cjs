'use strict';
// Clipper, the pure part: turning a transcript with word times into candidate clips, the score
// and its plain-word reason, the trim that snaps to word edges, the reframe for each shape, the
// burned-in captions and the exact ffmpeg arguments. Nothing here touches the disk or starts a
// program, so every rule is unit tested (tests/clip-core.test.cjs). clipper.cjs runs the plans.
//
// Scores are honest about where they come from: "energy" is measured from the real audio and the
// real pace of the words; "hook" and "complete thought" are rules over the real words, or the
// local model's reading of them when one is running. The page says which.
const path = require('node:path');
const LK = require('./clip-looks.cjs');
const SC = require('./shrink-core.cjs');
const { parseLoudnorm, loudnormFilter } = require('./viral-sfx.cjs');

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const r3 = (x) => Math.round(num(x) * 1000) / 1000;
const r2 = (x) => Math.round(num(x) * 100) / 100;
const even = (n) => Math.max(2, Math.round(num(n) / 2) * 2);
/** Terms added up for an ffmpeg expression. ffmpeg gives up on about a hundred in a row, so a long list goes in halves. */
const addUp = (terms) => (terms.length <= 40 ? terms.join('+') : `(${addUp(terms.slice(0, terms.length >> 1))})+(${addUp(terms.slice(terms.length >> 1))})`);

// ---------- limits and choices ----------
const LIMITS = { minSeconds: [5, 120], maxSeconds: [10, 180], count: [1, 30], clip: [1, 600] };
const DEFAULT_FIND = { minSeconds: 20, maxSeconds: 60, count: 8 };
const ASPECTS = {
  '9:16': { w: 1080, h: 1920, label: 'Tall 9:16', hint: 'TikTok, Reels, Shorts' },
  '1:1': { w: 1080, h: 1080, label: 'Square 1:1', hint: 'Feed posts' },
  '16:9': { w: 1920, h: 1080, label: 'Wide 16:9', hint: 'YouTube, keep it wide' },
};
// How the video sits in the shape. face = the frame stays on the speaker, fit = the whole picture on a soft copy of
// itself, stack = two people one above the other, cam = the face over the screen or game, square = a square on blur.
const REFRAMES = ['face', 'fit', 'stack', 'cam', 'square', 'manual', 'center'];
const CAPTION_IDS = LK.LOOK_IDS;
const QUALITIES = { high: { label: 'High', q: 19 }, standard: { label: 'Standard', q: 23 }, small: { label: 'Small file', q: 27 } };
const DEFAULT_EDIT = { aspect: '9:16', reframe: 'center', cx: 0.5, cy: 0.5, zoom: 1, b: null, captions: 'pop', highlight: true, color: null, capSize: 'm', capY: null, title: '', showTitle: false, titleLook: 'white', titleFor: 'all', cut: false };
const DEFAULT_EXPORT = { quality: 'standard', encoder: 'hardware' };

// ---------- words and sentences ----------
/** Words in order with real numbers; anything that is not a word with a time is dropped. */
function cleanWords(words) {
  const out = [];
  for (const w of Array.isArray(words) ? words : []) {
    const t = String((w && (w.w != null ? w.w : w.word)) || '').trim();
    const s = Number(w && w.s), e = Number(w && w.e);
    if (!t || !Number.isFinite(s) || !Number.isFinite(e)) continue;
    out.push({ w: t, s: r2(Math.max(0, s)), e: r2(Math.max(s + 0.02, e)) });
  }
  return out.sort((a, b) => a.s - b.s);
}

const ENDS = /[.?!]["')\]]?$/;
/** Sentences as word index ranges: broken on a full stop, a long pause, or after too many words. */
function sentences(words, { maxGap = 0.8, maxWords = 45 } = {}) {
  const out = [];
  let i0 = 0;
  const push = (i1, clean) => { out.push({ i0, i1, start: words[i0].s, end: words[i1].e, clean }); i0 = i1 + 1; };
  for (let i = 0; i < words.length; i++) {
    const last = i === words.length - 1;
    const punct = ENDS.test(words[i].w);
    const gap = last ? Infinity : words[i + 1].s - words[i].e;
    if (punct || gap > maxGap || i - i0 + 1 >= maxWords || last) push(i, punct);
  }
  return out;
}
const textOf = (words, i0, i1) => words.slice(i0, i1 + 1).map((w) => w.w).join(' ');

// ---------- loudness ----------
/** Loudness facts of the whole file: the hops that have sound in them, sorted, for percentiles. */
function loudStats(loud) {
  const db = loud && Array.isArray(loud.db) ? loud.db.map(Number).filter(Number.isFinite) : [];
  if (db.length < 4 || !(num(loud.hop) > 0)) return null;
  const voiced = db.filter((d) => d > -50).sort((a, b) => a - b);
  return voiced.length >= 4 ? { hop: Number(loud.hop), db, voiced } : null;
}
function loudIn(stats, a, b) {
  if (!stats) return null;
  const i0 = Math.max(0, Math.floor(a / stats.hop)), i1 = Math.min(stats.db.length, Math.ceil(b / stats.hop));
  const part = stats.db.slice(i0, i1).filter((d) => d > -50);
  if (!part.length) return null;
  const mean = part.reduce((x, y) => x + y, 0) / part.length;
  const sd = Math.sqrt(part.reduce((x, y) => x + (y - mean) ** 2, 0) / part.length);
  // share of the file's sounding half-seconds that are quieter than this part
  let lo = 0, hi = stats.voiced.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (stats.voiced[m] < mean) lo = m + 1; else hi = m; }
  return { mean, sd, pct: lo / stats.voiced.length };
}
/**
 * How this part's loudness compares with every other part of the same length. Comparing a long part's average
 * with single half seconds always lands in the middle, which used to call every clip calm. null when the file
 * is too short to hold other parts to compare with.
 */
function loudRank(stats, a, b) {
  const here = loudIn(stats, a, b);
  if (!here) return null;
  const n = Math.max(1, Math.round((b - a) / stats.hop)), total = stats.db.length;
  if (total < n * 1.6) return { ...here, pct: 0.5, alone: true };
  if (!stats.sums) { const v = [0], c = [0]; for (const d of stats.db) { v.push(v[v.length - 1] + (d > -50 ? d : 0)); c.push(c[c.length - 1] + (d > -50 ? 1 : 0)); } stats.sums = { v, c }; }
  const { v, c } = stats.sums, step = Math.max(1, Math.floor(n / 6));
  let below = 0, all = 0;
  for (let i = 0; i + n <= total; i += step) { const k = c[i + n] - c[i]; if (k < n * 0.2) continue; all++; const m = (v[i + n] - v[i]) / k; if (m < here.mean - 0.05) below++; else if (m <= here.mean + 0.05) below += 0.5; }
  return all > 1 ? { ...here, pct: below / all } : { ...here, pct: 0.5, alone: true };
}

// ---------- the rules behind each score ----------
const OPENERS = [
  /^(here'?s|here is|this is|that'?s|that is) (why|how|what|the|where|one|a|my)\b/, /^(why|how|what|when|who|where)\b/,
  /^the (biggest|secret|truth|problem|reason|one thing|first|worst|best|hardest|real|only|main)\b/,
  /^(nobody|no one|everyone|everybody|most people|a lot of people)\b/, /^(stop|never|don'?t|imagine|listen|look|remember)\b/,
  /^(if you|when you|you (need|have|should|can|will|won'?t|don'?t|are|were|know))\b/,
  /^i (was|had|just|never|used to|thought|remember|learned|realized|realised|made|lost|quit|spent)\b/,
  /^(let me tell you|i'?ll tell you|the thing is|here'?s the thing|the truth is|my (biggest|first|best|worst))\b/,
];
/** Words that make people stop: a promise, a mistake, money, a fight, a fear. */
const STRONG = /\b(secret|mistakes?|truth|lie|lied|lies|never|worst|best|wrong|nobody|everyone|lost|quit|broke|broken|money|rich|free|crazy|insane|hate|hated|love|afraid|scared|died|dead|fired|failed|fail|stop|stopped|changed?|biggest|hardest|easiest|impossible|weird|problem|proof|regret|million|thousand)\b/;
/** Hellos, goodbyes and adverts. Nobody shares these. */
const CHATTER = /\b(thanks? (you )?(so much )?for (watching|listening|joining|having)|(hit|smash) (the|that) (like|bell)|like and subscribe|subscribe|see you (next|in the next|on the next)|welcome (back )?to|today'?s (sponsor|episode)|sponsor(ed)? (by|of)|brought to you by|link in (the|my) (bio|description)|use code|promo code)\b/;
const WEAK_START = /^(and|so|but|or|because|which|that|then|also|um|uh|like|well|yeah|right|okay|ok|i mean|you know)\b/;
const DANGLING = /^(and|but|or|so|because|the|a|an|to|of|with|for|in|on|at|that|which|if|when|is|are|was|my|your|their|our)$/;
/** The talk goes somewhere else here. A clip that runs on past such a line is two half clips. */
const TURN = /^(now (a (quick |short )?(word|note)|let'?s|on to|for the|back to)|moving on|before we (go|move|continue|get)|next (up|question)|one (last|more|final) (question|thing)|let'?s (move|talk about|turn|switch|get (back )?to)|another question)\b/;
const bare = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').replace(/\s+/g, ' ').trim();

/** The facts and the 0 to 100 hook score of a clip that starts at sentence index si. */
function hookFacts(words, sents, si) {
  const s = sents[si], prev = sents[si - 1] || null;
  const first = bare(textOf(words, s.i0, s.i1));
  // only the first sentence counts as the opening: a number three sentences in is not a hook
  const lead = bare(textOf(words, s.i0, Math.min(s.i1, s.i0 + 14)));
  const f = {
    opener: OPENERS.some((re) => re.test(first)),
    question: /\?/.test(words.slice(s.i0, s.i1 + 1).map((w) => w.w).join(' ')),
    number: /\b\d[\d,.]*\b|\b(one|two|three|four|five|ten|hundred|thousand|million|billion|percent)\b/.test(lead),
    you: /\b(you|your|you're|you'll)\b/.test(lead),
    strong: STRONG.test(lead),
    chatter: CHATTER.test(first),
    short: s.i1 - s.i0 + 1 <= 14,
    weak: WEAK_START.test(first),
    midThought: !!prev && !prev.clean && words[s.i0].s - words[prev.i1].e < 0.25,
  };
  const score = 40 + (f.opener ? 25 : 0) + (f.question ? 15 : 0) + (f.number ? 10 : 0) + (f.you ? 10 : 0) + (f.strong ? 12 : 0) + (f.short ? 8 : 0) - (f.chatter ? 40 : 0) - (f.weak ? 25 : 0) - (f.midThought ? 15 : 0);
  return { score: clamp(Math.round(score), 0, 100), facts: f };
}

/** Does the clip from sentence si to sentence ei stand on its own? */
function thoughtFacts(words, sents, si, ei) {
  const a = sents[si], b = sents[ei], prev = sents[si - 1] || null, next = sents[ei + 1] || null;
  const f = {
    startsAfterPause: !prev || words[a.i0].s - words[prev.i1].e >= 0.4,
    startsAfterStop: !prev || prev.clean,
    endsOnStop: b.clean,
    endsBeforePause: !next || words[next.i0].s - words[b.i1].e >= 0.4,
    dangling: DANGLING.test(bare(words[b.i1].w)),
    weakStart: WEAK_START.test(bare(textOf(words, a.i0, a.i1))),
    chatter: CHATTER.test(bare(textOf(words, a.i0, b.i1))),
    // a question at the very end means the answer is somewhere else
    endsOnQuestion: !!next && ei > si && /\?["')\]]?$/.test(words[b.i1].w),
    turns: sents.slice(si + 1, ei + 1).some((s) => TURN.test(bare(textOf(words, s.i0, Math.min(s.i1, s.i0 + 6))))),
    nextContinues: !!next && WEAK_START.test(bare(textOf(words, next.i0, Math.min(next.i1, next.i0 + 2)))),
  };
  const score = 35 + (f.startsAfterPause ? 15 : 0) + (f.startsAfterStop ? 10 : 0) + (f.endsOnStop ? 25 : 0) + (f.endsBeforePause ? 15 : 0)
    - (f.dangling ? 20 : 0) - (f.weakStart ? 15 : 0) - (f.nextContinues ? 8 : 0) - (f.chatter ? 35 : 0) - (f.endsOnQuestion ? 25 : 0) - (f.turns ? 18 : 0);
  return { score: clamp(Math.round(score), 0, 100), facts: f };
}

/** Energy: how loud (from the real audio) and how fast (from the real word times) this part is against the whole file. */
function energyFacts(words, i0, i1, stats, overallPace) {
  const a = words[i0].s, b = words[i1].e;
  const pace = (i1 - i0 + 1) / Math.max(0.5, b - a);
  const ratio = overallPace > 0 ? pace / overallPace : 1;
  const paceScore = clamp((ratio - 0.7) / 0.6, 0, 1);
  const l = loudRank(stats, a, b);
  const score = l ? 100 * (0.5 * l.pct + 0.35 * paceScore + 0.15 * clamp(l.sd / 6, 0, 1)) : 100 * paceScore;
  return { score: clamp(Math.round(score), 0, 100), facts: { from: l ? 'audio' : 'pace', loudPct: l ? Math.round(l.pct * 100) : null, wordsPerSecond: Math.round(pace * 10) / 10, paceRatio: Math.round(ratio * 100) / 100, ...(l && l.alone ? { alone: true } : {}) } };
}

/** Words a second over the whole recording, pauses and all, the same way a clip's own pace is counted. */
const paceOf = (words) => words.length / Math.max(1, words[words.length - 1].e - words[0].s);
const WEIGHTS = { hook: 0.4, thought: 0.35, energy: 0.25 };
const total = (s) => clamp(Math.round(s.hook * WEIGHTS.hook + s.thought * WEIGHTS.thought + s.energy * WEIGHTS.energy), 0, 100);

/** The reason, in plain words, built only from facts that are true for this clip. */
function reasonFor(scores, facts) {
  const out = [];
  const h = facts.hook || {}, t = facts.thought || {}, e = facts.energy || {};
  if (h.chatter || t.chatter) out.push('Has a hello, a goodbye or an advert in it, so trim that part.');
  if (h.question) out.push('Opens with a question.');
  else if (h.opener) out.push('Opens with a strong first line.');
  else if (h.weak || h.midThought) out.push('Starts in the middle of a thought, so the first line may need a trim.');
  else if (h.number) out.push('Opens with a number.');
  else if (h.strong) out.push('The first line has a word that makes people stop.');
  else if (h.you) out.push('Talks straight to the viewer.');
  else out.push('The first line is plain, so give it a strong headline.');
  if (t.endsOnQuestion) out.push('Ends on a question, so the answer is missing.');
  else if (t.turns) out.push('Moves on to something else, so check where it ends.');
  else if (t.endsOnStop && t.startsAfterStop) out.push('Starts and ends on a full sentence.');
  else if (t.endsOnStop) out.push('Ends on a finished sentence.');
  else out.push('Does not end on a full stop, so check the last line.');
  // Said only when it is true: a video about as long as the clip has no "rest of the video" to compare with.
  const loud = e.from === 'audio' && !e.alone;
  if (loud && e.loudPct >= 70 && e.paceRatio >= 1.05) out.push('Louder and faster than most of the video.');
  else if (loud && e.loudPct >= 70) out.push('Louder than most of the video.');
  else if (e.paceRatio >= 1.15) out.push('Spoken faster than most of the video.');
  else if (loud && e.loudPct <= 25 && e.paceRatio < 0.95) out.push('Calmer than most of the video.');
  return out.join(' ');
}

const noLongDash = (s) => String(s || '').replace(/\s*[\u2014\u2013]\s*/g, ', ');
/** A working title from the clip's own first words. */
function titleFor(text, max = 60) {
  const first = String(text || '').split(/(?<=[.?!])\s+/)[0] || '';
  let t = noLongDash(first).replace(/\s+/g, ' ').replace(/[.,;:]+$/, '').trim();
  if (t.length > max) t = t.slice(0, max).replace(/\s+\S*$/, '').replace(/[,;:]+$/, '');
  return t ? t[0].toUpperCase() + t.slice(1) : 'Clip';
}

const TITLE_MAX = 52;
const TAIL = /\s+(and|but|or|so|because|the|a|an|to|of|with|for|in|on|at|that|which|if|when|is|are|was|my|your|their|our|i|you|we|they|it|he|she|before|after|about|from|by|than|then|as)$/i;
const tidyTitle = (t) => {
  let x = noLongDash(t).replace(/\s+/g, ' ').trim().replace(/^((and|so|but|or|because|also|then|well|yeah|right|okay|ok|like|um|uh|i mean|you know|look|listen),?\s+)+/i, '').replace(/["']+$/, '').replace(/[.,;:]+$/, '');
  return x ? x[0].toUpperCase() + x.slice(1) : '';
};
/** Headlines taken from what is really said in a clip, strongest first: short whole sentences before cut ones. */
function titleChoices(words, i0, i1) {
  const part = words.slice(i0, i1 + 1), out = [];
  sentences(part).forEach((s, n) => {
    const said = textOf(part, s.i0, s.i1), low = bare(said);
    if (CHATTER.test(low)) return;
    let t = tidyTitle(said), cut = false;
    if (t.length > TITLE_MAX) {
      const clause = said.split(/[,;:]\s+|\s+(?=because\b|but\b|so\b|which\b)/i).map(tidyTitle).filter((x) => x.length <= TITLE_MAX && x.split(' ').length >= 4).sort((a, b) => (STRONG.test(bare(b)) ? 1 : 0) - (STRONG.test(bare(a)) ? 1 : 0))[0];
      cut = true;
      if (clause) t = clause; else { t = t.slice(0, TITLE_MAX + 1).replace(/\s+\S*$/, ''); while (TAIL.test(t)) t = t.replace(TAIL, ''); t = t.replace(/[,;:]+$/, ''); }
    }
    const n2 = t.split(' ').length;
    if (n2 < 3) return;
    const l = bare(t);
    const score = (OPENERS.some((re) => re.test(l)) ? 20 : 0) + (STRONG.test(l) ? 16 : 0) + (/\?$/.test(t) ? 14 : 0) + (/\d/.test(l) ? 8 : 0) + (/\b(you|your)\b/.test(l) ? 8 : 0) + (n2 >= 4 && n2 <= 9 ? 12 : 0) - (cut ? 14 : 0) - (/^(it|this|that|he|she|they|which)\b/.test(l) ? 12 : 0) - Math.min(12, n * 2);
    out.push({ t, score });
  });
  return out.sort((a, b) => b.score - a.score).map((x) => x.t);
}
/** A headline for a clip that no other clip already has. */
function headlineFor(words, i0, i1, used = new Set()) {
  const all = titleChoices(words, i0, i1), key = (t) => bare(t);
  const t = all.find((x) => !used.has(key(x))) || all[0] || titleFor(textOf(words, i0, i1), TITLE_MAX);
  used.add(key(t));
  return t;
}

// ---------- word edges ----------
const PAD_IN = 0.12, PAD_OUT = 0.2;
/** Where a clip may start so that it begins just before word i, never inside the word before it. */
function edgeIn(words, i) { const prevEnd = i > 0 ? words[i - 1].e : 0; return r2(Math.max(prevEnd, words[i].s - PAD_IN, 0)); }
/** Where a clip may end so that word i finishes, never inside the word after it. */
function edgeOut(words, i, duration = Infinity) { const nextStart = i < words.length - 1 ? words[i + 1].s : Infinity; return r2(Math.min(nextStart, words[i].e + PAD_OUT, duration)); }
/** Every place a handle can rest: { t, i } for starts and for ends. */
function wordEdges(words, duration = Infinity) {
  return { starts: words.map((_, i) => ({ t: edgeIn(words, i), i })), ends: words.map((_, i) => ({ t: edgeOut(words, i, duration), i })) };
}
/** Move t to the nearest word edge of that kind when one is within reach; otherwise t stays where it is. */
function snapTime(t, words, edge, { reach = 0.6, duration = Infinity } = {}) {
  const want = num(t);
  let best = null;
  for (let i = 0; i < words.length; i++) {
    const at = edge === 'end' ? edgeOut(words, i, duration) : edgeIn(words, i);
    const d = Math.abs(at - want);
    if (d <= reach && (!best || d < best.d)) best = { t: at, i, d };
    if (at - want > reach) break;
  }
  return best ? { t: best.t, snapped: true, word: best.i } : { t: r2(want), snapped: false, word: null };
}
/** A trim the engine will accept: inside the file, long enough, with both ends on word edges when words are near. */
function snapRange(start, end, words, duration, { reach = 0.6 } = {}) {
  const d = num(duration, 0) || Infinity;
  let a = snapTime(clamp(num(start), 0, d), words, 'start', { reach, duration: d });
  let b = snapTime(clamp(num(end), 0, d), words, 'end', { reach, duration: d });
  let s = a.t, e = b.t;
  if (e - s < LIMITS.clip[0]) e = Math.min(d, s + LIMITS.clip[0]);
  if (e - s < LIMITS.clip[0]) s = Math.max(0, e - LIMITS.clip[0]);
  if (e - s > LIMITS.clip[1]) e = s + LIMITS.clip[1];
  return { start: r2(s), end: r2(e), snappedStart: a.snapped && a.t === r2(s), snappedEnd: b.snapped && b.t === r2(e) };
}
/** The words a clip shows, with times counted from the clip's own start. */
function clipWords(words, start, end) {
  return words.filter((w) => w.s >= start - 0.05 && w.e <= end + 0.3 && w.s < end).map((w) => ({ w: w.w, s: r2(Math.max(0, w.s - start)), e: r2(Math.min(end, w.e) - start) }));
}

// ---------- finding the moments ----------
function normalizeFind(raw) {
  const o = raw && typeof raw === 'object' ? raw : {};
  let min = clamp(Math.round(num(o.minSeconds, DEFAULT_FIND.minSeconds)), ...LIMITS.minSeconds);
  let max = clamp(Math.round(num(o.maxSeconds, DEFAULT_FIND.maxSeconds)), ...LIMITS.maxSeconds);
  if (max < min + 5) max = Math.min(LIMITS.maxSeconds[1], min + 5);
  if (max < min + 5) min = max - 5;
  return { minSeconds: min, maxSeconds: max, count: clamp(Math.round(num(o.count, DEFAULT_FIND.count)), ...LIMITS.count) };
}

/**
 * Every clip the rules can make: for each sentence a clip may start on, the best place to end it
 * inside the length band. Each one carries its three scores and the facts behind them.
 */
function candidates(wordsRaw, { minSeconds, maxSeconds, loud = null, duration = Infinity } = {}) {
  const words = cleanWords(wordsRaw);
  if (words.length < 8) return [];
  const sents = sentences(words);
  const stats = loudStats(loud);
  const overallPace = paceOf(words);
  const out = [], ideal = clamp(Math.min(34, minSeconds + (maxSeconds - minSeconds) * 0.6), minSeconds, maxSeconds);
  for (let si = 0; si < sents.length; si++) {
    const hook = hookFacts(words, sents, si);
    let best = null;
    for (let ei = si; ei < sents.length; ei++) {
      const start = edgeIn(words, sents[si].i0), end = edgeOut(words, sents[ei].i1, duration);
      const len = end - start;
      if (len > maxSeconds) break;
      if (len < minSeconds) continue;
      const thought = thoughtFacts(words, sents, si, ei);
      const energy = energyFacts(words, sents[si].i0, sents[ei].i1, stats, overallPace);
      const scores = { hook: hook.score, thought: thought.score, energy: energy.score };
      const c = { start, end, i0: sents[si].i0, i1: sents[ei].i1, scores, score: total(scores), facts: { hook: hook.facts, thought: thought.facts, energy: energy.facts } };
      c.rank = c.score - (Math.abs(len - ideal) / ideal) * 5; // between two equal clips the easier length wins
      if (!best || c.rank > best.rank) best = c;
    }
    if (best) out.push(best);
  }
  for (const c of out) { c.text = textOf(words, c.i0, c.i1); c.reason = reasonFor(c.scores, c.facts); c.title = titleFor(c.text, TITLE_MAX); c.by = 'rules'; }
  return out;
}

const overlap = (a, b) => Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start)) / Math.min(a.end - a.start, b.end - b.start);
/** The best n that do not sit on top of each other, best first. */
function pickTop(cands, n, maxOverlap = 0.15) {
  const out = [];
  for (const c of [...cands].sort((a, b) => b.score - a.score || a.start - b.start)) {
    if (out.length >= n) break;
    if (out.every((o) => overlap(o, c) <= maxOverlap)) out.push(c);
  }
  return out;
}

/** A headline for each picked clip, no two the same. The model's own titles are kept when they differ. */
function giveTitles(clips, words) {
  const used = new Set();
  for (const c of clips) {
    if (c.by === 'model' && c.title && !used.has(bare(c.title))) { used.add(bare(c.title)); continue; }
    c.title = headlineFor(words, c.i0, c.i1, used);
  }
  return clips;
}
/** Good clips only. The first three always show; after that a clip much weaker than the best one is left out. */
const worthIt = (clips) => clips.filter((c, i) => i < 3 || c.score >= Math.max(38, clips[0].score * 0.6));

/** The rules on their own: transcript in, ranked clips out. */
function findMoments({ words, loud = null, duration = Infinity, settings = null }) {
  const s = normalizeFind(settings);
  // a short video, or one with no part that long, still gives clips: they are only shorter than asked
  let all = [], shorter = false;
  for (const minSeconds of [...new Set([s.minSeconds, Math.round(s.minSeconds / 2), LIMITS.minSeconds[0]])]) { if (minSeconds > s.minSeconds) continue; all = candidates(words, { ...s, minSeconds, loud, duration }); shorter = minSeconds < s.minSeconds; if (all.length) break; }
  return { settings: s, shorter: shorter && all.length > 0, considered: all.length, clips: giveTitles(worthIt(pickTop(all, s.count)), cleanWords(words)), pool: pickTop(all, Math.max(s.count * 2, 12)), energyFrom: loudStats(loud) ? 'audio' : 'pace' };
}

/**
 * The rule scores of any range the person picked by hand (a trim, or a clip they marked themselves).
 * The words before, inside and after the range are read as their own sentences, so a start in the
 * middle of a sentence is seen as one.
 */
function scoreRange({ words: raw, loud = null, start, end }) {
  const words = cleanWords(raw);
  const i0 = words.findIndex((w) => w.s >= start - 0.05 && w.s < end);
  if (i0 < 0) return null;
  let i1 = i0;
  while (i1 + 1 < words.length && words[i1 + 1].s < end && words[i1 + 1].e <= end + 0.3) i1++;
  const shift = (list, by) => list.map((s) => ({ ...s, i0: s.i0 + by, i1: s.i1 + by }));
  const before = sentences(words.slice(0, i0)), mid = shift(sentences(words.slice(i0, i1 + 1)), i0), after = shift(sentences(words.slice(i1 + 1)), i1 + 1);
  const sents = [...before, ...mid, ...after];
  const si = before.length, ei = before.length + mid.length - 1;
  const overallPace = paceOf(words);
  const hook = hookFacts(words, sents, si), thought = thoughtFacts(words, sents, si, ei), energy = energyFacts(words, i0, i1, loudStats(loud), overallPace);
  const scores = { hook: hook.score, thought: thought.score, energy: energy.score };
  const facts = { hook: hook.facts, thought: thought.facts, energy: energy.facts };
  const text = textOf(words, i0, i1);
  return { scores, score: total(scores), facts, reason: reasonFor(scores, facts), text, title: headlineFor(words, i0, i1), by: 'rules', i0, i1 };
}

// ---------- the local model's reading ----------
/** What the local model is asked: read each candidate and score its hook and whether it stands alone. */
function rankMessages(pool) {
  const list = pool.map((c, i) => `#${i + 1} (${Math.round(c.end - c.start)} seconds)\n${String(c.text).slice(0, 900)}`).join('\n\n');
  const sys = 'You pick short clips out of a long video for social media. Answer with one JSON object only, no prose, no code fence.';
  const user = [
    'Below are candidate clips cut from one long video, as transcripts. For each one, judge two things from 0 to 10:',
    '"hook": would the first line stop a cold viewer from scrolling. "complete": does it make sense alone, with a clear start and a finished ending.',
    'Also write a short headline of at most 8 words that makes a viewer curious, true to what is said and different for every clip, and one plain sentence on why it would or would not work. Do not invent facts. Do not use long dashes.',
    'Return: {"clips":[{"id":1,"hook":0,"complete":0,"title":"...","reason":"..."}]} with one entry per candidate.',
    '', list,
  ].join('\n');
  return [{ role: 'system', content: sys }, { role: 'user', content: user }];
}
/** The model's answer as { index -> { hook, complete, title, reason } }; anything malformed is left out. */
function parseRanking(text, n) {
  const m = String(text || '').match(/\{[\s\S]*\}/);
  if (!m) return null;
  let j; try { j = JSON.parse(m[0]); } catch { return null; }
  const out = new Map();
  for (const c of Array.isArray(j.clips) ? j.clips : []) {
    const i = Math.round(Number(c && c.id)) - 1;
    const hook = Number(c && c.hook), complete = Number(c && c.complete);
    if (!(i >= 0 && i < n) || !Number.isFinite(hook) || !Number.isFinite(complete)) continue;
    out.set(i, {
      hook: clamp(Math.round(hook * 10), 0, 100), complete: clamp(Math.round(complete * 10), 0, 100),
      title: noLongDash(c.title).replace(/\s+/g, ' ').trim().slice(0, 80), reason: noLongDash(c.reason).replace(/\s+/g, ' ').trim().slice(0, 240),
    });
  }
  return out.size ? out : null;
}
/** Put the model's reading on the pool. Energy stays the measured number. Clips the model skipped keep the rules. */
function applyRanking(pool, ranking, count, words = null) {
  const out = pool.map((c, i) => {
    const r = ranking && ranking.get(i);
    if (!r) return { ...c };
    const scores = { hook: r.hook, thought: r.complete, energy: c.scores.energy };
    return { ...c, scores, score: total(scores), reason: r.reason || c.reason, title: r.title || c.title, by: 'model', rules: { scores: c.scores, score: c.score, reason: c.reason } };
  });
  const top = worthIt(pickTop(out, count));
  return words ? giveTitles(top, words) : top;
}

// ---------- reframe ----------
/** ffmpeg arguments that look for black bars around the picture in a few frames at t. The answer is on stderr. */
function cropdetectArgs({ input, t }) {
  return ['-hide_banner', '-nostdin', '-nostats', '-v', 'info', '-ss', Math.max(0, num(t)).toFixed(2), '-i', input, '-frames:v', '4', '-an', '-vf', 'cropdetect=limit=24:round=2:reset=0', '-f', 'null', '-'];
}
/** The last picture box ffmpeg's cropdetect reported, or null. */
function parseCropdetect(text) {
  const all = [...String(text || '').matchAll(/crop=(\d+):(\d+):(\d+):(\d+)/g)];
  const m = all[all.length - 1];
  return m ? { w: Number(m[1]), h: Number(m[2]), x: Number(m[3]), y: Number(m[4]) } : null;
}
/**
 * The part of the frame that holds picture, from boxes found at several moments. The widest reach
 * of all of them is used, so one dark shot cannot cut into the picture. null = no bars worth removing.
 */
function contentBox(boxes, srcW, srcH) {
  const ok = (boxes || []).filter((b) => b && b.w > 16 && b.h > 16);
  if (ok.length < 2) return null;
  const x0 = Math.min(...ok.map((b) => b.x)), y0 = Math.min(...ok.map((b) => b.y));
  const x1 = Math.max(...ok.map((b) => b.x + b.w)), y1 = Math.max(...ok.map((b) => b.y + b.h));
  const c = { x: Math.floor(x0 / 2) * 2, y: Math.floor(y0 / 2) * 2, w: Math.floor((x1 - x0) / 2) * 2, h: Math.floor((y1 - y0) / 2) * 2 };
  if (c.w >= srcW * 0.97 && c.h >= srcH * 0.97) return null;
  if (c.w < srcW * 0.3 || c.h < srcH * 0.3) return null;
  return c;
}
/** The picture area a shape is cut from. A shape that already matches the whole frame keeps the frame as it is, bars and all. */
function areaOf(srcW, srcH, content, aspect) {
  const A = ASPECTS[aspect];
  const same = A && Math.abs(srcW / srcH - A.w / A.h) < 0.02;
  return !same && content && content.w > 16 && content.h > 16 ? content : { x: 0, y: 0, w: srcW, h: srcH };
}

/**
 * The part of the source that fills the shape, centred on (cx, cy) as far as the picture allows.
 * cx and cy are fractions of the whole frame. Black bars (content) are never part of the crop.
 */
function cropRect({ srcW, srcH, aspect, cx = 0.5, cy = 0.5, content = null, ratio = null, zoom = 1 }) {
  const A = ASPECTS[aspect] || ASPECTS['9:16'];
  const area = areaOf(srcW, srcH, content, aspect);
  const want = ratio || A.w / A.h, have = area.w / area.h, z = clamp(num(zoom, 1), 1, 8);
  let w = area.w, h = area.h;
  if (have > want) w = area.h * want; else h = area.w / want;
  w /= z; h /= z;
  w = Math.min(even(w), Math.floor(area.w / 2) * 2); h = Math.min(even(h), Math.floor(area.h / 2) * 2);
  const x = Math.round(clamp(num(cx, 0.5) * srcW - w / 2, area.x, area.x + area.w - w)), y = Math.round(clamp(num(cy, 0.5) * srcH - h / 2, area.y, area.y + area.h - h));
  return { w, h, x, y, full: w >= area.w - 1 && h >= area.h - 1 };
}
/** The same crop as fractions of the source, for drawing the box on the page. */
function cropBox(o) { const c = cropRect(o); return { left: c.x / o.srcW, top: c.y / o.srcH, width: c.w / o.srcW, height: c.h / o.srcH, full: c.full }; }
/** Where the box centre may go, so dragging never leaves the picture. */
function clampCentre(o) {
  const c = cropRect(o);
  return { cx: r2((c.x + c.w / 2) / o.srcW), cy: r2((c.y + c.h / 2) / o.srcH) };
}
/**
 * Output pixels for a shape. The shape's own size when the source has the pixels for it; a small
 * source is enlarged at most two times, so a 1080p video still makes a full 1080 x 1920 clip but a
 * tiny one is not blown up into mush. `enlarged` says when pixels were added.
 */
function outputSize({ srcW, srcH, aspect, reframe = 'center', cx = 0.5, cy = 0.5, content = null, zoom = 1 }) {
  const A = ASPECTS[aspect] || ASPECTS['9:16'];
  const area = areaOf(srcW, srcH, content, aspect);
  // a layout with more than one part, or with a soft background, is always drawn at the full size
  if (reframe === 'stack' || reframe === 'cam' || reframe === 'square') return { w: A.w, h: A.h, enlarged: area.h < A.w };
  const have = reframe === 'fit' ? Math.max(area.w / A.w, area.h / A.h) : cropRect({ srcW, srcH, aspect, cx, cy, content, zoom }).h / A.h;
  const k = Math.min(1, have * 2);
  return { w: even(A.w * k), h: even(A.h * k), enlarged: have < 0.999 };
}

/**
 * The face the frame should sit on, out of real detector samples: the biggest face of each
 * sampled frame, then the middle value so one odd frame cannot pull the box away.
 */
function faceCentre(samples) {
  const pts = [];
  for (const s of Array.isArray(samples) ? samples : []) {
    const f = (s.faces || []).filter((x) => num(x.s, 1) >= 0.6).sort((a, b) => num(b.fw) * num(b.fh) - num(a.fw) * num(a.fh))[0];
    if (f) pts.push({ cx: num(f.cx), cy: num(f.cy) });
  }
  // a face in only a frame or two is a passer-by or a mistake, not the subject
  if (!pts.length || pts.length < Math.ceil(samples.length * 0.25)) return null;
  const mid = (arr) => { const s = [...arr].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
  const cx = mid(pts.map((p) => p.cx)), cy = mid(pts.map((p) => p.cy));
  return { cx: r2(clamp(cx, 0, 1)), cy: r2(clamp(cy, 0, 1)), found: pts.length, sampled: samples.length, spread: r2(Math.max(...pts.map((p) => p.cx)) - Math.min(...pts.map((p) => p.cx))) };
}

// ---------- who is in the picture ----------
const middle = (arr) => { const x = [...arr].sort((a, b) => a - b), m = x.length >> 1; return x.length ? (x.length % 2 ? x[m] : (x[m - 1] + x[m]) / 2) : 0; };
/**
 * The people of one clip from the face finder's samples: who is there most of the time, where and how big,
 * how often the two biggest are there together, and the path of the main face when it moves. close = the finder knows
 * every cut and looked closer where somebody moves fast. Those closer looks (extra) say where the face goes, and are
 * left out of who is there and how often, or a fast moment would count for more than a calm one.
 */
function readFaces(samples, o = {}) {
  const text = textBands(samples), out = whoIsThere(samples, o);
  return text.length ? { ...out, text } : out;
}
/**
 * The places where words are part of the video for a good part of it, as boxes with the share of the looks they are in.
 * Subtitles change all the time but keep their row, so rows are what is counted.
 */
function textBands(samples) {
  const looks = (Array.isArray(samples) ? samples : []).filter((x) => !x.extra), all = looks.flatMap((x, i) => (Array.isArray(x.text) ? x.text : []).map((b) => ({ i, b }))), out = [];
  for (const { i, b } of all) {
    const mid = (b[1] + b[3]) / 2; let g = out.find((q) => mid > q.y0 - 0.01 && mid < q.y1 + 0.01 && b[0] < q.x1 + 0.05 && b[2] > q.x0 - 0.05);
    if (!g) out.push(g = { x0: 1, y0: 1, x1: 0, y1: 0, at: new Set() });
    g.x0 = Math.min(g.x0, b[0]); g.x1 = Math.max(g.x1, b[2]); g.at.add(i);
    if (b[3] - b[1] < 0.2) { g.y0 = Math.min(g.y0, b[1]); g.y1 = Math.max(g.y1, b[3]); }
  }
  return out.filter((g) => g.at.size >= Math.max(2, looks.length * 0.15) && g.y1 - g.y0 < 0.3).map((g) => ({ x0: r3(g.x0), y0: r3(g.y0), x1: r3(g.x1), y1: r3(g.y1), share: r2(g.at.size / looks.length) })).sort((a, b) => b.share - a.share).slice(0, 6);
}
function whoIsThere(samples, { close = false } = {}) {
  const shots = (Array.isArray(samples) ? samples : []).map((x) => ({ t: num(x.t), ...(x.cut != null ? { cut: num(x.cut) } : {}), ...(x.extra ? { extra: true } : {}), faces: (x.faces || []).filter((f) => num(f.s, 1) >= 0.6).map((f) => ({ cx: num(f.cx), cy: num(f.cy), fw: num(f.fw), fh: num(f.fh) })) }));
  const usual = shots.filter((x) => !x.extra), seen = usual.filter((x) => x.faces.length), known = close ? { close: true } : {};
  if (!usual.length || seen.length < Math.max(1, Math.ceil(usual.length * 0.25))) return { people: [], sampled: usual.length, seen: seen.length, together: 0, path: [], ...known };
  const crowd = [];
  for (const [i, x] of usual.entries()) for (const f of x.faces) {
    let p = crowd.filter((c) => Math.abs(middle(c.xs) - f.cx) < 0.13 && Math.abs(middle(c.ys) - f.cy) < 0.2).sort((a, b) => Math.abs(middle(a.xs) - f.cx) - Math.abs(middle(b.xs) - f.cx))[0];
    if (!p) crowd.push(p = { xs: [], ys: [], ws: [], hs: [], at: new Set() });
    p.xs.push(f.cx); p.ys.push(f.cy); p.ws.push(f.fw); p.hs.push(f.fh); p.at.add(i);
  }
  const people = crowd.map((c) => ({ cx: r3(middle(c.xs)), cy: r3(middle(c.ys)), fw: r3(middle(c.ws)), fh: r3(middle(c.hs)), share: r2(c.at.size / usual.length), at: c.at })).filter((p) => p.share >= 0.25).sort((a, b) => b.fh * b.share - a.fh * a.share).slice(0, 4);
  const together = people.length > 1 ? r2([...people[0].at].filter((i) => people[1].at.has(i)).length / usual.length) : 0;
  // the main face of each moment: near the last one when it is still about as big, otherwise the biggest
  let last = null, cut = null; const path = [], by = (f) => Math.abs(f.cx - last.cx);
  for (const x of shots) {
    if (x.cut != null) cut = x.cut; // a cut nobody was seen after yet belongs to the next face
    if (!x.faces.length) continue;
    const big = [...x.faces].sort((a, b) => b.fw * b.fh - a.fw * a.fh)[0];
    const near = last && x.faces.filter((f) => f.fh >= big.fh * 0.6).sort((a, b) => by(a) - by(b))[0];
    // after a cut the old place says nothing, unless somebody still sits right there
    last = near && !(cut != null && by(near) > 0.06) ? near : big; path.push({ t: r2(x.t), cx: r3(last.cx), cy: r3(last.cy), fh: r3(last.fh), ...(cut != null && path.length ? { cut: r3(cut) } : {}) }); cut = null;
  }
  // somebody who never stays in one place is still somebody: the middle of the way they go
  if (!people.length && path.length) people.push({ cx: r3(middle(path.map((p) => p.cx))), cy: r3(middle(path.map((p) => p.cy))), fw: r3(middle(seen.map((x) => x.faces[0].fw))), fh: r3(middle(path.map((p) => p.fh))), share: r2(seen.length / usual.length) });
  return { people: people.map(({ at, ...p }) => p), sampled: usual.length, seen: seen.length, together, path, ...known };
}
/** Subtitles that are part of the video itself: a line of words in the middle, for a good part of the clip. */
const subtitleOf = (faces) => ((faces && faces.text) || []).find((b) => b.share >= 0.4 && Math.abs((b.x0 + b.x1) / 2 - 0.5) < 0.08 && b.x1 - b.x0 > 0.2) || null;
/** The layout that suits a clip when nobody picked one, and why. A crop never cuts through a person: no face, no crop. */
function autoLayout(faces, { srcW, srcH, aspect = '9:16', content = null }) {
  const A = ASPECTS[aspect] || ASPECTS['9:16'], area = areaOf(srcW, srcH, content, aspect), have = area.w / area.h, want = A.w / A.h;
  if (have <= want * 1.12) return 'center'; // already about this shape
  const p = (faces && faces.people) || [], side = (1 - (want / have)) / 2;
  // a crop would cut the words of its subtitles in half
  const sub = subtitleOf(faces); if (sub && sub.x0 < side && sub.x1 > 1 - side) return 'fit';
  // a face that is only there for a while means the rest shows something else, and a crop would cut that
  if (!p.length || (faces.sampled > 0 && faces.seen < faces.sampled * 0.5)) return 'fit';
  const [a, b, c] = p;
  // three people who sit there all the time, about as big: a crop or two halves would lose somebody who talks
  if (c && have > 1.2 && [a, b, c].every((x) => x.share >= 0.8) && Math.min(a.fh, b.fh, c.fh) > Math.max(a.fh, b.fh, c.fh) * 0.5) return 'fit';
  // two parts are cut from the same places all the way through, so they only suit a video that stays on one picture
  if (aspect === '9:16' && have > 1.2 && a.share >= 0.8) {
    // both have to be there nearly all the time, or one half shows an empty wall while the other person has the picture
    if (b && faces.together >= 0.8 && Math.abs(a.cx - b.cx) > 0.22 && Math.min(a.fh, b.fh) > Math.max(a.fh, b.fh) * 0.5) return 'stack';
    if (!(b && faces.together >= 0.5) && a.fh < 0.24 && (a.cx < 0.27 || a.cx > 0.73) && (a.cy < 0.35 || a.cy > 0.65)) return 'cam';
  }
  return 'face';
}
/** Zoom that frames a face with some room around it, for a part of the picture with this ratio. */
function faceZoom(face, area, srcH, ratio, room) { const fill = area.w / area.h > ratio ? area.h : area.w / ratio; return r2(clamp(fill / Math.max(1, face.fh * srcH * room), 1, 6)); }
/** Where the parts of a layout look, from the faces that were found. The person can drag every one of them. */
function layoutBoxes(reframe, faces, { srcW, srcH, aspect = '9:16', content = null }) {
  const p = (faces && faces.people) || [], mid = { cx: 0.5, cy: 0.5, zoom: 1 };
  if (reframe === 'stack') {
    const two = p.length > 1 ? [p[0], p[1]].sort((a, b) => a.cx - b.cx) : p.length ? [p[0], p[0]] : null;
    if (!two) return { cx: 0.27, cy: 0.5, zoom: 1.2, b: { cx: 0.73, cy: 0.5, zoom: 1.2 } };
    const g = partsOf(aspect, 'stack'), area = areaOf(srcW, srcH, content, aspect), z = two.map((f) => faceZoom(f, area, srcH, g.ratio, 2.3));
    // the top face sits low in its half, so a headline above it does not cover the eyes
    return { cx: r2(two[0].cx), cy: r2(two[0].cy - (aspect === '9:16' ? two[0].fh * 0.4 : -two[0].fh * 0.2)), zoom: z[0], b: { cx: r2(two[1].cx), cy: r2(two[1].cy + two[1].fh * 0.2), zoom: z[1] } };
  }
  if (reframe === 'cam') {
    const f = p.find((x) => x.fh < 0.3) || p[0], g = partsOf(aspect, 'cam');
    const face = f ? { cx: r2(f.cx), cy: r2(f.cy + f.fh * 0.12), zoom: faceZoom(f, areaOf(srcW, srcH, content, aspect), srcH, g.ratio, 1.9) } : { cx: 0.15, cy: 0.78, zoom: 3 };
    return { ...face, b: { cx: f && f.cx < 0.5 ? 0.62 : 0.38, cy: 0.5, zoom: 1 } };
  }
  if (reframe === 'face' && p.length) { const c = p[0]; return { cx: r2(c.cx), cy: r2(c.cy), zoom: 1, b: null }; }
  return { ...mid, b: null };
}
/**
 * The path the frame takes to stay on a face that moves: straight, even moves between the few points that matter, no
 * moves at all for somebody who only sways, and a jump where the video itself cut to somewhere else or where the
 * biggest face is suddenly somebody else. A fast walk is followed, never jumped. Each step starts
 * at t, takes d seconds and ends with the face at cx. Seconds are the video's own. Empty = stand still.
 */
function facePath(faces, { srcW, srcH, aspect = '9:16', content = null }) {
  const pts = (faces && faces.path) || [];
  if (pts.length < 3) return [];
  const w = cropRect({ srcW, srcH, aspect, content }).w / srcW, near = w * 0.1, MAX_STEPS = 500;
  // how fast the face goes from one look to the next, in picture widths a second; nothing across a cut
  const pace = (i) => (i > 0 && i < pts.length && pts[i].cut == null ? Math.abs(pts[i].cx - pts[i - 1].cx) / Math.max(0.05, pts[i].t - pts[i - 1].t) : 0);
  const other = (i) => {
    const far = Math.abs(pts[i].cx - pts[i - 1].cx), gap = pts[i].t - pts[i - 1].t;
    // looks from before the finder knew the cuts: something this far is most likely one
    if (!faces.close) return far > w * 0.55 && gap < 2.6;
    // somebody who runs is on the way in the looks around this one too; another person is there at once
    return far > 0.1 && gap < 0.6 && pace(i) > Math.max(pace(i - 1), pace(i + 1), 0.13) * 3;
  };
  // cut the video's own jumps out first, then keep only the points a straight line cannot do without
  const runs = [[pts[0]]];
  for (let i = 1; i < pts.length; i++) { if (pts[i].cut != null || other(i)) runs.push([pts[i]]); else runs[runs.length - 1].push(pts[i]); }
  const simple = (list, near) => {
    if (list.length < 3) return list;
    const a = list[0], b = list[list.length - 1]; let far = 0, at = 0;
    for (let i = 1; i < list.length - 1; i++) { const on = a.cx + (b.cx - a.cx) * (list[i].t - a.t) / Math.max(0.01, b.t - a.t), d = Math.abs(list[i].cx - on); if (d > far) { far = d; at = i; } }
    return far > near ? [...simple(list.slice(0, at + 1), near), ...simple(list.slice(at), near).slice(1)] : [a, b];
  };
  const draw = (near) => { const out = []; for (const run of runs) {
    const xs = run.map((p) => p.cx), still = Math.max(...xs) - Math.min(...xs) < w * 0.22, t0 = !out.length ? 0 : run[0].cut != null ? run[0].cut : r2((run[0].t + pts[pts.indexOf(run[0]) - 1].t) / 2);
    const way = still ? [{ t: run[0].t, cx: middle(xs) }] : simple(run, near);
    out.push({ t: t0, cx: r3(way[0].cx), d: 0 });
    for (let i = 1; i < way.length; i++) out.push({ t: way[i - 1].t, cx: r3(way[i].cx), d: r2(way[i].t - way[i - 1].t) });
  } return out; };
  // a long clip full of moves is drawn a little simpler, so ffmpeg can still take it; it never stops half way
  let out = draw(near); for (let k = 1.5; out.length > MAX_STEPS && k < 6; k += 0.5) out = draw(near * k);
  return out.length > 1 ? out.slice(0, 600) : [];
}

// ---------- layouts ----------
/** The shape of a layout's parts on the finished picture, as shares of it. */
function partsOf(aspect, reframe) {
  const A = ASPECTS[aspect] || ASPECTS['9:16'], R = A.w / A.h;
  if (reframe === 'stack') return aspect === '16:9' ? { a: [0, 0, 0.5, 1], b: [0.5, 0, 0.5, 1], ratio: R / 2, seam: null } : { a: [0, 0, 1, 0.5], b: [0, 0.5, 1, 0.5], ratio: R * 2, seam: 0.5 };
  const top = aspect === '9:16' ? 0.36 : 0.42;
  return aspect === '16:9' ? { a: [0, 0, 0.36, 1], b: [0.36, 0, 0.64, 1], ratio: R * 0.36, ratioB: R * 0.64, seam: null } : { a: [0, 0, 1, top], b: [0, top, 1, 1 - top], ratio: R / top, ratioB: R / (1 - top), seam: top };
}
/**
 * Which part of the video goes where on the finished picture: { bg, parts: [{ id, sx, sy, sw, sh, dx, dy, dw, dh, path? }], seam }.
 * The export and the picture on the page both draw exactly this. path moves the first part to follow a face.
 */
function framing({ srcW, srcH, edit, outW, outH, content = null, path: move = null, start = 0 }) {
  const { aspect, reframe } = edit, c = centreOf(edit), H = (x) => Math.round(x / 2) * 2;
  const part = (id, r, box) => ({ id, sx: r.x, sy: r.y, sw: r.w, sh: r.h, dx: H(box[0] * outW), dy: H(box[1] * outH), dw: H(box[2] * outW), dh: H(box[3] * outH) });
  if (reframe === 'stack' || reframe === 'cam') {
    const g = partsOf(aspect, reframe), b = edit.b || { cx: 0.7, cy: 0.5, zoom: 1 };
    const ra = cropRect({ srcW, srcH, aspect, cx: edit.cx, cy: edit.cy, zoom: edit.zoom, content, ratio: g.ratio }), rb = cropRect({ srcW, srcH, aspect, cx: b.cx, cy: b.cy, zoom: b.zoom, content, ratio: g.ratioB || g.ratio });
    return { bg: false, parts: [part('a', ra, g.a), part('b', rb, g.b)], seam: g.seam };
  }
  const area = areaOf(srcW, srcH, content, aspect);
  if (reframe === 'fit' || reframe === 'square') {
    const r = reframe === 'fit' ? { x: area.x, y: area.y, w: area.w, h: area.h } : cropRect({ srcW, srcH, aspect, cx: edit.cx, cy: edit.cy, zoom: edit.zoom, content, ratio: 1 });
    const k = Math.min(outW / r.w, outH / r.h), dw = r.w * k / outW, dh = r.h * k / outH;
    // on a tall clip the picture sits a little above the middle, so the words fit under it and above the phone's buttons
    const mid = aspect === '9:16' && dh < 0.62 ? (reframe === 'fit' ? 0.41 : 0.42) : 0.5;
    return { bg: dw < 0.995 || dh < 0.995, parts: [part('a', r, [(1 - dw) / 2, clamp(mid - dh / 2, 0, 1 - dh), dw, dh])], seam: null };
  }
  const r = cropRect({ srcW, srcH, aspect, cx: c.cx, cy: c.cy, zoom: edit.zoom, content }), p = part('a', r, [0, 0, 1, 1]);
  if (reframe === 'face' && move && move.length > 1) {
    const X = (cx) => cropRect({ srcW, srcH, aspect, cx, cy: c.cy, zoom: edit.zoom, content }).x;
    const before = move.filter((m) => m.t + m.d <= start).pop() || move[0], later = move.filter((m) => m !== before && m.t + m.d > start);
    const under = later[0] && later[0].t < start ? later[0] : null, from = under ? before.cx + (under.cx - before.cx) * (start - under.t) / under.d : before.cx;
    const way = [{ t: 0, x: X(from), d: 0 }, ...later.map((m) => { const t = Math.max(m.t, start); return { t: r2(t - start), x: X(m.cx), d: m.d ? r2(m.t + m.d - t) : 0 }; })].filter((m, i, all) => i === 0 || m.x !== all[i - 1].x);
    p.sx = way[0].x;
    if (way.length > 1) p.path = way;
  }
  return { bg: false, parts: [p], seam: null };
}

/** Where the left edge of a part is, t seconds into the clip. */
function edgeAt(part, t) {
  const way = part.path; if (!way) return part.sx;
  return way.slice(1).reduce((x, m, i) => x + (m.x - way[i].x) * (m.d > 0 ? clamp((t - m.t) / m.d, 0, 1) : t >= m.t ? 1 : 0), way[0].x);
}
/**
 * What words should stay off on the finished picture, in shares of it: the main face at moments all through the clip,
 * the other people, and text that is part of the video. w says how much each one matters; a face for the whole clip is 1.
 */
function keepClear(faces, view, { srcW, srcH, outW, outH, start = 0, end = Infinity, hide = null }) {
  const out = [], people = (faces && faces.people) || [];
  const add = (b, w, t = 0) => {
    for (const p of view.parts) {
      const sx = edgeAt(p, t), X = (x) => (p.dx + (clamp(x * srcW - sx, 0, p.sw) * p.dw) / p.sw) / outW, Y = (y) => (p.dy + (clamp(y * srcH - p.sy, 0, p.sh) * p.dh) / p.sh) / outH;
      const o = { x0: r3(X(b.x0)), y0: r3(Y(b.y0)), x1: r3(X(b.x1)), y1: r3(Y(b.y1)), w: r3(w) };
      // only a sliver of it is in this part
      if ((o.x1 - o.x0) * outW * (o.y1 - o.y0) * outH > 0.25 * (b.x1 - b.x0) * srcW * (b.y1 - b.y0) * srcH * (p.dw / p.sw) * (p.dh / p.sh)) out.push(o);
    }
  };
  // eyes and mouth must be seen most, then the rest of the face; the hair above it matters a little
  const face = (f, w, t) => { const fw = (f.fh * 0.76 * srcH) / srcW, box = (a, b) => ({ x0: f.cx - fw / 2, x1: f.cx + fw / 2, y0: f.cy + f.fh * a, y1: f.cy + f.fh * b }); add(box(-0.5, 0.56), w * 0.4, t); add(box(-0.25, 0.4), w * 0.7, t); add(box(-0.85, -0.5), w * 0.1, t); };
  if (people.length) {
    const path = (faces.path || []).filter((p) => p.t >= start && p.t <= end), step = Math.max(1, path.length / 40), some = path.length ? Array.from({ length: Math.min(40, path.length) }, (_, i) => path[Math.floor(i * step)]) : [{ ...people[0], t: start }];
    for (const p of some) face({ ...p, fh: p.fh || people[0].fh }, 1 / some.length, p.t - start);
    for (const p of people.slice(1)) face(p, 0.7 * (p.share || 1), 0);
  }
  // text that is wiped away is not in the way any more
  for (const b of (faces && faces.text) || []) if (!isWiped(b, hide)) add(b, 0.8 * (b.share || 1), 0);
  return out;
}

// ---------- cutting the pauses ----------
const FILLER = /^(u+h+|u+m+|e+r+m*|h+m+|mm+|ah+m+)[.,!?]*$/i;
/**
 * The pieces of a clip that stay when its long pauses and its "um"s are cut: [{ a, b }] in seconds from the clip's
 * start, on whole frames so sound and picture never drift. null when there is nothing worth cutting.
 */
function cutPauses(words, duration, fps = 30, { min = 0.5, lead = 0.1, tail = 0.16 } = {}) {
  const keep = words.filter((w) => !FILLER.test(w.w)), F = fps > 0 ? fps : 30;
  if (keep.length < 2) return null;
  const holes = [];
  const add = (a, b) => { if (b - a > 0.12) holes.push([Math.ceil(a * F - 1e-6), Math.floor(b * F + 1e-6)]); };
  if (keep[0].s > 0.35) add(0, keep[0].s - lead);
  for (let i = 0; i + 1 < keep.length; i++) { const gap = keep[i + 1].s - keep[i].e, um = words.some((w) => FILLER.test(w.w) && w.s >= keep[i].e - 0.05 && w.e <= keep[i + 1].s + 0.05); if (gap > (um ? 0.25 : min)) add(keep[i].e + (um ? 0.04 : tail), keep[i + 1].s - (um ? 0.04 : lead)); }
  const last = keep[keep.length - 1].e;
  if (duration - last > 0.6) add(last + 0.35, duration);
  const end = Math.floor(duration * F + 1e-6), out = []; let at = 0;
  for (const [a, b] of holes.filter(([a, b]) => b - a >= 3).slice(0, 150)) { if (a > at) out.push({ a: at / F, b: a / F }); at = b; }
  if (end > at) out.push({ a: at / F, b: end / F });
  const left = out.reduce((n, x) => n + x.b - x.a, 0);
  return holes.length && duration - left >= 0.3 && left >= 1 ? out.map((x) => ({ a: Math.round(x.a * 1e4) / 1e4, b: Math.round(x.b * 1e4) / 1e4 })) : null;
}
const lengthOf = (keep, duration) => (keep ? r2(keep.reduce((n, x) => n + x.b - x.a, 0)) : duration);
/** A moment of the clip as it plays after the cuts. Moments inside a cut land on the cut. */
function afterCuts(t, keep) { if (!keep) return t; let n = 0; for (const x of keep) { if (t < x.a) return n; if (t <= x.b) return n + t - x.a; n += x.b - x.a; } return n; }
/** The words with the times they have after the cuts. A cut "um" is gone. */
function wordsAfterCuts(words, keep) {
  if (!keep) return words;
  return words.filter((w) => !FILLER.test(w.w)).map((w) => ({ ...w, s: r2(afterCuts(w.s, keep)), e: r2(afterCuts(w.e, keep)) })).filter((w) => w.e - w.s > 0.01);
}

// ---------- the edit of one clip ----------
/** Places of the video that are wiped away (a logo, a subtitle), as shares of the whole picture. */
function hideBoxes(list) {
  return (Array.isArray(list) ? list : []).map((b) => (b && typeof b === 'object' ? { x1: r3(clamp(Math.min(num(b.x1), num(b.x2)), 0, 1)), y1: r3(clamp(Math.min(num(b.y1), num(b.y2)), 0, 1)), x2: r3(clamp(Math.max(num(b.x1), num(b.x2)), 0, 1)), y2: r3(clamp(Math.max(num(b.y1), num(b.y2)), 0, 1)) } : null))
    .filter((b) => b && b.x2 - b.x1 >= 0.008 && b.y2 - b.y1 >= 0.008).slice(0, 8);
}
/** The same boxes in pixels of the video. What is around a box fills it, so one line of pixels has to stay on every side. */
const hidePixels = (hide, srcW, srcH) => hideBoxes(hide).map((b) => { const x = Math.max(1, Math.round(b.x1 * srcW)), y = Math.max(1, Math.round(b.y1 * srcH)); return { x, y, w: Math.max(4, Math.min(srcW - 1 - x, Math.round(b.x2 * srcW) - x)), h: Math.max(4, Math.min(srcH - 1 - y, Math.round(b.y2 * srcH) - y)) }; }).filter((b) => b.x + b.w < srcW && b.y + b.h < srcH);

/** Is this line of text (mostly) under one of the boxes? */
const isWiped = (b, hide) => hideBoxes(hide).some((h) => Math.max(0, Math.min(h.x2, b.x1) - Math.max(h.x1, b.x0)) * Math.max(0, Math.min(h.y2, b.y1) - Math.max(h.y1, b.y0)) > 0.6 * (b.x1 - b.x0) * (b.y1 - b.y0));

const box01 = (o) => ({ cx: r2(clamp(num(o.cx, 0.5), 0, 1)), cy: r2(clamp(num(o.cy, 0.5), 0, 1)), zoom: r2(clamp(num(o.zoom, 1), 1, 8)) });
function normalizeEdit(raw, prev = null) {
  const o = { ...DEFAULT_EDIT, ...(prev || {}), ...(raw && typeof raw === 'object' ? raw : {}) };
  const reframe = REFRAMES.includes(o.reframe) ? o.reframe : 'center', hide = hideBoxes(o.hide);
  return {
    aspect: ASPECTS[o.aspect] ? o.aspect : DEFAULT_EDIT.aspect, reframe, ...box01(o),
    b: reframe === 'stack' || reframe === 'cam' ? box01(o.b && typeof o.b === 'object' ? o.b : { cx: 0.7 }) : null,
    captions: LK.lookId(o.captions),
    highlight: o.highlight !== false,
    color: /^#[0-9a-f]{6}$/i.test(o.color || '') ? o.color.toUpperCase() : null,
    capSize: LK.SIZES[o.capSize] ? o.capSize : 'm',
    capY: o.capY == null || !Number.isFinite(Number(o.capY)) ? null : r2(clamp(Number(o.capY), 0.08, 0.94)),
    title: noLongDash(o.title).replace(/[\r\n{}\\]+/g, ' ').trim().slice(0, 90),
    showTitle: !!o.showTitle, titleLook: LK.HEADLINES[o.titleLook] ? o.titleLook : 'white', titleFor: o.titleFor === 'start' ? 'start' : 'all',
    cut: !!o.cut,
    ...(hide.length ? { hide } : {}),
  };
}
/** The centre the crop really uses: the middle, or the picked / found point. */
function centreOf(edit) { return edit.reframe === 'center' || edit.reframe === 'fit' ? { cx: 0.5, cy: 0.5 } : { cx: edit.cx, cy: edit.cy }; }

// ---------- what is drawn on top ----------
/** Everything drawn on one clip, from its own words (times from the clip's start, cuts already made). See clip-looks.cjs. */
function overlay({ words, edit, outW, outH, duration, seam = null, avoid = [], fontsDir = undefined }) {
  return LK.scene({
    words, look: edit.captions, aspect: edit.aspect, layout: edit.reframe, seam, avoid, w: outW, h: outH, duration, highlight: edit.highlight, color: edit.color, size: edit.capSize, capY: edit.capY,
    headline: edit.showTitle ? edit.title : '', headlineLook: edit.titleLook, headlineFor: edit.titleFor, ...(fontsDir ? { fontsDir } : {}),
  });
}

// ---------- ffmpeg arguments ----------
/** A path inside a filter graph: forward slashes, the drive colon escaped, wrapped in quotes. */
const filterPath = (p) => `'${String(p).replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'")}'`;

/** An even move, as ffmpeg writes it: 0 before t, 1 after t + d. */
const glide = (t, d) => (d > 0 ? `clip((t-${t})/${d},0,1)` : `gte(t,${t})`);
/** The left edge of a crop that follows a face, as an ffmpeg expression. */
const pathExpr = (way) => addUp([String(way[0].x), ...way.slice(1).map((m, i) => `${m.x - way[i].x}*${glide(m.t, m.d)}`)]).replace(/\+-/g, '-');

/** The picture chain for one clip: take the parts, place them, make the cuts, size it, draw the words. */
function videoFilter({ srcW, srcH, edit, outW, outH, subs = null, fontsDir = null, fps = 0, content = null, path: move = null, start = 0, keep = null, cutFps = 0 }) {
  const f = framing({ srcW, srcH, edit, outW, outH, content, path: move, start });
  const sub = subs ? `,subtitles=filename=${filterPath(subs)}${fontsDir ? `:fontsdir=${filterPath(fontsDir)}` : ''}` : '';
  const rate = fps > 0 ? `,fps=${fps}` : '';
  // The cuts count frames on a steady rate, so every piece is a whole number of frames long.
  const F = cutFps || 30, cuts = keep ? `,fps=${F},select='${addUp(keep.map((x) => `between(n,${Math.round(x.a * F)},${Math.round(x.b * F) - 1})`))}',setpts=N/(${F}*TB)` : '';
  const crop = (p) => (p.sw === srcW && p.sh === srcH ? '' : p.path ? `crop=${p.sw}:${p.sh}:x='${pathExpr(p.path)}':y=${p.sy}:exact=1,` : `crop=${p.sw}:${p.sh}:${p.sx}:${p.sy},`);
  const wipe = hidePixels(edit.hide, srcW, srcH).map((b) => `delogo=x=${b.x}:y=${b.y}:w=${b.w}:h=${b.h},`).join('');
  const tail = `setsar=1${rate}${sub}[v]`;
  const [a, b] = f.parts;
  if (b) {
    const how = a.dy === b.dy ? 'hstack' : 'vstack';
    return `[0:v]${wipe}setsar=1${cuts},split=2[p0][p1];[p0]${crop(a)}scale=${a.dw}:${a.dh}:flags=lanczos,setsar=1[pa];[p1]${crop(b)}scale=${b.dw}:${b.dh}:flags=lanczos,setsar=1[pb];[pa][pb]${how},${tail}`;
  }
  if (f.bg) {
    // the soft background is made small and scaled up: it looks the same blurred and takes a fraction of the time
    const sw = even(outW / 4), sh = even(outH / 4);
    return `[0:v]${wipe}${crop(a)}setsar=1${cuts},split=2[bg0][fg0];[bg0]scale=${sw}:${sh}:force_original_aspect_ratio=increase:flags=bilinear,crop=${sw}:${sh},boxblur=${Math.max(3, Math.round(outW / 150))}:3,eq=brightness=-0.13:saturation=1.15,scale=${outW}:${outH}:flags=bicubic,setsar=1[bg];`
      + `[fg0]scale=${a.dw}:${a.dh}:flags=lanczos,setsar=1[fg];[bg][fg]overlay=${a.dx}:${a.dy},${tail}`;
  }
  return `[0:v]${wipe}${crop(a)}scale=${outW}:${outH}:flags=lanczos${cuts},${tail}`;
}
/** The sound chain that makes the same cuts. Small sound blocks keep each piece as long as its picture. */
const soundCuts = (keep) => (keep ? `asetnsamples=n=64:p=0,aselect='${addUp(keep.map((x) => `between(t,${x.a},${(x.b - 0.0007).toFixed(4)})`))}',asetpts=N/SR/TB` : null);

/**
 * The whole export of one clip, decided before anything runs.
 * probe = { width, height, fps, hasAudio }. caps comes from the same test the File shrinker uses.
 */
function planExport({ input, probe, start, end, words = null, path: move = null, edit: rawEdit, exportOpts = null, caps = null, outDir, name = '', exists = () => false }) {
  const edit = normalizeEdit(rawEdit);
  const o = { ...DEFAULT_EXPORT, ...(exportOpts || {}) };
  const q = QUALITIES[o.quality] || QUALITIES.standard;
  const srcW = num(probe && probe.width), srcH = num(probe && probe.height);
  if (!(srcW > 0 && srcH > 0)) return { ok: false, error: 'This file has no picture to cut clips from.' };
  const duration = r2(num(end) - num(start));
  if (!(duration >= 0.5)) return { ok: false, error: 'That clip is too short.' };
  const encoder = (caps && SC.chooseEncoder('h264', o.encoder === 'software' ? 'software' : 'hardware', caps)) || 'libx264';
  const info = SC.encoderInfo(encoder);
  const c = centreOf(edit);
  const content = (probe && probe.content) || null;
  const size = outputSize({ srcW, srcH, aspect: edit.aspect, reframe: edit.reframe, cx: c.cx, cy: c.cy, content, zoom: edit.zoom });
  const rate = num(probe && probe.fps, 30), cutFps = rate >= 15 && rate <= 60 ? rate : 30;
  const keep = edit.cut && words && words.length ? cutPauses(words, duration, cutFps) : null;
  const stem = SC.cleanName(name || edit.title || 'clip').slice(0, 70) || 'clip';
  const out = SC.uniquePath(outDir, `${stem} ${edit.aspect.replace(':', 'x')}.mp4`, exists);
  return {
    keep, cutFps, playFor: lengthOf(keep, duration), path: move,
    ok: true, input, start: r2(start), end: r2(end), duration, edit, srcW, srcH, content, outW: size.w, outH: size.h, enlarged: size.enlarged, hasAudio: !!(probe && probe.hasAudio),
    fps: num(probe && probe.fps) > 60 ? 60 : 0, encoder, encoderLabel: info.label, hardware: info.hardware, quality: q.q, qualityId: QUALITIES[o.quality] ? o.quality : 'standard', out,
  };
}

// Loudness: every clip lands at the level the Editor and Post exports use. The clip is measured first, folded to
// stereo the way it is saved, then the export moves it there. Quiet sound is raised by at most BOOST, and a clip
// under QUIET is room noise or silence and is left alone.
const LOUD = { I: -14, TP: -1.5, LRA: 11 }, QUIET = -50, BOOST = 20;
const STEREO = 'aformat=channel_layouts=stereo';
/** Listen to one clip, sound only, and print how loud it is. */
function loudnessArgs(plan) {
  return ['-hide_banner', '-nostdin', '-v', 'info', '-nostats', '-ss', plan.start.toFixed(3), '-i', plan.input, '-t', plan.duration.toFixed(3),
    '-map', '0:a:0', '-vn', '-sn', '-dn', '-af', `${STEREO},${loudnormFilter(null, LOUD)}:print_format=json`, '-f', 'null', '-'];
}
/** The sound filter for an export from what loudnessArgs printed. null = leave the sound as it is. */
function loudnessChain(text) {
  const m = parseLoudnorm(text);
  if (!m || !['input_i', 'input_tp', 'input_lra', 'input_thresh', 'target_offset'].every((k) => Number.isFinite(Number(m[k])))) return null; // silence measures as minus infinity
  const i = Number(m.input_i);
  if (i < QUIET) return null;
  if (i > 0) return `${STEREO},${loudnormFilter(null, LOUD)},aresample=48000`; // badly clipped sound: ffmpeg refuses a measured level above 0, so level it in one pass
  return `${STEREO},${loudnormFilter(m, { ...LOUD, I: Math.min(LOUD.I, r2(i + BOOST)) })},aresample=48000`; // loudnorm works at 192 kHz inside
}

const soundArgs = (plan, loud = null) => { const chain = [soundCuts(plan.keep), loud].filter(Boolean).join(','); return chain ? ['-af', chain] : []; };
/** ffmpeg arguments for a planned export. subs = the caption file (or null), in the folder ffmpeg runs from. loud = loudnessChain. */
function exportArgs(plan, { subs = null, fontsDir = null, output = null, loud = null } = {}) {
  const v = SC.videoArgs(plan.encoder, { speed: 'balanced', quality: plan.quality }, { container: 'mp4' });
  return [
    '-hide_banner', '-nostdin', '-y', '-v', 'error', '-nostats', '-progress', 'pipe:1',
    '-ss', plan.start.toFixed(3), '-i', plan.input, '-t', plan.duration.toFixed(3),
    '-filter_complex', videoFilter({ srcW: plan.srcW, srcH: plan.srcH, content: plan.content, path: plan.path, start: plan.start, keep: plan.keep, cutFps: plan.cutFps, edit: plan.edit, outW: plan.outW, outH: plan.outH, subs, fontsDir, fps: plan.fps }),
    '-map', '[v]', ...(plan.hasAudio ? ['-map', '0:a:0', ...soundArgs(plan, loud), '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2'] : ['-an']),
    ...v, '-movflags', '+faststart', '-map_metadata', '-1', output || plan.out,
  ];
}

/** A quick, small render of the same edit, so the look can be checked before the real export. Always the processor, always fast. */
function previewArgs(plan, { subs = null, fontsDir = null, output, height = 640 }) {
  const k = Math.min(1, height / plan.outH);
  const small = { outW: even(plan.outW * k), outH: even(plan.outH * k) };
  return [
    '-hide_banner', '-nostdin', '-y', '-v', 'error', '-nostats', '-progress', 'pipe:1',
    '-ss', plan.start.toFixed(3), '-i', plan.input, '-t', plan.duration.toFixed(3),
    '-filter_complex', videoFilter({ srcW: plan.srcW, srcH: plan.srcH, content: plan.content, path: plan.path, start: plan.start, keep: plan.keep, cutFps: plan.cutFps, edit: plan.edit, outW: small.outW, outH: small.outH, subs, fontsDir, fps: 30 }),
    '-map', '[v]', ...(plan.hasAudio ? ['-map', '0:a:0', ...soundArgs(plan), '-c:a', 'aac', '-b:a', '128k', '-ac', '2'] : ['-an']),
    '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '26', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', output,
  ];
}

/** 16 kHz mono sound of the whole file, which is what the speech model reads. */
function audioArgs({ input, output }) {
  return ['-hide_banner', '-nostdin', '-y', '-v', 'error', '-nostats', '-progress', 'pipe:1', '-i', input, '-vn', '-map', '0:a:0', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', output];
}

/** The poster of a clip is a real frame a moment after it starts, so it shows the speaker and not a cut. */
const posterTime = (start, end) => r2(Math.min(start + 1, (start + end) / 2));

// ---------- stage words ----------
/**
 * What the speech model is doing, from one of its progress notes. A short video is one part, so there is
 * no "part 1 of 4" to show: it says the model is loading, then that it is listening, then that it is done.
 */
function speechDetail(m) {
  const o = m || {};
  const words = o.words ? `${Number(o.words).toLocaleString('en-US')} words` : '';
  if (o.note === 'done') return words ? words + ' written down' : 'The words are written down';
  if (o.piece >= 1 && o.pieces >= 1) {
    if (o.pieces === 1) return words ? words + ' written down' : 'The words are written down';
    return `Part ${o.piece} of ${o.pieces} done${words ? `, ${words} so far` : ''}`;
  }
  if (o.note === 'listening') return o.pieces > 1 ? `Listening to part 1 of ${o.pieces}` : 'Listening to the video';
  return 'Getting ready to listen';
}

const STAGES = ['Getting the video', 'Getting the sound', 'Writing down the words', 'Finding the best moments', 'Framing the clips'];
/** One percent for the whole job from the stage it is in and how far that stage is. */
function overallPercent(stage, frac) {
  const spans = [[0, 12], [12, 18], [18, 82], [82, 90], [90, 100]];
  const s = spans[clamp(stage, 0, spans.length - 1)];
  return Math.round((s[0] + (s[1] - s[0]) * clamp(num(frac), 0, 1)) * 10) / 10;
}

module.exports = {
  addUp, LIMITS, DEFAULT_FIND, ASPECTS, REFRAMES, CAPTION_IDS, QUALITIES, DEFAULT_EDIT, DEFAULT_EXPORT, WEIGHTS, STAGES, PAD_IN, PAD_OUT, TITLE_MAX,
  cleanWords, sentences, textOf, loudStats, loudIn, loudRank, hookFacts, thoughtFacts, energyFacts, total, reasonFor, titleFor, titleChoices, headlineFor, noLongDash,
  edgeIn, edgeOut, wordEdges, snapTime, snapRange, clipWords, normalizeFind, candidates, overlap, pickTop, findMoments, scoreRange,
  rankMessages, parseRanking, applyRanking, cropdetectArgs, parseCropdetect, contentBox, cropRect, cropBox, clampCentre, outputSize, faceCentre, normalizeEdit, centreOf,
  readFaces, subtitleOf, autoLayout, layoutBoxes, facePath, edgeAt, keepClear, hideBoxes, hidePixels, isWiped, partsOf, framing, cutPauses, afterCuts, wordsAfterCuts, lengthOf, pathExpr,
  overlay, filterPath, videoFilter, planExport, loudnessArgs, loudnessChain, exportArgs, previewArgs, audioArgs, posterTime, overallPercent, speechDetail,
};
