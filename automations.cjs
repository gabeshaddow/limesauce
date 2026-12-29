// Automations (Phase 6): read-only view of the Hermes cron scheduler plus the
// Mission Control daily checklist.
//
// Sources (all read-only):
// - <hermesHome>/cron/jobs.json            every scheduled job and its last status
// - <hermesHome>/cron/output/<jobId>/*.md  one markdown file per run, named by timestamp
// - config/daily-tasks.json + daily-log.json  Mission Control's own daily checklist
//
// Triggering: `hermes cron run <job_id>` ("Run a job on the next scheduler tick",
// from `hermes cron --help`). That is the only mechanism this module uses; it
// marks the job due and the Hermes scheduler does the work. If hermes.exe is
// missing, run() refuses and runSupport() says why so the UI can show the
// manual instruction instead of a dead button.
//
// Every dependency (fs, exec, clock) is injectable so the parsing is unit-tested
// with fixture files in plain node.
const fsDefault = require('node:fs');
const path = require('node:path');
const childProcess = require('node:child_process');

const RUN_FILE_RE = /^(\d{4})-(\d{2})-(\d{2})_(\d{2})-(\d{2})-(\d{2})\.md$/;
const JOB_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const MAX_RUN_BYTES = 512 * 1024;

const DOW = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function clock12(h, m) {
  const hh = Number(h), mm = Number(m);
  if (!Number.isFinite(hh) || !Number.isFinite(mm)) return null;
  const suffix = hh >= 12 ? 'pm' : 'am';
  const h12 = hh % 12 === 0 ? 12 : hh % 12;
  return mm === 0 ? `${h12}${suffix}` : `${h12}:${String(mm).padStart(2, '0')}${suffix}`;
}

/** Plain-language schedule. Prefers the display Hermes already wrote; derives
    one from the cron expression or interval otherwise. Never throws. */
function humanSchedule(schedule) {
  if (!schedule || typeof schedule !== 'object') return 'unknown schedule';
  if (typeof schedule.display === 'string' && schedule.display.trim()) return schedule.display.trim();
  if (schedule.kind === 'interval') {
    const m = Number(schedule.minutes);
    if (Number.isFinite(m) && m > 0) {
      if (m % 1440 === 0) return `every ${m / 1440} day${m / 1440 === 1 ? '' : 's'}`;
      if (m % 60 === 0) return `every ${m / 60} hour${m / 60 === 1 ? '' : 's'}`;
      return `every ${m} minute${m === 1 ? '' : 's'}`;
    }
    return 'interval';
  }
  const expr = typeof schedule.expr === 'string' ? schedule.expr.trim() : '';
  const parts = expr.split(/\s+/);
  if (parts.length !== 5) return expr || 'unknown schedule';
  const [min, hour, dom, mon, dow] = parts;
  const time = /^\d+$/.test(min) && /^\d+$/.test(hour) ? clock12(hour, min) : null;
  if (!time) return expr;
  if (dom === '*' && mon === '*') {
    if (dow === '*') return `every day at ${time}`;
    if (dow === '1-5') return `weekdays at ${time}`;
    if (dow === '0,6' || dow === '6,0') return `weekends at ${time}`;
    if (/^\d$/.test(dow)) return `every ${DOW[Number(dow)]} at ${time}`;
    if (/^[\d,]+$/.test(dow)) return `${dow.split(',').map(d => DOW[Number(d)] || d).join(', ')} at ${time}`;
  }
  return expr;
}

/** ok | failed | undelivered | never, from jobs.json fields only. Undelivered = the job ran, only its message did not arrive. */
function statusOf(job) {
  if (!job.last_run_at && !job.last_status) return 'never';
  const s = String(job.last_status || '').toLowerCase();
  if (s === 'ok' || s === 'success' || s === 'silent') return 'ok';
  if (s === 'delivery_queued' && !job.last_error) return 'ok'; // ran, its message is still on the way
  if (s === 'delivery_failed' && !job.last_error) return 'undelivered';
  if (!s) return job.last_error ? 'failed' : 'never';
  return 'failed';
}

