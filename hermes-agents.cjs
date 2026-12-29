'use strict';
// Control > Agents: every Hermes agent (one per Hermes profile) read straight from Hermes' own files,
// plus "Send a task", which runs `hermes -p <profile> -z <task>` exactly like the owner would in a terminal.
// - list(): profile name, description (profile.yaml), model and whether it runs on this PC (config.yaml
//   base_url), gateway up or down (gateway.pid), what it is doing now and its last result (state.db).
// - send(): one background task per profile at a time, output kept in DATA_DIR/agent-tasks.json.
//   No --yolo: Hermes keeps its own approval rules. Nothing else is posted or spent from here.
// state.db is read in a child `node` (node:sqlite) so a Hermes write lock never blocks the app.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const childProcess = require('node:child_process');

const PROFILE_RE = /^[a-z0-9][a-z0-9_-]{0,40}$/i;
const LOCAL_RE = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:|\/|$)/i;
const BUSY_MS = 10 * 60 * 1000;

/** The `model:` block of a Hermes config.yaml: default model, provider, base_url. */
function parseModel(yaml) {
  const out = { model: null, provider: null, baseUrl: null };
  let inBlock = false;
  for (const raw of String(yaml || '').split(/\r?\n/)) {
    if (/^model:\s*$/.test(raw)) { inBlock = true; continue; }
    if (inBlock && /^\S/.test(raw)) break;
    if (!inBlock) continue;
    const m = /^ {2}(default|model|provider|base_url):\s*(.*?)\s*(#.*)?$/.exec(raw);
    if (!m) continue;
    const v = m[2].replace(/^(["'])(.*)\1$/, '$2');
    if ((m[1] === 'default' || m[1] === 'model') && !out.model) out.model = v || null;
    if (m[1] === 'provider') out.provider = v || null;
    if (m[1] === 'base_url') out.baseUrl = v || null;
  }
  return out;
}

/** profile.yaml `description:` (single-quoted, possibly folded over several lines). */
function parseDescription(yaml) {
  const m = /^description:\s*(['"]?)([\s\S]*?)\1\s*\n(?=\S|$)/m.exec(String(yaml || '') + '\n');
  if (!m) return null;
  return m[2].replace(/\s*\n\s*/g, ' ').replace(/''/g, "'").trim() || null;
}

const SQL_SCRIPT = `const {DatabaseSync}=require('node:sqlite');const out={};
for(const [id,f] of JSON.parse(process.argv[1])){try{const d=new DatabaseSync(f,{readOnly:true});
const last=d.prepare("SELECT id,source,title,model,started_at,ended_at,end_reason,last_activity_at,last_activity_description FROM sessions WHERE source!='tool' ORDER BY coalesce(last_activity_at,started_at) DESC LIMIT 1").get()||null;
const done=d.prepare("SELECT id,title,ended_at,end_reason FROM sessions WHERE ended_at IS NOT NULL AND source!='tool' ORDER BY ended_at DESC LIMIT 1").get()||null;
let reply=null;if(done){const r=d.prepare("SELECT content FROM messages WHERE session_id=? AND role='assistant' AND content IS NOT NULL AND content!='' ORDER BY id DESC LIMIT 1").get(done.id);reply=r?String(r.content).slice(0,400):null;}
const n=d.prepare("SELECT count(*) n FROM sessions WHERE started_at>?").get(Date.now()/1000-86400).n;
const mid=new Date();mid.setHours(0,0,0,0);
const use=(since)=>d.prepare("SELECT count(*) sessions, coalesce(sum(input_tokens),0) input, coalesce(sum(output_tokens),0) output, sum(CASE WHEN cost_status IS NOT NULL AND cost_status!='unknown' THEN coalesce(actual_cost_usd,estimated_cost_usd) END) cost FROM sessions WHERE started_at>=?").get(since);
const spans=[];{const ms=d.prepare("SELECT session_id s,role r,timestamp t FROM messages WHERE timestamp>=? ORDER BY session_id,id").all(mid.getTime()/1000-7*86400);
for(let i=1;i<ms.length;i++){const a=ms[i-1],b=ms[i];if(b.r!=='assistant'||a.s!==b.s||!(b.t>=a.t))continue;const st=Math.max(a.t,b.t-900),l=spans[spans.length-1];if(l&&st<=l[1]+1&&st>=l[0])l[1]=Math.max(l[1],b.t);else spans.push([st,b.t]);}}
out[id]={last,done,reply,today:n,usage:{today:use(mid.getTime()/1000),week:use(mid.getTime()/1000-6*86400)},spans};d.close();}catch(e){out[id]={error:String(e.message||e).slice(0,200)};}}
console.log(JSON.stringify(out));`;

function defaultReadDbs(pairs) {
  return new Promise((resolve) => {
    const nodeRt = require('./node-runtime.cjs').nodeRuntime({ sqlite: true });
    childProcess.execFile(nodeRt.bin, ['-e', SQL_SCRIPT, JSON.stringify(pairs)], { env: { ...process.env, ...nodeRt.env }, timeout: 8000, windowsHide: true, maxBuffer: 4 << 20 }, (err, stdout) => {
      if (err) return resolve({});
      try { resolve(JSON.parse(stdout)); } catch { resolve({}); }
    });
  });
}

function pidAlive(pid) { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } }

function createHermesAgents({ hermesHome, hermesExe, dataDir, spawnImpl = childProcess.spawn, readDbs = defaultReadDbs, now = () => Date.now(), onChange = () => {}, timeoutMs = 15 * 60 * 1000, gpu = null } = {}) {
  const tasksFile = path.join(dataDir, 'agent-tasks.json');
  const capsFile = path.join(dataDir, 'agent-caps.json');
  const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
  let tasks = (readJson(tasksFile, { tasks: [] }).tasks || []).map((t) => (t.status === 'running' ? { ...t, status: 'failed', error: 'The app closed while this task ran.' } : t));
  const live = new Map(); // task id -> child process
  const save = () => { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(tasksFile, JSON.stringify({ tasks: tasks.slice(0, 50) }, null, 1)); onChange(tasks.slice(0, 50)); };

  function profiles() {
    const out = [{ id: 'default', home: hermesHome }];
    try {
      for (const d of fs.readdirSync(path.join(hermesHome, 'profiles'), { withFileTypes: true })) {
        if (d.isDirectory() && PROFILE_RE.test(d.name) && fs.existsSync(path.join(hermesHome, 'profiles', d.name, 'config.yaml'))) out.push({ id: d.name, home: path.join(hermesHome, 'profiles', d.name) });
      }
    } catch { /* no profiles folder: default only */ }
    return out;
  }

  async function list() {
    if (!hermesHome || !fs.existsSync(hermesHome)) return { ok: false, error: 'Hermes is not installed on this PC.', agents: [] };
    const ps = profiles();
    const dbs = await readDbs(ps.filter((p) => fs.existsSync(path.join(p.home, 'state.db'))).map((p) => [p.id, path.join(p.home, 'state.db')]));
    const agents = ps.map((p) => {
      const cfg = parseModel(readText(path.join(p.home, 'config.yaml')));
      const description = parseDescription(readText(path.join(p.home, 'profile.yaml'))) || (p.id === 'default' ? 'Your main Hermes agent. Runs the scheduled jobs.' : null);
      const pidInfo = readJson(path.join(p.home, 'gateway.pid'), null);
      // Named profiles usually ride the main gateway (no pid of their own); only report what we can check.
      const gateway = pidInfo && Number.isInteger(pidInfo.pid) && pidAlive(pidInfo.pid) ? 'running' : p.id === 'default' ? 'stopped' : null;
      const db = dbs[p.id] || {};
      const last = db.last || null;
      const busy = !!(last && last.ended_at == null && last.last_activity_at && now() - last.last_activity_at * 1000 < BUSY_MS);
      const task = tasks.find((t) => t.profile === p.id && t.status === 'running') || null;
      const usage = db.usage || null;
      const cap = capOf(p.id);
      const usedToday = usage && usage.today ? (usage.today.input || 0) + (usage.today.output || 0) : null;
      return {
        id: p.id, description,
        model: cfg.model, local: cfg.baseUrl ? LOCAL_RE.test(cfg.baseUrl) : null, provider: cfg.provider,
        gateway,
        status: task || busy ? 'working' : 'idle',
        now: task ? 'Your task: ' + task.text.slice(0, 120) : busy ? (last.last_activity_description || last.title || 'Working') : null,
        lastResult: db.done ? { title: db.done.title || null, at: new Date(db.done.ended_at * 1000).toISOString(), endReason: db.done.end_reason || null, reply: db.reply || null } : null,
        sessionsToday: Number.isFinite(db.today) ? db.today : null,
        usage, cap, overCap: cap != null && usedToday != null && usedToday >= cap,
        error: db.error || null,
      };
    });
    let gpuInfo = null;
    try { gpuInfo = gpu ? withGpu(agents, dbs, gpu()) : null; } catch { gpuInfo = null; }
    return { ok: true, agents, tasks: tasks.slice(0, 20), gpu: gpuInfo };
  }

  // GPU minutes (gpu-agents.cjs): only agents whose model runs on this PC get busy minutes, from the time it
  // spent writing each reply (the message before it to the reply, at most 15 minutes). Idle open sessions count nothing.
  function withGpu(agents, dbs, g) {
    const ga = require('./gpu-agents.cjs');
    const t = now();
    const spans = [...(g.jobSpans || [])];
    for (const a of agents) if (a.local) spans.push(...ga.turnSpans(a.id, (dbs[a.id] || {}).spans));
    const m = ga.gpuMinutes((g.samples && g.samples.list) || [], spans, { now: t });
    for (const a of agents) a.gpu = a.local === true ? { today: m.today[a.id] || 0, week: m.week[a.id] || 0 } : a.local === false ? null : undefined;
    const pick = (k) => ({ today: m.today[k] || 0, week: m.week[k] || 0 });
    return { since: (g.samples && g.samples.since) || null, agentJobs: pick('_agentJobs'), you: pick('_you'), none: pick('_none') };
  }

  function readText(f) { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } }

  // Daily token caps (Control > Agents). A cap stops "Send a task" from here once the agent has used that many
  // tokens since midnight. Hermes' own scheduled jobs are not stopped by it: Hermes does not read this file.
  function capOf(id) { const c = readJson(capsFile, {})[id]; return Number.isFinite(c && c.dailyTokens) && c.dailyTokens > 0 ? c.dailyTokens : null; }
  function setCap({ profile, dailyTokens } = {}) {
    const p = String(profile || '');
    if (!PROFILE_RE.test(p) || !profiles().some((x) => x.id === p)) return { ok: false, error: 'Pick an agent.' };
    const all = readJson(capsFile, {});
    if (dailyTokens == null || dailyTokens === '' || Number(dailyTokens) === 0) delete all[p];
    else {
      const n = Math.round(Number(dailyTokens));
      if (!Number.isFinite(n) || n < 1000 || n > 1e10) return { ok: false, error: 'A cap is a number of tokens, at least 1000.' };
      all[p] = { dailyTokens: n };
    }
    fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(capsFile, JSON.stringify(all, null, 1));
    return { ok: true, cap: capOf(p) };
  }
  async function usedToday(p) {
    const f = path.join(profiles().find((x) => x.id === p).home, 'state.db');
    if (!fs.existsSync(f)) return 0;
    const u = ((await readDbs([[p, f]]))[p] || {}).usage;
    return u && u.today ? (u.today.input || 0) + (u.today.output || 0) : null;
  }

  async function send({ profile, text } = {}) {
    const p = String(profile || 'default');
    const body = String(text || '').trim();
    if (!PROFILE_RE.test(p) || !profiles().some((x) => x.id === p)) return { ok: false, error: 'Pick an agent.' };
    if (!body) return { ok: false, error: 'Write the task first.' };
    if (body.length > 4000) return { ok: false, error: 'Keep the task under 4000 characters.' };
    if (!hermesExe || !fs.existsSync(hermesExe)) return { ok: false, error: 'The Hermes command line is not installed.' };
    if (tasks.some((t) => t.profile === p && t.status === 'running')) return { ok: false, error: 'This agent is already working on a task from you. Wait for it or stop it.' };
    const cap = capOf(p);
    if (cap != null) { const used = await usedToday(p); if (used != null && used >= cap) return { ok: false, error: `This agent used ${used.toLocaleString('en-US')} tokens today, over its cap of ${cap.toLocaleString('en-US')}. Raise the cap or wait until tomorrow.`, overCap: true }; }
    const task = { id: crypto.randomBytes(6).toString('hex'), profile: p, text: body, status: 'running', startedAt: new Date(now()).toISOString(), endedAt: null, output: '', error: null };
    let child;
    try { fs.mkdirSync(dataDir, { recursive: true }); child = spawnImpl(hermesExe, ['-p', p, '-z', body], { windowsHide: true, cwd: dataDir }); }
    catch (e) { return { ok: false, error: 'Could not start Hermes: ' + e.message }; }
    tasks.unshift(task); live.set(task.id, child); save();
    let out = '', errOut = '';
    const timer = setTimeout(() => { task.error = 'Stopped after ' + Math.round(timeoutMs / 60000) + ' minutes.'; try { child.kill(); } catch { /* gone */ } }, timeoutMs);
    child.stdout && child.stdout.on('data', (d) => { out += d.toString(); });
    child.stderr && child.stderr.on('data', (d) => { errOut += d.toString(); });
    const finish = (code, err) => {
      clearTimeout(timer); live.delete(task.id);
      if (task.status !== 'running') return;
      task.endedAt = new Date(now()).toISOString();
      task.output = (out.trim() || '').slice(-8000);
      if (task.cancelled) { task.status = 'cancelled'; task.error = null; }
      else if (code === 0 && !err && !task.error) task.status = 'done';
      else { task.status = 'failed'; task.error = task.error || (err ? err.message : 'Hermes stopped with code ' + code + (errOut.trim() ? ': ' + errOut.trim().slice(-300) : '')); }
      save();
    };
    child.on('close', (code) => finish(code, null));
    child.on('error', (e) => finish(null, e));
    return { ok: true, task };
  }

  function cancel(id) {
    const t = tasks.find((x) => x.id === id);
    if (!t || t.status !== 'running') return { ok: false, error: 'That task is not running.' };
    t.cancelled = true;
    const c = live.get(id);
    try { c && c.kill(); } catch { /* gone */ }
    if (!c) { t.status = 'cancelled'; t.endedAt = new Date(now()).toISOString(); save(); }
    return { ok: true };
  }

  return { list, send, cancel, setCap, tasks: () => tasks.slice(0, 20) };
}

module.exports = { createHermesAgents, parseModel, parseDescription };
