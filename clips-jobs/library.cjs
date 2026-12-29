'use strict';
// Clips jobs: Mission Control's own clip library and files on disk. Copies OpenShorts output into
// <libraryRoot>/<job folder>/ before OpenShorts sweeps it, the startup reconciler, Reveal (locate)
// and Save to Downloads.
const fs = require('node:fs');
const path = require('node:path');
const S = require('../clips-settings.cjs');
const { slash, bust, setVideo, sortByScore } = require('./helpers.cjs');
const { safeName } = S;

module.exports = function installLibrary(X) {
  const { outputRoot, downloadsDir, libraryRoot, now } = X;

  // ---------- Mission Control's own clip library ----------
  // OpenShorts deletes its job folders after 24 h (JOB_RETENTION_SECONDS in its app.py). So every clip
  // it makes, and every render added here (mc_, viral_, cleantext_, xtra_, thumbnails), is copied into
  // <libraryRoot>/<job folder>/ and the records point there. Later edits read their base from that
  // folder, so they are written there too. Without a libraryRoot (tests, old callers) nothing changes.
  const OS_PREFIX = /^(subtitled_|hooked_|mc_|recut_|edited_|wm_|temp_|scenes_|viral_|xtra_|cleantext_)/;
  const under = (f, root) => {
    if (!f || !root) return false;
    const a = path.resolve(String(f)).toLowerCase(), b = path.resolve(root).toLowerCase();
    return a === b || a.startsWith(b + path.sep);
  };
  function libDirOf(job) {
    if (!libraryRoot || !job || !job.jobId) return null;
    if (!job.libDir) job.libDir = slash(path.join(libraryRoot, safeName(job.sourceTitle || job.label || 'Clips', 50) + ' ' + String(job.jobId).slice(0, 8)));
    return job.libDir;
  }
  /** Copy one file from the OpenShorts folder into the job's library folder; returns the path to use. */
  function copyIn(job, f) {
    if (!f || !under(f, outputRoot)) return f;
    const dir = libDirOf(job);
    if (!dir) return f;
    const dest = path.join(dir, path.basename(String(f)));
    try {
      if (!fs.existsSync(f)) return fs.existsSync(dest) ? slash(dest) : f;
      fs.mkdirSync(dir, { recursive: true });
      const a = fs.statSync(f);
      let b = null; try { b = fs.statSync(dest); } catch { b = null; }
      if (!b || b.size !== a.size || b.mtimeMs < a.mtimeMs) fs.copyFileSync(f, dest);
      return slash(dest);
    } catch { return f; }
  }
  /** Move every file a clip points at into the library (copy, the OpenShorts copy is left for OpenShorts). */
  function keepClip(job, clip) {
    if (!clip || !libDirOf(job)) return false;
    let moved = false;
    const fix = (obj, k, urlKey) => {
      if (!obj || !obj[k]) return;
      const n = copyIn(job, obj[k]);
      if (n !== obj[k]) { obj[k] = n; moved = true; if (urlKey) obj[urlKey] = bust(n); }
    };
    // The clean original (no captions or hook burned in) is the base every style render starts from.
    try {
      const tail = `_clip_${clip.index + 1}.mp4`;
      for (const n of fs.readdirSync(path.join(outputRoot, job.jobId))) if (n.endsWith(tail) && !OS_PREFIX.test(n)) copyIn(job, path.join(outputRoot, job.jobId, n));
    } catch { /* the OpenShorts folder is gone */ }
    fix(clip, 'baseFile'); fix(clip, 'file', 'fileUrl'); fix(clip, 'thumb', 'thumbUrl');
    if (clip.viral) { fix(clip.viral, 'output'); if (clip.viral.before) fix(clip.viral.before, 'file', 'url'); }
    if (clip.sourceClean) fix(clip.sourceClean, 'file');
    if (clip.extras) fix(clip.extras, 'source');
    if (clip.file) { clip.exists = fs.existsSync(clip.file); if (clip.exists) clip.missing = false; }
    return moved;
  }
  const keepJob = (job) => { for (const c of job.clips || []) keepClip(job, c); };
  /** setVideo for an OpenShorts edit, then copy the new file into the library. */
  const sv = (job, clip, url) => { setVideo(clip, url, X.ctx(job)); keepClip(job, clip); };

  /**
   * Startup check: copy whatever is still in the OpenShorts folder, then look at every clip file on disk
   * and save the result to clips-jobs.json (exists, missing, missingSince, job.files counts).
   */
  function reconcile() {
    const summary = { jobs: 0, clips: 0, onDisk: 0, missing: 0, copied: 0 };
    for (const job of X.jobs) {
      if (!Array.isArray(job.clips) || !job.clips.length) continue;
      summary.jobs++;
      let missing = 0;
      for (const c of job.clips) {
        summary.clips++;
        if (job.jobId && keepClip(job, c)) summary.copied++;
        const ok = !!(c.file && fs.existsSync(c.file));
        c.exists = ok; c.missing = !ok;
        if (ok) { c.fileUrl = bust(c.file); delete c.missingSince; } else { c.fileUrl = null; c.missingSince = c.missingSince || now(); missing++; }
        if (c.thumb && !fs.existsSync(c.thumb)) c.thumbUrl = null;
      }
      job.files = { onDisk: job.clips.length - missing, missing, checkedAt: now() };
      summary.onDisk += job.clips.length - missing; summary.missing += missing;
      summary.recipes = (summary.recipes || 0) + X.backfillRecipes(job);
    }
    X.save();
    return summary;
  }

  /** Local file for a clip (or the job folder), only inside the OpenShorts output root. */
  function locate(id, clipIndex) {
    const job = X.find(id);
    if (!job || !job.jobId) return null;
    const root = path.resolve(outputRoot);
    const osDir = path.resolve(outputRoot, job.jobId);
    if (!osDir.startsWith(root)) return null;
    const lib = job.libDir && libraryRoot && under(job.libDir, libraryRoot) ? path.resolve(job.libDir) : null;
    const dir = lib && fs.existsSync(lib) ? lib : osDir;
    if (clipIndex != null) {
      const c = (job.clips || []).find(x => x.index === Number(clipIndex));
      if (c && c.file) { const f = path.resolve(c.file); if ((under(f, outputRoot) || (libraryRoot && under(f, libraryRoot))) && fs.existsSync(f)) return { file: f, dir: path.dirname(f) }; }
    }
    return fs.existsSync(dir) ? { file: null, dir } : null;
  }

  /** Copy clips of a finished job into Downloads, named by the job's naming template. */
  function saveSelected(id, indices) {
    const job = X.find(id);
    if (!job || job.status !== 'completed') return { ok: false, error: 'That job has no finished clips.' };
    const want = Array.isArray(indices) ? new Set(indices.map(Number)) : null;
    const ranked = sortByScore(job.clips);
    const files = ranked.filter(c => (!want || want.has(c.index)) && c.file && fs.existsSync(c.file));
    if (!files.length) return { ok: false, error: want ? 'Pick at least one clip that has a file.' : 'None of these clip files are on disk any more. Press Re-render from the source.' };
    const dest = path.join(downloadsDir, safeName(job.sourceTitle || job.label, 60) + ' ' + String(job.jobId).slice(0, 6));
    fs.mkdirSync(dest, { recursive: true });
    const names = [];
    for (const c of files) {
      const name = S.fileNameFor(job.settings.naming, { rank: ranked.indexOf(c) + 1, score: c.score, title: c.title, index: c.index, source: job.sourceTitle || '' });
      fs.copyFileSync(c.file, path.join(dest, name));
      if (c.thumb && fs.existsSync(c.thumb)) fs.copyFileSync(c.thumb, path.join(dest, name.replace(/\.mp4$/, '.jpg')));
      names.push(name);
    }
    return { ok: true, dir: slash(dest), count: files.length, files: names };
  }
  const saveAll = (id) => saveSelected(id, null);

  Object.assign(X, { under, libDirOf, copyIn, keepClip, keepJob, sv, reconcile, locate, saveSelected, saveAll });
};
