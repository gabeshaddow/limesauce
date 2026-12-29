'use strict';
// Viral edit engine: runs the passes on one clip with a style preset and renders it with local ffmpeg.
//   analyse (Whisper words, face centre, beat grid; CPU) -> pacing -> hook / cold open -> emphasis ->
//   ending point -> camera motion -> captions v2 (+ hook title, CTA) -> SFX + music bed -> B-roll ->
//   finish (framing, look, export) -> two-pass loudness -> optional style score (same metrics as the research).
// Every pass can be switched off per clip (passes = { hook, pacing, zooms, captions, sfx, broll, ending }).
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const pacing = require('./viral-pacing.cjs');
const hookM = require('./viral-hook.cjs');
const emph = require('./viral-emphasis.cjs');
const motion = require('./viral-motion.cjs');
const caps = require('./viral-captions.cjs');
const sfxM = require('./viral-sfx.cjs');
const fin = require('./viral-finish.cjs');
const broll = require('./viral-broll.cjs');
const spk = require('./viral-speakers.cjs');
const measure = require('./viral-measure.cjs');
const { styleScore } = require('./viral-score.cjs');
const { fq, run } = require('./clips-post.cjs');
const lc = require('./live-captions.cjs');

const PASSES = ['hook', 'pacing', 'zooms', 'captions', 'sfx', 'broll', 'ending', 'track'];
const r3 = (x) => Math.round(x * 1000) / 1000;
// x264 CRF of the captionless copy: one step better than the export so the caption burn adds no visible loss.
const NOCAP_CRF = 12;

/** Local-model marks to JSON and back (emphasisWords is a Set in the engine, an array on disk). */
function storeLlm(m) { return m ? { hookScores: m.hookScores || null, emphasisWords: m.emphasisWords ? [...m.emphasisWords] : null } : {}; }
function reviveLlm(m) { return m ? { hookScores: Array.isArray(m.hookScores) ? m.hookScores : null, emphasisWords: Array.isArray(m.emphasisWords) ? new Set(m.emphasisWords) : m.emphasisWords instanceof Set ? m.emphasisWords : null } : {}; }

/** Per-clip text-layer edits to JSON and back: { title: { on?, text? }, cta: { on?, text? } }, meaningful keys only. */
function storeLayers(layers) {
  if (!layers || typeof layers !== 'object') return null;
  const out = {};
  for (const k of ['title', 'cta']) {
    const l = layers[k];
    if (!l || typeof l !== 'object') continue;
    const e = {};
    if (l.on === false) e.on = false;
    if (l.text) {
      const t = String(l.text).trim().slice(0, k === 'title' ? 140 : 60);
      if (t) e.text = t;
    }
    if (e.on === false || e.text) out[k] = e;
  }
  return out.title || out.cta ? out : null;
}

/** Same edit? Compares the parts of two plan summaries that decide the cut (used before a backfill). */
function samePlan(a, b) {
  if (!a || !b) return false;
  const near = (x, y) => Math.abs(Number(x) - Number(y)) <= 0.02;
  const list = (x, y, f) => (x || []).length === (y || []).length && (x || []).every((v, i) => f(v, y[i]));
  return near(a.seconds, b.seconds) && a.segments === b.segments && list(a.cuts, b.cuts, near)
    && list(a.marks, b.marks, (m, n) => near(m.t, n.t) && m.w === n.w) && list(a.zooms, b.zooms, (m, n) => near(m.t0, n.t0) && near(m.t1, n.t1))
    && String((a.hook && a.hook.text) || '') === String((b.hook && b.hook.text) || '');
}

function runJson(bin, args, timeoutMs, signal = null) {
  return run(bin, args, { timeoutMs, signal }).then(r => {
    if (signal && signal.aborted) throw Object.assign(new Error('Cancelled.'), { cancelled: true });
    if (r.code !== 0) throw new Error(r.err.trim().split('\n').slice(-2).join(' ') || 'analysis failed');
    return JSON.parse(r.out.trim().split('\n').pop());
  });
}

/**
 * Pure planning step: everything except running ffmpeg. analysis = analyze.py output.
 * layers = per-clip text-layer edits: { title: { on?, text? }, cta: { on?, text? } }.
 * Returns the edit plan with segments, output words, marks, zooms, sfx, captions ASS, end point.
 */
