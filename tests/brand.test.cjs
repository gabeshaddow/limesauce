'use strict';
// brand/ guards: tokens.json matches tokens.css, the final icon is a real multi-size ICO, the lime mark is
// self-contained vector made by brand/build-lime.cjs, nothing borrows another company's name, and the boot splash is in the app.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const B = path.join(__dirname, '..', 'brand');

test('brand/tokens.json is generated from tokens.css and up to date', () => {
  const { build } = require('../brand/build-tokens.cjs');
  const fresh = build();
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(B, 'tokens.json'), 'utf8')), fresh, 'run node brand/build-tokens.cjs');
  assert.equal(fresh.color.dark['color-lime-500'], '#a3ff12');
  assert.equal(Object.keys(fresh.type.scale).length, 8);
});

test('final icon: ICO with every Windows size as PNG images, plus the PNG set at the right pixel sizes', () => {
  const { readIco, icoFrom, ICO_SIZES } = require('../brand/ico.cjs');
  const buf = fs.readFileSync(path.join(B, 'final', 'icon.ico'));
  const entries = readIco(buf);
  assert.deepEqual(entries.map((e) => e.size), [16, 24, 32, 48, 64, 128, 256]);
  assert.deepEqual(ICO_SIZES, [16, 24, 32, 48, 64, 128, 256]);
  for (const e of entries) {
    const png = buf.subarray(e.offset, e.offset + e.bytes);
    assert.equal(png.subarray(0, 4).toString('hex'), '89504e47', 'each image is a PNG');
    assert.equal(png.readUInt32BE(16), e.size, `the ${e.size} px entry really is ${e.size} px wide`);
  }
  for (const s of [16, 24, 32, 48, 64, 128, 256, 512, 1024]) {
    const png = fs.readFileSync(path.join(B, 'final', `icon-${s}.png`));
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [s, s], `icon-${s}.png is ${s} x ${s}`);
  }
  const round = readIco(icoFrom([{ size: 16, buf: Buffer.from('a') }, { size: 256, buf: Buffer.from('bc') }]));
  assert.deepEqual(round.map((e) => [e.size, e.bytes]), [[16, 1], [256, 2]]);
});

test('lime mark: the vector files match the generator and are self-contained', () => {
  const { build, VIEW, C, R, CUT } = require('../brand/build-lime.cjs');
  const files = build();
  for (const [name, svg] of Object.entries(files)) {
    assert.equal(fs.readFileSync(path.join(B, 'final', name), 'utf8').replace(/\r\n/g, '\n'), svg, `${name} is out of date: run node brand/build-lime.cjs`);
    assert.match(svg, /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" viewBox="/);
    assert.doesNotMatch(svg, /<image|<text|href="http|xlink:href/, `${name} has no raster, text or external refs`);
  }
  // measured on the logo image: arc centre and radius, a 45 degree cut, and the drip only on the big marks
  assert.deepEqual([C, R, CUT], [[380.5, 521.5], 244, 884.5]);
  assert.match(files['limesauce-mark.svg'], /A25.5 25.5/);
  assert.doesNotMatch(files['limesauce-mark-small.svg'], /A25.5 25.5/);
  assert.equal(VIEW.mark, '157 303 512 512');
  const app = path.join(__dirname, '..', 'renderer2');
  for (const f of ['src/brand/limesauce/mark.svg', 'src/brand/limesauce/mark-small.svg', 'public/limesauce-mark.svg']) assert.ok(fs.existsSync(path.join(app, f)), f);
});

test('one brand mark: the old logo options and play-wedge are gone', () => {
  assert.equal(fs.existsSync(path.join(B, 'logo')), false, 'brand/logo (the three old directions) is removed');
  assert.equal(fs.existsSync(path.join(B, 'build-logos.cjs')), false);
  for (const f of ['installer/header.html', 'installer/sidebar.html', 'banner/banner.html', 'splash/splash.html']) {
    const html = fs.readFileSync(path.join(B, f), 'utf8');
    assert.match(html, /limesauce-mark\.svg/, f + ' shows the lime mark');
    assert.doesNotMatch(html, /M371 256 L163\.7 116\.2/, f + ' has no old wedge');
  }
});

test('trademark guardrail: no other file-sharing brand is named in the brand folder', () => {
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  const art = walk(B).filter((f) => /\.(svg|html|css|md|cjs|py|json|txt)$/.test(f));
  assert.ok(art.length >= 12);
  for (const f of art) assert.doesNotMatch(fs.readFileSync(f, 'utf8'), /lime\s*wire/i, path.relative(B, f));
});

test('boot splash is the app boot screen, plain copy, with a reduced-motion fallback', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'renderer2', 'index.html'), 'utf8');
  const snip = fs.readFileSync(path.join(B, 'splash', 'splash-snippet.html'), 'utf8');
  assert.match(html, /<div id="root">[\s\S]*Cooking the sauce\.\.\.[\s\S]*<\/div>/);
  assert.ok(html.includes(snip.split('\n')[0].trim()), 'index.html carries the brand snippet');
  assert.match(snip, /prefers-reduced-motion: reduce/);
  assert.doesNotMatch(snip, /—/, 'no em dash');
});

test('installer art is 24-bit BMP at the NSIS sizes', () => {
  for (const [f, w, h] of [['sidebar.bmp', 164, 314], ['header.bmp', 150, 57]]) {
    const b = fs.readFileSync(path.join(B, 'installer', f));
    assert.equal(b.subarray(0, 2).toString(), 'BM');
    assert.deepEqual([b.readInt32LE(18), Math.abs(b.readInt32LE(22)), b.readUInt16LE(28)], [w, h, 24]);
  }
});
