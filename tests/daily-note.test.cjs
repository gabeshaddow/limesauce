// Agent day note (DIRECTIVE-UPGRADES-16 item 9): plain-script numbers, the "What the agents did" lines, the guard,
// merge without duplicates, the Base, Home's days/rank, the in-app watcher and a silent script run.
'use strict';
require('./fixtures/mapped-vault.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const N = require('../daily-numbers.cjs');
const D = require('../daily-note.cjs');

const DAY = '2026-10-20';
const [start] = N.dayBounds(DAY);
const at = (h, m = 0) => start + (h * 60 + m) * 60000;
const tmpVault = () => fs.mkdtempSync(path.join(os.tmpdir(), 'daynote-'));

test('counts from the real file shapes, only for that day', () => {
  const gens = [
    { modelId: 'music-yue2', status: 'success', media: [{}], ts: at(10) }, { modelId: 'music-yue2', status: 'error', media: [], ts: at(11) },
    { modelId: 'abc', status: 'success', media: [{}], ts: at(12) }, { modelId: 'abc', status: 'success', media: [{}], ts: at(-2) },
  ];
  assert.equal(N.songsMade(gens, DAY), 1);
  assert.equal(N.rendersMade(gens, DAY), 1);
  assert.equal(N.clipsMade({ jobs: [{ status: 'completed', finishedAt: at(9), clips: [1, 2, 3] }, { status: 'error', finishedAt: at(9), clips: [1] }] }, DAY), 3);
  assert.equal(N.postsOut({ posts: [{ state: 'scheduled', at: new Date(at(15)).toISOString() }, { state: 'draft', at: new Date(at(15)).toISOString() }] }, DAY), 1);
  const m = N.moneyMoves({ plays: [{ title: 'Fireplace play', createdAt: new Date(at(8)).toISOString(), steps: [{ title: 'Verify audio', status: 'done', finishedAt: new Date(at(9)).toISOString() }] }] }, DAY);
  assert.equal(m.count, 2); assert.deepEqual(m.lines, ['New play: Fireplace play', 'Step done: Verify audio (Fireplace play)']);
});

test('YouTube views use exact counts of the same source only; rounded flat-list counts are ignored', () => {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE channels (id TEXT, name TEXT, handle TEXT, role TEXT); CREATE TABLE channel_snapshots (channel_id TEXT, at INTEGER, subscribers INTEGER);
    CREATE TABLE videos (id TEXT, channel_id TEXT, title TEXT); CREATE TABLE snapshots (video_id TEXT, at INTEGER, views INTEGER, source TEXT);`);
  db.prepare('INSERT INTO channels VALUES (?,?,?,?)').run('UC1', 'Sam Rivera', '@SamRivera', 'own');
  db.prepare('INSERT INTO channel_snapshots VALUES (?,?,?)').run('UC1', at(-5), 803); db.prepare('INSERT INTO channel_snapshots VALUES (?,?,?)').run('UC1', at(14), 806);
  for (const [id, t] of [['a', 'Settle In Tonight'], ['b', 'Old hit'], ['c', 'Short']]) db.prepare('INSERT INTO videos VALUES (?,?,?)').run(id, 'UC1', t);
  const snap = db.prepare('INSERT INTO snapshots VALUES (?,?,?,?)');
  snap.run('a', at(-3), 1950, 'YouTube RSS'); snap.run('a', at(20), 2002, 'YouTube RSS');        // +52 exact
  snap.run('b', at(-3), 377000, 'yt-dlp channel tab'); snap.run('b', at(20), 378000, 'yt-dlp channel tab'); // rounded: ignored
  snap.run('c', at(-3), 40, 'yt-dlp shorts tab'); snap.run('c', at(20), 140, 'YouTube RSS');      // different sources: ignored
  const y = N.ytNumbers(db, DAY);
  assert.equal(y.yt_views, 52); assert.equal(y.yt_videos_measured, 1); assert.equal(y.yt_subscribers, 806);
  assert.equal(y.yt_top_video, 'Settle In Tonight'); assert.equal(y.yt_top_video_views, 52);
  assert.equal(N.ytNumbers(db, '2026-10-10').yt_views, null);
});

test('activity lines: jobs and Hermes crons grouped per day, each with a link and key', () => {
  const jl = D.jobLines([{ id: 'clips:1', kind: 'clips', status: 'done', title: 'Clips: Big Sample', updatedAt: new Date(at(19, 3)).toISOString(), result: { clips: 3 } },
    { id: 'faceless:2', kind: 'faceless', status: 'error', title: 'Faceless: x', error: 'GPU busy', updatedAt: new Date(at(9)).toISOString() },
    { id: 'old', kind: 'clips', status: 'done', title: 'old', updatedAt: new Date(at(-30)).toISOString() }], DAY, { 'clips:1': 'C:/Users/x/Videos/Mission Control/Clips/Big' });
  assert.equal(jl.length, 2);
  assert.equal(jl[0], '- 19:03 [Job] Clips: Big Sample: finished, 3 clips. [output](<file:///C:/Users/x/Videos/Mission%20Control/Clips/Big>) %%k:job:clips:1:done%%');
  assert.match(jl[1], /\[Job\] Faceless: x: failed \(GPU busy\)\. \[\[Agents\/Findings\/Faceless Findings\|Faceless findings\]\] %%k:job:faceless:2:error%%$/);
  const cl = D.cronLines([{ job_id: 'c1', status: 'completed', started_at: new Date(at(2)).toISOString() }, { job_id: 'c1', status: 'failed', started_at: new Date(at(8)).toISOString() }, { job_id: 'c1', status: 'running', started_at: new Date(at(9)).toISOString() }],
    { c1: { name: 'idea-engine-6h' } }, DAY, path.join(os.tmpdir(), 'no-such-output'));
  assert.deepEqual(cl, ['- 02:00 [Hermes cron] idea-engine-6h ran 2 times, 1 failed (last 08:00). %%k:cron:c1:2026-10-20%%']);
});

test('the note: written in Agents through the guard, front matter numbers, re-runs merge by key without duplicates', () => {
  const v = tmpVault(); const n = D.createDailyNote({ vaultRoot: v, now: () => at(23, 55) });
  const l1 = D.line({ at: at(7), source: 'Hermes cron', text: 'yt-daily ran 1 time, all ok.', key: 'cron:y:' + DAY });
  const r1 = n.writeDay(DAY, { numbers: { yt_views: 72, yt_subscribers: 803, songs_made: 7, renders_made: 5, clips_made: 5, posts_out: 0, money_moves: 0, needs_me: 34 }, lines: [l1], moneyLines: [] });
  assert.equal(r1.file, 'Agents/Daily/2026-10-20.md');
  const md = fs.readFileSync(path.join(v, r1.file), 'utf8');
  assert.match(md, /^---\ntitle: "Agent day 2026-10-20"\ntype: "agent-daily"\ndate: 2026-10-20\n/);
  assert.match(md, /\nyt_views: 72\n/); assert.match(md, /\nneeds_me: 34\n/); assert.match(md, /\nagent_runs: 1\n/); assert.match(md, /\nnumbers_at: "2026-10-20 23:55"\n/);
  assert.match(md, /\| Songs made \| 7 \|/); assert.match(md, /\[\[9 History\/Journal\/2026-10-20\]\]/);
  assert.ok(!/\u2014/.test(md), 'no em dashes');
  // same key again with a new count replaces the line; a new key adds one; needs_me undefined keeps 34
  const l1b = D.line({ at: at(7), source: 'Hermes cron', text: 'yt-daily ran 2 times, all ok.', key: 'cron:y:' + DAY });
  const l2 = D.line({ at: at(3), source: 'Job', text: 'Clips: x: finished.', key: 'job:x:done' });
  const r2 = n.writeDay(DAY, { numbers: { yt_views: 80, needs_me: undefined }, lines: [l1b, l2] });
  const md2 = fs.readFileSync(path.join(v, r2.file), 'utf8');
  assert.equal(r2.lines, 2); assert.match(md2, /ran 2 times/); assert.ok(!/ran 1 time/.test(md2)); assert.match(md2, /\nneeds_me: 34\n/); assert.match(md2, /\nyt_views: 80\n/);
  assert.ok(md2.indexOf('03:00 [Job]') < md2.indexOf('07:00 [Hermes cron]'), 'sorted by time');
  assert.equal(n.writeDay(DAY, { lines: [l1b, l2] }).changed, false, 'unchanged run writes nothing');
  // the guard: the same writer refuses the owner's journal
  const g = require('../vault-guard.cjs').createVaultGuard({ vaultRoot: v });
  assert.throws(() => g.writeFileSync(path.join(v, '9 History/Journal', DAY + '.md'), 'x', { actor: 'agent' }), /belongs to the owner/);
});

test('readDays returns the last n days oldest first, nulls where no note exists', () => {
  const v = tmpVault(); const n = D.createDailyNote({ vaultRoot: v });
  n.writeDay('2026-10-19', { numbers: { yt_views: 640, yt_top_video: 'Kid Example "studio"' } });
  const days = D.readDays({ vaultRoot: v, count: 3, now: at(12) });
  assert.deepEqual(days.map((d) => d.date), ['2026-10-18', '2026-10-19', '2026-10-20']);
  assert.equal(days[1].yt_views, 640); assert.equal(days[1].yt_top_video, 'Kid Example "studio"'); assert.equal(days[0].yt_views, null); assert.equal(days[2].exists, false);
});

test('the Base charts the day notes: every formula used is defined, the folder filter matches', () => {
  const y = D.BASE_YAML;
  assert.match(y, /file\.inFolder\("Agents\/Daily"\)/);
  const defined = new Set([...y.matchAll(/^ {2}([a-z_]+): '/gm)].map((m) => m[1]));
  for (const m of y.matchAll(/formula\.([a-z_]+)/g)) assert.ok(defined.has(m[1]), 'formula ' + m[1] + ' is defined');
  for (const k of ['yt_views', 'yt_subscribers', 'songs_made', 'money_moves', 'needs_me']) assert.match(y, new RegExp(`- ${k}\\n`));
});

test('Home extras: days for the strip and Needs me cards ranked with reasons', async () => {
  const v = tmpVault(); const d = fs.mkdtempSync(path.join(os.tmpdir(), 'homex-'));
  fs.mkdirSync(path.join(v, '0 Home')); fs.writeFileSync(path.join(v, '0 Home/Current Priorities.md'), '# P\n\n## Now\n\n| A | B | C |\n|---|---|---|\n| [[90 Day Music Campaign]] | Oct | Active |\n');
  fs.writeFileSync(path.join(d, 'offers.json'), JSON.stringify({ offers: [{ id: 'of1', state: 'open', type: 'song.created', title: 'Release "X"', why: 'New song', createdAt: new Date().toISOString() }] }));
  D.createDailyNote({ vaultRoot: v }).writeDay(N.dayKey(Date.now()), { numbers: { yt_views: 9, needs_me: 1 } });
  const x = require('../home-now.cjs').createHomeExtras({ vaultRoot: v, dataDir: d, fetchImpl: async () => { throw new Error('offline'); } });
  const days = x.days(7);
  assert.equal(days.days.length, 7); assert.equal(days.days[6].yt_views, 9); assert.match(days.note, /^Agents\/Daily\/\d{4}-\d\d-\d\d\.md$/);
  const all = await x.rank(); assert.equal(all.count, 1); assert.equal(all.top.reason, 'Moves: 90 campaign, a release can earn, about 3 min');
  const cards = await x.rank([{ id: 'offer:of1', title: 'Release "X"', why: 'New song', offerId: 'of1' }]); assert.equal(cards.ranked[0].offerType, 'song.created');
});

test('the in-app watcher runs the script once after a job finishes, never on first sight', () => {
  let listener = null; let list = [{ id: 'a', status: 'done' }, { id: 'b', status: 'running' }]; const spawned = []; const timers = [];
  const core = { list: () => list, onChange: (fn) => { listener = fn; return () => {}; } };
  const w = D.watch({ core, nodeExe: 'node.exe', spawnImpl: (exe, args) => { spawned.push(args[0]); return { on: () => {} }; }, setTimeoutImpl: (fn) => { timers.push(fn); return 1; }, setIntervalImpl: () => 0 });
  assert.equal(timers.length, 0, 'jobs already finished at start do not trigger');
  list = [{ id: 'a', status: 'done' }, { id: 'b', status: 'done' }]; listener();
  assert.equal(timers.length, 1); timers[0]();
  assert.equal(spawned.length, 1); assert.match(spawned[0], /scripts[\\/]daily-note\.cjs$/); assert.equal(w.runs(), 1);
  listener(); assert.equal(timers.length, 1, 'no change, no new run');
});

test('the script is silent on success and writes the day note (temp vault, real data, one day)', () => {
  const v = tmpVault(); fs.mkdirSync(path.join(v, '0 Home'));
  const out = execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'daily-note.cjs'), '--day', '2026-10-20'], { env: { ...process.env, CC_VAULT: v, CC_DATA_DIR: require('./fixtures/mapped-vault.cjs').dataDir() }, encoding: 'utf8', timeout: 120000 });
  assert.equal(out.trim(), '');
  assert.ok(fs.existsSync(path.join(v, 'Agents/Daily/2026-10-20.md')));
  assert.ok(fs.existsSync(path.join(v, 'Agents/Agent Days.base')));
});

test('songs from both engines count as songs, and no sound counts as a picture or video', () => {
  const ts = Date.parse(DAY + 'T10:00:00');
  const gens = ['music-yue2', 'music-acestep', 'music-sfx', 'krea'].map((modelId) => ({ modelId, status: 'success', media: [{}], ts }));
  assert.equal(N.songsMade(gens, DAY), 2);
  assert.equal(N.rendersMade(gens, DAY), 1);
});
