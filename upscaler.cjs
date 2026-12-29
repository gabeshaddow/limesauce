// upscaler.cjs: image and video upscaling in the local ComfyUI (hardening Phase 3).
//
// Two paths, both for images and video:
//   - draft:   a 4x Real-ESRGAN model (BSD-3-Clause) through ComfyUI's core ImageUpscaleWithModel, which
//              tiles each frame by itself. Seconds per image, a few minutes per short video.
//   - quality: SeedVR2 (Apache-2.0, ByteDance Seed) 7B, 7B sharp or 3B through the installed
//              ComfyUI-SeedVR2_VideoUpscaler nodes, with tiled VAE encode and decode.
// Video is cut into chunks of frames (one ComfyUI prompt per chunk), so a 4K target fits in VRAM and in RAM
// whatever the length. SeedVR2 sees each chunk as one temporal batch; neighbouring chunks share a few frames
// that are crossfaded, so there is no jump where two chunks meet. The frames are joined with ffmpeg and the
// source audio is copied back.
//
// Every run is a jobs-core engine job (kinds upscale:draft, upscale:7b, upscale:3b), so it waits in the one
// GPU queue of Phase 6: priorities, VRAM admission from config/vram-estimates.json, the 27B freed only
// through llm-guard's guarded unload, Cancel, and Resume after a crash (finished chunks are kept).
// This module keeps the panel's own records (dataDir/upscaler-jobs.json) for the Upscale page.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync, spawn, execFile } = require('node:child_process');
const { rifeNode } = require('./media-kit.cjs');
const { frameSideArgs, parseFrameTurn } = require('./shrink-filters.cjs');

const MODELS = {
  flashvsr: { file: 'turbo_dit_plus.safetensors', dir: 'FlashVSR', path: 'fast-video', kind: 'upscale:flashvsr', label: 'FlashVSR+ Turbo (fast video)', licence: 'Apache-2.0' },
  '7b': { file: 'seedvr2_ema_7b_fp16.safetensors', dir: 'SEEDVR2', path: 'quality', kind: 'upscale:7b', label: 'SeedVR2 7B (best quality)', licence: 'Apache-2.0' },
  '7b-sharp': { file: 'seedvr2_ema_7b_sharp_fp16.safetensors', dir: 'SEEDVR2', path: 'quality', kind: 'upscale:7b', label: 'SeedVR2 7B sharp (more detail)', licence: 'Apache-2.0' },
  '3b': { file: 'seedvr2_ema_3b_fp16.safetensors', dir: 'SEEDVR2', path: 'quality', kind: 'upscale:3b', label: 'SeedVR2 3B (faster)', licence: 'Apache-2.0' },
  esrgan: { file: 'RealESRGAN_x4plus.pth', dir: 'upscale_models', path: 'draft', kind: 'upscale:draft', label: 'Real-ESRGAN 4x (draft)', licence: 'BSD-3-Clause' },
  'esrgan-fast': { file: 'realesr-general-x4v3.pth', dir: 'upscale_models', path: 'draft', kind: 'upscale:draft', label: 'Real-ESRGAN general 4x (fastest draft)', licence: 'BSD-3-Clause' },
};
const VAE_FILE = 'ema_vae_fp16.safetensors';
const KINDS = ['upscale:draft', 'upscale:7b', 'upscale:3b', 'upscale:flashvsr'];
const FLASH = Object.freeze({ revision: '153cf03343a116c85aee40d291125921cc33935a', modelRevision: '46b79520946ac67dec94d1566490690953c7debc', attention: 'triton_block_sparse', temporal: '4', scale: 4, patch: 'mc-cancel-progress-v1' });
const FLASH_FILES = ['turbo_dit_plus.safetensors', 'lq_proj_in_plus_turbo.safetensors', 'TCDecoder_plus.ckpt', 'posi_prompt_plus.pth'];
const FLASH_NODES = ['FlashVSR_SM_Model', 'FlashVSR_SM_KSampler', 'FlashVSR_SM_Vae', 'FlashVSR_SM_Decoder'];
const IMAGE_EXT = /\.(png|jpe?g|webp|bmp|tiff?)$/i;
const VIDEO_EXT = /\.(mp4|mov|webm|mkv|avi|m4v)$/i;
const LIMITS = { imageLongEdge: 8192, videoShortEdge: 2160 };
// Chunk sizes. Quality: new frames per chunk + shared frames; step + overlap is 4n+1 so one chunk is one
// SeedVR2 batch. Chosen by output pixels per frame so a 2160p chunk fits the 22 GB VRAM slot (measured, see
// docs/evolve/PHASE-3-UPSCALE.md). Draft: per frame, so no overlap; the frame count keeps the 4x
// intermediate under about 3 GB of RAM.
const QUALITY_CHUNKS = [
  { maxPixels: 2.2e6, step: 29, overlap: 4 },   // up to 1080p
  { maxPixels: 3.8e6, step: 17, overlap: 4 },   // up to 1440p
  { maxPixels: Infinity, step: 9, overlap: 4 }, // up to 2160p
];
// Speed for the estimate shown before a run, per model: seconds per output megapixel per frame, a fixed
// start cost per ComfyUI prompt (model load); for video, the join costs about 2.5 s per crossfaded frame
// (two 4K PNGs through ffmpeg) plus the encode.
// Measured on the RTX 5090 on 2026-10-25 (PHASE-3-UPSCALE.md section 4).
const SPEED = {
  esrgan: { perMp: 0.23, perPrompt: 3 },
  'esrgan-fast': { perMp: 0.11, perPrompt: 3 },
  '7b': { perMp: 0.51, perPrompt: 25 },
  '7b-sharp': { perMp: 0.51, perPrompt: 25 },
  '3b': { perMp: 0.35, perPrompt: 12 },
};
const FINISH_PER_MP = 0.01; const BLEND_SEC = 2.5;

// Keep skin texture (the default) vs Max sharp (the raw model output). SeedVR2 and Real-ESRGAN smooth fine
// skin texture (pores, fine hair) into a waxy surface and add a little edge overshoot. Keep texture swaps
// `amount` of the result's high frequencies for the source's own (the source scaled up with Lanczos), in
// one ffmpeg step: out = U + amount * ((S - blur S) - (U - blur U)). The blur radius is `sigmaSrc` source
// pixels, so the band is the detail the source really has. `grain` adds light luma film grain on top
// (ffmpeg noise strength, 0 = none). Measured on a character face and a photo portrait, PHASE-3-UPSCALE.md
// section 6. The same filter makes the image result, the video result and the slider's after picture.
const TEXTURE = { keep: { amount: 0.5, sigmaSrc: 1.0, grain: 0 } };
const textureOf = (t) => (t === 'max' ? 'max' : 'keep');

/** Pure: the ffmpeg filter_complex for Keep texture. Input 0 = the upscale (outW x outH), input 1 = the
 *  source. factor = output short edge / source short edge. Output label [tex]. */
