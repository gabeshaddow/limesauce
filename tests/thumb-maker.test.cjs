'use strict';
// Thumbnail maker: the plan, the words, the ComfyUI jobs it sends and what it keeps. Fakes only, except one real
// picture put together by Pillow when it is on this PC.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const TM = require('../thumb-maker.cjs');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tm-test-'));

function setup(over = {}) {
  const dir = tmp(), posted = [], drawn = [], queue = [];
  const PLAN = JSON.stringify({ words: ['10 minute mix', 'Vocal secrets', 'Way too long to ever fit on one thumbnail'], scenes: ['A neon studio with a mixing desk, cables and one microphone in deep shadow.'] });
  const fetchImpl = async (u, o = {}) => {
    u = String(u); let r = {};
    if (/upload/.test(u)) r = { name: 'up.png' };
    else if (/\/prompt$/.test(u)) { posted.push(JSON.parse(o.body)); r = { prompt_id: 'p' + (posted.length - 1) }; }
    else if (/\/queue$/.test(u) && o.method !== 'POST') r = { queue_running: over.lost ? [] : posted.map((p, i) => [i, 'p' + i]), queue_pending: [] };
    else if (/history/.test(u)) { const g = posted[Number(u.split('/').pop().slice(1))].prompt; r = over.hang || over.lost && !(over.lost === 'scene' && !g['9']) ? {} : { [u.split('/').pop()]: { outputs: g['2'].class_type === 'TextGenerate' ? { 3: { text: [PLAN] } } : g['9'] ? { 9: { images: [{ filename: 's.png' }] } } : { 6: { images: over.masks ?? [{ filename: 'm.png' }] } } } }; }
    else if (o.method === 'POST') queue.push([u.split('/').pop(), JSON.parse(o.body)]);
    return { json: async () => r, arrayBuffer: async () => new ArrayBuffer(4) };
  };
  const faces = { faceFrames: async (v, { work }) => { const f = path.join(work, 'f1.png'); fs.writeFileSync(f, 'x'); return { ok: true, frames: [{ frame: f }], ranked: over.noFace ? [] : [{ frame: f, bbox: [1, 2, 3, 4] }] }; }, scoreFrames: async () => ({ ok: true, rows: [{ bbox: [5, 6, 7, 8] }] }) };
  const M = TM.createThumbMaker({ dataDir: dir, outRoot: path.join(dir, 'out'), fetchImpl, ensure: async () => {}, faces, sleep: async () => { await new Promise((r) => setImmediate(r)); }, seed: () => 7,
    layout: over.realLayout ? null : async (items) => { drawn.push(...items); for (const i of items) fs.writeFileSync(i.out, 'jpg'); } });
  const photo = path.join(dir, 'me.png'), video = path.join(dir, 'me.mp4'); fs.writeFileSync(photo, 'x'); fs.writeFileSync(video, 'x');
  const go = async (o) => { const r = M.start(o); assert.ok(r.ok, r.error); await M.settled(r.job.id); return M.state(r.job.id).job; };
  return { M, posted, drawn, queue, photo, video, go, dir };
}

test('plan: short words only, scenes kept whole, a broken answer is an empty plan', () => {
  const p = TM.parsePlan('Sure: {"words":["Ten minute mix","Ten minute mix","one two three four five six"],"scenes":["too short","A quiet room with one lamp, dust in the light and a long shadow."]}');
  assert.deepEqual(p, { words: ['Ten minute mix'], scenes: ['A quiet room with one lamp, dust in the light and a long shadow.'] });
  assert.deepEqual(TM.parsePlan('no'), { words: [], scenes: [] });
  assert.deepEqual(TM.wordsFor('Any long title that is more than five words', 'MY WORDS', p), Array(4).fill('MY WORDS'), 'typed words are used exactly');
  assert.equal(TM.wordsFor('Studio tour', '', p)[0], 'Studio tour');
});