/** Hermes' delivery error in plain words. */
function deliveryReason(error) {
  const t = String(error || '').replace(/\s+/g, ' ').trim();
  if (!t) return 'Hermes gave no reason';
  const who = /discord/i.test(t) ? 'Discord' : 'The message service';
  if (/missing access|missing permissions|\b403\b/i.test(t)) return `${who} refused it: the bot has no access to that channel`;
  if (/unknown channel|\b404\b/i.test(t)) return `${who} could not find that channel`;
  if (/\b401\b|unauthorized/i.test(t)) return `${who} did not accept the bot's sign-in`;
  if (/\b429\b|rate limit/i.test(t)) return `${who} was getting too many messages`;
  if (/getaddrinfo|DNS|cannot connect|timed? ?out|ECONN|send_path_degraded/i.test(t)) return `${who} could not be reached`;
  return t.slice(0, 140);
}

/** Needs me cards for schedules (raw jobs.json jobs or listJobs rows): one per failed job, one for every job whose
    message did not arrive. `hidden` = job id -> the last run it was hidden at, so a later bad run shows again. */
function scheduleCards(jobs, hidden = {}) {
  const cards = []; const lost = [];
  for (const j of jobs || []) {
    const id = String(j.id || j.job_id || ''); const at = j.last_run_at || j.lastRunAt || null;
    if (j.enabled === false || (hidden[id] != null && hidden[id] === String(at || ''))) continue;
    const status = j.lastStatus || statusOf(j);
    if (status === 'failed') {
      const err = j.last_error || j.lastError || (j.last_failure && j.last_failure.detail) || '';
      cards.push({ id: 'cron:' + id, title: String(j.name || id), why: `Scheduled job failed${err ? ': ' + String(err).slice(0, 140) : ''}`, at, jobIds: [id] });
    } else if (status === 'undelivered') lost.push({ id, name: String(j.name || id), at, reason: j.deliveryError || deliveryReason(j.last_delivery_error), discord: /discord/i.test(`${j.deliver} ${j.last_delivery_error}`) });
  }
  if (lost.length) {
    const n = lost.length; const names = lost.map((x) => x.name);
    cards.push({ id: 'cron:undelivered', title: `${n} ${n === 1 ? 'schedule' : 'schedules'} ran, but ${n === 1 ? 'its' : 'their'} ${lost.every((x) => x.discord) ? 'Discord ' : ''}message did not arrive`,
      why: `${[...new Set(lost.map((x) => x.reason))].slice(0, 2).join('. ')}. ${names.slice(0, 3).join(', ')}${n > 3 ? ` and ${n - 3} more` : ''}.`,
      at: lost.map((x) => x.at).filter(Boolean).sort((a, b) => Date.parse(a) - Date.parse(b)).pop() || null, jobIds: lost.map((x) => x.id) });
  }
  return cards;
}

function parseRunFilename(name) {
  const m = RUN_FILE_RE.exec(name);
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m;
  // Local time: Hermes names the file with the machine's local clock.
  const at = new Date(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s));
  return { file: name, at: at.toISOString(), atMs: at.getTime() };
}

/** Status and mode from the run markdown header Hermes writes. */
function parseRunHeader(content) {
  const text = String(content || '');
  const head = text.slice(0, 2000);
  const title = /^#\s*Cron Job:\s*(.+?)\s*$/m.exec(head);
  const name = title ? title[1].replace(/\s*\((FAILED|SILENT|OK)\)\s*$/i, '').trim() : null;
  const failed = /^#\s*Cron Job:.*\(FAILED\)/m.test(head) || /^\[CRON_FAILURE\]/m.test(text);
  const silent = /\[SILENT\]/.test(text.slice(-200)) || /\(SILENT\)/.test(head);
  const mode = /\*\*Mode:\*\*\s*no_agent/i.test(head) ? 'script' : 'agent';
  const runTime = /\*\*Run Time:\*\*\s*([^\r\n]+)/.exec(head);
  return { name, status: failed ? 'failed' : silent ? 'silent' : 'ok', mode, runTime: runTime ? runTime[1].trim() : null };
}

