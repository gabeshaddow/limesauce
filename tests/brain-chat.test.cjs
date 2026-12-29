require('./fixtures/mapped-vault.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createBrainChat, loadModes, MODES_FILE } = require('../brain-chat.cjs');
const { providerBudgetGuard } = require('../provider-budget-guard.cjs');

test('shipped config/brain-modes.json loads the seven chat modes (with Studio IQ Coach), the hidden plan mode and shared rules', () => {
  const m = loadModes(MODES_FILE);
  assert.equal(m.ok, true, m.error);
  assert.deepEqual(m.modes.map(x => x.id), ['ask', 'ideas', 'collab', 'automate', 'faster', 'weekly', 'coach', 'plan']);
  assert.deepEqual(m.modes.filter(x => x.hidden).map(x => x.id), ['plan'], 'plan is used by Money, not shown in Brain chat');
  assert.match(m.modes.find(x => x.id === 'plan').system, /ONLY a JSON object/);
  assert.match(m.shared, /\[\[Note Name\]\]/);
  assert.match(m.shared, /Never claim you sent/);
  const all = fs.readFileSync(MODES_FILE, 'utf8');
  assert.equal(all.includes('\u2014'), false, 'no em dashes in prompts');
  const ideas = m.modes.find(x => x.id === 'ideas').system;
  for (const f of ['Assets:', 'Revenue:', 'Effort:', 'First step (under 30 min):', 'Confidence:']) assert.ok(ideas.includes(f), f);
  assert.match(m.modes.find(x => x.id === 'automate').system, /script-only/);
});

test('mode loader rejects bad files and invalid entries', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-modes-'));
  const f = path.join(dir, 'm.json');
  assert.equal(loadModes(path.join(dir, 'missing.json')).ok, false);
  fs.writeFileSync(f, '{not json');
  assert.equal(loadModes(f).ok, false);
  fs.writeFileSync(f, JSON.stringify({ shared: 's', modes: [{ id: 'Bad Id', system: 'x' }, { id: 'ok', system: '' }, { id: 'good', system: 'do it' }] }));
  const m = loadModes(f);
  assert.equal(m.ok, true);
  assert.deepEqual(m.modes.map(x => x.id), ['good']);
});

function harness({ budgets = { budgets: [] }, keyPresent = true, locked = false } = {}) {
  const calls = { claude: [], local: [], context: 0 };
  const pack = { text: 'SOURCE: 0 Home/Current Priorities.md\nship it', tokens: 10, budget: 6000, sources: ['0 Home/Current Priorities.md'], chunks: [{ id: 'priorities', label: 'Current Priorities', path: '0 Home/Current Priorities.md', paths: ['0 Home/Current Priorities.md'], tokens: 10 }], dropped: [] };
  const brain = createBrainChat({
    gatherContext: async () => { calls.context++; return pack; },
    guard: (p) => providerBudgetGuard(p, async () => budgets),
    claudeKeyPresent: () => keyPresent,
    chatClaude: async (m, o) => { calls.claude.push(o.system); return { ok: true, content: 'claude says', providerModel: 'claude-x' }; },
    chatLocal: async (m, o) => { calls.local.push(o.system); return { ok: true, content: 'qwen says', providerModel: 'qwen-x' }; },
    isLocked: () => locked, lockedReply: () => ({ ok: false, error: 'locked' }),
  });
  return { brain, calls };
}
const msg = [{ role: 'user', content: 'what now?' }];

test('compare sends the SAME context pack to both providers', async () => {
  const { brain, calls } = harness();
  const r = await brain.chat({ messages: msg, mode: 'ideas', provider: 'compare' });
  assert.equal(r.ok, true);
  assert.deepEqual(r.answers.map(a => a.provider), ['qwen', 'claude']);
  assert.equal(calls.context, 1);
  assert.equal(calls.claude[0], calls.local[0]);
  assert.match(calls.claude[0], /CONTEXT PACK/);
  assert.match(calls.claude[0], /Mode: Ideas/);
  assert.deepEqual(r.context.sources, ['0 Home/Current Priorities.md']);
});

