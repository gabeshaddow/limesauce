// Text-driven video adjustments for Fireplace loops and similar clips.
//
// The owner describes an edit in plain English ("make the fire a little brighter and a touch
// warmer, trim it to 10 seconds"). The local 27B maps that to a small, deterministic set
// of ffmpeg adjustments and this module applies them to a NEW file (the original is never
// touched). Nothing is regenerated: brightness, contrast, saturation, gamma, colour
// temperature, sharpen, zoom, speed and trim only. If the request asks for something
// outside that list (adding, removing or replacing objects, new scenes), the planner
// returns no edits and says so in the summary.
//
// The chat function is injected (yt-pack createLocalLlm in the app, a fake in tests), so
// the ffmpeg side is fully testable without the model.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const O = require('./media-kit.cjs'); // runProc

// op -> { hint (shown to the model), apply(value, c) }. c = { vf, af, trimSec, w, h, hasAudio }.
const OPCODES = {
  brightness: { hint: 'brightness -0.15..0.15 (0 = no change)', apply: (v, c) => c.vf.push(`eq=brightness=${v.toFixed(3)}`) },
  contrast: { hint: 'contrast 0.8..1.4 (1 = no change)', apply: (v, c) => c.vf.push(`eq=contrast=${v.toFixed(3)}`) },
  saturation: { hint: 'saturation 0.5..1.8 (1 = no change)', apply: (v, c) => c.vf.push(`eq=saturation=${v.toFixed(3)}`) },
  gamma: { hint: 'gamma 0.7..1.4 (1 = no change)', apply: (v, c) => c.vf.push(`eq=gamma=${v.toFixed(3)}`) },
  temperature: { hint: 'colour temperature in Kelvin, 3500..9000 (6500 = neutral, lower = warmer)', apply: (v, c) => c.vf.push(`colortemperature=temperature=${Math.round(v)}`) },
  sharpen: { hint: 'sharpen 0.5..3.0 (about 1.0 = soften, 2.5 = much sharper)', apply: (v, c) => c.vf.push(`unsharp=5:5:${v.toFixed(2)}:5:5:0.0`) },
  zoom: { hint: 'zoom 1.0..1.6 (1.0 = no change; >1 crops in and scales back, frame size stays)', apply: (v, c) => { const f = (1 / v).toFixed(4); c.vf.push(`crop=iw*${f}:ih*${f}:floor((iw-iw*${f})/2)*2:floor((ih-ih*${f})/2)*2`, `scale=${c.w}:${c.h}:flags=lanczos`); } },
  speed: { hint: 'speed 0.5..1.5 (1.0 = no change; <1 slower, >1 faster)', apply: (v, c) => c.vf.push(`setpts=${(1 / v).toFixed(4)}*PTS`) },
  trim: { hint: 'trim: seconds to keep (only shorter than the current length, min 1)', apply: (v, c) => { c.trimSec = Math.min(c.trimSec, v); } },
};
const RANGES = { brightness: [-0.15, 0.15], contrast: [0.8, 1.4], saturation: [0.5, 1.8], gamma: [0.7, 1.4], temperature: [3500, 9000], sharpen: [0.5, 3], zoom: [1, 1.6], speed: [0.5, 1.5], trim: [1, 1e9] };
const clamp = (v, [lo, hi]) => { v = Number(v); if (!Number.isFinite(v)) return (lo + hi) / 2; return Math.min(hi, Math.max(lo, v)); };

/**
 * Model output -> { ok, summary, edits: [{op, value}] }. Tolerant of prose and code
 * fences; drops unknown ops; clamps values; drops a trim that would not shorten the file.
 */
