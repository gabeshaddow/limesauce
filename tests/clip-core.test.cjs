'use strict';
// Clipper rules (clip-core.cjs): sentences, the three part score, picking moments, word-edge
// trims, the local model's ranking, black bars and the frame, captions, and the exact ffmpeg
// arguments. No program is started here.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const core = require('../clip-core.cjs');
const SC = require('../shrink-core.cjs');

// A made-up talk laid out as timed words: sentences of ordinary speech with short pauses.
const TALK = [
  'Here is the one thing nobody tells you about making short videos.',
  'You do not need a bigger camera or a louder voice.',
  'What you need is one clear idea and a reason to keep watching.',
  'Why does that work so well?',
  'Because people decide in the first two seconds whether to stay.',
  'So I started cutting every clip at the edge of a word.',
  'The result was that people watched all the way to the end.',
  'That is the whole trick and it costs nothing at all.',
  'Now let me show you how the numbers moved over three months.',
  'In the first month almost nothing happened and I nearly quit.',
  'Then one clip did well because the first line asked a question.',
  'After that I wrote the first line before anything else.',
  'It sounds simple but it changed every video I made.',
  'If you remember one thing remember to start with the point.',
  'Thank you for listening and I will see you next time.',
];
function wordsOf(lines, { gap = 0.45, per = 0.32, start = 1 } = {}) {
  const out = []; let t = start;
  for (const line of lines) { for (const w of line.split(' ')) { out.push({ w, s: +t.toFixed(2), e: +(t + per * 0.8).toFixed(2) }); t += per; } t += gap; }
  return out;
}
const WORDS = wordsOf(TALK);
const DUR = WORDS[WORDS.length - 1].e + 2;
const LOUD = { hop: 0.5, db: Array.from({ length: Math.ceil(DUR / 0.5) }, (_, i) => (i > 20 && i < 60 ? -14 : -24)) };

test('words are cleaned: only timed words survive, in order', () => {
  const w = core.cleanWords([{ w: ' b ', s: 2, e: 2.4 }, { w: 'a', s: 1, e: 1.3 }, { w: '', s: 3, e: 4 }, { w: 'x', s: 'no', e: 1 }, null]);
  assert.deepEqual(w.map((x) => x.w), ['a', 'b']);
});

test('sentences break on end marks and on long pauses', () => {
  const s = core.sentences(WORDS);
  assert.equal(s.length, TALK.length);
  assert.equal(core.textOf(WORDS, s[3].i0, s[3].i1), 'Why does that work so well?');
  const paused = core.sentences([{ w: 'one', s: 0, e: 0.3 }, { w: 'two', s: 0.4, e: 0.7 }, { w: 'three', s: 3, e: 3.3 }]);
  assert.equal(paused.length, 2);
});

test('the total is 40% hook, 35% complete thought, 25% energy', () => {
  assert.deepEqual(core.WEIGHTS, { hook: 0.4, thought: 0.35, energy: 0.25 });
  assert.equal(core.total({ hook: 100, thought: 0, energy: 0 }), 40);
  assert.equal(core.total({ hook: 80, thought: 60, energy: 40 }), 63);
});

test('moments are found inside the asked length, start and end on sentences, and do not overlap much', () => {
  const r = core.findMoments({ words: WORDS, loud: LOUD, duration: DUR, settings: { minSeconds: 8, maxSeconds: 20, count: 4 } });
  assert.ok(r.clips.length >= 2 && r.clips.length <= 4);
  assert.ok(r.considered >= r.clips.length);
  assert.equal(r.energyFrom, 'audio');
  const starts = new Set(core.sentences(WORDS).map((s) => WORDS[s.i0].w));
  for (const c of r.clips) {
    const len = c.end - c.start;
    assert.ok(len >= 8 - 0.5 && len <= 20 + 0.5, 'length ' + len);
    assert.ok(starts.has(c.text.split(' ')[0]), 'starts a sentence: ' + c.text.slice(0, 30));
    assert.match(c.text, /[.?!]$/);
    assert.ok(c.score >= 0 && c.score <= 100);
    for (const k of ['hook', 'thought', 'energy']) assert.ok(c.scores[k] >= 0 && c.scores[k] <= 100);
    assert.equal(c.score, core.total(c.scores));
    assert.equal(c.by, 'rules');
    assert.ok(c.reason.length > 10 && !/[\u2014\u2013]/.test(c.reason));
    assert.ok(c.title.length > 0 && c.title.length <= 60);
  }
  for (let i = 0; i < r.clips.length; i++) for (let j = i + 1; j < r.clips.length; j++) assert.ok(core.overlap(r.clips[i], r.clips[j]) <= 0.15 + 1e-9);
  const sorted = [...r.clips].sort((a, b) => b.score - a.score);
  assert.deepEqual(r.clips.map((c) => c.start), sorted.map((c) => c.start));
});

test('with no loudness the energy says it came from the pace of the words', () => {
  const r = core.findMoments({ words: WORDS, loud: null, duration: DUR, settings: { minSeconds: 8, maxSeconds: 20, count: 3 } });
  assert.equal(r.energyFrom, 'pace');
  assert.equal(r.clips[0].facts.energy.from, 'pace');
});

test('nothing fits: no clips, not an error', () => {
  const r = core.findMoments({ words: WORDS.slice(0, 5), duration: 4, settings: { minSeconds: 30, maxSeconds: 60, count: 3 } });
  assert.deepEqual(r.clips, []);
});

