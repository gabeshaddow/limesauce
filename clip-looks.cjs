'use strict';
// How words look on a clip: the caption looks and the headline, worked out once and used twice.
//   scene()  turns words with times into a list of things to draw: a word here, this big, from this second
//            to that one, growing a little as it lands. Every word is measured from the real font file, so
//            text always fits the picture and stays clear of the phone app's own buttons.
//   toAss()  writes that list as a caption file, which ffmpeg burns into the exported video.
//   The Clips page draws the very same list on a canvas (renderer2/src/lib/clipDraw.ts).
// So what plays on the page is what gets saved: there is no second copy of the rules. Pure, unit tested
// (tests/clip-looks.test.cjs). Fonts are the free ones in config/lyrics-fonts.
const fs = require('node:fs');
const path = require('node:path');
const { readFont } = require('./lyric-core.cjs');

const FONTS_DIR = path.join(__dirname, 'config', 'lyrics-fonts');
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const r1 = (x) => Math.round(x * 10) / 10;
const cs = (x) => Math.round(x * 100) / 100;
const r3 = (x) => Math.round(x * 1000) / 1000;

// size = height of the letters' em square as a share of the frame's short side. words = most words up at once.
const LOOKS = {
  pop: { label: 'Word pop', hint: 'Thick white words. The one being said jumps out in yellow.', font: 'Poppins ExtraBold', file: 'Poppins-ExtraBold.ttf', upper: true, size: 0.098, words: 4, rows: 2, gap: 1.08, space: 0.36, fill: '#FFFFFF', hi: '#FFE234', line: 0.17, mode: 'pop' },
  yellow: { label: 'Big yellow', hint: 'Two or three tall words at a time, loud and simple.', font: 'Anton', file: 'Anton-Regular.ttf', upper: true, size: 0.142, words: 3, rows: 2, gap: 1.1, fill: '#FFE01B', hi: '#FFE01B', line: 0.1, drop: 0.07, mode: 'block', tint: true },
  wordbox: { label: 'Word box', hint: 'A colour box jumps from word to word.', font: 'Montserrat ExtraBold', file: 'Montserrat-ExtraBold.ttf', upper: false, size: 0.09, words: 4, rows: 2, gap: 1.28, fill: '#FFFFFF', hi: '#7A4DFF', line: 0.13, mode: 'wordbox', space: 0.4 },
  huge: { label: 'One huge word', hint: 'One word at a time, as wide as the screen.', font: 'Anton', file: 'Anton-Regular.ttf', upper: true, size: 0.3, words: 1, rows: 1, gap: 1, fill: '#FFFFFF', hi: '#FFFFFF', line: 0.055, drop: 0.045, mode: 'block', fillWidth: 0.74, tint: true },
  sweep: { label: 'Sweep', hint: 'Colour runs through the words as they are said.', font: 'Plus Jakarta Sans ExtraBold', file: 'PlusJakartaSans-ExtraBold.ttf', upper: false, size: 0.092, words: 5, rows: 2, gap: 1.2, fill: '#FFFFFF', hi: '#3BE8FF', line: 0.13, mode: 'sweep' },
  softbox: { label: 'Soft box', hint: 'A dark rounded box behind the words. Easy to read on anything.', font: 'Poppins SemiBold', file: 'Poppins-SemiBold.ttf', upper: false, size: 0.068, words: 6, rows: 2, gap: 1.3, fill: '#FFFFFF', hi: '#FFD84A', line: 0, mode: 'softbox', box: '#101114', boxAlpha: 0.8 },
  quiet: { label: 'Quiet line', hint: 'Small and calm, for stories and lessons.', font: 'Poppins SemiBold', file: 'Poppins-SemiBold.ttf', upper: false, size: 0.056, words: 7, rows: 2, gap: 1.3, fill: '#FFFFFF', hi: '#FFFFFF', line: 0, soft: true, mode: 'fade', tint: true },
  bounce: { label: 'Bounce', hint: 'Round letters that hop in one by one.', font: 'Righteous', file: 'Righteous-Regular.ttf', upper: false, size: 0.108, words: 3, rows: 2, gap: 1.12, fill: '#FFFFFF', hi: '#FF6FB1', line: 0.12, drop: 0.055, mode: 'bounce' },
  typed: { label: 'Typed', hint: 'Letters appear as if someone types them.', font: 'JetBrains Mono NL', file: 'JetBrainsMonoNL-Regular.ttf', upper: false, size: 0.06, words: 6, rows: 2, gap: 1.36, fill: '#F4F4EF', hi: '#B6F23A', line: 0, mode: 'typed', box: '#0C0D0F', boxAlpha: 0.88 },
  lime: { label: 'Lime', hint: 'Black letters on a bright lime strip.', font: 'Archivo Black', file: 'ArchivoBlack-Regular.ttf', upper: true, size: 0.082, words: 3, rows: 2, gap: 1.34, fill: '#10140A', hi: '#B6F23A', line: 0, mode: 'slab', tint: true },
};
const LOOK_IDS = ['none', ...Object.keys(LOOKS)];
/** Clips saved before the new looks keep a caption close to the one they had. */
const OLD_LOOKS = { clean: 'pop', bold: 'yellow', box: 'softbox' };
const lookId = (id) => (LOOK_IDS.includes(id) ? id : OLD_LOOKS[id] || 'pop');

