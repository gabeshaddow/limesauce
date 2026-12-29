'use strict';
// editor-ipc.test.cjs — drives the editor IPC handlers with Electron stubbed:
// project CRUD, media probe (real ffprobe), and a REAL end-to-end export through
// the cc:editor:export handler (tiny synthetic clip, no GPU, no ComfyUI).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const P = require('../paths.cjs');
const FF = path.join(P.FFMPEG_DIR || '', 'ffmpeg.exe');

function harness(paths = P) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'editor-ipc-'));
  const handlers = {};
  const sent = [];
  // Pushes go through the one event stream (cc:bus); unwrap them back to [topic, payload].
  const fakeWin = { isDestroyed: () => false, webContents: { send: (ch, d) => sent.push(ch === 'cc:bus' ? [d.topic, d.payload] : [ch, d]) } };
  require('../event-stream.cjs').attach(fakeWin);
  const stub = {
    ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } },
    dialog: { showOpenDialog: async () => ({ canceled: true }) },
    shell: { showItemInFolder: (p) => { sent.push(p); } },
    getWin: () => fakeWin,
    isLocked: () => false,
    lockedReply: () => ({ ok: false, locked: true }),
    P: paths,
    dataDir,
    exportRoot: path.join(dataDir, 'exports'),
  };
  const api = require('../editor-ipc.cjs').registerEditorIpc(stub);
  const call = (ch, ...args) => handlers[ch](null, ...args);
  return { dataDir, handlers, sent, api, call, cleanup: () => fs.rmSync(dataDir, { recursive: true, force: true }) };
}

test('project CRUD through the IPC handlers', async () => {
  const h = harness();
  try {
    const created = await h.call('cc:editor:create', { name: 'Test Edit' });
    assert.ok(created.ok, JSON.stringify(created));
    assert.equal(created.project.name, 'Test Edit');

    // add a clip (simulating the renderer calling save with clips)
    const saved = await h.call('cc:editor:save', { ...created.project, clips: [{ id: 'c1', source: 'C:/x/a.mp4', inSec: 0, outSec: 5, label: '' }] });
    assert.ok(saved.ok);
    assert.equal(saved.project.clips.length, 1);

    // sanitize drops clips without a source or with inverted ranges
    const saved2 = await h.call('cc:editor:save', { ...created.project, clips: [{ id: 'c1', source: '', inSec: 0, outSec: 5 }, { id: 'c2', source: 'C:/x/b.mp4', inSec: 4, outSec: 1 }] });
    assert.equal(saved2.project.clips.length, 0);

    const list = await h.call('cc:editor:list');
    assert.ok(list.ok);
    assert.equal(list.projects.length, 1);
    assert.equal(list.projects[0].name, 'Test Edit');

    const opened = await h.call('cc:editor:open', created.project.id);
    assert.ok(opened.ok);
    assert.equal(opened.project.clips.length, 0);

    const del = await h.call('cc:editor:delete', created.project.id);
    assert.ok(del.ok);
    const list2 = await h.call('cc:editor:list');
    assert.equal(list2.projects.length, 0);
  } finally { h.cleanup(); }
});

test('without the video helper a good file is not called damaged', async () => {
  const h = harness({ ...P, FFMPEG_DIR: path.join(os.tmpdir(), 'no-such-helper') });
  try {
    for (const files of [[__filename], [__filename, FF]]) {
      const r = await h.call('cc:editor:createFrom', { files });
      assert.equal(r.ok, false); assert.match(r.error, /free video and sound helper/); assert.doesNotMatch(r.error, /damaged/);
    }
  } finally { h.cleanup(); }
});

test('probe handler reads a real file with ffprobe', { skip: !fs.existsSync(FF) && 'no ffmpeg here' }, async () => {
  const h = harness();
  try {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'editor-ipc-probe-'));
    const src = path.join(dir, 'p.mp4');
    const r = spawnSync(FF, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=25:duration=1', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-an', src], { encoding: 'utf8' });
    assert.equal(r.status, 0, 'synth: ' + r.stderr);
    const res = await h.call('cc:editor:probe', src);
    assert.ok(res.ok, JSON.stringify(res));
    assert.equal(res.w, 320);
    assert.equal(res.h, 180);
    assert.equal(res.audio, false);
    const bad = await h.call('cc:editor:probe', 'C:/nope/missing.mp4');
    assert.equal(bad.ok, false);
    fs.rmSync(dir, { recursive: true, force: true });
  } finally { h.cleanup(); }
});

