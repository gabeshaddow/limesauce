'use strict';
// Mission Control's own Clips engine (CHANGELOG next-5 #4, docs/evolve/PHASE-CLIPS-OWN-ENGINE.md).
// OpenShorts deletes its job folders after 24 h, and its per-clip endpoints (edl, rerender, subtitle, hook,
// transcript) die with the folder. Everything a clip needs to be re-cut, restyled, rewritten and re-rendered
// is kept on the clip record instead (clip.recipe), and the source video is kept in Mission Control's own
// cache (adopted from the OpenShorts folder while it exists, or re-downloaded with yt-dlp from the link).
// The edit itself runs on the existing viral engine (WhisperX words, speaker-tracked 9:16 crop, captions in
// the stored style, hook title) from a base cut out of that source. Nothing here calls OpenShorts.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { run: runDefault } = require('./clips-post.cjs');

const slash = (p) => String(p).replace(/\\/g, '/');
const r2 = (x) => Math.round(Number(x) * 100) / 100;
const RECIPE_V = 1;
// Prefixes of every render (OpenShorts' and ours): a source video in an OpenShorts folder has none of them.
const RENDER_PREFIX = /^(subtitled_|hooked_|mc_|recut_|edited_|wm_|temp_|scenes_|viral_|xtra_|cleantext_|mcsrc_|thumb_)/;
const DEFAULT_STYLE = 'hiphop-interview';