/** Strip the long scheduler preamble Hermes prepends to agent prompts so the
    slide-over shows the job text, not the boilerplate. Pure text, no HTML. */
function cleanRunMarkdown(content) {
  return String(content || '')
    .replace(/\r\n/g, '\n')
    .replace(/^\[IMPORTANT: You are running as a scheduled cron job\.[^\n]*\n/m, '[scheduler preamble removed]\n');
}

function createAutomations({ hermesHome, hermesExe, fs = fsDefault, exec = null, now = () => Date.now(), hiddenFile = null } = {}) {
  if (!hermesHome) throw new Error('hermesHome is required');
  const jobsFile = path.join(hermesHome, 'cron', 'jobs.json');
  const outputRoot = path.join(hermesHome, 'cron', 'output');

  function readJobsRaw() {
    const raw = JSON.parse(fs.readFileSync(jobsFile, 'utf8'));
    const jobs = Array.isArray(raw) ? raw : Array.isArray(raw && raw.jobs) ? raw.jobs : [];
    return { jobs, updatedAt: raw && raw.updated_at ? raw.updated_at : null };
  }

  function runFiles(jobId) {
    if (!JOB_ID_RE.test(String(jobId || ''))) return [];
    let names;
    try { names = fs.readdirSync(path.join(outputRoot, jobId)); } catch { return []; }
    return names.map(parseRunFilename).filter(Boolean).sort((a, b) => b.atMs - a.atMs);
  }

  const readHidden = () => { try { return JSON.parse(fs.readFileSync(hiddenFile, 'utf8')) || {}; } catch { return {}; } };
  /** Hide on a Needs me schedule card: gone until that job's next bad run (the dismissed-jobs store, in its own file). */
  function hide(jobId) {
    if (!hiddenFile) return { ok: false, error: 'Hiding is not set up.' };
    const j = listJobs().jobs.find((x) => x.id === String(jobId || ''));
    if (!j) return { ok: false, error: 'That schedule is gone.' };
    if (!['failed', 'undelivered'].includes(j.lastStatus)) return { ok: true, note: 'It ran well in the meantime.' }; // no card left to hide
    const r = require('./jobs-ipc.cjs').createDismissed(hiddenFile).dismiss({ id: j.id, status: 'error', updatedAt: j.lastRunAt });
    return !r.ok || readHidden()[j.id] === String(j.lastRunAt || '') ? r : { ok: false, error: 'Could not save that. Try again.' };
  }

  function runSupport() {
    const exe = hermesExe || '';
    let present = false;
    try { present = !!exe && fs.existsSync(exe); } catch { present = false; }
    return {
      supported: present,
      mechanism: 'hermes cron run <job_id> (marks the job due; the Hermes scheduler runs it on its next tick)',
      reason: present ? null : 'hermes.exe not found' + (exe ? ' at ' + exe : ''),
      manual: 'In Hermes chat or a terminal: hermes cron run <job_id>',
    };
  }

  function listJobs() {
    let parsed;
    try { parsed = readJobsRaw(); }
    catch (err) { return { ok: false, error: err && err.code === 'ENOENT' ? 'No planned jobs on this PC yet.' : 'The list of planned jobs could not be read: ' + String((err && err.message) || err), jobs: [], updatedAt: null, runSupport: runSupport() }; }
    const jobs = parsed.jobs.map(j => {
      const id = String(j.id || j.job_id || '');
      const runs = runFiles(id);
      const lastRunFile = runs[0] || null;
      return {
        id,
        name: String(j.name || id),
        schedule: humanSchedule(j.schedule || { display: j.schedule_display }),
        scheduleExpr: j.schedule && (j.schedule.expr || (j.schedule.kind === 'interval' ? `every ${j.schedule.minutes}m` : '')) || '',
        enabled: j.enabled !== false,
        state: String(j.state || (j.enabled === false ? 'disabled' : 'scheduled')),
        type: j.no_agent === true || (j.script && !j.prompt) ? 'script' : 'agent',
        script: j.script || null,
        deliver: j.deliver ? String(j.deliver) : null,
        failureDeliver: j.failure_deliver ? String(j.failure_deliver) : null,
        lastRunAt: j.last_run_at || null,
        lastStatus: statusOf(j),
        lastError: j.last_error ? String(j.last_error) : (j.last_failure && j.last_failure.detail ? String(j.last_failure.detail) : null),
        deliveryError: statusOf(j) === 'undelivered' ? deliveryReason(j.last_delivery_error) : null,
        failureStreak: Number(j.failure_streak || 0),
        nextRunAt: j.next_run_at || null,
        completed: j.repeat && Number.isFinite(Number(j.repeat.completed)) ? Number(j.repeat.completed) : null,
        runCount: runs.length,
        lastRunFile: lastRunFile ? lastRunFile.file : null,
        promptPreview: typeof j.prompt === 'string' && j.prompt.trim() ? j.prompt.trim().slice(0, 160) : null,
      };
    });
    jobs.sort((a, b) => {
      const an = a.nextRunAt ? Date.parse(a.nextRunAt) : Infinity, bn = b.nextRunAt ? Date.parse(b.nextRunAt) : Infinity;
      return an - bn || a.name.localeCompare(b.name);
    });
    return { ok: true, jobs, needs: scheduleCards(parsed.jobs, readHidden()), updatedAt: parsed.updatedAt, runSupport: runSupport(), at: new Date(now()).toISOString() };
  }

  function runs(jobId) {
    const id = String(jobId || '');
    if (!JOB_ID_RE.test(id)) return { ok: false, error: 'invalid job id', runs: [] };
    const files = runFiles(id);
    const out = files.map(f => {
      let header = { status: 'unknown', mode: 'agent', name: null };
      let size = 0;
      try {
        const full = path.join(outputRoot, id, f.file);
        size = fs.statSync(full).size;
        header = parseRunHeader(fs.readFileSync(full, 'utf8').slice(0, 4000));
      } catch {}
      return { file: f.file, at: f.at, status: header.status, mode: header.mode, size };
    });
    return { ok: true, jobId: id, runs: out };
  }

  function readRun(jobId, file) {
    const id = String(jobId || ''), name = String(file || '');
    if (!JOB_ID_RE.test(id)) return { ok: false, error: 'invalid job id' };
    if (!RUN_FILE_RE.test(name)) return { ok: false, error: 'invalid run file name' };
    const full = path.join(outputRoot, id, name);
    try {
      const st = fs.statSync(full);
      let content = fs.readFileSync(full, 'utf8');
      let truncated = false;
      if (content.length > MAX_RUN_BYTES) { content = content.slice(0, MAX_RUN_BYTES); truncated = true; }
      const header = parseRunHeader(content);
      return { ok: true, jobId: id, file: name, size: st.size, truncated, status: header.status, mode: header.mode, content: cleanRunMarkdown(content) };
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err) };
    }
  }

  /** Runs today (local date) across every job, newest first. */
  function runsToday() {
    let list;
    try { list = readJobsRaw().jobs; } catch { list = []; }
    const today = new Date(now()); today.setHours(0, 0, 0, 0);
    const out = [];
    for (const j of list) {
      const id = String(j.id || '');
      for (const f of runFiles(id)) {
        if (f.atMs < today.getTime()) break;
        let status = 'unknown';
        try { status = parseRunHeader(fs.readFileSync(path.join(outputRoot, id, f.file), 'utf8').slice(0, 4000)).status; } catch {}
        out.push({ jobId: id, name: String(j.name || id), file: f.file, at: f.at, status });
      }
    }
    return out.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  }

  /** Failed runs in the last N days (default 7): from jobs.json last_status
      and from run files whose header says FAILED. */
  function recentFailures(days = 7) {
    let list;
    try { list = readJobsRaw().jobs; } catch { list = []; }
    const since = now() - days * 86400000;
    const out = [];
    for (const j of list) {
      const id = String(j.id || '');
      const name = String(j.name || id);
      if (statusOf(j) === 'failed' && j.last_run_at && Date.parse(j.last_run_at) >= since) {
        out.push({ jobId: id, name, at: j.last_run_at, error: j.last_error || (j.last_failure && j.last_failure.detail) || null, source: 'jobs.json' });
      }
      for (const f of runFiles(id)) {
        if (f.atMs < since) break;
        try {
          const h = parseRunHeader(fs.readFileSync(path.join(outputRoot, id, f.file), 'utf8').slice(0, 4000));
          if (h.status === 'failed' && !out.some(x => x.jobId === id && Math.abs(Date.parse(x.at) - f.atMs) < 120000)) {
            out.push({ jobId: id, name, at: f.at, error: null, file: f.file, source: 'run file' });
          }
        } catch {}
      }
    }
    return out.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  }

  function run(jobId) { return act(jobId, 'run'); }

  /** run | pause | resume through the Hermes CLI (`hermes cron run|pause|resume <id>`), never by editing jobs.json. */
  function act(jobId, action) {
    const verb = String(action || '');
    if (!['run', 'pause', 'resume'].includes(verb)) return Promise.resolve({ ok: false, error: 'unknown action' });
    const id = String(jobId || '');
    if (!JOB_ID_RE.test(id)) return Promise.resolve({ ok: false, error: 'invalid job id' });
    const support = runSupport();
    if (!support.supported) return Promise.resolve({ ok: false, error: support.reason, manual: support.manual });
    let known = false;
    try { known = readJobsRaw().jobs.some(j => String(j.id) === id); } catch {}
    if (!known) return Promise.resolve({ ok: false, error: 'job ' + id + ' is not in jobs.json' });
    const runner = exec || ((file, args, opts) => new Promise(resolve => {
      childProcess.execFile(file, args, opts, (err, stdout, stderr) => resolve({ code: err && typeof err.code === 'number' ? err.code : err ? 1 : 0, stdout: String(stdout || ''), stderr: String(stderr || ''), error: err && !stdout && !stderr ? String(err.message || err) : null }));
    }));
    return Promise.resolve(runner(hermesExe, ['cron', verb, id], { timeout: 30000, windowsHide: true })).then(r => {
      const text = ((r && r.stdout) || '').trim() || ((r && r.stderr) || '').trim() || (r && r.error) || '';
      const ok = !!r && (r.code === 0 || r.code === undefined);
      return { ok, jobId: id, action: verb, output: text.slice(0, 2000), error: ok ? null : (text.slice(0, 500) || 'hermes cron ' + verb + ' exited with code ' + (r && r.code)) };
    }).catch(err => ({ ok: false, jobId: id, error: String((err && err.message) || err) }));
  }

  return { listJobs, runs, readRun, run, act, hide, runSupport, runsToday, recentFailures };
}