function planEdit(analysis, preset, { passes = {}, llm = {}, platform = 'all', W = 1080, H = 1920, manualMarks = null, layers = null } = {}) {
  const R = preset.render || {};
  // A pass runs unless switched off per clip or in the style; passes[k] === true turns on a pass the style has off (e.g. music-promo captions).
  const on = (k) => passes[k] === true || (passes[k] !== false && (R[k] ? R[k].enabled !== false : true));
  const dur = Number(analysis.duration) || 0;
  const words = (analysis.words || []).filter(w => w.e > w.s);
  const speech = words.length >= 3;
  // 1. pacing
  let segs = speech && on('pacing') ? pacing.keepSegments(words, { start: 0, end: dur, ...(R.pacing || {}) }) : [{ start: 0, end: dur }];
  if (!segs.length) segs = [{ start: 0, end: dur }];
  // 2. hook
  let hk = { hook: null, coldOpen: false, title: null };
  if (speech && on('hook')) {
    hk = hookM.planHook(words, segs, { llmScores: llm.hookScores || null, ...(R.hook || {}) });
    segs = hk.segments;
    if (!hk.coldOpen) segs = hookM.trimLeadIn(segs, words, (R.hook && R.hook.maxLeadIn) || 0.25);
  }
  const total = pacing.totalLength(segs);
  // 3. emphasis (scored in source time, then re-timed)
  const rms = analysis.rms;
  const energyAt = rms ? (t) => rms.db[Math.min(rms.db.length - 1, Math.max(0, Math.round(t / rms.hop)))] : null;
  const scored = emph.scoreWords(words, { energyAt, llmWords: llm.emphasisWords || null });
  const outWords = pacing.remapWords(scored, segs);
  const E = R.emphasis || {};
  let marks = speech ? emph.pickMarks(outWords, { per10s: E.per10s || 1.5, minGap: E.minGap || 1.6, duration: total }) : [];
  if (Array.isArray(manualMarks)) {
    // marks dragged on the timeline (output seconds): snap each to the word under it
    marks = manualMarks.map(t => {
      const w = outWords.slice().sort((a, b) => Math.abs(a.s - t) - Math.abs(b.s - t))[0];
      return w && Math.abs(w.s - t) <= 1 ? { t: w.s, s: w.s, e: w.e, w: String(w.w).replace(/[^\w$%]/g, ''), score: 1, why: ['manual'] } : { t, s: t, e: t + 0.3, w: '', score: 1, why: ['manual'] };
    }).sort((a, b) => a.t - b.t);
  }
  // 4. ending
  const endType = on('ending') ? ((R.ending && R.ending.type) || 'hard') : 'hard';
  const end = speech ? fin.endPoint(outWords, total, endType) : total;
  const cuts = pacing.cutTimes(segs).filter(t => t < end);
  // 5. motion
  const M = R.zooms || {};
  const beats = analysis.beats ? pacing.remapTimes(analysis.beats, segs).filter(t => t < end) : null;
  let zooms = [];
  if (on('zooms')) {
    zooms = M.mode === 'beat' && beats && beats.length
      ? motion.beatZooms(beats, { everyBeats: M.everyBeats || 4, scale: (M.scales || [1.08])[0], hold: M.hold || 0.35, ease: M.ease != null ? M.ease : 0.06, duration: end })
      : motion.planZooms(marks.filter(m => m.t < end), { ...M, beats, beatSync: !!M.beatSync, cuts, duration: end });
  }
  // speaker tracking on a raw landscape source: crop follows the active speaker (viral-speakers)
  let cropPath = null, speakers = null;
  if (on('track') && analysis.speakers && (analysis.speakers.samples || []).length) {
    const c = analysis.content || { w: analysis.w || W, h: analysis.h || H };
    const F = R.framing || {};
    const sp = spk.planSpeakers(analysis.speakers, { words, rms: analysis.rms, duration: dur, cropFrac: (c.h * W / H) / c.w, minDwell: F.minDwell, minLead: F.minLead, margin: F.margin, voices: analysis.voices || null, minTurn: F.minTurn, minHold: F.minHold });
    const p = spk.remapPath(sp.path, segs).filter(x => x.t0 < end);
    if (p.length) { cropPath = p; speakers = { switches: sp.switches, shots: sp.shots.length, twoSpeakerShots: sp.twoSpeakerShots, minHeld: sp.minHeld, ease: F.ease != null ? F.ease : 0.3, ...(sp.voiceShots ? { voiceShots: sp.voiceShots } : {}) }; }
  }
  const cxAt = (t) => { if (!cropPath) return null; const p = cropPath.find(x => t >= x.t0 && t < x.t1) || cropPath[cropPath.length - 1]; return p.cx; };
  // face-centred zooms: each zoom aims at the face seen nearest its moment (output-frame fractions)
  const geo = frameGeometry(analysis);
  const facesOut = [];
  { let acc = 0; for (const g of segs) { for (const f of analysis.faces || []) if (f.t >= g.start && f.t <= g.end) facesOut.push({ ...f, t: acc + f.t - g.start }); acc += g.end - g.start; } }
  for (const z of zooms) {
    const mid = (z.t0 + z.t1) / 2;
    const near = facesOut.filter(f => Math.abs(f.t - mid) <= 1).sort((a, b) => Math.abs(a.t - mid) - Math.abs(b.t - mid))[0];
    if (near) { z.cx = Math.round(geo.toX(near.cx) * 1000) / 1000; z.cy = Math.round(Math.min(0.6, Math.max(0.3, near.cy)) * 1000) / 1000; }
    if (cropPath) { // the crop already follows the speaker: aim at that speaker's face inside the crop
      const sc = cxAt(mid);
      z.cx = Math.round(frameGeometry({ ...analysis, faceCx: sc }).toX(sc) * 1000) / 1000;
    }
  }
  // 6. captions + hook title + CTA. Per-clip text layers (layers) can remove the title card or end
  // card or reword them; with no layers the plan is exactly what it was before the feature.
  const C = R.captions || {};
  const capWords = outWords.filter(w => w.s < end);
  const L = layers || {};
  const hookTitle = (L.title && L.title.on === false) ? null
    : (L.title && L.title.text) ? { text: L.title.text, seconds: (R.hook && R.hook.titleSeconds) || 2.2 }
    : on('hook') && R.hook && R.hook.title !== false && hk.title ? { text: hk.title, seconds: R.hook.titleSeconds || 2.2 } : null;
  const cta = (L.cta && L.cta.on === false) ? null
    : (L.cta && L.cta.text) ? { text: L.cta.text, seconds: L.cta.seconds || (R.ending && R.ending.ctaSeconds) || 1.8 }
    : endType === 'cta' && R.ending && R.ending.ctaText ? { text: R.ending.ctaText, seconds: R.ending.ctaSeconds || 1.8 } : null;
  // jump cuts reach the captions so no line runs across one (the live track keeps them for the same ASS)
  const capCuts = lc.cleanCuts(cuts, end);
  let ass = caps.buildAss(on('captions') ? capWords : [], { c: on('captions') ? C : { ...C, style: 'none' }, marks, hook: hookTitle, W, H, platform, duration: end, cuts: capCuts });
  if (cta) ass += fin.ctaAss(cta.text, end, { seconds: cta.seconds || 1.8, H }) + '\n';
  // The same captions as data for the live caption editor (live-captions.assFor(track) === ass, tested).
  const captionTrack = lc.makeTrack({ words: capWords, marks, C, enabled: on('captions'), hook: hookTitle, cta,
    W, H, platform, duration: end, styleId: preset.id || null, styleName: preset.name || null, cuts: capCuts });
  // 7. SFX
  const S = R.sfx || {};
  const sfx = on('sfx') ? sfxM.placeSfx({ cuts, zooms, marks: marks.filter(m => m.t < end), duration: end, beats }, S) : [];
  // 8. B-roll slots (files assigned at render)
  const B = R.broll || {};
  const slots = on('broll') && B.enabled ? broll.pickSlots(capWords, { every: B.every || 4, length: B.length || 1.4, duration: end }) : [];
  return {
    segments: segs, total, end, words: capWords, marks, zooms, cuts, beats, sfx, ass, captionTrack, slots,
    title: hookTitle && hookTitle.text || null, cta: cta ? { text: cta.text, seconds: cta.seconds } : null,
    hook: hk.hook ? { text: hk.hook.text, coldOpen: hk.coldOpen, title: hookTitle && hookTitle.text } : null,
    endType, content: analysis.content || null, faceCx: cropPath ? cropPath[0].cx : analysis.faceCx != null ? analysis.faceCx : 0.5, faceCy: analysis.faceCy != null ? analysis.faceCy : 0.42,
    cropPath, speakers,
  };
}

