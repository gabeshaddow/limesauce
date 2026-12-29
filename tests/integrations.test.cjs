// Integrations checks — pure node, no electron, no network. fetch, fs probes,
// process exec and the vault diag are all mocked.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createIntegrations, envKeyNames } = require('../integrations.cjs');
const COMFY = require('../comfy-address.cjs');
const COMFY_STATS = COMFY.BASE + '/system_stats';

const SECRET_VALUES = ['sk-ant-FAKE-anthropic-value-123', 'sk-FAKE-openai-value-456', 'discord-bot-FAKE-token-789', 'llama-FAKE-key-000', 'codex-FAKE-access-token'];

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-int-'));
  const hermes = path.join(root, 'hermes');
  const cfg = path.join(root, 'config');
  const data = path.join(root, 'data');
  fs.mkdirSync(path.join(hermes, 'cron'), { recursive: true });
  fs.mkdirSync(path.join(hermes, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(hermes, 'runtimes', 'llamacpp'), { recursive: true });
  fs.mkdirSync(cfg, { recursive: true });
  fs.writeFileSync(path.join(hermes, '.env'), [
    '# comment', 'ANTHROPIC_API_KEY=' + SECRET_VALUES[0], 'export OPENAI_API_KEY="' + SECRET_VALUES[1] + '"', 'DISCORD_BOT_TOKEN=' + SECRET_VALUES[2], 'OBSIDIAN_VAULT_PATH=C:/nowhere', '',
  ].join('\n'));
  fs.writeFileSync(path.join(hermes, 'gateway_state.json'), JSON.stringify({ gateway_state: 'running', platforms: { discord: { state: 'connected' } } }));
  fs.writeFileSync(path.join(hermes, 'auth.json'), JSON.stringify({ active_provider: null, providers: { 'openai-codex': { tokens: { access_token: SECRET_VALUES[4] } } }, credential_pool: { 'openai-codex': [{ id: 1 }] } }));
  fs.writeFileSync(path.join(hermes, 'cron', 'jobs.json'), JSON.stringify({ jobs: [{ id: 'a', name: 'x', enabled: true }, { id: 'b', name: 'y', enabled: false }] }));
  fs.writeFileSync(path.join(hermes, 'runtimes', 'llamacpp', 'server.json'), JSON.stringify({ api_key: SECRET_VALUES[3], base_url: 'http://127.0.0.1:18434/v1' }));
  const hermesExe = path.join(hermes, 'hermes.exe');
  fs.writeFileSync(hermesExe, 'bin');
  fs.writeFileSync(path.join(cfg, 'llama-key.txt'), SECRET_VALUES[3] + '\n');
  return { root, hermes, cfg, data, hermesExe };
}

function okJson(body, status = 200, headers = {}) {
  return { status, ok: status >= 200 && status < 300, headers: { get: (k) => headers[k.toLowerCase()] || null }, json: async () => body };
}

function mockFetch(routes) {
  return async (url, init) => {
    const u = String(url);
    for (const [prefix, handler] of Object.entries(routes)) {
      if (u.startsWith(prefix)) return handler(u, init);
    }
    throw new Error('ECONNREFUSED ' + u);
  };
}

const happyRoutes = {
  'http://127.0.0.1:18434/v1/models': (u, init) => (init && init.headers && init.headers.Authorization === 'Bearer ' + SECRET_VALUES[3]) ? okJson({ data: [{ id: 'Qwen-27B' }] }) : okJson({ error: 'unauthorized' }, 401),
  [COMFY_STATS]: () => okJson({ system: { comfyui_version: '0.38.0', argv: [require('../paths.cjs').COMFY_ROOT + '/main.py'] }, devices: [{ name: 'cuda:0 RTX 5090' }] }),
};