/** Mission Control daily checklist: which items are due today, done, or
    upcoming. Pure. `log` is the daily-log.json shape { 'YYYY-MM-DD': [id, ...] }. */
function dailyState(daily, log, now = new Date()) {
  const d = now instanceof Date ? now : new Date(now);
  const key = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  const doneToday = new Set(((log && log[key]) || []));
  const hhmm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  const dow = d.getDay();
  return (Array.isArray(daily) ? daily : []).map(t => {
    const today = !(Array.isArray(t.dow) && t.dow.length) || t.dow.includes(dow);
    const done = doneToday.has(t.id);
    let state;
    if (t.enabled === false) state = 'disabled';
    else if (!today) state = 'not-today';
    else if (done) state = 'done';
    else if (String(t.time || '') <= hhmm) state = 'due';
    else state = 'upcoming';
    return {
      id: t.id, name: t.name, time: t.time || null, desc: t.desc || '', action: t.action || null,
      target: t.action === 'url' ? t.url : t.action === 'open-path' ? t.path : t.action === 'shell' ? t.cmd : null,
      runnable: t.action === 'url' || t.action === 'open-path',
      autoRun: !!t.autoRun, state, date: key,
    };
  });
}

module.exports = { createAutomations, humanSchedule, statusOf, deliveryReason, scheduleCards, parseRunFilename, parseRunHeader, cleanRunMarkdown, dailyState, RUN_FILE_RE, JOB_ID_RE };
