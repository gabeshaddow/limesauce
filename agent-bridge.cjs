// Agent bridge: the running LimeSauce app answers Hermes agents and Claude Code sessions through one
// loopback HTTP endpoint, which mission-control-mcp.cjs (stdio MCP server) calls. Everything an agent does
// goes through the same capability registry as the app, as caller 'mcp':
// - post, upload, publish, spend and message are never run: the registry refuses and leaves a request in
//   Needs me (onNeedsApproval -> event bus 'agent.request').
// - jobs: list, status, retry; cancel only for jobs an agent started (others become a request in Needs me).
// - assets: search. projects: list, get, create, attach. Needs me: list.
// 127.0.0.1 only, random port, a random token per start in %APPDATA%/CommandCenter/agent-bridge.json (never
// printed or logged). Every call is refused while the app is locked.
'use strict';
const fs = require('node:fs');
const { originLabel } = require('./assets-core.cjs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');

const readJson = (f, fb) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return fb; } };
const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); const t = f + '.tmp'; fs.writeFileSync(t, JSON.stringify(v, null, 1), { mode: 0o600 }); fs.renameSync(t, f); };
const short = (j) => ({ id: j.id, kind: j.kind, title: j.title, status: j.status, stage: j.stage || null, createdAt: j.createdAt, updatedAt: j.updatedAt, error: j.error || null, failedStep: j.failedStep || null,
  steps: (j.steps || []).map((s) => ({ name: s.name, label: s.label, state: s.state, detail: s.detail ? String(s.detail).slice(0, 200) : null })) });

