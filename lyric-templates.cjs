'use strict';
// The lyric video templates: how each one places its words, moves them and paints its background.
// config/lyric-templates.json holds the names, fonts and colours; the code here draws them.
// Everything is LimeSauce's own design. Words and shapes are drawn by libass (a caption file),
// backgrounds by ffmpeg filters. No file is read here except the template list, nothing is started.
//
// Sizes: E is the letter size in pixels (1 em). libass wants its own size S = E / font.em, because it
// makes the font's ascent plus descent equal the size it is given.
const LIST = require('./config/lyric-templates.json');
const TEMPLATES = LIST.templates, GROUPS = LIST.groups;
const BY_ID = new Map(TEMPLATES.map((t) => [t.id, t]));
// The four looks of the first lyric page, so a project saved with one opens with its closest template.
const OLD_STYLES = { karaoke: 'colour-fill', lines: 'scroll', kinetic: 'slam', lower: 'word-box' };
const templateOf = (id) => BY_ID.get(id) || BY_ID.get(OLD_STYLES[id]) || TEMPLATES[0];
const FPS = 30;

const r1 = (n) => Math.round(n * 10) / 10;
const clamp = (n, a, b) => Math.max(a, Math.min(b, n));
const cs = (t) => Math.max(0, Math.round(t * 100));
const time = (t) => { const c = cs(t); return `${Math.floor(c / 360000)}:${String(Math.floor(c / 6000) % 60).padStart(2, '0')}:${String(Math.floor(c / 100) % 60).padStart(2, '0')}.${String(c % 100).padStart(2, '0')}`; };
const col = (hex) => { const h = String(hex).replace('#', ''); return `&H${h.slice(4, 6)}${h.slice(2, 4)}${h.slice(0, 2)}&`.toUpperCase(); };
/** How see-through: 0 is solid, 1 is gone. */
const al = (a) => `&H${Math.round(clamp(a, 0, 1) * 255).toString(16).padStart(2, '0').toUpperCase()}&`;
const esc = (s) => String(s).replace(/\\/g, '').replace(/[{}]/g, '').replace(/\s+/g, ' ');
const mix = (a, b, k) => '#' + [1, 3, 5].map((i) => Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - k) + parseInt(b.slice(i, i + 2), 16) * k).toString(16).padStart(2, '0')).join('').toUpperCase();
/** The same "random" number every time for the same place, so a preview and the finished file match. */
const rnd = (n) => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };

// ---------------------------------------------------------------- pages: which words share the screen

const SMALL = new Set('a an and are as at be but by do for from i if in is it its me my no not of oh on or so that the them then they this to up us was we were will with you your'.split(' '));
const plain = (w) => String(w).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
/** The word that carries the line: the longest one that is not a small joining word, the later one when they tie. */
function keyWord(words) {
  let best = 0, score = -1;
  words.forEach((w, i) => { const p = plain(w.w); const s = p.length + (SMALL.has(p) ? 0 : 6) + i * 0.1; if (s > score) { score = s; best = i; } });
  return best;
}
/** Lines -> pages of at most `max` words, cut evenly. `show` is when the page is on screen. */
function pagesOf(lines, max, duration, { lead = 0.14, tail = 1.1 } = {}) {
  const pages = [];
  lines.forEach((line, li) => {
    const n = Math.max(1, Math.ceil(line.words.length / max)), per = line.words.length / n;
    for (let i = 0; i < n; i++) { const words = line.words.slice(Math.round(i * per), Math.round((i + 1) * per)); if (words.length) pages.push({ li, words: words.map((w) => ({ ...w })) }); }
  });
  pages.forEach((p, i) => { p.i = i; p.s = p.words[0].s; p.e = p.words[p.words.length - 1].e; p.key = keyWord(p.words); });
  pages.forEach((p, i) => {
    const next = pages[i + 1];
    const from = Math.max(i ? pages[i - 1].show[1] : 0, p.s - lead);
    const until = next ? Math.max(p.e, Math.min(next.s - lead, p.e + tail)) : Math.min(duration, p.e + tail);
    p.show = [Math.min(from, p.s), Math.max(p.s + 0.08, until)];
  });
  return pages;
}

// ---------------------------------------------------------------- placing words

// Turkish has two letters i. A song with one of its own letters is written its way, so no dot goes missing or doubles.
const casing = (t, how, lang) => (how === 'upper' ? t.toLocaleUpperCase(lang) : how === 'lower' ? t.toLocaleLowerCase(lang) : t);
const langOf = (plan) => (/[\u0130\u0131\u011E\u011F]/.test([plan.songTitle, ...(plan.pages || []).flatMap((p) => p.words.map((w) => w.w))].join('')) ? 'tr' : 'en');
/**
 * How wide one letter draws, in em. A letter the font does not have is drawn by Windows in a font of its own, at a
 * size that follows this font's line height, so it gets the most room it can need: words never run into each other.
 */
function letterWidth(ch, font) {
  const c = ch.codePointAt(0), own = font.widths.get(c);
  if (own != null) return own;
  if (ch === ' ') return font.avg * 0.5;
  if (!font.widths.size) return font.avg;
  return (c >= 0x1100 && c < 0x1200 || c >= 0x2E80 ? 0.88 : 0.62) / font.em;
}
// Arabic letters change shape where they join, and most get narrower. The joined shapes have letters of their own, so a
// word is measured in the shapes it is drawn in.
const SHAPES = new Map(); // letter -> [alone, last, first, middle]
for (let c = 0xFE80; c <= 0xFEF4; c++) { const ch = String.fromCharCode(c), k = ch.normalize('NFKC'); if (!SHAPES.has(k)) SHAPES.set(k, []); SHAPES.get(k).push(ch); }
function joined(text) {
  if (!/[\u0620-\u06FF]/.test(text)) return text;
  const cs = [...text], real = (i, d) => { for (i += d; cs[i] && /\p{M}/u.test(cs[i]); i += d); return cs[i]; };
  return cs.map((ch, i) => { const f = SHAPES.get(ch); if (!f) return ch; const before = (SHAPES.get(real(i, -1)) || []).length === 4, after = f.length === 4 && SHAPES.has(real(i, 1)); return f[after ? (before ? 3 : 2) : before ? 1 : 0] || ch; }).join('');
}
function widthOf(text, font, spacing = 0) { if (font.widths.has(0xFE91)) text = joined(text); let w = 0, n = 0; for (const ch of text) { w += letterWidth(ch, font); n++; } return w + n * spacing; }
function inkOf(text, font) {
  let top = 0, bot = 0;
  if (font.widths.has(0xFE91)) text = joined(text);
  for (const ch of text) { const c = ch.codePointAt(0), k = (font.ink && font.ink.get(c)) || (font.widths.size && c > 0x2E7F && !font.widths.has(c) ? (c >= 0x1F000 || c < 0x2E80 ? [-0.24 / font.em, 0.9 / font.em] : [-0.1 / font.em, 0.76 / font.em]) : null); if (k) { if (k[1] > top) top = k[1]; if (k[0] < bot) bot = k[0]; } }
  return top > 0 ? { top, bot } : { top: 0.72, bot: 0 };
}
const RTL = /[\u0590-\u08FF\uFB1D-\uFDFF]/, JOINED = /[\u0590-\u08FF\uFB1D-\uFDFF\u0900-\u109F\u1780-\u17FF]/;
/** Joined letters (Arabic, Hindi, Thai) fall apart, and Hebrew runs backwards, when letters are spaced or turned one by one. Those words move whole. */
const whole = (body) => {
  if (!JOINED.test(body)) return body;
  const b = body.replace(/\\t\([^()]*\\fsp-?[\d.]+\)/g, '').replace(/\\fsp-?[\d.]+/g, '');
  return /^\{[^}]*\}[^{]*\{[^}]*\\frz/.test(b) ? b.slice(0, b.indexOf('}') + 1) + b.replace(/\{[^}]*\}/g, '') : b;
};
/** The words of a row from left to right. Hebrew and Arabic rows start on the right. */
const inOrder = (row, words) => (row.some((i) => RTL.test(words[i].text)) ? [...row].reverse() : row);
/** Every way to cut n words into rows (n is small: a page holds at most 8 words). */
function* cuts(n) { for (let m = 0; m < 1 << (n - 1); m++) { const rows = [[0]]; for (let i = 1; i < n; i++) { if (m >> (i - 1) & 1) rows.push([i]); else rows[rows.length - 1].push(i); } yield rows; } }

function makeLayout(ctx) {
  const { W, H, font, tpl } = ctx, FULL = /[\u2E80-\uFAFF]/, short = Math.min(W, H), tall = H > W * 1.1;
  const gapW = font.widths.get(32) ?? 0.28;
  const measure = (words, f = font, how = tpl.case, sp = 0) => words.map((w, i) => { const text = casing(w.w, how, ctx.lang); return { ...w, i: w.i ?? i, text, u: widthOf(text, f, sp), ...inkOf(text, f), sp }; });
  const place = (w, x0, base, E, f = font) => { const S = E / f.em; return Object.assign({}, w, { x0, w: w.u * E, cx: x0 + w.u * E / 2, base, E, S, yc: base - f.ascent * S + S / 2, inkTop: base - w.top * E, inkBot: base - w.bot * E, sp: (w.sp || 0) * E }); };
  const box = (o = {}) => { const k = ctx.size; return { cx: W * (o.x ?? 0.5), cy: H * (tall ? o.y ?? 0.48 : o.yw ?? 0.5), w: Math.min(W * 0.93, W * (tall ? o.w ?? 0.88 : W > H * 1.2 ? o.ww ?? 0.78 : o.w ?? 0.86) * k), h: Math.min(H * 0.86, H * (tall ? o.h ?? 0.56 : o.hw ?? 0.72) * k), maxE: short * (o.e ?? 0.3) * k }; };
  // some display fonts have hardly any space of their own, and then two words read as one
  const least = widthOf('n', font) * 0.42;
  const space = (o) => Math.max(least, gapW * (o.space ?? 1)) + (o.sp || 0);

  /** Rows of one size, as big as the box allows. */
  function block(words, b, o = {}) {
    const m = measure(words, font, tpl.case, o.sp || 0), tallest = Math.max(...m.map((w) => w.top)) - Math.min(...m.map((w) => w.bot)), lead = Math.max(o.lead ?? 1.05, tallest * (m.every((w) => [...w.text].every((ch) => font.widths.has(ch.codePointAt(0)))) ? (tallest > 1 ? 0.96 : 0.8) : 1.04) /* accents need the whole row */, m.some((w) => FULL.test(w.text)) ? 1.04 : 0) /* and so do characters that fill their square */, sp = space(o), cap = o.cap ?? (tpl.case === 'upper' ? inkOf('H', font).top : inkOf('d', font).top);
    let best = null;
    for (const rows of cuts(m.length)) {
      const us = rows.map((r) => r.reduce((a, i) => a + m[i].u, 0) + (r.length - 1) * sp);
      const E = Math.min(b.maxE, b.w / Math.max(...us), b.h / ((rows.length - 1) * lead + cap));
      const even = Math.max(...us) - us.reduce((a, c) => a + c, 0) / us.length;
      const score = E - even * E * 0.05;
      if (!best || score > best.score + 0.01) best = { rows, us, E, score };
    }
    const { rows, us, E } = best, high = ((rows.length - 1) * lead + cap) * E;
    let base = b.cy - high / 2 + cap * E;
    const out = [];
    rows.forEach((r, ri) => { let x = o.align === 'left' ? b.cx - b.w / 2 : b.cx - us[ri] * E / 2; for (const i of inOrder(r, m)) { out.push({ ...place(m[i], x, base, E), at: i, row: ri, rows: rows.length }); x += (m[i].u + sp) * E; } base += lead * E; });
    out.sort((a, b) => a.at - b.at);
    out.box = { x: o.align === 'left' ? b.cx - b.w / 2 : b.cx - Math.max(...us) * E / 2, w: Math.max(...us) * E, y: b.cy - high / 2, h: high, E };
    out.lead = lead;
    return out;
  }
  /** Every row stretched to the full width, packed tight by the real height of its letters. */
  function stack(words, b, o = {}) {
    const m = measure(words), sp = space(o), gap = (o.gap ?? 0.022) * short;
    let best = null;
    for (const rows of cuts(m.length)) {
      if (o.perRow && rows.some((r) => r.length > o.perRow)) continue;
      let Es = rows.map((r) => Math.min(b.maxE, b.w / (r.reduce((a, i) => a + m[i].u, 0) + (r.length - 1) * sp)));
      const inks = rows.map((r) => ({ top: Math.max(...r.map((i) => m[i].top)), bot: ((b) => (o.ignoreTails && b > -0.12 ? 0 : b))(Math.min(...r.map((i) => m[i].bot))) })); // the tail of a Q or a comma may touch the next row, a cedilla may not
      const highOf = () => rows.reduce((a, r, i) => a + (inks[i].top - inks[i].bot) * Es[i], 0);
      let high = highOf();
      const room = b.h - gap * (rows.length - 1);
      const k = Math.min(1, room / high);
      Es = Es.map((e) => e * k); high = highOf() + gap * (rows.length - 1);
      const fill = rows.reduce((a, r, i) => a + (r.reduce((x, j) => x + m[j].u, 0) + (r.length - 1) * sp) * Es[i] / b.w, 0) / rows.length;
      const thin = Math.min(...Es) / (b.w * 0.2);
      const score = Math.min(1, high / (b.h * 0.9)) * 1.2 + fill * 1.6 + Math.min(1, thin) * 0.7;
      if (!best || score > best.score + 1e-6) best = { rows, Es, inks, high, score };
    }
    const { rows, Es, inks, high } = best;
    let y = b.cy - high / 2;
    const out = [];
    rows.forEach((r, ri) => {
      const E = Es[ri], uw = r.reduce((a, i) => a + m[i].u, 0) + (r.length - 1) * sp;
      let x = b.cx - uw * E / 2;
      const base = y + inks[ri].top * E;
      for (const i of inOrder(r, m)) { out.push({ ...place(m[i], x, base, E), at: i, row: ri, rows: rows.length, rowTop: y, rowBot: y + (inks[ri].top - inks[ri].bot) * E, rowW: uw * E }); x += (m[i].u + sp) * E; }
      y += (inks[ri].top - inks[ri].bot) * E + gap;
    });
    out.sort((a, b) => a.at - b.at);
    out.box = { x: b.cx - b.w / 2, w: b.w, y: b.cy - high / 2, h: high };
    return out;
  }
  /** One word as large as it goes. */
  function single(word, b) {
    const [m] = measure([word]);
    const E = Math.min(b.maxE, b.w / m.u, b.h / (m.top - m.bot));
    return { ...place(m, b.cx - m.u * E / 2, b.cy + (m.top + m.bot) * E / 2, E), row: 0, rows: 1 };
  }
  return { measure, place, box, block, stack, single, short, tall, inkOf, font, size: ctx.size };
}

