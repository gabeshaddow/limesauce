'use strict';
// Unit tests for the viral edit engine modules (fixtures inline).
const test = require('node:test');
const assert = require('node:assert');
const pacing = require('../viral-pacing.cjs');
const hook = require('../viral-hook.cjs');
const emph = require('../viral-emphasis.cjs');
const motion = require('../viral-motion.cjs');
const caps = require('../viral-captions.cjs');
const sfx = require('../viral-sfx.cjs');
const fin = require('../viral-finish.cjs');
const score = require('../viral-score.cjs');

// 3 sentences with a 1.2 s pause and an "um" between them
const W = [
  ['So', 0.8, 1.0], ['yeah', 1.05, 1.3], ['I', 1.35, 1.45], ['was', 1.5, 1.7], ['there.', 1.75, 2.1],
  ['um', 3.3, 3.6], ['I', 3.65, 3.75], ['made', 3.8, 4.0], ['$700K', 4.05, 4.6], ['this', 4.65, 4.8], ['year!', 4.85, 5.3],
  ['Nobody', 5.6, 6.0], ['tells', 6.05, 6.3], ['you', 6.35, 6.5], ['this', 6.55, 6.8], ['secret.', 6.85, 7.4],
].map(([w, s, e]) => ({ w, s, e }));

test('pacing: cuts long pauses and fillers between words, never mid-word', () => {
  const segs = pacing.keepSegments(W, { maxGap: 0.35, keepGap: 0.12, pad: 0.05 });
  assert.ok(segs.length >= 2);
  for (const w of W.filter(x => x.w !== 'um')) assert.ok(segs.some(s => s.start <= w.s + 1e-6 && s.end >= w.e - 1e-6), 'word kept whole: ' + w.w);
  assert.ok(!segs.some(s => s.start <= 3.35 && s.end >= 3.55), 'filler removed');
  const total = pacing.totalLength(segs);
  assert.ok(total < 7.4 - 0.8 - 1.0, 'shorter than the raw span');
  const words = pacing.remapWords(W, segs);
  assert.equal(words[0].s, 0.05);
  for (let i = 1; i < words.length; i++) assert.ok(words[i].s - words[i - 1].e <= 0.36);
  assert.equal(pacing.cutTimes(segs).length, segs.length - 1);
  assert.equal(pacing.mapTime(3.4, segs), null);
});

test('hook: picks the strongest line and plans a cold open; trims lead-in', () => {
  const segs = pacing.keepSegments(W, {});
  const h = hook.planHook(W, segs, { coldOpen: true });
  assert.equal(h.coldOpen, true);
  assert.match(h.hook.text, /700K|Nobody/);
  assert.equal(h.segments[0].coldOpen, true);
  assert.ok(h.title.length > 3);
  const noCold = hook.planHook(W, segs, { coldOpen: false });
  assert.equal(noCold.coldOpen, false);
  const t = hook.trimLeadIn([{ start: 0, end: 3 }], W, 0.2);
  assert.equal(t[0].start, 0.6);
  const llm = hook.parseLlmScores('ok {"scores":[{"i":0,"score":10},{"i":2,"score":95}]}', 4);
  assert.deepEqual(llm, [10, null, 95, null]);
});

test('emphasis: numbers, strong words and model marks win; spacing respected', () => {
  const sc = emph.scoreWords(W, { llmWords: emph.parseLlmWords('{"words":["secret"]}') });
  const best = sc.slice().sort((a, b) => b.score - a.score)[0];
  assert.ok(['$700K', 'secret.', 'Nobody'].includes(best.w));
  const marks = emph.pickMarks(sc, { per10s: 3, minGap: 1.5, duration: 7.4 });
  assert.ok(marks.length >= 2);
  for (let i = 1; i < marks.length; i++) assert.ok(marks[i].t - marks[i - 1].t >= 1.5);
  assert.ok(marks.some(m => m.w === '$700K'));
});

