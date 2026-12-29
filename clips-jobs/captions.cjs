'use strict';
// Clips jobs: live caption editor support. Which file holds a clip's editable captions, the captionless
// copy backfill for older viral edits, and the follow-up after a caption-only save.
const fs = require('node:fs');
const path = require('node:path');
const S = require('../clips-settings.cjs');
const { slash, bust } = require('./helpers.cjs');
const { normalizeSettings } = S;

module.exports = function installCaptions(X) {
  const { now, V, ST } = X;

  /** The viral-edited file whose captions the live caption editor works on. */
  function captionsVideo(clip) {
    if (!clip || !clip.viral) return null;
    const f = clip.viral.output || (clip.extras && clip.extras.source) || clip.file;
    return f ? slash(f) : null;
  }
  const findCaptionClip = (video) => {
    const v = slash(path.resolve(String(video || ''))).toLowerCase();
    for (const job of X.jobs) for (const clip of job.clips || []) { const f = captionsVideo(clip); if (f && slash(path.resolve(f)).toLowerCase() === v) return { job, clip }; }
    return null;
  };

  /**
   * Backfill: rebuild the captionless copy of an older viral edit from the engine's cached steps (the Whisper
   * analysis cache and, for edits made after live captions shipped, the saved edit inputs). When the re-planned
   * edit differs from the stored one (for example the hook came from the local model and was not saved),
   * nothing is written and the clip says 'Re-run style once to enable live captions'.
   */
  async function backfillCaptions(video) {
    const hit = findCaptionClip(video);
    if (!hit || !V || !ST) return { ok: false, needsRerun: true, error: 'Re-run style once to enable live captions.' };
    const { job, clip } = hit;
    const st0 = ST.get(clip.viral.styleId);
    if (!st0) return { ok: false, needsRerun: true, error: 'That style is gone. Re-run style once to enable live captions.' };
    const st = X.withCaptionStyle(st0, clip.viral.captionStyle);
    const out = captionsVideo(clip);
    const lcm = require('../live-captions.cjs');
    const side = lcm.readSidecar(out);
    let src;
    try { src = side && side.edit && side.edit.input && fs.existsSync(side.edit.input) ? side.edit.input : X.cleanFile(clip); } catch (e) { return { ok: false, needsRerun: true, error: 'The source render is gone. Re-run style once to enable live captions.' }; }
    if (!fs.existsSync(src + '.viral-analysis.json') && !(side && side.edit)) return { ok: false, needsRerun: true, error: 'No cached analysis for this clip. Re-run style once to enable live captions.' };
    return X.withLock(job.id, async () => {
      clip.busy = 'Making the captionless copy'; X.changed();
      try {
        const e = side && side.edit;
        const r = await V.edit(src, { ...st, targets: st.effectiveTargets }, {
          passes: (e && e.passes) || clip.viral.passes || {}, platform: (e && e.platform) || 'all', manualMarks: (e && e.manualMarks) || clip.viral.manualMarks || null,
          layers: (e && e.layers) || clip.textLayers || null,
          llmMarks: e ? (e.llm || {}) : {}, useLlm: false, rebuild: { video: out, expect: (e && e.plan) || clip.viral.plan }, onStep: X.stepper(clip),
        });
        if (!r.ok) return { ok: false, needsRerun: true, error: r.error };
        clip.viral.liveCaptions = true; clip.viral.liveCaptionsSource = 'backfill';
        return { ok: true, rebuilt: true };
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err).slice(0, 300) };
      } finally { clip.busy = null; delete clip.cancelReq; job.updatedAt = now(); X.changed(); }
    });
  }

  /** After a caption-only save: refresh the clip's file link and redo the extras around it when it had them. */
  async function captionsSaved(video) {
    const hit = findCaptionClip(video);
    if (!hit) return { ok: false };
    const { job, clip } = hit;
    // The live editor can reword or remove the title card and end card: remember them as text layers so
    // a later re-render keeps what is in the video now. The render's own plan is the baseline, so a
    // save that leaves them alone does not pin anything.
    const side = require('../live-captions.cjs').readSidecar(video);
    const t = side && side.track;
    if (t) {
      const L = clip.textLayers ? { ...clip.textLayers } : {};
      const planTitle = clip.viral && clip.viral.plan && clip.viral.plan.title;
      const planCta = clip.viral && clip.viral.plan && clip.viral.plan.cta;
      if (t.hook && t.hook.text && t.hook.text !== planTitle) L.title = { text: String(t.hook.text).slice(0, 140) };
      else if (!t.hook && planTitle) L.title = { on: false };
      if (t.cta && t.cta.text && t.cta.text !== planCta) L.cta = { text: String(t.cta.text).slice(0, 60) };
      else if (!t.cta && planCta) L.cta = { on: false };
      clip.textLayers = L.title || L.cta ? L : null;
    }
    if (clip.extras && clip.file && slash(clip.file) !== slash(video)) {
      return X.clipOp(job.id, clip.index, 'Adding the intro, lower third and outro again', async () => { await X.extrasPass(job, clip, normalizeSettings({ ...job.settings, ...(clip.overrides || {}) })); });
    }
    clip.fileUrl = bust(clip.file); clip.captionsEditedAt = now(); job.updatedAt = now(); X.changed();
    return { ok: true };
  }

  Object.assign(X, { captionsVideo, findCaptionClip, backfillCaptions, captionsSaved });
};