function make(f, over = {}) {
  const t = 1_000_000;
  const ports = over.ports || {};
  return createIntegrations({
    hermesHome: f.hermes, hermesExe: f.hermesExe, configDir: f.cfg, dataDir: f.data,
    env: { PATH: '', LOCALAPPDATA: f.root, ...(over.env || {}) },
    fetch: over.fetch || mockFetch(happyRoutes),
    probePort: async (port) => !!ports[port],
    execFile: over.execFile || (async () => ({ ok: true, code: 0, stdout: 'Logged in to github.com account someone (keyring)\nToken scopes: repo', stderr: '', error: null })),
    vaultDiag: over.vaultDiag || (async () => ({ ok: true, exists: true, noteCount: 12, vaultName: 'Notes', vaultPath: 'C:/vault' })),
    xportExe: path.join(f.root, 'Xport Studio.exe'), xportRoot: f.root, nexoraRoot: path.join(f.root, 'nexora'), facelessApps: path.join(f.root, 'apps'),
    now: over.now || (() => t), timeoutMs: over.timeoutMs || 2000, cacheMs: over.cacheMs,
  });
}

test('envKeyNames returns names only, never values', () => {
  const f = fixture();
  const r = envKeyNames(path.join(f.hermes, '.env'), fs);
  assert.equal(r.present, true);
  assert.deepEqual(r.names, ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'DISCORD_BOT_TOKEN', 'OBSIDIAN_VAULT_PATH']);
  for (const v of SECRET_VALUES) assert.ok(!JSON.stringify(r).includes(v));
  assert.deepEqual(envKeyNames(path.join(f.hermes, 'missing.env'), fs), { present: false, names: [] });
});

test('checkAll maps every service to the record shape with the expected status', async () => {
  const f = fixture();
  const i = make(f, { ports: { 7741: false, 3080: false } });
  const rs = await i.checkAll();
  const by = Object.fromEntries(rs.map(r => [r.id, r]));
  assert.deepEqual(Object.keys(by).sort(), ['claude', 'codex', 'comfyui', 'composio', 'discord', 'faceless', 'hermes', 'llama', 'obsidian', 'openai', 'postiz']);
  for (const r of rs) {
    assert.ok(['connected', 'disconnected', 'needs_auth', 'error', 'unknown'].includes(r.status), r.id);
    assert.ok(Array.isArray(r.capabilities) && Array.isArray(r.missing), r.id);
    assert.equal(typeof r.configComplete, 'boolean', r.id);
    assert.ok(typeof r.lastVerified === 'string' && !isNaN(Date.parse(r.lastVerified)), r.id);
    assert.ok(r.error === null || typeof r.error === 'string', r.id);
    assert.ok(r.repair === null || (typeof r.repair.label === 'string' && ['open-url', 'open-path', 'run-ipc', 'user-action'].includes(r.repair.kind) && typeof r.repair.target === 'string'), r.id);
    assert.equal(typeof r.evidence, 'string', r.id);
  }
  assert.equal(by.obsidian.status, 'connected');
  assert.match(by.obsidian.evidence, /12 notes/);
  assert.equal(by.llama.status, 'connected');
  assert.match(by.llama.evidence, /Qwen-27B/);
  assert.equal(by.comfyui.status, 'connected');
  assert.match(by.comfyui.evidence, /0\.38\.0/);
  assert.equal(by.discord.status, 'connected');
  assert.equal(by.discord.configComplete, true);
  assert.equal(by.hermes.status, 'connected');
  assert.match(by.hermes.evidence, /1 cron jobs enabled/);
  assert.equal(by.claude.status, 'connected');
  assert.match(by.claude.evidence, /hermes\/\.env:ANTHROPIC_API_KEY/);
  assert.equal(by.openai.status, 'connected');
  assert.equal(by.codex.status, 'connected');
  assert.equal(by.faceless.status, 'disconnected');
});

