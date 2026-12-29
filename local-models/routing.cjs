'use strict';
// Which local engine, family and latent size a catalog entry maps to, and the one-click action it gets.
const { H3_FL_UNET, WAN22_I2V, WAN22_RELIGHT_LORA, WAN22_UNET, WAN_VACE_UNET } = require('./graphs.cjs');
const { routeModel, H3_NAME_RE } = require('../model-routing.cjs');
function latentSizeFor(item) {
  const base = String(item.base || ''), name = String(item.name || '');
  if (/^SD 1\.5/i.test(base) || /sd1\.?5|sd_1_5|v1-5|sd-1-5/i.test(base + ' ' + name)) return 512;
  return 1024;
}
// Weights that belong to a sound, song or upscale tool. They sit in .safetensors/.ckpt files with no known family, so
// without this list each one looked like a picture checkpoint. Matched by the tool's own ComfyUI folder (many of their files
// share one generic name) or by the exact start of the file name, so no picture model is caught.
const TOOL_PARTS = [
  { folder: 'audioldm2', partOf: 'AudioLDM 2 (sound maker)', blocker: 'Part of AudioLDM 2, which makes sounds. It cannot make pictures or video, and no LimeSauce page uses it yet.' },
  { folder: 'mmaudio', name: /^mmaudio_/i, partOf: 'Music, Sound effects', blocker: 'Part of MMAudio, which makes the sounds in Music, Sound effects. It cannot make pictures or video.' },
  { folder: 'FlashVSR', name: /^flashvsr[_-]?v?\d/i, partOf: 'FlashVSR video upscaler', blocker: 'Part of FlashVSR, which makes videos sharper and larger. It cannot make pictures from words.' },
  { name: /^ace[_-]step/i, partOf: 'Music, ACE-Step songs', music: true, blocker: 'Music model: it makes songs in Music, ACE-Step. It cannot make pictures or video.' },
];
function toolPartFor(item) {
  const file = String(item.path || '').replace(/\\/g, '/').toLowerCase(), name = String(item.name || '');
  return TOOL_PARTS.find(t => (t.folder && file.includes(`/models/${t.folder.toLowerCase()}/`)) || (t.name && t.name.test(name))) || null;
}
// Step every ComfyUI-loadable model up to a real action instead of "Setup needed".
// useModel still does the ground-truth check (is it registered in ComfyUI?), so nothing is faked.
function finalizeCompat(item) {
  const name = String(item.name || ''), kind = String(item.kind || ''), family = item.modelFamily;
  const tool = toolPartFor(item);
  if (tool) {
    const part = { ...item, compatible: false, action: undefined, partOf: tool.partOf, blocker: tool.blocker };
    return tool.music ? { ...part, modelFamily: 'music', kind: 'Music model', workspaces: ['music'] } : { ...part, role: 'dependency', workspaces: ['tools'] };
  }
  const isCheckpointFile = /\.(safetensors|ckpt)$/i.test(name);
  const isLora = /lora/i.test(kind) || /lora/i.test(name);
  // Support / dependency files: VAEs, text encoders, CLIP, segmenters, upscalers, controlnets, VLMs —
  // used inside a workflow, not standalone generators. NOTE: in JS regex `_` is a word char, so `\b` does
  // NOT bound model-name keywords like "clip_vision"/"umt5_xxl"/"seedvr2" — use [_\s-] boundaries instead.
  // Matches "vae"/"taesd" as standalone tokens only, so a real checkpoint like "sampleModel_v1VAE" is NOT excluded.
  const isSupport =
    /(^|[_\s-])vae([._\s-]|$)/i.test(name) || /(^|[_\s-])tae(sd|sdxl|f1)([._\s-]|$)/i.test(name) ||
    /(^|[_\s-])(clip|umt5|t5_?xxl|text.?encod|sam2|sam3|seedvr\d*|upscale|upsampler|controlnet|segment)([._\s-]|$)/i.test(name) ||
    /qwen3?vl|vision.?language/i.test(name);
  if (family === 'language' || /\.gguf$/i.test(name)) {
    return { ...item, compatible: false, blocker: 'Runs in the local llama.cpp runtime, not ComfyUI. Open it under Language models.' };
  }
  // Support files by folder (text_encoders, vae, clip_vision, sam2, SEEDVR2...) or by name (qwen_3 text encoders,
  // the LTX gemma text encoder): routeModel marks them role 'dependency'. They never get a Create card.
  if (isSupport || item.role === 'dependency' || /^qwen_3_|gemma\d.*proj/i.test(name)) {
    return { ...item, role: 'dependency', compatible: false, blocker: 'Support file (VAE, text encoder, segmenter, upscaler or controlnet): used inside a workflow, not a standalone generator.' };
  }
  // Music engines (YuE) make songs in Music Generator, not pictures.
  if (family === 'music' || /(^|[_\s-])yue\d*([._\s-]|$)/i.test(name)) {
    return { ...item, modelFamily: 'music', kind: 'Music model', compatible: false, blocker: 'Music model: it makes songs in Music Generator, not pictures or video.' };
  }
  if (isLora) {
    return { ...item, compatible: false, blocker: `LoRA adapter — not a standalone generator. A matching ${item.base || 'base'} checkpoint is required to apply it.` };
  }
  if (isCheckpointFile && family === 'video') {
    return { ...item, compatible: true, blocker: undefined, action: 'load' };
  }
  if (isCheckpointFile && (family === 'image' || family === 'unknown')) {
    return { ...item, compatible: true, blocker: undefined, action: 'generate', size: latentSizeFor(item) };
  }
  return item; // repositories, workflows, support files, non-checkpoint weights: unchanged
}
// Wan 2.2 Animate: character replacement (source video + reference image).
// Its own pipeline — it must NEVER route to Wan 2.1 VACE (that silent
// substitution was the bug this split removes). All weights local.
// Civitai calls the family "Wan Video 2.2 I2V-A14B", files call it wan2.2.
const WAN22_NAME_RE = /wan(?:[\s._-]*video)?[\s._-]*2[\s._-]*2/i;
// Which local engine can drive a catalog entry, or null when nothing honest exists.
function videoEngineFor(m) {
  const name = String(m.name || ''), base = String(m.base || '');
  if (/ltx/i.test(name)) return null; // LTX checkpoint weights are not fully installed.
  // Wan 2.2 comes first: a Wan add-on can have "h3" in its name too.
  if (base !== 'MiniMax H3' && (WAN22_NAME_RE.test(name) || WAN22_NAME_RE.test(base))) {
    // Photo to video: this exact file starts the pair of files the graph loads (graphs.cjs WAN22_I2V).
    if (name === WAN22_I2V.high) return 'wan22-i2v';
    // The person swap (needs a source video AND a reference image) loads one add-on, its own. Every other Wan 2.2 file
    // (words to video, 5B, styles) has no runner here, and must not quietly run the swap or Wan 2.1 VACE.
    if (m.action === 'lora-load' || /lora/i.test(name)) return name === WAN22_RELIGHT_LORA ? 'wan22-animate' : null;
    return /animate(?![a-z])/i.test(name) ? 'wan22-animate' : null;
  }
  if (H3_NAME_RE.test(name) || base === 'MiniMax H3') return 'h3';
  // SCAIL moves a character with a graph of its own, which is not here: it must not quietly run Wan 2.1 VACE instead.
  if (/scail/i.test(name)) return null;
  if (/wan/i.test(name) || /wan/i.test(base)) return 'wan';
  return null;
}
/**
 * The model that really makes the video when this entry is picked, when that is not the entry itself (generate() in
 * local-models.cjs). `family` is an id in config/model-ages.json. `notLoaded`: the picked file is not opened at all.
 */
