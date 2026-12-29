'use strict';
// The face finder's engine: reads the YuNet model file (ONNX) and runs it on the processor, in plain Node.
//   The model is a small network of convolutions, so only the operations it uses are here; anything else in a
//   model file is refused by name. Pictures are kept row by row with the channels of a pixel side by side, and
//   every layer has one empty pixel around it, so a 3x3 window never needs a special case at the edge.
//   The inner loops exist twice: face-simd.cjs (four numbers at once) and the plain ones in loops() below.
//   What the network says is turned into boxes the way OpenCV's FaceDetectorYN does it: the picture is filled up
//   with black to a multiple of 32, score = root of (class x object), and of boxes that overlap the best one stays.
const SIMD = require('./face-simd.cjs');

// ---------- the model file ----------
/** The fields of one protobuf message: [number, value]; a value is a number or a piece of the file. */
function fields(b) {
  const out = []; let i = 0;
  const int = () => { let r = 0n, s = 0n; for (;;) { if (i >= b.length) throw new Error('The face model is cut short.'); const x = b[i++]; r |= BigInt(x & 127) << s; if (x < 128) return Number(BigInt.asIntN(64, r)); s += 7n; } };
  while (i < b.length) {
    const tag = int(), kind = tag & 7, no = tag >>> 3;
    if (kind === 0) { out.push([no, int()]); continue; }
    const n = kind === 2 ? int() : kind === 5 ? 4 : kind === 1 ? 8 : -1;
    if (n < 0 || i + n > b.length) throw new Error('The face model could not be read.');
    out.push([no, b.subarray(i, i + n)]); i += n;
  }
  return out;
}
const all = (m, no) => m.filter((f) => f[0] === no).map((f) => f[1]);
const one = (m, no, or) => { const v = all(m, no); return v.length ? v[0] : or; };
const str = (v) => (v ? Buffer.from(v).toString('utf8') : '');
/** Repeated whole numbers (sizes and steps, never below zero), written one by one or packed together. */
const ints = (vals) => vals.flatMap((v) => {
  if (typeof v === 'number') return [v];
  const out = []; let n = 0, k = 1;
  for (const x of v) { n += (x & 127) * k; k *= 128; if (x < 128) { out.push(n); n = 0; k = 1; } }
  return out;
});

function readOnnx(buf) {
  const graph = one(fields(buf), 7);
  if (!graph || typeof graph === 'number') throw new Error('This is not a face model.');
  const G = fields(graph), weights = new Map();
  for (const t of all(G, 5)) {
    const T = fields(t), raw = one(T, 9), type = one(T, 2);
    // 1 = 32 bit numbers; the few whole number lists only say how the answers are laid out
    if (type === 1 && raw) weights.set(str(one(T, 8)), { dims: ints(all(T, 1)), data: new Float32Array(new Uint8Array(raw).buffer) });
  }
  const nodes = all(G, 1).map((n) => {
    const N = fields(n), attr = {};
    for (const a of all(N, 5)) { const A = fields(a), list = ints(all(A, 8)); attr[str(one(A, 1))] = list.length ? list : one(A, 3) !== undefined ? one(A, 3) : str(one(A, 4)); }
    return { op: str(one(N, 4)), inputs: all(N, 1).map(str), outputs: all(N, 2).map(str), attr };
  });
  const names = (no) => all(G, no).map((v) => str(one(fields(v), 1)));
  return { nodes, weights, input: names(11).find((n) => !weights.has(n)), outputs: names(12) };
}