test('never leaks secrets: no record contains any value from the fake .env, auth.json or llama key', async () => {
  const f = fixture();
  const i = make(f);
  const rs = await i.checkAll();
  const blob = JSON.stringify(rs);
  for (const v of SECRET_VALUES) assert.ok(!blob.includes(v), 'leaked ' + v);
  assert.ok(!blob.includes('Bearer '));
  // the helpers reused by main.js are booleans/names only too
  for (const h of [i.codexReadiness(), i.claudeKeyStatus(), i.openaiKeyStatus(), i.hermesEnvNames()]) {
    const s = JSON.stringify(h);
    for (const v of SECRET_VALUES) assert.ok(!s.includes(v));
  }
  // persisted ledger holds only timestamps and statuses
  const ledger = fs.readFileSync(path.join(f.data, 'integrations-state.json'), 'utf8');
  for (const v of SECRET_VALUES) assert.ok(!ledger.includes(v));
  const parsed = JSON.parse(ledger);
  assert.deepEqual(Object.keys(parsed).sort(), ['lastStatus', 'lastVerified']);
  assert.equal(parsed.lastStatus.claude, 'connected');
});

test('claude and openai become needs_auth when no key name is present anywhere', async () => {
  const f = fixture();
  fs.writeFileSync(path.join(f.hermes, '.env'), 'DISCORD_BOT_TOKEN=' + SECRET_VALUES[2] + '\n');
  fs.writeFileSync(path.join(f.hermes, 'auth.json'), JSON.stringify({ providers: {}, credential_pool: {} }));
  const i = make(f);
  const rs = await i.checkAll();
  const by = Object.fromEntries(rs.map(r => [r.id, r]));
  assert.equal(by.claude.status, 'needs_auth');
  assert.deepEqual(by.claude.missing, ['ANTHROPIC_API_KEY']);
  assert.equal(by.claude.repair.kind, 'user-action');
  assert.equal(by.openai.status, 'needs_auth');
  assert.equal(by.codex.status, 'needs_auth');
  assert.equal(i.codexReadiness().ready, false);
  // llm-keys.json is one of the accepted sources
  fs.writeFileSync(path.join(f.cfg, 'llm-keys.json'), JSON.stringify({ anthropic: 'sk-ant-FAKE-2' }));
  const k = i.claudeKeyStatus();
  assert.equal(k.present, true);
  assert.deepEqual(k.sources, ['llm-keys.json:anthropic']);
  assert.ok(!JSON.stringify(k).includes('FAKE-2'));
  // process.env is another
  const j = make(f, { env: { ANTHROPIC_API_KEY: 'sk-ant-FAKE-3', PATH: '' } });
  assert.ok(j.claudeKeyStatus().sources.includes('process.env:ANTHROPIC_API_KEY'));
  assert.ok(!JSON.stringify(j.claudeKeyStatus()).includes('FAKE-3'));
});

test('codexReadiness is one function: hermes.exe missing -> not ready even with a token', () => {
  const f = fixture();
  fs.unlinkSync(f.hermesExe);
  const i = make(f);
  const c = i.codexReadiness();
  assert.deepEqual({ ready: c.ready, hermesExe: c.hermesExe, tokenPresent: c.tokenPresent, pooled: c.pooled }, { ready: false, hermesExe: false, tokenPresent: true, pooled: 1 });
});

test('llama router: 401 -> needs_auth with the key file named; refused -> disconnected', async () => {
  const f = fixture();
  fs.writeFileSync(path.join(f.cfg, 'llama-key.txt'), 'wrong\n');
  fs.writeFileSync(path.join(f.hermes, 'runtimes', 'llamacpp', 'server.json'), JSON.stringify({}));
  const i = make(f);
  const r = (await i.checkAll()).find(x => x.id === 'llama');
  assert.equal(r.status, 'needs_auth');
  assert.deepEqual(r.missing, ['config/llama-key.txt']);
  assert.ok(!JSON.stringify(r).includes('wrong'));
  const j = make(f, { fetch: mockFetch({}) });
  const d = (await j.checkAll()).find(x => x.id === 'llama');
  assert.equal(d.status, 'disconnected');
});

test('comfyui: TCP open but HTTP silent is reported as busy, not down', async () => {
  const f = fixture();
  const routes = { ...happyRoutes };
  delete routes[COMFY_STATS];
  const i = make(f, { fetch: mockFetch(routes), ports: { [COMFY.PORT]: true } });
  const r = (await i.checkAll()).find(x => x.id === 'comfyui');
  assert.equal(r.status, 'connected');
  assert.match(r.evidence, /busy/);
  const j = make(f, { fetch: mockFetch(routes), ports: { [COMFY.PORT]: false } });
  assert.equal((await j.checkAll()).find(x => x.id === 'comfyui').status, 'disconnected');
});