test('real export through cc:editor:export: two clips -> one mp4', { timeout: 180000, skip: !fs.existsSync(FF) && 'no ffmpeg here' }, async () => {
  const h = harness();
  try {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'editor-ipc-export-'));
    const src = path.join(dir, 'src.mp4');
    const r = spawnSync(FF, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=25:duration=2', '-f', 'lavfi', '-i', 'sine=frequency=220:duration=2', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', src], { encoding: 'utf8' });
    assert.equal(r.status, 0, 'synth: ' + r.stderr);

    const created = await h.call('cc:editor:create', { name: 'IPC Export Test', width: 480, height: 270, fps: 25 });
    await h.call('cc:editor:save', { ...created.project, clips: [
      { id: 'c1', source: src, inSec: 0, outSec: 1, label: 'a' },
      { id: 'c2', source: src, inSec: 1, outSec: 2, label: 'b' },
    ] });

    const started = await h.call('cc:editor:export', { id: created.project.id });
    assert.ok(started.ok, JSON.stringify(started));

    // wait for the export job to finish
    const t0 = Date.now();
    let job = h.api.exportJob();
    while (job && job.status === 'running' && Date.now() - t0 < 120000) {
      await new Promise((res) => setTimeout(res, 250));
      job = h.api.exportJob();
    }
    assert.ok(job, 'job exists');
    assert.equal(job.status, 'done', JSON.stringify(job));
    assert.ok(job.outPath && fs.existsSync(job.outPath), 'output exists: ' + job.outPath);
    assert.ok(job.outW === 480 && job.outH === 270, 'canvas applied: ' + job.outW + 'x' + job.outH);
    assert.ok(job.duration > 1.5 && job.duration < 2.4, 'duration ~2s: ' + job.duration);
    // progress events were pushed to the renderer
    assert.ok(h.sent.some((s) => Array.isArray(s) && s[0] === 'cc:editor:export' && s[1] && s[1].pct === 100), 'done event pushed');
  } finally { h.cleanup(); }
});

test('pictures in the editor: read, kept in the bin, shown on the monitor and exported for their full time', { timeout: 180000, skip: !fs.existsSync(FF) && 'no ffmpeg here' }, async () => {
  const h = harness();
  try {
    const files = [];
    // An odd size, a name with a percent sign (ffmpeg reads those as a pattern unless told not to) and all three endings.
    for (const [name, col] of [['red 100%.png', 'red'], ['green.jpg', 'green'], ['blue.webp', 'blue']]) {
      const f = path.join(h.dataDir, name);
      const r = spawnSync(FF, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=' + col + ':s=321x241', '-frames:v', '1', '-update', '1', f], { encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr); files.push(f);
    }
    const info = await h.call('cc:editor:probe', files[0]);
    assert.ok(info.ok && info.video && info.still && !info.audio && info.duration > 1, JSON.stringify(info));
    assert.ok(fs.existsSync((await h.call('cc:editor:poster', files[2])).poster), 'the bin shows the picture itself');
    assert.equal((await h.call('cc:editor:thumbs', files[1])).frames.length, 1);
    const made = await h.call('cc:editor:createFrom', { files });
    assert.ok(made.ok, JSON.stringify(made));
    const items = made.project.items.map((it, i) => ({ ...it, start: i, inSec: 0, outSec: 1 }));
    const saved = await h.call('cc:editor:save', { ...made.project, width: 320, height: 240, fps: 10, items, bin: files });
    assert.deepEqual(saved.project.bin, files, 'pictures stay in the bin after a save');
    // The middle picture is on screen in the middle of its second: mostly green.
    const fr = await h.call('cc:editor:frame', saved.project, 1.5, 240);
    assert.ok(fr.ok, JSON.stringify(fr).slice(0, 200));
    const raw = spawnSync(FF, ['-v', 'error', '-i', '-', '-vf', 'scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { input: Buffer.from(fr.dataUrl.split(',')[1], 'base64') }).stdout;
    assert.ok(raw[1] > raw[0] + 60 && raw[1] > raw[2] + 60, 'green, not ' + [...raw]);
    const st = await h.call('cc:editor:export', { id: saved.project.id });
    assert.ok(st.ok, JSON.stringify(st));
    let job = h.api.exportJob();
    for (let i = 0; i < 400 && job.status === 'running'; i++) { await new Promise((r) => setTimeout(r, 100)); job = h.api.exportJob(); }
    assert.equal(job.status, 'done', JSON.stringify(job));
    assert.ok(Math.abs(job.duration - 3) < 0.2, 'three pictures, one second each: ' + job.duration);
  } finally { h.cleanup(); }
});

test('files as people have them: a phone video filmed upright, a song with a cover, and one broken file', { skip: !fs.existsSync(FF) }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'editor-ipc-real-'));
  const h = harness();
  try {
    const run = (...a) => { const r = spawnSync(FF, ['-v', 'error', '-y', ...a], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); };
    const f = (n) => path.join(dir, n);
    run('-f', 'lavfi', '-i', 'testsrc=s=320x180:r=30:d=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', f('flat.mp4'));
    run('-display_rotation', '90', '-i', f('flat.mp4'), '-c', 'copy', f('phone.mp4'));
    run('-f', 'lavfi', '-i', 'color=red:s=300x300:d=1', '-frames:v', '1', f('cover.png'));
    run('-f', 'lavfi', '-i', 'sine=d=2', '-i', f('cover.png'), '-map', '0', '-map', '1', '-c:a', 'libmp3lame', '-c:v', 'mjpeg', '-disposition:v', 'attached_pic', f('song.mp3'));
    fs.writeFileSync(f('broken.mp4'), 'not a video');
    const r = await h.call('cc:editor:createFrom', { files: [f('broken.mp4'), f('phone.mp4'), f('song.mp3')] });
    assert.ok(r.ok, r.error);
    assert.deepEqual([r.project.width, r.project.height], [1080, 1920], 'an upright phone video makes an upright project');
    assert.deepEqual(r.project.items.map((i) => i.track), ['v1', 'a1'], 'a song with a cover picture is a song');
    assert.deepEqual(r.skipped, ['broken.mp4']);
    const bad = await h.call('cc:editor:createFrom', { files: [f('broken.mp4')] });
    assert.equal(bad.ok, false); assert.match(bad.error, /could not be read/);
  } finally { h.cleanup(); fs.rmSync(dir, { recursive: true, force: true }); }
});
