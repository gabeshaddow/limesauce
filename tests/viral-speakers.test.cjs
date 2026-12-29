'use strict';
// Two-speaker framing on raw 16:9 sources: tracks per shot, active speaker from mouth motion aligned with
// the audio, hysteresis against flicker, both-fit framing, path re-timing through pacing cuts, and the ffmpeg
// crop expression (evaluated here) with eased pans and instant moves on cuts.
const test = require('node:test');
const assert = require('node:assert');
const spk = require('../viral-speakers.cjs');
const { planEdit } = require('../viral-engine.cjs');
const fin = require('../viral-finish.cjs');

const STEP = 0.125;
function synth({ dur = 10, a = 0.25, b = 0.75, talker = (t) => (t < 5 ? 0 : 1), blips = [], cuts = [], single = null } = {}) {
  const samples = [];
  for (let t = 0; t < dur; t += STEP) {
    const tt = Math.round(t * 1000) / 1000;
    if (single && tt >= single.from) { samples.push({ t: tt, faces: [{ cx: single.cx, cy: 0.4, fw: 0.1, fh: 0.18, s: 0.9, m: 6 }] }); continue; }
    const k = blips.some(([s, e]) => tt >= s && tt < e) ? 1 - talker(tt) : talker(tt);
    const wob = (i) => 1 + 0.6 * Math.sin(tt * 11 + i); // mouths open and close
    samples.push({ t: tt, faces: [{ cx: a, cy: 0.4, fw: 0.04, fh: 0.07, s: 0.9, m: k === 0 ? 8 * wob(0) : 1.2 }, { cx: b, cy: 0.42, fw: 0.04, fh: 0.07, s: 0.9, m: k === 1 ? 8 * wob(1) : 1.2 }] });
  }
  return { step: STEP, samples, cuts };
}
const words = (dur) => Array.from({ length: Math.floor(dur / 0.3) }, (_, i) => ({ w: 'w', s: i * 0.3, e: i * 0.3 + 0.25 }));
const rms = (dur) => ({ hop: 0.05, db: Array.from({ length: Math.ceil(dur / 0.05) }, (_, i) => -20 + 6 * Math.sin(i * 0.05 * 11)) });

test('picks the talker, switches once at the change, ignores short blips (hysteresis)', () => {
  const sp = synth({ blips: [[2, 2.3], [7, 7.25]] });
  const r = spk.planSpeakers(sp, { words: words(10), rms: rms(10), duration: 10 });
  assert.equal(r.switches, 1);
  assert.equal(r.path.length, 2);
  assert.equal(r.path[0].cx, 0.25); assert.equal(r.path[1].cx, 0.75);
  assert.ok(Math.abs(r.path[1].t0 - 5) < 0.5, 'switch near the real change: ' + r.path[1].t0);
  assert.ok(r.minHeld >= 1.4);
  assert.equal(r.shots[0].mode, 'active speaker');
});

test('a cut to a single shot frames that face instantly; two close faces are framed together', () => {
  const sp = synth({ dur: 12, cuts: [8], single: { from: 8, cx: 0.6 } });
  const r = spk.planSpeakers(sp, { words: words(12), rms: rms(12), duration: 12 });
  const last = r.path[r.path.length - 1];
  assert.equal(last.cx, 0.6); assert.equal(last.t0, 8); assert.equal(last.cut, true);
  const near = spk.planSpeakers(synth({ a: 0.42, b: 0.56 }), { words: words(10), duration: 10 });
  assert.equal(near.path.length, 1); assert.equal(near.shots[0].mode, 'both fit'); assert.ok(Math.abs(near.path[0].cx - 0.49) < 0.01);
});

test('silence never triggers a switch; a face present in under 35% of the shot is ignored', () => {
  const sp = synth({ talker: () => 1 });
  const r = spk.planSpeakers(sp, { words: [], duration: 10 });
  assert.equal(r.switches, 0);
  const tr = spk.tracksFor([{ t: 0, faces: [{ cx: 0.2, fw: 0.05, s: 0.9 }, { cx: 0.9, fw: 0.05, s: 0.9 }] }, { t: 0.1, faces: [{ cx: 0.21, fw: 0.05, s: 0.9 }] }, { t: 0.2, faces: [{ cx: 0.2, fw: 0.05, s: 0.9 }] }]);
  assert.equal(tr.length, 1);
  // a small background face next to a close-up is not a second speaker
  const bg = spk.tracksFor([0, 0.1, 0.2].map(t => ({ t, faces: [{ cx: 0.55, fw: 0.09, s: 0.9 }, { cx: 0.9, fw: 0.03, s: 0.9 }] })));
  assert.deepEqual(bg.map(x => x.cx), [0.55]);
});

