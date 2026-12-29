'use strict';
// What Get helpers fetched is what the tools use: the lookup of ffmpeg and yt-dlp, and the word listener in Clips,
// the Editor's captions and the captions file, with "need" in the answer when nothing here can listen.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const PATHS = require('../paths.cjs');
const { srtOf } = require('../speech.cjs');
const { createClipper } = require('../clipper.cjs');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'helpers-use-'));
const put = (...p) => { const f = path.join(...p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'x'); return f; };
const same = (a, b) => assert.equal(path.resolve(a), path.resolve(b));
const env = (d) => ({ USERPROFILE: d, LOCALAPPDATA: d + '/AppData/Local', APPDATA: d + '/AppData/Roaming', CC_DATA_DIR: d + '/data', PATH: '' });

test('ffmpeg and yt-dlp: on a bare PC both point into the app data folder, and copies already on the PC are found', () => {
  const d = tmp();
  let p = PATHS.build(env(d), d);
  same(p.FFMPEG_DIR, path.join(d, 'data/helpers/ffmpeg/bin'));
  same(p.YTDLP, path.join(d, 'data/helpers/ytdlp/yt-dlp.exe'));
  put(d, 'agent-apps/yt-dlp/yt-dlp.exe');
  p = PATHS.build(env(d), d);
  same(p.YTDLP, path.join(d, 'agent-apps/yt-dlp/yt-dlp.exe'));
  // a program on PATH is found too
  put(d, 'tools/ffmpeg.exe'); put(d, 'tools/ffprobe.exe');
  p = PATHS.build({ ...env(d), PATH: path.join(d, 'tools') }, d);
  same(p.FFMPEG_DIR, path.join(d, 'tools'));
});

const WORDS = 'Paper boats go down the river. We wave at them from the bridge and we count them all as they pass under us one by one.'.split(' ').map((w, i) => ({ w, s: i * 0.5, e: i * 0.5 + 0.4 }));

function clips(speech) {
  const dir = tmp(), ffmpeg = put(dir, 'ffmpeg.exe'), ffprobe = put(dir, 'ffprobe.exe'), video = put(dir, 'talk.mp4');
  const capture = async (prog, args) => {
    if (prog === ffprobe) return { code: 0, out: JSON.stringify({ format: { duration: '13', format_name: 'mp4' }, streams: [{ index: 0, codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080, avg_frame_rate: '30/1' }, { index: 1, codec_type: 'audio', codec_name: 'aac', channels: 2 }] }), err: '' };
    const last = String(args[args.length - 1]);
    if (/\.jpg$/.test(last)) { put(last); return { code: 0, out: '', err: '' }; }
    return { code: args.includes('-encoders') ? 0 : 1, out: args.includes('-encoders') ? ' V....D libx264 H.264\n' : '', err: '' };
  };
  const { EventEmitter } = require('node:events');
  const spawnFn = (prog, args) => { const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.kill = () => {}; setImmediate(() => { if (/\.wav$/.test(String(args[args.length - 1]))) put(args[args.length - 1]); c.emit('close', 0); }); return c; };
  const c = createClipper({ ffmpeg, ffprobe, python: path.join(dir, 'no-python.exe'), scriptsDir: dir, faceModel: path.join(dir, 'none.onnx'), fontsDir: dir, outDir: path.join(dir, 'out'), dataDir: path.join(dir, 'data'), workRoot: dir, assets: { put() {}, remove() {} }, llm: null, capture, spawnFn, speech });
  return { c, video, until: async () => { for (let i = 0; i < 800; i++) { const p = c.state().projects[0]; if (p && !['queued', 'working'].includes(p.status)) return p; await new Promise((r) => setTimeout(r, 5)); } throw new Error('timed out: ' + JSON.stringify(c.state().projects[0])); } };
}

test('Clips: with no Python the fetched word listener writes the words', async () => {
  let asked = 0;
  const r = clips({ ready: () => true, status: () => ({ ready: true }), hearWav: async () => { asked++; return { ok: true, duration: 13, words: WORDS, segments: [], loud: { hop: 0.1, db: Array(130).fill(-20) }, info: { engine: 'whisper.cpp', model: 'Small', device: 'cpu', language: 'en' }, pieces: 1, seconds: 1 }; } });
  try {
    await r.c.add(r.video, { minSeconds: 5, maxSeconds: 12, count: 1 });
    const p = await r.until();
    assert.equal(p.status, 'ready', p.error); assert.equal(asked, 1);
    assert.deepEqual([p.transcript.words, p.transcript.engine], [WORDS.length, 'whisper.cpp']);
  } finally { r.c.shutdown(); }
});

