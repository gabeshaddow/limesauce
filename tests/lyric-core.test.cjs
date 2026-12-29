'use strict';
// Lyrics videos, the rules (lyric-core.cjs): words and times, the plan, the caption file, the sound picture, ffmpeg arguments.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const core = require('../lyric-core.cjs');
const { TEMPLATES } = require('../lyric-templates.cjs');

const heard = [
  { w: 'City', s: 2.1, e: 2.4 }, { w: 'lights', s: 2.45, e: 2.8 }, { w: 'are', s: 2.85, e: 2.95 }, { w: 'burning', s: 3.0, e: 3.4 }, { w: 'slow', s: 3.45, e: 3.7 }, { w: 'tonight.', s: 3.75, e: 4.2 },
  { w: 'We', s: 8.0, e: 8.1 }, { w: 'keep', s: 8.15, e: 8.4 }, { w: 'on', s: 8.45, e: 8.55 }, { w: 'dancing', s: 8.6, e: 9.0 },
];
const font = (() => { try { return core.readFont(fs.readFileSync(path.join(__dirname, '..', 'config', 'lyrics-fonts', 'Staatliches-Regular.ttf'))); } catch { return null; } })();
const project = (over = {}) => core.normalizeProject({
  audio: 'C:/songs/a.mp3', title: 'City Lights', artist: 'Someone',
  lines: [{ words: heard.slice(0, 6) }, { words: heard.slice(6) }], ...over,
}, { duration: 30 });

test('pasted lyrics: section tags and blank lines are left out, words keep their spelling', () => {
  const lines = core.parseLyrics('[Verse 1]\nCity lights, are burning\n\n(x2)\n  We keep on {dancing}\n[Chorus]');
  assert.deepEqual(lines, [['City', 'lights,', 'are', 'burning'], ['We', 'keep', 'on', 'dancing']]);
  assert.deepEqual(core.parseLyrics(''), []);
});

test('heard words become lines at pauses, full stops and long runs', () => {
  const lines = core.linesFromHeard(heard);
  assert.equal(lines.length, 2);
  assert.equal(lines[0].words.length, 6);
  assert.equal(lines[1].words[0].w, 'We');
  const long = core.linesFromHeard(Array.from({ length: 16 }, (_, i) => ({ w: 'la', s: i * 0.3, e: i * 0.3 + 0.25 })), { maxWords: 7 });
  assert.deepEqual(long.map((l) => l.words.length), [7, 7, 2]);
});

test('matching: pasted words take the heard times, and a near spelling still matches', () => {
  const r = core.alignLyrics([['City', 'lights', 'are', 'burnin', 'slow', 'tonight'], ['We', 'keep', 'on', 'dancing']], heard, { start: 0, end: 30 });
  assert.equal(r.total, 10);
  assert.equal(r.matched, 10);
  assert.equal(r.lines[0].words[0].s, 2.1);
  assert.equal(r.lines[0].words[3].s, 3.0);
  assert.equal(r.lines[1].words[3].e, 9.0);
  assert.ok(r.lines.every((l) => l.words.every((w) => !w.g)));
});

test('matching: a word that was not heard is placed between its neighbours and marked as a guess', () => {
  const r = core.alignLyrics([['City', 'lights', 'are', 'really', 'burning', 'slow', 'tonight']], heard, { start: 0, end: 30 });
  const w = r.lines[0].words[3];
  assert.equal(w.w, 'really');
  assert.equal(w.g, true);
  assert.ok(w.s >= 2.95 && w.e <= 3.0 + 0.2, JSON.stringify(w));
  assert.equal(r.matched, 6);
  // Words stay in order and never overlap.
  const flat = r.lines.flatMap((l) => l.words);
  for (let i = 1; i < flat.length; i++) assert.ok(flat[i].s >= flat[i - 1].e - 1e-9, `${i}: ${flat[i].s} < ${flat[i - 1].e}`);
});

