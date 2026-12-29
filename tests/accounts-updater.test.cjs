// Accounts: the background updater, driven by a fake clock. No real time passes and no network is used.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createAccountStore } = require('../accounts-store.cjs');
const { createUpdater, DEFAULTS } = require('../accounts-updater.cjs');

const tmp = () => fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'acct-upd-'));
const done = (dir) => fs.rmSync(dir, { recursive: true, force: true });
const T0 = Date.parse('2026-12-19T12:00:00Z');
const MIN = 60000, HOUR = 3600000;

/** A clock whose time only moves when the test says so. Timers fire in order as time passes them. */
function fakeClock(start = T0) {
  let t = start, seq = 0;
  const timers = new Map();
  const flush = async () => { for (let i = 0; i < 25; i++) await Promise.resolve(); await new Promise((r) => setImmediate(r)); };
  return {
    now: () => t,
    setTimer: (fn, ms) => { const id = ++seq; timers.set(id, { at: t + Math.max(0, ms), fn }); return id; },
    clearTimer: (id) => { timers.delete(id); },
    pending: () => timers.size,
    async advance(ms) {
      const end = t + ms;
      await flush();
      for (;;) {
        const next = [...timers.entries()].filter(([, x]) => x.at <= end).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
        if (!next) break;
        timers.delete(next[0]); t = Math.max(t, next[1].at); next[1].fn(); await flush();
      }
      t = end; await flush();
    },
  };
}
/** A store, an updater and a scripted reader. plan(account, n) returns the result for the n-th read of that account. */
function rig(dir, clock, { plan = () => ({ ok: true, followers: 100, source: 'public page', precision: 'exact' }), online = () => true, random = () => 0.5, options = {} } = {}) {
  const store = createAccountStore({ dataDir: dir, now: clock.now });
  const reads = []; const counts = {}; let changes = 0;
  const read = async (a) => { counts[a.id] = (counts[a.id] || 0) + 1; reads.push({ id: a.id, at: clock.now() }); return plan(a, counts[a.id]); };
  const updater = createUpdater({ store, read, now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer, isOnline: online, random, onChange: () => { changes++; }, options });
  return { store, updater, reads, counts, changes: () => changes };
}
const next = (store, id) => Date.parse(store.state(id).nextAt);

test('a key change reads again at once: no cooldown wait, and one more read after a read already in flight', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acc-upd-key-'));
  try {
    let t = Date.parse('2026-12-19T12:00:00Z');
    const store = createAccountStore({ dataDir: dir, now: () => t });
    store.add({ platform: 'x', handle: 'examplemaker' });
    let key = ''; const seen = []; let release;
    const read = (a) => { const k = key; seen.push(k); return new Promise((res) => { release = () => res(k ? { ok: true, source: 'official API', followers: 7, precision: 'exact' } : { ok: false, kind: 'needs_key', error: 'X needs your key.' }); }); };
    const tick = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)); };
    const U = createUpdater({ store, read, now: () => t, setTimer: () => 0, clearTimer: () => {}, isOnline: () => true, random: () => 0.5, options: { gapMs: 0, manualCooldownMs: 20000 } });
    void U.refresh('x:examplemaker'); await tick();            // a read starts with no key
    key = 'k'; void U.refresh('x:examplemaker', { force: true }); await tick(); // the key arrives while it runs
    assert.deepEqual(seen, [''], 'still one read at a time');
    release(); await tick();
    assert.deepEqual(seen, ['', 'k'], 'the account is read once more, now with the key');
    release(); await tick();
    assert.equal(store.view()[0].status, 'fine'); assert.equal(store.view()[0].followers, 7);
    // inside the cooldown a plain refresh is skipped, a key change is not
    t += 1000;
    assert.equal((await U.refresh('x:examplemaker')).ok, false);
    const p = U.refresh('x:examplemaker', { force: true }); await tick(); release(); await p;
    assert.equal(seen.length, 3);
    U.stop();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a new account is read at start, then about every six hours with a random shift', async () => {
  const dir = tmp(); const clock = fakeClock();
  try {
    let roll = 0.5;
    const { store, updater, reads } = rig(dir, clock, { random: () => roll, plan: (a, n) => ({ ok: true, followers: 100 + n, source: 'public page', precision: 'exact' }) });
    store.add({ platform: 'bluesky', handle: 'one.bsky.social' });
    updater.start();
    await clock.advance(DEFAULTS.startSpreadMs + 2000);
    assert.equal(reads.length, 1, 'read once shortly after start');
    assert.equal(store.view()[0].followers, 101);
    assert.equal(next(store, 'bluesky:one.bsky.social') - reads[0].at, 6 * HOUR, 'no shift when the roll is in the middle');
    await clock.advance(6 * HOUR - 60000); assert.equal(reads.length, 1, 'not before its time');
    roll = 1; // the longest shift
    await clock.advance(2 * MIN); assert.equal(reads.length, 2);
    assert.equal(next(store, 'bluesky:one.bsky.social') - reads[1].at, Math.round(6 * HOUR * 1.15));
    roll = 0; // the shortest shift
    await clock.advance(7 * HOUR); assert.equal(reads.length, 3);
    assert.equal(next(store, 'bluesky:one.bsky.social') - reads[2].at, Math.round(6 * HOUR * 0.85));
    assert.deepEqual(store.readings('bluesky:one.bsky.social').map((r) => r.followers), [101, 102, 103], 'every read is kept as history');
    updater.stop();
  } finally { done(dir); }
});

