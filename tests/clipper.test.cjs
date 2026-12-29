'use strict';
// Clipper engine (clipper.cjs) with the outside programs replaced by stand-ins: ffmpeg, ffprobe
// and the speech model are never started. What is checked is the engine's own behaviour: the
// stages of reading a video, who ranked the clips, trims, the export queue, cancel, the fallback
// to the processor, the Library hand-off and the Activity rows.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { createClipper, starter, maker } = require('../clipper.cjs');
const JM = require('../jobs-mirror.cjs');

const LINES = [
  'Here is the one thing nobody tells you about making short videos.', 'You do not need a bigger camera or a louder voice.',
  'What you need is one clear idea and a reason to keep watching.', 'Why does that work so well?',
  'Because people decide in the first two seconds whether to stay.', 'So I started cutting every clip at the edge of a word.',
  'The result was that people watched all the way to the end.', 'That is the whole trick and it costs nothing at all.',
  'Now let me show you how the numbers moved over three months.', 'In the first month almost nothing happened and I nearly quit.',
  'Then one clip did well because the first line asked a question.', 'After that I wrote the first line before anything else.',
];
function wordsOf(lines) { const out = []; let t = 1; for (const l of lines) { for (const w of l.split(' ')) { out.push({ w, s: +t.toFixed(2), e: +(t + 0.26).toFixed(2) }); t += 0.32; } t += 0.45; } return out; }
const WORDS = wordsOf(LINES);
const DURATION = 60;
const ENCODERS = ' V....D libx264              libx264 H.264\n V....D h264_nvenc           NVIDIA NVENC H.264 encoder (codec h264)\n A....D aac                  AAC\n';
const probeJson = (w, h, dur) => JSON.stringify({ format: { duration: String(dur), format_name: 'mov,mp4', bit_rate: '4000000' }, streams: [{ index: 0, codec_type: 'video', codec_name: 'h264', width: w, height: h, r_frame_rate: '30/1', avg_frame_rate: '30/1' }, { index: 1, codec_type: 'audio', codec_name: 'aac', channels: 2, sample_rate: '48000' }] });

const LOUDNESS = '{\n"input_i" : "-30.00",\n"input_tp" : "-12.00",\n"input_lra" : "3.00",\n"input_thresh" : "-40.00",\n"output_i" : "-14.10",\n"output_tp" : "-1.50",\n"output_lra" : "3.00",\n"output_thresh" : "-24.00",\n"normalization_type" : "dynamic",\n"target_offset" : "0.10"\n}\n';
/** A sandbox with stand-in programs. opts: { hardwareWorks, failHardwareExport, llm, holdExport }. */
function rig(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipper-test-'));
  const bin = path.join(dir, 'bin'); fs.mkdirSync(bin);
  const ffmpeg = path.join(bin, 'ffmpeg.exe'), ffprobe = path.join(bin, 'ffprobe.exe'), python = path.join(bin, 'python.exe');
  for (const f of [ffmpeg, ffprobe, python]) fs.writeFileSync(f, '');
  const scriptsDir = path.join(dir, 'scripts'); fs.mkdirSync(scriptsDir); fs.writeFileSync(path.join(scriptsDir, 'transcribe.py'), '');
  // stands in for face-finder.cjs, which has its own tests: the same faces eight times in every part, and it stops like the real one
  const looked = [];
  const faceFinder = { ready: () => !!opts.faces, look: (file, parts, { hold, onStep }) => new Promise((ok, no) => {
    looked.push({ file, parts }); hold({ kill: () => no(Object.assign(new Error('Stopped.'), { stopped: true })) });
    if (opts.holdFaces) return;
    setImmediate(() => { onStep(1, 2); ok({ w: 1920, h: 1080, spans: parts.map((x) => ({ ...x, samples: Array.from({ length: 8 }, (_, i) => ({ t: x.start + i, faces: typeof opts.faces === 'function' ? opts.faces(x.start + i) : opts.faces })) })) }); });
  }) };
  const video = path.join(dir, 'talk.mp4'); fs.writeFileSync(video, 'not really a video');
  const calls = { capture: [], spawn: [], assets: [] };
  const held = [];
  const capture = async (prog, args) => {
    calls.capture.push({ prog, args });
    if (prog === ffprobe) { const f = args[args.length - 1]; return { code: 0, out: /talk\.mp4$/.test(f) ? probeJson(1920, 1080, DURATION) : probeJson(1080, 1920, 12.5), err: '' }; }
    if (args.includes('-encoders')) return { code: 0, out: ENCODERS, err: '' };
    if (args.some((a) => /cropdetect/.test(String(a)))) return { code: 0, out: '', err: opts.bars ? '[Parsed_cropdetect_0 @ 0] x1:0 x2:1919 y1:140 y2:939 w:1920 h:800 x:0 y:140 pts:1 t:0.1 crop=1920:800:0:140\n' : '' };
    if (args.includes('-frames:v') && /\.jpg$/.test(args[args.length - 1])) { fs.mkdirSync(path.dirname(args[args.length - 1]), { recursive: true }); fs.writeFileSync(args[args.length - 1], 'jpg'); return { code: 0, out: '', err: '' }; }
    if (args.includes('nullsrc') || args.some((a) => /nullsrc|color=|testsrc/.test(String(a)))) return { code: opts.hardwareWorks ? 0 : 1, out: '', err: '' };
    return { code: 1, out: '', err: 'unexpected' };
  };
  const spawnFn = (prog, args, o) => {
    calls.spawn.push({ prog, args, cwd: o && o.cwd });
    const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
    let over = false;
    const close = (code) => { if (!over) { over = true; child.emit('close', code); } };
    child.kill = () => { child.killed = true; close(null); };
    const out = args[args.length - 1];
    setImmediate(() => {
      if (prog === python) {
        if (opts.noSpeech) return close(1);
        child.stderr.emit('data', '@@' + JSON.stringify({ p: 0.5, piece: 1, pieces: 2, words: 60 }) + '\n');
        fs.writeFileSync(args[args.indexOf('--out') + 1], JSON.stringify({ duration: DURATION, words: WORDS, info: { engine: 'whisperx', model: 'large-v3-turbo', device: 'cuda', language: 'en' }, loud: { hop: 0.5, db: Array(120).fill(-20) }, pieces: 2, seconds: 3.2 }));
        return close(0);
      }
      if (/\.wav$/.test(out)) { fs.writeFileSync(out, 'wav'); return close(0); }
      if (out === '-') { // the loudness of one clip
        if (opts.holdMeasure) return;
        child.stderr.emit('data', opts.measure || LOUDNESS); return close(opts.failMeasure ? 1 : 0);
      }
      // an export or a preview
      if (opts.failHardwareExport && args.includes('h264_nvenc')) { child.stderr.emit('data', 'No capable devices found\n'); return close(1); }
      child.stdout.emit('data', 'out_time_us=2000000\nfps=120\nspeed=4x\nprogress=continue\n');
      if (opts.holdExport) { held.push(() => { fs.writeFileSync(out, 'mp4'); close(0); }); return; }
      fs.writeFileSync(out, 'mp4'); close(0);
    });
    return child;
  };
  const assets = { add: (file, meta) => { calls.assets.push({ file, meta }); return { id: 'asset-' + calls.assets.length }; } };
  const clipper = createClipper({ ffmpeg, ffprobe, python, scriptsDir, faceFinder, downloader: opts.downloader || null, fontsDir: path.join(dir, 'nofonts'), outDir: path.join(dir, 'out'), dataDir: path.join(dir, 'data'), workRoot: dir, assets, llm: opts.llm || null, capture, spawnFn, speech: opts.speech || null, presets: opts.presets || null });
  if (opts.noSpeech || opts.speech) fs.rmSync(path.join(scriptsDir, 'transcribe.py'));
  const until = async (fn, ms = 4000) => { const t0 = Date.now(); while (!fn()) { if (Date.now() - t0 > ms) throw new Error('timed out waiting'); await new Promise((r) => setTimeout(r, 5)); } };
  const cleanup = () => { clipper.shutdown(); try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} };
  return { dir, video, calls, looked, clipper, until, cleanup, held, ffmpeg, python };
}
const read = async (r, settings = { minSeconds: 8, maxSeconds: 20, count: 3 }) => {
  const a = await r.clipper.add(r.video, settings);
  assert.equal(a.ok, true);
  await r.until(() => r.clipper.state().projects[0].status !== 'working' && r.clipper.state().projects[0].status !== 'queued');
  return r.clipper.state().projects[0];
};

