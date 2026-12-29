// Character reel (DIRECTIVE-UPGRADES-16 item 7): pure helpers for talking AI characters.
// Script lines -> clips of about 10 s (words-per-second rule measured on real Kokoro output) ->
// one voice line per clip -> a talking clip per line on the local InfiniteTalk model (ComfyUI core
// nodes WanInfiniteTalkToVideo + Wan 2.1 I2V 720p, Comfy-Org repack) -> dead air cut -> captions ->
// light polish -> Editor project -> drafts. The character is always labelled as AI, and a backstory
// or line that claims real-world credentials (a banking career, degrees, licences) is refused.
'use strict';

const AI_LABEL = 'AI character';
// Words a second of Kokoro at speed 1.0, measured on 6 real lines per voice (speech span from the first
// to the last sample above 0.01, 2026-10-25, docs/evolve/upgrades-r3b-proof/wps.json).
const KOKORO_WPS = { am_onyx: 3.51, am_michael: 3.10, bm_george: 2.98 };
const DEFAULT_WPS = 3.2;
const TARGET_SEC = 10;
const MAX_SEC = 12.5;
const MIN_SEC = 4;
// Talking-head layout. The 720x1280 start frame puts the mouth at 50-60 % and the chin at 60-70 % of the height
// (measured on the proof frames), but captions that stay clear of every platform's UI cannot sit lower than about
// 60 % (viral-captions SAFE.all bottom 0.34). So polish lifts the frame (scaled to LIFT, top aligned, blurred fill
// below): mouth at about 46 %, chin about 55 %, and the captions sit at 60 %, under the chin.
const LIFT = 0.84;
const CAPTION_POSITION = 60;

// InfiniteTalk on Wan 2.1 I2V 720p: 25 fps, 81 frames a window, 9 frames of motion context, so each
// extra window adds 72 new frames (ComfyUI comfy_extras/nodes_wan.py WanInfiniteTalkToVideo).
const TALK = {
  fps: 25, window: 81, motion: 9,
  unet: 'wan2.1_i2v_720p_14B_fp8_scaled.safetensors',
  patch: 'wan2.1_infiniteTalk_single_fp16.safetensors',
  audioEncoder: 'wav2vec2-chinese-base_fp16.safetensors',
  clip: 'umt5_xxl_fp8_e4m3fn_scaled.safetensors',
  vae: 'wan_2.1_vae.safetensors',
  clipVision: 'clip_vision_h.safetensors',
  lora: 'lightx2v_I2V_14B_480p_cfg_step_distill_rank64_bf16.safetensors',
  steps: 6, width: 720, height: 1280,
  label: 'InfiniteTalk single (Wan 2.1 I2V 14B 720p fp8, ComfyUI core nodes)',
};