// ---------- the inner loops in plain JavaScript, with the arguments of face-simd.cjs ----------
function loops(memory) {
  const f = {}; let F = new Float32Array(memory.buffer);
  const see = () => { if (F.buffer !== memory.buffer) F = new Float32Array(memory.buffer); };
  const dense = (B) => (out, outStep, inp, inStep, rowBytes, rows, rowLen, w, n, low) => {
    see(); const L = B * 4, sum = new Float32Array(L), len = rowLen >> 2; w >>= 2;
    for (let i = 0; i < n; i++, out += outStep, inp += inStep) {
      for (let k = 0; k < L; k++) sum[k] = F[w + k];
      let p = w + L;
      for (let r = 0; r < rows; r++) { const from = (inp + r * rowBytes) >> 2; for (let j = 0; j < len; j++, p += L) { const x = F[from + j]; if (x !== 0) for (let k = 0; k < L; k++) sum[k] += x * F[p + k]; } }
      const o = out >> 2; for (let k = 0; k < L; k++) F[o + k] = sum[k] > low ? sum[k] : low;
    }
  };
  const depth = (V) => (out, inp, rowBytes, w, n, low) => {
    see(); const C = V * 4, r = rowBytes >> 2; out >>= 2; inp >>= 2; w >>= 2;
    for (let i = 0; i < n; i++) for (let c = 0; c < C; c++, out++, inp++) {
      const p = w + (c >> 2) * 40 + (c & 3), b = inp + r, d = b + r;
      const s = F[p + 36] + F[inp] * F[p] + F[inp + C] * F[p + 4] + F[inp + 2 * C] * F[p + 8] + F[b] * F[p + 12] + F[b + C] * F[p + 16] + F[b + 2 * C] * F[p + 20] + F[d] * F[p + 24] + F[d + C] * F[p + 28] + F[d + 2 * C] * F[p + 32];
      F[out] = s > low ? s : low;
    }
  };
  const pool = (V) => (out, inp, rowBytes, n) => {
    see(); const C = V * 4, r = rowBytes >> 2; out >>= 2; inp >>= 2;
    for (let i = 0; i < n; i++, inp += C) for (let c = 0; c < C; c++, out++, inp++) F[out] = Math.max(F[inp], F[inp + C], F[inp + r], F[inp + r + C]);
  };
  f.plus = (out, a, b, n) => { see(); out >>= 2; a >>= 2; b >>= 2; for (let i = 0; i < n * 4; i++) F[out + i] = F[a + i] + F[b + i]; };
  for (const B of [8, 4, 2, 1]) f['dense' + B] = dense(B);
  return { fns: f, add: ({ depthOf, poolOf }) => { for (const V of depthOf) f['depth' + V] = depth(V); for (const V of poolOf) f['pool' + V] = pool(V); return f; } };
}

// ---------- the network ----------
const pad4 = (n) => (n + 3) >> 2 << 2;
const refuse = (what) => { throw new Error(`The face model uses something LimeSauce does not know: ${what}.`); };

/** Turn the file into a list of steps. Only what the wanted answers need is kept. */
function compile(model, want) {
  const maker = new Map(), users = new Map();
  for (const n of model.nodes) { for (const o of n.outputs) maker.set(o, n); for (const i of n.inputs) users.set(i, (users.get(i) || 0) + 1); }
  // an answer is the last layer with its channels put last (already so here), flattened, and maybe squashed to 0..1
  const answers = {};
  for (const name of want) {
    let t = name, squash = false;
    for (;;) {
      const n = maker.get(t); if (!n) refuse(name);
      if (n.op === 'Sigmoid') squash = true;
      else if (n.op === 'Transpose') { if (String(n.attr.perm) !== '0,2,3,1') refuse('Transpose'); } else if (n.op !== 'Reshape') break;
      t = n.inputs[0];
    }
    answers[name] = { from: t, squash };
  }
  const steps = [], done = new Set([model.input]);
  const visit = (t) => {
    if (done.has(t)) return; done.add(t);
    let n = maker.get(t), relu = false; if (!n) refuse(t);
    if (n.op === 'Relu') { const c = maker.get(n.inputs[0]); if (!c || c.op !== 'Conv' || users.get(n.inputs[0]) !== 1) refuse('Relu'); n = c; relu = true; }
    const a = n.attr, W = n.op === 'Conv' ? model.weights.get(n.inputs[1]) : null;
    if (n.op === 'Conv') {
      const B = model.weights.get(n.inputs[2]); if (!W || !B) refuse('Conv');
      const [co, per, k, k2] = W.dims, stride = a.strides[0], group = a.group || 1, pad = a.pads[0];
      if (k !== k2 || a.strides[1] !== stride || a.dilations.some((d) => d !== 1) || a.pads.some((p) => p !== pad) || pad !== (k - 1) / 2 || k > 3) refuse('Conv');
      visit(n.inputs[0]);
      if (per === 1 && group === co && k === 3 && stride === 1) steps.push({ op: 'depth', out: t, inputs: [n.inputs[0]], co, W, B, relu });
      else if (group === 1) steps.push({ op: 'dense', out: t, inputs: [n.inputs[0]], co, ci: per, k, stride, W, B, relu });
      else refuse('Conv');
    } else if (n.op === 'MaxPool') {
      if (String(a.kernel_shape) !== '2,2' || String(a.strides) !== '2,2' || (a.pads || []).some((p) => p) || a.ceil_mode) refuse('MaxPool');
      visit(n.inputs[0]); steps.push({ op: 'pool', out: t, inputs: [n.inputs[0]] });
    } else if (n.op === 'Resize') {
      const s = model.weights.get(n.inputs[2]);
      if (a.mode !== 'nearest' || a.nearest_mode !== 'floor' || a.coordinate_transformation_mode !== 'asymmetric' || !s || String([...s.data]) !== '1,1,2,2') refuse('Resize');
      visit(n.inputs[0]); steps.push({ op: 'twice', out: t, inputs: [n.inputs[0]] });
    } else if (n.op === 'Add') { visit(n.inputs[0]); visit(n.inputs[1]); steps.push({ op: 'plus', out: t, inputs: [n.inputs[0], n.inputs[1]] }); } else refuse(n.op);
  };
  for (const a of Object.values(answers)) visit(a.from);
  return { steps, answers };
}

