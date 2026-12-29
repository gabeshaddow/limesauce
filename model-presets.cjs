'use strict';
// Per-model generation presets (config/model-presets.json): which loader a file
// needs, its text encoder + VAE, trigger words and the sampler settings its
// Civitai creator used. Pure helpers, shared by local-models.cjs and the tests.
// A value of "unverified" in the JSON never reaches a workflow: resolution walks
// LoRA -> base model -> family (ComfyUI official template) -> app default and
// reports where each value came from.
//
// The shipped file covers the official models only. Settings for other models belong to one PC: an optional
// model-presets.json in the app's data folder, laid over the shipped file (readPersonal and mergePersonal below).
const fs = require('fs');
const path = require('path');

const U = 'unverified';
const DEFAULT_FILE = path.join(__dirname, 'config', 'model-presets.json');
// What the app did before presets existed. Used only when the model, its base
// and its family all leave a field unverified (SD 1.5 / Illustrious checkpoints
// without creator examples).
const APP_DEFAULT = { sampler: 'euler', scheduler: 'normal', steps: 20, cfg: 7, loraStrength: 1, negative: 'blurry, low quality, watermark, text, logo, deformed, bad anatomy, extra fingers' };
// Fast (distilled) models are made for guidance 1. Anything much higher burns the picture to red and black blobs.
const FAST_CFG = 1.5, FAST_CFG_MAX = 2;
// Fast checkpoints by their Civitai base name. The normal 20 steps at guidance 7 burns them. Values follow the makers' own
// pages: ByteDance SDXL-Lightning and Hyper-SD, Stability SDXL Turbo and the LCM authors (few steps, guidance 1 to 2).
const FAST_BASES = [
  [/^(sdxl|pony|illustrious|noobai).*lightning/i, { sampler: 'euler', scheduler: 'sgm_uniform', steps: 8, cfg: 1 }],
  [/^(sdxl|sd 1\.5|pony|illustrious|noobai).*hyper/i, { sampler: 'euler', scheduler: 'sgm_uniform', steps: 8, cfg: 1 }],
  [/^sdxl.*turbo/i, { sampler: 'euler_ancestral', scheduler: 'normal', steps: 6, cfg: 1 }],
  [/^(sdxl|sd 1\.5).*lcm/i, { sampler: 'lcm', scheduler: 'sgm_uniform', steps: 8, cfg: 1.5 }],
];
const fastRule = base => (FAST_BASES.find(([re]) => re.test(String(base || '').trim())) || [])[1] || null;
const FIELDS = ['sampler', 'scheduler', 'steps', 'cfg', 'negative', 'loraStrength'];

let cache = { file: null, mtime: 0, doc: null };
/** One preset file as it is, with nothing laid over it. */
function loadFile(file) {
  try {
    const st = fs.statSync(file);
    if (cache.file === file && cache.mtime === st.mtimeMs && cache.doc) return cache.doc;
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
    cache = { file, mtime: st.mtimeMs, doc };
    return doc;
  } catch { return { families: {}, models: {}, styleWords: {} }; }
}

