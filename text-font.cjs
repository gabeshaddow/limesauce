// The font file ffmpeg's drawtext should use for some words. drawtext draws with one font and shows an empty box for
// every letter that font lacks, and the title fonts here have no Japanese, Korean, Chinese, Arabic, Thai or Hindi
// and no emoji. Windows has fonts that do. They are only looked up on this PC, never copied or shipped.
const fs = require('fs');
const path = require('path');
const { readFont, fontForText } = require('./lyric-core.cjs');

const known = new Map();
function facts(file) {
  if (!known.has(file)) { let f = null; try { const got = readFont(fs.readFileSync(file), { last: 0xFFFE }); if (got) f = { file, facts: got }; } catch { f = null; } known.set(file, f); }
  return known.get(file);
}

/** `file` itself when it has every letter in `text` (nearly always), else a Windows font that has them. */
function fontFileFor(file, text) {
  const t = String(text || '');
  if (!file || /^[\x00-\u007f\u2010-\u2026]*$/.test(t)) return file;
  const dir = path.join(process.env.SystemRoot || 'C:/Windows', 'Fonts');
  const own = facts(file);
  if (!own) return file;
  const f = fontForText(own, t, [], {}, (name) => facts(path.join(dir, name)));
  if (f && f.file && f.file !== file) return f.file;
  const emoji = path.join(dir, 'seguiemj.ttf');
  return /\p{Extended_Pictographic}/u.test(t) && fs.existsSync(emoji) ? emoji : file;
}

module.exports = { fontFileFor };
