'use strict';
// Mission Control post-processing for finished clips, with local ffmpeg (NVENC when it works):
// 4:5 export of a 9:16 clip, logo watermark, outro card, ducked music bed, loudness normalize,
// 720p downscale, and a title thumbnail. Pure argument builders + a small runner.
// Every ffmpeg call is an argument array passed to spawn (no shell).
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const QUALITY = { high: { cq: 19, crf: 18 }, balanced: { cq: 23, crf: 21 }, small: { cq: 28, crf: 25 } };
const even = (n) => Math.max(2, Math.round(n / 2) * 2);

/** Escape a value for use inside an ffmpeg filter option (paths, colors). */
function fq(v) { return String(v).replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'").replace(/,/g, '\\,'); }
const ffColor = (hex, alpha) => '0x' + String(hex || '#000000').replace('#', '') + (alpha != null ? '@' + alpha : '');

/** Size after the crop/scale steps, from the probed source size. */
function outSize(w, h, opts) {
  let W = w, H = h;
  if (opts.aspect === '4:5' && h > w * 1.3) H = even(w * 5 / 4);
  if (opts.height) {
    const short = Math.min(W, H);
    if (short > opts.height) { const k = opts.height / short; W = even(W * k); H = even(H * k); }
  }
  return { W, H };
}

function encodeArgs(encoder, quality) {
  const q = QUALITY[quality] || QUALITY.high;
  return encoder === 'x264'
    ? ['-c:v', 'libx264', '-preset', 'medium', '-crf', String(q.crf), '-pix_fmt', 'yuv420p']
    : ['-c:v', 'h264_nvenc', '-preset', 'p5', '-rc', 'vbr', '-cq', String(q.cq), '-b:v', '0', '-pix_fmt', 'yuv420p'];
}

/**
 * ffmpeg args for the post-step. src = { w, h, duration, hasAudio, fps }.
 * opts = postOptions() from clips-settings plus { fontFile, textFile (outro text file) }.
 */
function postArgs({ input, output, src, opts, encoder = 'nvenc' }) {
  const { W, H } = outSize(src.w, src.h, opts);
  const args = ['-y', '-hide_banner', '-loglevel', 'error', '-i', input];
  let idx = 1;
  const logoIn = opts.logo ? idx++ : null;
  if (opts.logo) args.push('-i', opts.logo.path);
  const musicIn = opts.music ? idx++ : null;
  if (opts.music) args.push('-stream_loop', '-1', '-i', opts.music.path);
  const f = [];
  const fps = 30;
  // Video
  let v = '[0:v]';
  const vchain = [];
  let cw = src.w, ch = src.h;
  if (opts.aspect === '4:5' && src.h > src.w * 1.3) {
    // Bottom-biased crop: OpenShorts captions sit ~15% above the bottom edge, keep them in frame.
    ch = even(src.w * 5 / 4);
    vchain.push(`crop=${cw}:${ch}:0:${even((src.h - ch) * 0.7)}`);
  }
  if (W !== cw || H !== ch) vchain.push(`scale=${W}:${H}:flags=lanczos`);
  vchain.push(`fps=${fps}`, 'setsar=1');
  f.push(`${v}${vchain.join(',')}[vb]`); v = '[vb]';
  if (opts.logo) {
    const lw = even(W * opts.logo.size);
    const m = Math.round(W * 0.04);
    const pos = { 'top-left': `${m}:${m}`, 'top-right': `W-w-${m}:${m}`, 'bottom-left': `${m}:H-h-${m}`, 'bottom-right': `W-w-${m}:H-h-${m}` }[opts.logo.corner] || `W-w-${m}:${m}`;
    f.push(`[${logoIn}:v]scale=${lw}:-1,format=rgba,colorchannelmixer=aa=${opts.logo.opacity}[lg]`);
    f.push(`${v}[lg]overlay=${pos}[vl]`); v = '[vl]';
  }
  // Audio
  let a = src.hasAudio ? '[0:a]' : null;
  if (!a) { f.push(`anullsrc=r=48000:cl=stereo,atrim=0:${src.duration}[asil]`); a = '[asil]'; }
  f.push(`${a}aresample=48000,aformat=channel_layouts=stereo[a0]`); a = '[a0]';
  // Outro card
  if (opts.outro) {
    const d = opts.outro.seconds;
    const fs2 = Math.round(Math.min(W, H) * 0.075);
    const text = opts.textFile ? `drawtext=fontfile='${fq(opts.fontFile)}':textfile='${fq(opts.textFile)}':fontcolor=white:fontsize=${fs2}:x=(w-text_w)/2:y=(h-text_h)/2:line_spacing=${Math.round(fs2 * 0.3)}` : 'null';
    f.push(`color=c=${ffColor(opts.outro.color)}:s=${W}x${H}:r=${fps}:d=${d},${text},setsar=1,format=yuv420p[ov]`);
    f.push(`anullsrc=r=48000:cl=stereo,atrim=0:${d}[oa]`);
    f.push(`${v}format=yuv420p[vm]`);
    f.push(`[vm]${a}[ov][oa]concat=n=2:v=1:a=1[vc][ac]`); v = '[vc]'; a = '[ac]';
  }
  // Music bed, ducked under the speech
  if (opts.music) {
    f.push(`${a}asplit=2[sp][sc]`);
    f.push(`[${musicIn}:a]aresample=48000,aformat=channel_layouts=stereo,volume=${opts.music.volume}[mu]`);
    f.push('[mu][sc]sidechaincompress=threshold=0.02:ratio=8:attack=20:release=500[duck]');
    f.push('[sp][duck]amix=inputs=2:duration=first:normalize=0[am]'); a = '[am]';
  }
  if (opts.loudnorm) { f.push(`${a}loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000[an]`); a = '[an]'; }
  f.push(`${v}null[vout]`); f.push(`${a}anull[aout]`);
  args.push('-filter_complex', f.join(';'), '-map', '[vout]', '-map', '[aout]');
  args.push(...encodeArgs(encoder, opts.quality), '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart');
  if (opts.music || opts.outro) args.push('-t', String(Math.round((src.duration + (opts.outro ? opts.outro.seconds : 0)) * 1000) / 1000));
  args.push(output);
  return { args, W, H };
}

/** Wrap a title into lines of about `width` characters. */
function wrapTitle(t, width = 16, maxLines = 4) {
  const words = String(t || '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  const lines = [];
  let cur = '';
  for (const w of words) {
    if (cur && (cur + ' ' + w).length > width) { lines.push(cur); cur = w; } else cur = cur ? cur + ' ' + w : w;
  }
  if (cur) lines.push(cur);
  if (lines.length > maxLines) { lines.length = maxLines; lines[maxLines - 1] = lines[maxLines - 1].replace(/\s*\S*$/, '') + '...'; }
  return lines.join('\n');
}

function thumbnailArgs({ input, output, at, textFile, fontFile, w, h }) {
  const fsz = Math.round(Math.min(w, h) * 0.085);
  const vf = textFile
    ? `drawtext=fontfile='${fq(fontFile)}':textfile='${fq(textFile)}':fontcolor=white:fontsize=${fsz}:borderw=${Math.round(fsz * 0.08)}:bordercolor=black:box=1:boxcolor=black@0.45:boxborderw=${Math.round(fsz * 0.35)}:x=(w-text_w)/2:y=h*0.62-text_h/2:line_spacing=${Math.round(fsz * 0.25)}`
    : 'null';
  return ['-y', '-hide_banner', '-loglevel', 'error', '-ss', String(Math.max(0, at)), '-i', input, '-frames:v', '1', '-vf', vf, '-q:v', '2', output];
}

function run(bin, args, { timeoutMs = 15 * 60000, spawnImpl = spawn, signal = null } = {}) {
  return new Promise((resolve) => {
    let out = '', err = '';
    let p;
    try { p = spawnImpl(bin, args, { windowsHide: true }); } catch (e) { resolve({ code: -1, out, err: String(e.message || e) }); return; }
    const t = setTimeout(() => { try { p.kill(); } catch { /* gone */ } }, timeoutMs);
    if (signal) { if (signal.aborted) { try { p.kill(); } catch { /* gone */ } } else signal.addEventListener('abort', () => { try { p.kill(); } catch { /* gone */ } }, { once: true }); }
    p.stdout && p.stdout.on('data', d => { out += d; if (out.length > 2e6) out = out.slice(-1e6); });
    p.stderr && p.stderr.on('data', d => { err += d; if (err.length > 2e5) err = err.slice(-1e5); });
    p.on('error', e => { clearTimeout(t); resolve({ code: -1, out, err: err + String(e.message || e) }); });
    p.on('close', code => { clearTimeout(t); resolve({ code, out, err }); });
  });
}

const { fontFileFor } = require('./text-font.cjs');
function createPost({ ffmpeg = 'ffmpeg', ffprobe = 'ffprobe', fontFile, scratchDir }) {
  async function probe(file) {
    const r = await run(ffprobe, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file], { timeoutMs: 60000 });
    if (r.code !== 0) throw new Error('ffprobe could not read the clip: ' + r.err.slice(-300));
    const j = JSON.parse(r.out);
    const vs = (j.streams || []).find(s => s.codec_type === 'video');
    const as = (j.streams || []).find(s => s.codec_type === 'audio');
    if (!vs) throw new Error('The clip has no video stream.');
    const [n, d] = String(vs.r_frame_rate || '30/1').split('/').map(Number);
    return {
      w: Number(vs.width), h: Number(vs.height), duration: Number((j.format && j.format.duration) || vs.duration || 0),
      hasAudio: !!as, fps: d ? n / d : 30, codec: vs.codec_name, bitrate: Number((j.format && j.format.bit_rate) || 0),
    };
  }
  const textFile = (txt) => {
    fs.mkdirSync(scratchDir, { recursive: true });
    const f = path.join(scratchDir, 'txt-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6) + '.txt');
    fs.writeFileSync(f, txt, 'utf8');
    return f;
  };
  /** Apply opts to input -> output. Tries NVENC first when encoder is auto/nvenc, then x264. */
  async function apply(input, output, opts) {
    const src = await probe(input);
    const o = { ...opts, fontFile };
    let tf = null;
    if (o.outro && o.outro.text) { tf = textFile(wrapTitle(o.outro.text, 18, 3)); o.textFile = tf; o.fontFile = fontFileFor(fontFile, o.outro.text); }
    const tmp = output + '.part.mp4';
    try {
      const order = o.encoder === 'x264' ? ['x264'] : ['nvenc', 'x264'];
      let last = null;
      for (const enc of order) {
        const { args } = postArgs({ input, output: tmp, src, opts: o, encoder: enc });
        last = await run(ffmpeg, args);
        if (last.code === 0 && fs.existsSync(tmp) && fs.statSync(tmp).size > 1000) {
          fs.renameSync(tmp, output);
          return { ok: true, output, encoder: enc, before: src, after: await probe(output) };
        }
      }
      throw new Error('ffmpeg post-step failed: ' + (last ? last.err.trim().split('\n').slice(-3).join(' ') : 'no run'));
    } finally {
      if (tf) fs.rmSync(tf, { force: true });
      fs.rmSync(tmp, { force: true });
    }
  }
  async function thumbnail(input, output, title) {
    const src = await probe(input);
    const tf = title ? textFile(wrapTitle(title, src.w > src.h ? 24 : 16, 4)) : null;
    try {
      const at = Math.min(src.duration * 0.35, Math.max(0.5, src.duration - 0.5));
      const r = await run(ffmpeg, thumbnailArgs({ input, output, at, textFile: tf, fontFile: fontFileFor(fontFile, title), w: src.w, h: src.h }), { timeoutMs: 60000 });
      if (r.code !== 0 || !fs.existsSync(output)) throw new Error('Could not make the thumbnail: ' + r.err.slice(-300));
      return { ok: true, output, w: src.w, h: src.h };
    } finally { if (tf) fs.rmSync(tf, { force: true }); }
  }
  return { probe, apply, thumbnail };
}

module.exports = { createPost, postArgs, thumbnailArgs, outSize, wrapTitle, encodeArgs, fq, run, QUALITY };
