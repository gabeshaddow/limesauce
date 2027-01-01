'use strict';
// ComfyUI graph builders for image, LoRA and video generation, plus the engine weight names and sizes.
function checkpointWorkflow(name, size = 512) {
  const wide = size > 512;
  return {
    '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: name } },
    '2': { class_type: 'CLIPTextEncode', inputs: { text: 'cinematic photograph, natural light, highly detailed, sharp focus', clip: ['1', 1] } },
    '3': { class_type: 'CLIPTextEncode', inputs: { text: 'blurry, low quality, watermark, text, deformed', clip: ['1', 1] } },
    '4': { class_type: 'EmptyLatentImage', inputs: { width: size, height: size, batch_size: 1 } },
    '5': { class_type: 'KSampler', inputs: { seed: 1, steps: wide ? 25 : 20, cfg: wide ? 5 : 7, sampler_name: 'euler', scheduler: wide ? 'karras' : 'normal', denoise: 1, model: ['1', 0], positive: ['2', 0], negative: ['3', 0], latent_image: ['4', 0] } },
    '6': { class_type: 'VAEDecode', inputs: { samples: ['5', 0], vae: ['1', 2] } },
    '7': { class_type: 'SaveImage', inputs: { filename_prefix: 'MissionControl', images: ['6', 0] } }
  };
}
// Checkpoint-only graph: loads the model into ComfyUI for models whose one-click output (e.g. video) still needs a dedicated workflow on top.
function checkpointOnlyWorkflow(name) {
  return { '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: name } } };
}
// One-click image generation with a LoRA applied on top of a base checkpoint.
function loraWorkflow(baseCkpt, loraName, size = 1024) {
  const wide = size > 512;
  return {
    '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: baseCkpt } },
    '2': { class_type: 'LoraLoader', inputs: { model: ['1', 0], clip: ['1', 1], lora_name: loraName, strength_model: 1, strength_clip: 1 } },
    '3': { class_type: 'CLIPTextEncode', inputs: { text: 'cinematic photograph, natural light, highly detailed, sharp focus', clip: ['2', 1] } },
    '4': { class_type: 'CLIPTextEncode', inputs: { text: 'blurry, low quality, watermark, text, deformed', clip: ['2', 1] } },
    '5': { class_type: 'EmptyLatentImage', inputs: { width: size, height: size, batch_size: 1 } },
    '6': { class_type: 'KSampler', inputs: { seed: 1, steps: wide ? 25 : 20, cfg: wide ? 5 : 7, sampler_name: 'euler', scheduler: wide ? 'karras' : 'normal', denoise: 1, model: ['2', 0], positive: ['3', 0], negative: ['4', 0], latent_image: ['5', 0] } },
    '7': { class_type: 'VAEDecode', inputs: { samples: ['6', 0], vae: ['1', 2] } },
    '8': { class_type: 'SaveImage', inputs: { filename_prefix: 'MissionControl', images: ['7', 0] } }
  };
}
// Load a base checkpoint plus a LoRA into ComfyUI (video LoRAs — their output needs a dedicated video workflow on top).
function loraLoadWorkflow(baseCkpt, loraName) {
  return {
    '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: baseCkpt } },
    '2': { class_type: 'LoraLoader', inputs: { model: ['1', 0], clip: ['1', 1], lora_name: loraName, strength_model: 1, strength_clip: 1 } }
  };
}
// ---- Studio: real prompt-to-generate engine (drives ComfyUI's REST API; the user never sees ComfyUI) ----
function randSeed() { return Math.floor(Math.random() * 4294967295); }
// Build a text-to-image or image-to-image workflow for an image checkpoint (optionally + LoRA).
// uploaded = { name } from a prior /upload/image when the user attached a photo (image-to-image).
// settings (optional) = model-modelPresets.resolve() output plus seed: sampler, scheduler, steps, cfg, negative,
// loraStrength, clipType. Without it the builder keeps its old fixed values (tests and old callers).
function buildGenerateWorkflow({ ckptName, loraName, prompt, size, width, height, uploaded, denoise, engine, clipName, vaeName, settings = null }) {
  const st = settings || {};
  const seed = Number.isInteger(st.seed) && st.seed >= 0 ? st.seed : randSeed();
  // Accept either the upload name (string) or the /upload/image reply ({ name }); an empty name makes ComfyUI reject LoadImage.
  if (typeof uploaded === 'string') uploaded = uploaded ? { name: uploaded } : null;
  if (uploaded && !uploaded.name) uploaded = null;
  if (engine === 'qwen-image') {
    // Qwen-Image 2.1 (verified local stack): UNETLoader -> ModelSamplingAuraFlow(3.1) [-> LoraLoaderModelOnly],
    // CLIPLoader type qwen_image, VAELoader qwen_image_2.1_vae_bf16, KSampler euler/simple cfg 1.
    const wf = {
      '1': { class_type: 'UNETLoader', inputs: { unet_name: ckptName, weight_dtype: 'default' } },
      '12': { class_type: 'ModelSamplingAuraFlow', inputs: { model: ['1', 0], shift: 3.1 } },
      '10': { class_type: 'CLIPLoader', inputs: { clip_name: clipName, type: st.clipType || 'qwen_image', device: 'default' } },
      '11': { class_type: 'VAELoader', inputs: { vae_name: vaeName } },
      '3': { class_type: 'CLIPTextEncode', inputs: { text: prompt || '', clip: ['10', 0] } },
      // Empty negative (cfg 1 template) = zeroed conditioning; ComfyUI's validator rejects an empty text input.
      '4': st.negative ? { class_type: 'CLIPTextEncode', inputs: { text: st.negative, clip: ['10', 0] } } : { class_type: 'ConditioningZeroOut', inputs: { conditioning: ['3', 0] } },
      '5': { class_type: 'EmptyLatentImage', inputs: { width: width || size, height: height || size, batch_size: 1 } },
      '7': { class_type: 'KSampler', inputs: { model: ['12', 0], positive: ['3', 0], negative: ['4', 0], latent_image: ['5', 0], seed, steps: st.steps || 20, cfg: st.cfg != null ? st.cfg : 1, sampler_name: st.sampler || 'euler', scheduler: st.scheduler || 'simple', denoise: uploaded ? (denoise || 0.6) : 1 } },
      '8': { class_type: 'VAEDecode', inputs: { samples: ['7', 0], vae: ['11', 0] } },
      '9': { class_type: 'SaveImage', inputs: { images: ['8', 0], filename_prefix: 'Studio' } }
    };
    if (loraName) { wf['2'] = { class_type: 'LoraLoaderModelOnly', inputs: { model: ['12', 0], lora_name: loraName, strength_model: st.loraStrength != null ? st.loraStrength : 1 } }; wf['7'].inputs.model = ['2', 0]; }
    if (uploaded) { wf['5'] = { class_type: 'LoadImage', inputs: { image: uploaded.name } }; wf['6'] = { class_type: 'VAEEncode', inputs: { pixels: ['5', 0], vae: ['11', 0] } }; wf['7'].inputs.latent_image = ['6', 0]; }
    return wf;
  }
  if (engine === 'krea2' || engine === 'anima') {
    const wf = {
      '1': { class_type: 'UNETLoader', inputs: { unet_name: ckptName, weight_dtype: 'default' } },
      // CLIPLoader type per ComfyUI's official templates: krea2 for Krea 2, stable_diffusion for Anima (image_anima_base_v1.json).
      '10': { class_type: 'CLIPLoader', inputs: { clip_name: clipName, type: st.clipType || (engine === 'krea2' ? 'krea2' : 'stable_diffusion'), device: 'default' } },
      '11': { class_type: 'VAELoader', inputs: { vae_name: vaeName } },
      '3': { class_type: 'CLIPTextEncode', inputs: { text: prompt || '', clip: ['10', 0] } },
      '4': engine === 'krea2' ? { class_type: 'ConditioningZeroOut', inputs: { conditioning: ['3', 0] } } : { class_type: 'CLIPTextEncode', inputs: { text: st.negative != null ? st.negative : 'blurry, low quality, watermark, text', clip: ['10', 0] } },
      '5': { class_type: 'EmptyLatentImage', inputs: { width: width || size, height: height || size, batch_size: 1 } },
      '7': { class_type: 'KSampler', inputs: { model: ['1', 0], positive: ['3', 0], negative: ['4', 0], latent_image: ['5', 0], seed, steps: st.steps || (engine === 'krea2' ? 20 : 30), cfg: st.cfg != null ? st.cfg : (engine === 'krea2' ? 3 : 4), sampler_name: st.sampler || 'euler', scheduler: st.scheduler || 'simple', denoise: uploaded ? (denoise || 0.55) : 1 } },
      '8': { class_type: 'VAEDecode', inputs: { samples: ['7', 0], vae: ['11', 0] } },
      '9': { class_type: 'SaveImage', inputs: { images: ['8', 0], filename_prefix: 'Studio' } }
    };
    if (loraName) { wf['2'] = { class_type: 'LoraLoaderModelOnly', inputs: { model: ['1', 0], lora_name: loraName, strength_model: st.loraStrength != null ? st.loraStrength : 1 } }; wf['7'].inputs.model = ['2', 0]; }
    if (uploaded) { wf['5'] = { class_type: 'LoadImage', inputs: { image: uploaded.name } }; wf['6'] = { class_type: 'VAEEncode', inputs: { pixels: ['5', 0], vae: ['11', 0] } }; wf['7'].inputs.latent_image = ['6', 0]; }
    return wf;
  }
  const wide = size > 512;
  const neg = st.negative != null ? st.negative : 'blurry, low quality, watermark, text, logo, deformed, bad anatomy, extra fingers';
  const wf = { '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: ckptName } } };
  let modelOut = ['1', 0], clipOut = ['1', 1];
  if (loraName) { const ls = st.loraStrength != null ? st.loraStrength : 1; wf['2'] = { class_type: 'LoraLoader', inputs: { model: ['1', 0], clip: ['1', 1], lora_name: loraName, strength_model: ls, strength_clip: ls } }; modelOut = ['2', 0]; clipOut = ['2', 1]; }
  const posId = '3', negId = '4';
  wf[posId] = { class_type: 'CLIPTextEncode', inputs: { text: prompt || '', clip: clipOut } };
  wf[negId] = { class_type: 'CLIPTextEncode', inputs: { text: neg, clip: clipOut } };
  let latentId;
  if (uploaded) { const loadId = '5', encId = '6'; wf[loadId] = { class_type: 'LoadImage', inputs: { image: uploaded.name } }; wf[encId] = { class_type: 'VAEEncode', inputs: { pixels: [loadId, 0], vae: ['1', 2] } }; latentId = encId; }
  else { const emptyId = '5'; wf[emptyId] = { class_type: 'EmptyLatentImage', inputs: { width: width || size, height: height || size, batch_size: 1 } }; latentId = emptyId; }
  const i2i = !!uploaded;
  const ksId = '7', decId = '8', saveId = '9';
  wf[ksId] = { class_type: 'KSampler', inputs: { seed, steps: st.steps || (i2i ? 25 : (wide ? 25 : 20)), cfg: st.cfg != null ? st.cfg : (i2i ? 5 : (wide ? 5 : 7)), sampler_name: st.sampler || 'euler', scheduler: st.scheduler || (i2i ? 'normal' : (wide ? 'karras' : 'normal')), denoise: i2i ? (denoise || 0.55) : 1, model: modelOut, positive: [posId, 0], negative: [negId, 0], latent_image: [latentId, 0] } };
  wf[decId] = { class_type: 'VAEDecode', inputs: { samples: [ksId, 0], vae: ['1', 2] } };
  wf[saveId] = { class_type: 'SaveImage', inputs: { filename_prefix: 'Studio', images: [decId, 0] } };
  return wf;
}
// ---------- Change a picture by typing ----------
// Qwen-Image 2.1 makes and edits with the same weights. This is ComfyUI's own image_qwen_image_2_1_image_edit
// template without its prompt rewriter (that model is not installed). Three rules: the latent is output 2 of node 6
// (any other size shifts the picture); denoise stays 1 (the original comes in as a reference, not as noise); no
// ModelSamplingAuraFlow.
// Size: node 6 works at about resolution x resolution pixels in the picture's own shape, each side rounded to 32, and
// the latent follows it. So the resolution follows the original between `resolution` (the model's own default) and
// `maxResolution` (the model goes to 2048; more is slower and needs more memory). The result is then resized whole to
// the original's exact size, which also undoes the rounding. A picture smaller than the model's own size keeps the size
// the model made it, in the original's shape. `maxSide` limits the long side of the saved picture.
const EDIT = { resolution: 1024, maxResolution: 1536, maxSide: 4096, steps: 25, negative: 'blurry, low quality, deformed' }; // cfg 1 ignores the negative, but the node needs one
/** The owner's words, plus a line that keeps the rest, unless they already say what stays.
 *  exact: sent as written. A photo look remakes the whole picture, so that line would fight it. */
function editInstruction(text, { exact = false } = {}) {
  const t = String(text || '').trim();
  return exact || /\b(keep|same|unchanged)\b/i.test(t) ? t : `${t}${/[.!?]$/.test(t) ? '' : '.'} Keep everything else in the picture exactly the same.`;
}
function qwenEditWorkflow({ unetName, clipName, vaeName, image, instruction, seed, maxResolution = EDIT.maxResolution }) {
  // Measured by ComfyUI after loading, so a turned phone photo counts the way it is shown. a = width, b = height.
  const fromSize = (expression) => ({ class_type: 'ComfyMathExpression', inputs: { expression, 'values.a': ['10', 0], 'values.b': ['10', 1] } });
  const side = (s) => fromSize(`max(1, round(${s} * min(${EDIT.maxSide} / max(a, b), max(1, ${EDIT.resolution} / sqrt(a * b)))))`);
  return {
    '1': { class_type: 'UNETLoader', inputs: { unet_name: unetName, weight_dtype: 'default' } },
    '2': { class_type: 'CLIPLoader', inputs: { clip_name: clipName, type: 'qwen_image', device: 'default' } },
    '3': { class_type: 'VAELoader', inputs: { vae_name: vaeName } },
    '4': { class_type: 'LoadImage', inputs: { image } },
    '5': { class_type: 'QwenImage21Cache', inputs: { model: ['1', 0], device: 'auto', dtype: 'default' } },
    '6': { class_type: 'TextEncodeQwenImage21', inputs: { clip: ['2', 0], prompt: instruction, negative_prompt: EDIT.negative, vae: ['3', 0], resolution: ['11', 1], 'images.image_1': ['4', 0] } },
    '7': { class_type: 'KSampler', inputs: { model: ['5', 0], seed, steps: EDIT.steps, cfg: 1, sampler_name: 'euler', scheduler: 'simple', positive: ['6', 0], negative: ['6', 1], latent_image: ['6', 2], denoise: 1 } },
    '8': { class_type: 'VAEDecode', inputs: { samples: ['7', 0], vae: ['3', 0] } },
    '9': { class_type: 'SaveImage', inputs: { images: ['14', 0], filename_prefix: 'StudioEdit' } },
    '10': { class_type: 'GetImageSize', inputs: { image: ['4', 0] } },
    '11': fromSize(`min(${maxResolution}, max(${EDIT.resolution}, round(sqrt(a * b))))`),
    '12': side('a'),
    '13': side('b'),
    '14': { class_type: 'ImageScale', inputs: { image: ['8', 0], upscale_method: 'lanczos', width: ['12', 1], height: ['13', 1], crop: 'disabled' } }
  };
}
// ---------- Video engines ----------
// H3 (MiniMax Hailuo H3) reference-to-video pipeline, mirrored from the local H3 workflows:
// base UNET + turbo ref2v LoRA (+ optional style LoRA) -> MiniMaxH3ReferenceToVideo ->
// BasicGuider/BasicScheduler(beta57)/SamplerCustomAdvanced(er_sde) -> picture and sound -> one mp4 (h3Save).
const H3_BASE_UNET = 'minimax_h3_ref2va_pruned_int8_convrot.safetensors';
const H3_TURBO_REF2V = 'minimax_h3_ref2v_turbo_8step_v1.0_768p_comfyui_bf16.safetensors';
// First and last frame: its own base file and speed add-on.
const H3_FL_UNET = 'minimax_h3_fl2va_pruned_int8_convrot.safetensors';
/** H3's own speed add-ons: a run uses exactly one, with the number of steps in its name. */
const h3Speed = (name) => { const m = /(ref2v|fl2v)_turbo_(\d+)step/i.exec(String(name || '')); return m ? { kind: m[1].toLowerCase(), steps: Number(m[2]) } : null; };
const H3_TURBO_FL2V = 'minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors';
const H3_CLIP = 'qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors';
const H3_VAE = 'minimax_h3_video_vae_fp16.safetensors';
const H3_AUDIO_VAE = 'minimax_h3_audio_vae_fp32.safetensors';
// Wan 2.1 VACE: one engine for text-to-video, photo reference and video reference.
const WAN_VACE_UNET = 'wan2.1_vace_14B_fp16.safetensors';
const WAN_CLIP = 'umt5_xxl_fp8_e4m3fn_scaled.safetensors';
const WAN_VAE = 'wan_2.1_vae.safetensors';
const WAN22_UNET = 'wan2.2_animate_14B_bf16.safetensors';
const WAN22_DISTILL_LORA = 'lightx2v_I2V_14B_480p_cfg_step_distill_rank64_bf16.safetensors';
const WAN22_RELIGHT_LORA = 'wan2.2_animate_14B_relight_lora_bf16.safetensors';
const WAN22_CLIP_VISION = 'clip_vision_h.safetensors';
const WAN22_SAM2 = 'sam2.1_hiera_large.safetensors';
const WAN22_DWPOSE_BODY = 'yolox_l.onnx';
const WAN22_DWPOSE_POSE = 'dw-ll_ucoco_384_bs5.torchscript.pt';
// Wan 2.2 photo to video is one model in two halves (high noise first, then low noise), each with its own speed add-on.
const { WAN22_FILES: WAN22_I2V } = require('../media-kit/comfy-workflows.cjs');
const WAN22_NEGATIVE = '色调艳丽，过曝，静态，细节模糊不清，字幕，风格，作品，画作，画面，静止，整体发灰，最差质量，低质量，JPEG压缩残留，丑陋的，残差的，多余的手指，画得不好的手部，画得不好的脸部，畸形的，毁容的，形状畸形的肢体，手指融合，静止不动的画面，杂乱的背景，三条腿，背景人很多，倒着走';
// Studio settings (aspect ratio, seconds) -> the dimensions and frame counts the
// engines actually accept. Anything unrecognized falls back to the known-good
// landscape defaults rather than guessing a size the model was never run at.
function imageDims(base, aspect) {
  const big = base > 512;
  const table = big
    ? { '1:1': [1024, 1024], '4:3': [1216, 832], '3:4': [832, 1216], '16:9': [1344, 768], '9:16': [768, 1344], '2:3': [896, 1152], '3:2': [1152, 896] }
    : { '1:1': [512, 512], '4:3': [768, 576], '3:4': [576, 768], '16:9': [832, 512], '9:16': [512, 832], '2:3': [512, 768], '3:2': [768, 512] };
  return table[aspect] || [big ? 1024 : 512, big ? 1024 : 512];
}
function videoDims(engine, aspect) {
  if (engine === 'h3') {
    const table = { '9:16': [704, 1280], '1:1': [960, 960] };
    return table[aspect] || [1280, 704];
  }
  if (engine === 'wan22-i2v') return { '9:16': [720, 1280], '1:1': [960, 960] }[aspect] || [1280, 720];
  if (engine === 'wan22-animate') {
    // Wan 2.2 VAE: width/height must be multiples of 32. 384 is the
    // size validated on this 32 GB card; the vertical/landscape variants
    // keep the short side at 384.
    const table = { '1:1': [384, 384], '9:16': [384, 672], '16:9': [672, 384] };
    return table[aspect] || [384, 384];
  }
  const table = { '9:16': [480, 832], '1:1': [640, 640] };
  return table[aspect] || [832, 480];
}
function videoLenFor(engine, seconds) {
  const s = Number(seconds) || 0;
  if (engine === 'h3') return s <= 6 ? 124 : s <= 11 ? 248 : 362;
  // 16 pictures a second and one more. It learned on 5 second clips, so it is not asked for more.
  if (engine === 'wan22-i2v') return Math.min(5, Math.max(3, Math.round(s || 5))) * 16 + 1;
  // Wan temporal VAE: latent = (L-1)/4 + 1, so L must be 4k+1.
  if (engine === 'wan22-animate') return s <= 3 ? 49 : s <= 6 ? 97 : 129;
  return s <= 4 ? 49 : s <= 6 ? 81 : 121;
}
// H3 makes the picture and its sound together. With the sound file on this PC both go into one mp4, the way ComfyUI's own
// H3 templates do it. Without it the clip is saved without sound.
function h3Save(wf, audioVae) {
  if (!audioVae) {
    wf['31'] = { class_type: 'VHS_VideoCombine', inputs: { images: ['30', 0], frame_rate: 24, loop_count: 0, filename_prefix: 'Studio', format: 'video/h264-mp4', pingpong: 0, save_output: true } };
    return;
  }
  wf['16'] = { class_type: 'VAELoader', inputs: { vae_name: audioVae } };
  wf['32'] = { class_type: 'VAEDecodeAudio', inputs: { samples: ['25', 0], vae: ['16', 0] } };
  wf['33'] = { class_type: 'CreateVideo', inputs: { images: ['30', 0], audio: ['32', 0], fps: 24 } };
  wf['31'] = { class_type: 'SaveVideo', inputs: { video: ['33', 0], filename_prefix: 'Studio', format: 'auto', codec: 'auto' } }; // older engines insist on a codec
}
function h3VideoWorkflow({ prompt, width, height, length, styleLora, fullUnet, turboLora = H3_TURBO_REF2V, steps, refImage, refVideo, styleStrength, audioVae, seed }) {
  const wf = {};
  let modelOut;
  const stepsFinal = Number(steps) > 0 ? Number(steps) : 8;
  if (fullUnet) {
    wf['1'] = { class_type: 'UNETLoader', inputs: { unet_name: fullUnet, weight_dtype: 'default' } };
    modelOut = ['1', 0];
  } else {
    wf['1'] = { class_type: 'UNETLoader', inputs: { unet_name: H3_BASE_UNET, weight_dtype: 'default' } };
    wf['2'] = { class_type: 'LoraLoaderModelOnly', inputs: { model: ['1', 0], lora_name: turboLora, strength_model: 1 } };
    modelOut = ['2', 0];
  }
  if (styleLora && styleLora !== turboLora) {
    wf['3'] = { class_type: 'LoraLoaderModelOnly', inputs: { model: modelOut, lora_name: styleLora, strength_model: Number(styleStrength) > 0 ? Math.min(1.5, Number(styleStrength)) : 0.9 } };
    modelOut = ['3', 0];
  }
  wf['10'] = { class_type: 'CLIPLoader', inputs: { clip_name: H3_CLIP, type: 'minimax', device: 'default' } };
  wf['11'] = { class_type: 'VAELoader', inputs: { vae_name: H3_VAE } };
  let refImageOut = null, refVideoOut = null;
  if (refImage) { wf['12'] = { class_type: 'LoadImage', inputs: { image: refImage } }; refImageOut = ['12', 0]; }
  if (refVideo) { wf['13'] = { class_type: 'VHS_LoadVideo', inputs: { video: refVideo, force_rate: 0, custom_width: 0, custom_height: 0, frame_load_cap: 0, skip_first_frames: 0, select_every_nth: 1 } }; refVideoOut = ['13', 0]; }
  const h3inputs = { clip: ['10', 0], prompt: prompt || '', width, height, length, ref_image_size: 'max', vae: ['11', 0] };
  if (refImageOut) h3inputs['ref_images.ref_image_0'] = refImageOut;
  if (refVideoOut) h3inputs['ref_videos.ref_video_0'] = refVideoOut;
  wf['20'] = { class_type: 'MiniMaxH3ReferenceToVideo', inputs: h3inputs };
  wf['21'] = { class_type: 'RandomNoise', inputs: { noise_seed: Number.isInteger(seed) && seed >= 0 ? seed : randSeed() } };
  wf['22'] = { class_type: 'KSamplerSelect', inputs: { sampler_name: 'er_sde' } };
  wf['23'] = { class_type: 'BasicScheduler', inputs: { model: modelOut, scheduler: 'beta57', steps: stepsFinal, denoise: 1 } };
  wf['24'] = { class_type: 'BasicGuider', inputs: { model: modelOut, conditioning: ['20', 0] } };
  wf['25'] = { class_type: 'SamplerCustomAdvanced', inputs: { noise: ['21', 0], guider: ['24', 0], sampler: ['22', 0], sigmas: ['23', 0], latent_image: ['20', 1] } };
  wf['30'] = { class_type: 'VAEDecode', inputs: { samples: ['25', 0], vae: ['11', 0] } };
  h3Save(wf, audioVae);
  return wf;
}
// H3 video that opens and/or finishes on exact pictures. The node stretches a first frame to the canvas, so both pictures
// are cropped to it first. Sampler and scheduler are the ones in ComfyUI's own MiniMax H3 image-to-video template.
// turboLora null = the full model without its speed add-on.
function h3FramesWorkflow({ prompt, width, height, length, firstImage, lastImage, styleLora, styleStrength, turboLora = H3_TURBO_FL2V, audioVae, seed }) {
  const wf = { '1': { class_type: 'UNETLoader', inputs: { unet_name: H3_FL_UNET, weight_dtype: 'default' } } };
  let modelOut = ['1', 0];
  if (turboLora) { wf['2'] = { class_type: 'LoraLoaderModelOnly', inputs: { model: modelOut, lora_name: turboLora, strength_model: 1 } }; modelOut = ['2', 0]; }
  if (styleLora) { wf['3'] = { class_type: 'LoraLoaderModelOnly', inputs: { model: modelOut, lora_name: styleLora, strength_model: Number(styleStrength) > 0 ? Math.min(1.5, Number(styleStrength)) : 0.9 } }; modelOut = ['3', 0]; }
  wf['10'] = { class_type: 'CLIPLoader', inputs: { clip_name: H3_CLIP, type: 'minimax', device: 'default' } };
  wf['11'] = { class_type: 'VAELoader', inputs: { vae_name: H3_VAE } };
  const inputs = { clip: ['10', 0], vae: ['11', 0], prompt: prompt || '', width, height, length };
  for (const [image, key, load, crop] of [[firstImage, 'first_frame', '12', '14'], [lastImage, 'last_frame', '13', '15']]) {
    if (!image) continue;
    wf[load] = { class_type: 'LoadImage', inputs: { image } };
    wf[crop] = { class_type: 'ImageScale', inputs: { image: [load, 0], upscale_method: 'lanczos', width, height, crop: 'center' } };
    inputs[key] = [crop, 0];
  }
  wf['20'] = { class_type: 'MiniMaxH3ImageToVideo', inputs };
  wf['21'] = { class_type: 'RandomNoise', inputs: { noise_seed: Number.isInteger(seed) && seed >= 0 ? seed : randSeed() } };
  wf['22'] = { class_type: 'KSamplerSelect', inputs: { sampler_name: 'res_multistep' } };
  wf['23'] = { class_type: 'BasicScheduler', inputs: { model: modelOut, scheduler: 'simple', steps: turboLora ? 8 : 20, denoise: 1 } };
  wf['24'] = { class_type: 'BasicGuider', inputs: { model: modelOut, conditioning: ['20', 0] } };
  wf['25'] = { class_type: 'SamplerCustomAdvanced', inputs: { noise: ['21', 0], guider: ['24', 0], sampler: ['22', 0], sigmas: ['23', 0], latent_image: ['20', 1] } };
  wf['30'] = { class_type: 'VAEDecode', inputs: { samples: ['25', 0], vae: ['11', 0] } };
  h3Save(wf, audioVae);
  return wf;
}
function wanVaceVideoWorkflow({ prompt, width, height, length, refImage, refVideo, seed }) {
  const wf = {};
  const neg = 'blurry, low quality, watermark, text, logo, deformed, bad anatomy, jittery, flickering';
  wf['1'] = { class_type: 'UNETLoader', inputs: { unet_name: WAN_VACE_UNET, weight_dtype: 'default' } };
  wf['2'] = { class_type: 'CLIPLoader', inputs: { clip_name: WAN_CLIP, type: 'wan', device: 'default' } };
  wf['3'] = { class_type: 'VAELoader', inputs: { vae_name: WAN_VAE } };
  wf['4'] = { class_type: 'CLIPTextEncode', inputs: { text: prompt || '', clip: ['2', 0] } };
  wf['5'] = { class_type: 'CLIPTextEncode', inputs: { text: neg, clip: ['2', 0] } };
  let refImageOut = null, refVideoOut = null;
  if (refImage) { wf['6'] = { class_type: 'LoadImage', inputs: { image: refImage } }; refImageOut = ['6', 0]; }
  if (refVideo) { wf['7'] = { class_type: 'VHS_LoadVideo', inputs: { video: refVideo, force_rate: 0, custom_width: 0, custom_height: 0, frame_load_cap: 0, skip_first_frames: 0, select_every_nth: 1 } }; refVideoOut = ['7', 0]; }
  const vinputs = { positive: ['4', 0], negative: ['5', 0], vae: ['3', 0], width, height, length, batch_size: 1, strength: 1.0 };
  if (refImageOut) vinputs.reference_image = refImageOut;
  if (refVideoOut) vinputs.control_video = refVideoOut;
  wf['8'] = { class_type: 'WanVaceToVideo', inputs: vinputs };
  wf['9'] = { class_type: 'KSampler', inputs: { seed: Number.isInteger(seed) && seed >= 0 ? seed : randSeed(), steps: 30, cfg: 6.0, sampler_name: 'euler', scheduler: 'simple', denoise: 1, model: ['1', 0], positive: ['8', 0], negative: ['8', 1], latent_image: ['8', 2] } };
  wf['10'] = { class_type: 'VAEDecode', inputs: { samples: ['9', 0], vae: ['3', 0] } };
  wf['11'] = { class_type: 'VHS_VideoCombine', inputs: { images: ['10', 0], frame_rate: 16, loop_count: 0, filename_prefix: 'Studio', format: 'video/h264-mp4', pingpong: 0, save_output: true } };
  return wf;
}
// Wan 2.2 photo to video: the clip opens on firstImage and, when given, finishes on lastImage. 4 steps, 2 on each half.
function wan22PhotoVideoWorkflow({ prompt, width, height, length, firstImage, lastImage = null, seed }) {
  const noise_seed = Number.isInteger(seed) && seed >= 0 ? seed : randSeed();
  const half = (unet, lora) => ({ unet: { class_type: 'UNETLoader', inputs: { unet_name: unet, weight_dtype: 'default' } }, lora });
  const wf = {};
  for (const [n, h] of [['1', half(WAN22_I2V.high, WAN22_I2V.highLora)], ['2', half(WAN22_I2V.low, WAN22_I2V.lowLora)]]) {
    wf[n + '0'] = h.unet;
    wf[n + '1'] = { class_type: 'LoraLoaderModelOnly', inputs: { model: [n + '0', 0], lora_name: h.lora, strength_model: 1 } };
    wf[n + '2'] = { class_type: 'ModelSamplingSD3', inputs: { model: [n + '1', 0], shift: 5 } };
  }
  wf['3'] = { class_type: 'CLIPLoader', inputs: { clip_name: WAN_CLIP, type: 'wan', device: 'default' } };
  wf['4'] = { class_type: 'CLIPTextEncode', inputs: { text: prompt || '', clip: ['3', 0] } };
  wf['5'] = { class_type: 'CLIPTextEncode', inputs: { text: WAN22_NEGATIVE, clip: ['3', 0] } };
  wf['6'] = { class_type: 'VAELoader', inputs: { vae_name: WAN_VAE } };
  const inputs = { positive: ['4', 0], negative: ['5', 0], vae: ['6', 0], width, height, length, batch_size: 1 };
  for (const [n, key, image] of [['7', 'start_image', firstImage], ['8', 'end_image', lastImage]]) {
    if (!image) continue;
    wf[n] = { class_type: 'LoadImage', inputs: { image } };
    wf[n + '1'] = { class_type: 'ImageScale', inputs: { image: [n, 0], upscale_method: 'lanczos', width, height, crop: 'center' } };
    inputs[key] = [n + '1', 0];
  }
  wf['30'] = { class_type: lastImage ? 'WanFirstLastFrameToVideo' : 'WanImageToVideo', inputs };
  const both = { noise_seed, steps: 4, cfg: 1, sampler_name: 'euler', scheduler: 'simple', positive: ['30', 0], negative: ['30', 1] };
  wf['31'] = { class_type: 'KSamplerAdvanced', inputs: { ...both, model: ['12', 0], add_noise: 'enable', latent_image: ['30', 2], start_at_step: 0, end_at_step: 2, return_with_leftover_noise: 'enable' } };
  wf['32'] = { class_type: 'KSamplerAdvanced', inputs: { ...both, model: ['22', 0], add_noise: 'disable', latent_image: ['31', 0], start_at_step: 2, end_at_step: 10000, return_with_leftover_noise: 'disable' } };
  wf['33'] = { class_type: 'VAEDecode', inputs: { samples: ['32', 0], vae: ['6', 0] } };
  wf['34'] = { class_type: 'VHS_VideoCombine', inputs: { images: ['33', 0], frame_rate: 16, loop_count: 0, filename_prefix: 'Studio', format: 'video/h264-mp4', pingpong: false, save_output: true } };
  return wf;
}
// Wan 2.2 Animate 14B character replacement: DWPose + SAM2 segmentation
// conditioning on the source frames, reference identity via CLIP vision +
// image, 6-step lightx2v-distill sampling at shift 8. Ported 1:1 from the
// NEXORA Stage E builder (server/wan22_workflow.py, validated against live
// /object_info) - same node ids, same weights. The graph contains
// WanAnimateToVideo and can NEVER be substituted by WanVaceToVideo.
function wan22AnimateVideoWorkflow({ prompt, width, height, length, sourceVideo, refImage, seed }) {
  const seedFinal = Number.isInteger(seed) && seed >= 0 ? seed : randSeed();
  const posPt = { x: Math.floor(width / 2), y: Math.floor(height / 2) };
  const ptsStore = JSON.stringify({ positive_points: [posPt], negative_points: [{ x: 0, y: 0 }] });
  const dwCommon = { bbox_detector: WAN22_DWPOSE_BODY, pose_estimator: WAN22_DWPOSE_POSE, scale_stick_for_xinsr_cn: 'disable' };
  return {
    'src': { class_type: 'LoadVideo', inputs: { file: sourceVideo } },
    'comp': { class_type: 'GetVideoComponents', inputs: { video: ['src', 0] } },
    'ppr': { class_type: 'PixelPerfectResolution', inputs: { original_image: ['comp', 0], image_gen_width: width, image_gen_height: height, resize_mode: 'Just Resize' } },
    'scale': { class_type: 'ImageScale', inputs: { image: ['comp', 0], width, height, upscale_method: 'lanczos', crop: 'center' } },
    'ref': { class_type: 'LoadImage', inputs: { image: refImage } },
    'clipv': { class_type: 'CLIPVisionLoader', inputs: { clip_name: WAN22_CLIP_VISION } },
    'cve': { class_type: 'CLIPVisionEncode', inputs: { clip_vision: ['clipv', 0], image: ['ref', 0], crop: 'none' } },
    'clip': { class_type: 'CLIPLoader', inputs: { clip_name: WAN_CLIP, type: 'wan', device: 'default' } },
    'pos': { class_type: 'CLIPTextEncode', inputs: { text: prompt || 'Replace the person in the video with the person from the reference image. Keep the original pose, motion, timing, camera path, framing, lighting and background exactly as in the source.', clip: ['clip', 0] } },
    'neg': { class_type: 'CLIPTextEncode', inputs: { text: WAN22_NEGATIVE, clip: ['clip', 0] } },
    'face': { class_type: 'DWPreprocessor', inputs: { image: ['scale', 0], detect_hand: 'disable', detect_body: 'disable', detect_face: 'enable', resolution: ['ppr', 0], ...dwCommon } },
    'pose': { class_type: 'DWPreprocessor', inputs: { image: ['scale', 0], detect_hand: 'enable', detect_body: 'enable', detect_face: 'disable', resolution: ['ppr', 0], ...dwCommon } },
    'pts': { class_type: 'PointsEditor', inputs: { points_store: ptsStore, coordinates: JSON.stringify([posPt]), neg_coordinates: JSON.stringify([{ x: 0, y: 0 }]), bbox_store: '[{}]', bboxes: '[{}]', bbox_format: 'xyxy', width, height, normalize: false, bg_image: ['scale', 0] } },
    'sam2': { class_type: 'DownloadAndLoadSAM2Model', inputs: { model: WAN22_SAM2, segmentor: 'video', device: 'cuda', precision: 'fp16' } },
    'seg': { class_type: 'Sam2Segmentation', inputs: { sam2_model: ['sam2', 0], image: ['scale', 0], keep_model_loaded: true, coordinates_positive: ['pts', 0], individual_objects: false } },
    'grow': { class_type: 'GrowMask', inputs: { mask: ['seg', 0], expand: 10, tapered_corners: true } },
    'block': { class_type: 'BlockifyMask', inputs: { masks: ['grow', 0], block_size: 32 } },
    'bg': { class_type: 'DrawMaskOnImage', inputs: { image: ['scale', 0], mask: ['block', 0], color: '0, 0, 0' } },
    'unet': { class_type: 'UNETLoader', inputs: { unet_name: WAN22_UNET, weight_dtype: 'default' } },
    'lora1': { class_type: 'LoraLoaderModelOnly', inputs: { model: ['unet', 0], lora_name: WAN22_DISTILL_LORA, strength_model: 1 } },
    'lora2': { class_type: 'LoraLoaderModelOnly', inputs: { model: ['lora1', 0], lora_name: WAN22_RELIGHT_LORA, strength_model: 1 } },
    'samp': { class_type: 'ModelSamplingSD3', inputs: { model: ['lora2', 0], shift: 8 } },
    'vae': { class_type: 'VAELoader', inputs: { vae_name: WAN_VAE } },
    'w22': { class_type: 'WanAnimateToVideo', inputs: { positive: ['pos', 0], negative: ['neg', 0], vae: ['vae', 0], width, height, length, batch_size: 1, continue_motion_max_frames: 5, video_frame_offset: 0, clip_vision_output: ['cve', 0], reference_image: ['ref', 0], face_video: ['face', 0], pose_video: ['pose', 0], background_video: ['bg', 0], character_mask: ['block', 0] } },
    'ks': { class_type: 'KSampler', inputs: { model: ['samp', 0], seed: seedFinal, steps: 6, cfg: 1.0, sampler_name: 'euler', scheduler: 'simple', positive: ['w22', 0], negative: ['w22', 1], latent_image: ['w22', 2], denoise: 1.0 } },
    'trim': { class_type: 'TrimVideoLatent', inputs: { samples: ['ks', 0], trim_amount: ['w22', 3] } },
    'dec': { class_type: 'VAEDecode', inputs: { samples: ['trim', 0], vae: ['vae', 0] } },
    'frm': { class_type: 'ImageFromBatch', inputs: { image: ['dec', 0], batch_index: ['w22', 4], length: 4096 } },
    'vid': { class_type: 'CreateVideo', inputs: { images: ['frm', 0], audio: ['comp', 1], fps: 16 } },
    'save': { class_type: 'SaveVideo', inputs: { video: ['vid', 0], filename_prefix: 'Studio', format: 'auto' } }
  };
}

module.exports = { h3Speed, WAN22_I2V, wan22PhotoVideoWorkflow, checkpointWorkflow, checkpointOnlyWorkflow, loraWorkflow, loraLoadWorkflow, randSeed, buildGenerateWorkflow, EDIT, editInstruction, qwenEditWorkflow, H3_BASE_UNET, H3_TURBO_REF2V, H3_FL_UNET, H3_TURBO_FL2V, H3_CLIP, H3_VAE, H3_AUDIO_VAE, WAN_VACE_UNET, WAN_CLIP, WAN_VAE, WAN22_UNET, WAN22_DISTILL_LORA, WAN22_RELIGHT_LORA, WAN22_CLIP_VISION, WAN22_SAM2, WAN22_DWPOSE_BODY, WAN22_DWPOSE_POSE, WAN22_NEGATIVE, imageDims, videoDims, videoLenFor, h3VideoWorkflow, h3FramesWorkflow, wanVaceVideoWorkflow, wan22AnimateVideoWorkflow };