test('a photo and a title: one plan, one cut-out, four scenes, four pictures; nothing online', async () => {
  const { go, posted, drawn, photo } = setup();
  const j = await go({ title: 'How I mixed this vocal in 10 minutes', source: photo });
  assert.equal(j.status, 'done', j.error); assert.equal(j.items.length, 4); assert.equal(posted.length, 6);
  assert.ok(posted.every((p) => p.front), 'next in line; nothing is cancelled');
  assert.deepEqual(drawn[0].face, [5, 6, 7, 8]); assert.equal(drawn[0].masks.length, 1);
  assert.equal(new Set(posted.slice(2).map((p) => p.prompt['7'].inputs.seed)).size, 4, 'four different pictures');
  assert.ok(j.items.every((i) => fs.existsSync(i.file) && i.words.length <= 30));
});

test('no ComfyUI on this PC: said at once, in words, and nothing is started', () => {
  let here = 'nothing-here.exe';
  const dir = tmp(), M = TM.createThumbMaker({ dataDir: dir, outRoot: path.join(dir, 'out'), findPython: () => here });
  assert.equal(M.state().missing, 'engine');
  const r = M.start({ title: 'x', words: 'Easy bread', back: 'lime' });
  assert.equal(r.ok, false); assert.equal(r.missing, 'engine'); assert.match(r.error, /ComfyUI/); assert.doesNotMatch(r.error, /ENOENT|spawn/); assert.ok(!fs.existsSync(path.join(dir, 'out')));
  here = process.execPath; assert.equal(M.state().missing, null, 'set up later: no restart needed');
});

test('words in Japanese get a font that has the letters', { skip: !fs.existsSync('C:/Windows/Fonts/msyhbd.ttc') }, async () => {
  const a = setup(); await a.go({ title: 'x', words: 'Easy \u65e5\u672c', back: 'lime' });
  assert.ok(a.drawn.every((d) => path.basename(d.font) === 'msyhbd.ttc'));
  const b = setup(); await b.go({ title: 'x', words: 'Easy bread', back: 'lime' });
  assert.ok(b.drawn.every((d) => path.basename(d.font) !== 'msyhbd.ttc'));
});

test('a video uses its best face; no face says so; no person means words only', async () => {
  const a = setup(); const j = await a.go({ title: 'Hello', source: a.video });
  assert.deepEqual(a.drawn[0].face, [1, 2, 3, 4]); assert.equal(j.status, 'done');
  const b = setup({ noFace: true }); assert.match((await b.go({ title: 'Hello', source: b.video })).error, /No clear face/);
  const c = setup({ masks: [] }); assert.match((await c.go({ title: 'Hello', source: c.photo })).note, /No person was found/);
});

test('a plain colour with typed words never opens ComfyUI; your own picture stays as it is', async () => {
  const a = setup(); const j = await a.go({ title: 'x', words: '3 free tools', back: 'lime' });
  assert.equal(j.status, 'done'); assert.equal(a.posted.length, 0); assert.equal(a.drawn[0].accent, null); assert.equal(a.drawn[0].bg, null);
  const b = setup(); await b.go({ title: 'x', words: 'My room', source: b.photo, back: 'photo' });
  assert.equal(b.posted.length, 0); assert.equal(b.drawn[0].bg, b.photo); assert.deepEqual(b.drawn[0].masks, []);
});

