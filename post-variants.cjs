'use strict';
// Post Studio render plans: one finished piece of content -> a platform-native version per account and
// platform. Pure planning + ffmpeg argument builders; the runner reuses clips-post.cjs (probe, encoders,
// loudness/logo/outro pass, ffmpeg runner) instead of re-implementing them.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { PLATFORMS, expandPlatforms } = require('./post-platforms.cjs');
const clipsPost = require('./clips-post.cjs');

const even = (n) => Math.max(2, Math.round(n / 2) * 2);
const off = (n) => Math.max(0, Math.floor(n / 2) * 2);
const r3 = (n) => Math.round(n * 1000) / 1000;

/** Content type and hook from metadata (no model call). Types follow the directive's list. */
function classifyContent(c) {
  const text = [c.title, c.hook, c.why, c.description, c.source, (c.tags || []).join(' '), c.transcript && c.transcript.slice(0, 600)].filter(Boolean).join(' ').toLowerCase();
  let type = 'story';
  if (c.kind === 'fireplace' || /fireplace|ambien|cozy|rain sounds|lofi|jazz for/.test(text)) type = 'ambience';
  else if (c.kind === 'image' || c.kind === 'photo') type = 'photo';
  else if (c.kind === 'music' || /new (song|single|track)|out now|release|official audio/.test(text)) type = 'music promo';
  else if (/behind the scenes|\bbts\b|studio footage|shot by|on set/.test(text)) type = 'behind the scenes';
  else if (/interview|podcast|episode|asked|conversation/.test(text)) type = 'interview clip';
  else if (/how to|tutorial|tip|learn|explained|step/.test(text)) type = 'education';
  const hook = String(c.hook || c.title || '').replace(/\s+/g, ' ').trim().slice(0, 90);
  return { type, hook };
}

/** Which platform keys an account gets for this content. Long masters go to YouTube long form only. */
function platformsFor(account, content) {
  // One finished upload ("Make a YouTube upload"): the whole file as it is. YouTube itself decides if it is a Short.
  if (content.youtubeOnly) return !content.isImage && (account.platforms || []).includes('youtube') ? ['youtube-long'] : [];
  const long = (content.duration || 0) > 180 || content.kind === 'fireplace';
  const keys = expandPlatforms(account.platforms, { long: false });
  const out = [];
  for (const k of keys) {
    const P = PLATFORMS[k];
    if (P.kind === 'video' && content.isImage) continue;
    if (P.kind === 'video' && !P.untouched && long && content.kind === 'fireplace') continue; // fireplace is long-form only; no Shorts or clips from it
    out.push(k);
  }
  if (long && (account.platforms || []).includes('youtube')) {
    const i = out.indexOf('youtube-shorts');
    if (content.kind === 'fireplace' && i >= 0) out.splice(i, 1);
    out.unshift('youtube-long');
  }
  return out;
}

/**
 * Opening cut and length per version. Each (account, platform) gets a different start offset and a
 * length inside the platform's ideal range, so no two uploads are byte- or frame-identical.
 */
function cutFor(P, duration, n) {
  if (P.untouched) return { start: 0, duration: r3(duration) };
  const lo = Math.max(P.minSec || 3, 3);
  const [ilo, ihi] = P.idealSec || [lo, P.maxSec];
  const maxLen = Math.min(P.maxSec, ihi, duration);
  const offsets = [0, 0.6, 1.2, 0.3, 0.9, 1.5, 0.45, 1.05];
  let start = offsets[n % offsets.length];
  if (duration - start < Math.max(lo, Math.min(ilo, duration * 0.8))) start = 0;
  const len = Math.max(Math.min(lo, duration), Math.min(maxLen, duration - start));
  return { start: r3(start), duration: r3(len) };
}

const ZOOMS = [1, 1.04, 1.02, 1.06, 1.03, 1.05];

/**
 * Plan every version. Clips renders already carry a burned-in hook and captions (content.burnedHook),
 * so those versions differ by opening cut and zoom only; other content gets a hook overlay per platform.
 * accounts = resolved account objects; content = { id, kind, file, w, h, duration,
 * hasAudio, title, hook, ... }. opts = { outDir, only: [platform keys], aiVisuals: bool }.
 */