// ---------------------------------------------------------------- shapes

const K = 0.5523;
/** A circle inside a box that starts at 0,0 (for \an5, so it can grow and turn around its middle). */
const circle = (r) => { const d = r1(r * 2), a = r1(r), k = r1(r * K); return `m 0 ${a} b 0 ${r1(a - k)} ${r1(a - k)} 0 ${a} 0 b ${r1(a + k)} 0 ${d} ${r1(a - k)} ${d} ${a} b ${d} ${r1(a + k)} ${r1(a + k)} ${d} ${a} ${d} b ${r1(a - k)} ${d} 0 ${r1(a + k)} 0 ${a}`; };
const rrect = (w, h, r) => { r = Math.min(r, w / 2, h / 2); const k = r * (1 - K); const q = (...n) => n.map(r1).join(' '); return `m ${q(r, 0)} l ${q(w - r, 0)} b ${q(w - k, 0, w, k, w, r)} l ${q(w, h - r)} b ${q(w, h - k, w - k, h, w - r, h)} l ${q(r, h)} b ${q(k, h, 0, h - k, 0, h - r)} l ${q(0, r)} b ${q(0, k, k, 0, r, 0)}`; };
const poly = (pts) => 'm ' + pts.map((p, i) => (i === 1 ? 'l ' : '') + r1(p[0]) + ' ' + r1(p[1])).join(' ');
const rect = (x, y, w, h) => poly([[x, y], [x + w, y], [x + w, y + h], [x, y + h]]);
const HEART = (s) => { const q = (...n) => n.map((v) => r1(v * s)).join(' '); return `m ${q(0.5, 0.95)} b ${q(0.1, 0.62, 0, 0.45, 0, 0.28)} b ${q(0, 0.1, 0.13, 0, 0.27, 0)} b ${q(0.38, 0, 0.46, 0.06, 0.5, 0.16)} b ${q(0.54, 0.06, 0.62, 0, 0.73, 0)} b ${q(0.87, 0, 1, 0.1, 1, 0.28)} b ${q(1, 0.45, 0.9, 0.62, 0.5, 0.95)}`; };
/** A flower of n round petals in a box from 0,0 to 2r,2r. */
function flower(r, n) {
  let d = '';
  for (let i = 0; i < n; i++) {
    const a = i / n * Math.PI * 2, b = (i + 1) / n * Math.PI * 2, m = (a + b) / 2, sp = (b - a) * 0.72;
    const P = (ang, rad) => `${r1(r + Math.cos(ang) * rad)} ${r1(r + Math.sin(ang) * rad)}`;
    if (!i) d += `m ${P(a, r * 0.42)} `;
    d += `b ${P(m - sp, r * 1.08)} ${P(m + sp, r * 1.08)} ${P(b, r * 0.42)} `;
  }
  return d.trim();
}
/** A line drawn by hand: a thin band that wanders a little. */
function stroke(x0, y0, x1, y1, thick, seed, wob = 0.5) {
  const n = 12, up = [], dn = [], dx = x1 - x0, dy = y1 - y0, L = Math.hypot(dx, dy) || 1, nx = -dy / L, ny = dx / L;
  for (let i = 0; i <= n; i++) { const k = i / n, o = (rnd(seed + i) - 0.5) * thick * wob * 2, t = thick * (0.35 + 0.65 * Math.sin(Math.PI * clamp(k * 0.9 + 0.08, 0, 1))) * (0.8 + rnd(seed + i + 50) * 0.4) / 2; const x = x0 + dx * k + nx * o, y = y0 + dy * k + ny * o; up.push([x + nx * t, y + ny * t]); dn.unshift([x - nx * t, y - ny * t]); }
  return poly(up.concat(dn));
}

// ---------------------------------------------------------------- the caption file

/**
 * The caption file for a plan made by lyric-core.cjs buildPlan(). Every word is its own event with its
 * own place, so libass has nothing to decide.
 */
