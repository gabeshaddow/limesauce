'use strict';
// Music Generator (YuE2) rules: instrumental, plans, model choice, graphs, score tools.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const y = require('../music-yue2.cjs');
const P = require('../paths.cjs');

const SONG = [
  'X:1', 'T:', 'M:4/4', 'L:1/32', 'Q:1/4=96',
  'V: Vocal clef=treble name="Vocal Melody" snm="Vocal"',
  'V: Ins clef=treble name="Ins Melody" snm="Inst."',
  'K:G', '% verse', 'V: Vocal', '"G"d8e6d2B8z8|"D7"F8F8=F8z8|', 'V: Ins', 'z32|z32|',
  '% chorus', 'V: Vocal', '"G"z32|"D7"z32|', 'V: Ins', 'd8e6d2B8z8|F8F8=F8z8|', '',
].join('\r\n');

test('instrumental style follows the official rule', () => {
  assert.equal(y.instrumentalStyle('lofi jazz, rainy night.'), 'Instrumental, lofi jazz, rainy night, no vocals, no singing, no choir, no spoken words.');
  assert.equal(y.instrumentalStyle('Instrumental piano, no vocals'), 'Instrumental piano, no vocals, no singing, no choir, no spoken words.');
});

test('instrumental never sends lyrics and always gets a score', () => {
  const r = y.prepareRequest({ style: 'trap beat', lyrics: 'hello world', instrumental: true, plan: 'off', seconds: 150 });
  assert.equal(r.lyrics, '');
  assert.equal(r.plan, 'full');
  assert.match(r.planLyrics, /^\[Intro\]/);
  assert.ok(!y.hasWords(r.planLyrics));
  assert.ok(r.notes.some((n) => /needs a score/.test(n)));
  assert.ok(r.notes.some((n) => /your words were not used/.test(n)));
});

test('plans, seconds and a given score', () => {
  assert.equal(y.prepareRequest({ style: 's', lyrics: '[Verse]\nla', plan: 'melody' }).plan, 'melody');
  assert.equal(y.prepareRequest({ style: 's', lyrics: '[Verse]\nla', plan: 'off' }).plan, null);
  assert.equal(y.prepareRequest({ style: 's', plan: 'nonsense' }).plan, 'full');
  assert.equal(y.prepareRequest({ style: 's' }).seconds, 150);
  assert.equal(y.clampSeconds(9999), y.MAX_SECONDS);
  assert.ok(y.MAX_SECONDS >= 300);
  assert.equal(y.clampSeconds(2), y.MIN_SECONDS);
  const withAbc = y.prepareRequest({ style: 's', abc: SONG, plan: 'full' });
  assert.equal(withAbc.plan, null);
  assert.equal(withAbc.abc, SONG.replace(/\r\n/g, '\n'));
  assert.equal(y.prepareRequest({ style: 's', coverPath: 'x.mp3' }).cover, true);
  assert.ok(y.prepareRequest({ style: 's', lyrics: '' }).notes.some((n) => /may still sing/.test(n)));
  assert.equal(y.instrumentalPlanTags(300).split('[').length - 1, 10);
});

