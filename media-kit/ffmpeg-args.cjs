'use strict';
// media-kit: ffmpeg argument builders (A), the bitrate-floor encode ladder and ffmpeg output parsers.
const F = require('./video-helpers.cjs');
const { SCENE_CROSSFADE_SEC, LUFS_TARGET } = require('./constants.cjs');

/** Video bitrate floor (YouTube upload guidance: 8 Mb/s for 1080p30 SDR, 35 to 45 for 4K60). A frozen room at
 * constant QP 16 with static grain encodes at only ~2 Mb/s, and that thin file bands in the dark fire glow after
 * YouTube recompresses it. Constant QP alone tops out near 6 Mb/s even at QP 1 (the room does not move), so the
 * ladder below switches to moving grain at a QP low enough to code that grain on every frame. Measured on
 * fo-mvdyllad's delivered loop: static QP 16 1.87 Mb/s seam 1.50x; moving grain QP 16 8.15 Mb/s but 2.08x (the
 * encoder drops grain on some frames); QP 15 12.7 Mb/s 1.86x; QP 14 18.4 Mb/s 1.58x; QP 13 27.9 Mb/s 1.30x. */
const FROZEN_LADDER = [
  { qp: 16, movingGrain: false }, { qp: 15, movingGrain: true }, { qp: 14, movingGrain: true },
  { qp: 13, movingGrain: true }, { qp: 12, movingGrain: true },
];
/** Pick the ladder rung to ship: the first that meets the floor with a passing seam; else the passing rung with the
 * highest bitrate; else the first rung (the old encode). Returns the index into `tries`. */
function pickFloorEncode(tries, floorMbps) {
  const ok = tries.findIndex((t) => t.mbps >= floorMbps && t.seamPass);
  if (ok >= 0) return ok;
  let best = -1;
  tries.forEach((t, i) => { if (t.seamPass && (best < 0 || t.mbps > tries[best].mbps)) best = i; });
  return best >= 0 ? best : 0;
}
/** Walk FROZEN_LADDER: encode each rung, measure video bitrate and the delivered seam, stop at the first rung that
 * meets the floor with a passing seam, re-encode the picked rung when it was not the last one tried.
 * encode(frozen) writes the loop; probe() -> { videoBitrate, bitrate }; seamOf() -> { pass, ratio, ... }. */
async function encodeWithFloor({ base, floorMbps, encode, probe, seamOf, ladder = FROZEN_LADDER, onRung = () => {} }) {
  const tries = [];
  for (const rung of ladder) {
    onRung(rung);
    await encode({ ...base, qp: rung.qp, movingGrain: rung.movingGrain });
    const pr = await probe();
    const mbps = Math.round((pr.videoBitrate || pr.bitrate || 0) / 1e4) / 100;
    let sm; try { sm = await seamOf(); } catch (e) { if (e.cancelled) throw e; sm = { pass: false, error: String(e.message).slice(0, 200) }; }
    tries.push({ ...rung, mbps, seamPass: !!sm.pass, seam: sm.ratio ?? null, measured: sm });
    if (mbps >= floorMbps && sm.pass) break;
  }
  const pick = pickFloorEncode(tries, floorMbps);
  const chosen = tries[pick];
  const frozen = { ...base, qp: chosen.qp, movingGrain: chosen.movingGrain };
  if (pick !== tries.length - 1) await encode(frozen);
  return { frozen, seam: chosen.measured, mbps: chosen.mbps, meetsFloor: chosen.mbps >= floorMbps, tries: tries.map(({ measured, ...r }) => r) };
}

// ---------- ffmpeg argument builders ----------
/** Filter chain that makes an audio bed loop-ready: the last `fade` seconds are crossfaded into the first `fade`
 * (equal power, qsin curves, since the two ends are uncorrelated noise) and the output starts `fade` seconds in, so
 * the bed's own end runs straight into its start. Looped with -stream_loop, every loop point is a crossfade, not a
 * cut (hardening Phase 2: no clicks at loop points). Output is `fade` seconds shorter than the input. */
