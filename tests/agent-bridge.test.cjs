'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRegistry, load } = require('../capabilities.cjs');
const { createEvents } = require('../events-core.cjs');
const { createAgentOps, startAgentBridge, attachAgentBridge } = require('../agent-bridge.cjs');
const { createMcp, bridgeClient, capabilityTools, dataDirFromEnv } = require('../mission-control-mcp.cjs');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mcbridge-'));
// The real registry plus two test-only capabilities for the effects no real capability has yet (spend, message).
function data() {
  const raw = load();
  return { ...raw, capabilities: [...raw.capabilities,
    { id: 'test.spend', label: 'Buy credits', says: 'Spends money.', inputs: [{ name: 'usd', type: 'number', required: true }], output: 'text', effects: ['spend'] },
    { id: 'test.message', label: 'Email a client', says: 'Sends a message.', inputs: [{ name: 'to', type: 'text', required: true }], output: 'text', effects: ['message'] }] };
}
function fakeCore() {
  const jobs = new Map();
  return {
    jobs,
    start: (kind, input, { title }) => { const id = 'recipe:' + kind + '-' + jobs.size; jobs.set(id, { id, kind, title, status: 'running', steps: [{ name: 'make', label: 'Make the video', state: 'running', detail: 'Waiting for the GPU' }], createdAt: new Date().toISOString() }); return { ok: true, id }; },
    list: () => [...jobs.values()], get: (id) => jobs.get(id) || null,
    cancel: (id) => { const j = jobs.get(id); j.status = 'cancelled'; return { ok: true }; },
    retryPoints: () => ['make'], retryFrom: (id, s) => ({ ok: true, id, step: s, promise: Promise.resolve() }),
  };
}

async function setup({ locked = false } = {}) {
  const dir = tmp();
  const bus = createEvents({ dataDir: dir });
  const registry = createRegistry({ data: data() });
  const core = fakeCore();
  registry.register('recipe.run', async ({ recipe, input }) => core.start(recipe, input, { title: 'Fireplace video: ' + (input.oneshotId || recipe) }));
  // Handlers exist for the gated ones too: proof that the registry, not a missing handler, stops them.
  const ran = [];
  for (const id of ['post.schedule', 'youtube.upload', 'test.spend', 'test.message']) registry.register(id, async () => { ran.push(id); return { ok: true }; });
  const workhorse = { capabilities: registry, assets: { list: () => [{ id: 'a_1', file: 'C:/v/teaser-1.mp4', type: 'video', kind: 'teaser', title: 'Teaser 1' }], get: () => null }, projects: null, recipes: { list: () => [], estimate: async () => ({ ok: true, minutes: 5 }), reviews: () => [] } };
  const { ops, started } = attachAgentBridge({ dataDir: dir, workhorse, core, bus, isLocked: () => locked });
  const b = await started;
  const mcp = createMcp({ call: bridgeClient(dir), who: 'Test agent', caps: data() });
  const tool = async (name, args) => { const r = await mcp.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }); return { isError: r.result.isError, body: JSON.parse(r.result.content[0].text) }; };
  return { dir, bus, core, ran, mcp, tool, b, ops };
}