test('a saved person: their colours behind the words and on one line, only where they can be read', async () => {
  const them = [{ hex: '#B5532F' }, { hex: '#F3E6C8' }, { hex: '#3A1010' }];
  const a = setup(); const j = await a.go({ title: 'x', words: '3 free tools', back: 'theirs', colors: them });
  assert.equal(j.status, 'done', j.error); assert.equal(a.posted.length, 0, 'typed words on their colours need no ComfyUI');
  assert.equal(a.drawn[0].grad[0], '#B5532F'); assert.ok(a.drawn.every((d) => d.accent === '#F3E6C8'), 'the dark one and the background itself are not used on words');
  for (const hex of ['#FFFFFF', '#000000', '#FF0000', '#808080', '#0af', '#777777', '#B6FF3CFF']) { const l = TM.theirLook([{ hex }]); assert.ok(l.grad.every((g) => TM.contrast(l.text, g) >= 4.4), hex + ' ' + JSON.stringify(l)); }
  const b = setup(); await b.go({ title: 'x', words: 'Hi there', back: 'theirs', colors: [{ hex: '#FFFF00' }] });
  assert.ok(b.drawn.every((d) => d.accent === null), 'nothing readable: all the words in one colour');
  const c = setup(); await c.go({ title: 'x', words: 'Hi there', source: c.photo, back: 'photo', colors: [{ hex: '#3A1010' }] });
  assert.deepEqual(c.drawn.map((d) => d.accent), TM.CHOICES.map((x) => x.accent), 'an unreadable colour changes nothing');
  assert.deepEqual(TM.theirAccents([{ hex: '#000000' }, { hex: '#020202' }, { hex: '#FFE600' }], null), ['#FFE600'], 'a scene or a photo is darkened: black words would vanish');
  assert.deepEqual(TM.theirAccents([{ hex: '#000000' }], ['#FFFFFF', '#E4E1D8']), ['#000000'], 'black on a light colour is fine');
  for (const back of ['scene', 'photo']) { const s = setup(); await s.go({ title: 'x', words: '3 free', back, ...(back === 'photo' ? { source: s.photo } : {}), colors: [{ hex: '#000000' }] }); assert.deepEqual(s.drawn.map((d) => d.accent), TM.CHOICES.map((x) => x.accent), back); }
  assert.equal(TM.theirLook([{ hex: '#111111' }, { hex: '#EEEEEE', use: 'Background' }]).text, '#0A0F0A');
  assert.match(c.M.start({ title: 'x', back: 'theirs' }).error, /saved colours/);
});

test('nobody picked: the same pictures as always', async () => {
  for (const back of ['scene', 'lime', 'night', 'red', 'paper']) {
    const a = setup(); await a.go({ title: 'x', words: 'Hi there', back });
    assert.deepEqual(a.drawn.map((d) => d.accent), back === 'lime' || back === 'paper' ? Array(4).fill(null) : TM.CHOICES.map((c) => c.accent), back);
  }
});

test('changing the words redraws that one picture only', async () => {
  const { M, go, posted, drawn, photo } = setup(); const j = await go({ title: 'Hello', source: photo }); const n = posted.length, d = drawn.length;
  const r = await M.words(j.id, 2, 'Brand new'); assert.ok(r.ok); assert.equal(posted.length, n); assert.equal(drawn.length, d + 1);
  assert.equal(r.job.items[1].words, 'Brand new'); assert.equal(r.job.items[1].v, 2); assert.equal(r.job.items[0].v, 1);
  assert.equal((await M.words(j.id, 2, ' ')).ok, false); assert.equal((await M.words('gone', 1, 'x')).ok, false);
});

test('Stop takes only its own job out of ComfyUI; bad input is refused in plain words', async () => {
  const { M, queue, photo } = setup({ hang: true });
  assert.match(M.start({}).error, /called/); assert.match(M.start({ title: 'x', source: 'C:/none.png' }).error, /could not be opened/); assert.match(M.start({ title: 'x', back: 'photo' }).error, /Add a photo/);
  const r = M.start({ title: 'Hello', source: photo }); assert.match(M.start({ title: 'Two' }).error, /already/);
  await new Promise((s) => setTimeout(s, 20)); M.stop(r.job.id); await M.settled(r.job.id);
  assert.equal(M.state(r.job.id).job.status, 'stopped'); assert.deepEqual(queue, [['queue', { delete: ['p0'] }], ['interrupt', { prompt_id: 'p0' }]]);
});

test('ComfyUI restarted while it worked: the run ends and says so, instead of waiting forever', async () => {
  const a = setup({ lost: true }); const j = await a.go({ title: 'Hello', source: a.photo });
  assert.equal(j.status, 'error'); assert.equal(j.error, 'ComfyUI was restarted while this was running. Press Make 4 thumbnails to try again.');
  const b = setup({ lost: 'scene' }); assert.match((await b.go({ title: 'Hello' })).error, /was restarted/);
});