test('comfyui: another ComfyUI on our port is an error in plain words, not connected', async () => {
  const routes = { ...happyRoutes, [COMFY_STATS]: () => okJson({ system: { comfyui_version: '0.46.4', argv: ['ComfyUI\\main.py'] }, devices: [] }) };
  const r = (await make(fixture(), { fetch: mockFetch(routes) }).checkAll()).find(x => x.id === 'comfyui');
  assert.equal(r.status, 'error');
  assert.match(r.error, /Another program is using the spot/);
});

test('per-check timeout: one hanging check becomes error and does not block the others', async () => {
  const f = fixture();
  const hang = new Promise(() => {});
  const routes = { ...happyRoutes, 'http://127.0.0.1:18434/v1/models': () => hang };
  const i = make(f, { fetch: mockFetch(routes), timeoutMs: 60 });
  const t0 = Date.now();
  const rs = await i.checkAll();
  assert.ok(Date.now() - t0 < 1500, 'checkAll waited for the hang');
  const n = rs.find(x => x.id === 'llama');
  assert.equal(n.status, 'error');
  assert.match(n.error, /timed out after 60ms/);
  assert.equal(rs.find(x => x.id === 'comfyui').status, 'connected');
});

test('caching: results are reused for 20s, force bypasses, lastVerified persists', async () => {
  const f = fixture();
  let calls = 0;
  const comfy = happyRoutes[COMFY_STATS];
  const routes = { ...happyRoutes, [COMFY_STATS]: (...a) => { calls++; return comfy(...a); } };
  let t = 5_000_000;
  const i = make(f, { fetch: mockFetch(routes), now: () => t });
  const a = await i.checkAll();
  assert.equal(calls, 1);
  t += 10_000;
  const b = await i.checkAll();
  assert.strictEqual(a, b, 'cache hit returns the same array');
  assert.equal(calls, 1);
  t += 10_001;
  await i.checkAll();
  assert.equal(calls, 2, 'expired after 20s');
  await i.checkAll({ force: true });
  assert.equal(calls, 3, 'force bypasses the cache');
  const ledger = JSON.parse(fs.readFileSync(path.join(f.data, 'integrations-state.json'), 'utf8'));
  assert.equal(ledger.lastVerified.comfyui, new Date(t).toISOString());
  // a fresh instance reads the ledger back
  const j = make(f, { fetch: mockFetch(routes), now: () => t });
  assert.equal(j.stateFile, path.join(f.data, 'integrations-state.json'));
});

test('xport: exe present and port closed -> run-ipc launch repair; port open -> connected', async () => {
  const f = fixture();
  fs.writeFileSync(path.join(f.root, 'Xport Studio.exe'), '');
  const i = make(f, { ports: { 7741: false } });
  const r = await i.check('xport'); // unlisted (removed from the page) but still checkable
  assert.equal(r.status, 'disconnected');
  assert.deepEqual(r.repair, { label: 'Start Xport Studio', kind: 'run-ipc', target: 'xport:launch' });
  assert.match(r.error, /not running/);
  const j = make(f, { ports: { 7741: true } });
  assert.equal((await j.check('xport')).status, 'connected');
  assert.equal(await j.repairPlan('nope'), null);
});

test('check(id) refreshes one record inside the cached list', async () => {
  const f = fixture();
  const i = make(f, { ports: { 7741: false } });
  await i.checkAll();
  const r = await i.check('faceless');
  assert.equal(r.id, 'faceless');
  assert.equal(await i.check('nope'), null);
  const rs = await i.checkAll();
  assert.strictEqual(rs.find(x => x.id === 'faceless'), r);
});

test('envKeyNames: empty values are not configured keys', () => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'envnames-'));
  const f = path.join(dir, '.env');
  fs.writeFileSync(f, 'ANTHROPIC_API_KEY=\nEMPTY_QUOTED=""\nSPACES=   \nREAL_KEY=abc123\n# COMMENTED=x\n');
  assert.deepEqual(envKeyNames(f, fs).names, ['REAL_KEY']);
});

