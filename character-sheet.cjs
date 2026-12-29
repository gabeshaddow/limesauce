// Character sheet (DIRECTIVE-UPGRADES-16 item 15): one face photo -> a reference sheet on this PC.
// Panels: front, three-quarter, side, two outfits, all on a plain neutral background, each made by the
// local Qwen-Image 2.1 edit model with the face photo as <image1> so the identity is kept. Every panel
// and the combined sheet are saved into a kit (kits-core.cjs, character-sheet/) or into a plain folder.
// Graph = the official ComfyUI "Image Edit (Qwen Image 2.1)" template, as in NEXORA
// server/ripple_workflow.py build_qwen_edit_frame (25 steps, cfg 1, euler/simple, resolution 1024),
// on the single-file weights the comfyui-local-generation skill verified.
// GPU rule: before every panel it waits for ComfyUI's queue to be empty (other sessions' renders are
// never cancelled) and gives up after 45 minutes of waiting with a plain message.
// Uses: skills comfyui-local-generation, brandkit; repos ComfyUI (Qwen-Image 2.1), Pillow (sheet layout).
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const childProcess = require('node:child_process');
const { waitForPrompt } = require('./comfy-wait.cjs');

const MODEL = {
  unet: 'qwen_image_21_bf16.safetensors',
  clip: 'qwen3vl_8b.safetensors',
  vae: 'qwen_image_2.1_vae_bf16.safetensors',
  label: 'Qwen-Image 2.1 edit (local)',
};
const KEEP = 'Keep the exact same person from <image1>: the same face, facial structure, eyes, nose, mouth, skin tone, age, hairline and hairstyle. Photorealistic photo, soft even studio light, plain seamless light grey background, no text, no logos, no other people.';
const DEFAULT_OUTFITS = ['a dark charcoal tailored suit with a white shirt and no tie', 'a cream knit sweater, dark trousers and brown leather shoes'];
function panelsFor(outfits = DEFAULT_OUTFITS) {
  const [o1, o2] = [outfits[0] || DEFAULT_OUTFITS[0], outfits[1] || DEFAULT_OUTFITS[1]];
  return [
    { id: 'front', label: 'Front', prompt: `Character reference sheet panel: front view. Head and shoulders, facing the camera straight on, neutral expression. ${KEEP}` },
    { id: 'three-quarter', label: 'Three-quarter', prompt: `Character reference sheet panel: three-quarter view. Head and shoulders, head and body turned about 45 degrees to the left, eyes looking past the camera, neutral expression. ${KEEP}` },
    { id: 'side', label: 'Side', prompt: `Character reference sheet panel: side profile view. Head and shoulders, the head turned 90 degrees so the face is seen in full profile facing left, neutral expression. ${KEEP}` },
    { id: 'outfit-1', label: 'Outfit 1', prompt: `Character reference sheet panel: full body, standing straight, front view, arms relaxed, wearing ${o1}. ${KEEP}` },
    { id: 'outfit-2', label: 'Outfit 2', prompt: `Character reference sheet panel: full body, standing straight, front view, arms relaxed, wearing ${o2}. ${KEEP}` },
  ];
}
const NEGATIVE = 'different person, changed face, cartoon, illustration, extra people, text, watermark, logo, busy background, deformed hands';

/** One panel graph (API format). faceName = a file in ComfyUI's input folder. */
function panelGraph({ faceName, prompt, seed = 42, prefix = 'kit_sheet', steps = 25, resolution = 1024, negative = NEGATIVE }) {
  const n = (class_type, inputs) => ({ class_type, inputs });
  return {
    1: n('UNETLoader', { unet_name: MODEL.unet, weight_dtype: 'default' }),
    2: n('CLIPLoader', { clip_name: MODEL.clip, type: 'qwen_image', device: 'default' }),
    3: n('VAELoader', { vae_name: MODEL.vae }),
    4: n('LoadImage', { image: faceName }),
    6: n('TextEncodeQwenImage21', { clip: ['2', 0], prompt, negative_prompt: negative, vae: ['3', 0], resolution, 'images.image_1': ['4', 0] }),
    7: n('KSampler', { model: ['1', 0], seed, steps, cfg: 1.0, sampler_name: 'euler', scheduler: 'simple', positive: ['6', 0], negative: ['6', 1], latent_image: ['6', 2], denoise: 1.0 }),
    8: n('VAEDecode', { samples: ['7', 0], vae: ['3', 0] }),
    9: n('SaveImage', { images: ['8', 0], filename_prefix: prefix }),
  };
}

