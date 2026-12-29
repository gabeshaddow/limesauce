'use strict';
// The inner loops of the face finder (face-net.cjs), written as WebAssembly so the processor works on four
// numbers at once. There is no compiler involved: the few functions below are put together byte by byte from
// the short instruction names in I. If a PC cannot run them, face-net.cjs uses its plain JavaScript loops,
// which do the same sums and take the same arguments.
//
// All pointers are byte offsets into one shared memory. "Vectors" are groups of 4 channels.

const uleb = (n) => { const o = []; do { const b = n & 127; n >>>= 7; o.push(n ? b | 128 : b); } while (n); return o; };
const sleb = (n) => { const o = []; for (;;) { const b = n & 127; n >>= 7; if ((n === 0 && !(b & 64)) || (n === -1 && b & 64)) { o.push(b); return o; } o.push(b | 128); } };
const vec = (items) => [...uleb(items.length), ...items.flat()];
const sized = (bytes) => [...uleb(bytes.length), ...bytes];
const section = (id, items) => [id, ...sized(vec(items))];
const text = (s) => sized([...Buffer.from(s)]);

const I32 = 0x7f, F32 = 0x7d, V128 = 0x7b;
const simd = (op) => [0xfd, ...uleb(op)];
const I = {
  get: (v) => [0x20, ...uleb(v)], set: (v) => [0x21, ...uleb(v)], num: (n) => [0x41, ...sleb(n)],
  add: [0x6a], mul: [0x6c], less: [0x49],
  load: (off) => [...simd(0), 0, ...uleb(off)], loadSplat: (off) => [...simd(9), 2, ...uleb(off)], store: (off) => [...simd(11), 0, ...uleb(off)],
  splat: simd(0x13), vadd: simd(0xe4), vmul: simd(0xe6), vmax: simd(0xeb), // vmax is pmax: a < b ? b : a
};
/** v += n, for a pointer or a counter. */
const step = (v, n) => [...I.get(v), ...I.num(n), ...I.add, ...I.set(v)];
const stepBy = (v, by) => [...I.get(v), ...I.get(by), ...I.add, ...I.set(v)];
/** Run the body, then again while a < b. */
const loop = (a, b, body) => [0x03, 0x40, ...body, ...I.get(a), ...I.get(b), ...I.less, 0x0d, 0, 0x0b];
const range = (n) => Array.from({ length: n }, (_, i) => i);

/** A function out of its named arguments, its named locals and a body that gets the numbers behind the names. */
function fn(name, args, locals, body) {
  const at = {}; for (const [i, k] of [...Object.keys(args), ...Object.keys(locals)].entries()) at[k] = i;
  const code = [...vec(Object.values(locals).map((t) => [1, t])), ...body(at), 0x0b];
  return { name, type: [0x60, ...vec(Object.values(args).map((t) => [t])), 0], code: sized(code) };
}
const accs = (n) => Object.fromEntries(range(n).map((k) => ['a' + k, V128]));

/**
 * dense<B>: every output is a weighted sum of all inputs under the window (a 1x1 or a small k x k window), for B
 * vectors of outputs at once. Weights: B vectors of bias, then B vectors for each input number in turn.
 */
const dense = (B) => fn('dense' + B,
  { out: I32, outStep: I32, inp: I32, inStep: I32, rowBytes: I32, rows: I32, rowLen: I32, w: I32, n: I32, low: F32 },
  { i: I32, end: I32, row: I32, lastRow: I32, p: I32, stop: I32, x: V128, floor: V128, ...accs(B) },
  (v) => [
    ...I.get(v.low), ...I.splat, ...I.set(v.floor), ...I.num(0), ...I.set(v.i),
    ...loop(v.i, v.n, [
      ...range(B).flatMap((k) => [...I.get(v.w), ...I.load(k * 16), ...I.set(v['a' + k])]),
      ...I.get(v.w), ...I.num(B * 16), ...I.add, ...I.set(v.p),
      ...I.get(v.inp), ...I.set(v.row), ...I.get(v.inp), ...I.get(v.rows), ...I.get(v.rowBytes), ...I.mul, ...I.add, ...I.set(v.lastRow),
      ...loop(v.row, v.lastRow, [
        ...I.get(v.row), ...I.set(v.end), ...I.get(v.row), ...I.get(v.rowLen), ...I.add, ...I.set(v.stop),
        ...loop(v.end, v.stop, [
          ...I.get(v.end), ...I.loadSplat(0), ...I.set(v.x),
          ...range(B).flatMap((k) => [...I.get(v['a' + k]), ...I.get(v.x), ...I.get(v.p), ...I.load(k * 16), ...I.vmul, ...I.vadd, ...I.set(v['a' + k])]),
          ...step(v.p, B * 16), ...step(v.end, 4),
        ]),
        ...stepBy(v.row, v.rowBytes),
      ]),
      ...range(B).flatMap((k) => [...I.get(v.out), ...I.get(v['a' + k]), ...I.get(v.floor), ...I.vmax, ...I.store(k * 16)]),
      ...stepBy(v.out, v.outStep), ...stepBy(v.inp, v.inStep), ...step(v.i, 1),
    ]),
  ]);

