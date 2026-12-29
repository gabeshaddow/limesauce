'use strict';
// cc:media:path (Send to): the disk path behind a result link, only inside the media folders.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { idFor } = require('../output-index.cjs');

test('cc:media:path finds result links and media files, and refuses everything else', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'media-path-'));
  try {
    const comfy = path.join(dir, 'comfy'), out = path.join(comfy, 'output'), sub = path.join(out, 'video');
    fs.mkdirSync(sub, { recursive: true });
    const pic = path.join(out, 'a b.png'), vid = path.join(sub, 'v.mp4'), away = path.join(dir, 'secret.png');
    for (const f of [pic, vid, away]) fs.writeFileSync(f, 'x');
    const handlers = {}; let locked = false;
    require('../media-ipc.cjs').registerMediaIpc({ ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, dialog: null, shell: null, getWin: () => null, isLocked: () => locked, lockedReply: () => ({ ok: false, locked: true }),
      P: { COMFY_ROOT: comfy, FFMPEG_DIR: dir, HERMES_HOME: dir, MODELS_ROOT: path.join(dir, 'models') } });
    const ask = (ref) => handlers['cc:media:path']({}, ref);
    assert.deepEqual(await ask('http://127.0.0.1:8188/view?filename=v.mp4&subfolder=video&type=output'), { ok: true, path: vid });
    assert.deepEqual(await ask(`http://127.0.0.1:37840/output-${idFor(vid)}.mp4`), { ok: true, path: vid });
    assert.deepEqual(await ask(pic), { ok: true, path: pic });
    for (const bad of [away, 'http://127.0.0.1:8188/view?filename=v.mp4&subfolder=../../..', 'http://127.0.0.1:37840/output-00000000000000000000.png', path.join(out, 'gone.png'), '']) {
      const r = await ask(bad); assert.equal(r.ok, false, bad); assert.equal(r.path, undefined); assert.match(r.error, /not on this PC/);
    }
    locked = true;
    assert.deepEqual(await ask(pic), { ok: false, locked: true });
    assert.match(fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8'), /mediaPath: \(ref\) => ipcRenderer\.invoke\('cc:media:path', ref\)/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Library "Attach to project" really puts the file in the project', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'attach-'));
  try {
    const { createProjects } = require('../projects-core.cjs');
    const clip = path.join(dir, 'My clip.mp4'); fs.writeFileSync(clip, 'x');
    const projects = createProjects({ dataDir: path.join(dir, 'data') });
    const handlers = {};
    require('../workhorse-ipc.cjs').registerWorkhorseIpc({ ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, isLocked: () => false, lockedReply: () => ({ ok: false, locked: true }), assets: { get: () => null }, projects });
    globalThis.window = { cc: { projects: (op, ...a) => handlers['cc:projects']({}, op, ...a) } };
    const { projectsApi } = await import('../renderer2/src/lib/projects.ts');
    const made = await projectsApi.create('A song', 'song');
    assert.equal(made.ok, true);
    assert.equal((await projectsApi.attachAsset(made.project.id, { file: clip })).ok, true);
    const got = (await projectsApi.get(made.project.id)).project;
    assert.deepEqual(got.assets.map((a) => [a.title, a.type]), [['My clip', 'video']]);
  } finally { delete globalThis.window; fs.rmSync(dir, { recursive: true, force: true }); }
});