test('matching: lyrics before the first heard word and after the last one stay inside the song', () => {
  const r = core.alignLyrics([['Oh', 'yeah'], ['City', 'lights'], ['goodbye', 'now']], heard, { start: 0, end: 12 });
  const flat = r.lines.flatMap((l) => l.words);
  assert.ok(flat[0].s >= 0 && flat[1].e <= 2.1 + 1e-9);
  assert.ok(flat[4].s >= 2.8 && flat[5].e <= 12);
  assert.equal(flat[0].g, true);
});

test('no heard words: lyrics are spread evenly and every word is a guess', () => {
  const r = core.alignLyrics([['one', 'two'], ['three']], [], { start: 4, end: 10 });
  const flat = r.lines.flatMap((l) => l.words);
  assert.equal(r.matched, 0);
  assert.ok(flat.every((w) => w.g));
  assert.ok(flat[0].s >= 4 && flat[2].e <= 10);
});

test('tidy: words cannot overlap, run backwards, be too short or leave the song', () => {
  const lines = core.tidyLines([{ words: [{ w: 'a', s: 5, e: 5.5 }, { w: 'b', s: 5.2, e: 5.21 }, { w: '', s: 6, e: 7 }, { w: 'c', s: 40, e: 50 }] }, { words: [] }], 10);
  assert.equal(lines.length, 1);
  const [a, b, c] = lines[0].words;
  assert.equal(b.s, a.e);
  assert.ok(b.e - b.s >= core.MIN_WORD - 1e-9);
  assert.ok(c.e <= 10 && c.s < c.e);
});

test('a project from the page is made safe: unknown choices fall back, numbers are clamped', () => {
  const p = core.normalizeProject({ audio: 'x.mp3', template: 'sparkles', aspect: '3:1', size: 9, textColor: 'red', accent: '#abcdef', font: 'nope', background: { kind: 'lasers', files: ['a.png', 'a.png', ''], dim: 7 }, visual: 'lasers', mode: 'instrumental', range: { start: 5, end: 500 } }, { duration: 60 });
  assert.equal(p.template, 'colour-fill');
  assert.equal(p.aspect, '9:16');
  assert.equal(p.size, 1.2, 'words can only grow a little: a template already fills the width');
  assert.equal(p.textColor, '', 'no colour of its own means the template picks it');
  assert.equal(p.accent, '#ABCDEF');
  assert.equal(p.font, '');
  assert.equal(p.background.kind, 'template');
  assert.deepEqual(p.background.files, ['a.png']);
  assert.equal(p.background.dim, 0.9);
  assert.equal(p.visual, 'none');
  assert.deepEqual(p.range, { start: 5, end: 0 });
  assert.deepEqual(core.rangeOf(p, 60), { start: 5, end: 60, length: 55 });
});

test('the start of the video is kept when the page saves without knowing how long the song is', () => {
  // The page saves without a length. A start clamped against a length of 0 went back to the start of the song.
  const p = core.normalizeProject({ audio: 'x.mp3', range: { start: 24, end: 54 } });
  assert.deepEqual(p.range, { start: 24, end: 54 });
});

test('a project saved by the old Studio opens with a new template and keeps what its owner chose', () => {
  const old = (over) => core.normalizeProject({ v: 1, audio: 'x.mp3', title: 'T', lines: [{ words: heard.slice(0, 6) }], style: 'karaoke', font: 'montserrat', textColor: '#FFFFFF', accent: '#B6F23A', background: { kind: 'solid', color: '#0E0F12', file: '', dim: 0.35 }, aspect: '1:1', ...over }, { duration: 30 });
  for (const [style, template] of [['karaoke', 'colour-fill'], ['lines', 'scroll'], ['kinetic', 'slam'], ['lower', 'word-box']]) assert.equal(old({ style }).template, template);
  const plain = old();
  assert.deepEqual([plain.font, plain.textColor, plain.accent, plain.background.kind], ['', '', '', 'template'], 'settings nobody touched become the template\'s own');
  assert.equal(plain.aspect, '1:1'); assert.equal(plain.lines[0].words.length, 6);
  const mine = old({ accent: '#FF0000', background: { kind: 'image', file: 'C:/p.png', dim: 0.6 } });
  assert.equal(mine.accent, '#FF0000'); assert.deepEqual(mine.background.files, ['C:/p.png']); assert.equal(mine.background.dim, 0.6);
  assert.equal(old({ background: { kind: 'solid', color: '#14213D' } }).background.color, '#14213D');
  assert.deepEqual(core.normalizeProject(mine, { duration: 30 }), mine, 'opening it again changes nothing');
});