test('motion: zooms on marks, never the same scale twice in a row, beat snap, expression matches JS curve', () => {
  const marks = [{ t: 1, w: 'a' }, { t: 3.5, w: 'b' }, { t: 6, w: 'c' }, { t: 8.5, w: 'd' }];
  const z = motion.planZooms(marks, { scales: [1.15], hold: 1, ease: 0.1, minGap: 2, maxPer10s: 4, duration: 10, cuts: [4] });
  assert.equal(z.length, 4);
  for (let i = 1; i < z.length; i++) assert.notEqual(z[i].scale, z[i - 1].scale);
  assert.ok(z[1].t1 <= 4, 'zoom ends at the cut');
  const snapped = motion.planZooms([{ t: 1.1 }], { beatSync: true, beats: [0.5, 1.0, 1.5], ease: 0, duration: 5 });
  assert.equal(snapped[0].t0, 1);
  assert.ok(Math.abs(motion.zoomAt(z, z[0].t0 + 0.5) - z[0].scale) < 1e-6);
  assert.equal(motion.zoomAt(z, 0), 1);
  const f = motion.motionFilter(z, { duration: 10 });
  assert.match(f, /eval=frame/);
  assert.match(f, /crop=1080:1920/);
  assert.equal(motion.motionFilter([], {}), null);
  assert.ok(motion.beatZooms([0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4], { everyBeats: 4, duration: 5 }).length === 3);
});