/**
 * The network, ready to run. want = names of answers (all by default). simd = false uses the plain loops.
 * run(bgr, w, h) takes a picture whose sides are multiples of 32, three bytes a pixel, and gives per answer a reader.
 */
function createNet(file, { want = null, simd = true } = {}) {
  const model = readOnnx(file), { steps, answers } = compile(model, want || model.outputs);
  const chans = new Map([[model.input, 3]]);
  for (const s of steps) chans.set(s.out, s.co || chans.get(s.inputs[0]));
  // the picture itself is only read by the first layer, number by number, so it needs no filling up to 4
  const wide = (t) => (t === model.input ? 3 : pad4(chans.get(t)));
  const sizes = (op) => [...new Set(steps.filter((s) => s.op === op).map((s) => wide(s.inputs[0]) >> 2))];
  const need = { depthOf: sizes('depth'), poolOf: sizes('pool') };

  // the weights go first in memory, in the order the loops read them
  let top = 64; const put = [];
  for (const s of steps) {
    if (!s.W) continue;
    const V = wide(s.out) >> 2, w = s.W.data, b = s.B.data; s.w = top;
    let list;
    if (s.op === 'depth') {
      list = new Float32Array(V * 40);
      for (let c = 0; c < s.co; c++) { const at = (c >> 2) * 40 + (c & 3); for (let k = 0; k < 9; k++) list[at + k * 4] = w[c * 9 + k]; list[at + 36] = b[c]; }
    } else {
      const ci = wide(s.inputs[0]), n = s.k * s.k * ci; list = new Float32Array(V * 4 * (n + 1)); s.blocks = [];
      let at = 0;
      for (let v = 0; v < V;) {
        const B = [8, 4, 2, 1].find((x) => x <= V - v); s.blocks.push({ B, shift: v * 16, w: s.w + at * 4 });
        for (let c = 0; c < B * 4; c++) {
          const o = v * 4 + c; if (o >= s.co) continue;
          list[at + c] = b[o];
          for (let k = 0; k < s.k * s.k; k++) for (let i = 0; i < s.ci; i++) list[at + (1 + k * ci + i) * B * 4 + c] = w[(o * s.ci + i) * s.k * s.k + k];
        }
        at += B * 4 * (n + 1); v += B;
      }
    }
    put.push([top, list]); top += list.byteLength; delete s.W; delete s.B;
  }
  const weightsEnd = (top + 63) & ~63, PAGE = 65536;
  const memory = new WebAssembly.Memory({ initial: Math.ceil(weightsEnd / PAGE) });
  for (const [at, list] of put) new Float32Array(memory.buffer, at, list.length).set(list);
  const fast = simd ? SIMD.load(memory, need) : null, K = fast || loops(memory).add(need);

  /** Where every layer lives for one picture size. Room is used again as soon as nobody reads the layer any more. */
  let plan = null;
  function planFor(w, h) {
    if (plan && plan.w === w && plan.h === h) return plan;
    if (w % 32 || h % 32 || !(w > 0) || !(h > 0)) throw new Error('The picture must be a multiple of 32.');
    const last = new Map(), T = new Map(), free = []; let end = weightsEnd, high = weightsEnd;
    steps.forEach((s, i) => { for (const t of s.inputs) last.set(t, i); }); for (const a of Object.values(answers)) last.set(a.from, Infinity);
    const place = (t, tw, th) => {
      const cp = wide(t), row = (tw + 2) * cp * 4, bytes = (row * (th + 2) + 63) & ~63;
      let i = free.findIndex((x) => x.bytes >= bytes), at;
      if (i >= 0) { at = free[i].at; free[i].at += bytes; free[i].bytes -= bytes; if (!free[i].bytes) free.splice(i, 1); } else { at = end; end += bytes; }
      high = Math.max(high, end); T.set(t, { w: tw, h: th, cp, row, px: cp * 4, base: at, bytes, p: at + row + cp * 4 });
    };
    const drop = (t) => {
      const x = T.get(t); free.push({ at: x.base, bytes: x.bytes }); free.sort((a, b) => a.at - b.at);
      for (let i = free.length - 1; i > 0; i--) if (free[i - 1].at + free[i - 1].bytes === free[i].at) { free[i - 1].bytes += free[i].bytes; free.splice(i, 1); }
      const f = free[free.length - 1]; if (f && f.at + f.bytes === end) { end = f.at; free.pop(); }
    };
    place(model.input, w, h);
    const jobs = steps.map((s, i) => {
      const a = T.get(s.inputs[0]), k = s.op === 'pool' ? 0.5 : s.op === 'twice' ? 2 : 1 / (s.stride || 1);
      place(s.out, a.w * k, a.h * k);
      const job = { s, out: T.get(s.out), ins: s.inputs.map((t) => T.get(t)) };
      for (const t of new Set(s.inputs)) if (last.get(t) === i) drop(t);
      return job;
    });
    const more = Math.ceil((high - memory.buffer.byteLength) / PAGE); if (more > 0) memory.grow(more);
    plan = { w, h, jobs, input: T.get(model.input), T, bytes: memory.buffer.byteLength };
    return plan;
  }
  /** The empty pixel around a layer. The room was used by another layer before, so it is cleaned every time. */
  function edge(F, t) {
    const row = t.row >> 2, base = t.base >> 2;
    F.fill(0, base, base + row + t.cp); F.fill(0, base + row * (t.h + 1) - t.cp, base + row * (t.h + 2));
    for (let y = 1; y < t.h; y++) F.fill(0, base + row * (y + 1) - t.cp, base + row * (y + 1) + t.cp);
  }

  function run(bgr, w, h) {
    const P = planFor(w, h), F = new Float32Array(memory.buffer), U = new Uint8Array(memory.buffer), t = P.input;
    for (let y = 0, i = 0; y < h; y++) { let o = (t.p + y * t.row) >> 2; for (const e = i + w * 3; i < e;) F[o++] = bgr[i++]; }
    edge(F, t);
    for (const { s, out, ins: [a, b] } of P.jobs) {
      const low = s.relu ? 0 : -Infinity;
      if (s.op === 'dense') {
        const back = s.k === 3 ? a.row + a.px : 0;
        for (let y = 0; y < out.h; y++) for (const q of s.blocks) K['dense' + q.B](out.p + y * out.row + q.shift, out.px, a.p + y * s.stride * a.row - back, a.px * s.stride, a.row, s.k, s.k * a.px, q.w, out.w, low);
      } else if (s.op === 'depth') { const f = K['depth' + (a.cp >> 2)]; for (let y = 0; y < out.h; y++) f(out.p + y * out.row, a.p + (y - 1) * a.row - a.px, a.row, s.w, out.w, low); }
      else if (s.op === 'pool') { const f = K['pool' + (a.cp >> 2)]; for (let y = 0; y < out.h; y++) f(out.p + y * out.row, a.p + 2 * y * a.row, a.row, out.w); }
      else if (s.op === 'plus') for (let y = 0; y < out.h; y++) K.plus(out.p + y * out.row, a.p + y * a.row, b.p + y * b.row, out.w * out.cp >> 2);
      else for (let y = 0; y < a.h; y++) { // every pixel four times: twice along the row, then the row again
        const C = a.cp; let i = (a.p + y * a.row) >> 2, o = (out.p + 2 * y * out.row) >> 2;
        for (let x = 0; x < a.w; x++, i += C, o += 2 * C) for (let c = 0; c < C; c++) F[o + c] = F[o + C + c] = F[i + c];
        const from = out.p + 2 * y * out.row; U.copyWithin(from + out.row, from, from + out.w * out.px);
      }
      edge(F, out);
    }
    const res = {};
    for (const [name, x] of Object.entries(answers)) { const l = P.T.get(x.from); res[name] = { F, w: l.w, h: l.h, c: chans.get(x.from), at: (r, c) => (l.p + r * l.row + c * l.px) >> 2, squash: x.squash }; }
    return res;
  }
  /** One answer as a flat list in the model's own order: pixel by pixel, the channels of a pixel together. */
  const flat = (r) => { const o = new Float32Array(r.w * r.h * r.c); let i = 0; for (let y = 0; y < r.h; y++) for (let x = 0; x < r.w; x++) { const p = r.at(y, x); for (let c = 0; c < r.c; c++) { const v = r.F[p + c]; o[i++] = r.squash ? 1 / (1 + Math.exp(-v)) : v; } } return o; };
  return { run, flat, simd: !!fast, memoryBytes: () => memory.buffer.byteLength };
}