// ---------------- The owner's own file ----------------
// Same shape as the shipped file, all parts optional, plus:
//   show    { file: { label, purpose, line, engine, section } }         words and place on the cards
//   route   { file: { modelFamily, kind, base, description, routingSource, partOf, blocker } }   facts the name does not tell
//   effects { effect id: { model, defaultPrompt, tips, ... } }          the exact model an Effects card uses
//   stills  [ file ]  best model for a plain still first;  motionRepair file;  chatModel  id in the local chat router
const PERSONAL_NAME = 'model-presets.json';
const MAX_PERSONAL = 8 * 1024 * 1024;
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const isStr = v => typeof v === 'string', isNum = v => typeof v === 'number' && Number.isFinite(v), isWords = v => Array.isArray(v) && v.every(isStr);
const orU = f => v => v === U || f(v), orNull = f => v => v === null || f(v);
// Limits wide enough for every real model. Anything outside is a slip of the keyboard.
const between = (lo, hi) => v => isNum(v) && v >= lo && v <= hi;
const STEPS = orU(between(1, 1000)), CFG = orU(between(0, 100)), SIDE = orU(between(16, 16384)), STRENGTH = orU(between(-20, 20));
const CHECKS = {
  families: {
    label: isStr, kind: isStr, loader: isStr, textEncoder: v => isStr(v) || (isObj(v) && isStr(v.name)), vae: isStr, negativeMode: isStr, negative: orNull(isStr), steps: STEPS, cfg: CFG,
    sampler: isStr, scheduler: isStr, width: SIDE, height: SIDE, loraStrength: STRENGTH, style: orNull(isStr), sources: isObj, officialBase: isStr, note: isStr, installed: v => typeof v === 'boolean',
  },
  models: {
    role: v => ['lora', 'base', 'support', 'music'].includes(v), family: orNull(isStr), title: isStr, sources: isObj, unverified: isWords, civitai: isObj, loraLoader: isStr, loader: isStr,
    compatibleBases: isWords, preferredBase: orNull(isStr), textEncoder: v => isStr(v) || (isObj(v) && isStr(v.name)), vae: isStr, triggerWords: orU(isWords), promptPrefix: isStr,
    sampler: isStr, scheduler: isStr, steps: STEPS, cfg: CFG, width: SIDE, height: SIDE, aspect: between(0.05, 20), negative: orNull(isStr), loraStrength: STRENGTH,
    loraStrengthRange: v => Array.isArray(v) && v.length === 2 && v.every(isNum), style: orNull(isStr), examplesRanOn: isStr, civitaiTags: isWords, verified: v => typeof v === 'boolean',
    appliesTo: isStr, note: isStr, usedBy: isWords, license: isStr, source: isStr,
  },
  show: { label: isStr, purpose: isStr, line: isStr, engine: isStr, section: isStr },
  route: { modelFamily: v => ['image', 'video', 'music', 'language', 'unknown'].includes(v), kind: isStr, base: isStr, description: isStr, routingSource: isStr, partOf: isStr, blocker: isStr },
  effects: { model: isStr, previewRecordId: isStr, name: isStr, description: isStr, defaultPrompt: isStr, tips: isStr, settings: isObj },
};
const badKey = k => k === '__proto__' || k === 'constructor' || k === 'prototype';
const table = () => Object.create(null);

/** Checks a personal file. Anything of the wrong kind is left out and named in `problems`; the rest is kept. */
function cleanPersonal(raw) {
  const problems = [], doc = { families: table(), models: table(), show: table(), route: table(), effects: table(), stills: [], motionRepair: null, chatModel: null };
  if (!isObj(raw)) return { doc: null, problems: ['it is not a list of settings'] };
  for (const [part, checks] of Object.entries(CHECKS)) {
    if (raw[part] === undefined) continue;
    if (!isObj(raw[part])) { problems.push(part); continue; }
    for (const [name, entry] of Object.entries(raw[part])) {
      if (badKey(name) || !isObj(entry)) { problems.push(`${part}: ${name}`); continue; }
      const kept = {};
      for (const [k, v] of Object.entries(entry)) if (Object.hasOwn(checks, k) && checks[k](v)) kept[k] = v; else problems.push(`${part}: ${name}: ${k}`);
      doc[part][name] = kept;
    }
  }
  if (isWords(raw.stills)) doc.stills = raw.stills; else if (raw.stills !== undefined) problems.push('stills');
  for (const k of ['motionRepair', 'chatModel']) if (isStr(raw[k])) doc[k] = raw[k]; else if (raw[k] !== undefined && raw[k] !== null) problems.push(k);
  return { doc, problems };
}

