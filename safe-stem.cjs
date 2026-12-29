'use strict';
// The name part of a file this app makes from something a person typed or picked. Letters of every language stay
// (a song called "één" or in Japanese keeps its name); what Windows refuses or a program could trip over goes.
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;
function safeStem(text, none = 'file', max = 60) {
  const s = [...String(text == null ? '' : text).normalize('NFC').replace(/[^\p{L}\p{N}\p{M}_ .-]+/gu, ' ').replace(/\s+/g, ' ').trim()].slice(0, max).join('').replace(/^[. ]+|[. ]+$/g, '');
  return !s ? none : RESERVED.test(s) ? s + ' file' : s;
}
const two = (n) => String(n).padStart(2, '0');
/** The date and time in a file name, by this PC's own clock: 2026-12-07 and 20261207-102030. */
const dayName = (d = new Date()) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
const timeName = (d = new Date()) => `${dayName(d).replace(/-/g, '')}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
module.exports = { safeStem, dayName, timeName };
