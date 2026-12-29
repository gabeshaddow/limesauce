'use strict';
// IPC for the shared Hyperframes renderer (hyperframes-render.cjs). One register call in main.js, BEFORE the
// Faceless / Fireplace / Clips registrations so they all share one render queue. Every handler is gated.
//   cc:hf:jobs            -> { ok, jobs }
//   cc:hf:cancel (id)     -> stops that render only (never touches ComfyUI)
//   cc:hf:resume (id)     -> renders a stopped job again from its saved scenes
//   cc:hf:remove (id)
//   push cc:hf:changed    -> jobs list after every change
const path = require('node:path');
const { execFile } = require('node:child_process');
const { sharedRenderer } = require('./hyperframes-render.cjs');

function makeProbe(ffprobe) {
  return (file) => new Promise((resolve, reject) => {
    execFile(ffprobe, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file], { windowsHide: true, maxBuffer: 1 << 22 }, (err, out) => {
      if (err) return reject(err);
      try {
        const j = JSON.parse(out); const v = (j.streams || []).find((s) => s.codec_type === 'video');
        const [n, d] = String(v && v.r_frame_rate || '0/1').split('/').map(Number);
        resolve({ duration: Number(j.format && j.format.duration) || 0, width: v ? v.width : 0, height: v ? v.height : 0, fps: d ? n / d : 0, hasAudio: (j.streams || []).some((s) => s.codec_type === 'audio') });
      } catch (e) { reject(e); }
    });
  });
}

function registerHyperframesIpc({ ipcMain, getWin, isLocked, lockedReply, dataDir, ffmpegDir, P }) {
  const ffprobe = path.join(ffmpegDir, 'ffprobe.exe');
  const renderer = sharedRenderer({
    dataDir, probe: makeProbe(ffprobe),
    onChange: (jobs) => { try { const w = getWin(); if (w && !w.isDestroyed()) require('./event-stream.cjs').emit('cc:hf:changed', jobs); } catch {} },
  });
  const gate = (fn) => async (_e, ...a) => {
    if (isLocked()) return lockedReply();
    try { return await fn(...a); } catch (err) { return { ok: false, error: String(err && err.message || err) }; }
  };
  const strip = (r) => { if (r && r.promise) { r.promise.catch(() => {}); const { promise, ...rest } = r; return rest; } return r; };
  ipcMain.handle('cc:hf:jobs', gate(() => ({ ok: true, jobs: renderer.list() })));
  ipcMain.handle('cc:hf:cancel', gate((id) => renderer.cancel(String(id || ''))));
  ipcMain.handle('cc:hf:resume', gate((id) => strip(renderer.resume(String(id || '')))));
  ipcMain.handle('cc:hf:remove', gate((id) => renderer.remove(String(id || ''))));
  return { renderer };
}

module.exports = { registerHyperframesIpc, makeProbe };
