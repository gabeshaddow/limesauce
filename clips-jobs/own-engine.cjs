'use strict';
// Clips jobs: Mission Control's own engine (clips-own.cjs). Clip recipes (everything a clip needs, on the
// record), the source cut that replaces OpenShorts once its job folder is gone, and the jobs-core runs.
const fs = require('node:fs');
const path = require('node:path');
const S = require('../clips-settings.cjs');
const { slash } = require('./helpers.cjs');
const { safeName } = S;

module.exports = function installOwnEngine(X) {
  const { dataDir, outputRoot, now, post, jobsCore, captureRecipes, CO, OWN, ST } = X;

  // ---------- clip recipes: everything a clip needs, on the record (next-5 #4) ----------
  const osDirOf = (job) => (job && job.jobId && outputRoot ? path.join(outputRoot, job.jobId) : null);
  /** True when OpenShorts can no longer edit this job (its folder was swept, or the job never was OpenShorts'). */
  const osGone = (job) => process.env.CC_CLIPS_OWN === 'always' || !osDirOf(job) || !fs.existsSync(osDirOf(job));
  /** Clip-local words from a cached engine analysis of the clip's straight cut, moved to source seconds. */
  function cachedWords(job, clip) {
    const dirs = [X.libDirOf(job), osDirOf(job)].filter(Boolean);
    const tail = `_clip_${clip.index + 1}.mp4.viral-analysis.json`;
    for (const d of dirs) {
      try {
        const n = fs.readdirSync(d).find(x => x.endsWith(tail) && !CO.RENDER_PREFIX.test(x));
        if (!n) continue;
        const a = JSON.parse(fs.readFileSync(path.join(d, n), 'utf8'));
        const off = Number(clip.start) || 0;
        return (a.words || []).map(w => ({ w: w.w, s: w.s + off, e: w.e + off }));
      } catch { /* none */ }
    }
    return null;
  }
  function osCrop(job, clip) {
    try {
      const d = osDirOf(job); const n = fs.readdirSync(d).find(x => x.endsWith(`_clip_${clip.index + 1}.mp4.layout.json`) && !CO.RENDER_PREFIX.test(x));
      return n ? { openshorts: JSON.parse(fs.readFileSync(path.join(d, n), 'utf8')) } : null;
    } catch { return null; }
  }
  /** Give every clip of a job a recipe from what is on record (sync, no OpenShorts call). Returns how many were added. */
  function backfillRecipes(job) {
    let n = 0;
    const osDir = osDirOf(job), osThere = !!(osDir && fs.existsSync(osDir));
    for (const c of job.clips || []) {
      if (c.recipe && c.recipe.v >= CO.RECIPE_V) continue;
      c.recipe = CO.recipeFrom(job, c, { from: 'backfill', words: cachedWords(job, c), crop: osThere ? osCrop(job, c) : undefined }, now());
      n++;
    }
    if (osThere && (job.clips || []).length) {
      const f = OWN.adoptSource(job.clips[0].recipe, osDir);
      if (f) for (const c of job.clips) c.recipe.source.file = f;
      if (captureRecipes && job.status === 'completed' && !job.recipesCapturedAt) job.recipePending = true;
    }
    if (job.recipePending) setTimeout(() => captureJobRecipes(job), 0);
    return n;
  }
  /**
   * While OpenShorts still has the job: read each clip's edit (segments, framing, word timings) once and the
   * crop plan, and keep its downloaded source in MC's cache. After this the clip never needs OpenShorts.
   */
  async function captureJobRecipes(job) {
    if (!job.recipePending || job.recipeCapturing) return;
    job.recipeCapturing = true;
    try {
      const osDir = osDirOf(job);
      let src = null; try { src = OWN.adoptSource((job.clips[0] || {}).recipe || CO.recipeFrom(job, job.clips[0] || {}, {}), osDir); } catch { src = null; }
      for (const c of job.clips || []) {
        let e = null; try { e = await X.getEdl(job, c); } catch { e = null; }
        c.recipe = CO.recipeFrom(job, c, { from: 'openshorts', words: e && e.words.length ? e.words : cachedWords(job, c), segments: e && e.segments, framing: e && e.framing, crop: osCrop(job, c), sourceFile: src }, now());
      }
      job.recipesCapturedAt = now();
      delete job.recipePending;
      X.changed();
    } catch { /* tried again at the next start */ } finally { job.recipeCapturing = false; }
  }

  // ---------- own engine: re-cut / restyle / rewrite / re-render without OpenShorts ----------
  /** The base a style renders from; when nothing local is left, cut it from the source at the recipe's in/out. */
  async function ensureBase(job, clip, { signal = null, onProgress = null } = {}) {
    let f = null;
    try { f = X.cleanFile(clip); } catch { f = null; }
    if (f && fs.existsSync(f)) return f;
    if (!clip.recipe) clip.recipe = CO.recipeFrom(job, clip, { from: 'backfill', words: cachedWords(job, clip) }, now());
    return ownCut(job, clip, clip.recipe.in, clip.recipe.out, { signal, onProgress });
  }
  /** Cut [start, end] of the source into the job's library folder and make it the clip's base. */
  async function ownCut(job, clip, start, end, { signal = null, onProgress = null } = {}) {
    if (!clip.recipe) clip.recipe = CO.recipeFrom(job, clip, { from: 'backfill', words: cachedWords(job, clip) }, now());
    const say = (t, pct = null) => { if (signal && signal.aborted) throw Object.assign(new Error('Cancelled.'), { cancelled: true }); clip.busy = t; if (onProgress) onProgress(pct, t); X.emit(); };
    say('Finding the source video');
    const s = await OWN.ensureSource(clip.recipe, { signal, onProgress: (pct) => say(`Fetching the source video again (${Math.round(pct)}%)`, pct) });
    clip.recipe.source.file = s.file;
    const dir = X.libDirOf(job) || path.join(dataDir, 'clips-own', safeName(job.id, 40));
    const out = path.join(dir, OWN.baseName(clip, start, end));
    if (!fs.existsSync(out)) { say('Cutting the clip out of the source'); await OWN.cutBase({ source: s.file, start, end, output: out, signal }); }
    clip.ownBase = slash(out); clip.baseFile = slash(out);
    clip.start = Math.round(start * 100) / 100; clip.end = Math.round(end * 100) / 100; clip.duration = Math.round((end - start) * 10) / 10;
    Object.assign(clip.recipe, { in: clip.start, out: clip.end, segments: [{ start: clip.start, end: clip.end }], updatedAt: now() });
    return clip.ownBase;
  }
  const styleFor = (job, clip, want) => {
    for (const id of [want, clip.viral && clip.viral.styleId, clip.recipe && clip.recipe.styleId, job.settings && job.settings.viralStyle, CO.DEFAULT_STYLE]) if (id && ST.get(id)) return id;
    const all = ST.list ? ST.list() : []; return all[0] && all[0].id;
  };
  const OWN_KIND = 'clips:own';
  const ownAborts = new Map(); // `${id}:${idx}` -> AbortController (only without jobs-core)
  /** One own-engine run: (re)cut when asked or when no base is left, then the style render. */
  async function ownSteps(input, { signal, progress = () => {}, step = 'all' }) {
    const job = X.find(input.id); const clip = job && X.clipOf(job, input.idx);
    if (!job || !clip) throw Object.assign(new Error('That clip is gone.'), { noRetry: true });
    const onProgress = (pct, t) => progress(pct, t);
    if (step === 'all' || step === 'cut') {
      if (input.op === 'recut') { clip.ownBase = null; await ownCut(job, clip, Number(input.start), Number(input.end), { signal, onProgress }); }
      else await ensureBase(job, clip, { signal, onProgress });
      if (step === 'cut') { X.changed(); return { base: clip.ownBase || X.cleanFile(clip), in: clip.start, out: clip.end }; }
    }
    const r = await X.viralPass(job, clip, input.styleId, { captionStyle: input.captionStyle || null, passes: input.passes || {}, marks: input.marks || null, signal, progress });
    X.changed();
    return { file: clip.file, styleId: clip.viral.styleId, captionStyle: clip.viral.captionStyle, seconds: r.probe ? Math.round(r.probe.duration * 10) / 10 : null };
  }
  if (jobsCore && jobsCore.define) {
    jobsCore.define(OWN_KIND, {
      title: 'Clip on LimeSauce',
      steps: [
        { name: 'cut', label: 'Source and cut', run: (ctx) => ownSteps(ctx.input, { signal: ctx.signal, progress: ctx.progress, step: 'cut' }) },
        { name: 'render', label: 'Edit in style', deps: ['cut'], run: (ctx) => ownSteps(ctx.input, { signal: ctx.signal, progress: ctx.progress, step: 'render' }) },
      ],
    });
  }
  /** Run an own-engine op through jobs-core (Activity shows progress, its Cancel stops ffmpeg / yt-dlp). */
  async function runOwn(job, clip, input) {
    const inp = { id: job.id, idx: clip.index, ...input };
    if (jobsCore && jobsCore.start) {
      const r = jobsCore.start(OWN_KIND, inp, { title: `${input.label || 'Clip'}: ${clip.title || 'clip ' + (clip.index + 1)}` });
      if (!r.ok) throw new Error(r.error);
      clip.ownJob = r.id; X.changed();
      await r.promise;
      const j = jobsCore.get ? jobsCore.get(r.id) : null;
      if (j && j.status === 'cancelled') { clip.cancelReq = true; throw new Error('Cancelled.'); }
      if (j && j.status !== 'done') throw new Error(j.error || 'The render did not finish.');
      return { ownJob: r.id };
    }
    const key = `${job.id}:${clip.index}`; const ac = new AbortController(); ownAborts.set(key, ac);
    try { await ownSteps(inp, { signal: ac.signal }); } catch (e) { if (ac.signal.aborted) clip.cancelReq = true; throw e; } finally { ownAborts.delete(key); }
    return {};
  }
  /** A clip whose OpenShorts folder is gone is edited here (the engine field on the reply says which ran). */
  const useOwn = (job) => osGone(job);

  /** Timeline data from the clip's own recipe (no OpenShorts): the source can be fetched again, so the cut can grow. */
  async function ownEdl(job, clip) {
    if (!clip.recipe) clip.recipe = CO.recipeFrom(job, clip, { from: 'backfill', words: cachedWords(job, clip) }, now());
    const R = clip.recipe;
    const lo = Number(clip.start), hi = Number(clip.end);
    const local = OWN.localSource(R);
    let duration = null;
    if (local && post && post.probe) { try { duration = (await post.probe(local)).duration || null; } catch { duration = null; } }
    const available = !!(local || (R.source && R.source.url));
    const span = Math.max(30, hi - lo);
    let from = Math.max(0, lo - span * 0.5), to = hi + span * 0.5;
    if (duration) to = Math.min(duration, to);
    if (!available) { from = lo; to = hi; }
    // words: the recipe's, plus the current base's engine analysis (source seconds) when it has one
    let words = Array.isArray(R.words) ? R.words : [];
    try { const b = X.cleanFile(clip); const a = JSON.parse(fs.readFileSync(b + '.viral-analysis.json', 'utf8')); if (a.words && a.words.length) { const off = clip.ownBase && slash(b) === slash(clip.ownBase) ? lo : Number(clip.start) || 0; const seen = new Set(words.map(w => Math.round(w.s * 10))); words = words.concat(a.words.map(w => ({ w: w.w, s: Math.round((w.s + off) * 100) / 100, e: Math.round((w.e + off) * 100) / 100 })).filter(w => !seen.has(Math.round(w.s * 10)))).sort((x, y) => x.s - y.s); } } catch { /* no analysis yet */ }
    const canonical = R.segments && R.segments.length ? { start: R.segments[0].start, end: R.segments[R.segments.length - 1].end } : { start: lo, end: hi };
    return {
      ok: true, engine: 'mission-control', start: lo, end: hi, segments: [{ start: lo, end: hi }], framing: R.framing || 'auto', canonical,
      source: { available, duration, local: !!local }, window: { from, to }, words: words.filter(w => w.e >= from && w.s <= to).slice(0, 4000),
      limits: { max_segments: 1, min_segment_seconds: 0.5, max_total_seconds: 180 },
    };
  }

  Object.assign(X, {
    osDirOf, osGone, cachedWords, osCrop, backfillRecipes, captureJobRecipes, ensureBase, ownCut, styleFor,
    OWN_KIND, ownAborts, ownSteps, runOwn, useOwn, ownEdl,
  });
};