const py = require('../thumb-service.cjs').defaultPython();
test('the layout draws a 1280x720 JPG under 2 MB with a person in it', { skip: !fs.existsSync(py) }, () => {
  const d = tmp(); const f = (n) => path.join(d, n).replace(/\\/g, '/');
  execFileSync(py, ['-c', `from PIL import Image, ImageDraw
Image.new('RGB',(900,1200),(90,60,40)).save('${f('p.png')}'); m=Image.new('L',(900,1200),0); ImageDraw.Draw(m).ellipse((250,150,650,1190),fill=255); m.save('${f('m.png')}'); Image.effect_noise((1536,864),90).convert('RGB').save('${f('b.png')}')`]);
  const out = execFileSync(py, [path.join(__dirname, '..', 'thumb-layout.py')], { input: JSON.stringify({ items: TM.CHOICES.map((c, i) => ({ ...c, out: f(`o${i}.jpg`), lines: ['Ten', 'minutes'], bg: f('b.png'), photo: f('p.png'), masks: [f('m.png')], face: [350, 250, 550, 500], font: path.join(__dirname, '..', 'config', 'lyrics-fonts', 'InterTight-ExtraBold.ttf') })) }), encoding: 'utf8' });
  assert.ok(JSON.parse(out.split('@@json ')[1]).every((x) => x.person));
  const size = execFileSync(py, ['-c', `from PIL import Image; print(Image.open('${f('o0.jpg')}').size)`], { encoding: 'utf8' });
  assert.match(size, /1280, 720/); assert.ok(fs.statSync(f('o0.jpg')).size < 2e6);
});

test('the words are big, off the face, and out of the corner where the video length goes', { skip: !fs.existsSync(py) }, () => {
  const d = tmp(); const f = (n) => path.join(d, n).replace(/\\/g, '/');
  execFileSync(py, ['-c', `from PIL import Image, ImageDraw
Image.new('RGB',(1024,1280),(60,90,70)).save('${f('p.png')}'); m=Image.new('L',(1024,1280),0); g=ImageDraw.Draw(m); g.ellipse((340,60,690,540),fill=255); g.rounded_rectangle((60,480,980,1400),200,fill=255); m.save('${f('m.png')}'); Image.new('RGB',(1536,864),(6,5,4)).save('${f('dark.png')}')`]);
  const FONTS = path.join(__dirname, '..', 'config', 'lyrics-fonts'), font = path.join(FONTS, 'Staatliches-Regular.ttf');
  const cases = [];
  for (const side of ['left', 'right']) for (const style of ['loud', 'clean', 'cinema']) for (const lines of [['Vocal secrets', 'revealed'], ['Tour'], ['How I mixed', 'this vocal', 'in ten']]) for (const ink of ['#FF00FF', '#800080']) cases.push({ out: f(`w${cases.length}.png`), style, side, accent: null, ink, grad: ['#00FF00', '#00FF00'], lines, photo: f('p.png'), masks: [f('m.png')], face: [385, 158, 629, 521], font });
  cases.push({ ...cases[0], out: f('scene.png'), grad: null, bg: f('dark.png'), photo: null, masks: [], lines: [] });
  cases.push({ ...cases[0], out: f('own.png'), grad: null, bg: f('dark.png'), own: true, photo: null, masks: [], lines: [] });
  execFileSync(py, [path.join(__dirname, '..', 'thumb-layout.py')], { input: JSON.stringify({ items: cases }) });
  const rows = JSON.parse(execFileSync(py, ['-c', `import json, numpy as np; from PIL import Image
out=[]
for i in range(${cases.length - 2}):
    a=np.asarray(Image.open('${f('w')}%d.png'%i).convert('RGB')).astype(int); w=(a[...,0]>100)&(a[...,2]>100)&(a[...,1]<60); y,x=np.where(w)
    out.append([int(x.min()),int(y.min()),int(x.max()),int(y.max()),int(w[605:,1024:].sum()),int(a[0,:,1].min())])
print(json.dumps([out,[float(np.asarray(Image.open(p).convert('L')).mean()) for p in ('${f('scene.png')}','${f('own.png')}')]]))`], { encoding: 'utf8' }));
  rows[0].forEach(([x0, y0, x1, y1, badge, top], i) => {
    const c = cases[i], what = `${c.side} ${c.style} ${c.ink} ${c.lines.join(' ')} ${[x0, y0, x1, y1]}`;
    assert.equal(badge, 0, 'the corner is free: ' + what);
    assert.ok(x0 >= 20 && x1 <= 1260 && y0 >= 20 && y1 <= 700, 'inside the picture: ' + what);
    assert.ok(c.side === 'right' ? x1 < 845 : x0 > 435, 'off the face: ' + what);
    assert.ok(top > 200, 'no dark band along the top: ' + what);
    if (c.lines.length > 1 && c.ink === '#FF00FF') assert.ok(y1 - y0 > 720 * 0.5, 'the words fill their side: ' + what);
  });
  assert.ok(rows[1][0] > 12, 'a nearly black painted scene is opened up: ' + rows[1]); assert.ok(rows[1][1] < 6, 'your own picture is left as it is: ' + rows[1]);
});

