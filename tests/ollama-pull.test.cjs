'use strict';
const test = require('node:test'), assert = require('node:assert'), http = require('node:http'), fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { createPuller, bytesHere, readName, manifestUrl, fitOf, plainError, PICKS } = require('../ollama-pull.cjs');
const { localLabel } = require('../chat-models.cjs');
const GB = 1e9;
const manifest = (bytes, type = 'model') => ({ layers: [{ mediaType: 'application/vnd.ollama.image.' + type, size: bytes }] });
const reply = (body, status = 200) => ({ ok: status < 400, status, text: async () => JSON.stringify(body), json: async () => body });
const settle = async (p) => { for (let i = 0; i < 300 && ['starting', 'downloading', 'checking'].includes(p.job()?.status); i++) await new Promise((r) => setTimeout(r, 10)); return p.job(); };

/** A stand-in for Ollama that speaks its real /api/pull format, one JSON line at a time. */
async function ollama(t, handler) {
  const s = http.createServer((q, r) => { let b = ''; q.on('data', (d) => (b += d)); q.on('end', () => handler(JSON.parse(b), r, q)); });
  await new Promise((r) => s.listen(0, '127.0.0.1', r)); t.after(() => { s.closeAllConnections(); s.close(); });
  return 'http://127.0.0.1:' + s.address().port;
}
const mk = (base, over = {}) => {
  const seen = []; let p; // a finished download is listed by Ollama from then on
  const installed = async () => (['checking', 'done'].includes(p.job()?.status) || over.listed ? [{ name: p.job().name }] : []);
  p = createPuller({ base, fetchImpl: async () => over.manifest || reply(manifest(1000)), installed, onChange: (j) => seen.push(j), card: async () => 32 * GB, ram: 64 * GB, free: () => 500 * GB, here: () => 0, wait: 1, label: localLabel, ...over });
  return { p, seen };
};