test('a failed read waits longer each time, never changes the stored number, and a good read resets the wait', async () => {
  const dir = tmp(); const clock = fakeClock();
  try {
    let fail = false;
    const { store, updater, reads } = rig(dir, clock, { plan: () => (fail ? { ok: false, kind: 'error', error: 'TikTok could not be reached (network error).' } : { ok: true, followers: 500, source: 'public page', precision: 'exact' }) });
    store.add({ platform: 'tiktok', handle: 'someone' });
    const id = 'tiktok:someone';
    updater.start();
    await clock.advance(DEFAULTS.startSpreadMs + 2000);
    assert.equal(store.view()[0].status, 'fine');
    fail = true;
    await clock.advance(6 * HOUR + MIN);
    const waits = [];
    for (let i = 0; i < 9; i++) {
      const st = store.state(id);
      assert.equal(st.status, 'could_not_read'); assert.equal(st.failures, i + 1);
      waits.push(next(store, id) - Date.parse(st.attemptedAt));
      await clock.advance(next(store, id) - clock.now() + 1500);
    }
    assert.deepEqual(waits, [15, 30, 60, 120, 240, 480, 960, 1440, 1440].map((m) => m * MIN), 'doubles from 15 minutes up to one day');
    const v = store.view()[0];
    assert.equal(v.followers, 500, 'the last good number stays');
    assert.equal(v.readings, 1, 'a failure stores no reading');
    assert.match(v.error, /could not be reached/);
    assert.equal(v.stale, true, 'and it is marked old once it is');
    fail = false;
    await clock.advance(next(store, id) - clock.now() + 1500);
    const ok = store.state(id);
    assert.deepEqual([ok.status, ok.failures, ok.error], ['fine', 0, null]);
    assert.equal(next(store, id) - Date.parse(ok.attemptedAt), 6 * HOUR);
    assert.ok(reads.length >= 12);
    updater.stop();
  } finally { done(dir); }
});

