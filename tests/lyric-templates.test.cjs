'use strict';
// The 24 lyric video templates (config/lyric-templates.json, drawn by lyric-templates.cjs): each one is complete, its
// own design, and really fills the frame with big words. The sizes are measured on real ffmpeg pictures, not on numbers.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const P = require('../paths.cjs');
const core = require('../lyric-core.cjs');
const T = require('../lyric-templates.cjs');

const ROOT = path.join(__dirname, '..'), FONTS = path.join(ROOT, 'config', 'lyrics-fonts'), PREVIEWS = path.join(ROOT, 'config', 'lyric-previews');
const ffmpeg = path.join(P.FFMPEG_DIR, 'ffmpeg.exe'), HAVE = fs.existsSync(ffmpeg);
const font = (f) => (f ? core.readFont(fs.readFileSync(path.join(FONTS, f))) : null);
const LINES = ['paper lanterns over the water', 'hold my hand until the morning', 'burn it bright and let it go'];
const said = (lines) => lines.map((l, i) => ({ words: l.split(' ').map((w, k, all) => ({ w, s: 0.4 + i * 3 + k * 2.7 / all.length, e: 0.4 + i * 3 + (k + 0.9) * 2.7 / all.length })) }));
const planOf = (t, over = {}, lines = LINES) => core.buildPlan(core.normalizeProject({ audio: 'a.mp3', titleCard: false, template: t.id, lines: said(lines), ...over }, { duration: 10 }), { duration: 10, font: font(t.font), font2: font(t.font2) });
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lyric-templates-test-'));
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }); } catch {} });

test('24 templates in six groups, each with its own name, words and colours', () => {
  assert.equal(T.TEMPLATES.length, 24);
  assert.deepEqual(T.GROUPS, ['Sing along', 'Big and loud', 'Soft', 'Handwritten', 'Night', 'Film and retro']);
  for (const g of T.GROUPS) assert.equal(T.TEMPLATES.filter((t) => t.group === g).length, 4, g);
  for (const k of ['id', 'name', 'hint']) assert.equal(new Set(T.TEMPLATES.map((t) => t[k])).size, 24, k + ' is not used twice');
  for (const t of T.TEMPLATES) {
    for (const c of ['text', 'accent', 'shade']) assert.match(t.colours[c], /^#[0-9A-F]{6}$/i, `${t.id} ${c}`);
    assert.ok(t.words >= 1 && t.words <= 8 && t.sample && t.photo.wash && t.photo.amount > 0, t.id);
    assert.ok(!/[\u2013\u2014]/.test(t.name + t.hint + t.sample), t.id + ' has no long dash');
    assert.equal(typeof T.DRAW[t.anim], 'function', `${t.id}: ${t.anim}`);
  }
});

test('no two templates share a font, a way to move and a layout', () => {
  assert.equal(new Set(T.TEMPLATES.map((t) => [t.font, t.anim, t.layout].join('|'))).size, 24);
  assert.equal(new Set(T.TEMPLATES.map((t) => t.anim)).size, 24, 'every one moves in its own way');
  assert.equal(new Set(T.TEMPLATES.map((t) => t.font)).size, 24, 'and has its own main font');
});

test('every font a template names ships with the app', () => {
  for (const t of T.TEMPLATES) for (const f of [t.font, t.font2].filter(Boolean)) assert.ok(font(f)?.family, `${t.id}: ${f}`);
});

test('every template ships a real moving preview, and all of them together stay under 6 MB', () => {
  const files = fs.readdirSync(PREVIEWS);
  assert.deepEqual(files.sort(), T.TEMPLATES.map((t) => t.id + '.mp4').sort());
  const total = files.reduce((n, f) => n + fs.statSync(path.join(PREVIEWS, f)).size, 0);
  assert.ok(total < 6e6, `${(total / 1e6).toFixed(2)} MB`);
  for (const f of files) assert.ok(fs.statSync(path.join(PREVIEWS, f)).size > 10000, f);
});

test('the caption file of every template and shape: real times, and nothing that is not a number', () => {
  const sec = (s) => { const [h, m, x] = s.split(':'); return h * 3600 + m * 60 + Number(x); };
  for (const t of T.TEMPLATES) for (const aspect of Object.keys(core.ASPECTS)) for (const kind of ['template', 'solid']) {
    const { script } = T.buildAss(planOf(t, { aspect, background: { kind, color: '#101418' } })), name = `${t.id} ${aspect} ${kind}`;
    assert.ok(!/NaN|undefined|Infinity|null/.test(script), name);
    const ev = script.split('\n').filter((l) => l.startsWith('Dialogue: '));
    assert.ok(ev.length >= 16, name);
    for (const l of ev) { const [, a, b] = l.split(','); assert.ok(sec(a) < sec(b) && sec(b) <= 10.01, `${name}: ${l.slice(0, 60)}`); }
    for (const w of new Set(LINES.join(' ').split(' '))) assert.ok(script.toLowerCase().replace(/\{[^}]*\}/g, '').includes(w[0]), name);
  }
});

