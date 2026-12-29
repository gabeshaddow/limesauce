'use strict';
// Generic start() for config-defined local web apps (kept when the OpenDesign card was cut).
const test = require('node:test');
const assert = require('node:assert/strict');
const lt = require('../local-tools.cjs');

const item = {
  id: 'sample-app', label: 'Sample app', type: 'local-web', url: 'http://127.0.0.1:7456/', healthUrl: 'http://127.0.0.1:7456/api/health',
  cwd: 'C:/x', startArgv: ['C:/node.exe', 'C:/x/cli.js', '--port', '7456'], startEnv: { SAMPLE_FLAG: '1' }, startPathPrepend: ['C:/hermes/bin'],
};

test('the renderer never sees start commands, only canStart', () => {
  const p = lt.publicItem(item);
  assert.equal(p.canStart, true);
  assert.equal('startArgv' in p, false);
  assert.equal('startEnv' in p, false);
  assert.equal('startPathPrepend' in p, false);
  assert.equal(lt.publicItem({ id: 'x', url: 'http://127.0.0.1:1/' }).canStart, undefined);
});

test('start spawns without a console window, with the extra env and PATH, then waits for health', async () => {
  let spawned; let polls = 0;
  const r = await lt.start(item, {
    exists: () => true,
    spawn: (cmd, args, opts) => { spawned = { cmd, args, opts }; return { unref() {} } },
    fetch: async () => { polls++; return { ok: polls >= 3 } },
    pollMs: 1, waitMs: 2000,
  });
  assert.deepEqual(r, { ok: true, url: item.url, started: true });
  assert.equal(spawned.cmd, 'C:/node.exe');
  assert.deepEqual(spawned.args, ['C:/x/cli.js', '--port', '7456']);
  assert.ok(!spawned.opts.detached, 'detached would open a console window and outlive the app');
  assert.equal(spawned.opts.windowsHide, true);
  assert.equal(spawned.opts.cwd, 'C:/x');
  assert.equal(spawned.opts.env.SAMPLE_FLAG, '1');
  const pathKey = Object.keys(spawned.opts.env).find(k => k.toLowerCase() === 'path');
  assert.ok(spawned.opts.env[pathKey].startsWith('C:/hermes/bin'));
  assert.equal(polls, 3);
});

test('Stop ends only what Start started, with its whole process tree', async () => {
  const own = { ...item, id: 'stop-me' };
  assert.equal((await lt.stop('stop-me')).ok, false, 'never started here');
  await lt.start(own, { exists: () => true, spawn: () => ({ pid: 4242 }), fetch: async () => ({ ok: true }) });
  assert.equal(lt.publicItem(own).canStop, true);
  const killed = [];
  assert.deepEqual(await lt.stop('stop-me', { kill: async (pid) => { killed.push(pid); } }), { ok: true });
  assert.deepEqual(killed, [4242]);
  assert.equal(lt.publicItem(own).canStop, undefined);
});

test('start reports a missing binary and a service that never answers', async () => {
  assert.match((await lt.start(item, { exists: () => false })).error, /Not installed/);
  const r = await lt.start(item, { exists: () => true, spawn: () => ({ unref() {} }), fetch: async () => { throw new Error('refused') }, pollMs: 1, waitMs: 30 });
  assert.equal(r.ok, false);
  assert.match(r.error, /did not answer/);
});

test('shipped tool records hold plain words for any PC, not setup notes from one PC', async () => {
  const T = require('../local-tools.cjs');
  const all = await T.list();
  for (const id of ['scrapling', 'openshorts', 'youtube-pipeline', 'ai-thumbnail-pro', 'thumbgen-ais', 'postiz']) {
    const t = all.find((x) => x.id === id); assert.ok(t && t.description, id);
    for (const k of ['verification', 'launchCommand', 'status', 'restart']) assert.ok(!(k in t), id + ' still sends ' + k);
    assert.doesNotMatch(t.description + ' ' + (t.blocker || ''), /venv|wsl|docker|\/opt\/|\.env|API_KEY|docs\/|hermes|verified|127\.0|localhost|[\u2014\u2013]/i, id);
  }
  const r = await T.run('youtube-pipeline', '');
  assert.equal(r.ok, false); assert.equal(r.error, all.find((x) => x.id === 'youtube-pipeline').blocker);
});

test('a tool that cannot be opened says why in plain words', async () => {
  const records = () => [{ id: 'a', label: 'Sample app', url: 'http://127.0.0.1:9/' }, { id: 'b', label: 'Sample kit' }];
  assert.deepEqual(await lt.run('a', '', { records }), { ok: false, error: 'Sample app is not running. Start it on this PC, then try again.' });
  assert.deepEqual(await lt.run('b', '', { records }), { ok: false, error: 'Sample kit has no page of its own to open.' });
});

test('Xport Studio is looked for where the rest of the app looks for it', async () => {
  const exe = require('../paths.cjs').XPORT_EXE;
  const card = (await lt.list()).find((x) => x.id === 'xport');
  assert.equal(card.path, require('node:path').dirname(exe));
  assert.equal(card.installed, require('node:fs').existsSync(exe));
});