let own = { file: null, stamp: '', doc: null };
/** The owner's own file, or null. It is only ever read as data. A broken file is left out, with one line in the log. */
function readPersonal(dir = require('./paths.cjs').DATA_DIR, log = m => console.warn(m)) {
  const file = path.join(String(dir || ''), PERSONAL_NAME);
  let st; try { st = fs.statSync(file); } catch { return null; }
  const stamp = `${st.mtimeMs}|${st.size}`;
  if (own.file === file && own.stamp === stamp) return own.doc;
  let doc = null;
  try {
    if (st.size > MAX_PERSONAL) throw new Error('the file is too large');
    const r = cleanPersonal(JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')));
    if (!r.doc) throw new Error(r.problems[0]);
    doc = r.doc;
    if (r.problems.length) log(`[model-presets] ${file}: ${r.problems.length} part(s) left out, first: ${r.problems[0]}`);
  } catch (e) { log(`[model-presets] ${file} is not used: ${e.message}`); }
  own = { file, stamp, doc };
  return doc;
}
/** The shipped presets with a cleaned personal file on top. An entry for a shipped model only changes the fields it has. */
function mergePersonal(shipped, mine) {
  if (!mine) return shipped;
  const over = (a, b) => { const out = Object.assign(table(), a); for (const [k, v] of Object.entries(b)) out[k] = { ...(a || {})[k], ...v }; return out; };
  return { ...shipped, families: over(shipped.families, mine.families), models: over(shipped.models, mine.models), show: mine.show, route: mine.route, effects: mine.effects, stills: mine.stills, motionRepair: mine.motionRepair, chatModel: mine.chatModel };
}
let merged = { base: null, mine: null, doc: null };
/** What the app uses: the shipped presets with the owner's own on top. With a file name: that file alone. */
function load(file) {
  if (file) return loadFile(file);
  const base = loadFile(DEFAULT_FILE), mine = readPersonal();
  if (merged.base !== base || merged.mine !== mine || !merged.doc) merged = { base, mine, doc: mergePersonal(base, mine) };
  return merged.doc;
}

const known = v => v !== undefined && v !== U;

// Family from a catalog base string or a file name (mirrors build_presets.py).
function familyFromBase(base, name) {
  const b = String(base || '').toLowerCase(), n = String(name || '').toLowerCase();
  if (/krea/.test(b) || (!b && /krea/.test(n))) return 'krea2';
  if (/anima(?!te)/.test(b) || (!b && /anima(?!te)/.test(n))) return 'anima';
  if (/^sd 1\.5/.test(b)) return 'sd15'; // also its LCM and Hyper versions
  if (/illustrious|noobai/.test(b)) return 'illustrious'; // NoobAI is trained on Illustrious
  if (/pony/.test(b)) return 'pony';
  if (/sdxl/.test(b)) return 'sdxl';
  if (/minimax|h3/.test(b) || (!b && /minimax|(^|[^a-z])(mm)?h3(?!\d)/.test(n))) return 'minimax-h3';
  if (/wan/.test(b) || (!b && /wan/.test(n))) return 'wan';
  if (/ltx/.test(b) || (!b && /ltx/.test(n))) return 'ltx';
  // Plain 'Qwen' on Civitai is the first Qwen-Image: other parts and nodes, so only 2.1 has a way to run.
  if (/qwen/.test(b) ? b !== 'qwen' || /2[\s_.-]?1/.test(n) : !b && /qwen[_\s-]*image/.test(n)) return 'qwen-image';
  if (/z-?image/.test(b.replace(/\s/g, ''))) return 'zimage';
  if (/yue/.test(b) || /yue/.test(n)) return 'music';
  return null;
}

function modelPreset(name, doc = load()) { return (doc.models || {})[name] || null; }
function familyOf(name, base, doc = load()) {
  const p = modelPreset(name, doc);
  return (p && p.family) || familyFromBase(base, name);
}

// Effective settings for one run. lora/base are file names (lora may be null).
// overrides = values the user set in Create; they win over everything.
function resolve({ lora = null, base, catalogBase = '', overrides = {} } = {}, doc = load()) {
  const lp = lora ? modelPreset(lora, doc) : null;
  const bp = modelPreset(base, doc);
  const family = (lp && lp.family) || (bp && bp.family) || familyFromBase(catalogBase, base);
  const fp = (doc.families || {})[family] || {};
  const out = { family, loader: bp && known(bp.loader) ? bp.loader : (known(fp.loader) ? fp.loader : null), from: {} };
  out.textEncoder = known(fp.textEncoder) ? fp.textEncoder : null;
  out.vae = known(fp.vae) ? fp.vae : null;
  out.negativeMode = fp.negativeMode || 'text';
  const fast = fastRule(catalogBase);
  for (const f of FIELDS) {
    if (f === 'loraStrength' && !lora) continue;
    if (overrides[f] !== undefined && overrides[f] !== null && overrides[f] !== '') { out[f] = overrides[f]; out.from[f] = 'you'; continue; }
    // A style made on a normal model must not bring its many steps and high guidance to a fast one.
    if (fast && f in fast && !(bp && known(bp[f]) && bp[f] !== null)) { out[f] = fast[f]; out.from[f] = 'fast model'; continue; }
    if (lp && known(lp[f]) && lp[f] !== null) { out[f] = lp[f]; out.from[f] = 'lora preset'; continue; }
    if (f !== 'loraStrength' && bp && known(bp[f]) && bp[f] !== null) { out[f] = bp[f]; out.from[f] = 'base model preset'; continue; }
    if (known(fp[f]) && fp[f] !== null) { out[f] = fp[f]; out.from[f] = `${family} family (ComfyUI template)`; continue; }
    if (f === 'negative' && out.negativeMode === 'zero-out') { out[f] = null; out.from[f] = 'not used (cfg 1, zeroed negative)'; continue; }
    out[f] = APP_DEFAULT[f]; out.from[f] = 'app default (unverified)';
  }
  // Size: a preset only states the creator's latent size when the example metadata had it.
  const sizeSrc = [lp, bp].find(p => p && known(p.width) && known(p.height));
  // A saved, remixed or retried guidance a fast model cannot use falls back to the one it was made for.
  if (out.from.cfg === 'you' && Number(out.cfg) > FAST_CFG_MAX) {
    const own = resolve({ lora, base, catalogBase, overrides: { ...overrides, cfg: undefined } }, doc);
    if (known(own.cfg) && Number(own.cfg) <= FAST_CFG) { out.cfg = own.cfg; out.from.cfg = `${own.from.cfg} (${overrides.cfg} is too high for this model)`; }
  }
  out.width = sizeSrc ? sizeSrc.width : (known(fp.width) ? fp.width : null);
  out.height = sizeSrc ? sizeSrc.height : (known(fp.height) ? fp.height : null);
  out.aspect = (lp && lp.aspect) || (bp && bp.aspect) || null;
  out.triggerWords = (lp && Array.isArray(lp.triggerWords)) ? lp.triggerWords : (bp && Array.isArray(bp.triggerWords) ? bp.triggerWords : []);
  out.promptPrefix = (lp && lp.promptPrefix) || (bp && bp.promptPrefix) || '';
  out.style = (lp && lp.style) || (bp && bp.style) || fp.style || null;
  return out;
}

// SDXL, Illustrious and Pony share one build, so an add-on for one loads on the others (the look can differ).
const SDXL_BUILD = new Set(['sdxl', 'illustrious', 'pony']);
// LoRA family matching: null when fine, else a plain-words reason.
function loraBaseMismatch(lora, base, doc = load(), catalogBases = {}) {
  const lf = familyOf(lora, catalogBases[lora], doc), bf = familyOf(base, catalogBases[base], doc);
  if (!lf || !bf) return null;
  if (lf === bf || (SDXL_BUILD.has(lf) && SDXL_BUILD.has(bf))) return null;
  const label = f => ((doc.families || {})[f] || {}).label || f;
  return `${lora} is a ${label(lf)} LoRA and ${base} is a ${label(bf)} model. Pick a ${label(lf)} base.`;
}

// Words in the prompt that fight the model's look, read for intent (negations, stated style,
// trigger words): prompt-lint.cjs with the rules in config/prompt-lint.json.
// o: { triggers, negative } (the negative prompt is never linted).
function styleConflict(prompt, style, doc = load(), o = {}) {
  return require('./prompt-lint.cjs').styleConflict(prompt, style, { ...o, styleWords: doc.styleWords || {} });
}

// Swap the trigger words at the start of the prompt when the model changes.
// The old prefix is removed only if it is still there untouched.
function applyTrigger(prompt, prevPrefix, nextPrefix) {
  let text = String(prompt || '');
  const strip = p => { const re = new RegExp('^\\s*' + p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*,?\\s*'); return re.test(text) ? text.replace(re, '') : text; };
  if (prevPrefix && prevPrefix !== nextPrefix) text = strip(prevPrefix);
  if (nextPrefix && !text.toLowerCase().includes(nextPrefix.toLowerCase())) text = text.trim() ? `${nextPrefix}, ${text.replace(/^\s+/, '')}` : `${nextPrefix}, `;
  return text;
}

// Check a ComfyUI API graph against /object_info entries ({ClassName: info}).
// Returns a list of plain problems; empty means ComfyUI's validator will accept it.
function validateWorkflow(wf, info) {
  const problems = [];
  for (const [id, node] of Object.entries(wf || {})) {
    const ci = info[node.class_type];
    if (!ci) { problems.push(`node ${id}: ComfyUI has no node type ${node.class_type}`); continue; }
    const req = (ci.input && ci.input.required) || {}, opt = (ci.input && ci.input.optional) || {};
    for (const [name, spec] of Object.entries(req)) {
      // A growing input (pictures 1 to 16) is sent as dotted keys: images.image_1, images.image_2.
      if (spec[0] === 'COMFY_AUTOGROW_V3' && Object.keys(node.inputs || {}).some((k) => k.startsWith(name + '.'))) continue;
      const v = node.inputs ? node.inputs[name] : undefined;
      if (v === undefined || v === null || v === '') { problems.push(`node ${id} ${node.class_type}: missing required input ${name}`); continue; }
      if (Array.isArray(v) && v.length === 2 && typeof v[0] === 'string' && Number.isInteger(v[1])) {
        if (!wf[v[0]]) problems.push(`node ${id} ${node.class_type}: input ${name} links to missing node ${v[0]}`);
        continue;
      }
      checkValue(id, node.class_type, name, spec, v, problems);
    }
    for (const [name, v] of Object.entries(node.inputs || {})) {
      if (req[name] || !opt[name]) continue;
      if (Array.isArray(v) && v.length === 2 && typeof v[0] === 'string') continue;
      checkValue(id, node.class_type, name, opt[name], v, problems);
    }
  }
  return problems;
}
function checkValue(id, cls, name, spec, v, problems) {
  const type = spec[0], opts = spec[1] || {};
  // The list is cached for a minute, so a file uploaded just now is not in it; ComfyUI checks the file itself.
  if (opts.image_upload || opts.video_upload) return;
  if (Array.isArray(type)) { if (!type.includes(v)) problems.push(`node ${id} ${cls}: ${name} '${v}' is not one of ComfyUI's values`); return; }
  if (type === 'COMBO' && Array.isArray(opts.options)) { if (!opts.options.includes(v)) problems.push(`node ${id} ${cls}: ${name} '${v}' is not one of ComfyUI's values`); return; }
  if (type === 'INT' || type === 'FLOAT') {
    if (typeof v !== 'number' || Number.isNaN(v)) { problems.push(`node ${id} ${cls}: ${name} must be a number`); return; }
    if (type === 'INT' && !Number.isInteger(v)) problems.push(`node ${id} ${cls}: ${name} must be a whole number`);
    if (opts.min !== undefined && v < opts.min) problems.push(`node ${id} ${cls}: ${name} ${v} is below ${opts.min}`);
    if (opts.max !== undefined && v > opts.max) problems.push(`node ${id} ${cls}: ${name} ${v} is above ${opts.max}`);
  }
}

// Civitai's base name for a family, for files that do not carry one.
const FAMILY_BASE = { krea2: 'Krea 2', anima: 'Anima', sd15: 'SD 1.5', sdxl: 'SDXL 1.0', illustrious: 'Illustrious', pony: 'Pony', 'qwen-image': 'Qwen 2.1', 'minimax-h3': 'MiniMax H3' };

// Short summary for the renderer (catalog rows): what Create pre-fills.
// installed: names of the files here (a base that is gone is not offered). item.words: trigger words saved with a download,
// used when the preset file has none. item.bases: installed models this add-on fits. item.ckptBase: base name of the wired one.
function summaryFor(item, doc = load(), { installed = null } = {}) {
  const isLora = item.action === 'lora' || item.action === 'lora-load';
  const base = isLora ? item.baseCkpt : item.name;
  const r = resolve({ lora: isLora ? item.name : null, base, catalogBase: isLora && item.ckptBase ? item.ckptBase : item.base }, doc);
  const own = modelPreset(item.name, doc);
  const fam = (doc.families || {})[r.family] || {};
  const here = f => !installed || installed.has(f);
  const listed = (isLora && own && Array.isArray(own.compatibleBases) ? own.compatibleBases : []).filter(here);
  const bases = isLora ? [...new Set([...listed, ...(item.bases || [])])] : [];
  const preferred = own && known(own.preferredBase) && own.preferredBase && here(own.preferredBase) ? own.preferredBase : item.baseCkpt;
  const saved = isLora && !(own && Array.isArray(own.triggerWords)) ? (item.words || []) : [];
  return {
    family: r.family, familyLabel: fam.label || r.family, kind: fam.kind || null,
    baseName: item.base || FAMILY_BASE[r.family] || '',
    // Civitai can list many words or whole outfits: the first one goes in the prompt, the rest are offered.
    triggerWords: saved.length ? saved : r.triggerWords, promptPrefix: saved.length ? saved[0] : r.promptPrefix, style: r.style,
    sampler: r.sampler, scheduler: r.scheduler, steps: r.steps, cfg: r.cfg, loraStrength: isLora ? r.loraStrength : undefined,
    loraStrengthRange: own && own.loraStrengthRange, width: r.width, height: r.height, aspect: r.aspect, negative: r.negative,
    from: r.from, compatibleBases: bases, preferredBase: isLora ? preferred : undefined,
    unverified: own ? own.unverified : ['all'], civitaiUrl: own && own.civitai ? own.civitai.url : undefined,
  };
}

module.exports = { load, readPersonal, cleanPersonal, mergePersonal, PERSONAL_NAME, DEFAULT_FILE, resolve, fastRule, familyOf, familyFromBase, modelPreset, loraBaseMismatch, styleConflict, applyTrigger, validateWorkflow, summaryFor, APP_DEFAULT, FAST_CFG, FAST_CFG_MAX, UNVERIFIED: U };