test('captions: chunks, styles, emphasis pop, safe zone, profanity, emoji, hook', () => {
  const words = pacing.remapWords(W, pacing.keepSegments(W, {}));
  const ch = caps.chunk(words, { wordsPerLine: 3 });
  assert.ok(ch.every(c => c.length <= 3));
  const marks = [{ s: words.find(w => w.w === '$700K').s }];
  for (const style of ['pop', 'karaoke', 'bounce', 'typewriter', 'phrase']) {
    const ass = caps.buildAss(words, { c: { style, positionPct: 95, emoji: true, profanity: true }, marks, hook: { text: 'I made 700K', seconds: 2 } });
    assert.match(ass, /\[Events\]/);
    assert.match(ass, /Style: Hook/);
    const ys = [...ass.matchAll(/\\(?:pos|move)\((\d+),(\d+)/g)].map(m => Number(m[2]));
    assert.ok(ys.length && ys.every(y => y <= 1920 * 0.78), style + ' keeps captions above the bottom UI');
    assert.match(ass, /\$700K/);
    assert.match(ass, /fscx125/, style + ' pops emphasis words');
  }
  assert.equal(caps.maskWord('shit'), 's***');
  assert.equal(caps.assColor('#FF0000'), '&H000000FF');
  assert.ok(caps.safePosition(10, 'tiktok') >= 10);
  const em = caps.buildAss([{ w: 'money', s: 0, e: 0.5 }], { c: { emoji: true } });
  assert.match(em, /💰/);
});

test('sfx: placement respects rate, spacing and priority; graph and loudnorm parsing', () => {
  const placed = sfx.placeSfx({ cuts: [2, 2.3, 5], zooms: [{ t0: 3 }], marks: [{ t: 3.05 }, { t: 7 }], duration: 10 }, { per10s: 3, minGap: 0.9 });
  assert.ok(placed.length <= 3);
  for (let i = 1; i < placed.length; i++) assert.ok(placed[i].t - placed[i - 1].t >= 0.9);
  assert.equal(placed.find(p => Math.abs(p.t - 3.05) < 0.01).why, 'emphasis');
  const g = sfx.audioGraph('[a0]', placed.map((p, i) => ({ ...p, input: i + 1 })), { input: 9, volume: 0.1 });
  assert.match(g.lines.join(';'), /adelay=3050\|3050/);
  assert.match(g.lines.join(';'), /sidechaincompress/);
  const meas = sfx.parseLoudnorm('junk\n{\n"input_i" : "-20.1",\n"input_tp" : "-3.0",\n"input_lra" : "5.0",\n"input_thresh" : "-30.0",\n"target_offset" : "0.2"\n}');
  assert.equal(meas.input_i, '-20.1');
  assert.match(sfx.loudnormFilter(meas), /measured_I=-20.1.*linear=true/);
});

test('finish: ending points, loop overlay, framing, looks, export', () => {
  const words = [{ w: 'Hello', s: 0, e: 0.5 }, { w: 'there.', s: 0.6, e: 1 }, { w: 'And', s: 1.2, e: 1.4 }, { w: 'then', s: 1.5, e: 1.8 }];
  assert.equal(fin.endPoint(words, 3, 'hard'), 2.05);
  assert.equal(fin.endPoint(words, 1.6, 'loop', { minKeep: 0.5 }), 1.25);
  assert.match(fin.loopFilter('[v]', 3, 10).lines[0], /fade=t=in:st=9.65/);
  const f = fin.frameFilter({ srcW: 1920, srcH: 1080, look: 'gritty', cx: 0.6 });
  assert.match(f, /scale=3414:1920/);
  assert.match(f, /crop=1080:1920:1508:0/);
  assert.match(f, /vignette/);
  assert.ok(fin.exportArgs({ fps: 60 }).includes('120'));
  assert.match(fin.ctaAss('Follow for part 2', 10), /FOLLOW FOR PART 2/);
});

test('style score: in-range checks score 100, misses explain the fix', () => {
  const targets = { cutsPer10s: { lo: 2, hi: 4 }, lufs: { lo: -15, hi: -13 }, firstWordAt: { hi: 0.4 }, 'captions.wordsOnScreen': { lo: 1, hi: 3 } };
  const good = score.styleScore({ cutsPer10s: 3, lufs: -14, firstWordAt: 0.1, captions: { wordsOnScreen: 2 } }, targets);
  assert.equal(good.score, 100);
  const bad = score.styleScore({ cutsPer10s: 0.5, lufs: -22, firstWordAt: 1.5, captions: { wordsOnScreen: 6 } }, targets);
  assert.ok(bad.score < 40);
  assert.ok(bad.off.some(s => /Loudness is -22/.test(s)));
  assert.ok(!bad.off.join(' ').includes('\u2014'), 'no em dashes');
  assert.equal(score.checkPoints(5, { lo: 2, hi: 4 }), 0.5);
  const t = score.targetsFromAggregate({ cutsPer10s: { n: 10, p10: 1, p90: 3, median: 2 }, captions: { wordsOnScreen: { n: 5, p10: 1, p90: 4, median: 2 } } });
  assert.deepEqual(t.cutsPer10s, { lo: 1, hi: 3, median: 2 });
  assert.ok(t['captions.wordsOnScreen']);
});

test('hook: never opens or titles on a curse when a clean line exists', () => {
  const ws = [['fuck', 0, 0.3], ['that', 0.35, 0.6], ['man.', 0.65, 0.9], ['I', 1.5, 1.6], ['made', 1.65, 1.9], ['$700K', 1.95, 2.5], ['this', 2.55, 2.7], ['year.', 2.75, 3.1]].map(([w, s, e]) => ({ w, s, e }));
  const segs = pacing.keepSegments(ws, {});
  const a = hook.planHook(ws, segs, { coldOpen: true, minGain: 99 });
  assert.equal(a.coldOpen, true);
  assert.match(a.hook.text, /700K/);
  const b = hook.planHook(ws, segs, { coldOpen: false });
  assert.match(b.title, /700K/);
});

test('broll: content-word slots at the interval, media assignment prefers a matching file name, overlay graph', () => {
  const broll = require('../viral-broll.cjs');
  const ws = [['the', 1, 1.2], ['diamond', 2, 2.5], ['really', 3, 3.3], ['studio', 4.1, 4.6], ['album', 7, 7.5], ['fuck', 9, 9.3], ['chain', 12, 12.4]].map(([w, s, e]) => ({ w, s, e }));
  const slots = broll.pickSlots(ws, { every: 4, duration: 20 });
  assert.deepEqual(slots.map(s => s.word), ['diamond', 'album', 'chain']);
  const items = broll.assign(slots, ['C:/m/a.png', 'C:/m/album-cover.png']);
  assert.equal(items[1].file, 'C:/m/album-cover.png');
  const g = broll.brollFilter('[v]', items, 3, {});
  assert.match(g.lines.join(';'), /overlay=0:0:enable='between\(t,2,3.4\)'/);
  assert.deepEqual(broll.brollInputs([{ file: 'x.png', length: 1.4 }]), ['-loop', '1', '-t', '1.4', '-i', 'x.png']);
});

test('captions: emoji (off by default) are tinted their usual colour because libass draws them one-colour', () => {
  const caps = require('../viral-captions.cjs');
  const w = [{ w: 'fire', s: 0, e: 0.5 }, { w: 'now', s: 0.5, e: 0.9 }];
  const on = caps.buildAss(w, { c: { style: 'phrase', emoji: true }, marks: [], W: 1080, H: 1920, duration: 1 });
  assert.ok(on.includes(`{\\c${caps.assColor(caps.EMOJI_TINT['🔥'])}}🔥{\\c${caps.assColor('#FFFFFF')}}`));
  const off = caps.buildAss(w, { c: { style: 'phrase' }, marks: [], W: 1080, H: 1920, duration: 1 });
  assert.ok(!off.includes('🔥'));
  for (const f of require('node:fs').readdirSync(require('node:path').join(__dirname, '..', 'config', 'viral-styles')).filter(f => f.endsWith('.json') && f !== 'metrics.json')) {
    const st = JSON.parse(require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'config', 'viral-styles', f), 'utf8'));
    assert.ok(!(st.render && st.render.captions && st.render.captions.emoji), f + ' keeps emoji off');
  }
});

