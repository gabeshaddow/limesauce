'use strict';
// Clips jobs: viral styles on a clip. The clean base a style renders from, the styled preset, the live
// style and text-removal previews, and the viral edit pass itself.
const fs = require('node:fs');
const path = require('node:path');
const S = require('../clips-settings.cjs');
const { slash, bust } = require('./helpers.cjs');
const { normalizeSettings } = S;

module.exports = function installStyling(X) {
  const { dataDir, now, V, ST } = X;

  /** The clean render (no OpenShorts captions or hook burned in), so the style adds its own. */
  function cleanFile(clip) {
    if (clip.sourceClean && clip.sourceClean.file && fs.existsSync(clip.sourceClean.file)) return clip.sourceClean.file;
    if (clip.ownBase && fs.existsSync(clip.ownBase)) return clip.ownBase; // a base MC cut from the source itself (own engine)
    const cur = clip.file && fs.existsSync(clip.file) ? clip.file : clip.baseFile;
    if (!cur || !fs.existsSync(cur)) throw new Error('The clip file is missing.');
    const tail = `_clip_${clip.index + 1}.mp4`;
    const clean = fs.readdirSync(path.dirname(cur)).find(n => n.endsWith(tail) && !/^(subtitled_|hooked_|mc_|recut_|edited_|wm_|temp_|scenes_|viral_|xtra_)/.test(n));
    return clean ? path.join(path.dirname(cur), clean) : (clip.baseFile && fs.existsSync(clip.baseFile) ? clip.baseFile : cur);
  }

  // caption animations plus the caption looks (viral-captions CAPTION_PRESETS: boxed word, pop highlight, karaoke sweep, clean)
  const CAPTION_STYLES = require('../viral-captions.cjs').CAPTION_STYLE_IDS;
  const withCaptionStyle = (st0, id) => (CAPTION_STYLES.includes(id) ? { ...st0, render: { ...st0.render, captions: require('../viral-captions.cjs').applyCaptionStyle(st0.render.captions || {}, id) } } : st0);
  /** The preset a clip renders with: the style, the per-clip caption style swap, then the job's FX overrides.
   *  Export (viralPass) and the live preview (stylePreview) both build it here, so they cannot drift. */
  function styledPreset(job, styleId, captionStyle, clip = null) {
    const st0 = ST.get(styleId);
    if (!st0) throw new Error('That style is gone. Pick another one.');
    const st = withCaptionStyle(st0, captionStyle);
    // Caption and finish effects from the job settings (2026-10-19): applied on top of the style; a clip's own
    // restyle overrides (own engine) sit on top of the job's
    const fx = S.viralFxOverrides ? S.viralFxOverrides(clip && clip.overrides ? normalizeSettings({ ...job.settings, ...clip.overrides }) : job.settings) : {};
    const styled = (fx.captions || fx.finish)
      ? { ...st, render: { ...st.render, ...(fx.captions ? { captions: { ...(st.render.captions || {}), ...fx.captions } } : null), ...(fx.finish ? { finish: { ...(st.render.finish || {}), ...fx.finish } } : null) } }
      : st;
    return { st, styled };
  }

  // Live previews (DIRECTIVE-PRODUCTION-HARDENING e): short, low-res renders through the same engine graph,
  // cached on disk, one lane per clip so moving to another style cancels the render still running.
  const LP = require('../live-preview.cjs');
  const previewCache = path.join(dataDir, 'cache', 'clip-previews');
  const lanes = new Map();
  function laneStart(key) {
    const old = lanes.get(key); if (old) old.abort();
    const ac = new AbortController(); lanes.set(key, ac);
    return { signal: ac.signal, done: () => { if (lanes.get(key) === ac) lanes.delete(key); } };
  }
  function cancelPreview(id, idx) {
    let n = 0;
    for (const [k, ac] of lanes) if (k.startsWith(`${id}:${idx}:`) || (idx == null && k.startsWith(`${id}:`))) { ac.abort(); lanes.delete(k); n++; }
    return { ok: true, cancelled: n };
  }
  /** 3 s, 360p preview of a style on this clip (captions, fonts, punch-ins, grade), cached per clip + style. */
  async function stylePreview(id, idx, o = {}) {
    const job = X.find(id); const clip = job && (job.clips || []).find(c => c.index === Number(idx));
    if (!job || !clip) throw new Error('No such clip.');
    const t0 = Date.now();
    const { styled } = styledPreset(job, String(o.styleId || ''), o.captionStyle || null);
    const src = cleanFile(clip);
    const passes = cleanPasses(o.passes);
    const marks = Array.isArray(o.marks) ? o.marks.map(Number).filter(t => Number.isFinite(t) && t >= 0).slice(0, 40) : null;
    const layers = o.layers !== undefined ? o.layers : (clip.textLayers || null);
    const seconds = Math.max(1, Math.min(4, Number(o.seconds) || 3)), height = Math.max(240, Math.min(720, Number(o.height) || 360));
    const start = Math.max(0, Math.round((Number(o.start) || 0) * 2) / 2);
    // the local-model marks the last export used (saved in its live-captions sidecar), so the preview plans the same cut
    let llm = null;
    try { const side = clip.viral && clip.viral.output ? require('../live-captions.cjs').readSidecar(clip.viral.output) : null; llm = side && side.edit && side.edit.llm || null; } catch { llm = null; }
    const key = LP.cacheKey({ src: LP.fileId(src), preset: styled, passes, marks, layers, start, seconds, height, llm });
    const out = path.join(previewCache, `${key}.mp4`);
    if (fs.existsSync(out)) return { ok: true, cached: true, file: slash(out), url: bust(out), ms: Date.now() - t0, key };
    fs.mkdirSync(previewCache, { recursive: true });
    const lane = laneStart(`${id}:${idx}:style`);
    try {
      const r = await V.previewEdit(src, { ...styled, targets: styled.effectiveTargets }, { output: out, start, seconds, height, passes, manualMarks: marks, layers, llmMarks: llm, signal: lane.signal });
      if (!r.ok) return { ok: false, cancelled: !!r.cancelled, error: r.error };
      LP.prune(previewCache, 400);
      return { ok: true, cached: false, file: slash(out), url: bust(out), ms: Date.now() - t0, timings: r.timings, window: r.window, key };
    } finally { lane.done(); }
  }
  /**
   * Real preview of burned-in text removal: the same delogo filter the full pass uses, on a 2.5 s window around
   * the playhead of the clip's base, scaled to 540 px tall. Cached per base + regions + window.
   */
  async function cleanPreview(id, idx, regionsIn, at = 0) {
    const job = X.find(id); const clip = job && (job.clips || []).find(c => c.index === Number(idx));
    if (!job || !clip) throw new Error('No such clip.');
    const regions = LP.cleanRegions(regionsIn);
    if (!regions.length) throw new Error('No regions to remove.');
    const base = clip.sourceClean && clip.sourceClean.file && fs.existsSync(clip.sourceClean.file)
      ? clip.baseFile && fs.existsSync(clip.baseFile) ? clip.baseFile : clip.file
      : cleanFile(clip);
    const t0 = Date.now();
    const start = Math.max(0, Math.round((Number(at) || 0) * 2) / 2 - 1);
    const key = LP.cacheKey({ src: LP.fileId(base), regions, start, kind: 'delogo-window' });
    const out = path.join(previewCache, `${key}.mp4`);
    const before = path.join(previewCache, `${LP.cacheKey({ src: LP.fileId(base), start, kind: 'window' })}.mp4`);
    if (fs.existsSync(out) && fs.existsSync(before)) return { ok: true, cached: true, file: slash(out), url: bust(out), beforeUrl: bust(before), start, seconds: 2.5, ms: Date.now() - t0 };
    fs.mkdirSync(previewCache, { recursive: true });
    const lane = laneStart(`${id}:${idx}:clean`);
    try {
      const ff = path.join(X.FF_TOOLS, 'ffmpeg.exe');
      const size = await LP.probeSize(path.join(X.FF_TOOLS, 'ffprobe.exe'), base);
      const args = LP.delogoWindowArgs({ input: base, output: out + '.part.mp4', filter: X.SC.delogoFilter(regions, size.W, size.H), start, seconds: 2.5, height: 540 });
      const r = await require('../clips-post.cjs').run(ff, args, { timeoutMs: 120000, signal: lane.signal });
      if (lane.signal.aborted) { fs.rmSync(out + '.part.mp4', { force: true }); return { ok: false, cancelled: true, error: 'Preview cancelled.' }; }
      if (r.code !== 0) { fs.rmSync(out + '.part.mp4', { force: true }); throw new Error('Removal preview failed: ' + String(r.err || '').trim().split('\n').slice(-2).join(' ')); }
      fs.renameSync(out + '.part.mp4', out);
      const ms = Date.now() - t0;
      // the same window untouched, for 'Hold to see before' (scale only, no removal)
      if (!fs.existsSync(before)) {
        const rb = await require('../clips-post.cjs').run(ff, LP.delogoWindowArgs({ input: base, output: before + '.part.mp4', filter: 'null', start, seconds: 2.5, height: 540 }), { timeoutMs: 120000, signal: lane.signal });
        if (rb.code === 0) fs.renameSync(before + '.part.mp4', before); else fs.rmSync(before + '.part.mp4', { force: true });
      }
      return { ok: true, cached: false, file: slash(out), url: bust(out), beforeUrl: fs.existsSync(before) ? bust(before) : null, start, seconds: 2.5, ms };
    } finally { lane.done(); }
  }

  /** Run the viral edit engine on one clip with a style. Keeps the previous file as the 'before'. */
  async function viralPass(job, clip, styleId, { passes = {}, score = false, platform = 'all', captionStyle = null, marks = null, signal = null, progress = null } = {}) {
    const { st, styled } = styledPreset(job, styleId, captionStyle, clip);
    const CAP = CAPTION_STYLES;
    const src = await X.ensureBase(job, clip, { signal });
    const out = path.join(path.dirname(src), `viral_${st.id}_${path.basename(src)}`);
    const prevFile = clip.file && fs.existsSync(clip.file) ? clip.file : src;
    const before = (clip.viral && clip.viral.before) || { file: slash(prevFile), url: bust(prevFile) };
    const manual = Array.isArray(marks) ? marks.map(Number).filter(t => Number.isFinite(t) && t >= 0).slice(0, 40) : null;
    // own base (cut from the source, nothing burned in): the clip's hook goes on as the title card unless a text layer says otherwise
    const ownSrc = !!(clip.ownBase && slash(src) === slash(clip.ownBase));
    const hookText = (clip.hookOverride || clip.hook || '').trim();
    const layers = clip.textLayers && clip.textLayers.title ? clip.textLayers : (ownSrc && hookText ? { ...(clip.textLayers || {}), title: { text: hookText.slice(0, 140) } } : (clip.textLayers || null));
    const step = X.stepper(clip);
    const onStep = (t) => { if (signal && signal.aborted) throw Object.assign(new Error('Cancelled.'), { cancelled: true }); step(t); if (progress) progress(null, t); };
    const r = await V.edit(src, { ...styled, targets: styled.effectiveTargets }, { output: out, passes, score, platform, manualMarks: manual, layers, onStep, ...(signal ? { signal } : {}) });
    clip.viral = {
      styleId: st.id, styleName: st.name, passes, captionStyle: CAP.includes(captionStyle) ? captionStyle : null, manualMarks: manual, textLayers: clip.textLayers || null, at: now(), plan: r.plan, before,
      probe: r.probe && { w: r.probe.w, h: r.probe.h, fps: Math.round(r.probe.fps * 100) / 100, seconds: Math.round(r.probe.duration * 10) / 10 },
      score: r.score || null, metrics: r.metrics || null, sfxLicences: r.sfxLicences,
      output: slash(out), liveCaptions: !!r.liveCaptions, timings: r.timings || null, ...(ownSrc ? { engine: 'mission-control', base: slash(src) } : {}),
    };
    clip.file = slash(out); clip.exists = true; clip.missing = false; clip.fileUrl = bust(out);
    // keep the recipe current: style, caption look, layers, and the speaker crop the engine planned
    if (clip.recipe) {
      Object.assign(clip.recipe, { styleId: st.id, captionStyle: clip.viral.captionStyle, hook: hookText || clip.recipe.hook, title: clip.title || clip.recipe.title, textLayers: clip.textLayers || null, updatedAt: now() });
      if (r.plan && (r.plan.cropPath || r.plan.speakers)) clip.recipe.crop = { ...(clip.recipe.crop || {}), engine: { cropPath: r.plan.cropPath || null, speakers: r.plan.speakers || null, base: slash(src) } };
    }
    return r;
  }

  const cleanPasses = (p) => Object.fromEntries(require('../viral-engine.cjs').PASSES.filter(k => p && p[k] === false).map(k => [k, false]));

  Object.assign(X, {
    cleanFile, CAPTION_STYLES, withCaptionStyle, styledPreset, laneStart, cancelPreview, stylePreview, cleanPreview,
    viralPass, cleanPasses,
  });
};
