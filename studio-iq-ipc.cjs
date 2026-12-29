'use strict';
// Electron side of Studio IQ. The index lives in studio-iq-server.cjs on 127.0.0.1. Inside the app it runs as an
// Electron utility process (Electron's own Node has node:sqlite since v3's Electron 45), so no system Node is
// needed and its SQLite work stays off the main thread. Outside Electron (tests, the MCP) it falls back to
// system Node. The port stays for the browser extension and the YouTube OAuth redirect. This module
// starts that server when it is not running and proxies one gated IPC call
// (cc:siq:call) to it with the local token. The token never reaches the
// renderer: "Copy pairing token" writes it to the clipboard from main.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { nodeRuntime } = require('./node-runtime.cjs');

const ALLOWED = new Set(['ping', 'stats', 'jobs', 'crawl', 'firstRead', 'cancel', 'inspect', 'keyword', 'keywords', 'opportunities', 'opportunityThumbs', 'outliers', 'exportCsv', 'trends', 'competitors', 'addCompetitor', 'removeCompetitor', 'channel', 'myChannel', 'videoSeo', 'enrichOwn', 'tagRanks', 'ranks', 'addRank', 'removeRank', 'checkRanks', 'ideas', 'makeIdeas', 'coach', 'bestTime', 'earnings', 'titleScore', 'translate', 'stealFormat', 'draftSeo', 'seoCheck', 'tagSuggest', 'social', 'videoCard', 'videoCards', 'indexVideo', 'oauthStatus', 'oauthSetClient', 'oauthStart', 'oauthDisconnect', 'analytics', 'commentAnalysis', 'commentReplies', 'commentReports', 'ownComments', 'commentRefresh', 'achievements', 'searchMock', 'growth', 'live', 'interest', 'watch', 'broll', 'brollDescribe']);

/** Electron utility process when running inside the app, else null (callers fall back to system Node). */
function utilityFork() {
  if (!process.versions.electron || process.type !== 'browser') return null;
  try {
    const { utilityProcess } = require('electron');
    if (!utilityProcess) return null;
    return (script, env) => {
      const child = utilityProcess.fork(script, [], { env, serviceName: 'Studio IQ', stdio: 'ignore' });
      require('electron').app.once('will-quit', () => { try { child.kill(); } catch { /* already gone */ } });
      return child;
    };
  } catch { return null; }
}

function createSiqClient({ dataDir, port = 37831, fetchImpl = globalThis.fetch, spawnImpl = spawn, forkImpl = utilityFork(), nodeExe = null, serverScript = path.join(__dirname, 'studio-iq-server.cjs') }) {
  const base = `http://127.0.0.1:${port}`;
  const tokenFile = process.env.SIQ_TOKEN_FILE || path.join(dataDir, 'studio-iq-token.json');
  let starting = null;
  const readToken = () => { try { return JSON.parse(fs.readFileSync(tokenFile, 'utf8')).token || ''; } catch { return ''; } };
  async function up() { try { const r = await fetchImpl(base + '/health', { signal: AbortSignal.timeout(1500) }); return r.ok; } catch { return false; } }
  async function ensure() {
    if (await up()) return true;
    if (!starting) starting = (async () => {
      const env = { ...process.env, CC_DATA_DIR: dataDir, SIQ_PORT: String(port) };
      if (forkImpl && !nodeExe) forkImpl(serverScript, env);
      else { const nodeRt = nodeExe ? { bin: nodeExe, env: {} } : nodeRuntime({ sqlite: true }); const p = spawnImpl(nodeRt.bin, [serverScript], { cwd: path.dirname(serverScript), windowsHide: true, detached: false, stdio: 'ignore', env: { ...env, ...nodeRt.env } }); if (p && p.unref) p.unref(); }
      for (let i = 0; i < 30; i++) { await new Promise(r => setTimeout(r, 250)); if (await up()) return true; }
      return false;
    })().finally(() => { starting = null; });
    return starting;
  }
  async function call(name, args = {}) {
    if (!ALLOWED.has(name)) return { ok: false, error: 'YouTube cannot do that.' };
    if (!(await ensure())) return { ok: false, error: forkImpl ? 'YouTube did not start. Close LimeSauce and open it again.' : 'YouTube did not start. Outside the app it needs Node 22.5 or newer.' };
    // 60s, not 20s: a whole-index baseStats rebuild blocks the server event loop for
    // 15-20s (crawl landing, startup warm-up, memo recompute). A request that arrives
    // inside that window must wait out the rebuild, not die mid-flight: at 20s the
    // abort turned a slow first load into a permanent "not loaded yet" error state.
    let r;
    try { r = await fetchImpl(base + '/api/' + name, { method: 'POST', headers: { 'content-type': 'application/json', 'x-siq-token': readToken() }, body: JSON.stringify(args || {}), signal: AbortSignal.timeout(name === 'analytics' ? 30000 : 60000) }); } catch { return { ok: false, error: 'The YouTube helper did not answer. Try again.' }; }
    // Two copies of LimeSauce share this port when neither has its own (two --fresh copies do). The first one's helper
    // answers both, and it refuses the token of the other: that is the only way our own token is turned down.
    if (r.status === 401) return { ok: false, otherCopy: true, error: 'Another LimeSauce is open. Close it to use YouTube here.' };
    try { return await r.json(); } catch { return { ok: false, error: 'The YouTube helper did not answer. Try again.' }; }
  }
  return { call, ensure, readToken, base };
}

function registerStudioIqIpc({ ipcMain, isLocked, lockedReply, dataDir, clipboard, shell, port }) {
  const client = createSiqClient({ dataDir, port });
  const gate = (fn) => async (_e, ...a) => {
    if (isLocked()) return lockedReply();
    try { return await fn(...a); } catch (err) { return { ok: false, error: String(err && err.message || err) }; }
  };
  ipcMain.handle('cc:siq:call', gate(async (name, args) => {
    const n = String(name || '');
    const r = await client.call(n, args && typeof args === 'object' ? args : {});
    if (n === 'oauthStart' && r && r.ok && r.url && shell) { await shell.openExternal(r.url); return { ok: true, opened: true }; }
    return r;
  }));
  ipcMain.handle('cc:siq:copyToken', gate(async () => { await client.ensure(); const t = client.readToken(); if (!t) return { ok: false, error: 'No token yet.' }; clipboard.writeText(t); return { ok: true }; }));
  ipcMain.handle('cc:siq:openExtension', gate(async () => { const dir = path.join(__dirname, 'studio-iq-extension'); if (shell) await shell.openPath(dir); return { ok: true, dir }; }));
  return client;
}

module.exports = { registerStudioIqIpc, createSiqClient, ALLOWED };