function textureFilter({ outW, outH, factor, amount = TEXTURE.keep.amount, sigmaSrc = TEXTURE.keep.sigmaSrc, grain = TEXTURE.keep.grain, video = false }) {
  const k = Math.max(0, Math.min(1, Number(amount) || 0));
  const sigma = Math.max(0.5, (Number(factor) || 2) * (Number(sigmaSrc) || 1)).toFixed(2);
  const w = [(1 - k).toFixed(4), k.toFixed(4), k.toFixed(4), (-k).toFixed(4)].join(' ');
  const g = Math.max(0, Math.round(Number(grain) || 0));
  return `[0:v]setpts=PTS-STARTPTS,format=gbrp,split[u0][u1];[u1]gblur=sigma=${sigma}[ub];`
    + `[1:v]setpts=PTS-STARTPTS,scale=${outW}:${outH}:flags=lanczos,format=gbrp,split[s0][s1];[s1]gblur=sigma=${sigma}[sb];`
    + `[u0][s0][ub][sb]mix=inputs=4:weights='${w}':duration=first`
    + (g ? `,format=yuv444p,noise=c0s=${g}:c0f=${video ? 't+u' : 'u'}` : '')
    + '[tex]';
}

const even = (n) => { n = Math.max(2, Math.round(n)); return n % 2 ? n - 1 : n; };
const batchOf = (n) => { n = Math.max(1, Math.min(129, Math.round(Number(n) || 5))); return 1 + 4 * Math.ceil((n - 1) / 4); };
const mediaOf = (file) => (IMAGE_EXT.test(String(file)) ? 'image' : VIDEO_EXT.test(String(file)) ? 'video' : null);
const modelKey = (k) => (MODELS[k] ? k : '7b');
const clamp01 = (v) => Math.max(0, Math.min(1, Number(v) || 0));
const fname = (i, w = 5) => 'f' + String(i).padStart(w, '0') + '.png';

/** Pure: output size. opts: { w, h, media, scale (2|4), resolution (short edge) }. */
function planTarget({ w, h, media = 'image', scale = null, resolution = null }) {
  const short = Math.min(w, h);
  let target = Number(resolution) > 0 ? Number(resolution) : Math.round(short * (Number(scale) || 2));
  if (media === 'video') target = Math.min(target, LIMITS.videoShortEdge);
  let outW = w * target / short, outH = h * target / short;
  const long = Math.max(outW, outH);
  if (long > LIMITS.imageLongEdge) { outW = outW * LIMITS.imageLongEdge / long; outH = outH * LIMITS.imageLongEdge / long; }
  outW = even(outW); outH = even(outH);
  return { outW, outH, shortEdge: Math.min(outW, outH), factor: Math.round(Math.min(outW, outH) / short * 100) / 100 };
}

/** Pure: chunks for a video of `frames` frames. Chunk k loads [start, start+len); its first `blend` frames
 *  are shared with the end of chunk k-1 and are crossfaded. */
function planChunks({ frames, step, overlap = 0 }) {
  const out = [];
  step = Math.max(1, Math.floor(step));
  for (let k = 0, s0 = 0; s0 < frames; k++, s0 += step) {
    const start = k === 0 ? 0 : Math.max(0, s0 - overlap);
    const end = Math.min(frames, s0 + step);
    out.push({ index: k, start, len: end - start, blend: s0 - start });
  }
  return out;
}

const longestOf = (chunks) => chunks.reduce((a, c) => Math.max(a, c.len), 1);

function chunkRule(pathName, outW, outH, w, h) {
  if (pathName === 'fast-video') return { step: outW * outH > 3.8e6 ? 13 : 29, overlap: 4 };
  if (pathName === 'quality') return QUALITY_CHUNKS.find((c) => outW * outH <= c.maxPixels);
  // draft: 4x intermediate of the source, float32 RGB, about 3 GB per chunk
  const per = 16 * w * h * 3 * 4;
  return { step: Math.max(1, Math.min(48, Math.floor(3e9 / per))), overlap: 0 };
}

/** Under this much free graphics memory (MiB) every SeedVR2 picture keeps most of the model in RAM. */
const SMALL_CARD_MB = 14000;
/** From this much on, a SeedVR2 picture runs whole on the card, and the measured numbers of config/vram-estimates.json are asked for as they are. */
const BIG_CARD_MB = 26000;

/** Pure: how many SeedVR2 blocks stay in RAM. Video and big pictures always keep most of them there (see buildWorkflow). */
function swapFor({ model, media, outW, outH, freeMb }) {
  const is3b = MODELS[modelKey(model)].file.includes('_3b_');
  const big = media === 'video' || outW * outH > 4.5e6;
  return big || freeMb < SMALL_CARD_MB ? (is3b ? 28 : 32) : freeMb < BIG_CARD_MB ? (is3b ? 16 : 20) : 0;
}

/**
 * Pure: the graphics memory (GB) one job asks the queue for. len = frames in its longest chunk, totalMb = the card's size.
 * A big card, or one whose size is not known, gets the measured number. On a smaller card the number follows what really stays on
 * the card after block swap, and is never more than the measured one. null when there is no estimate.
 */
function needFor({ model, media, outW, outH, len = 1, totalMb = null, estimates }) {
  const key = modelKey(model), m = MODELS[key], mp = outW * outH / 1e6;
  const est = estimates && estimates.resolve ? estimates.resolve(m.kind, 'upscale') : null;
  if (!est) return null;
  // SeedVR2 7B: 25 GB is the measured peak for 2160p video. A picture up to 2048x2048 peaked at 18.4 GB.
  const full = key === '7b' && media === 'image' && outW * outH <= 2048 * 2048 ? Math.min(est.gb, 19) : est.gb;
  if (!(totalMb > 0) || totalMb >= BIG_CARD_MB) return full;
  if (m.path === 'quality' && est.weightsGb) {
    const packed = media === 'video' ? 1 + (batchOf(len) - 1) / 4 : 1; // SeedVR2 packs 4 frames into one after the first
    const gb = est.weightsGb * (1 - swapFor({ model: key, media, outW, outH, freeMb: totalMb }) / est.blocks) + est.perMpGb * mp * packed;
    return Math.min(full, Math.max(est.leastGb || 0, Math.ceil(gb * 10) / 10));
  }
  if (est.smallGb && mp <= est.smallMaxMp && tooBig(full, totalMb, estimates)) return Math.min(full, est.smallGb);
  return full;
}
/** Windows and what is on the screen always hold some of a card (GB). A job that only fits an empty card would wait for ever too. */
const SCREEN_GB = 0.5;
/** Pure: plain words when this can never start on this card, because the queue also keeps some memory free; else null. */
function tooBig(gb, totalMb, estimates) {
  const want = gb + (estimates && estimates.marginGb != null ? estimates.marginGb : 1.5) + SCREEN_GB;
  if (gb == null || !(totalMb > 0) || want * 1024 <= totalMb) return null;
  return `Your graphics card is too small for this. It has ${Math.round(totalMb / 1024)} GB of memory, and this needs a card with about ${Math.ceil(want)} GB.`;
}

/** The size of the graphics card in MiB from nvidia-smi, the first card as in llm-guard's nvidiaUsed; null when it cannot be read. */
function readVramTotal(bin = 'nvidia-smi') {
  return new Promise((resolve) => execFile(bin, ['--query-gpu=memory.total', '--format=csv,noheader,nounits'], { windowsHide: true, timeout: 20000 }, (e, out) => resolve(e ? null : Number(String(out).trim().split(/\r?\n/)[0]) || null)));
}