test('a video is read in stages and comes back with ranked clips, each with a real frame', async () => {
  const r = rig();
  try {
    const seen = new Set();
    r.clipper.onChange((s) => { const p = s.projects[0]; if (p && p.status === 'working') seen.add(p.stage); });
    const p = await read(r);
    assert.equal(p.status, 'ready'); assert.equal(p.percent, 100);
    for (const st of ['Getting the sound', 'Writing down the words', 'Finding the best moments', 'Framing the clips']) assert.ok(seen.has(st), 'stage seen: ' + st);
    assert.deepEqual([p.transcript.words, p.transcript.engine, p.transcript.device, p.transcript.pieces], [WORDS.length, 'whisperx', 'cuda', 2]);
    assert.equal(p.rank.by, 'rules'); assert.match(p.rank.why, /No local model is running/);
    assert.ok(p.clips.length >= 1 && p.clips.length <= 3);
    for (const c of p.clips) { assert.ok(fs.existsSync(c.poster)); assert.equal(c.by, 'rules'); assert.equal(c.edit.aspect, '9:16'); assert.ok(c.reason); }
    assert.equal(r.calls.spawn.filter((c) => c.prog === r.python).length, 1);
    assert.equal(fs.readdirSync(r.dir).filter((f) => f.startsWith('limesauce-clip-')).length, 0, 'the work folder is cleaned up');
    // the same file again is not read twice
    const again = await r.clipper.add(r.video);
    assert.equal(again.already, true);
    assert.equal(r.calls.spawn.filter((c) => c.prog === r.python).length, 1);
  } finally { r.cleanup(); }
});

test('finding again with another length keeps the words: the speech model is not run twice', async () => {
  const r = rig();
  try {
    const p = await read(r);
    assert.equal(r.clipper.refind(p.id, { minSeconds: 5, maxSeconds: 12, count: 5 }).ok, true);
    await r.until(() => r.clipper.state().projects[0].status === 'ready');
    const q = r.clipper.state().projects[0];
    assert.deepEqual(q.settings, { minSeconds: 5, maxSeconds: 12, count: 5 });
    for (const c of q.clips) assert.ok(c.end - c.start <= 12.5);
    assert.equal(r.calls.spawn.filter((c) => c.prog === r.python).length, 1);
  } finally { r.cleanup(); }
});

