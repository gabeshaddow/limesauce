'use strict';
// Evolve jobs: GEPA (github.com/gepa-ai/gepa, MIT) in its own venv, driven from
// the main process. One job at a time; each evaluation waits while the GPU or the
// 27B is busy; a job stops only on Cancel. The winner is NOT applied until the owner
// approves it (it then becomes the current version in the prompt library).
// State: %APPDATA%/CommandCenter/evolve-jobs.json. Run log: vault
// Prompt Evolution Log.md.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');

const VENV_PY = path.join(require('./paths.cjs').AGENT_APPS, 'prompt-evolve', '.venv', 'Scripts', 'python.exe');
const SCRIPT = path.join(__dirname, 'scripts', 'prompt-evolve', 'evolve.py');
const LOG_REL = path.normalize(require('./vault-layout.cjs').names().promptLog);

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const r3 = (x) => Math.round(x * 1000) / 1000;

function localStamp(iso) { const d = new Date(iso); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`; }

/** Append one run to the vault log (creates the note with frontmatter the first time). Pure string work. */
function logEntry(job) {
  const lb = (job.leaderboard || []).slice(0, 5).map((c, i) => `${i + 1}. ${c.score.toFixed(3)}${c.idx === 0 ? ' (baseline)' : ''}: ${c.text.replace(/\s+/g, ' ').slice(0, 220)}`).join('\n');
  return [
    `## ${job.finishedAt ? localStamp(job.finishedAt) : ''} ${job.title}`,
    '',
    `- Prompt: ${job.promptId} (scorer: ${job.evaluator})`,
    `- Status: ${job.status}${job.error ? ' (' + job.error + ')' : ''}`,
    `- Candidates proposed: ${Math.max(0, (job.leaderboard || []).length - 1)} of ${job.candidates}, evaluations: ${job.evals}`,
    `- Baseline score: ${job.baseline != null ? job.baseline.toFixed(3) : 'n/a'}, best: ${job.best ? job.best.score.toFixed(3) : 'n/a'}`,
    `- Approved: ${job.approvedVersion ? 'yes, library version ' + job.approvedVersion : 'not yet (approve it in LimeSauce)'}`,
    '',
    'Leaderboard:',
    lb || '(none)',
    '',
  ].join('\n');
}
function appendLog(vaultRoot, job) {
  if (!vaultRoot) return null;
  const file = path.join(vaultRoot, LOG_REL);
  let cur = '';
  try { cur = fs.readFileSync(file, 'utf8'); } catch {}
  if (!cur) cur = `---\ntitle: "Prompt Evolution Log"\ntype: "log"\ntags: ["prompts", "gepa", "mission-control"]\n---\n\n# Prompt Evolution Log\n\nEvery GEPA run from LimeSauce (Home bar > Library > Evolve). Scores are the app's own scorers, 0 to 1. A winner is used only after you approve it.\n\n`;
  require('./vault-guard.cjs').createVaultGuard({ vaultRoot }).writeFileSync(file, cur.replace(/\s*$/, '\n\n') + logEntry(job), { actor: 'agent' });
  return file;
}

/**
 * deps: { dataDir, library, evaluators, gpuState?() -> {busy, reasons}, llmBusy?() -> slots,
 *         serverJson, python?, script?, spawnImpl?, vaultRoot?, onChange?(jobs), pollMs?, now? }
 */
