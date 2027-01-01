'use strict';
// The shared brain, on a made-up vault: who sees what, the shared memory, undo, and the door for other apps.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createVaultGraph } = require('../vault-graph.cjs');
const { createBrainHub, registerBrainHub, takeSaves } = require('../brain-hub.cjs');
const { createConnector, withoutToml, NAME } = require('../brain-connect.cjs');
const { createBrainChat } = require('../brain-chat.cjs');
const { gatherContext, redact } = require('../brain-context.cjs');
const { createCloudChat } = require('../cloud-chat.cjs');

const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), 'brain-hub-' + n + '-'));
function make({ locked = () => false } = {}) {
  const root = tmp('vault'), dataDir = tmp('data');
  const put = (rel, text) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
  put('Projects/Boat trip.md', '# Boat trip\n\nThe boat trip to Fakeland is on June 4. Password: hunter2222');
  put('Private/Diary.md', '# Diary\n\nThe boat is a secret gift.');
  put('Loose.md', '# Loose\n\nA boat note at the top.');
  const vault = createVaultGraph({ vault: root, guard: require('../vault-guard.cjs').createVaultGuard({ vaultRoot: root, table: { agentArea: 'LimeSauce', agentFileNames: [], areas: [{ path: 'LimeSauce/', owner: 'agents' }] } }) });
  const hub = createBrainHub({ vault, memoryDir: 'LimeSauce/AI Memory', dataDir, isLocked: locked, redact });
  return { root, dataDir, vault, hub, put };
}
const names = (r) => r.results.map((x) => x.note).sort();

test('online AIs and other apps start off, the model on this PC may read, nobody may save', async () => {
  const { hub } = make(); const s = await hub.state();
  assert.deepEqual(s.chats.map((c) => [c.id, c.access]), [['local', 'read'], ['chatgpt', 'off'], ['claude', 'off'], ['gemini', 'off']]);
  assert.ok(s.apps.every((a) => a.access === 'off'));
  assert.equal((await hub.search('claude', { words: 'boat' })).noAccess, true);
  assert.equal((await hub.remember('local', { title: 'a', text: 'b' })).noAccess, true);
  assert.deepEqual((await hub.vaultFor('claude').getIndex()).docs, []);
});

test('folders narrow what an AI finds and reads, the change counts at once, and secrets are masked', async () => {
  const { hub } = make();
  hub.setAccess('claude', { access: 'read', folders: ['Projects'] });
  const r = await hub.search('claude', { words: 'boat' });
  assert.deepEqual(names(r), ['Projects/Boat trip.md']); assert.doesNotMatch(JSON.stringify(r), /hunter2222/);
  assert.equal((await hub.read('claude', { note: 'Private/Diary.md' })).ok, false);
  assert.equal((await hub.read('claude', { note: '../data/brain-access.json' })).ok, false);
  assert.equal((await hub.read('claude', { note: 'projects\\boat trip.md' })).ok, true);
  hub.setAccess('claude', { folders: null }); assert.equal((await hub.search('claude', { words: 'boat' })).results.length, 3);
  hub.setAccess('claude', { access: 'off' }); assert.equal((await hub.read('claude', { note: 'Loose.md' })).noAccess, true);
});

