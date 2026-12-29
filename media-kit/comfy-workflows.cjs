'use strict';
// media-kit: ComfyUI workflow builders (API format), the RIFE node, the offline workflow check and loop engine detection.
const fs = require('node:fs');
const { STILL_NEGATIVE, ANIMATE_NEGATIVE } = require('./constants.cjs');
const { VISION_QUESTION } = require('./vision.cjs');

// ---------- ComfyUI workflow builders (API format) ----------
const COMFY_CLIENT_ID = 'commandcenter-studio'; // same id the progress bridge listens with
const WAN22_FILES = {
  high: 'wan2.2_i2v_high_noise_14B_fp8_scaled.safetensors', low: 'wan2.2_i2v_low_noise_14B_fp8_scaled.safetensors',
  highLora: 'wan2.2_i2v_lightx2v_4steps_lora_v1_high_noise.safetensors', lowLora: 'wan2.2_i2v_lightx2v_4steps_lora_v1_low_noise.safetensors',
};
const WF = {
  stills({ ckpt, prompt, negative = STILL_NEGATIVE, width = 912, height = 512, batch = 4, seed = 1, steps = 30, cfg = 6, prefix = 'Fireplace/still' }) {
    return {
      '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: ckpt } },
      '2': { class_type: 'CLIPTextEncode', inputs: { text: prompt, clip: ['1', 1] } },
      '3': { class_type: 'CLIPTextEncode', inputs: { text: negative, clip: ['1', 1] } },
      '4': { class_type: 'EmptyLatentImage', inputs: { width, height, batch_size: batch } },
      '5': { class_type: 'KSampler', inputs: { seed, steps, cfg, sampler_name: 'dpmpp_2m', scheduler: 'karras', denoise: 1, model: ['1', 0], positive: ['2', 0], negative: ['3', 0], latent_image: ['4', 0] } },
      '6': { class_type: 'VAEDecode', inputs: { samples: ['5', 0], vae: ['1', 2] } },
      '7': { class_type: 'SaveImage', inputs: { filename_prefix: prefix, images: ['6', 0] } },
    };
  },
  vision({ image, question = VISION_QUESTION, clipName = 'qwen3vl_4b_fp8_scaled.safetensors', clipType = 'krea2', maxLength = 300 }) {
    return {
      '1': { class_type: 'CLIPLoader', inputs: { clip_name: clipName, type: clipType, device: 'default' } },
      '2': { class_type: 'LoadImage', inputs: { image } },
      '3': { class_type: 'TextGenerate', inputs: { clip: ['1', 0], prompt: question, max_length: maxLength, sampling_mode: 'off', image: ['2', 0] } },
      '4': { class_type: 'PreviewAny', inputs: { source: ['3', 0] } },
    };
  },
  seedvr2({ input, resolution, batchSize = 1, dit = 'seedvr2_ema_7b_fp16.safetensors', vae = 'ema_vae_fp16.safetensors', seed = 42, prefix, video = false, rife = 0, fps = 30, dropLast = 0 }) {
    const wf = {};
    wf['1'] = video
      ? { class_type: 'VHS_LoadVideoPath', inputs: { video: input, force_rate: 0, custom_width: 0, custom_height: 0, frame_load_cap: 0, skip_first_frames: 0, select_every_nth: 1 } }
      : { class_type: 'LoadImage', inputs: { image: input } };
    wf['2'] = { class_type: 'SeedVR2LoadDiTModel', inputs: { model: dit, device: 'cuda:0', blocks_to_swap: 36, swap_io_components: true, offload_device: 'cpu' } };
    wf['3'] = { class_type: 'SeedVR2LoadVAEModel', inputs: { model: vae, device: 'cuda:0', encode_tiled: true, decode_tiled: true, offload_device: 'cpu' } };
    wf['4'] = { class_type: 'SeedVR2VideoUpscaler', inputs: { image: ['1', 0], dit: ['2', 0], vae: ['3', 0], seed, resolution, max_resolution: 0, batch_size: batchSize, uniform_batch_size: false, color_correction: 'lab', temporal_overlap: video ? 3 : 0, offload_device: 'cpu' } };
    let last = ['4', 0];
    if (video && rife > 1) { wf['5'] = rifeNode(last, rife); last = ['5', 0]; }
    if (video && dropLast > 0) { wf['6'] = { class_type: 'ImageFromBatch', inputs: { image: last, batch_index: 0, length: dropLast } }; last = ['6', 0]; }
    wf['9'] = video
      ? { class_type: 'VHS_VideoCombine', inputs: { images: last, frame_rate: fps, loop_count: 0, filename_prefix: prefix, format: 'video/h264-mp4', pix_fmt: 'yuv420p', crf: 8, save_metadata: false, pingpong: false, save_output: true } }
      : { class_type: 'SaveImage', inputs: { filename_prefix: prefix, images: last } };
    return wf;
  },
  // Plain resize + RIFE (when SeedVR2 is missing or fails): honest "lanczos" upscale.
  lanczosRife({ input, width, height, rife = 2, fps = 30, dropLast = 0, prefix }) {
    const wf = {
      '1': { class_type: 'VHS_LoadVideoPath', inputs: { video: input, force_rate: 0, custom_width: 0, custom_height: 0, frame_load_cap: 0, skip_first_frames: 0, select_every_nth: 1 } },
      '2': { class_type: 'ImageScale', inputs: { image: ['1', 0], upscale_method: 'lanczos', width, height, crop: 'center' } },
    };
    let last = ['2', 0];
    if (rife > 1) { wf['3'] = rifeNode(last, rife); last = ['3', 0]; }
    if (dropLast > 0) { wf['4'] = { class_type: 'ImageFromBatch', inputs: { image: last, batch_index: 0, length: dropLast } }; last = ['4', 0]; }
    wf['9'] = { class_type: 'VHS_VideoCombine', inputs: { images: last, frame_rate: fps, loop_count: 0, filename_prefix: prefix, format: 'video/h264-mp4', pix_fmt: 'yuv420p', crf: 8, save_metadata: false, pingpong: false, save_output: true } };
    return wf;
  },
  // Wan 2.1 VACE: the still is the control frame at index 0 AND at the last index (mask 0 = keep),
  // every frame between is grey with mask 1 (generate). The loop closes by construction.
  vaceLoop({ image, width = 1024, height = 576, length = 81, prompt, negative = ANIMATE_NEGATIVE, seed = 1, steps = 25, cfg = 5, shift = 5, fps = 16, prefix = 'Fireplace/loop' }) {
    const mid = length - 2;
    return {
      '1': { class_type: 'UNETLoader', inputs: { unet_name: 'wan2.1_vace_14B_fp16.safetensors', weight_dtype: 'default' } },
      '2': { class_type: 'ModelSamplingSD3', inputs: { model: ['1', 0], shift } },
      '3': { class_type: 'CLIPLoader', inputs: { clip_name: 'umt5_xxl_fp8_e4m3fn_scaled.safetensors', type: 'wan', device: 'default' } },
      '4': { class_type: 'CLIPTextEncode', inputs: { text: prompt, clip: ['3', 0] } },
      '5': { class_type: 'CLIPTextEncode', inputs: { text: negative, clip: ['3', 0] } },
      '6': { class_type: 'VAELoader', inputs: { vae_name: 'wan_2.1_vae.safetensors' } },
      '10': { class_type: 'LoadImage', inputs: { image } },
      '11': { class_type: 'ImageScale', inputs: { image: ['10', 0], upscale_method: 'lanczos', width, height, crop: 'center' } },
      '12': { class_type: 'EmptyImage', inputs: { width, height, batch_size: mid, color: 0x808080 } },
      '13': { class_type: 'ImageBatch', inputs: { image1: ['11', 0], image2: ['12', 0] } },
      '14': { class_type: 'ImageBatch', inputs: { image1: ['13', 0], image2: ['11', 0] } },
      '15': { class_type: 'EmptyImage', inputs: { width, height, batch_size: 1, color: 0 } },
      '16': { class_type: 'EmptyImage', inputs: { width, height, batch_size: mid, color: 0xFFFFFF } },
      '17': { class_type: 'ImageBatch', inputs: { image1: ['15', 0], image2: ['16', 0] } },
      '18': { class_type: 'ImageBatch', inputs: { image1: ['17', 0], image2: ['15', 0] } },
      '19': { class_type: 'ImageToMask', inputs: { image: ['18', 0], channel: 'red' } },
      '20': { class_type: 'WanVaceToVideo', inputs: { positive: ['4', 0], negative: ['5', 0], vae: ['6', 0], width, height, length, batch_size: 1, strength: 1.0, control_video: ['14', 0], control_masks: ['19', 0], reference_image: ['11', 0] } },
      '21': { class_type: 'KSampler', inputs: { seed, steps, cfg, sampler_name: 'uni_pc', scheduler: 'simple', denoise: 1, model: ['2', 0], positive: ['20', 0], negative: ['20', 1], latent_image: ['20', 2] } },
      '22': { class_type: 'TrimVideoLatent', inputs: { samples: ['21', 0], trim_amount: ['20', 3] } },
      '23': { class_type: 'VAEDecode', inputs: { samples: ['22', 0], vae: ['6', 0] } },
      // Wan drifts in exposure across the clip (first real run: mean luma 67 -> 75), which breaks the seam even with
      // first = last = the still. ColorMatch pulls every frame back to the still's colours.
      '25': { class_type: 'ColorMatch', inputs: { image_ref: ['11', 0], image_target: ['23', 0], method: 'mkl', strength: 1.0, multithread: true } },
      '24': { class_type: 'VHS_VideoCombine', inputs: { images: ['25', 0], frame_rate: fps, loop_count: 0, filename_prefix: prefix, format: 'video/h264-mp4', pix_fmt: 'yuv420p', crf: 8, save_metadata: false, pingpong: false, save_output: true } },
    };
  },
  // MiniMax H3 first-last-frame (fl2va), with a motion repair add-on at 0.45 when one is here (motionRepairIn); picture only (audio latent not decoded).
  h3Loop({ image, width = 1344, height = 768, length = 362, prompt, seed = 1, steps = 20, motionLora = null, motionRepair = 0.45, prefix = 'Fireplace/loop' }) {
    const wf = {
      '1': { class_type: 'UNETLoader', inputs: { unet_name: 'minimax_h3_fl2va_pruned_int8_convrot.safetensors', weight_dtype: 'default' } },
      '3': { class_type: 'CLIPLoader', inputs: { clip_name: 'qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors', type: 'minimax', device: 'default' } },
      '4': { class_type: 'VAELoader', inputs: { vae_name: 'minimax_h3_video_vae_int8_convrot.safetensors' } },
      '5': { class_type: 'LoadImage', inputs: { image } },
      '6': { class_type: 'ImageScale', inputs: { image: ['5', 0], upscale_method: 'lanczos', width, height, crop: 'center' } },
      '7': { class_type: 'MiniMaxH3ImageToVideo', inputs: { clip: ['3', 0], vae: ['4', 0], prompt, width, height, length, first_frame: ['6', 0], last_frame: ['6', 0] } },
      '9': { class_type: 'BasicScheduler', inputs: { model: ['2', 0], scheduler: 'simple', steps, denoise: 1 } },
      '10': { class_type: 'KSamplerSelect', inputs: { sampler_name: 'res_multistep' } },
      '11': { class_type: 'RandomNoise', inputs: { noise_seed: seed } },
      '8': { class_type: 'BasicGuider', inputs: { model: ['2', 0], conditioning: ['7', 0] } },
      '12': { class_type: 'SamplerCustomAdvanced', inputs: { noise: ['11', 0], guider: ['8', 0], sampler: ['10', 0], sigmas: ['9', 0], latent_image: ['7', 1] } },
      '13': { class_type: 'VAEDecode', inputs: { samples: ['12', 0], vae: ['4', 0] } },
      '14': { class_type: 'VHS_VideoCombine', inputs: { images: ['13', 0], frame_rate: 24, loop_count: 0, filename_prefix: prefix, format: 'video/h264-mp4', pix_fmt: 'yuv420p', crf: 8, save_metadata: false, pingpong: false, save_output: true } },
    };
    wf['2'] = motionLora && motionRepair > 0
      ? { class_type: 'LoraLoaderModelOnly', inputs: { model: ['1', 0], lora_name: motionLora, strength_model: motionRepair } }
      : { class_type: 'ModelSamplingSD3', inputs: { model: ['1', 0], shift: 3 } };
    return wf;
  },
  // Wan 2.2 I2V 14B first-last frame (preferred): the still is start_image AND end_image, 4 steps with the
  // lightx2v Lightning LoRAs, high-noise model for steps 0-2 then low-noise model for steps 2-4.
  wan22Flf({ image, files = WAN22_FILES, width = 1280, height = 720, length = 81, prompt, negative = ANIMATE_NEGATIVE, seed = 1, steps = 4, split = 2, cfg = 1, shift = 5, fps = 16, prefix = 'Fireplace/loop', lightning = true }) {
    const wf = {
      '1': { class_type: 'UNETLoader', inputs: { unet_name: files.high, weight_dtype: 'default' } },
      '2': { class_type: 'LoraLoaderModelOnly', inputs: { model: ['1', 0], lora_name: files.highLora, strength_model: 1.0 } },
      '3': { class_type: 'ModelSamplingSD3', inputs: { model: ['2', 0], shift } },
      '31': { class_type: 'UNETLoader', inputs: { unet_name: files.low, weight_dtype: 'default' } },
      '32': { class_type: 'LoraLoaderModelOnly', inputs: { model: ['31', 0], lora_name: files.lowLora, strength_model: 1.0 } },
      '33': { class_type: 'ModelSamplingSD3', inputs: { model: ['32', 0], shift } },
      '4': { class_type: 'CLIPLoader', inputs: { clip_name: 'umt5_xxl_fp8_e4m3fn_scaled.safetensors', type: 'wan', device: 'default' } },
      '5': { class_type: 'CLIPTextEncode', inputs: { text: prompt, clip: ['4', 0] } },
      '6': { class_type: 'CLIPTextEncode', inputs: { text: negative, clip: ['4', 0] } },
      '7': { class_type: 'VAELoader', inputs: { vae_name: 'wan_2.1_vae.safetensors' } },
      '10': { class_type: 'LoadImage', inputs: { image } },
      '11': { class_type: 'ImageScale', inputs: { image: ['10', 0], upscale_method: 'lanczos', width, height, crop: 'center' } },
      '20': { class_type: 'WanFirstLastFrameToVideo', inputs: { positive: ['5', 0], negative: ['6', 0], vae: ['7', 0], width, height, length, batch_size: 1, start_image: ['11', 0], end_image: ['11', 0] } },
      '21': { class_type: 'KSamplerAdvanced', inputs: { model: ['3', 0], add_noise: 'enable', noise_seed: seed, steps, cfg, sampler_name: 'euler', scheduler: 'simple', positive: ['20', 0], negative: ['20', 1], latent_image: ['20', 2], start_at_step: 0, end_at_step: split, return_with_leftover_noise: 'enable' } },
      '22': { class_type: 'KSamplerAdvanced', inputs: { model: ['33', 0], add_noise: 'disable', noise_seed: seed, steps, cfg, sampler_name: 'euler', scheduler: 'simple', positive: ['20', 0], negative: ['20', 1], latent_image: ['21', 0], start_at_step: split, end_at_step: 10000, return_with_leftover_noise: 'disable' } },
      '23': { class_type: 'VAEDecode', inputs: { samples: ['22', 0], vae: ['7', 0] } },
      // Wan drifts in exposure across the clip (first real run: mean luma 67 -> 75), which breaks the seam even with
      // first = last = the still. ColorMatch pulls every frame back to the still's colours.
      '25': { class_type: 'ColorMatch', inputs: { image_ref: ['11', 0], image_target: ['23', 0], method: 'mkl', strength: 1.0, multithread: true } },
      '24': { class_type: 'VHS_VideoCombine', inputs: { images: ['25', 0], frame_rate: fps, loop_count: 0, filename_prefix: prefix, format: 'video/h264-mp4', pix_fmt: 'yuv420p', crf: 8, save_metadata: false, pingpong: false, save_output: true } },
    };
    // Without the Lightning LoRAs (full sampling: more steps, real CFG), the models feed ModelSamplingSD3 directly.
    if (!lightning) { delete wf['2']; delete wf['32']; wf['3'].inputs.model = ['1', 0]; wf['33'].inputs.model = ['31', 0]; }
    return wf;
  },
};

