'use strict';
// Lyrics videos: the rules. No file is read or written here and no program is started, so every
// rule can be tested on its own. The part that runs is lyric-studio.cjs.
//
// One song, the words with a start and an end for every word, a template, a background and a shape
// become: a plan (which words share the screen, and when), a caption file drawn by libass from that
// plan (lyric-templates.cjs), the sound picture (bars or a wave, worked out from the real samples)
// and the arguments for ffmpeg. The page's preview is a short clip made with the same arguments, so
// the preview and the file agree.
const T = require('./lyric-templates.cjs');

const FPS = 30;
const PREVIEW_VERSION = 14;  // raise it when a template changes how it draws, so kept preview clips are made again
const ASPECTS = {
  '9:16': { w: 1080, h: 1920, label: 'Tall', hint: 'Phones' },
  '4:5': { w: 1080, h: 1350, label: 'Portrait', hint: 'Feeds' },
  '1:1': { w: 1080, h: 1080, label: 'Square', hint: 'Feeds' },
  '16:9': { w: 1920, h: 1080, label: 'Wide', hint: 'Screens' },
};
// Free fonts only (SIL Open Font Licence or Apache 2.0). All of them ship in config/lyrics-fonts except Noto Serif, which is only offered when it is on this PC.
const FONTS = [
  { id: 'montserrat', label: 'Montserrat', file: 'Montserrat-ExtraBold.ttf', dir: 'lyrics' },
  { id: 'poppins', label: 'Poppins', file: 'Poppins-ExtraBold.ttf', dir: 'lyrics' },
  { id: 'intertight', label: 'Inter Tight', file: 'InterTight-ExtraBold.ttf', dir: 'lyrics' },
  { id: 'interblack', label: 'Inter Black', file: 'Inter-Black.ttf', dir: 'lyrics' },
  { id: 'jakarta', label: 'Plus Jakarta Sans', file: 'PlusJakartaSans-ExtraBold.ttf', dir: 'lyrics' },
  { id: 'urbanist', label: 'Urbanist Light', file: 'Urbanist-Light.ttf', dir: 'lyrics' },
  { id: 'anton', label: 'Anton', file: 'Anton-Regular.ttf', dir: 'lyrics' },
  { id: 'archivo', label: 'Archivo Black', file: 'ArchivoBlack-Regular.ttf', dir: 'lyrics' },
  { id: 'bebas', label: 'Bebas Neue', file: 'BebasNeue-Regular.ttf', dir: 'lyrics' },
  { id: 'staatliches', label: 'Staatliches', file: 'Staatliches-Regular.ttf', dir: 'lyrics' },
  { id: 'rubikmono', label: 'Rubik Mono One', file: 'RubikMonoOne-Regular.ttf', dir: 'lyrics' },
  { id: 'instrument', label: 'Instrument Serif Italic', file: 'InstrumentSerif-Italic.ttf', dir: 'lyrics' },
  { id: 'dmserif', label: 'DM Serif Display Italic', file: 'DMSerifDisplay-Italic.ttf', dir: 'lyrics' },
  { id: 'abril', label: 'Abril Fatface', file: 'AbrilFatface-Regular.ttf', dir: 'lyrics' },
  { id: 'cormorant', label: 'Cormorant Garamond Light', file: 'CormorantGaramond-Light.ttf', dir: 'lyrics' },
  { id: 'notoserif', label: 'Noto Serif', file: 'NotoSerif-Bold.ttf', dir: 'shared' },
  { id: 'marker', label: 'Permanent Marker', file: 'PermanentMarker-Regular.ttf', dir: 'lyrics' },
  { id: 'gochi', label: 'Gochi Hand', file: 'GochiHand-Regular.ttf', dir: 'lyrics' },
  { id: 'reenie', label: 'Reenie Beanie', file: 'ReenieBeanie.ttf', dir: 'lyrics' },
  { id: 'homemade', label: 'Homemade Apple', file: 'HomemadeApple-Regular.ttf', dir: 'lyrics' },
  { id: 'righteous', label: 'Righteous', file: 'Righteous-Regular.ttf', dir: 'lyrics' },
  { id: 'shrikhand', label: 'Shrikhand', file: 'Shrikhand-Regular.ttf', dir: 'lyrics' },
  { id: 'monoton', label: 'Monoton', file: 'Monoton-Regular.ttf', dir: 'lyrics' },
  { id: 'elite', label: 'Special Elite', file: 'SpecialElite-Regular.ttf', dir: 'lyrics' },
  { id: 'vt323', label: 'VT323', file: 'VT323-Regular.ttf', dir: 'lyrics' },
  { id: 'pressstart', label: 'Press Start 2P', file: 'PressStart2P-Regular.ttf', dir: 'lyrics' },
  { id: 'mono', label: 'JetBrains Mono', file: 'JetBrainsMonoNL-Regular.ttf', dir: 'lyrics' },
];
// Commercial fonts LimeSauce no longer ships, and the free font that stands in for each, so a saved
// project that names one (by id, label or file) opens with its replacement instead of the first font.
const REPLACED_FONT_IDS = {
  thicksans: 'jakarta', chalksans: 'intertight', bootzytm: 'intertight', boska: 'cormorant', boskavariable: 'cormorant',
  defonte: 'urbanist', defontereduced: 'urbanist', defontereducedleger: 'urbanist', helveticaneue: 'interblack', helveticaneueblack: 'interblack', inter: 'interblack',
};
/** The font id a saved project means: its own id when that still exists, else the stand-in for an old font. */
function fontIdFor(id, ids) {
  if (ids.includes(id)) return id;
  const k = String(id || '').toLowerCase().replace(/\.(ttf|otf)$/, '').replace(/[\s._-]+/g, '');
  const to = REPLACED_FONT_IDS[k];
  return to && ids.includes(to) ? to : null;
}
// Display fonts often have no Russian, Greek or Vietnamese letters. A song that needs them is drawn whole in the
// closest font here that has every one of its letters, instead of a mix of two fonts.
const STAND_INS = { Soft: ['cormorant'], Handwritten: ['reenie'], camcorder: ['mono'], 'old-movie': ['mono'], neon: ['rubikmono'], wall: ['intertight'], 'any': ['montserrat', 'interblack', 'intertight', 'mono'] };
const lettersOf = (text) => [...new Set(String(text || '').normalize('NFC').match(/\p{L}/gu) || [])];
/** The font for these words: the one asked for when it has all their letters, else a stand-in that has. `fonts` is [{ id, facts }]. */
function fontForText(font, text, fonts, tpl = {}, own = null) {
  const letters = lettersOf(text), has = (f) => { const w = f && f.facts && f.facts.widths; return !!w && letters.every((ch) => w.has(ch.codePointAt(0))); };
  if (!font || !font.file || has(font)) return font;
  for (const id of [...(STAND_INS[tpl.id] || STAND_INS[tpl.group] || []), ...STAND_INS.any]) { const f = fonts.find((x) => x.id === id); if (has(f)) return f; }
  // Nothing here has Japanese, Korean, Chinese, Arabic, Hebrew, Thai or Hindi. Windows does: its own font is named, so its
  // real sizes are known and the words sit where they should, instead of libass picking one behind our back.
  for (const id of own ? systemFontsFor(text) : []) { const f = own(id); if (has(f)) return f; }
  return font;
}
const SYSTEM_FONTS = [
  [/[\u3040-\u30FF]/, ['YuGothB.ttc', 'meiryob.ttc']], [/[\uAC00-\uD7AF\u1100-\u11FF]/, ['malgunbd.ttf']], [/[\u4E00-\u9FFF\u3400-\u4DBF]/, ['msyhbd.ttc', 'msjhbd.ttc', 'YuGothB.ttc']],
  [/[\u0590-\u08FF\uFB1D-\uFDFF]/, ['segoeuib.ttf', 'arialbd.ttf']], [/[\u0900-\u0DFF]/, ['Nirmala.ttc', 'NirmalaB.ttf', 'Nirmala.ttf']], [/[\u0E00-\u0EFF]/, ['LeelaUIb.ttf', 'LeelawUI.ttf', 'leelawdb.ttf', 'tahomabd.ttf']],
];
/** The fonts that come with Windows for the letters in this text, best first. Only looked up on this PC, never copied or shipped. */
const systemFontsFor = (text) => [...new Set(SYSTEM_FONTS.filter(([re]) => re.test(text)).flatMap(([, files]) => files))];
const BG_KINDS = ['template', 'solid', 'image', 'video'];
const MAX_PICTURES = 20;
const VISUALS = ['none', 'bars', 'wave'];
const AUDIO_EXT = /\.(mp3|wav|flac|m4a|aac|ogg|opus|wma|aif|aiff)$/i;
const VIDEO_EXT = /\.(mp4|mov|m4v|webm|mkv|avi)$/i;
const IMAGE_EXT = /\.(png|jpe?g|webp|bmp)$/i;
const MAX_SONG_SEC = 20 * 60;
const MIN_WORD = 0.06;