function createAgentOps({ registry, core = null, assets = null, projects = null, bus = null, recipes = null, kits = null, dataDir, brain = null, isLocked = () => false, pageLabel = (p) => p, now = () => Date.now() }) {
  const agentJobsFile = path.join(dataDir, 'agent-jobs.json');
  const agentJobs = () => new Set(readJson(agentJobsFile, { ids: [] }).ids || []);
  // Which brand kit each agent-started job ran with (MCP kitId), next to the ids.
  const jobKits = () => readJson(agentJobsFile, { kits: {} }).kits || {};
  const markAgentJob = (id, kitId = null) => {
    const s = agentJobs(); s.add(id); const ids = [...s].slice(-500);
    const k = jobKits(); if (kitId) k[id] = String(kitId);
    writeJson(agentJobsFile, { ids, kits: Object.fromEntries(Object.entries(k).filter(([j]) => ids.includes(j))) });
  };
  const kitOf = (j, km = jobKits()) => (j && j.input && j.input.kitId) || km[j.id] || null;
  const request = ({ key, label, detail, page, verb, who }) => (bus ? bus.emit('agent.request', { key, label, detail, page, pageLabel: pageLabel(page), verb, who }) : null);

  const OPS = {
    capabilities: () => ({ ok: true, capabilities: registry.list().map((c) => ({ id: c.id, label: c.label, says: c.says, inputs: c.inputs, output: c.output, needsApproval: c.needsApproval, runnable: c.runnable })) }),
    /** Run a capability as an agent. Gated ones only leave a request in Needs me. */
    invoke: async ({ id, args = {}, who = 'An agent' } = {}) => {
      // kitId (MCP): a top-level kitId goes into the recipe input; an unknown kit is refused before anything starts.
      let a = args || {};
      if (String(id) === 'recipe.run' && a.kitId) { const { kitId, ...rest } = a; a = { ...rest, input: { ...((rest.input && typeof rest.input === 'object') ? rest.input : {}), kitId: (rest.input && rest.input.kitId) || String(kitId) } }; }
      const kitId = String(id) === 'recipe.run' && a.input && a.input.kitId ? String(a.input.kitId) : null;
      if (kitId && kits && !kits.get(kitId)) return { ok: false, error: `No person '${kitId}'. kits_list shows the people.` };
      const r = await registry.invoke(String(id || ''), a, { caller: 'mcp', who });
      if (r && r.ok && r.id && String(id) === 'recipe.run') { markAgentJob(r.id, kitId); r.kitId = kitId; }
      if (r && r.ok && r.id && String(id) === 'clips.findMoments') markAgentJob('clipper:' + r.id);
      return r;
    },
    recipes: () => (recipes ? { ok: true, recipes: recipes.list().map((r) => ({ id: r.id, title: r.title, says: r.says, inputs: r.inputs, defaults: r.defaults })) } : { ok: false, error: 'Recipes are not set up.' }),
    estimate: async ({ recipe, input = {} } = {}) => (recipes ? recipes.estimate(String(recipe || ''), input || {}) : { ok: false, error: 'Recipes are not set up.' }),
    jobs: ({ limit = 30, kind = null, active = false, kitId = null } = {}) => {
      if (!core) return { ok: false, error: 'The job engine is not running.' };
      let l = core.list({ limit: Math.min(200, Number(limit) || 30), kind: kind || null });
      if (active) l = l.filter((j) => ['queued', 'running', 'waiting', 'waiting-gpu', 'paused'].includes(j.status));
      const mine = agentJobs(); const km = jobKits();
      if (kitId) l = l.filter((j) => kitOf(j, km) === String(kitId));
      return { ok: true, jobs: l.map((j) => ({ ...short(j), steps: undefined, startedByAgent: mine.has(j.id), kitId: kitOf(j, km) })) };
    },
    job: ({ id } = {}) => { const j = core && core.get(String(id || '')); return j ? { ok: true, job: { ...short(j), startedByAgent: agentJobs().has(j.id), kitId: kitOf(j), retryPoints: core.retryPoints(j.id) } } : { ok: false, error: 'No such job.' }; },
    kits: () => (kits ? { ok: true, kits: kits.list().map((k) => ({ id: k.id, name: k.name, kind: k.kind, about: k.about || '', defaults: k.defaults || {} })) } : { ok: false, error: 'People are not set up.' }),
    /** Agents stop only what they started. Anything else becomes a request for the owner. */
    cancel: ({ id, who = 'An agent', why = '' } = {}) => {
      const j = core && core.get(String(id || ''));
      if (!j) return { ok: false, error: 'No such job.' };
      if (!agentJobs().has(j.id)) {
        const o = request({ key: 'cancel:' + j.id, label: `stop "${j.title}"`, detail: `${who} wants to stop this job${why ? ': ' + why : '.'} Only you can stop jobs an agent did not start.`, page: 'activity', verb: 'stopped', who });
        return { ok: false, needsApproval: true, queued: !!o, error: 'This job was not started by an agent. The request to stop it is in Activity, Waiting for you; nothing was stopped.' };
      }
      return core.cancel(j.id);
    },
    retry: ({ id, step = null } = {}) => {
      const j = core && core.get(String(id || ''));
      if (!j) return { ok: false, error: 'No such job.' };
      const pts = (core.retryPoints(j.id) || []).map((p) => p.name || p);
      const s = step || j.failedStep || ((j.steps || []).find((x) => x.state !== 'done' && x.state !== 'skipped') || {}).name || pts[0] || null;
      if (step && pts.length && !pts.includes(step)) return { ok: false, error: `Retry from one of: ${pts.join(', ')}.` };
      if (!s) return { ok: false, error: 'This job has no step to retry from.' };
      return core.retryFrom(j.id, s);
    },
    assets: ({ q = '', types = null, limit = 20 } = {}) => (assets ? { ok: true, assets: assets.list({ q, types, limit: Math.min(100, Number(limit) || 20) }).map((a) => ({ id: a.id, file: a.file, type: a.type, kind: a.kind, title: a.title, origin: originLabel(a.origin), at: a.at, probe: a.probe, scores: a.scores, published: a.published })) } : { ok: false, error: 'The asset library is not set up.' }),
    projects: ({ limit = 30 } = {}) => (projects ? { ok: true, projects: projects.list({ limit }) } : { ok: false, error: 'Projects are not set up.' }),
    project: ({ id } = {}) => { const p = projects && projects.get(String(id || '')); return p ? { ok: true, project: { ...p, assets: p.assets.map(({ url, ...a }) => a) } } : { ok: false, error: 'No such project.' }; },
    projectCreate: ({ title, kind = 'idea', note = '' } = {}) => (projects ? projects.create({ title, kind, note }) : { ok: false, error: 'Projects are not set up.' }),
    projectAttach: ({ id, assets: a = [], links = [], note = null } = {}) => {
      if (!projects) return { ok: false, error: 'Projects are not set up.' };
      const files = [].concat(a || []).map(String).map((x) => (x.startsWith('a_') && assets && assets.get(x) ? assets.get(x).file : x));
      return projects.attach(String(id || ''), { assets: files, links: [].concat(links || []).filter((l) => l && /^https?:\/\//i.test(l.url || '')), ...(note != null ? { note } : {}) });
    },
    /** Notes for other AI apps (brain-mcp.cjs). Each app shows its own key; brain-hub.cjs decides what it may do. */
    brain: (a) => (brain ? brain(a) : { ok: false, error: 'The notes are not set up.' }),
    /** What waits for the owner: open offers and requests, recipe reviews, stopped jobs. */
    needs: () => {
      const offers = bus ? bus.list().map((o) => ({ id: o.id, type: o.type, title: o.title, why: o.why, createdAt: o.createdAt })) : [];
      const reviews = recipes ? recipes.reviews().filter((r) => !r.reviewed).map((r) => ({ jobId: r.jobId, title: r.title, at: r.at })) : [];
      const stopped = core ? core.list({ limit: 100 }).filter((j) => j.status === 'error' || j.status === 'paused').map((j) => ({ id: j.id, title: j.title, status: j.status, error: j.error || null })) : [];
      return { ok: true, offers, reviews, stopped };
    },
  };
  async function call(name, args) {
    if (isLocked()) return { ok: false, locked: true, error: 'LimeSauce is locked. Unlock it in the app.' };
    const fn = OPS[String(name || '')];
    if (!fn) return { ok: false, error: 'Unknown call: ' + name };
    try { const r = await fn(args || {}); if (r && r.promise) { r.promise.catch(() => {}); const { promise, ...rest } = r; return rest; } return r; } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  }
  return { call, OPS };
}

/** The same text? Compared as bytes: one odd letter in a header is longer than it looks. */
const sameText = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
/** Start the loopback server and write its address and token for the MCP server. */
function startAgentBridge({ dataDir, ops, host = '127.0.0.1', port = 0, log = () => {} }) {
  const token = crypto.randomBytes(24).toString('hex');
  const file = path.join(dataDir, 'agent-bridge.json');
  const server = http.createServer((req, res) => {
    const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.method !== 'POST' || !req.url.startsWith('/call/')) return send(404, { ok: false, error: 'not found' });
    const given = String(req.headers['x-mc-token'] || '');
    if (!sameText(given, token)) return send(401, { ok: false, error: 'bad token' });
    let body = '';
    req.on('data', (d) => { body += d; if (body.length > 1e6) req.destroy(); });
    req.on('end', async () => {
      let args = {}; try { args = body ? JSON.parse(body) : {}; } catch { return send(400, { ok: false, error: 'bad json' }); }
      const name = decodeURIComponent(req.url.slice(6));
      const r = await ops.call(name, args);
      log({ call: name, ok: !!(r && r.ok), queued: !!(r && r.queued) });
      send(200, r);
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      const addr = server.address();
      writeJson(file, { port: addr.port, host, token, pid: process.pid, startedAt: new Date().toISOString() });
      resolve({ port: addr.port, file, close: () => new Promise((r) => { server.close(() => r()); try { const cur = readJson(file, {}); if (cur.token === token) fs.unlinkSync(file); } catch { /* gone */ } }) });
    });
  });
}

module.exports = { createAgentOps, startAgentBridge };

/** main.js wiring: gated capabilities asked by anyone but a click become 'agent.request' items in Needs me,
    then the loopback bridge starts for mission-control-mcp.cjs. */
function attachAgentBridge({ dataDir, workhorse, core = null, bus = null, brain = null, isLocked = () => false, log = () => {} }) {
  const registry = workhorse.capabilities;
  const pages = registry.pages ? registry.pages() : {};
  const brief = (args) => Object.entries(args || {}).map(([k, v]) => `${k}: ${typeof v === 'string' ? v.slice(0, 80) : JSON.stringify(v).slice(0, 80)}`).join('; ');
  if (bus && registry.setOnNeedsApproval) registry.setOnNeedsApproval((q) => bus.emit('agent.request', {
    key: q.id + ':' + require('node:crypto').createHash('sha1').update(JSON.stringify(q.args || {})).digest('hex').slice(0, 12),
    label: q.label.charAt(0).toLowerCase() + q.label.slice(1), detail: `${q.who || 'An agent'} (${q.caller}) asked for this${q.args && Object.keys(q.args).length ? ' with ' + brief(q.args) : ''}. Do it yourself on the page if you agree.`,
    page: q.page, pageLabel: pages[q.page] || q.page, verb: q.verb, who: q.who || 'An agent',
  }) || { id: null });
  const ops = createAgentOps({ registry, core, assets: workhorse.assets, projects: workhorse.projects, bus, recipes: workhorse.recipes, kits: workhorse.kits || null, brain, dataDir, isLocked, pageLabel: (p) => pages[p] || (p === 'activity' ? 'Activity' : p) });
  const started = startAgentBridge({ dataDir, ops, log });
  started.catch((e) => log({ error: 'agent bridge did not start: ' + e.message }));
  return { ops, started };
}
module.exports.attachAgentBridge = attachAgentBridge;