/** RIFE VFI node. The installed ComfyUI-Frame-Interpolation requires dtype, torch_compile and batch_size
 * (the first real run failed /prompt validation without them). */
function rifeNode(frames, multiplier) {
  return { class_type: 'RIFE VFI', inputs: { ckpt_name: 'rife49.pth', frames, clear_cache_after_n_frames: 10, multiplier, fast_mode: true, ensemble: true, scale_factor: 1.0, dtype: 'float32', torch_compile: false, batch_size: 1 } };
}

/** Offline check of a workflow against ComfyUI /object_info: unknown nodes, missing required inputs,
 * combo values not in the installed list. Returns a list of plain-language problems ([] = ok). */
function checkWorkflow(wf, objectInfo) {
  const problems = [];
  for (const [id, node] of Object.entries(wf || {})) {
    const info = objectInfo && objectInfo[node.class_type];
    if (!info) { problems.push(`node ${id}: ${node.class_type} is not installed`); continue; }
    const req = (info.input && info.input.required) || {};
    const opt = (info.input && info.input.optional) || {};
    for (const [name, spec] of Object.entries(req)) {
      if (!(name in (node.inputs || {}))) problems.push(`node ${id} (${node.class_type}): missing required input ${name}`);
    }
    for (const [name, val] of Object.entries(node.inputs || {})) {
      const spec = req[name] || opt[name];
      if (!spec || Array.isArray(val)) continue;
      const choices = Array.isArray(spec[0]) ? spec[0] : (spec[0] === 'COMBO' && spec[1] && spec[1].options) || null;
      if (choices && !choices.includes(val)) problems.push(`node ${id} (${node.class_type}): ${name}=${JSON.stringify(val)} is not one of the installed options`);
    }
  }
  return problems;
}