test('"slow down" pauses every account on that platform for as long as it asked, and no other platform', async () => {
  const dir = tmp(); const clock = fakeClock();
  try {
    let limited = true;
    const { store, updater, reads } = rig(dir, clock, { random: () => 0, plan: (a) => (a.platform === 'tiktok' && limited ? { ok: false, kind: 'rate_limited', error: 'TikTok asked us to slow down.', retryAfterMs: 2 * HOUR } : { ok: true, followers: 10, source: 'public page', precision: 'exact' }) });
    for (const h of ['one', 'two', 'three']) store.add({ platform: 'tiktok', handle: h });
    store.add({ platform: 'bluesky', handle: 'ok.bsky.social' });
    updater.start();
    await clock.advance(MIN);
    assert.equal(reads.filter((r) => r.id.startsWith('tiktok:')).length, 1, 'after the first "slow down" the other two are not even tried');
    assert.equal(reads.filter((r) => r.id.startsWith('bluesky:')).length, 1, 'another platform carries on');
    for (const v of store.view().filter((x) => x.platform === 'tiktok')) { assert.equal(v.status, 'rate_limited', v.id); assert.equal(v.followers, null); assert.ok(Date.parse(v.pausedUntil) - T0 >= 2 * HOUR); }
    // Refresh now still obeys the pause and says so.
    const manual = await updater.refresh('tiktok:two');
    assert.equal(manual.ok, false); assert.match(manual.error, /slow down/);
    assert.equal(reads.filter((r) => r.id.startsWith('tiktok:')).length, 1);
    await clock.advance(2 * HOUR - 2 * MIN);
    assert.equal(reads.filter((r) => r.id.startsWith('tiktok:')).length, 1, 'still waiting');
    limited = false;
    await clock.advance(10 * MIN);
    assert.equal(reads.filter((r) => r.id.startsWith('tiktok:')).length, 4, 'all three are read once the wait is over');
    assert.deepEqual(store.view().filter((x) => x.platform === 'tiktok').map((v) => v.status), ['fine', 'fine', 'fine']);
    updater.stop();
  } finally { done(dir); }
});

test('"slow down" with no time named waits at least half an hour', async () => {
  const dir = tmp(); const clock = fakeClock();
  try {
    const { store, updater } = rig(dir, clock, { random: () => 0, plan: () => ({ ok: false, kind: 'rate_limited', error: 'slow down' }) });
    store.add({ platform: 'bluesky', handle: 'one.bsky.social' });
    updater.start(); await clock.advance(MIN);
    assert.ok(store.pausedUntil('bluesky') - Date.parse(store.state('bluesky:one.bsky.social').attemptedAt) >= 30 * MIN);
    updater.stop();
  } finally { done(dir); }
});

test('accounts on one platform are read one after another with a gap; platforms run side by side', async () => {
  const dir = tmp(); const clock = fakeClock();
  try {
    const { store, updater, reads } = rig(dir, clock, { random: () => 0 });
    for (const h of ['aa', 'bb', 'cc']) store.add({ platform: 'instagram', handle: h });
    for (const h of ['dd', 'ee']) store.add({ platform: 'tiktok', handle: h });
    updater.start();
    await clock.advance(MIN);
    const times = (p) => reads.filter((r) => r.id.startsWith(p)).map((r) => r.at);
    const ig = times('instagram:'), tt = times('tiktok:');
    assert.equal(ig.length, 3); assert.equal(tt.length, 2);
    assert.deepEqual([ig[1] - ig[0], ig[2] - ig[1], tt[1] - tt[0]], [DEFAULTS.gapMs, DEFAULTS.gapMs, DEFAULTS.gapMs]);
    assert.equal(ig[0], tt[0], 'the two platforms start together');
    updater.stop();
  } finally { done(dir); }
});

test('offline: nothing is read, nothing counts as a failure, and it carries on when the network is back', async () => {
  const dir = tmp(); const clock = fakeClock();
  try {
    let online = false;
    const { store, updater, reads } = rig(dir, clock, { online: () => online });
    store.add({ platform: 'bluesky', handle: 'one.bsky.social' });
    updater.start();
    await clock.advance(HOUR);
    assert.equal(reads.length, 0);
    assert.equal(updater.isOffline(), true);
    const st = store.state('bluesky:one.bsky.social');
    assert.deepEqual([st.status, st.failures, st.error], ['waiting', 0, null]);
    const manual = await updater.refresh('');
    assert.deepEqual([manual.ok, manual.offline], [false, true]); assert.match(manual.error, /offline/);
    assert.equal(reads.length, 0);
    online = true;
    assert.ok(DEFAULTS.offlineRetryMs <= MIN, 'the connection coming back is noticed within a minute');
    await clock.advance(DEFAULTS.offlineRetryMs + 2000);
    assert.equal(reads.length, 1); assert.equal(updater.isOffline(), false);
    assert.equal(store.view()[0].status, 'fine');
    updater.stop();
  } finally { done(dir); }
});

