// Automations parsing: pure node with fixture files. No hermes.exe is run; the
// trigger path is exercised through an injected exec stub.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createAutomations, humanSchedule, statusOf, parseRunFilename, parseRunHeader, cleanRunMarkdown, dailyState, scheduleCards, deliveryReason } = require('../automations.cjs');

const NOW = new Date(2026, 9, 16, 22, 30, 0); // local 2026-10-16 22:30

function fixture({ withExe = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-auto-'));
  const hermes = path.join(root, 'hermes');
  fs.mkdirSync(path.join(hermes, 'cron', 'output'), { recursive: true });
  const jobs = {
    updated_at: '2026-10-16T22:09:29-07:00',
    jobs: [
      { id: 'aaa111', name: 'daily-digest', prompt: 'You are the daily news job...', no_agent: false, schedule: { kind: 'cron', expr: '0 7 * * *', display: 'every day at 7am' }, enabled: true, state: 'scheduled', next_run_at: '2026-10-17T07:00:00-07:00', last_run_at: '2026-10-16T07:02:56-07:00', last_status: 'ok', last_error: null, deliver: 'discord:123', repeat: { completed: 4 } },
      { id: 'bbb222', name: 'friday-winddown', prompt: 'Wind down', no_agent: false, schedule: { kind: 'cron', expr: '30 16 * * 5' }, enabled: true, state: 'scheduled', next_run_at: '2026-10-23T16:30:00-07:00', last_run_at: '2026-10-16T16:30:30-07:00', last_status: 'error', last_error: 'ImportError: anthropic missing', failure_streak: 1, deliver: 'discord:456' },
      { id: 'ccc333', name: 'nightly-backup', prompt: '', script: 'nightly_backup.py', no_agent: true, schedule: { kind: 'cron', expr: '0 2 * * *' }, enabled: true, state: 'scheduled', next_run_at: '2026-10-17T02:00:00-07:00', last_run_at: '2026-10-16T02:00:32-07:00', last_status: 'ok', deliver: 'discord:789' },
      { id: 'ddd444', name: 'weekly-audit', prompt: 'Audit deps', no_agent: false, schedule: { kind: 'cron', expr: '0 9 * * 0' }, enabled: true, state: 'scheduled', next_run_at: '2026-10-18T09:00:00-07:00', last_run_at: null, last_status: null, deliver: 'discord:789' },
      { id: 'eee555', name: 'memory-sync', prompt: '', script: 'sync.py', no_agent: true, schedule: { kind: 'interval', minutes: 60 }, enabled: false, state: 'paused', next_run_at: null, last_run_at: '2026-10-10T02:00:32-07:00', last_status: 'ok', deliver: 'local' },
    ],
  };
  fs.writeFileSync(path.join(hermes, 'cron', 'jobs.json'), JSON.stringify(jobs));
  const out = (id, file, body) => { fs.mkdirSync(path.join(hermes, 'cron', 'output', id), { recursive: true }); fs.writeFileSync(path.join(hermes, 'cron', 'output', id, file), body); };
  out('aaa111', '2026-10-15_07-03-55.md', '# Cron Job: daily-digest\r\n\r\n**Job ID:** aaa111\r\n**Run Time:** 2026-10-15 07:03:55\r\n\r\n## Prompt\r\n\r\n[IMPORTANT: You are running as a scheduled cron job. DELIVERY: blah]\r\n\r\nYou are the daily news job.\r\n\r\n## Output\r\n\r\nDigest body');
  out('aaa111', '2026-10-16_07-02-56.md', '# Cron Job: daily-digest\n\n**Job ID:** aaa111\n**Run Time:** 2026-10-16 07:02:56\n\n## Output\n\nToday digest');
  out('aaa111', 'notes.txt', 'ignored');
  out('bbb222', '2026-10-16_16-30-29.md', '# Cron Job: friday-winddown (FAILED)\n\n**Job ID:** bbb222\n**Run Time:** 2026-10-16 16:30:29\n\n## Error\n\nImportError');
  out('ccc333', '2026-10-16_02-00-31.md', '# Cron Job: nightly-backup\n\n**Job ID:** ccc333\n**Run Time:** 2026-10-16 02:00:31\n**Mode:** no_agent (script)\n\n---\n\nbackup OK');
  out('ccc333', '2026-10-09_02-00-31.md', '# Cron Job: nightly-backup (FAILED)\n\n**Mode:** no_agent (script)\n\nold failure');
  const hermesExe = path.join(hermes, 'hermes.exe');
  if (withExe) fs.writeFileSync(hermesExe, 'bin');
  return { root, hermes, hermesExe };
}

test('humanSchedule: display wins, cron and interval derive plain language', () => {
  assert.equal(humanSchedule({ kind: 'cron', expr: '0 7 * * *', display: 'every day at 7am' }), 'every day at 7am');
  assert.equal(humanSchedule({ kind: 'cron', expr: '30 16 * * 5' }), 'every Friday at 4:30pm');
  assert.equal(humanSchedule({ kind: 'cron', expr: '0 8 * * 1-5' }), 'weekdays at 8am');
  assert.equal(humanSchedule({ kind: 'cron', expr: '0 9 * * 0' }), 'every Sunday at 9am');
  assert.equal(humanSchedule({ kind: 'cron', expr: '0 0 * * *' }), 'every day at 12am');
  assert.equal(humanSchedule({ kind: 'cron', expr: '15 2 1 * *' }), '15 2 1 * *');
  assert.equal(humanSchedule({ kind: 'interval', minutes: 60 }), 'every 1 hour');
  assert.equal(humanSchedule({ kind: 'interval', minutes: 90 }), 'every 90 minutes');
  assert.equal(humanSchedule(null), 'unknown schedule');
});

test('statusOf maps ok / failed / never', () => {
  assert.equal(statusOf({ last_run_at: 'x', last_status: 'ok' }), 'ok');
  assert.equal(statusOf({ last_run_at: 'x', last_status: 'error' }), 'failed');
  assert.equal(statusOf({ last_run_at: null, last_status: null }), 'never');
  assert.equal(statusOf({ last_run_at: 'x', last_status: null, last_error: 'boom' }), 'failed');
});

test('run file names and headers parse; non-matching files are ignored', () => {
  const r = parseRunFilename('2026-10-16_07-02-56.md');
  assert.ok(r && r.atMs === new Date(2026, 9, 16, 7, 2, 56).getTime());
  assert.equal(parseRunFilename('notes.txt'), null);
  assert.equal(parseRunFilename('../2026-10-16_07-02-56.md'), null);
  const h = parseRunHeader('# Cron Job: x (FAILED)\n\n**Mode:** no_agent (script)\n**Run Time:** 2026-10-16 16:30:29\n');
  assert.deepEqual(h, { name: 'x', status: 'failed', mode: 'script', runTime: '2026-10-16 16:30:29' });
  assert.equal(parseRunHeader('# Cron Job: y\n\nbody').status, 'ok');
  assert.ok(cleanRunMarkdown('## Prompt\r\n\r\n[IMPORTANT: You are running as a scheduled cron job. x]\r\n\r\nreal').includes('[scheduler preamble removed]'));
  assert.ok(!cleanRunMarkdown('[IMPORTANT: You are running as a scheduled cron job. x]\nreal').includes('DELIVERY'));
});

test('listJobs: shape, status mapping, type, run counts, sorted by next run', () => {
  const f = fixture();
  const a = createAutomations({ hermesHome: f.hermes, hermesExe: f.hermesExe, now: () => NOW.getTime() });
  const r = a.listJobs();
  assert.equal(r.ok, true);
  assert.equal(r.jobs.length, 5);
  assert.equal(r.runSupport.supported, true);
  const by = Object.fromEntries(r.jobs.map(j => [j.id, j]));
  assert.equal(by.aaa111.lastStatus, 'ok');
  assert.equal(by.aaa111.type, 'agent');
  assert.equal(by.aaa111.runCount, 2, 'only timestamp-named .md files count as runs');
  assert.equal(by.aaa111.lastRunFile, '2026-10-16_07-02-56.md');
  assert.equal(by.aaa111.schedule, 'every day at 7am');
  assert.equal(by.bbb222.lastStatus, 'failed');
  assert.equal(by.bbb222.lastError, 'ImportError: anthropic missing');
  assert.equal(by.bbb222.schedule, 'every Friday at 4:30pm');
  assert.equal(by.ccc333.type, 'script');
  assert.equal(by.ccc333.script, 'nightly_backup.py');
  assert.equal(by.ddd444.lastStatus, 'never');
  assert.equal(by.ddd444.runCount, 0);
  assert.equal(by.eee555.enabled, false);
  assert.equal(by.eee555.schedule, 'every 1 hour');
  assert.equal(by.eee555.deliver, 'local');
  // sorted by nextRunAt ascending, jobs without a next run last
  assert.deepEqual(r.jobs.map(j => j.id), ['ccc333', 'aaa111', 'ddd444', 'bbb222', 'eee555']);
  // nothing secret-looking leaks: prompt is a short preview only
  assert.ok(by.aaa111.promptPreview.length <= 160);
});

test('listJobs reports a readable error when jobs.json is missing', () => {
  const a = createAutomations({ hermesHome: path.join(os.tmpdir(), 'cc-auto-missing-' + Date.now()), hermesExe: null });
  const r = a.listJobs();
  assert.equal(r.ok, false);
  assert.deepEqual(r.jobs, []);
  assert.match(r.error, /^No planned jobs on this PC yet\.$/, "plain words, no path");
  assert.equal(r.runSupport.supported, false);
});

test('runs(jobId): newest first with status from the header; readRun validates names', () => {
  const f = fixture();
  const a = createAutomations({ hermesHome: f.hermes, hermesExe: f.hermesExe, now: () => NOW.getTime() });
  const r = a.runs('aaa111');
  assert.equal(r.ok, true);
  assert.deepEqual(r.runs.map(x => x.file), ['2026-10-16_07-02-56.md', '2026-10-15_07-03-55.md']);
  assert.equal(a.runs('bbb222').runs[0].status, 'failed');
  assert.equal(a.runs('ccc333').runs[0].mode, 'script');
  assert.deepEqual(a.runs('nope').runs, []);
  assert.equal(a.runs('../x').ok, false);
  const doc = a.readRun('aaa111', '2026-10-15_07-03-55.md');
  assert.equal(doc.ok, true);
  assert.ok(doc.content.includes('[scheduler preamble removed]'));
  assert.ok(!doc.content.includes('\r'));
  assert.equal(a.readRun('aaa111', 'notes.txt').ok, false);
  assert.equal(a.readRun('aaa111', '..\\..\\jobs.json').ok, false);
  assert.equal(a.readRun('aaa111', '2026-10-01_00-00-00.md').ok, false);
});

test('runsToday and recentFailures use the local date and run headers', () => {
  const f = fixture();
  const a = createAutomations({ hermesHome: f.hermes, hermesExe: f.hermesExe, now: () => NOW.getTime() });
  const today = a.runsToday();
  assert.deepEqual(today.map(x => x.file), ['2026-10-16_16-30-29.md', '2026-10-16_07-02-56.md', '2026-10-16_02-00-31.md']);
  assert.equal(today[0].status, 'failed');
  const fails = a.recentFailures(7);
  assert.equal(fails.length, 1, 'the 7-day-old backup failure is outside the window and the winddown failure is not duplicated');
  assert.equal(fails[0].jobId, 'bbb222');
  assert.equal(fails[0].error, 'ImportError: anthropic missing');
  assert.equal(a.recentFailures(30).length, 2);
});

test('run(jobId): refuses without hermes.exe, unknown ids, and calls `hermes cron run <id>` otherwise', async () => {
  const noExe = fixture({ withExe: false });
  const a0 = createAutomations({ hermesHome: noExe.hermes, hermesExe: noExe.hermesExe });
  const r0 = await a0.run('aaa111');
  assert.equal(r0.ok, false);
  assert.match(r0.error, /hermes\.exe not found/);
  assert.match(r0.manual, /hermes cron run/);

  const f = fixture();
  const calls = [];
  const exec = async (file, args) => { calls.push([file, args]); return { code: 0, stdout: 'Job aaa111 will run on the next tick', stderr: '' }; };
  const a = createAutomations({ hermesHome: f.hermes, hermesExe: f.hermesExe, exec });
  assert.equal((await a.run('zzz999')).ok, false);
  assert.equal((await a.run('../x')).ok, false);
  const r = await a.run('aaa111');
  assert.equal(r.ok, true);
  assert.deepEqual(calls, [[f.hermesExe, ['cron', 'run', 'aaa111']]]);
  assert.match(r.output, /next tick/);
  const bad = createAutomations({ hermesHome: f.hermes, hermesExe: f.hermesExe, exec: async () => ({ code: 2, stdout: '', stderr: 'no such job' }) });
  const rb = await bad.run('aaa111');
  assert.equal(rb.ok, false);
  assert.match(rb.error, /no such job/);
});

test('dailyState: due / upcoming / done / not-today / disabled, only url and open-path are runnable', () => {
  const daily = [
    { id: 'digest', name: 'Read AI digest', time: '07:05', action: 'url', url: 'https://discord.com/x', enabled: true },
    { id: 'standup', name: 'Standup', time: '08:05', dow: [1, 2, 3, 4, 5], action: 'url', url: 'https://discord.com/y', enabled: true },
    { id: 'late', name: 'Late', time: '23:00', action: 'open-path', path: 'C:/x.log', enabled: true },
    { id: 'sh', name: 'Shell', time: '01:00', action: 'shell', cmd: 'echo hi', enabled: true },
    { id: 'off', name: 'Off', time: '01:00', action: 'url', url: 'https://z', enabled: false },
  ];
  const friday = new Date(2026, 9, 16, 22, 30); // Friday
  const log = { '2026-10-16': ['digest'] };
  const s = Object.fromEntries(dailyState(daily, log, friday).map(x => [x.id, x]));
  assert.equal(s.digest.state, 'done');
  assert.equal(s.standup.state, 'due');
  assert.equal(s.late.state, 'upcoming');
  assert.equal(s.sh.state, 'due');
  assert.equal(s.sh.runnable, false, 'shell actions are never runnable from the UI');
  assert.equal(s.off.state, 'disabled');
  const sunday = new Date(2026, 9, 18, 9, 0);
  assert.equal(Object.fromEntries(dailyState(daily, {}, sunday).map(x => [x.id, x])).standup.state, 'not-today');
});

const FORBIDDEN = 'live adapter send failed: 403 Forbidden (error code: 50001): Missing Access; delivery error: Discord API error (403) (target discord:1)';
const ran = (id, extra = {}) => ({ id, name: 'job-' + id, enabled: true, deliver: 'discord:1', last_run_at: '2026-12-22T09:00:00-08:00', last_status: 'delivery_failed', last_error: null, last_delivery_error: FORBIDDEN, ...extra });

test('a job whose message did not arrive is not a failed job; a real error still is', () => {
  assert.equal(statusOf(ran('a')), 'undelivered');
  assert.equal(statusOf(ran('a', { last_error: 'boom' })), 'failed');
  assert.equal(statusOf(ran('a', { last_status: 'delivery_queued' })), 'ok');
});

test('schedule cards: one for all undelivered messages with the plain reason, one per real failure', () => {
  // last_failure is an old failure Hermes keeps after later good runs: it must not be given as the reason.
  const jobs = [ran('a', { last_failure: { detail: 'old crash' } }), ran('b'), ran('c'), ran('d'), ran('e', { last_status: 'error', last_error: 'interrupted' }), ran('f', { enabled: false }), ran('g', { last_status: 'ok' })];
  const cards = scheduleCards(jobs);
  assert.deepEqual(cards.map((c) => c.title), ['job-e', '4 schedules ran, but their Discord message did not arrive']);
  assert.equal(cards[0].why, 'Scheduled job failed: interrupted');
  assert.equal(cards[1].why, 'Discord refused it: the bot has no access to that channel. job-a, job-b, job-c and 1 more.');
  assert.deepEqual(cards[1].jobIds, ['a', 'b', 'c', 'd']);
  assert.equal(scheduleCards([ran('a')])[0].title, '1 schedule ran, but its Discord message did not arrive');
  assert.match(deliveryReason('Discord send failed: Cannot connect to host discord.com:443 [getaddrinfo failed]'), /could not be reached/);
});

test('Hide on a schedule card lasts until that job goes wrong again, also after a restart', () => {
  const f = fixture(); const jobsFile = path.join(f.hermes, 'cron', 'jobs.json'); const hiddenFile = path.join(f.root, 'schedules-dismissed.json');
  const write = (at) => fs.writeFileSync(jobsFile, JSON.stringify({ jobs: [ran('a', { last_run_at: at }), ran('e', { last_run_at: at, last_status: 'error', last_error: 'boom' })] }));
  const make = () => createAutomations({ hermesHome: f.hermes, hermesExe: f.hermesExe, hiddenFile });
  write('2026-12-22T09:00:00-08:00');
  assert.equal(make().listJobs().needs.length, 2);
  assert.equal(make().hide('a').ok, true); assert.equal(make().hide('e').ok, true); assert.equal(make().hide('zzz').ok, false);
  assert.deepEqual(make().listJobs().needs, []);
  assert.equal(make().listJobs().jobs.length, 2, 'the schedule page still lists them');
  write('2026-12-23T09:00:00-08:00');
  assert.equal(make().listJobs().needs.length, 2);
  // It ran well between the read and the click: nothing to hide, and no error on screen.
  fs.writeFileSync(jobsFile, JSON.stringify({ jobs: [ran('a', { last_status: 'ok' })] }));
  assert.equal(make().hide('a').ok, true);
  // A hide that could not be saved says so.
  write('2026-12-24T09:00:00-08:00');
  const bad = createAutomations({ hermesHome: f.hermes, hermesExe: f.hermesExe, hiddenFile: path.join(jobsFile, 'x.json') });
  assert.equal(bad.hide('a').ok, false);
});
