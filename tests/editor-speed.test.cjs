'use strict';
// Leftovers (b): speed changes (0.25x to 4x, pitch-kept audio via atempo) and markers in the Editor's one
// render path (editor-graph.cjs), and no .part file left by a killed export. Real ffmpeg renders.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const G = require('../editor-graph.cjs');
const P = require('../paths.cjs');
const FFDIR = path.join(P.HERMES_TOOLS, 'ffmpeg-9.0.1-win32-x64', 'bin');
const FF = path.join(FFDIR, 'ffmpeg.exe'), FP = path.join(FFDIR, 'ffprobe.exe');
const HAVE_FF = fs.existsSync(FF);

test('speed: items are retimed in timeline length, captions and the graph (setpts + atempo)', () => {
  const it = G.cleanItem({ track: 'v1', source: 'A', start: 1, inSec: 2, outSec: 6, speed: 2 }, 0);
  assert.equal(it.speed, 2);
  assert.equal(G.itemEnd(it), 3);
  assert.equal(G.cleanItem({ track: 'v1', source: 'A', inSec: 0, outSec: 1, speed: 9 }, 0).speed, 4);
  assert.equal(G.cleanItem({ track: 'v1', source: 'A', inSec: 0, outSec: 1, speed: 0.01 }, 0).speed, 0.25);
  assert.equal('speed' in G.cleanItem({ track: 'v1', source: 'A', inSec: 0, outSec: 1 }, 0), false, 'normal speed adds nothing to the saved shape');
  assert.deepEqual(G.atempoChain(0.25), ['atempo=0.5', 'atempo=0.5']);
  assert.deepEqual(G.atempoChain(4), ['atempo=2', 'atempo=2']);
  assert.deepEqual(G.atempoChain(1.5), ['atempo=1.5']);
  assert.deepEqual(G.atempoChain(1), []);
  const p = G.migrate({ width: 640, height: 360, fps: 30, items: [{ id: 'a', track: 'v1', source: 'A', start: 0, inSec: 4, outSec: 8, speed: 2 }] });
  const r = G.buildRender(p, { mode: 'export', start: 0.5, seconds: 1, output: 'o.mp4' });
  assert.deepEqual(r.inputs[0], { source: 'A', path: 'A', ss: 5, t: 2, item: 'a', speed: 2 }, 'window 0.5..1.5 s at 2x reads source 5..7');
  const fc = r.args[r.args.indexOf('-filter_complex') + 1];
  assert.match(fc, /setpts=\(PTS-STARTPTS\)\/2\+0\.5\/TB/);
  assert.match(fc, /atempo=2/);
  const w = G.captionWords(p, { A: [{ w: 'hi', s: 5, e: 6 }] });
  assert.deepEqual(w, [{ w: 'hi', s: 0.5, e: 1 }]);
  assert.deepEqual(G.cleanMarkers([{ t: 3, name: 'B' }, { t: 1.23456, name: 'A\nx' }]).map((m) => [m.t, m.name]), [[1.235, 'A x'], [3, 'B']]);
});

function synth(dir) {
  const f = path.join(dir, 'tone.mp4');
  const r = spawnSync(FF, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=30:duration=4', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=4', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-shortest', f], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return f;
}
/** Dominant frequency of a file's sound from zero crossings of 1 s in the middle (mono 48 kHz). */
function pitch(file, at) {
  const r = spawnSync(FF, ['-v', 'error', '-ss', String(at), '-t', '1', '-i', file, '-vn', '-ac', '1', '-ar', '48000', '-f', 's16le', '-'], { maxBuffer: 1 << 26 });
  const b = r.stdout; let z = 0, prev = 0;
  for (let i = 0; i + 1 < b.length; i += 2) { const v = b.readInt16LE(i); if (prev < 0 && v >= 0) z++; prev = v; }
  return z / ((b.length / 2) / 48000);
}
const dur = (f) => Number(spawnSync(FP, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f], { encoding: 'utf8' }).stdout.trim());