const r3 = (n) => Math.round(n * 1000) / 1000;
const clamp = (n, a, b) => Math.max(a, Math.min(b, n));
const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
const hex = (v, d) => (/^#[0-9a-f]{6}$/i.test(String(v || '')) ? String(v).toUpperCase() : d);
const cleanText = (s, max) => String(s == null ? '' : s).replace(/[\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

// ---------------------------------------------------------------- fonts

/**
 * The facts of a font file that decide how its letters draw: its own name (what libass looks for),
 * how big a letter is for a caption size (libass sizes a font so ascent plus descent equal the
 * size), where the baseline sits in a row, how wide each letter is and how far it reaches up and down.
 */
function readFont(buf, { last = 0x20FF } = {}) {
  try {
    if (!buf || buf.length < 16) return null;
    const top = buf.toString('latin1', 0, 4) === 'ttcf' ? buf.readUInt32BE(12) : 0; // a file with several fonts: the first one
    const n = buf.readUInt16BE(top + 4), t = {};
    for (let i = 0; i < n; i++) { const o = top + 12 + i * 16; if (o + 16 > buf.length) return null; t[buf.toString('latin1', o, o + 4)] = { off: buf.readUInt32BE(o + 8), len: buf.readUInt32BE(o + 12) }; }
    if (!t.head || !t.hhea || !t.hmtx || !t.cmap || !t.name) return null;
    const upm = buf.readUInt16BE(t.head.off + 18);
    let asc = 0, desc = 0;
    if (t['OS/2']) { asc = buf.readUInt16BE(t['OS/2'].off + 74); desc = buf.readUInt16BE(t['OS/2'].off + 76); }
    if (!(asc + desc > 0)) { asc = buf.readInt16BE(t.hhea.off + 4); desc = -buf.readInt16BE(t.hhea.off + 6); }
    if (!(upm > 0) || !(asc + desc > 0)) return null;
    // name table: family (1) and style (2), Windows Unicode first.
    const names = {}, english = {};
    const no = t.name.off, count = buf.readUInt16BE(no + 2), strings = no + buf.readUInt16BE(no + 4);
    for (let i = 0; i < count; i++) {
      const o = no + 6 + i * 12, plat = buf.readUInt16BE(o), lang = buf.readUInt16BE(o + 4), id = buf.readUInt16BE(o + 6), len = buf.readUInt16BE(o + 8), so = strings + buf.readUInt16BE(o + 10);
      if (id !== 1 && id !== 2) continue;
      let str = '';
      if (plat === 1) str = buf.toString('latin1', so, so + len); else for (let k = 0; k + 1 < len; k += 2) str += String.fromCharCode(buf.readUInt16BE(so + k));
      if (plat === 3 && lang === 0x409) english[id] = str;
      if (plat === 3 || !names[id]) names[id] = str;
    }
    Object.assign(names, english); // a Windows font is named in many languages
    // cmap format 4 (the basic plane) gives letter -> glyph; hmtx gives each glyph's width.
    const co = t.cmap.off, subs = buf.readUInt16BE(co + 2);
    let f4 = 0;
    for (let i = 0; i < subs; i++) { const o = co + 4 + i * 8, plat = buf.readUInt16BE(o), enc = buf.readUInt16BE(o + 2), so = co + buf.readUInt32BE(o + 4); if (buf.readUInt16BE(so) === 4 && (plat === 3 && enc === 1 || (plat === 0 && !f4))) f4 = so; }
    const numH = buf.readUInt16BE(t.hhea.off + 34);
    const adv = (g) => buf.readUInt16BE(t.hmtx.off + Math.min(g, numH - 1) * 4);
    const widths = new Map(), ink = new Map();
    // Where a letter's own ink starts and stops (glyf table), so big rows can be packed by eye, not by row height.
    const longLoca = buf.readInt16BE(t.head.off + 50) === 1;
    const reach = (g) => {
      if (!t.glyf || !t.loca) return null;
      const at = (i) => (longLoca ? buf.readUInt32BE(t.loca.off + i * 4) : buf.readUInt16BE(t.loca.off + i * 2) * 2);
      const a = at(g), b = at(g + 1);
      return b > a ? [buf.readInt16BE(t.glyf.off + a + 4) / upm, buf.readInt16BE(t.glyf.off + a + 8) / upm] : null;
    };
    if (f4) {
      const segX2 = buf.readUInt16BE(f4 + 6), ends = f4 + 14, starts = ends + segX2 + 2, deltas = starts + segX2, ranges = deltas + segX2;
      for (let s = 0; s < segX2; s += 2) {
        const end = buf.readUInt16BE(ends + s), start = buf.readUInt16BE(starts + s), delta = buf.readUInt16BE(deltas + s), ro = buf.readUInt16BE(ranges + s);
        for (let c = start; c <= end && c <= last && c < 0xffff; c++) {
          let g;
          if (ro === 0) g = (c + delta) & 0xffff;
          else { const p = ranges + s + ro + (c - start) * 2; if (p + 2 > buf.length) continue; g = buf.readUInt16BE(p); if (g) g = (g + delta) & 0xffff; }
          if (g) { widths.set(c, adv(g) / upm); const k = reach(g); if (k) ink.set(c, k); }
        }
      }
    }
    const avg = widths.size ? [...'etaoinshrdlucmETAOINSHRDLU'].reduce((a, ch) => a + (widths.get(ch.charCodeAt(0)) || 0.6), 0) / 26 : 0.6;
    const em = Math.round(upm / (asc + desc) * 1000) / 1000;
    return { family: names[1] || '', sub: names[2] || '', upm, em, ascent: Math.round(asc / (asc + desc) * 1000) / 1000, avg: Math.round(avg * 1000) / 1000, widths, ink, italic: /italic/i.test(names[2] || '') };
  } catch { return null; }
}
/** A stand-in for when the font file cannot be read: a plain sans, sized like the bundled ones. */
const FALLBACK_FONT = { family: 'Arial', sub: 'Regular', em: 0.87, ascent: 0.8, avg: 0.56, widths: new Map(), ink: new Map(), italic: false };

/** How wide a piece of text draws, in caption-size units (multiply by the caption size for pixels). */
function textWidth(text, font) {
  const f = font || FALLBACK_FONT;
  let w = 0;
  for (const ch of String(text)) w += T.letterWidth(ch, f);
  return w * f.em;
}

// ---------------------------------------------------------------- the words

const showWord = (w) => String(w == null ? '' : w).normalize('NFC').replace(/[{}\\]/g, '').replace(/\s+/g, ' ').trim().slice(0, 60);
/** A word reduced to what can be compared with what the speech model heard. */
const plain = (w) => String(w || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]+/gu, '');

const MAX_LINE_WORDS = 10;
// A dash, a bullet or a row of notes and emoji is not sung, so it gets no time and no place on the screen.
const SUNG = /[\p{L}\p{N}&+%$@#]/u;
// Japanese, Chinese and Thai are written without spaces, so a whole line looks like one word. It is cut where its words end,
// into bites of about two to six letters that light up one after another like words do.
const UNSPACED = /[\u3040-\u30FF\u4E00-\u9FFF\u3400-\u4DBF\u0E00-\u0EFF]/, SOLID = /^[\u4E00-\u9FFF\u3400-\u4DBF\u30A0-\u30FF]/;
function bites(word) {
  if (!UNSPACED.test(word) || [...word].length < 5 || typeof Intl === 'undefined' || !Intl.Segmenter) return [word];
  const thai = /[\u0E00-\u0EFF]/.test(word), max = thai ? 12 : 6, out = [];
  for (const { segment, isWordLike } of new Intl.Segmenter(thai ? 'th' : /[\u3040-\u30FF]/.test(word) ? 'ja' : 'zh', { granularity: 'word' }).segment(word)) {
    const last = out[out.length - 1], n = last ? [...last].length : 0, add = [...segment].length;
    // Little endings stay with the word before them; a new word starts with a full character.
    if (last && (!isWordLike || (n + add <= max && (thai ? n < 5 : n < 2 || !SOLID.test(segment))))) out[out.length - 1] += segment; else out.push(segment);
  }
  return out;
}
/** Pasted lyrics -> lines of words. Blank lines and section tags like [Chorus] are left out, and a very long line (words pasted as one block) is cut into short ones. */
function parseLyrics(text) {
  const out = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!line || /^\(?\s*(x\d+|instrumental|intro|outro)\s*\)?$/i.test(line)) continue;
    const words = line.split(' ').flatMap(bites).map((w) => showWord(w.replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, ''))).filter((w) => SUNG.test(w));
    const n = Math.ceil(words.length / MAX_LINE_WORDS), per = words.length / n;
    if (words.length <= 16) { if (words.length) out.push(words); } else for (let i = 0; i < n; i++) out.push(words.slice(Math.round(i * per), Math.round((i + 1) * per)));
  }
  return out.slice(0, 600);
}