test('white words without an outline stay off light clothes, and may touch dark ones', { skip: !fs.existsSync(py) }, () => {
  const d = tmp(); const f = (n) => path.join(d, n).replace(/\\/g, '/');
  execFileSync(py, ['-c', `from PIL import Image, ImageDraw
Image.new('RGB',(1024,1280),(238,238,232)).save('${f('pale.png')}'); Image.new('RGB',(1024,1280),(40,60,50)).save('${f('deep.png')}'); m=Image.new('L',(1024,1280),0); g=ImageDraw.Draw(m); g.ellipse((340,60,690,540),fill=255); g.rounded_rectangle((60,480,980,1400),200,fill=255); m.save('${f('m.png')}'); Image.new('RGB',(1536,864),(30,60,120)).save('${f('b.png')}')`]);
  const items = []; for (const style of ['clean', 'cinema']) for (const p of ['pale', 'deep']) items.push({ out: f(style + p + '.png'), style, side: 'right', accent: null, ink: '#FF00FF', grad: null, lines: ['Lobby', 'meal'], bg: f('b.png'), photo: f(p + '.png'), masks: [f('m.png')], face: [385, 158, 629, 521], font: path.join(__dirname, '..', 'config', 'lyrics-fonts', 'InterTight-ExtraBold.ttf') });
  execFileSync(py, [path.join(__dirname, '..', 'thumb-layout.py')], { input: JSON.stringify({ items }) });
  const right = JSON.parse(execFileSync(py, ['-c', `import json, numpy as np; from PIL import Image
o=[]
for p in ${JSON.stringify(items.map((i) => i.out))}:
    a=np.asarray(Image.open(p).convert('RGB')).astype(int); o.append(int(np.where((a[...,0]>200)&(a[...,2]>200)&(a[...,1]<60))[1].max()))
print(json.dumps(o))`], { encoding: 'utf8' }));
  assert.ok(right[0] < right[1] - 20 && right[2] < right[3] - 20, 'further from the light clothes: ' + right);
});

