'use strict';
// The six little films of the "What clippers do" strip. Each one is drawn as a whole scene: our own drawn talk show
// inside a phone, with the words and the headline painted from the same lists the export uses (clip-looks.cjs).
const path = require('node:path');

const W = 640, H = 480, FPS = 24;
// Shared drawing helpers for every scene. S = scene data; live(t) = the wide talk show at time t.
const KIT = `
  const A0 = A, LIME = '#b6f23a', INK = '#f3f5ec', DIM = '#9aa08c';
  const ease = A.ease, mix = A.mix, clamp = A.clamp;
  const bg = () => { c.fillStyle = A.lin(c, 0, 0, W, H, '#171b12', '#0e110b'); c.fillRect(0, 0, W, H); A.glow(c, W * .82, H * .1, 330, '#7fae1f', .22); A.glow(c, W * .1, H * .95, 300, '#3f6a8a', .16) };
  if (!window.wideC) { window.wideC = new OffscreenCanvas(1920, 1080); window.wideX = wideC.getContext('2d') }
  const live = (tt) => { if (window.wideT !== tt + P.id) { wideX.setTransform(1,0,0,1,0,0); A.talkShow(wideX, 1920, 1080, tt, P.talk); window.wideT = tt + P.id } return wideC };
  const label = (s, x, y, size, col, align) => { c.font = '600 ' + size + 'px "Poppins SemiBold"'; c.fillStyle = col || INK; c.textAlign = align || 'center'; c.textBaseline = 'middle'; c.fillText(s, x, y) };
  /** A phone with a clip on it. scene = { view, draw } from the export code. */
  const phone = (x, y, w, sc, tt, o = {}) => {
    const h = w * 16 / 9, r = w * .11, b = w * .035;
    c.save(); c.translate(x, y); if (o.tilt) c.rotate(o.tilt); if (o.scale) c.scale(o.scale, o.scale); c.globalAlpha = o.alpha == null ? 1 : o.alpha;
    c.save(); c.shadowColor = 'rgba(0,0,0,.55)'; c.shadowBlur = 26; c.shadowOffsetY = 12; c.fillStyle = '#05060a'; A.rr(c, -w/2 - b, -h/2 - b, w + b*2, h + b*2, r + b); c.fill(); c.restore();
    c.strokeStyle = o.ring || '#3b4034'; c.lineWidth = o.ring ? 3 : 1.5; A.rr(c, -w/2 - b, -h/2 - b, w + b*2, h + b*2, r + b); c.stroke();
    c.save(); A.rr(c, -w/2, -h/2, w, h, r); c.clip(); c.translate(-w/2, -h/2); c.scale(w / 1080, w / 1080);
    CD.paintView(c, live(tt), sc.view, tt, 1080, 1920); if (sc.draw) CD.paintItems(c, sc.draw, o.dt == null ? tt : o.dt); if (o.over) o.over(1080, 1920);
    c.restore(); c.restore();
  };
  /** The like, talk and share buttons a phone app puts on top of every video, drawn from scratch. */
  const buttons = (a) => { c.save(); c.globalAlpha = a; c.fillStyle = '#fff'; c.strokeStyle = '#fff'; c.lineWidth = 12; c.lineCap = c.lineJoin = 'round';
    const X = 985; c.beginPath(); c.arc(X, 900, 52, 0, 7); c.fillStyle = '#6b4df0'; c.fill(); c.stroke(); c.fillStyle = '#fff';
    c.beginPath(); c.moveTo(X, 1120); c.bezierCurveTo(X - 90, 1060, X - 60, 985, X, 1025); c.bezierCurveTo(X + 60, 985, X + 90, 1060, X, 1120); c.fill();
    A.rr(c, X - 52, 1180, 104, 80, 36); c.fill(); c.beginPath(); c.moveTo(X - 24, 1240); c.lineTo(X - 34, 1290); c.lineTo(X + 14, 1250); c.fill();
    c.beginPath(); c.moveTo(X - 44, 1420); c.quadraticCurveTo(X - 40, 1356, X + 10, 1356); c.lineTo(X + 10, 1330); c.lineTo(X + 58, 1374); c.lineTo(X + 10, 1418); c.lineTo(X + 10, 1392); c.quadraticCurveTo(X - 24, 1390, X - 44, 1420); c.fill();
    A.rr(c, 60, 1500, 330, 34, 17); c.fill(); c.globalAlpha = a * .75; A.rr(c, 60, 1562, 640, 26, 13); c.fill(); A.rr(c, 60, 1606, 480, 26, 13); c.fill();
    c.globalAlpha = a * .9; for (let i = 0; i < 5; i++) { A.rr(c, 90 + i * 200, 1790, 70, 56, 16); c.fill() } c.restore() };
`;