/** The words the speech model heard -> lines: a new line after a pause, after a full stop or comma, or when the line is long. */
function linesFromHeard(heard, { maxWords = 7, pause = 0.7 } = {}) {
  const lines = [];
  let cur = null;
  for (const h of heard || []) {
    const w = showWord(h && h.w), s = num(h && h.s, NaN), e = num(h && h.e, NaN);
    if (!SUNG.test(w) || !(e > s)) continue;
    const last = cur && cur.words[cur.words.length - 1];
    if (!cur || s - last.e > pause || cur.words.length >= maxWords || /[.,!?;:]$/.test(last.w)) { cur = { words: [] }; lines.push(cur); }
    cur.words.push({ w, s: r3(s), e: r3(e) });
  }
  return lines;
}

// Two words count as the same when they match, or nearly match (a letter or two apart on longer words).
function near(a, b) {
  if (a === b) return true;
  if (a.length < 4 || b.length < 4 || Math.abs(a.length - b.length) > 2) return false;
  const m = a.length, n = b.length;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n] <= (Math.max(m, n) >= 7 ? 2 : 1);
}

/**
 * Put pasted lyrics on the times the speech model heard. Words that match what was heard take the
 * heard time. Words that were not heard are placed between their matched neighbours and marked
 * `g` (a guess), so the page can show which ones still need a look.
 */
