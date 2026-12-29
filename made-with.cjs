'use strict';
// Library > How it was made (Remix). For one output file, what made it:
// 1. Creative Studio and the Music Generator keep every run in studio-generations.json with the model, prompt,
//    seed and settings, listed by output filename. That record is used as is.
// 2. Otherwise a ComfyUI PNG carries its own graph in a "prompt" text chunk: the positive and negative text,
//    seed, steps, cfg, sampler and checkpoint are read from it (Image-MetaHub's idea, our own small reader).
// Read only. Nothing is guessed: a file with neither says so.
const fs = require('node:fs');
const path = require('node:path');

/** PNG tEXt / iTXt chunks as {keyword: text}. Reads at most the first 8 MB. */
function pngText(file) {
  let buf;
  try { const fd = fs.openSync(file, 'r'); buf = Buffer.alloc(Math.min(fs.fstatSync(fd).size, 8 << 20)); fs.readSync(fd, buf, 0, buf.length, 0); fs.closeSync(fd); } catch { return {}; }
  if (buf.length < 8 || buf.readUInt32BE(0) !== 0x89504e47) return {};
  const out = {};
  let o = 8;
  while (o + 8 <= buf.length) {
    const len = buf.readUInt32BE(o), type = buf.toString('latin1', o + 4, o + 8);
    const s = o + 8, e = s + len;
    if (e > buf.length) break;
    if (type === 'tEXt') { const z = buf.indexOf(0, s); if (z > s && z < e) out[buf.toString('latin1', s, z)] = buf.toString('utf8', z + 1, e); }
    else if (type === 'iTXt') {
      const z = buf.indexOf(0, s);
      if (z > s && z < e && buf[z + 1] === 0) { let p = buf.indexOf(0, z + 3); p = buf.indexOf(0, p + 1); if (p > 0 && p < e) out[buf.toString('latin1', s, z)] = buf.toString('utf8', p + 1, e); }
    }
    if (type === 'IEND') break;
    o = e + 4;
  }
  return out;
}

/** A ComfyUI API graph ({id: {class_type, inputs}}) to the settings that matter for a remix. */
function fromComfyGraph(graph) {
  const g = typeof graph === 'string' ? JSON.parse(graph) : graph;
  if (!g || typeof g !== 'object') return null;
  const nodes = Object.values(g).filter((n) => n && n.class_type && n.inputs);
  const sampler = nodes.find((n) => /^KSampler/.test(n.class_type) && ('seed' in n.inputs || 'noise_seed' in n.inputs));
  if (!sampler) return null;
  const textOf = (ref) => {
    if (!Array.isArray(ref)) return typeof ref === 'string' ? ref : null;
    const n = g[ref[0]];
    if (!n || !n.inputs || /ZeroOut/i.test(n.class_type || '')) return null;
    if (typeof n.inputs.text === 'string') return n.inputs.text;
    if (typeof n.inputs.text_g === 'string') return n.inputs.text_g;
    return textOf(n.inputs.conditioning || n.inputs.text);
  };
  const i = sampler.inputs;
  const ckpt = nodes.find((n) => n.inputs && typeof n.inputs.ckpt_name === 'string') || nodes.find((n) => n.inputs && typeof n.inputs.unet_name === 'string');
  const latent = nodes.find((n) => /EmptyLatent|EmptySD3Latent/.test(n.class_type));
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
  return {
    prompt: textOf(i.positive) || '',
    negative: textOf(i.negative) || '',
    seed: num(i.seed ?? i.noise_seed),
    steps: num(i.steps), cfg: num(i.cfg),
    sampler: typeof i.sampler_name === 'string' ? i.sampler_name : null,
    scheduler: typeof i.scheduler === 'string' ? i.scheduler : null,
    model: ckpt ? (ckpt.inputs.ckpt_name || ckpt.inputs.unet_name) : null,
    width: latent ? num(latent.inputs.width) : null, height: latent ? num(latent.inputs.height) : null,
  };
}

/** The studio-generations.json run that produced this file (by output filename), or null. */
function findRun(generations, file) {
  const base = path.basename(String(file || '')).toLowerCase();
  const stem = base.replace(/\.[^.]+$/, '');
  const list = Array.isArray(generations) ? generations : (generations && (generations.items || generations.generations)) || [];
  for (const r of list) for (const m of (r && r.media) || []) {
    const f = String((m && m.filename) || path.basename(String((m && m.url) || '').split('?')[0]) || '').toLowerCase();
    if (f && (f === base || f.replace(/\.[^.]+$/, '') === stem)) return r;
  }
  return null;
}

function graphOf(file) { const t = pngText(file); try { return t.prompt ? fromComfyGraph(t.prompt) : null; } catch { return null; } }

/** How one file was made: {ok, from: 'run'|'png'|null, tool, ...}. */
function madeWith(file, { generationsFile = null } = {}) {
  let gens = null;
  if (generationsFile) { try { gens = JSON.parse(fs.readFileSync(generationsFile, 'utf8')); } catch { gens = null; } }
  const r = gens ? findRun(gens, file) : null;
  if (r) {
    const png = /.png$/i.test(String(file)) ? graphOf(file) : null;
    const music = /^music-/.test(String(r.modelId || ''));
    const s = r.settings || {};
    const req = r.request || {};
    const out = {
      ok: true, from: 'run', tool: music ? 'music' : 'create',
      modelId: r.modelId || null, model: r.modelTitle || r.modelName || null,
      prompt: String(s.style || req.prompt || r.prompt || '').replace(/\s*\[instrumental\]\s*$/i, ''),
      negative: s.negative || null,
      seed: Number.isFinite(Number(s.seed ?? (req.settings || {}).seed)) ? Number(s.seed ?? req.settings.seed) : (Number.isFinite(Number(r.seed)) ? Number(r.seed) : null),
      steps: s.steps ?? (req.settings || {}).steps ?? null, cfg: s.cfg ?? null, sampler: s.sampler || null, scheduler: s.scheduler || null,
      width: s.width ?? null, height: s.height ?? null, aspectRatio: req.aspectRatio || null, duration: req.duration ?? null,
      lyrics: music ? (s.lyrics || '') : null, instrumental: music ? !!s.instrumental : null, seconds: music ? (s.seconds ?? null) : null, engine: music ? (s.engine || null) : null,
      // Creative Studio keeps the composer's own dials (ratio, length, quality) as settings: Remix puts them back as is.
      editOf: r.editOf ? { id: r.editOf.id, filename: r.editOf.filename || null } : null,
      composer: !music && s && typeof s === 'object' ? s : null,
      at: r.ts ? new Date(r.ts).toISOString() : null,
    };
    // The run record has no seed for most picture runs; the PNG it wrote does. Fill only what is missing.
    if (png) for (const k of ['seed', 'steps', 'cfg', 'sampler', 'scheduler', 'width', 'height', 'negative']) if (out[k] == null || out[k] === '') out[k] = png[k];
    if (png && png.model) out.checkpoint = png.model;
    return out;
  }
  if (/\.png$/i.test(String(file))) {
    const m = graphOf(file);
    if (m) return { ok: true, from: 'png', tool: 'create', modelId: null, ...m };
  }
  return { ok: true, from: null };
}

module.exports = { madeWith, findRun, fromComfyGraph, pngText };
