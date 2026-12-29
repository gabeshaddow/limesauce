'use strict';
// Studio IQ Video Watch and B-roll search: parsers, rules, verdict parsing, caption collection and search.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const W = require('../studio-iq-watch.cjs');
const B = require('../studio-iq-broll.cjs');
const { openDb } = require('../studio-iq-db.cjs');
const { ALLOWED } = require('../studio-iq-ipc.cjs');

test('download args are read-only, 360p, first 60 s, captions as json3', () => {
  const a = W.downloadArgs('abcdefghijk', 'C:/x').join(' ');
  assert.match(a, /--download-sections \*0-60/); assert.match(a, /height<=360/); assert.match(a, /--sub-format json3/);
  assert.doesNotMatch(a, /--cookies|--username|--password/);
});

test('ffmpeg and caption parsers', () => {
  assert.deepEqual(W.parseScenes('[Parsed_showinfo_1] n:0 pts:1 pts_time:4.6 x\n[Parsed_showinfo_1] n:1 pts_time:7.25 '), [4.6, 7.3]);
  assert.deepEqual(W.parseSilences('silence_start: 0\nsilence_end: 1.5 | silence_duration: 1.5\nsilence_start: 50.2', 60), [{ start: 0, end: 1.5 }, { start: 50.2, end: 60 }]);
  assert.deepEqual(W.parseVolume('mean_volume: -18.8 dB\nmax_volume: -3.9 dB'), { meanDb: -18.8, maxDb: -3.9 });
  const j = JSON.stringify({ events: [{ tStartMs: 700, segs: [{ utf8: 'yo ' }, { utf8: 'what' }] }, { tStartMs: 61000, segs: [{ utf8: 'late' }] }, { tStartMs: 900 }] });
  assert.deepEqual(W.parseJson3(j, 60), [{ t: 0.7, text: 'yo what' }]);
  assert.equal(W.cleanVision('assistant This cozy room'), 'This cozy room');
});

test('rules: talk video gets cut, speech and silence risks; ambience skips cut and speech rules', () => {
  const talk = W.analyse({ seconds: 60, scenes: [4.6, 8, 30], silences: [{ start: 0, end: 1.2 }, { start: 18.6, end: 20.7 }], captions: [{ t: 3.5, text: 'hey' }], volume: { meanDb: -20 }, title: 'Studio footage' });
  const rules = talk.risks.map((r) => r.rule);
  assert.deepEqual(rules, ['static opening', 'late first words', 'long shot', 'silent start', 'dead air']);
  assert.equal(talk.hookScore, 100 - 25 - 20 - 10 - 20 - 5);
  const amb = W.analyse({ seconds: 60, scenes: [], silences: [], captions: [], volume: { meanDb: -19 }, title: 'Cozy Fireplace Jazz (7+ Hours)' });
  assert.match(amb.kind, /ambience/); assert.equal(amb.hookScore, 100); assert.equal(amb.risks.length, 0);
});

test('verdict parsing keeps only the fields we show and removes em dashes', () => {
  const v = W.parseVerdict('x {"hook":"A \u2014 B","strengths":["s"],"risks":[{"t":"3","why":"w"}],"fixes":["1","2","3","4"]}');
  assert.equal(v.hook, 'A ,  B'); assert.equal(v.risks[0].t, 3); assert.equal(v.fixes.length, 3);
  assert.equal(W.parseVerdict('not json'), null);
});

test('b-roll: captions from Creative Studio prompts and Faceless scene lines, stored vision, then name; search ranks by words', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'broll-'));
  const out = path.join(root, 'output'); fs.mkdirSync(out);
  for (const f of ['Studio_00001_.png', 'Studio_00002_.png', 'Studio_00003_.png']) fs.writeFileSync(path.join(out, f), 'x');
  const fd = path.join(root, 'faceless', 'shorts', '2026-10-19 x'); fs.mkdirSync(fd, { recursive: true });
  fs.writeFileSync(path.join(fd, 'beat-01.png'), 'x');
  fs.writeFileSync(path.join(fd, 'script.json'), JSON.stringify({ beats: [{ visual: 'Close up of a digital audio waveform being cut' }] }));
  const gens = [{ status: 'success', prompt: 'cozy apartment living room at night, fireplace', media: [{ filename: 'Studio_00001_.png' }] }, { status: 'error', prompt: 'x', media: [] }];
  const db = openDb(':memory:'); db.exec(B.SCHEMA);
  const f3 = path.resolve(path.join(out, 'Studio_00003_.png'));
  db.prepare('INSERT INTO broll_captions VALUES (?,?,?,?)').run(f3, Math.round(fs.statSync(f3).mtimeMs), 'A neon city street in the rain', 1);
  const items = B.collect({ comfyOutput: out, generations: gens, facelessRoot: path.join(root, 'faceless'), stored: B.storedCaptions(db) });
  const by = Object.fromEntries(items.map((i) => [path.basename(i.file), i.captionFrom]));
  assert.deepEqual(by, { 'Studio_00001_.png': 'prompt', 'beat-01.png': 'scene', 'Studio_00002_.png': 'name', 'Studio_00003_.png': 'vision' });
  assert.equal(path.basename(B.search(items, 'fireplace in a living room')[0].file), 'Studio_00001_.png');
  assert.equal(path.basename(B.search(items, 'waveforms')[0].file), 'beat-01.png');
  assert.equal(path.basename(B.search(items, 'rainy street')[0].file), 'Studio_00003_.png');
  assert.deepEqual(B.search(items, 'the and of'), []);
});

test('b-roll describe stores nothing when the vision model answers empty', async () => {
  const db = openDb(':memory:');
  const r = await B.describeMissing(db, [{ file: 'C:/a.png', kind: 'image', captionFrom: 'name', mtime: 1 }], { describe: async () => ({ ok: true, text: '' }) });
  assert.equal(r.described, 0); assert.match(r.errors[0], /empty/);
  assert.equal(B.storedCaptions(db).size, 0);
});

test('watch, broll and brollDescribe are allow-listed', () => { for (const k of ['watch', 'broll', 'brollDescribe']) assert.ok(ALLOWED.has(k), k); });

test('ffmpeg is found on PATH or in the Hermes tools folder when the server has no shell PATH', () => {
  const seen = new Set(['C:/bin/ffmpeg.exe'.replace(/\//g, path.sep), path.join('C:/L', 'hermes', 'tools', 'ffmpeg-9.0.1-win32-x64', 'bin', 'ffmpeg.exe')]);
  const exists = (f) => seen.has(f);
  assert.equal(W.findFfmpeg({ env: { PATH: '', FFMPEG: 'C:/data/helpers/ffmpeg/bin/ffmpeg.exe' }, exists: () => true, readdir: () => [] }), 'C:/data/helpers/ffmpeg/bin/ffmpeg.exe', 'a fetched one is used');
  assert.equal(W.findFfmpeg({ env: { PATH: 'C:' + path.sep + 'bin' }, exists, readdir: () => [] }), path.join('C:' + path.sep + 'bin', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'));
  assert.equal(W.findFfmpeg({ env: { PATH: '', LOCALAPPDATA: 'C:/L' }, exists, readdir: () => ['ffmpeg-8', 'ffmpeg-9.0.1-win32-x64'] }), path.join('C:/L', 'hermes', 'tools', 'ffmpeg-9.0.1-win32-x64', 'bin', 'ffmpeg.exe'));
});
