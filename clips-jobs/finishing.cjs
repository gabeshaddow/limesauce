'use strict';
// Clips jobs: the finishing pass and the per-clip work plumbing. OpenShorts per-clip endpoints (re-cut,
// captions, hook), the ffmpeg polish step, thumbnails, Hyperframes extras, per-job locks and clipOp.
const fs = require('node:fs');
const path = require('node:path');
const S = require('../clips-settings.cjs');
const { slash, bust, sortByScore } = require('./helpers.cjs');

module.exports = function installFinishing(X) {
  const { dataDir, now, post, V, ST, HFR } = X;

  // ---------- finishing pass and per-clip edits ----------
  function withLock(key, fn) {
    const prev = X.locks.get(key) || Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    X.locks.set(key, next.catch(() => {}));
    return next;
  }
  const clipOf = (job, idx) => (job.clips || []).find(c => c.index === Number(idx));

  async function getEdl(job, clip) {
    const e = await X.api('GET', `/api/clip/${encodeURIComponent(job.jobId)}/${clip.index}/edl`, null, 60000);
    return {
      segments: e.segments || [], framing: e.framing || 'auto', canonical: e.canonical_range || null,
      duration: Number(e.duration) || 0, words: (e.words || []).map(w => ({ w: w.w, s: w.s, e: w.e })),
      source: { available: !!(e.source && e.source.available), duration: e.source ? Number(e.source.duration) || null : null },
      limits: e.limits || { max_segments: 12, min_segment_seconds: 0.5, max_total_seconds: 180 },
    };
  }

  async function rerender(job, clip, segments, framing, s) {
    const body = { job_id: job.jobId, clip_index: clip.index, segments, reapply_captions: !!s.captions };
    if (framing) body.framing = framing;
    const r = await X.api('POST', '/api/clip/rerender', body);
    X.sv(job, clip, r.new_video_url);
    clip.start = Number(r.start); clip.end = Number(r.end);
    clip.duration = Math.round(Number(r.duration || (r.end - r.start)) * 10) / 10;
    return r;
  }

  async function captionPass(job, clip, s, force) {
    if (!s.captions) {
      if (force) {
        const r = await X.api('POST', '/api/subtitle/remove', { job_id: job.jobId, clip_index: clip.index });
        if (r && r.new_video_url) X.sv(job, clip, r.new_video_url);
      }
      return;
    }
    const style = S.captionStyle(s) || (force ? { preset: 'default', position: s.captionPosition } : null);
    if (!style) return;
    const body = { job_id: job.jobId, clip_index: clip.index, ...style };
    if (s.profanityFilter) {
      const t = await X.api('GET', `/api/clip/${encodeURIComponent(job.jobId)}/${clip.index}/transcript`, null, 60000);
      const m = S.maskCaptions(t.captions || []);
      if (m.words.length) body.words = m.words;
      clip.maskedWords = m.masked;
    }
    const r = await X.api('POST', '/api/subtitle', body);
    X.sv(job, clip, r.new_video_url);
  }

  async function hookPass(job, clip, s, force) {
    if (!s.hook) {
      if (force) {
        try { const r = await X.api('POST', '/api/hook', { job_id: job.jobId, clip_index: clip.index, remove: true }); X.sv(job, clip, r.new_video_url); } catch { /* no hook to remove */ }
      }
      return;
    }
    const text = (clip.hookOverride || s.hookText || clip.hook || '').trim();
    if (!text) return;
    const r = await X.api('POST', '/api/hook', { job_id: job.jobId, clip_index: clip.index, text, ...S.hookStyle(s) });
    X.sv(job, clip, r.new_video_url);
  }

  async function postPass(job, clip, s) {
    const opts = S.postOptions(s);
    if (!opts || !post) return;
    if (!clip.baseFile || !fs.existsSync(clip.baseFile)) throw new Error('The clip file is missing, so the polish step could not run.');
    const out = path.join(path.dirname(clip.baseFile), 'mc_' + path.basename(clip.baseFile));
    const r = await post.apply(clip.baseFile, out, opts);
    clip.file = slash(out); clip.exists = true; clip.fileUrl = bust(out);
    clip.post = { size: `${r.after.w}x${r.after.h}`, seconds: Math.round(r.after.duration * 10) / 10, encoder: r.encoder };
  }

  async function thumbPass(job, clip) {
    if (!post) throw new Error('Thumbnails need ffmpeg, which was not found.');
    const cur = clip.file && fs.existsSync(clip.file) ? clip.file : clip.baseFile;
    if (!cur || !fs.existsSync(cur)) throw new Error('The clip file is missing.');
    // Prefer the clean render (no burned captions or hook) so the title is not drawn over captions.
    const tail = `_clip_${clip.index + 1}.mp4`;
    const clean = fs.readdirSync(path.dirname(cur)).find(n => n.endsWith(tail) && !/^(subtitled_|hooked_|mc_|recut_|edited_|wm_|temp_|scenes_|xtra_)/.test(n));
    const src = clean ? path.join(path.dirname(cur), clean) : cur;
    const out = path.join(path.dirname(cur), `thumb_${clip.index + 1}.jpg`);
    await post.thumbnail(src, out, clip.title);
    clip.thumb = slash(out); clip.thumbUrl = bust(out);
  }

  function trimSegments(edl, s, start, end) {
    const lo = start != null ? start : Math.min(...edl.segments.map(x => x.start));
    const hi = end != null ? end : Math.max(...edl.segments.map(x => x.end));
    if (!(s.trimSilence || s.removeFillers)) return [{ start: lo, end: hi }];
    return S.keepSegments(edl.words, lo, hi, { gap: s.trimSilence ? s.silenceGap : 999, fillers: s.removeFillers, maxSegments: edl.limits.max_segments || 12 });
  }

  /** Cooperative Cancel for work on one clip: checked between passes and at every engine step. */
  const halt = (clip) => { if (clip && clip.cancelReq) throw new Error('Cancelled.'); };
  const stepper = (clip) => (t) => { halt(clip); clip.busy = t; X.emit(); };

  /** Apply the job settings to one clip (the finishing pass). */
  async function finishClip(job, clip, s, { recut = null, forceHook = false } = {}) {
    const plan = S.finishPlan(s);
    const doRecut = recut != null ? recut : plan.recut;
    if (doRecut) {
      const e = await getEdl(job, clip);
      halt(clip);
      await rerender(job, clip, trimSegments(e, s), plan.framing, s);
    }
    halt(clip);
    if (plan.captions) await captionPass(job, clip, s, false);
    halt(clip);
    if (plan.hook || ((doRecut || forceHook) && s.hook)) await hookPass(job, clip, s, false);
    halt(clip);
    await postPass(job, clip, s);
    halt(clip);
    if (s.viralStyle && V && ST) await X.viralPass(job, clip, s.viralStyle, {});
    halt(clip);
    if (plan.extras) await extrasPass(job, clip, s);
    halt(clip);
    if (plan.thumbnails) await thumbPass(job, clip);
  }

  /** Clips extras: the account's intro sting, lower third and outro card around the finished clip (Hyperframes). */
  async function extrasPass(job, clip, s) {
    const cur = clip.file && fs.existsSync(clip.file) ? clip.file : clip.baseFile;
    if (!cur || !fs.existsSync(cur)) throw new Error('The clip file is missing, so the extras could not be added.');
    const src = path.basename(cur).startsWith('xtra_') && clip.extras && clip.extras.source && fs.existsSync(clip.extras.source) ? clip.extras.source : cur;
    const out = path.join(path.dirname(src), 'xtra_' + path.basename(src).replace(/^xtra_/, ''));
    clip.busy = 'Adding the intro, lower third and outro'; X.emit();
    const r = await require('../clips-extras.cjs').extrasPass({ renderer: HFR(), probe: async (f) => { const p = post ? await post.probe(f) : null; if (!p) throw new Error('ffprobe is not available.'); return p; }, input: src, output: out, s, dataDir });
    clip.extras = { account: r.account, pieces: r.pieces, source: slash(src), seconds: r.seconds, at: now() };
    clip.file = slash(out); clip.exists = true; clip.fileUrl = bust(out);
  }

  function runFinish(job) {
    if (X.finishing.has(job.id)) return;
    X.finishing.add(job.id);
    withLock(job.id, async () => {
      const total = job.clips.length;
      let failed = 0;
      for (const clip of sortByScore(job.clips)) {
        if (job.status !== 'finishing') break;
        if (clip.finished) continue;
        clip.busy = 'Finishing'; X.changed();
        try { await finishClip(job, clip, job.settings); clip.finishError = null; } catch (e) { clip.finishError = clip.cancelReq ? 'Cancelled. This clip keeps the OpenShorts version.' : String((e && e.message) || e).slice(0, 300); failed++; }
        clip.busy = null; clip.finished = true; delete clip.cancelReq;
        job.detail = `${job.clips.filter(c => c.finished).length} of ${total} clips finished`;
        job.updatedAt = now(); X.changed();
      }
      if (job.status === 'finishing') {
        job.status = 'completed'; job.stage = 'Done'; job.detail = ''; job.finishedAt = now();
        if (failed) job.note = `${failed} clip${failed === 1 ? '' : 's'} kept the OpenShorts version because a finishing step failed. Open the clip to see why.`;
        X.changed();
      }
    }).finally(() => X.finishing.delete(job.id));
  }

  function clipJob(id, idx) {
    const job = X.find(id);
    if (!job || !job.jobId) throw new Error('No such job.');
    if (job.status !== 'completed') throw new Error('Wait until the job is finished.');
    const clip = clipOf(job, idx);
    if (!clip) throw new Error('No such clip.');
    return { job, clip };
  }

  async function clipOp(id, idx, label, fn) {
    const { job, clip } = clipJob(id, idx);
    return withLock(job.id, async () => {
      clip.busy = label; clip.finishError = null; X.changed();
      try {
        const extra = await fn(job, clip);
        clip.edits = (clip.edits || 0) + 1;
        return { ok: true, clip: { ...clip }, ...(extra || {}) };
      } catch (e) {
        const cancelled = !!clip.cancelReq;
        const flagged = !!(e && e.flagged);
        const msg = cancelled ? 'Cancelled. The clip keeps its previous version.' : String((e && e.message) || e).slice(0, 300);
        // A flagged hook is a question for the owner, not a failed render: the clip keeps no error.
        if (!flagged) clip.finishError = msg;
        return { ok: false, cancelled, error: msg, ...(flagged ? { flagged: true } : {}) };
      } finally { clip.busy = null; delete clip.cancelReq; job.updatedAt = now(); X.changed(); }
    });
  }

  Object.assign(X, {
    withLock, clipOf, getEdl, rerender, captionPass, hookPass, postPass, thumbPass, trimSegments, halt, stepper,
    finishClip, extrasPass, runFinish, clipJob, clipOp,
  });
};