function alignLyrics(textLines, heard, { start = 0, end = 0 } = {}) {
  const want = [];
  textLines.forEach((line, li) => line.forEach((w, wi) => want.push({ li, wi, w, k: plain(w) })));
  const got = (heard || []).filter((h) => h && num(h.e, 0) > num(h.s, 0) && plain(h.w)).map((h) => ({ k: plain(h.w), s: Number(h.s), e: Number(h.e) }));
  const m = want.length, n = got.length;
  if (!m) return { lines: [], matched: 0, total: 0 };
  if (!n) return { ...spreadLyrics(textLines, start, end), matched: 0 };
  // Longest run of matches in order (the classic table), then walk it back.
  const W = n + 1, score = new Uint16Array((m + 1) * W);
  for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++) {
    score[i * W + j] = want[i - 1].k && near(want[i - 1].k, got[j - 1].k) ? score[(i - 1) * W + j - 1] + 1 : Math.max(score[(i - 1) * W + j], score[i * W + j - 1]);
  }
  const hit = new Array(m).fill(-1);
  for (let i = m, j = n; i > 0 && j > 0;) {
    if (want[i - 1].k && near(want[i - 1].k, got[j - 1].k) && score[i * W + j] === score[(i - 1) * W + j - 1] + 1) { hit[i - 1] = j - 1; i--; j--; }
    else if (score[(i - 1) * W + j] >= score[i * W + j - 1]) i--; else j--;
  }
  const times = new Array(m).fill(null);
  let matched = 0;
  for (let i = 0; i < m; i++) if (hit[i] >= 0) { times[i] = { s: got[hit[i]].s, e: got[hit[i]].e, g: false }; matched++; }
  // A word that was heard in two pieces ("street lights"), or two words heard as one, still has a real time.
  for (let i = 0, last = -1; i < m; i++) {
    if (hit[i] >= 0) { last = hit[i]; continue; }
    if (times[i]) continue;
    let to = n; for (let k = i + 1; k < m; k++) if (hit[k] >= 0) { to = hit[k]; break; }
    for (let j = last + 1; j < to && !times[i]; j++) {
      if (j + 1 < to && want[i].k && got[j].k + got[j + 1].k === want[i].k) { times[i] = { s: got[j].s, e: got[j + 1].e, g: false }; matched++; last = j + 1; }
      else if (i + 1 < m && hit[i + 1] < 0 && want[i].k && want[i + 1].k && want[i].k + want[i + 1].k === got[j].k) {
        const mid = got[j].s + (got[j].e - got[j].s) * want[i].k.length / got[j].k.length;
        times[i] = { s: got[j].s, e: mid, g: false }; times[i + 1] = { s: mid, e: got[j].e, g: false }; matched += 2; last = j;
      }
    }
  }
  // Fill each run of unheard words between the matched words on either side, by word length.
  // start and end say where to put words nobody heard at all. What was heard outside them keeps its own time.
  const from = Math.max(0, num(start, 0)), till = num(end, 0) > from ? Number(end) : Math.max(from + 1, got[n - 1].e);
  const lo = matched && got[0].s < from ? 0 : from, hi = matched ? Math.max(till, got[n - 1].e + 0.5) : till;
  for (let i = 0; i < m;) {
    if (times[i]) { i++; continue; }
    let j = i; while (j < m && !times[j]) j++;
    const before = i > 0 ? times[i - 1].e : null, after = j < m ? times[j].s : null;
    const count = j - i, per = 0.38;
    let a, b;
    if (before != null && after != null) { a = before; b = Math.max(after, before + count * MIN_WORD); }
    else if (before != null) { a = before + 0.05; b = Math.min(hi, a + count * per); if (b <= a) b = a + count * MIN_WORD; }
    else if (after != null) { b = after - 0.05; a = Math.max(lo, b - count * per); if (b <= a) { a = Math.max(0, b - count * MIN_WORD); } }
    else { a = lo; b = hi; }
    const weights = want.slice(i, j).map((x) => Math.max(2, x.w.length));
    const sum = weights.reduce((x, y) => x + y, 0), span = Math.max(count * MIN_WORD, b - a);
    let at = a;
    for (let k = i; k < j; k++) { const d = span * weights[k - i] / sum; times[k] = { s: at, e: at + d * 0.92, g: true }; at += d; }
    i = j;
  }
  const lines = textLines.map(() => ({ words: [] }));
  want.forEach((x, i) => { const t = times[i]; lines[x.li].words.push({ w: x.w, s: r3(t.s), e: r3(Math.max(t.e, t.s + MIN_WORD)), ...(t.g ? { g: true } : {}) }); });
  return { lines: tidyLines(lines), matched, total: m };
}

/** No singing was heard: lay the pasted lines out evenly across the part of the song that was asked for. Every word is a guess. */
function spreadLyrics(textLines, start, end) {
  const lo = Math.max(0, num(start, 0)), hi = Math.max(lo + 1, num(end, lo + 1));
  const all = textLines.flat();
  const weights = all.map((w) => Math.max(2, String(w).length) + 1);
  const sum = weights.reduce((a, b) => a + b, 0) + textLines.length * 3;
  const lines = [];
  let at = lo, k = 0;
  for (const line of textLines) {
    const words = [];
    for (const w of line) { const d = (hi - lo) * weights[k++] / sum; words.push({ w: showWord(w), s: r3(at), e: r3(at + d * 0.9), g: true }); at += d; }
    at += (hi - lo) * 3 / sum;
    if (words.length) lines.push({ words });
  }
  return { lines, matched: 0, total: all.length };
}

/**
 * Words in order, none on top of another, none shorter than a blink, none outside the song.
 * Used on everything that comes from the page before it is saved or made into a file.
 */
function tidyLines(lines, duration) {
  const out = [];
  const dur = num(duration, 0) > 0 ? Number(duration) : Infinity;
  let floor = 0;
  for (const line of Array.isArray(lines) ? lines.slice(0, 600) : []) {
    const words = [];
    for (const w of (line && Array.isArray(line.words) ? line.words : []).slice(0, 40)) {
      const text = showWord(w && w.w);
      if (!text) continue;
      let s = clamp(num(w.s, floor), 0, Math.max(0, dur - MIN_WORD));
      if (s < floor) s = Math.min(floor, Math.max(0, dur - MIN_WORD));
      let e = clamp(num(w.e, s + 0.3), s + MIN_WORD, dur);
      if (e < s + MIN_WORD) e = s + MIN_WORD;
      words.push({ w: text, s: r3(s), e: r3(e), ...(w.g ? { g: true } : {}) });
      floor = r3(e);
    }
    if (words.length) out.push({ words });
  }
  return out;
}

// ---------------------------------------------------------------- the project

/** A new project. An empty font or colour means "the template's own". */
function defaultProject() {
  return {
    v: 2, audio: '', title: '', artist: '', mode: 'lyrics', lines: [], text: '', wordsFrom: 'none',
    template: 'colour-fill', font: '', size: 1, textColor: '', accent: '',
    background: { kind: 'template', color: '#1B1464', files: [], dim: null }, visual: 'none',
    aspect: '9:16', range: { start: 0, end: 0 }, titleCard: true,
  };
}

/** A project from the first lyric page (four looks) keeps its song, words, timing, colours and background, and opens with the closest template. */
function upgradeProject(p) {
  if (p.template || !p.style) return p;
  const bg = p.background && typeof p.background === 'object' ? p.background : {}, not = (v, d) => (v && String(v).toUpperCase() !== d ? v : '');
  return {
    ...p, v: 2, template: T.OLD_STYLES[p.style] || 'colour-fill', font: not(p.font, 'MONTSERRAT'), textColor: not(p.textColor, '#FFFFFF'), accent: not(p.accent, '#B6F23A'),
    background: bg.kind === 'image' || bg.kind === 'video' ? { ...bg, files: [bg.file], dim: bg.dim === 0.35 ? null : bg.dim } : not(bg.color, '#0E0F12') ? { kind: 'solid', color: bg.color, files: [], dim: null } : { kind: 'template', files: [], dim: null },
  };
}