/** Where the words are in real pictures: every frame with the words is compared with the same frame without them. */
function ink(t, plan, tag) {
  const dir = path.join(root, t.id + tag); fs.mkdirSync(path.join(dir, 'fonts'), { recursive: true });
  for (const f of [t.font, t.font2].filter(Boolean)) fs.copyFileSync(path.join(FONTS, f), path.join(dir, 'fonts', f));
  const w = Math.round(plan.W / 6), h = Math.round(plan.H / 6), wordy = /^Dialogue: \d+,[^,]+,[^,]+,[TU],/, lines = T.buildAss(plan).script.split('\n');
  // Big words only: a clock, a score or a song title in the corner does not count as filling the frame.
  // The giant first letter of Magazine is in the colour of the page and part of the background (its layer 1).
  const ghost = (l) => t.id === 'magazine' && l.startsWith('Dialogue: 1,');
  const big = (l) => Number((/\\fs([\d.]+)/.exec(l) || [])[1]) * plan.fontFacts.em > plan.W * 0.05;
  fs.writeFileSync(path.join(dir, 'a.ass'), lines.filter((l) => !l.startsWith('Dialogue') || (wordy.test(l) && big(l) && !ghost(l))).map((l) => l.replace(/\\[1-4]?c&H[0-9A-F]+&/gi, '').replace(/\\(1a|alpha)&H[0-9A-F]+&/gi, '')).join('\n'));
  const r = spawnSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', `color=black:s=${w}x${h}:r=5:d=9.6`, '-vf', 'subtitles=filename=a.ass:fontsdir=fonts,format=gray', '-f', 'rawvideo', '-'], { cwd: dir, maxBuffer: 1e9, windowsHide: true });
  assert.equal(r.status, 0, String(r.stderr));
  const out = [];
  for (let f = 0; f * w * h < r.stdout.length; f++) {
    let x0 = w, x1 = -1, y0 = h, y1 = -1;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (r.stdout[f * w * h + y * w + x] > 90) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    if (x1 >= 0) out.push({ x0: x0 / w, x1: (x1 + 1) / w, y0: y0 / h, y1: (y1 + 1) / h });
  }
  return out;
}
/** The first moment the words stay outside the frame for more than an entrance takes (0.4 s). */
const strays = (seen, up = true) => { let run = 0; return seen.find((b) => { run = b.x0 < 0.004 || b.x1 > 0.996 || (up && (b.y0 < 0.004 || b.y1 > 0.996)) ? run + 1 : 0; return run >= 3; }); };
// Words that run off the edge on purpose: the wall of repeated rows, the slam that lands from outside, the glitch slices.
const BLEEDS = new Set(['wall', 'slam', 'echo', 'glitch']);