test('it survives a restart: the next read time and the history are on disk', async () => {
  const dir = tmp(); const clock = fakeClock();
  try {
    const a = rig(dir, clock, { plan: () => ({ ok: true, followers: 42, source: 'public page', precision: 'exact' }) });
    a.store.add({ platform: 'bluesky', handle: 'one.bsky.social' });
    a.updater.start(); await clock.advance(MIN);
    assert.equal(a.reads.length, 1);
    const due = next(a.store, 'bluesky:one.bsky.social');
    a.updater.stop();
    // "Restart" one hour later: a new store and updater on the same folder.
    await clock.advance(HOUR);
    const b = rig(dir, clock, { plan: () => ({ ok: true, followers: 43, source: 'public page', precision: 'exact' }) });
    assert.equal(b.store.view()[0].followers, 42, 'the number is there before any read');
    b.updater.start();
    await clock.advance(HOUR);
    assert.equal(b.reads.length, 0, 'not read again just because the app restarted');
    assert.equal(next(b.store, 'bluesky:one.bsky.social'), due);
    await clock.advance(due - clock.now() + 2000);
    assert.equal(b.reads.length, 1);
    assert.deepEqual(b.store.readings('bluesky:one.bsky.social').map((r) => r.followers), [42, 43]);
    b.updater.stop();
    // Closed for two days: overdue accounts are read soon after start, spread out, not in the same second.
    await clock.advance(48 * HOUR);
    const c = rig(dir, clock, { random: () => 0.5 });
    c.store.add({ platform: 'tiktok', handle: 'late' });
    c.updater.start();
    assert.equal(c.reads.length, 0, 'start itself reads nothing');
    await clock.advance(DEFAULTS.startSpreadMs + 5000);
    assert.equal(c.reads.length, 2);
    c.updater.stop();
  } finally { done(dir); }
});

test('Refresh now: one account or all, right away, with a short cooldown per account', async () => {
  const dir = tmp(); const clock = fakeClock();
  try {
    const { store, updater, reads, changes } = rig(dir, clock, { random: () => 0, options: { gapMs: 0 } });
    store.add({ platform: 'bluesky', handle: 'one.bsky.social' }); store.add({ platform: 'tiktok', handle: 'two' });
    const p = updater.refresh('tiktok:two'); await clock.advance(10); const one = await p;
    assert.deepEqual([one.ok, one.checked], [true, 1]); assert.deepEqual(reads.map((r) => r.id), ['tiktok:two']);
    assert.ok(changes() >= 2, 'the window is told when a read starts and when it ends');
    const soon = await updater.refresh('tiktok:two');
    assert.equal(soon.ok, false); assert.match(soon.error, /a moment ago/); assert.equal(reads.length, 1);
    const q = updater.refresh(''); await clock.advance(10); const all = await q;
    assert.equal(all.ok, true); assert.equal(all.checked, 1); assert.deepEqual(all.skipped.map((s) => s.reason), ['just_checked']);
    await clock.advance(DEFAULTS.manualCooldownMs + 1000);
    const r = updater.refresh(''); await clock.advance(10); assert.equal((await r).checked, 2);
    assert.equal((await updater.refresh('tiktok:nobody')).ok, false);
    updater.stop();
  } finally { done(dir); }
});

