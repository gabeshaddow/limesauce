'use strict';
// Sound design: a local SFX library (sounds generated here with ffmpeg = no third-party rights, plus
// Kenney CC0 packs), each file's licence recorded in manifest.json; placement on cuts, zooms and
// emphasis at the preset's rate; music bed with ducking under speech; two-pass loudness to -14 LUFS
// with true peak under -1 dBTP.
const fs = require('node:fs');
const path = require('node:path');

const KENNEY = path.join(require('node:os').homedir(), '.agents', 'skills', 'brag', 'assets', 'sfx');
const GENERATED = {
  whoosh: "anoisesrc=d=0.5:color=pink:amplitude=0.7:seed=7,highpass=f=350,lowpass=f=5000,afade=t=in:d=0.28:curve=exp,afade=t=out:st=0.28:d=0.22",
  riser: "aevalsrc='0.35*sin(2*PI*(220*t+500*t*t))+0.15*(random(0)-0.5)':d=1.2:s=48000,highpass=f=150,afade=t=in:d=1.1:curve=exp,afade=t=out:st=1.12:d=0.08",
  bassdrop: "aevalsrc='0.95*sin(2*PI*(95*t-28*t*t))*exp(-2.2*t)':d=1.3:s=48000,afade=t=out:st=1.1:d=0.2",
  pop: "aevalsrc='0.8*sin(2*PI*(1100*t-1800*t*t))*exp(-38*t)':d=0.16:s=48000",
  tick: "aevalsrc='0.6*sin(2*PI*2400*t)*exp(-90*t)':d=0.08:s=48000",
};
const KENNEY_PICKS = { hit: 'impact/impactPunch_heavy_000.ogg', thud: 'impact/impactSoft_heavy_000.ogg', click: 'interface/click_002.ogg', glitch: 'interface/glitch_002.ogg' };
const DB = (db) => Math.pow(10, db / 20).toFixed(4);