/** YouTube video id of a link (watch, youtu.be, shorts, embed), else null. */
function youtubeId(url) {
  const u = String(url || '');
  const m = u.match(/(?:youtu\.be\/|[?&]v=|\/shorts\/|\/embed\/|\/live\/)([A-Za-z0-9_-]{11})/);
  return m ? m[1] : null;
}
/** One key per source video: the same YouTube video with other tracking params shares one cached file. */
function sourceKey(src) {
  if (!src) return null;
  if (src.kind === 'file') return 'f-' + crypto.createHash('sha1').update(slash(path.resolve(String(src.path || ''))).toLowerCase()).digest('hex').slice(0, 16);
  const id = youtubeId(src.url);
  if (id) return 'yt-' + id;
  const u = String(src.url || '').trim().replace(/[?#].*$/, '');
  return u ? 'u-' + crypto.createHash('sha1').update(u).digest('hex').slice(0, 16) : null;
}

/** Words that fall inside [a, b] (source seconds), rounded, capped. */
function wordsIn(words, a, b, cap = 3000) {
  return (Array.isArray(words) ? words : [])
    .filter(w => w && Number.isFinite(Number(w.s)) && Number(w.e) >= a - 0.05 && Number(w.s) <= b + 0.05)
    .slice(0, cap).map(w => ({ w: String(w.w || w.word || '').slice(0, 60), s: r2(w.s), e: r2(w.e) }));
}

/**
 * The record a clip needs so it never depends on OpenShorts again. Built at creation (and backfilled for
 * older jobs from whatever is on the record). extra = { words, segments, framing, crop, sourceFile }.
 */
function recipeFrom(job, clip, extra = {}, now = Date.now()) {
  const src = job.source || {};
  const prev = clip.recipe || {};
  const vin = Number(clip.start) || 0, vout = Number(clip.end) || 0;
  const segs = Array.isArray(extra.segments) && extra.segments.length ? extra.segments.map(s => ({ start: r2(s.start), end: r2(s.end) })) : (prev.segments || [{ start: r2(vin), end: r2(vout) }]);
  return {
    v: RECIPE_V,
    source: {
      kind: src.kind === 'file' ? 'file' : 'url',
      url: src.kind === 'file' ? null : (src.url || null),
      path: src.kind === 'file' ? (src.path || null) : null,
      title: job.sourceTitle || null,
      key: sourceKey(src),
      file: extra.sourceFile ? slash(extra.sourceFile) : (prev.source && prev.source.file) || null,
    },
    in: r2(vin), out: r2(vout), segments: segs,
    framing: extra.framing || prev.framing || 'auto',
    crop: extra.crop !== undefined ? extra.crop : (prev.crop || null),
    styleId: (clip.viral && clip.viral.styleId) || prev.styleId || (job.settings && job.settings.viralStyle) || null,
    captionStyle: (clip.viral && clip.viral.captionStyle) || prev.captionStyle || null,
    hook: clip.hookOverride || clip.hook || prev.hook || '',
    title: clip.title || prev.title || '',
    textLayers: clip.textLayers || prev.textLayers || null,
    words: Array.isArray(extra.words) && extra.words.length ? wordsIn(extra.words, vin - 30, vout + 30) : (prev.words || null),
    at: prev.at || now, updatedAt: now,
    from: extra.from || prev.from || 'record',
  };
}

/** ffmpeg args: frame-accurate cut of [start, end] from the full source, high quality, for the engine to edit. */
function cutArgs({ input, start, end, output }) {
  const s = Math.max(0, Number(start) || 0), d = Math.max(0.5, (Number(end) || 0) - s);
  return ['-y', '-hide_banner', '-loglevel', 'error', '-ss', String(r2(s)), '-i', input, '-t', String(r2(d)),
    '-map', '0:v:0', '-map', '0:a:0?', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '14', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '256k', '-ar', '48000', '-movflags', '+faststart', output];
}

/** yt-dlp args: best stream up to 1080p, merged to mp4 into MC's cache. */
function ytdlpArgs(url, output, ffbin) {
  return ['--no-playlist', '--newline', '--no-mtime', '-f', 'bv*[height<=1080][ext=mp4]+ba[ext=m4a]/bv*[height<=1080]+ba/b[height<=1080]/b',
    '--merge-output-format', 'mp4', ...(ffbin ? ['--ffmpeg-location', ffbin] : []), '-o', output, String(url)];
}
function ytdlpPct(line) { const m = String(line).match(/\[download\]\s+([\d.]+)%/); return m ? Number(m[1]) : null; }

function createClipsOwn({ dataDir, ffbin = require('./paths.cjs').FFMPEG_DIR,
  ytdlp = process.env.CC_YTDLP || require('./paths.cjs').YTDLP, run = runDefault, spawnImpl = require('node:child_process').spawn } = {}) {
  const cacheDir = path.join(dataDir, 'cache', 'clip-sources');
  const ffmpeg = path.join(ffbin, 'ffmpeg.exe');
  const cached = (key) => (key ? path.join(cacheDir, key + '.mp4') : null);
  const ok = (f) => { try { return !!f && fs.statSync(f).size > 1024; } catch { return false; } };

  /** The source video on disk, without downloading: recipe file, the original file, the cache. */
  function localSource(recipe) {
    const s = (recipe && recipe.source) || {};
    // A used download counts as new again, so the sweep (leftovers-sweep.cjs) drops the ones nobody opens first.
    for (const f of [s.file, s.kind === 'file' ? s.path : null, cached(s.key)]) if (ok(f)) { if (f === cached(s.key)) { try { const t = new Date(); fs.utimesSync(f, t, t); } catch { /* read only */ } } return slash(f); }
    return null;
  }

  /**
   * While OpenShorts still has the job, keep its downloaded source in MC's cache (hard link on the same
   * drive, else a copy). Returns the cached path or null. The OpenShorts copy is left alone.
   */
  function adoptSource(recipe, osDir) {
    const key = recipe && recipe.source && recipe.source.key;
    const dest = cached(key);
    if (!dest) return null;
    if (ok(dest)) return slash(dest);
    let pick = null;
    try {
      for (const n of fs.readdirSync(osDir)) {
        if (!/\.(mp4|mkv|webm|mov)$/i.test(n) || RENDER_PREFIX.test(n) || /_clip_\d+\.mp4$/i.test(n)) continue;
        const st = fs.statSync(path.join(osDir, n));
        if (!pick || st.size > pick.size) pick = { f: path.join(osDir, n), size: st.size };
      }
    } catch { return null; }
    if (!pick) return null;
    fs.mkdirSync(cacheDir, { recursive: true });
    try { fs.linkSync(pick.f, dest); } catch { try { fs.copyFileSync(pick.f, dest + '.part'); fs.renameSync(dest + '.part', dest); } catch { return null; } }
    return slash(dest);
  }

  /** Download the source link into the cache with yt-dlp (progress via onProgress(pct, line)); Cancel via signal. */
  function download(url, dest, { signal = null, onProgress = () => {} } = {}) {
    return new Promise((resolve, reject) => {
      if (!fs.existsSync(ytdlp)) return reject(new Error(require('./helpers.cjs').SAY.ytdlp));
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const tmp = dest.replace(/\.mp4$/, '') + '.dl.mp4';
      let err = '', done = false;
      const p = spawnImpl(ytdlp, ytdlpArgs(url, tmp, ffbin), { windowsHide: true });
      const kill = () => { try { p.kill(); } catch { /* gone */ } };
      if (signal) { if (signal.aborted) kill(); else signal.addEventListener('abort', kill, { once: true }); }
      let buf = '';
      p.stdout.on('data', (d) => { buf += d; const lines = buf.split(/\r?\n/); buf = lines.pop(); for (const l of lines) { const pct = ytdlpPct(l); if (pct != null) onProgress(pct, l.trim()); } });
      p.stderr.on('data', (d) => { err = (err + d).slice(-600); });
      p.on('error', (e) => { if (!done) { done = true; reject(new Error('yt-dlp did not start: ' + e.message)); } });
      p.on('close', (code) => {
        if (done) return; done = true;
        if (signal && signal.aborted) { for (const f of fs.readdirSync(path.dirname(dest)).filter(n => n.startsWith(path.basename(tmp)))) fs.rmSync(path.join(path.dirname(dest), f), { force: true }); return reject(Object.assign(new Error('Cancelled.'), { cancelled: true })); }
        if (code !== 0 || !ok(tmp)) return reject(new Error('yt-dlp could not fetch the source: ' + (err.trim().split('\n').pop() || 'exit ' + code)));
        fs.renameSync(tmp, dest); resolve(slash(dest));
      });
    });
  }

  /** The source on disk, downloading it from the stored link when it is nowhere local. */
  async function ensureSource(recipe, { signal = null, onProgress = () => {} } = {}) {
    const have = localSource(recipe);
    if (have) return { file: have, downloaded: false };
    const s = (recipe && recipe.source) || {};
    if (s.kind === 'file') throw new Error('The source file is gone and this job has no link to fetch it from.');
    if (!s.url) throw new Error('This clip has no source link to fetch the video from.');
    const file = await download(s.url, cached(s.key), { signal, onProgress });
    return { file, downloaded: true };
  }

  /** Cut [start, end] out of the source into `output` (frame-accurate re-encode). */
  async function cutBase({ source, start, end, output, signal = null }) {
    fs.mkdirSync(path.dirname(output), { recursive: true });
    const tmp = output.replace(/\.mp4$/, '') + '.part.mp4';
    const r = await run(ffmpeg, cutArgs({ input: source, start, end, output: tmp }), { timeoutMs: 20 * 60000, signal });
    if (signal && signal.aborted) { fs.rmSync(tmp, { force: true }); throw Object.assign(new Error('Cancelled.'), { cancelled: true }); }
    if (r.code !== 0 || !ok(tmp)) { fs.rmSync(tmp, { force: true }); throw new Error('Cutting the source failed: ' + String(r.err || '').trim().split('\n').slice(-2).join(' ')); }
    fs.rmSync(output, { force: true }); fs.renameSync(tmp, output);
    return slash(output);
  }

  /** Name of an own base: never collides with OpenShorts' names (the mcsrc_ prefix). */
  const baseName = (clip, start, end) => `mcsrc_${Math.round(start * 100)}-${Math.round(end * 100)}_clip_${clip.index + 1}.mp4`;

  return { localSource, adoptSource, ensureSource, download, cutBase, baseName, cacheDir: slash(cacheDir), ytdlp };
}

module.exports = { createClipsOwn, recipeFrom, wordsIn, youtubeId, sourceKey, cutArgs, ytdlpArgs, ytdlpPct, DEFAULT_STYLE, RECIPE_V, RENDER_PREFIX };
