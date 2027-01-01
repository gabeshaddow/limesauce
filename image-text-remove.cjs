'use strict';
// Creative Studio 'Remove text' (DIRECTIVE-PRODUCTION-HARDENING issue e): find text on an image output with the
// local ComfyUI vision model (source-clean detectBoxesInFrame, an image prompt), then remove it with the local
// LaMa model (inpaint/lama-image.py, the same big-lama.pt the Clips removal uses, fetched by text-model.cjs). The result
// is a new sibling file next to the original (<name>_notext.<ext>); the original is never touched.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const SC = require('./source-clean.cjs');

const IMAGE_EXT = /\.(png|jpe?g|webp)$/i;
const IMAGE_PROMPT =
  'You are a precise text detector for images. Find EVERY piece of visible text, letters, numbers, watermark, ' +
  'signature, logo text or caption anywhere in the image, including garbled or partial lettering. ' +
  'Respond with ONLY a JSON object, no other words: ' +
  '{"boxes":[{"label":"what it says","x1":0.0,"y1":0.0,"x2":0.0,"y2":0.0}]}. ' +
  'Coordinates are fractions of the image width (x) and height (y), 0 to 1, top-left origin, tight around the letters. ' +
  'If there is no text, respond exactly {"boxes":[]}. ';

const idFor = (p) => crypto.createHash('sha256').update(path.resolve(p).toLowerCase()).digest('hex').slice(0, 20);

/**
 * A Studio media URL or path -> a file on disk inside the allowed roots. Handles ComfyUI /view URLs,
 * media-port output-<hash> URLs (by walking the output folder two levels deep), file:// URLs and plain paths.
 */
function resolveImage(ref, { comfyRoot, roots = [] }) {
  const s = String(ref || '').trim();
  if (!s) return null;
  const outBase = path.resolve(comfyRoot, 'output');
  const allowed = [outBase, ...require('./output-index.cjs').archiveOutputs(comfyRoot), path.resolve(comfyRoot, 'input'), ...roots.map(r => path.resolve(r))];
  const inside = (f) => allowed.some(b => f.toLowerCase().startsWith(b.toLowerCase() + path.sep));
  let file = null;
  try {
    const u = new URL(s);
    if (u.protocol === 'file:') file = decodeURIComponent(u.pathname.replace(/^\/([A-Za-z]:)/, '$1'));
    else if (u.searchParams.get('filename')) {
      const type = ['input', 'temp'].includes(u.searchParams.get('type')) ? u.searchParams.get('type') : 'output';
      file = path.resolve(comfyRoot, type, u.searchParams.get('subfolder') || '', path.basename(u.searchParams.get('filename')));
    } else {
      const m = /^\/output-([0-9a-f]{20})(\.[a-z0-9]+)$/i.exec(u.pathname);
      if (m) {
        const hit = require('./output-index.cjs').buildOutputIndex(comfyRoot).get((m[1] + m[2]).toLowerCase());
        file = hit ? hit.file : null;
      }
    }
  } catch { file = s; }
  if (!file) return null;
  file = path.resolve(file);
  if (!IMAGE_EXT.test(file) || !fs.existsSync(file) || !inside(file)) return null;
  return file;
}

/** Next free sibling name: <name>_notext.<ext>, then _notext-2, -3 ... (never overwrites). */
function siblingOut(file) {
  const dir = path.dirname(file), ext = path.extname(file), base = path.basename(file, ext).replace(/_notext(-\d+)?$/, '');
  for (let i = 1; i < 500; i++) {
    const f = path.join(dir, `${base}_notext${i === 1 ? '' : '-' + i}${ext}`);
    if (!fs.existsSync(f)) return f;
  }
  throw new Error('Too many cleaned copies next to this image.');
}

