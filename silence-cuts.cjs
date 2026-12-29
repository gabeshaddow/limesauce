'use strict';
// Editor > Cut silences: auto-editor (installed in agent-apps/auto-editor, the owner approved 2026-12-07) reads a
// file's audio and says which parts are quiet. We only read its timeline (--export v1, JSON); it never writes
// or changes the source. The Editor turns the parts to keep into clips (editorTimeline.ts keepOnly).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const childProcess = require('node:child_process');

/** auto-editor's own place, or CC_AUTO_EDITOR. null when it is not installed. */
function autoEditorExe(agentApps, env = process.env) {
  const cands = [env.CC_AUTO_EDITOR, path.join(agentApps || '', 'auto-editor', 'Scripts', 'auto-editor.exe'), path.join(agentApps || '', 'auto-editor', 'bin', 'auto-editor')];
  return cands.find((c) => c && fs.existsSync(c)) || null;
}

/** v1 timeline JSON -> parts to keep, in seconds of the source: [[start, end], ...]. Speed 99999 means cut. */
function keepsFromV1(json) {
  const j = typeof json === 'string' ? JSON.parse(json) : json;
  const m = /^(\d+)(?:\/(\d+))?$/.exec(String(j && j.timebase || ''));
  if (!m || !Array.isArray(j.chunks)) throw new Error('auto-editor did not return a timeline.');
  const fps = Number(m[1]) / Number(m[2] || 1);
  const out = [];
  for (const c of j.chunks) {
    if (!Array.isArray(c) || c.length < 3) continue;
    const [a, b, speed] = c.map(Number);
    if (!(speed > 0 && speed < 99999) || !(b > a)) continue;
    const s = Math.round((a / fps) * 1000) / 1000, e = Math.round((b / fps) * 1000) / 1000;
    const last = out[out.length - 1];
    if (last && Math.abs(last[1] - s) < 0.002) last[1] = e; else out.push([s, e]);
  }
  return out;
}

/** Run auto-editor on one file. margin: seconds kept around speech; threshold: loudness 0..1 (auto-editor's default 0.04). */
function findKeeps(exe, file, { margin = 0.2, threshold = 0.04, timeoutMs = 10 * 60 * 1000, run = childProcess.execFile } = {}) {
  return new Promise((resolve) => {
    if (!exe) return resolve({ ok: false, error: 'auto-editor is not installed on this PC.' });
    if (!file || !fs.existsSync(file)) return resolve({ ok: false, error: 'That file is not on this PC any more.' });
    const out = path.join(os.tmpdir(), `ls-silence-${process.pid}-${Date.now()}.json`);
    const m = Math.max(0, Math.min(2, Number(margin) || 0)), t = Math.max(0.001, Math.min(0.5, Number(threshold) || 0.04));
    const args = [file, '--edit', `audio:threshold=${t}`, '--margin', `${m}s`, '--export', 'v1', '-o', out, '--no-open', '--quiet'];
    run(exe, args, { windowsHide: true, timeout: timeoutMs, maxBuffer: 8 << 20 }, (err, _so, se) => {
      let keeps = null, error = null;
      try { keeps = keepsFromV1(fs.readFileSync(out, 'utf8')); } catch (e) { error = err ? String(se || err.message || err).trim().split(/\r?\n/).pop().slice(0, 300) : String(e.message || e); }
      try { fs.unlinkSync(out); } catch { /* nothing written */ }
      resolve(keeps ? { ok: true, keeps } : { ok: false, error: error || 'auto-editor failed.' });
    });
  });
}

module.exports = { autoEditorExe, keepsFromV1, findKeeps };
