'use strict';
// Capability registry: typed inputs, the central approval rule, and one source for chat + palette.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const C = require('../capabilities.cjs');

const ROOT = path.join(__dirname, '..');

test('the real capabilities.json loads and covers the existing tools', () => {
  const r = C.createRegistry();
  const ids = r.list().map((c) => c.id);
  for (const want of ['clips.findMoments', 'viral.edit', 'captions.burn', 'hyperframes.render', 'post.draft', 'siq.keywords', 'pack.titles', 'thumb.make', 'prompt.enhance']) assert.ok(ids.includes(want), want);
  assert.equal(new Set(ids).size, ids.length);
  // What a page runs is still there: a removed action must not stay on the list agents and templates read.
  const preload = fs.readFileSync(path.join(ROOT, 'preload.js'), 'utf8');
  const listed = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'capabilities.json'), 'utf8')).capabilities.filter((c) => c.bridge && c.id !== 'agent.job');
  for (const c of listed) assert.match(preload, new RegExp(`^  ${c.bridge}:`, 'm'), `${c.id} -> ${c.bridge}`);
});

test('inputs are typed: missing, wrong type and unknown names are refused before anything runs', async () => {
  const r = C.createRegistry();
  let ran = 0; r.register('clips.findMoments', async () => { ran += 1; return { ok: true }; });
  assert.match((await r.invoke('clips.findMoments', {})).error, /video is needed/);
  assert.match((await r.invoke('clips.findMoments', { video: 'https://youtu.be/x', count: 'four' })).error, /count should be number/);
  assert.match((await r.invoke('clips.findMoments', { video: 'https://youtu.be/x', nuke: true })).error, /nuke is not an input/);
  assert.equal(ran, 0);
  assert.equal((await r.invoke('clips.findMoments', { video: 'https://youtu.be/x', count: 4 }, { caller: 'chat' })).ok, true);
  assert.equal((await r.invoke('clips.findMoments', { video: 'C:/v.mp4' })).ok, true);
  assert.equal(ran, 2);
});

test('posting, uploading and spending never run without a click approval, from any caller', async () => {
  const r = C.createRegistry();
  let posted = 0; r.register('post.schedule', async () => { posted += 1; return { ok: true }; });
  const args = { drafts: ['d1'] };
  for (const caller of ['agent', 'recipe', 'chat', 'cron', 'mcp', 'palette', 'click']) {
    const res = await r.invoke('post.schedule', args, { caller });
    assert.equal(res.ok, false, caller); assert.equal(res.needsApproval, true); assert.match(res.error, /needs your OK/);
  }
  for (const caller of ['agent', 'recipe', 'chat', 'cron', 'mcp']) assert.equal(r.approve('post.schedule', args, { caller }).ok, false, caller);
  assert.equal(posted, 0);
  const { token } = r.approve('post.schedule', args, { caller: 'click' });
  assert.ok(token);
  assert.equal((await r.invoke('post.schedule', { drafts: ['d2'] }, { caller: 'agent', token })).ok, false, 'token is bound to the exact drafts');
  assert.equal((await r.invoke('post.schedule', args, { caller: 'agent', token })).ok, true, 'the approved call may run once');
  assert.equal((await r.invoke('post.schedule', args, { caller: 'agent', token })).ok, false, 'one use only');
  assert.equal(posted, 1);
  const up = await r.invoke('youtube.upload', { video: 'C:/v.mp4' }, { caller: 'recipe' });
  assert.equal(up.needsApproval, true); assert.match(up.error, /Nothing was uploaded/);
});

test('approvals expire after 10 minutes', async () => {
  let t = 1000; const r = C.createRegistry({ now: () => t });
  r.register('post.schedule', async () => ({ ok: true }));
  const { token } = r.approve('post.schedule', { drafts: ['a'] });
  t += 11 * 60 * 1000;
  assert.equal((await r.invoke('post.schedule', { drafts: ['a'] }, { token })).ok, false);
});

test('every capability with publish, upload, spend or message effects is gated, and none is a chat button', () => {
  const raw = C.load();
  for (const c of raw.capabilities) {
    const g = (c.effects || []).some((e) => C.GATED.includes(e));
    assert.equal(C.createRegistry().get(c.id).needsApproval, g, c.id);
    if (g) assert.equal(c.chat, undefined, c.id);
  }
  const bad = JSON.parse(JSON.stringify(raw));
  bad.capabilities.find((c) => c.id === 'post.schedule').chat = { kind: 'post', button: 'Post', value: 'x' };
  assert.match(C.validateList(bad).join(';'), /gated and cannot be a chat button/);
});

test('the Home chat action rule is built from the registry and the brain prompt uses it', () => {
  const rule = C.actionRule();
  assert.ok(!rule.includes('fireplace (value ='), 'the Fireplace maker is gone');
  for (const k of ['clips', 'studio', 'music', 'agent', 'page']) assert.ok(rule.includes(k + ' (value ='), k);
  const modes = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'brain-modes.json'), 'utf8'));
  assert.ok(modes.shared.includes('{ACTION_KINDS}'));
  const loaded = require('../brain-chat.cjs').loadModes();
  assert.ok(loaded.shared.includes(rule)); assert.ok(!loaded.shared.includes('{ACTION_KINDS}'));
});