function createImageTextRemover({ comfyRoot, roots = [], detect = (f, n) => SC.detectBoxesInFrame(f, n, IMAGE_PROMPT), python = SC.LAMA_PY, tool = path.join(__dirname, 'inpaint', 'lama-image.py'), spawnImpl = spawn, model = null }) {
  async function findText(ref) {
    const file = resolveImage(ref, { comfyRoot, roots });
    if (!file) return { ok: false, error: 'This image is not on disk in the Studio output folder.' };
    if (model && !model.engine()) return { ok: false, error: 'Set up ComfyUI first. This tool runs on it.' };
    if (model && !model.ready()) return { ok: false, needsModel: true, error: 'This tool needs a small model first.' };
    const t0 = Date.now();
    // Finding the text needs one more model that not everyone has. Without it the person draws the boxes.
    let boxes, noFinder = false;
    try { boxes = await detect(file, `cc_rmtext_${idFor(file)}${path.extname(file)}`); } catch (e) { noFinder = true; console.error('[remove text] no finder:', (e && e.message) || e); }
    return { ok: true, file, noFinder, regions: (boxes || []).map(b => ({ x1: b.x1, y1: b.y1, x2: b.x2, y2: b.y2, label: b.label || '' })), ms: Date.now() - t0 };
  }
  function removeText(ref, regionsIn) {
    const file = resolveImage(ref, { comfyRoot, roots });
    if (!file) return Promise.resolve({ ok: false, error: 'This image is not on disk in the Studio output folder.' });
    const regions = require('./live-preview.cjs').cleanRegions(regionsIn);
    if (!regions.length) return Promise.resolve({ ok: false, error: 'Pick at least one text area to remove.' });
    if (!fs.existsSync(SC.LAMA_MODEL) || !fs.existsSync(python)) return Promise.resolve({ ok: false, error: 'The local LaMa model is not installed (ComfyUI/models/lama/big-lama.pt).' });
    const out = siblingOut(file);
    const t0 = Date.now();
    return new Promise((resolve) => {
      let log = '';
      let p;
      try { p = spawnImpl(python, [tool, '--image', file, '--regions', JSON.stringify(regions), '--out', out], { cwd: __dirname, windowsHide: true, env: { ...process.env, LAMA_MODEL: SC.LAMA_MODEL } }); }
      catch (e) { resolve({ ok: false, error: String(e.message || e) }); return; }
      const timer = setTimeout(() => { try { p.kill(); } catch { /* gone */ } }, 300000);
      p.stdout.on('data', d => { log += d; });
      p.stderr.on('data', d => { log += d; if (log.length > 40000) log = log.slice(-20000); });
      p.on('error', e => { clearTimeout(timer); resolve({ ok: false, error: String(e.message || e) }); });
      p.on('close', (code) => {
        clearTimeout(timer);
        const done = /INPAINT_DONE (.+?) ([\d.]+) (\w+)\s*$/m.exec(log);
        if (code === 0 && done && fs.existsSync(out)) resolve({ ok: true, file, out, regions, ms: Date.now() - t0, modelSeconds: Number(done[2]), device: done[3] });
        else { fs.rmSync(out, { force: true }); resolve({ ok: false, error: ((/INPAINT_ERROR (.*)/.exec(log) || [])[1] || log.trim().split('\n').slice(-2).join(' ') || `exit ${code}`).slice(0, 300) }); }
      });
    });
  }
  return { findText, removeText, resolve: (ref) => resolveImage(ref, { comfyRoot, roots }) };
}

function registerImageTextIpc({ ipcMain, isLocked, lockedReply, comfyRoot, roots, backupFetch }) {
  const model = require('./text-model.cjs').createTextModel({ dest: SC.LAMA_MODEL, python: SC.LAMA_PY, backupFetch, log: (m) => console.log('[remove text]', m) });
  const R = createImageTextRemover({ comfyRoot, roots, model });
  const gate = (fn) => async (_e, ...a) => { if (isLocked()) return lockedReply(); try { return await fn(...a); } catch (e) { return { ok: false, error: String((e && e.message) || e) }; } };
  ipcMain.handle('cc:studio:findText', gate((ref) => R.findText(ref)));
  ipcMain.handle('cc:studio:textModel', gate((op) => (op === 'get' ? model.get() : op === 'stop' ? model.stop() : model.status())));
  ipcMain.handle('cc:studio:removeText', gate((ref, regions) => R.removeText(ref, regions)));
  return R;
}

module.exports = { createImageTextRemover, registerImageTextIpc, resolveImage, siblingOut, IMAGE_PROMPT };