test('a video shorter than the asked length gives shorter clips and says so', () => {
  const end = WORDS.findIndex((w) => /[.?!]$/.test(w.w) && w.e > 9), words = WORDS.slice(0, end + 1);
  const r = core.findMoments({ words, duration: words[end].e + 0.5, settings: { minSeconds: 60, maxSeconds: 120, count: 3 } });
  assert.ok(r.clips.length >= 1); assert.equal(r.shorter, true); assert.equal(r.settings.minSeconds, 60);
  assert.equal(core.findMoments({ words: WORDS, duration: DUR, settings: { minSeconds: 8, maxSeconds: 20, count: 3 } }).shorter, false);
});

test('find settings are kept inside the limits and the band stays a band', () => {
  assert.deepEqual(core.normalizeFind(null), core.DEFAULT_FIND);
  const f = core.normalizeFind({ minSeconds: 1, maxSeconds: 9999, count: 400 });
  assert.equal(f.minSeconds, core.LIMITS.minSeconds[0]);
  assert.equal(f.maxSeconds, core.LIMITS.maxSeconds[1]);
  assert.equal(f.count, core.LIMITS.count[1]);
  const g = core.normalizeFind({ minSeconds: 60, maxSeconds: 20, count: 2 });
  assert.ok(g.maxSeconds > g.minSeconds);
});

test('a trim snaps to word edges and never lands inside the next word', () => {
  const i = 12;
  const inT = core.edgeIn(WORDS, i), outT = core.edgeOut(WORDS, i, DUR);
  assert.ok(inT >= WORDS[i - 1].e && inT <= WORDS[i].s);
  assert.ok(outT >= WORDS[i].e && outT <= WORDS[i + 1].s);
  const a = core.snapTime(WORDS[i].s - 0.02, WORDS, 'start');
  assert.deepEqual([a.snapped, a.word, a.t], [true, i, inT]);
  const far = core.snapTime(DUR + 30, WORDS, 'start');
  assert.equal(far.snapped, false);
  const r = core.snapRange(WORDS[4].s + 0.05, WORDS[30].e - 0.05, WORDS, DUR);
  assert.equal(r.start, core.edgeIn(WORDS, 4));
  assert.equal(r.end, core.edgeOut(WORDS, 30, DUR));
  assert.ok(r.snappedStart && r.snappedEnd);
  const tiny = core.snapRange(5, 5.1, WORDS, DUR);
  assert.ok(tiny.end - tiny.start >= core.LIMITS.clip[0] - 1e-9);
});

test('the words of a clip are counted from the clip start', () => {
  const cw = core.clipWords(WORDS, WORDS[10].s, WORDS[20].e);
  assert.equal(cw.length, 11);
  assert.equal(cw[0].s, 0);
  assert.equal(cw[0].w, WORDS[10].w);
});

test('a trimmed range gets its own honest score', () => {
  const s = core.sentences(WORDS);
  const whole = core.scoreRange({ words: WORDS, loud: LOUD, start: WORDS[s[3].i0].s, end: WORDS[s[7].i1].e });
  const cut = core.scoreRange({ words: WORDS, loud: LOUD, start: WORDS[s[3].i0 + 2].s, end: WORDS[s[7].i1 - 3].e });
  assert.equal(whole.score, core.total(whole.scores));
  assert.ok(cut.scores.thought < whole.scores.thought, 'ending mid sentence scores lower as a thought');
});

test('the local model ranking: asked plainly, read strictly, applied with measured energy kept', () => {
  const found = core.findMoments({ words: WORDS, loud: LOUD, duration: DUR, settings: { minSeconds: 8, maxSeconds: 20, count: 3 } });
  const msgs = core.rankMessages(found.pool);
  assert.equal(msgs[msgs.length - 1].role, 'user');
  assert.ok(msgs.map((m) => m.content).join('\n').includes(found.pool[0].text.slice(0, 40)));
  assert.match(msgs[1].content, /Do not invent facts/);
  const answer = 'Sure.\n```json\n' + JSON.stringify({ clips: found.pool.map((_, i) => ({ id: i + 1, hook: i === 1 ? 9.5 : 3, complete: i === 1 ? 9 : 4, title: i === 1 ? 'The question that works' : '', reason: i === 1 ? 'Opens with a question \u2014 and answers it.' : 'Slow start.' })) }) + '\n```';
  const ranking = core.parseRanking(answer, found.pool.length);
  assert.equal(ranking.size, found.pool.length);
  assert.equal(core.parseRanking('I cannot help with that', found.pool.length), null);
  assert.equal(core.parseRanking('{"clips":[{"id": 99, "hook": 5, "complete": 5}]}', found.pool.length), null, 'an id that is not on the list is not used');
  assert.equal(core.parseRanking('{"clips":[{"id": 1, "hook": 55, "complete": -3}]}', 3).get(0).hook, 100, 'numbers are kept inside 0 to 100');
  const picked = core.applyRanking(found.pool, ranking, 3);
  assert.equal(picked[0].start, found.pool[1].start);
  assert.equal(picked[0].by, 'model');
  assert.equal(picked[0].scores.hook, 95); assert.equal(picked[0].scores.thought, 90);
  assert.equal(picked[0].title, 'The question that works');
  assert.equal(picked[0].scores.energy, found.pool[1].scores.energy, 'energy stays the measured number');
  assert.equal(picked[0].score, core.total(picked[0].scores));
  assert.ok(!/[\u2014\u2013]/.test(picked[0].reason));
  assert.ok(picked[0].rules && typeof picked[0].rules.scores.hook === 'number', 'the rule scores are kept beside the model ones');
  const some = core.applyRanking(found.pool, new Map([[0, ranking.get(0)]]), 3);
  assert.ok(some.some((c) => c.by === 'rules'), 'clips the model skipped keep the rules');
});

