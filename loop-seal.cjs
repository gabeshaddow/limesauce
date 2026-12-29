// Loop seam verification and the seal chain (hardening Phase 2: perfect seamless loops).
//
// verify(file): the wrap of a loop file (last frame -> first frame) measured two ways.
//   1. SSIM between the last and the first frame (ffmpeg ssim filter, all planes). Pass >= 0.97.
//   2. Optical-flow continuity across the seam (loop-flow.py, Farneback in the viral-edit venv): the mean flow of
//      the wrap pair and of the pairs right before and after it must stay within 2x the clip's median flow.
//   Pass = both. The report also carries the clip's own adjacent-frame SSIM (median and lowest) for context.
//
// seal(file): verify -> on failure the VACE join repair (one try plus one retry) -> on failure a short seam
// crossfade. The result is labelled 'verified', 'repaired' or 'crossfaded'; label() writes the same label into the
// file's metadata (stream copy, the picture is not touched).
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const SSIM_MIN = 0.97;
const FLOW_SPIKE_MAX = 2; // x the clip median
const LABELS = { verified: 'loop: verified', repaired: 'loop: repaired', crossfaded: 'loop: crossfaded' };

function run(exe, args, { timeoutMs = 30 * 60000 } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(exe, args, { windowsHide: true });
    const out = []; let err = '';
    p.stdout.on('data', (d) => out.push(d));
    p.stderr.on('data', (d) => { err += d; if (err.length > 2e6) err = err.slice(-1e6); });
    const t = setTimeout(() => { try { p.kill(); } catch {} }, timeoutMs);
    p.on('error', (e) => { clearTimeout(t); reject(e); });
    p.on('close', (code) => { clearTimeout(t); const o = Buffer.concat(out); if (code === 0) resolve({ out: o, err }); else reject(new Error(`${path.basename(exe)} exited ${code}: ${err.slice(-400)}`)); });
  });
}

/** Parse ffmpeg ssim stats lines ("n:1 Y:0.99 U:0.99 V:0.99 All:0.99 (20.1)") into the All values. */
function parseSsimStats(text) {
  const v = [];
  for (const m of String(text).matchAll(/All:([0-9.]+|inf)/g)) v.push(m[1] === 'inf' ? 1 : Number(m[1]));
  return v;
}
/** The summary line ffmpeg prints on stderr: "SSIM Y:0.99 (..) U:.. V:.. All:0.991 (20.4)". */
function parseSsimSummary(stderr) {
  const m = /SSIM [^\n]*All:([0-9.]+)/.exec(String(stderr));
  return m ? Number(m[1]) : null;
}
const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); const k = s.length >> 1; return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2; };
const r4 = (x) => (x == null ? null : Math.round(x * 10000) / 10000);

/** Pure verdict from the two measurements (unit-tested). */
function verdict({ ssim, flow }, { ssimMin = SSIM_MIN, spikeMax = FLOW_SPIKE_MAX } = {}) {
  const reasons = [];
  if (!(ssim >= ssimMin)) reasons.push(`SSIM last to first ${ssim == null ? 'unknown' : ssim.toFixed(4)} is under ${ssimMin}`);
  const fr = flow && flow.ok ? flow.seamWorst.ratio : null;
  if (fr == null) reasons.push('optical flow could not be measured');
  else if (fr > spikeMax) reasons.push(`flow spike at the seam: ${fr}x the clip median (limit ${spikeMax}x)`);
  return { pass: reasons.length === 0, reasons };
}

