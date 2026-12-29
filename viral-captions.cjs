'use strict';
// Captions v2: word-level animated captions as an ASS subtitle file (rendered by ffmpeg's libass,
// local and free). Styles: pop, bounce, karaoke highlight, typewriter, plus keyword colour and size
// pops on emphasis words, optional emoji, profanity masking, and safe zones so text never sits under
// the TikTok, Reels or Shorts buttons and caption area.
//
// Where the options came from: the set of caption options (soften, glow, shadow offset, echo, stretch, invert,
// the in / hold / out effects and a few font names) was first modelled on Flowstage's public options, and the first
// version of the maths was read from their website code. In December 2026 that effect maths was replaced with
// LimeSauce's own. The option names stay, so saved clips and styles still load.

// Safe zones as fractions of a 9:16 frame (top bar, bottom caption/UI area, right-side buttons).
// Sources: TikTok 1080x1920 keep-clear 240 px top, 660 px bottom, ~120 px right (storycut.com, anglr.co safe-zone
// tools); Reels keep 210 px top and 310 px bottom clear (Instagram safe-zone guidance); Shorts similar to Reels
// with the title and channel row at the bottom (about 20 percent).
const SAFE = {
  tiktok: { top: 0.125, bottom: 0.34, right: 0.11, left: 0.055 },
  reels: { top: 0.11, bottom: 0.17, right: 0.12, left: 0.04 },
  shorts: { top: 0.10, bottom: 0.20, right: 0.13, left: 0.05 },
};
// A wide or square picture has no phone buttons over it: only the edges stay free. The Editor uses this one.
SAFE.wide = { top: 0.06, bottom: 0.05, right: 0.06, left: 0.06 };
SAFE.all = Object.fromEntries(['top', 'bottom', 'right', 'left'].map(k => [k, Math.max(...['tiktok', 'reels', 'shorts'].map(p => SAFE[p][k]))]));

const PROFANE = ['fuck', 'shit', 'bitch', 'nigga', 'nigger', 'pussy', 'dick', 'cunt', 'motherfucker', 'asshole', 'hoe'];
const EMOJI = { money: '💰', cash: '💵', fire: '🔥', love: '❤️', heart: '❤️', crazy: '🤯', insane: '🤯', laugh: '😂', funny: '😂', time: '⏰', music: '🎵', song: '🎵', beat: '🥁', win: '🏆', rich: '💰', million: '💰', idea: '💡', think: '🤔', dead: '💀', eyes: '👀', rocket: '🚀', grow: '📈', growth: '📈' };
// libass in our ffmpeg build draws emoji from Segoe UI Emoji as one-colour outline glyphs (checked on a real
// render, docs/evolve/viral-edit-proof/emoji-check.jpg), never in full colour. So each emoji gets the tint of
// its usual colour; the option stays off in every built-in style.
const EMOJI_TINT = { '💰': '#3DDC84', '💵': '#3DDC84', '🔥': '#FF8A00', '❤️': '#FF3B47', '🤯': '#FFB000', '😂': '#FFD400', '⏰': '#FF3B47', '🎵': '#4FC3F7', '🥁': '#FFB000', '🏆': '#FFD400', '💡': '#FFD400', '🤔': '#FFD400', '💀': '#FFFFFF', '👀': '#FFFFFF', '🚀': '#FF8A00', '📈': '#3DDC84' };

const assColor = (hex, alpha = 0) => { const h = String(hex || '#FFFFFF').replace('#', '').padEnd(6, 'F'); return `&H${alpha.toString(16).padStart(2, '0').toUpperCase()}${h.slice(4, 6)}${h.slice(2, 4)}${h.slice(0, 2)}`.toUpperCase(); };
const ts = (t) => { t = Math.max(0, t); const h = Math.floor(t / 3600), m = Math.floor(t % 3600 / 60), s = t % 60; return `${h}:${String(m).padStart(2, '0')}:${s.toFixed(2).padStart(5, '0')}`; };
const esc = (s) => String(s).replace(/\\/g, '').replace(/[{}]/g, '').replace(/\n/g, ' ');

/** Mask every letter after the first (used when a word is masked by hand in the caption editor). */
function maskAll(w) { return String(w).replace(/[a-z]/gi, (c, i) => (i === 0 ? c : '*')); }

function maskWord(w) { const lc = w.toLowerCase().replace(/[^a-z]/g, ''); return PROFANE.some(p => lc.startsWith(p)) ? w.replace(/[a-z]/gi, (c, i) => (i === 0 ? c : '*')) : w; }

// Three short names for Windows fonts, so a style does not have to know a file name.
const FONTS = { heavy: 'Impact', bookish: 'Georgia', handwritten: 'Segoe Script' };
// Names older saved clips and styles may hold. They open as the short name beside them.
const OLD_FONT_NAMES = { 'brat-sans': 'heavy', brat: 'heavy', 'narrow-serif': 'bookish', serif: 'bookish', magicsing: 'handwritten', 'magic-sing': 'handwritten', script: 'handwritten' };
/** The real font family for a font option: a short name, an older name, or a family as it is. */
const fontFamily = (name) => (Object.hasOwn(OLD_FONT_NAMES, name) ? FONTS[OLD_FONT_NAMES[name]] : Object.hasOwn(FONTS, name) ? FONTS[name] : name);

// ---------- effect maths ----------
// Everything here is measured against the height of the letters (size, in caption pixels) and not in fixed pixels,
// so a style looks the same on a small preview, a phone video and a 4K export.
const within = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const numOr = (v, d) => (v != null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : d);
const r1 = (v) => Math.round(v * 10) / 10;
/** Follows v while it is small, then bends so it never passes the limit. No hard stop, so a slider always does something. */
const bend = (v, limit) => v / Math.sqrt(1 + (v / limit) ** 2);