/**
 * depth<V>: a 3x3 window that keeps the channels apart, V vectors per pixel, one row of n pixels. inp points at the
 * pixel up and left of the first one. Weights per vector: 9 vectors of taps, then the bias.
 */
const depth = (V) => fn('depth' + V,
  { out: I32, inp: I32, rowBytes: I32, w: I32, n: I32, low: F32 },
  { i: I32, c: I32, last: I32, p: I32, r1: I32, r2: I32, a: V128, floor: V128 },
  (v) => [
    ...I.get(v.low), ...I.splat, ...I.set(v.floor), ...I.num(0), ...I.set(v.i),
    ...I.get(v.inp), ...I.get(v.rowBytes), ...I.add, ...I.set(v.r1), ...I.get(v.r1), ...I.get(v.rowBytes), ...I.add, ...I.set(v.r2),
    ...I.get(v.w), ...I.num(V * 160), ...I.add, ...I.set(v.last),
    ...loop(v.i, v.n, [
      ...I.get(v.w), ...I.set(v.p),
      ...loop(v.p, v.last, [
        ...I.get(v.p), ...I.load(144),
        ...[v.inp, v.r1, v.r2].flatMap((r, y) => range(3).flatMap((x) => [...I.get(r), ...I.load(x * V * 16), ...I.get(v.p), ...I.load((y * 3 + x) * 16), ...I.vmul, ...I.vadd])),
        ...I.set(v.a), ...I.get(v.out), ...I.get(v.a), ...I.get(v.floor), ...I.vmax, ...I.store(0),
        ...step(v.out, 16), ...step(v.inp, 16), ...step(v.r1, 16), ...step(v.r2, 16), ...step(v.p, 160),
      ]),
      ...step(v.i, 1),
    ]),
  ]);

/** pool<V>: the largest of each 2x2 block, one row of n outputs. */
const pool = (V) => fn('pool' + V, { out: I32, inp: I32, rowBytes: I32, n: I32 }, { i: I32, r1: I32 }, (v) => [
  ...I.num(0), ...I.set(v.i), ...I.get(v.inp), ...I.get(v.rowBytes), ...I.add, ...I.set(v.r1),
  ...loop(v.i, v.n, [
    ...range(V).flatMap((k) => [
      ...I.get(v.out), ...I.get(v.inp), ...I.load(k * 16), ...I.get(v.inp), ...I.load((V + k) * 16), ...I.vmax,
      ...I.get(v.r1), ...I.load(k * 16), ...I.get(v.r1), ...I.load((V + k) * 16), ...I.vmax, ...I.vmax, ...I.store(k * 16)]),
    ...step(v.out, V * 16), ...step(v.inp, V * 32), ...step(v.r1, V * 32), ...step(v.i, 1),
  ]),
]);

/** plus: out = a + b, n vectors. */
const plus = () => fn('plus', { out: I32, a: I32, b: I32, n: I32 }, { i: I32 }, (v) => [
  ...I.num(0), ...I.set(v.i),
  ...loop(v.i, v.n, [...I.get(v.out), ...I.get(v.a), ...I.load(0), ...I.get(v.b), ...I.load(0), ...I.vadd, ...I.store(0), ...step(v.out, 16), ...step(v.a, 16), ...step(v.b, 16), ...step(v.i, 1)]),
]);

/** The whole module as bytes: dense for these numbers of output vectors, depth and pool for these channel vectors. */
function build({ denseOf = [8, 4, 2, 1], depthOf = [], poolOf = [] } = {}) {
  const fns = [...denseOf.map(dense), ...depthOf.map(depth), ...poolOf.map(pool), plus()];
  return new Uint8Array([
    0, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
    ...section(1, fns.map((f) => f.type)),
    ...section(2, [[...text('m'), ...text('mem'), 2, 0, 1]]),
    ...section(3, fns.map((_, i) => uleb(i))),
    ...section(7, fns.map((f, i) => [...text(f.name), 0, ...uleb(i)])),
    ...section(10, fns.map((f) => f.code)),
  ]);
}

/** The functions on this memory, or null when this PC cannot run them. */
function load(memory, need) {
  try { return new WebAssembly.Instance(new WebAssembly.Module(build(need)), { m: { mem: memory } }).exports; } catch { return null; }
}
module.exports = { build, load };