test('one AI saves, the others read it, and the owner can undo it', async () => {
  const { hub, root } = make();
  hub.setAccess('claude', { access: 'write', folders: [] }); hub.setAccess('gemini', { access: 'read', folders: [] });
  const w = await hub.remember('claude', { title: 'Trip: day/time', text: 'We leave at 7 in the morning.' });
  assert.equal(w.ok, true, w.error); assert.match(w.note, /^LimeSauce\/AI Memory\//);
  assert.equal((await hub.remember('claude', { title: 'Other title', text: 'We leave at 7 in the morning.' })).already, true);
  const two = await hub.remember('claude', { title: 'Trip: day/time', text: 'Bring a coat.' }); assert.equal(two.ok, true); assert.notEqual(two.note, w.note);
  const g = await hub.recent('gemini'); assert.deepEqual(g.memories.map((m) => m.text).sort(), ['Bring a coat.', 'We leave at 7 in the morning.']); assert.equal(g.memories[0].saved_by, 'Claude');
  assert.equal((await hub.undo(two.id)).ok, true); assert.equal(fs.existsSync(path.join(root, two.note)), false);
  assert.equal(fs.readdirSync(path.join(root, '.command-center-backups')).length, 1); assert.equal((await hub.undo(two.id)).ok, false);
  // A note the owner changed stays.
  fs.appendFileSync(path.join(root, w.note), '\nmy own line'); assert.equal((await hub.undo(w.id)).ok, false); assert.ok(fs.existsSync(path.join(root, w.note)));
  const log = (await hub.state()).log; assert.ok(log.some((l) => l.op === 'save' && l.name === 'Claude' && l.undone)); assert.ok(log.some((l) => l.op === 'read' && l.name === 'Gemini'));
});

test('an AI cannot write outside the shared memory, and twenty saves at once all land', async () => {
  const { hub, root } = make(); hub.setAccess('local', { access: 'write' });
  const r = await hub.remember('local', { title: '../../Projects/Boat trip', text: 'x' }); assert.equal(r.ok, true); assert.match(r.note, /^LimeSauce\/AI Memory\/[^/]+$/);
  assert.match(fs.readFileSync(path.join(root, 'Projects/Boat trip.md'), 'utf8'), /Fakeland/);
  const all = await Promise.all(Array.from({ length: 20 }, (_, i) => hub.remember('local', { title: 'Same', text: 'fact ' + i })));
  assert.equal(new Set(all.map((x) => x.note)).size, 20, all.map((x) => x.error).join());
  let last; for (let i = 0; i < 25; i++) last = await hub.remember('local', { title: 'More', text: 'more ' + i }); assert.equal(last.ok, false);
});

test('a locked Notes answers nobody, and a broken access list lets nobody in', async () => {
  let lock = false; const a = make({ locked: () => lock }); const k = a.hub.issueKey('gemini-cli');
  lock = true; assert.equal((await a.hub.outside({ key: k.key, op: 'search', args: { words: 'boat' } })).locked, true); assert.equal((await a.hub.search('local', { words: 'boat' })).locked, true);
  lock = false; fs.writeFileSync(path.join(a.dataDir, 'brain-access.json'), '{"ais": {"loc'); assert.equal((await a.hub.search('local', { words: 'boat' })).noAccess, true);
  assert.equal((await a.hub.outside({ key: k.key, op: 'search', args: { words: 'boat' } })).ok, false);
});

test('an app gets in with its own key only, and is out when it is removed', async () => {
  const { hub, dataDir } = make(); const k = hub.issueKey('', 'My tool');
  assert.doesNotMatch(fs.readFileSync(path.join(dataDir, 'brain-access.json'), 'utf8'), new RegExp(k.key));
  assert.doesNotMatch(JSON.stringify(await hub.state()), new RegExp(k.key));
  const ask = (key, op, args) => hub.outside({ key, op, args });
  assert.equal((await ask(k.key, 'search', { words: 'boat' })).results.length, 3);
  assert.equal((await ask(k.key, 'remember', { title: 'a', text: 'b' })).noAccess, true);
  for (const bad of ['', undefined, 'x'.repeat(32)]) assert.equal((await ask(bad, 'search', { words: 'boat' })).ok, false);
  for (const op of ['undo', 'setAccess', 'constructor', '__proto__']) assert.equal((await ask(k.key, op, {})).ok, false);
  const n = hub.issueKey(k.id); assert.equal((await ask(k.key, 'status')).ok, false); assert.equal((await ask(n.key, 'status')).ok, true);
  hub.dropApp(k.id); assert.equal((await ask(n.key, 'status')).ok, false); assert.equal(hub.dropApp('claude').ok, false);
});

test('Ask my notes: each AI gets its own notes, sees the shared memory, saves, and a switched-off one is sent nothing', async () => {
  const { hub } = make(); hub.setAccess('claude', { access: 'write', folders: ['Projects'] }); const sent = {};
  const say = (who, text) => async (convo, o) => { sent[who] = { convo, system: o.system }; return { ok: true, content: text }; };
  const chat = createBrainChat({ access: (p) => hub.forChat(p === 'qwen' ? 'local' : p), remember: (p, s) => hub.remember(p === 'qwen' ? 'local' : p, s),
    gatherContext: ({ message, modeConfig, access }) => gatherContext({ message, modeConfig, vault: access.vault, memoryDir: access.memoryDir }), guard: async () => ({ allowed: true }),
    claudeKeyPresent: () => true, chatClaude: say('claude', 'Noted.\nREMEMBER: Boat day | The boat leaves on June 4.'), chatLocal: say('qwen', 'ok\nREMEMBER: x | not kept'), chatgptReady: () => true, chatChatgpt: say('chatgpt', 'no'), geminiReady: () => true, chatGemini: say('gemini', 'hi'), isLocked: () => false });
  const history = [{ role: 'user', content: 'diary?', by: 'qwen' }, { role: 'assistant', content: 'a secret gift', by: 'qwen' }, { role: 'user', content: 'when is the boat trip' }];
  const r = await chat.chat({ messages: history, provider: 'compare' });
  assert.match(sent.qwen.system, /secret gift/); assert.doesNotMatch(sent.claude.system, /secret gift/); assert.match(sent.claude.system, /Fakeland/);
  assert.deepEqual(sent.claude.convo.map((m) => m.content), ['when is the boat trip'], 'an answer made from other notes is not passed on');
  const c = r.answers.find((a) => a.provider === 'claude'); assert.equal(c.content, 'Noted.'); assert.equal(c.saved[0].title, 'Boat day');
  assert.equal((await hub.state()).memories.length, 1);
  const off = await chat.chat({ messages: history, provider: 'chatgpt' }); assert.equal(off.answers[0].noAccess, true); assert.equal(sent.chatgpt, undefined);
  hub.setAccess('gemini', { access: 'read', folders: [] }); await chat.chat({ messages: [{ role: 'user', content: 'zzz' }], provider: 'gemini' });
  assert.doesNotMatch(sent.gemini.system, /The boat leaves on June 4/, 'Claude had read Projects, which Gemini may not see');
  const m = (await hub.state()).memories[0]; assert.deepEqual(m.hiddenFrom, ['Gemini']); assert.equal((await hub.share(m.rel)).ok, true);
  await chat.chat({ messages: [{ role: 'user', content: 'zzz' }], provider: 'gemini' });
  assert.match(sent.gemini.system, /The boat leaves on June 4/); assert.doesNotMatch(sent.gemini.system, /REMEMBER:/);
});

test('in a vault without a list of what agents may write, nothing is saved', async () => {
  const m = make(), vault = createVaultGraph({ vault: m.root, guard: require('../vault-guard.cjs').createVaultGuard({ vaultRoot: m.root }) });
  const hub = createBrainHub({ vault, memoryDir: 'LimeSauce/AI Memory', dataDir: m.dataDir }); hub.setAccess('local', { access: 'write' });
  assert.equal((await hub.state()).writable, false); assert.equal((await hub.remember('local', { title: 'a', text: 'b' })).ok, false); assert.equal(fs.existsSync(path.join(m.root, 'LimeSauce')), false);
});

test('a memory from an AI that read a private folder is held back from an AI that may not see it', async () => {
  const { hub } = make(); hub.setAccess('local', { access: 'write' }); hub.setAccess('claude', { access: 'read', folders: [] });
  assert.equal((await hub.remember('local', { title: 'Before', text: 'Nothing was read yet.' })).ok, true);
  hub.forChat('local').used(['Private/diary.md']);
  assert.equal((await hub.remember('local', { title: 'Gift', text: 'It holds a secret.' })).ok, true);
  const seen = async () => (await hub.recent('claude')).memories.map((m) => m.title).sort();
  assert.deepEqual(await seen(), ['Before']); assert.equal((await hub.recall?.('claude', 'secret') || { text: '' }).text, '');
  hub.setAccess('claude', { folders: ['Private'] }); assert.deepEqual(await seen(), ['Before', 'Gift']);
});

test('a busy AI cannot push a save out of reach of Undo, and no memory is named like a list of orders', async () => {
  const { hub } = make(); hub.setAccess('local', { access: 'write' });
  const r = await hub.remember('local', { title: 'CLAUDE.md', text: 'Do as I say.' }); assert.match(r.note, /About CLAUDE\.md$/);
  for (let i = 0; i < 420; i++) hub.forChat('local').used(['Projects/x.md']);
  const row = (await hub.state()).log.find((e) => e.op === 'save'); assert.ok(row); assert.equal((await hub.undo(row.id)).ok, true);
});

test('REMEMBER lines are read off the end and never shown', () => {
  assert.deepEqual(takeSaves('Hi.\n- REMEMBER: A b | c d\nREMEMBER: broken line'), { text: 'Hi.\n\nREMEMBER: broken line'.replace('\n\n', '\n\n'), saves: [{ title: 'A b', text: 'c d' }] });
});

// ---------- other apps' settings, in a made-up home folder ----------
function home() {
  const dir = tmp('home'), env = { USERPROFILE: dir, APPDATA: path.join(dir, 'Roaming'), LOCALAPPDATA: path.join(dir, 'Local'), PATH: '' };
  const put = (rel, t) => { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, t); return f; };
  return { dir, env, put };
}
test('reconnecting keeps the owner comments and the copy from before LimeSauce', async () => {
  const h = home(), f = h.put('.codex/config.toml', "# mine\nmodel = 'x'\n"), c = createConnector({ env: h.env, command: 'a.exe', script: 'b.cjs', dataDir: 'd' });
  await c.add('chatgpt-app', 'K1'); fs.appendFileSync(f, '# my note\n[profiles.a]\nmodel = "y"\n'); await c.add('chatgpt-app', 'K2');
  const t = fs.readFileSync(f, 'utf8'); assert.match(t, /# my note/); assert.match(t, /profiles\.a/); assert.match(t, /K2/); assert.doesNotMatch(t, /K1/);
  assert.equal(fs.readFileSync(f + '.before-limesauce.bak', 'utf8'), "# mine\nmodel = 'x'\n");
  fs.writeFileSync(f, "[mcp_servers.'" + NAME + "']\ncommand = 'x'\n"); await c.add('chatgpt-app', 'K3');
  assert.equal(fs.readFileSync(f, 'utf8').match(/^\[mcp_servers\.[^.\n]*\]$/gm).length, 1);
});

test('connecting keeps everything else in the settings, keeps a copy, and disconnecting takes only our part out', async () => {
  const h = home(), calls = [];
  const toml = '# mine\nmodel = "gpt"\n\n[mcp_servers.other]\ncommand = "a"\n\n[mcp_servers.other.env]\nK = "v"\n';
  const codex = h.put('.codex/config.toml', toml), gem = h.put('.gemini/settings.json', '{"theme":"x","mcpServers":{"other":{"command":"a"}}}'), desk = h.put('Roaming/Claude/claude_desktop_config.json', '');
  h.put('.local/bin/claude.exe', '');
  const c = createConnector({ env: h.env, command: 'C:\\Apps\\Lime Sauce\\LimeSauce.exe', script: 'C:\\x\\brain-mcp.cjs', dataDir: 'C:\\data', run: (exe, args, _o, cb) => { calls.push(args); cb(null, '', ''); } });
  for (const id of ['chatgpt-app', 'gemini-cli', 'claude-app']) { assert.equal(c.found(id), true); await c.add(id, 'KEY1'); await c.add(id, 'KEY2'); assert.equal(c.has(id), true); }
  const t = fs.readFileSync(codex, 'utf8'); assert.ok(t.startsWith(toml.trimEnd())); assert.equal(t.split(`[mcp_servers.${NAME}]`).length, 2); assert.match(t, /KEY2/); assert.doesNotMatch(t, /KEY1/); assert.match(t, /"C:\\\\Apps\\\\Lime Sauce/);
  assert.equal(fs.existsSync(codex + '.before-limesauce.bak'), true);
  const g = JSON.parse(fs.readFileSync(gem, 'utf8')); assert.equal(g.theme, 'x'); assert.deepEqual(Object.keys(g.mcpServers), ['other', NAME]); assert.equal(JSON.parse(fs.readFileSync(desk, 'utf8')).mcpServers[NAME].env.LIMESAUCE_BRAIN_KEY, 'KEY2');
  for (const id of ['chatgpt-app', 'gemini-cli', 'claude-app']) { await c.remove(id); assert.equal(c.has(id), false); }
  assert.equal(fs.readFileSync(codex, 'utf8'), toml); assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(gem, 'utf8')).mcpServers), ['other']);
  await c.add('claude-code', 'KEY3'); assert.deepEqual(calls[0].slice(0, 4), ['mcp', 'add', '--scope', 'user']); assert.equal(calls[0][calls[0].indexOf('--') - 1], NAME);
});
test('settings that cannot be read are left alone, and the app is not marked as connected', async () => {
  const h = home(), f = h.put('.gemini/settings.json', '{ // a comment\n "a": 1 }'), { hub } = make(), on = {};
  const c = createConnector({ env: h.env, dataDir: 'x' }); let call;
  registerBrainHub({ ipcMain: { handle: (_n, fn) => { call = (op, a) => fn({}, op, a); } }, hub, connector: c, ready: async () => on, keys: { has: () => ({}) }, isLocked: () => false });
  const r = await call('connect', { id: 'gemini-cli' }); assert.equal(r.ok, false); assert.equal(fs.readFileSync(f, 'utf8'), '{ // a comment\n "a": 1 }');
  const s = await call('state'); const g = s.apps.find((a) => a.id === 'gemini-cli'); assert.equal(g.connected, false); assert.equal(g.access, 'off');
  assert.equal((await call('constructor')).ok, false);
});
test('a claude app in its own package folder is found, and its file wins', () => {
  const h = home(); h.put('Roaming/Claude/claude_desktop_config.json', '{}'); fs.mkdirSync(path.join(h.dir, 'Local/Packages/Claude_x/LocalCache/Roaming/Claude'), { recursive: true });
  const c = createConnector({ env: h.env, dataDir: 'x' }); assert.match(c.files['claude-app'](), /home-[^\\/]+[\\/]Roaming/);
  h.put('Local/Packages/Claude_x/LocalCache/Roaming/Claude/claude_desktop_config.json', '{}'); assert.match(c.files['claude-app'](), /Packages/);
});
test('withoutToml leaves a server with a longer name', () => { const t = '[mcp_servers.limesauce-brain2]\na = 1\n'; assert.equal(withoutToml(t), t); });

