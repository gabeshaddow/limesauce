'use strict';
// One row per video with its newest numbers, kept up to date from the snapshots table. The YouTube page used to
// work these out from every snapshot on every visit; at 2.9 million snapshots that took minutes and blocked the
// server, and a running refresh made it start again each time. Now only videos with new snapshots are redone.
// The first build of a big index runs in short slices so the server keeps answering while it works.
const EXACT = (a) => `(${a}.views < 1000 OR (${a}.views < 10000 AND ${a}.views % 100 != 0) OR (${a}.views >= 10000 AND ${a}.views % 1000 != 0))`;
const GAP = 1200000; // views per hour needs two exact counts at least 20 minutes apart

const SCHEMA = `
CREATE TABLE IF NOT EXISTS video_stats (
  video_id TEXT PRIMARY KEY, at INTEGER, views INTEGER, likes INTEGER, comments INTEGER, first_at INTEGER, snaps INTEGER,
  exact_at INTEGER, exact_views INTEGER, prev_at INTEGER, prev_views INTEGER
);
CREATE TABLE IF NOT EXISTS video_stats_state (id INTEGER PRIMARY KEY CHECK (id = 1), mark INTEGER NOT NULL, cursor TEXT);
`;

function createSummary(db) {
  db.exec(SCHEMA);
  const maxRow = db.prepare('SELECT COALESCE(MAX(rowid), 0) m FROM snapshots');
  const getState = db.prepare('SELECT mark, cursor FROM video_stats_state WHERE id = 1');
  const setState = db.prepare('INSERT OR REPLACE INTO video_stats_state (id, mark, cursor) VALUES (1, ?, ?)');
  const latest = db.prepare('SELECT at, views, likes, comments FROM snapshots WHERE video_id = ? ORDER BY at DESC LIMIT 1');
  const span = db.prepare('SELECT MIN(at) a, COUNT(*) n FROM snapshots WHERE video_id = ?');
  const exact = db.prepare(`SELECT s.at, s.views FROM snapshots s WHERE s.video_id = ? AND s.at <= ? AND ${EXACT('s')} ORDER BY s.at DESC LIMIT 1`);
  const put = db.prepare('INSERT OR REPLACE INTO video_stats VALUES (?,?,?,?,?,?,?,?,?,?,?)');
  const add = db.prepare('INSERT OR IGNORE INTO video_stats VALUES (?,?,?,?,?,?,?,?,?,?,?)');
  const drop = db.prepare('DELETE FROM video_stats WHERE video_id = ?');
  const nextIds = db.prepare('SELECT id FROM videos WHERE id > ? ORDER BY id LIMIT 50');
  const changed = db.prepare('SELECT DISTINCT video_id id FROM snapshots WHERE rowid > ? AND rowid <= ?');
  const FAR = Number.MAX_SAFE_INTEGER;

  // Reading is the slow part, so it happens before the write lock is taken; a crawl can then write in between.
  function read(id, write = put) {
    const l = latest.get(id); if (!l) return () => drop.run(id);
    const sp = span.get(id), e = exact.get(id, FAR), p = e ? exact.get(id, e.at - GAP) : null;
    return () => write.run(id, l.at, l.views, l.likes, l.comments, sp.a, sp.n, e ? e.at : null, e ? e.views : null, p ? p.at : null, p ? p.views : null);
  }
  // A savepoint, so this also works for a caller that is already inside a transaction.
  function tx(fn) { db.exec('SAVEPOINT siq_summary'); try { fn(); db.exec('RELEASE siq_summary'); } catch (err) { try { db.exec('ROLLBACK TO siq_summary; RELEASE siq_summary'); } catch { /* already rolled back */ } throw err; } }

  /** Work for up to budgetMs. Returns true when the summary matches every snapshot. */
  function step(budgetMs = 150) {
    const until = Date.now() + budgetMs;
    for (;;) {
      const top = maxRow.get().m;
      let st = getState.get();
      // No summary yet, or the index was replaced by an older one: start from the first video.
      if (!st || st.mark > top) { tx(() => { db.exec('DELETE FROM video_stats'); setState.run(top, ''); }); st = { mark: top, cursor: '' }; }
      if (st.cursor != null) {
        const ids = nextIds.all(st.cursor).map((r) => r.id);
        const writes = ids.map((id) => read(id));
        tx(() => { writes.forEach((w) => w()); setState.run(st.mark, ids.length ? ids[ids.length - 1] : null); });
      } else if (st.mark < top) {
        const to = Math.min(top, st.mark + 400);
        const writes = changed.all(st.mark, to).map((r) => read(r.id));
        tx(() => { writes.forEach((w) => w()); setState.run(to, null); });
      } else return true;
      if (Date.now() >= until) return false;
    }
  }
  /** Bring these videos in now, before the first build reaches them. A row another process just added is newer, so it stays. */
  function ensure(ids) { if (!ids.length) return; const writes = ids.map((id) => read(id, add)); tx(() => writes.forEach((w) => w())); }
  /** null when the first build is finished, else how far it is. */
  function building() {
    const st = getState.get(); if (st && st.cursor == null) return null;
    const total = db.prepare('SELECT COUNT(*) n FROM videos').get().n;
    return { done: st ? db.prepare('SELECT COUNT(*) n FROM videos WHERE id <= ?').get(st.cursor).n : 0, total };
  }
  return { step, ensure, building, top: () => maxRow.get().m };
}
module.exports = { createSummary, EXACT, GAP };