test('budget guard refuses capped Claude before any upstream call; local still answers', async () => {
  const { brain, calls } = harness({ budgets: { budgets: [{ key: 'app', limit_usd: 5 }] } });
  const r = await brain.chat({ messages: msg, mode: 'ask', provider: 'compare' });
  const c = r.answers.find(a => a.provider === 'claude');
  assert.equal(c.ok, false); assert.equal(c.blocked, true); assert.match(c.error, /Nothing was sent/);
  assert.equal(calls.claude.length, 0);
  assert.equal(r.answers.find(a => a.provider === 'qwen').content, 'qwen says');
  const offline = harness({ budgets: null });
  const r2 = await offline.brain.chat({ messages: msg, provider: 'claude' });
  assert.equal(r2.ok, false); assert.equal(offline.calls.claude.length, 0);
});

test('no key and locked states never reach a provider', async () => {
  const nk = harness({ keyPresent: false });
  const r = await nk.brain.chat({ messages: msg, provider: 'claude' });
  assert.equal(r.answers[0].needsKey, true); assert.equal(nk.calls.claude.length, 0);
  const lk = harness({ locked: true });
  const r2 = await lk.brain.chat({ messages: msg, provider: 'qwen' });
  assert.equal(r2.locked, true); assert.equal(lk.calls.local.length + lk.calls.context, 0);
  const empty = harness();
  assert.equal((await empty.brain.chat({ messages: [] })).ok, false);
});

test('main.js wires cc:brain:chat through the guard and outside the cc:llm:chat test slice', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  const brainAt = src.indexOf("ipcMain.handle('cc:brain:chat'");
  const llmAt = src.indexOf("ipcMain.handle('cc:llm:chat'");
  assert.ok(brainAt > 0 && brainAt < llmAt, 'brain handler must sit before cc:llm:chat so the vm slice stays single-handler');
  assert.match(src, /guard:\s*\(p\)\s*=>\s*providerBudgetGuard\(p/);
});


test('ChatGPT is a third provider: same context pack, guard first, sign-in checked, never part of Compare', async () => {
  const sent = [];
  const pack = { text: 'SOURCE: a.md\nfact', tokens: 5, budget: 6000, sources: ['a.md'], chunks: [], dropped: [] };
  const make = ({ ready = true, budgets = { budgets: [] } } = {}) => createBrainChat({
    gatherContext: async () => pack,
    guard: (p) => providerBudgetGuard(p, async () => budgets),
    claudeKeyPresent: () => true,
    chatClaude: async () => ({ ok: true, content: 'claude says' }),
    chatLocal: async () => ({ ok: true, content: 'qwen says' }),
    chatgptReady: () => ready,
    chatChatgpt: async (m, o) => { sent.push(o.system); return { ok: true, content: 'gpt says' }; },
    isLocked: () => false, lockedReply: () => ({ ok: false, error: 'locked' }),
  });
  const r = await make().chat({ messages: msg, mode: 'ask', provider: 'chatgpt' });
  assert.equal(r.ok, true);
  assert.deepEqual(r.answers.map(a => [a.provider, a.content]), [['chatgpt', 'gpt says']]);
  assert.match(sent[0], /CONTEXT PACK/);
  // Not signed in: nothing is sent.
  sent.length = 0;
  const off = await make({ ready: false }).chat({ messages: msg, provider: 'chatgpt' });
  assert.equal(off.ok, false); assert.equal(off.answers[0].needsKey, true); assert.equal(sent.length, 0);
  // A spending cap refuses it before any upstream call.
  const capped = await make({ budgets: { budgets: [{ key: 'app', limit_usd: 5 }] } }).chat({ messages: msg, provider: 'chatgpt' });
  assert.equal(capped.answers[0].blocked, true); assert.equal(sent.length, 0);
  // Compare is still the local model next to Claude.
  const both = await make().chat({ messages: msg, provider: 'compare' });
  assert.deepEqual(both.answers.map(a => a.provider), ['qwen', 'claude']);
  // main.js wires the two ChatGPT functions.
  const src = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.match(src, /chatgptReady:\s*\(\)\s*=>/); assert.match(src, /async function chatChatgpt\(convo/);
});

test('the chat never tells anyone the old app name or a removed maker', () => {
  const cfg = loadModes(path.join(__dirname, '..', 'config', 'brain-modes.json'));
  const said = [cfg.shared, ...cfg.modes.map((m) => m.system)].join('\n');
  assert.doesNotMatch(said, /mission control|fireplace/i);
  assert.match(cfg.shared, /inside LimeSauce/);
});