test('black bars: read from cropdetect, only trusted when most frames agree', () => {
  assert.deepEqual(core.parseCropdetect('[Parsed_cropdetect_0 @ 0] x1:0 x2:1919 y1:138 y2:941 w:1920 h:800 x:0 y:140 pts:1 t:0.03 crop=1920:800:0:140'), { w: 1920, h: 800, x: 0, y: 140 });
  assert.equal(core.parseCropdetect('nothing here'), null);
  const bars = Array(5).fill({ w: 1920, h: 800, x: 0, y: 140 });
  assert.deepEqual(core.contentBox(bars, 1920, 1080), { x: 0, y: 140, w: 1920, h: 800 });
  assert.equal(core.contentBox(Array(5).fill({ w: 1920, h: 1072, x: 0, y: 4 }), 1920, 1080), null, 'a few pixels are not bars');
  assert.equal(core.contentBox([{ w: 1920, h: 800, x: 0, y: 140 }], 1920, 1080), null, 'one frame is not enough');
  assert.equal(core.cropdetectArgs({ input: 'a.mp4', t: 12 }).includes('a.mp4'), true);
});

test('the frame: centre crop in every shape, clamped, even numbers, inside the bars', () => {
  const tall = core.cropRect({ srcW: 1920, srcH: 1080, aspect: '9:16' });
  assert.deepEqual([tall.w, tall.h, tall.x, tall.y], [608, 1080, 656, 0]);
  const sq = core.cropRect({ srcW: 1920, srcH: 1080, aspect: '1:1' });
  assert.deepEqual([sq.w, sq.h, sq.x], [1080, 1080, 420]);
  const wide = core.cropRect({ srcW: 1920, srcH: 1080, aspect: '16:9' });
  assert.equal(wide.full, true);
  const left = core.cropRect({ srcW: 1920, srcH: 1080, aspect: '9:16', cx: 0, cy: 0.5 });
  assert.equal(left.x, 0);
  const right = core.cropRect({ srcW: 1920, srcH: 1080, aspect: '9:16', cx: 1 });
  assert.equal(right.x + right.w, 1920);
  const content = { x: 0, y: 140, w: 1920, h: 800 };
  const inBars = core.cropRect({ srcW: 1920, srcH: 1080, aspect: '9:16', content });
  assert.ok(inBars.y >= 140 && inBars.y + inBars.h <= 940);
  assert.equal(inBars.w % 2, 0); assert.equal(inBars.h % 2, 0);
  assert.equal(core.cropRect({ srcW: 1920, srcH: 1080, aspect: '16:9', content }).full, true, 'a wide clip of a wide video keeps the whole frame');
  const from9x16 = core.cropRect({ srcW: 1080, srcH: 1920, aspect: '16:9' });
  assert.deepEqual([from9x16.w, from9x16.h], [1080, 608]);
  const c = core.clampCentre({ srcW: 1920, srcH: 1080, aspect: '9:16', cx: 0, cy: 0 });
  assert.ok(c.cx > 0.1 && c.cx < 0.2);
});

test('the output is the full shape, enlarged at most twice, and says when it is enlarged', () => {
  assert.deepEqual(core.outputSize({ srcW: 1920, srcH: 1080, aspect: '9:16' }), { w: 1080, h: 1920, enlarged: true });
  assert.deepEqual(core.outputSize({ srcW: 3840, srcH: 2160, aspect: '9:16' }), { w: 1080, h: 1920, enlarged: false });
  const small = core.outputSize({ srcW: 640, srcH: 360, aspect: '9:16' });
  assert.deepEqual([small.w, small.h], [406, 720]);
  assert.deepEqual(core.outputSize({ srcW: 1920, srcH: 1080, aspect: '16:9' }), { w: 1920, h: 1080, enlarged: false });
});

test('the face centre is the middle face, and none when faces are rare', () => {
  const samples = [0.58, 0.6, 0.62, 0.61, 0.59, 0.95].map((cx, i) => ({ t: i, faces: [{ cx, cy: 0.4, fw: 0.2, fh: 0.3, s: 0.9 }] }));
  const f = core.faceCentre(samples);
  assert.ok(Math.abs(f.cx - 0.6) < 0.02 && Math.abs(f.cy - 0.4) < 0.01);
  assert.equal(f.found, 6); assert.equal(f.sampled, 6);
  const rare = Array.from({ length: 12 }, (_, t) => ({ t, faces: t === 3 ? [{ cx: 0.5, cy: 0.5, fw: 0.1, fh: 0.1, s: 0.9 }] : [] }));
  assert.equal(core.faceCentre(rare), null, 'a face in 1 of 12 frames does not move the frame');
  assert.equal(core.faceCentre([{ t: 0, faces: [{ cx: 0.5, cy: 0.5, fw: 0.1, fh: 0.1, s: 0.2 }] }]), null, 'a weak guess is not a face');
});

