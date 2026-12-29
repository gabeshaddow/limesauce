'use strict';
// The caption looks and the headline (clip-looks.cjs): they fit, stay clear of the phone's buttons, follow the
// words, and the real ffmpeg draws every one of them with the fonts that ship with the app.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const L = require('../clip-looks.cjs');
const core = require('../clip-core.cjs');

const say = (text) => { let t = 0.4; return text.split(' ').map((w) => { const s = t, e = t + 0.12 + w.length * 0.045; t = e + (/[.?!]$/.test(w) ? 0.7 : 0.04); return { w, s: +s.toFixed(2), e: +e.toFixed(2) }; }); };
const WORDS = say('Most people quit right before it gets good. Stay one more week, and incomprehensibilities will feel ordinary. Then uh tell a friend?');
const DUR = WORDS[WORDS.length - 1].e + 0.5;
const SHAPES = [['9:16', 1080, 1920], ['1:1', 1080, 1080], ['16:9', 1920, 1080]];
const FF = require('../paths.cjs').FFMPEG_DIR, ffmpeg = path.join(FF, 'ffmpeg.exe'), HAVE = fs.existsSync(ffmpeg);
/** The box an item really covers, grown as far as it grows. */
function box(sc, i) { const g = Math.max(1, ...(i.grow || []).map((x) => x[1])), f = sc.fonts[i.f]; const w = i.k === 'b' ? i.w : L.measure(i.t, L.fontOf(f.file)) * i.z + (i.lw || 0) * 2, h = i.k === 'b' ? i.h : i.z * 0.95; return [i.x - w * g / 2, i.y - h * g / 2, i.x + w * g / 2, i.y + h * g / 2]; }

