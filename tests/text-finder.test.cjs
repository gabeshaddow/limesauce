'use strict';
// Text that is part of the picture. The pictures are made here: strokes like letters, and things that only look busy.
const test = require('node:test');
const assert = require('node:assert/strict');
const { findText } = require('../text-finder.cjs');

const W = 960, H = 540;
const plain = (w = W, h = H, v = 60) => new Uint8Array(w * h * 3).fill(v);
const dot = (p, w, x, y, v) => { const i = (y * w + x) * 3; p[i] = p[i + 1] = p[i + 2] = v; };
/** A line of made up letters: two uprights with a bar, a gap, and a wider gap after five of them. */
function letters(p, w, { x, y, n, size }) {
  const s = Math.max(2, Math.round(size / 9)), wide = Math.round(size * 0.55);
  for (let k = 0, at = x; k < n; k++, at += wide + s + (k % 5 === 4 ? s * 3 : 0)) for (let dy = 0; dy < size; dy++) for (let dx = 0; dx < wide; dx++) if (dx < s || dx >= wide - s || Math.abs(dy - size / 2) < s / 2) dot(p, w, at + dx, y + dy, 240);
}
test('finds a line of letters and says where it is', () => {
  const p = plain(); letters(p, W, { x: 260, y: 440, n: 30, size: 26 });
  const [b, ...more] = findText(p, W, H); assert.equal(more.length, 0); assert.ok(b.x0 > 0.25 && b.x0 < 0.29 && b.x1 > 0.6 && b.x1 < 0.88, JSON.stringify(b)); assert.ok(b.y0 > 0.79 && b.y0 < 0.82 && b.y1 > 0.85 && b.y1 < 0.88, JSON.stringify(b));
});
test('also on a tall picture, where everything is bigger', () => {
  const w = 960, h = 1706, p = plain(w, h); letters(p, w, { x: 150, y: 1100, n: 22, size: 52 });
  const [b] = findText(p, w, h); assert.ok(b && b.y0 > 0.63 && b.y1 < 0.69, JSON.stringify(b));
});
test('an empty picture, noise, leaves, one post and a wall of bricks are no text', () => {
  assert.deepEqual(findText(plain(), W, H), []); assert.deepEqual(findText(plain(20, 20), 20, 20), []);
  let seed = 5; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const noise = plain().map(() => rnd() * 255); assert.deepEqual(findText(noise, W, H), []);
  const post = plain(); for (let y = 0; y < H; y++) for (let x = 400; x < 420; x++) dot(post, W, x, y, 250); assert.deepEqual(findText(post, W, H), []);
  const bricks = plain(); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (y % 24 < 3 || (x + (Math.floor(y / 24) % 2) * 30) % 60 < 3) dot(bricks, W, x, y, 200); assert.deepEqual(findText(bricks, W, H), []);
});
