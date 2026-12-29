'use strict';
require('./fixtures/mapped-vault.cjs');
// Prompt Enhancer templates, prompt library versioning and the Evolve job runner (GEPA mocked).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const PE = require('../prompt-enhancer.cjs');
const { createLibrary } = require('../prompt-library.cjs');
const { createEvolve, logEntry } = require('../prompt-evolve.cjs');
const { titleMessages, REFLECTION } = require('../prompt-evolve-eval.cjs');

const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), 'cc-pe-' + n + '-'));

test('every shipped template loads and has the fields the UI needs', () => {
  const t = PE.loadTemplates();
  const ids = t.map(x => x.id);
  for (const id of ['image-sdxl', 'image-flux', 'image-qwen', 'video-wan', 'video-ltx', 'video-h3', 'music', 'chat', 'agent', 'yt-title', 'yt-description', 'caption']) assert.ok(ids.includes(id), id);
  for (const x of t) {
    assert.ok(x.instructions.length > 40, x.id);
    assert.ok(x.send.length > 0, x.id + ' has Send to targets');
    assert.ok(!/\u2014/.test(JSON.stringify(x)), x.id + ' has no em dash');
  }
});

test('target detection: group words, then model family, else the group default', () => {
  const t = PE.loadTemplates();
  assert.equal(PE.detectTarget('realistic photo of a cabin fireplace', t), 'image-sdxl');
  assert.equal(PE.detectTarget('flux image of a neon sign that says OPEN', t), 'image-flux');
  assert.equal(PE.detectTarget('qwen-image poster with the words Jazz Night', t), 'image-qwen');
  assert.equal(PE.detectTarget('video of rain on a window', t), 'video-wan');
  assert.equal(PE.detectTarget('ltx clip of a sax player', t), 'video-ltx');
  assert.equal(PE.detectTarget('h3 video of the person in my photo smiling', t), 'video-h3');
  assert.equal(PE.detectTarget('slow jazz track with upright bass', t), 'music');
  assert.equal(PE.detectTarget('youtube title for my fireplace video', t), 'yt-title');
  assert.equal(PE.detectTarget('tiktok caption for this clip', t), 'caption');
  assert.equal(PE.detectTarget('agent task: monitor my comments every day', t), 'agent');
  assert.equal(PE.detectTarget('why do my videos stall at 200 views', t), 'chat');
});

test('vault rules read only the named sections, and missing notes are reported', () => {
  const v = tmp('vault');
  fs.mkdirSync(path.join(v, '6 Workflows'), { recursive: true });
  fs.writeFileSync(path.join(v, '6 Workflows', 'Rain Ambience Production.md'), '---\ntitle: x\n---\n# Rules\n\n## Music direction\n\nPiano only, no singing.\n\n## Visual constraints\n\nCamera locked. No birds.\n\n## Attempt history\n\nold stuff');
  const tpl = PE.loadTemplates().find(x => x.id === 'video-wan');
  const r = PE.vaultRules(tpl, 'fireplace loop video', v);
  assert.equal(r[0].note, 'Rain Ambience Production', 'the owner sees the name of the real note');
  assert.match(r[0].text, /Camera locked/);
  assert.doesNotMatch(r[0].text, /old stuff|singing/);
  assert.deepEqual(PE.vaultRules(tpl, 'a dog running on a beach', v), [], 'when-filter skips jazz rules for unrelated text');
  const miss = PE.vaultRules({ vault: [{ note: 'Nope Note' }] }, 'x', v);
  assert.equal(miss[0].missing, true);
  assert.deepEqual(PE.vaultRules(tpl, 'fireplace loop video', tmp('vault-empty')).map((x) => [x.note, x.missing]), [['Ambience Production', true], ['Ambience Production', true]]);
  // Only a whole word counts as the end of a name.
  const odd = tmp('vault-odd'); fs.writeFileSync(path.join(odd, 'XAmbience Production.md'), '## Visual constraints\n\nno');
  assert.equal(PE.vaultRules(tpl, 'fireplace loop video', odd)[0].missing, true);
});

