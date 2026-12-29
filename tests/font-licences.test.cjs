'use strict';
// No font file ships without a known free licence (decided: the five commercial
// lyric fonts were swapped for free ones). Also checks that every lyric font is named the way libass
// finds it (the name stored in the file), and that old font names still resolve to their stand-ins.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const core = require('../lyric-core.cjs');

const ROOT = path.join(__dirname, '..');
const LYRIC_FONTS = path.join(ROOT, 'config', 'lyrics-fonts');
const manifest = JSON.parse(fs.readFileSync(path.join(LYRIC_FONTS, 'fonts.json'), 'utf8'));
const credits = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'credits.json'), 'utf8'));
const ITEMS = credits.groups.flatMap((g) => g.items);

// Licences that allow anyone to share the font, inside an app or on its own.
const FREE = /^(OFL-1\.1|SIL OFL 1\.1|Apache(-| )2\.0|MIT|Ubuntu Font Licence 1\.0)$/i;
const FONT_FILE = /\.(ttf|otf|ttc|woff2?)$/i;
const NOT_SHIPPED = [/^tests\//, /^docs\//, /^proof\//, /^scratchpad\//, /(^|\/)node_modules\//];
const COMMERCIAL = ['Boska-Variable.ttf', 'ThickSans.ttf', 'ChalkSans.ttf', 'DeFonte-Reduced-Leger.ttf', 'HelveticaNeueBlack.otf'];

const files = require('./repo-files.cjs').repoFiles();
const shipped = files.filter((f) => FONT_FILE.test(f) && !NOT_SHIPPED.some((r) => r.test(f)));
const inLyricFonts = (f) => f.startsWith('config/lyrics-fonts/');
const creditFor = (name) => ITEMS.find((i) => (i.code || []).includes('font:' + name));

test('the scan sees the shipped fonts', () => {
  assert.ok(shipped.length >= 8, `found ${shipped.length} font files`);
  assert.ok(shipped.some(inLyricFonts));
});

test('every font file that ships has a known free licence', () => {
  const bad = [];
  for (const f of shipped) {
    const name = path.basename(f);
    const row = inLyricFonts(f) ? manifest.fonts.find((m) => m.file === name) : null;
    const credit = creditFor(name);
    if (inLyricFonts(f) && !row) { bad.push(`${f}: not in config/lyrics-fonts/fonts.json`); continue; }
    if (row && !FREE.test(row.licence)) bad.push(`${f}: licence "${row.licence}" is not a known free licence`);
    if (!credit) bad.push(`${f}: no credit in config/credits.json`);
    else if (!FREE.test(credit.licence)) bad.push(`${f}: credit licence "${credit.licence}" is not a known free licence`);
    if (credit && credit.limits) bad.push(`${f}: its credit lists limits (${credit.limits})`);
  }
  assert.deepEqual(bad, []);
});

test('every lyric font sits next to its licence text and matches its listed file', () => {
  const onDisk = fs.readdirSync(LYRIC_FONTS).filter((n) => FONT_FILE.test(n)).sort();
  assert.deepEqual(manifest.fonts.map((m) => m.file).sort(), onDisk, 'fonts.json lists exactly the font files in the folder');
  for (const m of manifest.fonts) {
    const lic = fs.readFileSync(path.join(LYRIC_FONTS, m.licenceFile), 'utf8');
    assert.match(lic, m.licence === 'Apache-2.0' ? /Apache License\s+Version 2\.0/i : /SIL OPEN FONT LICENSE Version 1\.1/i, `${m.licenceFile} is the licence text`);
    const buf = fs.readFileSync(path.join(LYRIC_FONTS, m.file));
    assert.equal(crypto.createHash('sha256').update(buf).digest('hex'), m.sha256, `${m.file} is the file that was checked`);
    assert.equal(core.readFont(buf).family, m.family, `${m.file} family`);
    assert.match(m.source, /^https:\/\/github\.com\//, `${m.file} comes from an official repo`);
  }
});

test('the commercial lyric fonts are gone from the app', () => {
  for (const name of COMMERCIAL) assert.ok(!files.some((f) => path.basename(f) === name), `${name} must not ship`);
  for (const i of ITEMS) assert.doesNotMatch(i.name, /^(Boska|Thick Sans|Chalk Sans|DeFonte|Helvetica Neue)/, `credit ${i.name} is gone`);
});

test('old font names still resolve to their stand-ins', () => {
  // a project that names one of the old commercial fonts opens with its stand-in
  const ids = core.FONTS.map((f) => f.id);
  assert.equal(core.normalizeProject({ font: 'thicksans' }).font, 'jakarta');
  assert.equal(core.normalizeProject({ font: 'HelveticaNeueBlack' }).font, 'interblack');
  assert.equal(core.fontIdFor('anton', ids), 'anton');
});

test('every Lyric studio font is a free font that exists on disk', () => {
  const dirs = { lyrics: LYRIC_FONTS, templates: path.join(ROOT, 'hyperframes-templates', 'fonts') };
  for (const f of core.FONTS.filter((x) => dirs[x.dir])) {
    assert.ok(fs.existsSync(path.join(dirs[f.dir], f.file)), `${f.label}: ${f.file}`);
    const credit = creditFor(f.file);
    assert.ok(credit && FREE.test(credit.licence), `${f.file} has a free-licence credit`);
  }
});

test('lyric videos ask libass for each font by the name inside the file, and never for a made-up bold', () => {
  const T = require('../lyric-templates.cjs');
  for (const t of T.TEMPLATES) for (const file of [t.font, t.font2].filter(Boolean)) {
    const facts = core.readFont(fs.readFileSync(path.join(LYRIC_FONTS, file)));
    assert.equal(facts.family, manifest.fonts.find((m) => m.file === file).family, file);
  }
  const project = core.normalizeProject({ audio: 'a.mp3', lines: [{ words: [{ w: 'hi', s: 1, e: 2 }] }] }, { duration: 4 });
  const facts = core.readFont(fs.readFileSync(path.join(LYRIC_FONTS, 'CormorantGaramond-Light.ttf')));
  const plan = core.buildPlan(project, { duration: 4, font: facts });
  // the ASS Bold flag makes libass thicken a Light face (checked by eye on a libass render)
  for (const l of core.buildAss(plan).script.match(/^Style: .*$/gm)) assert.equal(l.split(',')[7], '0', l);
  assert.match(core.exportArgs(plan, { audio: 'a.mp3', output: 'o.mp4' }).join(' '), /fontsdir=/, 'without it libass sees only system fonts and draws Arial');
});