test('needs a key: no failure count, no reading, checked again on the normal schedule', async () => {
  const dir = tmp(); const clock = fakeClock();
  try {
    let key = false;
    const { store, updater, reads } = rig(dir, clock, { plan: () => (key ? { ok: true, followers: 77, source: 'official API', precision: 'exact' } : { ok: false, kind: 'needs_key', error: 'X needs your own X API bearer token before it can be read.' }) });
    store.add({ platform: 'x', handle: 'someone' });
    updater.start(); await clock.advance(MIN);
    const st = store.state('x:someone');
    assert.deepEqual([st.status, st.failures], ['needs_key', 0]);
    assert.equal(next(store, 'x:someone') - Date.parse(st.attemptedAt), 6 * HOUR);
    assert.equal(store.view()[0].followers, null);
    key = true; updater.poke('x:someone');
    await clock.advance(5000);
    assert.equal(store.view()[0].followers, 77); assert.equal(store.view()[0].status, 'fine');
    // A key the platform refuses: back to "needs key", waiting a full interval.
    key = false;
    const { updater: u2, store: s2 } = rig(dir, clock, { plan: () => ({ ok: false, kind: 'key_refused', error: 'X refused your key.' }) });
    const p = u2.refresh('x:someone'); await clock.advance(DEFAULTS.manualCooldownMs + 10); await p;
    const p2 = u2.refresh('x:someone'); await clock.advance(10); await p2;
    assert.equal(s2.state('x:someone').status, 'needs_key'); assert.equal(s2.view()[0].followers, 77, 'the last real number stays');
    assert.ok(reads.length >= 2);
    updater.stop(); u2.stop();
  } finally { done(dir); }
});

test('an answer with no real count is a failure, not a zero', async () => {
  const dir = tmp(); const clock = fakeClock();
  try {
    for (const res of [{ ok: true, followers: null }, { ok: true }, { ok: true, followers: 'lots' }, { ok: true, followers: -2 }, undefined, null]) {
      const { store, updater } = rig(dir, clock, { plan: () => res, options: { manualCooldownMs: 0, gapMs: 0 } });
      if (!store.has('bluesky:one.bsky.social')) store.add({ platform: 'bluesky', handle: 'one.bsky.social' });
      const p = updater.refresh('bluesky:one.bsky.social'); await clock.advance(10); await p;
      const v = store.view()[0];
      assert.equal(v.followers, null, JSON.stringify(res)); assert.equal(v.readings, 0); assert.equal(v.status, 'could_not_read');
      updater.stop();
    }
    // A reader that throws is the same.
    const { store, updater } = rig(dir, clock, { plan: () => { throw new Error('boom'); }, options: { manualCooldownMs: 0 } });
    const p = updater.refresh(''); await clock.advance(10); await p;
    assert.equal(store.view()[0].followers, null); assert.equal(store.view()[0].status, 'could_not_read');
    updater.stop();
  } finally { done(dir); }
});

test('an account removed while it is being read leaves nothing behind', async () => {
  const dir = tmp(); const clock = fakeClock();
  try {
    let release;
    const store = createAccountStore({ dataDir: dir, now: clock.now });
    const updater = createUpdater({ store, read: () => new Promise((r) => { release = () => r({ ok: true, followers: 5, source: 'public page', precision: 'exact' }); }), now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer });
    store.add({ platform: 'tiktok', handle: 'gone' });
    const p = updater.refresh('tiktok:gone'); await clock.advance(10);
    assert.equal(updater.isBusy('tiktok:gone'), true);
    store.remove('tiktok:gone'); release(); await clock.advance(10); await p;
    assert.equal(updater.isBusy('tiktok:gone'), false);
    assert.deepEqual(store.view(), []);
    assert.deepEqual(store.readings('tiktok:gone'), []);
    updater.stop();
  } finally { done(dir); }
});

test('stop on quit: reads still waiting in a platform queue are dropped, and nothing is planned again', async () => {
  const dir = tmp(); const clock = fakeClock();
  try {
    const { store, updater, reads } = rig(dir, clock);
    for (let i = 0; i < 25; i++) store.add({ platform: 'tiktok', handle: 'maker' + i });
    updater.start();
    await clock.advance(30000);
    const before = reads.length;
    assert.ok(before > 0 && before < 25, 'the queue is part way through: ' + before);
    updater.stop();
    await clock.advance(6 * HOUR);
    assert.equal(reads.length, before, 'no read after stop');
    assert.equal(clock.pending(), 0, 'no timer left behind');
    assert.equal((await updater.refresh('')).ok, false, 'a refresh after stop does nothing');
    assert.equal(reads.length, before);
    updater.start(); // a new start (tests only; the app quits) carries on with the accounts that were not read
    await clock.advance(10 * MIN);
    assert.equal(new Set(reads.map((r) => r.id)).size, 25);
  } finally { done(dir); }
});