test('an edit is normalised: only real choices, centre inside the picture, no long dash in a title', () => {
  const e = core.normalizeEdit({ aspect: '4:3', reframe: 'zoom', cx: 7, cy: -2, captions: 'neon', highlight: false, title: 'A \u2014 B', showTitle: 1 });
  assert.equal(e.aspect, '9:16'); assert.equal(e.reframe, 'center'); assert.equal(e.captions, 'pop');
  assert.equal(e.cx, 1); assert.equal(e.cy, 0); assert.equal(e.highlight, false); assert.equal(e.showTitle, true);
  assert.equal(e.title, 'A, B');
  const kept = core.normalizeEdit({ aspect: '1:1' }, { ...core.DEFAULT_EDIT, captions: 'box', title: 'Keep' });
  assert.deepEqual([kept.aspect, kept.captions, kept.title], ['1:1', 'softbox', 'Keep'], 'a clip saved with an old caption look gets the closest new one');
  assert.deepEqual(core.centreOf({ reframe: 'center', cx: 0.9, cy: 0.9 }), { cx: 0.5, cy: 0.5 });
  assert.deepEqual(core.centreOf({ reframe: 'face', cx: 0.6, cy: 0.4 }), { cx: 0.6, cy: 0.4 });
});

const PROBE = { duration: 600, width: 1920, height: 1080, fps: 30, codec: 'h264', hasAudio: true, content: null };
const CAPS_HW = SC.buildCaps(new Set(['libx264', 'h264_nvenc', 'aac']), new Set(['h264_nvenc']));
const CAPS_SW = SC.buildCaps(new Set(['libx264', 'aac']), new Set());

test('an export plan: fast seek, exact length, crop then scale, captions last, MP4 that starts fast', () => {
  const plan = core.planExport({ input: 'C:/v/talk.mp4', probe: PROBE, start: 100, end: 130.5, edit: { ...core.DEFAULT_EDIT, title: 'A good one' }, exportOpts: { quality: 'standard', encoder: 'hardware' }, caps: CAPS_HW, outDir: 'C:/out' });
  assert.equal(plan.ok, true);
  assert.equal(plan.duration, 30.5);
  assert.deepEqual([plan.outW, plan.outH, plan.enlarged], [1080, 1920, true]);
  assert.equal(plan.hardware, true);
  assert.equal(path.basename(plan.out), 'A good one 9x16.mp4');
  const args = core.exportArgs(plan, { subs: 'subs.ass', fontsDir: 'C:/app/fonts' });
  assert.ok(args.indexOf('-ss') < args.indexOf('-i'), 'seeks before reading');
  assert.equal(args[args.indexOf('-ss') + 1], '100.000');
  assert.equal(args[args.indexOf('-t') + 1], '30.500');
  const vf = args[args.indexOf('-filter_complex') + 1];
  assert.match(vf, /crop=608:1080:656:0/);
  assert.match(vf, /scale=1080:1920/);
  assert.ok(args.includes('192k') && args.includes('-map_metadata'));
  assert.ok(vf.indexOf('crop=') < vf.indexOf('scale=') && vf.indexOf('scale=') < vf.indexOf('subs.ass'));
  assert.match(vf, /fontsdir='C\\:\/app\/fonts'/);
  assert.ok(args.includes('h264_nvenc'));
  assert.ok(args.includes('+faststart'));
  assert.ok(args.includes('aac'));
  assert.equal(args[args.length - 1], plan.out);
  const sw = core.planExport({ input: 'C:/v/talk.mp4', probe: PROBE, start: 0, end: 10, edit: core.DEFAULT_EDIT, exportOpts: { quality: 'high', encoder: 'hardware' }, caps: CAPS_SW, outDir: 'C:/out' });
  assert.equal(sw.hardware, false);
  assert.ok(core.exportArgs(sw).includes('libx264'));
});

test('an export plan refuses a bad range and never overwrites a file', () => {
  assert.equal(core.planExport({ input: 'a.mp4', probe: PROBE, start: 50, end: 50.2, edit: core.DEFAULT_EDIT, caps: CAPS_SW, outDir: 'C:/out' }).ok, false);
  assert.equal(core.planExport({ input: 'a.mp4', probe: { width: 0, height: 0 }, start: 0, end: 10, edit: core.DEFAULT_EDIT, caps: CAPS_SW, outDir: 'C:/out' }).ok, false);
  const taken = new Set([path.join('C:/out', 'Same 9x16.mp4')]);
  const plan = core.planExport({ input: 'a.mp4', probe: PROBE, start: 0, end: 10, edit: { ...core.DEFAULT_EDIT, title: 'Same' }, caps: CAPS_SW, outDir: 'C:/out', exists: (p) => taken.has(p) });
  assert.notEqual(path.basename(plan.out), 'Same 9x16.mp4');
  assert.match(path.basename(plan.out), /^Same 9x16.+\.mp4$/);
});

test('fit keeps the whole picture on a soft copy of itself; the preview is small and quick', () => {
  const plan = core.planExport({ input: 'a.mp4', probe: PROBE, start: 0, end: 10, edit: { ...core.DEFAULT_EDIT, reframe: 'fit' }, caps: CAPS_SW, outDir: 'C:/out' });
  const args = core.exportArgs(plan);
  const vf = args[args.indexOf('-filter_complex') + 1];
  assert.match(vf, /boxblur/); assert.match(vf, /overlay/); assert.ok(!/\[0:v\]crop=608/.test(vf));
  assert.deepEqual([plan.outW, plan.outH], [1080, 1920]);
  const pv = core.previewArgs(plan, { output: 'C:/tmp/p.mp4', height: 640 });
  assert.ok(pv.includes('libx264') && pv.includes('ultrafast'));
  assert.equal(pv[pv.length - 1], 'C:/tmp/p.mp4');
  assert.match(pv.join(' '), /360:640/);
});

