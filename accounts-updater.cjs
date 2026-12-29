'use strict';
// Accounts: the background updater. It lives in the main process and keeps every account's numbers current
// without the window asking.
//
// - Each account is read about every 6 hours, with a random shift so accounts do not all fire together.
// - A failed read waits longer each time (15 min, 30 min, 1 h ... up to a day). A good read resets that.
// - "Slow down" from a platform pauses every account on that platform for as long as it asked.
// - Accounts on one platform are read one after another with a gap; platforms run side by side.
// - Offline: nothing is read and nothing is counted as a failure. It checks again in a few minutes.
// - The next read time is saved with the account, so a restart carries on where it left off.
// - Every change goes out through onChange (the event stream). The window never polls.
//
// Time and timers are passed in, so tests drive it with a fake clock.

const HOUR = 3600000;
const DEFAULTS = {
  intervalMs: 6 * HOUR,        // how often an account is read when all is well
  jitter: 0.15,                // each wait is shifted by up to this share, either way
  gapMs: 4000,                 // pause between two reads on the same platform
  backoffBaseMs: 15 * 60000,   // first wait after a failed read
  backoffMaxMs: 24 * HOUR,
  rateLimitMinMs: 30 * 60000,  // shortest pause after "slow down" when the platform names no time
  offlineRetryMs: 30000,       // while offline, look every half minute whether the connection is back (a local check, no request)
  manualCooldownMs: 20000,     // Refresh now on one account, at most this often
  startSpreadMs: 30000,        // overdue accounts after a restart start within this window, not all at once
  maxSleepMs: HOUR,            // wake at least this often, so a PC that slept catches up
};