test('when a local model answers, it ranks the clips and the page is told which model', async () => {
  let asked = null;
  const llm = { modelId: async () => 'test-model', chat: async (messages) => { asked = messages; const n = (messages[1].content.match(/^#\d+ /gm) || []).length; return { ok: true, providerModel: 'test-model', content: JSON.stringify({ clips: Array.from({ length: n }, (_, i) => ({ id: i + 1, hook: i === 0 ? 9 : 2, complete: 8, title: 'Model title ' + (i + 1), reason: 'It starts with a clear claim.' })) }) }; } };
  const r = rig({ llm });
  try {
    const p = await read(r);
    assert.ok(asked);
    assert.equal(p.rank.by, 'model'); assert.equal(p.rank.label, 'test-model'); assert.ok(p.rank.read >= 1 && p.rank.of >= p.rank.read);
    assert.equal(p.clips[0].by, 'model'); assert.match(p.clips[0].title, /^Model title/); assert.equal(p.clips[0].scores.hook, 90);
  } finally { r.cleanup(); }
});

test('Ollama answers while the old router is off: the model still ranks the clips', async () => {
  const content = JSON.stringify({ clips: [{ id: 1, hook: 9, complete: 8, title: 'Model title', reason: 'It starts with a clear claim.' }] });
  const r = rig({ llm: { modelId: async () => { throw new Error('the router is off'); }, answeringModel: async () => 'Qwen4', chat: async () => ({ ok: true, content }) } });
  try {
    const p = await read(r);
    assert.equal(p.rank.by, 'model'); assert.equal(p.rank.label, 'Qwen4');
    assert.deepEqual((await r.clipper.status()).model, { running: true, label: 'Qwen4' });
  } finally { r.cleanup(); }
});

test('a model that answers with nonsense is not trusted: the rules rank and the page says why', async () => {
  const r = rig({ llm: { modelId: async () => 'm', chat: async () => ({ ok: true, content: 'I think clip two is nice.' }) } });
  try {
    const p = await read(r);
    assert.equal(p.rank.by, 'rules'); assert.match(p.rank.why, /did not give a usable answer/);
    assert.equal(p.clips[0].by, 'rules');
  } finally { r.cleanup(); }
});

test('words come with the edges a handle can rest on; a trim snaps to them and the clip is scored again', async () => {
  const r = rig();
  try {
    const p = await read(r);
    const c = p.clips[0];
    const w = r.clipper.words(p.id, c.start - 2, c.end + 2);
    assert.ok(w.ok && w.words.length > 5);
    for (const x of w.words) assert.ok(x.in <= x.s && x.out >= x.e);
    const target = w.words.find((x) => x.s > c.start + 1.5);
    const res = await r.clipper.setClip(p.id, c.id, { start: target.s + 0.03 });
    assert.equal(res.ok, true); assert.equal(res.moved, true);
    assert.equal(res.clip.start, target.in, 'the start rests on the word edge');
    assert.equal(res.clip.trimmed, true);
    assert.ok(res.clip.text.startsWith(target.w));
    const free = await r.clipper.setClip(p.id, c.id, { start: target.s + 0.11, free: true });
    assert.equal(free.clip.start, +(target.s + 0.11).toFixed(2), 'a free trim stays where it was put');
    const ed = await r.clipper.setClip(p.id, c.id, { edit: { aspect: '1:1', captions: 'box', title: 'Mine', reframe: 'manual', cx: 0, cy: 0.5 } });
    assert.deepEqual([ed.clip.edit.aspect, ed.clip.edit.captions, ed.clip.edit.title, ed.clip.title], ['1:1', 'softbox', 'Mine', 'Mine']);
    assert.ok(ed.clip.edit.cx > 0.2, 'the centre is kept where the frame still fits the picture');
    assert.equal((await r.clipper.setClip(p.id, 'nope', {})).ok, false);
  } finally { r.cleanup(); }
});

test('an export makes the file, reads it back, puts it in the Library and keeps its own copy of the edit', async () => {
  const r = rig({ hardwareWorks: true });
  try {
    const p = await read(r);
    const c = p.clips[0];
    const res = r.clipper.exportClips(p.id, [c.id], { quality: 'high', encoder: 'hardware' });
    assert.equal(res.added.length, 1);
    await r.clipper.setClip(p.id, c.id, { edit: { aspect: '16:9' } }); // changed after it was queued
    await r.until(() => r.clipper.state().exports[0].status === 'done');
    const e = r.clipper.state().exports[0];
    assert.equal(e.edit.aspect, '9:16');
    assert.ok(fs.existsSync(e.out)); assert.match(e.name, / 9x16\.mp4$/);
    assert.deepEqual([e.width, e.height, e.duration], [1080, 1920, 12.5], 'the numbers are the ones read back from the file');
    assert.equal(e.hardware, true); assert.equal(e.percent, 100); assert.equal(e.missing, false);
    assert.equal(r.calls.assets.length, 1);
    assert.deepEqual([r.calls.assets[0].meta.origin, r.calls.assets[0].meta.kind], ['Clips', 'clip']);
    assert.equal(e.assetId, 'asset-1');
    const run = r.calls.spawn.find((x) => x.args.includes('h264_nvenc'));
    assert.ok(run.args.join(' ').includes('subtitles=filename='), 'captions are burned in');
    assert.equal(r.clipper.outputOf(e.id), e.out);
    fs.rmSync(e.out);
    assert.equal(r.clipper.state().exports[0].missing, true);
    assert.equal(r.clipper.exportClips(p.id, []).ok, false);
  } finally { r.cleanup(); }
});

test('each export is measured first and levelled; a failed measure still makes the clip and says so; cancel works while measuring', async () => {
  const go = async (opts, end = ['done', 'failed']) => {
    const r = rig(opts);
    try {
      const p = await read(r);
      r.clipper.exportClips(p.id, [p.clips[0].id], { encoder: 'software' });
      if (opts.holdMeasure) { await r.until(() => r.calls.spawn.some((x) => x.args.at(-1) === '-')); r.clipper.cancelExport(r.clipper.state().exports[0].id); }
      await r.until(() => end.includes(r.clipper.state().exports[0].status));
      return { e: r.clipper.state().exports[0], out: r.calls.spawn.find((x) => x.args.includes('-filter_complex')) };
    } finally { r.cleanup(); }
  };
  const ok = await go({});
  assert.match(ok.out.args[ok.out.args.indexOf('-af') + 1], /loudnorm=I=-14:TP=-1.5:LRA=11:measured_I=-30.00:.*linear=true,aresample=48000$/);
  const bad = await go({ failMeasure: true });
  assert.equal(bad.e.status, 'done'); assert.equal(bad.out.args.includes('-af'), false); assert.match(bad.e.note, /could not be measured/);
  const stopped = await go({ holdMeasure: true }, ['cancelled', 'done']);
  assert.equal(stopped.e.status, 'cancelled'); assert.equal(stopped.out, undefined);
});

test('black bars are looked for in each clip, and the export is cut inside them', async () => {
  const r = rig({ bars: true });
  try {
    const p = await read(r);
    assert.deepEqual(p.probe.content, { x: 0, y: 140, w: 1920, h: 800 });
    for (const c of p.clips) assert.deepEqual(c.content, { x: 0, y: 140, w: 1920, h: 800 });
    r.clipper.exportClips(p.id, [p.clips[0].id], { encoder: 'software' });
    await r.until(() => r.clipper.state().exports[0].status === 'done');
    const run = r.calls.spawn.find((x) => x.args.includes('libx264') && x.args.includes('-filter_complex'));
    assert.match(run.args[run.args.indexOf('-filter_complex') + 1], /^\[0:v\]crop=1920:800:0:140,/, 'no face finder here, so the whole picture is kept, without its bars');
  } finally { r.cleanup(); }
});

test('when the graphics card refuses a clip, the processor makes it and the row says so', async () => {
  const r = rig({ hardwareWorks: true, failHardwareExport: true });
  try {
    const p = await read(r);
    r.clipper.exportClips(p.id, [p.clips[0].id], { encoder: 'hardware' });
    await r.until(() => ['done', 'failed'].includes(r.clipper.state().exports[0].status));
    const e = r.clipper.state().exports[0];
    assert.equal(e.status, 'done'); assert.equal(e.hardware, false);
    assert.match(e.note, /graphics card could not take this one/);
  } finally { r.cleanup(); }
});

test('the queue runs one at a time; cancel stops the running one and leaves no file; pause holds the rest', async () => {
  const r = rig({ holdExport: true });
  try {
    const p = await read(r, { minSeconds: 5, maxSeconds: 12, count: 3 });
    assert.ok(p.clips.length >= 2);
    r.clipper.exportClips(p.id, p.clips.slice(0, 2).map((c) => c.id), { encoder: 'software' });
    await r.until(() => r.held.length === 1);
    let s = r.clipper.state();
    assert.deepEqual(s.exports.map((e) => e.status), ['running', 'queued']);
    assert.ok(r.clipper.busy());
    r.clipper.pause(true);
    assert.equal(r.clipper.cancelExport(s.exports[0].id).ok, true);
    await r.until(() => r.clipper.state().exports[0].status === 'cancelled');
    s = r.clipper.state();
    assert.equal(fs.existsSync(s.exports[0].out || 'x'), false);
    await new Promise((res) => setTimeout(res, 30));
    assert.equal(r.clipper.state().exports[1].status, 'queued', 'paused: the next one waits');
    r.clipper.pause(false);
    await r.until(() => r.held.length === 2);
    r.held[1]();
    await r.until(() => r.clipper.state().exports[1].status === 'done');
    assert.equal(r.clipper.retryExport(s.exports[0].id).ok, true);
    await r.until(() => r.held.length === 3);
    r.clipper.cancelAll();
    await r.until(() => r.clipper.state().exports.find((e) => e.id === s.exports[0].id).status === 'cancelled');
    r.clipper.clearExports();
    assert.equal(r.clipper.state().exports.length, 0);
    assert.equal(fs.readdirSync(r.dir).filter((f) => f.startsWith('limesauce-clip-')).length, 0);
  } finally { r.cleanup(); }
});

test('plain refusals: not a video, a missing file, a video that is gone', async () => {
  const r = rig();
  try {
    const txt = path.join(r.dir, 'notes.txt'); fs.writeFileSync(txt, 'x');
    assert.match((await r.clipper.add(txt)).error, /Pick a video file/);
    assert.match((await r.clipper.add(path.join(r.dir, 'gone.mp4'))).error, /not there any more/);
    assert.equal(r.clipper.words('nope').ok, false);
    assert.equal(r.clipper.cancel('nope').ok, false);
    assert.equal((await r.clipper.findFace('nope', 'x')).ok, false);
    const p = await read(r);
    assert.match((await r.clipper.findFace(p.id, p.clips[0].id)).error, /cannot look for faces right now/);
    assert.equal(r.clipper.remove(p.id).ok, true);
    assert.equal(r.clipper.state().projects.length, 0);
  } finally { r.cleanup(); }
});

test('status says what this PC can do, and the state survives a restart', async () => {
  const r = rig({ hardwareWorks: true });
  try {
    const p = await read(r);
    const st = await r.clipper.status();
    assert.equal(st.available, true); assert.equal(st.speech.ready, true); assert.equal(st.faces.ready, false);
    assert.deepEqual([st.model.running, st.encoder.hardware, st.fonts], [false, true, true]);
    assert.deepEqual(st.choices.aspects.map((a) => a.id), ['9:16', '1:1', '16:9']);
    assert.deepEqual(st.choices.captions.map((c) => c.id), Object.keys(require('../clip-looks.cjs').LOOKS));
    assert.deepEqual(st.choices.layouts.map((l) => l.id), ['face', 'fit', 'stack', 'cam', 'square']);
    const again = createClipper({ ffmpeg: r.ffmpeg, python: r.python, scriptsDir: path.join(r.dir, 'scripts'), outDir: path.join(r.dir, 'out'), dataDir: path.join(r.dir, 'data'), capture: async () => ({ code: 1, out: '', err: '' }), spawnFn: () => { throw new Error('nothing should start'); } });
    const s2 = again.state();
    assert.equal(s2.projects[0].id, p.id); assert.equal(s2.projects[0].status, 'ready'); assert.equal(s2.projects[0].clips.length, p.clips.length);
    assert.ok(again.words(p.id, 0, 10).words.length > 0);
    again.shutdown();
  } finally { r.cleanup(); }
});

test('a list that cannot be written is said, and the word goes away once it can', async () => {
  const r = rig({ hardwareWorks: true });
  const real = fs.renameSync;
  try {
    const p = await read(r); assert.equal(r.clipper.state().unsaved, false);
    fs.renameSync = () => { throw Object.assign(new Error('full'), { code: 'ENOSPC' }); };
    await r.clipper.setClip(p.id, p.clips[0].id, { edit: { title: 'One' } }); assert.equal(r.clipper.state().unsaved, true);
    fs.renameSync = real;
    await r.clipper.setClip(p.id, p.clips[0].id, { edit: { title: 'Two' } }); assert.equal(r.clipper.state().unsaved, false);
  } finally { fs.renameSync = real; r.cleanup(); }
});

test('Activity rows: a video being read and every export, with the right words and actions', () => {
  const state = { projects: [{ id: 'p1', name: 'talk.mp4', status: 'working', stage: 'Writing down the words', detail: 'Part 1 of 2 done', percent: 40 }, { id: 'p2', name: 'old.mp4', status: 'ready' }], exports: [{ id: 'e1', title: 'A clip', status: 'running', percent: 55, fps: 120, eta: 4 }, { id: 'e2', title: 'B', status: 'failed', error: 'ffmpeg could not make this clip.' }] };
  const rows = JM.clipperRows(state);
  assert.deepEqual(rows.map((x) => [x.id, x.row]), [['p1', 'read'], ['e1', 'export'], ['e2', 'export']]);
  const done = [];
  const fake = { state: () => state, retry: (id) => done.push('retry ' + id), cancel: (id) => done.push('cancel ' + id), retryExport: (id) => done.push('retryExport ' + id), cancelExport: (id) => done.push('cancelExport ' + id) };
  const ad = JM.clipperAdapter({ clipper: fake });
  const a = ad.map(rows[0]);
  assert.equal(a.job.title, 'Find clips: talk.mp4'); assert.equal(a.job.status, 'running');
  const b = ad.map(rows[1]);
  assert.equal(b.job.title, 'Export clip: A clip'); assert.match(b.steps[0].detail, /120 fps/);
  const c = ad.map(rows[2]);
  assert.equal(c.job.status, 'error'); assert.match(c.job.error, /could not make/);
  ad.cancel('p1'); ad.cancel('e1'); ad.retryFrom('e2'); ad.retryFrom('p1');
  assert.deepEqual(done, ['cancel p1', 'cancelExport e1', 'retryExport e2', 'retry p1']);
  assert.deepEqual(ad.retryPoints({ status: 'error', steps: [{ name: 'export' }] }), ['export']);
  assert.deepEqual(ad.retryPoints({ status: 'done', steps: [{ name: 'export' }] }), []);
});

// ---------- found in review ----------
test('a clip that is being written is on record: after a crash the half-made file is removed, not left in the Clips folder', async () => {
  const r = rig({ holdExport: true });
  try {
    const p = await read(r);
    r.clipper.exportClips(p.id, [p.clips[0].id], { encoder: 'software' });
    await r.until(() => r.held.length === 1);
    const saved = JSON.parse(fs.readFileSync(path.join(r.dir, 'data', 'clipper.json'), 'utf8')).exports[0];
    assert.equal(saved.status, 'running'); assert.ok(saved.out && saved.out.endsWith('.mp4'), 'the file being written is named on disk');
    fs.mkdirSync(path.dirname(saved.out), { recursive: true }); fs.writeFileSync(saved.out, 'half a clip');
    // LimeSauce dies here. The next start reads the record.
    const again = createClipper({ ffmpeg: r.ffmpeg, python: r.python, scriptsDir: path.join(r.dir, 'scripts'), outDir: path.join(r.dir, 'out'), dataDir: path.join(r.dir, 'data'), workRoot: r.dir, capture: async () => ({ code: 1, out: '', err: '' }), spawnFn: () => { throw new Error('nothing should start'); } });
    const e = again.state().exports[0];
    assert.equal(e.status, 'cancelled'); assert.match(e.error, /Stopped when LimeSauce closed/);
    assert.equal(fs.existsSync(saved.out), false, 'the half-made file is gone');
    again.shutdown();
  } finally { r.cleanup(); }
});

test('a short video says the speech model is listening, then how many words it wrote down', async () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'clipper.cjs'), 'utf8');
  assert.match(src, /clock\.real\(m\.p, core\.speechDetail\(m\)\)/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'scripts', 'clipper', 'transcribe.py'), 'utf8'), /say\(p=0\.0, note='listening', pieces=pieces\)/);
});