test('a name, a command or a pasted link all become the name Ollama uses', () => {
  const ok = { 'qwen3.8:27b': 'qwen3.8:27b', ' ollama run gemma4 ': 'gemma4:latest', 'https://ollama.com/library/gpt-oss:20b': 'gpt-oss:20b', 'ollama.com/some/model': 'some/model:latest',
    'https://huggingface.co/a-b/C.d-GGUF?library=x': 'hf.co/a-b/C.d-GGUF:latest', 'https://huggingface.co/a/b/blob/main/b-Q4_K_M.gguf': 'hf.co/a/b:b-Q4_K_M.gguf', 'hf.co/a/b:Q8_0': 'hf.co/a/b:Q8_0', 'https://huggingface.co/a/b/tree/main': 'hf.co/a/b:latest' };
  for (const [k, v] of Object.entries(ok)) assert.equal(readName(k).name, v, k);
  for (const bad of ['', null, 'two words', '../x', 'https://evil.example/a/b', 'https://huggingface.co/models', 'a/b/c/d', 'hf.co/a', 'x:1b-cloud', 'x:cloud', 'http://', 'https://ollama.com/%E0%A4%A']) assert.ok(readName(bad).error, String(bad));
  assert.match(readName('x:cloud').error, /online/);
  assert.equal(manifestUrl('gemma4:12b'), 'https://registry.ollama.ai/v2/library/gemma4/manifests/12b');
  assert.equal(manifestUrl('me/x:latest'), 'https://registry.ollama.ai/v2/me/x/manifests/latest');
  assert.equal(manifestUrl('hf.co/a/b:Q4'), 'https://hf.co/v2/a/b/manifests/Q4');
});
test('the size and the fit are told before a download, and names read well', async () => {
  assert.deepEqual([fitOf(18 * GB, 32 * GB, 64 * GB), fitOf(38 * GB, 32 * GB, 64 * GB), fitOf(200 * GB, 32 * GB, 64 * GB), fitOf(5, null, 1)], ['fits', 'slow', 'big', '']);
  const body = manifest(38 * GB), digest = crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex');
  const { p } = mk('http://o', { manifest: reply(body), installed: async () => [{ name: 'a:q4_K_M', digest }] });
  assert.deepEqual(await p.look('a'), { ok: true, name: 'a:latest', label: 'A', bytes: 38 * GB, fit: 'slow', have: true });
  assert.match((await mk('http://o', { manifest: reply({}, 404) }).p.look('a')).error, /No model with that name/);
  assert.match((await mk('http://o', { manifest: reply({}, 401) }).p.look('hf.co/a/b')).error, /accept its terms/);
  assert.match((await mk('http://o', { manifest: reply({}, 400) }).p.look('hf.co/a/b')).error, /GGUF/);
  assert.match((await mk('http://o', { manifest: reply({}, 503) }).p.look('a')).error, /busy/);
  assert.equal((await mk('http://o', { manifest: reply({ layers: [] }) }).p.look('a')).ok, false);
  assert.deepEqual(PICKS.map((x) => localLabel(x.name)), ['Qwen3.8 27B', 'Muse Glimmer 1.5 30B', 'Nemotron 3.5 Lightning 30B', 'GPT OSS 20B', 'Gemma 4 12B', 'Bonsai 2 9B']);
  assert.equal(localLabel('hf.co/a/Llama-3.2-GGUF:Llama-3.2-Q4_K_M.gguf'), 'Llama 3.2');
  for (const x of PICKS) assert.equal(readName(x.name).name, x.name);
});
test('a download reports real progress, even when lines arrive in pieces, and ends as done', async (t) => {
  let asked; const base = await ollama(t, async (b, r) => {
    asked = b; const lines = [{ status: 'pulling manifest' }, { status: 'pulling a', digest: 'a', total: 900, completed: 450 }, { status: 'pulling b', digest: 'b', total: 100, completed: 100 }, { status: 'pulling a', digest: 'a', total: 900, completed: 900 }, { status: 'verifying sha256 digest' }, { status: 'success' }].map((x) => JSON.stringify(x)).join('\n');
    for (let i = 0; i < lines.length; i += 37) { r.write(lines.slice(i, i + 37)); await new Promise((d) => setTimeout(d, 2)); } r.end();
  });
  let clock = 0; const { p, seen } = mk(base, { now: () => (clock += 1000) });
  assert.equal((await p.start('gemma4:12b')).ok, true);
  assert.match((await p.start('gpt-oss:20b')).error, /Gemma 4 12B is still downloading/);
  const j = await settle(p);
  assert.deepEqual(asked, { model: 'gemma4:12b', stream: true });
  assert.deepEqual([j.status, j.done, j.total], ['done', 1000, 1000]);
  assert.ok(seen.some((x) => x.status === 'downloading' && x.done === 550 && x.total === 1000)); assert.ok(seen.some((x) => x.status === 'checking')); assert.equal(seen.at(-1).status, 'done');
});
test('Stop ends the download at Ollama, and Continue asks for the same model again', async (t) => {
  let calls = 0, cut = 0; const base = await ollama(t, (_b, r) => { calls++; r.on('close', () => cut++); r.write(JSON.stringify({ digest: 'a', total: 1000, completed: 300 }) + '\n'); if (calls === 2) r.end('{"status":"verifying sha256 digest"}\n{"status":"success"}'); });
  const { p } = mk(base); await p.start('a:1');
  for (let i = 0; i < 200 && p.job().done !== 300; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(p.stop().job.status, 'stopped'); for (let i = 0; i < 200 && !cut; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(cut, 1); assert.deepEqual([p.job().status, p.job().done], ['stopped', 300]);
  assert.equal((await p.start(p.job().name)).ok, true); assert.equal((await settle(p)).status, 'done');
});
test('failures are said in plain words, and nothing is asked of Ollama when it cannot work', async (t) => {
  let calls = 0; const base = await ollama(t, (_b, r) => { calls++; r.end('{"error":"pull model manifest: 412: requires a newer version of Ollama"}\n'); });
  const a = mk(base); await a.p.start('a:1'); assert.match((await settle(a.p)).error, /newer Ollama/); assert.equal(calls, 1);
  for (const [over, re] of [[{ installed: async () => null }, /Ollama is not running/], [{ free: () => 1 }, /drive has 0 GB free/], [{ installed: async () => [{ name: 'a:1' }] }, /already on this PC/], [{ manifest: reply({}, 404) }, /No model/]]) { const m = mk(base, over); const r = await m.p.start('a:1'); assert.equal(r.ok, false); assert.match(r.error, re); assert.equal(m.p.job(), null); }
  assert.equal(calls, 1);
  const half = await ollama(t, (_b, r) => { r.end(JSON.stringify({ digest: 'a', total: 10, completed: 5 }) + '\n'); });
  const h = mk(half); await h.p.start('a:1'); const j = await settle(h.p); assert.equal(j.status, 'error', 'an answer that ends early is not a finished model'); assert.match(j.error, /carries on/);
  assert.match(plainError('no space left on device'), /drive is full/);
});
test('the menu is wired to it, and only a click starts a download', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  assert.match(read('preload.js'), /onModelPull: .*cc:modelpull:changed/);
  assert.equal((read('main.js').match(/modelPull\.start\(/g) || []).length, 1);
  assert.match(read('renderer2/src/components/ModelPicker.tsx'), /data-get-more/);
  assert.doesNotMatch(read('renderer2/src/components/GetModels.tsx') + read('ollama-pull.cjs'), /\u2014/);
});

test('Continue that is refused keeps the stopped download and says why, and Hide clears it', async (t) => {
  const base = await ollama(t, (_b, r) => { r.write(JSON.stringify({ digest: 'a', total: 19 * GB, completed: 15 * GB }) + '\n'); });
  let room = 30 * GB, up = true; const { p, seen } = mk(base, { manifest: reply(manifest(19 * GB)), free: () => room, installed: async () => (up ? [] : null) });
  await p.start('a:1'); for (let i = 0; i < 200 && p.job().done !== 15 * GB; i++) await new Promise((r) => setTimeout(r, 10)); p.stop();
  up = false; assert.equal((await p.start('a:1')).ok, false);
  assert.deepEqual([p.job().status, p.job().done], ['error', 15 * GB]); assert.match(p.job().error, /Ollama is not running/); assert.match(seen.at(-1).error, /not running/);
  up = true; room = 8 * GB; await p.start('a:1'); assert.match(p.job().error, /needs 4 more GB and the drive has 8 GB/);
  assert.match((await p.start('../x')).error, /model name/); assert.equal(p.job().name, 'a:1');
  room = 15 * GB; assert.equal((await p.start('a:1')).ok, true, 'only the missing part has to fit');
  assert.equal(p.clear().job.name, 'a:1', 'a running download cannot be hidden'); p.stop(); assert.equal(p.clear().job, null);
});
test('the check at the end is shown at once, and a model that cannot chat is not called ready', async (t) => {
  const base = await ollama(t, (_b, r) => r.end([{ digest: 'a', total: 9, completed: 9 }, { status: 'verifying sha256 digest' }, { status: 'success' }].map((x) => JSON.stringify(x)).join('\n')));
  const { p, seen } = mk(base, { now: () => 5, installed: async () => [] }); await p.start('nomic-embed-text'); const j = await settle(p);
  assert.ok(seen.some((x) => x.status === 'checking')); assert.deepEqual([j.status, j.over], ['error', true]); assert.match(j.error, /cannot chat/);
});
test('random digits in an address or a hash never pick the reason', () => {
  for (let i = 0; i < 2000; i++) { const h = crypto.createHash('sha256').update('x' + i).digest('hex'); assert.match(plainError(`max retries exceeded: Get "https://a.b/sha256/${h}/data?Signature=${h}": dial tcp: lookup a.b: no such host`), /cut off/); }
  assert.match(plainError(404), /No model/); assert.match(plainError(403), /private/);
});
test('files Ollama already has, finished or half done, are counted', () => {
  const d = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'blobs-')); fs.writeFileSync(path.join(d, 'sha256-aa'), 'x'); fs.writeFileSync(path.join(d, 'sha256-bb-partial'), Buffer.alloc(200000, 1));
  const n = bytesHere([{ digest: 'sha256:aa', size: 700 }, { digest: 'sha256:bb', size: 1e6 }, { digest: 'sha256:cc', size: 50 }], d); assert.ok(n >= 200700 && n < 300000, String(n));
});

