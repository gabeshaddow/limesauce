'use strict';
// The caption effects (viral-captions EFFECTS). Two promises: the numbers are LimeSauce's own and not the ones the first
// version read from another product's website code, and no setting makes a caption unreadable or sends it off the frame.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const caps = require('../viral-captions.cjs');
const fin = require('../viral-finish.cjs');
const lc = require('../live-captions.cjs');
const X = caps.EFFECTS;
const say = (n, step = 0.3) => Array.from({ length: n }, (_, i) => ({ w: 'word' + i, s: 0.2 + i * step, e: 0.45 + i * step }));
const build = (c, o = {}) => caps.buildAss(say(9), { c: { style: 'phrase', wordsPerLine: 3, maxChars: 40, ...c }, W: 1080, H: 1920, duration: 4, ...o });
const events = (a, style = 'Cap') => a.split('\n').filter(l => l.startsWith('Dialogue:') && l.split(',')[3] === style).map(l => { const p = l.split(','); const t = (x) => x.split(':').reduce((q, v) => q * 60 + Number(v), 0); return { s: t(p[1]), e: t(p[2]), text: p.slice(9).join(',') }; });
const steps = [1, 2, 3, 5, 8, 10];

test('the first version of the maths has not come back', () => {
  const near = (a, b) => Math.abs(a - b) < 0.02 * Math.max(1, Math.abs(b));
  // each old curve, compared over its whole range: a single crossing is fine, following it is not
  const differs = (name, xs, now, old) => assert.ok(xs.filter(x => near(now(x), old(x))).length <= xs.length / 3, name + ' follows the old curve');
  for (const size of [60, 106, 200]) differs('soften', steps, n => X.soften(n, size), n => Math.min(2, Math.max(0.2, size * 0.01 * n / 5)));
  differs('glow strength', [10, 30, 50, 70, 90], p => 100 * X.haloClear(p), p => 100 - p);
  differs('flicker', [0, 0.25, 0.5, 0.75, 1], k => 1 / X.flicker(k).every, k => 2 + 10 * k);
  differs('font change', [0, 0.25, 0.5, 0.75, 1], k => 1000 * X.faceEvery(k), k => Math.max(2, Math.round(6 - 10 * k)) * 30);
  differs('stretch', [0.03, 0.04, 0.055, 0.07, 0.09], f => X.stretch(1080, 1920, f), f => Math.max(1, Math.min(3, 0.28 * 0.9 / f)));
  differs('shadow', [20, 40, 80, 150, 200, 400], v => X.shadow(v, 106), v => Math.min(200, v));
  differs('float', [0.3, 0.7, 1.4, 1.9, 2.6], t => X.drift('float', 0.5, 106, 1080, t).y, t => 25 * Math.sin(t / 3 * 2 * Math.PI * 1.5));
  const echo = X.echo({ opacity: 100 }, 106);
  assert.ok(echo.length > 1 && echo.every(q => q.shows < 1), 'the echo is a fading trail, not one copy at the strength set');
  assert.ok(!/fscx1[05]\d/.test(events(build({ echo: { opacity: 100, scale: 150 } }), 'CapEcho1')[0].text), 'and no enlarged copy');
  const inverted = build({ invert: true, highlight: '#00E6FF' });
  assert.ok(!/0019FF/.test(inverted), 'invert is not a colour negative');
  // and no longer in the source, outside the one note about where the options came from
  for (const f of ['viral-captions.cjs', 'viral-finish.cjs', 'clips-jobs/styling.cjs', 'clips-settings.cjs', 'live-captions.cjs', 'renderer2/src/lib/liveCaptions.ts']) {
    const src = fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
    assert.equal((src.match(/flowstage/gi) || []).length, f === 'viral-captions.cjs' ? 1 : 0, f);
    for (const bad of [/2 \+ 10 \* N/, /6 - 10 \* N/, /\bfx-[a-z]/, /\bREA\b/, /\\+[xy]shift/, /\\+dur\b/, /0\.28 \* 0\.9/, /Math\.sin/]) assert.ok(!bad.test(src), f + ' holds ' + bad);
  }
});

test('every slider moves the same way all along and stays inside its limit', () => {
  const rises = (f, xs) => { for (let i = 1; i < xs.length; i++) assert.ok(f(xs[i]) > f(xs[i - 1])); };
  const S = 106;
  rises(n => X.soften(n, S), [0, ...steps]); rises(n => X.halo(n, S), [0, 1, 5, 15, 30]); rises(n => X.melt(n, S).rim, steps); rises(v => X.shadow(v, S), [-400, -40, 0, 5, 40, 200, 1000]);
  assert.ok(X.soften(99, S) <= S / 45 + 1e-9); assert.ok(X.shadow(1e6, S) <= S * 0.35 + 1e-6);
  assert.equal(X.haloClear(100), 0); assert.equal(X.haloClear(0), 1);
  for (const E of [{ opacity: 100, scale: 500, x: 500, y: -1000 }, { opacity: 5, scale: 50 }, { opacity: 60, y: 20, blur: 40 }]) for (const q of X.echo(E, S)) assert.ok(Math.hypot(q.x, q.y) <= S * 0.8 && q.shows > 0 && q.shows <= 0.8 && q.blur <= S * 0.2);
  assert.deepEqual(X.echo({ opacity: 0 }, S), []);
  // sizes follow the letters, so a small preview and a 4K export match
  assert.ok(Math.abs(X.halo(10, 212) / X.halo(10, 106) - 2) < 1e-9);
});