/** Map a face x (fraction of the content box) to the 9:16 output frame after the cover crop. */
function frameGeometry(analysis, W = 1080, H = 1920) {
  const c = analysis.content || { w: analysis.w || W, h: analysis.h || H };
  const k = Math.max(W / c.w, H / c.h); const sw = c.w * k;
  const cx = analysis.faceCx != null ? analysis.faceCx : 0.5;
  const x0 = Math.max(0, Math.min(sw - W, sw * cx - W / 2));
  return { toX: (fx) => Math.max(0.2, Math.min(0.8, (fx * sw - x0) / W)) };
}

/** ffmpeg arguments for a plan. inputs: { src, still (loop), sfxFiles {name:file}, music, brollItems }. */
/** Clamp a preview window to the planned edit: { start, end, height, muted, crf }. */
function previewWindow(plan, { start = 0, seconds = 3, height = 360, muted = false, crf = 26 } = {}) {
  const len = Math.max(0.5, Math.min(Number(seconds) || 3, plan.end));
  const s0 = Math.max(0, Math.min(Number(start) || 0, plan.end - len));
  return { start: r3(s0), end: r3(s0 + len), height: Math.max(120, Math.round((Number(height) || 360) / 2) * 2), muted: !!muted, crf: Math.max(18, Math.min(34, Number(crf) || 26)) };
}

/**
 * preview = { start, seconds, height, muted }: the same graph cut to a short window and scaled down (live
 * previews and style-card loops). Frames outside the window are dropped right after the concat with their
 * timestamps kept, so zooms, captions, the speaker crop and the loop card land exactly where the export puts
 * them; only the encoder settings and the final scale differ.
 */