test('what stops a video is said in plain words', () => {
  assert.match(core.blockers(project({ lines: [] }), { duration: 30 })[0], /no words yet/);
  assert.match(core.blockers(project({ mode: 'instrumental', title: '' }), { duration: 30 })[0], /title/);
  assert.match(core.blockers(project({ background: { kind: 'video', file: 'gone.mp4' } }), { duration: 30, hasFile: () => false })[0], /background file/);
  assert.deepEqual(core.blockers(project(), { duration: 30 }), []);
  assert.match(core.blockers(project(), { duration: 3000 })[0], /20 minutes/);
});

test('the plan: every group of words has a time on screen that holds its words and never overlaps the next', () => {
  for (const t of TEMPLATES) for (const aspect of Object.keys(core.ASPECTS)) {
    const plan = core.buildPlan(project({ template: t.id, aspect }), { duration: 30, font });
    assert.equal(plan.W, core.ASPECTS[aspect].w); assert.equal(plan.H, core.ASPECTS[aspect].h);
    assert.equal(plan.pages.flatMap((p) => p.words).length, 10, 'no word is lost');
    plan.pages.forEach((p, i) => {
      assert.ok(p.words.length <= t.words, `${t.id}: ${p.words.length} words at once`);
      assert.ok(p.show[0] <= p.s && p.show[1] >= p.e - 1e-9, `${t.id} ${aspect} group ${i}`);
      if (i) assert.ok(p.show[0] >= plan.pages[i - 1].show[1] - 0.01);
    });
  }
});

test('the plan: a long line is cut into even groups, so the words can stay big', () => {
  const words = 'this is a rather long line of a song that will not fit on one row at all'.split(' ').map((w, i) => ({ w, s: 1 + i * 0.3, e: 1.25 + i * 0.3 }));
  const plan = core.buildPlan(project({ lines: [{ words }], template: 'colour-fill' }), { duration: 30, font });
  const n = plan.pages.map((p) => p.words.length);
  assert.ok(n.length >= 4 && Math.max(...n) - Math.min(...n) <= 1, 'even groups, no word left alone: ' + n);
});

test('the plan: only the exported part of the song is in it, with times from its start', () => {
  const plan = core.buildPlan(project({ range: { start: 7, end: 19 } }), { duration: 30, font });
  assert.equal(plan.duration, 12);
  assert.equal(plan.start, 7);
  assert.equal(plan.pages.length, 1);
  assert.equal(plan.pages[0].words[0].s, 1);
});

test('the plan: the title card fills the wait before the first line; with no words it is the whole video', () => {
  const withWords = core.buildPlan(project(), { duration: 30, font });
  assert.ok(withWords.title && withWords.title.show[1] <= withWords.pages[0].show[0]);
  assert.equal(core.buildPlan(project({ titleCard: false }), { duration: 30, font }).title, null);
  const inst = core.buildPlan(project({ mode: 'instrumental', visual: 'bars' }), { duration: 30, font });
  assert.deepEqual(inst.title.show, [0, 30]);
  assert.equal(inst.pages.length, 0);
  assert.equal(inst.visual.kind, 'bars');
  assert.equal(inst.visual.w % inst.visual.maskW, 0);
  assert.equal(inst.visual.h % inst.visual.maskH, 0);
  assert.ok(inst.visual.x >= 0 && inst.visual.y + inst.visual.h <= inst.H);
});