test('the words are big: in every template they fill at least 60 percent of the width of a tall video, inside the frame', { skip: !HAVE }, () => {
  const report = [];
  for (const t of T.TEMPLATES) {
    const seen = ink(t, planOf(t), 'tall'), widest = Math.max(...seen.map((b) => b.x1 - b.x0));
    if (widest < 0.6) report.push(`${t.id}: ${widest.toFixed(2)} wide`);
    const out = !BLEEDS.has(t.id) && strays(seen, t.id !== 'scroll'); // the rolling song comes in at the bottom and leaves at the top
    if (out) report.push(`${t.id}: leaves the frame ${JSON.stringify(out)}`);
  }
  assert.deepEqual(report, []);
});

test('a very long word is made smaller so it still fits, in tall and in wide', { skip: !HAVE }, () => {
  const report = [];
  for (const aspect of ['9:16', '16:9']) for (const t of T.TEMPLATES.filter((x) => !BLEEDS.has(x.id))) {
    const seen = ink(t, planOf(t, { aspect }, ['Supercalifragilisticexpialidocious yes', 'short']), aspect.replace(':', 'x') + 'long');
    const bad = strays(seen, false);
    if (bad) report.push(`${t.id} ${aspect}: ${JSON.stringify(bad)}`);
  }
  assert.deepEqual(report, []);
});

