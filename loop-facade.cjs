// loop-facade.cjs — shared loop facade (redesign slice 10).
//
// ONE entry point for making a loop file loop seamlessly, whether it is VIDEO (SSIM +
// optical-flow seam via the existing perfect-loop pipeline in loop-perfect.cjs / loop-seal.cjs)
// or MUSIC (bar-aligned zero-crossing cut via the separate core in music-barloop.cjs).
//
// This module does NOT rewrite the video pipeline: it delegates to createPerfectLoop() and to
// createMusicBarLoop(), then normalizes whichever result it gets into a single shape so the
// UI toggles (slice 11) can consume one interface:
//
//   { ok, kind, status, label, file, changed, verification, note, plan, proof, reports, error? }
//
// Backends are injectable (video / music) for tests and for swapping implementations; by
// default it builds the real ones. classify() sniffs the kind from the file (video stream =
// video, audio-only = music) but the caller may force it.

'use strict';
const path = require('node:path');

const STATUS = { verified: 'verified', repaired: 'repaired', crossfaded: 'crossfaded', barLooped: 'barLooped', failed: 'failed' };
const LABELS = {
  verified: 'loop: verified',
  repaired: 'loop: repaired',
  crossfaded: 'loop: crossfaded',
  barLooped: 'loop: bar-looped',
  failed: 'loop: failed',
};

/** Map a backend-specific status string onto the shared vocabulary. */
function normalizeStatus(status) {
  const s = String(status || '').toLowerCase();
  const map = { verified: 'verified', repaired: 'repaired', crossfaded: 'crossfaded', barlooped: 'barLooped' };
  return map[s] || STATUS.failed;
}

/**
 * Build the shared loop facade. `video` / `music` may be injected for tests; by default the
 * real createPerfectLoop / createMusicBarLoop are constructed from the given tool paths.
 */
function createLoopFacade({ ffmpeg, ffprobe, python, flowScript, workDir, comfy = null, allowGpu = true, onStep = () => {}, video = null, music = null } = {}) {
  const v = video || require('./loop-perfect.cjs').createPerfectLoop({ ffmpeg, ffprobe, python, workDir, comfy, allowGpu, onStep });
  const m = music || require('./music-barloop.cjs').createMusicBarLoop({ ffmpeg, ffprobe, python, workDir, onStep });

  function normalize(kind, r) {
    if (!r || r.ok === false) {
      return { ok: false, kind, status: STATUS.failed, label: LABELS.failed, file: r && r.file, changed: false, verification: { pass: false, reasons: [(r && r.error) || 'failed'] }, note: (r && r.error) || 'loop failed', error: (r && r.error) || 'loop failed', ...(r && r.needsBpm ? { needsBpm: true } : {}), reports: [] };
    }
    const status = normalizeStatus(r.status);
    return {
      ok: true,
      kind,
      status,
      label: r.label || LABELS[status] || LABELS.failed,
      file: r.file,
      changed: !!r.changed,
      ...(r.sound ? { sound: r.sound } : {}), // a video: same, kept, none or lost
      verification: r.verification || { pass: true },
      note: r.note || '',
      plan: r.plan || null,
      proof: r.proof || null,
      reports: r.reports || [],
    };
  }

  /**
   * Make `file` loop seamlessly. `kind` may be 'video' | 'music' (default: auto-classify).
   * Video runs the existing perfect-loop pipeline (GPU-gated when allowGpu); music runs the
   * bar-loop core (pure CPU). Returns the normalized report.
   */
  async function perfectLoop(file, { kind, out, useGpu = allowGpu, bpm, beatsPerBar, barPreference, onStep: s2 = null } = {}) {
    const s = s2 || onStep;
    const k = kind || (await classify(file, { ffmpeg, ffprobe }));
    if (k === 'music') {
      // beatsPerBar + barPreference are forwarded to the music core, which already honors
      // them (planBarLoop defaults to 4, max 16). The facade previously dropped them, so the
      // 4/8/16-bar control the music toggle exposes never reached the backend.
      let r;
      try { r = await m.perfectLoop(file, { out, bpm, beatsPerBar, barPreference, onStep: s }); }
      catch (e) { r = { ok: false, file, error: 'This song could not be looped: ' + String((e && e.message) || e).slice(0, 300) }; }
      return normalize('music', r);
    }
    const r = await v.perfectLoop(file, { out, onStep: s, useGpu });
    return normalize('video', r);
  }

  /** Non-mutating measurement: video uses the perfect-loop probe/measure; music returns the bar plan + join check. */
  async function measure(file, { kind, bpm } = {}) {
    const k = kind || (await classify(file, { ffmpeg, ffprobe }));
    if (k === 'music') {
      const p = await m.probe(file);
      const t = await m.findTempo(p, bpm);
      if (!t.bpm) return { kind: k, file, duration: p.duration, bpm: 0, plan: null, note: t.error };
      const bpmFinal = t.bpm;
      const { zeroCrossings } = await m.readZeroCrossings(file);
      try { return { kind: k, file, duration: p.duration, bpm: bpmFinal, plan: m.planBarLoop({ duration: p.duration, bpm: bpmFinal, zeroCrossings }) }; }
      catch { return { kind: k, file, duration: p.duration, bpm: bpmFinal, plan: null, note: `This song is shorter than one bar at ${bpmFinal} BPM.` }; }
    }
    const info = await v.probe(file);
    const meas = v.measureLoop ? await v.measureLoop(file) : null;
    return { kind: k, file, probe: info, measure: meas };
  }

  return { perfectLoop, measure, classify, STATUS, LABELS };
}

/**
 * Sniff the media kind: a file with a video stream is 'video', an audio-only file is 'music'.
 * Requires ffprobe; if the probe fails, default to 'video' (the historical case) and let the
 * caller override via kind.
 */
async function classify(file, { ffmpeg, ffprobe } = {}) {
  if (!ffprobe) return 'video';
  try {
    const { spawn } = require('node:child_process');
    const r = await new Promise((resolve, reject) => {
      const p = spawn(ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_type', '-of', 'json', file], { windowsHide: true });
      const out = []; let err = '';
      p.stdout.on('data', (d) => out.push(d));
      p.stderr.on('data', (d) => { err += d; });
      p.on('error', reject);
      p.on('close', (code) => resolve({ code, out: Buffer.concat(out), err }));
    });
    const j = JSON.parse(r.out.toString() || '{}');
    const streams = j.streams || [];
    return streams.length ? 'video' : 'music';
  } catch {
    return 'video';
  }
}

module.exports = { createLoopFacade, classify, normalizeStatus, STATUS, LABELS };