function renderArgs(plan, preset, { input, output, srcW, srcH, assFile, fontsDir, stillFile = null, sfxFiles = {}, musicFile = null, brollItems = [], encoder = 'x264', noSubs = false, crf = null, preview = null }) {
  const R = preset.render || {};
  const F = R.finish || {};
  const fps = F.fps || 30, W = 1080, H = 1920;
  const args = ['-y', '-hide_banner', '-loglevel', 'error', '-i', input];
  let idx = 1;
  const sfx = plan.sfx.filter(s => sfxFiles[s.sound]).map(s => ({ ...s, input: idx++ }));
  for (const s of sfx) args.push('-i', sfxFiles[s.sound]);
  const musicIn = musicFile ? idx++ : null;
  if (musicFile) args.push('-stream_loop', '-1', '-i', musicFile);
  const stillIn = stillFile ? idx++ : null;
  if (stillFile) args.push('-loop', '1', '-t', String(plan.end + 1), '-i', stillFile);
  const brIn = idx;
  args.push(...broll.brollInputs(brollItems)); idx += brollItems.length;
  const f = [];
  const n = plan.segments.length;
  // segments -> concat
  f.push(`[0:v]split=${n}${plan.segments.map((_, i) => `[vs${i}]`).join('')}`);
  f.push(`[0:a]asplit=${n}${plan.segments.map((_, i) => `[as${i}]`).join('')}`);
  plan.segments.forEach((s, i) => {
    f.push(`[vs${i}]trim=start=${s.start}:end=${s.end},setpts=PTS-STARTPTS[v${i}]`);
    f.push(`[as${i}]atrim=start=${s.start}:end=${s.end},asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo[a${i}]`);
  });
  const pw = preview ? previewWindow(plan, preview) : null;
  if (pw) {
    f.push(`${plan.segments.map((_, i) => `[v${i}][a${i}]`).join('')}concat=n=${n}:v=1:a=1[vcf][ac]`);
    f.push(`[vcf]trim=start=${pw.start}:end=${pw.end}[vc]`);
  } else f.push(`${plan.segments.map((_, i) => `[v${i}][a${i}]`).join('')}concat=n=${n}:v=1:a=1[vc][ac]`);
  // framing, look, motion
  f.push(`[vc]${fin.frameFilter({ srcW, srcH, W, H, cx: plan.faceCx, content: plan.content, fps, look: F.look || 'clean', sharpen: F.sharpen !== false, denoise: !!F.denoise, grain: F.grain, cxPath: plan.cropPath, ease: plan.speakers ? plan.speakers.ease : 0.3 })}[vf]`);
  let v = '[vf]';
  const mf = motion.motionFilter(plan.zooms, { W, H, cx: 0.5, cy: 0.42, kenBurns: (R.zooms && R.zooms.kenBurns) || 0, duration: plan.end });
  if (mf) { f.push(`${v}${mf}[vm]`); v = '[vm]'; }
  if (brollItems.length) { const b = broll.brollFilter(v, brollItems, brIn, { W, H }); f.push(...b.lines); v = b.out; }
  if (!noSubs) { f.push(`${v}subtitles=filename='${fq(assFile)}':fontsdir='${fq(fontsDir)}'[vs]`); v = '[vs]'; }
  if (R.progressBar) { const p = broll.progressBar(v, plan.end, { W, H }); f.push(...p.lines); v = p.out; }
  if (stillIn != null) { const l = fin.loopFilter(v, stillIn, plan.end, { W, H }); f.push(...l.lines); v = l.out; }
  f.push(pw ? `${v}trim=end=${pw.end},setpts=PTS-STARTPTS,scale=-2:${pw.height}:flags=bilinear,format=yuv420p[vout]` : `${v}trim=end=${plan.end},format=yuv420p[vout]`);
  // audio: sfx, bed, fade at the end
  let a = '[ac]';
  const g = sfxM.audioGraph(a, sfx, musicIn != null ? { input: musicIn, volume: (R.music && R.music.volume) || 0.12, duck: !(R.music && R.music.duck === false) } : null);
  f.push(...g.lines); a = g.out;
  f.push(`${a}atrim=end=${plan.end},afade=t=out:st=${Math.max(0, r3(plan.end - 0.15))}:d=0.15${pw ? `,atrim=start=${pw.start}:end=${pw.end},asetpts=PTS-STARTPTS` : ''}[aout]`);
  if (pw) {
    args.push('-filter_complex', f.join(';'), '-map', '[vout]', ...(pw.muted ? ['-an'] : ['-map', '[aout]', '-c:a', 'aac', '-b:a', '128k', '-ar', '48000']),
      '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', String(pw.crf), '-pix_fmt', 'yuv420p', '-r', String(fps), '-movflags', '+faststart', '-t', String(r3(pw.end - pw.start)), output);
    return args;
  }
  args.push('-filter_complex', f.join(';'), '-map', '[vout]', '-map', '[aout]', ...fin.exportArgs({ encoder, fps, crf: crf || F.crf || 17 }), '-r', String(fps), '-c:a', 'aac', '-b:a', '256k', '-ar', '48000', '-t', String(plan.end), output);
  return args;
}

const ASR_ENGINE = process.env.CC_CAPTIONS_ENGINE || 'auto';