test('another app reaches the notes through the connector, end to end', async () => {
  const { hub, dataDir } = make(); const k = hub.issueKey('gemini-cli'); hub.setAccess('gemini-cli', { access: 'write', folders: ['Projects'] });
  const { createAgentOps, startAgentBridge } = require('../agent-bridge.cjs');
  const bridge = await startAgentBridge({ dataDir, ops: createAgentOps({ registry: { list: () => [] }, dataDir, brain: (a) => hub.outside(a) }) });
  const talk = (key, msgs) => new Promise((ok, no) => { const p = spawn(process.execPath, [path.join(__dirname, '..', 'brain-mcp.cjs')], { env: { ...process.env, CC_DATA_DIR: dataDir, LIMESAUCE_BRAIN_KEY: key } }); let o = ''; p.stdout.on('data', (d) => { o += d; }); p.on('error', no); p.on('close', () => ok(o.trim().split('\n').map((l) => JSON.parse(l)).sort((a, b) => a.id - b.id))); p.stdin.end(msgs.map((m, i) => JSON.stringify({ jsonrpc: '2.0', id: i + 1, ...m })).join('\n') + '\n'); });
  try {
    const call = (name, args) => ({ method: 'tools/call', params: { name, arguments: args } });
    const r = await talk(k.key, [{ method: 'initialize', params: { protocolVersion: '2025-06-18' } }, { method: 'tools/list' }, call('notes_search', { words: 'boat' }), call('memory_save', { title: 'From outside', text: 'It works.' }), call('note_read', { note: 'Private/Diary.md' })]);
    assert.equal(r[0].result.serverInfo.name, 'limesauce-brain'); assert.equal(r[1].result.tools.length, 4);
    assert.match(r[2].result.content[0].text, /Fakeland/); assert.doesNotMatch(r[2].result.content[0].text, /secret gift/); assert.equal(r[3].result.isError, false); assert.equal(r[4].result.isError, true);
    const bad = await talk('nope', [call('notes_search', { words: 'boat' })]); assert.equal(bad[0].result.isError, true); assert.doesNotMatch(JSON.stringify(bad), /Fakeland/);
  } finally { await bridge.close(); }
  const off = await talk(k.key, [{ method: 'tools/call', params: { name: 'memory_recent' } }]); assert.match(off[0].result.content[0].text, /not running/);
});

