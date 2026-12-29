'use strict';
// LimeSauce as an MCP server (stdio, JSON-RPC 2.0, newline-delimited; same pattern as studio-iq-mcp.cjs),
// so Hermes agents and Claude Code sessions use the app directly: one tool per capability in
// config/capabilities.json, plus jobs, assets, projects and Needs me.
// It talks to the RUNNING app through agent-bridge.cjs (127.0.0.1, token from %APPDATA%/CommandCenter/
// agent-bridge.json, never printed). Approval rules live in the app's registry: post, upload, publish, spend
// and message only leave a request in Needs me; nothing here can approve.
// Client config: { "command": "C:/Program Files/nodejs/node.exe", "args": ["<repo>/mission-control-mcp.cjs"] }
// CC_DATA_DIR picks another data folder (a test harness); unset or a literal ${...} means the real one.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const PROTOCOL = '2025-06-18';
const CAPS = path.join(__dirname, 'config', 'capabilities.json');
const str = (d) => ({ type: 'string', description: d });
const num = (d) => ({ type: 'number', description: d });

/** JSON schema for one registry input type. */
function schemaFor(input) {
  const types = String(input.type).split('|');
  const desc = `${input.name}${input.required ? ' (needed)' : ''}: ${types.join(' or ')}`;
  if (types.every((t) => t === 'number' || t === 'seconds')) return { type: 'number', description: desc };
  if (types.every((t) => t === 'boolean')) return { type: 'boolean', description: desc };
  if (types.every((t) => t === 'object')) return { type: 'object', description: desc };
  if (types.every((t) => t === 'accounts' || t === 'drafts')) return { type: 'array', items: { type: 'string' }, description: desc };
  return { type: 'string', description: desc + (types.some((t) => ['file', 'video', 'audio', 'image'].includes(t)) ? ' (a local file path)' : '') };
}
const toolName = (id) => 'cap_' + id.replace(/\./g, '_');

function capabilityTools(raw) {
  return (raw.capabilities || []).filter((c) => c.id !== 'page.open').map((c) => {
    const gated = (c.effects || []).some((e) => ['publish', 'upload', 'spend', 'message'].includes(e));
    const props = Object.fromEntries((c.inputs || []).map((i) => [i.name, schemaFor(i)]));
    // A brand kit (kits_list) for recipe runs: fills account, artist, style, scene and voice; typed input still wins.
    if (c.id === 'recipe.run') props.kitId = { type: 'string', description: 'kitId: a person id from kits_list. The run uses that person (account, artist, style, voice); values typed in input still win. The job records the person.' };
    const required = (c.inputs || []).filter((i) => i.required).map((i) => i.name);
    return {
      name: toolName(c.id), capability: c.id,
      description: `${c.label}. ${c.says}${gated ? ' Needs the owner\'s OK: calling it only puts a request on the owner\'s list in LimeSauce (Activity, Waiting for you), it never posts, uploads, spends or messages.' : ''}${c.id === 'recipe.run' ? ' recipe = long-to-shorts | release-song | raw-to-edit | character-reel | variants; input = the recipe inputs (see recipes_list). Returns the job id; read progress with job_status.' : ''}`,
      inputSchema: { type: 'object', properties: props, ...(required.length ? { required } : {}) },
    };
  });
}

const FIXED = [
  { name: 'recipes_list', call: 'recipes', description: 'Recipes (whole workflows from one call) with their inputs and the owner\'s remembered defaults.', props: {} },
  { name: 'recipe_estimate', call: 'estimate', description: 'Time, GPU minutes and disk a recipe would take, and whether it waits for the GPU. Starts nothing.', props: { recipe: str('Recipe id'), input: { type: 'object', description: 'Recipe inputs' } }, required: ['recipe'] },
  { name: 'jobs_list', call: 'jobs', description: 'Jobs in LimeSauce\'s job engine (recipes, Clips, renders, Post): status, stage and the person a run used.', props: { limit: num('Rows, default 30'), kind: str('Only this kind, e.g. recipe:release-song'), active: { type: 'boolean', description: 'Only running or waiting jobs' }, kitId: str('Only jobs that ran with this person (an id from kits_list)') } },
  { name: 'kits_list', call: 'kits', description: 'People (artists, clients, accounts, characters): id, name, kind and the defaults a recipe run takes from them. Pass the id as kitId to cap_recipe_run.', props: {} },
  { name: 'job_status', call: 'job', description: 'One job with its steps (state and detail of each), whether an agent started it, and the steps it can retry from.', props: { id: str('Job id') }, required: ['id'] },
  { name: 'job_cancel', call: 'cancel', description: 'Stop a job an agent started. A job the owner started is never stopped: the request goes to the owner\'s list in LimeSauce (Activity, Waiting for you).', props: { id: str('Job id'), why: str('Why it should stop') }, required: ['id'] },
  { name: 'job_retry', call: 'retry', description: 'Run a stopped or failed job again from one step (default: the step that failed). Never the whole workflow.', props: { id: str('Job id'), step: str('Step name') }, required: ['id'] },
  { name: 'assets_search', call: 'assets', description: 'Search every file LimeSauce made or imported (clips, songs, videos, pictures): path, type, length, scores, where it was published.', props: { q: str('Words in the title or path'), types: { type: 'array', items: { type: 'string', enum: ['video', 'audio', 'image'] } }, limit: num('Rows, default 20') } },
  { name: 'projects_list', call: 'projects', description: 'Projects (one release or idea each) with stage (idea, making, made, drafts, scheduled, published, measured) and the next step.', props: { limit: num('Rows, default 30') } },
  { name: 'project_get', call: 'project', description: 'One project: its timeline, assets, jobs, drafts, published links and results.', props: { id: str('Project id') }, required: ['id'] },
  { name: 'project_create', call: 'projectCreate', description: 'Make a project for a release or idea.', props: { title: str('Name'), kind: { type: 'string', enum: ['song', 'album', 'clips', 'client', 'idea'] }, note: str('One line') }, required: ['title'] },
  { name: 'project_attach', call: 'projectAttach', description: 'Add files (asset ids or local paths) or published links to a project. Recipe runs attach themselves.', props: { id: str('Project id'), assets: { type: 'array', items: { type: 'string' } }, links: { type: 'array', items: { type: 'object', properties: { url: { type: 'string' }, label: { type: 'string' } } } }, note: str('One line') }, required: ['id'] },
  { name: 'needs_me', call: 'needs', description: 'What waits for the owner: requests and offers on the owner\'s list in LimeSauce (Activity, Waiting for you), finished recipes to review, stopped jobs.', props: {} },
];

