'use strict';
// Slice 8 Library: Outputs and the shared AssetPicker read ONE source (lib/library.ts loadOutputs ->
// cc.assets('list') -> assets-core). Version relationships come from the real assets-core index; scopes are
// filters of that index; offline/failed media never fall back to another picture; nothing deletes files.
// Owned scratch dir + fake window.cc only; no user data, network or GPU.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createAssets } = require('../assets-core.cjs');

const SRC = path.join(__dirname, '..', 'renderer2', 'src');
const read = (rel) => fs.readFileSync(path.join(SRC, rel), 'utf8');
let lib;
const calls = [];
test.before(async () => {
  globalThis.window = { cc: { assets: async (op, o) => { calls.push({ op, o }); return { ok: true, assets: [] }; } } };
  lib = await import(pathToFileURL(path.join(SRC, 'lib', 'library.ts')).href);
});
test.after(() => { delete globalThis.window; });

test('Library Outputs and the shared picker read the same assets-core source', async () => {
  calls.length = 0;
  await lib.loadOutputs({ limit: 500 });
  await lib.loadOutputs({ types: ['video'], limit: 200 });
  assert.deepEqual(calls.map(c => c.op), ['list', 'list'], 'both go through cc:assets list (assets-core)');
  assert.deepEqual(calls[1].o, { types: ['video'], limit: 200 });
  const outputs = read('views/LibraryOutputs.tsx'), picker = read('components/AssetPicker.tsx'), app = read('App.tsx');
  for (const [name, src] of [['LibraryOutputs', outputs], ['AssetPicker', picker]]) {
    assert.match(src, /import \{[^}]*\bloadOutputs\b[^}]*\} from '\.\.\/lib\/library'/, `${name} imports loadOutputs`);
    assert.ok(!/assetsApi\.list\(/.test(src), `${name} has no second list path`);
  }
  assert.match(app, /pane\('outputs', <LibraryOutputs \/>\)/, 'the Library Outputs section mounts the one view');
  assert.ok(!fs.existsSync(path.join(SRC, 'views', 'StudioAssets.tsx')), 'the old duplicate grid is gone (route id kept)');
  // main side: cc:assets is the assets-core index (workhorse-ipc).
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'workhorse-ipc.cjs'), 'utf8'), /createAssets|assets-core/);
});