/** Pure: one ComfyUI prompt. o: { model, media, input (abs path), start, len, outW, outH, seed, prefix, vram } */
/** RIFE parts over n frames: chunks of up to `size` that share one frame. expect = frames RIFE returns,
 *  drop = leading frames to discard (the shared one, already written by the previous part). */
function planRife(frames, mult = 2, size = 64) {
  const parts = [];
  if (frames < 2) return parts;
  for (let start = 0; start < frames - 1; start += size - 1) {
    const len = Math.min(size, frames - start);
    parts.push({ start, len, expect: (len - 1) * mult + 1, drop: start === 0 ? 0 : 1 });
  }
  return parts;
}
/** '30000/1001' times 2 is '60000/1001'. */
function scaleRate(rate, mult) { const [a, b] = String(rate || '30/1').split('/').map(Number); return `${Math.round((a || 30) * mult)}/${b || 1}`; }

function buildWorkflow(o) {
  const m = MODELS[modelKey(o.model)];
  if (m.path === 'fast-video' && o.media !== 'video') throw new Error('Quick video is only for videos. Choose Quick or Best quality for a picture.');
  const wf = {};
  if (o.media === 'video') {
    wf['1'] = { class_type: 'VHS_LoadVideoPath', inputs: { video: String(o.input), force_rate: 0, custom_width: 0, custom_height: 0, frame_load_cap: o.len, skip_first_frames: o.start || 0, select_every_nth: 1 } };
  } else {
    wf['1'] = { class_type: 'VHS_LoadImagePath', inputs: { image: String(o.input), custom_width: 0, custom_height: 0 } };
  }
  if (m.path === 'fast-video') {
    // Native 4x on a 128-aligned grid, then resize to the requested size. Resize the whole source,
    // never the integration's center crop: off-grid portrait/landscape edges must not disappear.
    const gridW = Math.max(512, Math.ceil(o.outW / 128) * 128), gridH = Math.max(512, Math.ceil(o.outH / 128) * 128);
    wf['2'] = { class_type: 'FlashVSR_SM_Model', inputs: { dit: FLASH_FILES[0], proj_pt: FLASH_FILES[1], emb_pt: FLASH_FILES[3], version: 'plus_turbo', tiny_long: false, offload: true, plus_temporal: FLASH.temporal, plus_attn: FLASH.attention } };
    wf['3'] = { class_type: 'FlashVSR_SM_KSampler', inputs: { model: ['2', 0], image: ['1', 0], width: gridW / 4, height: gridH / 4, seed: Math.max(0, Math.floor(Number(o.seed ?? 42))) % 2147483647, scale: FLASH.scale, kv_ratio: 3.5, local_range: 11, steps: 1, cfg: 1, sparse_ratio: 2 } };
    wf['6'] = { class_type: 'FlashVSR_SM_Vae', inputs: { vae: 'none', tcd_encoder: FLASH_FILES[2], lite_vae: 'none' } };
    wf['4'] = { class_type: 'FlashVSR_SM_Decoder', inputs: { vae: ['6', 0], latent: ['3', 0], full_tiled: false, color_fix: true, fix_method: 'wavelet' } };
    wf['5'] = { class_type: 'ImageScale', inputs: { image: ['4', 0], upscale_method: 'lanczos', width: o.outW, height: o.outH, crop: 'disabled' } };
  } else if (m.path === 'draft') {
    wf['2'] = { class_type: 'UpscaleModelLoader', inputs: { model_name: m.file } };
    wf['3'] = { class_type: 'ImageUpscaleWithModel', inputs: { upscale_model: ['2', 0], image: ['1', 0] } };
    wf['4'] = { class_type: 'ImageScale', inputs: { image: ['3', 0], upscale_method: 'lanczos', width: o.outW, height: o.outH, crop: 'disabled' } };
  } else {
    // Block swap: SeedVR2 is a one-step model, so each block crosses PCIe once per chunk (about a second
    // for the whole 7B). Video and big images keep most blocks in RAM, which leaves the card for the
    // activations: a 13-frame 2160p chunk with every 7B block on the GPU spilled 6.8 GB into shared
    // memory and ran 4x slower (measured, PHASE-3-UPSCALE.md). Small images keep every block on the GPU
    // when the card has room. A small card keeps most blocks in RAM for them too, and so does a card whose size
    // or use could not be read: slower, but it does not run out of memory.
    const freeMb = o.vram && o.vram.freeMb != null ? o.vram.freeMb : 0;
    const swap = swapFor({ model: o.model, media: o.media, outW: o.outW, outH: o.outH, freeMb });
    wf['2'] = { class_type: 'SeedVR2LoadDiTModel', inputs: { model: m.file, device: 'cuda:0', blocks_to_swap: swap, swap_io_components: false, offload_device: swap ? 'cpu' : 'none', cache_model: false, attention_mode: 'sdpa' } };
    const tiled = o.outW * o.outH > 1.0e6;
    wf['3'] = { class_type: 'SeedVR2LoadVAEModel', inputs: { model: VAE_FILE, device: 'cuda:0', encode_tiled: tiled, encode_tile_size: 1024, encode_tile_overlap: 128, decode_tiled: tiled, decode_tile_size: 1024, decode_tile_overlap: 128, tile_debug: 'false', offload_device: 'cpu', cache_model: false } };
    const batch = o.media === 'video' ? batchOf(o.len) : 1;
    wf['4'] = { class_type: 'SeedVR2VideoUpscaler', inputs: {
      image: ['1', 0], dit: ['2', 0], vae: ['3', 0],
      seed: o.seed == null ? 42 : Math.max(0, Math.floor(Number(o.seed))),
      resolution: Math.min(o.outW, o.outH), max_resolution: Math.max(o.outW, o.outH),
      batch_size: batch, uniform_batch_size: false, color_correction: 'lab',
      // Noise settings stay 0 by default: measured on faces, they blur fine detail instead of bringing
      // texture back (PHASE-3-UPSCALE.md section 6). Kept as options for tests and proofs.
      temporal_overlap: 0, prepend_frames: 0, input_noise_scale: clamp01(o.inputNoise), latent_noise_scale: clamp01(o.latentNoise), offload_device: 'cpu', enable_debug: false,
    } };
    // SeedVR2 rounds to its own grid; make the size exact.
    wf['5'] = { class_type: 'ImageScale', inputs: { image: ['4', 0], upscale_method: 'lanczos', width: o.outW, height: o.outH, crop: 'center' } };
  }
  const last = m.path === 'draft' ? '4' : '5';
  wf['9'] = { class_type: 'SaveImage', inputs: { images: [last, 0], filename_prefix: o.prefix } };
  return wf;
}