const EFFECTS = {
  /** Soft edges, 0 to 10. A bold stem is about a ninth of the letter height; blurring by a fifth of a stem (1/45) still
   *  leaves a solid middle, so that is the most. The power makes the first steps gentle. */
  soften: (n, size) => (size / 45) * (within(n, 0, 10) / 10) ** 1.5,
  /** Halo, 0 to 30: how far the light reaches. At most three tenths of the letter height, about the gap to the next row. */
  halo: (n, size) => size * 0.3 * (within(n, 0, 30) / 30) ** 0.75,
  /** Halo strength, 0 to 100 percent, as see-through 0 (solid) to 1. Blur spreads the light thin, so the middle of the
   *  slider is lifted: half way shows three quarters of the light. */
  haloClear: (pct) => (1 - within(pct, 0, 100) / 100) ** 2,
  /** Shadow offset in pixels. Past about a third of the letter height a shadow reads as a second copy of the word. */
  shadow: (px, size) => bend(px, size * 0.35),
  /** Melted edge, 0 to 10: a thick soft rim that joins neighbouring letters. Letters sit about a tenth of their height
   *  apart, so a rim of 3 to 10 percent goes from touching to fully joined. */
  melt: (n, size) => { const k = within(n, 0, 10) / 10; return { rim: size * (0.03 + 0.07 * k), blur: size * (0.015 + 0.035 * k) }; },
  /** Taller letters for a poster look. A tall picture has the room (1.8 times on 9:16), a wide one does not (1.25 times),
   *  and two rows never take more than 42 percent of the picture. A row is 1.2 letter heights. */
  stretch: (W, H, sizeFrac) => Math.max(1, Math.min(1 + 0.45 * Math.min(H / W, 16 / 9), 0.42 / (2.4 * sizeFrac))),
  /**
   * Echo: one to three copies that step away behind the words, each a bit over half as strong as the one before, like
   * a sound dying away. More strength also means more copies. With no direction set they step down. All of it stays
   * within eight tenths of a letter height: far enough to read as the same words again, never off the picture.
   * Size (100 = same as the words) pushes the steps apart and thickens each copy: a thicker edge, not bigger letters,
   * because bigger letters would break the line in another place than the words in front.
   */
  echo: (E, size) => {
    const p = within(numOr(E.opacity, 0), 0, 100) / 100;
    if (p <= 0) return [];
    const extra = within((numOr(E.scale, 130) - 100) / 100, 0, 2), n = 1 + Math.round(2 * p);
    let x = numOr(E.x, 0), y = numOr(E.y, 0);
    if (!x && !y) y = size * (0.6 + 0.15 * extra);
    const far = Math.hypot(x, y), k = bend(far, size * 0.8) / far, soft = bend(Math.max(0, numOr(E.blur, 0)), size * 0.2);
    return Array.from({ length: n }, (_, i) => ({ x: (x * k * (i + 1)) / n, y: (y * k * (i + 1)) / n, rim: size * 0.008 * extra * (i + 1), blur: (soft * (i + 1)) / n, shows: p * 0.8 * 0.55 ** i }));
  },
  /**
   * In, settle and out times in milliseconds for a line that is up for len seconds. Without a choice: in over a tenth of
   * a second (feels instant), out over a fifth. In takes at most 30 percent of the line and settle and out 20 each, so
   * the words stand still for most of their time. A line under a third of a second just appears and stops: fading such
   * short lines would blink more than three times a second.
   */
  times: (A, len) => {
    const ms = len * 1000;
    return { a: len < 0.34 ? 0 : Math.min(Math.max(0, numOr(A.a, 100)), ms * 0.3), d: Math.min(Math.max(0, numOr(A.d, 0)), ms * 0.2), r: len < 0.34 ? 0 : Math.min(Math.max(0, numOr(A.r, 200)), ms * 0.2) };
  },
  /** Size a line starts from (and goes back to). 118 percent still fits: a full line uses 92 percent of the safe width. */
  startSize: { scale: 0.86, upscale: 0.7, downscale: 1.18 },
  /** Flicker: soft dips, one every 0.9 seconds at the least and 0.4 at the most. The change to the next line blinks too, so
   *  dips and line changes together stay under WCAG's limit of three flashes a second (dipsFit). A dip leaves 65 to 35 percent of the text showing, so it can be read all the way through. */
  flicker: (k) => ({ every: 0.9 - 0.5 * k, dim: 0.35 + 0.3 * k }),
  /** Most dips a line of len seconds has room for, once its own change to the next line is counted. */
  dipsFit: (len) => Math.max(0, Math.floor(len / 0.37) - 1),
  /** Seconds each typeface stays: 0.62 down to 0.34, about the time it takes to read one word, and under three a second. */
  faceEvery: (k) => 0.62 - 0.28 * k,
  /** A smooth hill: 0 at both ends and 1 in the middle, turned over every other time. */
  hill: (t, half) => { const n = Math.floor(t / half + 1e-9), u = t / half - n; return (n % 2 ? -1 : 1) * 4 * u * (1 - u); },
  /** Drift at t seconds into the line. float: slow rise and fall, 1.1 seconds each way, calm like breathing.
   *  sinuous: side to side with a smaller up and down, kept inside 2 percent of the width so no letter leaves the frame. */
  drift: (kind, k, size, W, t) => (kind === 'float'
    ? { x: 0, y: -size * (0.05 + 0.13 * k) * EFFECTS.hill(t, 1.1) }
    : { x: Math.min(W * 0.02, size * (0.06 + 0.12 * k)) * EFFECTS.hill(t, 0.8), y: size * (0.02 + 0.05 * k) * EFFECTS.hill(t, 1.2) }),
  /** Seconds between the points of a drift; the text moves in a straight line from one to the next. */
  driftStep: { float: 0.275, sinuous: 0.2 },
};
// Typefaces the font change effect goes through after the style's own: four bundled fonts that look nothing alike.
// The two numbers are letter widths as in FONT_EM; a wider face is set smaller so the line keeps its width.
const FACES = [['Bebas Neue', 0.262, 0.262], ['Abril Fatface', 0.427, 0.340], ['Righteous', 0.454, 0.382], ['Permanent Marker', 0.423, 0.356]];