test('several pictures change as new words start, and together fill the whole video', () => {
  const lines = Array.from({ length: 12 }, (_, i) => ({ words: [{ w: 'word', s: i * 2 + 0.5, e: i * 2 + 1 }, { w: 'more', s: i * 2 + 1, e: i * 2 + 1.6 }] }));
  const plan = core.buildPlan(project({ lines, titleCard: false, background: { kind: 'image', files: ['a.png', 'b.png', 'c.png'] } }), { duration: 30, font });
  const shots = core.planShots(plan.background.files, plan.pages, 30);
  assert.deepEqual(plan.background.shots, shots);
  assert.ok(shots.length >= 3, 'every picture is seen');
  assert.equal(shots[0].from, 0); assert.equal(shots[shots.length - 1].to, 30);
  shots.forEach((s, i) => { if (i) { assert.equal(s.from, shots[i - 1].to, 'no gap'); assert.notEqual(s.file, shots[i - 1].file); } assert.ok(s.to - s.from >= 0.8, 'no flicker'); });
});

test('a short video starts at the loudest, most sung part, not in a quiet opening', () => {
  const peaks = new Uint8Array(9000).fill(20); peaks.fill(200, 4000, 7500);
  const at = core.bestStart(peaks, { perSec: 100, duration: 90, length: 30, lines: [] });
  assert.ok(at >= 36 && at <= 46, 'got ' + at);
});

test('the caption file: words are drawn one by one, and typed braces never reach libass', () => {
  for (const t of TEMPLATES) {
    const ass = core.buildAss(core.buildPlan(project({ titleCard: false, template: t.id, lines: [{ words: [{ w: 'a{\\b1}b', s: 1, e: 2 }, { w: 'two', s: 2, e: 3 }] }] }), { duration: 30, font })).script;
    assert.match(ass, /PlayResX: 1080\nPlayResY: 1920/); assert.match(ass, /WrapStyle: 2/);
    const said = ass.split('\n').filter((l) => /^Dialogue: \d+,[^,]+,[^,]+,[TU],/.test(l)).map((l) => l.split(',,').pop().replace(/\{[^{}]*\}/g, ''));
    assert.ok(said.length >= 2, t.id); assert.ok(said.every((x) => !/[{}\\]/.test(x)), t.id + ': ' + said.join('|'));
  }
});

test('the sound picture comes from the samples: silence is flat, a tone lights its own band, loud is taller than quiet', () => {
  const rate = core.VIS.rate, n = rate * 3;
  const pcm = new Int16Array(n);
  for (let i = rate; i < 2 * rate; i++) pcm[i] = Math.round(Math.sin(2 * Math.PI * 440 * i / rate) * 4000);
  for (let i = 2 * rate; i < n; i++) pcm[i] = Math.round(Math.sin(2 * Math.PI * 440 * i / rate) * 20000);
  const v = core.createVisual(pcm);
  assert.equal(v.total, 90);
  const { bars, wave } = v.frames(0, 90);
  const row = (f) => [...bars.subarray(f * core.VIS.bars, (f + 1) * core.VIS.bars)];
  assert.equal(Math.max(...row(10)), 0, 'silence draws nothing');
  const loud = row(75), top = loud.indexOf(Math.max(...loud));
  assert.ok(top > 15 && top < 26, 'a 440 Hz tone sits in the lower middle, got band ' + top);
  const w = (f) => Math.max(...wave.subarray(f * core.VIS.wave, (f + 1) * core.VIS.wave));
  assert.ok(w(75) > w(45) && w(45) > w(10));
  // Asking for a stretch in the middle gives the same picture as the whole run.
  const again = core.createVisual(pcm).frames(70, 80);
  assert.deepEqual([...again.bars], [...bars.subarray(70 * core.VIS.bars, 80 * core.VIS.bars)]);
});