function runsOnFor(m) {
  if (!m || !m.compatible || !['load', 'lora-load'].includes(m.action)) return undefined;
  const engine = videoEngineFor(m), addOn = m.action === 'lora-load';
  // A set that runs as another model (OpenVDN) has its own files, and none of them is opened.
  if (engine === 'h3' && m.runsAs) return { family: 'minimax-h3', label: 'MiniMax H3', notLoaded: true };
  if (engine === 'h3') return addOn ? { family: 'minimax-h3', label: 'MiniMax H3' } : undefined;
  if (engine === 'wan22-animate') return m.name === WAN22_UNET ? undefined : { family: 'wan-2.2-animate', label: 'Wan 2.2 Animate' };
  if (engine === 'wan') return m.name === WAN_VACE_UNET ? undefined : { family: 'wan-2.1-vace', label: 'Wan 2.1 VACE', notLoaded: true };
  return undefined;
}
/** H3 models that can take a first and last frame: they run on the fl2va base. Add-ons made for the reference base, and
 *  other full checkpoints, cannot. */
function h3TakesFrames(m) {
  if (!m || videoEngineFor(m) !== 'h3') return false;
  const name = String(m.name || '');
  if (m.action === 'lora-load') return !/ref2v|swap/i.test(name);
  return m.action === 'load' && (name === 'vdn-minimax-h3' || name === H3_FL_UNET);
}
/** True when LimeSauce has a way to run this model: a video engine, or a preset that says how to load the picture model. */
function hasRunner(m, resolve = require('../model-presets.cjs').resolve) {
  if (m.action === 'load' || m.action === 'lora-load') return !!videoEngineFor(m);
  if (m.action === 'generate') return !!resolve({ base: m.name, catalogBase: m.base }).loader;
  if (m.action === 'lora') return !!resolve({ lora: m.name, base: m.baseCkpt, catalogBase: m.base }).loader;
  return true;
}
const NO_RUNNER = 'LimeSauce does not know how to run this model yet. Pick another one.';
/** A model nothing here can run is not offered: pressing Generate on it always failed. */
const dropDeadEnds = (m) => (m.compatible && !hasRunner(m) ? { ...m, compatible: false, action: undefined, blocker: NO_RUNNER } : m);
// Infer a model family from a filename when metadata is missing (used to match base-less LoRAs to installed bases).
// NOTE: version digits must be delimiter-bounded ([\s_.-]?), otherwise /wan2?\.?2/ wrongly matches "wan2.1".
function inferBaseFromName(name) {
  const n = String(name || '').toLowerCase();
  if (H3_NAME_RE.test(n)) return 'MiniMax H3';
  if (/wan[\s_.-]?2[\s_.-]?2/.test(n)) return 'Wan 2.2';
  if (/wan[\s_.-]?2[\s_.-]?1/.test(n)) return 'Wan 2.1';
  if (/krea/.test(n)) return 'Krea 2';
  if (/anima/.test(n)) return 'Anima';
  if (/illustrious/.test(n)) return 'Illustrious';
  if (/qwen[\s_.-]*(image)?[\s_.-]*2[\s_.-]?1(?!\d)/.test(n)) return 'Qwen 2.1';
  return '';
}

