// IPC for the shared workhorse layer: capability registry (capabilities.cjs), and later the asset
// library and recipes. One register call in main.js, every handler gated by the security lock.
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRegistry } = require('./capabilities.cjs');
const { createAssets } = require('./assets-core.cjs');
const { createRecipes } = require('./recipes.cjs');
const { createProjects } = require('./projects-core.cjs');
const { createKits, SLOTS: KIT_SLOTS } = require('./kits-core.cjs');
const { madeWith } = require('./made-with.cjs');

/** Where Mission Control's outputs already live (nothing is moved). */
function assetSources({ dataDir, P = {}, home = os.homedir() }) {
  const tempProof = path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'Temp', 'fireplace-oneshot-proof', 'fireplace-runs.json');
  return {
    clipsJobsFile: path.join(dataDir, 'clips-jobs.json'), postJobsFile: path.join(dataDir, 'post-jobs.json'),
    fireplaceRunsFile: fs.existsSync(path.join(dataDir, 'fireplace-runs.json')) ? path.join(dataDir, 'fireplace-runs.json') : tempProof,
    fireplaceDirs: [path.join(home, 'Downloads', require('./app-folder.cjs').APP_FOLDER, 'Fireplace')],
    comfyOutput: P.COMFY_ROOT ? path.join(P.COMFY_ROOT, 'output') : null,
    generationsFile: [P.STUDIO_DIR && path.join(P.STUDIO_DIR, 'studio-generations.json'), path.join(home, 'models', '_model_browser', 'studio-generations.json')].filter(Boolean).find((f, i) => i === 0 || fs.existsSync(f)) || null,
    facelessDirs: [P.FACELESS_ROOT].filter(Boolean),
    videoDirs: [path.join(home, 'Videos', require('./app-folder.cjs').APP_FOLDER), path.join(home, 'Videos', require('./app-folder.cjs').APP_FOLDER, 'Recipes'), path.join(home, 'Videos', require('./app-folder.cjs').APP_FOLDER, 'B-roll')],
    downloadDirs: [path.join(home, 'Downloads', require('./app-folder.cjs').APP_FOLDER)],
  };
}
const FILTERS = { video: ['mp4', 'mov', 'mkv', 'webm', 'm4v'], audio: ['mp3', 'wav', 'flac', 'm4a', 'aac', 'ogg'], image: ['png', 'jpg', 'jpeg', 'webp'] };

