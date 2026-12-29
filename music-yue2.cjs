'use strict';
// YuE2 music: pure graph builders and score helpers for the Music Generator.
//
// How YuE2 works in ComfyUI (comfy_extras/nodes_yue2.py, comfy/text_encoders/yue2.py):
//   1. YuE2GenerateABC writes a score (ABC) from style + lyrics: "full" = melody and chords,
//      "melody" = melody only. An EMPTY abc on YuE2GenerateMusic silently switches to "off"
//      (no plan), which is what the app sent before, so no track ever had a plan.
//   2. YuE2GenerateMusic turns style + lyrics + score into music tokens; KSampler + VAEDecodeAudio
//      render 48 kHz stereo audio.
// Instrumental (official YuE2 instrumental workflow, skills/yue2-music/instrumental): let YuE2 plan,
// move every Vocal note of the score to the Ins voice (scripts/yue2/yue2_abc.py), send only the
// section tags as lyrics and an "Instrumental, ..., no vocals, no singing, no choir, no spoken words."
// style. Empty lyrics alone (the old behaviour) still sang: Demucs found vocals in every one of
// The owner's "instrumental" tracks.

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const MODELS = Object.freeze({ full: 'yue2_3b_bf16.safetensors', int8: 'yue2_3b_int8_convrot.safetensors' });
const SHEETSAGE = 'sheetsage2_bf16.safetensors';
const PLANS = ['full', 'melody', 'off'];
const MIN_SECONDS = 10;
const MAX_SECONDS = 360; // UI cap (6 min). The node allows 900.
const DEFAULT_SECONDS = 150;
const NO_VOCALS = ['no vocals', 'no singing', 'no choir', 'no spoken words'];
const SECTIONS = ['Intro', 'Verse', 'Pre-Chorus', 'Chorus', 'Bridge', 'Interlude', 'Outro', 'Instrumental'];
// Sampling defaults from the node / yue2_generation_config.json.
const DEFAULTS = Object.freeze({ temperature: 1.0, topP: 0.95, topK: 100, repetitionPenalty: 1.2, cfgScale: 1.0,
  abc: { temperature: 0.7, topP: 0.9, topK: 30, repetitionPenalty: 1.005, penaltyWindow: 100, maxTokens: 8192 } });

function clampSeconds(s) {
  const n = Number(s);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_SECONDS;
  return Math.min(MAX_SECONDS, Math.max(MIN_SECONDS, Math.round(n)));
}
function num(v, lo, hi, dflt) { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt; }
function normPlan(p) { return PLANS.includes(p) ? p : 'full'; }
function normAbc(text) { return String(text || '').replace(/\r\n?/g, '\n'); }

/** Same rule as the official instrumental prepare step. */
function instrumentalStyle(style) {
  let s = String(style || '').trim().replace(/[.,\s]+$/, '');
  if (!s) s = 'Expressive instrumental music';
  if (!/^instrumental\b/i.test(s)) s = 'Instrumental, ' + s;
  for (const c of NO_VOCALS) if (!s.toLowerCase().includes(c)) s += ', ' + c;
  return s + '.';
}

/** Section tags the planner gets for an instrumental, longer songs get more sections. */
function instrumentalPlanTags(seconds) {
  const s = clampSeconds(seconds);
  const parts = s <= 60 ? ['Intro', 'Verse', 'Chorus', 'Outro']
    : s <= 150 ? ['Intro', 'Verse', 'Chorus', 'Verse', 'Chorus', 'Outro']
      : s <= 240 ? ['Intro', 'Verse', 'Chorus', 'Verse', 'Chorus', 'Bridge', 'Chorus', 'Outro']
        : ['Intro', 'Verse', 'Chorus', 'Interlude', 'Verse', 'Chorus', 'Bridge', 'Chorus', 'Chorus', 'Outro'];
  return parts.map((p) => '[' + p + ']').join('\n\n') + '\n';
}

/** True when the lyrics have any real words outside the [section] tags. */
function hasWords(lyrics) {
  return String(lyrics || '').split(/\r?\n/).some((l) => l.trim() && !/^\s*\[[^\]]*\]\s*$/.test(l));
}

/** "full" when the score carries chord symbols on its music lines, else "melody". */
function scoreMode(abc) {
  const lines = normAbc(abc).split('\n').filter((l) => l && !/^[A-Za-z]:|^%/.test(l));
  return lines.some((l) => /"[^"\n]+"/.test(l)) ? 'full' : 'melody';
}

/** Bars in one music line: '|'-separated bars, a multi-bar rest Z2..Z4 counts as that many. */
function barsIn(line) {
  const parts = line.split('|').slice(0, -1);
  let n = 0;
  for (const b of parts) { const z = /^\s*Z(\d+)?\s*$/.exec(b); n += z ? Number(z[1] || 1) : 1; }
  return n;
}

function tempoOf(t) {
  const q = /^Q:\s*1\/4\s*=\s*(\d+(?:\.\d+)?)/m.exec(t);
  const m = /^M:\s*(\d+)\/(\d+)/m.exec(t);
  return q && m ? { bpm: Number(q[1]), quarters: Number(m[1]) * 4 / Number(m[2]) } : null;
}

