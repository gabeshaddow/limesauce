'use strict';
// Leftovers (d): MCP agent jobs accept a kitId. The real stdio MCP tool layer (mission-control-mcp.cjs) ->
// the real loopback agent bridge over HTTP (agent-bridge.cjs) -> the real capability registry -> the real
// recipes.normalize with a real brand kit store (kits-core.cjs). The job engine is a recorder.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRegistry, load } = require('../capabilities.cjs');
const { createAgentOps, startAgentBridge } = require('../agent-bridge.cjs');
const { createMcp, bridgeClient } = require('../mission-control-mcp.cjs');
const { createKits } = require('../kits-core.cjs');
const { createRecipes } = require('../recipes.cjs');

async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-kit-'));
  const kits = createKits({ dataDir: dir });
  kits.create({ name: 'Proof Account', kind: 'account' });
  kits.save('proof-account', { defaults: { postAccount: 'risingdaily', clipsStyle: 'music-promo' }, voice: { kokoro: 'am_adam' } });
  const started = [];
  const jobs = new Map();
  const core = {
    define() {}, list: () => [...jobs.values()], get: (id) => jobs.get(id) || null, retryPoints: () => [],
    start: (kind, input, o) => { const id = kind + '-' + (jobs.size + 1); started.push({ kind, input, priority: o.priority }); jobs.set(id, { id, kind, title: o.title, status: 'running', input, steps: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }); return { ok: true, id }; },
  };
  const recipes = createRecipes({ core, dataDir: dir, outRoot: dir, kits });
  const registry = createRegistry({ data: load() });
  // The same handler workhorse-ipc registers for recipe.run.
  registry.register('recipe.run', async ({ recipe, input }, ctx = {}) => { const r = recipes.start(String(recipe), input || {}, { priority: !ctx.caller || ctx.caller === 'click' ? 'high' : 'low' }); const { promise, ...rest } = r || {}; return rest; });
  const ops = createAgentOps({ registry, core, recipes, kits, dataDir: dir });
  const bridge = await startAgentBridge({ dataDir: dir, ops });
  const mcp = createMcp({ call: bridgeClient(dir), who: 'Proof agent' });
  const tool = async (name, args) => { const r = await mcp.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }); return JSON.parse(r.result.content[0].text); };
  return { dir, started, mcp, tool, bridge };
}

test('MCP cap_recipe_run with a kitId: the kit reaches the recipe and the job, jobs_list and job_status show it', async () => {
  const s = await setup();
  try {
    const list = await s.mcp.handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    const run = list.result.tools.find((t) => t.name === 'cap_recipe_run');
    assert.ok(run.inputSchema.properties.kitId, 'cap_recipe_run offers kitId');
    assert.ok(list.result.tools.some((t) => t.name === 'kits_list'));
    const kl = await s.tool('kits_list', {});
    assert.equal(kl.ok, true); assert.deepEqual(kl.kits.map((k) => k.id), ['proof-account']);

    const r = await s.tool('cap_recipe_run', { recipe: 'long-to-shorts', input: { video: 'https://example.com/v' }, kitId: 'proof-account' });
    assert.equal(r.ok, true, r.error); assert.equal(r.kitId, 'proof-account');
    const st = s.started[0];
    assert.equal(st.kind, 'recipe:long-to-shorts');
    assert.equal(st.input.kitId, 'proof-account', 'the job input records the kit');
    assert.equal(st.input.account, 'risingdaily', 'the kit filled the account');
    assert.equal(st.input.style, 'music-promo', 'the kit filled the clips style');
    assert.equal(st.priority, 'low', 'agent runs queue behind clicks');

    // Typed input still wins over the kit.
    const r2 = await s.tool('cap_recipe_run', { recipe: 'long-to-shorts', input: { video: 'https://example.com/w', account: 'samrivera' }, kitId: 'proof-account' });
    assert.equal(r2.ok, true); assert.equal(s.started[1].input.account, 'samrivera'); assert.equal(s.started[1].input.kitId, 'proof-account');

    const js = await s.tool('job_status', { id: r.id });
    assert.equal(js.job.kitId, 'proof-account'); assert.equal(js.job.startedByAgent, true);
    const jl = await s.tool('jobs_list', { kitId: 'proof-account' });
    assert.equal(jl.jobs.length, 2); assert.ok(jl.jobs.every((j) => j.kitId === 'proof-account'));
    const saved = JSON.parse(fs.readFileSync(path.join(s.dir, 'agent-jobs.json'), 'utf8'));
    assert.equal(saved.kits[r.id], 'proof-account');

    // An unknown kit is refused before anything starts.
    const bad = await s.tool('cap_recipe_run', { recipe: 'long-to-shorts', input: { video: 'https://example.com/x' }, kitId: 'gone' });
    assert.equal(bad.ok, false); assert.match(bad.error, /No person 'gone'/);
    assert.equal(s.started.length, 2);

    // Without a kit nothing changes.
    const plain = await s.tool('cap_recipe_run', { recipe: 'long-to-shorts', input: { video: 'https://example.com/y' } });
    assert.equal(plain.ok, true); assert.equal(s.started[2].input.kitId, undefined);
  } finally { await s.bridge.close(); }
});