test('path re-timed through pacing cuts; crop expression holds, eases and jumps on cuts', () => {
  const path = [{ t0: 0, t1: 5, cx: 0.25 }, { t0: 5, t1: 10, cx: 0.75 }];
  const out = spk.remapPath(path, [{ start: 1, end: 4 }, { start: 6, end: 9 }]);
  assert.deepEqual(out.map(p => [p.t0, p.t1, p.cx, !!p.cut]), [[0, 3, 0.25, false], [3, 6, 0.75, true]]);
  const sw = 3414, W = 1080;
  const ev = (expr, t) => Function('t', 'IF', 'lt', 'pow', 'return ' + expr.replace(/if\(/g, 'IF('))(t, (c, a, b) => (c ? a : b), (a, b) => (a < b ? 1 : 0), Math.pow);
  const x0 = spk.cropX(0.25, sw, W), x1 = spk.cropX(0.75, sw, W);
  const eased = spk.cropXExpr([{ t0: 0, t1: 3, cx: 0.25 }, { t0: 3, t1: 6, cx: 0.75 }], sw, W, { ease: 0.3 });
  assert.equal(ev(eased, 1), x0); assert.equal(ev(eased, 4), x1);
  const mid = ev(eased, 3.15); assert.ok(mid > x0 && mid < x1, 'pans between the two');
  const hard = spk.cropXExpr(out, sw, W, { ease: 0.3 });
  assert.equal(ev(hard, 2.99), x0); assert.equal(ev(hard, 3.01), x1);
  assert.equal(spk.cropXExpr([{ t0: 0, t1: 3, cx: 0.5 }], sw, W), String(spk.cropX(0.5, sw, W)));
  const f = fin.frameFilter({ srcW: 1920, srcH: 1080, cxPath: out });
  assert.match(f, /crop=1080:1920:'if\(lt\(t,3\),/);
});

test('planEdit uses the speaker path on a landscape source and aims zooms at the framed speaker', () => {
  const dur = 10;
  const analysis = { duration: dur, w: 1920, h: 1080, words: words(dur).map((w, i) => ({ ...w, w: i % 7 === 0 ? 'million' : 'word', p: 0.9 })), rms: rms(dur), faces: [], faceCx: 0.5, speakers: synth() };
  const preset = { render: { pacing: { enabled: false }, hook: { enabled: false }, captions: { style: 'phrase' }, zooms: { scales: [1.2] } } };
  const plan = planEdit(analysis, preset, {});
  assert.ok(plan.cropPath && plan.cropPath.length === 2, JSON.stringify(plan.cropPath));
  assert.equal(plan.speakers.switches, 1);
  assert.equal(plan.faceCx, 0.25);
  const off = planEdit(analysis, preset, { passes: { track: false } });
  assert.equal(off.cropPath, null);
});

test('voices lead: the crop follows the diarized voice, linked to the face whose mouth moves for it', () => {
  // the mouth signal is misleading in 6..8 s (the listener drinks: his mouth patch moves a lot) and the
  // talker's own mouth motion is weak; the voice turns still say who talks: 0..5 s voice 1, 5..10 s voice 0
  const sp = synth({ blips: [[6, 8]] });
  const voices = { speakers: 2, hop: 0.25, frames: [] };
  for (let t = 0.125; t < 10; t += 0.25) voices.frames.push({ t: Math.round(t * 1000) / 1000, k: t < 5 ? 1 : 0, d: 0.3 });
  const r = spk.planSpeakers(sp, { words: words(10), rms: rms(10), duration: 10, voices });
  assert.equal(r.voiceShots, 1);
  assert.equal(r.shots[0].mode, 'voice');
  assert.equal(r.switches, 1, JSON.stringify(r.path));
  assert.equal(r.path[0].cx, 0.25); assert.equal(r.path[1].cx, 0.75);
  assert.ok(Math.abs(r.path[1].t0 - 4.88) < 0.2, 'switch lands at the turn start, a beat early: ' + r.path[1].t0);
  // a 0.5 s 'yeah' from the listener is a backchannel, not a turn
  const v2 = { ...voices, frames: voices.frames.map(f => (f.t > 7 && f.t < 7.5 ? { ...f, k: 1 } : f)) };
  assert.equal(spk.planSpeakers(sp, { words: words(10), duration: 10, voices: v2 }).switches, 1);
  // one voice only: falls back to mouth motion
  const one = spk.planSpeakers(sp, { words: words(10), rms: rms(10), duration: 10, voices: { speakers: 1, frames: voices.frames } });
  assert.equal(one.voiceShots, 0);
});

test('a face-like object with weak detector scores (a drum head) never becomes a speaker track', () => {
  const ss = [0, 0.1, 0.2, 0.3].map(t => ({ t, faces: [{ cx: 0.2, fw: 0.06, s: 0.88 }, { cx: 0.55, fw: 0.07, s: 0.63 }, { cx: 0.75, fw: 0.06, s: 0.86 }] }));
  assert.deepEqual(spk.tracksFor(ss).map(x => x.cx).sort(), [0.2, 0.75]);
  const turns = spk.voiceTurns([0, 0.25, 0.5, 2.5, 2.75], [0, 0, null, 0, 1], { step: 0.25 });
  assert.deepEqual(turns.map(t => [t.k, t.start]), [[0, 0], [0, 2.5], [1, 2.75]]);
});
