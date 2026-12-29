'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { createHermesAgents, parseModel, parseDescription } = require('../hermes-agents.cjs');

function home() {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-'));
  fs.writeFileSync(path.join(h, 'config.yaml'), 'x: 1\nmodel:\n  # comment\n  default: "Qwen-27B"\n  provider: "llamacpp"\n  base_url: http://127.0.0.1:18434/v1\nother:\n  default: nope\n');
  fs.mkdirSync(path.join(h, 'profiles', 'research'), { recursive: true });
  fs.writeFileSync(path.join(h, 'profiles', 'research', 'config.yaml'), 'model:\n  default: "gpt-x"\n  base_url: "https://api.example.com/v1"\n');
  fs.writeFileSync(path.join(h, 'profiles', 'research', 'profile.yaml'), "description: 'Research specialist: reads sources, and returns cited\n  findings.'\ndescription_auto: false\n");
  fs.mkdirSync(path.join(h, 'profiles', 'Bad Name!'), { recursive: true });
  const exe = path.join(h, 'hermes.exe'); fs.writeFileSync(exe, '');
  return { h, exe };
}

test('parseModel reads only the model block; parseDescription unfolds yaml', () => {
  assert.deepEqual(parseModel('model:\n  default: "A"\n  provider: p\n  base_url: http://localhost:1/v1\nnext:\n  default: B\n'), { model: 'A', provider: 'p', baseUrl: 'http://localhost:1/v1' });
  assert.equal(parseDescription("description: 'One two\n  three, it''s fine.'\nx: 1\n"), "One two three, it's fine.");
});

test('list: one agent per profile, local vs cloud, last result from state.db', async () => {
  const { h, exe } = home();
  const now = Date.now();
  const readDbs = async () => ({ default: { last: { ended_at: null, last_activity_at: now / 1000 - 30, title: 'idea run', last_activity_description: 'reading notes' }, done: { title: 'brief', ended_at: now / 1000 - 3600, end_reason: 'cron_complete' }, reply: 'All good.', today: 4 } });
  const a = createHermesAgents({ hermesHome: h, hermesExe: exe, dataDir: path.join(h, 'data'), readDbs, now: () => now });
  const r = await a.list();
  assert.equal(r.ok, true);
  assert.deepEqual(r.agents.map(x => x.id), ['default', 'research']);
  const [d, rs] = r.agents;
  assert.equal(d.local, true); assert.equal(d.model, 'Qwen-27B'); assert.equal(d.status, 'working'); assert.equal(d.now, 'reading notes');
  assert.equal(d.lastResult.reply, 'All good.'); assert.equal(d.sessionsToday, 4);
  assert.equal(rs.local, false); assert.equal(rs.description, 'Research specialist: reads sources, and returns cited findings.'); assert.equal(rs.status, 'idle'); assert.equal(rs.gateway, null);
  assert.equal((await createHermesAgents({ hermesHome: path.join(h, 'nope'), dataDir: h }).list()).ok, false);
});

test('send runs hermes -p <profile> -z <task>, one at a time per agent; cancel stops it', async () => {
  const { h, exe } = home();
  const calls = []; const kids = [];
  const spawnImpl = (cmd, args) => { const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.kill = () => setImmediate(() => c.emit('close', 1)); calls.push({ cmd, args }); kids.push(c); return c; };
  const changes = [];
  const a = createHermesAgents({ hermesHome: h, hermesExe: exe, dataDir: path.join(h, 'data'), spawnImpl, onChange: (t) => changes.push(t.length) });
  assert.equal((await a.send({ profile: 'nobody', text: 'x' })).ok, false);
  assert.equal((await a.send({ profile: 'research', text: '  ' })).ok, false);
  const s = (await a.send({ profile: 'research', text: 'Find three sources on X' }));
  assert.equal(s.ok, true);
  assert.deepEqual(calls[0].args, ['-p', 'research', '-z', 'Find three sources on X']);
  assert.ok(!calls[0].args.includes('--yolo'));
  assert.match((await a.send({ profile: 'research', text: 'again' })).error, /already working/);
  kids[0].stdout.emit('data', 'Here are the sources.'); kids[0].emit('close', 0);
  const t = a.tasks()[0];
  assert.equal(t.status, 'done'); assert.equal(t.output, 'Here are the sources.');
  const s2 = (await a.send({ profile: 'default', text: 'long job' }));
  assert.equal(a.cancel(s2.task.id).ok, true);
  await new Promise(r => setImmediate(r));
  assert.equal(a.tasks()[0].status, 'cancelled');
  assert.ok(changes.length >= 3);
  // tasks survive a restart; one left running is marked failed, not shown as still working
  fs.writeFileSync(path.join(h, 'data', 'agent-tasks.json'), JSON.stringify({ tasks: [{ id: 'z', profile: 'default', text: 't', status: 'running' }] }));
  const again = createHermesAgents({ hermesHome: h, hermesExe: exe, dataDir: path.join(h, 'data'), spawnImpl });
  assert.equal(again.tasks()[0].status, 'failed');
});

