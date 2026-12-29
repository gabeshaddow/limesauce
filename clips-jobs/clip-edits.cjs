'use strict';
// Clips jobs: per-clip edits the user starts from the clip editor. Timeline (edl), re-cut, restyle, new copy
// from the local model, viral style (single and batch), text layers, burned-in text removal, score, undo,
// cancel and thumbnails. OpenShorts runs them while it has the job; the own engine after that.
const fs = require('node:fs');
const path = require('node:path');
const S = require('../clips-settings.cjs');
const { slash, bust } = require('./helpers.cjs');
const { normalizeSettings } = S;

module.exports = function installClipEdits(X) {
  const { now, llm, V, ST, jobsCore } = X;

  /** Timeline data for the re-cut editor: the clip's segments and nearby words. */
  async function edl(id, idx) {
    const { job, clip } = X.clipJob(id, idx);
    if (X.useOwn(job)) return X.ownEdl(job, clip);
    const e = await X.getEdl(job, clip);
    const lo = Math.min(...e.segments.map(x => x.start)), hi = Math.max(...e.segments.map(x => x.end));
    const span = Math.max(30, hi - lo);
    let from = Math.max(0, lo - span * 0.5), to = hi + span * 0.5;
    if (e.source.duration) to = Math.min(e.source.duration, to);
    if (!e.source.available) { from = e.canonical ? e.canonical.start : lo; to = e.canonical ? e.canonical.end : hi; }
    return {
      ok: true, start: lo, end: hi, segments: e.segments, framing: e.framing, canonical: e.canonical, source: e.source,
      window: { from, to }, words: e.words.filter(w => w.e >= from && w.s <= to).slice(0, 4000), limits: e.limits,
    };
  }

  function recutClip(id, idx, o = {}) {
    const j0 = X.find(id);
    if (j0 && j0.jobId && X.useOwn(j0)) {
      return X.clipOp(id, idx, 'Re-cutting on LimeSauce', async (job, clip) => {
        const start = Number(o.start), end = Number(o.end);
        if (!(Number.isFinite(start) && Number.isFinite(end) && end - start >= 3)) throw new Error('Pick a start and an end at least 3 seconds apart.');
        if (end - start > 180) throw new Error('A clip can be at most 3 minutes long.');
        const keep = { start: clip.start, end: clip.end, duration: clip.duration, ownBase: clip.ownBase, baseFile: clip.baseFile, recipe: clip.recipe ? { ...clip.recipe } : null };
        try {
          const r = await X.runOwn(job, clip, { op: 'recut', label: 'Re-cut', start, end, styleId: X.styleFor(job, clip, o.styleId), captionStyle: o.captionStyle !== undefined ? o.captionStyle : (clip.viral ? clip.viral.captionStyle : (clip.recipe && clip.recipe.captionStyle) || null) });
          return { engine: 'mission-control', segments: [{ start: clip.start, end: clip.end }], ...r };
        } catch (e) { Object.assign(clip, keep); throw e; }
      });
    }
    return X.clipOp(id, idx, 'Re-cutting', async (job, clip) => {
      const s = normalizeSettings({ ...job.settings, ...(clip.overrides || {}),
        trimSilence: o.trimSilence != null ? !!o.trimSilence : job.settings.trimSilence,
        removeFillers: o.removeFillers != null ? !!o.removeFillers : job.settings.removeFillers });
      const start = Number(o.start), end = Number(o.end);
      if (!(Number.isFinite(start) && Number.isFinite(end) && end - start >= 3)) throw new Error('Pick a start and an end at least 3 seconds apart.');
      if (end - start > 180) throw new Error('A clip can be at most 3 minutes long.');
      const e = await X.getEdl(job, clip);
      const segs = X.trimSegments(e, s, start, end);
      const framing = ['auto', 'full', 'track'].includes(o.framing) ? o.framing : (s.layout === 'blur' ? 'full' : null);
      const r = await X.rerender(job, clip, segs, framing, s);
      await X.finishClip(job, clip, s, { recut: false, forceHook: true });
      return { renderPath: r.render_path, segments: segs };
    });
  }

  const RESTYLE_KEYS = ['captions', 'captionPreset', 'captionCustom', 'font', 'fontSize', 'textColor', 'highlightColor', 'captionPosition', 'wordsPerLine', 'uppercase', 'profanityFilter',
    'hook', 'hookStyle', 'hookPosition', 'hookSize', 'hookFont', 'hookSeconds', 'aspect', 'logoPath', 'logoCorner', 'logoSize', 'logoOpacity', 'outroText', 'outroSeconds', 'outroColor',
    'musicPath', 'musicVolume', 'resolution', 'quality', 'normalizeAudio',
    'fxFont', 'fxGlow', 'fxGlowColor', 'fxShadowColor', 'fxLetterSpacing', 'fxScaleX', 'fxScaleY', 'fxOpacity', 'fxOffsetY', 'fxBuild', 'fxAnimIn', 'fxAnimOut', 'fxAnimMs', 'fxSoften', 'fxGooey', 'viralLook', 'viralGrain'];

  function restyleClip(id, idx, patch = {}) {
    const j0 = X.find(id);
    const own = !!(j0 && j0.jobId && X.useOwn(j0));
    return X.clipOp(id, idx, own ? 'Restyling on LimeSauce' : 'Restyling', async (job, clip) => {
      const ov = { ...(clip.overrides || {}) };
      for (const k of RESTYLE_KEYS) if (k in patch) ov[k] = patch[k];
      if ('hookText' in patch) {
        // A typed hook with a flagged word needs the owner's explicit "use it anyway" (allowFlagged) and keeps the warning.
        const m = require('../title-safety.cjs').manual(String(patch.hookText || '').trim(), { allowFlagged: !!patch.allowFlagged });
        if (!m.ok) { const e = new Error(m.error); e.flagged = true; throw e; }
        clip.hookOverride = String(patch.hookText || '').trim().slice(0, 120) || null;
        clip.titleSafety = { ...(clip.titleSafety || {}), override: m.override ? { hook: true, warning: m.warning, at: new Date(now()).toISOString() } : null };
      }
      const s = normalizeSettings({ ...job.settings, ...ov });
      clip.overrides = ov;
      if (own) {
        // OpenShorts' caption and hook endpoints are gone with its folder: the style engine draws both.
        // A caption look comes from patch.captionStyle, or from captionPreset when it names one of the looks.
        const look = 'captionStyle' in patch ? (patch.captionStyle || null)
          : (patch.captionPreset && X.CAPTION_STYLES.includes(patch.captionPreset) ? patch.captionPreset : (clip.viral ? clip.viral.captionStyle : (clip.recipe && clip.recipe.captionStyle) || null));
        if ('hookText' in patch && clip.textLayers && clip.textLayers.title && clip.textLayers.title.text) clip.textLayers = { ...clip.textLayers, title: { text: clip.hookOverride || clip.hook } };
        const r = await X.runOwn(job, clip, { op: 'restyle', label: 'Restyle', styleId: X.styleFor(job, clip, patch.styleId), captionStyle: look, passes: clip.viral ? clip.viral.passes || {} : {}, marks: clip.viral ? clip.viral.manualMarks || null : null });
        return { engine: 'mission-control', ...r };
      }
      await X.captionPass(job, clip, s, true);
      await X.hookPass(job, clip, s, true);
      clip.post = null;
      await X.postPass(job, clip, s);
    });
  }

  function rewriteClip(id, idx, o = {}) {
    return X.clipOp(id, idx, 'Writing new copy', async (job, clip) => {
      if (!llm) throw new Error('The local model is not set up.');
      const own = X.useOwn(job);
      let transcript = '';
      if (own) {
        // the clip's words from its recipe, else the engine's analysis of its base (WhisperX), never OpenShorts
        const R = clip.recipe || {};
        let words = (R.words || []).filter(w => w.s >= clip.start - 0.05 && w.e <= clip.end + 0.05);
        if (!words.length && V && V.analyse) { const b = await X.ensureBase(job, clip, {}); words = ((await V.analyse(b)).words || []); }
        transcript = words.map(w => w.w).join(' ').replace(/\s+/g, ' ').trim();
      } else {
        const t = await X.api('GET', `/api/clip/${encodeURIComponent(job.jobId)}/${clip.index}/transcript`, null, 60000);
        transcript = (t.captions || []).map(c => c.text).join(' ').trim();
      }
      if (!transcript) throw new Error('This clip has no spoken words to write from.');
      const copy = await llm.rewrite({ transcript, title: clip.title, hook: clip.hook, tone: job.settings.tone, account: job.presetName, language: job.settings.language });
      clip.previous = { title: clip.title, hook: clip.hook, tiktok: clip.tiktok, instagram: clip.instagram };
      // Safety: the model's alternatives are the next-best candidates, then the clip's current (already safe) copy.
      const safe = require('../title-safety.cjs').safeClipCopy({ ...copy, why: clip.why }, { altTitles: [...(copy.altTitles || []), clip.title], altHooks: [...(copy.altHooks || []), clip.hook], at: new Date(now()).toISOString() });
      Object.assign(clip, { title: safe.title || clip.title, hook: safe.hook || clip.hook, tiktok: copy.tiktok || clip.tiktok, instagram: copy.instagram || clip.instagram, titleSafety: safe.safety });
      clip.rewritten = true;
      if (clip.recipe) Object.assign(clip.recipe, { title: clip.title, hook: clip.hook, updatedAt: now() });
      if (o.burnHook && own) {
        clip.hookOverride = null;
        if (clip.textLayers && clip.textLayers.title && clip.textLayers.title.text) clip.textLayers = { ...clip.textLayers, title: { text: clip.hook } };
        await X.runOwn(job, clip, { op: 'restyle', label: 'New hook', styleId: X.styleFor(job, clip, null), captionStyle: clip.viral ? clip.viral.captionStyle : (clip.recipe && clip.recipe.captionStyle) || null, passes: clip.viral ? clip.viral.passes || {} : {}, marks: clip.viral ? clip.viral.manualMarks || null : null });
        return { copy, engine: 'mission-control' };
      }
      if (o.burnHook) {
        const s = normalizeSettings({ ...job.settings, ...(clip.overrides || {}) });
        clip.hookOverride = null;
        if (s.hook) { await X.hookPass(job, clip, { ...s, hookText: '' }, false); await X.postPass(job, clip, s); }
      }
      return { copy };
    });
  }

  /** Apply a viral edit style to one clip (per-clip pass toggles), optionally scoring it. */
  function viralClip(id, idx, o = {}) {
    return X.clipOp(id, idx, 'Editing in style', async (job, clip) => {
      if (X.useOwn(job)) {
        // re-render on Mission Control: from the library base, or a fresh cut of the source when nothing is left
        const r = await X.runOwn(job, clip, { op: 'render', label: 'Re-render', styleId: X.styleFor(job, clip, String(o.styleId || '')), captionStyle: o.captionStyle || null, passes: X.cleanPasses(o.passes), marks: Array.isArray(o.marks) ? o.marks : null });
        return { engine: 'mission-control', plan: clip.viral && clip.viral.plan, score: null, ...r };
      }
      const r = await X.viralPass(job, clip, String(o.styleId || ''), { passes: X.cleanPasses(o.passes), score: !!o.score, platform: ['tiktok', 'reels', 'shorts'].includes(o.platform) ? o.platform : 'all', captionStyle: o.captionStyle || null, marks: Array.isArray(o.marks) ? o.marks : null });
      return { plan: r.plan, score: r.score || null };
    });
  }

  /**
   * Per-clip text layers: remove the title card or end card, or reword them. Remembered on the clip and
   * applied on the next re-render (the edit itself runs when the user clicks Re-render).
   * patch: { title: { on?, text? }, cta: { on?, text? } }.
   */
  function setClipLayers(id, idx, patch) {
    const { job, clip } = X.clipJob(id, idx);
    const cur = clip.textLayers || {};
    const next = {};
    for (const k of ['title', 'cta']) {
      const p = patch && patch[k];
      if (!p || typeof p !== 'object') continue;
      const e = {};
      if (typeof p.on === 'boolean') { if (!p.on) e.on = false; }
      else if (cur[k] && cur[k].on === false) e.on = false;
      if ('text' in p) {
        const t = String(p.text || '').trim().slice(0, k === 'title' ? 140 : 60);
        if (t) e.text = t;
      }
      if (e.on === false || e.text) next[k] = e;
    }
    clip.textLayers = next.title || next.cta ? next : null;
    job.updatedAt = now(); X.changed();
    return { ok: true, textLayers: clip.textLayers };
  }

  /**
   * Scan the captionless base of a clip for burned-in text/logos with the local vision model.
   * Returns merged regions plus the sampled frames (with their per-frame boxes) so the UI can
   * show, check and adjust what will be removed. Detection runs on the clean base on purpose:
   * our own burned captions must not be reported as source text.
   */
  function findClipText(id, idx) {
    return X.clipOp(id, idx, 'Scanning for burned-in text', async (job, clip) => {
      const base = X.cleanFile(clip);
      const res = await X.SC.findSourceText({ video: base, workDir: path.dirname(base), framePrefix: `c${idx}`, ffbin: X.FF_TOOLS, onStep: (t) => { clip.busy = t; X.changed(); } });
      return {
        regions: res.regions,
        frames: (res.perFrame || []).map((f) => ({ t: f.t, boxes: f.boxes, url: bust(f.file), file: slash(f.file) })),
      };
    });
  }

  /**
   * Remove the checked regions from the clip's base and remember the cleaned file on
   * the clip; every later render uses it as the base. Two tiers:
   *   method 'inpaint': local LaMa model (ComfyUI python) — reconstructs the pixels,
   *     no blur patch, but takes a few minutes for a typical clip. Default when the
   *     model is installed.
   *   method 'delogo': ffmpeg delogo — instant, but leaves a flat blur behind.
   * If the model is missing the request silently falls back to delogo (with a note).
   * If the clip already has a viral edit it is re-rendered from the cleaned base so
   * the fix is visible now.
   */
  function cleanClipText(id, idx, regionsIn, methodIn) {
    return X.clipOp(id, idx, 'Removing text', async (job, clip) => {
      const regions = (Array.isArray(regionsIn) ? regionsIn : [])
        .filter((r) => r && ['x1', 'y1', 'x2', 'y2'].every((k) => Number.isFinite(r[k])))
        .map((r) => ({ x1: Math.max(0, Math.min(1, r.x1)), y1: Math.max(0, Math.min(1, r.y1)), x2: Math.max(0, Math.min(1, r.x2)), y2: Math.max(0, Math.min(1, r.y2)) }))
        .filter((r) => r.x2 - r.x1 > 0.005 && r.y2 - r.y1 > 0.005);
      if (!regions.length) throw new Error('No regions to remove.');
      const want = methodIn === 'inpaint' || methodIn === 'delogo' ? methodIn : (X.SC.inpaintAvailable().ok ? 'inpaint' : 'delogo');
      let method = want;
      let note = null;
      if (want === 'inpaint' && !X.SC.inpaintAvailable().ok) { method = 'delogo'; note = 'AI inpaint model not found, used fast removal.'; }
      const base = clip.sourceClean && clip.sourceClean.file && fs.existsSync(clip.sourceClean.file)
        ? clip.baseFile && fs.existsSync(clip.baseFile) ? clip.baseFile : clip.file
        : X.cleanFile(clip);
      const onStep = (t) => { clip.busy = t; X.changed(); };
      const out = method === 'inpaint'
        ? await X.SC.removeRegionsInpaint({ video: base, regions, outDir: path.dirname(base), ffbin: X.FF_TOOLS, onStep })
        : await X.SC.removeRegions({ video: base, regions, outDir: path.dirname(base), ffbin: X.FF_TOOLS, onStep });
      clip.sourceClean = { regions, file: slash(out), at: now(), method };
      if (note) clip.sourceClean.note = note;
      let reRendered = false;
      if (clip.viral && clip.viral.styleId) {
        try {
          await X.viralPass(job, clip, clip.viral.styleId, { passes: clip.viral.passes || {}, captionStyle: clip.viral.captionStyle || null, marks: clip.viral.manualMarks || null });
          reRendered = true;
        } catch (e) {
          return { file: slash(out), reRendered: false, warn: String((e && e.message) || e).slice(0, 200) };
        }
      }
      return { file: slash(out), reRendered };
    });
  }

  /** Forget the cleaned base (the file stays on disk; renders go back to the original base). */
  function clearClipText(id, idx) {
    const { job, clip } = X.clipJob(id, idx);
    clip.sourceClean = null;
    job.updatedAt = now(); X.changed();
    return { ok: true };
  }

  /** Style score of the file before the edit (the left side of before / after). */
  function viralScoreBefore(id, idx) {
    return X.clipOp(id, idx, 'Scoring the original', async (job, clip) => {
      if (!clip.viral) throw new Error('Edit this clip in a style first.');
      const st = ST.get(clip.viral.styleId);
      const f = clip.viral.before && clip.viral.before.file;
      if (!st || !f || !fs.existsSync(f)) throw new Error('The original file is gone.');
      const r = await V.scoreFile(f, { ...st, targets: st.effectiveTargets });
      clip.viral.beforeScore = r.score; clip.viral.beforeMetrics = r.metrics;
      if (!clip.viral.score) { const a = await V.scoreFile(clip.file, { ...st, targets: st.effectiveTargets }); clip.viral.score = a.score; clip.viral.metrics = a.metrics; }
      return { before: r.score, after: clip.viral.score };
    });
  }

  /** Put the pre-style file back. */
  function viralUndo(id, idx) {
    return X.clipOp(id, idx, 'Restoring', async (job, clip) => {
      if (!clip.viral || !clip.viral.before) throw new Error('Nothing to undo.');
      const f = clip.viral.before.file;
      if (f && fs.existsSync(f)) { clip.file = slash(f); clip.fileUrl = bust(f); }
      clip.viral = null;
    });
  }

  /** Batch: apply one style to many clips, one after another; survives restarts, stops on Cancel. */
  function viralBatch(id, indices, o = {}) {
    const job = X.find(id);
    if (!job || job.status !== 'completed') return { ok: false, error: 'Wait until the job is finished.' };
    const st = ST.get(String(o.styleId || ''));
    if (!st) return { ok: false, error: 'Pick a style.' };
    const want = (Array.isArray(indices) && indices.length ? indices.map(Number) : job.clips.map(c => c.index)).filter(i => X.clipOf(job, i));
    job.viralQueue = want.map(i => ({ index: i, styleId: st.id, passes: X.cleanPasses(o.passes), score: !!o.score }));
    job.viralDone = 0; job.viralTotal = want.length; X.changed();
    runViralQueue(job);
    return { ok: true, queued: want.length };
  }
  function runViralQueue(job) {
    if (job.viralRunning) return;
    job.viralRunning = true;
    (async () => {
      while (job.viralQueue && job.viralQueue.length) {
        const it = job.viralQueue[0];
        await viralClip(job.id, it.index, it);
        if (job.viralQueue && job.viralQueue[0] === it) { job.viralQueue.shift(); job.viralDone = (job.viralDone || 0) + 1; X.changed(); }
      }
      job.viralQueue = null;
    })().finally(() => { job.viralRunning = false; delete job.viralResume; X.changed(); });
  }
  function viralCancel(id) {
    const job = X.find(id);
    if (!job) return { ok: false, error: 'No such job.' };
    const left = job.viralQueue ? job.viralQueue.length : 0;
    // The rest of the batch never starts; the clip being edited stops at its next step.
    if (left) { const cur = X.clipOf(job, job.viralQueue[0].index); if (cur && cur.busy) cur.cancelReq = true; }
    job.viralQueue = left ? job.viralQueue.slice(0, 1) : null;
    X.changed();
    return { ok: true, stopped: Math.max(0, left - 1) };
  }
  /** Cancel the work running on one clip (style, extras, finishing, re-cut). Stops at the next step. */
  function cancelClip(id, idx) {
    const job = X.find(id);
    if (!job) return { ok: false, error: 'No such job.' };
    const clip = X.clipOf(job, Number(idx));
    if (!clip || !clip.busy) return { ok: false, error: 'Nothing is running on this clip.' };
    clip.cancelReq = true; clip.busy = 'Cancelling after this step'; X.emit();
    // own-engine work stops right away: jobs-core's Cancel kills ffmpeg / yt-dlp
    if (clip.ownJob && jobsCore && jobsCore.cancel) { try { jobsCore.cancel(clip.ownJob); } catch { /* finished */ } }
    const ac = X.ownAborts.get(`${job.id}:${clip.index}`); if (ac) ac.abort();
    if (job.viralQueue && job.viralQueue.length && job.viralQueue[0].index === clip.index) job.viralQueue = job.viralQueue.slice(0, 1);
    return { ok: true, note: 'Stops after the step it is on.' };
  }

  function thumbnailClip(id, idx) {
    return X.clipOp(id, idx, 'Making a thumbnail', async (job, clip) => { await X.thumbPass(job, clip); return { thumb: clip.thumb }; });
  }

  Object.assign(X, {
    edl, recutClip, RESTYLE_KEYS, restyleClip, rewriteClip, viralClip, setClipLayers, findClipText, cleanClipText, clearClipText,
    viralScoreBefore, viralUndo, viralBatch, runViralQueue, viralCancel, cancelClip, thumbnailClip,
  });
};
