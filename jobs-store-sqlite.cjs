// Durable job + step store on node:sqlite (jobs-core.cjs owns the logic; this file only persists).
// In the app it opens in-process (Electron 45 has node:sqlite, WAL). Outside it, the file can still run as a tiny
// child process on system Node:
//   node jobs-store-sqlite.cjs dump  FILE   -> prints {"jobs":[...],"steps":[...]} once
//   node jobs-store-sqlite.cjs serve FILE   -> applies one JSON op per stdin line, in order
// Ops: {op:'job', row} | {op:'step', row} | {op:'del', id}. Rows are stored as JSON text plus indexed columns.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, kind TEXT, status TEXT, updated_at TEXT, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS steps (job_id TEXT NOT NULL, name TEXT NOT NULL, idx INTEGER, state TEXT, data TEXT NOT NULL, PRIMARY KEY (job_id, name));
CREATE INDEX IF NOT EXISTS jobs_updated ON jobs (updated_at);
`;

function openSqlite(file, DatabaseSync = require('node:sqlite').DatabaseSync) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
  db.exec(SCHEMA);
  const upJob = db.prepare('INSERT INTO jobs (id, kind, status, updated_at, data) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET kind = excluded.kind, status = excluded.status, updated_at = excluded.updated_at, data = excluded.data');
  const upStep = db.prepare('INSERT INTO steps (job_id, name, idx, state, data) VALUES (?, ?, ?, ?, ?) ON CONFLICT(job_id, name) DO UPDATE SET idx = excluded.idx, state = excluded.state, data = excluded.data');
  const delJob = db.prepare('DELETE FROM jobs WHERE id = ?');
  const delSteps = db.prepare('DELETE FROM steps WHERE job_id = ?');
  function apply(o) {
    if (!o || typeof o !== 'object') return;
    if (o.op === 'job') upJob.run(String(o.row.id), String(o.row.kind || ''), String(o.row.status || ''), String(o.row.updatedAt || ''), JSON.stringify(o.row));
    else if (o.op === 'step') upStep.run(String(o.row.jobId), String(o.row.name), Number(o.row.idx) || 0, String(o.row.state || ''), JSON.stringify(o.row));
    else if (o.op === 'del') { delSteps.run(String(o.id)); delJob.run(String(o.id)); }
  }
  function load() {
    const jobs = db.prepare('SELECT data FROM jobs ORDER BY updated_at').all().map((r) => JSON.parse(r.data));
    const steps = db.prepare('SELECT data FROM steps ORDER BY job_id, idx').all().map((r) => JSON.parse(r.data));
    return { jobs, steps };
  }
  return { apply, load, close: () => db.close(), kind: 'sqlite' };
}

if (require.main === module) {
  const [cmd, file] = process.argv.slice(2);
  const s = openSqlite(file);
  if (cmd === 'dump') { process.stdout.write(JSON.stringify(s.load())); s.close(); }
  else if (cmd === 'serve') {
    let buf = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        if (line.trim()) { try { s.apply(JSON.parse(line)); } catch (e) { process.stderr.write('jobs-store: ' + e.message + '\n'); } }
      }
    });
    process.stdin.on('end', () => { s.close(); process.exit(0); });
  }
}

module.exports = { openSqlite };
