// retry.cjs: attempts, backoff, timeout, abort, and the in-flight guard.
const test = require('node:test');
const assert = require('node:assert/strict');
const { retry, delayFor, createInflightGuard, RetryTimeoutError, RetryAbortError } = require('../retry.cjs');

test('retries until success and reports attempts on final failure', async () => {
  let calls = 0;
  const v = await retry(async ({ attempt }) => { calls++; if (attempt < 3) throw new Error('flaky'); return 'ok'; }, { attempts: 3, backoffMs: 1, jitter: false });
  assert.equal(v, 'ok');
  assert.equal(calls, 3);
  calls = 0;
  await assert.rejects(retry(() => { calls++; throw new Error('always'); }, { attempts: 4, backoffMs: 1, jitter: false }), (e) => e.message === 'always' && e.attempts === 4);
  assert.equal(calls, 4);
});

test('exponential backoff is capped and jitter stays within 20%', () => {
  const cfg = { backoffMs: 100, factor: 2, maxBackoffMs: 500, jitter: false };
  assert.deepEqual([1, 2, 3, 4, 5].map(a => delayFor(a, cfg)), [100, 200, 400, 500, 500]);
  for (let i = 0; i < 50; i++) { const d = delayFor(2, { ...cfg, jitter: true }); assert.ok(d >= 160 && d <= 240, String(d)); }
});

test('shouldRetry can stop early', async () => {
  let calls = 0;
  await assert.rejects(retry(() => { calls++; const e = new Error('fatal'); e.fatal = true; throw e; }, { attempts: 5, backoffMs: 1, shouldRetry: (e) => !e.fatal }), /fatal/);
  assert.equal(calls, 1);
});

test('per-attempt timeout aborts the attempt signal and counts as a failure', async () => {
  const seen = [];
  await assert.rejects(retry(({ signal }) => new Promise((_, rej) => { signal.addEventListener('abort', () => { seen.push('aborted'); rej(signal.reason); }); }), { attempts: 2, timeoutMs: 20, backoffMs: 1 }), (e) => e instanceof RetryTimeoutError);
  assert.deepEqual(seen, ['aborted', 'aborted']);
});

test('external abort stops immediately with RetryAbortError', async () => {
  const ac = new AbortController();
  let calls = 0;
  const p = retry(async () => { calls++; throw new Error('x'); }, { attempts: 10, backoffMs: 1000, signal: ac.signal });
  setTimeout(() => ac.abort(new Error('user cancelled')), 10);
  await assert.rejects(p, (e) => e instanceof RetryAbortError && /user cancelled/.test(e.message));
  assert.equal(calls, 1);
});

test('inflight guard: second call for the same id returns already running, other ids run', async () => {
  const g = createInflightGuard();
  let release;
  const first = g.run('gen-1', () => new Promise(r => { release = r; }));
  const dup = await g.run('gen-1', async () => 'should not run');
  assert.deepEqual(dup, { ok: false, error: 'already running', id: 'gen-1' });
  assert.equal(await g.run('gen-2', async () => 'other'), 'other');
  assert.ok(g.isRunning('gen-1'));
  release({ ok: true });
  assert.deepEqual(await first, { ok: true });
  assert.equal(g.isRunning('gen-1'), false);
  assert.equal(await g.run('gen-1', async () => 'again'), 'again');
});

test('inflight guard clears the id when the task throws', async () => {
  const g = createInflightGuard();
  await assert.rejects(g.run('x', async () => { throw new Error('boom'); }), /boom/);
  assert.equal(g.size(), 0);
});
