'use strict';
// Lyric video / music promo: line grouping, window pick, template data, both formats build.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const L = require('../lyrics-promo.cjs');
const HF = require('../hyperframes-render.cjs');

const words = [['I\'ve', 26.2, 26.4], ['told', 26.4, 26.6], ['you', 26.64, 26.86], ['every', 26.88, 27.3], ['night,', 27.56, 27.9], ['you', 28.08, 28.3], ['know', 28.7, 28.9], ['I\'m', 28.94, 29.1], ['not', 29.12, 29.25], ['letting', 29.26, 29.6], ['go', 29.68, 30.1]].map(([w, s, e]) => ({ w, s, e }));
const analysis = { duration: 60, tempo: 86, beats: Array.from({ length: 80 }, (_, i) => Math.round((0.7 + i * 0.7) * 1000) / 1000), downbeats: [], words: [{ w: 'stray', s: 2.9, e: 3.1 }, ...words], rms: { hop: 0.5, db: Array.from({ length: 80 }, (_, i) => (i > 40 ? -12 : -30)) } };
analysis.downbeats = analysis.beats.filter((_, i) => i % 4 === 0);

test('words group into lines at punctuation, pauses and the word cap', () => {
  const lines = L.groupLines(words, { maxWords: 5 });
  assert.deepStrictEqual(lines.map((l) => l.words.map((w) => w.w).join(' ')), ["I've told you every night,", 'you know I\'m not letting', 'go']);
  assert.strictEqual(lines[0].s, 26.2); assert.strictEqual(lines[0].e, 27.9);
});

test('the window holds the most sung words and starts on a beat about 2.8 s before the first word', () => {
  const w = L.pickWindow(analysis, 20);
  assert.ok(w.start <= 26.2 - 2.4 && w.start >= 26.2 - 3.6, JSON.stringify(w));
  assert.ok(analysis.beats.includes(w.start), 'starts on a beat');
  assert.strictEqual(Math.round((w.end - w.start) * 100) / 100, 20);
  assert.match(w.why, /11 sung words/);
  assert.deepStrictEqual(L.pickWindow({ duration: 12, beats: [] }, 20), { start: 0, end: 12, why: 'whole track' });
  const inst = L.pickWindow({ duration: 40, beats: analysis.beats, words: [], rms: analysis.rms }, 20);
  assert.match(inst.why, /loudest/); assert.ok(inst.start >= 15, 'the loud half');
});

test('template data is relative to the window, in both formats, and builds valid compositions', () => {
  const w = L.pickWindow(analysis, 20);
  for (const f of ['9:16', '16:9']) {
    const d = L.lyricData(analysis, w, { artist: 'Sam', title: 'Night Lights', audio: null, format: f });
    assert.strictEqual(d.width, L.FORMATS[f].width); assert.strictEqual(d.duration, 20); assert.strictEqual(d.mediaStart, w.start);
    assert.ok(d.lines[0].s > 2 && d.lines[0].s < 3.7, 'first line after the title card');
    assert.ok(d.beats.every((t) => t >= 0 && t < 20));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lv-'));
    const meta = HF.buildProject({ template: 'lyric-video', data: d, dir });
    const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
    assert.strictEqual(meta.width, d.width);
    assert.ok((html.match(/class="clip lyric"/g) || []).length >= 2);
    assert.match(html, /Night Lights/); assert.match(html, /Out now/);
    assert.strictEqual((html.match(/scale: 1\.12 \}/g) || []).length, d.downbeats.length, 'one strong pulse per downbeat');
  }
});

test('start() renders 9:16 and 16:9 through the shared queue with the analysis cached', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lv-start-'));
  const audio = path.join(dir, 'song.flac'); fs.writeFileSync(audio, 'x');
  const starts = [];
  const renderer = { start: (o) => { starts.push(o); return { ok: true, id: 'hf-' + starts.length, promise: Promise.resolve({ out: o.out }) }; } };
  const lv = L.createLyricVideo({ renderer, dataDir: dir, analyse: async () => analysis });
  const r = await lv.start({ audio, artist: 'Sam', title: 'Night Lights', outDir: path.join(dir, 'out') });
  assert.ok(r.ok, r.error);
  assert.deepStrictEqual(starts.map((s) => [s.template, s.data.width, s.data.height]), [['lyric-video', 1080, 1920], ['lyric-video', 1920, 1080]]);
  assert.ok(fs.existsSync(path.join(dir, 'out', 'lyric-plan.json')));
  await r.promise;
  assert.strictEqual((await lv.start({ audio: path.join(dir, 'missing.flac') })).ok, false);
});