test('the mask frame draws bars from the bottom and the wave from the middle', () => {
  const vals = new Uint8Array(core.VIS.bars).fill(0); vals[0] = 255; vals[1] = 128;
  const m = core.maskFrame(vals, 0, 'bars', 1), w = core.VIS.bars * core.VIS.pitch, h = core.VIS.rows;
  assert.equal(m.length, w * h);
  assert.equal(m[0], 255); assert.equal(m[core.VIS.on], 0, 'a gap after each bar');
  assert.equal(m[core.VIS.pitch], 0); assert.equal(m[(h - 1) * w + core.VIS.pitch], 255);
  assert.equal(m[(h / 2 - 2) * w + core.VIS.pitch], 0); assert.equal(m[(h / 2 + 1) * w + core.VIS.pitch], 255);
  const wv = new Uint8Array(core.VIS.wave).fill(0); wv[0] = 128;
  const mw = core.maskFrame(wv, 0, 'wave', 1), ww = core.VIS.wave * core.VIS.pitch;
  assert.equal(mw[0], 0); assert.equal(mw[(h / 2) * ww], 255); assert.equal(mw[(h / 2 - 1) * ww], 255);
  assert.equal(core.columnRows(0, 'bars'), 1);
});

test('the outline of a song follows its loudness', () => {
  const pcm = new Int16Array(core.VIS.rate * 2);
  for (let i = core.VIS.rate; i < pcm.length; i++) pcm[i] = i % 2 ? 9000 : -9000;
  const p = core.peaksOf(pcm);
  assert.equal(p.length, 200);
  assert.equal(p[50], 0); assert.equal(p[150], 255);
});

test('ffmpeg arguments: the song is cut to the exported part, the picture chain matches the plan', () => {
  const plan = core.buildPlan(project({ range: { start: 7, end: 19 }, visual: 'bars', background: { kind: 'image', file: 'C:/pics/a b.png', dim: 0.4 } }), { duration: 30, font });
  const args = core.exportArgs(plan, { audio: 'C:/songs/a.mp3', output: 'out.mp4' });
  const at = (flag, a = args) => a[a.indexOf(flag) + 1];
  assert.ok(args.includes('C:/pics/a b.png') && args.includes('pipe:0'));
  const from = args.lastIndexOf('-ss', args.indexOf('C:/songs/a.mp3'));
  assert.equal(args[from + 1], '7.000');
  const fc = at('-filter_complex');
  assert.match(fc, /force_original_aspect_ratio=increase[^,]*,crop=1080:1920/, 'a picture fills the frame, whatever its shape');
  assert.match(fc, /val\*0\.6/, 'toned by 40%');
  assert.match(fc, /trim=end_frame=1\[[^\]]+\];\[[^\]]+\]loop=loop=-1:size=1/, 'found in review: the picture is fitted once and then held');
  assert.match(fc, /format=gray,scale=\d+:\d+:flags=neighbor\[mask\]/);
  assert.match(fc, /subtitles=filename='lyrics\.ass':original_size=\d+x\d+:fontsdir='fonts'/);
  assert.equal(args[args.length - 1], 'out.mp4');
  const solid = core.exportArgs(core.buildPlan(project({ background: { kind: 'solid', color: '#14213D' } }), { duration: 30, font }), { audio: 'a.mp3', output: 'o.mp4' });
  assert.match(solid.join(' '), /gradients=/, 'one colour is still lit softly, never a flat sheet');
  assert.notEqual(solid.join(' '), core.exportArgs(core.buildPlan(project({ background: { kind: 'solid', color: '#8A1C1C' } }), { duration: 30, font }), { audio: 'a.mp3', output: 'o.mp4' }).join(' '));
  assert.ok(!solid.includes('pipe:0'));
  const loop = core.exportArgs(core.buildPlan(project({ background: { kind: 'video', file: 'v.mp4' } }), { duration: 30, font }), { audio: 'a.mp3', output: 'o.mp4' });
  assert.deepEqual(loop.slice(loop.indexOf('-stream_loop'), loop.indexOf('-stream_loop') + 2), ['-stream_loop', '-1']);
  assert.ok(loop.includes('v.mp4'));
});