function loopReadyChain(fade = 3) {
  return `asplit[lra][lrb];[lra]atrim=start=${fade},asetpts=PTS-STARTPTS[lrmain];[lrb]atrim=end=${fade},asetpts=PTS-STARTPTS[lrhead];[lrmain][lrhead]acrossfade=d=${fade}:c1=qsin:c2=qsin`;
}

const A = {
  // A synthesized crackle bed (ffmpeg noise + sparse pops). Labelled as synthesized everywhere; replace with a recording when one exists.
  crackleBed({ out, seconds = 600, seed = 7, fade = 3, loopReady = true }) {
    // Rendered `fade` seconds longer, then made loop-ready (tail crossfaded into the head) so -stream_loop never clicks.
    const d = loopReady ? seconds + fade : seconds;
    const fc = [
      `anoisesrc=color=brown:amplitude=0.35:seed=${seed}:sample_rate=48000:duration=${d},highpass=f=45,lowpass=f=380[rumble]`,
      `aevalsrc=exprs='if(lt(random(1)\\,0.00045)\\,(random(2)*2-1)\\,0)':s=48000:d=${d},bandpass=f=2600:width_type=q:w=0.8,volume=6[pops]`,
      `aevalsrc=exprs='if(lt(random(3)\\,0.0025)\\,(random(4)*2-1)*0.4\\,0)':s=48000:d=${d},highpass=f=3000,lowpass=f=9000,volume=2[ticks]`,
      `anoisesrc=color=pink:amplitude=0.02:seed=${seed + 1}:sample_rate=48000:duration=${d},highpass=f=1500[hiss]`,
      `[rumble][pops][ticks][hiss]amix=inputs=4:normalize=0,aformat=channel_layouts=stereo,alimiter=limit=0.1:attack=0.5:release=40:level=false,volume=7.5${loopReady ? ',' + loopReadyChain(fade) : ''}[out]`,
    ].join(';');
    return ['-y', '-hide_banner', '-v', 'error', '-filter_complex', fc, '-map', '[out]', '-ar', '48000', '-c:a', 'flac', out];
  },
  /** A recording made loop-ready: gentle compression (the raw file is quiet with sharp pops) and the last `fade`
   * seconds crossfaded into the first, so -stream_loop never clicks at the wrap. */
  recordedBed({ input, out, fade = 3 }) {
    const fc = `[0:a]aformat=channel_layouts=stereo,aresample=48000,highpass=f=35,acompressor=threshold=-34dB:ratio=3:attack=4:release=150:makeup=6,${loopReadyChain(fade)}[out]`;
    return ['-y', '-hide_banner', '-v', 'error', '-i', input, '-filter_complex', fc, '-map', '[out]', '-ar', '48000', '-c:a', 'flac', out];
  },
  rainBed({ out, seconds = 600, seed = 11, fade = 3 }) {
    const fc = `anoisesrc=color=pink:amplitude=0.4:seed=${seed}:sample_rate=48000:duration=${seconds + fade},highpass=f=350,lowpass=f=7000,tremolo=f=0.13:d=0.25,aformat=channel_layouts=stereo,${loopReadyChain(fade)}[out]`;
    return ['-y', '-hide_banner', '-v', 'error', '-filter_complex', fc, '-map', '[out]', '-ar', '48000', '-c:a', 'flac', out];
  },
  /** Full-length mix graph. Inputs: bed (looped), optional rain (looped), optional music concat list. */
  mix({ bed, rain, musicList, version = 'fire', targetSec, sleepFadeAt = 2700, out, loudnorm = null, measure = false }) {
    const T = Number(targetSec);
    const a = ['-y', '-hide_banner', '-nostats'];
    if (!measure) a.push('-progress', 'pipe:1');
    a.push('-stream_loop', '-1', '-i', bed);
    let idx = 1, rainIdx = -1, musicIdx = -1;
    if (rain) { a.push('-stream_loop', '-1', '-i', rain); rainIdx = idx++; }
    if (musicList) { a.push('-f', 'concat', '-safe', '0', '-i', musicList); musicIdx = idx++; }
    const parts = [];
    const withMusic = musicIdx >= 0;
    parts.push(`[0:a]atrim=end=${T.toFixed(3)},asetpts=PTS-STARTPTS,volume=${withMusic ? '0.22' : '1.0'}[bed]`);
    const mixIn = ['[bed]'];
    if (rainIdx >= 0) { parts.push(`[${rainIdx}:a]atrim=end=${T.toFixed(3)},asetpts=PTS-STARTPTS,volume=${withMusic ? '0.25' : '0.6'}[rain]`); mixIn.push('[rain]'); }
    if (withMusic) {
      let chain = `[${musicIdx}:a]aresample=48000,aformat=channel_layouts=stereo`;
      if (version === 'room') chain += ',lowpass=f=650,highpass=f=90,volume=-7dB,aecho=0.8:0.6:45|90:0.3|0.2';
      if (version === 'sleep') chain += `,afade=t=out:st=${Math.max(0, sleepFadeAt).toFixed(3)}:d=120`;
      parts.push(chain + '[music]');
      mixIn.push('[music]');
    }
    const ln = loudnorm
      ? `loudnorm=I=${LUFS_TARGET}:TP=-2:LRA=11:measured_I=${loudnorm.input_i}:measured_TP=${loudnorm.input_tp}:measured_LRA=${loudnorm.input_lra}:measured_thresh=${loudnorm.input_thresh}:offset=${loudnorm.target_offset}:linear=true:print_format=summary`
      : `loudnorm=I=${LUFS_TARGET}:TP=-2:LRA=11:print_format=json`;
    parts.push(`${mixIn.join('')}amix=inputs=${mixIn.length}:duration=first:normalize=0,afade=t=in:d=2,afade=t=out:st=${Math.max(0, T - 4).toFixed(3)}:d=4,${ln},aresample=48000[out]`);
    a.push('-filter_complex', parts.join(';'), '-map', '[out]', '-t', T.toFixed(3));
    if (measure) a.push('-f', 'null', '-');
    else a.push('-c:a', 'aac', '-b:a', '320k', '-ar', '48000', '-movflags', '+faststart', out);
    return a;
  },
  /** Encode the loop once at the exact delivery size: 10-bit HEVC (NVENC), light grain against banding.
   * `frozen` = { gop, qp } for a loop whose room is frozen: constant QP, one keyframe per loop and a static grain
   * pattern. With VBR and moving grain the encoder slowly re-draws the still room across the GOP and the keyframe
   * at the wrap jumps back (measured: whole-frame seam 2.23x VBR vs 1.73x constant QP on the same master). */
  encodeLoop({ input, out, w, h, fps, bitrate, maxrate, sleep = false, encoder = 'hevc_nvenc', grain = 3, frozen = null, gop: loopGop = 0 }) {
    const vf = [`scale=${w}:${h}:flags=lanczos:force_original_aspect_ratio=increase`, `crop=${w}:${h}`, 'setsar=1'];
    if (sleep) vf.push('eq=brightness=-0.035:saturation=0.92:gamma=0.95');
    if (grain > 0) vf.push(frozen && !frozen.movingGrain ? `noise=alls=${grain}` : `noise=alls=${grain}:allf=t`);
    vf.push('format=p010le');
    const a = ['-y', '-hide_banner', '-nostats', '-progress', 'pipe:1', '-r', String(fps), '-i', input, '-an', '-vf', vf.join(','), '-r', String(fps)];
    // frozen.movingGrain (bitrate floor ladder): the grain changes every frame at a constant QP.
    // GOP = the loop length (one IDR per loop) when known, so every loop point of a stream-copied long export is a
    // closed keyframe and no loop is ever re-encoded across a join.
    const gop = String(frozen ? frozen.gop : (loopGop || fps * 2));
    if (encoder === 'hevc_nvenc') {
      a.push('-c:v', 'hevc_nvenc', '-preset', 'p6', '-tune', 'hq');
      if (frozen) a.push('-rc', 'constqp', '-qp', String(frozen.qp || 16));
      else a.push('-rc', 'vbr', '-b:v', `${bitrate}M`, '-maxrate', `${maxrate}M`, '-bufsize', `${maxrate * 2}M`);
      a.push('-profile:v', 'main10', '-g', gop, '-forced-idr', '1');
    } else if (frozen) a.push('-c:v', 'libx265', '-preset', 'medium', '-pix_fmt', 'yuv420p10le', '-x265-params', `qp=${frozen.qp || 16}:keyint=${gop}:min-keyint=${gop}:no-open-gop=1:log-level=error`);
    else a.push('-c:v', 'libx265', '-preset', 'medium', '-b:v', `${bitrate}M`, '-maxrate', `${maxrate}M`, '-bufsize', `${maxrate * 2}M`, '-pix_fmt', 'yuv420p10le', '-x265-params', `keyint=${gop}:min-keyint=${gop}:no-open-gop=1:log-level=error`);
    a.push('-tag:v', 'hvc1', '-movflags', '+faststart', out);
    return a;
  },
  /** Loop the encoded picture to the exact length and mux the finished audio (stream copy, minutes not hours). */
  mux({ loop, audio, targetSec, out, metadata = null }) {
    // -stream_loop + stream copy: the loop is never re-encoded, every loop point is the loop's own first IDR (GOP = loop).
    const meta = [];
    for (const [k, v] of Object.entries(metadata || {})) if (v != null && v !== '') meta.push('-metadata', `${k}=${v}`);
    return ['-y', '-hide_banner', '-nostats', '-progress', 'pipe:1', '-stream_loop', '-1', '-i', loop, '-i', audio, '-map', '0:v:0', '-map', '1:a:0', '-c', 'copy', '-t', Number(targetSec).toFixed(3), ...(meta.length ? ['-map_metadata', '-1'] : []), ...meta, '-movflags', meta.length ? '+faststart+use_metadata_tags' : '+faststart', out];
  },
  /** Multi-clip scene pass, stage 1: crossfade the N scene clips [c0..cN-1] into one chain. Stage 2
   * (timelineWrap) then crossfades the chain's tail into c0's head, so the finished file's last frame is its
   * first frame: tiling it with -stream_loop + stream copy has a frame-perfect wrap (no cut, no re-encode at
   * any tile boundary). Only N inputs per call, so the command line stays tiny even for a 6 h render. */
  timelineChain({ files, secs, out, transition = SCENE_CROSSFADE_SEC, fps = 30 }) {
    const N = files.length;
    if (N < 2) throw new Error('timelineChain needs at least two clips.');
    const parts = [];
    let sum = 0, prev = '0:v';
    for (let k = 1; k < N; k++) {
      sum += secs[k - 1]; // sum of clip lengths 0..k-1
      const offset = sum - k * transition - 0.02; // margin: the chain's tail is cut off in stage 2 anyway
      const lab = k === N - 1 ? 'v' : `v${k}`;
      parts.push(`[${prev}][${k}:v]xfade=transition=fade:duration=${transition.toFixed(3)}:offset=${offset.toFixed(3)},format=yuv420p[${lab}]`);
      prev = lab;
    }
    const a = ['-y', '-hide_banner', '-nostats', '-progress', 'pipe:1'];
    for (const f of files) a.push('-i', f);
    a.push('-filter_complex', parts.join(';'), '-map', '[v]', '-an', '-r', String(fps), '-c:v', 'libx264', '-preset', 'medium', '-crf', '12', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out);
    return a;
  },
  /** Stage 2: the chain's last `tailSec` seconds crossfade into the first clip's first `tailSec` seconds. The
   * output ends exactly on the first clip's frame 0 (the file's first frame) - a frame-perfect loop wrap.
   * `chainDur` must be the ffprobe duration of the chain (the offset is frame-exact, not estimated). */
  timelineWrap({ input, firstClip, out, chainDur, transition = SCENE_CROSSFADE_SEC, fps = 30 }) {
    const T = transition;
    const a = ['-y', '-hide_banner', '-nostats', '-progress', 'pipe:1', '-i', input, '-i', firstClip];
    const fc = `[0:v]trim=start=0:end=${(chainDur - T).toFixed(3)},setpts=PTS-STARTPTS[main];[1:v]trim=end=${T.toFixed(3)},setpts=PTS-STARTPTS[head];[main][head]xfade=transition=fade:duration=${T.toFixed(3)}:offset=${(chainDur - 2 * T).toFixed(3)},format=yuv420p[v]`;
    a.push('-filter_complex', fc, '-map', '[v]', '-an', '-r', String(fps), '-c:v', 'libx264', '-preset', 'medium', '-crf', '12', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out);
    return a;
  },
  /** The join slowed 4x: last second of the loop into its first second. */
  seamPreview({ loop, loopSec, out }) {
    const st = Math.max(0, Number(loopSec) - 1);
    return ['-y', '-hide_banner', '-v', 'error', '-stream_loop', '1', '-i', loop, '-ss', st.toFixed(3), '-t', '2', '-an', '-vf', 'setpts=4*(PTS-STARTPTS),scale=1280:-2,format=yuv420p', '-c:v', 'libx264', '-crf', '18', '-preset', 'fast', out];
  },
  /** Masked loop: input 0 = loop, input 1 = fire mask (grey image, white = animate). Every pixel outside the
   * mask is frame 0 of the loop, so the room is pixel-identical on both sides of the seam. */
  maskedLoopFilter({ w = 0, h = 0 } = {}) {
    const sz = w && h ? `scale=${w}:${h}:flags=bicubic,` : '';
    return [
      `[0:v]${sz}format=gbrp,split[base0][over]`,
      // one-frame base and mask: maskedmerge repeats their last frame until the loop ends
      '[base0]trim=end_frame=1,setpts=PTS-STARTPTS[base]',
      `[1:v]${sz}format=gray,format=gbrp[m]`,
      '[base][over][m]maskedmerge,format=yuv420p[v]',
    ].join(';');
  },
  /** Frame-exact loop blend. The source's forced first and last frames (the locked still, sharper than the
   * generated frames) are dropped; the last `fade` frames are blended into the first `fade` with weights
   * (j+1)/(fade+1), and playback starts at frame `fade`. The wrap then goes from (almost) frame fade-1 to
   * frame fade, which is an ordinary frame step. Output has n - dropFirst - dropLast - fade frames. */
  loopBlend({ input, out, n, fade = 16, dropFirst = 1, dropLast = 1, crf = 12, closeLoop = false }) {
    const m = n - dropFirst - dropLast, Fd = Math.max(1, Math.min(fade, Math.floor(m / 3)));
    // closeLoop appends a copy of the first frame (like a first=last engine) so RIFE can interpolate the wrap;
    // the enhance step then drops it again.
    const fc = [
      `[0:v]trim=start_frame=${dropFirst}:end_frame=${dropFirst + m},setpts=PTS-STARTPTS,format=yuv444p,split=3[s0][s1][s2]`,
      `[s0]trim=start_frame=${Fd}:end_frame=${m - Fd},setpts=PTS-STARTPTS${closeLoop ? ',split[main][mf]' : '[main]'}`,
      ...(closeLoop ? ['[mf]trim=end_frame=1,setpts=PTS-STARTPTS[first]'] : []),
      `[s1]trim=start_frame=${m - Fd}:end_frame=${m},setpts=PTS-STARTPTS[tail]`,
      `[s2]trim=start_frame=0:end_frame=${Fd},setpts=PTS-STARTPTS[head]`,
      `[tail][head]blend=all_expr='A*(1-(N+1)/${Fd + 1})+B*((N+1)/${Fd + 1})'[mix]`,
      closeLoop ? '[main][mix][first]concat=n=3:v=1:a=0,format=yuv420p[v]' : '[main][mix]concat=n=2:v=1:a=0,format=yuv420p[v]',
    ].join(';');
    return ['-y', '-hide_banner', '-v', 'error', '-i', input, '-filter_complex', fc, '-map', '[v]', '-an', '-c:v', 'libx264', '-crf', String(crf), '-preset', 'medium', '-pix_fmt', 'yuv420p', out];
  },
  maskedLoop({ input, mask, out, w = 0, h = 0, crf = 12 }) {
    return ['-y', '-hide_banner', '-v', 'error', '-i', input, '-i', mask, '-filter_complex', A.maskedLoopFilter({ w, h }), '-map', '[v]', '-an', '-c:v', 'libx264', '-crf', String(crf), '-preset', 'medium', '-pix_fmt', 'yuv420p', out];
  },
  frames({ input, w = 64, h = 36 }) {
    return ['-v', 'error', '-i', input, '-an', '-vf', `scale=${w}:${h}:flags=area,format=gray`, '-f', 'rawvideo', 'pipe:1'];
  },
  fadeTrack: F.args.fadeTrack,
  silence({ input }) { return ['-hide_banner', '-nostats', '-i', input, '-vn', '-af', 'silencedetect=n=-60dB:d=3', '-f', 'null', '-']; },
  stillTo4k({ input, out }) { return ['-y', '-hide_banner', '-v', 'error', '-i', input, '-vf', 'scale=3840:2160:flags=lanczos:force_original_aspect_ratio=increase,crop=3840:2160,setsar=1', '-frames:v', '1', out]; },
  /** Middle 60% x top 80% of the still at 2x: the fireplace wall, mantel and anything mounted above it. */
  /** Light crop for the third look: the main fire's box blacked out (so it is not counted again), then the crop
   * around the light, enlarged 2x. Boxes are in the still's pixels. */
  lightCrop({ input, out, box, mainBox }) {
    const [x1, y1, x2, y2] = box;
    const hide = mainBox ? `drawbox=x=${mainBox[0]}:y=${mainBox[1]}:w=${mainBox[2] - mainBox[0]}:h=${mainBox[3] - mainBox[1]}:color=black:t=fill,` : '';
    return ['-y', '-hide_banner', '-v', 'error', '-i', input, '-vf', `${hide}crop=${x2 - x1}:${y2 - y1}:${x1}:${y1},scale=iw*2:-2:flags=lanczos`, '-frames:v', '1', out];
  },
  centreCrop({ input, out }) { return ['-y', '-hide_banner', '-v', 'error', '-i', input, '-vf', 'crop=iw*0.6:ih*0.8:iw*0.2:0,scale=iw*2:-2:flags=lanczos', '-frames:v', '1', out]; },
  frameAt({ input, at, out }) { return ['-y', '-hide_banner', '-v', 'error', '-ss', String(at), '-i', input, '-frames:v', '1', '-vf', 'scale=1280:-2', out]; },
};

function parseLoudnormJson(stderr) {
  const s = String(stderr || '');
  const i = s.lastIndexOf('{');
  if (i < 0) return null;
  try { const j = JSON.parse(s.slice(i, s.indexOf('}', i) + 1)); return j.input_i ? j : null; } catch { return null; }
}
function parseSilences(stderr) {
  const out = [];
  for (const m of String(stderr || '').matchAll(/silence_end:\s*([\d.]+)\s*\|\s*silence_duration:\s*([\d.]+)/g)) out.push({ end: Number(m[1]), duration: Number(m[2]) });
  return out;
}

module.exports = { FROZEN_LADDER, pickFloorEncode, encodeWithFloor, loopReadyChain, A, parseLoudnormJson, parseSilences };
