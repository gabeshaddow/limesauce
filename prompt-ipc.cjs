'use strict';
// IPC for the Prompt Enhancer (Home bar wand), the prompt library (Tools > Prompt library) and Evolve jobs.
// Every handler is behind the security gate; the model key stays in main.
const path = require('node:path');

function seeds() {
  const E = require('./prompt-evolve-eval.cjs');
  let titleRules = '';
  try { titleRules = require('./yt-pack.cjs').FIREPLACE_TITLE_RULES; } catch {}
  return [
    { id: 'yt-title-rules', title: 'YouTube title rules', target: 'yt-title', feature: 'yt-pack titles', evaluator: 'yt-title', text: titleRules || 'Formula: specific place + month or season + weather + one detail + what it is for + the lead instruments.' },
    { id: 'clips-caption', title: 'Clips hook and caption prompt', target: 'caption', feature: 'Clips copy', evaluator: 'caption', text: 'Write fresh copy for this vertical clip. The hook is at most 9 words and makes a cold viewer keep watching. The caption is one or two sentences plus 3 to 5 hashtags. Do not invent facts that are not in the transcript. Do not use em dashes.' },
  ];
}

/** A file name for an export, like limesauce-prompts-2026-12-19.json. */
function exportName(ms) { return 'limesauce-prompts-' + new Date(ms).toISOString().slice(0, 10) + '.json'; }
const IMPORT_MAX_BYTES = 20 * 1024 * 1024;
/** Why a file could not be read or written, in plain words. */
function fileProblem(e) {
  const code = e && e.code;
  if (code === 'ENOENT') return 'The file or its folder is not there.';
  if (code === 'EACCES' || code === 'EPERM' || code === 'EBUSY') return 'Windows would not allow it. The file may be open in another app, or the folder is protected.';
  if (code === 'ENOSPC') return 'The disk is full.';
  if (code === 'EISDIR') return 'That is a folder, not a file.';
  return String((e && e.message) || e);
}

/**
 * A prompt's own picture, kept so it survives a restart. The page only knows links to this PC's media server
 * (http://127.0.0.1:<port>/output-<hash>.png), and that port changes on every start. toSaved() turns such a link
 * into { type, file }, the path inside ComfyUI's output folder; toLive() finds the file again, also when it was
 * moved to a cleanup archive. Nothing is copied, and a file that is not there gives no picture.
 */
