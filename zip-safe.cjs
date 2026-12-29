'use strict';
// Reads a zip file and unpacks only the files that were asked for, by name, flat into one folder.
// A zip can name its files anything, "..\\..\\Windows\\x.dll" and "C:\\x" included. So: one bad name, link or
// broken size anywhere refuses the whole zip, and the names inside never decide where a file is written.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { pipeline } = require('node:stream/promises');
const { Transform } = require('node:stream');

const EOCD = 0x06054b50, CENTRAL = 0x02014b50, LOCAL = 0x04034b50;
const MAX_ENTRIES = 20000;
const bad = (m) => Object.assign(new Error(m), { code: 'BAD_ZIP' });

/** True when this name stays inside the folder it is unpacked to, on Windows as well. */
function safeName(name) {
  const n = String(name || '');
  if (!n || n.length > 400 || /[\u0000-\u001f:*?"<>|]/.test(n)) return false;
  if (/^[\\/]/.test(n)) return false;
  return !n.split(/[\\/]/).some((p) => p === '..' || (p !== '.' && /[. ]$/.test(p)) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(p));
}

/** Every entry of the zip: { name, method, size, packed, crc, at }. Throws BAD_ZIP on anything out of order. */
async function listZip(file) {
  const fh = await fs.promises.open(file, 'r');
  try {
    const { size } = await fh.stat();
    const tailLen = Math.min(size, 65557);
    if (tailLen < 22) throw bad('This is not a zip file.');
    const tail = Buffer.alloc(tailLen);
    await fh.read(tail, 0, tailLen, size - tailLen);
    let e = tailLen - 22;
    while (e >= 0 && tail.readUInt32LE(e) !== EOCD) e--;
    if (e < 0) throw bad('This is not a zip file.');
    const count = tail.readUInt16LE(e + 10), cdSize = tail.readUInt32LE(e + 12), cdAt = tail.readUInt32LE(e + 16);
    if (count === 0xffff || cdAt === 0xffffffff || count > MAX_ENTRIES || cdAt + cdSize > size) throw bad('The zip is damaged.');
    const cd = Buffer.alloc(cdSize);
    await fh.read(cd, 0, cdSize, cdAt);
    const out = [];
    for (let i = 0, p = 0; i < count; i++) {
      if (p + 46 > cdSize || cd.readUInt32LE(p) !== CENTRAL) throw bad('The zip is damaged.');
      const nameLen = cd.readUInt16LE(p + 28), extra = cd.readUInt16LE(p + 30), note = cd.readUInt16LE(p + 32);
      const name = cd.toString('utf8', p + 46, p + 46 + nameLen);
      const attrs = cd.readUInt32LE(p + 38);
      const entry = { name, flags: cd.readUInt16LE(p + 8), method: cd.readUInt16LE(p + 10), crc: cd.readUInt32LE(p + 16), packed: cd.readUInt32LE(p + 20), size: cd.readUInt32LE(p + 24), at: cd.readUInt32LE(p + 42) };
      if (!safeName(name)) throw bad('The zip holds a file name that is not allowed.');
      if (((attrs >>> 16) & 0xf000) === 0xa000 || (attrs & 0x400)) throw bad('The zip holds a link, which is not allowed.');
      entry.dir = /[\\/]$/.test(name);
      out.push(entry);
      p += 46 + nameLen + extra + note;
    }
    return out;
  } finally { await fh.close(); }
}

const baseOf = (n) => n.split(/[\\/]/).filter(Boolean).pop() || '';
/** 'ffmpeg.exe' is that name; '*.dll' is every file with that ending. Case does not matter. */
const wants = (take, base) => take.some((t) => (t.startsWith('*.') ? base.toLowerCase().endsWith(t.slice(1).toLowerCase()) : base.toLowerCase() === t.toLowerCase()));

/** Unpack the wanted files flat into dir (made if needed). Returns their names. */
async function unpackZip(file, dir, take, { maxBytes = 2e9, signal = null } = {}) {
  const picked = new Map();
  for (const e of await listZip(file)) {
    const base = baseOf(e.name);
    if (e.dir || !wants(take, base) || picked.has(base.toLowerCase())) continue;
    picked.set(base.toLowerCase(), { ...e, base });
  }
  const list = [...picked.values()];
  if (list.reduce((n, e) => n + e.size, 0) > maxBytes) throw bad('The zip is far bigger inside than it should be.');
  await fs.promises.mkdir(dir, { recursive: true });
  const root = path.resolve(dir);
  for (const e of list) {
    if (e.flags & 1) throw bad('The zip is locked with a password.');
    if (e.method !== 0 && e.method !== 8) throw bad('The zip is packed in a way that cannot be read.');
    const head = Buffer.alloc(30);
    const fh = await fs.promises.open(file, 'r');
    try { await fh.read(head, 0, 30, e.at); } finally { await fh.close(); }
    if (head.readUInt32LE(0) !== LOCAL) throw bad('The zip is damaged.');
    const start = e.at + 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
    const out = path.join(root, e.base);
    if (path.dirname(out) !== root) throw bad('The zip holds a file name that is not allowed.');
    if (e.packed === 0) { await fs.promises.writeFile(out, ''); continue; }
    let n = 0, crc = 0;
    const count = new Transform({ transform(c, _enc, cb) { n += c.length; if (n > e.size) return cb(bad('The zip is damaged.')); if (zlib.crc32) crc = zlib.crc32(c, crc); cb(null, c); } });
    const steps = [fs.createReadStream(file, { start, end: start + e.packed - 1 }), ...(e.method === 8 ? [zlib.createInflateRaw()] : []), count, fs.createWriteStream(out)];
    await pipeline(...steps, signal ? { signal } : {});
    if (n !== e.size || (zlib.crc32 && (crc >>> 0) !== e.crc)) throw bad('The zip is damaged.');
  }
  return list.map((e) => e.base);
}

module.exports = { listZip, unpackZip, safeName };