// Base models whose add-ons run on each other: the same model, a faster version of it, or one trained straight on it.
const BASE_KIN = [
  ['SD 1.5', 'SD 1.5 LCM', 'SD 1.5 Hyper'],
  ['SDXL 1.0', 'SDXL Lightning', 'SDXL Hyper', 'SDXL Turbo'],
  ['Illustrious', 'NoobAI'],
  ['Krea 2', 'Krea 2 Turbo'],
];
const plainBase = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
/** This base name and every one whose add-ons fit it, itself first. */
function kinOf(base) {
  const k = plainBase(base);
  if (!k) return [];
  const group = BASE_KIN.find(g => g.some(b => plainBase(b) === k)) || [];
  return [String(base), ...group.filter(b => plainBase(b) !== k)];
}
/** Can the Studio make pictures with a checkpoint of this base? The same steps the catalog takes, so a card and the Studio
 *  never disagree. `files` = lower case names of the files here, for models that need separate helper files. */
function checkpointFit(base, name = 'any' + '.safetensors', files = new Set()) {
  const { resolve } = require('../model-presets.cjs');
  const item = dropDeadEnds(finalizeCompat(routeModel({ name, path: 'x:/none/' + name, kind: 'Checkpoint / base model', base: base || '' })));
  if (!item.compatible || item.action !== 'generate') return { runs: false, why: 'The Studio cannot run this one yet. It will download, but you cannot use it to make pictures.' };
  const r = resolve({ base: name, catalogBase: base });
  const helpers = r.loader === 'UNETLoader' ? [r.textEncoder && r.textEncoder.name, r.vae].filter(Boolean) : [];
  const missing = helpers.filter(f => !files.has(String(f).toLowerCase()));
  return missing.length ? { runs: false, why: `This kind also needs ${missing.length === 1 ? 'a helper file' : missing.length + ' helper files'} that ${missing.length === 1 ? 'is' : 'are'} not on this PC: ${missing.join(', ')}.` } : { runs: true, why: '' };
}

/** Changes a picture from words: only Qwen-Image 2.1 itself. Older Qwen-Image files need other parts and nodes. */
function editsPictures(m) {
  return !!m && m.action === 'generate' && [m.base, m.name].some((x) => inferBaseFromName(x) === 'Qwen 2.1');
}

module.exports = { kinOf, plainBase, checkpointFit, TOOL_PARTS, toolPartFor, latentSizeFor, finalizeCompat, WAN22_NAME_RE, H3_NAME_RE, videoEngineFor, runsOnFor, h3TakesFrames, inferBaseFromName, editsPictures, hasRunner, dropDeadEnds, NO_RUNNER };