test('versions and scopes come from the real index; clips link back to their long video', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'library-'));
  try {
    const long = path.join(dir, 'long.mp4'), clip = path.join(dir, 'clip-1.mp4'), still = path.join(dir, 'MissionControl_0001.png'), song = path.join(dir, 'MusicStudio_0001.mp3');
    for (const f of [long, clip, still, song]) fs.writeFileSync(f, 'x');
    const jobs = path.join(dir, 'clips-jobs.json');
    fs.writeFileSync(jobs, JSON.stringify([{ id: 'job1', source: { kind: 'file', path: long }, clips: [{ file: clip, title: 'Best moment', score: 80 }] }]));
    const assets = createAssets({ dataDir: path.join(dir, 'data'), sources: { clipsJobsFile: jobs, comfyOutput: dir } });
    const list = assets.list({ limit: 50 });
    const c = list.find(a => a.file.endsWith('clip-1.mp4')), l = list.find(a => a.file.endsWith('long.mp4'));
    const v = lib.versionsOf(c, list);
    assert.deepEqual(v.originals.map(o => o.id), [l.id], 'clip made from the long video');
    assert.deepEqual(lib.versionsOf(l, list).derived.map(d => d.id), [c.id], 'long video lists its clip');
    // A parent no longer indexed stays visible as a reference.
    assert.deepEqual(lib.versionsOf({ ...c, parents: ['https://youtu.be/abc'] }, list).originals, [{ ref: 'https://youtu.be/abc' }]);
    // Scopes are filtered views of the SAME records (identity), not a second store.
    const clipsView = lib.filterOutputs(list, { scope: 'clips' });
    assert.ok(clipsView.length >= 1 && clipsView.every(a => list.includes(a) && a.origin === 'Clips'));
    assert.ok(lib.filterOutputs(list, { scope: 'music' }).every(a => a.type === 'audio' || a.origin === 'Music'));
    assert.ok(lib.filterOutputs(list, { scope: 'studio' }).some(a => a.file.endsWith('MissionControl_0001.png')));
    assert.equal(lib.filterOutputs(list, { favorite: true }).length, 0, 'favorites are a filter on tags, nothing invented');
    // Nothing in the index or Library deletes files.
    for (const f of [long, clip, still, song]) assert.ok(fs.existsSync(f));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('offline: local media renders; uncached or failed media says unavailable and is never replaced', () => {
  assert.deepEqual(lib.mediaState({ url: 'file:///C:/x/a.png', type: 'image' }, false), { kind: 'show', url: 'file:///C:/x/a.png' });
  assert.equal(lib.mediaState({ url: 'http://127.0.0.1:37840/m/abc', type: 'video' }, false).kind, 'show');
  const remote = lib.mediaState({ url: 'https://image.civitai.com/x.jpg', type: 'image' }, false);
  assert.equal(remote.kind, 'unavailable'); assert.match(remote.reason, /not on this computer/);
  const failed = lib.mediaState({ url: 'file:///C:/x/a.png', type: 'image' }, true);
  assert.equal(failed.kind, 'unavailable'); assert.ok(!('url' in failed), 'no substitute picture');
  for (const rel of ['lib/library.ts', 'views/LibraryOutputs.tsx']) {
    const src = read(rel);
    assert.ok(!/\bfetch\(/.test(src), `${rel} makes no network call`);
    assert.ok(!/unlink|rmSync|\bdelete\b\(|'remove'|"remove"/.test(src), `${rel} never deletes`);
  }
});

test('one inspector: Send to, Attach to project, Show in folder, Save a copy; Send to lists pages that take the file', () => {
  const video = { id: 'a_1', type: 'video', file: 'C:/x/v.mp4', url: 'file:///C:/x/v.mp4' };
  const acts = lib.inspectorActions(video, { local: true, projects: 2 });
  assert.deepEqual(acts.map(a => a.id), ['use', 'post', 'attach', 'show', 'export']);
  assert.ok(acts.every(a => a.enabled));
  const ids = lib.tasksFor(video).map(c => c.id);
  for (const want of ['clips.findMoments', 'upscale.media', 'thumb.make']) assert.ok(ids.includes(want), want);
  for (const gated of ['post.schedule', 'youtube.upload', 'post.draft']) assert.ok(!ids.includes(gated), `${gated} is not offered from Library`);
  // Sounds can be sent too. A file no page takes gets an honest disabled reason, not a fake button.
  const audio = lib.inspectorActions({ ...video, type: 'audio', file: 'C:/x/s.mp3' }, { local: true, projects: 0 });
  assert.equal(audio.find(a => a.id === 'use').enabled, true);
  assert.equal(audio.find(a => a.id === 'use').label, 'Send to');
  const odd = lib.inspectorActions({ ...video, type: 'audio', file: 'C:/x/s.mid' }, { local: true, projects: 0 });
  assert.equal(odd.find(a => a.id === 'use').enabled, false);
  assert.equal(audio.find(a => a.id === 'post'), undefined, 'Post takes videos and pictures');
  assert.equal(lib.inspectorActions({ ...video, type: 'image', file: 'C:/x/p.png' }, { local: true, projects: 0 }).find(a => a.id === 'post').enabled, true);
  // Save a copy really saves one: it opens the system dialog instead of only showing the folder.
  assert.match(read('views/LibraryOutputs.tsx'), /x\.id === 'export'\) \{\s*const r = await assetsApi\.saveCopy\(a\.id\)/);
  assert.match(odd.find(a => a.id === 'use').reason, /No tool here takes this file/);
  assert.equal(audio.find(a => a.id === 'attach').enabled, false);
  const away = lib.inspectorActions(video, { local: false, projects: 1 });
  assert.equal(away.find(a => a.id === 'show').enabled, false);
  assert.equal(away.find(a => a.id === 'post').enabled, false);
  assert.equal(away.find(a => a.id === 'use').enabled, false);
  assert.doesNotMatch(read('views/LibraryOutputs.tsx') + read('components/ResultCard.tsx'), /Pick this file there/, 'the file goes along, nobody has to pick it again');
  // Send to Post only fills Post's picked list: no draft, approve or schedule call here.
  assert.match(read('views/LibraryOutputs.tsx'), /x\.id === 'post'\) \{ sendFileTo\('post', a\.file\)/);
  // The inspector is beside the grid, not a modal over a modal.
  assert.ok(!/aria-modal/.test(read('views/LibraryOutputs.tsx')));
});

test('Knowledge keeps read/search/edit; diagnostics moved to Control > Health', () => {
  const mem = read('views/MemoryWorkspace.tsx'), agents = read('views/Agents.tsx');
  assert.ok(!/view === 'status'/.test(mem), 'no Status view inside Knowledge');
  assert.match(mem, /detail: 'health'/);
  assert.match(mem, /memoryWrite/, 'guarded edit path retained');
  assert.match(agents, /<ObsidianDiagnostics compact \/>/);
});
