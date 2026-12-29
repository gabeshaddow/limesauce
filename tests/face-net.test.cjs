'use strict';
// The face finder's engine (face-net.cjs, face-simd.cjs) against numbers that OpenCV gave for the same drawn
// pictures (tests/fixtures/face-net-expected.json). Both ways of running it are checked: four numbers at once and plain.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const NET = require('../face-net.cjs');
const { MODEL } = require('../face-finder.cjs');
const { drawnFaces } = require('./drawn-face.cjs');
const want = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'face-net-expected.json'), 'utf8'));
const model = fs.readFileSync(MODEL);
const near = (got, exp, by, what) => assert.ok(Math.abs(got - exp) <= by, `${what}: ${got} is not ${exp}`);

test('the model is the published one, and its licence ships next to it', () => {
  assert.equal(crypto.createHash('sha256').update(model).digest('hex'), '8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4');
  assert.match(fs.readFileSync(path.join(path.dirname(MODEL), 'LICENSE.txt'), 'utf8'), /MIT License[\s\S]*Shiqi Yu/);
});

for (const simd of [true, false]) {
  const how = simd ? 'four at once' : 'plain';
  test(`every answer of the network is the one OpenCV gives (${how})`, () => {
    const net = NET.createNet(model, { simd }), c = want.boxes[2], W = 128, H = 96, pic = drawnFaces(c.w, c.h, c.heads), full = new Uint8Array(W * H * 3);
    assert.equal(net.simd, simd);
    for (let y = 0; y < c.h; y++) full.set(pic.subarray(y * c.w * 3, (y + 1) * c.w * 3), y * W * 3);
    const r = net.run(full, W, H);
    assert.equal(Object.keys(want.raw).length, 12);
    for (const [name, e] of Object.entries(want.raw)) {
      const got = net.flat(r[name]); assert.equal(got.length, e.n, name);
      e.at.forEach((v, i) => near(got[i * e.step], v, 2e-5 + Math.abs(v) * 1e-5, name + ' ' + i * e.step));
    }
  });
  test(`the boxes are the ones OpenCV gives, for any size, one detector for all (${how})`, () => {
    const d = NET.createDetector(model, { simd });
    for (const c of [...want.boxes, ...want.boxes]) {
      const got = d.find(drawnFaces(c.w, c.h, c.heads), c.w, c.h), at = `${c.w}x${c.h}`;
      assert.equal(got.length, c.faces.length, at);
      c.faces.forEach((e, i) => { ['x', 'y', 'w', 'h'].forEach((k, j) => near(got[i][k], e[j], 0.002, `${at} ${k}`)); near(got[i].s, e[4], 1e-4, at + ' score'); });
    }
  });
}

test('a picture of the same number of bytes but another shape does not see what was left of the one before', () => {
  const d = NET.createDetector(model), tall = [200, 331, [[95, 150, 150]]], wide = [331, 200, [[150, 95, 100]]];
  const alone = NET.createDetector(model).find(drawnFaces(...tall), 200, 331);
  d.find(new Uint8Array(331 * 200 * 3).fill(255), 331, 200); d.find(drawnFaces(...wide), 331, 200);
  assert.deepEqual(d.find(drawnFaces(...tall), 200, 331), alone);
});

test('noise and flat pictures have no face, and memory stays the same however many pictures come', () => {
  const d = NET.createDetector(model), w = 320, h = 192; let seed = 1;
  const noise = new Uint8Array(w * h * 3).map(() => (seed = (seed * 16807) % 2147483647) & 255);
  assert.deepEqual(d.find(noise, w, h), []); const size = d.memoryBytes();
  for (const v of [0, 128, 255]) assert.deepEqual(d.find(new Uint8Array(w * h * 3).fill(v), w, h), []);
  for (let i = 0; i < 20; i++) d.find(noise, w, h);
  assert.equal(d.memoryBytes(), size); assert.ok(size < 8e6);
  assert.throws(() => d.find(new Uint8Array(10), w, h), /not whole/);
});

test('of boxes that cover each other the best one stays, on whole pixels, out of the 50 best', () => {
  const box = (x, y, w, h, s) => ({ x, y, w, h, s, ix: Math.trunc(x), iy: Math.trunc(y), iw: Math.trunc(w), ih: Math.trunc(h) });
  assert.deepEqual(NET.clean([box(0, 0, 100, 100, 0.7), box(5, 5, 100, 100, 0.9), box(300, 0, 50, 50, 0.65)]).map((b) => b.s), [0.9, 0.65]);
  // 100 x 100 moved by 53: they share 4700 of 15300 pixels, just over the limit of 0.3; moved by 54 it is just under
  assert.equal(NET.clean([box(0, 0, 100, 100, 0.9), box(53, 0, 100, 100, 0.8)]).length, 1); assert.equal(NET.clean([box(0, 0, 100, 100, 0.9), box(54, 0, 100, 100, 0.8)]).length, 2);
  const many = Array.from({ length: 60 }, (_, i) => box(i * 200, 0, 50, 50, 0.99 - i * 0.001));
  assert.equal(NET.clean(many).length, 50);
});

test('a file that is no face model, is cut short or does something new is refused in plain words', () => {
  assert.throws(() => NET.createNet(Buffer.from('hello there, not a model')), /face model/);
  assert.throws(() => NET.createNet(model.subarray(0, 5000)), /face model/);
  const other = Buffer.from(model); other.write('AvgPool', other.indexOf(Buffer.from('\x22\x07MaxPool')) + 2);
  assert.throws(() => NET.createNet(other), /does not know: AvgPool/);
});