test('Editor captions: nothing here can listen, so the answer names the helper and no job is made; with the listener the words land', async () => {
  const open = async (speech) => {
    const dataDir = tmp(), handlers = {}, jobs = [];
    const P = { ...PATHS.build(env(dataDir), dataDir) };
    const api = require('../editor-ipc.cjs').registerEditorIpc({ ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, dialog: {}, shell: {}, getWin: () => null, isLocked: () => false, lockedReply: () => ({ ok: false }), P, dataDir, exportRoot: path.join(dataDir, 'x'), speech,
      jobsCore: speech.ready() ? null : { define() {}, onChange() {}, start: (...a) => { jobs.push(a); return { ok: true, id: 'j', promise: Promise.resolve() }; }, get: () => null } });
    const call = (ch, a) => handlers[ch](null, a);
    const p = (await call('cc:editor:create', { name: 'Boats' })).project;
    await call('cc:editor:save', { ...p, items: [{ id: 'i1', track: 'v1', kind: 'video', source: put(dataDir, 'a.mp4'), start: 0, inSec: 0, outSec: 10 }] });
    return { r: await call('cc:editor:transcribe', { id: p.id }), jobs, words: () => (api.list().find((x) => x.id === p.id).captions || {}).words || [] };
  };
  const none = await open({ ready: () => false, status: () => ({ ready: false }) });
  assert.equal(none.r.ok, false); assert.deepEqual(none.r.need, ['speech']); assert.match(none.r.error, /Press Get helpers/); assert.equal(none.jobs.length, 0);
  const some = await open({ ready: () => true, status: () => ({ ready: true }), hear: async () => ({ ok: true, words: WORDS }) });
  assert.equal(some.r.ok, true, some.r.error); assert.ok(some.words().length > 10);
});

test('work done by the fetched word listener never waits for the graphics card', () => {
  const steps = {}, dataDir = tmp();
  const open = (speech) => require('../editor-ipc.cjs').registerEditorIpc({ ipcMain: { handle() {} }, dialog: {}, shell: {}, getWin: () => null, isLocked: () => false, lockedReply: () => ({ ok: false }), P: { ...PATHS.build(env(dataDir), dataDir) }, dataDir, exportRoot: path.join(dataDir, 'x'), speech,
    jobsCore: { define: (k, d) => { steps[k] = d.steps; }, onChange() {}, start() {}, get: () => null } });
  open({ ready: () => true, status: () => ({ ready: true }) });
  assert.equal(steps['editor:captions'][0].needsGpu(), false);
  assert.equal(require('../editor-raw.cjs').editorHooks().analyseOnCard(), false);
  const clips = (python) => require('../clipper.cjs').maker(() => ({ onCard: () => python })).onCard();
  assert.deepEqual([clips(true), clips(false)], [true, false]);
});

test('the captions file: short lines, in order, never over each other', () => {
  const srt = srtOf(WORDS), blocks = srt.trim().split('\n\n');
  assert.equal(blocks[0], '1\n00:00:00,000 --> 00:00:03,000\nPaper boats go down the river.');
  const secs = (t) => { const [h, m, s] = t.replace(',', '.').split(':').map(Number); return h * 3600 + m * 60 + s; };
  let last = 0;
  for (const b of blocks) { const [, times, text] = b.split('\n'), [a, z] = times.split(' --> ').map(secs); assert.ok(a >= last && z > a, times); assert.ok(text.length <= 42 && text.split(' ').length <= 7, text); last = z; }
  assert.equal(srtOf([]), '');
});

test('a push from Get helpers reaches the page as the status itself, not as the event in front of it', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8');
  const line = /onHelpersChanged: \(cb\) => busOn\('cc:helpers:changed', (.+)\),\r?\n/.exec(src);
  assert.ok(line);
  let got = null; new Function('cb', 'return ' + line[1])((s) => { got = s; })(null, { ok: true }); // busOn calls (null, payload)
  assert.deepEqual(got, { ok: true });
});