/** Whatever the page sends becomes a project that is safe to draw and to render. `duration` is the song's real length. */
function normalizeProject(input, { duration = 0, fonts = null } = {}) {
  const d = defaultProject(), p = upgradeProject(input && typeof input === 'object' ? input : {});
  const dur = Math.max(0, num(duration, 0));
  const bg = p.background && typeof p.background === 'object' ? p.background : {};
  const fontIds = (fonts || FONTS).map((f) => f.id);
  const files = [...new Set((Array.isArray(bg.files) && bg.files.length ? bg.files : [bg.file]).map((f) => String(f || '')).filter(Boolean))].slice(0, bg.kind === 'video' ? 1 : MAX_PICTURES);
  const out = {
    v: 2,
    audio: String(p.audio || ''),
    title: cleanText(p.title, 80), artist: cleanText(p.artist, 60),
    mode: p.mode === 'instrumental' ? 'instrumental' : 'lyrics',
    lines: tidyLines(p.lines, dur || undefined),
    text: String(p.text || '').slice(0, 20000),
    wordsFrom: ['paste', 'heard', 'spread', 'none'].includes(p.wordsFrom) ? p.wordsFrom : 'none',
    template: T.templateOf(p.template || d.template).id,
    font: p.font ? fontIdFor(p.font, fontIds) || '' : '',
    size: Math.round(clamp(num(p.size, 1), 0.6, 1.2) * 100) / 100,
    textColor: hex(p.textColor, ''), accent: hex(p.accent, ''),
    background: {
      kind: BG_KINDS.includes(bg.kind) ? bg.kind : 'template',
      color: hex(bg.color, d.background.color),
      files,
      dim: bg.dim == null || !Number.isFinite(Number(bg.dim)) ? null : Math.round(clamp(Number(bg.dim), 0, 0.9) * 100) / 100,
    },
    visual: VISUALS.includes(p.visual) ? p.visual : 'none',
    aspect: ASPECTS[p.aspect] ? p.aspect : d.aspect,
    range: { start: 0, end: 0 },
    titleCard: p.titleCard !== false,
  };
  if ((out.background.kind === 'image' || out.background.kind === 'video') && !files.length) out.background.kind = 'template';
  // With no length known (a save from the page) the start is kept as it was sent.
  const rs = clamp(num(p.range && p.range.start, 0), 0, dur ? Math.max(0, dur - 1) : Infinity);
  let re = num(p.range && p.range.end, 0);
  re = re > rs + 1 && (!dur || re < dur - 0.01) ? re : 0;
  out.range = { start: r3(rs), end: r3(re) };
  return out;
}

/** The part of the song that will be in the video: [start, end) in seconds of the song. */
function rangeOf(project, duration) {
  const dur = Math.max(0, num(duration, 0));
  const start = clamp(num(project.range && project.range.start, 0), 0, Math.max(0, dur - 0.5));
  const end = project.range && project.range.end > start ? Math.min(dur, project.range.end) : dur;
  return { start: r3(start), end: r3(end), length: r3(Math.max(0, end - start)) };
}

/**
 * The part of the song to start with for a short video: the loudest stretch, moved to the start of a line
 * when the words are known. `peaks` is the outline of the song (peaksOf), `perSec` values a second.
 */
function bestStart(peaks, { perSec = 100, duration = 0, length = 30, lines = [] } = {}) {
  if (!(duration > length + 1)) return 0;
  const sum = new Float64Array(peaks.length + 1);
  for (let i = 0; i < peaks.length; i++) sum[i + 1] = sum[i] + peaks[i];
  const loud = (t) => { const a = Math.min(peaks.length, Math.floor(t * perSec)), b = Math.min(peaks.length, Math.floor((t + length) * perSec)); return b > a ? (sum[b] - sum[a]) / (b - a) : 0; };
  const last = duration - length, words = (lines || []).flatMap((l) => l.words || []);
  const starts = (lines || []).filter((l) => l.words && l.words.length).map((l) => Math.max(0, l.words[0].s - 0.4)).filter((t) => t <= last);
  const tries = starts.length ? starts : Array.from({ length: Math.floor(last) + 1 }, (_, i) => i);
  let best = 0, top = -1;
  for (const t of tries) { const sung = words.length ? words.reduce((n, w) => n + (w.s >= t && w.e <= t + length ? w.e - w.s : 0), 0) / length : 0; const v = loud(t) / 255 + sung * 0.6; if (v > top + 0.002) { top = v; best = t; } }
  return r3(best);
}

/** Why a project cannot be made into a video yet, in plain words. Empty when it can. */
function blockers(project, { duration = 0, hasFile = () => true } = {}) {
  const out = [];
  if (!project.audio) out.push('Pick a song first.');
  else if (!(duration > 0)) out.push('This song could not be read.');
  else if (duration > MAX_SONG_SEC) out.push('This file is longer than 20 minutes. Pick a shorter one.');
  if (project.mode === 'lyrics' && !project.lines.length) out.push('There are no words yet. Paste the words, or let LimeSauce listen for them.');
  if (project.mode === 'instrumental' && !project.title) out.push('Give the song a title for the title card.');
  if (['image', 'video'].includes(project.background.kind) && project.background.files.some((f) => !hasFile(f))) out.push('A background file is not there any more. Pick it again, or use the template background.');
  if (project.audio && duration > 0 && rangeOf(project, duration).length < 2) out.push('The part to export is shorter than 2 seconds.');
  return out;
}

// ---------------------------------------------------------------- the plan (what is where, and when)

/** Which picture shows when: a new one as a line starts, never faster than every 1.6 seconds, never slower than every 5. */
function planShots(files, pages, length) {
  if (files.length < 2) return [{ file: files[0], from: 0, to: length }];
  const cutsAt = [0];
  const marks = pages.map((p) => p.show[0]).filter((t) => t > 0.5);
  for (let guard = 0; guard < 2000; guard++) {
    const last = cutsAt[cutsAt.length - 1], next = marks.find((t) => t >= last + 1.6 && t <= last + 5) ?? last + 3;
    if (next >= length - 0.8) break;
    cutsAt.push(r3(next));
  }
  return cutsAt.map((t, i) => ({ file: files[i % files.length], from: t, to: cutsAt[i + 1] ?? length }));
}

/**
 * Everything the preview and the file need to draw one project: the frame, the template, the words that
 * share the screen and when, the title card, the sound picture's box, the background. Times are seconds
 * from the start of the video (the start of the exported part of the song).
 */
function buildPlan(project, { duration, font = null, font2 = null } = {}) {
  const A = ASPECTS[project.aspect] || ASPECTS['9:16'];
  const W = A.w, H = A.h;
  const f = font || FALLBACK_FONT, tpl = T.templateOf(project.template);
  const range = rangeOf(project, duration);
  const colours = { ...tpl.colours, ...(project.textColor ? { text: project.textColor } : {}), ...(project.accent ? { accent: project.accent } : {}) };
  const instrumental = project.mode === 'instrumental';
  const visualOn = project.visual !== 'none';

  // Lines inside the exported part, with times from its start.
  const kept = [];
  if (!instrumental) for (const line of project.lines) {
    const words = line.words.filter((w) => w.e > range.start && w.s < range.end).map((w) => ({ w: w.w, s: r3(Math.max(0, w.s - range.start)), e: r3(Math.min(range.length, w.e - range.start)) }));
    if (words.length) kept.push({ words });
  }
  const pages = T.pagesOf(kept, tpl.words, range.length);

  // The title card. With no words it is the whole video; with words it fills the wait before the first line.
  let title = null;
  if (project.title && instrumental) title = { text: project.title, sub: project.artist, show: [0, range.length], y: visualOn ? 0.4 : 0.46 };
  else if (project.title && project.titleCard) {
    const until = pages.length ? Math.min(pages[0].show[0] - 0.1, 6) : Math.min(6, range.length);
    if (until >= 1.2) title = { text: project.title, sub: project.artist, show: [0, r3(until)], y: tpl.id === 'record' ? 0.68 : 0.46 };
  }

  // The sound picture: a band of columns. Its box is a whole number of mask pixels so it is enlarged without smoothing.
  let visual = null;
  if (visualOn) {
    const kind = project.visual, cols = kind === 'bars' ? VIS.bars : VIS.wave;
    const maskW = cols * VIS.pitch, k = Math.max(1, Math.floor(W * 0.84 / maskW)), kh = Math.max(1, Math.round(H * (instrumental ? 0.15 : 0.08) / VIS.rows));
    const w = maskW * k, h = VIS.rows * kh, cy = H * (instrumental ? 0.68 : 0.9);
    visual = { kind, cols, maskW, maskH: VIS.rows, scale: k, scaleY: kh, x: Math.round((W - w) / 2), y: Math.round(cy - h / 2), w, h, color: colours.accent, opacity: 0.9 };
  }

  const bg = project.background, media = bg.kind === 'image' || bg.kind === 'video';
  return {
    W, H, fps: FPS, duration: range.length, start: range.start, template: tpl.id, tpl, mode: project.mode, size: project.size,
    font: { id: project.font, family: f.family || 'Arial', em: f.em, ascent: f.ascent, italic: !!f.italic, bold: !!f.bold }, fontFacts: f,
    font2: font2 ? { bold: !!font2.bold, family: font2.family, em: font2.em, ascent: font2.ascent } : null, font2Facts: font2,
    colours, pages, title, visual, songTitle: project.title, songArtist: project.artist,
    background: { kind: bg.kind, color: bg.color, file: media ? bg.files[0] : '', files: bg.files, dim: media ? bg.dim ?? tpl.photo.amount : 0, wash: tpl.photo.wash, shots: bg.kind === 'image' ? planShots(bg.files, pages, range.length) : null },
  };
}