const HEADLINES = {
  white: { label: 'White box', fill: '#101114', box: '#FFFFFF' },
  black: { label: 'Black box', fill: '#FFFFFF', box: '#101114' },
  lime: { label: 'Lime box', fill: '#10140A', box: '#B6F23A' },
  plain: { label: 'No box', fill: '#FFFFFF', box: null },
};
const HEAD_FONT = { font: 'Poppins ExtraBold', file: 'Poppins-ExtraBold.ttf', size: 0.058, gap: 1.2 };

/**
 * The part of a tall picture that phone apps leave alone: their search bar sits on top, the name and the text
 * below, and the like and share buttons down the right side. Shares of the frame. Other shapes only need a margin.
 */
const SAFE = {
  '9:16': { top: 0.125, bottom: 0.66, left: 0.07, right: 0.87, width: 0.74 },
  '1:1': { top: 0.05, bottom: 0.94, left: 0.05, right: 0.95, width: 0.8 },
  '16:9': { top: 0.06, bottom: 0.93, left: 0.06, right: 0.94, width: 0.7 },
};
/** How low captions may go to get out of the way of a face: past the safe part, still above an app's own name and text line. */
const UNDER_FACE = { '9:16': 0.76 };
/**
 * What a block costs on every height it may have: how much it hides of what is already there (faces, text that is part of
 * the video), a little for being away from the usual place. Everything in shares of the picture.
 * avoid = [{ x0, y0, x1, y1, w }], w = how much it matters. wide and tall are the size of the block, lo and hi where its middle may be.
 */
function heights(avoid, { usual, wide, tall, lo, hi, soft = 1 }) {
  const near = avoid.map((a) => ({ ...a, over: Math.max(0, Math.min(0.5 + wide / 2, a.x1) - Math.max(0.5 - wide / 2, a.x0)), size: Math.max(0.0001, (a.x1 - a.x0) * (a.y1 - a.y0)) })).filter((a) => a.over > 0);
  const at = (y) => {
    let hides = 0;
    for (const a of near) { const o = Math.min(y + tall / 2, a.y1) - Math.max(y - tall / 2, a.y0); if (o > 0) hides += (a.w * a.over * o) / Math.min(a.size, wide * tall); }
    return { y, hides, cost: hides + Math.abs(y - usual) * 0.12 + (y < usual - 0.12 ? 0.05 : 0) + (y + tall / 2 > soft + 1e-6 ? 0.01 : 0) };
  };
  if (hi <= lo) return [at(hi)];
  const out = [at(clamp(usual, lo, hi))]; for (let y = lo; y <= hi + 1e-9; y += 0.01) out.push(at(y));
  return out;
}
const cheapest = (list) => list.reduce((a, b) => (b.cost < a.cost - 1e-9 ? b : a));
/** With a face right at the top there is no free room up there, so the headline goes on the line between the two parts. */
const headAtSeam = (aspect, layout) => layout === 'cam' || (layout === 'stack' && aspect !== '9:16');
/** Where the middle of the captions sits when nobody has moved them, by shape and layout. */
function autoCapY(aspect, layout, seam, headed) {
  if (seam != null && !(headed && headAtSeam(aspect, layout))) return seam;
  if (aspect === '9:16') return 0.6;
  return aspect === '1:1' ? 0.8 : 0.83;
}
const SIZES = { s: 0.8, m: 1, l: 1.18 };