function createLoopVerify({ ffmpeg, ffprobe, python, flowScript = path.join(__dirname, 'loop-flow.py'), workDir } = {}) {
  async function frameCount(file) {
    const r = await run(ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-count_frames', '-show_entries', 'stream=nb_read_frames,r_frame_rate,width,height', '-of', 'json', file]);
    const s = (JSON.parse(String(r.out)).streams || [])[0] || {};
    const [a, b] = String(s.r_frame_rate || '0/1').split('/').map(Number);
    return { frames: Number(s.nb_read_frames) || 0, fps: b ? a / b : 0, width: s.width, height: s.height };
  }

  async function ssimWrap(file, n) {
    const fc = `[0:v]trim=start_frame=${n - 1},setpts=PTS-STARTPTS,format=yuv444p[a];[1:v]trim=end_frame=1,setpts=PTS-STARTPTS,format=yuv444p[b];[a][b]ssim`;
    const r = await run(ffmpeg, ['-hide_banner', '-nostats', '-i', file, '-i', file, '-filter_complex', fc, '-f', 'null', '-']);
    return parseSsimSummary(r.err);
  }

  async function ssimSteps(file) {
    // Adjacent pairs (i, i+1) in one pass; the stats go to stdout.
    const fc = '[0:v]format=yuv444p[a];[1:v]trim=start_frame=1,setpts=PTS-STARTPTS,format=yuv444p[b];[a][b]ssim=stats_file=-';
    const r = await run(ffmpeg, ['-hide_banner', '-nostats', '-v', 'error', '-i', file, '-i', file, '-filter_complex', fc, '-f', 'null', '-']);
    return parseSsimStats(String(r.out));
  }

  async function flow(file) {
    const r = await run(python, [flowScript, ffmpeg, file, '320', '2']);
    return JSON.parse(String(r.out).trim().split(/\r?\n/).pop());
  }

  /** Measure one loop file. Never throws: a failed measurement is a failed verification with the reason. */
  async function verify(file, opts = {}) {
    const t0 = Date.now();
    try {
      const p = await frameCount(file);
      if (p.frames < 4) return { ok: false, pass: false, file, reasons: [`only ${p.frames} frames`] };
      const [ssim, steps, fl] = await Promise.all([ssimWrap(file, p.frames), ssimSteps(file), flow(file)]);
      const v = verdict({ ssim, flow: fl }, opts);
      const { pairs, ...flowSummary } = fl || {};
      return {
        ok: true, pass: v.pass, reasons: v.reasons, file, frames: p.frames, fps: r4(p.fps), width: p.width, height: p.height,
        ssim: r4(ssim), ssimMin: opts.ssimMin || SSIM_MIN,
        stepSsim: { median: r4(median(steps)), lowest: r4(steps.length ? Math.min(...steps) : null) },
        flow: flowSummary, spikeMax: opts.spikeMax || FLOW_SPIKE_MAX,
        ms: Date.now() - t0,
      };
    } catch (e) {
      return { ok: false, pass: false, file, reasons: ['measurement failed: ' + String(e.message || e).slice(0, 300)], ms: Date.now() - t0 };
    }
  }

  /** Short seam crossfade: the last `fade` frames dissolve into the first `fade` (weights (j+1)/(fade+1), the same
   * frame-exact blend the one-shot uses) and playback starts at frame `fade`, so the wrap is (almost) an ordinary
   * frame step. dropFirst/dropLast skip locked still frames of first=last engines. Output n - drops - fade frames,
   * one GOP, near-lossless (a frozen room makes any keyframe re-quantisation at the wrap show in the flow check).
   * `exact` (weights j/(fade-1)) is kept for experiments only: on 4 real loops it measured 4 to 16x the clip median
   * flow at the seam against 1.1 to 2.8x for the default. */
  function crossfadeArgs({ input, out, n, fade, qp = 4, dropFirst = 0, dropLast = 0, exact = false }) {
    const m = n - dropFirst - dropLast;
    const F = Math.max(3, Math.min(fade, Math.floor(m / 3)));
    const fc = [
      `[0:v]trim=start_frame=${dropFirst}:end_frame=${dropFirst + m},setpts=PTS-STARTPTS,format=yuv444p,split=3[s0][s1][s2]`,
      `[s0]trim=start_frame=${F}:end_frame=${m - F},setpts=PTS-STARTPTS[main]`,
      `[s1]trim=start_frame=${m - F}:end_frame=${m},setpts=PTS-STARTPTS[tail]`,
      `[s2]trim=start_frame=0:end_frame=${F},setpts=PTS-STARTPTS[head]`,
      exact ? `[tail][head]blend=all_expr='A*(1-N/${F - 1})+B*(N/${F - 1})'[mix]` : `[tail][head]blend=all_expr='A*(1-(N+1)/${F + 1})+B*((N+1)/${F + 1})'[mix]`,
      '[main][mix]concat=n=2:v=1:a=0,format=yuv420p[v]',
    ].join(';');
    const g = String(m - F);
    return ['-y', '-hide_banner', '-v', 'error', '-i', input, '-filter_complex', fc, '-map', '[v]', '-an', '-c:v', 'libx264', '-qp', String(qp), '-preset', 'medium', '-pix_fmt', 'yuv420p', '-g', g, '-keyint_min', g, '-sc_threshold', '0', out];
  }

  /** The crossfade fallback picks where the seam lands. Measured on real Wan loops: the first frames after the locked
   * still settle fast, so a wrap that lands there is several times the clip's median flow even when it is an exact
   * frame step. Tries a few start trims and fade lengths, verifies each and keeps the pass with the lowest flow ratio
   * (or the lowest ratio if none passes). Every try is returned for the report. */
  async function crossfadeSearch(input, { out, drops = [1, 6, 12], fades = [8, 12, 16], dropLast = 0, opts = {} } = {}) {
    const p = await frameCount(input);
    const tries = [];
    let best = null;
    const base = out.replace(/\.mp4$/i, '');
    for (const dropFirst of drops) for (const fade of fades) for (const exact of [false]) {
      if (p.frames - dropFirst - dropLast < fade * 3) continue;
      const f = `${base}-d${dropFirst}-f${fade}${exact ? 'x' : 's'}.mp4`;
      await run(ffmpeg, crossfadeArgs({ input, out: f, n: p.frames, fade, dropFirst, dropLast, exact }));
      const v = await verify(f, opts);
      const r = v.flow && v.flow.seamWorst ? v.flow.seamWorst.ratio : Infinity;
      tries.push({ dropFirst, fade, weights: exact ? 'endpoint-exact' : 'soft', pass: !!v.pass, ssim: v.ssim, flowRatio: r });
      if (!best || (v.pass && !best.v.pass) || (v.pass === best.v.pass && r < best.r)) best = { f, v, r, dropFirst, fade, exact };
    }
    if (!best) throw new Error('The loop is too short for a seam crossfade.');
    fs.copyFileSync(best.f, out);
    for (const t of tries) { const f = `${base}-d${t.dropFirst}-f${t.fade}${t.weights === 'soft' ? 's' : 'x'}.mp4`; if (f !== out) try { fs.rmSync(f, { force: true }); } catch {} }
    return { file: out, tries, chosen: { dropFirst: best.dropFirst, fade: best.fade, weights: best.exact ? 'endpoint-exact' : 'soft' } };
  }

  /** Write the label into the file's metadata by stream copy (a sibling file is written, then renamed over). */
  async function label(file, status, extra = {}) {
    const tmp = file.replace(/(\.[^.]+)$/, '.label$1');
    const meta = { comment: LABELS[status], loop_status: status, ...extra };
    // -map_metadata -1: only the loop tags (copying the old ones through use_metadata_tags doubles them).
    const args = ['-y', '-hide_banner', '-v', 'error', '-i', file, '-map', '0', '-c', 'copy', '-map_metadata', '-1'];
    for (const [k, v] of Object.entries(meta)) args.push('-metadata', `${k}=${v}`);
    args.push('-movflags', '+faststart+use_metadata_tags', tmp);
    await run(ffmpeg, args);
    fs.renameSync(tmp, file);
    return readLabel(file);
  }
  async function readLabel(file) {
    const r = await run(ffprobe, ['-v', 'error', '-show_entries', 'format_tags', '-of', 'json', file]);
    const t = (JSON.parse(String(r.out)).format || {}).tags || {};
    return { comment: t.comment || null, loop_status: t.loop_status || null };
  }

  /**
   * The chain. `repair(file, attempt)` returns a repaired loop file or null (VACE join repair; the caller decides
   * whether the GPU may be used). `crossfade(file)` may be overridden (the oneshot re-encodes with its own encoder);
   * the default searches the seam position (crossfadeSearch), on `crossfadeSource` when given (a first=last loop
   * before its blend: its locked first and last frames are dropped).
   * Returns { label, status, file, reports: [{stage, attempt, report}], final }.
   */
  async function seal(file, { repair = null, crossfade = null, crossfadeSource = null, fadeFrames = null, onStep = () => {}, opts = {} } = {}) {
    const reports = [];
    onStep('Verifying the loop seam (SSIM and optical flow)');
    let v = await verify(file, opts);
    reports.push({ stage: 'as delivered', report: v });
    if (v.pass) return { status: 'verified', label: LABELS.verified, file, reports, final: v };
    if (repair) {
      for (const attempt of [1, 2]) {
        onStep(attempt === 1 ? 'Seam failed verification; running the VACE join repair' : 'Repair did not pass; retrying the VACE join repair once');
        let rf = null;
        try { rf = await repair(file, attempt); } catch (e) { reports.push({ stage: 'repair', attempt, error: String(e.message || e).slice(0, 300) }); continue; }
        if (!rf) { reports.push({ stage: 'repair', attempt, error: 'repair not available' }); break; }
        v = await verify(rf, opts);
        reports.push({ stage: 'repair', attempt, report: v });
        if (v.pass) return { status: 'repaired', label: LABELS.repaired, file: rf, reports, final: v };
      }
    }
    onStep('Falling back to a short seam crossfade');
    let cf, search = null;
    if (crossfade) cf = await crossfade(file);
    else {
      const src = crossfadeSource || file;
      const out = path.join(workDir || path.dirname(file), path.basename(src).replace(/(\.[^.]+)?$/, '') + '-xfade.mp4');
      if (fadeFrames) {
        const p = await frameCount(src);
        await run(ffmpeg, crossfadeArgs({ input: src, out, n: p.frames, fade: fadeFrames, dropFirst: crossfadeSource ? 1 : 0, dropLast: crossfadeSource ? 1 : 0 }));
      } else search = await crossfadeSearch(src, { out, drops: crossfadeSource ? [1, 6, 12] : [0, 6, 12], dropLast: crossfadeSource ? 1 : 0, opts });
      cf = out;
    }
    v = await verify(cf, opts);
    reports.push({ stage: 'crossfade', report: v, ...(search ? { search: search.tries, chosen: search.chosen } : {}) });
    return { status: 'crossfaded', label: LABELS.crossfaded, file: cf, reports, final: v };
  }

  return { verify, seal, label, readLabel, crossfadeArgs, crossfadeSearch, frameCount };
}

const VACE_NEGATIVE = 'camera movement, pan, zoom, shake, people, text, logo, watermark, morphing, flicker, strobe, fast fire, explosion, smoke, blur, jitter';

/** VACE join-repair geometry: the join clip is the last K frames then the first K+1 (2K+1 frames, Wan wants 4k+1);
 * `ctx` frames at each end are kept as context and the middle is generated. Pure, unit-tested. */
function joinPlan(n, { K = 8, ctx = 4 } = {}) {
  const L = 2 * K + 1;
  if (n < 2 * L) throw new Error(`Loop too short for a join repair (${n} frames, needs ${2 * L}).`);
  if ((L - 1) % 4) throw new Error('Join length must be 4k+1.');
  return { K, ctx, L, genFrom: ctx, genTo: L - 1 - ctx, head: { from: K, to: 2 * K - ctx, loopFrom: 0, loopTo: K - ctx }, tail: { from: ctx, to: K - 1, loopFrom: n - K + ctx, loopTo: n - 1 }, mid: { from: K - ctx + 1, to: n - K + ctx - 1 } };
}
/** VACE size: the clip's own size when it fits 1280x720 (multiples of 16), else scaled to fit. */
function vaceSize(w, h) {
  const s = Math.min(1, 1280 / w, 720 / h);
  return { w: Math.max(16, Math.round((w * s) / 16) * 16), h: Math.max(16, Math.round((h * s) / 16) * 16) };
}
/** Wan 2.1 VACE graph that regenerates the masked middle of a join clip (control video + mask video on disk). */
function vaceJoinWorkflow({ control, mask, width, height, length, fps = 16, prompt, negative = VACE_NEGATIVE, seed = 1, steps = 20, cfg = 5, shift = 5, prefix = 'Fireplace/loop-join-repair' }) {
  return {
    '1': { class_type: 'UNETLoader', inputs: { unet_name: 'wan2.1_vace_14B_fp16.safetensors', weight_dtype: 'default' } },
    '2': { class_type: 'ModelSamplingSD3', inputs: { model: ['1', 0], shift } },
    '3': { class_type: 'CLIPLoader', inputs: { clip_name: 'umt5_xxl_fp8_e4m3fn_scaled.safetensors', type: 'wan', device: 'default' } },
    '4': { class_type: 'CLIPTextEncode', inputs: { text: prompt, clip: ['3', 0] } },
    '5': { class_type: 'CLIPTextEncode', inputs: { text: negative, clip: ['3', 0] } },
    '6': { class_type: 'VAELoader', inputs: { vae_name: 'wan_2.1_vae.safetensors' } },
    '10': { class_type: 'VHS_LoadVideoPath', inputs: { video: control, force_rate: 0, custom_width: width, custom_height: height, frame_load_cap: length, skip_first_frames: 0, select_every_nth: 1 } },
    '11': { class_type: 'VHS_LoadVideoPath', inputs: { video: mask, force_rate: 0, custom_width: width, custom_height: height, frame_load_cap: length, skip_first_frames: 0, select_every_nth: 1 } },
    '12': { class_type: 'ImageToMask', inputs: { image: ['11', 0], channel: 'red' } },
    '13': { class_type: 'ThresholdMask', inputs: { mask: ['12', 0], value: 0.5 } },
    '14': { class_type: 'ImageFromBatch', inputs: { image: ['10', 0], batch_index: 0, length: 1 } },
    '20': { class_type: 'WanVaceToVideo', inputs: { positive: ['4', 0], negative: ['5', 0], vae: ['6', 0], width, height, length, batch_size: 1, strength: 1.0, control_video: ['10', 0], control_masks: ['13', 0] } },
    '21': { class_type: 'KSampler', inputs: { seed, steps, cfg, sampler_name: 'uni_pc', scheduler: 'simple', denoise: 1, model: ['2', 0], positive: ['20', 0], negative: ['20', 1], latent_image: ['20', 2] } },
    '22': { class_type: 'TrimVideoLatent', inputs: { samples: ['21', 0], trim_amount: ['20', 3] } },
    '23': { class_type: 'VAEDecode', inputs: { samples: ['22', 0], vae: ['6', 0] } },
    '25': { class_type: 'ColorMatch', inputs: { image_ref: ['14', 0], image_target: ['23', 0], method: 'mkl', strength: 1.0, multithread: true } },
    '24': { class_type: 'VHS_VideoCombine', inputs: { images: ['25', 0], frame_rate: fps, loop_count: 0, filename_prefix: prefix, format: 'video/h264-mp4', pix_fmt: 'yuv420p', crf: 8, save_metadata: false, pingpong: false, save_output: true } },
  };
}

/**
 * The VACE join repair for one loop file: cut the join clip (last K + first K+1 frames), grey out its middle, let
 * Wan 2.1 VACE regenerate that middle from the context frames on both sides, then splice the generated frames back
 * over the wrap. With a fire mask only the fire region is replaced, so a frozen room stays pixel-identical.
 * `comfy` is media-kit's createComfyClient. Attempt 2 (the retry) uses a wider window and another seed.
 * Refuses to queue while ComfyUI has other work (never waits behind or cancels someone else's job).
 */
async function vaceJoinRepair({ comfy, ffmpeg, ffprobe, file, workDir, attempt = 1, mask = null, prompt = 'a cozy room with a fireplace, logs burning with calm natural flames, static camera, no camera movement', seed = 4242, steps = 20, isCancelled, onTick, requireIdle = true }) {
  const V = createLoopVerify({ ffmpeg, ffprobe });
  const p = await V.frameCount(file);
  const plan = joinPlan(p.frames, attempt === 1 ? { K: 8, ctx: 4 } : { K: 12, ctx: 4 });
  const { w: vw, h: vh } = vaceSize(p.width, p.height);
  fs.mkdirSync(workDir, { recursive: true });
  const base = path.join(workDir, `join-a${attempt}`);
  const fps = p.fps || 16;
  const n = p.frames, K = plan.K, L = plan.L;
  const grey = `drawbox=x=0:y=0:w=iw:h=ih:color=0x808080:t=fill:enable='between(n\\,${plan.genFrom}\\,${plan.genTo})'`;
  // The join clip, its grey-middle control and its mask (white = generate).
  const joinFc = `[0:v]split=2[x][y];[x]trim=start_frame=${n - K},setpts=PTS-STARTPTS[t];[y]trim=end_frame=${K + 1},setpts=PTS-STARTPTS[h];[t][h]concat=n=2:v=1:a=0,scale=${vw}:${vh}:flags=lanczos,setsar=1,format=yuv420p`;
  await run(ffmpeg, ['-y', '-hide_banner', '-v', 'error', '-i', file, '-filter_complex', `${joinFc},${grey}[v]`, '-map', '[v]', '-an', '-r', String(fps), '-c:v', 'libx264', '-qp', '0', '-pix_fmt', 'yuv420p', base + '-control.mp4']);
  await run(ffmpeg, ['-y', '-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', `color=black:s=${vw}x${vh}:r=${fps}:d=${(L + 0.5) / fps}`, '-vf', `trim=end_frame=${L},drawbox=x=0:y=0:w=iw:h=ih:color=white:t=fill:enable='between(n\\,${plan.genFrom}\\,${plan.genTo})',format=yuv444p`, '-an', '-c:v', 'libx264', '-qp', '0', base + '-mask.mp4']);
  if (requireIdle) {
    const q = await comfy.queue();
    if (q.running.length || q.pending.length) throw new Error(`ComfyUI is busy (${q.running.length} running, ${q.pending.length} waiting); the join repair only runs on an empty queue.`);
  }
  const wf = vaceJoinWorkflow({ control: base + '-control.mp4', mask: base + '-mask.mp4', width: vw, height: vh, length: L, fps, prompt, seed: seed + attempt * 101, steps, prefix: `Fireplace/loop-join-repair-a${attempt}` });
  const t0 = Date.now();
  const id = await comfy.submit(wf);
  const outs = await comfy.wait(id, { isCancelled: isCancelled || (() => false), onTick: onTick || (() => {}) });
  const gen = comfy.files(outs).find((x) => /\.(mp4|webm|mov)$/i.test(x) && fs.existsSync(x));
  if (!gen) throw new Error('The VACE join repair finished without a video file.');
  const gpuSec = Math.round((Date.now() - t0) / 1000);
  // Splice: generated head frames, the untouched middle, generated tail frames. A mask keeps the room as it was.
  const out = base + '-repaired.mp4';
  const inputs = ['-i', file, '-i', gen];
  const parts = [
    `[0:v]split=3[o1][o2][o3]`,
    `[o1]trim=start_frame=${n - K},setpts=PTS-STARTPTS[jt]`,
    `[o2]trim=end_frame=${K + 1},setpts=PTS-STARTPTS[jh]`,
    `[jt][jh]concat=n=2:v=1:a=0,format=gbrp[j]`,
    `[1:v]trim=end_frame=${L},setpts=PTS-STARTPTS,scale=${p.width}:${p.height}:flags=lanczos,setsar=1,format=gbrp[g]`,
  ];
  if (mask) { inputs.push('-i', mask); parts.push(`[2:v]scale=${p.width}:${p.height},format=gray,format=gbrp[m]`, `[j][g][m]maskedmerge,format=yuv420p,split=2[ga][gb]`); }
  else parts.push(`[g]format=yuv420p,split=2[ga][gb]`, `[j]nullsink`);
  parts.push(
    `[ga]trim=start_frame=${plan.head.from}:end_frame=${plan.head.to + 1},setpts=PTS-STARTPTS[A]`,
    `[o3]trim=start_frame=${plan.mid.from}:end_frame=${plan.mid.to + 1},setpts=PTS-STARTPTS,format=yuv420p[M]`,
    `[gb]trim=start_frame=${plan.tail.from}:end_frame=${plan.tail.to + 1},setpts=PTS-STARTPTS[B]`,
    `[A][M][B]concat=n=3:v=1:a=0[v]`,
  );
  await run(ffmpeg, ['-y', '-hide_banner', '-v', 'error', ...inputs, '-filter_complex', parts.join(';'), '-map', '[v]', '-an', '-r', String(fps), '-c:v', 'libx264', '-crf', '10', '-preset', 'medium', '-pix_fmt', 'yuv420p', '-g', String(n), out]);
  const q = await V.frameCount(out);
  if (q.frames !== n) throw new Error(`Join repair spliced ${q.frames} frames, expected ${n}.`);
  return { file: out, generated: gen, gpuSec, plan, size: { w: vw, h: vh }, promptId: id };
}

/** Compact one-line summary for job details and the UI. */
function summary(v) {
  if (!v) return '';
  if (!v.ok) return 'not measured: ' + (v.reasons || []).join('; ');
  return `SSIM last to first ${v.ssim} (min ${v.ssimMin}; clip steps median ${v.stepSsim.median}), seam flow ${v.flow.seamWorst.ratio}x the clip median (max ${v.spikeMax}x)`;
}

module.exports = { createLoopVerify, verdict, parseSsimStats, parseSsimSummary, summary, joinPlan, vaceSize, vaceJoinWorkflow, vaceJoinRepair, LABELS, SSIM_MIN, FLOW_SPIKE_MAX, run };