function createViralEngine({ ffmpeg, ffprobe, python, scriptsDir, fontsDir, workDir, sfxDir, llm = null, mediaDirs = [] }) {
  async function probe(file) {
    const r = await run(ffprobe, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file], { timeoutMs: 60000 });
    if (r.code !== 0) throw new Error('ffprobe could not read ' + path.basename(file));
    const j = JSON.parse(r.out);
    const vs = j.streams.find(s => s.codec_type === 'video'); const as = j.streams.find(s => s.codec_type === 'audio');
    const [nn, dd] = String(vs.r_frame_rate).split('/').map(Number);
    return { w: vs.width, h: vs.height, fps: dd ? nn / dd : 30, duration: Number(j.format.duration), hasAudio: !!as, codec: vs.codec_name, bitrate: Number(j.format.bit_rate), pixFmt: vs.pix_fmt, audioRate: as ? Number(as.sample_rate) : null };
  }
  // Caption words (2026-10-25 head-to-head, docs/evolve/PHASE-CAPTIONS-UPGRADE.md): 'auto' = WhisperX
  // (large-v3-turbo + wav2vec2 alignment) with fallbacks, GPU only while ComfyUI is idle. CC_CAPTIONS_ENGINE
  // picks another (fw-small = the old default). A cached analysis made by another engine is redone, except
  // for a backfill (keepCache), which must rebuild the edit exactly as it was made.
  async function analyse(file, { beats = true, whisper = ASR_ENGINE, keepCache = false, signal = null } = {}) {
    const cache = file + '.viral-analysis.json';
    try {
      const st = fs.statSync(cache);
      if (st.mtimeMs >= fs.statSync(file).mtimeMs) {
        const a = JSON.parse(fs.readFileSync(cache, 'utf8'));
        const made = a.asr && a.asr.requested ? a.asr.requested : 'small';
        if (keepCache || made === whisper) return a;
      }
    } catch { /* none */ }
    const a = await runJson(python, [path.join(scriptsDir, 'analyze.py'), file, '--whisper', whisper, ...(beats ? ['--beats'] : [])], 20 * 60000, signal);
    fs.writeFileSync(cache, JSON.stringify(a));
    return a;
  }
  /** Faces + mouth motion per shot for speaker tracking (landscape sources only), cached next to the clip. */
  async function speakersOf(file, signal = null) {
    const cache = file + '.viral-speakers.json';
    try { const st = fs.statSync(cache); if (st.mtimeMs >= fs.statSync(file).mtimeMs) return JSON.parse(fs.readFileSync(cache, 'utf8')); } catch { /* none */ }
    const a = await runJson(python, [path.join(scriptsDir, 'speakers.py'), file], 20 * 60000, signal);
    fs.writeFileSync(cache, JSON.stringify(a));
    return a;
  }
  /** Who speaks when (scripts/viral/diarize.py over the Whisper words), cached next to the clip. */
  async function voicesOf(file, words, signal = null) {
    const cache = file + '.viral-voices.json';
    try { const st = fs.statSync(cache); if (st.mtimeMs >= fs.statSync(file).mtimeMs) return JSON.parse(fs.readFileSync(cache, 'utf8')); } catch { /* none */ }
    fs.mkdirSync(workDir, { recursive: true });
    const wf = path.join(workDir, `words-${Date.now().toString(36)}.json`);
    fs.writeFileSync(wf, JSON.stringify((words || []).map(w => ({ s: w.s, e: w.e }))));
    try {
      const a = await runJson(python, [path.join(scriptsDir, 'diarize.py'), file, '--words', wf], 20 * 60000, signal);
      fs.writeFileSync(cache, JSON.stringify(a));
      return a;
    } finally { try { fs.unlinkSync(wf); } catch { /* gone */ } }
  }
  async function llmMarks(analysis) {
    if (!llm || !(analysis.words || []).length) return {};
    const out = {};
    try {
      const sens = hookM.sentences(analysis.words);
      if (sens.length > 1) out.hookScores = hookM.parseLlmScores(await llm.complete(hookM.llmPrompt(sens.slice(0, 25))), Math.min(25, sens.length)).concat(new Array(Math.max(0, sens.length - 25)).fill(null));
      out.emphasisWords = emph.parseLlmWords(await llm.complete(emph.llmPrompt(analysis.words.map(w => w.w).join(' '))));
    } catch { /* model busy or off: heuristics only */ }
    return out;
  }
  /**
   * Edit one clip. Returns { output, plan, probe, loudness, score?, liveCaptions, timings }.
   * The edit is rendered without captions first and kept as the captionless copy for the live caption editor
   * (live-captions.cjs), then the captions are burned on top in a caption-only pass with the same ASS.
   * rebuild = { video, expect } re-renders only the captionless copy of an existing edit (backfill) and leaves
   * the burned video alone; when expect (the stored plan summary) differs from the new plan nothing is written.
   */
  async function edit(input, preset, { output, passes = {}, platform = 'all', score = false, useLlm = true, llmMarks: givenLlm = null, musicFile = null, encoder = 'x264', manualMarks = null, layers = null, onStep: onStep0 = () => {}, rebuild = null, signal = null } = {}) {
    // signal (own-engine jobs on jobs-core): Cancel stops at the next step and kills a running ffmpeg
    const onStep = (t) => { if (signal && signal.aborted) throw Object.assign(new Error('Cancelled.'), { cancelled: true }); onStep0(t); };
    fs.mkdirSync(workDir, { recursive: true });
    const timings = {};
    const tick = (k, t0) => { timings[k] = Math.round((Date.now() - t0) / 100) / 10; };
    const tAll = Date.now();
    onStep('Listening to the clip');
    const src = await probe(input);
    if (!src.hasAudio) throw new Error('The clip has no sound, so the edit passes cannot time anything.');
    const analysis = await analyse(input, { keepCache: !!rebuild, signal });
    const R0 = preset.render || {};
    const box = analysis.content || { w: analysis.w || src.w, h: analysis.h || src.h };
    if (passes.track !== false && !(R0.framing && R0.framing.track === false) && box.w / box.h >= 1.3) {
      onStep('Finding who is talking');
      try { analysis.speakers = await speakersOf(input, signal); } catch { if (signal && signal.aborted) throw Object.assign(new Error('Cancelled.'), { cancelled: true }); analysis.speakers = null; /* no model or no faces: median-face framing */ }
      // the voices decide WHO talks; faces only say where each voice sits. No model: mouth motion alone.
      const oldEdit = rebuild && rebuild.expect && rebuild.expect.speakers && !rebuild.expect.speakers.voiceShots; // rebuilt as it was made
      if (analysis.speakers && passes.voices !== false && !oldEdit && (analysis.words || []).length) {
        try { analysis.voices = await voicesOf(input, analysis.words, signal); } catch { if (signal && signal.aborted) throw Object.assign(new Error('Cancelled.'), { cancelled: true }); analysis.voices = null; }
      }
    }
    onStep('Planning the edit');
    const marks = givenLlm ? reviveLlm(givenLlm) : (useLlm ? await llmMarks(analysis) : {});
    const plan = planEdit(analysis, preset, { passes, llm: marks, platform, manualMarks, layers: storeLayers(layers) });
    const out = rebuild ? rebuild.video : (output || input.replace(/\.mp4$/i, '') + `_${preset.id}.mp4`);
    if (rebuild && rebuild.expect && !samePlan(summary(plan), rebuild.expect)) {
      return { ok: false, mismatch: true, error: 'This edit cannot be rebuilt exactly from the saved steps. Re-run style once to enable live captions.' };
    }
    const stamp = Date.now().toString(36);
    const assFile = path.join(workDir, `cap-${stamp}.ass`);
    fs.writeFileSync(assFile, lc.assFor(plan.captionTrack), 'utf8');
    let stillFile = null;
    if (plan.endType === 'loop') {
      stillFile = path.join(workDir, `still-${stamp}.png`);
      const s0 = plan.segments[0].start;
      const r = await run(ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-ss', String(s0 + 0.05), '-i', input, '-frames:v', '1', '-vf', fin.frameFilter({ srcW: src.w, srcH: src.h, cx: plan.faceCx, content: plan.content, look: (preset.render.finish || {}).look || 'clean' }), stillFile], { timeoutMs: 60000 });
      if (r.code !== 0) stillFile = null;
    }
    const man = plan.sfx.length ? await sfxM.ensureLibrary(sfxDir, { ffmpeg, run }) : {};
    const sfxFiles = Object.fromEntries(Object.entries(man).map(([k, v]) => [k, v.file]));
    const media = plan.slots.length ? broll.listMedia([...(preset.render.broll && preset.render.broll.dirs || []), ...mediaDirs]) : [];
    const brollItems = broll.assign(plan.slots, media);
    const R = preset.render || {};
    const F = R.finish || {};
    const bed = musicFile || (R.music && R.music.bed && R.music.file && fs.existsSync(R.music.file) ? R.music.file : null);
    const raw = path.join(workDir, `raw-${stamp}.mp4`);
    const sc = lc.sidecarPaths(out);
    fs.mkdirSync(sc.dir, { recursive: true });
    const nocapTmp = path.join(sc.dir, `${sc.base}.nocap-${stamp}.mp4`);
    const outTmp = path.join(path.dirname(out), `.${path.basename(out, '.mp4')}.burn-${stamp}.mp4`);
    onStep('Rendering');
    try {
      // 1. the whole edit without captions (higher quality: it is re-encoded once more by the caption burn)
      let t0 = Date.now();
      const rargs = (enc) => renderArgs(plan, preset, { input, output: raw, srcW: src.w, srcH: src.h, assFile, fontsDir, stillFile, sfxFiles, musicFile: bed, brollItems, encoder: enc, noSubs: true, crf: NOCAP_CRF });
      let r = await run(ffmpeg, rargs(encoder), { timeoutMs: 30 * 60000, signal });
      if (r.code !== 0 && encoder !== 'x264') r = await run(ffmpeg, rargs('x264'), { timeoutMs: 30 * 60000, signal });
      if (signal && signal.aborted) throw Object.assign(new Error('Cancelled.'), { cancelled: true });
      if (r.code !== 0) throw new Error('Render failed: ' + r.err.trim().split('\n').slice(-3).join(' '));
      tick('render', t0);
      onStep('Setting loudness');
      t0 = Date.now();
      const L = R.loudness || {};
      const meas = await sfxM.normalizeLoudness(raw, nocapTmp, { ffmpeg, run, I: L.I || -14, TP: L.TP || -1.5 });
      fs.rmSync(sc.nocap, { force: true });
      fs.renameSync(nocapTmp, sc.nocap);
      tick('loudness', t0);
      const editInputs = { input: String(input).replace(/\\/g, '/'), styleId: preset.id || null, passes, platform, manualMarks, llm: storeLlm(marks), encoder, crf: F.crf || 17, fps: F.fps || 30, musicFile: bed, layers: storeLayers(layers), plan: summary(plan), at: Date.now() };
      if (rebuild) {
        lc.writeSidecar(out, { nocap: sc.nocap, track: plan.captionTrack, edit: editInputs, source: 'backfill' });
        timings.total = Math.round((Date.now() - tAll) / 100) / 10;
        return { ok: true, rebuilt: true, output: out, nocap: sc.nocap, plan: summary(plan), timings };
      }
      // 2. caption-only burn (exactly what the live caption editor's Save runs)
      onStep('Burning the captions');
      t0 = Date.now();
      const bargs = (enc) => lc.burnArgs({ nocap: sc.nocap, assFile, fontsDir, output: outTmp, crf: F.crf || 17, fps: F.fps || 30, encoder: enc, progress: false });
      r = await run(ffmpeg, bargs(encoder), { timeoutMs: 30 * 60000, signal });
      if (r.code !== 0 && encoder !== 'x264') r = await run(ffmpeg, bargs('x264'), { timeoutMs: 30 * 60000, signal });
      if (signal && signal.aborted) throw Object.assign(new Error('Cancelled.'), { cancelled: true });
      if (r.code !== 0) throw new Error('Caption burn failed: ' + r.err.trim().split('\n').slice(-3).join(' '));
      fs.rmSync(out, { force: true });
      fs.renameSync(outTmp, out);
      tick('burn', t0);
      lc.writeSidecar(out, { nocap: sc.nocap, track: plan.captionTrack, edit: editInputs, source: 'engine' });
      timings.total = Math.round((Date.now() - tAll) / 100) / 10;
      const result = { ok: true, output: out, plan: summary(plan), keep: plan.segments.map(g => ({ start: g.start, end: g.end })), probe: await probe(out), loudnessBefore: meas, sfxLicences: plan.sfx.map(s => ({ sound: s.sound, licence: man[s.sound] && man[s.sound].licence })), liveCaptions: { nocap: sc.nocap, sidecar: sc.json }, timings };
      if (score) {
        onStep('Scoring the style');
        const rawM = await measure.runMeasure(out, { python, script: path.join(scriptsDir, 'measure.py'), whisper: 'small', ocr: true });
        result.metrics = measure.metricsFromRaw(rawM);
        result.score = styleScore(result.metrics, preset.targets || {});
      }
      return result;
    } finally {
      for (const f of [raw, assFile, stillFile, nocapTmp, outTmp]) if (f) fs.rmSync(f, { force: true });
    }
  }
  /** Read a cache file next to the clip only when it is newer than the clip (preview never starts slow models). */
  function cachedOnly(file, suffix) {
    try { const c = file + suffix; if (fs.statSync(c).mtimeMs >= fs.statSync(file).mtimeMs) return JSON.parse(fs.readFileSync(c, 'utf8')); } catch { /* none */ }
    return null;
  }
  /**
   * Fast preview of an edit: the SAME plan and the SAME filter graph as edit(), cut to a short window around
   * `start` (output seconds) and scaled to `height`, captions burned in the one pass, x264 ultrafast. No
   * loudness pass and no local-model call (stored marks are reused when given). signal cancels ffmpeg.
   * Returns { ok, output, window, plan, timings }.
   */
  async function previewEdit(input, preset, { output, start = 0, seconds = 3, height = 360, muted = false, passes = {}, platform = 'all', llmMarks: givenLlm = null, manualMarks = null, layers = null, signal = null } = {}) {
    fs.mkdirSync(workDir, { recursive: true });
    const timings = {}; const t0 = Date.now();
    const src = await probe(input);
    if (!src.hasAudio) throw new Error('The clip has no sound, so the edit passes cannot time anything.');
    const analysis = await analyse(input);
    timings.analyse = Math.round((Date.now() - t0) / 100) / 10;
    const R0 = preset.render || {};
    const box = analysis.content || { w: analysis.w || src.w, h: analysis.h || src.h };
    if (passes.track !== false && !(R0.framing && R0.framing.track === false) && box.w / box.h >= 1.3) {
      analysis.speakers = cachedOnly(input, '.viral-speakers.json');
      if (analysis.speakers && passes.voices !== false) analysis.voices = cachedOnly(input, '.viral-voices.json');
    }
    const marks = givenLlm ? reviveLlm(givenLlm) : {};
    const plan = planEdit(analysis, preset, { passes, llm: marks, platform, manualMarks, layers: storeLayers(layers) });
    const pw = previewWindow(plan, { start, seconds, height, muted });
    const stamp = 'pv' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const assFile = path.join(workDir, `cap-${stamp}.ass`);
    fs.writeFileSync(assFile, lc.assFor(plan.captionTrack), 'utf8');
    let stillFile = null;
    try {
      if (plan.endType === 'loop' && pw.end > plan.end - 0.5) {
        stillFile = path.join(workDir, `still-${stamp}.png`);
        const r = await run(ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-ss', String(plan.segments[0].start + 0.05), '-i', input, '-frames:v', '1', '-vf', fin.frameFilter({ srcW: src.w, srcH: src.h, cx: plan.faceCx, content: plan.content, look: (R0.finish || {}).look || 'clean' }), stillFile], { timeoutMs: 60000, signal });
        if (r.code !== 0) stillFile = null;
      }
      const man = plan.sfx.length && !muted ? await sfxM.ensureLibrary(sfxDir, { ffmpeg, run }) : {};
      const sfxFiles = Object.fromEntries(Object.entries(man).map(([k, v]) => [k, v.file]));
      const media = plan.slots.length ? broll.listMedia([...(R0.broll && R0.broll.dirs || []), ...mediaDirs]) : [];
      const brollItems = broll.assign(plan.slots, media);
      const bed = !muted && R0.music && R0.music.bed && R0.music.file && fs.existsSync(R0.music.file) ? R0.music.file : null;
      const out = output || path.join(workDir, `preview-${stamp}.mp4`);
      const tmp = out.replace(/\.mp4$/i, '') + `.part-${stamp}.mp4`;
      const t1 = Date.now();
      const r = await run(ffmpeg, renderArgs(plan, preset, { input, output: tmp, srcW: src.w, srcH: src.h, assFile, fontsDir, stillFile, sfxFiles, musicFile: bed, brollItems, preview: pw }), { timeoutMs: 5 * 60000, signal });
      if (signal && signal.aborted) { fs.rmSync(tmp, { force: true }); return { ok: false, cancelled: true, error: 'Preview cancelled.' }; }
      if (r.code !== 0) { fs.rmSync(tmp, { force: true }); throw new Error('Preview render failed: ' + r.err.trim().split('\n').slice(-3).join(' ')); }
      fs.rmSync(out, { force: true }); fs.renameSync(tmp, out);
      timings.render = Math.round((Date.now() - t1) / 100) / 10;
      timings.total = Math.round((Date.now() - t0) / 100) / 10;
      return { ok: true, output: out, window: { start: pw.start, end: pw.end, height: pw.height }, plan: summary(plan), timings };
    } finally {
      for (const f of [assFile, stillFile]) if (f) fs.rmSync(f, { force: true });
    }
  }
  /** Score an existing file against a preset (the before side of before/after). */
  async function scoreFile(file, preset) {
    const rawM = await measure.runMeasure(file, { python, script: path.join(scriptsDir, 'measure.py'), whisper: 'small', ocr: true });
    const metrics = measure.metricsFromRaw(rawM);
    return { metrics, score: styleScore(metrics, preset.targets || {}) };
  }
  return { edit, previewEdit, analyse, probe, scoreFile, planEdit, speakersOf, voicesOf };
}

function summary(plan) {
  return {
    segments: plan.segments.length, coldOpen: !!(plan.hook && plan.hook.coldOpen), hook: plan.hook, title: plan.title || null, cta: plan.cta && plan.cta.text || null,
    seconds: plan.end, sourceSeconds: plan.total,
    marks: plan.marks.map(m => ({ t: r3(m.t), w: m.w })), zooms: plan.zooms.map(z => ({ t0: z.t0, t1: z.t1, scale: z.scale, cx: z.cx, cy: z.cy })), cuts: plan.cuts,
    sfx: plan.sfx.map(s => ({ t: s.t, sound: s.sound, why: s.why })), broll: plan.slots.length, ending: plan.endType, words: plan.words.length,
    speakers: plan.speakers || null, cropPath: plan.cropPath || null,
  };
}

function defaultEngine({ dataDir, root = __dirname, llm = null }) {
  const home = os.homedir();
  const ffDir = require('./paths.cjs').FFMPEG_DIR;
  return createViralEngine({
    ffmpeg: path.join(ffDir, 'ffmpeg.exe'), ffprobe: path.join(ffDir, 'ffprobe.exe'),
    python: path.join(require('./paths.cjs').AGENT_APPS, 'viral-edit', '.venv', 'Scripts', 'python.exe'),
    scriptsDir: path.join(root, 'scripts', 'viral'), fontsDir: path.join(__dirname, 'config', 'lyrics-fonts'),
    workDir: path.join(dataDir, 'viral-scratch'), sfxDir: path.join(dataDir, 'viral-sfx'), llm,
  });
}

module.exports = { createViralEngine, defaultEngine, planEdit, renderArgs, previewWindow, summary, samePlan, storeLlm, reviveLlm, storeLayers, PASSES, NOCAP_CRF };