test('a model that needs a newer Ollama is refused before the download, with both versions and a way on', async (t) => {
  let calls = 0; const base = await ollama(t, (_b, r) => { calls++; r.end('{"status":"verifying"}\n{"status":"success"}'); });
  let has = '0.40.22'; const config = { requires: '0.40.25', capabilities: ['completion', 'vision'] };
  const fetchImpl = async (u) => reply(/blobs/.test(u) ? config : { ...manifest(1000), config: { digest: 'sha256:c' } });
  const { p } = mk(base, { fetchImpl, version: async () => has });
  await p.start('muse-glimmer-1.5:30b'); assert.equal(calls, 0); assert.deepEqual([p.job().status, p.job().update], ['error', true]);
  assert.match(p.job().error, /needs Ollama 0\.40\.25, and you have 0\.40\.22\. Right-click/);
  has = '0.40.25'; await p.start('muse-glimmer-1.5:30b'); assert.equal((await settle(p)).status, 'done'); assert.equal(p.job().update, undefined);
  config.capabilities = ['embedding']; assert.match((await p.look('x')).error, /cannot chat/);
  has = null; delete config.capabilities; assert.equal((await p.look('x')).ok, true, 'no answer about the version never blocks');
});
test('the words Ollama really uses for a version that is too old are understood', async (t) => {
  const said = 'model requires ollama version v0.40.25 or newer (current version is v0.40.22)';
  assert.match(plainError(said), /needs Ollama 0\.40\.25, and you have 0\.40\.22/);
  const base = await ollama(t, (_b, r) => r.end(JSON.stringify({ error: said }) + '\n')); const { p } = mk(base); await p.start('a:1'); const j = await settle(p); assert.deepEqual([j.status, j.update], ['error', true]);
});
