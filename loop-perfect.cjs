// Verified perfect-loop engine for Mission Control fireplace loops (hardening Phase 2).
//
// Chain for any existing loop file:
//   1. Verify the loop as-is (loop-seal.cjs: SSIM last to first >= 0.97 and no optical-flow spike above 2x the
//      clip median across the seam). A pass is labelled 'loop: verified' and the picture is left alone.
//   2. First=last loops (the Wan / VACE engines lock frame 0 and the last frame to the still) get the standard seam
//      fix the one-shot uses: freeze the room outside the fire, frame-exact blend at the join, one keyframe per loop.
//      If that verifies, 'loop: verified' (it is the pipeline's normal seam step).
//   3. Otherwise the Wan 2.1 VACE join repair regenerates the frames around the wrap (one try plus one retry, GPU,
//      only when ComfyUI's queue is empty): 'loop: repaired'.
//   4. Otherwise a short seam crossfade: 'loop: crossfaded'.
// The label goes into the job result, the UI and the output file's metadata (comment + loop_status tags).
// The old seam ratio (seamScore) is still reported as before/after so existing views keep their numbers.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const O = require('./media-kit.cjs'); // A (ffmpeg arg builders), fireMask, measureSeam, runProc
const S = require('./loop-seal.cjs');

function createPerfectLoop({ ffmpeg, ffprobe, python, workDir, comfy = null, allowGpu = true, onStep = () => {} }) {
  const step = (detail) => { try { onStep(detail); } catch {} };
  const V = S.createLoopVerify({ ffmpeg, ffprobe, python, workDir });

  async function probe(file) {
    const r = await O.runProc(ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-count_frames', '-show_entries', 'stream=width,height,r_frame_rate,nb_read_frames', '-of', 'json', file], { capture: true });
    const j = JSON.parse(r.out);
    const v = (j.streams || [])[0];
    const [num, den] = String(v.r_frame_rate || '0/1').split('/').map(Number);
    return { file, width: v.width, height: v.height, fps: den ? num / den : 0, frames: Number(v.nb_read_frames) || 0 };
  }

  // Grey frames for the old seam ratio (same grab the oneshot uses).
  const grab = async (file, vf = '', w = 64, h = 36) => {
    const args = O.A.frames({ input: file, w, h });
    if (vf) { const i = args.indexOf('-vf'); args[i + 1] = vf + ',' + args[i + 1]; }
    const r = await O.runProc(ffmpeg, args, { capture: true });
    const n = Math.floor(r.out.length / (w * h)); const fr = [];
    for (let i = 0; i < n; i++) fr.push(r.out.subarray(i * w * h, (i + 1) * w * h));
    return fr;
  };

  // Is this a first=last loop (frame 0 ~= last frame)? Engines lock both to the still; a hand-made clip usually is not.
  async function isFirstLast(file) {
    try {
      const fr = await grab(file);
      if (fr.length < 4) return false;
      const fd = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]); return s / a.length; };
      const step01 = fd(fr[0], fr[1]);
      return step01 > 0 && fd(fr[fr.length - 1], fr[0]) <= step01 * 1.5;
    } catch { return false; }
  }

  // Fire mask from the loop's own first frame (white = animate, the rest freezes).
  async function maskFrom(file, W, H) {
    try {
      const rgb = await O.runProc(ffmpeg, ['-v', 'error', '-i', file, '-frames:v', '1', '-vf', `scale=${W}:${H}:flags=area,format=rgb24`, '-f', 'rawvideo', 'pipe:1'], { capture: true });
      if (rgb.out.length < W * H * 3) return null;
      const m = O.fireMask(rgb.out, W, H);
      if (!m) return null;
      const f = path.join(workDir, 'perfectloop-mask.pgm');
      fs.writeFileSync(f, Buffer.concat([Buffer.from(`P5\n${W} ${H}\n255\n`), Buffer.from(m.mask)]));
      return { file: f, box: m.box, extras: m.extras.map((e) => e.box), width: W, height: H };
    } catch { return null; }
  }

  async function ratio(file, mk) {
    try { return await O.measureSeam(grab, file, false, mk ? mk.box : null, mk ? mk.extras : []); }
    catch (e) { return { ok: false, pass: false, error: String(e.message || e).slice(0, 200) }; }
  }

  // Standard seam fix for first=last loops: freeze the room + frame-exact blend, one keyframe per loop.
  async function standardFix(file, p, mk, base) {
    const masked = path.join(workDir, base + '-frozen.mp4');
    const blended = path.join(workDir, base + '-blended.mp4');
    let input = file;
    if (mk) { await O.runProc(ffmpeg, O.A.maskedLoop({ input: file, mask: mk.file, out: masked, w: p.width, h: p.height, crf: 10 }), { onLine: () => {} }); input = masked; }
    const fade = Math.max(8, Math.min(24, Math.round(p.fps / 2)));
    await O.runProc(ffmpeg, O.A.loopBlend({ input, out: blended, n: p.frames, fade, dropFirst: 1, dropLast: 1, crf: 10 }), { onLine: () => {} });
    const n = (await probe(blended)).frames;
    if (n < 3) throw new Error('The blended loop is too short.');
    // x264, one keyframe per loop (the wrap keyframe is the loop's own first frame), near-lossless QP 4: with the room
    // frozen, CRF 12 re-quantised the whole still room at the wrap keyframe and the flow check read it as a spike
    // (measured 3.09x at CRF 12, 1.70x at QP 4 on the same master).
    const enc = path.join(workDir, base + '-fixed.mp4');
    await O.runProc(ffmpeg, ['-y', '-hide_banner', '-v', 'error', '-i', blended, '-an', '-c:v', 'libx264', '-qp', '4', '-preset', 'medium', '-pix_fmt', 'yuv420p', '-g', String(n), '-keyint_min', String(n), '-sc_threshold', '0', enc], { onLine: () => {} });
    return { file: enc, source: input, start: 1 + Math.max(1, Math.min(fade, Math.floor((p.frames - 2) / 3))), method: mk ? 'room frozen outside the fire + frame-exact blend' : 'frame-exact blend' };
  }

  /**
   * The loop steps work on the picture only. This puts the clip's own sound back. The loop starts `off` frames into the
   * clip, so the sound starts there too and speech stays on the lips; the end fades into the sound just before
   * that start, so the join is not heard either. Returns 'none' (the clip has no sound), 'kept' or 'lost'.
   */
  async function keepSound(src, loop, out, { fps, frames, off }) {
    const has = (await O.runProc(ffprobe, ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=index', '-of', 'csv=p=0', src], { capture: true })).out;
    if (!String(has).trim()) return 'none';
    try {
      const D = frames / fps, at = off / fps, x = Math.min(at, 0.5, D / 3), t = (v) => v.toFixed(5);
      const main = `[0:a]atrim=start=${t(at)}:end=${t(at + D)},asetpts=PTS-STARTPTS,apad=whole_dur=${t(D)}`;
      // Without sound from before the start there is nothing to fade into: two very short fades keep the join from clicking.
      const fc = x >= 0.02
        ? `${main},afade=t=out:st=${t(D - x)}:d=${t(x)}:curve=qsin[m];[0:a]atrim=start=${t(at - x)}:end=${t(at)},asetpts=PTS-STARTPTS,afade=t=in:d=${t(x)}:curve=qsin,adelay=${Math.round((D - x) * 1000)}:all=1[h];[m][h]amix=inputs=2:duration=first:normalize=0[a]`
        : `${main},afade=t=in:d=0.01,afade=t=out:st=${t(D - 0.01)}:d=0.01[a]`;
      await O.runProc(ffmpeg, ['-y', '-hide_banner', '-v', 'error', '-i', src, '-i', loop, '-filter_complex', fc, '-map', '1:v:0', '-map', '[a]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-t', t(D), '-movflags', '+faststart', out], { onLine: () => {} });
      return 'kept';
    } catch (e) { stepLost(e); fs.copyFileSync(loop, out); return 'lost'; }
  }
  const stepLost = (e) => step('The sound could not be put back (' + String((e && e.message) || e).slice(0, 80) + ')');

  /**
   * Make a loop file loop seamlessly, verified. Returns { ok, file, status, label, method, verification, reports,
   * before, after, preview, frames, changed }.
   */
  async function perfectLoop(file, { out = null, onStep: step2 = null, useGpu = allowGpu, repairImpl = null } = {}) {
    const stepf = step2 || step;
    if (!file || !fs.existsSync(file)) return { ok: false, error: 'Loop file not found.' };
    const p = await probe(file);
    if (!p.frames) return { ok: false, error: 'Could not read frames from the clip.' };
    fs.mkdirSync(workDir, { recursive: true });
    const base = path.basename(file).replace(/(\.[^.]+)?$/, '');
    const finalOut = out || path.join(path.dirname(file), base + '-perfectloop.mp4');

    stepf('Verifying the loop as-is (SSIM and optical flow at the seam)');
    const before = await ratio(file, null);
    const asIs = await V.verify(file);
    const reports = [{ stage: 'as-is', report: asIs }];
    let mk = null, candidate = file, method = 'none', xfSource = null, start = 0;
    // The standard fix applies to fireplace loops (a fire box is found: the room freezes around it) and to other
    // first=last loops. Measured on the 8 real Wan/VACE loop-raw files: after VAE decode and ColorMatch the locked
    // first and last frames are no longer close in pixels (wrap 0.44 to 0.94 of a far-apart pair), so the fire box,
    // not first=last, is what identifies them.
    if (!asIs.pass) mk = await maskFrom(file, p.width, p.height);
    if (!asIs.pass && (mk || await isFirstLast(file))) {
      stepf(mk ? 'Freezing the room outside the fire and blending the join' : 'Blending the join');
      try { const f = await standardFix(file, p, mk, base); candidate = f.file; method = f.method; xfSource = f.source; start = f.start; }
      catch (e) { stepf('The standard seam fix failed (' + String(e.message || e).slice(0, 80) + ')'); }
    }
    const repair = repairImpl || (useGpu && comfy ? async (src, attempt) => {
      const r = await S.vaceJoinRepair({ comfy, ffmpeg, ffprobe, file: src, workDir: path.join(workDir, 'join'), attempt, mask: mk ? mk.file : null, onTick: (t) => stepf(`VACE join repair (try ${attempt} of 2): ${t.state}${t.pct != null ? ' ' + t.pct + '%' : ''}`) });
      reports.push({ stage: 'repair-run', attempt, gpuSec: r.gpuSec, generated: r.generated, plan: r.plan });
      return r.file;
    } : null);
    const sealed = asIs.pass ? { status: 'verified', label: S.LABELS.verified, file, reports: [], final: asIs } : await V.seal(candidate, { repair, crossfadeSource: xfSource, onStep: stepf });
    reports.push(...sealed.reports.map((r) => (r.stage === 'as delivered' ? { ...r, stage: method === 'none' ? 'as-is' : 'standard fix' } : r)));
    if (asIs.pass) method = 'none';
    else if (sealed.status === 'repaired') method = (method === 'none' ? '' : method + ' + ') + 'VACE join repair';
    else if (sealed.status === 'crossfaded') method = (method === 'none' ? '' : method + ' + ') + 'short seam crossfade';

    fs.mkdirSync(path.dirname(finalOut), { recursive: true });
    let sound = 'same';
    if (sealed.file === file) fs.copyFileSync(file, finalOut);
    else {
      stepf('Putting the sound back');
      const cut = sealed.reports.map((r) => r.chosen).find(Boolean); // the crossfade starts from the clip itself again
      sound = await keepSound(file, sealed.file, finalOut, { fps: p.fps, frames: (await probe(sealed.file)).frames, off: cut ? cut.dropFirst + cut.fade : start });
      if (sound === 'none') fs.copyFileSync(sealed.file, finalOut);
    }
    const v = sealed.final;
    await V.label(finalOut, sealed.status, { loop_ssim: String(v.ssim), loop_flow_ratio: String(v.flow && v.flow.seamWorst ? v.flow.seamWorst.ratio : ''), loop_verification: v.pass ? 'pass' : 'fail' });
    const after = await ratio(finalOut, mk);
    const fin = await probe(finalOut);

    let preview = null;
    try {
      preview = path.join(path.dirname(finalOut), base + '-perfectloop-preview-4x.mp4');
      await O.runProc(ffmpeg, O.A.seamPreview({ loop: finalOut, loopSec: fin.frames / (fin.fps || 30), out: preview }), { onLine: () => {} });
      if (!fs.existsSync(preview)) preview = null;
    } catch { preview = null; }

    return {
      ok: true, file: finalOut, status: sealed.status, label: sealed.label, method, changed: sealed.file !== file, sound,
      verification: { pass: v.pass, ssim: v.ssim, ssimMin: v.ssimMin, stepSsim: v.stepSsim, flowRatio: v.flow && v.flow.seamWorst ? v.flow.seamWorst.ratio : null, flowMedian: v.flow ? v.flow.median : null, spikeMax: v.spikeMax, reasons: v.reasons, summary: S.summary(v) },
      guaranteed: !!v.pass, before, after, preview, frames: fin.frames, reports,
      note: (v.pass ? `${sealed.label}. ${S.summary(v)}.` : `${sealed.label}, but the seam still fails verification: ${(v.reasons || []).join('; ')}. Check the preview.`) + (sound === 'lost' ? ' The sound could not be kept.' : ''),
    };
  }

  // Measure a loop WITHOUT changing it: the old seam ratio plus the Phase 2 verification report.
  async function measureLoop(file) {
    if (!file || !fs.existsSync(file)) return { ok: false, error: 'Loop file not found.' };
    const p = await probe(file);
    if (!p.frames) return { ok: false, error: 'Could not read frames from the clip.' };
    const seam = await ratio(file, null);
    const verification = python ? await V.verify(file) : null;
    return { ok: seam.ok, probe: p, seam, verification };
  }

  return { perfectLoop, probe, measureLoop };
}

module.exports = { createPerfectLoop };