// ---------- boxes ----------
const f32 = Math.fround, sig = (x) => f32(1 / (1 + Math.exp(-x)));
/** How much two boxes cover each other, on whole pixels like OpenCV's own check. */
function overlap(a, b) {
  const w = Math.min(a.ix + a.iw, b.ix + b.iw) - Math.max(a.ix, b.ix), h = Math.min(a.iy + a.ih, b.iy + b.ih) - Math.max(a.iy, b.iy);
  const both = w > 0 && h > 0 ? w * h : 0, sum = a.iw * a.ih + b.iw * b.ih;
  return sum <= 0 ? 1 : both / (sum - both);
}
/** Of boxes that cover each other the best one stays. Only the `top` best are looked at at all. */
function clean(boxes, { score = 0.6, cover = 0.3, top = 50 } = {}) {
  if (boxes.length < 2) return boxes;
  const keep = [];
  for (const b of boxes.filter((x) => x.s > score).map((b, i) => ({ ...b, i })).sort((a, b) => b.s - a.s || a.i - b.i).slice(0, top)) if (keep.every((k) => overlap(k, b) <= cover)) keep.push(b);
  return keep.map(({ i, ...b }) => b);
}
const LEVELS = [8, 16, 32], WANT = LEVELS.flatMap((s) => ['cls_' + s, 'obj_' + s, 'bbox_' + s]);

