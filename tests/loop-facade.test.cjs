// loop-facade tests. Run: node --test tests/loop-facade.test.cjs
// The facade is a thin dispatcher/normalizer over the video pipeline and the music bar-loop
// core; backends are injected here so the tests exercise routing + normalization without any
// real ffmpeg, GPU or music processing.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('../loop-facade.cjs');

const noopVideo = { perfectLoop: async (f, o) => ({ ok: true, file: o.out, status: 'verified', label: 'loop: verified', changed: false, verification: { pass: true }, note: 'clean' }) };
const noopMusic = { perfectLoop: async (f, o) => ({ ok: true, file: o.out, status: 'barLooped', label: 'loop: bar-looped', changed: true, verification: { pass: false, clicks: 1, bars: 4 }, note: 'seam flagged', plan: { bars: 4, loopEnd: 8 } }) };

test('facade routes video to the video pipeline and normalizes the report', async () => {
  const f = F.createLoopFacade({ video: noopVideo, music: noopMusic });
  const r = await f.perfectLoop('/in/clip.mp4', { kind: 'video', out: '/out/clip.mp4' });
  assert.equal(r.ok, true);
  assert.equal(r.kind, 'video');
  assert.equal(r.status, 'verified');
  assert.equal(r.label, 'loop: verified');
  assert.equal(r.file, '/out/clip.mp4');
  assert.equal(r.changed, false);
  assert.equal(r.verification.pass, true);
});

test('facade routes music to the bar-loop core and preserves plan + verification', async () => {
  const f = F.createLoopFacade({ video: noopVideo, music: noopMusic });
  const r = await f.perfectLoop('/in/track.mp3', { kind: 'music', out: '/out/track.mp3', bpm: 120 });
  assert.equal(r.ok, true);
  assert.equal(r.kind, 'music');
  assert.equal(r.status, 'barLooped');
  assert.equal(r.file, '/out/track.mp3');
  assert.equal(r.verification.pass, false);
  assert.equal(r.verification.clicks, 1);
  assert.deepEqual(r.plan, { bars: 4, loopEnd: 8 });
});

test('facade normalizes a failed backend result to the shared failed shape', async () => {
  const bad = { perfectLoop: async () => ({ ok: false, error: 'boom' }) };
  const f = F.createLoopFacade({ video: bad, music: bad });
  const r = await f.perfectLoop('/in/x.mp4', { kind: 'video' });
  assert.equal(r.ok, false);
  assert.equal(r.kind, 'video');
  assert.equal(r.status, 'failed');
  assert.equal(r.label, 'loop: failed');
  assert.deepEqual(r.verification.reasons, ['boom']);
});

test('normalizeStatus maps known statuses and falls back to failed', () => {
  assert.equal(F.normalizeStatus('verified'), 'verified');
  assert.equal(F.normalizeStatus('repaired'), 'repaired');
  assert.equal(F.normalizeStatus('crossfaded'), 'crossfaded');
  assert.equal(F.normalizeStatus('barLooped'), 'barLooped');
  assert.equal(F.normalizeStatus('something-else'), 'failed');
  assert.equal(F.normalizeStatus(undefined), 'failed');
});

test('facade.measure for music returns a bar plan from BPM + zero crossings', async () => {
  const music = {
    probe: async () => ({ duration: 8, tags: { bpm: '120' } }),
    findTempo: async (p) => ({ bpm: Number(p.tags.bpm), from: 'tag' }),
    readZeroCrossings: async () => ({ zeroCrossings: [] }),
    planBarLoop: (a) => ({ bars: 4, loopEnd: 8 }),
  };
  const f = F.createLoopFacade({ video: noopVideo, music });
  const r = await f.measure('/in/track.mp3', { kind: 'music' });
  assert.equal(r.kind, 'music');
  assert.equal(r.bpm, 120);
  assert.deepEqual(r.plan, { bars: 4, loopEnd: 8 });
});

test('classify defaults to video when ffprobe is unavailable', async () => {
  assert.equal(await F.classify('/in/clip.mp4', { ffprobe: null }), 'video');
});