test('small helpers: paths in filters, the sound, poster time, overall percent', () => {
  assert.equal(core.filterPath("C:\\a b\\it's.ass"), "'C\\:/a b/it\\'s.ass'");
  const a = core.audioArgs({ input: 'a.mp4', output: 's.wav' });
  assert.ok(a.includes('16000') && a.includes('-vn'));
  assert.equal(core.posterTime(10, 40), 11); assert.equal(core.posterTime(10, 11), 10.5);
  assert.equal(core.overallPercent(0, 0), 0); assert.equal(core.overallPercent(2, 0.5), 50); assert.equal(core.overallPercent(4, 1), 100);
  assert.equal(core.STAGES.length, 5);
  assert.equal(core.noLongDash('a \u2014 b \u2013 c'), 'a, b, c');
  assert.ok(core.titleFor('This is a very long opening sentence that keeps going and going past the limit, with more.', 40).length <= 40);
});

// ---------- found in review ----------

test('what the speech model is doing is said in plain words, for a short video and a long one', () => {
  assert.equal(core.speechDetail({ p: 0, note: 'loaded' }), 'Getting ready to listen');
  assert.equal(core.speechDetail({ p: 0, note: 'listening', pieces: 1 }), 'Listening to the video');
  assert.equal(core.speechDetail({ p: 0, note: 'listening', pieces: 4 }), 'Listening to part 1 of 4');
  assert.equal(core.speechDetail({ p: 0.25, piece: 1, pieces: 4, words: 950 }), 'Part 1 of 4 done, 950 words so far');
  assert.equal(core.speechDetail({ p: 1, piece: 1, pieces: 1, words: 306 }), '306 words written down');
  assert.equal(core.speechDetail({ p: 1, note: 'done', words: 4284 }), '4,284 words written down', 'the last note no longer says the model is loading');
  assert.equal(core.speechDetail({ p: 1, note: 'done' }), 'The words are written down');
  assert.equal(core.speechDetail(null), 'Getting ready to listen');
});

// ---------- scores that tell the truth ----------
test('a clip that is louder than other parts of its length is called louder, and a flat recording is never called calm', () => {
  const found = core.findMoments({ words: WORDS, loud: LOUD, duration: DUR, settings: { minSeconds: 8, maxSeconds: 16, count: 5 } });
  const loudest = [...found.clips].sort((a, b) => b.facts.energy.loudPct - a.facts.energy.loudPct)[0];
  assert.ok(loudest.start < 32 && loudest.end > 8, 'the loud part of the talk is seconds 10 to 30');
  assert.ok(loudest.facts.energy.loudPct >= 70, String(loudest.facts.energy.loudPct));
  const flat = core.findMoments({ words: WORDS, loud: { hop: 0.5, db: LOUD.db.map(() => -20) }, duration: DUR, settings: { minSeconds: 8, maxSeconds: 16, count: 5 } });
  assert.ok(flat.clips.every((c) => !/Calmer/.test(c.reason)), flat.clips.map((c) => c.reason).join(' | '));
});
test('only the first sentence is the opening: a number or a "you" further on is not a hook', () => {
  const w = wordsOf(['It was raining.', 'Then you paid 500 dollars for a chair.']);
  const h = core.hookFacts(w, core.sentences(w), 0).facts;
  assert.deepEqual([h.number, h.you], [false, false]);
});
test('hellos, goodbyes and adverts score low', () => {
  const w = wordsOf(['Most people quit a week too early.', 'Thanks for watching and subscribe for more.']), s = core.sentences(w);
  assert.ok(core.hookFacts(w, s, 1).score < core.hookFacts(w, s, 0).score - 30);
  assert.match(core.scoreRange({ words: w, start: 0, end: 99 }).reason, /goodbye/);
});
test('every clip gets its own headline, taken from what is said and short enough to read', () => {
  const found = core.findMoments({ words: WORDS, loud: LOUD, duration: DUR, settings: { minSeconds: 8, maxSeconds: 20, count: 6 } });
  const titles = found.clips.map((c) => c.title), said = TALK.join(' ').toLowerCase();
  assert.equal(new Set(titles).size, titles.length, titles.join(' | '));
  for (const t of titles) { assert.ok(t.length <= core.TITLE_MAX, t); assert.ok(said.includes(t.toLowerCase().replace(/[?!]$/, '')), t); assert.ok(!/^(and|so|but)\b/i.test(t)); }
});