test('scenery that stands still is drawn once: the caption files together hold every event, in the same order', () => {
  const lines = (s) => s.split('\n').filter((l) => l.startsWith('Dialogue: '));
  let quick = 0;
  for (const t of T.TEMPLATES) {
    const plan = planOf(t), files = core.captionFiles(plan), whole = lines(T.buildAss(plan).script);
    const sorted = whole.map((l, i) => ({ l, i, layer: Number(/^Dialogue: (\d+)/.exec(l)[1]) })).sort((a, b) => a.layer - b.layer || a.i - b.i).map((x) => x.l);
    assert.deepEqual([files['soft.ass'], files['still.ass'], files['lyrics.ass']].filter(Boolean).flatMap(lines), sorted, t.id);
    for (const l of files['still.ass'] ? lines(files['still.ass']) : []) assert.ok(!/\\(move|t|fad)\(/.test(l) && l.includes(',0:00:00.00,0:00:10.00,'), `${t.id}: this one changes: ${l.slice(0, 90)}`);
    const fc = core.exportArgs(plan, { audio: 'a.mp3', output: 'o.mp4' }).join(' ');
    for (const f of ['soft.ass', 'still.ass']) assert.equal(fc.includes(f), !!files[f], `${t.id} ${f}`);
    if (files['still.ass'] || files['soft.ass']) quick++;
  }
  assert.ok(quick >= 8, 'got ' + quick);
});

test('the quick way of drawing scenery gives the same picture as drawing everything for every frame', { skip: !HAVE }, () => {
  const song = path.join(root, 'quiet.wav'), report = [];
  spawnSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono', '-t', '10', song], { windowsHide: true });
  for (const t of T.TEMPLATES) {
    const plan = planOf(t), files = core.captionFiles(plan);
    if (!files['soft.ass'] && !files['still.ass']) continue;
    const whole = T.buildAss(plan).script, none = whole.split('\n').filter((l) => !l.startsWith('Dialogue')).join('\n');
    const shot = (tag, texts) => {
      const dir = path.join(root, `${t.id}-${tag}`); fs.mkdirSync(path.join(dir, 'fonts'), { recursive: true });
      for (const f of [t.font, t.font2].filter(Boolean)) fs.copyFileSync(path.join(FONTS, f), path.join(dir, 'fonts', f));
      for (const [n, x] of Object.entries(texts)) fs.writeFileSync(path.join(dir, n), x);
      const args = core.exportArgs(plan, { audio: song, output: 'o.mp4', width: 270, preview: true }); args.splice(args.lastIndexOf('-t'), 2, '-t', '1.2');
      const r = spawnSync(ffmpeg, args, { cwd: dir, windowsHide: true }); assert.equal(r.status, 0, t.id + ': ' + r.stderr);
      return spawnSync(ffmpeg, ['-v', 'error', '-ss', '1', '-i', 'o.mp4', '-frames:v', '1', '-vf', 'scale=90:160:flags=area', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'], { cwd: dir, windowsHide: true }).stdout;
    };
    // The same command, once with the split files and once with everything in the last file.
    const a = shot('fast', files), b = shot('slow', { 'soft.ass': none, 'still.ass': none, 'lyrics.ass': whole }), clear = shot('none', { 'soft.ass': none, 'still.ass': none, 'lyrics.ass': none });
    const off = (x, y) => x.reduce((n, v, i) => n + Math.abs(v - y[i]), 0) / x.length;
    if (off(a, b) > Math.max(2, off(b, clear) * 0.12)) report.push(`${t.id}: ${off(a, b).toFixed(2)} off, the drawing itself is ${off(b, clear).toFixed(2)}`);
  }
  assert.deepEqual(report, []);
});

test('a part that starts in the middle looks just like that moment of the whole video, in every template', { skip: !HAVE }, () => {
  const song = path.join(root, 'quiet2.wav'), report = [], pic = path.join(root, 'half.png');
  spawnSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono', '-t', '10', song], { windowsHide: true });
  spawnSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'gradients=s=640x640:c0=red:c1=blue:x0=0:y0=0:x1=640:y1=640:d=1', '-frames:v', '1', pic], { windowsHide: true });
  const same = (name, t, plan) => {
    const dir = path.join(root, 'part-' + name); fs.mkdirSync(path.join(dir, 'fonts'), { recursive: true });
    for (const f of [t.font, t.font2].filter(Boolean)) fs.copyFileSync(path.join(FONTS, f), path.join(dir, 'fonts', f));
    for (const [n, x] of Object.entries(core.captionFiles(plan))) fs.writeFileSync(path.join(dir, n), x);
    const run = (args) => { const r = spawnSync(ffmpeg, args, { cwd: dir, windowsHide: true, encoding: 'utf8' }); assert.equal(r.status, 0, name + ': ' + r.stderr); };
    const whole = core.exportArgs(plan, { audio: song, output: 'whole.mp4', width: 216, preview: true }); whole.splice(whole.lastIndexOf('-t'), 2, '-t', '5'); run(whole);
    run(core.partArgs(plan, { from: 120, frames: 30, output: 'part.mp4', width: 216, preview: true }));
    const at = (file, n) => spawnSync(ffmpeg, ['-v', 'error', '-i', file, '-vf', `select=eq(n\\,${n}),scale=54:96:flags=area`, '-frames:v', '1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'], { cwd: dir, windowsHide: true }).stdout;
    const off = (x, y) => (x.length && x.length === y.length ? x.reduce((n, v, i) => n + Math.abs(v - y[i]), 0) / x.length : 999);
    const d = Math.max(off(at('whole.mp4', 124), at('part.mp4', 4)), off(at('whole.mp4', 148), at('part.mp4', 28)));
    if (d > 3) report.push(`${name}: ${d.toFixed(2)}`);
  };
  for (const t of T.TEMPLATES) same(t.id, t, planOf(t));
  const t = T.TEMPLATES[0];
  same('picture', t, planOf(t, { background: { kind: 'image', file: pic } }));
  assert.deepEqual(report, []);
});

test('Hebrew and Arabic: rows start on the right and the letters of a word stay together', () => {
  const lines = ['\u05D0\u05D1 \u05D2\u05D3 \u05D4\u05D5 \u05D6\u05D7', '\u05D8\u05D9 \u05DB\u05DC'];
  for (const t of T.TEMPLATES) {
    const { script } = T.buildAss(planOf(t, { aspect: '16:9' }, lines));
    for (const l of script.split('\n').filter((x) => /^Dialogue/.test(x) && /[\u0590-\u05FF]/.test(x))) {
      assert.doesNotMatch(l, /\\fsp/, t.id);
      assert.doesNotMatch(l, /[\u0590-\u05FF]\{[^}]*\\frz/, t.id);
    }
  }
  const f = font('Montserrat-ExtraBold.ttf'), L = T.makeLayout({ W: 1920, H: 1080, font: f, tpl: { case: 'as-is' }, size: 1 });
  const row = (text) => L.block(text.split(' ').map((w) => ({ w })), { cx: 960, cy: 540, w: 1500, h: 80, maxE: 80 });
  const he = row(lines[1]), en = row('ab cd');
  assert.ok(he[0].x0 > he[1].x0 && he[0].text === lines[1].split(' ')[0]);
  assert.ok(en[0].x0 < en[1].x0);
});

test('quick singing: a written word is finished before its line fades, and colour never runs ahead of a word that is still coming in', () => {
  const at = (list) => [{ words: list.map(([w, s, e]) => ({ w, s, e })) }];
  const quick = at([['I', 2, 2.04], ['will', 2.05, 2.25], ['find', 2.3, 2.5], ['you', 2.52, 2.6], ['anyway', 2.62, 3]]);
  const make = (id) => core.buildPlan(core.normalizeProject({ audio: 'a.mp3', titleCard: false, template: id, lines: quick }, { duration: 6 }), { duration: 6, font: font(T.TEMPLATES.find((t) => t.id === id).font), font2: font(T.TEMPLATES.find((t) => t.id === id).font2) });
  const secs = (x) => x.split(':').reduce((n, v) => n * 60 + Number(v), 0);
  for (const id of ['diary', 'love-letter', 'chalk']) {
    let seen = 0;
    for (const l of T.buildAss(make(id)).script.split('\n')) {
      const m = /^Dialogue: \d+,([\d:.]+),([\d:.]+),T.*\\clip\([^)]*\)\\t\(0,(\d+),\\clip.*\\fad\(0,(\d+)\)/.exec(l); if (!m) continue; seen++;
      const len = (secs(m[2]) - secs(m[1])) * 1000;
      assert.ok(Number(m[3]) <= Math.max(100, len - Number(m[4])), id + ': ' + l.slice(-60));
    }
    assert.ok(seen >= 5, id);
  }
  const plan = make('colour-fill'), rows = T.buildAss(plan).script.split('\n').filter((l) => /^Dialogue: 3,/.test(l));
  const late = plan.pages.flatMap((p) => p.words.map((w) => w.s - p.show[0]));
  assert.ok(late.some((x) => x < 0.17), 'this song is quick enough to matter');
  rows.forEach((l, i) => { if (late[i] < 0.1) assert.match(l, /\\move\(/, 'the colour comes in together with the word'); });
});

test('two words next to each other never read as one, whatever space the font brings', () => {
  for (const t of T.TEMPLATES) {
    const L = T.makeLayout({ W: 1920, H: 1080, font: font(t.font), tpl: t, size: 1 }), b = { cx: 960, cy: 540, w: 1800, h: 200, maxE: 100 };
    const [a, z] = L.block([{ w: 'all' }, { w: 'night' }], b, { space: 0.8 }), n = font(t.font).widths.get(110);
    assert.ok(z.x0 - a.x0 - a.w >= n * a.E * 0.4, t.id);
  }
});

test('arcade: a word jumping in never covers the row above it', () => {
  const lines = [{ words: [{ w: 'all', s: 1, e: 1.4 }, { w: 'night', s: 1.5, e: 1.9 }, { w: 'long', s: 2, e: 2.6 }] }];
  const plan = core.buildPlan(core.normalizeProject({ audio: 'a.mp3', titleCard: false, template: 'arcade', lines }, { duration: 4 }), { duration: 4, font: font(T.TEMPLATES.find((t) => t.id === 'arcade').font) });
  const rows = T.buildAss(plan).script.split('\n').filter((l) => /^Dialogue: 4,/.test(l)).map((l) => [l.replace(/^.*\}/, ''), Number(/\\pos\([^,]+,([-\d.]+)/.exec(l)[1]), Number(/\\fs([\d.]+)/.exec(l)[1])]);
  for (const word of ['ALL', 'NIGHT', 'LONG']) {
    const ys = rows.filter((r) => r[0].trim() === word), rest = ys.at(-1);
    assert.ok(ys.length >= 5, word);
    for (const y of ys) assert.ok(rest[1] - y[1] <= rest[2] * 0.1, word + ' goes ' + (rest[1] - y[1]) + ' too high');
  }
});