function createEvolve(deps) {
  const file = path.join(deps.dataDir, 'evolve-jobs.json');
  const now = deps.now || (() => Date.now());
  const spawnImpl = deps.spawnImpl || spawn;
  const pollMs = deps.pollMs || 15000;
  let db; try { db = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { db = null; }
  if (!db || !Array.isArray(db.jobs)) db = { jobs: [] };
  for (const j of db.jobs) if (['running', 'waiting', 'queued'].includes(j.status)) { j.status = 'interrupted'; j.note = 'LimeSauce closed while this ran. Start it again from the Library.'; }
  let current = null; // { id, child, cancelled }

  const iso = () => new Date(now()).toISOString();
  const save = () => { fs.mkdirSync(deps.dataDir, { recursive: true }); db.jobs = db.jobs.slice(-30); fs.writeFileSync(file, JSON.stringify(db, null, 2)); if (deps.onChange) deps.onChange(list()); };
  const list = () => JSON.parse(JSON.stringify(db.jobs)).reverse();
  const get = (id) => db.jobs.find(j => j.id === id);

  async function waitFree(job, label) {
    let waited = false;
    for (;;) {
      if (current && current.cancelled) throw Object.assign(new Error('Cancelled.'), { cancelled: true });
      const reasons = [];
      try { const g = deps.gpuState ? await deps.gpuState() : null; if (g && g.busy) reasons.push(...(g.reasons && g.reasons.length ? g.reasons : ['ComfyUI is busy'])); } catch {}
      try { const s = deps.llmBusy ? await deps.llmBusy() : null; if (s != null && s >= 2) reasons.push(`the local chat model is answering ${s} requests`); } catch {}
      if (!reasons.length) break;
      if (!waited) { waited = true; job.status = 'waiting'; }
      job.stage = `Waiting for ${reasons.join(', ')} before the ${label}. Nothing is cancelled.`; save();
      await sleep(pollMs);
    }
    if (waited) { job.status = 'running'; job.stage = 'Running'; save(); }
  }

  function updateBoard(job, text, score, examples) {
    const full = examples === job.examples.length;
    let c = job.leaderboard.find(x => x.text === text);
    if (!c) { c = { idx: job.leaderboard.length, text, score: null, minibatch: [], full: false }; job.leaderboard.push(c); }
    if (full) { c.score = r3(score); c.full = true; }
    else c.minibatch.push(r3(score));
    if (c.score == null) c.score = r3(score);
    job.leaderboard.sort((a, b) => (b.full - a.full) || (b.score - a.score));
    if (c.idx === 0 && full && job.baseline == null) job.baseline = c.score;
    const best = job.leaderboard.find(x => x.full);
    job.best = best ? { text: best.text, score: best.score, idx: best.idx } : null;
  }

  async function run(job) {
    const evalFn = deps.evaluators[job.evaluator];
    if (!evalFn) throw new Error('No scorer named ' + job.evaluator + '.');
    const py = deps.python || VENV_PY;
    if (!deps.spawnImpl && !fs.existsSync(py)) throw new Error('The prompt-evolve venv is missing at ' + py + '. Create it and pip install gepa.');
    await waitFree(job, 'first evaluation');
    job.status = 'running'; job.stage = 'Starting GEPA'; save();
    const child = spawnImpl(py, ['-u', deps.script || SCRIPT], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
    current.child = child;
    const cfg = { seed: job.seedText, examples: job.examples, candidates: job.candidates, minibatch: job.minibatch, serverJson: deps.serverJson, component: 'prompt', reflectionTemplate: (deps.reflection || {})[job.evaluator] || null };
    child.stdin.write(JSON.stringify(cfg) + '\n');
    let buf = '', result = null, pyError = null, chain = Promise.resolve();
    const stderr = [];
    child.stderr.on('data', (d) => { stderr.push(String(d)); if (stderr.length > 40) stderr.shift(); });
    const handle = async (msg) => {
      if (msg.type === 'start') { job.budget = msg.budget; job.gepaVersion = msg.gepa; save(); return; }
      if (msg.type === 'reflect') { job.reflections = msg.n; job.stage = `Reflecting on results (${msg.n})`; save(); return; }
      if (msg.type === 'error') { pyError = msg.error; return; }
      if (msg.type === 'result') { result = msg; return; }
      if (msg.type === 'eval') {
        let reply;
        try {
          await waitFree(job, 'next evaluation');
          job.stage = `Scoring a candidate on ${msg.examples.length} example${msg.examples.length > 1 ? 's' : ''}`; save();
          const t0 = now();
          const r = await evalFn(msg.candidate, msg.examples, { isCancelled: () => !!(current && current.cancelled), tag: job.id + '-e' + (job.evals + 1) });
          job.evals += msg.examples.length;
          job.evalMs = (job.evalMs || 0) + (now() - t0);
          const mean = r.scores.reduce((a, b) => a + b, 0) / Math.max(1, r.scores.length);
          updateBoard(job, msg.candidate, mean, msg.examples.length);
          job.samples = [...(job.samples || []), { at: iso(), candidate: job.leaderboard.find(x => x.text === msg.candidate).idx, scores: r.scores, outputs: r.outputs, feedback: r.feedback }].slice(-60);
          save();
          reply = { rid: msg.rid, scores: r.scores, outputs: r.outputs, feedback: r.feedback };
        } catch (e) { reply = { rid: msg.rid, error: String((e && e.message) || e) }; }
        try { child.stdin.write(JSON.stringify(reply) + '\n'); } catch {}
      }
    };
    child.stdout.on('data', (d) => {
      buf += String(d);
      const lines = buf.split(/\r?\n/); buf = lines.pop();
      for (const l of lines) {
        if (!l.startsWith('@@')) { if (l.trim()) { job.gepaLog = [...(job.gepaLog || []), l.slice(0, 300)].slice(-30); } continue; }
        let msg; try { msg = JSON.parse(l.slice(2)); } catch { continue; }
        chain = chain.then(() => handle(msg));
      }
    });
    const code = await new Promise((res) => child.on('close', res));
    await chain;
    if (current && current.cancelled) throw Object.assign(new Error('Cancelled.'), { cancelled: true });
    if (pyError) throw new Error('GEPA: ' + pyError);
    if (!result) throw new Error('GEPA stopped without a result (exit ' + code + '). ' + stderr.join('').slice(-600));
    job.result = { best: result.best, scores: result.scores.map(r3), parents: result.parents, metricCalls: result.metricCalls, reflections: result.reflections };
    // GEPA's own full-validation scores are the authority for the leaderboard.
    result.candidates.forEach((text, i) => updateBoard(job, text, result.scores[i], job.examples.length));
    job.best = { text: result.candidates[result.best], score: r3(result.scores[result.best]), idx: job.leaderboard.find(x => x.text === result.candidates[result.best]).idx };
    job.baseline = r3(result.scores[0]);
  }

  async function pump() {
    if (current) return;
    const job = db.jobs.find(j => j.status === 'queued');
    if (!job) return;
    current = { id: job.id, cancelled: false, child: null };
    job.startedAt = iso();
    try {
      await run(job);
      job.status = 'done'; job.stage = 'Done. Approve the winner to use it.';
    } catch (e) {
      if (e && e.cancelled) { job.status = 'cancelled'; job.stage = 'Cancelled by you.'; }
      else { job.status = 'error'; job.error = String((e && e.message) || e).slice(0, 800); job.stage = 'Failed'; }
    } finally {
      job.finishedAt = iso();
      try { job.vaultLog = appendLog(deps.vaultRoot, job) ? LOG_REL.replace(/\\/g, '/') : null; } catch (err) { job.vaultLogError = String(err.message || err); }
      current = null;
      save();
      setTimeout(() => pump(), 0);
    }
  }

  function start({ promptId, candidates = 20, examples, minibatch } = {}) {
    const p = deps.library.get(String(promptId || ''));
    if (!p) return { ok: false, error: 'Save the prompt to the library first.' };
    const evaluator = p.evaluator;
    if (!evaluator || !deps.evaluators[evaluator]) return { ok: false, error: 'This prompt has no scorer yet. Evolve works on prompts with a scorer: Fireplace room, YouTube title rules, Clips caption, Shorts script.' };
    const cur = deps.library.current(p.id);
    const ex = Array.isArray(examples) && examples.length ? examples : (deps.defaultExamples || {})[evaluator] || [];
    if (!ex.length) return { ok: false, error: 'No examples to score on.' };
    const n = Math.max(1, Math.min(60, Number(candidates) || 20));
    const job = {
      id: 'ev' + now().toString(36), promptId: p.id, title: p.title, evaluator, seedVersion: cur.v, seedText: cur.text, candidates: n,
      minibatch: Math.max(1, Math.min(ex.length, Number(minibatch) || Math.min(3, ex.length))), examples: ex,
      status: 'queued', stage: 'Queued', createdAt: iso(), evals: 0, leaderboard: [], baseline: null, best: null,
    };
    db.jobs.push(job); save();
    pump();
    return { ok: true, id: job.id };
  }

  function cancel(id) {
    const j = get(String(id));
    if (!j) return { ok: false, error: 'No such job.' };
    if (j.status === 'queued') { j.status = 'cancelled'; j.stage = 'Cancelled by you.'; save(); return { ok: true }; }
    if (current && current.id === j.id) {
      current.cancelled = true;
      const c = current.child;
      if (c && c.pid) { try { spawnImpl('taskkill', ['/PID', String(c.pid), '/T', '/F'], { windowsHide: true }); } catch { try { c.kill(); } catch {} } }
      return { ok: true, note: 'Stopping. A ComfyUI image already queued finishes on its own.' };
    }
    return { ok: false, error: 'That job is not running.' };
  }

  /** The owner's click: the chosen candidate becomes the approved library version. */
  function approve(id, idx) {
    const j = get(String(id));
    if (!j) return { ok: false, error: 'No such job.' };
    const c = Number.isInteger(idx) ? j.leaderboard.find(x => x.idx === idx) : (j.best && j.leaderboard.find(x => x.idx === j.best.idx));
    if (!c) return { ok: false, error: 'No candidate to approve.' };
    const r = deps.library.save({ id: j.promptId, text: c.text, source: 'evolve', score: c.score, scoreLabel: j.evaluator, note: `GEPA run ${j.id}, candidate ${c.idx}, baseline ${j.baseline}`, approve: true });
    if (!r.ok) return r;
    j.approvedVersion = r.version; j.approvedIdx = c.idx; save();
    try { appendLog(deps.vaultRoot, { ...j, title: j.title + ' (approved)' }); } catch {}
    return { ok: true, version: r.version };
  }

  return { start, cancel, approve, list, get: (id) => { const j = get(String(id)); return j ? JSON.parse(JSON.stringify(j)) : null; }, pump };
}

module.exports = { createEvolve, logEntry, appendLog, VENV_PY, SCRIPT, LOG_REL };