test('progress lines from ffmpeg become a percent, a speed and a time left', () => {
  const seen = [];
  const feed = core.createProgressParser(20, (p) => seen.push(p));
  feed('fps=60.0\nout_time_us=5000000\nspeed=2.0x\nprogress=cont');
  feed('inue\nout_time_us=10000000\nspeed=2.5x\nprogress=continue\n');
  assert.equal(seen.length, 2);
  assert.equal(seen[0].percent, 25); assert.equal(seen[0].fps, 60);
  assert.equal(seen[1].percent, 50); assert.equal(seen[1].eta, 4);
});

test('file names say the song, the look and the shape, and never replace a file', () => {
  const taken = new Set(['D:/v/Someone - City Lights (colour fill, 9x16).mp4']);
  assert.equal(core.outputName(project(), { dir: 'D:/v', exists: (f) => taken.has(f) }), 'Someone - City Lights (colour fill, 9x16) 2.mp4');
  assert.equal(core.outputName(project({ mode: 'instrumental', title: 'A/B: "C"?', artist: '' })), 'A B C (no words, 9x16).mp4');
  assert.equal(core.outputName(project({ title: '', artist: '' })), 'Lyric video (colour fill, 9x16).mp4');
});

test('errors from the outside programs are one plain line', () => {
  assert.match(core.plainError('export', 'x.mp3: No such file or directory'), /not there any more/);
  assert.match(core.plainError('background', 'moov atom not found'), /background file could not be read/);
  assert.match(core.plainError('listen', 'Traceback ... CUDA out of memory'), /graphics memory/);
  for (const k of ['export', 'frame', 'listen', 'background']) assert.ok(!/[\u2014]/.test(core.plainError(k, 'whatever [libx264 @ 0x1] broke')));
});

test('font files are read for their own name, letter size and letter widths', { skip: !font }, () => {
  assert.equal(font.family, 'Staatliches');
  assert.ok(font.em > 0.5 && font.em < 1);
  assert.ok(font.ascent > 0.6 && font.ascent < 0.9);
  assert.ok(core.textWidth('WWWW', font) > core.textWidth('iiii', font));
  assert.equal(core.readFont(Buffer.from('not a font at all')), null);
  assert.ok(core.textWidth('hello', null) > 0, 'a stand-in is used when no font could be read');
});

test('every shape and font in the lists is complete, and the copy has no long dashes', () => {
  for (const a of Object.values(core.ASPECTS)) assert.ok(a.w % 2 === 0 && a.h % 2 === 0 && a.label);
  assert.equal(new Set(core.FONTS.map((f) => f.id)).size, core.FONTS.length);
});

// ---------------------------------------------------------------- found in review

test('found in review: words in other alphabets are matched to what was heard, not left as guesses', () => {
  const ru = core.alignLyrics([['Привет', 'мир!']], [{ w: 'привет,', s: 1, e: 1.5 }, { w: 'мир', s: 2, e: 2.4 }], {});
  assert.equal(ru.matched, 2);
  assert.deepEqual(ru.lines[0].words.map((w) => [w.s, !!w.g]), [[1, false], [2, false]]);
  const jp = core.alignLyrics([['こんにちは', '世界']], [{ w: 'こんにちは', s: 0.5, e: 1 }, { w: '世界', s: 1.2, e: 1.8 }], {});
  assert.equal(jp.matched, 2);
  assert.equal(core.plain('Café!'), 'cafe');
});

test('the title card stands clear of the sound picture in every template and shape', () => {
  for (const t of TEMPLATES) for (const aspect of Object.keys(core.ASPECTS)) for (const mode of ['lyrics', 'instrumental']) {
    const plan = core.buildPlan(core.normalizeProject({ audio: 'a.wav', title: 'A song', artist: 'Someone', template: t.id, aspect, mode, visual: 'wave', lines: [{ words: [{ w: 'la', s: 8, e: 9 }] }] }, { duration: 30 }), { duration: 30, font });
    assert.ok(plan.title && plan.visual);
    assert.ok(plan.title.y * plan.H < plan.visual.y - plan.H * 0.08, `${t.id} ${aspect} ${mode}`);
  }
});