function createMcp({ call, caps = JSON.parse(fs.readFileSync(CAPS, 'utf8')), who = 'An agent' }) {
  const capTools = capabilityTools(caps);
  const tools = [...capTools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })),
    ...FIXED.map((t) => ({ name: t.name, description: t.description, inputSchema: { type: 'object', properties: t.props, ...(t.required ? { required: t.required } : {}) } }))];
  async function runTool(name, args) {
    const ct = capTools.find((t) => t.name === name);
    // kitId rides inside the recipe input (recipes.normalize applies the kit), so the job's own input records it.
    if (ct && ct.capability === 'recipe.run' && args && args.kitId) {
      const { kitId, ...rest } = args;
      args = { ...rest, input: { ...((rest.input && typeof rest.input === 'object') ? rest.input : {}), kitId: (rest.input && rest.input.kitId) || String(kitId) } };
    }
    const r = ct ? await call('invoke', { id: ct.capability, args: args || {}, who }) : await call(FIXED.find((t) => t.name === name).call, args || {});
    let text = JSON.stringify(r, null, 1);
    if (text.length > 60000) text = text.slice(0, 60000) + '\n... (truncated)';
    return { text, isError: !(r && r.ok) };
  }
  async function handle(msg) {
    const { id, method, params } = msg || {};
    const reply = (result) => ({ jsonrpc: '2.0', id, result });
    const fail = (code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
    if (id === undefined || id === null) return null;
    if (method === 'initialize') return reply({ protocolVersion: (params && params.protocolVersion) || PROTOCOL, capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'missioncontrol', version: '1.0.0' }, instructions: 'LimeSauce: a local creative workhorse (recipes, clips, lyric videos, songs, post drafts). Start work with cap_recipe_run or the other cap_ tools, follow it with job_status, file results into projects. Posting, uploading, publishing, spending and messaging never happen from here: those calls go to the owner\'s list in LimeSauce (Activity, Waiting for you) and nothing happens until the owner says yes.' });
    if (method === 'ping') return reply({});
    if (method === 'tools/list') return reply({ tools });
    if (method === 'tools/call') {
      const n = params && params.name;
      if (!tools.some((t) => t.name === n)) return fail(-32602, 'Unknown tool: ' + n);
      try { const r = await runTool(n, params.arguments); return reply({ content: [{ type: 'text', text: r.text }], isError: r.isError }); }
      catch (e) { return reply({ content: [{ type: 'text', text: String((e && e.message) || e) }], isError: true }); }
    }
    return fail(-32601, 'Method not found: ' + method);
  }
  return { handle, tools };
}

/** Client for the running app's agent bridge. */
function bridgeClient(dataDir) {
  return async function call(name, args) {
    let b;
    try { b = JSON.parse(fs.readFileSync(path.join(dataDir, 'agent-bridge.json'), 'utf8')); } catch { return { ok: false, error: 'LimeSauce is not running (no agent bridge). Start the app, then try again.' }; }
    try {
      const r = await fetch(`http://${b.host || '127.0.0.1'}:${b.port}/call/${encodeURIComponent(name)}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-mc-token': b.token }, body: JSON.stringify(args || {}), signal: AbortSignal.timeout(120000) });
      return await r.json();
    } catch (e) { return { ok: false, error: 'LimeSauce did not answer (' + String((e && e.message) || e) + '). Is the app running?' }; }
  };
}

function dataDirFromEnv(env = process.env) {
  const v = env.CC_DATA_DIR;
  if (v && !/^\$\{/.test(v)) return v;
  return path.join(env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'CommandCenter');
}

if (require.main === module) {
  const mcp = createMcp({ call: bridgeClient(dataDirFromEnv()), who: process.env.MC_AGENT_NAME && !/^\$\{/.test(process.env.MC_AGENT_NAME) ? process.env.MC_AGENT_NAME : 'A Hermes agent' });
  let buf = '', inflight = 0, ended = false;
  const maybeExit = () => { if (ended && !inflight) setTimeout(() => process.exit(0), 50); };
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line) continue;
      let msg; try { msg = JSON.parse(line); } catch { process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) + '\n'); continue; }
      inflight++;
      Promise.resolve(mcp.handle(msg)).then((r) => { if (r) process.stdout.write(JSON.stringify(r) + '\n'); }).finally(() => { inflight--; maybeExit(); });
    }
  });
  process.stdin.on('end', () => { ended = true; maybeExit(); });
}

module.exports = { createMcp, capabilityTools, bridgeClient, dataDirFromEnv, FIXED, toolName };