/** What the Character reel recipe needs: the Editor, ComfyUI, Kokoro and the guarded LLM unload. */
function characterDeps({ P = {}, editor = null }) {
  const { createSharedGuard, nvidiaUsed } = require('./llm-guard.cjs');
  const pipeDir = P.AGENT_APPS ? path.join(P.AGENT_APPS, 'youtube-pipeline') : null;
  return {
    editor, comfyRoot: P.COMFY_ROOT || null, pipeDir, voicePy: pipeDir ? path.join(pipeDir, '.venv', 'Scripts', 'python.exe') : null,
    llmGuard: createSharedGuard({ log: (m) => console.log('[character-reel]', m) }), vram: () => nvidiaUsed(),
  };
}
function registerWorkhorseIpc({ ipcMain, isLocked, lockedReply, clipsJobs = null, clipStart = clipsJobs, clipMaker = null, registry = null, assets = null, dataDir = null, P = {}, ffprobe = null, ffmpeg = null, dialog = null, shell = null, getWin = () => null, jobsCore = null, postStudio = null, lyric = null, chat = null, thumb = null, gpuProbe = null, recipesOutRoot = null, oneshot = null, siq = null, fontFile = null, projects = null, kits = null, editor = null }) {
  const caps = registry || createRegistry();
  const lib = assets || (dataDir ? createAssets({ dataDir, ffprobe, sources: assetSources({ dataDir, P }) }) : null);
  // Capabilities that main can run directly. The rest open their page (the registry says so).
  if (clipStart) caps.register('clips.findMoments', async ({ video, count }) => {
    const settings = count ? { clips: count } : undefined;
    const r = await (/^https?:/i.test(video) ? clipStart.start({ url: video, settings }) : clipStart.startFile({ path: video, settings }));
    // `done` is a promise: it stays here (it cannot be sent to a page or an agent), the job id goes out.
    if (!r || !r.ok) return r || { ok: false, error: 'Clips could not start.' };
    for (const p of [r.promise, r.done]) if (p && p.catch) p.catch(() => {});
    return { ok: true, id: r.job && r.job.id, job: r.job };
  });

  // ---- projects (one release or idea: assets, jobs, drafts, links, results on one timeline) ----
  const proj = projects || (dataDir ? createProjects({ dataDir, core: jobsCore, postJobs: () => (postStudio && postStudio._jobs ? postStudio._jobs() : []) }) : null);
  // Covers: fetch the missing YouTube thumbnails once, a few seconds after start (offline is fine).
  if (proj && proj.ensureCovers) setTimeout(() => { proj.ensureCovers().catch(() => {}); }, 4000).unref?.();

  // ---- kits (one folder per artist, client or account; kits-core.cjs) ----
  // The vault note is written only for the real app data (a harness or proof with a scratch appData never writes the vault).
  const realData = dataDir && P.DATA_DIR && path.resolve(dataDir).toLowerCase() === path.resolve(P.DATA_DIR).toLowerCase();
  let kitGuard = null; if (realData) { try { kitGuard = require('./vault-guard.cjs').defaultGuard(); } catch { kitGuard = null; } }
  const kitStore = kits || (dataDir ? createKits({ dataDir, kitsDir: process.env.CC_KITS_DIR || null, vaultGuard: kitGuard }) : null);

  // ---- recipes (one button, estimate first, one confirm, one review in Needs me) ----
  const recipes = jobsCore && dataDir ? createRecipes({
    core: jobsCore, dataDir, outRoot: recipesOutRoot || path.join(os.homedir(), 'Videos', require('./app-folder.cjs').APP_FOLDER, 'Recipes'), assets: lib, clipsJobs, clipMaker, postStudio, lyric, chat, thumb, ffmpeg: ffmpeg || 'ffmpeg', gpuProbe, oneshot, siq, fontFile, ffprobe, projects: proj, kits: kitStore,
    ...characterDeps({ P, editor, ffmpeg }),
    accounts: (id) => (postStudio && postStudio.accounts && postStudio.accounts.get ? postStudio.accounts.get(id) : null),
  }) : null;
  if (recipes) caps.register('recipe.run', async ({ recipe, input }, ctx = {}) => { const r = recipes.start(String(recipe), input || {}, { priority: !ctx.caller || ctx.caller === 'click' ? 'high' : 'low' }); if (r && r.promise) r.promise.catch(() => {}); const { promise, ...rest } = r || {}; return rest; });

  // A started job comes back as {ok, id, promise}. Electron cannot send a promise to a page (the whole call fails), so
  // it is taken off here, for every handler in this file. The job runs on; the page follows it by its id.
  const sendable = (r) => {
    if (!r || typeof r !== 'object' || Array.isArray(r)) return r;
    const waits = Object.keys(r).filter((k) => r[k] && typeof r[k].then === 'function');
    if (!waits.length) return r;
    const out = { ...r };
    for (const k of waits) { Promise.resolve(out[k]).catch(() => {}); delete out[k]; }
    return out;
  };
  const gate = (fn) => async (_e, ...a) => {
    if (isLocked()) return lockedReply();
    try { return sendable(await fn(...a)); } catch (err) { return { ok: false, error: String((err && err.message) || err) }; }
  };
  // The renderer can only call as 'click', 'chat' or 'palette'; agents and crons reach the registry
  // in main (MCP, recipes) and never through this channel.
  const uiCaller = (c) => (['click', 'chat', 'palette'].includes(c) ? c : 'click');
  const OPS = {
    list: () => ({ ok: true, capabilities: caps.list(), pages: caps.pages() }),
    approve: (id, args) => caps.approve(String(id || ''), args || {}, { caller: 'click' }),
    invoke: (id, args, o = {}) => caps.invoke(String(id || ''), args || {}, { caller: uiCaller(o && o.caller), token: (o && o.token) || null }),
  };
  // ---- asset library (one shared picker for Clips, Fireplace, Post and Creative Studio) ----
  const AOPS = {
    list: (o = {}) => {
      if (o.fresh && typeof lib.refresh === 'function') lib.refresh();
      const found = lib.list({ types: o.types || null, origin: o.origin || null, q: o.q || '', limit: Infinity });
      const assets = found.slice(0, Math.min(5000, Number(o.limit) || 120));
      // Lengths for the picker: ffprobe the first uncached ones in the background (cached for next time).
      const todo = assets.filter((a) => !a.probe && a.type !== 'image').slice(0, 24);
      (async () => { for (const a of todo) { try { await lib.probe(a.id); } catch { /* skip */ } } })();
      return { ok: true, assets, total: found.length };
    },
    get: (id) => { const a = lib.get(String(id || '')); return a ? { ok: true, asset: a } : { ok: false, error: 'No such asset.' }; },
    probe: (id) => lib.probe(String(id || '')),
    /** The system file dialog as the fallback; the picked files join the library. */
    browse: async (types) => {
      const want = [].concat(types || ['video', 'audio', 'image']).filter((t) => FILTERS[t]);
      if (!dialog) return { ok: false, error: 'No file dialog here.' };
      const r = await dialog.showOpenDialog(getWin() || undefined, { properties: ['openFile', 'multiSelections'], filters: [{ name: 'Media', extensions: want.flatMap((t) => FILTERS[t]) }] });
      if (r.canceled || !r.filePaths || !r.filePaths.length) return { ok: false, cancelled: true };
      return { ok: true, assets: r.filePaths.map((f) => lib.add(f, { origin: 'Imports' })).filter(Boolean) };
    },
    /** Small images as data URLs (Creative Studio references are data URLs). */
    dataUrl: (id) => {
      const a = lib.get(String(id || ''));
      if (!a || a.type !== 'image') return { ok: false, error: 'Pick an image.' };
      if (a.size > 40 * 1024 * 1024) return { ok: false, error: 'That image is over 40 MB.' };
      const mime = /\.png$/i.test(a.file) ? 'image/png' : /\.webp$/i.test(a.file) ? 'image/webp' : 'image/jpeg';
      return { ok: true, url: 'data:' + mime + ';base64,' + fs.readFileSync(a.file).toString('base64'), name: path.basename(a.file) };
    },
    /** Reveal the file in the OS file manager (Explorer on Windows). */
    reveal: (id) => {
      const a = lib.get(String(id || ''));
      if (!a || !fs.existsSync(a.file)) return { ok: false, error: 'The file is not on disk.' };
      if (!shell) return { ok: false, error: 'No file manager available here.' };
      shell.showItemInFolder(a.file);
      return { ok: true, path: a.file };
    },
    /** Download = save a copy where the owner picks in the system dialog. The original is never moved or changed. */
    saveCopy: async (id) => {
      const a = lib.get(String(id || ''));
      if (!a || !fs.existsSync(a.file)) return { ok: false, error: 'The file is not on disk.' };
      if (!dialog) return { ok: false, error: 'No file dialog here.' };
      const ext = path.extname(a.file).replace(/^\./, '') || '*';
      const r = await dialog.showSaveDialog(getWin() || undefined, { defaultPath: path.join(os.homedir(), 'Downloads', path.basename(a.file)), filters: [{ name: 'Same type', extensions: [ext] }] });
      if (r.canceled || !r.filePath) return { ok: false, cancelled: true };
      if (path.resolve(r.filePath).toLowerCase() === path.resolve(a.file).toLowerCase()) return { ok: false, error: 'That is the original file. Pick another place.' };
      await fs.promises.copyFile(a.file, r.filePath);
      return { ok: true, path: r.filePath };
    },
    /** How it was made: the saved run (prompt, seed, settings) or the ComfyUI PNG's own graph. Read only. */
    madeWith: (id) => {
      const a = lib.get(String(id || ''));
      if (!a) return { ok: false, error: 'No such asset.' };
      return madeWith(a.file, { generationsFile: dataDir ? assetSources({ dataDir, P }).generationsFile : null });
    },
    /** Delete = move to the Windows Recycle Bin (restorable there), only after the owner's confirm click in the UI. Never a hard delete. */
    trash: async (id) => {
      const a = lib.get(String(id || ''));
      if (!a || !fs.existsSync(a.file)) return { ok: false, error: 'The file is not on disk.' };
      if (!shell || typeof shell.trashItem !== 'function') return { ok: false, error: 'The Recycle Bin is not available here.' };
      try { await shell.trashItem(path.resolve(a.file)); } catch (e) { return { ok: false, error: 'Could not move it to the Recycle Bin: ' + String(e && e.message || e) }; }
      if (typeof lib.refresh === 'function') lib.refresh();
      return { ok: true, path: a.file };
    },
  };
  ipcMain.handle('cc:assets', gate((op, ...args) => (!lib ? { ok: false, error: 'The asset library is not set up.' } : AOPS[String(op || '')] ? AOPS[String(op)](...args) : { ok: false, error: 'unknown op' })));

  const ROPS = {
    list: () => ({ ok: true, recipes: recipes.list() }),
    estimate: (id, input) => recipes.estimate(String(id || ''), input || {}),
    // Start = the owner's one confirm on the estimate. It goes through the registry so its rules apply.
    start: (id, input) => caps.invoke('recipe.run', { recipe: String(id || ''), input: input || {} }, { caller: 'click' }),
    reviews: () => ({ ok: true, reviews: recipes.reviews() }),
    reviewed: (jobId) => recipes.markReviewed(String(jobId || '')),
  };
  ipcMain.handle('cc:recipes', gate((op, ...args) => (!recipes ? { ok: false, error: 'Recipes are not set up.' } : ROPS[String(op || '')] ? ROPS[String(op)](...args) : { ok: false, error: 'unknown op' })));

  // Character sheet from one face photo (character-sheet.cjs), a durable job with Cancel in Activity.
  if (jobsCore && kitStore) {
    jobsCore.define('kit:character-sheet', {
      title: 'Character sheet',
      steps: [{ name: 'sheet', label: 'Front, three-quarter, side and two outfits', gpu: true, retries: 0, async run(ctx) {
        const { makeCharacterSheet } = require('./character-sheet.cjs');
        const r = await makeCharacterSheet({ kits: kitStore, kitId: ctx.input.kitId, face: ctx.input.face || null, comfyRoot: P.COMFY_ROOT, python: P.resolvePython ? P.resolvePython('pillow') : null, signal: ctx.signal, log: (m) => ctx.log(m), progress: (pct, t) => ctx.progress(pct, t) });
        return { kitId: ctx.input.kitId, sheet: r.sheet, panels: r.panels.map((x) => x.abs), seconds: r.seconds };
      } }],
    });
  }
  const kitImage = (id, file) => {
    const k = kitStore.get(String(id || '')); if (!k) return { ok: false, error: 'No such person.' };
    const f = path.resolve(String(file || ''));
    if (!f.startsWith(path.resolve(k.folder) + path.sep) || !/\.(png|jpe?g|webp)$/i.test(f) || !fs.existsSync(f)) return { ok: false, error: 'That picture is not in this person\'s folder.' };
    const mime = /\.png$/i.test(f) ? 'image/png' : /\.webp$/i.test(f) ? 'image/webp' : 'image/jpeg';
    return { ok: true, url: 'data:' + mime + ';base64,' + fs.readFileSync(f).toString('base64'), name: path.basename(f) };
  };
  const KOPS = {
    list: () => ({ ok: true, kits: kitStore.list(), folder: kitStore.root }),
    get: (id) => { const k = kitStore.get(String(id || '')); return k ? { ok: true, kit: k } : { ok: false, error: 'No such person.' }; },
    create: (o = {}) => kitStore.create({ name: o && o.name, kind: o && o.kind, group: o && o.group }),
    save: (id, patch) => kitStore.save(String(id || ''), patch || {}),
    /** Add files: an asset id or path from the shared picker, or the system file dialog when none is given. */
    addFile: async (id, slot, src) => {
      if (!KIT_SLOTS[slot]) return { ok: false, error: 'Unknown kind of file.' };
      let files = [].concat(src || []).map((x) => (typeof x === 'string' && x.startsWith('a_') && lib && lib.get(x) ? lib.get(x).file : x)).filter(Boolean);
      if (!files.length) {
        if (!dialog) return { ok: false, error: 'No file dialog here.' };
        const r = await dialog.showOpenDialog(getWin() || undefined, { properties: ['openFile', 'multiSelections'], filters: [{ name: 'Files for this person', extensions: KIT_SLOTS[slot].types }] });
        if (r.canceled || !r.filePaths || !r.filePaths.length) return { ok: false, cancelled: true };
        files = r.filePaths;
      }
      let last = null;
      for (const f of files) { last = kitStore.addFile(String(id || ''), slot, f); if (!last.ok) return last; }
      return last;
    },
    removeFile: (id, rel) => kitStore.removeFile(String(id || ''), rel),
    image: (id, file) => kitImage(id, file),
    jobText: (id) => { const t = kitStore.jobText(String(id || '')); const k = kitStore.get(String(id || '')); return t ? { ok: true, text: t, uses: k.uses } : { ok: false, error: 'No such person.' }; },
    recipeInput: (id, recipeId) => ({ ok: true, input: kitStore.recipeInput(String(id || ''), String(recipeId || '')) }),
    reveal: (id) => { const k = kitStore.get(String(id || '')); if (!k) return { ok: false, error: 'No such person.' }; if (!shell) return { ok: false, error: 'No file manager here.' }; shell.openPath(k.folder); return { ok: true, path: k.folder }; },
    sheet: (id) => {
      const k = kitStore.get(String(id || '')); if (!k) return { ok: false, error: 'No such person.' };
      if (!k.files.faces.length) return { ok: false, error: 'Add a face photo first.' };
      if (!jobsCore) return { ok: false, error: 'The job engine is not running.' };
      return jobsCore.start('kit:character-sheet', { kitId: k.id }, { title: `Character sheet: ${k.name}` });
    },
  };
  ipcMain.handle('cc:kits', gate((op, ...args) => (!kitStore ? { ok: false, error: 'People are not set up.' } : KOPS[String(op || '')] ? KOPS[String(op)](...args) : { ok: false, error: 'unknown op' })));

  if (proj && jobsCore) proj.watch(jobsCore, () => (recipes ? recipes.runs() : {}));
  // Findings (upgrade 1): every recipe or module run that finishes appends one dated line to its workflow's findings note.
  if (jobsCore) { try { require('./findings.cjs').watch(jobsCore); } catch { /* findings never block the app */ } }
  const POPS = {
    list: (o = {}) => ({ ok: true, projects: proj.list({ limit: Math.min(200, Number(o && o.limit) || 60) }) }),
    get: (id) => { const p = proj.get(String(id || '')); return p ? { ok: true, project: p } : { ok: false, error: 'No such project.' }; },
    create: (o = {}) => proj.create({ title: o.title, kind: o.kind, note: o.note }),
    // From the app the owner can add files from the library and published links; jobs and results attach themselves.
    attach: (id, o = {}) => proj.attach(String(id || ''), { assets: [].concat(o.assets || []).filter((x) => typeof x === 'string').map((x) => (x.startsWith('a_') && lib && lib.get(x) ? lib.get(x).file : x)), links: [].concat(o.links || []).filter((l) => l && /^https?:\/\//i.test(l.url || '')) }),
  };
  ipcMain.handle('cc:projects', gate((op, ...args) => (!proj ? { ok: false, error: 'Projects are not set up.' } : POPS[String(op || '')] ? POPS[String(op)](...args) : { ok: false, error: 'unknown op' })));

  ipcMain.handle('cc:capabilities', gate((op, ...args) => (OPS[String(op || '')] ? OPS[String(op)](...args) : { ok: false, error: 'unknown op' })));
  return { capabilities: caps, assets: lib, recipes, projects: proj, kits: kitStore };
}

module.exports = { registerWorkhorseIpc, assetSources };
