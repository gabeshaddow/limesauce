'use strict';
// IPC for the research tools of upgrades 3, 13 and 14 (one register call in main.js):
//   cc:scriptlib  script library (script-library.cjs): outliers to pick, add videos, structure, write scripts
//   cc:ctopics    comments on several videos at once (comment-topics.cjs)
//   cc:shotlib    shot library (shot-library.cjs): screenshots or video frames, describe, ~20 prompts
// Long steps run as jobs-core jobs (visible with Cancel in Activity); the page polls `task` for the result.
// Every handler is gated by the app lock. Nothing here posts anything anywhere.
const fs = require('node:fs');
const path = require('node:path');
const lib = require('./script-library.cjs');
const ct = require('./comment-topics.cjs');
const shots = require('./shot-library.cjs');

const SPOKEN_NICHES = new Set(['sleep stories', 'how songs were made', 'hip hop history', 'album breakdown']);
const NOT_SPOKEN = /\b(mix|official (video|audio)|letra|tiny desk|lyrics?|slowed|vinyl|playlist|meditation|lullaby|ambience|ambient|fireplace|piano|jazz)\b/i;

/** Chat adapter over local-llm.cjs (node:http, no 300 s fetch limit): -> {text, model}; throws on failure. */
function llmChat(serverJson) {
  const ll = require('./local-llm.cjs').createLocalLlm(serverJson ? { serverJson } : {});
  return async (messages, o = {}) => {
    const r = await ll.chat(messages, { maxTokens: o.maxTokens, temperature: o.temperature, timeoutMs: 15 * 60000 });
    if (!r.ok) throw new Error(r.error || 'The local model did not answer.');
    return { text: r.content, model: r.providerModel };
  };
}

/** Outliers the owner can pick from: the spoken niches first (scripts need speech), with their numbers. */
function pickable(rows, { spokenOnly = true, limit = 60 } = {}) {
  return (rows || []).filter((r) => (r.platform || 'youtube') === 'youtube' && (!spokenOnly || (SPOKEN_NICHES.has(r.niche) && !NOT_SPOKEN.test(r.title))))
    .slice(0, limit).map((r) => ({ id: r.id, title: r.title, channel: r.channel, multiple: r.multiple, niche: r.niche, views: r.views, durationSec: r.duration, relevant: !!r.relevant }));
}