const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
/** Wait until ComfyUI, and Comfy Desktop which shares the card, have nothing running or pending. Throws {skipped:true} after maxMs. */
async function waitForEmptyQueue({ base, fetchImpl, maxMs = 45 * 60000, pollMs = 15000, log = () => {}, signal = null, now = () => Date.now(), sleep = sleepMs }) {
  const t0 = now(); let said = false;
  for (;;) {
    if (signal && signal.aborted) throw Object.assign(new Error('Cancelled.'), { cancelled: true });
    let q = null; try { const r = await fetchImpl(base + '/queue'); q = r.ok ? await r.json() : null; } catch { q = null; }
    const busy = !q ? ['ComfyUI is not answering'] : [...(q.queue_running || []), ...(q.queue_pending || [])].map((e) => (e && e[3] && e[3].client_id) || 'another run');
    if (q && !busy.length && await require('./outside-gpu.cjs').outsideBusy({ fetchImpl })) busy.push('another ComfyUI on this PC');
    if (q && !busy.length) return { waitedMs: now() - t0 };
    if (now() - t0 > maxMs) throw Object.assign(new Error(`The GPU stayed busy for ${Math.round(maxMs / 60000)} minutes (${[...new Set(busy)].join(', ')}). Skipped; nothing was cancelled.`), { skipped: true, noRetry: true });
    if (!said) { log(`Waiting for the GPU: ${[...new Set(busy)].join(', ')} is running. Nothing is cancelled.`); said = true; }
    await sleep(pollMs);
  }
}

function outputFiles(entry, outputDir) {
  const files = [];
  for (const o of Object.values((entry && entry.outputs) || {})) for (const im of (o.images || [])) if (im.type === 'output') files.push(path.join(outputDir, im.subfolder || '', im.filename));
  return files;
}

/** Combined sheet with Pillow: panels side by side at one height, labels under each, neutral grey. */
function composeSheet({ python, script, panels, labels, title, out }) {
  return new Promise((resolve, reject) => {
    const args = [script, '--out', out, '--title', title, ...panels.flatMap((p, i) => ['--panel', p, '--label', labels[i] || ''])];
    childProcess.execFile(python, args, { windowsHide: true, timeout: 120000 }, (err, so, se) => (err ? reject(new Error('Sheet layout failed: ' + String(se || err.message).slice(-400))) : resolve(out)));
  });
}

/**
 * Make a sheet from one face photo. Two modes:
 *   kit mode:    { kits, kitId }  -> panels + sheet saved in the kit's character-sheet/ folder and recorded
 *                                   in kit.json (the face is copied into the kit's faces/ when new).
 *   folder mode: { outDir, name } -> panels + sheet saved in outDir only (proofs, no kit is created).
 * Returns { ok, sheet, panels, seconds }.
 */
