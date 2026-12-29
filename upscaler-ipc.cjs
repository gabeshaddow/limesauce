// upscaler-ipc.cjs: IPC for the Upscale page (images and video, draft and best-quality paths).
// Every handler is lock-gated; record changes are pushed to the renderer. The work itself runs as
// jobs-core engine jobs, so it waits in Mission Control's one GPU queue (priorities, VRAM admission,
// guarded 27B unload) and shows in Activity with Cancel and Resume.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const MEDIA_EXT = /\.(mp4|mov|webm|mkv|avi|m4v|png|jpe?g|webp|bmp|tiff?)$/i;

/** Media URL or path -> a local image or video inside ComfyUI's output/input folder, or a file:/// path. */
function resolveMedia(ref, comfyRoot) {
  const s = String(ref || '').trim();
  if (!s) return null;
  const outBase = path.resolve(comfyRoot, 'output');
  let file = null;
  try {
    const u = new URL(s);
    if (u.protocol === 'file:') file = decodeURIComponent(u.pathname.replace(/^\/([A-Za-z]:)/, '$1'));
    else if (u.searchParams.get('filename')) {
      const type = ['input', 'temp'].includes(u.searchParams.get('type')) ? u.searchParams.get('type') : 'output';
      const base = path.resolve(comfyRoot, type);
      file = path.resolve(base, u.searchParams.get('subfolder') || '', path.basename(u.searchParams.get('filename')));
      if (!file.startsWith(base + path.sep)) file = null;
    } else {
      const m = /^\/output-([0-9a-f]{20})(\.[a-z0-9]+)$/i.exec(u.pathname);
      if (m) {
        const hit = require('./output-index.cjs').buildOutputIndex(comfyRoot).get((m[1] + m[2]).toLowerCase());
        file = hit ? hit.file : null;
      }
    }
  } catch { file = /^[a-z]:[\\/]/i.test(s) ? s : null; }
  if (!file) return null;
  file = path.resolve(file);
  return MEDIA_EXT.test(file) && fs.existsSync(file) ? file : null;
}

function registerUpscalerIpc({ ipcMain, dialog, shell, getWin, isLocked, lockedReply, P, dataDir, jobsCore = null }) {
  const O = require('./media-kit.cjs');
  const U = require('./upscaler.cjs');
  const G = require('./llm-guard.cjs');
  const ffDir = P.FFMPEG_DIR;
  let progress = null; try { progress = require('./comfy-progress-bridge.cjs').getProgress; } catch {}
  const comfy = O.createComfyClient({ comfyRoot: P.COMFY_ROOT, progress });
  let estimates = null; try { estimates = require('./jobs-core.cjs').loadVramEstimates(); } catch {}
  const up = U.createUpscaler({
    dataDir,
    comfyRoot: P.COMFY_ROOT,
    ffmpeg: path.join(ffDir, 'ffmpeg.exe'),
    ffprobe: path.join(ffDir, 'ffprobe.exe'),
    comfy,
    core: jobsCore,
    estimates,
    vramUsed: () => G.nvidiaUsed(),
    vramTotal: () => U.readVramTotal(),
    cancelPrompt: (id) => require('./studio-jobs.cjs').cancelPrompt(id),
    comfyFree: () => U.comfyIdleFree(),
    onChange: (jobs) => { try { const w = getWin(); if (w && !w.isDestroyed()) require('./event-stream.cjs').emit('cc:upscaler:changed', jobs); } catch {} },
  });
  up.resume();
  const gate = (fn) => async (e, ...a) => {
    if (isLocked()) return lockedReply();
    try { return await fn(...a); } catch (err) { return { ok: false, error: String(err && err.message || err) }; }
  };
  const info = (p) => { try { return { ok: true, path: p, ...up.probe(p) }; } catch (err) { return { ok: false, path: p, error: 'Could not read that file: ' + err.message }; } };
  const okFile = (p) => typeof p === 'string' && MEDIA_EXT.test(p) && fs.existsSync(p);

  ipcMain.handle('cc:upscaler:list', gate(() => ({ ok: true, jobs: up.list(), models: up.models(), outDir: up.outDir })));
  ipcMain.handle('cc:upscaler:pick', gate(async () => {
    const r = await dialog.showOpenDialog(getWin(), {
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Images and videos', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'tif', 'tiff', 'mp4', 'mov', 'webm', 'mkv', 'avi', 'm4v'] }],
    });
    if (r.canceled || !r.filePaths.length) return { ok: true, files: [] };
    return { ok: true, files: r.filePaths.map(info) };
  }));
  ipcMain.handle('cc:upscaler:probe', gate((paths) => ({ ok: true, files: [].concat(paths || []).map(String).filter(okFile).map(info) })));
  ipcMain.handle('cc:upscaler:estimate', gate(async (o) => {
    const src = String((o || {}).source || '');
    if (!okFile(src)) return { ok: false, error: 'Pick an image or video file first.' };
    return up.estimate(o || {}, await up.card());
  }));
  ipcMain.handle('cc:upscaler:start', gate(async (o) => {
    const src = String((o || {}).source || '');
    if (!okFile(src)) return { ok: false, error: 'Pick an image or video file first.' };
    const job = await up.start(o || {});
    return { ok: true, job };
  }));
  ipcMain.handle('cc:upscaler:startBatch', gate(async (o) => {
    const sources = [].concat((o || {}).sources || []).map(String).filter(okFile);
    if (!sources.length) return { ok: false, error: 'Add image or video files first.' };
    const results = await up.startBatch({ ...(o || {}), sources });
    return { ok: results.some((r) => r.ok), results, error: results.every((r) => !r.ok) ? results[0].error : undefined };
  }));
  // A Creative Studio media URL (media server output-<hash>, ComfyUI /view, or file:///) -> the local file.
  ipcMain.handle('cc:upscaler:resolve', gate((url) => {
    const f = resolveMedia(url, P.COMFY_ROOT);
    return f ? { ok: true, path: f } : { ok: false, error: 'That output file is not on this PC any more.' };
  }));
  ipcMain.handle('cc:upscaler:cancel', gate((id) => up.cancel(String(id || ''))));
  ipcMain.handle('cc:upscaler:remove', gate((id) => up.remove(String(id || ''))));
  ipcMain.handle('cc:upscaler:showFile', gate((id) => {
    const j = up.get(String(id || ''));
    if (!j || !j.outFile || !fs.existsSync(j.outFile)) return { ok: false, error: 'No output file yet.' };
    (shell || require('electron').shell).showItemInFolder(j.outFile);
    return { ok: true, path: j.outFile };
  }));
  return up;
}

module.exports = { registerUpscalerIpc, resolveMedia };