test('enhance: JSON answer parsed, em dashes removed, model call injected', async () => {
  let seen;
  const en = PE.createEnhancer({ vaultRoot: null, chat: async (m, o) => { seen = { m, o }; return { ok: true, content: '```json\n{"prompt": "A stone cottage \u2014 warm firelight", "negative": "people, text", "changes": ["Added light \u2014 warm"]}\n```' }; } });
  const r = await en.enhance({ text: 'cozy cottage photo' });
  assert.equal(r.ok, true);
  assert.equal(r.target, 'image-sdxl');
  assert.equal(r.after, 'A stone cottage, warm firelight');
  assert.equal(r.negative, 'people, text');
  assert.deepEqual(r.changes, ['Added light, warm']);
  assert.match(seen.o.system, /No em dashes/);
  const again = await en.enhance({ text: 'cozy cottage photo', previous: r.after });
  assert.match(seen.m[0].content, /clearly different take/);
  assert.equal(seen.o.temperature, 0.9);
  const bad = PE.createEnhancer({ chat: async () => ({ ok: true, content: 'sorry' }) });
  assert.equal((await bad.enhance({ text: 'x' })).ok, false);
  assert.equal((await en.enhance({ text: '  ' })).ok, false);
  assert.ok(again.ok);
});

test('library: seeds, versions, dedupe, approve, current, remove', () => {
  const dir = tmp('lib');
  let t = Date.parse('2026-10-18T10:00:00Z');
  const lib = createLibrary({ dataDir: dir, now: () => (t += 1000), seeds: [{ id: 'fireplace-room', title: 'Room', target: 'image-sdxl', evaluator: 'fireplace-still', text: 'seed text' }] });
  assert.equal(lib.current('fireplace-room').text, 'seed text');
  const a = lib.save({ id: 'fireplace-room', text: 'better text', source: 'enhance' });
  assert.equal(a.version, 2);
  assert.equal(lib.current('fireplace-room').v, 1, 'a new version is not approved by itself');
  assert.equal(lib.save({ id: 'fireplace-room', text: 'better text' }).existed, true);
  lib.approve('fireplace-room', 2);
  assert.equal(lib.current('fireplace-room').text, 'better text');
  const n = lib.save({ title: 'My caption', target: 'caption', text: 'hook first' });
  assert.equal(n.prompt.id, 'my-caption');
  assert.equal(lib.current('my-caption').v, 1, 'the first version of a new prompt is current');
  const again = createLibrary({ dataDir: dir, seeds: [{ id: 'fireplace-room', title: 'Room', target: 'image-sdxl', text: 'seed text' }] });
  assert.equal(again.get('fireplace-room').versions.length, 2, 'persisted, seed not duplicated');
  assert.equal(again.remove('my-caption').ok, true);
  assert.equal(again.get('my-caption'), null);
  assert.equal(lib.save({ text: '' }).ok, false);
});

function fakeGepa(script) {
  // A child process stand-in that speaks the evolve.py protocol.
  return () => {
    const child = new EventEmitter();
    child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.pid = 0;
    let cfg = null; const replies = [];
    child.stdin.on('data', (d) => { for (const l of String(d).split('\n').filter(Boolean)) { const j = JSON.parse(l); if (!cfg) { cfg = j; script(child, cfg, replies).catch(e => child.stdout.write('@@' + JSON.stringify({ type: 'error', error: e.message }) + '\n')).finally(() => setTimeout(() => { child.stdout.end(); child.emit('close', 0); }, 5)); } else replies.push(j); } });
    return child;
  };
}
const send = (c, o) => c.stdout.write('@@' + JSON.stringify(o) + '\n');
const waitReply = async (replies, rid) => { for (let i = 0; i < 200; i++) { const r = replies.find(x => x.rid === rid); if (r) return r; await new Promise(r => setTimeout(r, 5)); } throw new Error('no reply'); };