test('the IPC runs Clips through the registry, refuses unknown ops, and the renderer cannot approve as an agent', async () => {
  const handlers = {};
  const calls = [];
  const clipsJobs = { start: (a) => { calls.push(a); return { ok: true, job: { id: 'j1', status: 'queued' }, promise: Promise.resolve() }; }, startFile: (a) => { calls.push(a); return { ok: true }; } };
  let locked = false;
  require('../workhorse-ipc.cjs').registerWorkhorseIpc({ ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, isLocked: () => locked, lockedReply: () => ({ ok: false, locked: true }), clipsJobs });
  const call = (...a) => handlers['cc:capabilities']({}, ...a);
  const r = await call('invoke', 'clips.findMoments', { video: 'https://youtu.be/abc', count: 3 }, { caller: 'chat' });
  assert.equal(r.ok, true); assert.equal(r.promise, undefined);
  assert.deepEqual(calls[0], { url: 'https://youtu.be/abc', settings: { clips: 3 } });
  assert.equal((await call('invoke', 'post.schedule', { drafts: ['a'] }, { caller: 'agent' })).needsApproval, true);
  assert.equal((await call('nope')).ok, false);
  assert.ok((await call('list')).capabilities.length >= 11);
  locked = true; assert.equal((await call('list')).locked, true);
});

test('cc:assets saveCopy: copies to the picked place, never over the original', async () => {
  const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wh-'));
  const vid = path.join(root, 'v.mp4'); fs.writeFileSync(vid, 'video-bytes');
  const { createAssets } = require('../assets-core.cjs');
  const assets = createAssets({ dataDir: root, sources: {}, exec: async () => '{}' });
  const va = assets.add(vid, { origin: 'Imports' });
  let pick = path.join(root, 'copy.mp4');
  const dialog = { showSaveDialog: async () => ({ canceled: !pick, filePath: pick }) };
  const handlers = {};
  require('../workhorse-ipc.cjs').registerWorkhorseIpc({ ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, isLocked: () => false, lockedReply: () => ({ ok: false, locked: true }), assets, dialog });
  const call = (...a) => handlers['cc:assets']({}, ...a);
  const r = await call('saveCopy', va.id);
  assert.equal(r.ok, true); assert.equal(fs.readFileSync(pick, 'utf8'), 'video-bytes'); assert.equal(fs.readFileSync(vid, 'utf8'), 'video-bytes');
  pick = vid; assert.match((await call('saveCopy', va.id)).error, /original/);
  pick = ''; assert.equal((await call('saveCopy', va.id)).cancelled, true);
  assert.equal((await call('saveCopy', 'nope')).ok, false);
});

test('cc:assets IPC: list, probe, dataUrl for images only, locked refused', async () => {
  const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wh-'));
  const img = path.join(root, 'still.png'); fs.writeFileSync(img, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  const vid = path.join(root, 'v.mp4'); fs.writeFileSync(vid, 'v');
  const { createAssets } = require('../assets-core.cjs');
  const assets = createAssets({ dataDir: root, sources: {}, exec: async () => JSON.stringify({ format: { duration: '5' }, streams: [] }) });
  const ia = assets.add(img, { origin: 'Imports' }); const va = assets.add(vid, { origin: 'Imports' });
  const handlers = {}; let locked = false;
  require('../workhorse-ipc.cjs').registerWorkhorseIpc({ ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, isLocked: () => locked, lockedReply: () => ({ ok: false, locked: true }), assets });
  const call = (...a) => handlers['cc:assets']({}, ...a);
  assert.equal((await call('list', { types: ['image'] })).assets.length, 1);
  assert.match((await call('dataUrl', ia.id)).url, /^data:image\/png;base64,/);
  assert.equal((await call('dataUrl', va.id)).ok, false);
  assert.equal((await call('probe', va.id)).probe.duration, 5);
  assert.equal((await call('browse', ['video'])).ok, false, 'no dialog in tests');
  locked = true; assert.equal((await call('list')).locked, true);
});

test('cc:assets trash: moves the file to the Recycle Bin through shell.trashItem, never a hard delete', async () => {
  const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wh-'));
  const vid = path.join(root, 'v.mp4'); fs.writeFileSync(vid, 'video-bytes');
  const { createAssets } = require('../assets-core.cjs');
  const assets = createAssets({ dataDir: root, sources: {}, exec: async () => '{}' });
  const va = assets.add(vid, { origin: 'Imports' });
  const trashed = [];
  const handlers = {};
  const reg = (shell) => require('../workhorse-ipc.cjs').registerWorkhorseIpc({ ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, isLocked: () => false, lockedReply: () => ({ ok: false, locked: true }), assets, shell });
  reg({ trashItem: async (p) => { trashed.push(p); } });
  const call = (...a) => handlers['cc:assets']({}, ...a);
  const r = await call('trash', va.id);
  assert.equal(r.ok, true);
  assert.deepEqual(trashed, [path.resolve(vid)]);
  assert.ok(fs.existsSync(vid), 'the module itself never unlinks the file');
  assert.equal((await call('trash', 'nope')).ok, false);
  reg(null);
  assert.match((await call('trash', va.id)).error, /Recycle Bin/);
});