/** ffprobe one file. Returns { media, w, h, turned, fps, rate, frames, duration, audio } or throws. w and h are the upright size; turned = stored on its side. */
function probeMedia(ffprobe, file) {
  const r = spawnSync(ffprobe, ['-v', 'error', '-show_entries', 'stream=codec_type,width,height,avg_frame_rate,nb_frames', '-show_entries', 'format=duration', '-of', 'json', file], { encoding: 'utf8', timeout: 30000 });
  if (r.status !== 0) throw new Error('ffprobe failed: ' + String(r.stderr || '').slice(-200));
  const j = JSON.parse(r.stdout || '{}');
  const v = (j.streams || []).find((s) => s.codec_type === 'video' && s.width);
  if (!v) throw new Error('No picture found in the file.');
  const media = mediaOf(file) || 'video';
  const rate = String(v.avg_frame_rate || '30/1');
  const [a, b] = rate.split('/').map(Number);
  const fps = a && (b || 1) ? Math.round(a / (b || 1) * 1000) / 1000 : 30;
  const duration = Number(j.format && j.format.duration) || 0;
  const frames = media === 'image' ? 1 : (Number(v.nb_frames) || Math.round(duration * fps));
  // Phones store upright shots on their side with a note to turn them; ffprobe's width and height ignore that note.
  const side = spawnSync(ffprobe, frameSideArgs(file), { encoding: 'utf8', timeout: 30000 });
  const turned = Math.abs(parseFrameTurn(side.stdout)) % 180 === 90;
  return { media, w: turned ? v.height : v.width, h: turned ? v.width : v.height, turned, fps, rate: rate === '0/0' ? '30/1' : rate, frames, duration: media === 'image' ? 0 : duration, audio: (j.streams || []).some((s) => s.codec_type === 'audio') };
}
const probeVideo = probeMedia; // older callers

/** Estimate shown before a run: VRAM (from config/vram-estimates.json; for a small card what this job asks for there) and time. */
function estimate({ probe, model, scale, resolution, estimates = null, totalMb = null }) {
  const key = modelKey(model); const m = MODELS[key];
  if (m.path === 'fast-video' && probe.media !== 'video') throw new Error('Quick video is only for videos. Choose Quick or Best quality for a picture.');
  const t = planTarget({ w: probe.w, h: probe.h, media: probe.media, scale, resolution });
  const est = estimates && estimates.resolve ? estimates.resolve(m.kind, 'upscale') : null;
  const sp = SPEED[key];
  const frames = probe.media === 'video' ? probe.frames : 1;
  let prompts = 1; let loaded = frames; let blended = 0; let longest = 1;
  if (probe.media === 'video') { const r = chunkRule(m.path, t.outW, t.outH, probe.w, probe.h); const c = planChunks({ frames, step: r.step, overlap: r.overlap }); prompts = c.length; loaded = c.reduce((a, x) => a + x.len, 0); blended = c.reduce((a, x) => a + x.blend, 0); longest = longestOf(c); }
  const mp = t.outW * t.outH / 1e6;
  const seconds = sp ? Math.round(sp.perPrompt * prompts + sp.perMp * mp * loaded + (probe.media === 'video' ? FINISH_PER_MP * mp * frames + BLEND_SEC * blended : 0)) : null;
  const vramGb = est && totalMb > 0 && totalMb < BIG_CARD_MB ? needFor({ model: key, media: probe.media, ...t, len: longest, totalMb, estimates }) : est ? est.gb : null;
  return { ...t, vramGb, seconds, prompts, path: m.path, kind: m.kind, unmeasured: !sp };
}

function loadJobs(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return []; } }
function saveJobs(file, list) { fs.mkdirSync(path.dirname(file), { recursive: true }); const tmp = file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(list, null, 2)); fs.renameSync(tmp, file); }
function run(bin, args, { timeoutMs = 3600000 } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { windowsHide: true });
    let err = '';
    const t = setTimeout(() => { try { p.kill(); } catch {} }, timeoutMs);
    p.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
    p.on('error', (e) => { clearTimeout(t); reject(e); });
    p.on('close', (code) => { clearTimeout(t); code === 0 ? resolve() : reject(new Error(`${path.basename(bin)} exited ${code}: ${err.slice(-600)}`)); });
  });
}

/**
 * createUpscaler({ dataDir, comfyRoot, ffmpeg, ffprobe, comfy, core, estimates, vramUsed, cancelPrompt, onChange })
 *   comfy: { submit(wf), wait(promptId, {isCancelled, onTick}) } (media-kit createComfyClient)
 *   vramTotal: () => the card's size in MiB, or null when unknown (then the card counts as small).
 *   core: a jobs-core instance (Mission Control's, so the GPU queue is shared); an in-memory one when absent.
 */