async function makeCharacterSheet({ kits = null, kitId = null, outDir = null, name = null, face, comfyRoot, base = require('./comfy-address.cjs').BASE, fetchImpl = require('./comfy-start.cjs').comfyFetch, python, composeScript = path.join(__dirname, 'scripts', 'character-sheet-compose.py'), outfits = null, seed = 1234, log = () => {}, progress = () => {}, signal = null, maxQueueWaitMs = 45 * 60000, steps = 25 }) {
  const kit = kitId ? (kits && kits.get(kitId)) : null;
  if (kitId && !kit) throw Object.assign(new Error('No such person.'), { noRetry: true });
  if (!kit && !outDir) throw Object.assign(new Error('Pick a person or an output folder.'), { noRetry: true });
  const src = face || (kit && kit.files.faces[0]);
  if (!src || !fs.existsSync(src)) throw Object.assign(new Error(kit ? 'Add a face photo to the person first.' : 'Pick a face photo.'), { noRetry: true });
  if (!python) throw Object.assign(new Error('No python with Pillow found for the sheet layout.'), { noRetry: true });
  const t0 = Date.now();
  const root = kit ? kit.folder : outDir;
  const sub = kit ? 'character-sheet' : '';
  const tag = kit ? kitId : String(name || 'sheet').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40) || 'sheet';
  // Kit mode: the face lives in the kit (copied, never moved). Both modes: a copy in ComfyUI's input folder.
  let kitFace = src;
  if (kit && !kit.files.faces.map((f) => path.resolve(f)).includes(path.resolve(src))) { const r = kits.addFile(kitId, 'face', src); if (r.ok) kitFace = path.join(kit.folder, r.rel); }
  const faceName = `sheet_${tag}_face${path.extname(src).toLowerCase() || '.png'}`;
  fs.copyFileSync(src, path.join(comfyRoot, 'input', faceName));
  const list = panelsFor(outfits || (kit && kit.outfits) || DEFAULT_OUTFITS);
  const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15);
  fs.mkdirSync(path.join(root, sub), { recursive: true });
  const relOf = (f) => (sub ? `${sub}/${f}` : f);
  const made = [];
  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    await waitForEmptyQueue({ base, fetchImpl, maxMs: maxQueueWaitMs, log, signal });
    progress(Math.round((100 * i) / (list.length + 1)), `${p.label} (${i + 1} of ${list.length})`);
    const graph = panelGraph({ faceName, prompt: p.prompt, seed: seed + i, prefix: `sheet_${tag}_${p.id}`, steps });
    const r = await fetchImpl(base + '/prompt', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: graph, client_id: 'mc-character-sheet' }) });
    const body = await r.json().catch(() => ({}));
    if (!r.ok || !body.prompt_id) throw new Error(`ComfyUI refused the ${p.label} panel: ${JSON.stringify(body.node_errors || body.error || body).slice(0, 400)}`);
    log(`${p.label}: queued ${body.prompt_id}`);
    const entry = await waitForPrompt(body.prompt_id, { base, fetchImpl, stallMs: 20 * 60000, workflow: graph, shouldStop: () => !!(signal && signal.aborted) });
    const file = outputFiles(entry, path.join(comfyRoot, 'output'))[0];
    if (!file || !fs.existsSync(file)) throw new Error(`The ${p.label} panel produced no image.`);
    const rel = relOf(`${stamp}-${p.id}.png`);
    fs.copyFileSync(file, path.join(root, rel));
    made.push({ id: p.id, label: p.label, rel, abs: path.join(root, rel), promptId: body.prompt_id, seconds: Math.round((Date.now() - t0) / 1000) });
    log(`${p.label}: saved ${rel}`);
  }
  progress(Math.round((100 * list.length) / (list.length + 1)), 'Laying out the sheet');
  const sheetRel = relOf(`${stamp}-sheet.png`);
  const title = `${kit ? kit.name : name || 'Character'}: character sheet`;
  await composeSheet({ python, script: composeScript, panels: made.map((m) => m.abs), labels: made.map((m) => m.label), title, out: path.join(root, sheetRel) });
  let savedKit = null;
  if (kit) savedKit = kits.setSheet(kitId, { sheet: sheetRel, panels: made.map((m) => m.rel), from: path.relative(kit.folder, kitFace).replace(/\\/g, '/'), model: MODEL.label, at: new Date().toISOString(), check: null, outfits: outfits || kit.outfits || DEFAULT_OUTFITS }).kit;
  progress(100, 'Sheet saved');
  return { ok: true, sheet: path.join(root, sheetRel), panels: made, seconds: Math.round((Date.now() - t0) / 1000), model: MODEL.label, kit: savedKit };
}

module.exports = { makeCharacterSheet, panelGraph, panelsFor, waitForEmptyQueue, outputFiles, MODEL, DEFAULT_OUTFITS, NEGATIVE };