function planVersions(content, accounts, opts = {}) {
  const { type, hook } = classifyContent(content);
  const versions = [];
  let n = 0;
  const perPlatformCount = {};
  const usedEdits = new Set();
  for (const a of accounts) {
    for (const key of platformsFor(a, content)) {
      if (opts.only && !opts.only.includes(key)) continue;
      const P = PLATFORMS[key];
      const k = perPlatformCount[key] = (perPlatformCount[key] || 0) + 1;
      const id = `${a.id}--${key}`;
      const base = { id, accountId: a.id, account: a.name, platform: key, platformLabel: P.label, postiz: P.postiz, kind: P.kind, aspect: P.aspect, contentType: type, hook,
        style: a.viralStyle || null, gate: P.gate, aiDisclosure: { needed: !!(opts.aiVisuals || (a.aiDisclosure && a.aiDisclosure.realisticAiVisuals && content.aiVisuals !== false && content.kind === 'fireplace')), how: P.aiField },
        rights: content.musicRights || (a.musicRights ? 'Check: ' + a.musicRights : 'Check: only your own tracks or licensed audio') };
      if (P.kind === 'video') {
        // Every video version gets its own (opening cut, zoom) pair, so no two uploads are the same file.
        let cut, zoom, tries = 0;
        do { cut = cutFor(P, content.duration || 0, n + tries); zoom = P.untouched ? 1 : ZOOMS[(n + tries) % ZOOMS.length]; tries++; }
        while (!P.untouched && tries < 48 && usedEdits.has(cut.start + '|' + zoom));
        if (!P.untouched) usedEdits.add(cut.start + '|' + zoom);
        const v = { ...base, ...cut, size: P.size || [content.w, content.h], zoom,
          hookOverlay: P.untouched || !hook || content.burnedHook ? null : { text: hookVariant(hook, key), until: 2.6, safeTop: P.safe ? P.safe.top : 0.1 },
          untouched: !!P.untouched, ext: 'mp4' };
        versions.push(v);
      } else {
        const frames = framesFor(key, content, n + k);
        versions.push({ ...base, size: P.size, frames, carousel: frames.length > 1, ext: 'jpg' });
      }
      n++;
    }
  }
  if (opts.outDir) for (const v of versions) v.output = path.join(opts.outDir, `${v.id}.${v.ext}`);
  return { contentType: type, hook, versions };
}