// ---------- layouts ----------
const HD = { srcW: 1920, srcH: 1080, aspect: '9:16' };
const at = (list) => list.map((faces, i) => ({ t: i, faces: faces.map(([cx, cy, fh]) => ({ cx, cy, fw: fh * 0.45, fh, s: 0.9 })) }));
test('the layout follows who is in the picture, and a clip with no face is never cropped through a person', () => {
  const auto = (list, o = {}) => core.autoLayout(core.readFaces(at(list)), { ...HD, ...o });
  assert.equal(auto(Array(10).fill([])), 'fit');
  assert.equal(core.autoLayout(null, HD), 'fit', 'nobody has looked for faces yet');
  assert.equal(auto(Array(10).fill([[0.6, 0.4, 0.3]])), 'face');
  assert.equal(auto(Array(10).fill([[0.25, 0.4, 0.3], [0.75, 0.4, 0.28]])), 'stack');
  const two = [[0.17, 0.4, 0.3], [0.5, 0.4, 0.28]];
  assert.equal(auto(Array(10).fill([...two, [0.83, 0.4, 0.3]])), 'fit', 'three people all the time: nobody is left out');
  assert.equal(auto(Array(10).fill([...two, [0.83, 0.4, 0.3]]), { aspect: '1:1' }), 'fit');
  assert.equal(auto(Array(10).fill([...two, [0.83, 0.4, 0.1]])), 'stack', 'somebody small behind the two');
  assert.equal(auto([...Array(5).fill(two), ...Array(5).fill([...two, [0.83, 0.4, 0.3]])]), 'stack', 'a third one who comes and goes');
  assert.equal(auto(Array(10).fill([[0.15, 0.8, 0.15]])), 'cam', 'a small face in a corner is a webcam');
  assert.equal(auto([...Array(5).fill([[0.25, 0.4, 0.3]]), ...Array(5).fill([[0.75, 0.4, 0.3]])]), 'face', 'two people who are never there together are cuts, not a stack');
  assert.equal(auto([...Array(6).fill([[0.15, 0.8, 0.15]]), ...Array(4).fill([[0.3, 0.4, 0.3]])]), 'face', 'a corner face for only part of the clip: two fixed parts would cut the rest wrong');
  assert.equal(auto([...Array(6).fill([[0.25, 0.4, 0.3], [0.75, 0.4, 0.28]]), ...Array(4).fill([[0.5, 0.4, 0.4]])]), 'face', 'two people, then one of them close up');
  assert.equal(auto([...Array(4).fill([[0.6, 0.4, 0.3]]), ...Array(6).fill([])]), 'fit', 'mostly slides, with a face now and then');
  assert.equal(auto(Array(10).fill([[0.5, 0.4, 0.3]]), { srcW: 1080, srcH: 1920 }), 'center', 'a tall video already fits');
  assert.equal(auto(Array(10).fill([[0.6, 0.4, 0.3]]), { aspect: '16:9' }), 'center');
});
test('every layout fills the picture, keeps the shapes true and stays inside the video', () => {
  const faces = core.readFaces(at(Array(10).fill([[0.25, 0.4, 0.3], [0.75, 0.4, 0.28]])));
  for (const aspect of ['9:16', '1:1', '16:9']) for (const reframe of core.REFRAMES) {
    const edit = core.normalizeEdit({ aspect, reframe, ...core.layoutBoxes(reframe, faces, { ...HD, aspect }) }), A = core.ASPECTS[aspect];
    const f = core.framing({ ...HD, edit, outW: A.w, outH: A.h });
    for (const p of f.parts) {
      assert.ok(p.sx >= 0 && p.sy >= 0 && p.sx + p.sw <= 1920 && p.sy + p.sh <= 1080, reframe + ' ' + aspect);
      assert.ok(Math.abs(p.sw / p.sh / (p.dw / p.dh) - 1) < 0.02, `${reframe} ${aspect} is stretched`);
    }
    const covered = f.parts.reduce((n, p) => n + p.dw * p.dh, 0);
    assert.equal(f.bg || Math.abs(covered - A.w * A.h) < 1, true, `${reframe} ${aspect} leaves a hole`);
  }
  const two = core.framing({ ...HD, edit: core.normalizeEdit({ reframe: 'stack', ...core.layoutBoxes('stack', faces, HD) }), outW: 1080, outH: 1920 });
  const mid = (p) => (p.sx + p.sw / 2) / 1920;
  assert.ok(Math.abs(mid(two.parts[0]) - 0.25) < 0.03 && Math.abs(mid(two.parts[1]) - 0.75) < 0.03, 'each half sits on its own person');
  assert.equal(two.seam, 0.5);
});
test('the frame glides after a face that walks, holds still for one that sits, and jumps on a cut in the video', () => {
  const walk = core.facePath(core.readFaces(at(Array.from({ length: 20 }, (_, i) => [[0.3 + i * 0.02, 0.4, 0.3]]))), HD);
  assert.ok(walk.length >= 2 && walk.length <= 4 && walk.slice(1).every((m) => m.d > 0));
  const mid = core.framing({ ...HD, edit: core.normalizeEdit({ reframe: 'face', cx: 0.3, cy: 0.4 }), outW: 1080, outH: 1920, path: walk, start: 9.5 }).parts[0];
  assert.ok(Math.abs((mid.sx + mid.sw / 2) / 1920 - 0.49) < 0.02, 'a clip that starts in the middle of a walk starts on the face');
  assert.deepEqual(core.facePath(core.readFaces(at(Array.from({ length: 20 }, (_, i) => [[0.5 + (i % 2) * 0.02, 0.4, 0.3]]))), HD), []);
  const jump = core.facePath(core.readFaces(at(Array.from({ length: 20 }, (_, i) => [[i < 10 ? 0.25 : 0.75, 0.4, 0.3]]))), HD);
  assert.equal(jump.length, 2); assert.equal(jump[1].d, 0);
  // the face finder says when the picture itself jumped: the frame moves at that very moment, for a small step too
  const seen = at(Array.from({ length: 20 }, (_, i) => [[i < 10 ? 0.25 : 0.33, 0.4, 0.3]])); seen[10].cut = 9.12;
  assert.deepEqual(core.facePath(core.readFaces(seen), HD), [{ t: 0, cx: 0.25, d: 0 }, { t: 9.12, cx: 0.33, d: 0 }]);
  const expr = core.pathExpr([{ x: 100, t: 0, d: 0 }, { x: 300, t: 2, d: 0.7 }, { x: 50, t: 5, d: 0 }]);
  assert.equal(expr, '100+200*clip((t-2)/0.7,0,1)-250*gte(t,5)');
});
test('cutting the pauses keeps every word, drops the ums, and works in whole frames', () => {
  const w = [{ w: 'One', s: 0.2, e: 0.5 }, { w: 'um,', s: 0.9, e: 1.2 }, { w: 'two', s: 1.6, e: 2 }, { w: 'three.', s: 2.1, e: 2.6 }, { w: 'Four', s: 5, e: 5.4 }];
  const keep = core.cutPauses(w, 6, 30), left = core.lengthOf(keep, 6);
  assert.ok(left < 3.6 && left > 2, String(left));
  for (const x of keep) for (const v of [x.a, x.b]) assert.ok(Math.abs(v * 30 - Math.round(v * 30)) < 0.01);
  for (const x of w.filter((q) => q.w !== 'um,')) assert.ok(keep.some((k) => k.a <= x.s && k.b >= x.e), x.w + ' is whole');
  assert.ok(!keep.some((k) => k.a <= 0.95 && k.b >= 1.15), 'the um is gone');
  const after = core.wordsAfterCuts(w, keep);
  assert.deepEqual(after.map((x) => x.w), ['One', 'two', 'three.', 'Four']);
  assert.ok(after.every((x, i) => x.e <= left + 0.01 && (!i || x.s >= after[i - 1].e - 0.001)));
  assert.equal(core.cutPauses([{ w: 'a', s: 0, e: 0.4 }, { w: 'b', s: 0.5, e: 0.9 }], 1), null, 'nothing worth cutting');
});