test('usage comes from state.db; a daily token cap stops Send a task, and clears', async () => {
  const { h, exe } = home();
  const usage = { today: { sessions: 3, input: 9000, output: 2000, cost: null }, week: { sessions: 10, input: 50000, output: 9000, cost: null } };
  const readDbs = async (pairs) => Object.fromEntries(pairs.map(([id]) => [id, { usage, today: 3 }]));
  fs.writeFileSync(path.join(h, 'state.db'), '');
  const calls = [];
  const spawnImpl = (cmd, args) => { const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.kill = () => setImmediate(() => c.emit('close', 1)); calls.push(args); return c; };
  const a = createHermesAgents({ hermesHome: h, hermesExe: exe, dataDir: path.join(h, 'data'), readDbs, spawnImpl });
  assert.equal(a.setCap({ profile: 'default', dailyTokens: 5 }).ok, false);
  assert.equal(a.setCap({ profile: 'default', dailyTokens: 10000 }).cap, 10000);
  const d = (await a.list()).agents[0];
  assert.deepEqual(d.usage, usage); assert.equal(d.cap, 10000); assert.equal(d.overCap, true);
  const r = await a.send({ profile: 'default', text: 'more' });
  assert.equal(r.ok, false); assert.match(r.error, /11,000 tokens today, over its cap of 10,000/);
  assert.equal(calls.length, 0);
  assert.equal(a.setCap({ profile: 'default', dailyTokens: null }).cap, null);
  const ok = await a.send({ profile: 'default', text: 'more' }); assert.equal(ok.ok, true); a.cancel(ok.task.id); await new Promise(r => setImmediate(r));
});

test('GPU minutes: a local agent gets the busy minutes while it wrote replies, a cloud agent gets none', async () => {
  const { h, exe } = home();
  const now = Date.now();
  const readDbs = async () => ({ default: { spans: [[now / 1000 - 600, now / 1000 - 60]] }, research: { spans: [[now / 1000 - 600, now / 1000 - 60]] } });
  const samples = { since: new Date(now - 3600000).toISOString(), list: [{ end: now - 120000, gap: 60000, busyMs: 60000 }, { end: now - 180000, gap: 60000, busyMs: 30000 }, { end: now - 10000, gap: 30000, busyMs: 60000 }] };
  const jobSpans = [{ who: '_agentJobs', start: now - 200000, end: now - 150000 }];
  const a = createHermesAgents({ hermesHome: h, hermesExe: exe, dataDir: path.join(h, 'data'), readDbs, now: () => now, gpu: () => ({ samples, jobSpans }) });
  const r = await a.list();
  const [d, rs] = r.agents;
  assert.equal(rs.gpu, null);
  // both minutes overlap the agent job, so each is split (0.5 + 0.25 each); the last sample is after the session ended
  assert.equal(d.gpu.week, 0.8);
  assert.equal(r.gpu.agentJobs.week, 0.8);
  assert.equal(r.gpu.none.week, 1);
  assert.ok(r.gpu.since);
});
