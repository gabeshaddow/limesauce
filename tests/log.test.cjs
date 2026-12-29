// log.cjs: JSON lines, redaction, rotation.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createLogger, redact, redactString } = require('../log.cjs');

function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'cc-log-')); }

test('writes one JSON line per record with ts, level, scope, msg, data', () => {
  const dir = tmpDir();
  const log = createLogger({ dir, now: () => new Date('2026-01-02T03:04:05.000Z') });
  log.info('ipc', 'hello', { a: 1 });
  log.warn('ipc', 'careful');
  const lines = fs.readFileSync(log.file, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.equal(lines.length, 2);
  assert.deepEqual(lines[0], { ts: '2026-01-02T03:04:05.000Z', level: 'info', scope: 'ipc', msg: 'hello', data: { a: 1 } });
  assert.equal(lines[1].level, 'warn');
  assert.equal('data' in lines[1], false);
});

test('level filter drops records below the minimum', () => {
  const dir = tmpDir();
  const log = createLogger({ dir, level: 'warn' });
  assert.equal(log.info('x', 'dropped'), null);
  assert.ok(log.error('x', 'kept'));
  assert.equal(fs.readFileSync(log.file, 'utf8').trim().split('\n').length, 1);
});

test('redacts secret-looking keys and values, keeps everything else', () => {
  const r = redact({
    apiKey: 'abc123', token: 'tok', password: 'pw', Authorization: 'Bearer zzz', nested: { refresh_token: 'r', keep: 'plain', cookie: 'c' },
    list: [{ api_key: 'k' }, 'sk-ABCDEFGHIJKLMNOP1234'],
    note: 'url?token=abcdefgh123&x=1 and Bearer abcdefghijklmnop and ghp_ABCDEFGHIJKLMNOPQRSTUV',
    modelFile: 'C:/models/qwen.gguf', n: 5,
  });
  assert.equal(r.apiKey, '[redacted]');
  assert.equal(r.token, '[redacted]');
  assert.equal(r.password, '[redacted]');
  assert.equal(r.Authorization, '[redacted]');
  assert.equal(r.nested.refresh_token, '[redacted]');
  assert.equal(r.nested.cookie, '[redacted]');
  assert.equal(r.nested.keep, 'plain');
  assert.equal(r.list[0].api_key, '[redacted]');
  assert.equal(r.list[1], '[redacted]');
  assert.ok(!r.note.includes('abcdefgh123'), r.note);
  assert.ok(!r.note.includes('abcdefghijklmnop'), r.note);
  assert.ok(!r.note.includes('ghp_ABC'), r.note);
  assert.ok(r.note.includes('token=[redacted]'));
  assert.equal(r.modelFile, 'C:/models/qwen.gguf');
  assert.equal(r.n, 5);
  assert.equal(redactString('plain text stays'), 'plain text stays');
});

test('errors are serialised and redacted', () => {
  const e = new Error('HTTP 401 for key=sk-SECRETSECRETSECRET1');
  e.code = 'E401';
  const r = redact({ error: e });
  assert.equal(r.error.code, 'E401');
  assert.ok(!r.error.message.includes('SECRETSECRET'));
  assert.ok(typeof r.error.stack === 'string');
});

test('rotates at maxBytes keeping N files', () => {
  const dir = tmpDir();
  const log = createLogger({ dir, maxBytes: 400, keep: 3 });
  for (let i = 0; i < 40; i++) log.info('rot', 'x'.repeat(50), { i });
  const files = fs.readdirSync(dir).sort();
  assert.deepEqual(files, ['app.log', 'app.log.1', 'app.log.2', 'app.log.3']);
  for (const f of files) assert.ok(fs.statSync(path.join(dir, f)).size <= 400 + 120, f);
  // the newest file ends with the last record
  const last = fs.readFileSync(log.file, 'utf8').trim().split('\n').pop();
  assert.equal(JSON.parse(last).data.i, 39);
});

test('guard logs a warn and returns the fallback for sync and async failures', async () => {
  const dir = tmpDir();
  const log = createLogger({ dir });
  assert.equal(log.guard('g', 'sync failed', () => { throw new Error('boom'); }, 7), 7);
  assert.equal(await log.guard('g', 'async failed', async () => { throw new Error('boom2'); }, (e) => e.message), 'boom2');
  assert.equal(log.guard('g', 'ok', () => 1, 0), 1);
  const lines = fs.readFileSync(log.file, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.equal(lines.length, 2);
  assert.equal(lines[0].level, 'warn');
  assert.equal(lines[0].data.error.message, 'boom');
});

test('unwritable directory never throws into the caller', () => {
  const file = path.join(tmpDir(), 'not-a-dir');
  fs.writeFileSync(file, 'x');
  const log = createLogger({ dir: path.join(file, 'logs') });
  assert.ok(log.warn('x', 'still returns the record'));
});