const wpsFor = (voice) => KOKORO_WPS[String(voice || '')] || DEFAULT_WPS;
const words = (t) => String(t || '').trim().split(/\s+/).filter(Boolean).length;
const noDash = (t) => String(t || '').replace(/\s*[\u2014\u2013]\s*/g, ', ').replace(/\s+/g, ' ').trim();
function sentences(text) {
  const t = noDash(text);
  if (!t) return [];
  return t.split(/(?<=[.!?])\s+(?=[A-Z0-9"'(])/).map((s) => s.trim()).filter(Boolean);
}

/** Script lines -> clips of about TARGET_SEC. A clip breaks at a line end once it holds 6 s, inside a line
 *  only at a sentence end when the next sentence would pass target + 1.5 s, and a lone sentence longer than
 *  MAX_SEC is split at its commas. Lines shorter than MIN_SEC join the next one. */
function splitLines(lines, { wps = DEFAULT_WPS, target = TARGET_SEC, max = MAX_SEC } = {}) {
  const sec = (n) => n / wps;
  const units = [];
  (Array.isArray(lines) ? lines : String(lines || '').split(/\r?\n/)).forEach((line) => {
    const ss = sentences(line);
    ss.forEach((s, i) => {
      if (sec(words(s)) <= max) { units.push({ text: s, lineEnd: i === ss.length - 1 }); return; }
      const parts = s.split(/(?<=,)\s+/); let cur = '';
      parts.forEach((p, k) => { const next = cur ? cur + ' ' + p : p; if (cur && sec(words(next)) > max) { units.push({ text: cur, lineEnd: false }); cur = p; } else cur = next; if (k === parts.length - 1 && cur) units.push({ text: cur, lineEnd: i === ss.length - 1 }); });
    });
  });
  const clips = []; let cur = [];
  const flush = () => { if (!cur.length) return; const text = cur.map((u) => u.text).join(' '); clips.push({ text, words: words(text), estSec: Math.round(sec(words(text)) * 10) / 10 }); cur = []; };
  for (const u of units) {
    const now = words(cur.map((x) => x.text).join(' '));
    if (cur.length && sec(now) >= MIN_SEC && sec(now + words(u.text)) > target + 1.5) flush();
    cur.push(u);
    const n = words(cur.map((x) => x.text).join(' '));
    if (u.lineEnd && sec(n) >= 6) flush();
  }
  flush();
  // A short tail joins the clip before it when that stays under max.
  if (clips.length > 1 && clips[clips.length - 1].estSec < MIN_SEC) {
    const a = clips[clips.length - 2], b = clips.pop();
    if (sec(a.words + b.words) <= max) { a.text += ' ' + b.text; a.words += b.words; a.estSec = Math.round(sec(a.words) * 10) / 10; } else clips.push(b);
  }
  return clips;
}

// Real-world credentials an AI character must not claim (a fake banking career, degrees, licences,
// professional titles, employers). Fiction about the character's world is fine; claims that would
// make viewers trust it as a real professional are not.
const CREDENTIAL_RULES = [
  { re: /\b(former|ex-?|retired|veteran)\s+(\w+\s){0,2}(bank(er|ing)?|investment banker|trader|hedge fund\w*|financial advis[oe]r|wealth manager|stockbroker|accountant|lawyer|attorney|doctor|physician|surgeon|nurse|pharmacist|therapist|psychologist|police officer|detective|navy seal|soldier|pilot|professor|scientist|engineer)\b/i, why: 'a past career' },
  { re: /\b(worked|work|working|career|years|decade|served|spent \w+ years?)\s+(\w+\s){0,3}(as|at|in|on|for)\s+(an?\s+|the\s+)?(\w+\s){0,2}(bank(s|er|ing)?|wall street|goldman|jp ?morgan|morgan stanley|citi(bank|group)?|hedge fund|investment bank\w*|private equity|trading desk|hospital|law firm|nasa|google|apple|microsoft|amazon|meta|tesla|the fbi|the cia|the army|the navy)\b/i, why: 'a job at a real employer or industry' },
  { re: /\b(ph\.?d|m\.?d\.|mba|cfa|cpa|cfp|j\.?d\.|esq\.?|rn)\b/i, why: 'a degree or professional title' },
  { re: /\b(licensed|certified|board[- ]certified|chartered|registered)\s+(\w+\s){0,2}(advis[oe]r|planner|accountant|therapist|counsel+or|nurse|physician|doctor|broker|agent|trader|engineer|dietitian|nutritionist|trainer)\b/i, why: 'a licence or certification' },
  { re: /\b(graduated|graduate|degree|studied|alumn\w*)\s+(\w+\s){0,3}(from|at)\s+(harvard|stanford|yale|princeton|oxford|cambridge|mit|columbia|wharton|berkeley|a real university)\b/i, why: 'a real university' },
  { re: /\b(harvard|stanford|wharton|oxford|yale)[- ](educated|trained|grad\w*)\b/i, why: 'a real university' },
  { re: /\bDr\.?\s+[A-Z][a-z]+/, why: 'a doctor title' },
];
/** { ok, problems: [{ text, why }] } for a backstory or script line. */
function checkCredentials(text) {
  const t = String(text || '');
  const problems = [];
  for (const r of CREDENTIAL_RULES) { const m = t.match(r.re); if (m) problems.push({ text: m[0].trim(), why: r.why }); }
  return { ok: problems.length === 0, problems };
}
const credentialError = (problems, where = 'backstory') => `AI characters get no real-world credentials. Remove ${problems.map((p) => `"${p.text}" (${p.why})`).join(', ')} from the ${where}.`;

/** Frames a talking clip of `sec` seconds needs: 81 + 72 per extra window. */
function talkFrames(sec, { fps = TALK.fps, window = TALK.window, motion = TALK.motion } = {}) {
  const need = Math.ceil(Math.max(0.5, Number(sec) || 0) * fps);
  const windows = need <= window ? 1 : 1 + Math.ceil((need - window) / (window - motion));
  return { windows, frames: window + (windows - 1) * (window - motion), need };
}

/** The ComfyUI API prompt for one talking clip: InfiniteTalk single speaker, windows chained through
 *  previous_frames, the motion-context frames trimmed from every extra window before they are joined. */
function talkGraph({ image, audio, prompt, seed = 1, windows = 1, width = TALK.width, height = TALK.height, steps = TALK.steps, prefix = 'character-reel/clip', audioScale = 1 }) {
  const g = {
    unet: { class_type: 'UNETLoader', inputs: { unet_name: TALK.unet, weight_dtype: 'default' } },
    lora: { class_type: 'LoraLoaderModelOnly', inputs: { model: ['unet', 0], lora_name: TALK.lora, strength_model: 1 } },
    patch: { class_type: 'ModelPatchLoader', inputs: { name: TALK.patch } },
    clip: { class_type: 'CLIPLoader', inputs: { clip_name: TALK.clip, type: 'wan', device: 'default' } },
    vae: { class_type: 'VAELoader', inputs: { vae_name: TALK.vae } },
    aenc: { class_type: 'AudioEncoderLoader', inputs: { audio_encoder_name: TALK.audioEncoder } },
    img: { class_type: 'LoadImage', inputs: { image } },
    aud: { class_type: 'LoadAudio', inputs: { audio } },
    aemb: { class_type: 'AudioEncoderEncode', inputs: { audio_encoder: ['aenc', 0], audio: ['aud', 0] } },
    pos: { class_type: 'CLIPTextEncode', inputs: { clip: ['clip', 0], text: prompt } },
    neg: { class_type: 'ConditioningZeroOut', inputs: { conditioning: ['pos', 0] } },
    cvl: { class_type: 'CLIPVisionLoader', inputs: { clip_name: TALK.clipVision } },
    cv: { class_type: 'CLIPVisionEncode', inputs: { clip_vision: ['cvl', 0], image: ['img', 0], crop: 'none' } },
    ksel: { class_type: 'KSamplerSelect', inputs: { sampler_name: 'euler' } },
  };
  let acc = null;
  for (let k = 0; k < windows; k++) {
    const t = `talk${k}`;
    g[t] = { class_type: 'WanInfiniteTalkToVideo', inputs: { mode: 'single_speaker', model: ['lora', 0], model_patch: ['patch', 0], positive: ['pos', 0], negative: ['neg', 0], vae: ['vae', 0], width, height, length: TALK.window, audio_encoder_output_1: ['aemb', 0], motion_frame_count: TALK.motion, audio_scale: audioScale, start_image: ['img', 0], clip_vision_output: ['cv', 0], ...(acc ? { previous_frames: acc } : {}) } };
    g[`sch${k}`] = { class_type: 'BasicScheduler', inputs: { model: [t, 0], scheduler: 'normal', steps, denoise: 1 } };
    g[`gd${k}`] = { class_type: 'CFGGuider', inputs: { model: [t, 0], positive: [t, 1], negative: [t, 2], cfg: 1 } };
    g[`noise${k}`] = { class_type: 'RandomNoise', inputs: { noise_seed: seed + k } };
    g[`smp${k}`] = { class_type: 'SamplerCustomAdvanced', inputs: { noise: [`noise${k}`, 0], guider: [`gd${k}`, 0], sampler: ['ksel', 0], sigmas: [`sch${k}`, 0], latent_image: [t, 3] } };
    g[`dec${k}`] = { class_type: 'VAEDecode', inputs: { samples: [`smp${k}`, 0], vae: ['vae', 0] } };
    if (!acc) acc = [`dec${k}`, 0];
    else {
      g[`trim${k}`] = { class_type: 'ImageFromBatch', inputs: { image: [`dec${k}`, 0], batch_index: [t, 4], length: 4096 } };
      g[`acc${k}`] = { class_type: 'ImageBatch', inputs: { image1: acc, image2: [`trim${k}`, 0] } };
      acc = [`acc${k}`, 0];
    }
  }
  // VHS_VideoCombine (already installed, the proven h264 writer here); the voice is muxed in as is.
  g.save = { class_type: 'VHS_VideoCombine', inputs: { images: acc, audio: ['aud', 0], frame_rate: TALK.fps, loop_count: 0, filename_prefix: prefix, format: 'video/h264-mp4', pix_fmt: 'yuv420p', crf: 16, save_metadata: false, trim_to_audio: false, pingpong: false, save_output: true } };
  return g;
}
/** Every output file ComfyUI reports (videos sit under 'images' or 'gifs' or 'videos'). */
function outputFiles(outputs) {
  const out = [];
  for (const o of Object.values(outputs || {})) for (const k of ['videos', 'gifs', 'images', 'video']) for (const f of (o && Array.isArray(o[k]) ? o[k] : [])) if (f && f.filename) out.push({ filename: f.filename, subfolder: f.subfolder || '', type: f.type || 'output' });
  return out;
}

/** ffmpeg silencedetect stderr -> [{ start, end }]. */
function parseSilences(stderr) {
  const out = []; let s = null;
  for (const line of String(stderr || '').split(/\r?\n/)) {
    const a = line.match(/silence_start:\s*(-?[\d.]+)/); if (a) s = Math.max(0, Number(a[1]));
    const b = line.match(/silence_end:\s*([\d.]+)/); if (b && s != null) { out.push({ start: s, end: Number(b[1]) }); s = null; }
  }
  if (s != null) out.push({ start: s, end: Infinity });
  return out;
}
/** What to keep of a clip: lead silence trimmed to `lead`, tail to `tail`, inner pauses over `maxGap`
 *  shortened to `keepGap` (cut from their middle, so the mouth closes and reopens on camera). */
function keepSegments(silences, duration, { lead = 0.12, tail = 0.3, maxGap = 0.6, keepGap = 0.3 } = {}) {
  const d = Number(duration) || 0; const r3 = (x) => Math.round(x * 1000) / 1000;
  let a = 0, b = d; const inner = [];
  for (const s of silences) {
    const end = Math.min(d, s.end);
    if (s.start <= 0.05) { a = Math.max(a, end - lead); continue; }
    if (end >= d - 0.05) { b = Math.min(b, s.start + tail); continue; }
    if (end - s.start > maxGap) inner.push({ cutA: s.start + keepGap / 2, cutB: end - keepGap / 2 });
  }
  a = Math.max(0, a); b = Math.max(a + 0.5, b);
  const segs = []; let cur = a;
  for (const c of inner.sort((x, y) => x.cutA - y.cutA)) { if (c.cutA <= cur || c.cutB >= b) continue; segs.push({ start: r3(cur), end: r3(c.cutA) }); cur = c.cutB; }
  segs.push({ start: r3(cur), end: r3(b) });
  return segs.filter((x) => x.end - x.start > 0.05);
}
/** ffmpeg args cutting `segs` out of `src` (video and sound together, so lip sync holds). */
function cutArgs(src, segs, out) {
  const parts = segs.map((s, i) => `[0:v]trim=start=${s.start}:end=${s.end},setpts=PTS-STARTPTS[v${i}];[0:a]atrim=start=${s.start}:end=${s.end},asetpts=PTS-STARTPTS[a${i}]`);
  const cat = segs.map((_, i) => `[v${i}][a${i}]`).join('') + `concat=n=${segs.length}:v=1:a=1[v][a]`;
  return ['-y', '-v', 'error', '-i', src, '-filter_complex', parts.join(';') + ';' + cat, '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-preset', 'medium', '-crf', '16', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', out];
}
/** Light polish: a touch of contrast and colour, gentle sharpening, upscale to 1080x1920, every second
 *  clip punched in by `punch` (a cut feel without a second camera), voice high-pass and soft compression.
 *  Loudness is set by the Editor export (two-pass loudnorm). */
function polishArgs(src, out, { punch = 1, width = 1080, height = 1920, lift = LIFT } = {}) {
  const z = Math.max(1, Math.min(1.3, Number(punch) || 1));
  const crop = z > 1 ? `crop=iw/${z.toFixed(3)}:ih/${z.toFixed(3)}:(iw-ow)/2:(ih-oh)*0.35,` : '';
  const look = 'eq=contrast=1.03:saturation=1.05,unsharp=5:5:0.35:5:5:0';
  // lift < 1: the talking frame is scaled down and sits at the top over a soft blurred fill of itself, so the
  // mouth and chin move up out of the caption band (platform-safe captions cannot go below about 60 %).
  const l = Math.max(0.6, Math.min(1, Number(lift) || 1));
  const fw = Math.round((width * l) / 2) * 2, fh = Math.round((height * l) / 2) * 2;
  const vf = l < 1
    ? `[0:v]${crop}split=2[a][b];[a]scale=${width}:${height}:force_original_aspect_ratio=increase:flags=bicubic,crop=${width}:${height},boxblur=28:2,eq=brightness=-0.03[bg];[b]scale=${fw}:${fh}:flags=lanczos,${look}[fg];[bg][fg]overlay=(W-w)/2:0,format=yuv420p[v]`
    : `[0:v]${crop}scale=${width}:${height}:flags=lanczos,${look},format=yuv420p[v]`;
  const af = 'highpass=f=80,acompressor=threshold=-20dB:ratio=2.5:attack=5:release=80:makeup=1.5';
  return ['-y', '-v', 'error', '-i', src, '-filter_complex', vf, '-map', '[v]', '-map', '0:a', '-af', af, '-c:v', 'libx264', '-preset', 'medium', '-crf', '16', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-movflags', '+faststart', out];
}
/** Start frame for the talking model: cover-scale to width x height, face kept in the upper part. */
function frameArgs(src, out, { width = TALK.width, height = TALK.height } = {}) {
  return ['-y', '-v', 'error', '-i', src, '-vf', `scale=${width}:${height}:force_original_aspect_ratio=increase:flags=lanczos,crop=${width}:${height}:(iw-ow)/2:(ih-oh)*0.3`, '-frames:v', '1', out];
}
/** Starting frames, one per clip. Chosen images cycle in order. From a kit: the character-sheet front
 *  panel (facing the camera, plain background) for every clip so the look holds, else its first face. */
function pickFrames({ images = [], kit = null, clips = 1 }) {
  const chosen = (images || []).filter(Boolean);
  if (chosen.length) return Array.from({ length: clips }, (_, i) => chosen[i % chosen.length]);
  if (!kit) return [];
  const folder = String(kit.folder || '').replace(/\\/g, '/');
  const abs = (rel) => (/^[a-z]:[\\/]/i.test(String(rel)) ? String(rel) : folder + '/' + rel);
  const front = ((kit.characterSheet && kit.characterSheet.panels) || []).map(String).find((p) => /front/i.test(p));
  const one = front || (kit.faces || [])[0];
  return one ? Array.from({ length: clips }, () => abs(one)) : [];
}
/** `motion` is a saved person's "How should videos move?". It takes the place of the usual still camera. */
const talkPrompt = (character, motion = '') => `A person talks straight to the camera in a calm, friendly way, natural head movement and blinking, lips in sync with the speech, ${motion ? '' : 'steady framing, '}soft studio light. ${motion ? `How it moves: ${String(motion).slice(0, 300).replace(/[.\s]+$/, '')}. ` : ''}${character ? String(character).slice(0, 200) : ''}`.trim();

/** The Editor project for the reel (editor-ipc project shape v2): clips back to back on the Video track,
 *  the AI label as a boxed text over the whole reel, captions on in a Clips style. */
function reelProject({ name, clips, styleId = 'podcast-clip', aiLabel = true, fps = 25, idSeed = Date.now().toString(36) }) {
  let t = 0;
  const items = clips.map((c, i) => { const it = { id: `cr-${idSeed}-${i}`, track: 'v1', source: c.file, label: `Line ${i + 1}`, start: Math.round(t * 1000) / 1000, inSec: 0, outSec: c.duration, srcDur: c.duration, hasAudio: true }; t += c.duration; return it; });
  const texts = aiLabel ? [{ id: 'tx-ai-label', text: AI_LABEL, startSec: 0, endSec: Math.round(t * 1000) / 1000, x: 0.5, y: 0.075, size: 0.034, color: '#ffffff', box: true }] : [];
  return { v: 2, id: `edp-cr-${idSeed}`, name: String(name || 'Character reel').slice(0, 100), ts: Date.now(), width: 1080, height: 1920, fps, loudness: -14, preset: null, items, texts, captions: { enabled: true, styleId, words: [], positionPct: CAPTION_POSITION }, total: Math.round(t * 1000) / 1000 };
}
/** Draft caption with the AI label first when the writer left it out. */
function labelCaption(text) {
  const t = String(text || '');
  return /\bAI[- ]?(character|generated|made)\b/i.test(t) ? t : `${AI_LABEL}. ${t}`.trim();
}

module.exports = { CAPTION_POSITION, LIFT, AI_LABEL, KOKORO_WPS, DEFAULT_WPS, TARGET_SEC, MAX_SEC, TALK, wpsFor, words, sentences, splitLines, checkCredentials, credentialError, CREDENTIAL_RULES, talkFrames, talkGraph, outputFiles, parseSilences, keepSegments, cutArgs, polishArgs, frameArgs, pickFrames, talkPrompt, reelProject, labelCaption, noDash };