/** The motion repair add-on for MiniMax H3 in a list of add-on files: the owner's own choice, else one with that in its name. */
function motionRepairIn(files, mine = require('../model-presets.cjs').load().motionRepair) {
  const list = (files || []).filter((f) => /\.safetensors$/i.test(f));
  return list.find((f) => f === mine) || list.find((f) => /motion[\s_-]*(repair|fix|continuity)/i.test(f)) || null;
}

/** Loop engines, best first. Wan 2.2 FLF is preferred once all four files are fully on disk (no .part). */
function loopEngines({ diffusionDir, loraDir } = {}) {
  const ls = (d) => { try { return fs.readdirSync(d); } catch { return []; } };
  const dm = ls(diffusionDir), lr = ls(loraDir);
  const has = (re) => dm.some((f) => re.test(f) && !/\.part$/i.test(f));
  const motionLora = motionRepairIn(lr);
  const missing = [];
  if (!dm.includes(WAN22_FILES.high)) missing.push(WAN22_FILES.high);
  if (!dm.includes(WAN22_FILES.low)) missing.push(WAN22_FILES.low);
  if (!lr.includes(WAN22_FILES.highLora)) missing.push(WAN22_FILES.highLora);
  if (!lr.includes(WAN22_FILES.lowLora)) missing.push(WAN22_FILES.lowLora);
  const downloading = [...dm, ...lr].some((f) => /wan2\.2_i2v.*\.part$/i.test(f));
  return [
    { id: 'wan22', label: 'Wan 2.2 I2V 14B first-last frame, 4 steps (Lightning LoRAs)', available: missing.length === 0, files: WAN22_FILES, fps: 16, preferred: true, reason: missing.length ? (downloading ? 'Still downloading: ' : 'Missing: ') + missing.join(', ') : '' },
    { id: 'vace', label: 'Wan 2.1 VACE 14B (same still as first and last frame)', available: has(/wan2\.1_vace_14B/i), fps: 16 },
    { id: 'h3', label: 'MiniMax H3 first-last frame' + (motionLora ? ' with motion repair' : ''), available: has(/minimax_h3_fl2va/i), motionLora, fps: 24 },
  ];
}

module.exports = { COMFY_CLIENT_ID, WAN22_FILES, WF, rifeNode, checkWorkflow, loopEngines, motionRepairIn };