function parseTuneJson(text, maxTrimSec) {
  const s = String(text || '').replace(/```[a-z]*\n?/g, ' ').trim();
  const m = s.match(/\{[\s\S]*\}/);
  if (!m) return { ok: false, error: 'The model did not return a JSON plan.' };
  let j; try { j = JSON.parse(m[0]); } catch { return { ok: false, error: 'The model plan was not valid JSON.' }; }
  if (!j || typeof j !== 'object') return { ok: false, error: 'The model plan was not an object.' };
  const summary = String(j.summary || 'Applied the requested adjustments.').slice(0, 300);
  const edits = [];
  for (const e of Array.isArray(j.edits) ? j.edits : []) {
    if (!e || typeof e !== 'object') continue;
    const op = String(e.op || '').toLowerCase();
    if (!OPCODES[op]) continue;
    let v = clamp(e.value, RANGES[op]);
    if (op === 'trim' && maxTrimSec != null) {
      v = Math.min(v, maxTrimSec);
      if (v >= maxTrimSec - 0.05) continue; // trimming to (about) the current length is a no-op
    }
    edits.push({ op, value: v });
  }
  return { ok: true, summary, edits };
}

function buildTunePrompt({ w, h, duration, fps, hasAudio, text }) {
  const lines = Object.entries(OPCODES).map(([op, d]) => '- ' + d.hint);
  return [
    { role: 'system', content: 'You map a plain-English video edit request to a short JSON plan of ffmpeg adjustments. Reply with a single JSON object only: no prose, no code fences. If the request asks for something outside the supported ops (adding or replacing objects, changing the scene), return an empty edits list and explain in summary that this needs a regeneration, not an adjustment.' },
    { role: 'user', content: [
      `Video: ${w}x${h}, ${Math.round(duration)} s, ${Math.round(fps)} fps${hasAudio ? ', with audio' : ', no audio'}.`,
      'Supported ops (op: allowed range):',
      ...lines,
      'Keep changes modest unless the request is explicit.',
      `Request: ${text}`,
      'Return exactly: {"summary":"one plain sentence of what will change","edits":[{"op":"<op>","value":<number>}]}',
    ].join('\n') },
  ];
}

/**
 * The one tune pipeline (Leftovers c): edits -> the ffmpeg filter chain. The final file (tune) and the
 * live draft frame (draftFrame) both come from here, so what the draft shows is what the file gets.
 */
function tuneChain(p, edits) {
  const c = { vf: [], af: [], trimSec: p.duration, w: p.width, h: p.height, hasAudio: p.hasAudio };
  for (const e of edits || []) if (OPCODES[e.op]) OPCODES[e.op].apply(clamp(e.value, RANGES[e.op]), c);
  return c;
}
/** Settings typed in directly (sliders) -> clean edits, dropping no-op values. */
const NEUTRAL = { brightness: 0, contrast: 1, saturation: 1, gamma: 1, temperature: 6500, sharpen: null, zoom: 1, speed: 1 };
function cleanEdits(list) {
  return (Array.isArray(list) ? list : []).filter((e) => e && OPCODES[e.op] && Number.isFinite(Number(e.value)))
    .map((e) => ({ op: e.op, value: Math.round(clamp(e.value, RANGES[e.op]) * 1000) / 1000 }))
    .filter((e) => NEUTRAL[e.op] === undefined || NEUTRAL[e.op] === null || Math.abs(e.value - NEUTRAL[e.op]) > 1e-6);
}

function createVideoTune({ ffmpeg, ffprobe, chat, onStep = () => {} }) {
  const step = (s) => { try { onStep(s); } catch {} };
  async function probe(file) {
    const r = await O.runProc(ffprobe, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file], { idleMs: 60000 });
    const j = JSON.parse(r.out);
    const v = (j.streams || []).find((s) => s.codec_type === 'video');
    const [n, d] = String((v && (v.avg_frame_rate !== '0/0' ? v.avg_frame_rate : v.r_frame_rate)) || '0/1').split('/').map(Number);
    return { duration: Number(j.format && j.format.duration) || 0, width: v ? v.width : 0, height: v ? v.height : 0, fps: d ? n / d : 0, hasAudio: (j.streams || []).some((s) => s.codec_type === 'audio') };
  }

  /**
   * Apply a text-described edit to a video. Returns { ok, changed, file, summary, edits, ... }.
   * The original file is never modified; the result is a new file next to it.
   */
  async function tune(file, text, { out = null, edits: given = null } = {}) {
    if (!file || !fs.existsSync(file)) return { ok: false, error: 'Video file not found.' };
    const req = String(text || '').trim();
    // Settings set directly (the sliders with their live draft frame) skip the model.
    const direct = Array.isArray(given) ? cleanEdits(given) : null;
    if (!direct && !req) return { ok: false, error: 'Describe the edit first.' };
    if (!direct && typeof chat !== 'function') return { ok: false, error: 'The local text model is not connected. Start the llama.cpp router and retry.' };
    // 'remove the text / logo / watermark / object' is not an adjustment: hand it to the shared removal step
    // (video-remove.cjs, the same one Clips uses) instead of refusing it.
    if (!direct) {
      const rm = require('./video-remove.cjs').intent(req);
      if (rm) return { ok: true, changed: false, removal: rm, summary: rm.auto ? `Removing the ${rm.what}: finding it automatically, then a one-frame preview.` : 'Mark the object with a box on the frame, then preview the removal.' };
    }
    const p = await probe(file);
    if (!p.width) return { ok: false, error: 'Could not read the video.' };
    let plan;
    if (direct) plan = { ok: true, summary: direct.length ? 'Applied the settings you set: ' + direct.map((e) => `${e.op} ${e.value}`).join(', ') + '.' : 'No setting differs from the original.', edits: direct };
    else try {
      step('Reading the request with the local model');
      const raw = await chat(buildTunePrompt({ w: p.width, h: p.height, duration: p.duration, fps: p.fps, hasAudio: p.hasAudio, text: req }), { maxTokens: 400, temperature: 0.2 });
      plan = parseTuneJson(raw, p.duration);
    } catch (e) { return { ok: false, error: 'The local text model did not answer (' + String(e.message || e).slice(0, 120) + '). If the llama.cpp router is not running, start it; if it is busy with another job, try again in a moment.' }; }
    if (!plan.ok) return { ok: false, error: plan.error };
    if (!plan.edits.length) return { ok: true, changed: false, summary: plan.summary, edits: [], reason: 'outside the supported adjustments' };

    step('Applying: ' + plan.edits.map((e) => e.op).join(', '));
    const base = path.basename(file).replace(/(\.[^.]+)?$/, '');
    const outp = out || path.join(path.dirname(file), base + '-tuned.mp4');
    const c = tuneChain(p, plan.edits);
    const args = ['-y', '-hide_banner', '-v', 'error'];
    if (c.trimSec < p.duration - 0.05) args.push('-t', c.trimSec.toFixed(3)); // input trim: keep this many source seconds
    args.push('-i', file);
    if (c.vf.length) args.push('-vf', c.vf.join(','));
    if (c.hasAudio) args.push(c.af.length ? ['-af', c.af.join(',')] : ['-c:a', 'copy']);
    else args.push('-an');
    args.push('-c:v', 'libx264', '-crf', '16', '-preset', 'medium', '-pix_fmt', 'yuv420p', outp);
    try { await O.runProc(ffmpeg, args, { onLine: () => {} }); } catch (e) { return { ok: false, error: 'The adjustment failed (' + String(e.message || e).slice(0, 160) + '). The original is untouched.' }; }
    if (!fs.existsSync(outp)) return { ok: false, error: 'The adjustment did not produce a file. The original is untouched.' };
    let q = null; try { q = await probe(outp); } catch {}
    return { ok: true, changed: true, file: outp, summary: plan.summary, edits: plan.edits, before: p, after: q ? { duration: q.duration, width: q.width, height: q.height } : null };
  }

  /**
   * A quick draft frame for the current settings: one frame at `at` seconds of the RESULT through the
   * same chain as tune(), scaled down for the screen. { ok, dataUrl, ms, at, chain }.
   */
  const probes = new Map();
  async function draftFrame(file, edits, { at = null, height = 360 } = {}) {
    if (!file || !fs.existsSync(file)) return { ok: false, error: 'Video file not found.' };
    const t0 = Date.now();
    const st = fs.statSync(file); const key = file + '|' + st.size + '|' + st.mtimeMs;
    const p = probes.get(key) || await probe(file); probes.set(key, p);
    const list = cleanEdits(edits);
    const c = tuneChain(p, list);
    const sp = (list.find((e) => e.op === 'speed') || {}).value || 1;
    const outAt = at == null ? Math.min(p.duration / sp / 2, 2) : Math.max(0, Number(at) || 0);
    const srcAt = Math.min(Math.max(0, p.duration - 0.05), outAt * sp); // setpts speed: output t = source t / speed
    const vf = [...c.vf.filter((x) => !/^setpts=/.test(x)), `scale=-2:${Math.max(120, Math.round(Number(height) / 2) * 2)}`].join(',');
    const r = await O.runProc(ffmpeg, ['-hide_banner', '-v', 'error', '-ss', srcAt.toFixed(3), '-i', file, '-frames:v', '1', '-vf', vf, '-f', 'image2pipe', '-vcodec', 'mjpeg', '-q:v', '4', '-'], { capture: true, idleMs: 30000 });
    return { ok: true, dataUrl: 'data:image/jpeg;base64,' + r.out.toString('base64'), ms: Date.now() - t0, at: outAt, sourceAt: srcAt, chain: c.vf, edits: list };
  }

  return { tune, probe, draftFrame, parseTuneJson, buildTunePrompt, OPCODES };
}

module.exports = { createVideoTune, parseTuneJson, buildTunePrompt, tuneChain, cleanEdits, OPCODES, RANGES };
