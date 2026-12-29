'use strict';
//
// loop-ipc.cjs — shared Electron IPC surface for the Perfect Loop facade (redesign slice 11).
//
// The facade (loop-facade.cjs) is ONE entry point for every Perfect Loop operation, video and
// music, returning a single normalized report:
//   { ok, kind, status, label, file, changed, verification, note, plan, proof, reports, error? }
//
// This module registers the `cc:loop:*` channels the new Video / Music toggles call, streams
// `onStep` progress to the current window, and mirrors media-ipc.cjs's per-call engine
// construction (a fresh workDir per job) so concurrent loops never share scratch.
// The facade wraps createPerfectLoop, the same video pipeline every loop uses.
//
// The pure helpers (buildLoopArgs, fileError) and the facade construction (via an injectable
// `facadeFactory`) are exercised by tests without Electron, ffmpeg, or a GPU.

const path = require('node:path');
const { createLoopFacade, classify, STATUS, LABELS } = require('./loop-facade.cjs');

const PROGRESS_CHANNEL = 'cc:loop:progress';

// Normalize a renderer payload into the facade's perfectLoop/measure options. Pure + tested.
function buildLoopArgs(raw = {}) {
  const file = raw && raw.file != null ? String(raw.file) : '';
  const out = raw && raw.out != null && raw.out !== '' ? String(raw.out) : null;
  const kind = raw && raw.kind ? String(raw.kind) : null;
  const useGpu = raw ? !(raw.noGpu) : true;
  // null = not given. A bad number stays bad (NaN, 0, -5) so the music core can say so instead of guessing.
  const num = (v) => (v == null || String(v).trim() === '' ? null : Number(String(v).trim().replace(',', '.')));
  const bpm = num(raw && raw.bpm);
  const barPreference = num(raw && raw.barPreference) || null; // 0 = auto
  const beatsPerBar = num(raw && raw.beatsPerBar);
  return { file, out, kind, useGpu, bpm, barPreference, beatsPerBar };
}

// A failed report shaped like a real facade report, for a missing/absent input file, so the
// renderer renders it through the same code path as a genuine failure (no ok:true "pass" badge).
function fileError(file, note) {
  return {
    ok: false,
    kind: 'unknown',
    status: STATUS.failed,
    label: LABELS.failed,
    file: file || null,
    changed: false,
    verification: { pass: false, reasons: [note] },
    note,
    error: note,
    reports: [],
  };
}

// Register cc:loop:* channels over the shared facade.
// `facadeFactory` is injectable for tests (return a fake facade); by default it builds a real one
// per call with a fresh workDir, like media-ipc.cjs. `gate` (default identity) is the lock
// wrapper main.js supplies so the channels honor the vault lock.
// The gate wraps each handler so the IpcMain `event` arg is dropped and only the invoke payload
// reaches the handler (mirrors media-ipc.cjs). The default is a no-lock event-stripper; main.js
// supplies a lock-checking gate. Either way `handler(event, payload)` ends up as `fn(payload)`.
function registerLoopIpc({ ipcMain, getWin, dataDir, ffDir, loopPython, comfy, fs = require('node:fs'), gate = (f) => (e, ...a) => f(...a), facadeFactory } = {}) {
  const exists = (p) => { try { return fs.existsSync(p); } catch { return false; } };
  const sendProgress = (s) => {
    try { const w = getWin && getWin(); if (w && !w.isDestroyed()) require('./event-stream.cjs').emit(PROGRESS_CHANNEL, s); } catch { /* window gone mid-step */ }
  };
  const freshWorkDir = () => path.join(dataDir || 'data', 'loop', Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7));
  const tool = (name) => path.join(ffDir, name + '.exe');
  const makeFacade = (useGpu) => {
    if (facadeFactory) return facadeFactory();
    return createLoopFacade({
      ffmpeg: tool('ffmpeg'),
      ffprobe: tool('ffprobe'),
      python: loopPython,
      comfy: comfy || null,
      workDir: freshWorkDir(),
      allowGpu: useGpu !== false,
      onStep: sendProgress,
    });
  };

  ipcMain.handle('cc:loop:perfect', gate(async (o) => {
    const a = buildLoopArgs(o);
    if (!a.file || !exists(a.file)) return fileError(a.file, 'Loop file not found.');
    const facade = makeFacade(a.useGpu);
    return await facade.perfectLoop(a.file, { kind: a.kind, out: a.out, useGpu: a.useGpu, bpm: a.bpm, barPreference: a.barPreference, beatsPerBar: a.beatsPerBar });
  }));

  ipcMain.handle('cc:loop:measure', gate(async (o) => {
    const a = buildLoopArgs(o);
    if (!a.file || !exists(a.file)) return fileError(a.file, 'Loop file not found.');
    const facade = makeFacade(a.useGpu);
    return await facade.measure(a.file, { kind: a.kind, bpm: a.bpm });
  }));

  ipcMain.handle('cc:loop:classify', gate(async (o) => {
    const file = o && o.file != null ? String(o.file) : '';
    if (!file || !exists(file)) return { ok: false, error: 'File not found.' };
    return { ok: true, kind: await classify(file, { ffmpeg: tool('ffmpeg'), ffprobe: tool('ffprobe') }) };
  }));

  return { progressChannel: PROGRESS_CHANNEL };
}

module.exports = { registerLoopIpc, buildLoopArgs, fileError, PROGRESS_CHANNEL };