function registerResearchIpc({ ipcMain, isLocked, lockedReply, dataDir, P = {}, jobsCore = null, siq = null, kits = null, dialog = null, getWin = () => null, serverJson = null, ffmpeg = 'ffmpeg', ffprobe = 'ffprobe', vaultRoot = null, speech = null }) {
  const realData = dataDir && P.DATA_DIR && path.resolve(dataDir).toLowerCase() === path.resolve(P.DATA_DIR).toLowerCase();
  let guard = null; if (realData) { try { guard = require('./vault-guard.cjs').defaultGuard(); } catch { guard = null; } }
  const vRoot = vaultRoot || (realData ? require('./vault-config.cjs').VAULT : null);
  const chat = llmChat(serverJson);
  const kitStore = kits || null;
  const scripts = lib.createScriptLibrary({
    dataDir, chat, kits: kitStore, speech,
    findings: (wf) => require('./findings.cjs').promptBlock(wf),
    vaultWrite: guard ? (rel, text) => { fs.mkdirSync(path.dirname(path.join(vRoot, rel)), { recursive: true }); guard.writeFileSync(rel, text, { actor: 'agent' }); } : null,
  });
  const channelVideos = async () => { if (!siq) return []; const me = await siq.call('myChannel', {}); const id = me && me.channel && me.channel.id; if (!id) return []; const r = await siq.call('channel', { id }); return ct.channelVideosFrom(r && r.ok !== false ? r : null); };
  const topics = ct.createCommentTopics({ dataDir, chat, channelVideos, vaultRoot: vRoot });
  const shotLib = shots.createShotLibrary({ dataDir, chat, kits: kitStore, ffmpeg, ffprobe });

  // ---- tasks: one jobs-core kind per tool; results kept here for the page to read ----
  const tasks = new Map(); const fns = new Map();
  const KINDS = { 'research:scripts': 'Script library', 'research:comments': 'Comment topics', 'research:shots': 'Shot library' };
  if (jobsCore) for (const [kind, title] of Object.entries(KINDS)) {
    jobsCore.define(kind, { title, steps: [{ name: 'run', label: title, gpu: false, retries: 0, async run(ctx) {
      const fn = fns.get(ctx.input.taskId); const t = tasks.get(ctx.input.taskId);
      if (!fn || !t) throw Object.assign(new Error('LimeSauce restarted while this ran. Start it again from its page.'), { noRetry: true });
      return fn(ctx, t);
    } }] });
  }
  function task(kind, title, body) {
    const id = 'rt-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const t = { id, kind, title, status: 'running', step: 'Starting', result: null, error: null, at: new Date().toISOString() };
    tasks.set(id, t); if (tasks.size > 60) tasks.delete(tasks.keys().next().value);
    const fn = async (ctx) => {
      const onStep = (s) => { t.step = String(s); if (ctx && ctx.progress) ctx.progress(null, t.step); };
      try {
        const r = await body({ onStep, signal: ctx && ctx.signal });
        if (r && r.ok === false) { t.status = 'error'; t.error = r.error; t.result = r; throw Object.assign(new Error(r.error), { noRetry: true }); }
        t.status = 'done'; t.result = r; t.step = 'Done';
        return { ok: true, kind: t.kind };
      } catch (e) { if (t.status !== 'error') { t.status = (ctx && ctx.signal && ctx.signal.aborted) ? 'cancelled' : 'error'; t.error = String(e.message || e); } throw e; }
    };
    fns.set(id, fn);
    if (jobsCore) { const s = jobsCore.start(kind, { taskId: id }, { title }); if (s && s.id) t.jobId = s.id; if (s && s.promise) s.promise.catch(() => {}); }
    else fn(null).catch(() => {});
    return { ok: true, taskId: id, jobId: t.jobId || null };
  }
  const taskView = (id) => { const t = tasks.get(String(id || '')); return t ? { ok: true, task: t } : { ok: false, error: 'No such task (LimeSauce may have restarted).' }; };

  const gate = (fn) => async (_e, op, ...args) => {
    if (isLocked()) return lockedReply();
    try { return await fn(String(op || ''), ...args); } catch (err) { return { ok: false, error: String((err && err.message) || err) }; }
  };
  const outliers = async ({ spokenOnly = true } = {}) => {
    if (!siq) return { ok: false, error: 'YouTube research is not running.' };
    const r = await siq.call('outliers', { type: 'long', minMultiple: 2, maxAgeDays: 730, sort: 'multiple', limit: 400 });
    if (!r || r.ok === false) return { ok: false, error: (r && r.error) || 'YouTube research did not answer.' };
    return { ok: true, rows: pickable(r.rows, { spokenOnly }), source: 'Breakout videos (2x or more, last 2 years)' + (spokenOnly ? ', spoken niches: ' + [...SPOKEN_NICHES].join(', ') : '') };
  };

  const SOPS = {
    list: () => scripts.list(),
    outliers: (o) => outliers(o || {}),
    add: (o = {}) => {
      const items = [...(Array.isArray(o.items) ? o.items : []), ...ct.idsFrom(o.links || '', 20).map((id) => ({ id, from: 'pasted link' }))].slice(0, 20);
      if (!items.length) return { ok: false, error: 'Pick outliers or paste YouTube links.' };
      return task('research:scripts', `Script library: add ${items.length} video${items.length === 1 ? '' : 's'}`, async ({ onStep, signal }) => {
        const done = [], failed = [];
        for (const [i, it] of items.entries()) {
          if (signal && signal.aborted) break;
          let added = null;
          try { const r = await scripts.add(it, { onStep: (s) => onStep(`${i + 1} of ${items.length}: ${s}`) }); if (r.ok) { added = r.entry.id; done.push(added); } else failed.push({ id: it.id, error: r.error }); }
          catch (e) { failed.push({ id: it.id, error: String(e.message || e) }); }
          if (added && o.structure !== false) {
            const r = await scripts.structure(added, { onStep: (s) => onStep(`${i + 1} of ${items.length}: ${s}`) });
            if (!r.ok) failed.push({ id: added, error: 'structure: ' + r.error });
            if (r.busy) { failed.push({ id: null, error: 'Stopped structuring: the GPU stayed busy. The transcripts are saved; press Structure later.' }); o = { ...o, structure: false }; }
          }
        }
        return { ok: done.length > 0, error: done.length ? null : (failed[0] && failed[0].error) || 'Nothing was added.', added: done, failed };
      });
    },
    structure: (id) => task('research:scripts', 'Script library: structure', async ({ onStep }) => {
      const ids = id === 'all' ? scripts.list().structures.filter((e) => !e.structure).map((e) => e.id) : [String(id || '')];
      const out = [];
      for (const x of ids) { const r = await scripts.structure(x, { onStep }); out.push({ id: x, ok: r.ok, error: r.error }); if (r.busy) return { ok: false, error: r.error, results: out }; }
      return { ok: out.some((r) => r.ok), error: out.find((r) => !r.ok) ? out.find((r) => !r.ok).error : null, results: out };
    }),
    write: (o = {}) => task('research:scripts', 'Script library: write a script', ({ onStep }) => scripts.write(o, { onStep })),
    remove: (id) => scripts.remove(String(id || '')),
    task: (id) => taskView(id),
    structureText: (id) => ({ ok: true, text: lib.structureBlock(dataDir, String(id || '')) }),
  };
  const COPS = {
    list: () => topics.list(),
    candidates: (o) => outliers({ spokenOnly: !!(o && o.spokenOnly) }),
    research: (o = {}) => task('research:comments', `Comment topics: ${(o.videos || []).length + ct.idsFrom(o.links || '').length} videos`, ({ onStep }) => topics.research(o, { onStep })),
    task: (id) => taskView(id),
  };
  const HOPS = {
    list: () => shotLib.list(),
    warm: () => shotLib.warm(),
    addImages: async (paths) => {
      let files = [].concat(paths || []).filter(Boolean);
      if (!files.length) {
        if (!dialog) return { ok: false, error: 'No file dialog here.' };
        const r = await dialog.showOpenDialog(getWin() || undefined, { properties: ['openFile', 'multiSelections'], filters: [{ name: 'Pictures', extensions: ['png', 'jpg', 'jpeg', 'webp'] }] });
        if (r.canceled || !r.filePaths || !r.filePaths.length) return { ok: false, cancelled: true };
        files = r.filePaths;
      }
      const added = []; for (const f of files.slice(0, 20)) { const r = shotLib.addImage(f); if (!r.ok) return r; added.push(r.ref); }
      return { ok: true, added };
    },
    addData: (dataUrl, name) => shotLib.addImage(String(dataUrl || ''), { name: String(name || ''), source: { kind: 'screenshot' } }),
    pickVideo: async () => {
      if (!dialog) return { ok: false, error: 'No file dialog here.' };
      const r = await dialog.showOpenDialog(getWin() || undefined, { properties: ['openFile'], filters: [{ name: 'Videos', extensions: ['mp4', 'mov', 'mkv', 'webm', 'm4v'] }] });
      if (r.canceled || !r.filePaths || !r.filePaths.length) return { ok: false, cancelled: true };
      return shotLib.frames(r.filePaths[0], { count: 8 });
    },
    frames: (video, o) => shotLib.frames(String(video || ''), o || {}),
    frameImage: (file) => { const f = path.resolve(String(file || '')); if (!f.toLowerCase().startsWith(path.resolve(dataDir, 'shot-library', 'frames').toLowerCase()) || !fs.existsSync(f)) return { ok: false, error: 'Not a picked frame.' }; return { ok: true, url: 'data:image/jpeg;base64,' + fs.readFileSync(f).toString('base64') }; },
    addFrame: (file, video, t) => shotLib.addImage(String(file || ''), { source: { kind: 'video frame', video: String(video || ''), t: Number(t) || 0 }, name: path.basename(String(video || 'video')) + ' at ' + (Number(t) || 0) + ' s' }),
    describe: (id) => task('research:shots', 'Shot library: describe a picture', ({ onStep }) => shotLib.describe(String(id || ''), { onStep })),
    recreate: (id) => task('research:shots', 'Describe a picture', ({ onStep, signal }) => shotLib.recreate(String(id || ''), { onStep, signal })),
    prompts: (id, o) => task('research:shots', 'Shot library: write shot prompts', ({ onStep }) => shotLib.prompts(String(id || ''), o || {}, { onStep })),
    remove: (id) => shotLib.remove(String(id || '')),
    image: (id) => shotLib.image(String(id || '')),
    task: (id) => taskView(id),
  };
  const route = (OPS) => gate((op, ...a) => (OPS[op] ? OPS[op](...a) : { ok: false, error: 'unknown op' }));
  ipcMain.handle('cc:scriptlib', route(SOPS));
  ipcMain.handle('cc:ctopics', route(COPS));
  ipcMain.handle('cc:shotlib', route(HOPS));
  return { scripts, topics, shots: shotLib, tasks };
}

module.exports = { registerResearchIpc, pickable, llmChat, SPOKEN_NICHES };
