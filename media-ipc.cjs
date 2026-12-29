// Shared media IPC: the file picker, ComfyUI output lookup, Lightbox Download / Show file, and Video tune
// (plain-English ffmpeg adjustments plus a live draft frame). These lived in the Fireplace page's IPC until
// the Fireplace maker was removed (2026-12-07). Every handler is gated by the security lock.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createVideoTune } = require('./video-tune.cjs');

function registerMediaIpc({ ipcMain, dialog, shell, getWin, isLocked, lockedReply, P }) {
  const comfyOut = path.join(P.COMFY_ROOT, 'output');
  const ffDir = P.FFMPEG_DIR;
  const serverJson = path.join(P.HERMES_HOME, 'runtimes', 'llamacpp', 'server.json');
  const gate = (fn) => async (e, ...a) => {
    if (isLocked()) return lockedReply();
    try { return await fn(...a); } catch (err) { return { ok: false, error: String(err && err.message || err) }; }
  };
  const emit = (channel, s) => { try { const w = getWin(); if (w && !w.isDestroyed()) require('./event-stream.cjs').emit(channel, s); } catch {} };

  const picked = new Set(); // files the owner chose in the picker may be opened full size and saved too
  ipcMain.handle('cc:media:pick', gate(async (kind) => {
    const filters = kind === 'audio' ? [{ name: 'Audio', extensions: ['mp3', 'wav', 'flac', 'm4a', 'aac', 'ogg'] }]
      : kind === 'any' ? [{ name: 'Videos and photos', extensions: ['mp4', 'mov', 'm4v', 'webm', 'mkv', 'png', 'jpg', 'jpeg', 'webp'] }]
      : kind === 'video' ? [{ name: 'Video', extensions: ['mp4', 'mov', 'webm', 'mkv'] }]
      : [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] }];
    const r = await dialog.showOpenDialog(getWin(), { properties: kind === 'audio' ? ['openFile', 'multiSelections'] : ['openFile'], filters });
    if (!r.canceled) for (const f of r.filePaths) picked.add(path.resolve(f));
    return { ok: !r.canceled, paths: r.canceled ? [] : r.filePaths };
  }));

  // A Studio media URL (ComfyUI /view?filename=..&subfolder=..) -> file on disk, inside ComfyUI/output only.
  ipcMain.handle('cc:media:resolve', gate((url) => {
    let filename = '', subfolder = '';
    try { const u = new URL(String(url)); filename = u.searchParams.get('filename') || ''; subfolder = u.searchParams.get('subfolder') || ''; } catch { filename = String(url || ''); }
    const full = path.resolve(comfyOut, subfolder, path.basename(filename));
    if (!full.startsWith(path.resolve(comfyOut) + path.sep)) return { ok: false, error: 'Outside the ComfyUI output folder.' };
    return fs.existsSync(full) ? { ok: true, path: full } : { ok: false, error: 'Output file not found: ' + filename };
  }));

  // Lightbox: Download copies the file into Downloads/Mission Control/Saved, Show file opens Explorer on it.
  // Only files inside the app's own media folders (or ones the owner picked) are accepted. Earlier Fireplace
  // videos stay readable from their old folders.
  const downloadsRoot = path.join(os.homedir(), 'Downloads', require('./app-folder.cjs').APP_FOLDER);
  const mediaRoots = [comfyOut, path.join(P.COMFY_ROOT, 'input'), path.join(P.MODELS_ROOT, 'Fireplace Videos'), downloadsRoot].map((r) => path.resolve(r));
  const resolveRef = (ref) => {
    const s = String(ref || '');
    let full = '';
    if (/^https?:/i.test(s)) {
      try {
        const u = new URL(s);
        const saved = /^\/output-([0-9a-f]{20}\.[a-z0-9]+)$/i.exec(u.pathname);
        if (saved) { const hit = require('./output-index.cjs').buildOutputIndex(P.COMFY_ROOT).get(saved[1].toLowerCase()); return hit ? hit.file : null; }
        const fn = u.searchParams.get('filename') || ''; const sub = u.searchParams.get('subfolder') || ''; const type = u.searchParams.get('type') || 'output';
        full = path.resolve(path.join(P.COMFY_ROOT, type === 'input' ? 'input' : 'output', sub, path.basename(fn)));
      } catch { return null; }
    } else if (/^file:/i.test(s)) {
      try { full = path.resolve(decodeURIComponent(new URL(s).pathname).replace(/^\/([A-Za-z]:)/, '$1')); } catch { return null; }
    } else full = path.resolve(s);
    if (!picked.has(full) && !mediaRoots.some((r) => full === r || full.startsWith(r + path.sep))) return null;
    return fs.existsSync(full) ? full : null;
  };
  ipcMain.handle('cc:media:save', gate((ref) => {
    const f = resolveRef(ref);
    if (!f) return { ok: false, error: 'That file is not in a LimeSauce or ComfyUI output folder.' };
    const dir = path.join(downloadsRoot, 'Saved');
    if (path.resolve(path.dirname(f)) === path.resolve(dir)) return { ok: true, path: f, already: true };
    fs.mkdirSync(dir, { recursive: true });
    const ext = path.extname(f), base = path.basename(f, ext);
    let dest = path.join(dir, base + ext);
    for (let i = 2; fs.existsSync(dest); i++) dest = path.join(dir, `${base} (${i})${ext}`);
    fs.copyFileSync(f, dest);
    return { ok: true, path: dest };
  }));
  ipcMain.handle('cc:media:showFile', gate((ref) => {
    const f = resolveRef(ref);
    if (!f) return { ok: false, error: 'File not found in the LimeSauce or ComfyUI folders.' };
    (shell || require('electron').shell).showItemInFolder(f);
    return { ok: true, path: f };
  }));
  // Send to: the disk path behind a result link, under the same folder rule as Download and Show file.
  ipcMain.handle('cc:media:path', gate((ref) => {
    const f = resolveRef(ref);
    return f ? { ok: true, path: f } : { ok: false, error: 'That file is not on this PC any more.' };
  }));

  // Tune a video with plain English: the local 27B maps the request to small, deterministic ffmpeg
  // adjustments and writes a NEW file; the original is never modified.
  const tune = createVideoTune({
    ffmpeg: path.join(ffDir, 'ffmpeg.exe'), ffprobe: path.join(ffDir, 'ffprobe.exe'),
    chat: require('./yt-pack.cjs').createLocalLlm({ serverJson, timeoutMs: 240000 }),
    onStep: (s) => emit('cc:video:tune:progress', s),
  });
  ipcMain.handle('cc:video:tune', gate(async (o) => tune.tune(String((o && o.file) || ''), String((o && o.text) || ''), { out: o && o.out ? String(o.out) : null, edits: o && Array.isArray(o.edits) ? o.edits : null })));
  // Live draft frame while a tune setting changes: one frame through the same chain as the final file.
  ipcMain.handle('cc:video:tuneDraft', gate(async (o) => ({ ...(await tune.draftFrame(String((o && o.file) || ''), (o && o.edits) || [], { at: o && o.at != null ? Number(o.at) : null, height: o && o.height ? Number(o.height) : 360 })), seq: o && o.seq != null ? o.seq : null })));
  return { resolveRef };
}

module.exports = { registerMediaIpc };