function demos({ film, small, speak, core, LK, work, outDir }) {
  const maya = speak('Everybody told me to wait. I did not wait. That one choice changed everything.', 0.2), theo = speak('So what did you do?', maya[maya.length - 1].e + 0.3);
  const talk = { maya, theo };
  const faces = core.readFaces(Array.from({ length: 8 }, (_, i) => ({ t: i, faces: [{ cx: 0.257, cy: 0.429, fw: 0.128, fh: 0.287 }, { cx: 0.739, cy: 0.426, fw: 0.136, fh: 0.282 }] })));
  /** A clip of the talk the way the export would draw it. */
  const clip = (edit, words = maya, seconds = 9, keep = null) => {
    const reframe = edit.reframe || 'face', e = core.normalizeEdit({ reframe, ...core.layoutBoxes(reframe, faces, { srcW: 1920, srcH: 1080 }), captions: 'pop', ...edit });
    const view = core.framing({ srcW: 1920, srcH: 1080, edit: e, outW: 1080, outH: 1920 });
    return { view, draw: core.overlay({ words: core.wordsAfterCuts(words, keep), edit: e, outW: 1080, outH: 1920, duration: seconds, seam: view.seam }) };
  };
  const scenes = [];
  const add = (name, seconds, js, data = {}) => scenes.push({ name, js: KIT + js, w: W * 2, h: H * 2, fps: FPS, seconds, out: path.join(work, 'demo-' + name + '.mp4'), data: { id: name, talk, ...data } });
  const S2 = 'c.scale(2,2); W/=2; H/=2; bg();';

  // 1. a long video goes in, tall clips come out
  add('long-to-clips', 6, `${S2}
    const go = ease((t - .9) / 1.1), out = [0, 1, 2].map(i => ease((t - 1.9 - i * .32) / .7)), bye = 1 - ease((t - 5.55) / .4);
    const vw = mix(500, 330, go), vh = vw * 9 / 16, vx = W / 2, vy = mix(212, 104, go);
    c.save(); c.shadowColor = 'rgba(0,0,0,.5)'; c.shadowBlur = 24; c.fillStyle = '#000'; A.rr(c, vx - vw/2, vy - vh/2, vw, vh, 12); c.fill(); c.restore();
    c.save(); A.rr(c, vx - vw/2, vy - vh/2, vw, vh, 12); c.clip(); c.drawImage(live(t), vx - vw/2, vy - vh/2, vw, vh); c.restore();
    const by = vy + vh/2 + mix(24, 16, go), bw = vw; c.fillStyle = '#343a2b'; A.rr(c, vx - bw/2, by, bw, 9, 4.5); c.fill();
    const parts = [[.1, .22], [.42, .56], [.74, .88]];
    parts.forEach(([a, b], i) => { const k = ease((t - .7 - i * .2) / .35); c.fillStyle = LIME; c.globalAlpha = k; A.rr(c, vx - bw/2 + a * bw, by - 3 * k, (b - a) * bw, 9 + 6 * k, 6); c.fill(); c.globalAlpha = 1 });
    if (go < 1) { c.globalAlpha = 1 - go; label('1 hour', vx + bw/2 - 2, by + 27, 15, DIM, 'right'); c.globalAlpha = 1 }
    [0, 1, 2].forEach(i => { const k = out[i]; if (k <= 0) return; const [a, b] = parts[i], x0 = vx - bw/2 + (a + b) / 2 * bw, x1 = W / 2 + (i - 1) * 186; phone(mix(x0, x1, k), mix(by, 336, k), 128, P.clips[i], (t + i * 1.7) % 7.5, { scale: mix(.1, 1, k), alpha: bye * Math.min(1, k * 2) }) });`,
  { clips: [clip({ reframe: 'face', captions: 'yellow', title: 'I did not wait', showTitle: true }), clip({ reframe: 'stack', captions: 'pop' }), clip({ reframe: 'manual', cx: 0.74, captions: 'wordbox' }, [...maya, ...theo])] });

  // 2. the same moment before and after
  add('before-after', 5, `${S2}
    const k = ease((t - .9) / .6) * (1 - ease((t - 4.6) / .35)), tt = t + .1;
    phone(182, 226, 206, P.before, tt); phone(458, 226, 206, P.after, tt, { ring: LIME, scale: mix(.94, 1, k) });
    c.strokeStyle = LIME; c.lineWidth = 6; c.lineCap = c.lineJoin = 'round'; const x = 320 + Math.sin(t * 5) * 4; c.beginPath(); c.moveTo(x - 13, 226); c.lineTo(x + 13, 226); c.moveTo(x + 3, 215); c.lineTo(x + 14, 226); c.lineTo(x + 3, 237); c.stroke();
    label('Before', 182, 449, 17, DIM); label('After', 458, 449, 17, LIME);`,
  { before: { view: { bg: false, parts: [{ id: 'a', sx: 656, sy: 0, sw: 608, sh: 1080, dx: 0, dy: 0, dw: 1080, dh: 1920 }], seam: null } }, after: clip({ reframe: 'face', captions: 'pop', title: 'The choice that changed everything', showTitle: true }) });

  // 3. a headline that makes people stay
  add('headline', 5, `${S2}
    const k = ease((t - 1) / .45) * (1 - ease((t - 4.65) / .3)), z = mix(1, 1.12, k);
    c.save(); c.translate(W / 2, 0); c.scale(z, z);
    phone(0, 262, 250, P.plain, t + .1, { over: () => { const pop = k < 1 ? k * (1.18 - .18 * k) : 1; if (pop <= 0) return; c.save(); c.translate(540, P.hy); c.scale(pop, pop); c.translate(-540, -P.hy); CD.paintItems(c, P.head.draw, 1); c.restore() } }); c.restore();
    for (let i = 0; i < 3; i++) { const q = (t - 1.15 - i * .12) / .7; if (q > 0 && q < 1) { c.globalAlpha = (1 - q) * .8; c.strokeStyle = LIME; c.lineWidth = 4; c.lineCap = 'round'; for (const d of [-1, 1]) { const a0 = (i - 1) * .5, r0 = 158 + q * 34; c.beginPath(); c.moveTo(W/2 + d * Math.cos(a0) * r0, 116 + Math.sin(a0) * r0); c.lineTo(W/2 + d * Math.cos(a0) * (r0 + 22), 116 + Math.sin(a0) * (r0 + 22)); c.stroke() } c.globalAlpha = 1 } }`,
  (() => { const head = clip({ captions: 'none', title: 'Everybody told me to wait', showTitle: true }), b = head.draw.items[0]; head.draw.items.forEach((i) => { delete i.fade; }); return { plain: clip({ captions: 'pop' }), head, hy: b.y }; })());

  // 4. words that light up as they are said
  add('captions', 5, `${S2}
    const looks = P.looks, each = 5 / looks.length, i = Math.floor(t / each) % looks.length, sc = looks[i], tt = t + .15;
    c.save(); c.translate(W / 2, -64); phone(0, 214, 372, sc, tt); c.restore();
    c.fillStyle = A.lin(c, 0, 380, 0, 480, 'rgba(14,17,11,0)', '#0e110b'); c.fillRect(0, 380, W, 100);
    looks.forEach((_, n) => { c.fillStyle = n === i ? LIME : '#4a5040'; const w = n === i ? 26 : 9; const x = W/2 + (n - (looks.length - 1) / 2) * 24; A.rr(c, x - w/2, 450, w, 9, 4.5); c.fill() });`,
  { looks: ['pop', 'wordbox', 'yellow', 'lime'].map((captions) => clip({ captions })) });

  // 5. the pauses are cut out
  const slow = speak('Everybody told me to wait.', 0.35).concat(speak('I did not wait.', 3.05)).concat(speak('That changed everything.', 5.75)), keep = core.cutPauses(slow, 8, 24);
  add('pauses', 6, `${S2}
    const k = ease((t - 1.7) / 1.1) * (1 - ease((t - 5.6) / .35)), L = 8, X = 246, WW = 354, y = 226;
    const src = t < 1.7 ? t : Math.min(7.9, 1.7 + (t - 1.7) * 1.35), at = P.keep;
    phone(126, 226, 168, P.sc, src % 8, { dt: CD.toPlay(src % 8, at) });
    c.fillStyle = '#1d2217'; A.rr(c, X - 14, y - 74, WW + 28, 148, 16); c.fill();
    const total = at.reduce((n, q) => n + q.b - q.a, 0), sc = WW / L, gone = (s) => { let n = 0; for (const q of at) { if (s < q.a) return n + (s - n - 0) * 0; if (s <= q.b) return n + s - q.a; n += q.b - q.a } return n };
    for (let i = 0; i < 118; i++) { const s = (i + .5) / 118 * L, w = P.words.find(q => s >= q.s && s < q.e), live = at.some(q => s >= q.a && s <= q.b), amp = w ? 14 + 40 * A.rnd(i * 3.1) * (.55 + .45 * Math.sin((s - w.s) / (w.e - w.s) * Math.PI)) : 3;
      if (!live && k > .98) continue; const p = mix(s, CD.toPlay(s, at), k), x = X + p * sc; c.globalAlpha = live ? 1 : 1 - k; c.fillStyle = live ? LIME : '#ff6b5e'; A.rr(c, x - 1.1, y - amp, 2.2, amp * 2, 1.1); c.fill() }
    c.globalAlpha = (1 - k) * ease(t / .4); c.fillStyle = 'rgba(255,107,94,.16)'; let end = 0; for (const q of at.concat([{ a: L, b: L }])) { if (q.a - end > .3) { A.rr(c, X + end * sc, y - 60, (q.a - end) * sc, 120, 8); c.fill() } end = q.b } c.globalAlpha = 1;
    const px = X + mix(src, CD.toPlay(src, at), k) * sc; c.fillStyle = '#fff'; A.rr(c, px - 1.5, y - 64, 3, 128, 1.5); c.fill();
    const now = mix(L, total, k); label('0:0' + now.toFixed(1), X + now * sc, y + 100, 19, k > .5 ? LIME : INK, 'right');`,
  { words: slow, keep, sc: clip({ captions: 'pop' }, slow, 8, keep), talk: { maya: slow, theo: [] } });

  // 6. words that stay clear of the phone's own buttons
  add('safe-place', 5, `${S2}
    const k = ease((t - 1.9) / .55) * (1 - ease((t - 4.65) / .3)), bad = t < 1.9;
    c.save(); c.translate(W / 2, 0); const y = 240;
    phone(0, y, 238, P.plain, t + .1, { over: (w, h) => { c.save(); c.translate(0, (1 - k) * 470); CD.paintItems(c, P.cap.draw, t + .1); c.restore();
      const zone = (1 - k) * .34 + .06 * k; c.fillStyle = 'rgba(255,90,80,' + zone + ')'; c.fillRect(0, h * .74, w, h * .26); c.fillRect(w * .84, h * .44, w * .16, h * .3); buttons(1) } });
    c.restore(); const x = 500, cy = 240, q = ease(t < 1.9 ? t / .3 : (t - 2.3) / .3); c.save(); c.translate(x, cy); c.scale(q, q); c.fillStyle = bad ? '#ff6b5e' : LIME; c.beginPath(); c.arc(0, 0, 30, 0, 7); c.fill(); c.strokeStyle = '#10140a'; c.lineWidth = 7; c.lineCap = c.lineJoin = 'round'; c.beginPath(); if (bad) { c.moveTo(-10, -10); c.lineTo(10, 10); c.moveTo(10, -10); c.lineTo(-10, 10) } else { c.moveTo(-13, 1); c.lineTo(-4, 10); c.lineTo(13, -9) } c.stroke(); c.restore();`,
  { plain: clip({ captions: 'none' }), cap: clip({ captions: 'pop' }) });

  const want = process.argv[4] ? scenes.filter((s) => s.name === process.argv[4]) : scenes;
  film(want.map(({ name, ...s }) => s));
  for (const s of want) small(s.out, path.join(outDir, 'do-' + s.name + '.mp4'), W, H, 25);
}
module.exports = { demos };