test('tools: one per capability plus jobs, assets, projects and Needs me; no tool can approve', async () => {
  const caps = load();
  const mcp = createMcp({ call: async () => ({ ok: true }) });
  const r = await mcp.handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  const names = r.result.tools.map((t) => t.name);
  for (const c of caps.capabilities.filter((c) => c.id !== 'page.open')) assert.ok(names.includes('cap_' + c.id.replace('.', '_')), c.id);
  for (const n of ['jobs_list', 'job_status', 'job_cancel', 'job_retry', 'assets_search', 'projects_list', 'project_get', 'project_create', 'project_attach', 'needs_me', 'recipes_list', 'recipe_estimate']) assert.ok(names.includes(n), n);
  assert.ok(!names.some((n) => /approve/i.test(n)));
  const post = r.result.tools.find((t) => t.name === 'cap_post_schedule');
  assert.match(post.description, /Waiting for you/);
  // The list is named as a place, so an agent never reads 'you' as itself.
  for (const n of ['cap_post_schedule', 'job_cancel', 'needs_me']) assert.match(r.result.tools.find((t) => t.name === n).description, /the owner's list in LimeSauce \(Activity, Waiting for you\)/, n);
  assert.equal(capabilityTools(caps).find((t) => t.capability === 'recipe.run').inputSchema.required.join(), 'recipe');
  assert.equal(dataDirFromEnv({ CC_DATA_DIR: '${MC_DATA_DIR}', APPDATA: 'C:/A' }).replace(/\\/g, '/'), 'C:/A/CommandCenter');
  assert.equal(dataDirFromEnv({ CC_DATA_DIR: 'D:/x' }), 'D:/x');
});

test('over MCP an agent starts a recipe and reads its status; post, upload, spend and message only land in Needs me', async () => {
  const s = await setup();
  try {
    const start = await s.tool('cap_recipe_run', { recipe: 'fireplace-video', input: { oneshotId: 'fo-mvdyllad' } });
    assert.equal(start.isError, false);
    const st = await s.tool('job_status', { id: start.body.id });
    assert.equal(st.body.job.status, 'running');
    assert.equal(st.body.job.steps[0].detail, 'Waiting for the GPU');
    assert.equal(st.body.job.startedByAgent, true);
    for (const [name, args, word] of [['cap_post_schedule', { drafts: ['post-1'] }, 'posted'], ['cap_youtube_upload', { video: 'C:/v/a.mp4' }, 'uploaded'], ['cap_test_spend', { usd: 5 }, 'spent'], ['cap_test_message', { to: 'client@example.com' }, 'sent']]) {
      const r = await s.tool(name, args);
      assert.equal(r.isError, true, name);
      assert.equal(r.body.needsApproval, true, name);
      assert.equal(r.body.queued, true, name);
      assert.match(r.body.error, new RegExp('Waiting for you; nothing was ' + word), name);
    }
    assert.deepEqual(s.ran, [], 'no gated handler ever ran');
    const offers = s.bus.list().filter((o) => o.type === 'agent.request');
    assert.equal(offers.length, 4);
    assert.ok(offers.every((o) => o.action.kind === 'page'), 'the button only opens a page');
    assert.match(offers.find((o) => /schedule/i.test(o.title)).title, /^Test agent asks:/);
    const needs = await s.tool('needs_me', {});
    assert.equal(needs.body.offers.length, 4);
    // Asking again with the same arguments does not stack a second card.
    await s.tool('cap_post_schedule', { drafts: ['post-1'] });
    assert.equal(s.bus.list().filter((o) => o.type === 'agent.request').length, 4);
    // Cancel: an agent may stop its own job, never the owner's.
    s.core.jobs.set('fireplace:fo-1', { id: 'fireplace:fo-1', kind: 'fireplace', title: 'The owner\'s render', status: 'running', steps: [] });
    const c1 = await s.tool('job_cancel', { id: 'fireplace:fo-1' });
    assert.equal(c1.body.needsApproval, true);
    assert.equal(s.core.jobs.get('fireplace:fo-1').status, 'running');
    const c2 = await s.tool('job_cancel', { id: start.body.id });
    assert.equal(c2.body.ok, true);
    const rt = await s.tool('job_retry', { id: start.body.id });
    assert.equal(rt.body.ok, true); assert.equal(rt.body.step, 'make');
    assert.equal((await s.tool('assets_search', { q: 'teaser' })).body.assets[0].id, 'a_1');
  } finally { await s.b.close(); }
});

test('locked app answers nothing; a bad token is refused; no bridge file says the app is not running', async () => {
  const s = await setup({ locked: true });
  try {
    const r = await s.tool('jobs_list', {});
    assert.equal(r.body.locked, true);
    const b = JSON.parse(fs.readFileSync(path.join(s.dir, 'agent-bridge.json'), 'utf8'));
    const bad = await fetch(`http://127.0.0.1:${b.port}/call/jobs`, { method: 'POST', headers: { 'x-mc-token': 'x'.repeat(b.token.length) }, body: '{}' });
    assert.equal(bad.status, 401);
  } finally { await s.b.close(); }
  assert.ok(!fs.existsSync(path.join(s.dir, 'agent-bridge.json')), 'the bridge file goes away on close');
  const r = await bridgeClient(s.dir)('jobs', {});
  assert.match(r.error, /not running/);
});
