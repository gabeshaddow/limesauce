'use strict';
// Unit tests for hyperframes-render.cjs (fake CLI; the real render is in tests/hyperframes-proof.cjs).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { EventEmitter } = require('node:events');
const HF = require('../hyperframes-render.cjs');

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'hf-test-')); }

/** Fake CLI: prints progress lines, writes the -o file, exits 0 (or hangs until killed when hang=true). */
function fakeSpawn({ hang = false, fail = false, calls = [] } = {}) {
  return (exe, args, opts) => {
    calls.push({ exe, args, opts });
    const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.pid = 4242;
    const out = args[args.indexOf('-o') + 1];
    c.kill = () => setImmediate(() => c.emit('close', 1));
    setImmediate(() => {
      c.stdout.emit('data', '@hf-progress {"code":"compile","pct":5}\n');
      c.stdout.emit('data', '@hf-progress {"code":"capture","done":30,"total":60,"pct":40}\r@hf-progress {"code":"encode","done":60,"total":60,"pct":90}\n');
      if (hang) return;
      if (fail) { c.stderr.emit('data', 'Error: page crashed\n'); c.emit('close', 2); return; }
      fs.writeFileSync(out, 'mp4');
      c.emit('close', 0);
    });
    return c;
  };
}
const cli = { exe: 'node', pre: ['hf.mjs'], shell: false, via: 'test' };

test('parseProgress reads @hf-progress lines', () => {
  assert.deepStrictEqual(HF.parseProgress('@hf-progress {"code":"capture","done":3,"total":9,"pct":33}'), { code: 'capture', pct: 33, done: 3, total: 9 });
  assert.strictEqual(HF.parseProgress('[INFO] nothing'), null);
  assert.strictEqual(HF.stageWords({ code: 'capture', done: 3, total: 9 }), 'Drawing frames 3/9');
});

test('every shipped template builds a valid standalone composition with no network', () => {
  const ids = fs.readdirSync(HF.TEMPLATES_DIR).filter((f) => /^[a-z0-9-]+\.cjs$/.test(f)).map((f) => f.replace(/\.cjs$/, ''));
  assert.ok(ids.includes('title-card'));
  for (const id of ids) {
    const t = HF.loadTemplate(id);
    assert.ok(t.sample, `${id} exports a sample() for this test`);
    const dir = tmp();
    const s = t.sample();
    const meta = HF.buildProject({ template: id, data: s, dir });
    const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
    assert.match(html, /data-composition-id="[^"]+"/, id);
    assert.match(html, /window\.__timelines\["[^"]+"\] = tl/, id);
    assert.doesNotMatch(html, /https?:\/\/(cdn|fonts)\./, `${id} must not load from the network`);
    assert.doesNotMatch(html, /<template/, `${id} standalone root must not be wrapped`);
    assert.ok(fs.existsSync(path.join(dir, 'vendor', 'gsap.min.js')));
    assert.ok(meta.width > 0 && meta.height > 0 && meta.duration > 0, id);
    const id2 = /data-composition-id="([^"]+)"/.exec(html)[1];
    assert.ok(html.includes(`window.__timelines["${id2}"]`), `${id} timeline key matches the composition id`);
    for (const m of html.matchAll(/(?:src|url\()="?(assets\/[^")]+)/g)) assert.ok(fs.existsSync(path.join(dir, m[1])), `${id}: ${m[1]} copied`);
  }
});

test('renders a job: progress, partial -> final rename, probe, saved state', async () => {
  const dataDir = tmp(); const calls = []; const seen = [];
  const r = HF.createHyperframesRenderer({ dataDir, cli, spawn: fakeSpawn({ calls }), gpuBusy: async () => false, probe: async () => ({ duration: 3 }), onChange: (l) => seen.push(l[l.length - 1].status) });
  const out = path.join(dataDir, 'out', 'card.mp4');
  const job = await r.render({ template: 'title-card', data: { title: 'Hello there' }, out, owner: 'test' });
  assert.strictEqual(job.status, 'done');
  assert.ok(fs.existsSync(out) && !fs.existsSync(out.replace('.mp4', '.partial.mp4')));
  assert.deepStrictEqual(job.probe, { duration: 3 });
  assert.ok(seen.includes('running') && seen.includes('building'));
  const a = calls[0].args;
  assert.deepStrictEqual(a.slice(0, 2), ['hf.mjs', 'render']);
  assert.ok(a.includes('-o') && a[a.indexOf('-o') + 1].endsWith('card.partial.mp4'));
  const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'hyperframes-jobs.json'), 'utf8'));
  assert.strictEqual(saved.jobs[0].status, 'done');
});

