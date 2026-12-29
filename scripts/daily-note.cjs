#!/usr/bin/env node
// Agent day notes (DIRECTIVE-UPGRADES-16 item 9): numbers and "What the agents did" for Daily/YYYY-MM-DD.md.
// Plain script, no model. Silent on success (the Hermes cron mc-daily-note delivers stdout, empty = nothing sent).
//   node scripts/daily-note.cjs                 yesterday and today (the cron, daily 23:55 Los Angeles time)
//   node scripts/daily-note.cjs --day 2026-10-20
//   node scripts/daily-note.cjs --backfill 14   the last 14 days, today included
//   add --print for a summary, --json for the numbers as JSON
// Needs system Node 22.5+ (node:sqlite for the Studio IQ index, jobs.db and the Hermes run history).
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.join(__dirname, '..');
const P = require(path.join(ROOT, 'paths.cjs'));
const N = require(path.join(ROOT, 'daily-numbers.cjs'));
const D = require(path.join(ROOT, 'daily-note.cjs'));
const R = require(path.join(ROOT, 'needs-rank.cjs'));

const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const has = (k) => args.includes(k);
const readJson = (f, fb) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return fb; } };
const sqlite = (f) => { try { if (!fs.existsSync(f)) return null; const { DatabaseSync } = require('node:sqlite'); return new DatabaseSync(f, { readOnly: true }); } catch { return null; } };
async function getJson(url, ms = 4000) { try { const r = await fetch(url, { signal: AbortSignal.timeout(ms) }); return r.ok ? await r.json() : null; } catch { return null; } }

async function main() {
  const vaultRoot = process.env.CC_VAULT || require(path.join(ROOT, 'vault-config.cjs')).VAULT;
  const dataDir = process.env.CC_DATA_DIR || P.DATA_DIR;
  if (!vaultRoot || !fs.existsSync(vaultRoot)) { console.log('daily-note: the Obsidian vault was not found'); return 1; }
  const today = N.dayKey(Date.now());
  let days;
  if (opt('--day')) days = [opt('--day')];
  else if (opt('--backfill')) { const n = Math.max(1, Math.min(60, Number(opt('--backfill')) || 14)); days = Array.from({ length: n }, (_, i) => N.dayKey(new Date(new Date().setHours(12, 0, 0, 0) - (n - 1 - i) * 86400000))); }
  else days = [N.dayKey(new Date(new Date().setHours(12, 0, 0, 0) - 86400000)), today];

  // sources, read once
  const jdb = sqlite(path.join(dataDir, 'jobs.db'));
  const jobs = jdb ? jdb.prepare('SELECT data FROM jobs ORDER BY updated_at').all().map((r) => JSON.parse(r.data)) : [];
  const clipsDoc = readJson(path.join(dataDir, 'clips-jobs.json'), { jobs: [] });
  const outFolders = {}; for (const c of clipsDoc.jobs || []) if (c.libDir) outFolders['clips:' + c.id] = c.libDir;
  const approvals = []; // NEXORA approvals are gone; Control > Approvals (Phase 4) feeds this from Hermes
  const cronHome = path.join(P.HERMES_HOME, 'cron');
  const cronJobs = (readJson(path.join(cronHome, 'jobs.json'), { jobs: [] }).jobs) || [];
  const cronById = Object.fromEntries(cronJobs.map((j) => [j.id, j]));
  const xdb = sqlite(path.join(cronHome, 'executions.db'));
  const execs = xdb ? xdb.prepare('SELECT job_id, status, claimed_at, started_at, finished_at FROM executions').all() : [];

  const note = D.createDailyNote({ vaultRoot });
  // The Base that charts every day; written once, then it is the owner's to tweak (never overwritten).
  const baseAbs = path.join(vaultRoot, D.BASE_REL);
  if (!fs.existsSync(baseAbs)) require(path.join(ROOT, 'vault-guard.cjs')).createVaultGuard({ vaultRoot }).writeFileSync(baseAbs, D.BASE_YAML, { actor: 'agent' });

  const cache = {}; const report = [];
  for (const day of days) {
    const nums = N.collect(day, { ...N.defaultSources(), dataDir }, cache);
    const numbers = { ...nums };
    numbers.yt_top_video_url = nums.yt_top_video_id ? 'https://youtu.be/' + nums.yt_top_video_id : null;
    if (day === today) numbers.needs_me = R.collectWaiting({ dataDir, jobs, approvals, crons: cronJobs }).length;
    else delete numbers.needs_me; // no dated history of the board; a past day keeps what its own run wrote
    const lines = [...D.jobLines(jobs, day, outFolders), ...D.cronLines(execs, cronById, day, path.join(cronHome, 'output'))];
    const r = note.writeDay(day, { numbers, lines, moneyLines: nums.moneyLines, runNotes: [] });
    report.push({ day, file: r.file, lines: r.lines, changed: r.changed, ...Object.fromEntries(D.NUMBER_KEYS.map((k) => [k, r.fm[k] ?? null])) });
  }
  if (has('--json')) console.log(JSON.stringify(report, null, 1));
  else if (has('--print')) for (const r of report) console.log(`${r.day}  views ${r.yt_views ?? '-'}  subs ${r.yt_subscribers ?? '-'}  posts ${r.posts_out}  songs ${r.songs_made}  renders ${r.renders_made}  clips ${r.clips_made}  money ${r.money_moves}  needs ${r.needs_me ?? '-'}  lines ${r.lines}${r.changed ? '' : '  (unchanged)'}  top: ${r.yt_top_video || '-'}`);
  return 0;
}

// exitCode, not process.exit(): exiting while fetch handles close trips a libuv assert on Windows (status 3221226505).
main().then((c) => { process.exitCode = c || 0; }, (e) => { console.log('daily-note failed: ' + (e && e.message || e)); process.exitCode = 1; });
