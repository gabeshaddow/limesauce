'use strict';
// ACE-Step 1.5 songs and MMAudio sound effects: pure ComfyUI graph builders for the Music page.
//
// ACE-Step 1.5 (MIT, ACE Studio + StepFun) runs on ComfyUI's own nodes (comfy_extras/nodes_ace.py)
// from the official repackaged all-in-one turbo checkpoint (Comfy-Org/ACE-Step-1.5): the turbo
// model wants 8 steps at cfg 1, the 5 Hz language model plans the song first (audio codes).
// MMAudio (code MIT, weights CC-BY-NC 4.0, Sony Research + UIUC) runs through kijai's
// ComfyUI-MMAudio node from the fp16 weights (Kijai/MMAudio_safetensors), the half-size copy.

const ACE = Object.freeze({ ckpt: 'ace_step_1.5_turbo_aio.safetensors', steps: 8, cfg: 1, shift: 3 });
const MMA = Object.freeze({
  model: 'mmaudio_large_44k_v2_fp16.safetensors',
  vae: 'mmaudio_vae_44k_fp16.safetensors',
  synchformer: 'mmaudio_synchformer_fp16.safetensors',
  clip: 'apple_DFN5B-CLIP-ViT-H-14-384_fp16.safetensors',
});
const SONG = Object.freeze({ min: 10, max: 300, dflt: 60 });
const SFX = Object.freeze({ min: 1, max: 30, dflt: 8 });
const KEYS = ['C', 'C#', 'Db', 'D', 'D#', 'Eb', 'E', 'F', 'F#', 'Gb', 'G', 'G#', 'Ab', 'A', 'A#', 'Bb', 'B'];

function num(v, lo, hi, dflt) { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt; }
function seedOf(v) { const n = Math.floor(Number(v)); return Number.isFinite(n) && n > 0 ? n : 0; }
function keyscale(k) {
  const m = String(k || '').trim().match(/^([A-Ga-g][#b]?)\s*(major|minor)$/i);
  const root = m ? m[1][0].toUpperCase() + m[1].slice(1) : '';
  return m && KEYS.includes(root) ? root + ' ' + m[2].toLowerCase() : 'C major';
}

/** ACE-Step 1.5 song: style tags + lyrics (empty or [Instrumental] for no singing). */
function aceStepGraph({ ckpt = ACE.ckpt, tags, lyrics = '', instrumental = false, seed, seconds, bpm, key, language = 'en', prefix = 'MusicStudio/acestep' } = {}) {
  const style = String(tags || '').trim();
  if (!style) throw new Error('Describe the sound first: genre, mood, instruments.');
  const words = instrumental ? '[Instrumental]' : (String(lyrics || '').trim() || '[Instrumental]');
  const sec = Math.round(num(seconds, SONG.min, SONG.max, SONG.dflt));
  const sd = seedOf(seed);
  return {
    1: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: ckpt } },
    2: { class_type: 'ModelSamplingAuraFlow', inputs: { model: ['1', 0], shift: ACE.shift } },
    3: { class_type: 'TextEncodeAceStepAudio1.5', inputs: { clip: ['1', 1], tags: style, lyrics: words, seed: sd, bpm: Math.round(num(bpm, 40, 240, 120)), duration: sec, timesignature: '4', language: /^[a-z]{2,3}$/.test(language) ? language : 'en', keyscale: keyscale(key), generate_audio_codes: true, cfg_scale: 2, temperature: 0.85, top_p: 0.9, top_k: 0, min_p: 0 } },
    4: { class_type: 'ConditioningZeroOut', inputs: { conditioning: ['3', 0] } },
    5: { class_type: 'EmptyAceStep1.5LatentAudio', inputs: { seconds: sec, batch_size: 1 } },
    6: { class_type: 'KSampler', inputs: { model: ['2', 0], positive: ['3', 0], negative: ['4', 0], latent_image: ['5', 0], seed: sd, steps: ACE.steps, cfg: ACE.cfg, sampler_name: 'euler', scheduler: 'simple', denoise: 1 } },
    7: { class_type: 'VAEDecodeAudio', inputs: { samples: ['6', 0], vae: ['1', 2] } },
    8: { class_type: 'SaveAudioMP3', inputs: { audio: ['7', 0], filename_prefix: prefix, quality: 'V0' } },
  };
}

/** MMAudio sound effect from words (no video). */
function soundGraph({ prompt, negative = '', seconds, seed, steps = 25, cfg = 4.5, prefix = 'MusicStudio/sfx' } = {}) {
  const text = String(prompt || '').trim();
  if (!text) throw new Error('Say what the sound is first, for example: rain on a tin roof.');
  return {
    1: { class_type: 'MMAudioModelLoader', inputs: { mmaudio_model: MMA.model, base_precision: 'fp16' } },
    2: { class_type: 'MMAudioFeatureUtilsLoader', inputs: { vae_model: MMA.vae, synchformer_model: MMA.synchformer, clip_model: MMA.clip, mode: '44k', precision: 'fp16' } },
    3: { class_type: 'MMAudioSampler', inputs: { mmaudio_model: ['1', 0], feature_utils: ['2', 0], duration: num(seconds, SFX.min, SFX.max, SFX.dflt), steps: Math.round(num(steps, 10, 50, 25)), cfg: num(cfg, 1, 10, 4.5), seed: seedOf(seed), prompt: text, negative_prompt: String(negative || ''), mask_away_clip: false, force_offload: true } },
    4: { class_type: 'SaveAudioMP3', inputs: { audio: ['3', 0], filename_prefix: prefix, quality: 'V0' } },
  };
}

/** What is missing on this PC, from ComfyUI's node list and model folders. */
function readiness({ nodes = [], checkpoints = [], mmaudio = [] } = {}) {
  const has = (n) => nodes.includes(n);
  const ace = { nodes: has('TextEncodeAceStepAudio1.5') && has('EmptyAceStep1.5LatentAudio'), model: checkpoints.includes(ACE.ckpt) };
  const need = Object.values(MMA).filter(f => !mmaudio.includes(f));
  const sfx = { nodes: has('MMAudioSampler'), missing: need };
  return {
    acestep: { ready: ace.nodes && ace.model, why: !ace.nodes ? 'The engine on this PC is too old for quick songs. Update it, then try again.' : !ace.model ? 'The quick song model is not on this PC yet (' + ACE.ckpt + ', about 10 GB).' : '', need: ace.nodes && !ace.model ? 'model' : ace.nodes ? null : 'engine' },
    sounds: { ready: sfx.nodes && !need.length, why: !sfx.nodes ? 'The sound effect add-on did not start. Restart the engine, then try again.' : need.length ? 'These sound effect files are not on this PC yet: ' + need.join(', ') + '.' : '', need: !sfx.nodes ? 'engine' : need.length ? 'model' : null },
  };
}

module.exports = { ACE, MMA, SONG, SFX, aceStepGraph, soundGraph, readiness, keyscale };