/** A different on-screen hook per platform (short, no em dash, no hashtags). */
function hookVariant(hook, key) {
  const h = String(hook).replace(/\u2014/g, ',').replace(/#\S+/g, '').replace(/\s+/g, ' ').trim();
  const words = h.split(' ').filter(Boolean);
  const title = (ws) => ws.map(w => w[0].toUpperCase() + w.slice(1)).join(' ');
  let t;
  if (key === 'youtube-shorts') t = h.length <= 42 ? h : words.slice(0, 6).join(' ');
  else if (key === 'instagram-reels') t = title(words.slice(0, 7));
  else if (key === 'facebook-reels') t = words.slice(0, 5).join(' ') + (words.length > 5 ? '...' : '');
  else t = words.slice(0, 7).join(' ');
  return t.replace(/[,;:]+$/, '');
}

/** Key frame times for stills and carousels (skips the first and last half second). */
function framesFor(key, content, n) {
  const d = Math.max(1, content.duration || 1);
  if (content.isImage) return [{ at: 0 }];
  const count = ['instagram-feed', 'threads', 'linkedin'].includes(key) ? 3 : 1;
  const shift = ((n % 3) - 1) * 0.07; // each platform gets its own frames, so a feed post and a Threads post differ
  const spots = count === 3 ? [0.22, 0.5, 0.78].map(f => f + shift) : [[0.35, 0.55, 0.42, 0.65, 0.3][n % 5]];
  return spots.map(f => ({ at: r3(Math.min(d - 0.5, Math.max(0.5, d * f))) }));
}

/** Crop window that fills target aspect from the source, with an optional zoom. */
function cropFor(w, h, tw, th, zoom = 1) {
  const ta = tw / th;
  let cw = w, ch = h;
  if (w / h > ta) cw = even(h * ta); else ch = even(w / ta);
  cw = even(cw / zoom); ch = even(ch / zoom);
  return { cw, ch, x: off((w - cw) / 2), y: off((h - ch) / 2) };
}

/** Pass 1 for a video version: opening cut, crop/scale to the platform frame, hook overlay in the safe zone. */
function videoArgs({ input, output, src, v, fontFile, textFile, encoder = 'x264' }) {
  const args = ['-y', '-hide_banner', '-loglevel', 'error'];
  if (v.untouched) {
    return { args: [...args, '-i', input, '-c', 'copy', '-movflags', '+faststart', output], W: src.w, H: src.h };
  }
  const [W, H] = v.size;
  const c = cropFor(src.w, src.h, W, H, v.zoom || 1);
  args.push('-ss', String(v.start), '-t', String(v.duration), '-i', input);
  const vf = [`crop=${c.cw}:${c.ch}:${c.x}:${c.y}`, `scale=${W}:${H}:flags=lanczos`, 'fps=30', 'setsar=1'];
  if (v.hookOverlay && textFile && fontFile) {
    const fsz = Math.round(W * 0.062);
    const y = Math.round(H * (v.hookOverlay.safeTop + 0.04));
    vf.push(`drawtext=fontfile='${clipsPost.fq(fontFile)}':textfile='${clipsPost.fq(textFile)}':fontcolor=white:fontsize=${fsz}:borderw=${Math.round(fsz * 0.09)}:bordercolor=black:box=1:boxcolor=black@0.35:boxborderw=${Math.round(fsz * 0.3)}:x=(w-text_w)/2:y=${y}:line_spacing=${Math.round(fsz * 0.2)}:enable='lt(t,${v.hookOverlay.until})'`);
  }
  args.push('-vf', vf.join(','));
  if (src.hasAudio) args.push('-af', 'aresample=48000,loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000');
  else args.push('-an');
  args.push(...clipsPost.encodeArgs(encoder, 'high'), '-movflags', '+faststart', output);
  return { args, W, H };
}

/** Still for an image version: frame at `at`, cropped to the platform aspect. */
function stillArgs({ input, output, src, at, size, zoom = 1 }) {
  const [W, H] = size;
  const c = cropFor(src.w, src.h, W, H, zoom);
  return ['-y', '-hide_banner', '-loglevel', 'error', '-ss', String(at), '-i', input, '-frames:v', '1',
    '-vf', `crop=${c.cw}:${c.ch}:${c.x}:${c.y},scale=${W}:${H}:flags=lanczos,setsar=1`, '-q:v', '2', output];
}

/** 64-bit average hash of a frame (8x8 gray via ffmpeg), as hex. Used by the duplicate guard. */
function ahashArgs(input, at) {
  return ['-hide_banner', '-loglevel', 'error', '-ss', String(at || 0), '-i', input, '-frames:v', '1', '-vf', 'scale=8:8:flags=area,format=gray', '-f', 'rawvideo', '-'];
}
function ahashFromGray(buf) {
  const px = Array.from(buf.subarray(0, 64));
  if (px.length < 64) return null;
  const avg = px.reduce((s, x) => s + x, 0) / 64;
  let bits = '';
  for (const p of px) bits += p >= avg ? '1' : '0';
  return BigInt('0b' + bits).toString(16).padStart(16, '0');
}
function hamming(a, b) {
  if (!a || !b) return 64;
  let x = BigInt('0x' + a) ^ BigInt('0x' + b), n = 0;
  while (x) { n += Number(x & 1n); x >>= 1n; }
  return n;
}

/**
 * Duplicate guard: warn when two versions on the same platform look the same (hash distance <= 4)
 * AND carry the same caption. Returns [{platform, a, b, distance}].
 */
function duplicateWarnings(versions) {
  const out = [];
  for (let i = 0; i < versions.length; i++) for (let j = i + 1; j < versions.length; j++) {
    const a = versions[i], b = versions[j];
    if (a.platform !== b.platform || a.accountId === b.accountId) continue;
    const d = hamming(a.phash, b.phash);
    const sameCaption = a.caption && b.caption && a.caption.trim() === b.caption.trim();
    const sameEdit = d <= 4 && a.start === b.start && a.zoom === b.zoom;
    if (sameEdit || sameCaption) out.push({ platform: a.platform, a: a.id, b: b.id, distance: d, sameCaption: !!sameCaption, sameEdit });
  }
  return out;
}

function createVariantRunner({ ffmpeg = 'ffmpeg', ffprobe = 'ffprobe', fontFile, scratchDir, run = clipsPost.run }) {
  const post = clipsPost.createPost({ ffmpeg, ffprobe, fontFile, scratchDir });
  const textFile = (txt) => {
    fs.mkdirSync(scratchDir, { recursive: true });
    const f = path.join(scratchDir, 'hook-' + crypto.randomBytes(4).toString('hex') + '.txt');
    fs.writeFileSync(f, clipsPost.wrapTitle(txt, 18, 2), 'utf8');
    return f;
  };
  async function phash(file, at) {
    const r = await new Promise((resolve) => {
      const { spawn } = require('node:child_process');
      const p = spawn(ffmpeg, ahashArgs(file, at), { windowsHide: true });
      const chunks = [];
      p.stdout.on('data', d => chunks.push(d));
      p.on('error', () => resolve(null));
      p.on('close', () => resolve(Buffer.concat(chunks)));
    });
    return r ? ahashFromGray(r) : null;
  }
  /** Render one planned version. extra = { logo, outro } passed to the clips-post finishing pass. */
  async function render(input, v, extra = {}, { signal } = {}) {
    if (signal && signal.aborted) throw new Error('Stopped.');
    const src = await post.probe(input);
    fs.mkdirSync(path.dirname(v.output), { recursive: true });
    if (v.kind === 'video') {
      const tf = v.hookOverlay ? textFile(v.hookOverlay.text) : null;
      const part = v.output + '.pass1.mp4';
      try {
        let res = null;
        for (const enc of ['x264']) {
          const { args } = videoArgs({ input, output: part, src, v, fontFile: tf ? require('./text-font.cjs').fontFileFor(fontFile, v.hookOverlay.text) : fontFile, textFile: tf, encoder: enc });
          res = await run(ffmpeg, args, { timeoutMs: 30 * 60000 });
          if (res.code === 0) break;
        }
        if (!res || res.code !== 0) throw new Error('ffmpeg could not make the ' + v.platformLabel + ' version: ' + String(res && res.err).trim().split('\n').slice(-2).join(' '));
        if (!v.untouched && (extra.logo || extra.outro)) {
          await post.apply(part, v.output, { logo: extra.logo || null, outro: extra.outro || null, loudnorm: false, quality: 'high', encoder: 'x264' });
          fs.rmSync(part, { force: true });
        } else fs.renameSync(part, v.output);
      } finally { if (tf) fs.rmSync(tf, { force: true }); fs.rmSync(part, { force: true }); }
      const after = await post.probe(v.output);
      return { ...v, probe: after, phash: await phash(v.output, Math.min(1.5, after.duration / 2)) };
    }
    const files = [];
    for (let i = 0; i < v.frames.length; i++) {
      const out = v.frames.length > 1 ? v.output.replace(/\.jpg$/, `-${i + 1}.jpg`) : v.output;
      const r = await run(ffmpeg, stillArgs({ input, output: out, src, at: v.frames[i].at, size: v.size }), { timeoutMs: 120000 });
      if (r.code !== 0) throw new Error('ffmpeg could not make the ' + v.platformLabel + ' still: ' + String(r.err).trim().slice(-200));
      files.push(out);
    }
    const p0 = await post.probe(files[0]);
    return { ...v, files, output: files[0], probe: { w: p0.w, h: p0.h }, phash: await phash(files[0], 0) };
  }
  return { render, probe: post.probe, phash };
}

module.exports = { classifyContent, platformsFor, cutFor, planVersions, hookVariant, framesFor, cropFor, videoArgs, stillArgs, ahashArgs, ahashFromGray, hamming, duplicateWarnings, createVariantRunner };
