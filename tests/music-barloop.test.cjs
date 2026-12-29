// music-barloop pure-core tests. Run: node --test tests/music-barloop.test.cjs
// The beat/bar planning, zero-crossing snap, 3-copy join check and metadata preservation are
// pure numeric logic, so they run on synthetic fixtures with no ffmpeg, Python or GPU.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../music-barloop.cjs');

test('beatGrid: 120bpm, 4/4, 10s gives 0.5s beats, 2s bars, 6 bars, 21 beats', () => {
  const g = M.beatGrid({ duration: 10, bpm: 120, beatsPerBar: 4 });
  assert.equal(g.beatInterval, 0.5);
  assert.equal(g.barInterval, 2);
  assert.equal(g.bars[0], 0);
  assert.equal(g.bars[4], 8);
  assert.equal(g.barCount, 6);
  assert.equal(g.beatCount, 21);
});

test('beatGrid: rejects bad inputs', () => {
  assert.throws(() => M.beatGrid({ duration: 10, bpm: 0 }));
  assert.throws(() => M.beatGrid({ duration: 0, bpm: 120 }));
});

test('planBarLoop: 120bpm 4/4, 10s clip, 4-bar preference -> 4 bars ending at 8s', () => {
  const p = M.planBarLoop({ duration: 10, bpm: 120, beatsPerBar: 4, barPreference: 4 });
  assert.equal(p.bars, 4);
  assert.equal(p.beats, 16);
  assert.equal(p.loopStart, 0);
  assert.equal(p.loopEnd, 8);
  assert.equal(p.aligned, true);
});

test('planBarLoop: steps down when the clip is shorter than the preference', () => {
  // 8s clip, 8-bar preference only fits 4 bars.
  const p = M.planBarLoop({ duration: 8, bpm: 120, beatsPerBar: 4, barPreference: 8 });
  assert.equal(p.bars, 4);
  assert.equal(p.loopEnd, 8);
});

test('planBarLoop: snaps cuts to the nearest zero crossing', () => {
  const p = M.planBarLoop({ duration: 10, bpm: 120, zeroCrossings: [0, 0.02, 8.01, 8.03] });
  assert.equal(p.cutIn, 0);
  assert.equal(p.cutOut, 8.01);
  assert.equal(p.loopEnd, 8.01);
});

test('snapToZeroCrossing: picks the nearest crossing; returns t when none exist', () => {
  assert.equal(M.snapToZeroCrossing(0.03, [0, 0.025, 0.05, 0.075]), 0.025);
  assert.equal(M.snapToZeroCrossing(0.1, null), 0.1);
  assert.equal(M.snapToZeroCrossing(0.1, []), 0.1);
});

test('joinCheck3x: a whole-cycle tone loop joins seamlessly (no clicks)', () => {
  // 8 whole cycles over 999 sample-steps -> both region endpoints are zero.
  const L = 1000, sr = 1000, samples = new Float32Array(L);
  for (let i = 0; i < L; i++) samples[i] = Math.sin(2 * Math.PI * 8 * i / (L - 1));
  const jc = M.joinCheck3x({ samples, sampleRate: sr, loopStart: 0, loopEnd: 1.0, copies: 3 });
  assert.equal(jc.ok, true);
  assert.equal(jc.clicks, 0);
  assert.ok(jc.maxJumpRatio < 0.01, `expected a seamless join, got ${jc.maxJumpRatio}`);
});

test('joinCheck3x: a mid-cycle cut produces a click', () => {
  // Continuous 5Hz tone, but the loop region is 1.75 periods so the cut lands off a boundary.
  const L = 1000, sr = 1000, samples = new Float32Array(L);
  for (let i = 0; i < L; i++) samples[i] = Math.sin(2 * Math.PI * 5 * i / sr);
  const jc = M.joinCheck3x({ samples, sampleRate: sr, loopStart: 0, loopEnd: 0.35, copies: 3 });
  assert.equal(jc.ok, false);
  assert.ok(jc.clicks >= 1);
  assert.ok(jc.maxJumpRatio > 1, `expected a large jump, got ${jc.maxJumpRatio}`);
});

test('preserveMetadata: keeps identifying tags, drops empties and unknowns', () => {
  const m = M.preserveMetadata({ title: 'T', artist: 'A', album: '', genre: 'Jazz', random: 'x' });
  assert.deepEqual(Object.keys(m).sort(), ['artist', 'genre', 'title']);
  assert.equal(m.title, 'T');
  assert.equal(m.artist, 'A');
  assert.equal(m.genre, 'Jazz');
});

test('createMusicBarLoop exposes the pure core and real media entry points', () => {
  const inst = M.createMusicBarLoop({});
  assert.equal(typeof inst.perfectLoop, 'function');
  assert.equal(typeof inst.probe, 'function');
  assert.equal(typeof inst.planBarLoop, 'function');
  assert.equal(inst.LABELS.verified, 'loop: verified');
});