// Every caption effect: off by default, visible when set, and never the maths the first version read from another
// product's site. tests/caption-effects.test.cjs has the numbers.
test('captions: effects are off by default and each adds its own layer or tag when set', () => {
  const w = [{ w: 'hold', s: 0.1, e: 0.8 }, { w: 'the', s: 0.8, e: 1.0 }, { w: 'line', s: 1.0, e: 1.8 }];
  const ass = (c) => caps.buildAss(w, { c: { style: 'phrase', ...c }, W: 1080, H: 1920, duration: 2 });
  const base = ass({});
  for (const t of ['\\blur', 'CapGoo', 'CapGlow', 'CapEcho', '\\xshad', '\\fade(', '\\t(', '\\i1', '\\fn']) assert.ok(!base.includes(t), t + ' is off by default');
  const of = (a, style) => a.split('\n').filter(l => l.startsWith('Dialogue:') && l.split(',')[3] === style);
  const all = ass({ glow: 10, glowColor: '#FF3B7A', soften: 3, gooey: 4, echo: { opacity: 100, color: '#8ACE00' } });
  for (const s of ['Cap', 'CapGlow', 'CapGoo', 'CapEcho1', 'CapEcho2', 'CapEcho3']) assert.equal(of(all, s).length, of(base, 'Cap').length, s + ' has a copy of every line');
  const marked = caps.buildAss(w, { c: { style: 'karaoke', glow: 10, gooey: 4, echo: { opacity: 50, color: '#8ACE00' } }, marks: [w[0]], W: 1080, H: 1920 });
  for (const l of marked.split('\n').filter(x => /^Dialogue:.*,Cap(Glow|Goo|Echo\d),/.test(x))) assert.ok(!/\\c&H/.test(l), 'a copy in its own colour carries no word colours');
  const e2 = caps.buildAss(w, { c: { style: 'karaoke', echo: { opacity: 30 } }, W: 1080, H: 1920 });
  assert.match(e2, /CapEcho1,.*\\c&H/, 'an echo without a colour keeps the word colours');
  assert.match(ass({ shadowX: 4, shadowY: 6 }), /,Cap,,0,0,0,,\{\\xshad4\\yshad5\.9\}/, 'the shadow offset uses tags libass knows');
  assert.match(ass({ italics: true }), /\\i1/);
  assert.notStrictEqual(ass({ wordsPerLine: 8, wrapWidth: 30 }), ass({ wordsPerLine: 8 }), 'wrap width changes the lines');
  assert.equal(ass({ adsr: { afx: 'none', rfx: 'none', s: 80, sfx: 'ripple' } }), base.replace(/\{\\fad\(60,0\)\}/g, ''), 'ripple is accepted and does nothing');
});
