'use strict';
// Small retry helper (Phase 8) for loopback calls that may hiccup: NEXORA
// proxy requests and integration checks.
//
//   retry(fn, { attempts: 3, backoffMs: 200, factor: 2, maxBackoffMs: 2000,
//               timeoutMs: 0, signal, shouldRetry, onRetry })
//
// fn receives ({ attempt, signal }) and may return a value or a promise.
// - attempts: total tries (1 = no retry).
// - backoffMs / factor / maxBackoffMs: exponential delay between tries, with
//   a little jitter so parallel callers do not stampede.
// - timeoutMs: per-attempt timeout; the attempt's signal is aborted and the
//   attempt counts as a failure (RetryTimeoutError).
// - signal: an external AbortSignal; aborting stops immediately with the
//   abort reason, no further attempts.
// - shouldRetry(err, attempt): return false to stop early (default: retry
//   everything except aborts).
// The final error is rethrown with .attempts set.

class RetryTimeoutError extends Error {
  constructor(ms, attempt) { super('timed out after ' + ms + 'ms (attempt ' + attempt + ')'); this.name = 'RetryTimeoutError'; this.code = 'ETIMEDOUT'; this.attempt = attempt; }
}
class RetryAbortError extends Error {
  constructor(reason) { super('aborted' + (reason ? ': ' + (reason.message || reason) : '')); this.name = 'RetryAbortError'; this.code = 'ABORT_ERR'; this.reason = reason; }
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(new RetryAbortError(signal.reason));
    const t = setTimeout(() => { cleanup(); resolve(); }, ms);
    const onAbort = () => { clearTimeout(t); cleanup(); reject(new RetryAbortError(signal.reason)); };
    const cleanup = () => { if (signal) signal.removeEventListener('abort', onAbort); };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

function delayFor(attempt, { backoffMs, factor, maxBackoffMs, jitter }) {
  const base = Math.min(maxBackoffMs, backoffMs * Math.pow(factor, attempt - 1));
  return jitter ? Math.round(base * (0.8 + Math.random() * 0.4)) : base;
}

async function retry(fn, opts = {}) {
  const attempts = Math.max(1, opts.attempts || 3);
  const cfg = { backoffMs: opts.backoffMs == null ? 200 : opts.backoffMs, factor: opts.factor || 2, maxBackoffMs: opts.maxBackoffMs || 2000, jitter: opts.jitter !== false };
  const timeoutMs = opts.timeoutMs || 0;
  const outer = opts.signal || null;
  const shouldRetry = opts.shouldRetry || ((err) => !(err instanceof RetryAbortError));
  let lastErr;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    if (outer && outer.aborted) throw new RetryAbortError(outer.reason);
    const ac = new AbortController();
    const onOuterAbort = () => ac.abort(outer.reason);
    if (outer) outer.addEventListener('abort', onOuterAbort, { once: true });
    let timer = null;
    try {
      const run = Promise.resolve().then(() => fn({ attempt, signal: ac.signal }));
      const result = timeoutMs > 0
        ? await Promise.race([run, new Promise((_, rej) => { timer = setTimeout(() => { const e = new RetryTimeoutError(timeoutMs, attempt); ac.abort(e); rej(e); }, timeoutMs); })])
        : await run;
      return result;
    } catch (err) {
      lastErr = err;
      if (outer && outer.aborted) throw new RetryAbortError(outer.reason);
      if (attempt >= attempts || !shouldRetry(err, attempt)) break;
      if (opts.onRetry) { try { opts.onRetry(err, attempt); } catch {} }
      await sleep(delayFor(attempt, cfg), outer);
    } finally {
      if (timer) clearTimeout(timer);
      if (outer) outer.removeEventListener('abort', onOuterAbort);
    }
  }
  if (lastErr && typeof lastErr === 'object') { try { lastErr.attempts = attempts; } catch {} }
  throw lastErr;
}

/** Duplicate-execution guard for IPC that launches processes or generations.
    `run(id, fn)` executes fn once per id at a time; a second call while the
    first is in flight returns { ok:false, error:'already running', id }. */
function createInflightGuard() {
  const inflight = new Map();
  async function run(id, fn) {
    const key = String(id);
    if (inflight.has(key)) return { ok: false, error: 'already running', id: key };
    const p = Promise.resolve().then(fn);
    inflight.set(key, p);
    try { return await p; } finally { inflight.delete(key); }
  }
  return { run, isRunning: (id) => inflight.has(String(id)), size: () => inflight.size, ids: () => [...inflight.keys()] };
}

module.exports = { retry, sleep, delayFor, createInflightGuard, RetryTimeoutError, RetryAbortError };
