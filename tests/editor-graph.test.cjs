'use strict';
// editor-graph.test.cjs: the one rendering path of the Phase 4 editor (editor-graph.cjs) plus the v2 IPC:
// keyframe math, v1 -> v2 migration, window clipping, transitions, loudness passes, caption mapping,
// autosave journal + crash recovery, waveforms, 4K proxies, Open in Editor, captions through live-captions,
// and real renders: the scrub frame matches the export frame at the same time.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const G = require('../editor-graph.cjs');
const P = require('../paths.cjs');
const FFDIR = path.join(P.HERMES_TOOLS, 'ffmpeg-9.0.1-win32-x64', 'bin');
const FF = path.join(FFDIR, 'ffmpeg.exe');
const HAVE_FF = fs.existsSync(FF);

test('keyframes interpolate linearly and hold outside the range', () => {
  const k = [{ t: 1, v: 0 }, { t: 3, v: 1 }];
  assert.equal(G.kfAt(k, 5, 0), 0);
  assert.equal(G.kfAt(k, 5, 2), 0.5);
  assert.equal(G.kfAt(k, 5, 9), 1);
  assert.equal(G.kfAt([], 5, 2), 5);
  // The ffmpeg expression is the same curve: evaluate it with JS semantics for if/lt.
  const expr = G.kfExpr(k, 1, 'T');
  const evalAt = (T) => Function('T', 'if_', 'lt', 'return ' + expr.replace(/\bif\(/g, 'if_(').replace(/\blt\(/g, 'lt('))(T, (c, a, b) => (c ? a : b), (a, b) => (a < b ? 1 : 0));
  for (const T of [0, 1, 1.5, 2, 2.9, 3, 4]) assert.ok(Math.abs(evalAt(T) - G.kfAt(k, 1, T)) < 1e-6, 'T=' + T);
});

test('v1 projects migrate to tracks; items win over a stale clip list', () => {
  const m = G.migrate({ clips: [{ id: 'a', source: 'a.mp4', inSec: 1, outSec: 3 }, { id: 'b', source: 'b.mp4', inSec: 0, outSec: 2 }] });
  assert.equal(m.v, 2);
  assert.deepEqual(m.items.map((i) => [i.track, i.start, i.inSec, i.outSec]), [['v1', 0, 1, 3], ['v1', 2, 0, 2]]);
  const m2 = G.migrate({ items: [{ id: 'x', track: 'a1', source: 'm.mp3', start: 0, inSec: 0, outSec: 9 }], clips: [{ id: 'a', source: 'a.mp4', inSec: 0, outSec: 1 }] });
  assert.deepEqual(m2.items.map((i) => i.id), ['x']);
  assert.equal(G.videoTotal(m), 4);
  // bad values are clamped, transitions only on the main video track
  const c = G.cleanItem({ track: 'v2', source: 's', start: -3, inSec: 2, outSec: 1, tin: { type: 'crossfade', dur: 9 }, kf: { opacity: [{ t: 1, v: 7 }, { t: 0, v: -1 }] } }, 0);
  assert.equal(c.start, 0); assert.equal(c.outSec, 2); assert.equal(c.tin, null);
  assert.deepEqual(c.kf.opacity, [{ t: 0, v: 0 }, { t: 1, v: 1 }]);
});

test('buildRender clips items to the window and keeps timeline time inside the graph', () => {
  const p = G.migrate({ width: 1080, height: 1920, fps: 30, items: [
    { id: 'a', track: 'v1', source: 'A.mp4', start: 0, inSec: 10, outSec: 20 },
    { id: 'b', track: 'v1', source: 'B.mp4', start: 10, inSec: 0, outSec: 10, tin: { type: 'crossfade', dur: 1 } },
    { id: 'm', track: 'a1', source: 'M.mp3', start: 0, inSec: 0, outSec: 30 },
  ] });
  const r = G.buildRender(p, { mode: 'preview', start: 12, seconds: 4, output: 'o.mp4' });
  // A ends at 10 (+1 s crossfade tail), so a window at 12-16 reads only B (from its source 2 s) and the music (from 12 s).
  assert.deepEqual(r.inputs.map((i) => [i.item, i.ss]), [['b', 2], ['m', 12]]);
  const fc = r.args[r.args.indexOf('-filter_complex') + 1];
  assert.match(fc, /setpts=N\+360\[base0\]/, "the canvas starts on frame 360, the exact frame of 12 s at 30 a second");
  assert.match(fc, /fade=t=in:st=10:d=1:alpha=1/);
  // the crossfade gives A a held tail into B's first second
  const r2 = G.buildRender(p, { mode: 'export', output: 'o.mp4' });
  assert.match(r2.args[r2.args.indexOf('-filter_complex') + 1], /tpad=stop_mode=clone/);
  assert.equal(r2.inputs.find((i) => i.item === 'a').t, 11);
  // measure pass reads only sound, frame pass only picture
  const meas = G.buildRender(p, { mode: 'measure', loudness: { I: -14 } });
  const mfc = meas.args[meas.args.indexOf('-filter_complex') + 1];
  assert.ok(!/overlay/.test(mfc) && /print_format=json/.test(mfc));
  const fr = G.buildRender(p, { mode: 'frame', start: 3, seconds: 1 / 30 });
  assert.ok(!/amix/.test(fr.args[fr.args.indexOf('-filter_complex') + 1]));
});

test('caption words map from source time to timeline time per video item', () => {
  const p = G.migrate({ items: [
    { id: 'a', track: 'v1', source: 'A', start: 0, inSec: 5, outSec: 8 },
    { id: 'b', track: 'v1', source: 'B', start: 3, inSec: 0, outSec: 2 },
  ] });
  const w = G.captionWords(p, { A: [{ w: 'skip', s: 1, e: 1.5 }, { w: 'one', s: 5.2, e: 5.6 }], B: [{ w: 'two', s: 0.5, e: 0.9 }] });
  assert.deepEqual(w, [{ w: 'one', s: 0.2, e: 0.6 }, { w: 'two', s: 3.5, e: 3.9 }]);
});

function synth(dir, name, extra, size = '640x360', dur = 4) {
  const f = path.join(dir, name);
  const r = spawnSync(FF, ['-y', '-v', 'error', '-f', 'lavfi', '-i', `${extra}=size=${size}:rate=30:duration=${dur}`, '-f', 'lavfi', '-i', `sine=frequency=330:duration=${dur}`, '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', f], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return f;
}
function harness(extra = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'editor-v2-'));
  const handlers = {}; const sent = [];
  const api = require('../editor-ipc.cjs').registerEditorIpc({
    ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, dialog: {}, shell: {},
    getWin: () => ({ isDestroyed: () => false, webContents: { send: (ch, d) => sent.push([ch, d]) } }),
    isLocked: () => false, lockedReply: () => ({ ok: false, locked: true }), P, dataDir, exportRoot: path.join(dataDir, 'exports'), ...extra,
  });
  return { dataDir, sent, api, call: (ch, ...a) => handlers[ch](null, ...a), cleanup: () => fs.rmSync(dataDir, { recursive: true, force: true }) };
}
const meanDiff = (a, b) => {
  const r = spawnSync(FF, ['-v', 'error', '-i', a, '-i', b, '-filter_complex', '[0]scale=160:284,format=gray[x];[1]scale=160:284,format=gray[y];[x][y]blend=all_mode=difference,format=gray', '-f', 'rawvideo', '-'], { maxBuffer: 1 << 24 });
  const buf = r.stdout; let s = 0; for (const v of buf) s += v; return s / Math.max(1, buf.length);
};

test('autosave journal survives a crash and comes back on open', { skip: !HAVE_FF }, async () => {
  const h = harness();
  try {
    const c = await h.call('cc:editor:create', { name: 'Journal' });
    const saved = await h.call('cc:editor:save', { ...c.project, clips: undefined, items: [{ id: 'a', track: 'v1', source: 'C:/x/a.mp4', start: 0, inSec: 0, outSec: 4 }] });
    await new Promise((r) => setTimeout(r, 600));
    // edits after the last save only reached the journal (then the app "crashed")
    const edited = { ...saved.project, clips: undefined, items: [...saved.project.items, { id: 'b', track: 'v1', source: 'C:/x/b.mp4', start: 4, inSec: 0, outSec: 2 }] };
    const hist = { undo: [{ label: 'Add clip', fwd: { items: { b: edited.items[1] } }, back: { items: { b: null } } }], redo: [] };
    assert.ok((await h.call('cc:editor:autosave', edited, hist)).ok);
    const o = await h.call('cc:editor:open', c.project.id);
    assert.equal(o.project.items.length, 1, 'the store still has the saved version');
    assert.ok(o.recovery, 'journal offered back');
    assert.equal(o.recovery.project.items.length, 2);
    assert.equal(o.recovery.history.undo[0].label, 'Add clip');
    await h.call('cc:editor:discardRecovery', c.project.id);
    assert.equal((await h.call('cc:editor:open', c.project.id)).recovery, null);
  } finally { h.cleanup(); }
});

test('real media: waveform cached, 4K proxy made in the background, Open in Editor, captions in a Clips style, frame == export frame', { skip: !HAVE_FF, timeout: 240000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'editor-v2-media-'));
  const words = [{ w: 'Hello', s: 0.2, e: 0.7 }, { w: 'there', s: 0.8, e: 1.3 }, { w: 'editor', s: 1.4, e: 2.2 }];
  const h = harness({ analyse: async () => ({ words }) });
  try {
    const a = synth(dir, 'a.mp4', 'testsrc2', '720x1280');
    const b = synth(dir, 'b.mp4', 'smptebars', '720x1280');
    const big = synth(dir, 'big.mp4', 'testsrc', '3840x2160', 1);
    // waveform: computed once, then read from the cache
    const w1 = await h.call('cc:editor:wave', a); const w2 = await h.call('cc:editor:wave', a);
    assert.ok(w1.ok && !w1.cached && w2.cached && w1.peaks.length >= 190 && Math.max(...w1.peaks) > 0.05, JSON.stringify({ n: w1.peaks && w1.peaks.length, max: Math.max(...(w1.peaks || [0])), c: [w1.cached, w2.cached] }));
    // proxy: a 4K file gets a 540p copy, small sources do not
    const pb = await h.call('cc:editor:probe', big);
    assert.ok(pb.proxy, 'proxy queued for 4K');
    assert.equal((await h.call('cc:editor:probe', a)).proxy, null);
    for (let i = 0; i < 300; i++) { const s = h.api.proxyState(big); if (s && (s.state === 'done' || s.state === 'error')) break; await new Promise((r) => setTimeout(r, 200)); }
    assert.equal(h.api.proxyState(big).state, 'done', JSON.stringify(h.api.proxyState(big)));
    const pv = spawnSync(path.join(FFDIR, 'ffprobe.exe'), ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=height', '-of', 'csv=p=0', h.api.proxyState(big).path], { encoding: 'utf8' });
    assert.equal(pv.stdout.trim(), '540');
    // Open in Editor: files -> a portrait project with the clips in order
    const cf = await h.call('cc:editor:createFrom', { files: [a, b] });
    assert.ok(cf.ok, JSON.stringify(cf));
    assert.equal(cf.project.width, 1080); assert.equal(cf.project.height, 1920);
    assert.deepEqual(cf.project.items.map((i) => i.start), [0, 4]);
    // captions: transcribe (Whisper words injected) -> burned through live-captions ASS
    const tr = await h.call('cc:editor:transcribe', { id: cf.project.id });
    assert.ok(tr.ok && tr.words === 6, JSON.stringify(tr)); // the words of a.mp4 and b.mp4 (same fake words)
    const proj = (await h.call('cc:editor:open', cf.project.id)).project;
    assert.equal(proj.captions.enabled, true);
    const withCaps = { ...proj, captions: { ...proj.captions, styleId: 'hormozi-education' }, texts: [{ id: 't1', text: 'TITLE', startSec: 0, endSec: 8, x: 0.5, y: 0.2, size: 0.07, color: '#ffffff', box: false }] };
    await h.call('cc:editor:save', withCaps);
    const fNo = await h.call('cc:editor:frame', { ...withCaps, captions: { ...withCaps.captions, enabled: false } }, 1.0, 540);
    const fYes = await h.call('cc:editor:frame', withCaps, 1.0, 540);
    assert.ok(fNo.ok && fYes.ok, JSON.stringify([fNo.error, fYes.error]));
    assert.equal(fYes.frame, 30, 'frame-accurate: t=1.0 is frame 30');
    fs.writeFileSync(path.join(dir, 'nocap.jpg'), Buffer.from(fNo.dataUrl.split(',')[1], 'base64'));
    fs.writeFileSync(path.join(dir, 'cap.jpg'), Buffer.from(fYes.dataUrl.split(',')[1], 'base64'));
    assert.ok(meanDiff(path.join(dir, 'nocap.jpg'), path.join(dir, 'cap.jpg')) > 0.5, 'captions drew pixels');
    // export (no jobs-core here: the plain runner) and compare its frame at t=1 with the scrub frame
    const ex = await h.call('cc:editor:export', { id: cf.project.id, loudness: -16 });
    assert.ok(ex.ok, JSON.stringify(ex));
    let job; for (let i = 0; i < 600; i++) { job = h.api.exportJob(); if (job.status !== 'running') break; await new Promise((r) => setTimeout(r, 200)); }
    assert.equal(job.status, 'done', JSON.stringify(job));
    assert.equal(job.outW, 1080); assert.equal(job.outH, 1920);
    assert.ok(Math.abs(job.duration - 8) < 0.15, 'duration ' + job.duration);
    const ef = path.join(dir, 'export1.png');
    spawnSync(FF, ['-v', 'error', '-ss', '1.0', '-i', job.outPath, '-frames:v', '1', '-y', ef]);
    const d = meanDiff(ef, path.join(dir, 'cap.jpg'));
    assert.ok(d < 6, 'scrub frame matches the export frame (mean abs diff ' + d.toFixed(2) + ')');
    // loudness hit the target within 1 LU
    const lu = spawnSync(FF, ['-hide_banner', '-nostats', '-i', job.outPath, '-af', 'ebur128', '-f', 'null', '-'], { encoding: 'utf8' });
    const I = Number((String(lu.stderr).match(/I:\s+(-?[\d.]+) LUFS\s*\n\s*Threshold/g) || []).pop().match(/-?[\d.]+/)[0]);
    assert.ok(Math.abs(I - -16) < 1, 'integrated loudness ' + I);
  } finally { h.cleanup(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('captions: a silent clip between the others does not cost them their words', { skip: !HAVE_FF, timeout: 120000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'editor-silent-'));
  const asked = [];
  const h = harness({ analyse: async (f) => { asked.push(path.basename(f)); if (/silent.mp4$/.test(f)) throw new Error('This file has no sound'); return { words: [{ w: 'Hello', s: 0.2, e: 0.7 }] }; } });
  try {
    const a = synth(dir, 'a.mp4', 'testsrc2', '720x1280'), silent = path.join(dir, 'silent.mp4');
    spawnSync(FF, ['-v', 'error', '-f', 'lavfi', '-i', 'color=navy:s=320x240:d=1:r=30', '-pix_fmt', 'yuv420p', '-y', silent]);
    const p = await h.call('cc:editor:createFrom', { files: [a, silent] });
    const r = await h.call('cc:editor:transcribe', { id: p.project.id });
    assert.equal(r.words, 1, JSON.stringify(r)); assert.deepEqual(asked, ['a.mp4']);
    const q = await h.call('cc:editor:createFrom', { files: [silent] });
    const no = await h.call('cc:editor:transcribe', { id: q.project.id }).catch((e) => ({ ok: false, error: e.message }));
    assert.equal(no.ok, false); assert.match(no.error, /have no sound/);
  } finally { h.cleanup(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('text added at the playhead is in the picture on that very frame, also when the playhead rests between two', { skip: !HAVE_FF, timeout: 120000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'editor-textframe-'));
  const h = harness({});
  try {
    const p = (await h.call('cc:editor:createFrom', { files: [synth(dir, 'a.mp4', 'testsrc2', '720x1280')] })).project;
    const at = async (t, texts) => { const r = await h.call('cc:editor:frame', { ...p, texts }, t, 540); assert.ok(r.ok, r.error); return r.dataUrl; };
    const tx = (startSec, endSec) => [{ id: 't1', text: 'TITLE', startSec, endSec, x: 0.5, y: 0.5, size: 0.1, color: '#ffffff', box: false }];
    for (const t of [2.01, 2.067, 2]) assert.notEqual(await at(t, tx(t, 3)), await at(t, []), 'shown at ' + t);
    assert.equal(await at(3, tx(2, 3)), await at(3, []), 'gone on the frame it ends on, so the next text has that frame alone');
  } finally { h.cleanup(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('captions on a wide or square picture are as big as on a phone, in the middle and near the bottom', () => {
  const G2 = require('../editor-graph.cjs'), LC = require('../live-captions.cjs');
  const look = { size: 0.035, positionPct: 62, font: 'Anton' }, words = [{ w: 'Hello', s: 0.2, e: 0.7 }, { w: 'there', s: 0.8, e: 1.3 }];
  const draw = (W, H, own) => { const { captions: C, platform } = G2.captionShape(look, W, H, own); const ass = LC.assFor(LC.makeTrack({ words, C, W, H, platform, duration: 4 })); return { px: Number(/^Style: Cap,[^,]+,(\d+)/m.exec(ass)[1]), pos: /\\pos\((\d+),(\d+)\)/.exec(ass).slice(1).map(Number) }; };
  const tall = draw(1080, 1920), wide = draw(1920, 1080), square = draw(1080, 1080);
  assert.deepEqual(G2.captionShape(look, 1080, 1920).captions, look, 'a tall video is drawn as before');
  assert.ok(Math.abs(wide.px - tall.px) <= 1 && Math.abs(square.px - tall.px) <= 1, JSON.stringify([tall, wide, square]));
  assert.equal(wide.pos[0], 960); assert.ok(wide.pos[1] > 1080 * 0.8 && wide.pos[1] < 1080 * 0.92, 'y ' + wide.pos[1]); assert.equal(square.pos[0], 540);
  assert.equal(draw(1920, 1080, 30).pos[1], 324, 'a height picked for the project wins');
});

test('text the title font has no letters for is drawn in a Windows font that has them', { skip: !HAVE_FF || !fs.existsSync('C:/Windows/Fonts/msyhbd.ttc') || !fs.existsSync('C:/Windows/Fonts/seguiemj.ttf'), timeout: 120000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'editor-letters-'));
  const h = harness({});
  try {
    const p = (await h.call('cc:editor:createFrom', { files: [synth(dir, 'a.mp4', 'smptebars', '720x1280')] })).project;
    const at = async (text) => { const r = await h.call('cc:editor:frame', { ...p, texts: [{ id: 't', text, startSec: 0, endSec: 3, x: 0.5, y: 0.5, size: 0.1, color: '#ffffff', box: false }] }, 1, 540); assert.ok(r.ok, r.error); return r.dataUrl; };
    // An empty box looks the same for every missing letter, so two different texts would give one picture.
    assert.notEqual(await at('\u65e5\u672c'), await at('\u4e2d\u6587'));
    assert.notEqual(await at('Hi \ud83d\udd25'), await at('Hi \ud83d\ude02'));
  } finally { h.cleanup(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('regenerate one clip: waits for an empty ComfyUI queue, never cancels, keeps the old take, new take in the same slot', { skip: !HAVE_FF, timeout: 120000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'editor-regen-'));
  const comfyRoot = path.join(dir, 'comfy'); fs.mkdirSync(path.join(comfyRoot, 'output'), { recursive: true });
  const src = synth(dir, 'src.mp4', 'testsrc2', '720x1280', 6);
  synth(path.join(comfyRoot, 'output'), 'Editor_take_00001.mp4', 'smptebars', '480x832', 3);
  const calls = []; let queuePolls = 0;
  const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } });
  const fetchImpl = async (url, opts = {}) => {
    const u = String(url).replace(require('../comfy-address.cjs').BASE, ''); calls.push((opts.method || 'GET') + ' ' + u);
    if (u === '/queue') { queuePolls += 1; return json(queuePolls < 3 ? { queue_running: [[0, 'someone-else', {}, {}, { client_id: 'other-session' }]], queue_pending: [] } : { queue_running: [], queue_pending: [] }); }
    if (u === '/upload/image') return json({ name: 'cut.mp4', subfolder: 'fireplace-oneshot' });
    if (u === '/prompt') { const body = JSON.parse(opts.body); assert.ok(Object.values(body.prompt).some((n) => n.class_type === 'WanVaceToVideo'), 'Wan VACE graph'); return json({ prompt_id: 'p1' }); }
    if (u.startsWith('/history/p1')) return json({ p1: { status: { status_str: 'success' }, outputs: { 11: { gifs: [{ filename: 'Editor_take_00001.mp4', subfolder: '', type: 'output' }] } } } });
    return json({});
  };
  const core = require('../jobs-core.cjs').createJobsCore({});
  // vramFree null: the card cannot be read, so the VACE fp16 graph is used (the fp8 fallback is tests/editor-regen.test.cjs).
  const h = harness({ jobsCore: core, fetchImpl, queuePollMs: 50, P: { ...P, COMFY_ROOT: comfyRoot }, vramFree: async () => null });
  try {
    const cf = await h.call('cc:editor:createFrom', { files: [src] });
    const it = cf.project.items[0];
    await h.call('cc:editor:save', { ...cf.project, items: [{ ...it, start: 2, inSec: 1, outSec: 4 }] });
    const r = await h.call('cc:editor:regen', { projectId: cf.project.id, itemId: it.id, prompt: 'same shot at night' });
    assert.ok(r.ok, JSON.stringify(r));
    let j; for (let i = 0; i < 400; i++) { j = core.get(r.jobId); if (!['queued', 'running', 'waiting-gpu'].includes(j.status)) break; await new Promise((res) => setTimeout(res, 100)); }
    assert.equal(j.status, 'done', JSON.stringify(j));
    assert.ok(queuePolls >= 3, 'waited while the queue was busy');
    assert.ok(!calls.some((c) => /interrupt|DELETE|POST \/queue/.test(c)), 'never cancels anyone: ' + calls.join(', '));
    const after = (await h.call('cc:editor:open', cf.project.id)).project.items[0];
    assert.equal(after.start, 2, 'same slot');
    assert.ok(/take-/.test(after.source) && fs.existsSync(after.source), 'new take copied into the cache');
    assert.equal(after.takes.length, 1); assert.equal(after.takes[0].source, src); assert.deepEqual([after.takes[0].inSec, after.takes[0].outSec], [1, 4]);
    assert.ok(after.outSec - after.inSec <= 3 + 1e-6, 'never longer than the old slot');
    // Use this take swaps back, keeping both
    const back = await h.call('cc:editor:useTake', { projectId: cf.project.id, itemId: it.id, index: 0 });
    assert.equal(back.project.items[0].source, src); assert.equal(back.project.items[0].takes.length, 1);
  } finally { core.close(); h.cleanup(); fs.rmSync(dir, { recursive: true, force: true }); }
});
