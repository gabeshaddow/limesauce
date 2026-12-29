'use strict';
// Health reading: no PowerShell, quick, and the graphics card is not asked over and over while it rests.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const H = require('../system-health.cjs');

test('a reading starts no PowerShell and gives real numbers', async () => {
  assert.ok(!/powershell/i.test(fs.readFileSync(path.join(__dirname, '..', 'system-health.cjs'), 'utf8')));
  let asked = 0;
  const runNvidia = async () => { asked++; return { err: null, stdout: 'Test Card, 3, 2048, 8192, 40, 20' }; };
  const t0 = Date.now();
  const r = await H.getHealth({ deps: { runNvidia } });
  assert.ok(Date.now() - t0 < 1500, 'quick');
  assert.equal(r.ok, true);
  assert.ok(r.cpu.usage >= 0 && r.cpu.usage <= 100, 'cpu ' + r.cpu.usage);
  assert.ok(r.ram.totalGB > 1 && r.ram.pct > 0 && r.ram.pct <= 100);
  assert.ok(r.disk.totalGB > 1 && r.disk.freeGB > 0 && /^[A-Z]:$/i.test(r.disk.drive));
  assert.ok(r.uptimeH > 0);
  assert.deepEqual([r.gpu.name, r.gpu.usage, r.gpu.vramPct], ['Test Card', 3, 25]);
  // A resting card is asked once a minute, a working one more often, a page with dials every few seconds.
  await H.readGpu(false, runNvidia); await H.readGpu(false, runNvidia);
  assert.equal(asked, 1);
  assert.equal(H.gpuTtl(false), 60000); assert.ok(H.gpuTtl(true) < 5000);
});

test('processor load is the busy share of the time between two readings', () => {
  assert.equal(H.cpuPct({ idle: 100, all: 200 }, { idle: 175, all: 300 }), 25);
  assert.equal(H.cpuPct({ idle: 1, all: 2 }, { idle: 1, all: 2 }), null);
});

test('one slow answer in the middle of a render does not hide the graphics card for ten minutes', async (t) => {
  delete require.cache[require.resolve('../system-health.cjs')];
  const G = require('../system-health.cjs');
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const good = { err: null, stdout: 'Test Card, 97, 8000, 8192, 70, 300' }, slow = { err: { killed: true, code: null }, stdout: '' };
  let answer = good;
  const ask = async () => answer;
  const read = async () => { t.mock.timers.tick(16000); await G.readGpu(false, ask); await new Promise((r) => setImmediate(r)); return G.readGpu(false, ask); };
  assert.equal(await read(), good);
  answer = slow;
  assert.equal(await read(), good, 'one miss keeps the last good reading');
  assert.equal(await read(), slow, 'a second miss in a row is told');
  assert.equal(G.gpuTtl(false), 15000);
  answer = good;
  assert.equal(await read(), good, 'back as soon as the card answers');
  answer = { err: { code: 'ENOENT' }, stdout: '' };
  await read(); await read();
  assert.equal(G.gpuTtl(true), 600000, 'no such program: not asked over and over');
});