test('moving one end of a clip leaves the other end exactly where it was put', async () => {
  const r = rig();
  try {
    const p = await read(r);
    const c = p.clips[0];
    const w = r.clipper.words(p.id, c.start - 2, c.end + 2).words;
    const mid = w.find((x) => x.s > c.start + 1.5);
    // the start is placed freely, in the middle of a word
    const placed = await r.clipper.setClip(p.id, c.id, { start: mid.s + 0.11, free: true });
    const start = placed.clip.start;
    assert.equal(start, +(mid.s + 0.11).toFixed(2));
    // then only the end is moved, with snapping on: the start must not jump to a word edge
    const lastIn = [...w].reverse().find((x) => x.e < placed.clip.end - 1);
    const moved = await r.clipper.setClip(p.id, c.id, { end: lastIn.e + 0.05 });
    assert.equal(moved.ok, true);
    assert.equal(moved.clip.end, lastIn.out, 'the end that moved rests on its word edge');
    assert.equal(moved.clip.start, start, 'the start stays where it was put');
    // and the other way round: a freely placed end survives a snapped start
    const freeEnd = await r.clipper.setClip(p.id, c.id, { end: lastIn.e - 0.1, free: true });
    const back = await r.clipper.setClip(p.id, c.id, { start: mid.s + 0.02 });
    assert.equal(back.clip.start, mid.in); assert.equal(back.clip.end, freeEnd.clip.end);
    // an end pushed before the start is held one second after it; the start still does not move
    const short = await r.clipper.setClip(p.id, c.id, { end: back.clip.start - 3, free: true });
    assert.equal(short.ok, true); assert.equal(short.clip.start, back.clip.start); assert.equal(short.clip.end, +(back.clip.start + 1).toFixed(2));
  } finally { r.cleanup(); }
});

test('a new clip is framed on the face, wears the first look, and looks the same on the page as in the export', async () => {
  const r = rig({ faces: [{ cx: 0.7, cy: 0.4, fw: 0.14, fh: 0.3, s: 0.9 }] });
  try {
    const p = await read(r), c = p.clips[0];
    assert.equal(c.edit.reframe, 'face'); assert.equal(c.edit.cx, 0.7); assert.equal(c.edit.captions, 'pop'); assert.equal(c.edit.showTitle, true);
    assert.equal(r.looked.length, 1, 'one look for all clips');
    const sc = r.clipper.scene(p.id, c.id);
    assert.equal(sc.ok, true); assert.equal(sc.view.parts.length, 1);
    assert.ok(Math.abs((sc.view.parts[0].sx + sc.view.parts[0].sw / 2) / 1920 - 0.7) < 0.01);
    assert.ok(sc.draw.items.some((i) => i.k === 't' && c.title.startsWith(i.t.slice(0, 8))), 'the headline is drawn');
    r.clipper.exportClips(p.id, [c.id], { encoder: 'software' });
    await r.until(() => r.clipper.state().exports[0].status === 'done');
    const run = r.calls.spawn.find((x) => x.args.includes('libx264') && x.args.includes('-filter_complex')), v = sc.view.parts[0];
    assert.ok(run.args[run.args.indexOf('-filter_complex') + 1].includes(`crop=${v.sw}:${v.sh}:${v.sx}:${v.sy},`));
    // trying a look on does not save it; picking a layout moves its parts onto the person
    assert.equal(r.clipper.scene(p.id, c.id, { captions: 'lime' }).edit.captions, 'lime'); assert.equal(r.clipper.state().projects[0].clips[0].edit.captions, 'pop');
    const cam = await r.clipper.setClip(p.id, c.id, { edit: { reframe: 'cam', captions: 'huge' } });
    assert.equal(cam.clip.edit.cx, 0.7); assert.ok(cam.clip.edit.zoom > 1 && cam.clip.edit.b);
    assert.equal(r.clipper.applyAll(p.id, c.id).ok, true);
    const all = r.clipper.state().projects[0].clips;
    assert.ok(all.every((x) => x.edit.captions === 'huge')); assert.ok(all.slice(1).every((x) => x.edit.reframe === 'face'), 'each clip keeps its own layout');
    assert.equal(new Set(all.map((x) => x.edit.title)).size, all.length, 'and its own headline');
  } finally { r.cleanup(); }
});

