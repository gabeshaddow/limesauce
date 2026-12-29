// PNG-in-ICO writer (Windows Vista and later): 6-byte header, a 16-byte entry per image, then the PNG bytes.
function icoFrom(pngs) {
  const head = Buffer.alloc(6); head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(pngs.length, 4);
  let offset = 6 + 16 * pngs.length;
  const dir = pngs.map(({ size, buf }) => {
    const e = Buffer.alloc(16);
    e.writeUInt8(size >= 256 ? 0 : size, 0); e.writeUInt8(size >= 256 ? 0 : size, 1);
    e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6); e.writeUInt32LE(buf.length, 8); e.writeUInt32LE(offset, 12);
    offset += buf.length;
    return e;
  });
  return Buffer.concat([head, ...dir, ...pngs.map((p) => p.buf)]);
}
/** Reads an ICO back into { size, bytes } entries (used by the test and to check a build). */
function readIco(buf) {
  const n = buf.readUInt16LE(4);
  return Array.from({ length: n }, (_, i) => { const o = 6 + 16 * i; return { size: buf.readUInt8(o) || 256, bytes: buf.readUInt32LE(o + 8), offset: buf.readUInt32LE(o + 12) }; });
}
module.exports = { icoFrom, readIco };

// The sizes in the app icon. 16 and 24 come from the simplified marks, 32 and up from the full one.
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];
module.exports.ICO_SIZES = ICO_SIZES;

if (require.main === module) {
  // node brand/ico.cjs: brand/final/icon.ico from the rendered PNGs (run brand/jobs-icon.json first).
  const fs = require('node:fs'); const path = require('node:path');
  const dir = path.join(__dirname, 'final');
  const pngs = ICO_SIZES.map((size) => ({ size, buf: fs.readFileSync(path.join(dir, `icon-${size}.png`)) }));
  fs.writeFileSync(path.join(dir, 'icon.ico'), icoFrom(pngs));
  console.log('wrote brand/final/icon.ico with', ICO_SIZES.join(', '), 'px');
}