/** The detector: find(bgr, w, h) gives [{ x, y, w, h, s }] in pixels of that picture, best first. */
function createDetector(file, { simd = true, score = 0.6, cover = 0.3, top = 50 } = {}) {
  const net = createNet(file, { want: WANT, simd });
  let room = null, shape = '';
  function find(bgr, w, h) {
    const W = Math.ceil(w / 32) * 32, H = Math.ceil(h / 32) * 32;
    if (bgr.length < w * h * 3) throw new Error('The picture is not whole.');
    let pic = bgr;
    if (W !== w || H !== h) { // black on the right and below
      if (shape !== w + 'x' + h) { room = new Uint8Array(W * H * 3); shape = w + 'x' + h; }
      for (let y = 0; y < h; y++) room.set(bgr.subarray(y * w * 3, (y + 1) * w * 3), y * W * 3);
      pic = room;
    }
    const r = net.run(pic, W, H), boxes = [];
    for (const step of LEVELS) {
      const cls = r['cls_' + step], obj = r['obj_' + step], box = r['bbox_' + step], F = cls.F;
      for (let y = 0; y < cls.h; y++) for (let x = 0; x < cls.w; x++) {
        const s = f32(Math.sqrt(f32(sig(F[cls.at(y, x)]) * sig(F[obj.at(y, x)])))); if (s < score) continue;
        const p = box.at(y, x), cx = f32((x + F[p]) * step), cy = f32((y + F[p + 1]) * step), bw = f32(f32(Math.exp(F[p + 2])) * step), bh = f32(f32(Math.exp(F[p + 3])) * step);
        const b = { x: f32(cx - bw / 2), y: f32(cy - bh / 2), w: bw, h: bh, s };
        boxes.push({ ...b, ix: Math.trunc(b.x), iy: Math.trunc(b.y), iw: Math.trunc(bw), ih: Math.trunc(bh) });
      }
    }
    return clean(boxes, { score, cover, top }).map(({ x, y, w: bw, h: bh, s }) => ({ x, y, w: bw, h: bh, s }));
  }
  return { find, simd: net.simd, memoryBytes: net.memoryBytes };
}

module.exports = { readOnnx, createNet, createDetector, clean, overlap };