test('fixing a word changes what is shown, once or everywhere, keeps its time, and survives a restart', async () => {
  const r = rig();
  try {
    const p = await read(r), w = r.clipper.words(p.id).words, i = w.findIndex((x) => x.w === 'clip'), n = w.filter((x) => x.w === 'clip').length;
    assert.ok(n > 1);
    assert.equal(r.clipper.fixWord(p.id, w[i].i, 'Klip').changed, 1);
    const after = r.clipper.words(p.id).words;
    assert.deepEqual([after[i].w, after[i].s, after[i].e], ['Klip', w[i].s, w[i].e]);
    assert.equal(r.clipper.fixWord(p.id, after.find((x) => x.w === 'clip').i, 'reel', true).changed, n - 1);
    const stop = after.findIndex((x) => x.w === 'videos.'); r.clipper.fixWord(p.id, stop, 'films');
    assert.equal(r.clipper.words(p.id).words[stop].w, 'films.', 'the full stop stays');
    const c = p.clips[0], first = r.clipper.words(p.id, c.start, c.end).words.find((x) => x.s >= c.start);
    r.clipper.fixWord(p.id, first.i, '');
    const shown = r.clipper.scene(p.id, c.id, { captions: 'huge', showTitle: false }).draw.items.map((x) => x.t);
    assert.ok(!shown.includes('\u200B') && !shown.includes(''), 'a hidden word draws nothing');
    assert.equal(r.clipper.fixWord(p.id, 99999, 'x').ok, false);
  } finally { r.cleanup(); }
});

/** A stand-in for the shared downloader. */
function fakeDownloader(file, o = {}) {
  let jobs = []; const subs = new Set(), tell = () => { for (const f of subs) f(jobs); };
  return {
    jobs: () => jobs, asked: [], available: () => !o.missing,
    async info(url) { this.asked.push(url); return o.bad ? { ok: false, code: 'private', error: 'This video is private.' } : { ok: true, info: { type: 'video', title: 'A long talk', url, choices: [{ id: 'v2160', kind: 'video', height: 2160 }, { id: 'v1080', kind: 'video', height: 1080 }, { id: 'a', kind: 'audio' }] } }; },
    add([it]) { jobs = [{ id: 'd1', url: it.url, choiceId: it.choiceId, status: 'running', percent: 0 }]; if (!o.hold) { setTimeout(() => { jobs[0].percent = 50; tell(); jobs[0].status = 'done'; tell(); }, 10); } return { ok: true, jobs }; },
    list: () => jobs, cancel(id) { jobs.find((j) => j.id === id).status = 'cancelled'; tell(); return { ok: true }; }, outputOf: () => file, onChange(f) { subs.add(f); return () => subs.delete(f); },
  };
}
test('a pasted link is downloaded at 1080p by the shared downloader, then read like a file', async () => {
  let dl = null; const r = rig({ downloader: () => dl }); dl = fakeDownloader(r.video);
  try {
    const seen = new Set(); r.clipper.onChange((s) => { const p = s.projects[0]; if (p) seen.add(p.stage); });
    const a = r.clipper.addLink('https://example.com/watch?v=1', { minSeconds: 8, maxSeconds: 20, count: 3, look: { captions: 'lime', cut: true } });
    assert.equal(a.ok, true);
    await r.until(() => r.clipper.state().projects[0].status === 'ready');
    const p = r.clipper.state().projects[0];
    assert.ok(seen.has('Getting the video')); assert.equal(p.name, 'A long talk'); assert.equal(dl.jobs()[0].choiceId, 'v1080'); assert.ok(p.clips.length);
    assert.ok(p.clips.every((c) => c.edit.captions === 'lime' && c.edit.cut), 'the first choices are on every clip');
    assert.equal(r.clipper.addLink('https://example.com/watch?v=1').already, true);
  } finally { r.cleanup(); }
});
test('links that cannot work say so in one plain line, and cancel stops the download too', async () => {
  let dl = null; const r = rig({ downloader: () => dl });
  try {
    dl = fakeDownloader(r.video, { missing: true });
    assert.equal(r.clipper.addLink('https://example.com/a').code, 'ytdlp');
    dl = fakeDownloader(r.video);
    for (const bad of ['', 'hello', 'file:///c:/x.mp4', 'javascript:alert(1)']) assert.equal(r.clipper.addLink(bad).code, 'badlink', bad);
    dl = fakeDownloader(r.video, { bad: true });
    const a = r.clipper.addLink('https://example.com/private'); await r.until(() => r.clipper.state().projects[0].status === 'failed');
    assert.match(r.clipper.state().projects[0].error, /private/);
    dl = fakeDownloader(r.video, { hold: true });
    const b = r.clipper.addLink('https://example.com/slow'); await r.until(() => dl.jobs().length && r.clipper.state().projects[0].dl);
    r.clipper.cancel(b.id); await r.until(() => r.clipper.state().projects[0].status === 'cancelled');
    assert.equal(dl.jobs()[0].status, 'cancelled'); assert.notEqual(a.id, b.id);
  } finally { r.cleanup(); }
});
test('no speech helper: nothing is listed that could only fail, and the page is told what is missing', async () => {
  const r = rig({ noSpeech: true, downloader: () => fakeDownloader('x') });
  try {
    assert.equal((await r.clipper.add(r.video)).code, 'speech'); assert.equal(r.clipper.addLink('https://example.com/a').code, 'speech');
    assert.equal(r.clipper.state().projects.length, 0);
  } finally { r.cleanup(); }
});
test('a removed clip comes back where it was', async () => {
  const r = rig();
  try { const p = await read(r), ids = p.clips.map((c) => c.id); r.clipper.removeClip(p.id, ids[0]); assert.equal(r.clipper.putBack(p.id).ok, true); assert.deepEqual(r.clipper.state().projects[0].clips.map((c) => c.id), ids); assert.equal(r.clipper.putBack(p.id).ok, false); } finally { r.cleanup(); }
});

test('the chat and helpers start clips on the page\'s own maker, with a file or a link', async () => {
  let dl = null; const r = rig({ downloader: () => dl }); dl = fakeDownloader(r.video);
  try {
    const from = starter(() => r.clipper);
    const a = await from.startFile({ path: r.video, settings: { clips: 2 } });
    assert.equal(a.ok, true); assert.equal(a.job.id, r.clipper.state().projects[0].id); assert.equal(r.clipper.state().projects[0].settings.count, 2);
    await r.until(() => r.clipper.state().projects[0].status === 'ready');
    const b = await from.start({ url: 'https://example.com/watch?v=2', settings: {} });
    assert.equal(r.clipper.state().projects.find((p) => p.id === b.job.id).link, 'https://example.com/watch?v=2');
    await r.until(() => r.clipper.state().projects.every((p) => p.status === 'ready'));
    assert.equal((await from.start({ url: 'nonsense' })).ok, false);
    assert.deepEqual([a.already, (await from.startFile({ path: r.video })).already], [false, true], 'a video that is already there is not called started');
  } finally { r.cleanup(); }
});