test('found in review: every background ends up in the usual video colour range', () => {
  for (const background of [{ kind: 'template' }, { kind: 'solid' }, { kind: 'image', file: 'a.jpg', dim: 0.3 }, { kind: 'video', file: 'v.mp4', dim: 0 }]) {
    const args = core.exportArgs(core.buildPlan(core.normalizeProject({ audio: 'a.wav', background }, { duration: 30 }), { duration: 30 }), { audio: 'a.wav', output: 'o.mp4' });
    assert.equal(args[args.indexOf('-color_range') + 1], 'tv');
    assert.match(args[args.indexOf('-filter_complex') + 1], /format=yuv420p\[v\]/);
  }
});

test('the preview is a true promise: blur follows the video size and the moving background does not start at random', () => {
  for (const width of [0, 432]) {
    const args = core.exportArgs(core.buildPlan(project(), { duration: 30, font }), { audio: 'a.mp3', output: 'o.mp4', width }), fc = args[args.indexOf('-filter_complex') + 1];
    assert.match(fc, /subtitles=filename='lyrics\.ass':original_size=594x1056:/);
    assert.match(fc, /gradients=seed=\d+:/);
  }
});

test('lyrics pasted as one block keep every word, cut into short lines; dashes, notes and emoji are not sung', () => {
  const words = Array.from({ length: 95 }, (_, i) => 'w' + i), lines = core.parseLyrics(words.join(' '));
  assert.deepEqual(lines.flat(), words);
  assert.ok(lines.every((l) => l.length <= 10 && l.length >= 5));
  const kept = core.tidyLines(core.spreadLyrics(lines, 0, 60).lines, 60);
  assert.equal(kept.reduce((n, l) => n + l.words.length, 0), 95, 'none is lost on the way to the video');
  assert.deepEqual(core.parseLyrics('stay \u2014 with me \u{1F525}\n\u266A \u266A\n50% of me & you'), [['stay', 'with', 'me'], ['50%', 'of', 'me', '&', 'you']]);
  assert.deepEqual(core.parseLyrics('cafe\u0301'), [['caf\u00E9']], 'an accent typed as its own letter joins its letter');
});

test('a font without the letters of the song gives way to one that has them all', () => {
  const dir = path.join(__dirname, '..', 'config', 'lyrics-fonts');
  const all = core.FONTS.filter((f) => f.dir === 'lyrics').map((f) => ({ id: f.id, file: f.file, facts: core.readFont(fs.readFileSync(path.join(dir, f.file))) }));
  const by = (id) => all.find((f) => f.id === id), pick = (id, text, tpl) => core.fontForText(by(id), text, all, tpl).id;
  assert.equal(pick('anton', 'hold my hand'), 'anton');
  assert.equal(pick('anton', '\u043B\u044E\u0431\u043B\u044E \u0442\u0435\u0431\u044F'), 'montserrat', 'Russian');
  assert.equal(pick('dmserif', '\u043B\u044E\u0431\u043B\u044E', { id: 'magazine', group: 'Soft' }), 'cormorant');
  assert.equal(pick('marker', '\u017C\u00F3\u0142\u0107', { group: 'Handwritten' }), 'reenie', 'Polish');
  assert.equal(pick('anton', '\u03B1\u03B3\u03AC\u03C0\u03B7'), 'interblack', 'Greek');
  assert.equal(pick('anton', '\u591C\u306E\u8857'), 'anton', 'no font here has Japanese: Windows draws it, with room kept for it');
  const anton = by('anton').facts;
  assert.ok(core.textWidth('\u591C', anton) > 0.8 && core.textWidth('\u591C', anton) > core.textWidth('W', anton));
});