test('flicker: at most three dips in any second and the text never goes below a third', () => {
  for (const s of [0, 50, 100]) for (const style of ['phrase', 'karaoke', 'sweep', 'box']) {
    const ev = events(build({ style, adsr: { sfx: 'flicker', s, a: 100, r: 100 } }));
    const dips = [];
    for (const v of ev) { const m = v.text.match(/\\fade\(0,(\d+),0,(-?\d+),/); if (!m) continue; assert.ok(Number(m[1]) <= 255 * 0.66); const at = v.s + Number(m[2]) / 1000; if (!dips.some(d => Math.abs(d - at) < 0.03)) dips.push(at); }
    assert.ok(dips.length > 0, style + ' flickers');
    for (const d of dips) assert.ok(dips.filter(x => x >= d && x < d + 1).length <= 3, style + ' ' + s);
  }
});

test('flicker and the change between lines together stay at three blinks a second or fewer', () => {
  for (const len of [0.3, 0.4, 0.5, 0.6, 0.65, 0.7, 0.75, 0.8, 1, 1.2]) for (const ms of [undefined, 0, 40, 100, 160]) for (const s of [0, 50, 100]) {
    const words = Array.from({ length: 12 }, (_, i) => ({ w: 'w' + i + '.', s: i * len, e: (i + 1) * len }));
    const ev = events(caps.buildAss(words, { c: { style: 'phrase', wordsPerLine: 1, adsr: { sfx: 'flicker', s, ...(ms === undefined ? {} : { a: ms, r: ms }) } }, W: 1080, H: 1920, duration: 12 * len }));
    const at = [];
    for (const v of ev) {
      const dip = v.text.match(/\\fade\(0,(\d+),0,(-?\d+),/), line = v.text.match(/\\fade\(255,0,\d+,(-?\d+),/);
      const t = dip ? v.s + Number(dip[2]) / 1000 : line && Math.abs(Number(line[1])) < 20 ? v.s : null;
      if (t !== null && !at.some(q => Math.abs(q - t) < 0.03)) at.push(t);
    }
    if (len < 0.34) assert.equal(at.length, 0, 'very short lines just appear');
    for (const t of at) assert.ok(at.filter(q => q >= t && q < t + 0.99).length <= 3, JSON.stringify({ len, ms, s }));
  }
});

test('glow never swallows letters that have no edge', () => {
  const rim = (c) => Number(build({ glow: 12, ...c }).split('\n').find(l => l.startsWith('Style: CapGlow')).split(',')[16]);
  assert.equal(rim({ stroke: 0 }), 0, 'white light behind white letters is only soft'); assert.ok(rim({ stroke: 0, glowColor: '#0000FF', highlight: '#FFFFFF' }) > 0); assert.ok(rim({ stroke: 8 }) > 8);
});

test('hold effects: the pieces of a line follow each other without a gap, an overlap or a jump', () => {
  for (const sfx of ['flicker', 'fontcycle', 'float', 'sinuous']) for (const style of ['phrase', 'karaoke', 'sweep']) {
    const ev = events(build({ style, adsr: { sfx, s: 100 } }));
    assert.ok(ev.length > 3, sfx + ' ' + style);
    let last = null, home = null;
    for (const v of ev) {
      assert.ok(v.e > v.s);
      const m = v.text.match(/\\move\(([^)]*)\)/), p = v.text.match(/\\pos\(([^)]*)\)/);
      assert.ok(m || p); const q = (m || p)[1].split(',').map(Number); const [x0, y0] = q, [x1, y1] = m ? q.slice(2) : q;
      if (!home) home = [x0, y0]; // where every line starts
      if (last) assert.ok((Math.abs(x0 - last.x) < 1 && Math.abs(y0 - last.y) < 1) || (x0 === home[0] && y0 === home[1]), 'picks up where the last piece ended, or a new line starts');
      if (last) assert.ok(v.s >= last.e - 0.005, 'no overlap');
      for (const [x, y] of [[x0, y0], [x1, y1]]) assert.ok(x > 540 - 200 && x < 540 + 60 && y > 1920 * 0.125 && y < 1920 * 0.66, 'inside the safe area');
      last = { e: v.e, x: x1, y: y1 };
    }
  }
  const y = (t) => X.drift('float', 1, 100, 1080, t).y;
  for (let t = 0; t < 5; t += 0.01) assert.ok(Math.abs(y(t + 0.01) - y(t)) < 1, 'the drift has no jump');
  const faces = new Set(events(build({ lineWords: 8, wordsPerLine: 8, maxChars: 80, adsr: { sfx: 'fontcycle', s: 100 } })).map(v => (v.text.match(/\\fn([^\\]+)/) || [])[1]));
  assert.ok(faces.size >= 4, 'the typeface really changes');
});

test('in and out: the words stand still for at least half of the line, whatever times are set', () => {
  for (const A of [{}, { a: 2000, d: 5000, r: 5000 }, { a: 0, r: 0 }, { a: '', r: null }]) for (const len of [0.2, 0.5, 1, 3]) {
    const t = X.times(A, len); assert.ok(t.a + t.r <= len * 500 + 1e-6, JSON.stringify(A) + len); assert.ok(t.a >= 0 && t.d >= 0 && t.r >= 0);
  }
  const ev = events(build({ style: 'karaoke', adsr: { afx: 'upscale', rfx: 'downscale', a: 100, r: 100 } }));
  assert.match(ev[0].text, /\\fade\(255,0,255,0,/); assert.match(ev[0].text, /\\fscx70\\fscy70\\t\(/);
  assert.ok(!/\\fade|\\fscx/.test(ev[1].text), 'the middle word of a line does not bring the whole line in again');
  assert.match(ev[2].text, /\\fscx118\\fscy118\)/);
  assert.ok(!/\}\}|\{[^}]*\{/.test(ev.map(v => v.text).join('')), 'no nested tag block, which would show a bracket on screen');
});

test('invert: letters and edge trade colours and every accent still reads', () => {
  const a = build({ invert: true, stroke: 0, highlight: '#FFE600', style: 'karaoke' });
  const st = a.match(/Style: Cap,(.*)/)[1].split(',');
  assert.equal(st[2], '&H00000000'); assert.equal(st[4], '&H00FFFFFF'); assert.ok(Number(st[15]) >= 5, 'dark letters always get a light edge');
  for (const back of ['#FFFFFF', '#000000', '#7C3AED', '#808080']) for (const c of ['#FFE600', '#00E6FF', '#FFFFFF', '#000000', '#3DDC84', '#808080']) assert.ok(caps.contrast(caps.readableOn(c, back), back) >= 3, c + ' on ' + back);
});

test('stretch: taller only, never past the frame, and the caption stays in the safe area', () => {
  for (const [W, H, f] of [[1080, 1920, 0.055], [1080, 1920, 0.12], [1920, 1080, 0.0978], [1080, 1080, 0.13]]) { const k = X.stretch(W, H, f); assert.ok(k >= 1 && k <= 1.81 && (k === 1 || k * f * 2.4 <= 0.42 + 1e-9)); }
  assert.ok(X.stretch(1080, 1920, 0.05) > X.stretch(1920, 1080, 0.05));
});

test('names: old font and look names still open, as our own', () => {
  for (const [old, name] of Object.entries(caps.OLD_FONT_NAMES)) { assert.ok(caps.FONTS[name]); assert.equal(caps.fontFamily(old), caps.FONTS[name]); assert.match(build({ font: old }), new RegExp('Style: Cap,' + caps.FONTS[name] + ',')); }
  assert.equal(caps.fontFamily('Anton'), 'Anton'); assert.equal(caps.fontFamily('constructor'), 'constructor');
  const S = require('../clips-settings.cjs');
  for (const [old, name] of Object.entries(fin.OLD_LOOK_NAMES)) {
    assert.ok(fin.LOOKS[name]); assert.ok(!(old in fin.LOOKS)); assert.equal(fin.lookFilter(old), fin.LOOKS[name]);
    assert.equal(S.normalizeSettings({ viralLook: old }).viralLook, old); assert.ok(fin.frameFilter({ srcW: 1920, srcH: 1080, look: old }).includes(fin.LOOKS[name]));
  }
  assert.equal(fin.lookFilter('nope'), null); assert.equal(fin.lookFilter('constructor'), null);
  assert.equal(fin.grainStrength(0), 0); assert.equal(fin.grainStrength(30), 18); assert.ok(fin.grainStrength(15) < 15);
});

test('a saved clip with every old option at its old limits still opens and burns the same in both places', () => {
  const c = { style: 'karaoke', font: 'brat-sans', soften: 10, gooey: 10, glow: 30, glowOpacity: 40, shadowX: 200, shadowY: -200, echo: { opacity: 100, scale: 500, blur: 40, x: 500, y: -1000 }, stretch: true, invert: true, wrapWidth: 200, adsr: { a: 2000, d: 5000, r: 5000, s: 100, afx: 'blur', rfx: 'upscale', sfx: 'flicker' } };
  const words = say(6), t = lc.makeTrack({ words, C: c, duration: 3 });
  const ass = lc.assFor(t);
  assert.equal(ass, caps.buildAss(words, { c, duration: 3 }));
  assert.ok(!/NaN|undefined|Infinity/.test(ass));
});