function createUpdater({ store, read, now = () => Date.now(), setTimer = setTimeout, clearTimer = clearTimeout, isOnline = () => true, random = Math.random, onChange = () => {}, options = {} }) {
  const o = { ...DEFAULTS, ...options };
  const busy = new Set();
  const rerun = new Set(); // accounts to read once more when their current read ends
  const chains = new Map(); // platform -> promise of the read now running on it
  let timer = null, running = false, offline = false, stopped = true;
  let halted = false; // stop() was called (the app is quitting): reads still waiting in a queue are dropped

  const iso = (ms) => new Date(ms).toISOString();
  const jittered = (ms) => Math.round(ms * (1 + (random() * 2 - 1) * o.jitter));
  const backoff = (failures) => Math.min(o.backoffMaxMs, o.backoffBaseMs * 2 ** Math.max(0, failures - 1));
  const sleep = (ms) => (ms > 0 ? new Promise((resolve) => setTimer(resolve, ms)) : Promise.resolve());
  const changed = () => { try { onChange(); } catch { /* a listener never stops the updater */ } };
  const nextAtOf = (a) => { const t = Date.parse((store.state(a.id) || {}).nextAt || ''); return Number.isFinite(t) ? t : null; };

  /** Apply one read result to the account. A failure never touches the readings already stored. */
  function apply(account, res) {
    const t = now();
    const st = store.state(account.id);
    if (!st) return; // removed while it was being read
    if (res && res.ok) {
      const stored = store.addReading(account.id, { at: iso(t), followers: res.followers, views: res.views, likes: res.likes, posts: res.posts, source: res.source, precision: res.precision }, { saveNow: false });
      if (stored) {
        store.setState(account.id, { status: 'fine', error: null, attemptedAt: iso(t), lastSuccessAt: iso(t), failures: 0, nextAt: iso(t + jittered(o.intervalMs)), ...(res.name ? { name: res.name } : {}), ...(res.avatarUrl ? { avatarUrl: res.avatarUrl } : {}) });
        return;
      }
      res = { ok: false, kind: 'error', error: 'The answer held no usable follower count.' };
    }
    const kind = (res && res.kind) || 'error';
    const error = (res && res.error) || 'Could not be read.';
    if (kind === 'needs_key') {
      // No network was used. Look again on the normal schedule (a key may have been added by then).
      store.setState(account.id, { status: 'needs_key', error, attemptedAt: iso(t), nextAt: iso(t + o.intervalMs) });
      return;
    }
    const failures = (st.failures || 0) + 1;
    if (kind === 'rate_limited') {
      const wait = Math.max(o.rateLimitMinMs, res.retryAfterMs || 0, backoff(failures));
      store.pause(account.platform, t + wait);
      store.setState(account.id, { status: 'rate_limited', error, attemptedAt: iso(t), failures, nextAt: iso(t + wait + Math.round(random() * o.gapMs)) });
      return;
    }
    // A refused key waits a full interval: asking again sooner cannot help until the user changes it.
    const wait = kind === 'key_refused' ? o.intervalMs : jittered(backoff(failures));
    store.setState(account.id, { status: kind === 'key_refused' ? 'needs_key' : 'could_not_read', error, attemptedAt: iso(t), failures, nextAt: iso(t + wait) });
  }

  /** Read one account on its platform's chain: one at a time per platform, with a gap in between. */
  function enqueue(account, again) {
    // Already being read: a plain request rides on that read. A key change asks for one more read after it,
    // because the read in flight started with the old key.
    if (busy.has(account.id)) { if (again) rerun.add(account.id); return chains.get(account.platform) || Promise.resolve(); }
    busy.add(account.id);
    const prev = chains.get(account.platform);
    const run = (async () => {
      if (prev) { try { await prev; } catch { /* the earlier read's own problem */ } await sleep(o.gapMs); }
      try {
        if (halted || !store.has(account.id)) return;
        const until = store.pausedUntil(account.platform);
        if (until) { store.setState(account.id, { status: 'rate_limited', nextAt: iso(until + Math.round(random() * o.gapMs)) }); return; }
        if (!isOnline()) { offline = true; return; }
        changed(); // "checking now" shows at once
        let res;
        try { res = await read(account); } catch { res = { ok: false, kind: 'error', error: 'Could not be read.' }; }
        apply(account, res);
      } finally {
        busy.delete(account.id);
        if (halted) { rerun.delete(account.id); return; }
        changed();
        if (rerun.delete(account.id) && store.has(account.id)) enqueue(account);
      }
    })();
    chains.set(account.platform, run);
    run.finally(() => { if (chains.get(account.platform) === run) chains.delete(account.platform); }).catch(() => {});
    return run;
  }

  function schedule() {
    if (stopped) return;
    if (timer != null) { clearTimer(timer); timer = null; }
    const accounts = store.list();
    if (!accounts.length) return;
    const t = now();
    let soonest = Infinity;
    for (const a of accounts) { const n = nextAtOf(a); soonest = Math.min(soonest, n == null ? t : n); }
    const wait = offline ? o.offlineRetryMs : Math.max(1000, Math.min(o.maxSleepMs, soonest - t));
    timer = setTimer(() => { timer = null; void tick(); }, wait);
  }

  /** One pass: read every account whose time has come. */
  async function tick() {
    if (stopped || running) return;
    running = true;
    try {
      if (!isOnline()) { if (!offline) { offline = true; changed(); } return; }
      if (offline) { offline = false; changed(); }
      const t = now();
      const due = store.list().filter((a) => { const n = nextAtOf(a); return n == null || n <= t; });
      await Promise.all(due.map((a) => enqueue(a)));
    } finally {
      running = false;
      schedule();
    }
  }

  /** After a restart: accounts that are overdue start within a short window instead of all in the same second. */
  function start() {
    stopped = false; halted = false;
    const t = now();
    let moved = false;
    for (const a of store.list()) {
      const n = nextAtOf(a);
      if (n == null || n <= t) { store.setState(a.id, { nextAt: iso(t + 1000 + Math.round(random() * o.startSpreadMs)) }, { saveNow: false }); moved = true; }
    }
    if (moved) store.save();
    schedule();
  }
  /** Quit: no new pass is planned and reads still waiting their turn are dropped. A read already on the wire ends by itself. */
  function stop() { stopped = true; halted = true; if (timer != null) { clearTimer(timer); timer = null; } }

  /**
   * Refresh now, asked for by the user. One account, or all when id is empty.
   * It still obeys "slow down" pauses and never runs offline; it says so in plain words instead.
   */
  async function refresh(id, opts) {
    const force = !!(opts && opts.force); // a key just changed: skip the "checked a moment ago" wait, never the platform's own pause
    if (halted) return { ok: false, error: 'LimeSauce is closing, so nothing was checked.' };
    if (!isOnline()) { if (!offline) { offline = true; changed(); } schedule(); return { ok: false, offline: true, error: 'You are offline, so nothing was checked.' }; }
    if (offline) { offline = false; changed(); }
    const all = store.list();
    const targets = id ? all.filter((a) => a.id === id) : all;
    if (id && !targets.length) return { ok: false, error: 'That account is not in the list.' };
    const t = now();
    const skipped = [];
    const runs = [];
    for (const a of targets) {
      const until = store.pausedUntil(a.platform);
      if (until) { skipped.push({ id: a.id, reason: 'rate_limited', until: iso(until) }); continue; }
      const last = Date.parse((store.state(a.id) || {}).attemptedAt || '');
      if (!force && !busy.has(a.id) && Number.isFinite(last) && t - last < o.manualCooldownMs) { skipped.push({ id: a.id, reason: 'just_checked' }); continue; }
      runs.push(enqueue(a, force));
    }
    await Promise.all(runs);
    schedule();
    if (id && skipped.length) {
      const s = skipped[0];
      return { ok: false, skipped, error: s.reason === 'rate_limited' ? 'This platform asked us to slow down. It will be checked again after the wait.' : 'This account was checked a moment ago.' };
    }
    return { ok: true, checked: runs.length, skipped };
  }

  return {
    start, stop, tick, refresh, schedule,
    /** A new or changed account: read it soon. */
    poke(id) { if (store.has(id)) { store.setState(id, { nextAt: iso(now()) }); schedule(); } },
    isBusy: (id) => busy.has(id), busyIds: () => [...busy], isOffline: () => offline, options: o, backoff,
  };
}

module.exports = { createUpdater, DEFAULTS };