function createPreviewResolver({ outputDir, runs }) {
  const PL = require('./prompt-library.cjs');
  const fs = require('node:fs');
  const { buildOutputIndex, archiveOutputs, idFor } = require('./output-index.cjs');
  const base = outputDir ? path.resolve(outputDir) : null;
  const root = base && path.basename(base).toLowerCase() === 'output' ? path.dirname(base) : null;
  let archives = null;
  const inside = (dir, file) => { const f = path.resolve(dir, file); return f.startsWith(path.resolve(dir) + path.sep) && fs.existsSync(f) ? f : null; };
  const find = (file) => {
    if (!base) return null;
    const here = inside(base, file);
    if (here) return here;
    if (!archives) archives = root ? archiveOutputs(root) : [];
    for (const dir of archives) { const f = inside(dir, file); if (f) return f; }
    return null;
  };
  function toSaved(p) {
    if (!base || !p || typeof p !== 'object') return null;
    archives = null; // an archive made since the last look counts too
    let file = String(p.file || '');
    if (path.isAbsolute(file)) { const rel = path.relative(base, path.resolve(file)); file = rel.startsWith('..') || path.isAbsolute(rel) ? '' : rel; }
    let saved = PL.cleanPreview({ file, url: p.url });
    const m = saved ? null : /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\/output-([0-9a-f]{20}\.[a-z0-9]+)(?:[?#]|$)/i.exec(String(p.url || ''));
    if (m) {
      const key = m[1].toLowerCase();
      const hit = root ? buildOutputIndex(root).get(key) : null;
      let rel = hit ? [hit.subfolder, hit.filename].filter(Boolean).join('/') : '';
      if (!rel) { // deeper than the index looks: the run's own record names the file
        let list = []; try { list = (runs && runs()) || []; } catch { list = []; }
        for (const x of list.flatMap((r) => (r && Array.isArray(r.media) ? r.media : []))) {
          if (!x || !x.filename) continue;
          const full = path.resolve(base, String(x.subfolder || ''), String(x.filename));
          if ((idFor(full) + path.extname(full)).toLowerCase() === key) { rel = path.relative(base, full); break; }
        }
      }
      saved = PL.cleanPreview({ file: rel });
    }
    return saved && find(saved.file) ? saved : null;
  }
  /** The saved picture with `path`, where the file is now, or `missing` when it is gone. */
  function toLive(saved) {
    const p = PL.cleanPreview(saved);
    if (!p) return undefined;
    const at = find(p.file);
    return at ? { ...p, path: at } : { ...p, missing: true };
  }
  return { toSaved, toLive };
}

const STARTERS_FILE = path.join(__dirname, 'config', 'prompt-starters.json');
const STARTER_PREVIEWS = path.join(__dirname, 'config', 'starter-previews');

/**
 * The library's file and preview jobs, apart from IPC so they can be tested with a stand-in
 * dialog. `dialog` is Electron's; `runs()` gives the generation records and `outputDir` is
 * the folder their files live in.
 */
function createLibraryOps({ library, dialog, getWin, runs, outputDir, startersFile = STARTERS_FILE, now = () => Date.now() }) {
  const PL = require('./prompt-library.cjs');
  const fs = require('node:fs');
  const win = () => { const w = getWin && getWin(); return w && !w.isDestroyed() ? w : undefined; };
  const shown = (p) => p.id !== 'fireplace-room';
  // A picture counts only when its file is really in the output folder.
  const onDisk = (m) => {
    if (!m || !m.filename || !outputDir) return false;
    const base = path.resolve(outputDir);
    const file = path.resolve(base, String(m.subfolder || ''), String(m.filename));
    return file.startsWith(base + path.sep) && fs.existsSync(file);
  };
  const pictures = createPreviewResolver({ outputDir, runs });
  const live = (p) => (p && p.preview ? { ...p, preview: pictures.toLive(p.preview) } : p);
  const answer = (r) => (r && r.prompt ? { ...r, prompt: live(r.prompt) } : r);
  // A picture that cannot be found is left out, and the answer says so; the prompt is still saved.
  const withPicture = (body, job) => {
    if (!body || !body.preview) return answer(job(body || {}));
    const preview = pictures.toSaved(body.preview);
    const { preview: _asked, ...rest } = body;
    const r = answer(job(preview ? { ...rest, preview } : rest));
    return r.ok && !preview ? { ...r, pictureMissing: true } : r;
  };
  return {
    // 'fireplace-room' belonged to the removed Fireplace maker; a saved copy stays on disk but is not listed.
    list: () => ({ ok: true, prompts: library.list().filter(shown).map(live) }),
    get: (id) => ({ ok: true, prompt: live(library.get(id)) }),
    save: (body) => withPicture(body, (b) => library.save(b)),
    update: (id, patch) => withPicture(patch, (b) => library.update(id, b)),
    duplicate: (id) => answer(library.duplicate(id)),
    restore: (record, opts) => answer(library.restore(record, { replace: !!(opts && opts.replace) })),
    approve: (id, v) => answer(library.approve(id, v)),
    /** The starter prompts that ship with the app. Read only: they are never written into the owner's library here. */
    starters() {
      let d;
      try { d = JSON.parse(fs.readFileSync(startersFile, 'utf8')); } catch (e) { return { ok: false, error: 'The starter prompts could not be read. ' + fileProblem(e) }; }
      // `preview` names a shipped picture or clip really made with the starter's own words; one that is not there is left out.
      const starter = (s) => {
        if (!s || !s.preview) return s;
        const { preview, ...rest } = s;
        const file = path.basename(String(preview)); const at = path.join(STARTER_PREVIEWS, file);
        return fs.existsSync(at) ? { ...rest, preview: { type: /\.mp4$/i.test(file) ? 'video' : 'image', file, path: at } } : rest;
      };
      return { ok: true, starters: (Array.isArray(d.starters) ? d.starters : []).map(starter), guides: Array.isArray(d.guides) ? d.guides : [] };
    },
    /** Real outputs made with each saved prompt. Read only; asked for when the library opens. */
    previews() {
      let list = [];
      try { list = (runs && runs()) || []; } catch { list = []; }
      return { ok: true, previews: PL.previewsFor(library.list().filter(shown), list, { exists: onDisk }) };
    },
    /** Writes the prompts (all, or the named ones) to a file the user picks. */
    async exportFile(ids) {
      if (!dialog) return { ok: false, error: 'Saving a file is not available here.' };
      const data = library.exportData({ ids: Array.isArray(ids) ? ids : undefined });
      data.prompts = data.prompts.filter(shown); data.count = data.prompts.length;
      if (!data.count) return { ok: false, error: 'There is nothing to export.' };
      const r = await dialog.showSaveDialog(win(), { title: 'Export prompts', defaultPath: exportName(now()), filters: [{ name: 'JSON', extensions: ['json'] }] });
      if (!r || r.canceled || !r.filePath) return { ok: false, cancelled: true };
      try { fs.writeFileSync(r.filePath, JSON.stringify(data, null, 2)); } catch (e) { return { ok: false, error: 'Could not write the file. ' + fileProblem(e) }; }
      return { ok: true, file: r.filePath, count: data.count, bytes: fs.statSync(r.filePath).size };
    },
    /** Reads a JSON file the user picks and adds its prompts. The file is only read. */
    async importFile() {
      if (!dialog) return { ok: false, error: 'Picking a file is not available here.' };
      const r = await dialog.showOpenDialog(win(), { title: 'Import prompts', properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json'] }] });
      if (!r || r.canceled || !r.filePaths || !r.filePaths[0]) return { ok: false, cancelled: true };
      let text;
      try {
        if (fs.statSync(r.filePaths[0]).size > IMPORT_MAX_BYTES) return { ok: false, error: 'That file is larger than 20 MB.' };
        text = fs.readFileSync(r.filePaths[0], 'utf8');
      } catch (e) { return { ok: false, error: 'Could not read the file. ' + fileProblem(e) }; }
      const out = library.importData(text);
      return out.ok ? { ...out, file: r.filePaths[0] } : out;
    },
    /** The same import from text already in hand (a file dropped on the page). */
    importText(text) {
      if (typeof text !== 'string' || !text.trim()) return { ok: false, error: 'Nothing to import.' };
      if (text.length > IMPORT_MAX_BYTES) return { ok: false, error: 'That file is larger than 20 MB.' };
      return library.importData(text);
    },
  };
}

/**
 * Runs one library job for the page. A job that throws (the disk is full, or the store refuses to
 * write over a file it could not read) comes back as a plain { ok: false, error } the page can show.
 */
async function runLibraryOp(ops, op, args = []) {
  if (!Object.prototype.hasOwnProperty.call(ops, op)) return { ok: false, error: 'Unknown library op.' };
  try { return await ops[op](...args); } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}

function registerPromptIpc({ ipcMain, isLocked, lockedReply, dataDir, vaultRoot, llm, comfy, gpuState, serverJson, getWin, dialog, runs, outputDir }) {
  const library = require('./prompt-library.cjs').createLibrary({ dataDir, seeds: seeds() });
  const files = createLibraryOps({ library, dialog, getWin, runs, outputDir });
  const enhancer = require('./prompt-enhancer.cjs').createEnhancer({ chat: (m, o) => llm.chat(m, o), vaultRoot });
  const E = require('./prompt-evolve-eval.cjs');
  const evaluators = E.createEvaluators({ chat: (m, o) => llm.chat(m, o), comfy, outDir: path.join(dataDir, 'prompt-evolve') });
  const evolve = require('./prompt-evolve.cjs').createEvolve({
    dataDir, library, evaluators, defaultExamples: E.DEFAULT_EXAMPLES, reflection: E.REFLECTION, serverJson, vaultRoot,
    gpuState, llmBusy: () => llm.busySlots(),
    onChange: (jobs) => { const w = getWin && getWin(); if (w && !w.isDestroyed()) require('./event-stream.cjs').emit('cc:evolve:changed', jobs); },
  });
  const gate = (fn) => (...a) => (isLocked() ? lockedReply() : fn(...a));

  ipcMain.handle('cc:prompt:targets', gate(() => ({ ok: true, targets: enhancer.targets() })));
  ipcMain.handle('cc:prompt:enhance', gate((_e, a) => enhancer.enhance(a || {})));
  const LIB = {
    list: files.list,
    get: files.get,
    save: files.save,
    approve: files.approve,
    starters: files.starters,
    remove: (id) => library.remove(id),
    current: (id) => ({ ok: true, current: library.current(id) }),
    status: () => library.status(),
    update: files.update,
    duplicate: files.duplicate,
    restore: files.restore,
    previews: () => files.previews(),
    export: (ids) => files.exportFile(ids),
    import: () => files.importFile(),
    importText: (text) => files.importText(text),
  };
  ipcMain.handle('cc:prompt:lib', gate((_e, op, ...args) => runLibraryOp(LIB, op, args)));
  ipcMain.handle('cc:evolve:start', gate((_e, a) => evolve.start(a || {})));
  ipcMain.handle('cc:evolve:list', gate(() => ({ ok: true, jobs: evolve.list() })));
  ipcMain.handle('cc:evolve:cancel', gate((_e, id) => evolve.cancel(id)));
  ipcMain.handle('cc:evolve:approve', gate((_e, id, idx) => evolve.approve(id, idx)));
  return { library, enhancer, evolve };
}

module.exports = { registerPromptIpc, createLibraryOps, createPreviewResolver, runLibraryOp, fileProblem, exportName, seeds };