/** The caption file for a plan (see lyric-templates.cjs). */
const buildAss = (plan) => T.buildAss(plan);
/**
 * The caption files ffmpeg reads for a plan: name -> text. Scenery is kept apart from the words because drawing it
 * again for every frame took most of the time: what stands still is drawn once, what drifts softly is drawn small.
 */
function captionFiles(plan) {
  const a = T.buildAss(plan);
  return { ...(a.soft ? { 'soft.ass': a.soft } : {}), ...(a.still ? { 'still.ass': a.still } : {}), 'lyrics.ass': a.rest };
}

// ---------------------------------------------------------------- the sound picture

// Bars: `bars` columns of how loud each pitch band is. Wave: `wave` columns of the shape of the sound right now.
const VIS = { bars: 48, wave: 64, pitch: 4, on: 3, rows: 96, rate: 16000, win: 1024 };

function fftMag(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) { let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) { const t = re[i]; re[i] = re[j]; re[j] = t; } }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
}

/**
 * A maker for the sound picture of one song. `pcm` is the song as mono 16-bit samples at VIS.rate.
 * frames(from, to) works out a stretch of video frames (30 a second); each frame is a row of
 * `bars` values and a row of `wave` values, 0 to 255. Frames must be asked for in order, because a
 * bar falls back slowly after a loud moment.
 */
function createVisual(pcm, { fps = FPS } = {}) {
  const n = pcm.length, total = Math.max(1, Math.ceil(n / VIS.rate * fps));
  const hann = new Float32Array(VIS.win);
  for (let i = 0; i < VIS.win; i++) hann[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (VIS.win - 1));
  // Band edges from 60 Hz to 6.5 kHz, evenly spaced by ear (log).
  const edges = [];
  for (let b = 0; b <= VIS.bars; b++) edges.push(Math.max(1, Math.round(60 * Math.pow(6500 / 60, b / VIS.bars) / (VIS.rate / VIS.win))));
  const re = new Float32Array(VIS.win), im = new Float32Array(VIS.win);
  const band = (f, out) => {
    const mid = Math.round(f / fps * VIS.rate), a = mid - VIS.win / 2;
    for (let i = 0; i < VIS.win; i++) { const k = a + i; re[i] = k >= 0 && k < n ? pcm[k] / 32768 * hann[i] : 0; im[i] = 0; }
    fftMag(re, im);
    for (let b = 0; b < VIS.bars; b++) {
      let m = 0;
      const lo = edges[b], hi = Math.max(lo + 1, edges[b + 1]);
      for (let k = lo; k < hi && k < VIS.win / 2; k++) { const v = re[k] * re[k] + im[k] * im[k]; if (v > m) m = v; }
      out[b] = Math.sqrt(m);
    }
  };
  // How loud this song gets, from a sample of its frames, so a quiet master still moves the bars.
  let ref = 1e-6, peak = 1;
  {
    const tmp = new Float32Array(VIS.bars), tops = [];
    const step = Math.max(1, Math.floor(total / 240));
    for (let f = 0; f < total; f += step) { band(f, tmp); let m = 0; for (const v of tmp) if (v > m) m = v; tops.push(m); }
    tops.sort((a, b) => a - b);
    ref = Math.max(1e-6, tops[Math.floor(tops.length * 0.95)] || 1e-6);
    for (let i = 0; i < n; i += 97) { const v = Math.abs(pcm[i]); if (v > peak) peak = v; }
  }
  const state = new Float32Array(VIS.bars), tmp = new Float32Array(VIS.bars);
  let nextFrame = 0;
  function frames(from, to) {
    const a = Math.max(0, from), b = Math.min(total, to);
    if (a !== nextFrame) { state.fill(0); for (let f = Math.max(0, a - 12); f < a; f++) step(f, null, null, 0); }
    const bars = new Uint8Array(Math.max(0, b - a) * VIS.bars), wave = new Uint8Array(Math.max(0, b - a) * VIS.wave);
    for (let f = a; f < b; f++) step(f, bars, wave, f - a);
    nextFrame = b;
    return { bars, wave };
  }
  function step(f, bars, wave, at) {
    band(f, tmp);
    for (let i = 0; i < VIS.bars; i++) {
      const db = 20 * Math.log10(Math.max(1e-9, tmp[i] / ref));
      const v = clamp((db + 14 * i / VIS.bars + 40) / 40, 0, 1);
      state[i] = v >= state[i] ? v : Math.max(v, state[i] - 0.085);
      if (bars) bars[at * VIS.bars + i] = Math.round(clamp(state[i], 0, 1) * 255);
    }
    if (wave) {
      const span = Math.round(VIS.rate / fps * 2), mid = Math.round(f / fps * VIS.rate), a0 = mid - span / 2, per = span / VIS.wave;
      for (let c = 0; c < VIS.wave; c++) {
        let m = 0;
        for (let k = Math.floor(a0 + c * per), end = Math.floor(a0 + (c + 1) * per); k < end; k++) { if (k >= 0 && k < n) { const v = Math.abs(pcm[k]); if (v > m) m = v; } }
        const edge = Math.sin(Math.PI * (c + 0.5) / VIS.wave);
        wave[at * VIS.wave + c] = Math.round(clamp(Math.sqrt(m / peak) * (0.35 + 0.65 * edge), 0, 1) * 255);
      }
    }
  }
  return { total, frames };
}

/** How tall a column is in mask rows for a value 0..255. The page uses the same rule. */
const columnRows = (v, kind) => (kind === 'bars' ? Math.max(1, Math.round(v / 255 * VIS.rows)) : Math.max(1, Math.round(v / 255 * VIS.rows / 2)) * 2);

