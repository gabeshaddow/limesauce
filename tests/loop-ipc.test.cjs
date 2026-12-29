'use strict';
//
// Tests for loop-ipc.cjs (redesign slice 11) — the shared Electron IPC surface over the loop
// facade, and the facade's music bar-preference forwarding.
//
// All of these run with NO Electron, NO ffmpeg, and NO GPU:
//   * buildLoopArgs / fileError are pure and tested directly.
//   * registerLoopIpc is tested with a mock ipcMain and an injected fake facade (facadeFactory),
//     proving the channels are registered, that a missing file short-circuits to a failed report
//     WITHOUT touching the backend, and that a valid file forwards the exact normalized args
//     (including barPreference) to the facade and returns its report verbatim.
//   * The facade's own bar-preference forwarding is tested with injected fake video/music
//     backends (createLoopFacade accepts `video` / `music`), proving the slice-11 facade patch
//     reaches the music core.

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');

const { registerLoopIpc, buildLoopArgs, fileError, PROGRESS_CHANNEL } = require('../loop-ipc.cjs');
const { createLoopFacade } = require('../loop-facade.cjs');

// ---- buildLoopArgs ---------------------------------------------------------

test('buildLoopArgs: defaults (no kind, GPU on, no out/bpm/bar)', () => {
  const a = buildLoopArgs({ file: 'x.mp4' });
  assert.equal(a.file, 'x.mp4');
  assert.equal(a.kind, null);
  assert.equal(a.useGpu, true);
  assert.equal(a.out, null);
  assert.equal(a.bpm, null);
  assert.equal(a.barPreference, null);
  assert.equal(a.beatsPerBar, null);
});

test('buildLoopArgs: noGpu flips useGpu off; out/bpm/barPreference/beatsPerBar parsed to numbers', () => {
  const a = buildLoopArgs({ file: 'song.wav', kind: 'music', noGpu: true, out: '/tmp/out.wav', bpm: '120', barPreference: 8, beatsPerBar: 4 });
  assert.equal(a.kind, 'music');
  assert.equal(a.useGpu, false);
  assert.equal(a.out, '/tmp/out.wav');
  assert.equal(a.bpm, 120);
  assert.equal(a.barPreference, 8);
  assert.equal(a.beatsPerBar, 4);
});

test('buildLoopArgs: empty / null input is safe', () => {
  const a = buildLoopArgs();
  assert.equal(a.file, '');
  assert.equal(a.useGpu, true);
  assert.equal(a.kind, null);
});

// ---- fileError -------------------------------------------------------------

test('fileError: failed report matches the facade failure shape', () => {
  const e = fileError('/nope/clip.mp4', 'Loop file not found.');
  assert.equal(e.ok, false);
  assert.equal(e.status, 'failed');
  assert.equal(e.kind, 'unknown');
  assert.equal(e.changed, false);
  assert.ok(e.label && /failed/i.test(e.label));
  assert.deepEqual(e.verification, { pass: false, reasons: ['Loop file not found.'] });
  assert.equal(e.file, '/nope/clip.mp4');
  assert.deepEqual(e.reports, []);
});

// ---- registerLoopIpc -------------------------------------------------------

function mockIpcMain() {
  const handlers = {};
  return { handlers, handle: (ch, fn) => { handlers[ch] = fn; } };
}

// A stand-in for the IpcMainInvokeEvent, passed as the FIRST arg exactly as real Electron does.
// Real Electron calls ipcMain.handle handlers as (event, payload); invoking with this two-arg
// convention is what proves the gate strips the event (a single-arg mock would mask that bug).
const FAKE_EVENT = { sender: { send: () => {} }, reply: () => {} };