for (const sp of [0.5, 2, 4]) {
  test(`speed ${sp}x renders through the one graph: length ${4 / sp} s, the 440 Hz tone keeps its pitch`, { skip: !HAVE_FF, timeout: 120000 }, () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ed-speed-'));
    const src = synth(dir);
    const p = G.migrate({ width: 320, height: 240, fps: 30, items: [{ id: 'a', track: 'v1', source: src, start: 0, inSec: 0, outSec: 4, speed: sp, srcDur: 4 }] });
    const out = path.join(dir, 'out.mp4');
    const r = G.buildRender(p, { mode: 'export', output: out });
    const run = spawnSync(FF, r.args, { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr.slice(-800));
    assert.ok(Math.abs(dur(out) - 4 / sp) < 0.12, `duration ${dur(out)} for ${4 / sp}`);
    const hz = pitch(out, Math.max(0, 4 / sp / 2 - 0.5));
    assert.ok(Math.abs(hz - 440) < 12, `pitch ${hz.toFixed(1)} Hz (atempo keeps 440 Hz; plain resampling would give ${440 * sp})`);
    fs.rmSync(dir, { recursive: true, force: true });
  });
}

test('a killed export leaves no .part file: start-up sweep removes stale ones and keeps one still being written', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ed-part-'));
  const exportRoot = path.join(dataDir, 'exports'); fs.mkdirSync(exportRoot, { recursive: true });
  const stale = path.join(exportRoot, 'Edit 9x16-1080 20261025-101010.part.mp4');
  const live = path.join(exportRoot, 'Other 9x16-1080 20261025-101500.part.mp4');
  const done = path.join(exportRoot, 'Done 9x16-1080 20261025-090000.mp4');
  for (const f of [stale, live, done]) fs.writeFileSync(f, 'x');
  const old = (Date.now() - 10 * 60000) / 1000; fs.utimesSync(stale, old, old); fs.utimesSync(done, old, old);
  const prev = path.join(dataDir, 'cache', 'editor-previews'); fs.mkdirSync(prev, { recursive: true });
  const prevPart = path.join(prev, 'abc.part.mp4'); fs.writeFileSync(prevPart, 'x'); fs.utimesSync(prevPart, old, old);
  const api = require('../editor-ipc.cjs').registerEditorIpc({
    ipcMain: { handle: () => {} }, dialog: {}, shell: {}, getWin: () => null, isLocked: () => false, lockedReply: () => ({}), P, dataDir, exportRoot,
  });
  assert.equal(fs.existsSync(stale), false, 'the export killed with Mission Control is gone');
  assert.equal(fs.existsSync(prevPart), false);
  assert.equal(fs.existsSync(live), true, 'a .part another instance is writing right now is left alone');
  assert.equal(fs.existsSync(done), true, 'finished exports are never touched');
  const again = api.sweepParts({ tries: 1, staleMs: 0 });
  assert.deepEqual(again.removed, [live]);
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('markers and speed survive the project store (sanitize keeps them)', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ed-mk-'));
  const handlers = {};
  require('../editor-ipc.cjs').registerEditorIpc({ ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, dialog: {}, shell: {}, getWin: () => null, isLocked: () => false, lockedReply: () => ({}), P, dataDir, exportRoot: path.join(dataDir, 'x') });
  const r = await handlers['cc:editor:save'](null, { id: 'p1', name: 'M', width: 1080, height: 1920, fps: 30, items: [{ id: 'a', track: 'v1', source: 'C:/a.mp4', start: 0, inSec: 0, outSec: 4, speed: 0.25 }], markers: [{ id: 'm2', t: 9, name: 'Drop' }, { id: 'm1', t: 2, name: 'Hook' }] });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.project.markers.map((m) => m.name), ['Hook', 'Drop']);
  assert.equal(r.project.items[0].speed, 0.25);
  assert.equal(G.videoTotal(r.project), 16);
  fs.rmSync(dataDir, { recursive: true, force: true });
});
