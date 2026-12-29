'use strict';
// Removing an upscale also removes its own work folder, and nothing else.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createUpscaler } = require('../upscaler.cjs');
const { createJobsCore } = require('../jobs-core.cjs');

function env(t, ids, core = createJobsCore({})) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ups-remove-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const up = createUpscaler({ dataDir, comfyRoot: path.join(dataDir, 'comfy'), comfy: { submit() {}, wait() {} }, core, estimates: {} });
  fs.writeFileSync(up.jobsFile, JSON.stringify(ids.map((id) => ({ id, ts: 1, status: 'cancelled', engineJobId: 'e-' + id }))));
  const work = path.join(up.outDir, '_work');
  const put = (...p) => { const f = path.join(...p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'x'); return f; };
  return { dataDir, up, work, put };
}

test('remove deletes the work folder of that job only, and leaves results alone', (t) => {
  const e = env(t, ['ups-a', 'ups-b']);
  e.put(e.work, 'ups-a', 'c0000', 'f0.png'); const other = e.put(e.work, 'ups-b', 'c0000', 'f0.png'); const result = e.put(e.up.outDir, 'x-ups-a.png');
  assert.deepEqual(e.up.remove('ups-a'), { ok: true });
  assert.equal(fs.existsSync(path.join(e.work, 'ups-a')), false);
  assert.ok(fs.existsSync(other) && fs.existsSync(result));
  assert.deepEqual(e.up.remove('ups-gone'), { ok: true });
  assert.deepEqual(e.up.list().map((j) => j.id), ['ups-b']);
});

test('ids that point elsewhere delete nothing', (t) => {
  const bad = ['..', '.', '', '../keep', '..\\keep', 'ups-b/c0000'];
  const e = env(t, bad);
  const files = [e.put(e.up.outDir, 'keep', 'f.png'), e.put(e.work, 'ups-b', 'c0000', 'f.png'), e.put(e.up.outDir, 'r.png')];
  for (const id of [...bad, path.join(e.up.outDir, 'keep')]) { e.up.remove(id); assert.ok(files.every((f) => fs.existsSync(f)), JSON.stringify(id)); }
});

test('links are never followed out of the work folder', (t) => {
  const e = env(t, ['ups-link', 'ups-in']);
  const mine = e.put(e.dataDir, 'mine', 'photo.png'); const link = (at) => fs.symlinkSync(path.dirname(mine), at, 'junction');
  e.put(e.work, 'ups-in', 'f.png'); link(path.join(e.work, 'ups-link')); link(path.join(e.work, 'ups-in', 'sub'));
  e.up.remove('ups-link'); e.up.remove('ups-in');
  assert.ok(fs.existsSync(mine));
  assert.equal(fs.existsSync(path.join(e.work, 'ups-in')), false);

  const f = env(t, ['ups-a']); const far = f.put(f.dataDir, 'far', 'ups-a', 'f.png');
  fs.symlinkSync(path.join(f.dataDir, 'far'), f.work, 'junction');
  f.up.remove('ups-a');
  assert.ok(fs.existsSync(far), 'a _work that leads elsewhere is left alone');
});

test('a cancelled run that is still ending keeps its folder until it has ended', (t) => {
  let tell; let status = 'running';
  const core = { define() {}, onChange: (fn) => { tell = fn; }, get: (id) => ({ id, status }), remove: () => ({ ok: false, error: 'Cancel it first.' }) };
  const e = env(t, ['ups-a'], core); const f = e.put(e.work, 'ups-a', 'f.png');
  const say = () => tell([{ id: 'e-ups-a', kind: 'upscale:draft', status }]);
  e.up.remove('ups-a'); say();
  assert.ok(fs.existsSync(f));
  status = 'cancelled'; say();
  assert.equal(fs.existsSync(path.join(e.work, 'ups-a')), false);
});