test('the listener that ships with Get helpers names the missing part, so the page can offer to get it', async () => {
  const r = rig({ speech: { ready: () => true, hearWav: async () => ({ ok: false, need: ['speech'], error: 'The word listener is not whole.' }) } });
  try {
    const p = await read(r);
    assert.deepEqual([p.status, p.errorCode, p.error], ['failed', 'speech', 'The word listener is not whole.']);
  } finally { r.cleanup(); }
});

test('a recipe finds the best clips, saves them with its own captions, and never saves the same clip twice', async () => {
  const r = rig();
  try {
    await read(r); // short clips, asked for on the page before
    const m = maker(() => r.clipper, { pollMs: 5 }); let id = null; const steps = [];
    const f = await m.find({ video: r.video, count: 2, onStart: (x) => { id = x; }, onStep: (pct, text) => steps.push(text) });
    assert.equal(f.id, id); assert.equal(f.clips.length, 2); assert.ok(f.clips[0].score >= f.clips[1].score); assert.ok(steps.length);
    const ids = f.clips.map((c) => c.id), looks = () => r.clipper.state().projects[0].clips.map((c) => c.edit.captions), before = looks();
    const saved = await m.save({ id, clipIds: ids, captions: 'yellow' });
    assert.deepEqual(saved.map((s) => s.clipId), ids); assert.ok(saved.every((s) => fs.existsSync(s.file)));
    assert.ok(r.clipper.state().exports.every((e) => e.edit.captions === 'yellow')); assert.deepEqual(looks(), before, 'the clips on the page keep their own look');
    const again = await m.save({ id, clipIds: ids, captions: 'yellow' });
    assert.deepEqual(again.map((s) => s.file), saved.map((s) => s.file)); assert.equal(r.clipper.state().exports.length, 2);
    assert.deepEqual([m.captionsFor('hormozi-education'), m.captionsFor('fs-tiktok-default'), m.captionsFor('nope'), m.captionsFor(undefined)], ['yellow', 'yellow', null, null]);
    // the same video asked for again with more clips is looked through again, not read again
    const spoken = r.calls.spawn.filter((c) => c.prog === r.python).length;
    const more = await m.find({ video: r.video, count: 30 }); assert.equal(more.id, id); assert.equal(r.clipper.state().projects[0].settings.count, 30);
    assert.equal(r.calls.spawn.filter((c) => c.prog === r.python).length, spoken);
  } finally { r.cleanup(); }
});
test('stopping a recipe stops its saving; a missing helper is not tried twice', async () => {
  const r = rig({ holdExport: true });
  try {
    const m = maker(() => r.clipper, { pollMs: 5 }), f = await m.find({ video: r.video, count: 1 }), ac = new AbortController();
    const p = m.save({ id: f.id, clipIds: f.clips.map((c) => c.id), signal: ac.signal });
    await r.until(() => r.held.length === 1); ac.abort();
    await assert.rejects(p, (e) => e.cancelled === true); await r.until(() => r.clipper.state().exports[0].status === 'cancelled');
  } finally { r.cleanup(); }
  const n = rig({ noSpeech: true });
  try { await assert.rejects(maker(() => n.clipper).find({ video: n.video, count: 1 }), (e) => e.noRetry === true && /speech helper/.test(e.message)); } finally { n.cleanup(); }
});