/** One frame of the sound picture as a small grey picture (white = drawn). ffmpeg enlarges it without smoothing. */
function maskFrame(values, offset, kind, opacity = 0.9) {
  const cols = kind === 'bars' ? VIS.bars : VIS.wave, w = cols * VIS.pitch, h = VIS.rows;
  const buf = Buffer.alloc(w * h), ink = Math.round(clamp(opacity, 0, 1) * 255);
  for (let c = 0; c < cols; c++) {
    const rows = columnRows(values[offset + c], kind);
    const top = kind === 'bars' ? h - rows : Math.round((h - rows) / 2);
    for (let y = top; y < top + rows && y < h; y++) buf.fill(ink, y * w + c * VIS.pitch, y * w + c * VIS.pitch + VIS.on);
  }
  return buf;
}

/** The outline of the song for the timeline: `perSec` values a second, each the loudest moment of its slice, 0..255. */
function peaksOf(pcm, { perSec = 100, rate = VIS.rate } = {}) {
  const per = rate / perSec, count = Math.ceil(pcm.length / per), out = new Uint8Array(count);
  let top = 1;
  const raw = new Float32Array(count);
  for (let i = 0; i < count; i++) { let m = 0; for (let k = Math.floor(i * per), e = Math.min(pcm.length, Math.floor((i + 1) * per)); k < e; k++) { const v = Math.abs(pcm[k]); if (v > m) m = v; } raw[i] = m; if (m > top) top = m; }
  for (let i = 0; i < count; i++) out[i] = Math.round(raw[i] / top * 255);
  return out;
}

// ---------------------------------------------------------------- ffmpeg

const filterPath = (p) => `'${String(p).replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'")}'`;
const ffColor = (hexColor) => '0x' + String(hexColor).replace('#', '');

/** The size a file is drawn at: the full frame, or a small one for a preview (always even). */
function outSize(plan, width = 0) {
  const w = width > 0 && width < plan.W ? Math.round(width / 2) * 2 : plan.W;
  return { w, h: Math.round(w * plan.H / plan.W / 2) * 2 };
}
const maskInputArgs = (plan) => (plan.visual ? ['-f', 'rawvideo', '-pix_fmt', 'gray', '-s', `${plan.visual.maskW}x${plan.visual.maskH}`, '-r', String(plan.fps), '-i', 'pipe:0'] : []);

/**
 * The inputs and the picture chain for a plan: background, sound picture, words. It ends in [v]. With `from` it draws
 * the video from that frame on, `frames` of it, just as it looks in the whole video.
 */
function picture(plan, { fontsDir = 'fonts', width = 0, from = 0, frames = 0 } = {}) {
  const { w, h } = outSize(plan, width), k = w / plan.W;
  const first = plan.visual ? 1 : 0;
  const bg = T.background(plan, { w, h, firstInput: first, seconds: frames ? frames / plan.fps : plan.duration, from });
  const parts = [...bg.graph];
  let last = 'bg';
  if (plan.visual) {
    const v = plan.visual, vw = Math.round(v.w * k), vh = Math.round(v.h * k);
    parts.push(`[0:v]format=gray,scale=${vw}:${vh}:flags=neighbor[mask]`, `color=c=${ffColor(v.color)}:s=${vw}x${vh}:r=${plan.fps},format=yuva420p[ink]`, '[ink][mask]alphamerge[vis]');
    parts.push(`[bg][vis]overlay=x=${Math.round(v.x * k)}:y=${Math.round(v.y * k)}:eof_action=pass:format=auto[bgv]`);
    last = 'bgv';
  }
  // original_size ties blur to the video's own size: without it a small preview is blurred more than the finished file.
  const files = captionFiles(plan), blur = 0.55,
    subs = (name) => `subtitles=filename=${filterPath(name)}:original_size=${Math.round(plan.W * blur)}x${Math.round(plan.H * blur)}:fontsdir=${filterPath(fontsDir)}`,
    // The caption file is timed from the start of the video, so a later part is told what time it is.
    draw = (name) => (from && name !== 'still.ass' ? `setpts='round(PTS+${from}/${plan.fps}/TB)',${subs(name)},setpts='round(PTS-${from}/${plan.fps}/TB)'` : subs(name));
  // Drawn on black and on white: where the two differ, that much of the picture shows through. The picture is
  // multiplied by it and the drawing is added. (ffmpeg's own see-through captions make faint shapes far too faint.)
  const sheet = (name, sw, sh, cut, grow) => {
    const n = name.slice(0, 2), on = (c) => `color=c=${c}:s=${sw}x${sh}:r=${plan.fps},format=gbrp,${draw(name)}${cut}`;
    parts.push(`${on('black')},split[${n}b][${n}c]`, `${on('white')}[${n}w]`, `[${n}w][${n}b]blend=all_mode=difference${grow}[${n}t]`, `[${n}c]null${grow}[${n}d]`,
      `[${last}]format=gbrp[${n}p]`, `[${n}p][${n}t]blend=all_mode=multiply:eof_action=repeat[${n}m]`, `[${n}m][${n}d]blend=all_mode=addition:eof_action=repeat[${n}on]`);
    last = n + 'on';
  };
  const small = (n) => Math.max(2, Math.round(n / T.SOFT.get(plan.tpl.anim) / 2) * 2);
  if (files['soft.ass']) sheet('soft.ass', small(w), small(h), '', `,scale=${w}:${h}:flags=bicubic,format=gbrp`);
  if (files['still.ass']) sheet('still.ass', w, h, ',trim=end_frame=1', '');
  // in the finished file's own colour layout: a third quicker to draw on than full red, green and blue
  parts.push(`[${last}]format=yuv420p,${draw('lyrics.ass')},format=yuv420p[v]`);
  const inputs = [...maskInputArgs(plan), ...bg.inputs.flat()];
  return { inputs, count: first + bg.inputs.length, graph: parts.join(';') };
}

const START = ['-hide_banner', '-v', 'error', '-nostats', '-progress', 'pipe:1', '-y'];
const pictureCode = (plan, preview) => ['-c:v', 'libx264', '-preset', preview ? 'ultrafast' : 'veryfast', '-crf', preview ? '24' : '19', '-pix_fmt', 'yuv420p', '-g', String(plan.fps * 2),
  // film grain would otherwise make a 30 second video of 170 MB, which looks the same and is slow to send
  ...(preview ? [] : ['-maxrate', '24M', '-bufsize', '48M']),
  // Said in the file, so a player shows the same colours everywhere.
  '-color_range', 'tv'];
const soundIn = (plan, audio) => ['-ss', plan.start.toFixed(3), '-t', plan.duration.toFixed(3), '-i', audio];
const soundFades = (plan) => `aresample=48000,afade=t=in:d=0.05,afade=t=out:st=${Math.max(0, plan.duration - 0.4).toFixed(3)}:d=0.4`;
const soundCode = (preview) => ['-c:a', 'aac', '-b:a', preview ? '96k' : '192k', '-ac', '2', '-movflags', '+faststart'];