test('accents and curly apostrophes reach the picture as typed, in the words and in the photo name', { skip: !fs.existsSync(py) }, async () => {
  const { go, dir } = setup({ realLayout: true });
  const photo = path.join(dir, 'caf\u00e9.jpg'), plain = path.join(dir, 'plain.jpg');
  execFileSync(py, ['-c', "import sys; from PIL import Image; Image.new('RGB', (640, 360), (40, 60, 90)).save(sys.argv[1])", plain]); fs.copyFileSync(plain, photo);
  const j = await go({ title: 'x', words: 'Caf\u00e9 life\u2019s good', source: photo, back: 'photo' });
  assert.equal(j.status, 'done', j.error);
  const { titleLines } = require('../thumb-service.cjs'), c = TM.CHOICES[0], want = path.join(dir, 'want.jpg');
  const impact = 'C:/Windows/Fonts/impact.ttf', font = fs.existsSync(impact) ? impact : path.join(__dirname, '..', 'config', 'lyrics-fonts', 'Inter-Black.ttf');
  const spec = JSON.stringify({ items: [{ ...c, own: true, out: want, lines: titleLines('Caf\u00e9 life\u2019s good'), bg: plain, font }] }).replace(/[^\x00-\x7f]/g, (ch) => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'));
  execFileSync(py, [path.join(__dirname, '..', 'thumb-layout.py')], { input: spec });
  assert.ok(fs.readFileSync(j.items[0].file).equals(fs.readFileSync(want)), 'the same picture as from plain ASCII JSON');
});

test('a phone photo stored on its side is upright, as a background and as a cut-out', { skip: !fs.existsSync(py) }, () => {
  const d = tmp(); const f = (n) => path.join(d, n).replace(/\\/g, '/');
  // Stored 1200x900: red on the left, blue on the right. Orientation 6 turns it to 900x1200: red on top, blue below.
  execFileSync(py, ['-c', `from PIL import Image, ImageDraw
i=Image.new('RGB',(1200,900),(220,0,0)); i.paste((0,0,220),(600,0,1200,900)); e=Image.Exif(); e[274]=6; i.save('${f('p.jpg')}', exif=e)
m=Image.new('L',(900,1200),0); ImageDraw.Draw(m).rectangle((300,100,600,1199),fill=255); m.save('${f('m.png')}'); Image.new('RGB',(1536,864),(20,120,20)).save('${f('b.png')}')`]);
  const base = { style: 'clean', side: 'right', accent: '#FFFFFF', lines: [], font: path.join(__dirname, '..', 'config', 'lyrics-fonts', 'InterTight-ExtraBold.ttf') };
  execFileSync(py, [path.join(__dirname, '..', 'thumb-layout.py')], { input: JSON.stringify({ items: [{ ...base, out: f('bg.png'), bg: f('p.jpg') }, { ...base, out: f('cut.png'), bg: f('b.png'), photo: f('p.jpg'), masks: [f('m.png')] }] }) });
  const px = JSON.parse(execFileSync(py, ['-c', `import json; from PIL import Image
a=Image.open('${f('bg.png')}'); b=Image.open('${f('cut.png')}'); print(json.dumps([a.getpixel((200,40)),a.getpixel((200,680)),b.getpixel((941,150)),b.getpixel((941,680))]))`], { encoding: 'utf8' }));
  const red = (p) => p[0] > p[2] + 20, blue = (p) => p[2] > p[0] + 20;
  assert.ok(red(px[0]) && blue(px[1]), 'background ' + JSON.stringify(px)); assert.ok(red(px[2]) && blue(px[3]), 'cut-out ' + JSON.stringify(px));
});

test('a phone photo with an odd camera note is still turned, instead of ending the run', { skip: !fs.existsSync(py) }, async () => {
  const { go, dir } = setup({ realLayout: true }); const plain = path.join(dir, 'plain.jpg'), photo = path.join(dir, 'odd.jpg');
  execFileSync(py, ['-c', "import sys; from PIL import Image; i=Image.new('RGB', (1200, 900), (220, 0, 0)); i.paste((0, 0, 220), (600, 0, 1200, 900)); i.save(sys.argv[1])", plain]);
  // The camera name is stored as a number instead of text, next to orientation 6.
  const note = Buffer.from([0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 2, 1, 0x0f, 0, 5, 0, 0, 0, 1, 0, 0, 0, 4, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0]);
  const jpg = fs.readFileSync(plain); fs.writeFileSync(photo, Buffer.concat([jpg.subarray(0, 2), Buffer.from([0xff, 0xe1, 0, 8 + note.length]), Buffer.from('Exif\0\0', 'latin1'), note, jpg.subarray(2)]));
  const j = await go({ title: 'Hi', words: 'Hi', source: photo, back: 'photo' });
  assert.equal(j.status, 'done', j.error);
  const px = JSON.parse(execFileSync(py, ['-c', "import json, sys; from PIL import Image; a=Image.open(sys.argv[1]); print(json.dumps([a.getpixel((640, 20)), a.getpixel((640, 700))]))", j.items[0].file], { encoding: 'utf8' }));
  assert.ok(px[0][0] > px[0][2] + 20 && px[1][2] > px[1][0] + 20, 'red above blue ' + JSON.stringify(px));
});