const FACE = (cx) => ({ cx, cy: 0.4, fw: 0.14, fh: 0.3, s: 0.9 });
const ready = (r) => r.until(() => r.clipper.state().projects.every((p) => p.status === 'ready'));
test('finding again keeps what somebody changed: a trim, a title, a layout; and new clips start with the look in use', async () => {
  const r = rig();
  try {
    const p = await read(r); assert.ok(p.clips.length >= 2);
    const [a, b] = p.clips, w = r.clipper.words(p.id).words, from = w.find((x) => x.s > a.start + 2);
    const cut = await r.clipper.setClip(p.id, a.id, { start: from.in }); assert.equal(cut.moved, true);
    await r.clipper.setClip(p.id, b.id, { edit: { title: 'My own title' } });
    r.clipper.setAll(p.id, { captions: 'lime', title: 'never this' });
    r.clipper.refind(p.id, { minSeconds: 5, maxSeconds: 8, count: 6 }); await ready(r);
    const now = r.clipper.state().projects[0].clips;
    assert.equal(now.find((c) => c.id === a.id).start, cut.clip.start); assert.equal(now.find((c) => c.id === b.id).edit.title, 'My own title');
    assert.equal(new Set(now.map((c) => c.id)).size, now.length); assert.ok(now.every((c) => c.edit.captions === 'lime')); assert.ok(now.length > 2);
    r.clipper.refind(p.id, { minSeconds: 8, maxSeconds: 20, count: 3 }); await ready(r);
    assert.ok(r.clipper.state().projects[0].clips.some((c) => c.id === a.id));
  } finally { r.cleanup(); }
});
test('one change on all clips leaves the size and colour of each clip alone', async () => {
  const r = rig();
  try {
    const p = await read(r); await r.clipper.setClip(p.id, p.clips[1].id, { edit: { capSize: 'l', color: '#FF0000' } });
    r.clipper.setAll(p.id, { cut: true });
    const c = r.clipper.state().projects[0].clips; assert.ok(c.every((x) => x.edit.cut)); assert.equal(c[1].edit.capSize, 'l'); assert.equal(c[0].edit.capSize, 'm');
  } finally { r.cleanup(); }
});
test('stopping while faces are looked for does not leave the clips without a face for good', async () => {
  const opts = { faces: [FACE(0.7)], holdFaces: true }, r = rig(opts);
  try {
    const a = await r.clipper.add(r.video, { minSeconds: 8, maxSeconds: 20, count: 2 });
    await r.until(() => r.looked.length > 0);
    r.clipper.cancel(a.id); await r.until(() => r.clipper.state().projects[0].status === 'cancelled');
    opts.holdFaces = false; r.clipper.retry(a.id); await ready(r);
    assert.ok(r.clipper.state().projects[0].clips.every((c) => c.edit.reframe === 'face' && c.edit.cx === 0.7));
  } finally { r.cleanup(); }
});
test('clips from a time without a face finder: finding again frames the ones nobody touched, and leaves the changed one alone', async () => {
  const opts = {}, r = rig(opts), want = { minSeconds: 8, maxSeconds: 20, count: 3 };
  try {
    const p = await read(r, want); assert.ok(p.clips.length >= 2); const kept = () => JSON.parse(fs.readFileSync(path.join(r.dir, 'data', 'clipper.json'), 'utf8')).projects[0].clips; assert.ok(kept().every((c) => c.faces === null) && p.clips.every((c) => c.edit.reframe === 'fit'));
    const [a, b] = p.clips; await r.clipper.setClip(p.id, a.id, { edit: { reframe: 'manual', cx: 0.4 } }); const mine = r.clipper.state().projects[0].clips.find((c) => c.id === a.id);
    opts.faces = [FACE(0.7)]; // the new version
    assert.ok(kept().every((c) => c.faces === null), 'nothing changes by itself');
    r.clipper.refind(p.id, want); await ready(r);
    const now = (id) => r.clipper.state().projects[0].clips.find((c) => c.id === id);
    assert.deepEqual([now(b.id).edit.reframe, now(b.id).edit.cx], ['face', 0.7]); assert.deepEqual(now(a.id).edit, mine.edit); assert.equal(kept().find((c) => c.id === a.id).faces, null);
    assert.ok(!r.looked[0].parts.some((x) => x.start === a.start && x.end === a.end), 'the changed clip is not even looked at');
    r.clipper.refind(p.id, want); await ready(r); assert.equal(r.looked.length, 1, 'what is known is not looked at again');
  } finally { r.cleanup(); }
});
test('a layout picked after Stop stays when clips are found again; a clip nobody framed still gets its frame', async () => {
  const opts = { faces: [FACE(0.7)], holdFaces: true }, r = rig(opts), want = { minSeconds: 8, maxSeconds: 20, count: 3 };
  try {
    await r.clipper.add(r.video, want); await r.until(() => r.looked.length > 0);
    const p = r.clipper.state().projects[0]; r.clipper.cancel(p.id); await r.until(() => r.clipper.state().projects[0].status === 'cancelled');
    opts.holdFaces = false; const [a, b] = r.clipper.state().projects[0].clips;
    const mine = (await r.clipper.setClip(p.id, a.id, { edit: { reframe: 'square' } })).clip.edit; await r.clipper.setClip(p.id, b.id, { edit: { captions: 'huge' } });
    r.clipper.retry(p.id); await ready(r);
    const now = (id) => r.clipper.state().projects[0].clips.find((c) => c.id === id).edit;
    assert.equal(mine.reframe, 'square'); assert.deepEqual(now(a.id), mine); assert.deepEqual([now(b.id).reframe, now(b.id).captions], ['face', 'huge']);
  } finally { r.cleanup(); }
});
test('clips from a time without a face finder: picking a face layout looks for the faces, a trim alone moves nothing', async () => {
  const opts = {}, r = rig(opts);
  try {
    const p = await read(r), c = p.clips[0]; await r.clipper.setClip(p.id, c.id, { edit: { reframe: 'face' } });
    const blind = r.clipper.state().projects[0].clips[0].edit; assert.equal(blind.cx, 0.5);
    opts.faces = (t) => [FACE(t < c.start + 4 ? 0.2 : 0.7)];
    const cut = await r.clipper.setClip(p.id, c.id, { start: c.start + 0.4, free: true }); assert.equal(cut.clip.edit.cx, 0.5); assert.equal(r.looked.length, 0);
    // the layout it already has, picked again: now it lands on the person
    const again = await r.clipper.setClip(p.id, c.id, { edit: { reframe: 'face' } });
    assert.equal(r.looked.length, 1); assert.notEqual(again.clip.edit.cx, 0.5); assert.ok(again.clip.faces.people.length);
    const other = await r.clipper.setClip(p.id, p.clips[1].id, { edit: { captions: 'huge' } }); assert.equal(other.clip.faces, null); assert.equal(r.looked.length, 1);
  } finally { r.cleanup(); }
});
test('a trim to a part where the person sits somewhere else moves the frame there', async () => {
  let turn = 0; const r = rig({ faces: (t) => [FACE(t < turn ? 0.2 : 0.8)] });
  try {
    const p = await read(r), c = p.clips.find((x) => x.end - x.start > 8); turn = c.start + 5;
    await r.clipper.setClip(p.id, c.id, { start: c.start + 0.4, free: true });
    const late = await r.clipper.setClip(p.id, c.id, { start: c.start + 5.5, free: true });
    assert.equal(late.clip.edit.cx, 0.8); const sc = r.clipper.scene(p.id, c.id), v = sc.view.parts[0];
    assert.ok(!v.path && Math.abs((v.sx + v.sw / 2) / 1920 - 0.8) < 0.03);
  } finally { r.cleanup(); }
});
test('a wrong word in the headline is fixed with it, a saved clip has to be saved again, and hidden words never reach a title', async () => {
  const r = rig();
  try {
    const p = await read(r), c = p.clips[0], bare = (x) => x.toLowerCase().replace(/[^a-z0-9]/g, ''), want = bare(c.edit.title.split(' ')[2]);
    const w = r.clipper.words(p.id, c.start, c.end).words.find((x) => bare(x.w) === want);
    r.clipper.exportClips(p.id, [c.id], { encoder: 'software' }); await r.until(() => r.clipper.state().exports[0].status === 'done');
    r.clipper.fixWord(p.id, w.i, 'Zebra');
    const after = r.clipper.state().projects[0].clips.find((x) => x.id === c.id);
    assert.match(after.edit.title, /Zebra/); assert.equal(after.title, after.edit.title); assert.equal(after.fixes, 1); assert.equal(r.clipper.state().exports[0].fixes, 0);
    assert.equal(r.clipper.fixWord(p.id, w.i, '!').ok, true);
    r.clipper.fixWord(p.id, w.i, '');
    r.clipper.refind(p.id, { minSeconds: 5, maxSeconds: 12, count: 5 }); await ready(r);
    for (const x of r.clipper.state().projects[0].clips) assert.ok(!(x.title + x.text).includes('\u200B'), x.title);
  } finally { r.cleanup(); }
});
test('a video stays while its clips are being saved, so they never come out without their words', async () => {
  const r = rig({ holdExport: true });
  try {
    const p = await read(r); r.clipper.exportClips(p.id, p.clips.map((c) => c.id), { encoder: 'software' });
    assert.equal(r.clipper.remove(p.id).ok, false); assert.equal(r.clipper.state().projects.length, 1);
    r.clipper.cancelAll(); await r.until(() => r.clipper.state().exports.every((e) => e.status === 'cancelled'));
    assert.equal(r.clipper.remove(p.id).ok, true);
  } finally { r.cleanup(); }
});
test('Stop works at once while a slow site is still being asked about a link', async () => {
  let dl = null; const r = rig({ downloader: () => dl }); dl = fakeDownloader(r.video); dl.info = () => new Promise(() => {});
  try {
    const a = r.clipper.addLink('https://example.com/slow'); await r.until(() => r.clipper.state().projects[0].detail === 'Looking at the link');
    r.clipper.cancel(a.id); await r.until(() => r.clipper.state().projects[0].status === 'cancelled', 500);
    assert.equal(dl.jobs().length, 0);
  } finally { r.cleanup(); }
});
test('every change to the clips can be taken back, and done again', async () => {
  const r = rig({ faces: [FACE(0.7)] });
  try {
    const p = await read(r), id = p.id, now = () => r.clipper.state().projects[0], a = p.clips[0].id, b = p.clips[1].id, start = JSON.stringify(now().clips);
    assert.equal(r.clipper.undo(id).ok, false, 'nothing was changed yet'); assert.equal(now().undo, 0); assert.ok(!('faces' in now().clips[0]), 'the page does not get the long list of faces');
    await r.clipper.setClip(id, a, { edit: { captions: 'huge' } }); await r.clipper.setClip(id, a, { edit: { reframe: 'fit', hide: [{ x1: 0.8, y1: 0.05, x2: 0.95, y2: 0.15 }] } });
    r.clipper.setAll(id, { showTitle: false }); r.clipper.applyAll(id, a); r.clipper.removeClip(id, b);
    const words = r.clipper.words(id, 0, 60).words, at = words.find((w) => w.s > p.clips[0].start && w.e < p.clips[0].end && w.w.length > 4);
    r.clipper.fixWord(id, at.i, 'Zebra'); assert.equal(r.clipper.words(id, 0, 60).words[at.i].w.replace(/[.,?]/g, ''), 'Zebra');
    const end = JSON.stringify(now().clips); assert.equal(now().undo, 6);
    assert.equal(r.clipper.undo(id).words, true); assert.equal(r.clipper.words(id, 0, 60).words[at.i].w, at.w);
    assert.equal(r.clipper.undo(id).clipId, b, 'the clip that came back'); assert.equal(now().clips.length, p.clips.length);
    for (let i = 0; i < 4; i++) assert.equal(r.clipper.undo(id).ok, true);
    assert.equal(JSON.stringify(now().clips), start, 'all the way back'); assert.equal(now().redo, 6); assert.equal(r.clipper.undo(id).ok, false);
    for (let i = 0; i < 6; i++) assert.equal(r.clipper.undo(id, true).ok, true);
    assert.equal(JSON.stringify(now().clips), end, 'and forward again'); assert.equal(r.clipper.undo(id, true).ok, false);
    r.clipper.undo(id); r.clipper.setAll(id, { cut: true }); assert.equal(now().redo, 0, 'a new change ends the way forward');
  } finally { r.cleanup(); }
});
test('undo while a trim is still being worked out: one step at a time, in the order they were made, and nothing gets lost', async () => {
  const r = rig({ faces: [FACE(0.7)] });
  try {
    const p = await read(r), id = p.id, [a, b] = p.clips, clip = (x) => r.clipper.state().projects[0].clips.find((c) => c.id === x.id), end = Math.round((a.end - 3) * 10) / 10;
    // the trim is slow (a new picture, the bars, the faces), the captions of another clip are changed meanwhile
    const trim = r.clipper.setClip(id, a.id, { end, free: true }); r.clipper.setAll(id, { captions: 'huge' }); await trim;
    const cut = clip(a).end, poster = clip(a).poster; assert.notEqual(cut, a.end);
    r.clipper.undo(id); assert.equal(clip(b).edit.captions, b.edit.captions); assert.equal(clip(a).end, cut, 'the trim came first, so it stays'); assert.equal(clip(a).poster, poster, 'with the picture of the new part');
    r.clipper.undo(id); assert.equal(clip(a).end, a.end); assert.equal(clip(a).poster, a.poster);
    // taken back while it is still busy: the old part keeps its own picture
    const again = r.clipper.setClip(id, a.id, { end, free: true }); assert.equal(r.clipper.undo(id).ok, true); await again;
    assert.equal(clip(a).end, a.end); assert.equal(clip(a).poster, a.poster);
    // another change taken back while a trim is busy: the trim still ends up whole
    const busy = r.clipper.setClip(id, a.id, { end, free: true }); r.clipper.setAll(id, { captions: 'huge' }); r.clipper.undo(id); await busy;
    assert.equal(clip(a).end, cut); assert.equal(clip(a).poster, poster);
  } finally { r.cleanup(); }
});
test('a logo that is wiped away: in the export before anything is cut out, for one clip or for every clip, never for the next video', async () => {
  const r = rig({ faces: [FACE(0.5)] }), box = { x1: 0.8, y1: 0.05, x2: 0.95, y2: 0.15 };
  try {
    const p = await read(r), [a, b] = p.clips; await r.clipper.setClip(p.id, a.id, { edit: { hide: [box] } });
    const sc = r.clipper.scene(p.id, a.id); assert.deepEqual(sc.wipe, [{ x: 1536, y: 54, w: 288, h: 108 }]); assert.deepEqual(r.clipper.scene(p.id, b.id).wipe, []);
    r.clipper.exportClips(p.id, [a.id]); await r.until(() => r.clipper.state().exports[0].status === 'done');
    const graph = r.calls.spawn.map((c) => c.args.join(' ')).find((x) => /delogo/.test(x)); assert.match(graph, /\[0:v\]delogo=x=1536:y=54:w=288:h=108,(crop|setsar|split)/);
    r.clipper.setAll(p.id, { hide: [box] }); assert.ok(r.clipper.state().projects[0].clips.every((c) => c.edit.hide.length === 1));
    await r.clipper.setClip(p.id, a.id, { edit: { hide: [] } }); assert.ok(!('hide' in r.clipper.state().projects[0].clips[0].edit), 'gone means gone, so older saved files still match their clip');
  } finally { r.cleanup(); }
});
test('a video that was moved is noticed, and its clips go on when somebody shows where it is', async () => {
  const r = rig();
  try {
    const p = await read(r), there = path.join(r.dir, 'moved talk.mp4'); await r.clipper.setClip(p.id, p.clips[0].id, { edit: { captions: 'huge' } });
    fs.renameSync(r.video, there); const realNow = Date.now; Date.now = () => realNow() + 60000; let now; try { now = r.clipper.state().projects[0]; } finally { Date.now = realNow; }
    assert.equal(now.lost, true); assert.equal((await r.clipper.relink(p.id, path.join(r.dir, 'nothing.mp4'))).ok, false);
    assert.deepEqual(await r.clipper.relink(p.id, there), { ok: true, id: p.id }); now = r.clipper.state().projects[0];
    assert.equal(now.lost, undefined); assert.equal(now.name, 'moved talk.mp4'); assert.equal(now.clips[0].edit.captions, 'huge'); assert.equal(now.clips.length, p.clips.length);
    r.clipper.exportClips(p.id, [p.clips[0].id]); await r.until(() => r.clipper.state().exports[0].status === 'done');
  } finally { r.cleanup(); }
});
test('my looks: saved from a clip, put on one clip or all, and on the next video', async () => {
  const saved = [], store = { view: (panel) => ({ list: () => saved.filter((x) => x.panel === panel), get: (id) => saved.find((x) => x.panel === panel && x.id === id) || null, save: (x) => { const rec = { ...x, panel, id: x.id || 'n' + saved.length }; const i = saved.findIndex((y) => y.panel === panel && y.id === rec.id); if (i < 0) saved.push(rec); else saved[i] = rec; return { ok: true, preset: rec }; }, remove: () => ({ ok: true }), replaceAll: () => ({ ok: true }) }) };
  const r = rig({ faces: [FACE(0.7)], presets: store });
  try {
    const p = await read(r, { minSeconds: 8, maxSeconds: 20, count: 3 }), [a, b] = p.clips;
    await r.clipper.setClip(p.id, a.id, { edit: { captions: 'lime', color: '#FF5FA8', capSize: 'l', reframe: 'square', titleLook: 'black', cut: true } });
    const l = r.clipper.looks.save(p.id, a.id, '  Pink   and big '); assert.equal(l.look.name, 'Pink and big'); assert.deepEqual([l.look.look.layout, l.look.look.captions, l.look.find.maxSeconds, l.look.find.count], ['square', 'lime', 20, 3]);
    assert.equal(r.clipper.looks.save(p.id, a.id, 'pink and big').code, 'taken'); assert.equal(r.clipper.looks.save(p.id, a.id, ' ').ok, false);
    const title = b.edit.title; assert.equal((await r.clipper.looks.use(p.id, l.look.id)).count, p.clips.length);
    const e = r.clipper.state().projects[0].clips.find((c) => c.id === b.id).edit; assert.deepEqual([e.captions, e.color, e.capSize, e.reframe, e.titleLook, e.cut, e.title], ['lime', '#FF5FA8', 'l', 'square', 'black', true, title]);
    r.clipper.undo(p.id); assert.equal(r.clipper.state().projects[0].clips.find((c) => c.id === b.id).edit.captions, 'pop');
    saved.push({ panel: 'clips', id: 'old', name: 'Two people', input: { layout: 'split' } }); await r.clipper.looks.use(p.id, 'old:old', b.id);
    assert.equal(r.clipper.state().projects[0].clips.find((c) => c.id === b.id).edit.reframe, 'face', 'one person is never shown twice'); r.clipper.undo(p.id);
    // the next video starts with it
    const two = path.join(r.dir, 'talk2', 'talk.mp4'); fs.mkdirSync(path.dirname(two)); fs.writeFileSync(two, 'another one, longer');
    const n = await r.clipper.add(two, { ...l.look.find, look: l.look.look }); await r.until(() => r.clipper.state().projects.find((x) => x.id === n.id).status === 'ready');
    for (const c of r.clipper.state().projects.find((x) => x.id === n.id).clips) assert.deepEqual([c.edit.captions, c.edit.reframe, c.edit.capSize, c.edit.color], ['lime', 'square', 'l', '#FF5FA8']);
  } finally { r.cleanup(); }
});
