'use strict';
const test = require('node:test'), assert = require('node:assert'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { privateIp, webUrl, isPublic } = require('../net-safe.cjs');
const { chatViaHermes, hermesLoginReady } = require('../claude-hermes.cjs');
const { providerBudgetGuard } = require('../provider-budget-guard.cjs');
const { createRegistry } = require('../capabilities.cjs');

test('a link may only lead to the public web', async () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.1.1', '172.20.0.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '::1', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::']) assert.equal(privateIp(ip), true, ip);
  for (const ip of ['8.8.8.8', '172.32.0.1', '2606:4700::1111']) assert.equal(privateIp(ip), false, ip);
  for (const u of ['http://localhost:8188', 'http://127.0.0.1', 'http://2130706433/', 'http://0x7f.1/', 'http://[::1]/', 'http://router/', 'http://nas.local/', 'file:///c:/x', 'https://a:b@example.com']) assert.equal(webUrl(u), null, u);
  assert.equal(webUrl('https://example.com/a').hostname, 'example.com');
  assert.equal(await isPublic('https://evil.example', { lookup: async () => [{ address: '93.184.216.34' }, { address: '192.168.0.1' }] }), false);
  assert.equal(await isPublic('https://ok.example', { lookup: async () => [{ address: '93.184.216.34' }] }), true);
  assert.equal(await isPublic('https://gone.example', { lookup: async () => { throw new Error('no'); } }), false);
});
test('the page reader refuses this PC before it starts anything', async () => {
  const T = require('../local-tools.cjs');
  const r = await T.run('scrapling', 'http://127.0.0.1:18434/');
  assert.equal(r.ok, false);
});
test('ChatGPT and Claude are pinned, without Hermes\' tools, and another model\'s answer is never shown', async () => {
  const run = (used) => { const seen = {}; return [seen, (exe, args, o, cb) => { seen.args = args; if (used) fs.writeFileSync(args[args.indexOf('--usage-file') + 1], JSON.stringify(used)); cb(null, 'hello', ''); }]; };
  for (const [who, provider] of [['chatgpt', 'openai-codex'], ['claude', 'anthropic']]) {
    const [seen, execFile] = run({ provider, model: 'm1' });
    const r = await chatViaHermes([{ role: 'user', content: 'hi' }], { model: 'm1' }, { hermesExe: 'h', execFile }, who);
    assert.deepEqual([r.ok, r.providerModel], [true, 'm1']);
    assert.equal(seen.args[seen.args.indexOf('--provider') + 1], provider);
    assert.equal(seen.args[seen.args.indexOf('-t') + 1], 'todo');
    assert.ok(seen.args.includes('--safe-mode'));
    assert.equal(fs.existsSync(seen.args[seen.args.indexOf('--usage-file') + 1]), false, 'the report is removed');
  }
  for (const used of [{ provider: 'nous', model: 'free' }, null]) {
    const r = await chatViaHermes([{ role: 'user', content: 'hi' }], {}, { hermesExe: 'h', execFile: run(used)[1] }, 'chatgpt');
    assert.equal(r.ok, false); assert.equal(r.content, undefined);
  }
});
test('Hermes counts as a Claude sign-in only when it holds one', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'auth-')), exe = path.join(d, 'h.exe'), auth = path.join(d, 'auth.json');
  fs.writeFileSync(exe, ''); assert.equal(hermesLoginReady(exe, fs, auth), false);
  fs.writeFileSync(auth, JSON.stringify({ credential_pool: { anthropic: [] } })); assert.equal(hermesLoginReady(exe, fs, auth), false);
  fs.writeFileSync(auth, JSON.stringify({ credential_pool: { anthropic: [{}] } })); assert.equal(hermesLoginReady(exe, fs, auth), true);
});
test('an unknown chat model is refused, not treated as free and local', async () => {
  const r = await providerBudgetGuard('grok', async () => ({ budgets: [] }));
  assert.equal(r.allowed, false); assert.match(r.error, /Nothing was sent/);
});
test('an approval for one text does not fit another, however deep the text sits', () => {
  const reg = createRegistry();
  const a = { drafts: [{ id: 'd1', texts: { x: { caption: 'hello' } } }] }, b = { drafts: [{ id: 'd1', texts: { x: { caption: 'something else' } } }] };
  const ok = reg.approve('post.schedule', a);
  assert.ok(ok.token, JSON.stringify(ok));
  assert.equal(reg.authorize('post.schedule', b, { token: ok.token }).ok, false);
  assert.equal(reg.authorize('post.schedule', a, { token: ok.token }).ok, true);
  assert.equal(reg.authorize('post.schedule', a, { token: ok.token }).ok, false, 'one use');
});
test('a public-looking name that points at the home network is not looked up by the downloader', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'dlp-')), bin = path.join(d, 'yt.exe'); fs.writeFileSync(bin, '');
  let ran = 0;
  const make = (address) => require('../downloader.cjs').createDownloader({ bin, outDir: d, dataDir: d, captureFn: async () => { ran++; return { code: 1, out: '', err: 'x' }; }, lookup: async () => { if (!address) throw new Error('offline'); return [{ address }]; } });
  const r = await make('192.168.1.1').info('https://rebind.example/v');
  assert.equal(r.code, 'badlink'); assert.equal(ran, 0);
  await make('93.184.216.34').info('https://ok.example/v'); await make(null).info('https://gone.example/v');
  assert.equal(ran, 2);
});