test('ten looks, each with a name, a hint and a font that ships with the app', () => {
  assert.equal(Object.keys(L.LOOKS).length, 10);
  for (const [id, l] of Object.entries(L.LOOKS)) {
    assert.ok(l.label && l.hint, id); assert.ok(!/[\u2014\u2013]/.test(l.label + l.hint));
    assert.equal(L.fontOf(l.file).family, l.font, id + ': the name inside the font file');
  }
  assert.deepEqual(['clean', 'bold', 'box', 'nonsense', 'none', 'lime'].map(L.lookId), ['pop', 'yellow', 'softbox', 'pop', 'none', 'lime']);
});
test('every look fits the picture and stays clear of the phone app buttons, at every size, in every shape', () => {
  for (const look of Object.keys(L.LOOKS)) for (const [aspect, w, h] of SHAPES) for (const size of ['s', 'm', 'l']) for (const layout of ['face', 'fit', 'square']) {
    const sc = L.scene({ words: WORDS, look, aspect, w, h, size, layout, duration: DUR, headline: 'Do not quit on a bad day, wait for the good one' }), S = L.SAFE[aspect];
    assert.ok(sc.items.length > 3);
    for (const i of sc.items) { const [x0, y0, x1, y1] = box(sc, i), at = `${look} ${aspect} ${size} ${layout} ${i.t || 'box'} ${[x0, y0, x1, y1].map(Math.round)}`; assert.ok(x0 >= w * 0.03 && x1 <= w * (aspect === '9:16' ? 0.93 : 0.97), at); assert.ok(y0 >= h * S.top - 2 && y1 <= h * S.bottom + h * 0.012, at); }
  }
});
test('nothing overlaps in time that should not: one group of words at a time, and no empty moments in the file', () => {
  for (const look of Object.keys(L.LOOKS)) {
    const sc = L.scene({ words: WORDS, look, w: 1080, h: 1920, duration: DUR });
    for (const i of sc.items) assert.ok(i.e - i.s >= 0.01, look + ' has a line that lasts no time');
    const times = [...L.toAss(sc).matchAll(/^Dialogue: \d,([\d:.]+),([\d:.]+),/gm)];
    assert.equal(times.length, sc.items.length); assert.ok(times.every((m) => m[1] !== m[2]), look);
    assert.ok(sc.items.every((i) => i.e <= DUR + 0.01));
  }
});
test('typed text cannot smuggle caption codes in, and a word with no letters is skipped', () => {
  const ass = L.toAss(L.scene({ words: [{ w: '{\\b1}hey', s: 0, e: 1 }, { w: '...', s: 1, e: 2 }], look: 'quiet', w: 1080, h: 1920, duration: 3, headline: 'My {\\fs900}title' }));
  assert.ok(!/fs900\}|\\b1/.test(ass)); assert.match(ass, /My fs900title/);
});
test('the headline fits in three rows, shows the whole time or only the start, and none is drawn when empty', () => {
  const long = 'The biggest lesson I learned came from a bad night on stage in front of 300 people';
  const sc = (o) => L.scene({ w: 1080, h: 1920, duration: 20, look: 'none', headline: long, ...o });
  const rows = sc({}).items.filter((i) => i.k === 't'); assert.ok(rows.length <= 3); assert.equal(rows.map((r) => r.t).join(' '), long);
  assert.equal(sc({}).items[0].e, 20); assert.equal(sc({ headlineFor: 'start' }).items[0].e, 4); assert.equal(sc({ headline: '  ' }).items.length, 0);
  const cam = L.scene({ w: 1080, h: 1920, duration: 20, look: 'pop', words: WORDS, layout: 'cam', seam: 0.36, headline: 'Short one' });
  const head = cam.items[0]; assert.ok(Math.abs(head.y - 0.36 * 1920) < 2, 'with a face on top the headline sits on the line below it');
  assert.ok(cam.items.filter((i) => i.l < 5).every((i) => i.y > head.y + head.h / 2), 'and the words stay under it');
});
test('real ffmpeg: every look is drawn, in its own colour, with no font falling back to another', { skip: !HAVE && 'ffmpeg is not on this PC', timeout: 120000 }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'looks-'));
  try {
    for (const [look, l] of Object.entries(L.LOOKS)) {
      fs.writeFileSync(path.join(dir, 'a.ass'), L.toAss(L.scene({ words: WORDS, look, w: 540, h: 960, duration: DUR })));
      const r = spawnSync(ffmpeg, ['-hide_banner', '-y', '-v', 'verbose', '-f', 'lavfi', '-i', 'color=0x406080:s=540x960:r=30:d=1.2', '-vf', `subtitles=filename=a.ass:fontsdir=${core.filterPath(L.FONTS_DIR)},select='eq(n,34)',format=rgb24`, '-frames:v', '1', '-f', 'rawvideo', 'out.rgb'], { cwd: dir, encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr.slice(-400));
      const picked = [...r.stderr.matchAll(/fontselect: \(([^,]+), \d+, \d+\) -> ([^,]+),/g)];
      assert.ok(picked.some((m) => m[1] === l.font && m[2].replace(/[-\s]/g, '').toLowerCase().startsWith(l.font.replace(/\s/g, '').toLowerCase().slice(0, 6))), look + ': ' + picked.map((m) => m[0]).join('; '));
      const px = fs.readFileSync(path.join(dir, 'out.rgb')); let changed = 0; for (let i = 0; i < px.length; i += 3) if (Math.abs(px[i] - 0x40) + Math.abs(px[i + 1] - 0x60) + Math.abs(px[i + 2] - 0x80) > 60) changed++;
      assert.ok(changed > 1500 && changed < 540 * 960 * 0.3, look + ' ' + changed);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
test('real ffmpeg: with the pauses cut, sound and picture are the same length to within a frame', { skip: !HAVE && 'ffmpeg is not on this PC', timeout: 120000 }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cuts-'));
  try {
    const src = path.join(dir, 'in.mp4');
    let r = spawnSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30000/1001:d=12', '-f', 'lavfi', '-i', 'sine=440:d=12', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', src]); assert.equal(r.status, 0);
    const words = []; for (let i = 0; i < 6; i++) words.push({ w: 'one', s: i * 1.8 + 0.2, e: i * 1.8 + 0.5 }, { w: 'two.', s: i * 1.8 + 0.6, e: i * 1.8 + 0.9 });
    const plan = core.planExport({ input: src, probe: { width: 640, height: 360, fps: 29.97, hasAudio: true }, start: 0, end: 11, words, edit: { reframe: 'fit', cut: true, captions: 'none' }, outDir: dir });
    assert.ok(plan.keep.length >= 5 && plan.playFor < 8, JSON.stringify(plan.keep));
    r = spawnSync(ffmpeg, core.previewArgs(plan, { output: path.join(dir, 'o.mp4') }), { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr);
    const p = JSON.parse(spawnSync(path.join(FF, 'ffprobe.exe'), ['-v', 'error', '-show_streams', '-of', 'json', path.join(dir, 'o.mp4')], { encoding: 'utf8' }).stdout).streams;
    const d = (k) => Number(p.find((x) => x.codec_type === k).duration);
    assert.ok(Math.abs(d('video') - plan.playFor) < 0.08, d('video') + ' vs ' + plan.playFor); assert.ok(Math.abs(d('video') - d('audio')) < 0.05, d('video') + ' vs ' + d('audio'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the headline is fully there on the first frame, which phones use as the cover', () => {
  for (const headlineFor of ['all', 'start']) {
    const heads = L.scene({ w: 1080, h: 1920, words: [], look: 'none', headline: 'We sold bread', headlineLook: 'white', headlineFor, duration: 20 }).items;
    assert.ok(heads.length >= 2); for (const i of heads) { assert.equal(i.s, 0); assert.equal(i.fade ? i.fade[0] : 0, 0); }
  }
});
test('captions get out of the way of a face and of text in the video, at one height, and stay put otherwise', () => {
  const o = { words: WORDS, w: 1080, h: 1920, duration: DUR }, person = (y0, y1) => [{ x0: 0.2, x1: 0.8, y0, y1, w: 1 }];
  const caps = (sc) => sc.items.filter((i) => i.k === 't' && i.l < 5), top = (sc) => Math.min(...caps(sc).map((i) => box(sc, i)[1])) / 1920, low = (sc) => Math.max(...caps(sc).map((i) => box(sc, i)[3])) / 1920;
  for (const look of Object.keys(L.LOOKS)) for (const size of Object.keys(L.SIZES)) {
    const usual = L.scene({ ...o, look, size }), clear = L.scene({ ...o, look, size, avoid: person(0.1, 0.4) }), under = L.scene({ ...o, look, size, avoid: person(0.25, 0.6) }), name = look + ' ' + size;
    assert.deepEqual(clear.items, usual.items, name + ': a face well above the words changes nothing'); assert.equal(clear.capY, 0.6);
    assert.ok(top(under) >= 0.575 || low(under) >= 0.74, name + ' starts below the chin, not at ' + top(under)); assert.ok(low(under) <= 0.775, name + ' stays above the text of the phone app');
    const full = L.scene({ ...o, look, size, avoid: person(0.02, 0.98) }); assert.ok(low(full) <= 0.775 && top(full) > 0.1, name + ': a face that fills the picture does not push the words off it');
    // a subtitle that is already there, where our words usually go
    const sub = L.scene({ ...o, look, size, avoid: [{ x0: 0.05, x1: 0.95, y0: 0.58, y1: 0.63, w: 0.8 }] }); assert.ok(low(sub) <= 0.595 || top(sub) >= 0.62, name + ' is on the subtitle: ' + top(sub) + ' ' + low(sub));
    assert.equal(L.scene({ ...o, look, size, avoid: person(0.25, 0.6), capY: 0.3 }).capY, 0.3, 'a height somebody picked wins');
  }
});
test('the headline moves off a face and never onto the words', () => {
  const o = { words: WORDS, w: 1080, h: 1920, duration: DUR, headline: 'Paper boats go down the river', look: 'pop' }, face = [{ x0: 0.25, x1: 0.75, y0: 0.13, y1: 0.36, w: 1 }];
  const of = (sc, head) => sc.items.filter((i) => i.k === 't' && (i.l >= 5) === head).map((i) => box(sc, i)), sc = L.scene({ ...o, avoid: face });
  const headTop = Math.min(...of(sc, true).map((b) => b[1])), headLow = Math.max(...of(sc, true).map((b) => b[3])), wordTop = Math.min(...of(sc, false).map((b) => b[1]));
  assert.ok(headTop >= 0.355 * 1920, 'under the face: ' + headTop / 1920); assert.ok(wordTop >= headLow, 'the words come after it');
  assert.deepEqual(L.scene({ ...o, avoid: [{ x0: 0.3, x1: 0.7, y0: 0.4, y1: 0.5, w: 1 }] }).items.filter((i) => i.l >= 5), L.scene(o).items.filter((i) => i.l >= 5), 'a face further down changes nothing');
});