/** Seconds of the Ins voice in a block of score lines. */
function insSeconds(lines, tempo) {
  let bars = 0, inIns = false;
  for (const line of lines) {
    if (/^V:/.test(line)) { inIns = /^V:\s*Ins\b/.test(line); continue; }
    if (/^%/.test(line) || !line.trim()) continue;
    if (inIns) bars += barsIn(line);
  }
  return bars * tempo.quarters * 60 / tempo.bpm;
}

/** Nominal song length of a native score, from its bars, meter and tempo. */
function scoreSeconds(abc) {
  const t = normAbc(abc);
  const tempo = tempoOf(t);
  if (!tempo) return null;
  const s = insSeconds(t.split('\n'), tempo);
  return s ? Math.round(s) : null;
}

/**
 * Fit a YuE2 plan into the chosen length by dropping whole middle sections, keeping the first
 * section and the last one (the outro), so the song ends instead of being cut off. Leaves the
 * score alone when it already fits, has no section marks, or changes meter or key midway.
 */
function fitScore(abc, seconds) {
  const t = normAbc(abc);
  const tempo = tempoOf(t);
  const lines = t.split('\n');
  const first = lines.findIndex((l) => /^% /.test(l));
  if (!tempo || first < 0) return { abc: t, changed: false };
  const head = lines.slice(0, first);
  const sections = [];
  for (const line of lines.slice(first)) {
    if (/^% /.test(line)) sections.push({ label: line.slice(2).trim(), lines: [line] });
    else sections[sections.length - 1].lines.push(line);
  }
  if (sections.some((sec) => sec.lines.some((l) => /^(M|K):|\[K:/.test(l)))) return { abc: t, changed: false };
  for (const sec of sections) sec.seconds = insSeconds(sec.lines, tempo);
  const total = sections.reduce((a, sec) => a + sec.seconds, 0);
  const target = clampSeconds(seconds);
  if (total <= target * 1.05 || sections.length < 3) return { abc: t, changed: false, before: Math.round(total), after: Math.round(total) };
  const last = sections[sections.length - 1];
  const keep = [sections[0]];
  let used = sections[0].seconds + last.seconds;
  for (const sec of sections.slice(1, -1)) {
    if (used + sec.seconds > target) break;
    keep.push(sec); used += sec.seconds;
  }
  keep.push(last);
  const out = [...head, ...keep.flatMap((sec) => sec.lines)].join('\n');
  return { abc: out.endsWith('\n') ? out : out + '\n', changed: true, before: Math.round(total), after: Math.round(used), dropped: sections.length - keep.length, labels: keep.map((sec) => sec.label) };
}

/** Choose the checkpoint: full precision when ComfyUI lists it, int8 as the fallback. */
function pickCheckpoint(available, want = 'auto') {
  const has = (n) => (available || []).some((a) => a === n || String(a).endsWith('/' + n) || String(a).endsWith('\\' + n));
  const name = (n) => (available || []).find((a) => a === n || String(a).endsWith('/' + n) || String(a).endsWith('\\' + n)) || n;
  if (want === 'int8') return has(MODELS.int8) ? { name: name(MODELS.int8), precision: 'int8', fallback: false } : null;
  if (has(MODELS.full)) return { name: name(MODELS.full), precision: 'bf16', fallback: false };
  if (has(MODELS.int8)) return { name: name(MODELS.int8), precision: 'int8', fallback: true, why: 'The full-precision file is not installed, so the smaller int8 copy runs.' };
  return null;
}

function planGraph({ ckpt, style, lyrics, seed, mode }) {
  const a = DEFAULTS.abc;
  return {
    '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: ckpt } },
    '2': { class_type: 'YuE2GenerateABC', inputs: { clip: ['1', 1], style, lyrics, seed, mode: mode === 'melody' ? 'melody' : 'full', max_abc_tokens: a.maxTokens, temperature: a.temperature, top_p: a.topP, top_k: a.topK, repetition_penalty: a.repetitionPenalty, penalty_window: a.penaltyWindow } },
    '3': { class_type: 'PreviewAny', inputs: { source: ['2', 0] } },
  };
}

function coverGraph({ audioName, mode = 'melody' }) {
  return {
    '1': { class_type: 'LoadAudio', inputs: { audio: audioName } },
    '2': { class_type: 'AudioEncoderLoader', inputs: { audio_encoder_name: SHEETSAGE } },
    '3': { class_type: 'SheetSage2AudioToABC', inputs: { audio_encoder: ['2', 0], audio: ['1', 0], mode: mode === 'full' ? 'full' : 'melody' } },
    '4': { class_type: 'PreviewAny', inputs: { source: ['3', 0] } },
  };
}

function musicGraph({ ckpt, style, lyrics, abc, seed, mode, seconds, temperature, topP, topK, repetitionPenalty, cfgScale, prefix = 'MusicStudio' }) {
  const music = { clip: ['15', 1], style, lyrics, abc: abc || '', seed, mode: mode === 'melody' ? 'melody' : 'full', max_duration: clampSeconds(seconds),
    temperature: num(temperature, 0.1, 2, DEFAULTS.temperature), top_p: num(topP, 0.5, 1, DEFAULTS.topP), top_k: Math.round(num(topK, 1, 1000, DEFAULTS.topK)),
    repetition_penalty: num(repetitionPenalty, 1, 2, DEFAULTS.repetitionPenalty) };
  // Leave cfg_scale out when unset so the node picks its own default (1.0 with a score, 1.01 without).
  if (cfgScale != null && cfgScale !== '' && Number.isFinite(Number(cfgScale))) music.cfg_scale = num(cfgScale, 0.5, 3, DEFAULTS.cfgScale);
  return {
    '15': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: ckpt } },
    '25': { class_type: 'YuE2GenerateMusic', inputs: music },
    '26': { class_type: 'PreviewAny', inputs: { source: ['25', 1] } },
    '18': { class_type: 'ConditioningZeroOut', inputs: { conditioning: ['25', 0] } },
    '5': { class_type: 'EmptyYuE2LatentAudio', inputs: { seconds: ['25', 1], batch_size: 1 } },
    '8': { class_type: 'KSampler', inputs: { model: ['15', 0], positive: ['25', 0], negative: ['18', 0], latent_image: ['5', 0], seed, steps: 32, cfg: 1.0, sampler_name: 'dpm_2', scheduler: 'sgm_uniform', denoise: 1.0 } },
    '9': { class_type: 'VAEDecodeAudio', inputs: { samples: ['8', 0], vae: ['15', 2] } },
    '10': { class_type: 'SaveAudio', inputs: { audio: ['9', 0], filename_prefix: prefix } },
  };
}