// A real temp file so the existsSync guard passes; cleaned up after.
function tempMediaFile(ext = '.mp4') {
  const f = path.join(os.tmpdir(), 'loop-ipc-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7) + ext);
  fs.writeFileSync(f, 'x');
  return f;
}

test('registerLoopIpc: registers perfect/measure/classify channels and exposes the progress channel', () => {
  const ipcMain = mockIpcMain();
  const { progressChannel } = registerLoopIpc({ ipcMain, dataDir: os.tmpdir() });
  assert.equal(progressChannel, PROGRESS_CHANNEL);
  assert.equal(typeof ipcMain.handlers['cc:loop:perfect'], 'function');
  assert.equal(typeof ipcMain.handlers['cc:loop:measure'], 'function');
  assert.equal(typeof ipcMain.handlers['cc:loop:classify'], 'function');
});

test('cc:loop:perfect: a missing file short-circuits to a failed report WITHOUT calling the backend', async () => {
  const ipcMain = mockIpcMain();
  let backendCalled = false;
  registerLoopIpc({
    ipcMain, dataDir: os.tmpdir(),
    facadeFactory: () => ({ perfectLoop: async () => { backendCalled = true; return { ok: true }; }, measure: async () => ({ ok: true }) }),
  });
  const res = await ipcMain.handlers['cc:loop:perfect'](FAKE_EVENT, { file: '/no/clip.mp4', kind: 'video' });
  assert.equal(backendCalled, false, 'backend must not be reached for a missing file');
  assert.equal(res.ok, false);
  assert.equal(res.status, 'failed');
  assert.equal(res.kind, 'unknown');
  assert.equal(res.changed, false);
});

test('cc:loop:perfect: a valid file forwards the exact normalized args (incl. barPreference) and returns the facade report', async () => {
  const ipcMain = mockIpcMain();
  const calls = {};
  const fakeFacade = {
    perfectLoop: async (file, o) => { calls.file = file; calls.args = o; return { ok: true, kind: 'music', status: 'barLooped', label: 'loop: bar-looped', file, changed: true, verification: { pass: true }, plan: null, proof: null, reports: [] }; },
    measure: async () => ({ ok: true }),
  };
  const f = tempMediaFile('.wav');
  try {
    registerLoopIpc({ ipcMain, dataDir: os.tmpdir(), facadeFactory: () => fakeFacade });
    const res = await ipcMain.handlers['cc:loop:perfect'](FAKE_EVENT, { file: f, kind: 'music', bpm: '120', barPreference: 16, noGpu: true });
    // The facade report is returned verbatim (not wrapped / not mutated).
    assert.equal(res.status, 'barLooped');
    assert.equal(res.ok, true);
    assert.equal(res.changed, true);
    // The normalized args reach the facade exactly.
    assert.equal(calls.file, f);
    assert.equal(calls.args.kind, 'music');
    assert.equal(calls.args.bpm, 120);
    assert.equal(calls.args.barPreference, 16);
    assert.equal(calls.args.useGpu, false);
    assert.equal(calls.args.out, null);
  } finally {
    try { fs.unlinkSync(f); } catch { /* ignore */ }
  }
});

test('cc:loop:measure: a valid file routes to the facade measure with kind + bpm', async () => {
  const ipcMain = mockIpcMain();
  const calls = {};
  const fakeFacade = {
    perfectLoop: async () => ({ ok: true }),
    measure: async (file, o) => { calls.file = file; calls.args = o; return { ok: true, kind: 'music', file, duration: 8, bpm: 120, plan: { bars: 4 } }; },
  };
  const f = tempMediaFile('.wav');
  try {
    registerLoopIpc({ ipcMain, dataDir: os.tmpdir(), facadeFactory: () => fakeFacade });
    const res = await ipcMain.handlers['cc:loop:measure'](FAKE_EVENT, { file: f, kind: 'music', bpm: '120' });
    assert.equal(res.ok, true);
    assert.equal(res.plan.bars, 4);
    assert.equal(calls.args.kind, 'music');
    assert.equal(calls.args.bpm, 120);
  } finally {
    try { fs.unlinkSync(f); } catch { /* ignore */ }
  }
});

// ---- facade bar-preference forwarding (proves the slice-11 facade patch) ---

test('facade.perfectLoop forwards barPreference + beatsPerBar to the music core', async () => {
  let musicArgs;
  const music = {
    perfectLoop: async (file, o) => { musicArgs = o; return { ok: true, file, status: 'barLooped', changed: true, verification: { pass: true } }; },
    probe: async (file) => ({ ok: true, file }),
  };
  const video = { perfectLoop: async (file, o) => ({ ok: true, file, status: 'verified' }), probe: async () => ({}) };
  const facade = createLoopFacade({
    ffmpeg: 'ffmpeg', ffprobe: 'ffprobe', python: 'python',
    workDir: os.tmpdir(), allowGpu: true, video, music,
  });
  const res = await facade.perfectLoop('song.wav', { kind: 'music', bpm: 120, barPreference: 8, beatsPerBar: 4 });
  assert.equal(res.status, 'barLooped');
  assert.equal(res.label, 'loop: bar-looped');
  // The core must receive the 4/8/16-bar control, not just { out, bpm, onStep }.
  assert.equal(musicArgs.bpm, 120);
  assert.equal(musicArgs.barPreference, 8);
  assert.equal(musicArgs.beatsPerBar, 4);
});

test('facade.perfectLoop still routes video to the video backend (no regression from the music change)', async () => {
  let videoArgs;
  const video = { perfectLoop: async (file, o) => { videoArgs = o; return { ok: true, file, status: 'verified', changed: false, verification: { pass: true } }; }, probe: async () => ({}) };
  const music = { perfectLoop: async () => { throw new Error('music backend should not be called'); } };
  const facade = createLoopFacade({ ffmpeg: 'ffmpeg', ffprobe: 'ffprobe', python: 'python', workDir: os.tmpdir(), allowGpu: true, video, music });
  const res = await facade.perfectLoop('clip.mp4', { kind: 'video', useGpu: true });
  assert.equal(res.status, 'verified');
  assert.equal(videoArgs.useGpu, true);
});