test('evolve job: waits for the GPU, scores with the app scorer, leaderboard, approve, vault log', async () => {
  const dir = tmp('ev'); const vault = tmp('vault');
  const lib = createLibrary({ dataDir: dir, seeds: [{ id: 'yt-title-rules', title: 'Title rules', target: 'yt-title', evaluator: 'yt-title', text: 'seed rules' }] });
  let gpuCalls = 0;
  const scored = [];
  const evaluators = { 'yt-title': async (cand, ex) => { scored.push(cand); return { scores: ex.map(() => (cand === 'seed rules' ? 0.5 : 0.8)), outputs: ex.map(() => ({ titles: [] })), feedback: ex.map(() => 'ok') }; } };
  const spawnImpl = fakeGepa(async (c, cfg, replies) => {
    send(c, { type: 'start', budget: 10, gepa: 'mock' });
    send(c, { type: 'eval', rid: 1, candidate: cfg.seed, examples: cfg.examples }); await waitReply(replies, 1);
    send(c, { type: 'reflect', n: 1, ms: 5 });
    send(c, { type: 'eval', rid: 2, candidate: 'better rules', examples: cfg.examples.slice(0, 1) }); await waitReply(replies, 2);
    send(c, { type: 'eval', rid: 3, candidate: 'better rules', examples: cfg.examples }); await waitReply(replies, 3);
    send(c, { type: 'result', candidates: [cfg.seed, 'better rules'], scores: [0.5, 0.8], parents: [[], [0]], best: 1, metricCalls: 5, reflections: 1 });
  });
  let done;
  const finished = new Promise(r => { done = r; });
  const ev = createEvolve({
    dataDir: dir, library: lib, evaluators, defaultExamples: { 'yt-title': [{ brief: 'a' }, { brief: 'b' }] }, vaultRoot: vault, spawnImpl, pollMs: 5,
    gpuState: async () => ({ busy: ++gpuCalls < 3, reasons: ['ComfyUI has 1 job queued'] }),
    onChange: (jobs) => { if (['done', 'error'].includes(jobs[0].status)) done(jobs[0]); },
  });
  const s = ev.start({ promptId: 'yt-title-rules', candidates: 4 });
  assert.equal(s.ok, true);
  const job = await finished;
  assert.equal(job.status, 'done', job.error);
  assert.ok(gpuCalls >= 3, 'waited while the GPU was busy');
  assert.equal(job.baseline, 0.5);
  assert.equal(job.best.score, 0.8);
  assert.equal(job.best.text, 'better rules');
  assert.equal(job.leaderboard[0].text, 'better rules');
  assert.equal(job.evals, 5);
  assert.equal(lib.current('yt-title-rules').text, 'seed rules', 'nothing changes before approval');
  const ap = ev.approve(job.id);
  assert.equal(ap.ok, true);
  assert.equal(lib.current('yt-title-rules').text, 'better rules');
  const log = fs.readFileSync(path.join(vault, '6 Workflows', 'Prompt Evolution Log.md'), 'utf8');
  assert.match(log, /^---\ntitle: "Prompt Evolution Log"/);
  assert.match(log, /Baseline score: 0.500, best: 0.800/);
  assert.match(log, /\(approved\)/);
  assert.equal(ev.start({ promptId: 'nope' }).ok, false);
});

test('evolve job: Cancel is the only stop, and a prompt without a scorer is refused', async () => {
  const dir = tmp('ev2');
  const lib = createLibrary({ dataDir: dir, seeds: [{ id: 'p', title: 'P', target: 'caption', evaluator: 'caption', text: 'x' }, { id: 'q', title: 'Q', target: 'chat', text: 'y' }] });
  const killed = [];
  let child;
  const base = fakeGepa(async (c, cfg, replies) => { send(c, { type: 'eval', rid: 1, candidate: cfg.seed, examples: cfg.examples }); await waitReply(replies, 1); await new Promise(() => {}); });
  const spawnImpl = (cmd, args) => { if (cmd === 'taskkill') { killed.push(args); setTimeout(() => { child.stdout.end(); child.emit('close', 1); }, 5); return {}; } child = base(); child.pid = 4321; return child; };
  let resolveDone; const ended = new Promise(r => { resolveDone = r; });
  const ev = createEvolve({ dataDir: dir, library: lib, defaultExamples: { caption: [{ transcript: 't' }] }, spawnImpl, pollMs: 5,
    evaluators: { caption: async () => ({ scores: [0.4], outputs: [null], feedback: [''] }) },
    onChange: (jobs) => { if (['cancelled', 'error', 'done'].includes(jobs[0].status)) resolveDone(jobs[0]); } });
  assert.equal(ev.start({ promptId: 'q' }).ok, false);
  const s = ev.start({ promptId: 'p', candidates: 3 });
  for (let i = 0; i < 100 && !(ev.get(s.id).evals > 0); i++) await new Promise(r => setTimeout(r, 10));
  assert.equal(ev.get(s.id).status, 'running');
  assert.equal(ev.cancel(s.id).ok, true);
  const j = await ended;
  assert.equal(j.status, 'cancelled');
  assert.deepEqual(killed[0], ['/PID', '4321', '/T', '/F']);
});

test('reflection templates keep GEPA placeholders', () => {
  for (const t of Object.values(REFLECTION)) { assert.ok(t.includes('<curr_param>') && t.includes('<side_info>')); assert.ok(!/\u2014/.test(t)); }
});

test('helpers: title messages, log entry', () => {
  const m = titleMessages('RULES HERE', { brief: 'b', keywords: ['k1'] });
  assert.match(m[1].content, /Rules:\nRULES HERE/);
  assert.match(logEntry({ title: 'T', promptId: 'p', evaluator: 'e', status: 'done', candidates: 2, evals: 3, baseline: 0.1, best: { score: 0.2 }, leaderboard: [{ idx: 1, score: 0.2, text: 'b' }, { idx: 0, score: 0.1, text: 'a' }] }), /1\. 0\.200: b\n2\. 0\.100 \(baseline\): a/);
});