/** Build (once) the SFX library in dir; returns the manifest { name: { file, licence, source } }. */
async function ensureLibrary(dir, { ffmpeg, run }) {
  fs.mkdirSync(dir, { recursive: true });
  const mf = path.join(dir, 'manifest.json');
  let man = {};
  try { man = JSON.parse(fs.readFileSync(mf, 'utf8')); } catch { /* new */ }
  for (const [name, src] of Object.entries(GENERATED)) {
    const file = path.join(dir, name + '.wav');
    if (!fs.existsSync(file)) {
      const r = await run(ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', src, '-ac', '2', '-ar', '48000', file], { timeoutMs: 60000 });
      if (r.code !== 0) throw new Error('Could not make the ' + name + ' sound: ' + r.err.slice(-200));
    }
    man[name] = { file: file.replace(/\\/g, '/'), licence: 'Generated locally with ffmpeg (synthesis, no third-party material)', source: 'viral-sfx.cjs GENERATED.' + name };
  }
  for (const [name, rel] of Object.entries(KENNEY_PICKS)) {
    const src = path.join(KENNEY, rel);
    const file = path.join(dir, name + '.ogg');
    if (!fs.existsSync(file) && fs.existsSync(src)) fs.copyFileSync(src, file);
    if (fs.existsSync(file)) man[name] = { file: file.replace(/\\/g, '/'), licence: 'CC0 1.0 (Kenney, kenney.nl)', source: 'Kenney ' + rel };
  }
  fs.writeFileSync(mf, JSON.stringify(man, null, 1));
  return man;
}

/**
 * Place SFX: candidates are cuts (onCuts sound), zoom starts (onZoom) and emphasis marks (onEmphasis),
 * in that priority, at most per10s, at least minGap apart, none in the first 0.15 s.
 */
function placeSfx({ cuts = [], zooms = [], marks = [], duration = 0, beats = null }, { onCuts = 'whoosh', onZoom = 'pop', onEmphasis = 'hit', onBeat = null, per10s = 1.5, minGap = 0.9, gainDb = -10 } = {}) {
  const cap = Math.max(0, Math.round(duration / 10 * per10s));
  const cand = [];
  if (onEmphasis) for (const m of marks) cand.push({ t: m.t, sound: onEmphasis, why: 'emphasis', pri: 0 });
  if (onZoom) for (const z of zooms) cand.push({ t: z.t0, sound: onZoom, why: 'zoom', pri: 1 });
  if (onCuts) for (const c of cuts) cand.push({ t: Math.max(0, c - 0.18), sound: onCuts, why: 'cut', pri: 2 });
  if (onBeat && beats) beats.filter((_, i) => i % 8 === 0).forEach(b => cand.push({ t: b, sound: onBeat, why: 'beat', pri: 3 }));
  const out = [];
  for (const c of cand.sort((a, b) => a.pri - b.pri || a.t - b.t)) {
    if (out.length >= cap) break;
    if (c.t < 0.15 || (duration && c.t > duration - 0.2)) continue;
    if (out.every(o => Math.abs(o.t - c.t) >= minGap)) out.push({ ...c, t: Math.round(c.t * 1000) / 1000, gainDb });
  }
  return out.sort((a, b) => a.t - b.t);
}

/**
 * Audio filter-graph lines. base: label of the speech audio ([a0]); sfx: placed events with .input
 * (ffmpeg input index); music: { input, volume, duck }. Returns { lines, out }.
 */
function audioGraph(base, sfx = [], music = null) {
  const lines = []; let a = base;
  if (sfx.length) {
    const labels = [];
    sfx.forEach((s, i) => {
      const ms = Math.round(s.t * 1000);
      lines.push(`[${s.input}:a]aresample=48000,aformat=channel_layouts=stereo,volume=${DB(s.gainDb)},adelay=${ms}|${ms}[sx${i}]`);
      labels.push(`[sx${i}]`);
    });
    lines.push(`${a}${labels.join('')}amix=inputs=${labels.length + 1}:duration=first:normalize=0[asfx]`); a = '[asfx]';
  }
  if (music) {
    lines.push(`${a}asplit=2[sp][sc]`);
    lines.push(`[${music.input}:a]aresample=48000,aformat=channel_layouts=stereo,volume=${music.volume || 0.12}[mu]`);
    if (music.duck !== false) { lines.push('[mu][sc]sidechaincompress=threshold=0.03:ratio=10:attack=15:release=400[duck]'); lines.push('[sp][duck]amix=inputs=2:duration=first:normalize=0[amu]'); }
    else lines.push('[sp][mu]amix=inputs=2:duration=first:normalize=0[amu]');
    a = '[amu]';
  }
  return { lines, out: a };
}

/** Parse the loudnorm JSON block printed by a measuring pass. */
function parseLoudnorm(stderr) {
  const m = String(stderr).match(/\{[^{}]*"input_i"[^{}]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch { return null; }
}
/** Second-pass loudnorm filter from measured values (linear mode keeps dynamics). */
function loudnormFilter(meas, { I = -14, TP = -1.5, LRA = 11 } = {}) {
  if (!meas) return `loudnorm=I=${I}:TP=${TP}:LRA=${LRA}`;
  return `loudnorm=I=${I}:TP=${TP}:LRA=${LRA}:measured_I=${meas.input_i}:measured_TP=${meas.input_tp}:measured_LRA=${meas.input_lra}:measured_thresh=${meas.input_thresh}:offset=${meas.target_offset}:linear=true`;
}

/** Two-pass loudness on a finished file (video copied). */
async function normalizeLoudness(input, output, { ffmpeg, run, I = -14, TP = -1.5 }) {
  const m = await run(ffmpeg, ['-hide_banner', '-nostats', '-i', input, '-vn', '-af', `loudnorm=I=${I}:TP=${TP}:LRA=11:print_format=json`, '-f', 'null', '-'], { timeoutMs: 300000 });
  const meas = parseLoudnorm(m.err);
  const r = await run(ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-i', input, '-c:v', 'copy', '-af', loudnormFilter(meas, { I, TP }) + ',aresample=48000', '-c:a', 'aac', '-b:a', '256k', '-movflags', '+faststart', output], { timeoutMs: 600000 });
  if (r.code !== 0) throw new Error('Loudness pass failed: ' + r.err.slice(-300));
  return meas;
}

module.exports = { ensureLibrary, placeSfx, audioGraph, parseLoudnorm, loudnormFilter, normalizeLoudness, GENERATED, KENNEY_PICKS };