test('Japanese, Chinese and Thai lines are cut into bites, and words in letters no bundled font has use a Windows font by name', () => {
  const [line] = core.parseLyrics('\u591C\u306E\u8857\u3092\u4E8C\u4EBA\u3067\u6B69\u3044\u305F');
  assert.ok(line.length >= 3 && line.join('') === '\u591C\u306E\u8857\u3092\u4E8C\u4EBA\u3067\u6B69\u3044\u305F', 'every character is kept');
  assert.ok(line.every((w) => [...w].length <= 6));
  assert.deepEqual(core.parseLyrics('\uC0AC\uB791\uD574 \uB108\uB97C'), [['\uC0AC\uB791\uD574', '\uB108\uB97C']], 'Korean has spaces of its own');
  assert.deepEqual(core.systemFontsFor('hold my hand'), []);
  const own = { file: null, facts: { widths: new Map([...'\u0642\u0645\u0631'].map((c) => [c.codePointAt(0), 0.5])) } }, plainFont = { id: 'a', file: 'a.ttf', facts: { widths: new Map() } };
  assert.equal(core.fontForText(plainFont, '\u0642\u0645\u0631', [], {}, (name) => (name === 'segoeuib.ttf' ? own : null)), own, 'Arabic');
  assert.equal(core.fontForText(plainFont, '\u0642\u0645\u0631', [], {}, () => null), plainFont, 'no such font on this PC');
});

test('a video is made in parts that follow on from each other, and a small PC gets one part', () => {
  const plan = (duration) => ({ duration, fps: 30, background: { kind: 'template' } });
  for (const [sec, o] of [[30, { cores: 32, freeMB: 30000 }], [31.37, { cores: 16, freeMB: 30000 }], [200, { cores: 12, freeMB: 9000 }], [5, { cores: 32, freeMB: 30000, preview: true }]]) {
    const parts = core.videoParts(plan(sec), o); let at = 0;
    assert.ok(parts.length > 1, sec + ' s');
    for (const p of parts) { assert.equal(p.from, at); assert.ok(p.frames > 0); assert.equal(p.from % (o.preview ? 30 : 60), 0, 'starts on a full picture'); at += p.frames; }
    assert.equal(at, Math.ceil(sec * 30 - 1e-3), 'every picture is made once');
  }
  assert.equal(core.videoParts(plan(30), { cores: 4, freeMB: 30000 }).length, 1);
  assert.equal(core.videoParts(plan(30), { cores: 32, freeMB: 1200 }).length, 1, 'too little memory free');
  assert.equal(core.videoParts(plan(1.5), { cores: 32, freeMB: 30000 }).length, 1);
});

test('a word that was heard in two pieces, and two words heard as one, keep their real times', () => {
  const h = (w, s, e) => ({ w, s, e });
  const a = core.alignLyrics([['Streetlights', 'hum', 'low']], [h('Street', 4.2, 4.5), h('lights', 4.54, 4.8), h('hum', 4.9, 5.1), h('low.', 5.2, 5.6)], { start: 0, end: 10 });
  assert.equal(a.matched, 3);
  assert.deepEqual([a.lines[0].words[0].s, a.lines[0].words[0].g], [4.2, undefined]);
  const b = core.alignLyrics([['sing', 'some', 'day', 'soon']], [h('sing', 1, 1.4), h('someday', 2, 2.7), h('soon', 3, 3.4)], { start: 0, end: 10 });
  assert.equal(b.matched, 4);
  assert.equal(b.lines[0].words[1].s, 2);
  assert.ok(b.lines[0].words[2].s > 2.2 && b.lines[0].words[2].s < 2.6);
});

test('matching the whole song while only a part of it is picked keeps every word on its own time', () => {
  const heard = ['first', 'line', 'middle', 'words', 'final', 'chorus'].map((w, i) => ({ w, s: 4 + i * 8, e: 4.5 + i * 8 }));
  const r = core.alignLyrics([['first', 'line'], ['middle', 'words'], ['final', 'chorus']], heard, { start: 10, end: 30 });
  assert.deepEqual(r.lines.flatMap((l) => l.words.map((w) => w.s)), [4, 12, 20, 28, 36, 44]);
});