// ---------- fonts ----------
const fontCache = new Map();
/** The measurements of a font file. em = em square / caption-file font size; ascent = share of that size above the line. */
function fontOf(file, dir = FONTS_DIR) {
  const key = path.join(dir || FONTS_DIR, file);
  if (!fontCache.has(key)) { let f = null; try { f = readFont(fs.readFileSync(key)); } catch { f = null; } fontCache.set(key, f || { em: 0.8, ascent: 0.78, avg: 0.6, widths: new Map() }); }
  return fontCache.get(key);
}
const wide = (code) => code >= 0x1100; // Asian letters and symbols that the font does not hold are about square
function measure(text, font) { let w = 0; for (const ch of String(text)) { const c = ch.codePointAt(0); w += font.widths.get(c) ?? (wide(c) ? 1 : font.avg || 0.6); } return w; }

// ---------- words into groups ----------
const clean = (s) => String(s == null ? '' : s).replace(/[\\{}]/g, '').replace(/\s*[\u2014\u2013]\s*/g, ', ').replace(/\s+/g, ' ').trim();
/** The words as this look shows them: loud looks drop the full stops and commas that nobody reads on a big word. */
function shown(word, look) {
  let t = clean(word);
  if (look.upper || ['pop', 'bounce', 'wordbox', 'sweep'].includes(look.mode)) t = t.replace(/[.,;:]+$/, '') || t;
  return look.upper ? t.toUpperCase() : t;
}
const STOP = /[.?!]["')\]]?$/;
/** Groups of words that are on screen together. A pause, the end of a sentence or a full group starts a new one. */
function groups(words, look, font, maxW, size) {
  const out = []; let cur = [];
  const push = () => { if (cur.length) out.push(cur); cur = []; };
  const space = spaceOf(look, font) * size;
  for (const w of words) {
    const t = shown(w.w, look);
    if (!t) continue;
    const it = { ...w, t, width: measure(t, font) * size };
    if (cur.length) {
      const last = cur[cur.length - 1];
      const chars = cur.reduce((a, x) => a + x.width + space, 0) + it.width;
      if (w.s - last.e > 0.6 || STOP.test(last.w) || (cur.length > 1 && /[,;:]$/.test(last.w)) || cur.length >= look.words || chars > maxW * look.rows * 0.92) push();
    }
    cur.push(it);
  }
  push();
  // one short word left on its own after a full group reads as a stutter: let it join when there is room
  for (let i = out.length - 1; i > 0; i--) if (look.words > 2 && out[i].length === 1 && out[i][0].width < size * 1.6 && !STOP.test(out[i - 1][out[i - 1].length - 1].w) && out[i][0].s - out[i - 1][out[i - 1].length - 1].e < 0.25 && out[i - 1].length <= look.words) { out[i - 1].push(...out[i]); out.splice(i, 1); }
  return out.map((ws, i) => {
    const next = out[i + 1], end = ws[ws.length - 1].e;
    return { words: ws, s: ws[0].s, e: r3(next ? Math.min(next[0].s, end + 0.6) : end + 0.35) };
  }).map((g) => ({ ...g, e: Math.max(g.e, g.s + 0.08) }));
}
const spaceOf = (look, font) => look.space || Math.max(0.24, font.widths.get(32) || 0.28);

/** Break a group into rows that fit, as even as they can be, and place every word. Big words shrink to fit. */
function place(words, look, font, maxW, size0, cx, cy) {
  let size = size0;
  const sp = () => spaceOf(look, font) * size;
  const widthOf = (row) => row.reduce((a, w) => a + measure(w.t, font) * size, 0) + sp() * (row.length - 1);
  if (look.fillWidth) size = Math.min(size, size * (maxW / Math.max(1, widthOf(words))));
  const split = () => {
    if (words.length === 1 || widthOf(words) <= maxW) return [words];
    if (look.rows < 2) return [words];
    let best = null;
    for (let i = 1; i < words.length; i++) { const a = words.slice(0, i), b = words.slice(i), worst = Math.max(widthOf(a), widthOf(b)); if (!best || worst < best.worst) best = { worst, rows: [a, b] }; }
    return best.rows;
  };
  let rows = split();
  const widest = Math.max(...rows.map(widthOf));
  if (widest > maxW) { size *= maxW / widest; rows = split(); }
  const step = look.gap * size, top = cy - (step * (rows.length - 1)) / 2;
  return { size, step, rows: rows.map((row, ri) => { const w = widthOf(row); let x = cx - w / 2; const y = top + ri * step; return { w, y, words: row.map((it) => { const ww = measure(it.t, font) * size, p = { ...it, x: x + ww / 2, y, width: ww }; x += ww + sp(); return p; }) }; }) };
}

// ---------- the drawing list ----------
/**
 * Everything drawn on top of one clip. words = [{ w, s, e }] in seconds from the clip's start.
 * Returns { w, h, fonts, items }. An item is one of
 *   { k:'t', l, s, e, t, f, z, x, y, fill, line?, lw?, blur?, alpha?, grow?:[[ms, times]], fade?:[in,out], from?:[dy, ms], sweep?:[ms0, ms1, colour], rot?, ox?, oy? }
 *   { k:'b', l, s, e, x, y, w, h, r, fill, alpha?, grow?, fade?, rot?, ox?, oy? }
 * with x, y the middle of the word or box, z the em size in pixels and l the layer (higher is on top).
 */
function scene({ words = [], look: id = 'pop', aspect = '9:16', w, h, duration = 0, highlight = true, color = null, size: sizeId = 'm', capY = null, layout = 'face', seam = null, avoid = [], headline = '', headlineLook = 'white', headlineFor = 'all', fontsDir = FONTS_DIR }) {
  const safe = SAFE[aspect] || SAFE['9:16'], items = [], fonts = [];
  const fontIndex = (f) => { let i = fonts.findIndex((x) => x.file === f.file); if (i < 0) { const m = fontOf(f.file, fontsDir); i = fonts.push({ family: f.font, file: f.file, em: m.em, ascent: m.ascent }) - 1; } return i; };
  const lk = lookId(id), short = Math.min(w, h), cx = w / 2;
  const usualY = capY == null ? autoCapY(aspect, layout, seam, !!clean(headline)) : capY, clear = avoid.length > 0;
  let headBottom = 0, usedY = usualY, headTop = null, floor = safe.bottom, look = LOOKS[lk];

  // the words: their groups, and the biggest block they make
  const wordsUp = lk !== 'none' && words.length > 0, font0 = wordsUp ? fontOf(look.file, fontsDir) : null, size0 = wordsUp ? short * look.size * (SIZES[sizeId] || 1) * (aspect === '9:16' ? 1 : aspect === '1:1' ? 0.86 : 0.8) : 0;
  const pad = !wordsUp ? 0 : look.box || look.mode === 'slab' ? size0 * 0.5 : look.mode === 'wordbox' ? size0 * 0.24 : size0 * (look.line || 0), maxW = wordsUp ? w * (look.fillWidth || safe.width) - pad * 2 : 0;
  const halfOf = (at) => (at.step * at.rows.length) / 2 + pad * 0.6;
  const block = (lk1) => {
    const all = groups(words, lk1, font0, maxW, size0), spots = all.map((g) => place(g.words, lk1, font0, maxW, size0, cx, 0));
    return { look: lk1, all, half: Math.max(0, ...spots.map(halfOf)) / h, wide: Math.min(0.98, (Math.max(0, ...spots.flatMap((s) => s.rows.map((r) => r.w))) + pad * 2) / w) };
  };
  let cap = wordsUp ? block(look) : null;
  /** The best heights for the headline and the words together. One height each, for the whole clip. */
  const settle = (head, c) => {
    const low = Math.max(floor, UNDER_FACE[aspect] || floor), free = capY == null && c && c.all.length;
    const tops = !head ? [null] : heights(avoid, { usual: head.usual, wide: head.wide, tall: head.tall, lo: safe.top + 0.012 + head.tall / 2, hi: aspect === '9:16' ? 0.55 : 0.62 });
    const spots = free ? heights(avoid, { usual: Math.min(usualY, floor - c.half), wide: c.wide, tall: c.half * 2, lo: safe.top + c.half, hi: low - c.half, soft: floor }) : null;
    let best = null;
    for (const t of tops) {
      const edge = t ? t.y + head.tall / 2 + 0.008 : 0, under = spots ? spots.filter((s) => s.y - c.half >= edge) : null;
      if (under && !under.length) continue; // no room left for the words
      const s = under ? cheapest(under) : null, cost = (t ? t.cost : 0) + (s ? s.cost : 0) + (!s && t && c && Math.abs(t.y - usualY) < head.tall / 2 + c.half ? 1 : 0);
      if (!best || cost < best.cost - 1e-9) best = { cost, head: t, cap: s, hides: s ? s.hides : 0 };
    }
    return best;
  };
  const arrange = (head) => {
    if (!clear) return;
    let got = settle(head, cap);
    // two rows do not fit next to a big face: fewer words at a time may
    if (got && got.cap && got.hides > 0.06 && look.rows > 1) { const one = block({ ...look, rows: 1 }), also = settle(head, one); if (also && also.cap && also.hides < got.hides * 0.7) { got = also; cap = one; look = one.look; } }
    if (!got) return;
    if (got.head && Math.abs(got.head.y - head.usual) > 0.004) headTop = (got.head.y - head.tall / 2) * h;
    if (got.cap && Math.abs(got.cap.y - Math.min(usualY, floor - cap.half)) > 0.004) { usedY = got.cap.y; floor = Math.max(floor, UNDER_FACE[aspect] || floor); }
  };

  if (clean(headline)) {
    const hs = HEADLINES[headlineLook] || HEADLINES.white, font = fontOf(HEAD_FONT.file, fontsDir), f = fontIndex(HEAD_FONT);
    const maxW = w * (aspect === '9:16' ? 0.8 : 0.78);
    let size = short * HEAD_FONT.size;
    const wrap = () => { const rows = []; let cur = ''; for (const x of clean(headline).split(' ').filter(Boolean)) { const next = cur ? cur + ' ' + x : x; if (cur && measure(next, font) * size > maxW) { rows.push(cur); cur = x; } else cur = next; } if (cur) rows.push(cur); return rows; };
    let rows = wrap();
    for (let i = 0; i < 8 && (rows.length > 3 || rows.some((r) => measure(r, font) * size > maxW)); i++) { size *= 0.92; rows = wrap(); }
    if (rows.length === 2) { // even the two rows out
      const ws = rows.join(' ').split(' '); let best = null;
      for (let i = 1; i < ws.length; i++) { const a = ws.slice(0, i).join(' '), b = ws.slice(i).join(' '), worst = Math.max(measure(a, font), measure(b, font)); if (worst * size <= maxW && (!best || worst < best.worst)) best = { worst, rows: [a, b] }; }
      if (best) rows = best.rows;
    }
    const step = size * HEAD_FONT.gap, padX = size * 0.55, padY = size * 0.34, boxH = step * rows.length + padY * 2, boxW = Math.max(...rows.map((r) => measure(r, font) * size)) + padX * 2;
    const usualTop = seam != null && headAtSeam(aspect, layout) ? h * seam - boxH / 2 : h * safe.top + h * 0.012;
    arrange({ usual: (usualTop + boxH / 2) / h, wide: boxW / w, tall: boxH / h });
    const top = headTop == null ? usualTop : headTop, e = headlineFor === 'start' ? Math.min(duration || 4, 4) : duration || 4;
    // there from the very first frame: phones use that frame as the cover
    const fade = [0, headlineFor === 'start' ? 250 : 0];
    if (hs.box) items.push({ k: 'b', l: 5, s: 0, e, x: cx, y: top + boxH / 2, w: boxW, h: boxH, r: size * 0.36, fill: hs.box, fade });
    rows.forEach((t, i) => items.push({ k: 't', l: 6, s: 0, e, t, f, z: size, x: cx, y: top + padY + step * (i + 0.5), fill: hs.fill, ...(hs.box ? {} : { line: '#000000', lw: size * 0.14 }), fade }));
    headBottom = top + boxH;
  } else arrange(null);

  if (wordsUp) {
    const font = font0, f = fontIndex(look);
    const hi = color || look.hi, fill = look.tint && color && look.mode !== 'slab' ? color : look.fill;
    const wantY = usedY * h;
    for (const g of cap.all) {
      let at = place(g.words, look, font, maxW, size0, cx, 0);
      // the whole block stays between the headline and the phone's buttons, wherever it was asked to sit
      const half = halfOf(at);
      const lowest = h * (capY == null ? floor : 0.97) - half, highest = Math.max(headBottom + size0 * 0.15, h * 0.03) + half;
      const cy = highest > lowest ? lowest : clamp(wantY, highest, lowest);
      at = place(g.words, look, font, maxW, size0, cx, cy);
      drawGroup(items, g, at, { look, f, font, fill, hi, highlight, cx, cy });
    }
  }
  const D = duration || Infinity;
  return { w, h, capY: usedY, fonts, // a caption file counts in hundredths, and one line that lasts none of them makes libass lose other lines
    items: items.map((i) => tidy({ ...i, s: cs(Math.max(0, i.s)), e: cs(Math.min(D, i.e)) })).filter((i) => i.e - i.s > 0.005) };
}
const tidy = (o) => { for (const k of ['x', 'y', 'w', 'h', 'r', 'z', 'lw', 'blur', 'ox', 'oy']) if (typeof o[k] === 'number') o[k] = r1(o[k]); return o; };

function drawGroup(items, g, at, { look, f, fill, hi, highlight, cx, cy }) {
  const z = at.size, all = at.rows.flatMap((r) => r.words), line = look.line ? { line: '#000000', lw: z * look.line * 0.5 } : {};
  const text = (o) => items.push({ k: 't', l: 2, f, z, fill, ...line, ...o });
  const box = (o) => items.push({ k: 'b', l: 0, ...o });
  /** A hard copy of the letters just below, which gives big words weight. */
  const drop = (o) => { if (look.drop) text({ ...o, l: 1, y: o.y + z * look.drop, fill: '#000000', line: '#000000' }); };
  const until = (i) => (i + 1 < all.length ? all[i + 1].s : g.e);
  const land = [[0, 0.86], [70, 1.06], [150, 1]];
  switch (look.mode) {
    case 'pop': all.forEach((w, i) => {
      const o = { t: w.t, x: w.x, y: w.y };
      if (!highlight) return text({ ...o, s: g.s, e: g.e });
      if (w.s > g.s) text({ ...o, s: g.s, e: w.s });
      text({ ...o, l: 3, s: w.s, e: until(i), fill: hi, grow: [[0, 1], [70, 1.12], [160, 1.04]] });
      if (until(i) < g.e) text({ ...o, s: until(i), e: g.e });
    }); break;
    case 'block': all.forEach((w) => { const o = { t: w.t, x: w.x, y: w.y, s: g.s, e: g.e, grow: land }; drop(o); text(o); }); break;
    case 'wordbox': all.forEach((w, i) => {
      text({ t: w.t, x: w.x, y: w.y, s: g.s, e: g.e });
      if (highlight) box({ l: 1, x: w.x, y: w.y, w: w.width + z * 0.46, h: z * 1.2, r: z * 0.24, fill: hi, s: w.s, e: until(i), grow: [[0, 0.9], [70, 1.05], [140, 1]] });
      if (highlight) text({ l: 3, t: w.t, x: w.x, y: w.y, s: w.s, e: until(i), line: undefined, lw: undefined });
    }); break;
    case 'sweep': all.forEach((w) => text({ t: w.t, x: w.x, y: w.y, s: g.s, e: g.e, ...(highlight ? { sweep: [Math.round((w.s - g.s) * 1000), Math.round((Math.max(w.e, w.s + 0.08) - g.s) * 1000), hi] } : {}), fade: [60, 0] })); break;
    case 'softbox': {
      const bw = Math.max(...at.rows.map((r) => r.w)) + z * 1.1, bh = at.step * at.rows.length + z * 0.52;
      box({ x: cx, y: cy, w: bw, h: bh, r: z * 0.42, fill: look.box, alpha: look.boxAlpha, s: g.s, e: g.e });
      all.forEach((w, i) => { const o = { t: w.t, x: w.x, y: w.y }; if (!highlight) return text({ ...o, s: g.s, e: g.e }); if (w.s > g.s) text({ ...o, s: g.s, e: w.s }); text({ ...o, s: w.s, e: until(i), fill: hi }); if (until(i) < g.e) text({ ...o, s: until(i), e: g.e }); });
      break;
    }
    case 'fade': at.rows.forEach((r) => {
      const o = { t: r.words.map((w) => w.t).join(' '), x: cx, y: r.y, s: g.s, e: g.e, fade: [140, 90] };
      text({ ...o, l: 0, y: r.y + z * 0.05, fill: '#000000', alpha: 0.75, blur: z * 0.16, line: '#000000', lw: z * 0.05 });
      text(o);
    }); break;
    case 'bounce': all.forEach((w, i) => {
      const o = { t: w.t, x: w.x, y: w.y, s: w.s, from: [z * 0.55, 130], grow: [[0, 0.5], [110, 1.16], [210, 0.97], [280, 1]] };
      drop({ ...o, e: g.e });
      if (!highlight || until(i) >= g.e) return text({ ...o, e: g.e, fill: highlight ? hi : fill });
      text({ ...o, e: until(i), fill: hi }); text({ t: w.t, x: w.x, y: w.y, s: until(i), e: g.e });
    }); break;
    case 'typed': {
      const bw = Math.max(...at.rows.map((r) => r.w)) + z * 1.5, bh = at.step * at.rows.length + z * 0.6;
      box({ x: cx, y: cy, w: bw, h: bh, r: z * 0.2, fill: look.box, alpha: look.boxAlpha, s: g.s, e: g.e });
      for (const r of at.rows) {
        const left = r.words[0].x - r.words[0].width / 2, letter = r.words[0].width / r.words[0].t.length;
        r.words.forEach((w) => {
          const x0 = w.x - w.width / 2, n = w.t.length, each = Math.min(0.055, Math.max(0.02, (w.e - w.s) * 0.8 / n));
          for (let c = 1; c <= n; c++) {
            const s = w.s + (c - 1) * each, last = c === n, e = last ? g.e : s + each;
            text({ t: w.t.slice(0, c), x: x0 + (c * letter) / 2, y: w.y, s, e });
          }
          const wi = all.indexOf(w), stay = until(wi);
          for (let c = 1; c <= n; c++) { const s = w.s + (c - 1) * each, e = c === n ? stay : s + each; box({ l: 3, x: x0 + c * letter + z * 0.36, y: w.y, w: z * 0.5, h: z * 1.02, r: 0, fill: hi, s, e }); }
        });
        void left;
      }
      break;
    }
    case 'slab': {
      const rot = -2.2, spin = { rot, ox: cx, oy: cy };
      for (const r of at.rows) {
        box({ x: cx, y: r.y, w: r.w + z * 0.72, h: at.step * 1.03, r: z * 0.1, fill: hi, s: g.s, e: g.e, grow: land, ...spin });
        text({ t: r.words.map((w) => w.t).join(' '), x: cx, y: r.y, s: g.s, e: g.e, grow: land, ...spin });
      }
      break;
    }
    default: break;
  }
}

// ---------- the caption file ----------
const ts = (s) => { const c = Math.max(0, Math.round(s * 100)); return `${Math.floor(c / 360000)}:${String(Math.floor(c / 6000) % 60).padStart(2, '0')}:${String(Math.floor(c / 100) % 60).padStart(2, '0')}.${String(c % 100).padStart(2, '0')}`; };
const bgr = (hex) => { const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '') || [0, 'ff', 'ff', 'ff']; return `&H${m[3]}${m[2]}${m[1]}&`.toUpperCase(); };
const al = (a) => `&H${Math.round((1 - clamp(a, 0, 1)) * 255).toString(16).padStart(2, '0').toUpperCase()}&`;
/** A rounded box as a drawing whose middle is the item's own point, so it grows and turns around its middle. */
function boxPath(w, h, r0) {
  const r = Math.min(r0 || 0, w / 2, h / 2), k = r * 0.4477, n = (x) => r1(x);
  if (r < 0.5) return `m 0 0 l ${n(w)} 0 ${n(w)} ${n(h)} 0 ${n(h)}`;
  return `m ${n(r)} 0 l ${n(w - r)} 0 b ${n(w - k)} 0 ${n(w)} ${n(k)} ${n(w)} ${n(r)} l ${n(w)} ${n(h - r)} b ${n(w)} ${n(h - k)} ${n(w - k)} ${n(h)} ${n(w - r)} ${n(h)} l ${n(r)} ${n(h)} b ${n(k)} ${n(h)} 0 ${n(h - k)} 0 ${n(h - r)} l 0 ${n(r)} b 0 ${n(k)} ${n(k)} 0 ${n(r)} 0`;
}
function toAss(sc) {
  const head = ['[Script Info]', 'ScriptType: v4.00+', `PlayResX: ${sc.w}`, `PlayResY: ${sc.h}`, 'WrapStyle: 2', 'ScaledBorderAndShadow: yes', '', '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    ...sc.fonts.map((f, i) => `Style: F${i},${f.family},60,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,5,0,0,0,1`),
    'Style: Box,Arial,20,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,5,0,0,0,1',
    '', '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text'];
  const out = [];
  for (const i of sc.items) {
    let tag = i.from ? `\\move(${i.x},${r1(i.y + i.from[0])},${i.x},${i.y},0,${i.from[1]})` : `\\pos(${i.x},${i.y})`;
    if (i.rot) tag += `\\org(${i.ox},${i.oy})\\frz${-i.rot}`;
    if (i.alpha != null) tag += `\\alpha${al(i.alpha)}`;
    if (i.fade) tag += `\\fad(${i.fade[0]},${i.fade[1]})`;
    if (i.blur) tag += `\\blur${i.blur}`;
    if (i.grow) { const pc = (v) => Math.round(v * 1000) / 10; tag += `\\fscx${pc(i.grow[0][1])}\\fscy${pc(i.grow[0][1])}`; for (let j = 1; j < i.grow.length; j++) tag += `\\t(${i.grow[j - 1][0]},${i.grow[j][0]},\\fscx${pc(i.grow[j][1])}\\fscy${pc(i.grow[j][1])})`; }
    let style, body;
    if (i.k === 'b') { style = 'Box'; tag += `\\c${bgr(i.fill)}\\bord0\\shad0\\p1`; body = boxPath(i.w, i.h, i.r); } else {
      style = 'F' + i.f;
      tag += `\\fs${r1(i.z / sc.fonts[i.f].em)}\\bord${i.lw || 0}` + (i.lw ? `\\3c${bgr(i.line)}` : '');
      if (i.sweep) tag += `\\1c${bgr(i.sweep[2])}\\2c${bgr(i.fill)}\\k${Math.round(i.sweep[0] / 10)}`; else tag += `\\c${bgr(i.fill)}`;
      body = i.sweep ? `{\\kf${Math.max(1, Math.round((i.sweep[1] - i.sweep[0]) / 10))}}${i.t}` : i.t;
    }
    out.push(`Dialogue: ${i.l},${ts(i.s)},${ts(i.e)},${style},,0,0,0,,{${tag}}${body}`);
  }
  return head.concat(out).join('\n') + '\n';
}

module.exports = { LOOKS, LOOK_IDS, OLD_LOOKS, lookId, HEADLINES, SAFE, SIZES, FONTS_DIR, autoCapY, fontOf, measure, groups, place, heights, cheapest, scene, toAss, boxPath, clean };