test('score mode and length', () => {
  assert.equal(y.scoreMode(SONG), 'full');
  assert.equal(y.scoreMode(SONG.replace(/"[^"]*"/g, '')), 'melody');
  assert.equal(y.scoreSeconds(SONG), 10);
});

test('a long instrumental plan is fitted to the length and keeps its outro', () => {
  const sec = (label, bars) => ['% ' + label, 'V: Vocal', Array(bars).fill('"G"z32').join('|') + '|', 'V: Ins', Array(bars).fill('d8e8d8B8').join('|') + '|'];
  // 96 bpm, 4/4: one bar = 2.5 s. Sections: intro 4 bars (10 s), 6 verses of 16 bars (40 s each), outro 4 bars (10 s) = 260 s.
  const head = ['X:1', 'T:', 'M:4/4', 'L:1/32', 'Q:1/4=96', 'V: Vocal clef=treble name="Vocal Melody" snm="Vocal"', 'V: Ins clef=treble name="Ins Melody" snm="Inst."', 'K:G'];
  const abc = [...head, ...sec('intro', 4), ...[1, 2, 3, 4, 5, 6].flatMap(() => sec('verse', 16)), ...sec('outro', 4)].join('\n') + '\n';
  assert.equal(y.scoreSeconds(abc), 260);
  const f = y.fitScore(abc, 120);
  assert.equal(f.changed, true);
  assert.equal(f.before, 260);
  assert.ok(f.after <= 120 && f.after >= 90, String(f.after));
  assert.deepEqual(f.labels, ['intro', 'verse', 'verse', 'outro']);
  assert.equal(y.scoreSeconds(f.abc), f.after);
  assert.equal(y.fitScore(abc, 300).changed, false);
  assert.equal(y.fitScore(abc.replace('% verse', '% verse\nM:3/4'), 120).changed, false, 'meter change midway: leave it');
  assert.equal(y.scoreSeconds('X:1\nM:4/4\nQ:1/4=60\nV: Ins\nZ4|z32|\n'), 20, 'multi-bar rest counts its bars');
});

test('full precision first, int8 as the fallback', () => {
  assert.deepEqual(y.pickCheckpoint([y.MODELS.int8, y.MODELS.full]), { name: y.MODELS.full, precision: 'bf16', fallback: false });
  const fb = y.pickCheckpoint([y.MODELS.int8]);
  assert.equal(fb.precision, 'int8'); assert.equal(fb.fallback, true);
  assert.equal(y.pickCheckpoint([y.MODELS.int8, y.MODELS.full], 'int8').precision, 'int8');
  assert.equal(y.pickCheckpoint(['other.safetensors']), null);
  assert.equal(y.pickCheckpoint(['music/' + y.MODELS.full]).name, 'music/' + y.MODELS.full);
});

test('graphs carry the score, plan and the real length readout', () => {
  const g = y.musicGraph({ ckpt: 'c', style: 's', lyrics: '[Verse]\n', abc: 'X:1', seed: 5, mode: 'melody', seconds: 200, cfgScale: 1.2 });
  assert.equal(g['25'].inputs.abc, 'X:1');
  assert.equal(g['25'].inputs.mode, 'melody');
  assert.equal(g['25'].inputs.max_duration, 200);
  assert.equal(g['25'].inputs.cfg_scale, 1.2);
  assert.deepEqual(g['26'].inputs.source, ['25', 1]);
  assert.equal(g['8'].inputs.seed, 5);
  assert.ok(!('cfg_scale' in y.musicGraph({ ckpt: 'c', style: 's', lyrics: '', abc: '', seed: 1 })['25'].inputs));
  const p = y.planGraph({ ckpt: 'c', style: 's', lyrics: 'l', seed: 1, mode: 'melody' });
  assert.equal(p['2'].class_type, 'YuE2GenerateABC'); assert.equal(p['2'].inputs.mode, 'melody');
  const c = y.coverGraph({ audioName: 'a.mp3' });
  assert.equal(c['3'].class_type, 'SheetSage2AudioToABC'); assert.equal(c['2'].inputs.audio_encoder_name, y.SHEETSAGE);
  assert.equal(y.previewText({ outputs: { '3': { text: ['abc'] } } }, '3'), 'abc');
});

test('score tool moves every sung note to the instrument voice', { skip: !fs.existsSync(P.COMFY_PYTHON) && 'no ComfyUI python' }, async () => {
  const r = await y.abcTool(P.COMFY_PYTHON, 'instrumental', SONG);
  assert.equal(r.ok, true, r.error);
  assert.equal(r.check.vocal_notes_before, 7);
  assert.equal(r.check.vocal_notes_after, 0);
  assert.equal(r.mode, 'full');
  assert.equal(r.tags, '[Verse]\n\n[Chorus]\n');
  const vocalLines = r.abc.split('\n').filter((l, i, a) => a[i - 1] === 'V: Vocal');
  for (const l of vocalLines) assert.doesNotMatch(l.replace(/"[^"]*"/g, ''), /[A-Ga-g]/);
  const stripped = await y.abcTool(P.COMFY_PYTHON, 'strip-chords', SONG);
  assert.equal(stripped.ok, true, stripped.error);
  assert.equal(y.scoreMode(stripped.abc), 'melody');
  const bad = await y.abcTool(P.COMFY_PYTHON, 'instrumental', 'not a score');
  assert.equal(bad.ok, false);
});