test('postiz record: down, running without key, running with key (key value never shown)', async () => {
  const f = fixture();
  const down = await make(f, { ports: { 4007: false } }).check('postiz');
  assert.equal(down.status, 'disconnected');
  assert.match(down.repair.target, /postiz-up/);
  const noKey = await make(f, { ports: { 4007: true } }).check('postiz');
  assert.equal(noKey.status, 'needs_auth');
  assert.deepEqual(noKey.missing, ['POSTIZ_API_KEY']);
  fs.appendFileSync(path.join(f.hermes, '.env'), '\nPOSTIZ_API_KEY=pz-FAKE-secret-999\n');
  const ok = await make(f, { ports: { 4007: true } }).check('postiz');
  assert.equal(ok.status, 'connected');
  assert.equal(ok.repair.target, 'http://localhost:4007');
  assert.ok(!JSON.stringify(ok).includes('pz-FAKE-secret-999'));
});

test('postiz record: a key pasted in LimeSauce counts', async () => {
  const f = fixture(); fs.mkdirSync(f.data, { recursive: true });
  fs.writeFileSync(path.join(f.data, 'postiz-key.bin'), 'x');
  const ok = await make(f, { ports: { 4007: true } }).check('postiz');
  assert.equal(ok.status, 'connected'); assert.match(ok.evidence, /pasted in LimeSauce/);
});

test('discord: running but not connected in our words when the last phone updates failed', async () => {
  const f = fixture(); fs.mkdirSync(f.data, { recursive: true });
  const ch = '100000000000000002';
  const store = (sent, settings) => fs.writeFileSync(path.join(f.data, 'notify.json'), JSON.stringify({ settings: { channels: { failed: ch, needs: ch }, ...settings }, sent }));
  const ok = { at: '2026-12-22T10:00:00Z', channel: ch, ok: true };
  const bad = { at: '2026-12-22T11:00:00Z', channel: ch, ok: false, error: 'Discord API error (403): {"message": "Missing Access", "code": 50001}' };
  const it = make(f);
  store([ok, bad]); let r = await it.check('discord');
  assert.equal(r.status, 'error'); assert.equal(r.statusText, 'Running, messages not arriving');
  assert.equal(r.error, 'Discord is running, but messages are not arriving. Discord does not let the bot post in the channel for Failed and Needs you updates.');
  assert.match(r.repair.target, /Edit Channel on the channel for Failed/);
  store([bad, ok]); assert.equal((await it.check('discord')).status, 'connected');
  store([bad], { enabled: false }); assert.equal((await it.check('discord')).status, 'connected', 'updates turned off: nothing to arrive');
});

test('discord: phone updates that are set up are not called off when the gateway is not connected', async () => {
  const f = fixture(); fs.mkdirSync(f.data, { recursive: true });
  fs.writeFileSync(path.join(f.hermes, 'gateway_state.json'), JSON.stringify({ gateway_state: 'stopped', platforms: { discord: { state: 'disconnected' } } }));
  const store = (settings) => fs.writeFileSync(path.join(f.data, 'notify.json'), JSON.stringify({ settings, sent: [] }));
  const it = make(f), channels = { done: '100000000000000002' };
  assert.equal((await it.check('discord')).status, 'disconnected', 'nothing saved');
  store({ channels }); const r = await it.check('discord');
  assert.deepEqual([r.status, r.setUp, r.statusText, r.configComplete], ['error', true, 'Set up, gateway not connected', true]);
  assert.doesNotMatch(JSON.stringify(r), /delivered|arrived|100000000000000002/);
  for (const s of [{ channels, enabled: false }, { channels, types: { done: false } }, { channels: { done: '' } }]) { store(s); assert.equal((await it.check('discord')).status, 'disconnected'); }
  fs.writeFileSync(path.join(f.hermes, '.env'), ''); store({ channels });
  assert.equal((await it.check('discord')).status, 'needs_auth', 'no bot token: it needs a sign-in');
});