// Contrast between two colours by the WCAG formula, 1 to 21. Large text needs 3.
const light = (hex) => { const h = String(hex).replace('#', ''); const [r, g, b] = [0, 2, 4].map(i => { const v = parseInt(h.slice(i, i + 2), 16) / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a, b) => { const [hi, lo] = [light(a), light(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
/** The same colour, made darker or lighter only as far as needed to read on this background. */
function readableOn(hex, back) {
  const h = String(hex).replace('#', ''), to = light(back) > 0.18 ? 0 : 255;
  for (let k = 0; k <= 10; k++) {
    const c = '#' + [0, 2, 4].map(i => Math.round(parseInt(h.slice(i, i + 2), 16) * (1 - k / 10) + to * k / 10).toString(16).padStart(2, '0')).join('').toUpperCase();
    if (contrast(c, back) >= 3) return c;
  }
  return to ? '#FFFFFF' : '#000000';
}

/** Clamp the caption centre (percent from top) into the platform safe zone. */
function safePosition(positionPct, platform = 'all', sizeFrac = 0.06, lines = 2) {
  const z = SAFE[platform] || SAFE.all;
  const half = sizeFrac * lines * 0.6 * 100;
  return Math.max(z.top * 100 + half, Math.min((1 - z.bottom) * 100 - half, positionPct));
}

/** Group words into caption chunks: up to wordsPerLine, broken on punctuation, pauses and jump cuts. */
function chunk(words, { wordsPerLine = 3, maxGap = 0.45, maxChars = 18, cuts = null } = {}) {
  const out = []; let cur = [];
  const cl = Array.isArray(cuts) ? cuts : [];
  // a jump cut between two words always starts a new line, so no line runs across a cut
  const cutBetween = (a, b) => cl.some(t => t > a.s + 1e-3 && t <= b.s + 1e-3);
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    // characters on the line if this word joins it (words plus the spaces between them)
    const chars = cur.map(x => x.w).join(' ').length + (cur.length ? 1 : 0) + w.w.length;
    if (cur.length && (cur.length >= wordsPerLine || chars > maxChars || w.s - cur[cur.length - 1].e > maxGap || cutBetween(cur[cur.length - 1], w))) { out.push(cur); cur = []; }
    cur.push(w);
    if (/[.?!,]$/.test(w.w)) { out.push(cur); cur = []; }
  }
  if (cur.length) out.push(cur);
  return out;
}

// Average advance per character as a fraction of the ASS font size, [upper case, mixed case]. Measured with
// scripts/viral/font-em.py (PIL advance widths over caption text) divided by each font's libass line height
// (OS/2 win ascent + descent per em, the size libass maps the ASS font size to).
const FONT_EM = { anton: [0.238, 0.235], 'montserrat extrabold': [0.409, 0.346], 'noto serif': [0.452, 0.373], impact: [0.358, 0.334], georgia: [0.580, 0.451], 'segoe script': [0.428, 0.347] };
function fontEm(font, upper) {
  const f = String(fontFamily(font) || 'Anton').toLowerCase();
  const k = Object.keys(FONT_EM).find(n => f.startsWith(n));
  const e = k ? FONT_EM[k] : [0.42, 0.36];
  return upper ? e[0] : e[1];
}
/** Most characters one caption line can hold inside the platform's safe width (stroke and emphasis allowed for). */
function fitChars(c = {}, W = 1080, px = 106, platform = 'all') {
  const z = SAFE[platform] || SAFE.all;
  const usable = W * (1 - z.left - z.right) * 0.92;
  const scx = Math.max(20, Math.min(200, Number(c.scaleX) || 100)) / 100;
  const emphasis = 1 + Math.max(0, (Number(c.emphasisScale) || 125) - 100) / 100 / 3;
  const per = (px * fontEm(c.font, c.uppercase !== false) * scx + (Number(c.spacing) || 0)) * emphasis;
  return Math.max(6, Math.floor(usable / Math.max(1, per)));
}

/**
 * Build the ASS document. words: output-timed [{w,s,e}]; marks: emphasis [{s}] (matched by start time).
 * c: caption options from the preset. hook: { text, seconds } title card. W,H: frame size.
 * lines: optional explicit caption lines (arrays of the same word objects), used by the live caption editor
 * instead of the automatic chunking. Per word: emph true/false overrides the marks, mask true/false overrides
 * the profanity setting.
 * Effect options (the maths is in EFFECTS above; all off by default):
 *   soften 0-10 soft edges; gooey 0-10 melted edge; glow 0-30, glowColor, glowOpacity 0-100 halo;
 *   shadowX, shadowY px and shadowColor; echo { opacity, scale, blur, x, y, color }; stretch taller letters;
 *   invert swaps the letter and edge colours; opacity 0-100; scaleX, scaleY 20-200; offsetY px; italics;
 *   build 'word' | 'line' | 'showall'; lineWords; wrapWidth = percent of a full row a line may use.
 *   adsr { a, d, r } in, settle and out time in ms, afx / rfx (or in / out) = 'fade' | 'blur' | 'scale' | 'upscale' |
 *   'downscale' | 'none', sfx = 'flicker' | 'fontcycle' | 'float' | 'sinuous' while the line is up, s 0-100 its strength.
 * font may be a short name (heavy, bookish, handwritten). lineSpacing, softenSolid and the sfx values 'ripple' and
 * 'distort' are accepted and do nothing: libass has no tag for them.
 */
/**
 * Line grouping parameters. buildAss and the live track's lineStarts (live-captions.autoLineStarts) must
 * derive these identically - assFor(track) is tested byte-identical to the ASS the engine burns.
 */
function lineParams(c = {}, W = 1080, H = 1920, fontPx = null, platform = 'all') {
  const px = fontPx == null ? Math.round(H * (c.size || 0.055)) : fontPx;
  const wordsPerLine = Math.max(1, Math.min(8, Number(c.lineWords) || c.wordsPerLine || 3));
  const wrapWidth = Number(c.wrapWidth);
  // the automatic limit (7 characters per word) is capped at what fits the safe width in this font, so a
  // line never wraps onto a second row under the platform buttons; an explicit maxChars / wrapWidth wins.
  // wrapWidth is a share of that same measured row: 50 = half a row, 200 = two rows.
  const fit = fitChars(c, W, px, platform);
  const maxChars = c.maxChars || (Number.isFinite(wrapWidth) && wrapWidth > 0 ? Math.max(3, Math.round(fit * within(wrapWidth, 30, 200) / 100)) : Math.min(wordsPerLine * 7, fit));
  return { wordsPerLine, maxChars };
}
function buildAss(words, { c = {}, marks = [], hook = null, W = 1080, H = 1920, platform = 'all', duration = null, lines: fixedLines = null, cuts = null } = {}) {
  const style = c.style || 'pop';
  const font = fontFamily(c.font) || 'Anton';
  const size = Math.round(H * (c.size || 0.055));
  let stroke = c.stroke != null ? c.stroke : Math.round(size * 0.09);
  const upper = c.uppercase !== false;
  let color = c.color || '#FFFFFF', hi = c.highlight || '#FFE600', emph = c.emphasisColor || hi;
  let strokeColor = c.strokeColor || '#000000';
  const shadowColor = c.shadowColor || '#000000';
  const HEX6 = /^#?[0-9a-fA-F]{6}$/;
  // invert: the letters take the edge colour and the edge takes the letter colour, so white on black becomes black on
  // white. Every accent colour keeps its hue and only gets darker or lighter until it reads on the new edge. The
  // edge is at least a twentieth of the letter height, or dark letters would sink into a dark picture.
  const flip = c.invert === true && HEX6.test(color) && HEX6.test(strokeColor);
  if (flip) {
    [color, strokeColor] = [strokeColor, color];
    if (contrast(color, strokeColor) < 3) strokeColor = light(color) > 0.18 ? '#000000' : '#FFFFFF';
    stroke = Math.max(stroke, Math.round(size * 0.05));
  }
  const inv = (h) => (flip && HEX6.test(h) ? readableOn(h, strokeColor) : h);
  hi = inv(hi); emph = inv(emph);
  const boxStyle = style === 'box';
  // boxLine (copied styles, R3A): every word of the line sits on the box, not only the active one.
  const boxLine = boxStyle && c.boxLine === true;
  const boxPlain = c.boxColor && /^#[0-9a-fA-F]{6}$/.test(c.boxColor) ? c.boxColor : hi;
  // inverted, the box and the word on it trade colours too
  const boxColor = flip && boxStyle ? (c.boxTextColor && HEX6.test(c.boxTextColor) ? c.boxTextColor : strokeColor) : boxPlain;
  const boxPad = Math.round(c.boxPad != null && Number.isFinite(Number(c.boxPad)) ? Math.max(0, Math.min(60, Number(c.boxPad))) : size * 0.14);
  const opacity = Math.max(0, Math.min(100, c.opacity != null && Number.isFinite(Number(c.opacity)) ? Number(c.opacity) : 100));
  const alpha = Math.round(255 * (1 - opacity / 100));
  const scx = Math.round(Math.max(20, Math.min(200, Number(c.scaleX) || 100)));
  const sizeFrac = c.size || 0.055;
  const stretchF = c.stretch === true ? EFFECTS.stretch(W, H, sizeFrac) : 1;
  const scy = Math.round(Math.max(20, Math.min(200, Number(c.scaleY) || 100)) * stretchF);
  const glow = within(Number(c.glow) || 0, 0, 30);
  const halo = glow > 0 ? r1(EFFECTS.halo(glow, size)) : 0;
  const glowAlpha = Math.round(255 * EFFECTS.haloClear(numOr(c.glowOpacity, 100)));
  const glowColor = c.glowColor || (flip ? strokeColor : color);
  // Light in nearly the colour of the letters, with no dark edge between them, would swallow the words. Then only the soft
  // light is drawn, without the solid part around each letter.
  const glowRim = stroke < size * 0.03 && [color, hi].some(q => HEX6.test(q) && HEX6.test(glowColor) && contrast(q, glowColor) < 2) ? 0 : halo * 0.5;
  const softenBlur = Number(c.soften) > 0 ? Math.round(EFFECTS.soften(Number(c.soften), size) * 100) / 100 : 0;
  const goo = Number(c.gooey) > 0 ? EFFECTS.melt(Number(c.gooey), size) : null;
  // Without a dark edge between them, a solid rim in the letter colour would swallow the letters: then it is half clear.
  const gooAlpha = stroke >= size * 0.03 ? 0 : 128;
  const shX = r1(EFFECTS.shadow(Number(c.shadowX) || 0, size)), shY = r1(EFFECTS.shadow(Number(c.shadowY) || 0, size));
  const E = c.echo && typeof c.echo === 'object' ? c.echo : null;
  const echoes = E ? EFFECTS.echo(E, size) : [];
  const echoColor = echoes.length && E.color ? '#' + String(E.color).replace('#', '').padEnd(6, '0') : null;
  const italics = c.italics === true;
  // Shared with live-captions.autoLineStarts.
  const { wordsPerLine, maxChars } = lineParams(c, W, H, size, platform);
  const z = SAFE[platform] || SAFE.all;
  const y = Math.round(H * safePosition(c.positionPct || 62, platform, sizeFrac * stretchF, 2) / 100) + (Number(c.offsetY) || 0);
  const x = Math.round(W * (z.left + (1 - z.left - z.right) / 2));
  const markAt = new Set((marks || []).map(m => Math.round(m.s * 100)));
  const isMark = (w) => (typeof w.emph === 'boolean' ? w.emph : markAt.has(Math.round(w.s * 100)));
  // In, hold and out effects. They run on the clock of the whole line, not of each word, so a line that lights up word
  // by word comes in once and leaves once.
  const A = (c.adsr && typeof c.adsr === 'object') ? c.adsr : null;
  const hold = A && ['flicker', 'fontcycle', 'float', 'sinuous'].includes(A.sfx) ? A.sfx : null;
  const strength = A ? within(numOr(A.s, 50), 0, 100) / 100 : 0;
  const faces = [{ tag: ''}, ...FACES.filter(f => f[0].toLowerCase() !== font.toLowerCase()).map(([name, up, mixed]) => ({ tag: `\\fn${name}\\fs${Math.round(size * Math.min(1, fontEm(c.font, upper) / (upper ? up : mixed)))}` }))];
  /** Flicker dips of a line: whole dips only, evenly spread between the way in and the way out. */
  const dipsOf = (from, to, whole) => {
    const f = EFFECTS.flicker(strength), span = to - from;
    const n = span < 0.4 ? 0 : Math.min(EFFECTS.dipsFit(whole), Math.max(1, Math.floor(span / f.every))), len = span / n;
    return Array.from({ length: n }, (_, i) => ({ s: from + i * len, e: from + (i + 1) * len, dim: f.dim }));
  };
  /**
   * One caption event as the pieces it is drawn in. libass cannot change a font, a position or a second fade on a
   * timer inside one event, so an effect that does becomes several short events in a row. Each piece gives its times,
   * its tags (for a layer with this much blur of its own) and its place.
   */
  const piecesOf = (v) => {
    if (!A || v.still) return [{ s: v.s, e: v.e, off: 0, tags: () => '', size: null }];
    const L0 = v.from, L1 = Math.max(L0 + 0.05, duration ? Math.min(v.to, duration) : v.to);
    const { a, d, r } = EFFECTS.times(A, L1 - L0);
    const inFx = v.ownIn ? 'none' : A.afx || A.in || 'fade';
    const outFx = A.rfx || A.out || 'fade';
    const kIn = a > 0 ? EFFECTS.startSize[inFx] : null, kOut = r > 0 && !v.ownIn ? EFFECTS.startSize[outFx] : null;
    const fadesIn = inFx !== 'none' && a > 0, fadesOut = outFx !== 'none' && r > 0;
    const dips = hold === 'flicker' ? dipsOf(L0 + a / 1000, L1 - r / 1000, L1 - L0) : [];
    const step = hold === 'fontcycle' ? EFFECTS.faceEvery(strength) : hold && hold !== 'flicker' ? EFFECTS.driftStep[hold] : 0;
    const at = new Set();
    if (step) for (let k = 1; L0 + k * step < v.e; k++) at.add(L0 + k * step);
    for (const q of dips) { at.add(q.s); at.add(q.e); }
    const cs = (t) => Math.round(t * 100) / 100;
    const marks2 = [...new Set([v.s, ...[...at].filter(t => t > v.s + 0.02 && t < v.e - 0.02), v.e].map(cs))].sort((p, q) => p - q);
    const out = [];
    for (let i = 0; i + 1 < marks2.length; i++) {
      const s = marks2[i], e = marks2[i + 1], mid = (s + e) / 2;
      if (duration && s >= duration) break;
      const ms = (t) => Math.round((t - s) * 1000);
      const i0 = ms(L0), i1 = ms(L0 + a / 1000), i2 = ms(L0 + (a + d) / 1000), o0 = ms(L1 - r / 1000), o1 = ms(L1);
      const coming = i1 > 0, settling = i2 > 0, leaving = ms(e) > o0;
      const dip = dips.find(q => mid > q.s && mid < q.e);
      // every way in and out also fades, so nothing pops up or vanishes in one frame
      const fade = dip ? `\\fade(0,${Math.round(255 * dip.dim)},0,${ms(dip.s + (dip.e - dip.s) * 0.55)},${ms(dip.s + (dip.e - dip.s) * 0.65)},${ms(dip.s + (dip.e - dip.s) * 0.8)},${ms(dip.e)})`
        : (fadesIn && coming) || (fadesOut && leaving) ? `\\fade(${fadesIn ? 255 : 0},0,${fadesOut ? 255 : 0},${i0},${i1},${o0},${o1})` : '';
      const inK = kIn && settling ? kIn : null, outK = kOut && leaving ? kOut : null;
      const wh = (x, y, k) => `\\fscx${Math.round(x * k)}\\fscy${Math.round(y * k)}`;
      // sizes in ASS are absolute, so the line and every word with a size of its own get the same treatment
      const enter = (x, y) => (inK ? wh(x, y, inK) + `\\t(${i0},${i1},0.6,${wh(x, y, d > 0 ? 1 + (1 - inK) * 0.12 : 1)})` + (d > 0 ? `\\t(${i1},${i2},${wh(x, y, 1)})` : '') : wh(x, y, 1));
      const leave = (x, y) => (outK ? `\\t(${o0},${o1},1.6,${wh(x, y, outK)})` : '');
      const mist = r1(size * 0.12); // blur in and out: about one stem wide, enough to hide the edge of a letter
      const tags = (blur) => (hold === 'fontcycle' ? faces[Math.floor((mid - L0) / step) % faces.length].tag : '') + fade
        + (inK || outK ? enter(scx, scy) + leave(scx, scy) : '')
        + (inFx === 'blur' && coming ? `\\blur${mist}\\t(${i0},${i1},\\blur${blur})` : '') + (outFx === 'blur' && r > 0 && leaving ? `\\t(${o0},${o1},\\blur${mist})` : '');
      const go = (t) => EFFECTS.drift(hold, strength, size, W, t - L0);
      out.push({ s, e, off: Math.round((s - cs(v.s)) * 1000), tags, size: inK || outK ? { enter, leave } : null, move: step && hold !== 'fontcycle' ? [go(s), go(e)] : null });
    }
    return out;
  };
  const head = [
    '[Script Info]', 'ScriptType: v4.00+', `PlayResX: ${W}`, `PlayResY: ${H}`, 'WrapStyle: 0', 'ScaledBorderAndShadow: yes', '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Cap,${font},${size},${assColor(color, alpha)},${assColor(hi)},${assColor(strokeColor)},${assColor(shadowColor, 0x80)},${c.bold === false ? 0 : -1},0,0,0,${scx},${scy},${c.spacing || 0},0,1,${stroke},${c.shadow != null ? c.shadow : 2},5,${Math.round(W * z.left)},${Math.round(W * z.right)},0,1`,
    // Copies drawn behind the words. A coloured edge makes each one wider than the words without moving a letter.
    ...[...(glow > 0 ? [['CapGlow', glowColor, glowAlpha, stroke + glowRim]] : []), ...(goo ? [['CapGoo', color, gooAlpha, stroke + goo.rim]] : []),
      ...echoes.map((q, i) => ['CapEcho' + (i + 1), echoColor || color, Math.round(255 * (1 - q.shows)), q.rim])]
      .map(([name, col, a, rim]) => `Style: ${name},${font},${size},${assColor(col, a)},${assColor(col, a)},${assColor(col, a)},&HFF000000,${c.bold === false ? 0 : -1},0,0,0,${scx},${scy},${c.spacing || 0},0,1,${r1(rim)},0,5,${Math.round(W * z.left)},${Math.round(W * z.right)},0,1`),
    // 'box': the active word sits on a solid box (Submagic / Opus / Hormozi look). libass BorderStyle 3 draws the
    // box per glyph from the outline colour, so a copy of the line with every fill hidden and only the active
    // word's outline alpha on gives a box behind exactly that word, aligned because the layout is identical.
    ...(boxStyle ? [`Style: CapBox,${font},${size},${assColor(color)},${assColor(hi)},${assColor(boxColor)},&H00000000,${c.bold === false ? 0 : -1},0,0,0,${scx},${scy},${c.spacing || 0},0,3,${boxPad},0,5,${Math.round(W * z.left)},${Math.round(W * z.right)},0,1`] : []),
    `Style: Hook,${c.hookFont || font},${Math.round(H * (c.hookSize || 0.045))},${assColor(c.hookColor || '#000000')},${assColor('#FFFFFF')},${assColor(c.hookBox || '#FFFFFF')},${assColor('#000000', 0x60)},-1,0,0,0,100,100,0,0,3,${Math.round(H * 0.012)},0,8,${Math.round(W * 0.1)},${Math.round(W * 0.1)},${Math.round(H * (z.top + 0.04))},1`,
    '', '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];
  const ev = [];
  // Look upgrade (2026-10-25, docs/evolve/PHASE-CAPTIONS-UPGRADE.md). All off unless a preset sets them:
  // c.wordPop 101-150 = active-word scale pop (popFrom -> wordPop -> 100 over popMs, pycaps 'hype' overshoot),
  // c.upcomingAlpha 10-99 = opacity of words not spoken yet, c.upcomingColor / c.spokenColor = their colours,
  // c.boxColor / c.boxTextColor / c.boxPad for style 'box', c.palette = emphasis colours in turn,
  // w.color = one word's own colour (caption editor). Style 'sweep' = karaoke \kf fill, one event per line.
  const popOn = Number(c.wordPop) > 100;
  const popPeak = popOn ? Math.min(150, Number(c.wordPop)) : 100;
  const popFrom = Math.max(50, Math.min(100, Number(c.popFrom) || 85));
  const popMs = Math.round(Math.max(60, Math.min(400, Number(c.popMs) || 140)));
  const upA = Number(c.upcomingAlpha);
  const upAlpha = Number.isFinite(upA) && upA > 0 && upA < 100 ? Math.round(255 * (1 - Math.max(10, upA) / 100)) : null;
  const hexA = (a) => `&H${a.toString(16).padStart(2, '0').toUpperCase()}&`;
  const upColor = c.upcomingColor && HEX6.test(c.upcomingColor) ? inv(c.upcomingColor) : null;
  const spokenColor = c.spokenColor && HEX6.test(c.spokenColor) ? inv(c.spokenColor) : null;
  const boxText = c.boxTextColor && HEX6.test(c.boxTextColor) ? c.boxTextColor : null;
  const boxWord = flip && boxStyle ? readableOn(boxPlain, boxColor) : boxText;
  const palette = (Array.isArray(c.palette) ? c.palette : []).filter(h => HEX6.test(String(h))).slice(0, 6).map(inv);
  const paletteOf = new Map();
  if (palette.length) { let k = 0; for (const w of (Array.isArray(fixedLines) ? fixedLines.flat() : words)) if (isMark(w)) paletteOf.set(w, palette[k++ % palette.length]); }
  const EMS = c.emphasisScale || 125;
  // p = the piece this word is drawn in: how far into the event it starts, its size change, and for the copies behind the
  // words plain (no colours of its own) or solid (no see-through words, the copy has its own strength).
  const word = (w, { state = null, boxLayer = false, resetC = color } = {}, p = {}) => {
    const off = p.off || 0;
    let t = esc(w.mask === true ? maskAll(w.w) : w.mask === false ? w.w : c.profanity ? maskWord(w.w) : w.w);
    if (upper) t = t.toUpperCase();
    if (c.stripPunctuation !== false) t = t.replace(/[.,!?;:]+$/, '');
    const m = isMark(w);
    const active = state === 'active';
    const hiOn = active && (style === 'karaoke' || style === 'pop');
    const own = w.color && HEX6.test(String(w.color)) ? inv('#' + String(w.color).replace('#', '')) : null;
    const stateC = (active || boxLine) && boxStyle ? boxWord : state === 'past' ? spokenColor : state === 'future' ? upColor : null;
    const fill = own || (m ? (paletteOf.get(w) || emph) : hiOn ? hi : stateC);
    let em = '';
    if (c.emoji) { const e = EMOJI[w.w.toLowerCase().replace(/[^a-z]/g, '')]; if (e) em = ` {\\c${assColor(EMOJI_TINT[e] || color)}}${e}`; }
    if (em && p.plain) t += em.replace(/\{[^}]*\}/, '');
    else if (em) t += em + `{\\c${assColor(fill || resetC)}}`;
    let pre = '', post = '';
    if (fill && !p.plain) { pre += `\\c${assColor(fill)}`; post += `\\c${assColor(resetC)}`; }
    const pop = popOn && active;
    if (m || pop) {
      // scales are absolute in ASS: relative to the style's ScaleX / ScaleY so a stretched style keeps its shape
      const base = m ? EMS : 100, sx = Math.round(scx * base / 100), sy = Math.round(scy * base / 100);
      if (pop) {
        const a = Math.round(popMs * 0.6);
        pre += `\\fscx${Math.round(sx * popFrom / 100)}\\fscy${Math.round(sy * popFrom / 100)}\\t(${-off},${a - off},\\fscx${Math.round(sx * popPeak / 100)}\\fscy${Math.round(sy * popPeak / 100)})\\t(${a - off},${popMs - off},\\fscx${sx}\\fscy${sy})` + (p.size ? p.size.leave(sx, sy) : '');
      } else pre += p.size ? p.size.enter(sx, sy) + p.size.leave(sx, sy) : `\\fscx${sx}\\fscy${sy}`;
      post += p.size ? p.size.enter(scx, scy) + p.size.leave(scx, scy) : `\\fscx${scx}\\fscy${scy}`;
    }
    if (state === 'future' && upAlpha != null && !boxLayer && !p.solid) { pre += `\\1a${hexA(upAlpha)}`; post += `\\1a${hexA(alpha)}`; }
    if (boxLayer && (active || boxLine)) { pre += `\\3a&H00&`; post += `\\3a&HFF&`; }
    return pre ? `{${pre}}${t}{${post}}` : t;
  };
  const cutList = (Array.isArray(cuts) ? cuts : []).map(Number).filter(Number.isFinite).sort((a, b) => a - b);
  const nextCut = (t) => { for (const k of cutList) if (k > t + 1e-3) return k; return Infinity; };
  // A line leaves the screen shortly after its last word, but never after the next line starts (two lines
  // drawn on top of each other) or after a jump cut (old words over a new shot).
  const lineEnd = (ch, next) => {
    const last = ch[ch.length - 1];
    const lim = Math.min(next && next.length ? next[0].s : Infinity, nextCut(last.s));
    return Math.max(ch[0].s + 0.05, Math.min(last.e + 0.08, lim));
  };
  const BOX_HIDE = '{\\1a&HFF&\\3a&HFF&\\4a&HFF&}';
  if (style !== 'none') {
    const groups = Array.isArray(fixedLines) ? fixedLines.filter(l => Array.isArray(l) && l.length) : chunk(words, { wordsPerLine, maxChars, cuts: cutList });
    // An event: s, e = when; from, to = the line it belongs to; x, y = its middle; text(p) = its words for one piece;
    // intro(p) = its own way in; hops = it jumps in from below; ownIn = the style moves the line in itself;
    // still = no in, hold or out effects on it; soft = a short fade in when the style sets no effects.
    const build = ['word', 'line', 'showall'].includes(c.build) ? c.build : 'word';
    if (build === 'showall') {
      // every word at once, one event for the whole clip, in the middle of the frame
      const all = Array.isArray(fixedLines) ? fixedLines.flat() : words;
      if (all.length) {
        const s0 = all[0].s, e0 = all[all.length - 1].e + 0.08;
        ev.push({ s: s0, e: e0, from: s0, to: e0, x, y: Math.round(H / 2), text: (p) => all.map(v => word(v, {}, p)).join(' ') });
      }
    } else if (style === 'sweep') {
      // karaoke fill: the line appears whole and each word fills with the highlight as it is spoken
      // (ASS \kf: secondary colour -> primary colour, timed in centiseconds from the line start)
      groups.forEach((ch, gi) => {
        const end = lineEnd(ch, groups[gi + 1]);
        const s0 = ch[0].s, cs = (t) => Math.round((t - s0) * 100);
        const text = (p) => {
          let body = p.plain ? '' : `{\\c${assColor(hi)}\\2c${assColor(upColor || color)}}`, at = 0;
          // a later piece of the same line starts with the fill already this far along
          if (p.off) body += `{\\k${-Math.round(p.off / 10)}}`;
          ch.forEach((w, k) => {
            const nx = k < ch.length - 1 ? cs(ch[k + 1].s) : cs(end);
            const fillEnd = Math.max(at + 1, Math.min(cs(w.e), nx));
            body += `{\\kf${fillEnd - at}}` + word(w, { resetC: hi }, p);
            at = fillEnd;
            if (k < ch.length - 1) { body += `{\\k${Math.max(0, nx - at)}} `; at = Math.max(at, nx); }
          });
          return body;
        };
        ev.push({ s: s0, e: end, from: s0, to: end, x, y, soft: true, text });
      });
    } else if (build === 'line' || style === 'phrase') {
      // whole line at once
      groups.forEach((ch, gi) => {
        const end = lineEnd(ch, groups[gi + 1]);
        ev.push({ s: ch[0].s, e: end, from: ch[0].s, to: end, x, y, soft: true, text: (p) => ch.map(v => word(v, {}, p)).join(' ') });
      });
    } else {
      groups.forEach((ch, gi) => {
        const end = lineEnd(ch, groups[gi + 1]);
        if (style === 'typewriter') {
          ch.forEach((w, i) => { const e = i < ch.length - 1 ? ch[i + 1].s : end; ev.push({ s: w.s, e, x, y, still: true, text: (p) => ch.slice(0, i + 1).map(v => word(v, {}, p)).join(' ') }); });
        } else {
          ch.forEach((w, i) => {
            const e = i < ch.length - 1 ? ch[i + 1].s : end;
            // pop and bounce bring the line in themselves
            const pops = i === 0 && style === 'pop' && !popOn, hops = i === 0 && style === 'bounce';
            const intro = pops ? (p) => `\\fscx${Math.round(scx * 0.7)}\\fscy${Math.round(scy * 0.7)}\\t(${-p.off},${90 - p.off},\\fscx${scx}\\fscy${scy})` : null;
            const st = (k) => (k < i ? 'past' : k === i ? 'active' : 'future');
            const text = (p) => ch.map((v, k) => word(v, { state: st(k) }, p)).join(' ');
            const box = boxStyle ? (p) => BOX_HIDE + ch.map((v, k) => word(v, { state: st(k), boxLayer: true }, p)).join(' ') : null;
            ev.push({ s: w.s, e, from: ch[0].s, to: end, x, y, intro, hops, still: hops, ownIn: (style === 'pop' && !popOn) || style === 'bounce', text, box });
          });
        }
      });
    }
  }
  const clipEnd = (e) => ts(duration ? Math.min(e, duration) : e);
  // The shadow goes exactly this far; without an offset the style's own shadow distance stays.
  const shadowTag = (shX || shY) ? `\\xshad${shX}\\yshad${shY}` : '';
  const itTag = italics ? '\\i1' : '';
  // Layers: echo 0 (furthest copy first), melted edge, halo and box 1, words 2 in front.
  const lines = [];
  for (const v of ev) {
    if (!(v.e > v.s)) continue;
    for (const p of piecesOf(v)) {
      const m = p.move || [{ x: 0, y: 0 }, { x: 0, y: 0 }];
      const place = (dx = 0, dy = 0) => {
        const x0 = r1(v.x + dx + m[0].x), y0 = r1(v.y + dy + m[0].y), x1 = r1(v.x + dx + m[1].x), y1 = r1(v.y + dy + m[1].y);
        if (v.hops) return `\\move(${x0},${r1(y0 + Math.round(H * 0.02))},${x0},${y0},0,120)\\fscy${Math.round(scy * 1.15)}\\t(0,120,\\fscy${scy})`;
        return x0 === x1 && y0 === y1 ? `\\pos(${x0},${y0})` : `\\move(${x0},${y0},${x1},${y1})`;
      };
      const lead = (blur, dx, dy) => { const t = p.tags(blur); return `{${place(dx, dy)}${v.intro ? v.intro(p) : ''}}` + (t ? `{${t}}` : !A && v.soft ? '{\\fad(60,0)}' : ''); };
      const add = (layer, name, own, body) => lines.push(`Dialogue: ${layer},${ts(p.s)},${clipEnd(p.e)},${name},,0,0,0,,${own ? `{${own}}` : ''}${body}`);
      for (let i = echoes.length - 1; i >= 0; i--) { const q = echoes[i]; add(0, 'CapEcho' + (i + 1), `\\blur${r1(q.blur)}${itTag}`, lead(r1(q.blur), q.x, q.y) + v.text({ ...p, plain: !!echoColor, solid: true })); }
      if (goo) add(1, 'CapGoo', `\\blur${r1(goo.blur)}${itTag}`, lead(r1(goo.blur)) + v.text({ ...p, plain: true, solid: true }));
      if (glow > 0) add(1, 'CapGlow', `\\blur${halo}${itTag}`, lead(halo) + v.text({ ...p, plain: true, solid: true }));
      if (v.box) add(1, 'CapBox', itTag, lead(0) + v.box(p));
      // italics and the shadow offset go inside an override block: outside braces a tag is drawn as text
      add(2, 'Cap', '', (softenBlur > 0 ? `{\\blur${softenBlur}}` : '') + (itTag || shadowTag ? `{${itTag}${shadowTag}}` : '') + lead(softenBlur) + v.text(p));
    }
  }
  if (hook && hook.text) {
    const t = esc(hook.upper === false ? hook.text : hook.text.toUpperCase());
    lines.push(`Dialogue: 1,${ts(0)},${ts(hook.seconds || 2.5)},Hook,,0,0,0,,{\\fad(0,150)\\fscx85\\fscy85\\t(0,120,\\fscx100\\fscy100)}${t}`);
  }
  return head.concat(lines).join('\n') + '\n';
}

// Caption looks (2026-10-25): full caption sections a clip can swap in on top of any viral style, the way
// Submagic, CapCut and Opus offer templates. Position and size stay the style's own. Emoji stay off by rule
// (libass draws them one-colour, docs/evolve/viral-edit-proof/emoji-check.jpg). Researched against pycaps
// (MIT) 'hype' (0.8 -> 1.05 -> 1.0 word zoom in 0.12 s, spoken / active / upcoming colours) and 'word-focus'
// (box behind the narrated word), Submagic / Hormozi (heavy caps, 2-3 words, one boxed or coloured active
// word), CapCut karaoke (left-to-right fill) and Opus clean captions (sentence case, soft shadow).
const CAPTION_PRESETS = {
  'boxed-word': { label: 'Boxed word', captions: { style: 'box', font: 'Montserrat ExtraBold', uppercase: true, color: '#FFFFFF', boxColor: '#7C3AED', boxTextColor: '#FFFFFF', highlight: '#FFE600', emphasisColor: '#FFE600', emphasisScale: 112, stroke: 7, shadow: 2, wordsPerLine: 3, wordPop: 108, popFrom: 92, popMs: 120, profanity: true, emoji: false } },
  'pop-highlight': { label: 'Pop highlight', captions: { style: 'karaoke', font: 'Anton', uppercase: true, color: '#FFFFFF', highlight: '#FFE600', emphasisColor: '#3DDC84', palette: ['#3DDC84', '#FF4D6D'], emphasisScale: 118, stroke: 9, shadow: 2, wordsPerLine: 3, wordPop: 112, popFrom: 80, popMs: 130, upcomingAlpha: 60, profanity: true, emoji: false } },
  'karaoke-sweep': { label: 'Karaoke sweep', captions: { style: 'sweep', font: 'Montserrat ExtraBold', uppercase: true, color: '#FFFFFF', upcomingColor: '#FFFFFF', highlight: '#3EE6FF', emphasisColor: '#FFE600', emphasisScale: 112, stroke: 7, shadow: 3, wordsPerLine: 4, profanity: true, emoji: false } },
  'clean-minimal': { label: 'Clean', captions: { style: 'karaoke', font: 'Montserrat ExtraBold', uppercase: false, color: '#FFFFFF', highlight: '#FFD60A', emphasisColor: '#FFD60A', emphasisScale: 106, stroke: 4, shadow: 4, shadowColor: '#000000', wordsPerLine: 4, upcomingAlpha: 80, stripPunctuation: true, profanity: true, emoji: false } },
};
const CAPTION_STYLE_IDS = ['pop', 'bounce', 'karaoke', 'typewriter', 'phrase', 'box', 'sweep', ...Object.keys(CAPTION_PRESETS)];
/** A style's caption section with a caption style or look swapped in (Clips 'Caption style'). */
function applyCaptionStyle(captions = {}, id) {
  if (CAPTION_PRESETS[id]) {
    const keep = {};
    for (const k of ['positionPct', 'size', 'offsetY', 'hookFont', 'hookSize', 'hookColor', 'hookBox']) if (captions[k] != null) keep[k] = captions[k];
    return { ...CAPTION_PRESETS[id].captions, ...keep };
  }
  if (CAPTION_STYLE_IDS.includes(id)) return { ...captions, style: id };
  return captions;
}

module.exports = { EFFECTS, FACES, FONTS, OLD_FONT_NAMES, fontFamily, contrast, readableOn, buildAss, chunk, lineParams, fitChars, fontEm, safePosition, maskWord, maskAll, assColor, ts, SAFE, EMOJI, EMOJI_TINT, CAPTION_PRESETS, CAPTION_STYLE_IDS, applyCaptionStyle };