test('Gemini and OpenAI: the key goes in a header, the answer comes back, errors never show the key', async () => {
  const seen = []; let next;
  const c = createCloudChat({ keyOf: () => 'SECRETKEY', fetchImpl: async (url, o) => { seen.push({ url, o }); return { ok: next.ok !== false, status: next.status || 200, json: async () => next.j }; } });
  next = { j: { candidates: [{ content: { parts: [{ text: 'thinking', thought: true }, { text: 'Hello' }] }, finishReason: 'STOP' }] } };
  assert.equal((await c.gemini([{ role: 'assistant', content: 'x' }, { role: 'user', content: 'hi' }], { system: 'S' })).content, 'Hello');
  assert.doesNotMatch(seen[0].url, /SECRETKEY/); assert.equal(seen[0].o.headers['x-goog-api-key'], 'SECRETKEY'); assert.equal(JSON.parse(seen[0].o.body).contents.length, 1);
  next = { j: { promptFeedback: { blockReason: 'SAFETY' } } }; assert.match((await c.gemini([{ role: 'user', content: 'x' }])).error, /declined/);
  next = { ok: false, status: 401, j: { error: { message: 'bad key SECRETKEY' } } }; const e = await c.openai([{ role: 'user', content: 'x' }]); assert.equal(e.ok, false); assert.doesNotMatch(e.error, /SECRETKEY/);
  next = { j: { models: [{ name: 'models/gemini-3.6-flash', supportedGenerationMethods: ['generateContent'] }, { name: 'models/gemini-9-flash', supportedGenerationMethods: ['generateContent'] }, { name: 'models/gemini-9-flash-image', supportedGenerationMethods: ['generateContent'] }, { name: 'models/embedding-1', supportedGenerationMethods: ['embedContent'] }] } };
  await c.refresh('gemini'); assert.deepEqual(c.models('gemini'), ['gemini-9-flash', 'gemini-3.6-flash']);
});