/** The whole video. The song keeps its own loudness, from the start of the exported part. A `width` makes a small, quick one (the preview). */
function exportArgs(plan, { audio, output, fontsDir = 'fonts', width = 0, preview = false }) {
  const p = picture(plan, { fontsDir, width });
  return [
    ...START, ...p.inputs, ...soundIn(plan, audio),
    '-filter_complex', p.graph + `;[${p.count}:a]${soundFades(plan)}[a]`,
    '-map', '[v]', '-map', '[a]', '-t', plan.duration.toFixed(3), '-r', String(plan.fps),
    ...pictureCode(plan, preview), ...soundCode(preview), output,
  ];
}

// Drawing the words uses one processor core however many there are, so a video is made in several parts at once and
// the parts are put together without touching their pictures again.
const framesOf = (plan) => Math.max(1, Math.ceil(plan.duration * plan.fps - 1e-3));
/**
 * The parts to make at the same time: [{ from, frames }], in order. Every part starts where a new group of pictures
 * would start anyway. `cores` and `freeMB` are what this PC has; a small PC, or a short video, gets fewer parts or one.
 */
function videoParts(plan, { cores = 4, freeMB = 4000, preview = false } = {}) {
  const total = framesOf(plan), group = preview ? 30 : plan.fps * 2, video = plan.background.kind === 'video';
  const most = Math.min(preview ? 3 : video ? 4 : 8, Math.floor(cores / (preview ? 4 : 3)), Math.floor(freeMB / (preview ? 250 : 900)), Math.floor(total / (preview ? 45 : group)));
  const n = Math.max(1, most), out = [];
  for (let i = 0; i < n; i++) { const at = (k) => (k >= n ? total : Math.round(total * k / n / group) * group), from = at(i), frames = at(i + 1) - from; if (frames > 0) out.push({ from, frames }); }
  return out;
}
/** One part of the video: pictures only. */
function partArgs(plan, { from, frames, output, fontsDir = 'fonts', width = 0, preview = false }) {
  const p = picture(plan, { fontsDir, width, from, frames });
  return [...START, ...p.inputs, '-filter_complex', p.graph, '-map', '[v]', '-frames:v', String(frames), '-r', String(plan.fps), ...pictureCode(plan, preview), output];
}
/** The finished parts, listed in a file, become one video with the song under it. */
function joinArgs(plan, { list, audio, output, preview = false }) {
  return [...START, '-f', 'concat', '-safe', '0', '-i', list, ...soundIn(plan, audio), '-map', '0:v:0', '-map', '1:a:0', '-t', plan.duration.toFixed(3),
    '-c:v', 'copy', '-af', soundFades(plan), ...soundCode(preview), output];
}

/** The song as plain samples for the timeline and the sound picture. */
const pcmArgs = (audio) => ['-hide_banner', '-v', 'error', '-i', audio, '-vn', '-ac', '1', '-ar', String(VIS.rate), '-f', 's16le', 'pipe:1'];

/** ffmpeg's -progress lines -> how far along, 0..100. */
function createProgressParser(duration, onProgress) {
  let rest = '', last = -1;
  const state = { percent: 0, fps: 0, speed: 0 };
  return (chunk) => {
    rest += chunk;
    const lines = rest.split(/\r?\n/);
    rest = lines.pop();
    for (const line of lines) {
      const i = line.indexOf('=');
      if (i < 0) continue;
      const k = line.slice(0, i).trim(), v = line.slice(i + 1).trim();
      if (k === 'out_time_us' || k === 'out_time_ms') { const s = Number(v) / 1e6; if (Number.isFinite(s) && duration > 0) state.percent = clamp(Math.round(s / duration * 1000) / 10, 0, 99.9); }
      else if (k === 'fps') state.fps = Number(v) || 0;
      else if (k === 'speed') state.speed = Number(String(v).replace('x', '')) || 0;
      else if (k === 'progress') {
        if (state.percent !== last) { last = state.percent; onProgress({ ...state, eta: state.speed > 0 && duration > 0 ? Math.round(duration * (1 - state.percent / 100) / state.speed) : null }); }
      }
    }
  };
}

const safeName = (s) => String(s || '').replace(/[<>:"/\\|?*\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 80);
/** The file name of an export: the song, the template and the shape, and a number when that name is taken. */
function outputName(project, { exists = () => false, dir = '' } = {}) {
  const base = safeName([project.artist, project.title].filter(Boolean).join(' - ')) || 'Lyric video';
  const look = project.mode === 'instrumental' ? 'no words' : T.templateOf(project.template).name.toLowerCase();
  const stem = `${base} (${look}, ${project.aspect.replace(':', 'x')})`;
  const sep = dir && !/[\\/]$/.test(dir) ? '/' : '';
  for (let i = 1; i < 500; i++) { const name = `${stem}${i > 1 ? ' ' + i : ''}.mp4`; if (!exists(dir + sep + name)) return name; }
  return `${stem} ${Date.now()}.mp4`;
}

/** A good moment for the poster: just before the first line goes, when all its words are up. A third of the way in when there are none. */
function posterTime(plan) {
  const p = plan.pages[0];
  return r3(clamp(p ? Math.max(p.words[p.words.length - 1].s + 0.35, p.show[1] - 0.35) : plan.duration / 3, 0, Math.max(0, plan.duration - 0.1)));
}

/** What ffmpeg or the speech model said, as one plain line for the page. The full text goes to the log. */
function plainError(kind, raw) {
  const s = String(raw || '');
  if (/No such file|does not exist/i.test(s)) return 'A file this video needs is not there any more.';
  if (/Invalid data found|moov atom not found|could not find codec|Unsupported codec/i.test(s)) return kind === 'background' ? 'The background file could not be read.' : 'This file could not be read as sound.';
  if (/No space left/i.test(s)) return 'The disk is full.';
  if (/Permission denied|Access is denied/i.test(s)) return 'Windows would not let LimeSauce write the file. Close it if it is open in another program.';
  if (kind === 'listen') return /CUDA|out of memory/i.test(s) ? 'The speech model ran out of graphics memory. Close other heavy apps and try again.' : 'The speech model stopped before it finished.';
  return kind === 'preview' ? 'The preview could not be drawn.' : 'The video could not be made.';
}

module.exports = {
  FPS, PREVIEW_VERSION, ASPECTS, FONTS, REPLACED_FONT_IDS, fontIdFor, fontForText, systemFontsFor, BG_KINDS, MAX_PICTURES, VISUALS, VIS, AUDIO_EXT, VIDEO_EXT, IMAGE_EXT, MAX_SONG_SEC, MIN_WORD,
  readFont, FALLBACK_FONT, textWidth, plain, parseLyrics, linesFromHeard, alignLyrics, spreadLyrics, tidyLines,
  defaultProject, upgradeProject, normalizeProject, rangeOf, bestStart, blockers, planShots, buildPlan, buildAss, captionFiles,
  createVisual, columnRows, maskFrame, peaksOf, filterPath, outSize, picture, exportArgs, videoParts, partArgs, joinArgs, pcmArgs, createProgressParser,
  safeName, outputName, posterTime, plainError,
};