// ---------- where a clip ends ----------
const spoken = (lines) => { const out = []; let t = 0.5; for (const l of lines) { for (const w of l.split(' ')) { out.push({ w, s: +t.toFixed(2), e: +(t + 0.26).toFixed(2) }); t += 0.3; } t += 0.6; } return out; };
test('a clip does not end on a question or run on into the next subject', () => {
  const words = spoken([
    'What was the biggest mistake you made in the first year?', 'The biggest mistake I ever made was saying yes to everybody.', 'I had forty orders on the wall and only two hands to build them.', 'Every single chair went out late and one of them came straight back.',
    'What would you tell somebody who is afraid to start today?', 'Tell them the first one is always bad and nobody will ever see it.', 'Then build the second one the very next morning before breakfast.',
    'Now a quick word about the opening hours for the week.', 'The front desk is open from nine to five on every weekday.', 'The side door stays shut because the lock is still broken.', 'The blue bins are for paper and the green ones for glass.',
  ]);
  const upTo = (last) => core.scoreRange({ words, start: 0, end: words.filter((w) => w.w === last)[0].e + 0.1 });
  const whole = upTo('back.'), question = upTo('today?'), next = upTo('week.');
  assert.ok(question.scores.thought <= whole.scores.thought - 20, JSON.stringify([whole.scores, question.scores]));
  assert.match(question.reason, /Ends on a question/);
  assert.ok(next.scores.thought < whole.scores.thought, 'it runs on into the opening hours');
  assert.match(next.reason, /something else/);
});
test('two people are only put above each other when both are there nearly all the time', () => {
  const two = [{ cx: 0.25, cy: 0.4, fw: 0.1, fh: 0.2, s: 0.9 }, { cx: 0.75, cy: 0.4, fw: 0.1, fh: 0.2, s: 0.9 }];
  const faces = (both) => core.readFaces(Array.from({ length: 10 }, (_, i) => ({ t: i, faces: i < both ? two : two.slice(0, 1) })));
  const size = { srcW: 1920, srcH: 1080, aspect: '9:16' };
  assert.equal(core.autoLayout(faces(10), size), 'stack');
  assert.equal(core.autoLayout(faces(6), size), 'face', 'the second half would be an empty wall');
});