function createUpscaler({ dataDir, comfyRoot, ffmpeg, ffprobe, comfy, core = null, estimates = null, vramUsed = null, vramTotal = null, cancelPrompt = null, comfyFree = null, flashInfo = async () => { const r = await fetch(require('./comfy-address.cjs').BASE + '/object_info', { signal: AbortSignal.timeout(10000) }); if (!r.ok) throw new Error('ComfyUI object_info unavailable'); return r.json(); }, onChange = () => {}, now = () => Date.now() } = {}) {
  if (!comfy || typeof comfy.submit !== 'function') throw new Error('upscaler: a comfy client with submit/wait is required');
  const jobsFile = path.join(dataDir, 'upscaler-jobs.json');
  const outDir = path.join(dataDir, 'upscaler');
  const workRoot = path.join(outDir, '_work');
  fs.mkdirSync(outDir, { recursive: true });
  if (!estimates) { try { estimates = require('./jobs-core.cjs').loadVramEstimates(); } catch { estimates = null; } }
  if (!core) { const { createJobsCore } = require('./jobs-core.cjs'); core = createJobsCore({ estimates }); }
  const comfyOut = path.join(comfyRoot, 'output');
  const live = new Map(); // record id -> { promptId }
  const leaving = new Map(); // engine job id -> record id: removed while its cancelled run was still ending

  /** Delete one job's work folder. Only a real folder directly inside our own _work: a link, or a base that leads elsewhere, is left alone. */
  function cleanWork(id) {
    try {
      const dir = path.resolve(workRoot, id);
      if (path.dirname(dir) !== path.resolve(workRoot) || path.basename(dir) !== id) return;
      if (!fs.lstatSync(dir).isDirectory() || fs.realpathSync(dir) !== path.join(fs.realpathSync(outDir), '_work', id)) return;
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    } catch { /* nothing there, or a file is still open */ }
  }

  const emit = () => { try { onChange(list()); } catch {} };
  function list() { return loadJobs(jobsFile).sort((a, b) => b.ts - a.ts); }
  function get(id) { return loadJobs(jobsFile).find((j) => j.id === id) || null; }
  function patch(id, p) {
    const jobs = loadJobs(jobsFile); const j = jobs.find((x) => x.id === id);
    if (!j) return null; Object.assign(j, p); saveJobs(jobsFile, jobs); emit(); return j;
  }
  function models() {
    const out = {};
    for (const [key, m] of Object.entries(MODELS)) out[key] = { file: m.file, label: m.label, path: m.path, licence: m.licence, installed: fs.existsSync(path.join(comfyRoot, 'models', m.dir, m.file)) };
    out.vae = { file: VAE_FILE, installed: fs.existsSync(path.join(comfyRoot, 'models', 'SEEDVR2', VAE_FILE)) };
    out.flashvsr.installed = FLASH_FILES.every(f => fs.existsSync(path.join(comfyRoot, 'models', 'FlashVSR', f)));
    return out;
  }
  function needFiles(key) {
    const m = MODELS[key];
    const f = path.join(comfyRoot, 'models', m.dir, m.file);
    if (!fs.existsSync(f)) throw Object.assign(new Error('Model not installed: ' + m.file + ' (expected in ' + path.dirname(f) + ').'), { noRetry: true });
    if (m.path === 'quality' && !fs.existsSync(path.join(comfyRoot, 'models', 'SEEDVR2', VAE_FILE))) throw Object.assign(new Error('VAE not installed: ' + VAE_FILE), { noRetry: true });
    if (m.path === 'fast-video') for (const file of FLASH_FILES) if (!fs.existsSync(path.join(comfyRoot, 'models', 'FlashVSR', file))) throw Object.assign(new Error('FlashVSR file missing: ' + file), { noRetry: true });
  }
  async function checkFlash(media, expected = FLASH) {
    if (media !== 'video') throw Object.assign(new Error('Quick video is only for videos. Choose Quick or Best quality for a picture.'), { noRetry: true });
    if (!require('node:util').isDeepStrictEqual(expected, FLASH)) throw Object.assign(new Error('FlashVSR replay revision/settings differ from this reviewed installation; no substitute was run.'), { noRetry: true });
    const info = await flashInfo();
    if (!FLASH_NODES.every(n => info[n])) throw Object.assign(new Error('FlashVSR nodes are not loaded in ComfyUI. Install the reviewed add-on and restart ComfyUI only when idle.'), { noRetry: true });
    const manifest = JSON.parse(fs.readFileSync(path.join(comfyRoot, 'models', 'FlashVSR', 'flashvsr-install.json'), 'utf8'));
    if (manifest.nodeRevision !== FLASH.revision || manifest.revision !== FLASH.modelRevision) throw Object.assign(new Error('FlashVSR installation revision differs from the reviewed pin.'), { noRetry: true });
    const head = fs.readFileSync(path.join(comfyRoot, 'custom_nodes', 'ComfyUI_FlashVSR', '.git', 'HEAD'), 'utf8').trim();
    if (head !== FLASH.revision) throw Object.assign(new Error('FlashVSR node checkout is no longer at the reviewed detached revision.'), { noRetry: true });
    if (manifest.patch !== FLASH.patch || !Array.isArray(manifest.patchedFiles) || manifest.patchedFiles.length !== 2) throw Object.assign(new Error('FlashVSR cooperative Cancel/progress patch is missing.'), { noRetry: true });
    for (const f of manifest.patchedFiles) {
      const base = path.join(comfyRoot, 'custom_nodes', 'ComfyUI_FlashVSR');
      const file = path.resolve(base, f.file);
      if (!file.startsWith(path.resolve(base) + path.sep) || require('node:crypto').createHash('sha256').update(fs.readFileSync(file)).digest('hex') !== f.sha256) throw Object.assign(new Error('FlashVSR local patch changed; refusing unreviewed code.'), { noRetry: true });
    }
  }

  // VRAM peak while the GPU step runs (nvidia-smi used MiB), for the record and the estimates file.
  function sampler() {
    if (!vramUsed) return { stop: async () => null };
    let peak = null; let stopped = false;
    const tick = async () => { try { const u = await vramUsed(); if (u != null && (peak == null || u > peak)) peak = u; } catch {} };
    tick(); const iv = setInterval(tick, 2000);
    return { stop: async () => { if (!stopped) { stopped = true; clearInterval(iv); await tick(); } return peak; } };
  }

  async function runPrompt(rec, wf, ctx, onPct) {
    if (ctx.signal.aborted) throw Object.assign(new Error('Cancelled.'), { cancelled: true });
    // With ComfyUI closed, sending the work starts it (comfy-start.cjs). Say so: it takes about a minute.
    const phase = (get(rec.id) || {}).phase;
    const cold = comfy.isUp ? !(await comfy.isUp()) : false;
    if (cold) patch(rec.id, { phase: 'Starting ComfyUI, about a minute' });
    const promptId = await comfy.submit(wf);
    if (cold) patch(rec.id, { phase });
    live.set(rec.id, { promptId });
    patch(rec.id, { promptId });
    try {
      return await comfy.wait(promptId, { isCancelled: () => ctx.signal.aborted, onTick: (t) => { if (t && t.pct != null) onPct(t.pct); } });
    } finally { live.delete(rec.id); }
  }
  function savedFiles(outputs) {
    const files = [];
    for (const o of Object.values(outputs || {})) for (const g of [].concat((o && o.images) || [])) {
      if (!g || !g.filename || (g.type && g.type !== 'output')) continue;
      const f = path.resolve(comfyOut, g.subfolder || '', path.basename(g.filename));
      if (f.startsWith(path.resolve(comfyOut) + path.sep)) files.push(f);
    }
    return files.sort();
  }
  const move = (src, dest) => { try { fs.renameSync(src, dest); } catch { fs.copyFileSync(src, dest); try { fs.unlinkSync(src); } catch {} } };

  // Join the chunks into one numbered frame folder. Shared frames are crossfaded: weight (j+1)/(n+1)
  // towards the later chunk. Idempotent (a marker file), because Smoother motion and Save both need it.
  async function assembleSeq(work, chunks) {
    const seq = path.join(work, 'seq'), mark = path.join(seq, 'done.json');
    if (fs.existsSync(mark)) return { seq, frames: JSON.parse(fs.readFileSync(mark, 'utf8')).frames };
    fs.rmSync(seq, { recursive: true, force: true }); fs.mkdirSync(seq);
    let g = 0;
    for (const c of chunks) {
      const dir = path.join(work, 'c' + String(c.index).padStart(4, '0'));
      const n = fs.readdirSync(dir).filter((f) => f.endsWith('.png')).length;
      for (let i = 0; i < n; i++) {
        const src = path.join(dir, fname(i));
        if (i < c.blend && g - c.blend + i >= 0) {
          const w = (i + 1) / (c.blend + 1);
          const a = path.join(seq, fname(g - c.blend + i, 6)); const tmp = path.join(seq, 'blend.png');
          await run(ffmpeg, ['-y', '-v', 'error', '-i', a, '-i', src, '-filter_complex', `[0:v][1:v]blend=all_expr='A*${(1 - w).toFixed(4)}+B*${w.toFixed(4)}'`, '-frames:v', '1', tmp]);
          fs.renameSync(tmp, a);
          continue;
        }
        move(src, path.join(seq, fname(g, 6))); g++;
      }
    }
    fs.writeFileSync(mark, JSON.stringify({ frames: g }));
    return { seq, frames: g };
  }

  // ---- the engine job: plan -> upscale (GPU) -> smooth (GPU, optional RIFE) -> finish ----
  // The size of a card does not change, so it is asked for until it is known once.
  let cardMb = null;
  async function card() {
    if (cardMb == null && vramTotal) { const t = await Promise.resolve().then(vramTotal).catch(() => null); if (t > 0) cardMb = t; }
    return cardMb;
  }
  /** What this job asks the GPU queue for. One that can never start on this card is refused in plain words: in the queue it would wait forever. */
  async function askFor({ model, media, outW, outH, chunks }) {
    const totalMb = await card();
    const gb = needFor({ model, media, outW, outH, len: longestOf(chunks), totalMb, estimates });
    const no = tooBig(gb, totalMb, estimates);
    if (no) throw Object.assign(new Error(no + (MODELS[modelKey(model)].path === 'draft' ? '' : ' Choose Quick, or a smaller size.')), { noRetry: true });
    return gb;
  }
  const needGb = async (ctx, gb) => {
    const rec = get(ctx.input.recordId), plan = ctx.out('plan'); if (!rec) return gb;
    const own = await askFor({ model: rec.model, media: plan.probe.media, outW: plan.target.outW, outH: plan.target.outH, chunks: plan.chunks });
    return own == null ? gb : own;
  };
  // Only a video with Smoother motion switched on has work here. A finished picture must not wait for the GPU again.
  const smooths = (ctx) => ctx.out('plan').probe.media === 'video' && (get(ctx.input.recordId) || {}).rife > 1;
  const steps = [
    { name: 'plan', label: 'Read the file', run: async (ctx) => {
      const rec = get(ctx.input.recordId); if (!rec) throw Object.assign(new Error('The upscale record is gone.'), { noRetry: true });
      needFiles(rec.model);
      const probe = probeMedia(ffprobe, rec.source);
      if (rec.model === 'flashvsr') await checkFlash(probe.media, rec.flash || FLASH);
      const t = planTarget({ w: probe.w, h: probe.h, media: probe.media, scale: rec.scale, resolution: rec.resolution });
      let chunks = [{ index: 0, start: 0, len: 1, blend: 0 }];
      if (probe.media === 'video') { const r = chunkRule(MODELS[rec.model].path, t.outW, t.outH, probe.w, probe.h); chunks = planChunks({ frames: probe.frames, step: r.step, overlap: r.overlap }); }
      if (rec.model === 'flashvsr') {
        const replayFile = path.join(outDir, rec.id + '-workflow.json');
        fs.writeFileSync(replayFile, JSON.stringify({ flash: rec.flash, source: rec.source, seed: rec.seed, texture: rec.texture, textureOpts: rec.textureOpts, target: t, chunks: chunks.map(c => ({ ...c, workflow: buildWorkflow({ model: rec.model, media: probe.media, input: rec.source, start: c.start, len: c.len, outW: t.outW, outH: t.outH, seed: rec.seed, prefix: `cc_upscale/${rec.id}/c${String(c.index).padStart(4, '0')}` }) })) }, null, 2));
        patch(rec.id, { replayFile });
      }
      patch(rec.id, { ...probe, outW: t.outW, outH: t.outH, chunks: chunks.length, status: 'queued', phase: 'Waiting for the GPU' });
      return { probe, target: t, chunks };
    } },
    { name: 'upscale', label: 'Make it sharper', gpu: true, needGb, retries: 1, run: async (ctx) => {
      const rec = get(ctx.input.recordId); const plan = ctx.out('plan');
      const work = path.join(workRoot, rec.id); fs.mkdirSync(work, { recursive: true });
      // SeedVR2 manages its own memory and does not evict ComfyUI's idle model cache, so that cache is
      // cleared first (both paths, so the VRAM reading starts clean), only when ComfyUI's queue is empty:
      // nobody else's run is touched.
      if (comfyFree) { try { await comfyFree(); } catch {} }
      const t0 = now(); const vram0 = vramUsed ? await vramUsed().catch(() => null) : null;
      patch(rec.id, { status: 'running', phase: 'Upscaling', gpuStartedAt: t0, vramBeforeMb: vram0 });
      const smp = sampler();
      const total = await card();
      const freeMb = vram0 != null && total > 0 ? Math.max(0, total - vram0) : null;
      try {
        // ComfyUI's photo loader misreads a photo stored on its side, so it gets an upright copy (ffmpeg turns it).
        let input = rec.source;
        if (plan.probe.media === 'image' && plan.probe.turned) {
          input = path.join(work, 'source.png');
          await run(ffmpeg, ['-y', '-v', 'error', '-i', rec.source, '-frames:v', '1', input]);
        }
        for (const c of plan.chunks) {
          const dir = path.join(work, 'c' + String(c.index).padStart(4, '0'));
          if (fs.existsSync(path.join(dir, 'done.json'))) continue; // finished before a restart
          fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
          const prefix = `cc_upscale/${rec.id}/c${String(c.index).padStart(4, '0')}`;
          const wf = buildWorkflow({ model: rec.model, media: plan.probe.media, input, start: c.start, len: c.len, outW: plan.target.outW, outH: plan.target.outH, seed: rec.seed, prefix, vram: { freeMb }, inputNoise: rec.inputNoise, latentNoise: rec.latentNoise });
          fs.writeFileSync(path.join(dir, 'workflow.json'), JSON.stringify(wf, null, 2));
          const base = c.index / plan.chunks.length;
          const outputs = await runPrompt(rec, wf, ctx, (pct) => { const p = Math.round((base + pct / 100 / plan.chunks.length) * 95); ctx.progress(p, `Chunk ${c.index + 1} of ${plan.chunks.length}`); patch(rec.id, { pct: p }); });
          const files = savedFiles(outputs);
          if (!files.length) throw new Error('ComfyUI finished but saved no frames.');
          if (rec.model === 'flashvsr' && files.length !== c.len) throw new Error(`FlashVSR returned ${files.length} frames; expected ${c.len}. Refusing a retimed or truncated export.`);
          files.forEach((f, i) => move(f, path.join(dir, fname(i))));
          fs.writeFileSync(path.join(dir, 'done.json'), JSON.stringify({ frames: files.length, at: now() }));
          const p = Math.round((c.index + 1) / plan.chunks.length * 95);
          ctx.progress(p, `Chunk ${c.index + 1} of ${plan.chunks.length} done`); patch(rec.id, { pct: p });
        }
      } finally {
        const peak = await smp.stop();
        const prev = (get(rec.id) || {}).gpuMs || 0;
        patch(rec.id, { vramPeakMb: peak, gpuMs: prev + (now() - t0) });
        try { fs.rmSync(path.join(comfyOut, 'cc_upscale', rec.id), { recursive: true, force: true }); } catch {}
      }
      return { work };
    } },
    { name: 'smooth', label: 'Smoother motion', gpu: true, needsGpu: (ctx) => smooths(ctx), needGb, retries: 1, run: async (ctx) => {
      const rec = get(ctx.input.recordId); const plan = ctx.out('plan'); const up = ctx.out('upscale');
      if (!smooths(ctx)) return { skipped: true };
      const { seq, frames } = await assembleSeq(up.work, plan.chunks);
      const out = path.join(up.work, 'smooth'), mark = path.join(out, 'done.json');
      if (fs.existsSync(mark)) return { dir: out, frames: JSON.parse(fs.readFileSync(mark, 'utf8')).frames };
      fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(out, { recursive: true });
      patch(rec.id, { status: 'running', phase: 'Smoother motion (RIFE)' });
      // RIFE over the finished frames in chunks that share one frame, so memory stays flat on long clips.
      // n frames in give (n-1)*m+1 out; every chunk after the first drops its first frame (the shared one).
      const parts = planRife(frames, rec.rife);
      let g = 0;
      try {
        for (const [k, p] of parts.entries()) {
          const prefix = `cc_upscale/${rec.id}/r${String(k).padStart(4, '0')}`;
          const wf = { '1': { class_type: 'VHS_LoadImagesPath', inputs: { directory: seq, image_load_cap: p.len, skip_first_images: p.start, select_every_nth: 1 } }, '2': rifeNode(['1', 0], rec.rife), '9': { class_type: 'SaveImage', inputs: { images: ['2', 0], filename_prefix: prefix } } };
          const outputs = await runPrompt(rec, wf, ctx, (pct) => { const v = 95 + Math.round((k + pct / 100) / parts.length * 3); ctx.progress(v, `Smoother motion, part ${k + 1} of ${parts.length}`); patch(rec.id, { pct: v }); });
          const files = savedFiles(outputs);
          if (files.length !== p.expect) throw new Error(`RIFE returned ${files.length} frames; expected ${p.expect}. Refusing a retimed export.`);
          files.forEach((f, i) => { if (i < p.drop) { try { fs.rmSync(f); } catch {} return; } move(f, path.join(out, fname(g, 6))); g++; });
        }
      } finally { try { fs.rmSync(path.join(comfyOut, 'cc_upscale', rec.id), { recursive: true, force: true }); } catch {} }
      fs.writeFileSync(mark, JSON.stringify({ frames: g }));
      return { dir: out, frames: g };
    } },
    { name: 'finish', label: 'Save the result', run: async (ctx) => {
      const rec = get(ctx.input.recordId); const plan = ctx.out('plan'); const up = ctx.out('upscale');
      patch(rec.id, { phase: 'Saving', pct: 96 });
      const stem = path.basename(rec.source).replace(/\.[^.]+$/, '').replace(/[^\w.-]+/g, '_').slice(0, 60);
      const keep = textureOf(rec.texture) === 'keep';
      const tag = `${stem}-${rec.id}-${plan.target.outW}x${plan.target.outH}-${rec.model}${keep ? '' : '-maxsharp'}`;
      const tex = (video) => textureFilter({ outW: plan.target.outW, outH: plan.target.outH, factor: plan.target.factor, ...TEXTURE.keep, ...(rec.textureOpts || {}), video });
      let outFile; let beforeFile = rec.source; let afterFile;
      if (plan.probe.media === 'image') {
        outFile = path.join(outDir, tag + '.png');
        const raw = path.join(up.work, 'c0000', fname(0));
        if (keep) await run(ffmpeg, ['-y', '-v', 'error', '-i', raw, '-i', rec.source, '-filter_complex', tex(false), '-map', '[tex]', '-frames:v', '1', outFile]);
        else move(raw, outFile);
        afterFile = outFile;
      } else {
        const sm = ctx.out('smooth');
        const smooth = sm && !sm.skipped ? sm : null;
        const joined = smooth ? null : await assembleSeq(up.work, plan.chunks);
        const seq = smooth ? smooth.dir : joined.seq;
        const g = smooth ? smooth.frames : joined.frames;
        const rate = smooth ? scaleRate(plan.probe.rate, rec.rife) : plan.probe.rate;
        outFile = path.join(outDir, tag + (smooth ? '-rife' + rec.rife + 'x' : '') + '.mp4');
        // No -shortest: the source audio is about as long as its video, and -shortest dropped the last
        // frame of a 150-frame clip whose AAC track ended 5 ms early.
        // Keep texture runs in the same encode: the source is already input 1 (for its sound).
        const vmap = keep ? ['-filter_complex', tex(true), '-map', '[tex]'] : ['-map', '0:v:0'];
        await run(ffmpeg, ['-y', '-v', 'error', '-framerate', rate, '-i', path.join(seq, 'f%06d.png'), '-i', rec.source, ...vmap, '-map', '1:a?', '-c:v', 'libx264', '-crf', '16', '-preset', 'medium', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', outFile]);
        // A matching pair of stills for the before/after slider (the middle frame). The after picture is
        // read back from the finished file, so the slider shows exactly what was exported.
        const mid = Math.max(0, Math.floor(g / 2));
        beforeFile = path.join(outDir, tag + '-before.png'); afterFile = path.join(outDir, tag + '-after.png');
        await run(ffmpeg, ['-y', '-v', 'error', '-i', rec.source, '-vf', `select=eq(n\\,${smooth ? Math.floor(mid / rec.rife) : mid})`, '-frames:v', '1', beforeFile]);
        await run(ffmpeg, ['-y', '-v', 'error', '-i', outFile, '-vf', `select=eq(n\\,${mid})`, '-frames:v', '1', afterFile]);
      }
      let meta = null; try { meta = probeMedia(ffprobe, outFile); } catch {}
      try { fs.rmSync(up.work, { recursive: true, force: true }); } catch {}
      const done = patch(rec.id, { status: 'done', phase: 'Done', pct: 100, outFile, beforeFile, afterFile, outW: meta ? meta.w : plan.target.outW, outH: meta ? meta.h : plan.target.outH, outFrames: meta ? meta.frames : null, finishedAt: now(), totalMs: now() - rec.ts });
      return { outFile, outW: done && done.outW, outH: done && done.outH };
    } },
  ];
  for (const kind of KINDS) core.define(kind, { title: 'Make it sharper', priority: 'high', steps });

  // Keep the panel record in step with its engine job (cancel, errors, queue text, interrupted at restart).
  function sync(engineJobs) {
    const byId = new Map(engineJobs.filter((j) => KINDS.includes(j.kind)).map((j) => [j.id, j]));
    for (const [jobId, id] of leaving) if (['done', 'error', 'cancelled'].includes((byId.get(jobId) || {}).status)) { leaving.delete(jobId); cleanWork(id); }
    const jobs = loadJobs(jobsFile); let dirty = false;
    for (const r of jobs) {
      const ej = r.engineJobId && byId.get(r.engineJobId); if (!ej || ['done', 'cancelled'].includes(r.status)) continue; // a Cancel press is final
      let p = null;
      if (ej.status === 'cancelled' && r.status !== 'cancelled') p = { status: 'cancelled', phase: 'Cancelled', finishedAt: now() };
      else if (ej.status === 'error' && r.status !== 'error') p = { status: 'error', error: String(ej.error || 'Failed.').slice(0, 600), finishedAt: now() };
      else if (ej.status === 'interrupted' && r.status !== 'interrupted') p = { status: 'interrupted', phase: 'Stopped when LimeSauce closed. It continues by itself, or press Resume in Activity.' };
      else if (ej.status === 'waiting-gpu') { const q = (ej.queue && ej.queue.text) || 'Waiting for the GPU'; if (r.status !== 'queued' || r.phase !== q) p = { status: 'queued', phase: q }; }
      else if (ej.status === 'running' && r.status === 'interrupted') p = { status: 'running', phase: 'Upscaling' };
      if (p) { Object.assign(r, p); dirty = true; }
    }
    if (dirty) { saveJobs(jobsFile, jobs); emit(); }
  }
  if (typeof core.onChange === 'function') core.onChange(sync);

  /** Start one upscale. opts: { source, model, scale, resolution, seed, priority, origin } */
  async function start(opts = {}) {
    const src = String(opts.source || '');
    if (!src || !fs.existsSync(src)) throw new Error('File not found: ' + (src || '(none)'));
    const media = mediaOf(src); if (!media) throw new Error('Pick an image or a video file.');
    const key = modelKey(opts.model);
    if (key === 'flashvsr') await checkFlash(media, opts.flash || FLASH);
    needFiles(key);
    const probe = probeMedia(ffprobe, src);
    const t = planTarget({ w: probe.w, h: probe.h, media, scale: opts.scale, resolution: opts.resolution });
    if (t.shortEdge <= Math.min(probe.w, probe.h)) throw new Error(`The result (${t.outW}x${t.outH}) is not larger than the file (${probe.w}x${probe.h}).`);
    const chunks = media === 'video' ? (() => { const r = chunkRule(MODELS[key].path, t.outW, t.outH, probe.w, probe.h); return planChunks({ frames: probe.frames, step: r.step, overlap: r.overlap }); })() : [];
    await askFor({ model: key, media, outW: t.outW, outH: t.outH, chunks });
    const id = 'ups-' + now().toString(36) + Math.random().toString(36).slice(2, 6);
    const rec = {
      id, ts: now(), source: src, media, origin: opts.origin || null,
      w: probe.w, h: probe.h, fps: probe.fps, duration: probe.duration, frames: probe.frames, audio: probe.audio,
      model: key, path: MODELS[key].path, scale: opts.scale != null ? Number(opts.scale) : null, resolution: opts.resolution != null ? Number(opts.resolution) : null,
      outW: t.outW, outH: t.outH, seed: opts.seed != null ? Number(opts.seed) : 42,
      texture: textureOf(opts.texture), textureOpts: opts.textureOpts && typeof opts.textureOpts === 'object' ? opts.textureOpts : null,
      inputNoise: clamp01(opts.inputNoise), latentNoise: clamp01(opts.latentNoise),
      rife: media === 'video' && Number(opts.rife) === 2 ? 2 : 0,
      ...(key === 'flashvsr' ? { flash: { ...FLASH } } : {}),
      status: 'queued', pct: 0, phase: 'Waiting for the GPU', promptId: null, engineJobId: null, outFile: null, beforeFile: null, afterFile: null, error: null,
      startedAt: now(), finishedAt: null, etaSec: null, estimate: estimate({ probe, model: key, scale: opts.scale, resolution: opts.resolution, estimates, totalMb: await card() }),
    };
    const jobs = loadJobs(jobsFile); jobs.push(rec); saveJobs(jobsFile, jobs); emit();
    const r = core.start(MODELS[key].kind, { recordId: id, source: src, model: key, scale: rec.scale, resolution: rec.resolution, seed: rec.seed }, { title: 'Make it sharper: ' + path.basename(src), priority: opts.priority || 'high' });
    if (!r || !r.ok) return patch(id, { status: 'error', error: (r && r.error) || 'Could not queue the upscale.' });
    if (r.promise) r.promise.catch(() => {});
    return patch(id, { engineJobId: r.id });
  }

  /** Many files at once: each is its own job in the shared queue (ComfyUI runs one at a time, in order). */
  async function startBatch(opts = {}) {
    const out = [];
    for (const source of [].concat(opts.sources || [])) {
      try { out.push({ ok: true, job: await start({ ...opts, source, priority: opts.priority || 'normal' }) }); } catch (e) { out.push({ ok: false, source, error: String(e.message || e) }); }
    }
    return out;
  }

  async function cancel(id) {
    const rec = get(String(id));
    if (!rec) return { ok: false, error: 'No such job.' };
    if (['done', 'error', 'cancelled'].includes(rec.status)) return { ok: false, error: 'Job already ' + rec.status + '.' };
    // Only our own ComfyUI prompt: removed from the queue while pending, a targeted interrupt while running.
    const l = live.get(rec.id);
    if (l && l.promptId && cancelPrompt) { try { await cancelPrompt(l.promptId); } catch {} }
    if (rec.engineJobId) { try { core.cancel(rec.engineJobId); } catch {} }
    patch(rec.id, { status: 'cancelled', phase: 'Cancelled', finishedAt: now() });
    return { ok: true };
  }

  function remove(id) {
    const rec = get(String(id));
    if (rec && ['queued', 'running'].includes(rec.status)) return { ok: false, error: 'Cancel it first.' };
    saveJobs(jobsFile, loadJobs(jobsFile).filter((j) => j.id !== String(id)));
    const engineJob = rec && rec.engineJobId && core.get ? core.get(rec.engineJobId) : null;
    let gone = null;
    try { if (rec && rec.engineJobId && core.remove) gone = core.remove(rec.engineJobId); } catch {}
    // A cancelled run can need a moment to end and still writes there: its folder goes when the run has ended.
    if (rec && engineJob && gone && !gone.ok) leaving.set(rec.engineJobId, rec.id);
    else if (rec) cleanWork(String(rec.id));
    emit();
    return { ok: true };
  }

  /** After a restart: records whose engine job is gone (an older version ran them) are marked stopped. */
  function resume() {
    const ids = new Set((core.list ? core.list({ limit: 500 }) : []).map((j) => j.id));
    const jobs = loadJobs(jobsFile); let dirty = false;
    for (const r of jobs) if (['queued', 'running'].includes(r.status) && (!r.engineJobId || !ids.has(r.engineJobId))) { r.status = 'error'; r.error = 'LimeSauce closed while an older version ran this. Start it again.'; dirty = true; }
    if (dirty) saveJobs(jobsFile, jobs);
    if (core.list) sync(core.list({ limit: 500 }));
  }

  /** totalMb: the card's size from card(), so a small card shows what the job asks for there. */
  function estimateFor(o = {}, totalMb = cardMb) {
    const probe = probeMedia(ffprobe, String(o.source || ''));
    return { ok: true, probe, ...estimate({ probe, model: o.model, scale: o.scale, resolution: o.resolution, estimates, totalMb }) };
  }

  return { list, get, start, startBatch, cancel, remove, models, resume, card, estimate: estimateFor, probe: (f) => probeMedia(ffprobe, f), outDir, jobsFile, core };
}

/** Clear ComfyUI's idle model cache, only when its queue is empty (never touches someone else's run). */
async function comfyIdleFree({ base = require('./comfy-address.cjs').BASE, fetchImpl = globalThis.fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const r = await fetchImpl(base + '/queue', { signal: AbortSignal.timeout(5000) });
  const q = await r.json();
  if ((q.queue_running || []).length || (q.queue_pending || []).length) return { freed: false, reason: 'ComfyUI is busy' };
  await fetchImpl(base + '/free', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ unload_models: true, free_memory: true }), signal: AbortSignal.timeout(10000) });
  await sleep(3000);
  return { freed: true };
}

module.exports = { createUpscaler, readVramTotal, needFor, tooBig, swapFor, planRife, scaleRate, comfyIdleFree, buildWorkflow, textureFilter, textureOf, TEXTURE, planTarget, planChunks, chunkRule, probeMedia, probeVideo, estimate, mediaOf, batchOf, MODELS, VAE_FILE, KINDS, QUALITY_CHUNKS, SPEED, LIMITS, FLASH, FLASH_FILES, FLASH_NODES };