/** First text a PreviewAny node showed in a /history entry. */
function previewText(entry, nodeId) {
  const t = entry && entry.outputs && entry.outputs[nodeId] && entry.outputs[nodeId].text;
  return Array.isArray(t) && t.length ? String(t[0]) : null;
}

/** Run scripts/yue2/yue2_abc.py (standard library only) with one JSON request. */
function abcTool(python, op, abc, extra = {}, { root = __dirname, timeoutMs = 60000 } = {}) {
  const script = path.join(root, 'scripts', 'yue2', 'yue2_abc.py');
  return new Promise((resolve) => {
    if (!python || !fs.existsSync(python)) { resolve({ ok: false, error: 'Python for the score tools was not found.' }); return; }
    const child = spawn(python, ['-X', 'utf8', script], { windowsHide: true });
    let out = '', err = '';
    const timer = setTimeout(() => { try { child.kill(); } catch {} }, timeoutMs);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, error: e.message }); });
    child.on('close', () => {
      clearTimeout(timer);
      try { resolve(JSON.parse(out)); } catch { resolve({ ok: false, error: (err || out || 'score tool gave no answer').slice(0, 400) }); }
    });
    child.stdin.end(JSON.stringify({ op, abc: normAbc(abc), ...extra }));
  });
}

/**
 * Decide what each run sends, before any GPU work. Returns the steps the bridge runs:
 *   { cover: bool, plan: 'full'|'melody'|null, planStyle, planLyrics, style, lyrics, abc, instrumental, notes[] }
 */
function prepareRequest({ style, lyrics, instrumental, plan, abc, coverPath, seconds } = {}) {
  const notes = [];
  const inst = !!instrumental;
  let p = normPlan(plan);
  const userAbc = normAbc(abc).trim() ? normAbc(abc) : '';
  if (inst && p === 'off' && !userAbc && !coverPath) { p = 'full'; notes.push('Instrumental needs a score, so YuE2 writes one first (plan: melody and chords).'); }
  const words = hasWords(lyrics);
  const out = {
    cover: !!coverPath && !userAbc,
    plan: userAbc || coverPath || p === 'off' ? null : p,
    planMode: p === 'melody' ? 'melody' : 'full',
    style: inst ? instrumentalStyle(style) : String(style || '').trim(),
    lyrics: inst ? '' : String(lyrics || '').trim(),
    abc: userAbc,
    instrumental: inst,
    seconds: clampSeconds(seconds),
    notes,
  };
  out.planStyle = out.style;
  out.planLyrics = inst ? instrumentalPlanTags(out.seconds) : out.lyrics;
  if (!inst && !words) notes.push('You gave no words, so it may still sing its own. Tick No singing for just music.');
  if (inst && words) notes.push('No singing is on, so your words were not used.');
  return out;
}

module.exports = {
  MODELS, SHEETSAGE, PLANS, MIN_SECONDS, MAX_SECONDS, DEFAULT_SECONDS, NO_VOCALS, SECTIONS, DEFAULTS,
  clampSeconds, normPlan, normAbc, instrumentalStyle, instrumentalPlanTags, hasWords, scoreMode, scoreSeconds,
  fitScore, pickCheckpoint, planGraph, coverGraph, musicGraph, previewText, abcTool, prepareRequest,
};