test('a moment without a face next to a cut never makes the frame slide across the picture', () => {
  const at = (t, cx, cut) => ({ t, ...(cut ? { cut } : {}), faces: cx == null ? [] : [{ cx, cy: 0.4, fw: 0.1, fh: 0.2, s: 0.9 }] });
  const size = { srcW: 1920, srcH: 1080, aspect: '9:16' };
  const known = core.facePath(core.readFaces([at(1, 0.36), at(2, 0.36), at(3, null, 2.4), at(4, 0.64), at(5, 0.64), at(6, 0.64)]), size);
  assert.deepEqual(known.map((x) => [x.t, x.d]), [[0, 0], [2.4, 0]], 'it jumps with the cut');
  const unknown = core.facePath(core.readFaces([at(1, 0.36), at(2, 0.36), at(3, null), at(4, 0.64), at(5, 0.64), at(6, 0.64)]), size);
  assert.ok(unknown.every((x) => x.d === 0), JSON.stringify(unknown));
});
test('a fast walk is followed all the way; only a cut or another person makes the frame jump', () => {
  const size = { srcW: 1920, srcH: 1080, aspect: '9:16' }, look = (t, cx, more) => ({ t, faces: [{ cx, cy: 0.4, fw: 0.1, fh: 0.2, s: 0.9 }], ...more });
  const where = (way, t) => way.reduce((x, m, i) => (i === 0 ? m.cx : x + (m.cx - way[i - 1].cx) * (m.d ? Math.max(0, Math.min(1, (t - m.t) / m.d)) : t >= m.t ? 1 : 0)), 0);
  const cx = (t) => 0.1 + 0.8 * Math.min(1, t / 2.5), run = Array.from({ length: 21 }, (_, i) => look(i / 4, cx(i / 4), i % 4 ? { extra: true } : {}));
  const f = core.readFaces(run, { close: true }), way = core.facePath(f, size);
  assert.equal(f.sampled, 6, 'closer looks do not count for who is there'); assert.ok(f.people.length > 0);
  for (let t = 0; t <= 5; t += 0.1) assert.ok(Math.abs(where(way, t) - cx(t)) < 0.04, `${t}: ${where(way, t)}`);
  assert.ok(way.slice(1).every((m) => m.d > 0), 'no jumps');
  // another person, over there at once, without a cut
  const other = core.facePath(core.readFaces(Array.from({ length: 21 }, (_, i) => look(i / 4, i < 10 ? 0.2 : 0.75)), { close: true }), size);
  assert.deepEqual(other.map((m) => [m.t, m.cx, m.d]), [[0, 0.2, 0], [2.38, 0.75, 0]]);
  // somebody who never stays anywhere is still a person to follow
  const all = core.readFaces(Array.from({ length: 24 }, (_, i) => look(i, 0.05 + ((i * 7) % 23) / 25)), { close: true }); assert.ok(all.people.length >= 1); assert.equal(core.autoLayout(all, size), 'face');
});
test('a clip with very many cuts and pauses gives ffmpeg sums it can still read', () => {
  const deep = (s) => { let n = 0, most = 0; for (const part of s.split(/[()]/)) most = Math.max(most, part.split('+').length); void n; return most; };
  assert.equal(core.addUp(['a', 'b', 'c']), 'a+b+c');
  const long = core.addUp(Array.from({ length: 500 }, (_, i) => 'x' + i)); assert.ok(deep(long) <= 41, 'never a hundred in one row'); assert.equal(long.match(/x/g).length, 500);
  const way = Array.from({ length: 200 }, (_, i) => ({ t: i, x: i % 2 ? 50 : 10, d: 0 })), t = 77.5, sum = core.pathExpr(way).replace(/gte\(t,(\d+)\)/g, (_, n) => (t >= Number(n) ? 1 : 0));
  assert.equal(Function('return ' + sum)(), 50);
});
test('what words keep off: the face where it is on the finished picture, other people, and text in the video', () => {
  const size = { srcW: 1920, srcH: 1080 }, at = (t, cy, fh, more) => ({ t, faces: [{ cx: 0.5, cy, fw: 0.2, fh, s: 0.9 }], ...more });
  const faces = core.readFaces([1, 2, 3, 4].map((t) => at(t, 0.5, 0.3))), out = { outW: 1080, outH: 1920 };
  const view = (reframe) => core.framing({ ...size, ...out, edit: core.normalizeEdit({ reframe, cx: 0.5, cy: 0.5 }) });
  const chin = (f, v, o) => Math.max(0, ...core.keepClear(f, v, { ...size, ...out, ...o }).map((b) => b.y1));
  assert.ok(Math.abs(chin(faces, view('face')) - 0.668) < 0.003); assert.ok(Math.abs(chin(faces, view('fit')) - (0.41 + 0.168 * 0.316)) < 0.004, 'the whole picture is smaller, so the chin is higher');
  const old = { ...faces, path: faces.path.map(({ fh, ...p }) => p) }; assert.ok(Math.abs(chin(old, view('face')) - 0.668) < 0.003, 'clips from before this version know the size of the person');
  assert.deepEqual(core.keepClear(null, view('face'), { ...size, ...out }), []);
  assert.ok(chin(core.readFaces([at(1, 0.3, 0.2), at(2, 0.3, 0.2), at(9, 0.6, 0.3), at(10, 0.6, 0.3)]), view('face'), { start: 0, end: 5 }) < 0.45, 'only the moments of this clip count');
  // subtitles in the video: the words change, the row stays; one word on a shirt for a second is nothing
  const subs = core.readFaces(Array.from({ length: 12 }, (_, i) => at(i, 0.4, 0.2, { text: [[0.3 - (i % 3) * 0.05, 0.87, 0.7 + (i % 3) * 0.05, 0.92], ...(i === 4 ? [[0.1, 0.5, 0.2, 0.55]] : [])] })));
  assert.deepEqual(subs.text, [{ x0: 0.2, y0: 0.87, x1: 0.8, y1: 0.92, share: 1 }]);
  assert.ok(core.keepClear(subs, view('fit'), { ...size, ...out }).some((b) => b.y0 > 0.5 && b.y1 < 0.56));
  assert.equal(core.autoLayout(subs, { ...size, aspect: '9:16' }), 'fit', 'a crop would cut the subtitles in half');
  assert.equal(core.autoLayout({ ...subs, text: [{ x0: 0.05, y0: 0.85, x1: 0.3, y1: 0.9, share: 1 }] }, { ...size, aspect: '9:16' }), 'face', 'a name in the corner does not decide');
});
test('wiped away: boxes are made whole, stay one pixel inside the picture, and text under them no longer pushes captions', () => {
  const e = core.normalizeEdit({ hide: [{ x1: 1.4, y1: 0.2, x2: 0.9, y2: -1 }, { x1: 0.5, y1: 0.5, x2: 0.501, y2: 0.9 }, null, 'x'] });
  assert.deepEqual(e.hide, [{ x1: 0.9, y1: 0, x2: 1, y2: 0.2 }]); assert.ok(!('hide' in core.normalizeEdit({})));
  for (const b of core.hidePixels([{ x1: 0, y1: 0, x2: 1, y2: 1 }, { x1: 0.99, y1: 0.99, x2: 1, y2: 1 }], 640, 360)) assert.ok(b.x >= 1 && b.y >= 1 && b.x + b.w < 640 && b.y + b.h < 360, JSON.stringify(b));
  const line = { x0: 0.3, y0: 0.85, x1: 0.7, y1: 0.92, share: 0.9 }; assert.equal(core.isWiped(line, [{ x1: 0.28, y1: 0.83, x2: 0.72, y2: 0.94 }]), true); assert.equal(core.isWiped(line, [{ x1: 0.8, y1: 0, x2: 1, y2: 0.2 }]), false);
});