function buildAss(plan) {
  const { W, H, tpl, font, duration: dur } = plan;
  const facts = plan.fontFacts, facts2 = plan.font2Facts || facts;
  const head = [
    '[Script Info]', 'ScriptType: v4.00+', `PlayResX: ${W}`, `PlayResY: ${H}`, 'WrapStyle: 2', 'ScaledBorderAndShadow: yes', 'YCbCr Matrix: None', '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: T,${font.family},100,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,${font.bold ? -1 : 0},${font.italic ? -1 : 0},0,0,100,100,0,0,1,0,0,5,0,0,0,1`,
    `Style: U,${(plan.font2 || font).family},100,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,${(plan.font2 || font).bold ? -1 : 0},0,0,0,100,100,0,0,1,0,0,5,0,0,0,1`,
    `Style: D,${font.family},20,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,${font.bold ? -1 : 0},0,0,0,100,100,0,0,1,0,0,7,0,0,0,1`,
    '', '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];
  const ev = [];
  const row = []; // the same events with what is needed to tell scenery that never changes from the rest
  const add = (layer, s, e, style, text) => { const body = whole(text); s = clamp(s, 0, dur); e = clamp(e, 0, dur); if (cs(e) > cs(s)) row.push({ layer, still: cs(s) === 0 && cs(e) >= cs(dur) && !/\\(move|t|fad)\(/.test(body), scenery }), ev.push(`Dialogue: ${layer},${time(s)},${time(e)},${style},,0,0,0,,${body}`); };
  const c = plan.colours, photo = plan.background.kind !== 'template';
  const ctx = { W, H, tpl, lang: langOf(plan), font: facts, size: plan.size, c, photo, dur, pages: plan.pages, plan, facts2 };
  const L = makeLayout(ctx);
  ctx.L = L;
  /** One word (or any text) at a placed box. o.move is [dx1,dy1,dx2,dy2,ms1,ms2] around its place. */
  ctx.txt = (layer, s, e, w, o = {}) => {
    const x = r1(w.cx + (o.dx || 0)), y = r1(w.yc + (o.dy || 0)), m = o.move;
    const pos = m ? `\\move(${r1(x + m[0])},${r1(y + m[1])},${r1(x + m[2])},${r1(y + m[3])}${m.length > 4 ? `,${Math.round(m[4])},${Math.round(m[5])}` : ''})` : `\\pos(${x},${y})`;
    add(layer, s, e, o.style || 'T', `{\\an5${pos}\\fs${r1(w.S)}${w.sp ? `\\fsp${r1(w.sp)}` : ''}\\1c${col(o.color || c.text)}${o.alpha != null ? `\\1a${al(o.alpha)}` : ''}${o.bord ? `\\bord${r1(o.bord)}\\3c${col(o.bcolor || c.shade)}${o.balpha != null ? `\\3a${al(o.balpha)}` : ''}` : ''}${o.blur ? `\\blur${r1(o.blur)}` : ''}${o.tags || ''}}${o.raw || esc(o.text || w.text)}`);
  };
  /** A shape in frame pixels. */
  ctx.shape = (layer, s, e, d, color, o = {}) => add(layer, s, e, 'D', `{\\an7${o.across ? `\\move(${r1(o.across[0])},0,${r1(o.across[1])},0)` : o.slide ? `\\move(0,${r1(o.slide[0])},0,${r1(o.slide[1])})` : `\\pos(${o.x || 0},${o.y || 0})`}\\1c${col(color)}${o.alpha != null ? `\\1a${al(o.alpha)}` : ''}${o.bord ? `\\bord${r1(o.bord)}\\3c${col(o.bcolor || color)}` : ''}${o.blur ? `\\blur${r1(o.blur)}` : ''}${o.tags || ''}\\p1}${d}{\\p0}`);
  /** A shape whose own box starts at 0,0, centred on x,y so it can grow and turn. */
  ctx.centred = (layer, s, e, d, color, x, y, o = {}) => add(layer, s, e, 'D', `{\\an5${o.move ? `\\move(${o.move.map(r1).join(',')})` : `\\pos(${r1(x)},${r1(y)})`}\\1c${col(color)}${o.alpha != null ? `\\1a${al(o.alpha)}` : ''}${o.bord ? `\\bord${r1(o.bord)}\\3c${col(o.bcolor || color)}` : ''}${o.blur ? `\\blur${r1(o.blur)}` : ''}${o.tags || ''}\\p1}${d}{\\p0}`);
  /** Small text that is not a lyric (a clock, a score, a song title). */
  ctx.label = (layer, s, e, text, x, y, px, o = {}) => { const f = o.style === 'U' ? facts2 : facts; add(layer, s, e, o.style || 'T', `{\\an${o.an || 5}\\pos(${r1(x)},${r1(y)})\\fs${r1(px / f.em)}\\1c${col(o.color || c.text)}${o.alpha != null ? `\\1a${al(o.alpha)}` : ''}${o.tags || ''}}${esc(text)}`); };
  ctx.add = add;
  let scenery = true;
  (SCENERY[tpl.anim] || (() => {}))(ctx);
  scenery = false;
  if (plan.title) drawTitle(ctx, plan.title);
  if (plan.pages.length) DRAW[tpl.anim](ctx);
  const file = (list) => head.concat(list).join('\n') + '\n';
  // In drawing order: first the soft shapes that drift, then everything that stands still from start to end, then the
  // first thing that moves and all that lies on top of it.
  const order = ev.map((line, i) => ({ line, i, ...row[i] })).sort((a, b) => a.layer - b.layer || a.i - b.i);
  let a = 0; while (SOFT.has(tpl.anim) && a < order.length && order[a].scenery && order[a].layer === 0 && !order[a].still) a++;
  let b = a; while (b < order.length && order[b].still) b++;
  const lines = (from, to) => order.slice(from, to).map((x) => x.line);
  return { script: file(ev), events: ev.length, soft: a ? file(lines(0, a)) : null, still: b > a ? file(lines(a, b)) : null, rest: file(lines(b)) };
}
// Scenery of large soft shapes is drawn small and enlarged: nobody can see it and it is many times quicker. How much smaller:
const SOFT = new Map([['fill', 3], ['seventies', 3], ['air', 3]]);

/** The title card: the song's name as big as it goes in the template's own letters, the artist small under it. */
function drawTitle(ctx, t) {
  const { L, W, H, c } = ctx, [s, e] = t.show;
  const words = t.text.split(' ').filter(Boolean).slice(0, 8).map((w) => ({ w, s, e }));
  const b = L.box({ y: t.y, yw: t.y, h: 0.34, hw: 0.4, e: 0.24 });
  const placed = L.block(words, b, { lead: ctx.tpl.id === 'love-letter' ? 1.6 : 1.12 });
  placed.forEach((w, i) => ctx.txt(20, s, e, w, { color: c.text, bord: ctx.photo ? w.E * 0.02 : 0, balpha: 0.5, tags: `\\alpha&HFF&\\fscx88\\fscy88\\t(${i * 70},${i * 70 + 320},0.5,\\alpha&H00&\\fscx100\\fscy100)\\t(${Math.max(400, (e - s) * 1000 - 300)},${(e - s) * 1000},\\alpha&HFF&)` }));
  if (t.sub) { const px = Math.min(L.short * 0.05, W * 0.8 / Math.max(1, widthOf(casing(t.sub, ctx.tpl.case, ctx.lang), ctx.font))); ctx.label(20, s, e, casing(t.sub, ctx.tpl.case, ctx.lang), W / 2, placed.box.y + placed.box.h + px * 1.9, px, { color: c.accent, tags: '\\fad(500,300)' }); }
}

const ms = (t) => Math.max(0, Math.round(t * 1000));
/** Ease-out grow with a small overshoot, starting `at` ms into the event. */
const pop = (at, from = 55, over = 109, len = 230) => `\\fscx${from}\\fscy${from}\\t(${at},${at + Math.round(len * 0.55)},0.55,\\fscx${over}\\fscy${over})\\t(${at + Math.round(len * 0.55)},${at + len},\\fscx100\\fscy100)`;
/** How long a word may take to be written, so a quick line is never taken away half written. */
const inkTime = (len, from, e, fade) => Math.min(len, Math.max(100, ms(e - from) - fade - 60));
const wipe = (w, at, len, pad = 0.5) => { const y0 = r1(w.inkTop - w.E * pad), y1 = r1(w.inkBot + w.E * pad), x0 = r1(w.x0 - w.E * 0.25), x1 = r1(w.x0 + w.w + w.E * 0.35); const from = RTL.test(w.text || '') ? x1 : x0; /* Arabic and Hebrew are written from the right */ return `\\clip(${from},${y0},${from},${y1})\\t(${at},${at + len},\\clip(${x0},${y0},${x1},${y1}))`; };

// ---- what stands behind the words for the whole video
const SCENERY = {
  // Wide rings around one corner that swing slowly past each other.
  fill({ W, H, L, centred, dur, c, photo }) {
    const x = W * 0.94, y = H * 0.09, s = L.short;
    for (let i = 0; i < 6; i++) { const r = s * (0.22 + i * 0.24), g = s * 0.035 * (i % 2 ? 1 : -1); centred(0, 0, dur, circle(r), '#FFFFFF', 0, 0, { alpha: 1, bord: s * 0.05, bcolor: i % 3 === 1 ? c.accent : '#FFFFFF', move: [x - g, y + g, x + g, y - g], tags: `\\3a${al((photo ? 0.91 : 0.85) + i * 0.012)}` }); }
  },
  // Big simple shapes, tone on tone, that drift and turn.
  box({ W, H, L, centred, shape, dur, photo }) {
    if (photo) return;
    const s = L.short, blue = '#0B22B8', light = '#4C7BFF', D = ms(dur);
    centred(0, 0, dur, circle(s * 0.42), blue, W * 0.95, H * 0.12, { alpha: 0.25, move: [W * 0.95, H * 0.12, W * 0.86, H * 0.16] });
    centred(0, 0, dur, circle(s * 0.2), light, W * 0.95, H * 0.12, { alpha: 0.35, move: [W * 0.95, H * 0.12, W * 0.86, H * 0.16] });
    centred(0, 0, dur, circle(s * 0.3), '#000000', W * 0.08, H * 0.9, { alpha: 1, bord: s * 0.05, bcolor: light, tags: `\\3a${al(0.45)}` });
    for (let r = 0; r < 6; r++) for (let q = 0; q < 5; q++) shape(0, 0, dur, rect(W * 0.72 + q * s * 0.052, H * 0.8 + r * s * 0.052, s * 0.013, s * 0.013), '#FFFFFF', { alpha: 0.55 });
    let z = ''; for (let i = 0; i <= 6; i++) z += `${i ? 'l ' : 'm '}${r1(i * s * 0.07)} ${i % 2 ? 0 : r1(s * 0.07)} `; for (let i = 6; i >= 0; i--) z += `l ${r1(i * s * 0.07)} ${r1((i % 2 ? 0 : s * 0.07) + s * 0.028)} `;
    if (L.tall) centred(0, 0, dur, z.trim(), '#FFFFFF', W * 0.24, H * 0.1, { alpha: 0.45, tags: `\\frz-14\\t(0,${D},\\frz${Math.round(-14 + Math.min(10, dur * 3))})` });
  },
  // A pale sun behind three soft hills.
  air({ W, H, L, centred, shape, dur, photo }) {
    if (photo) return;
    const s = L.short, base = H * (L.tall ? 0.8 : 0.72);
    centred(0, 0, dur, circle(s * 0.15), '#FFE9D2', 0, 0, { alpha: 0.25, blur: 5, move: [W * 0.78, H * 0.105, W * 0.77, H * 0.13] });
    centred(0, 0, dur, circle(s * 0.26), '#FFE3CC', 0, 0, { alpha: 0.72, blur: 70, move: [W * 0.78, H * 0.105, W * 0.77, H * 0.13] });
    [['#7E9FB3', 0, 0.35], ['#54788F', 0.07, 0.28], ['#2F4F66', 0.145, 0.12]].forEach(([color, dy, a], i) => {
      const pts = [[-W * 0.2, H * 1.1]], n = 26; for (let k = 0; k <= n; k++) { const x = -W * 0.2 + W * 1.4 * k / n; pts.push([x, base + H * dy - H * (0.028 * Math.sin(k * 0.55 + i * 2.1) + 0.016 * Math.sin(k * 1.3 + i))]); } pts.push([W * 1.2, H * 1.1]);
      const go = s * 0.03 * (i + 1) * (i % 2 ? -1 : 1); shape(0, 0, dur, poly(pts), color, { alpha: a, blur: 9 - i * 3, across: [-go, go] });
    });
  },
  record({ W, H, L, shape, centred, c, dur, plan, label }) {
    // Beside the words in a wide video, above them in the others; a square one shows the lower half of a big record.
    const wide = W > H * 1.2, R = wide ? H * 0.36 : L.tall ? Math.min(W * 0.4, H * 0.23) : W * 0.42, x = wide ? W * 0.25 : W / 2, y = wide ? H * 0.5 : L.tall ? Math.max(R * 1.14, H * 0.285) : H * 0.06;
    centred(0, 0, dur, circle(R), '#000000', x + R * 0.03, y + R * 0.07, { alpha: 0.62, blur: R * 0.07 });
    centred(1, 0, dur, circle(R), '#15110F', x, y);
    for (let i = 0; i < 9; i++) centred(1, 0, dur, circle(R * (0.95 - i * 0.065)), '#15110F', x, y, { alpha: 1, bord: i % 3 ? 1.2 : 2.6, bcolor: '#3A332E' });
    // Light on the grooves stays still while the label turns, as on a real record.
    for (const a of [-0.62, 2.52]) { const p = [[x, y]]; for (let i = 0; i <= 8; i++) { const g = a + i * 0.055; p.push([x + Math.cos(g) * R * 0.95, y + Math.sin(g) * R * 0.95]); } shape(2, 0, dur, poly(p), '#FFFFFF', { alpha: 0.8, blur: R * 0.05 }); }
    centred(3, 0, dur, circle(R * 0.36), c.accent, x, y);
    centred(3, 0, dur, circle(R * 0.31), c.accent, x, y, { alpha: 1, bord: 2, bcolor: c.shade });
    const turn = `\\org(${r1(x)},${r1(y)})\\t(0,${ms(dur)},\\frz${Math.round(-dur * 200)})`;
    label(4, 0, dur, 'side A', x, y - R * 0.2, R * 0.085, { color: c.shade, tags: turn });
    label(4, 0, dur, '33', x, y + R * 0.2, R * 0.085, { color: c.shade, tags: turn });
    centred(4, 0, dur, rrect(R * 0.05, R * 0.2, R * 0.02), c.shade, x + R * 0.24, y, { tags: turn });
    centred(5, 0, dur, circle(R * 0.035), c.shade, x, y);
    // The arm.
    const ax = x + R * 0.98, ay = y - R * 0.86, ex = x + R * 0.6, ey = y + R * 0.42;
    shape(6, 0, dur, stroke(ax + 14, ay + 22, ex + 14, ey + 22, R * 0.035, 3, 0), '#000000', { alpha: 0.7, blur: 8 });
    shape(6, 0, dur, poly([[ax - R * 0.016, ay], [ax + R * 0.016, ay], [ex + R * 0.016, ey], [ex - R * 0.016, ey]]), '#C9C2B8');
    centred(6, 0, dur, circle(R * 0.1), '#DAD3C8', ax, ay, { bord: 3, bcolor: '#A79F94' });
    centred(6, 0, dur, rrect(R * 0.09, R * 0.17, R * 0.02), '#2A2420', ex, ey, { tags: '\\frz-17' });
    // How far along the video is: a thin line that fills.
    const bx = wide ? W * 0.5 : W * 0.09, bw = wide ? W * 0.44 : W * 0.82, by = H * (L.tall ? 0.915 : 0.93);
    shape(5, 0, dur, rect(bx, by, bw, 6), c.text, { alpha: 0.8 });
    shape(6, 0, dur, rect(bx, by, bw, 6), c.accent, { tags: `\\clip(${r1(bx)},${r1(by - 4)},${r1(bx)},${r1(by + 12)})\\t(0,${ms(dur)},\\clip(${r1(bx)},${r1(by - 4)},${r1(bx + bw)},${r1(by + 12)}))` });
    centred(7, 0, dur, circle(13), c.accent, 0, 0, { move: [bx, by + 3, bx + bw, by + 3] });
    const name = [plan.songTitle, plan.songArtist].filter(Boolean).join('  /  ');
    if (name && !plan.title) label(5, 0, dur, name.slice(0, 46), bx, by + 26, L.short * 0.03, { an: 7, color: c.text, alpha: 0.25 });
  },
  slam({ W, H, shape, c, pages, photo }) {
    // A slash of darker colour that flips side with every line.
    for (const p of pages) { const f = p.i % 2 ? 1 : 0; shape(0, p.show[0], p.show[1], f ? poly([[0, H * 0.7], [W, H * 0.5], [W, H], [0, H]]) : poly([[0, 0], [W, 0], [W, H * 0.3], [0, H * 0.5]]), photo ? '#000000' : c.shade, { alpha: photo ? 0.6 : 0.72, tags: `\\t(0,90,\\1a${al(photo ? 0.55 : 0.58)})` }); }
  },
  split({ W, H, shape, c, dur, photo, pages }) {
    const slant = H * 0.045, a = photo ? 0.18 : 0;
    const flip = (p) => p.i % 2 === 1;
    const top = poly([[0, 0], [W, 0], [W, H / 2 - slant], [0, H / 2 + slant]]), low = poly([[0, H / 2 + slant], [W, H / 2 - slant], [W, H], [0, H]]);
    const spans = pages.length ? pages.map((p, i) => [i ? p.show[0] : 0, pages[i + 1] ? pages[i + 1].show[0] : dur, flip(p)]) : [[0, dur, false]];
    for (const [s, e, f] of spans) { shape(0, s, e, top, f ? c.shade : c.accent, { alpha: a }); shape(0, s, e, low, f ? c.accent : c.shade, { alpha: a }); }
    // Thin stripes that slide along the seam.
    for (let i = 0; i < 3; i++) { const o = (i - 1) * 26; shape(1, 0, dur, poly([[0, H / 2 + slant + o - 4], [W, H / 2 - slant + o - 4], [W, H / 2 - slant + o + 4], [0, H / 2 + slant + o + 4]]), c.text, { alpha: i === 1 ? 0 : 0.55 }); }
  },
  stacked({ W, H, shape, c, pages, dur, photo }) {
    if (photo) return;
    // The paper changes colour with every line, wiped up from the bottom.
    pages.forEach((p, i) => { const pal = stackedColours(c, p.i, false); if (p.i % 3 === 0 && i === 0) return; const s = p.show[0], e = pages[i + 1] ? pages[i + 1].show[0] + 0.24 : dur; shape(0, s, e, rect(0, 0, W, H), pal.bg, { tags: `\\clip(0,${H},${W},${H})\\t(0,200,0.6,\\clip(0,0,${W},${H}))` }); });
  },
  focus({ W, H, centred, dur, photo }) {
    // Out of focus lights drifting up.
    const n = 11;
    for (let i = 0; i < n; i++) { const r = W * (0.03 + rnd(i) * 0.09), x = W * rnd(i + 20), y0 = H * (0.2 + rnd(i + 40)), v = H * (0.012 + rnd(i + 60) * 0.02) * dur; centred(0, 0, dur, circle(r), i % 3 ? '#FFD9B0' : '#FFFFFF', x, y0, { alpha: photo ? 0.86 : 0.8 - rnd(i + 80) * 0.1, blur: r * 0.12, move: [x, y0, x + W * (rnd(i + 9) - 0.5) * 0.3, y0 - v] }); }
  },
  magazine({ W, H, shape, c, dur, label, plan, L }) {
    const m = L.short * 0.055, t = 3;
    for (const d of [rect(m, m, W - 2 * m, t), rect(m, H - m - t, W - 2 * m, t), rect(m, m, t, H - 2 * m), rect(W - m - t, m, t, H - 2 * m)]) shape(0, 0, dur, d, c.text, { alpha: 0.55 });
    const name = plan.songTitle || '', by = plan.songArtist || '';
    if (name) label(1, 0, dur, name.toUpperCase().slice(0, 34), m * 1.7, m * 1.75, L.short * 0.026, { an: 7, style: 'U', color: c.text, alpha: 0.2, tags: '\\fsp6' });
    if (by) label(1, 0, dur, by.toUpperCase().slice(0, 34), W - m * 1.7, H - m * 1.75, L.short * 0.026, { an: 3, style: 'U', color: c.text, alpha: 0.2, tags: '\\fsp6' });
  },
  bloom({ W, H, centred, dur, c, L }) {
    const s = L.short, spots = [[0.02, 0.05, 0.34, 8, '#FF9DBB', 1], [0.97, 0.13, 0.26, 6, '#FFFFFF', -1], [0.93, 0.93, 0.4, 8, '#C9A6FF', -1], [0.06, 0.86, 0.28, 6, '#FFC94F', 1], [0.55, 0.985, 0.17, 7, '#FF7FA6', 1], [0.6, 0.02, 0.16, 7, '#FFB25E', -1]];
    spots.forEach(([x, y, r, n, color, dir], i) => {
      const R = s * r, turn = `\\frz${i * 20}\\t(0,${ms(dur)},\\frz${i * 20 + dir * Math.round(dur * 9)})`;
      centred(0, 0, dur, flower(R, n), c.text, W * x + 8, H * y + 14, { alpha: 0.86, blur: 14, tags: turn });
      centred(1, 0, dur, flower(R, n), color, W * x, H * y, { tags: turn });
      centred(2, 0, dur, circle(R * 0.26), i % 2 ? '#FFC94F' : '#FFF3DC', W * x, H * y);
    });
  },
  diary({ W, H, shape, centred, c, dur, photo }) {
    const p = ruled(W, H);
    for (let y = p.first; y < H; y += p.pitch) shape(0, 0, dur, rect(0, y, W, 2.6), '#7FA9D6', { alpha: photo ? 0.35 : 0.42 });
    shape(0, 0, dur, rect(p.margin, 0, 3.4, H), '#E2777A', { alpha: 0.3 });
    for (const y of [0.16, 0.5, 0.84]) { centred(1, 0, dur, circle(p.margin * 0.17), '#2A2722', p.margin * 0.42, H * y, { alpha: 0.25 }); centred(1, 0, dur, circle(p.margin * 0.17), '#000000', p.margin * 0.42 + 2, H * y + 3, { alpha: 0.75, blur: 4 }); }
  },
  letter({ W, H, centred, dur, c, L }) {
    for (let i = 0; i < 9; i++) { const z = L.short * (0.05 + rnd(i + 3) * 0.07), x = W * (0.06 + 0.88 * ((i * 0.37 + rnd(i) * 0.2) % 1)), life = 7 + rnd(i + 30) * 4; for (let t = -rnd(i + 11) * life; t < dur; t += life) { const s = Math.max(0, t), y = (k) => H * 1.04 - k * H * 1.12, a = (s - t) / life; centred(0, s, t + life, HEART(z), i % 3 ? c.accent : c.text, x, 0, { alpha: i % 2 ? 0.55 : 1, bord: i % 2 ? 0 : 3.4, bcolor: c.accent, move: [x, y(a), x + W * 0.08 * (rnd(i + 5) - 0.5), y(1)], tags: `\\3a${al(0.45)}\\frz${Math.round((rnd(i + 7) - 0.5) * 40)}\\t(\\frz${Math.round((rnd(i + 8) - 0.5) * 60)})` }); } }
  },
  chalk({ W, H, shape, dur, c, L }) {
    const s = L.short, pink = '#FF9EB8', blue = '#8FD3F2', d = (seed, a, color, extra = 0) => a.forEach((q, i) => shape(1, 0, dur, stroke(q[0], q[1], q[2], q[3], s * 0.011, seed + i * 7, 0.7), color, { alpha: 0.18 + extra, blur: 1.2 }));
    const star = (x, y, r, color, seed) => { const p = [...Array(5)].map((_, i) => { const a = -Math.PI / 2 + i * Math.PI * 4 / 5; return [x + Math.cos(a) * r, y + Math.sin(a) * r]; }); d(seed, p.map((q, i) => [...q, ...p[(i + 1) % 5]]), color); };
    // In a wide video the drawings stay in the corners, clear of the words.
    const edge = W > H * 1.2; star(W * (edge ? 0.055 : 0.16), H * 0.1, s * 0.075, c.accent, 1); star(W * (edge ? 0.94 : 0.87), H * 0.86, s * 0.095, pink, 40); star(W * 0.8, H * 0.07, s * 0.04, blue, 80);
    // A little sun, a wave and a cloud of dust left by the eraser.
    const sx = W * (edge ? 0.06 : 0.15), sy = H * (edge ? 0.87 : 0.885); for (let i = 0; i < 9; i++) { const a = i / 9 * Math.PI * 2; d(200 + i * 9, [[sx + Math.cos(a) * s * 0.055, sy + Math.sin(a) * s * 0.055, sx + Math.cos(a) * s * 0.095, sy + Math.sin(a) * s * 0.095]], c.accent); }
    for (let i = 0; i < 10; i++) { const a = i / 10 * Math.PI * 2, b = (i + 1) / 10 * Math.PI * 2; d(300 + i * 5, [[sx + Math.cos(a) * s * 0.036, sy + Math.sin(a) * s * 0.036, sx + Math.cos(b) * s * 0.036, sy + Math.sin(b) * s * 0.036]], c.accent); }
    for (let i = 0; i < 12; i++) { const x = W * 0.34 + i * s * 0.03; d(400 + i * 3, [[x, H * 0.09 + Math.sin(i * 1.25) * s * 0.018, x + s * 0.03, H * 0.09 + Math.sin((i + 1) * 1.25) * s * 0.018]], blue); }
    for (const [x, y, w] of [[0.3, 0.25, 0.7], [0.75, 0.7, 0.5]]) shape(0, 0, dur, stroke(W * (x - w / 2), H * y, W * (x + w / 2), H * (y - 0.05), s * 0.16, x * 99, 0.3), '#FFFFFF', { alpha: 0.955, blur: 26 });
  },
  neon({ W, H, centred, c, dur, L }) {
    const m = L.short * 0.05, w = W - 2 * m, h = L.tall ? H * 0.72 : H - 2 * m, d = rrect(w, h, L.short * 0.07), y = L.tall ? H * 0.48 : H / 2;
    // The tube around the sign, with one short flicker every few seconds.
    const off = (t) => `\\t(${t},${t + 30},\\3a${al(0.75)})\\t(${t + 60},${t + 90},\\3a${al(0)})\\t(${t + 130},${t + 150},\\3a${al(0.6)})\\t(${t + 200},${t + 230},\\3a${al(0)})`;
    let f = ''; for (let t = 1700; t < dur * 1000; t += 3900) f += off(t);
    centred(0, 0, dur, d, c.second, W / 2, y, { alpha: 1, bord: 22, bcolor: c.second, blur: 34, tags: `\\3a${al(0.45)}` });
    centred(1, 0, dur, d, c.second, W / 2, y, { alpha: 1, bord: 7, bcolor: mix(c.second, '#FFFFFF', 0.65), blur: 1.5, tags: f });
  },
  drive({ W, H, shape, centred, c, dur, photo, L }) {
    const hy = H * (L.tall ? 0.63 : 0.66), R = L.tall ? W * 0.36 : H * 0.34;
    if (!photo) {
      for (let i = 0; i < 46; i++) centred(0, 0, dur, circle(1.4 + rnd(i) * 2.6), '#FFFFFF', W * rnd(i + 100), hy * 0.8 * rnd(i + 200), { alpha: 0.25 + rnd(i + 5) * 0.5 });
      // The sun, cut into bars.
      centred(0, 0, dur, circle(R), c.accent, W / 2, hy - R * 0.35, { alpha: 0.45, blur: 60 });
      const n = 16; for (let i = 0; i < n; i++) { const y0 = hy - R * 1.35 + i * R * 1.35 / n, cut = i > 6 ? (i - 6) * R * 0.0055 : 0; centred(1, 0, dur, circle(R), mix('#FFE45E', '#FF2E88', i / (n - 1)), W / 2, hy - R * 0.35, { tags: `\\clip(0,${r1(y0)},${W},${r1(y0 + R * 1.35 / n - cut)})` }); }
      shape(2, 0, dur, rect(0, hy, W, H - hy), '#12042B');
    } else shape(2, 0, dur, rect(0, hy, W, H - hy), '#12042B', { alpha: 0.25 });
    const line = (d, a = 0, b = 3) => { shape(3, 0, dur, d, c.accent, { alpha: 0.45, bord: b + 5, blur: 8, tags: `\\3a${al(0.55 + a)}` }); shape(4, 0, dur, d, mix(c.accent, '#FFFFFF', 0.45), { alpha: a }); };
    line(rect(0, hy - 2, W, 5));
    const vx = W / 2; for (let i = -9; i <= 9; i++) { const xb = vx + i * W * 0.2, xt = vx + i * W * 0.036; line(poly([[xt - 1, hy], [xt + 1, hy], [xb + 4, H], [xb - 4, H]]), 0.1, 1); }
    // Road lines that rush toward you: each runs from the horizon to the bottom, slow then fast.
    const every = 0.42, life = 1.7;
    for (let t = -life; t < dur; t += every) { const steps = 6; for (let k = 0; k < steps; k++) { const a = k / steps, b = (k + 1) / steps, y = (v) => hy + (H - hy) * Math.pow(v, 2.6), s = t + life * a, e = t + life * b; if (e <= 0) continue; const s2 = Math.max(0, s), from = y(a) + (y(b) - y(a)) * (s2 - s) / (e - s); ctxMove(shape, 4, s2, e, rect(0, 0, W, 2 + a * 5), mix(c.accent, '#FFFFFF', 0.35), from, y(b)); } }
  },
  glitch({ W, H, shape, dur, c, label, L }) {
    for (let t = 0.2, i = 0; t < dur; t += 0.28 + rnd(i) * 0.7, i++) { const n = 1 + Math.floor(rnd(i + 9) * 3); for (let k = 0; k < n; k++) { const y = H * rnd(i * 7 + k), h = 6 + rnd(i * 5 + k) * H * 0.03, x = W * (rnd(i + k * 3) - 0.3); shape(0, t, t + 0.07 + rnd(i + k) * 0.06, rect(x, y, W * (0.25 + rnd(i * 3 + k) * 0.8), h), [c.accent, c.second, '#FFFFFF'][(i + k) % 3], { alpha: 0.55 + 0.3 * rnd(i * 11 + k) }); } }
    const m = L.short * 0.07, z = L.short * 0.028;
    label(1, 0, dur, 'NO SIGNAL', m, m * 1.4, z, { an: 7, color: '#FFFFFF', alpha: 0.35, tags: '\\fsp8' });
    label(1, 0, dur, 'CH 00', W - m, m * 1.4, z, { an: 9, color: c.second, alpha: 0.2, tags: '\\fsp8' });
  },
  camcorder({ W, H, shape, centred, dur, c, label, L, plan }) {
    const m = L.short * 0.065, z = L.short * 0.068, len = L.short * 0.09, t = 6;
    for (const [x, y, sx, sy] of [[m, m, 1, 1], [W - m, m, -1, 1], [m, H - m, 1, -1], [W - m, H - m, -1, -1]]) { shape(1, 0, dur, rect(Math.min(x, x + sx * len), Math.min(y, y + sy * t), len, t), c.text, { alpha: 0.1 }); shape(1, 0, dur, rect(Math.min(x, x + sx * t), Math.min(y, y + sy * len), t, len), c.text, { alpha: 0.1 }); }
    for (let s = 0; s < dur; s += 1) centred(2, s, s + 0.55, circle(z * 0.24), c.accent, m * 1.9, m * 1.95);
    label(2, 0, dur, 'REC', m * 2.5, m * 1.95, z, { an: 4 });
    for (let s = 0; s < dur; s++) { const n = Math.floor(plan.start + s); label(2, s, Math.min(dur, s + 1), `${String(Math.floor(n / 3600)).padStart(2, '0')}:${String(Math.floor(n / 60) % 60).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`, W - m * 1.6, m * 1.95, z, { an: 6 }); }
    label(2, 0, dur, 'SP', m * 1.6, H - m * 1.95, z, { an: 4 });
    for (let i = 0; i < 4; i++) shape(2, 0, dur, rect(W - m * 1.6 - (4 - i) * z * 0.27, H - m * 1.95 - z * 0.27, z * 0.2, z * 0.54), c.text, { alpha: i > 2 ? 0.7 : 0.05 });
    // A band of bad tape that climbs the picture.
    for (let s = 0.4; s < dur; s += 3.4) for (let k = 0; k < 5; k++) ctxMove(shape, 1, s, s + 1.5, rect(W * (rnd(k + s) - 0.4), k * 11, W * (0.5 + rnd(k * 3 + s)), 4), '#FFFFFF', H * 1.02, -H * 0.05, 0.62);
  },
  seventies({ W, H, L, shape, c, dur, photo }) {
    const cx = W / 2, cy = H * (L.tall ? 0.92 : 1.02), R = Math.hypot(W, H) * 1.05, n = 14, org = `\\org(${r1(cx)},${r1(cy)})\\t(0,${ms(dur)},\\frz${Math.round(dur * 5)})`;
    for (let i = 0; i < n; i++) { const a = i / n * Math.PI * 2, b = a + Math.PI / n; shape(0, 0, dur, poly([[cx, cy], [cx + Math.cos(a) * R, cy + Math.sin(a) * R], [cx + Math.cos(b) * R, cy + Math.sin(b) * R]]), i % 2 ? '#F7CB6B' : '#C6401B', { alpha: photo ? 0.72 : 0.18, tags: org }); }
    // Rainbow rings around the middle.
    const base = L.short * 0.4; [['#5A1F12', 1], ['#C6401B', 0.86], ['#F2A71B', 0.72], ['#FFF0CF', 0.58], ['#D9481C', 0.44]].forEach(([color, k]) => { const r = base * k, d = circle(r); ctxCentre(shape, 1, 0, dur, d, color, cx, cy, r, photo ? 0.12 : 0); });
  },
  film({ W, H, shape, centred, dur, c, L }) {
    const s = L.short, cx = W / 2, cy = H * (L.tall ? 0.48 : 0.5), R = s * 0.44;
    for (const r of [R, R * 0.86]) centred(0, 0, dur, circle(r), c.text, cx, cy, { alpha: 1, bord: 3, tags: `\\3a${al(0.78)}` });
    shape(0, 0, dur, rect(0, cy - 1.5, W, 3), c.text, { alpha: 0.82 }); shape(0, 0, dur, rect(cx - 1.5, 0, 3, H), c.text, { alpha: 0.82 });
    // The sweeping hand of a film countdown, once a second.
    for (let t = 0; t < dur; t++) centred(0, t, t + 1, `m 0 0 l ${r1(R)} 0 ${r1(R)} 4 0 4 m 0 0`, c.text, 0, 0, { alpha: 1 });
    for (let t = 0; t < dur; t += 1) shape(0, t, Math.min(dur, t + 1), rect(cx - 2, cy - H, 4, H), c.text, { alpha: 0.8, tags: `\\org(${r1(cx)},${r1(cy)})\\t(0,1000,\\frz-360)` });
    // Scratches and dust.
    for (let i = 0, t = 0.1; t < dur; i++, t += 0.16 + rnd(i) * 0.3) { const x = W * rnd(i + 300), long = rnd(i + 2) > 0.45; shape(8, t, t + 0.08 + rnd(i) * 0.1, long ? rect(x, rnd(i + 5) * H * 0.4 - H * 0.1, 2 + rnd(i + 6) * 2, H * (0.4 + rnd(i + 7) * 0.8)) : poly([[x, H * rnd(i + 8)], [x + 9 + rnd(i) * 12, H * rnd(i + 8) + 4], [x + 6, H * rnd(i + 8) + 14]]), i % 4 ? '#FFFFFF' : '#000000', { alpha: 0.35 + rnd(i + 4) * 0.4 }); }
    // The rounded frame of the projector gate.
    const p = s * 0.03, k = s * 0.09; shape(9, 0, dur, `${rect(0, 0, W, H)} m ${p + k} ${p} b ${p + k * 0.45} ${p} ${p} ${p + k * 0.45} ${p} ${p + k} l ${p} ${H - p - k} b ${p} ${H - p - k * 0.45} ${p + k * 0.45} ${H - p} ${p + k} ${H - p} l ${W - p - k} ${H - p} b ${W - p - k * 0.45} ${H - p} ${W - p} ${H - p - k * 0.45} ${W - p} ${H - p - k} l ${W - p} ${p + k} b ${W - p} ${p + k * 0.45} ${W - p - k * 0.45} ${p} ${W - p - k} ${p}`, '#050504', { blur: 5 });
  },
  arcade({ W, H, shape, dur, c, label, pages, L, photo }) {
    const u = L.short / 90, block = (x, y, w, h, color, a) => shape(0, 0, dur, rect(Math.round(x / u) * u, Math.round(y / u) * u, w * u, h * u), color, { alpha: a });
    // Stars that fall in steps, three speeds.
    if (!photo) for (let i = 0; i < 30; i++) { const sp = 1 + i % 3, x = Math.round(W * rnd(i + 50) / u) * u, life = 9 / sp, off = rnd(i + 70) * life; for (let t = -off; t < dur; t += life) { const s = Math.max(0, t); ctxMove(shape, 0, s, t + life, rect(x, 0, u * (sp > 2 ? 1.4 : 1), u * (sp > 2 ? 1.4 : 1)), i % 4 ? '#FFFFFF' : c.second, H * (s - t) / life, H, 0.75 - sp * 0.2); } }
    // The ground: two rows of bricks.
    const g = 9, cols = Math.ceil(W / (g * u)) + 1, y0 = H - 2 * g * u;
    let a = '', b = ''; for (let r = 0; r < 2; r++) for (let i = -1; i < cols; i++) { const x = (i + (r ? 0.5 : 0)) * g * u, y = y0 + r * g * u; a += rect(x, y, g * u - u, g * u - u) + ' '; b += rect(x, y, g * u - u, u) + ' '; }
    shape(1, 0, dur, rect(0, y0 - u, W, H - y0 + u), '#1B0A3F'); shape(2, 0, dur, a.trim(), '#B5386E'); shape(3, 0, dur, b.trim(), '#FF8FC0');
    // A real score: ten points for every word sung so far.
    const z = L.short * 0.034, m = L.short * 0.07; label(3, 0, dur, 'SCORE', m, m * 1.3, z, { an: 7, color: c.accent }); label(3, 0, dur, 'WORDS', W - m, m * 1.3, z, { an: 9, color: c.accent });
    const words = pages.flatMap((p) => p.words); let from = 0; words.forEach((w, i) => { score(i, from, w.s); from = w.s; }); score(words.length, from, dur);
    function score(n, s, e) { label(3, s, e, String(n * 10).padStart(5, '0'), m, m * 1.3 + z * 1.7, z, { an: 7, color: '#FFFFFF' }); label(3, s, e, String(n).padStart(2, '0') + '/' + String(words.length).padStart(2, '0'), W - m, m * 1.3 + z * 1.7, z, { an: 9, color: '#FFFFFF' }); }
    void block;
  },
};
/** A shape drawn at y 0 that slides from one height to another. */
function ctxMove(shape, layer, s, e, d, color, y0, y1, alpha = 0) { shape(layer, s, e, d, color, { alpha, slide: [y0, y1] }); }
/** A circle path centred with \pos, for shape(). */
function ctxCentre(shape, layer, s, e, d, color, cx, cy, r, alpha) { shape(layer, s, e, d, color, { alpha, x: r1(cx - r), y: r1(cy - r) }); }

function ruled(W, H) { const pitch = Math.min(W, H) * 0.118; return { pitch, first: pitch * 1.45, margin: Math.min(W, H) * 0.115 }; }
function stackedColours(c, i, photo) { return photo ? [{ text: c.text, hot: c.accent }, { text: c.accent, hot: c.text }, { text: c.text, hot: c.accent }][i % 3] : [{ bg: c.shade, text: c.text, hot: c.accent }, { bg: c.accent, text: c.shade, hot: c.text }, { bg: c.text, text: c.shade, hot: c.accent }][i % 3]; }

// ---- how the words are drawn, one function per template
const DRAW = {
  // White words, then the colour runs through each one while it is sung.
  fill({ pages, L, c, txt, photo }) {
    for (const p of pages) {
      const b = L.box({ e: 0.42, h: 0.6, w: 0.86, ww: 0.74 }), ws = L.stack(p.words, b, { gap: 0.045, space: 0.95 }), [s, e] = p.show;
      ws.forEach((w, i) => {
        const a = ms(w.s - s), at = Math.min(i * 45, Math.max(0, a - 60)), out = ms(e - s) - 130, inTags = `\\alpha&HFF&\\t(${at},${at + 160},\\alpha&H00&)\\t(${out},${out + 130},\\alpha&HFF&)`, mv = [0, w.E * 0.45, 0, 0, at, at + 170];
        // a word sung while it is still coming in: its colour comes in with it, not ahead of it
        const rest = clamp(at + 170 - a, 0, 170), k = rest / 170, ride = rest ? { move: [0, w.E * 0.45 * k, 0, 0, 0, rest] } : {}, dim = rest ? `\\alpha${al(k)}\\t(0,${rest},\\alpha&H00&)` : '';
        const z = Math.max(a + 60, ms(w.e - s)), beat = `\\t(${a},${a + 90},\\fscx107\\fscy107)\\t(${z},${z + 160},\\fscx100\\fscy100)`;
        txt(1, s, e, w, { color: '#000000', dy: w.E * 0.05, blur: w.E * 0.1, move: mv, tags: `\\1a${al(0.45)}\\bord${r1(w.E * 0.02)}\\3a${al(0.6)}\\fad(200,120)` + beat });
        txt(2, s, e, w, { color: c.text, move: mv, tags: inTags + beat });
        const x0 = r1(w.x0 - w.E * 0.08), x1 = r1(w.x0 + w.w + w.E * 0.08), y0 = r1(w.inkTop - w.E * 0.3), y1 = r1(w.inkBot + w.E * 0.75);
        txt(3, w.s, e, w, { color: c.accent, ...ride, tags: `${dim}\\t(0,90,\\fscx107\\fscy107)\\t(${z - a},${z - a + 160},\\fscx100\\fscy100)\\clip(${x0},${y0},${x0},${y1})\\t(0,${z - a},\\clip(${x0},${y0},${x1},${y1}))\\t(${ms(e - w.s) - 130},${ms(e - w.s)},\\alpha&HFF&)` });
      });
      void photo;
    }
  },
  // A bright box springs up behind the word being sung.
  box({ pages, L, c, txt, centred }) {
    for (const p of pages) {
      const b = L.box({ e: 0.31, h: 0.66, w: 0.82 }), ws = L.block(p.words, b, { lead: 1.24, align: 'left', space: 1.15 }), [s, e] = p.show;
      const up = L.inkOf('d', L.font).top + 0.15;
      ws.forEach((w, i) => {
        const end = i < ws.length - 1 ? Math.max(w.s + 0.12, ws[i + 1].s) : e, tilt = (rnd(p.i * 9 + i) - 0.5) * 5;
        const down = Math.max(0.15, 0.09 - w.bot), bw = w.w + w.E * 0.34, bh = w.E * (up + down), by = w.base + w.E * (down - up) / 2;
        centred(1, w.s, end, rrect(bw, bh, w.E * 0.24), '#000000', w.cx + w.E * 0.03, by + w.E * 0.09, { alpha: 0.72, blur: w.E * 0.08, tags: `\\frz${r1(tilt)}` + pop(0, 84, 106, 200) });
        centred(2, w.s, end, rrect(bw, bh, w.E * 0.24), c.accent, w.cx, by, { tags: `\\frz${r1(tilt)}` + pop(0, 84, 106, 200) });
        const at = i * 40; txt(3, s, w.s, w, { color: c.text, move: [0, w.E * 0.4, 0, 0, at, at + 150], tags: `\\alpha&HFF&\\t(${at},${at + 150},\\alpha&H00&)` });
        txt(4, w.s, end, w, { color: c.shade, tags: `\\org(${r1(w.cx)},${r1(by)})\\frz${r1(tilt)}` + pop(0, 88, 106, 200) });
        if (i < ws.length - 1) txt(3, end, e, w, { color: c.text, tags: '\\fad(0,100)' });
      });
    }
  },
  // The whole song as one column that rolls up; the sung line is bright.
  scroll({ pages, L, c, txt, W, H }) {
    const b = L.box({ e: 0.178, h: 0.36, hw: 0.42, w: 0.88 });
    const ls = pages.map((p) => L.block(p.words, { ...b, cy: 0 }, { lead: 1.14, align: 'left' }));
    const gap = L.short * 0.105, tops = []; let y = 0;
    ls.forEach((l, i) => { tops.push(y); y += l.box.h + gap; void i; });
    const mid = H * (L.tall ? 0.46 : 0.5), at = (i, j) => mid - ls[i].box.h / 2 - tops[i] + tops[j] - ls[j].box.y;
    pages.forEach((p, i) => {
      const s = i ? Math.max(0, p.s - 0.3) : 0, e = pages[i + 1] ? pages[i + 1].s - 0.3 : ctxDur(pages, p);
      for (let j = Math.max(0, i - 2); j < Math.min(pages.length, i + 5); j++) {
        const dy = at(i, j), from = i ? at(i - 1, j) - dy : H * 0.12;
        if (dy + ls[j].box.y > H * 1.05 && from + dy + ls[j].box.y > H * 1.05) continue;
        if (dy + ls[j].box.y + ls[j].box.h < -H * 0.05 && from + dy + ls[j].box.y + ls[j].box.h < 0) continue;
        for (const w of ls[j]) {
          const mv = [0, from, 0, 0, 0, 340], far = Math.min(3, Math.abs(i - j));
          if (j !== i) { txt(1, s, e, w, { dy, color: c.text, blur: 1.5 + far * 1.6, move: mv, tags: `\\alpha${al(j === i - 1 ? 0.35 : 0.68 + far * 0.05)}\\t(0,260,\\alpha${al(0.62 + far * 0.08)})` }); continue; }
          const a = Math.max(0, ms(w.s - s));
          txt(2, s, e, w, { dy, color: c.accent, move: mv, tags: `\\alpha${al(0.62)}\\blur2\\t(${a},${a + 130},\\alpha&H00&\\blur0)\\t(${a},${a + 120},\\fscx105\\fscy105)\\t(${a + 160},${a + 420},\\fscx100\\fscy100)` });
        }
      }
    });
    void W;
  },
  // Words under the record: the sung word takes the record's colour.
  record({ pages, L, c, txt, W, H }) {
    for (const p of pages) {
      const b = W <= H * 1.2 ? L.box({ y: L.tall ? 0.7 : 0.71, h: L.tall ? 0.35 : 0.36, e: 0.25, w: 0.86, ww: 0.86, hw: 0.36, yw: 0.71 }) : { ...L.box({ ww: 0.44, w: 0.44, hw: 0.6, e: 0.2 }), cx: W * 0.72, cy: H * 0.47 }, ws = L.block(p.words, b, { lead: 1.08, align: 'left' }), [s, e] = p.show;
      ws.forEach((w, i) => {
        const at = i * 50, a = ms(w.s - s), z = Math.max(a + 90, ms(w.e - s));
        txt(10, s, e, w, { color: c.text, move: [-w.E * 0.35, 0, 0, 0, at, at + 200], tags: `\\alpha&HFF&\\t(${at},${at + 200},\\alpha${al(0.62)})\\t(${a},${a + 60},\\alpha&H00&\\1c${col(c.accent)})\\t(${a},${a + 110},\\fscx106\\fscy106)\\t(${z},${z + 180},\\1c${col(c.text)}\\fscx100\\fscy100)\\t(${ms(e - s) - 120},${ms(e - s)},\\alpha&HFF&)` });
      });
    }
  },
  // One word fills the screen, hits hard and shakes; the whole line sits small underneath.
  slam({ pages, L, c, txt, W, H, photo, shape }) {
    for (const p of pages) {
      const b = L.box({ y: 0.46, yw: 0.45, h: 0.62, hw: 0.66, w: 0.93, ww: 0.86, e: 1.25 });
      p.words.forEach((q, i) => {
        const w = L.single(q, b), tall = clamp(b.h * 0.86 / (w.inkBot - w.inkTop), 1, L.tall ? 2.3 : 1.35), fy = (v) => Math.round(v * tall), s = Math.max(p.show[0], q.s - 0.03), e = i < p.words.length - 1 ? Math.max(s + 0.1, p.words[i + 1].s - 0.03) : p.show[1], hot = i === p.key, tilt = (rnd(p.i * 13 + i) - 0.5) * 7;
        const color = hot ? (c.accent) : c.text, big = Math.max(130, 175 - w.text.length * 3);
        txt(3, s, e, w, { color: '#000000', dx: w.E * 0.02, dy: w.E * 0.035, blur: 6, tags: `\\alpha&HFF&\\fscy${fy(100)}\\frz${r1(tilt)}\\t(70,100,\\alpha${al(0.45)})` });
        txt(4, s, e, w, { color, tags: `\\frz${r1(tilt * 2.2)}\\blur14\\fscx${big}\\fscy${fy(big)}\\t(0,90,1.6,\\fscx95\\fscy${fy(95)}\\blur0\\frz${r1(tilt)})\\t(90,150,\\fscx103\\fscy${fy(103)}\\frz${r1(tilt - 1.6)})\\t(150,210,\\fscx100\\fscy${fy(100)}\\frz${r1(tilt)})\\t(210,${Math.max(400, ms(e - s))},\\fscx105\\fscy${fy(105)})` });
        if (hot) shape(9, s, s + 0.067, rect(0, 0, W, H), '#FFFFFF', { alpha: 0.35 });
      });
      const line = L.block(p.words, { cx: W / 2, cy: H * (L.tall ? 0.865 : 0.915), w: W * 0.86, h: L.short * 0.075, maxE: L.short * 0.075 }, { cap: 0.86, sp: 0.03 });
      line.forEach((w, i) => { txt(5, p.show[0], p.show[1], w, { color: c.text, tags: `\\alpha${al(0.5)}\\t(${ms(w.s - p.show[0])},${ms(w.s - p.show[0]) + 50},\\alpha&H00&)` }); void i; });
    }
  },
  // A poster that builds itself: every row runs edge to edge.
  stacked({ pages, L, c, txt, photo }) {
    for (const p of pages) {
      const pal = stackedColours(c, p.i, photo), b = L.box({ w: 0.92, h: 0.78, hw: 0.84, y: 0.49, e: 0.9 }), ws = L.stack(p.words, b, { gap: 0.026, space: 0.8, ignoreTails: true }), [s, e] = p.show;
      const hotRow = ws[p.key].row;
      ws.forEach((w) => {
        const from = Math.max(s, w.s - 0.04), side = w.row % 2 ? 1 : -1;
        txt(3, from, e, w, { color: w.row === hotRow ? pal.hot : pal.text, move: [side * w.E * 0.55, 0, 0, 0, 0, 130], tags: `\\fscy10\\t(0,120,0.6,\\fscy112)\\t(120,210,\\fscy100)` });
      });
    }
  },
  // The line over and over from top to bottom, sliding both ways. The sung word lights up in every row.
  wall({ pages, L, c, txt, W, H, shape }) {
    for (const p of pages) {
      const m = L.measure(p.words), sp = 0.26, u = m.reduce((a, w) => a + w.u, 0) + (m.length - 1) * sp, cap = L.inkOf('H', L.font).top;
      const [s, e] = p.show, E = Math.min(W * 0.9 / u, H * 0.3), rowH = cap * E * 1.16, n = Math.ceil(H / rowH) | 1, y0 = H / 2 + cap * E / 2 - (n - 1) / 2 * rowH;
      for (let r = 0; r < n; r++) {
        const mid = r === (n - 1) / 2, dir = r % 2 ? 1 : -1, drift = mid ? 0 : W * 0.045, x00 = (W - u * E) / 2;
        // The line is drawn once in the middle of the row and once on each side, so a slide never shows an empty edge.
        for (const rep of mid ? [0] : [-1, 0, 1]) {
          let x = x00 + rep * (u + sp * 1.6) * E;
          m.forEach((q, i) => {
            const w = L.place(q, x, y0 + r * rowH, E); x += (q.u + sp) * E;
            if (x + drift < 0 || w.x0 - drift > W) return;
            const mv = mid ? null : [-dir * drift, 0, dir * drift, 0, 0, ms(e - s)], dist = Math.abs(r - (n - 1) / 2), at = ms(w.s - s) + dist * 28, end = i < m.length - 1 ? ms(m[i + 1].s - s) + dist * 28 : ms(e - s);
            txt(1, s, e, w, { color: '#000000', move: mv, bord: Math.max(1.6, E * 0.012), bcolor: c.text, tags: `\\1a&HFF&\\3a${al(mid ? 0.1 : 0.38)}\\fad(90,60)` });
            const st = s + at / 1000, off = s + end / 1000, k = Math.max(0, Math.min(1, at / Math.max(1, ms(e - s)))), k2 = Math.max(0, Math.min(1, end / Math.max(1, ms(e - s))));
            if (mid) txt(4, w.s, e, w, { color: '#FFFFFF', tags: pop(0, 118, 98, 160) });
            else txt(3, st, off, w, { color: c.accent, move: [-dir * drift + 2 * dir * drift * k, 0, -dir * drift + 2 * dir * drift * k2, 0], tags: `\\alpha${al(0.05 + dist * 0.045)}\\fad(0,90)` });
          });
        }
        if (mid) shape(2, s, e, rect(0, y0 + r * rowH - cap * E - (rowH - cap * E) / 2, W, rowH), c.shade, { alpha: 0 });
      }
    }
  },
  // First half of the line on top, second half below; each half slides in from its own side.
  split({ pages, L, c, txt, W, H }) {
    for (const p of pages) {
      const n = Math.max(1, Math.ceil(p.words.length / 2)), halves = [p.words.slice(0, n), p.words.slice(n)], [s, e] = p.show, flip = p.i % 2 === 1;
      halves.forEach((ws, h) => {
        if (!ws.length) return;
        const b = { cx: W / 2, cy: H * (h ? 0.745 : 0.255), w: W * 0.88 * Math.min(1.05, L.size), h: H * 0.36, maxE: L.short * 0.42 };
        const rows = L.stack(ws, b, { gap: 0.03, space: 0.7, perRow: 2 }), side = h ? 1 : -1;
        rows.forEach((w, i) => {
          const from = Math.max(s, w.s - 0.05), onHot = (h === 0) !== flip;
          txt(4, from, e, w, { color: onHot ? c.shade : c.text, move: [side * W * 0.5, side * W * -0.045, 0, 0, 0, 120], tags: `\\frz3\\fscx125\\blur6\\t(110,200,\\fscx100\\blur0)\\t(200,${Math.max(500, ms(e - from))},\\fscx103\\fscy103)` });
          void i;
        });
      });
    }
  },
  // Each word melts out of a blur and keeps growing very slowly.
  focus({ pages, L, c, txt }) {
    for (const p of pages) {
      const b = L.box({ e: 0.4, h: 0.66, w: 0.88 }), ws = L.block(p.words, b, { lead: 0.93 }), [s, e] = p.show;
      ws.forEach((w, i) => {
        const at = Math.max(0, ms(w.s - s) - 60), hot = i === p.key, len = ms(e - s);
        const t = `\\alpha&HFF&\\blur26\\fscx112\\fscy112\\t(${at},${at + 420},0.6,\\alpha&H00&\\blur0\\fscx100\\fscy100)\\t(${at + 420},${Math.max(at + 500, len)},\\fscx104\\fscy104)`;
        txt(1, s, e, w, { color: '#2A0A12', dy: w.E * 0.02, tags: `\\alpha&HFF&\\blur30\\bord${r1(w.E * 0.05)}\\3c${col('#2A0A12')}\\t(${at},${at + 420},\\alpha${al(0.5)}\\blur22)\\fad(0,220)` });
        txt(2, s, e, w, { color: hot ? c.accent : c.text, tags: t + '\\fad(0,240)' });
      });
    }
  },
  // Small capitals around one enormous italic word.
  magazine({ pages, lang, L, c, txt, W, H, facts2, add, photo }) {
    for (const p of pages) {
      const [s, e] = p.show, key = p.words[p.key], before = p.words.slice(0, p.key), after = p.words.slice(p.key + 1);
      const b = L.box({ e: 0.62, w: 0.9, h: 0.36, hw: 0.42, y: 0.47 }), hero = L.single(key, b),
        // The small words are never wider than the page: one very long word makes them all a little smaller.
        z = Math.min(L.short * 0.078 * Math.min(1.2, L.size), W * 0.84 / Math.max(1, ...p.words.map((w) => widthOf(casing(w.w, 'upper', lang), facts2, 0.06))));
      const side = p.i % 2;
      // Its first letter, enormous, in the colour of the page.
      { const g = L.single({ w: [...key.w][0] || 'a', s, e }, { cx: W * (side ? 0.3 : 0.68), cy: H * 0.5, w: W * 1.25, h: H * 0.86, maxE: H }); txt(1, s, e, g, { color: photo ? c.text : mix(c.shade, c.text, 0.16), alpha: photo ? 0.86 : 0.1, move: [W * 0.04 * (side ? -1 : 1), H * 0.02, W * -0.04 * (side ? -1 : 1), H * -0.02], tags: '\\fad(260,160)' }); }
      const small = (words, y, right, dirn) => {
        // Small words in tidy rows, spaced wide.
        const rows = []; let r = [], u = 0; const max = W * 0.84 / z;
        for (const w of words) { const t = casing(w.w, 'upper', lang), wu = widthOf(t, facts2, 0.06); if (r.length && u + wu + 0.5 > max) { rows.push([r, u]); r = []; u = 0; } r.push({ ...w, t, u: wu }); u += wu + 0.5; }
        if (r.length) rows.push([r, u]);
        rows.forEach(([row, ru], ri) => { const S = z / facts2.em, yy = dirn < 0 ? y - (rows.length - 1 - ri) * z * 1.35 : y + ri * z * 1.35; let x = right ? W * 0.92 - (ru - 0.5) * z : W * 0.08; for (const w of inOrder(row.map((_, k) => k), row.map((w) => ({ text: w.t }))).map((k) => row[k])) { const at = Math.max(0, ms(w.s - s)), open = clamp((W * 0.96 - x - w.u * z) / Math.max(1, [...w.t].length) + z * 0.06, z * 0.06, z * 0.5); add(4, s, e, 'U', `{\\an4\\pos(${r1(x)},${r1(yy)})\\fs${r1(S)}\\fsp${r1(z * 0.06)}\\1c${col(c.text)}\\alpha&HFF&\\t(${at},${at + 40},\\alpha&H00&)\\fsp${r1(open)}\\t(${at},${at + 300},0.5,\\fsp${r1(z * 0.06)})\\fad(0,140)}${esc(w.t)}`); x += (w.u + 0.5) * z; } });
      };
      if (before.length) small(before, hero.inkTop - z * 0.95, side === 1, -1);
      if (after.length) small(after, hero.inkBot + z * 1.05, side === 0, 1);
      // The big word rises from behind an edge.
      const at = Math.max(0, ms(key.s - s) - 40), y1 = hero.inkBot + hero.E * 0.06;
      txt(3, s + at / 1000, e, hero, { color: c.accent, move: [0, hero.E * 0.75, 0, 0, 0, 230], tags: `\\clip(0,0,${W},${r1(y1)})\\fscx96\\t(0,900,0.4,\\fscx100)\\fad(0,140)` });
    }
  },
  // Letters start far apart and drift together.
  air({ pages, L, c, txt, W }) {
    for (const p of pages) {
      const b = L.box({ e: 0.34, h: 0.58, y: 0.53, yw: 0.52, w: 0.84 }), ws = L.block(p.words, b, { lead: 1.02, align: 'left', sp: -0.015 }), [s, e] = p.show;
      ws.forEach((w) => {
        const at = Math.max(0, ms(w.s - s) - 80), len = ms(e - s), n = Math.max(1, w.text.length),
          // The letters start apart and come together around the middle of the word, never past either edge.
          wide = w.sp + Math.min(w.E * 0.16, 2 * Math.max(0, Math.min(w.x0 - W * 0.025, W * 0.975 - w.x0 - w.w)) / n);
        const t = `\\fsp${r1(wide)}\\t(${at},${at + 900},0.35,\\fsp${r1(w.sp)})`;
        txt(1, s, e, w, { color: '#0E1C28', bord: w.E * 0.012, bcolor: '#0E1C28', tags: `\\alpha&HFF&\\blur16\\t(${at},${at + 500},\\alpha${al(0.55)})${t}\\fad(0,260)` });
        txt(2, s, e, w, { color: c.text, bord: w.E * 0.006, bcolor: c.text, move: [0, w.E * 0.1, 0, 0, at, at + 900], tags: `\\alpha&HFF&\\blur9\\t(${at},${at + 520},0.6,\\alpha&H00&\\blur0)${t}\\fad(0,260)` });
        void len;
      });
    }
  },
  // Words grow up from the row they stand on.
  bloom({ pages, L, c, txt, photo }) {
    for (const p of pages) {
      const b = L.box({ e: 0.33, h: 0.56, w: 0.86 }), ws = L.block(p.words, b, { lead: 1.02 }), [s, e] = p.show;
      ws.forEach((w, i) => {
        const from = Math.max(s, w.s - 0.05), hot = i === p.key, y1 = r1(w.base + w.E * 0.27), tilt = (i % 2 ? 1 : -1) * 7;
        if (photo) txt(1, from, e, w, { color: c.shade, blur: 12, bord: w.E * 0.07, bcolor: c.shade, tags: '\\fad(180,140)' });
        txt(2, from, e, w, { color: hot ? c.accent : c.text, move: [0, w.E * 0.95, 0, 0, 0, 230], tags: `\\clip(0,${r1(w.inkTop - w.E * 0.6)},5000,${y1})\\frz${tilt}\\fscy82\\t(60,330,0.5,\\frz0\\fscy100)\\t(330,520,\\fscy102)\\fad(0,140)` });
      });
    }
  },
  // Pen on ruled paper, sitting on the lines, with a red ring around the word that matters.
  diary({ pages, L, c, txt, W, H, shape }) {
    const r = ruled(W, H), font = L.font, xh = L.inkOf('d', font).top;
    for (const p of pages) {
      const x0 = r.margin * 1.35, b = { cx: x0 + (W * 0.92 - x0) / 2, cy: H * 0.45, w: W * 0.92 - x0, h: H * 0.72, maxE: L.short * 0.42 * L.size }, lead0 = r.pitch;
      // The size is worked out first, then every row is put on a printed line.
      const m = L.measure(p.words), tallest = Math.max(...m.map((w) => w.top)) - Math.min(...m.map((w) => w.bot)),
        ws = L.block(p.words, b, { lead: Math.max(0.86, tallest * 0.92), align: 'left', space: 0.9 }), [s, e] = p.show, E = ws[0].E, step = Math.max(1, Math.ceil(E * ws.lead / lead0 - (tallest > 1 || ws.lead > 1 ? 0.12 : 0.4)));
      const rows = ws[0].rows, firstLine = Math.max(1, Math.round((H * 0.45 - (rows - 1) * step * lead0 / 2 - r.first + xh * E / 2) / lead0));
      ws.forEach((w, i) => {
        const base = r.first + (firstLine + w.row * step) * lead0 - E * 0.02, q = L.place(w, w.x0, base, E), from = Math.max(s, w.s - 0.04), len = inkTime(clamp(ms(w.e - w.s), 140, 420), from, e, 110);
        txt(3, from, e, q, { color: c.text, bord: E * 0.013, bcolor: c.text, tags: wipe(q, 0, len, 0.35) + `\\frz${r1((rnd(p.i * 5 + i) - 0.5) * 3)}\\fad(0,110)` });
        if (i === p.key) {
          const cx = q.cx, cy = (q.inkTop + q.inkBot) / 2, rx = Math.min(q.w / 2 + E * 0.16, (W * 0.985 - cx) / 1.09), ry = (q.inkBot - q.inkTop) / 2 + E * 0.1, a = Math.min(e - 0.1, from + len / 1000 + 0.05), m = 26;
          for (let k = 0; k < m; k++) { const g = (v) => { const t = -2.3 + v / m * 6.9, z = 1 + v / m * 0.09; return [cx + Math.cos(t) * rx * z, cy + Math.sin(t) * ry * z]; }, [ax, ay] = g(k), [bx, by] = g(k + 1.15); shape(2, a + k * 0.011, e, stroke(ax, ay, bx, by, E * 0.036, 7, 0.04), c.accent, { alpha: 0.08, tags: '\\fad(0,110)' }); }
        }
      });
    }
  },
  // Every word on its own strip of tape, stuck down one after another.
  tape({ pages, L, c, txt, centred }) {
    for (const p of pages) {
      const b = L.box({ e: 0.3, h: 0.7, hw: 0.78, w: 0.8 }), ws = L.stack(p.words, b, { gap: 0.115, space: 1.9, perRow: 2, ignoreTails: true }), [s, e] = p.show;
      ws.forEach((w, i) => {
        const from = Math.max(s, w.s - 0.05), tilt = (rnd(p.i * 7 + i + 2) - 0.5) * 9, hot = i === p.key, sw = w.w + w.E * 0.5, sh = w.E * 1.12, cy = (w.inkTop + w.base) / 2, cx = clamp(w.cx, sw / 2 - w.E * 0.1, 1e5);
        // Torn ends.
        const pts = [[0, 0]]; const teeth = 7; pts.push([sw, 0]); for (let k = 1; k < teeth; k++) pts.push([sw - rnd(i * 31 + k) * w.E * 0.09, sh * k / teeth]); pts.push([sw, sh], [0, sh]); for (let k = teeth - 1; k > 0; k--) pts.push([rnd(i * 17 + k) * w.E * 0.09, sh * k / teeth]);
        const d = poly(pts), slap = `\\frz${r1(tilt * 2.4)}\\fscx135\\fscy135\\t(0,110,1.4,\\frz${r1(tilt)}\\fscx97\\fscy97)\\t(110,190,\\fscx100\\fscy100)\\fad(40,70)`;
        centred(3 + i * 3, from, e, d, '#000000', cx + w.E * 0.04, cy + w.E * 0.1, { alpha: 0.55, blur: w.E * 0.08, tags: slap });
        centred(4 + i * 3, from, e, d, hot ? c.accent : c.shade, cx, cy, { alpha: 0.02, tags: slap });
        txt(5 + i * 3, from, e, { ...w, cx }, { color: hot ? c.shade : c.text, tags: `\\org(${r1(cx)},${r1(cy)})` + slap });
      });
    }
  },
  // Slow joined-up ink, one word after another.
  letter({ pages, L, c, txt, photo, shape }) {
    for (const p of pages) {
      const b = L.box({ e: 0.32, h: 0.66, w: 0.86 }), ws = L.block(p.words, b, { lead: 1.46, space: 0.8, cap: 1.1 }), [s, e] = p.show;
      ws.forEach((w, i) => {
        const from = Math.max(s, w.s - 0.05), len = inkTime(clamp(ms(w.e - w.s) * 1.2, 260, 900), from, e, 240), hot = i === p.key;
        if (photo) txt(1, from, e, w, { color: c.shade, blur: 14, bord: w.E * 0.09, bcolor: c.shade, tags: wipe(w, 0, len, 0.7) + '\\fad(0,200)' });
        txt(2, from, e, w, { color: hot ? c.accent : c.text, bord: w.E * 0.014, bcolor: hot ? c.accent : c.text, tags: wipe(w, 0, len, 0.7) + '\\frz2\\fad(0,240)' });
        if (hot) { const y = w.base + w.E * 0.42, x0 = w.x0 - w.E * 0.1, x1 = w.x0 + w.w + w.E * 0.1, a = Math.min(e - 0.05, from + len / 1000); shape(2, a, e, stroke(x0, y + w.E * 0.05, x1, y - w.E * 0.08, w.E * 0.055, p.i + 4, 0.5), c.accent, { alpha: 0.15, tags: `\\clip(${r1(x0 - 9)},0,${r1(x0 - 9)},5000)\\t(0,320,\\clip(${r1(x0 - 9)},0,${r1(x1 + 9)},5000))\\fad(0,240)` }); }
      });
    }
  },
  // Chalk words at loose angles, rubbed on, with one in colour and underlined.
  chalk({ pages, L, c, txt, shape, W, H }) {
    for (const p of pages) {
      const b = L.box({ e: 0.36, h: 0.62, hw: 0.7, w: 0.86, y: 0.49 }), ws = L.stack(p.words, b, { gap: 0.05, space: 1.4, perRow: 2 }), [s, e] = p.show, colours = [c.text, '#FF9EB8', '#8FD3F2'];
      ws.forEach((w, i) => {
        const from = Math.max(s, w.s - 0.05), hot = i === p.key, tilt = (rnd(p.i * 3 + i * 5 + 1) - 0.5) * 9, len = inkTime(clamp(ms(w.e - w.s), 160, 420), from, e, 140), color = hot ? c.accent : (w.row + p.i) % 4 === 3 ? colours[1 + p.i % 2] : c.text;
        const dx = w.w > b.w * 0.8 ? 0 : (rnd(p.i + w.row * 3) - 0.5) * W * 0.03; // whole rows move, so two words never end up as one
        // The rubbed edge first, then the solid stroke on top with a rough outline.
        txt(2, from, e, w, { dx, color, blur: 7, bord: w.E * 0.02, bcolor: color, tags: `\\alpha${al(0.72)}\\frz${r1(tilt)}` + wipe(w, 0, len, 0.7) + '\\fad(0,140)' });
        txt(3, from, e, w, { dx, color, alpha: 0.06, bord: w.E * 0.007, bcolor: color, balpha: 0.4, blur: 1.1, tags: `\\frz${r1(tilt)}` + wipe(w, 0, len, 0.7) + '\\fad(0,140)' });
        txt(4, from, e, w, { dx: dx + w.E * 0.012, dy: -w.E * 0.012, color: c.shade, alpha: 1, bord: w.E * 0.004, bcolor: c.shade, balpha: 0.55, tags: `\\frz${r1(tilt)}` + wipe(w, 0, len, 0.7) + '\\fad(0,140)' });
        if (hot) { const y = w.base + w.E * 0.17, a = Math.min(e - 0.05, from + len / 1000), k = Math.tan(-tilt * Math.PI / 180) * w.w / 2; for (const o of [0, w.E * 0.075]) shape(3, a + o * 0.002, e, stroke(w.x0 + dx, y - k + o, w.x0 + w.w + dx, y + k + o * 0.6, w.E * 0.035, p.i * 4 + o, 0.8), c.accent, { alpha: 0.12, blur: 1.2, tags: '\\fad(80,140)' }); }
      });
    }
    void H;
  },
  // Glass tubes: dark until sung, then they flicker on and glow.
  neon({ pages, L, c, txt }) {
    for (const p of pages) {
      const b = L.box({ e: 0.36, h: 0.6, hw: 0.7, w: 0.82, ww: 0.8 }), ws = L.stack(p.words, b, { gap: 0.07, space: 0.9, perRow: 2 }), [s, e] = p.show;
      ws.forEach((w) => {
        const glow = w.row % 2 ? c.second : c.accent, core = mix(glow, '#FFFFFF', 0.82), on = w.s;
        txt(2, s, e, w, { color: mix(glow, '#000000', 0.62), alpha: 0.15, tags: '\\fad(80,80)' });
        const f = (a0) => `\\alpha&HFF&\\t(0,20,\\alpha${al(a0)})\\t(50,60,\\alpha${al(0.85)})\\t(100,110,\\alpha${al(a0)})\\t(140,150,\\alpha${al(0.7)})\\t(190,210,\\alpha${al(a0)})\\fad(0,90)`;
        txt(3, on, e, w, { color: glow, bord: w.E * 0.09, bcolor: glow, blur: w.E * 0.19, tags: f(0.3) });
        txt(4, on, e, w, { color: glow, bord: w.E * 0.022, bcolor: glow, blur: w.E * 0.035, tags: f(0.08) });
        txt(5, on, e, w, { color: core, blur: 0.8, tags: f(0) });
      });
    }
  },
  // Chrome letters rush up from the horizon.
  drive({ pages, L, c, txt, W, H }) {
    for (const p of pages) {
      const b = L.box({ e: 0.32, y: 0.3, yw: 0.36, h: 0.4, hw: 0.5, w: 0.9 }), ws = L.stack(p.words, b, { gap: 0.03, space: 0.8 }), [s, e] = p.show;
      const hx = W / 2, hy = H * (L.tall ? 0.63 : 0.66);
      ws.forEach((w) => {
        const from = Math.max(s, w.s - 0.08), move = [(hx - w.cx) * 0.85, (hy - w.yc) * 0.85, 0, 0, 0, 190], go = `\\fscx20\\fscy20\\t(0,190,\\fscx104\\fscy104)\\t(190,300,\\fscx100\\fscy100)\\fad(30,110)`;
        txt(6, from, e, w, { color: c.accent, bord: w.E * 0.07, bcolor: c.accent, blur: w.E * 0.12, move, tags: `\\alpha${al(0.4)}` + go });
        for (let k = 4; k > 0; k--) txt(7, from, e, w, { color: mix(c.accent, '#2B0A5A', k / 5), dx: k * w.E * 0.011, dy: k * w.E * 0.014, bord: w.E * 0.02, bcolor: mix(c.accent, '#2B0A5A', k / 5), move, tags: go });
        txt(8, from, e, w, { color: c.text, bord: w.E * 0.02, bcolor: '#FFFFFF', move, tags: go });
        // Chrome: bands of colour cut out of the same letters once they have landed.
        const n = 9, top = w.inkTop, hgt = w.base - w.inkTop; for (let k = 0; k < n; k++) { const v = k / (n - 1), color = v < 0.5 ? mix('#FFFFFF', c.second, v * 2) : mix('#7A1FA8', c.text, (v - 0.5) * 2); txt(9, from + 0.3, e, w, { color, tags: `\\clip(0,${r1(top + hgt * k / n - (k ? 0 : 40))},${W},${r1(top + hgt * (k + 1) / n + (k === n - 1 ? 60 : 0.4))})\\fad(80,110)` }); }
      });
    }
  },
  // Red and blue ghosts pull away from the word, then snap back.
  glitch({ pages, L, c, txt, W }) {
    for (const p of pages) {
      const b = L.box({ e: 0.62, h: 0.64, hw: 0.74, w: 0.9 }), ws = L.stack(p.words, b, { gap: 0.03, space: 0.8, perRow: 3 }), [s, e] = p.show;
      ws.forEach((w, i) => {
        const from = Math.max(s, w.s - 0.03), cutsAt = [];
        for (let k = 0; k < 5; k++) cutsAt.push([from + k * 0.034, from + (k + 1) * 0.034, 1 - k * 0.17]);
        let t = from + 0.17, n = 0;
        while (t < e) { const calm = 0.35 + rnd(p.i * 11 + i * 3 + n) * 0.7; cutsAt.push([t, Math.min(e, t + calm), 0]); t += calm; if (t < e) cutsAt.push([t, Math.min(e, t + 0.034), 0.5], [t + 0.034, Math.min(e, t + 0.068), 0.8]); t += 0.068; n++; }
        cutsAt.forEach(([a, z, k], q) => {
          if (z <= a) return;
          const g = (o) => (rnd(p.i * 23 + i * 7 + q * 3 + o) - 0.5) * 2, off = w.E * (0.018 + k * 0.07), jx = k * g(1) * w.E * 0.18, jy = k * g(2) * w.E * 0.04, slice = k > 0.4;
          txt(3, a, z, w, { color: c.accent, dx: jx - off, dy: jy + off * 0.2, tags: `\\1a${al(0.1)}` });
          txt(4, a, z, w, { color: c.second, dx: jx + off, dy: jy - off * 0.2, tags: `\\1a${al(0.35)}` });
          if (!slice) { txt(5, a, z, w, { color: c.text, dx: jx, dy: jy }); return; }
          const y = w.inkTop + (w.base - w.inkTop) * (0.25 + rnd(q + i) * 0.45);
          txt(5, a, z, w, { color: c.text, dx: jx, dy: jy, tags: `\\clip(0,0,${W},${r1(y)})` });
          txt(5, a, z, w, { color: c.text, dx: jx + g(4) * w.E * 0.22, dy: jy, tags: `\\clip(0,${r1(y)},${W},9999)` });
        });
      });
    }
  },
  // The sung word in the middle, its outline repeating away above and below.
  echo({ pages, L, c, txt, H }) {
    for (const p of pages) p.words.forEach((q, i) => {
      const w = L.single(q, L.box({ e: 0.5, w: 0.92, h: 0.4, hw: 0.4, y: 0.49 })), s = Math.max(p.show[0], q.s - 0.03), e = i < p.words.length - 1 ? Math.max(s + 0.1, p.words[i + 1].s - 0.03) : p.show[1];
      const step = Math.max((w.inkBot - w.inkTop) * 0.8, w.E * 0.62), n = Math.min(7, Math.ceil(H / 2 / step) + 1);
      for (let k = n; k > 0; k--) for (const d of [-1, 1]) {
        const at = k * 26, y = d * k * step;
        txt(2, s, e, w, { dy: y, color: mix(c.accent, c.second, d < 0 ? 0.5 + k / n / 2 : 0.5 - k / n / 2), move: [0, -d * step, 0, 0, at, at + 150], bord: Math.max(2, w.E * 0.012), bcolor: mix(c.accent, c.second, d < 0 ? Math.min(1, 0.45 + k * 0.14) : Math.max(0, 0.45 - k * 0.14)), tags: `\\1a&HFF&\\3a&HFF&\\t(${at},${at + 60},\\3a${al(Math.min(0.88, 0.08 + k * 0.115))})\\t(${at + 150},${Math.max(at + 400, ms(e - s))},\\fscx${100 + k * 2}\\fscy${100 + k * 2})` });
      }
      txt(4, s, e, w, { color: '#05020F', bord: w.E * 0.02, bcolor: '#05020F', blur: 20, tags: `\\alpha${al(0.25)}` });
      txt(5, s, e, w, { color: c.text, tags: pop(0, 80, 107, 190) });
    });
  },
  // Letters typed one by one with a block at the end.
  camcorder({ pages, L, c, txt, shape }) {
    for (const p of pages) {
      const b = L.box({ e: 0.33, h: 0.56, hw: 0.6, w: 0.84, y: 0.5 }), ws = L.block(p.words, b, { lead: 0.8, align: 'left', space: 0.8 }), [s, e] = p.show;
      ws.forEach((w, i) => {
        const from = Math.max(s, w.s - 0.02), n = [...w.text].length, per = clamp((w.e - w.s) / n * 0.8, 0.02, 0.07), type = (extra) => [...w.text].map((ch, k) => `{\\alpha&HFF&\\t(${ms(k * per)},${ms(k * per) + 1},\\alpha${al(extra)})}${esc(ch)}`).join('');
        txt(2, from, e, w, { color: '#FF3B6B', dx: -w.E * 0.018, blur: 1.5, raw: type(0.35) });
        txt(2, from, e, w, { color: '#3BE0FF', dx: w.E * 0.018, blur: 1.5, raw: type(0.35) });
        txt(3, from, e, w, { color: c.text, raw: type(0) });
        const u = w.w / n, stop = i < ws.length - 1 ? Math.max(from + 0.05, ws[i + 1].s - 0.02) : e;
        for (let k = 0; k <= n; k++) { const a = from + k * per, z = k < n ? from + (k + 1) * per : stop; if (z > a && a < stop) shape(3, a, Math.min(z, stop), rect(w.x0 + k * u + w.E * 0.03, w.base - w.E * 0.6, w.E * 0.32, w.E * 0.62), c.text, { alpha: 0.1 }); }
      });
    }
  },
  // Fat letters with four stripes falling behind them.
  seventies({ pages, L, c, txt }) {
    const stripes = ['#5A1F12', c.second, c.accent, '#8E2F16'];
    for (const p of pages) {
      const b = L.box({ e: 0.38, h: 0.5, y: 0.365, yw: 0.43, w: 0.8 }), ws = L.block(p.words, b, { lead: 1.12 }), [s, e] = p.show;
      ws.forEach((w, i) => {
        const from = Math.max(s, w.s - 0.05), org = `\\org(${r1(b.cx)},${r1(b.cy)})\\frz5`;
        for (let k = stripes.length; k > 0; k--) { const d = k * w.E * 0.034, at = 60 + k * 28; txt(2 + (4 - k), from, e, w, { color: stripes[k - 1], dx: d, dy: d, bord: w.E * 0.018, bcolor: stripes[k - 1], move: [-d, -d, 0, 0, at, at + 130], tags: org + pop(0, 40, 112, 240) + '\\fad(0,90)' }); }
        txt(8, from, e, w, { color: c.text, bord: w.E * 0.018, bcolor: '#5A1F12', tags: org + pop(0, 40, 112, 240) + '\\fad(0,90)' });
        void i;
      });
    }
  },
  // Typewriter letters that never land quite straight, over worn film.
  film({ pages, L, c, txt }) {
    for (const p of pages) {
      const b = L.box({ e: 0.3, h: 0.62, w: 0.86, y: 0.48 }), ws = L.block(p.words, b, { lead: 1.14, space: 0.95 }), [s, e] = p.show;
      ws.forEach((w, i) => {
        const from = Math.max(s, w.s - 0.02), n = [...w.text].length, per = clamp((w.e - w.s) / n * 0.8, 0.02, 0.08);
        const type = [...w.text].map((ch, k) => `{\\alpha&HFF&\\frz${r1((rnd(p.i * 31 + i * 7 + k) - 0.5) * 7)}\\t(${ms(k * per)},${ms(k * per) + 1},\\alpha&H00&)}${esc(ch)}`).join('');
        // The picture weaves a little in the gate: the word shifts by a pixel or two every few frames.
        txt(2, from, e, w, { color: '#000000', dx: 4, dy: 7, blur: 7, bord: w.E * 0.03, bcolor: '#000000', raw: type, tags: '\\fad(0,90)' });
        for (let t = from, k = 0; t < e; t += 0.1, k++) { const q = ms(t - from), raw = [...w.text].map((ch, z) => { const on = ms(z * per); return `{\\alpha${on <= q ? '&H00&' : '&HFF&'}\\frz${r1((rnd(p.i * 31 + i * 7 + z) - 0.5) * 7)}${on > q && on < q + 100 ? `\\t(${on - q},${on - q + 1},\\alpha&H00&)` : ''}}${esc(ch)}`; }).join(''); txt(3, t, Math.min(e, t + 0.1), w, { color: c.text, dx: (rnd(k * 3 + i) - 0.5) * 4, dy: (rnd(k * 5) - 0.5) * 5, blur: 0.9, bord: w.E * 0.006, bcolor: c.text, raw }); }
      });
    }
  },
  // Game letters that jump up into place like blocks, each row in its own colour. They come from below, where nothing
  // is sung yet, so a word never covers the row above it.
  arcade({ pages, L, c, txt }) {
    for (const p of pages) {
      const b = L.box({ e: 0.3, h: 0.6, hw: 0.56, y: 0.46, yw: 0.48, w: 0.9 }), ws = L.stack(p.words, b, { gap: 0.045, space: 0.6, perRow: 2 }), [s, e] = p.show, colours = [c.text, c.second, '#7CFF6B', c.accent];
      ws.forEach((w, i) => {
        const from = Math.max(s, w.s - 0.03), u = w.E / 8, color = i === p.key ? '#FFFFFF' : colours[(w.row + p.i) % 4], hop = [[0, -0.45], [0.05, -0.2], [0.1, 0.04], [0.15, 0.08], [0.2, 0]];
        hop.forEach(([t, k], q) => {
          const a = from + t, z = q < hop.length - 1 ? from + hop[q + 1][0] : e, dy = -k * w.E;
          for (let d = 3; d > 0; d--) txt(3, a, z, w, { color: mix(i === p.key ? c.accent : color, '#0B0B2E', 0.35 + d * 0.13), dx: d * u * 0.5, dy: dy + d * u * 0.5 });
          txt(4, a, z, w, { color, dy });
        });
      });
    }
  },
};
const ctxDur = (pages, p) => p.show[1] + 4;

// ---------------------------------------------------------------- the background

const ff = (hex) => '0x' + String(hex).replace('#', '');
const even = (n) => Math.max(2, Math.round(n / 2) * 2);
/** One still picture held for the whole video (worked out once, so it costs almost nothing). */
const HOLD = `loop=loop=-1:size=1:start=0,setpts=N/${FPS}/TB,fps=${FPS}`;
/** Darkens or tints a picture toward one colour, so words stay readable over any photo. */
function washFilter(photo, dim) {
  const a = clamp(dim, 0, 0.92), n = (i) => parseInt(photo.wash.slice(i, i + 2), 16), f = (v) => `val*${r2(1 - a)}+${r2(v * a)}`;
  return `${photo.grey ? 'hue=s=0,' : ''}format=gbrp,lutrgb=r='${f(n(1))}':g='${f(n(3))}':b='${f(n(5))}'`;
}
const r2 = (n) => Math.round(n * 100) / 100;

/**
 * The background as ffmpeg inputs and a filter chain that ends in [bg]. w and h are the size of the file
 * being made (small for a preview); every texture is scaled with it so a preview looks like the video.
 * `from` is the first frame wanted: a long video is made in several parts at once, and each part must look
 * exactly as if it had been drawn from the start.
 */
function background(plan, { w, h, firstInput = 0, seconds, from = 0 }) {
  const T = from ? `(t+${r3(from / FPS)})` : 't', skip = from ? `,trim=start_frame=${from},setpts=PTS-STARTPTS` : '';
  const t = plan.tpl, spec = t.bg, bg = plan.background, k = w / plan.W, inputs = [], parts = [], base = bg.base || spec.base;
  const lw = even(Math.max(180, w / 4)), lh = even(lw * h / w);
  let last;
  const media = bg.kind === 'image' || bg.kind === 'video';
  if (media) {
    const fit = (z) => `scale=${even(w * z)}:${even(h * z)}:force_original_aspect_ratio=increase:flags=bicubic,crop=${even(w * z)}:${even(h * z)},setsar=1`;
    const wash = washFilter({ ...t.photo, wash: bg.wash || t.photo.wash }, bg.dim);
    if (bg.kind === 'video') {
      inputs.push(['-stream_loop', '-1', '-i', bg.file]);
      parts.push(`[${firstInput}:v]fps=${FPS}${skip},${fit(1)},${wash}[b0]`);
      last = 'b0';
    } else {
      // Each picture is fitted once, then it is held and slowly pushed in or out.
      const until = Math.ceil((plan.duration || seconds) * FPS), last1 = from / FPS + seconds;
      const every = (bg.shots && bg.shots.length ? bg.shots : [{ file: bg.file, from: 0, to: plan.duration || seconds }]).map((s, i, all) => ({ file: s.file, i, a: Math.round(s.from * FPS), b: i < all.length - 1 ? Math.round(s.to * FPS) : until }));
      const shots = every.filter((s) => s.b > from && s.a < last1 * FPS);
      const files = [...new Set(shots.map((s) => s.file))];
      files.forEach((f) => inputs.push(['-i', f]));
      const uses = files.map((f) => shots.filter((s) => s.file === f).length);
      files.forEach((f, i) => { const n = uses[i]; parts.push(`[${firstInput + i}:v]${fit(1)},${wash},format=yuv420p,trim=end_frame=1${n > 1 ? `,split=${n}${[...Array(n)].map((_, j) => `[s${i}_${j}]`).join('')}` : `[s${i}_0]`}`); });
      const seen = files.map(() => 0);
      shots.forEach((s, i) => {
        const fi = files.indexOf(s.file), n = Math.max(1, s.b - s.a), off = Math.max(0, from - s.a), on = off ? `(on+${off})` : 'on';
        // How far in: 0 is the whole picture. One picture for the whole video breathes in and out; a series pushes in, then out.
        const z = every.length === 1 ? `(0.045*(1-cos(${on}/170)))` : s.i % 2 ? `(0.08*(1-${on}/${n}))` : `(0.08*${on}/${n})`;
        // perspective places the corners between pixels, so a slow push stays smooth.
        parts.push(`[s${fi}_${seen[fi]++}]loop=loop=-1:size=1:start=0,setpts=N/${FPS}/TB,fps=${FPS},trim=end_frame=${n - off},perspective=x0='W*${z}':y0='H*${z}':x1='W*(1-${z})':y1='H*${z}':x2='W*${z}':y2='H*(1-${z})':x3='W*(1-${z})':y3='H*(1-${z})':interpolation=linear:sense=source:eval=frame,setsar=1[shot${i}]`);
      });
      if (shots.length > 1) parts.push(`${shots.map((_, i) => `[shot${i}]`).join('')}concat=n=${shots.length}:v=1:a=0[b0]`); else parts.push('[shot0]null[b0]');
      last = 'b0';
    }
  } else {
    // Soft colour, made small and enlarged: the enlarging is what makes it smooth.
    const [c0, c1] = bg.kind === 'solid' ? [mixUp(bg.color, 0.08), mixUp(bg.color, -0.1)] : base;
    const line = spec.vertical ? `x0=${lw / 2}:y0=0:x1=${lw / 2}:y1=${Math.round(lh * 0.66)}` : `x0=0:y0=0:x1=${lw}:y1=${lh}`;
    parts.push(`gradients=seed=7:s=${lw}x${lh}:r=${FPS}:c0=${ff(c0)}:c1=${ff(c1)}:${line}:nb_colors=2:speed=${spec.vertical || spec.kind === 'flat' ? '0.00001' : '0.004'}:type=linear${spec.vertical || spec.kind === 'flat' ? '' : skip},format=gbrp[b0]`);
    last = 'b0';
    if (spec.kind === 'blobs') {
      const list = bg.kind === 'solid' ? spec.blobs.map((x, i) => mixUp(bg.color, i % 2 ? -0.35 : 0.22)) : spec.blobs, n = list.length;
      parts.push(`color=c=black:s=128x128:r=1:d=1,format=gray,geq=lum='255*pow(max(0,1-hypot(X-63.5,Y-63.5)/64),1.4)',${HOLD}${n > 1 ? `,split=${n}` : ''}${list.map((_, i) => `[m${i}]`).join('')}`);
      list.forEach((color, i) => {
        const d = even(Math.max(lw, lh) * (0.72 + rnd(i + 1) * 0.42)), px = (0.12 + 0.76 * rnd(i * 3 + 2)).toFixed(2), py = ((i + 0.5) / n).toFixed(2), sx = (0.13 + rnd(i + 7) * 0.12).toFixed(3), sy = (0.1 + rnd(i + 11) * 0.12).toFixed(3), wx = (0.35 + rnd(i + 5) * 0.4).toFixed(2), wy = (0.3 + rnd(i + 6) * 0.4).toFixed(2);
        parts.push(`color=c=${ff(color)}:s=128x128:r=${FPS},format=gbrp[c${i}]`, `[c${i}][m${i}]alphamerge,scale=${d}:${d}[g${i}]`);
        parts.push(`[${last}][g${i}]overlay=x='W*(${px}+${sx}*sin(${T}*${wx}+${i}))-w/2':y='H*(${py}+${sy}*cos(${T}*${wy}+${i * 2}))-h/2':format=gbrp:shortest=0[b${i + 1}]`);
        last = 'b' + (i + 1);
      });
    }
  }
  // Light falling off at the edges (made small too), then up to full size.
  const flick = spec.flicker ? `,eq=brightness='${spec.flicker}*sin(${T}*37)*sin(${T}*11.3)':eval=frame` : '';
  const vig = spec.vignette > 0 ? `vignette=angle=${r2(spec.vignette * 0.85)}` : 'null';
  parts.push(media ? `[${last}]format=yuv420p,${vig}${flick}[v0]` : `[${last}]format=yuv444p,${vig}${flick},scale=${w}:${h}:flags=bicubic,format=yuv420p[v0]`);
  last = 'v0';
  const over = (name, src) => { parts.push(`${src},${HOLD}[t${name}]`, `[${last}][t${name}]overlay=format=yuv420:shortest=0[o${name}]`); last = 'o' + name; };
  const still = (s = 1) => `color=c=black:s=${even(w * s)}x${even(h * s)}:r=1:d=1,format=yuva420p`;
  if (spec.brick) {
    // A brick wall: every brick a little lighter or darker, dark lines of mortar between them.
    const bw = r2(172 * k), bh = r2(66 * k), row = `floor(Y/${bh})`, X = `(X+mod(${row},2)*${r2(bw / 2)})`, id = `(floor(${X}/${bw})*12.9898+${row}*78.233)`;
    over('brick', `${still()},geq=lum=0:cb=128:cr=128:a='if(lt(mod(${X},${bw}),${r2(7 * k)})+lt(mod(Y,${bh}),${r2(7 * k)}),190,60+85*abs(sin(${id}*43.7))+18*random(1))',gblur=sigma=${r2(1.3 * k)}:planes=8`);
  }
  if (spec.halftone) {
    const p = r2(27 * k); // dots grow toward the bottom corner
    over('dots', `color=c=${ff(spec.halftone)}:s=${w}x${h}:r=1:d=1,format=yuva420p,geq=lum='p(X,Y)':cb='p(X,Y)':cr='p(X,Y)':a='255*clip((${p}*0.62*pow(clip((X/W*0.35+Y/H)-0.35,0,1),0.8)-hypot(mod((X+Y)*0.7071,${p})-${r2(p / 2)},mod((X-Y)*0.7071+9999*${p},${p})-${r2(p / 2)}))*${r2(0.9 / k)}+0.5,0,1)*0.55'`);
  }
  if (spec.paper) over('paper', `${still(0.5)},geq=lum=0:cb=128:cr=128:a='${r2(46 * spec.paper)}*random(1)',gblur=sigma=${r2(1.1)}:planes=8,scale=${w}:${h}`);
  if (spec.chalk) over('chalk', `color=c=white:s=${even(w / 3)}x${even(h / 3)}:r=1:d=1,format=yuva420p,geq=lum=235:cb=128:cr=128:a='${r2(190 * spec.chalk)}*random(1)',gblur=sigma=${r2(w / 14)}:sigmaV=${r2(w / 90)}:planes=8,rotate=-0.35:ow=iw:oh=ih:c=white@0.2,gblur=sigma=${r2(w / 60)}:planes=8,lutyuv=a='clip((val-${Math.round(80 * spec.chalk)})*1.1,0,60)',scale=${w}:${h}:flags=bicubic`);
  if (spec.scan) over('scan', `${still()},geq=lum=0:cb=128:cr=128:a='if(lt(mod(Y,${r2(Math.max(3, 6 * k))}),${r2(Math.max(1, 2.4 * k))}),${Math.round(255 * spec.scan)},0)'`);
  parts.push(`[${last}]${spec.grain ? `noise=c0s=${spec.grain}:c0f=t+u` : 'null'}[bg]`);
  return { inputs, graph: parts };
}
const r3 = (n) => Math.round(n * 1000) / 1000;
const mixUp = (hex, k) => mix(hex, k > 0 ? '#FFFFFF' : '#000000', Math.abs(k));

/** What the page needs to show the cards. */
const templateList = () => TEMPLATES.map((t) => ({ id: t.id, name: t.name, group: t.group, hint: t.hint, colours: { text: t.colours.text, accent: t.colours.accent }, photo: t.photo.amount }));

module.exports = { TEMPLATES, GROUPS, OLD_STYLES, templateOf, templateList, keyWord, pagesOf, makeLayout, buildAss, SOFT, background, casing, letterWidth, widthOf, inkOf, DRAW, SCENERY };
