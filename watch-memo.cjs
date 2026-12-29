'use strict';
// v3 Phase 2: memoize an expensive synchronous read (a folder scan, a catalog build) and drop the result when
// any watched folder changes. A TTL is the safety net for changes a watcher can miss (network drives, sleep).
// Watchers are non-persistent, so they never keep the process alive, and are armed on first use.
const fs = require('node:fs');
const path = require('node:path');

// Windows does not move or delete a folder while something inside it is watched, so whoever wants to do that
// asks every watcher in here to let go first. They come back by themselves on the next read after resume().
const all = new Set(), held = new Set();
const within = (d, root) => { const r = path.relative(path.resolve(root), path.resolve(d)); return !r || (!/^\.\.([\\/]|$)/.test(r) && !path.isAbsolute(r)); };
/** Stop watching everything in `folder` until the returned resume() is called. */
function release(folder) {
  held.add(folder);
  for (const letGo of all) letGo(folder);
  return () => { held.delete(folder); };
}

function watchMemo(build, { dirs = [], ttlMs = 60000, now = () => Date.now(), watch = fs.watch } = {}) {
  let memo = null;
  const watchers = new Map(); // folder -> watcher; a folder that is not there yet is tried again on the next read
  let armed = false;
  let builds = 0, hits = 0, invalidations = 0;
  const invalidate = () => { if (memo) invalidations++; memo = null; };
  const arm = () => {
    for (const d of dirs) {
      if (watchers.has(d) || [...held].some((h) => within(d, h))) continue;
      try {
        const w = watch(d, { recursive: true, persistent: false }, invalidate);
        if (w && w.on) w.on('error', () => { drop(d); invalidate(); });
        watchers.set(d, w);
        if (armed) invalidate(); // it arrived after the first read
      } catch { /* folder missing: the TTL still refreshes */ }
    }
    armed = true;
    all.add(letGo);
  };
  const drop = (d) => { const w = watchers.get(d); watchers.delete(d); try { if (w) w.close(); } catch { /* ignore */ } };
  const letGo = (folder) => { for (const d of [...watchers.keys()]) if (within(d, folder)) { drop(d); invalidate(); } };
  /** The cached value for `key` (a change of key, e.g. the media port, rebuilds). */
  function get(key = '') {
    arm();
    if (memo && memo.key === key && now() - memo.at < ttlMs) { hits++; return memo.value; }
    const value = build();
    builds++;
    memo = { key, at: now(), value };
    return value;
  }
  return {
    get,
    invalidate,
    stats: () => ({ builds, hits, invalidations, watching: watchers.size }),
    close: () => { for (const d of [...watchers.keys()]) drop(d); armed = false; all.delete(letGo); },
  };
}

module.exports = { watchMemo, release };
