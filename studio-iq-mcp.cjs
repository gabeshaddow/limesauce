'use strict';
// Studio IQ as an MCP server (stdio, JSON-RPC 2.0, newline-delimited), so any MCP client
// (Hermes, Claude Desktop, Cursor) can read the local index the way vidIQ's MCP exposes theirs.
// Read-only plus two job tools (coach, comment analysis) that only read public data and the local 27B.
// It talks to studio-iq-server.cjs on 127.0.0.1 with the local token (starts it when needed);
// the token never leaves this machine and is never printed.
// Client config: { "command": "C:/Program Files/nodejs/node.exe", "args": ["<repo>/studio-iq-mcp.cjs"] }
const path = require('node:path');
const os = require('node:os');

const PROTOCOL = '2025-06-18';
const str = (d) => ({ type: 'string', description: d });
const num = (d) => ({ type: 'number', description: d });
const TOOLS = [
  { name: 'siq_stats', call: 'stats', description: 'Index size, data age, niches, competitors and formulas of the local Studio IQ index.', props: {} },
  { name: 'siq_keyword', call: 'keyword', description: 'Keyword score (0-100), demand, competition, related/matching/question searches and the top ranking videos, from the index.', props: { keyword: str('Search phrase') }, required: ['keyword'] },
  { name: 'siq_outliers', call: 'outliers', description: 'Videos far above their channel median (multiple), with VPH and breakouts. Filters like vidIQ outliers.', props: { niche: str('Niche id, e.g. "fireplace jazz"'), type: { type: 'string', enum: ['all', 'long', 'shorts'] }, minMultiple: num('Minimum multiple, e.g. 3'), maxAgeDays: num('Only videos newer than this'), sort: { type: 'string', enum: ['multiple', 'vph', 'views', 'newest'] }, limit: num('Rows, default 25') } },
  { name: 'siq_competitors', call: 'competitors', description: 'Tracked competitor channels side by side: subscribers, median views, cadence, best videos, new uploads.', props: {} },
  { name: 'siq_my_channel', call: 'myChannel', description: "The owner's channel: subscribers, views, VPH now, most viewed, best time to post, earnings estimate.", props: {} },
  { name: 'siq_video', call: 'videoCard', description: 'One video: views, VPH, outlier multiple, SEO score, tags (when in the index).', props: { id: str('11-character YouTube video id') }, required: ['id'] },
  { name: 'siq_trends', call: 'trends', description: 'Rising keywords, new suggestions and rising videos from our history, plus alerts.', props: { niche: str('Optional niche') } },
  { name: 'siq_ranks', call: 'ranks', description: "Rank tracker: the owner's search positions per tracked keyword over time.", props: {} },
  { name: 'siq_achievements', call: 'achievements', description: "Milestones reached and next milestones (with progress) for the owner's channel, from our snapshots.", props: {} },
  { name: 'siq_comment_reports', call: 'commentReports', description: 'Latest comment analyses (themes, questions, requests, sentiment, real quotes) and reply drafts.', props: {} },
  { name: 'siq_ideas', call: 'ideas', description: 'Daily video ideas with predicted view ranges.', props: { day: str('YYYY-MM-DD, default latest') } },
  { name: 'siq_coach', call: 'coach', job: true, description: 'Ask the Studio IQ coach (local chat model over the index and vault, numbered sources). Takes up to a few minutes.', props: { question: str('Question'), deep: { type: 'boolean', description: 'Deep mode: more sources and a reasoning section' } }, required: ['question'] },
  { name: 'siq_analyse_comments', call: 'commentAnalysis', job: true, description: 'Read public comments (yt-dlp, logged out) and analyse them with the local chat model. Never posts.', props: { scope: { type: 'string', enum: ['own', 'outliers', 'video'] }, videoId: str('For scope video') } },
];

function createMcp({ call, sleep = (ms) => new Promise(r => setTimeout(r, ms)), jobTimeoutMs = 15 * 60000 }) {
  async function runTool(t, args) {
    const a = { ...(args || {}) };
    if (t.call === 'outliers' && a.limit == null) a.limit = 25;
    let r = await call(t.call, a);
    if (t.job && r && r.ok && r.id) {
      const until = Date.now() + jobTimeoutMs;
      for (;;) {
        await sleep(2000);
        const j = (await call('jobs', {})).jobs.find(x => x.id === r.id);
        if (!j) throw new Error('The job disappeared (server restarted?).');
        if (j.status === 'done') { r = { ok: true, ...j.result }; break; }
        if (j.status !== 'running') throw new Error(j.error || 'Job ' + j.status);
        if (Date.now() > until) throw new Error('Still running after ' + Math.round(jobTimeoutMs / 60000) + ' minutes; check Studio IQ.');
      }
    }
    if (r && r.ok === false) throw new Error(r.error || 'Studio IQ refused the call.');
    let text = JSON.stringify(r, null, 1);
    if (text.length > 60000) text = text.slice(0, 60000) + '\n... (truncated)';
    return text;
  }

  async function handle(msg) {
    const { id, method, params } = msg || {};
    const reply = (result) => ({ jsonrpc: '2.0', id, result });
    const fail = (code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
    if (id === undefined || id === null) return null; // notifications (initialized, cancelled) need no answer
    if (method === 'initialize') return reply({ protocolVersion: (params && params.protocolVersion) || PROTOCOL, capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'studio-iq', version: '1.0.0' }, instructions: 'Studio IQ: LimeSauce\'s local, free YouTube research index (vidIQ-style). Data is public YouTube data crawled at 1 request a second plus the owner\'s own snapshots. No tool posts to YouTube.' });
    if (method === 'ping') return reply({});
    if (method === 'tools/list') return reply({ tools: TOOLS.map(t => ({ name: t.name, description: t.description, inputSchema: { type: 'object', properties: t.props, ...(t.required ? { required: t.required } : {}) } })) });
    if (method === 'tools/call') {
      const t = TOOLS.find(x => x.name === (params && params.name));
      if (!t) return fail(-32602, 'Unknown tool: ' + (params && params.name));
      try { return reply({ content: [{ type: 'text', text: await runTool(t, params.arguments) }], isError: false }); }
      catch (e) { return reply({ content: [{ type: 'text', text: String(e && e.message || e) }], isError: true }); }
    }
    return fail(-32601, 'Method not found: ' + method);
  }
  return { handle, TOOLS };
}

if (require.main === module) {
  const { createSiqClient } = require('./studio-iq-ipc.cjs');
  const dataDir = process.env.CC_DATA_DIR || path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'CommandCenter');
  const client = createSiqClient({ dataDir, nodeExe: process.execPath });
  const mcp = createMcp({ call: async (name, args) => {
    // jobs-based tools poll 'jobs'; everything else goes through the same allow-list as the app
    return client.call(name, args);
  } });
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
      Promise.resolve(mcp.handle(msg)).then(r => { if (r) process.stdout.write(JSON.stringify(r) + '\n'); }).finally(() => { inflight--; maybeExit(); });
    }
  });
  process.stdin.on('end', () => { ended = true; maybeExit(); });
}

module.exports = { createMcp, TOOLS };