test('same template + data + out reuses the finished file (no second render)', async () => {
  const dataDir = tmp(); const calls = [];
  const r = HF.createHyperframesRenderer({ dataDir, cli, spawn: fakeSpawn({ calls }), gpuBusy: async () => false });
  const out = path.join(dataDir, 'a.mp4');
  await r.render({ template: 'title-card', data: { title: 'X' }, out });
  const s = r.start({ template: 'title-card', data: { title: 'X' }, out });
  assert.ok(s.reused); await s.promise;
  assert.strictEqual(calls.length, 1);
  await r.render({ template: 'title-card', data: { title: 'Y' }, out });
  assert.strictEqual(calls.length, 2);
});

test('waits while ComfyUI has a queue and never touches it', async () => {
  const dataDir = tmp(); let polls = 0; const states = [];
  const r = HF.createHyperframesRenderer({ dataDir, cli, spawn: fakeSpawn(), gpuBusy: async () => ++polls < 3, sleep: async () => {}, onChange: (l) => states.push(l[l.length - 1].status) });
  const job = await r.render({ template: 'title-card', data: { title: 'Wait' }, out: path.join(dataDir, 'w.mp4') });
  assert.strictEqual(job.status, 'done');
  assert.ok(polls >= 3);
  assert.ok(states.includes('waiting-gpu'));
});

test('Cancel kills only the render tree and leaves no output', async () => {
  const dataDir = tmp(); const killed = [];
  let child;
  const sp = fakeSpawn({ hang: true });
  const r = HF.createHyperframesRenderer({ dataDir, cli, spawn: (...a) => (child = sp(...a)), gpuBusy: async () => false, kill: (pid, c) => { killed.push(pid); c.kill(); } });
  const out = path.join(dataDir, 'c.mp4');
  const s = r.start({ template: 'title-card', data: { title: 'Stop' }, out });
  await new Promise((res) => { const t = setInterval(() => { if (r.get(s.id).status === 'running' && child) { clearInterval(t); res(); } }, 5); });
  assert.ok(r.cancel(s.id).ok);
  await assert.rejects(s.promise, (e) => e.cancelled === true);
  assert.deepStrictEqual(killed, [4242]);
  assert.strictEqual(r.get(s.id).status, 'cancelled');
  assert.ok(!fs.existsSync(out));
});

test('a queued job can be cancelled before it starts; jobs run one at a time', async () => {
  const dataDir = tmp(); let active = 0, maxActive = 0;
  const sp = fakeSpawn();
  const r = HF.createHyperframesRenderer({ dataDir, cli, spawn: (...a) => { active++; maxActive = Math.max(maxActive, active); const c = sp(...a); c.on('close', () => active--); return c; }, gpuBusy: async () => false });
  const a = r.start({ template: 'title-card', data: { title: 'A' }, out: path.join(dataDir, 'a.mp4') });
  const b = r.start({ template: 'title-card', data: { title: 'B' }, out: path.join(dataDir, 'b.mp4') });
  const c = r.start({ template: 'title-card', data: { title: 'C' }, out: path.join(dataDir, 'c.mp4') });
  assert.ok(r.cancel(c.id).ok);
  const cr = assert.rejects(c.promise, (e) => e.cancelled);
  await a.promise; await b.promise; await cr;
  assert.strictEqual(maxActive, 1);
});

test('a render interrupted by an app restart resumes from its saved scenes', async () => {
  const dataDir = tmp();
  const r1 = HF.createHyperframesRenderer({ dataDir, cli, spawn: fakeSpawn({ hang: true }), gpuBusy: async () => false });
  const s = r1.start({ template: 'title-card', data: { title: 'Again' }, out: path.join(dataDir, 'r.mp4') });
  s.promise.catch(() => {});
  await new Promise((res) => { const t = setInterval(() => { if (r1.get(s.id).status === 'running') { clearInterval(t); res(); } }, 5); });
  // "restart": a new renderer reads the same jobs file
  const r2 = HF.createHyperframesRenderer({ dataDir, cli, spawn: fakeSpawn(), gpuBusy: async () => false });
  assert.strictEqual(r2.get(s.id).status, 'interrupted');
  const job = await r2.resume(s.id).promise;
  assert.strictEqual(job.status, 'done');
  assert.ok(fs.existsSync(path.join(dataDir, 'r.mp4')));
});

test('a failing render reports the CLI error', async () => {
  const dataDir = tmp();
  const r = HF.createHyperframesRenderer({ dataDir, cli, spawn: fakeSpawn({ fail: true }), gpuBusy: async () => false });
  await assert.rejects(r.render({ template: 'title-card', data: { title: 'F' }, out: path.join(dataDir, 'f.mp4') }), /exit 2.*page crashed/);
  assert.strictEqual(r.list()[0].status, 'error');
});

test('rejects bad input', () => {
  const r = HF.createHyperframesRenderer({ dataDir: tmp(), cli, spawn: fakeSpawn(), gpuBusy: async () => false });
  assert.strictEqual(r.start({ template: '../x', out: 'a.mp4' }).ok, false);
  assert.strictEqual(r.start({ template: 'title-card', out: 'a.mov' }).ok, false);
  assert.strictEqual(r.start({ template: 'nope', out: 'a.mp4' }).ok, false);
});
