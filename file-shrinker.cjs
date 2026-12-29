'use strict';
// File shrinker: the part that runs. Any video, audio or picture file on this PC becomes a smaller
// copy with ffmpeg, started as an outside program. The source is never changed. Jobs live in the main
// process, one runs at a time, and every number on the page (facts, percent, fps, time left,
// sizes) comes from ffprobe, ffmpeg's own progress output or the finished file.
// The rules (presets, size maths, arguments, parsers) are in shrink-core.cjs.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const core = require('./shrink-core.cjs');
const { needReply } = require('./helpers.cjs');
const X = require('./shrink-filters.cjs');

const MAX_JOBS = 60;
const MAX_ATTEMPTS = 5;
const MAX_SAVED = 30;
const CACHE_DAYS = 14;
const SCAN_MAX = 500;
const SCAN_DEPTH = 5;
const FINISHED = (j) => !['queued', 'running'].includes(j.status);
const byName = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

/** Run a program to the end and keep what it printed. Used for ffprobe, the encoder list and single frames. */
function captureRun(bin, args, { timeout = 30000, cwd = undefined } = {}) {
  return new Promise((resolve) => {
    let out = '', err = '', done = false, child;
    const finish = (code) => { if (!done) { done = true; clearTimeout(timer); resolve({ code, out, err }); } };
    try { child = spawn(bin, args, { windowsHide: true, cwd }); } catch (e) { return resolve({ code: -1, out: '', err: e.message }); }
    const timer = setTimeout(() => { try { child.kill(); } catch {} finish(-2); }, timeout);
    child.stdout.on('data', (d) => { if (out.length < 4e6) out += d; });
    child.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
    child.on('error', (e) => { err = e.message; finish(-1); });
    child.on('close', (code) => finish(code));
  });
}

// ffmpeg's last line, without its own "[mp4 @ 000001a2b3c4]" tag in front.
const lastLine = (s) => (String(s || '').trim().split(/\r?\n/).filter(Boolean).pop() || '').replace(/^(\[[^\]]*\]\s*)+/, '').trim();
// A work folder is removed when its run ends. On Windows that can fail for a moment after ffmpeg
// is stopped, and it must never stop the queue, so it is tried a few times and then left for the sweep.
const dropDir = (dir) => { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 120 }); } catch {} };
const WORK_DIR = /^limesauce-(shrink|est)-/;
const WORK_DAYS = 2;

function createFileShrinker({ ffmpeg, ffprobe = null, outDir, dataDir, cacheDir = null, workRoot = os.tmpdir(), assets = null, capture = captureRun, spawnFn = spawn, now = () => new Date(), thumbs: thumbsOpt = null }) {
  const probeBin = ffprobe || (ffmpeg ? path.join(path.dirname(ffmpeg), 'ffprobe' + path.extname(ffmpeg)) : null);
  const cache = cacheDir || path.join(dataDir, 'shrink-cache');
  // Stills come from the one thumbnail service (media-thumbs.cjs). The app passes its shared one; on its own this
  // tool makes one that runs through capture.
  let thumbsOwn = null;
  const thumbs = () => thumbsOpt || thumbsOwn || (thumbsOwn = require('./media-thumbs.cjs').createMediaThumbs({ ffmpeg, cacheDir: cache, run: (bin, args, { timeoutMs } = {}) => capture(bin, args, { timeout: timeoutMs }).then((r) => r.code === 0) }));
  const store = path.join(dataDir, 'shrink-jobs.json');
  const presetStore = path.join(dataDir, 'shrink-presets.json');
  const listeners = new Set();
  const probes = new Map();
  const crops = new Map();
  const measures = new Map();
  let jobs = [], saved = [], loaded = false, paused = false, running = null, capsP = null, pruned = false;
  let estToken = 0, estChild = null, weighed = 0;

  const available = () => !!ffmpeg && fs.existsSync(ffmpeg) && !!probeBin && fs.existsSync(probeBin);
  const pub = (j) => { const o = {}; for (const k of Object.keys(j)) if (k[0] !== '_') o[k] = j[k]; return o; };
  const list = () => { load(); return jobs.map(pub); };
  const emit = () => { const l = list(); for (const cb of listeners) { try { cb(l); } catch {} } };
  const persist = () => { try { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(store, JSON.stringify({ jobs: jobs.map(pub) })); } catch {} };

  function load() {
    if (loaded) return;
    loaded = true;
    try { jobs = (JSON.parse(fs.readFileSync(store, 'utf8')).jobs || []).filter((j) => j && j.id && j.file); } catch { jobs = []; }
    // Nothing survives a restart half done: a job that was waiting says so and can be started again.
    for (const j of jobs) if (j.status === 'queued' || j.status === 'running') {
      // A half-made copy from a run that was cut off is not a result. The name is this tool's own, so it is safe to remove.
      if (j.status === 'running' && j.out) { try { fs.rmSync(j.out, { force: true }); } catch {} j.out = ''; }
      j.status = 'cancelled'; j.error = 'Stopped when LimeSauce closed.';
    }
    sweepWork();
    try { saved = (JSON.parse(fs.readFileSync(presetStore, 'utf8')).presets || []).filter((p) => p && p.id && p.label && p.opts); } catch { saved = []; }
  }

  /** Work folders left behind by a run that was cut off (the app was closed or killed) are removed once they are days old. */
  function sweepWork() {
    try {
      const old = Date.now() - WORK_DAYS * 864e5;
      for (const n of fs.readdirSync(workRoot)) {
        if (!WORK_DIR.test(n)) continue;
        const p = path.join(workRoot, n);
        try { if (fs.statSync(p).mtimeMs < old) dropDir(p); } catch {}
      }
    } catch {}
  }

  /** What this PC's ffmpeg can encode. Hardware encoders count only after a real test encode worked. */
  function caps() {
    if (!capsP) capsP = (async () => {
      const r = await capture(ffmpeg, ['-hide_banner', '-encoders'], { timeout: 20000 });
      const listed = core.parseEncoders(r.out);
      const cands = core.hardwareCandidates(listed);
      const [fl, ...passed] = await Promise.all([capture(ffmpeg, ['-hide_banner', '-filters'], { timeout: 20000 })].concat(cands.map((e) => capture(ffmpeg, core.hardwareTestArgs(e), { timeout: 20000 }).then((t) => t.code === 0))));
      const names = fl && fl.code === 0 ? core.parseFilters(fl.out) : null;
      // An NVIDIA card that works is asked once more, with the fuller settings for a size limit.
      const nv = cands.filter((e, i) => passed[i] && /_nvenc$/.test(e));
      const rich = await Promise.all(nv.map((e) => capture(ffmpeg, core.richTestArgs(e), { timeout: 20000 }).then((t) => t.code === 0)));
      return core.buildCaps(listed, new Set(cands.filter((_, i) => passed[i])), names && names.size ? names : null, new Set(nv.filter((_, i) => rich[i])));
    })().catch(() => core.buildCaps(new Set()));
    return capsP;
  }

  function statKey(file) { try { const s = fs.statSync(file); return s.isFile() ? { key: `${file}|${s.mtimeMs}|${s.size}`, bytes: s.size } : null; } catch { return null; } }

  /** The real facts of a file, straight from ffprobe. */
  async function probe(input) {
    const file = path.resolve(String(input || ''));
    const st = statKey(file);
    if (!st) return { ok: false, error: 'That file is not there any more.' };
    if (!core.accepts(file)) return { ok: false, error: 'Pick a video, audio or picture file.' };
    if (!available()) return needReply('ffmpeg');
    if (probes.has(st.key)) return probes.get(st.key);
    const r = await capture(probeBin, ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', file], { timeout: 30000 });
    const still = core.IMAGE_EXT.test(file);
    const facts = r.code === 0 ? core.parseProbe(r.out, { bytes: st.bytes, image: still }) : null;
    // HDR10 mastering numbers often sit on the frames, not the stream. One more quick look reads them, so a kept-HDR copy can carry them over.
    if (facts && facts.kind === 'video' && facts.video && facts.video.hdr && !facts.video.master) {
      const fr = await capture(probeBin, X.frameSideArgs(file), { timeout: 30000 });
      if (fr.code === 0) { const side = X.parseFrameSide(fr.out); if (side.master) facts.video.master = side.master; if (side.cll && !facts.video.cll) facts.video.cll = side.cll; }
    }
    // A photo stored on its side (EXIF orientation) is turned upright by ffmpeg, so its size is read the way it will come out.
    if (facts && facts.kind === 'image' && facts.video) {
      const fr = await capture(probeBin, X.frameSideArgs(file), { timeout: 30000 });
      if (fr.code === 0 && Math.abs(X.parseFrameTurn(fr.out)) % 180 === 90) facts.video = { ...facts.video, width: facts.video.height, height: facts.video.width };
    }
    const res = facts ? { ok: true, file, name: path.basename(file), bytes: st.bytes, probe: facts } : { ok: false, error: still ? 'This picture could not be read.' : 'This file could not be read as video or audio.' };
    if (probes.size > 200) probes.clear();
    probes.set(st.key, res);
    return res;
  }

  function pruneCache() {
    if (pruned) return; pruned = true;
    try {
      load();
      const keep = new Set(jobs.flatMap((j) => [j.poster, j.outPoster]).filter(Boolean).map((f) => path.basename(f)));
      const old = Date.now() - CACHE_DAYS * 864e5;
      for (const f of fs.readdirSync(cache)) { if (keep.has(f)) continue; const p = path.join(cache, f); try { if (fs.statSync(p).mtimeMs < old) fs.rmSync(p, { recursive: true, force: true }); } catch {} }
    } catch {}
  }

  /**
   * One real frame of the file as a JPG (for a sound file, a picture of its real waveform; for a
   * still picture, the picture itself). Cached on disk. An HDR video is mapped to SDR so the frame
   * looks right on the page. `exact` keeps a still picture as a PNG, for comparing.
   */
  async function frame(input, { t = null, width = 640, q = 4, exact = false, urgent = false } = {}) {
    const p = await probe(input);
    if (!p.ok) return p;
    const kind = p.probe.kind;
    const dur = p.probe.duration || 0;
    const at = kind !== 'video' ? 0 : Math.max(0, Math.min(t == null ? dur * 0.1 : Number(t) || 0, Math.max(0, dur - 0.05)));
    const w = Math.max(160, Math.min(1280, Math.round(Number(width) || 640)));
    const qv = Math.max(2, Math.min(8, Math.round(Number(q) || 4)));
    pruneCache();
    // Made by the one thumbnail service (media-thumbs.cjs) and kept in this tool's cache folder. A sound file
    // shows its sound wave; a picture is never made bigger and, unless kept exact as a PNG, its see-through
    // parts are shown on white; an HDR video frame is tone mapped.
    const opts = kind === 'audio' ? { kind, width: w, waveColor: '7cb518', waveRatio: 0.3 }
      : kind === 'image' ? { kind, width: w, png: !!exact, flatten: !exact, q: qv }
        : { kind: 'video', at, width: w, upscale: true, filter: p.probe.video && p.probe.video.hdr ? X.TONEMAP : '', q: qv };
    const r = await thumbs().still(p.file, { ...opts, dir: cache, urgent });
    if (!r.ok || !fs.existsSync(r.file)) return { ok: false, error: 'No picture could be made from this file.' };
    return { ok: true, file: r.file, t: at, kind };
  }

  /**
   * Where the black bars of a file are, found by ffmpeg's cropdetect on four real stretches of it
   * (one look for a still picture). The answer is kept for as long as the file does not change.
   */
  async function detectCrop(input) {
    const p = await probe(input);
    if (!p.ok) return p;
    if (!p.probe.video) return { ok: false, error: 'This file has no picture to crop.' };
    const st = statKey(p.file);
    if (crops.has(st.key)) return crops.get(st.key);
    const still = p.probe.kind === 'image';
    const points = X.detectPoints(still ? 0 : p.probe.duration);
    const boxes = await Promise.all(points.map((t) => capture(ffmpeg, X.cropdetectArgs(p.file, t, { still }), { timeout: 60000 }).then((r) => (r.code === 0 ? X.parseCropdetect(r.err) : null))));
    const res = { ok: true, looked: boxes.filter(Boolean).length, ...X.cropFromDetections(boxes, p.probe.video.width, p.probe.video.height) };
    if (crops.size > 200) crops.clear();
    // A search that could not look at all is not remembered, so it is tried again next time.
    if (res.looked) crops.set(st.key, res);
    return res;
  }

  function checkDir(o) {
    const dir = o && o.output && o.output.dir;
    if (!dir) return null;
    try { if (path.isAbsolute(dir) && fs.statSync(dir).isDirectory()) return null; } catch {}
    return 'That folder is not there any more. Pick another one.';
  }

  /**
   * What the file itself says about a size limit: how much each picture size needs (short pieces are encoded
   * roughly and weighed) and whether both sides of the sound are the same. Kept for as long as the file and
   * the settings that change it stay the same. A piece that cannot be weighed leaves the planner on its table.
   */
  async function weigh(plan, make, { stop = () => false, hold = null } = {}) {
    if (!plan.ok || !plan.measure) return plan;
    const st = statKey(plan.input), o = plan.opts;
    const key = JSON.stringify([st && st.key, o.trim, o.filters, plan.crop, plan.hdr.tonemap, o.video.fps, o.audio.track]);
    const known = measures.get(key) || { demand: null, sameSides: null };
    if (measures.size > 200) measures.clear();
    measures.set(key, known);
    const tmp = fs.mkdtempSync(path.join(workRoot, 'limesauce-est-'));
    const run = (args) => runFfmpeg(args, { cwd: tmp, hold });
    try {
      let p = make(known);
      if (p.ok && p.measure && p.measure.sides && known.sameSides == null) {
        const r = await run(core.sidesArgs(p));
        if (stop()) return p;
        known.sameSides = r.code === 0 ? core.parseSides(r.err) === true : false;
        p = make(known);
      }
      const points = core.samplePoints(o.trim.start, plan.duration, 1.5);
      for (let i = 0; i < core.SIZE_STEPS.length + 1 && p.ok && p.measure && p.measure.next; i++) {
        const side = p.measure.next;
        // The pieces are weighed side by side: each one is a second and a half long.
        const kids = [], outs = points.map(() => path.join(tmp, `w${weighed++}.h264`));
        if (hold) hold({ kill: () => kids.forEach((k) => { try { k.kill(); } catch {} }) });
        const done = await Promise.all(points.map((point, n) => runFfmpeg(core.demandArgs(p, { side, point, output: outs[n] }), { cwd: tmp, hold: (k) => kids.push(k) })));
        if (stop()) return p;
        if (done.some((r) => r.code !== 0) || !outs.every((o2) => fs.existsSync(o2))) return make({ ...known });
        const bytes = outs.reduce((n, o2) => n + fs.statSync(o2).size, 0), secs = points.reduce((n, x) => n + x.duration, 0);
        outs.forEach((o2) => fs.rmSync(o2, { force: true }));
        known.demand = { ...(known.demand || {}), [side]: Math.max(1, Math.round(bytes * 8 / secs / 1000)) };
        p = make(known);
      }
      // A close call between two sizes is settled by trying both on the same short pieces with the real encoder and bitrate.
      const tie = p.ok && p.measure && p.measure.tie;
      if (tie) {
        const kids = [];
        if (hold) hold({ kill: () => kids.forEach((k) => { try { k.kill(); } catch {} }) });
        const go = (args) => runFfmpeg(args, { cwd: tmp, hold: (k) => kids.push(k) });
        const scores = [];
        for (const side of tie.sizes) {
          const got = await Promise.all(points.map(async (point, n) => {
            const piece = path.join(tmp, `t${side}-${n}.mkv`), o2 = { side, point, output: piece, kbps: tie.kbps, passlog: `t${side}-${n}`, container: 'matroska' };
            for (const pass of p.passes > 1 ? [1, 2] : [0]) { if (stop() || (await go(core.demandArgs(p, { ...o2, pass }))).code !== 0) return null; }
            const r = stop() ? { code: 1 } : await go(core.scoreArgs(p, { point, piece }));
            const score = r.code === 0 ? core.parseScore(r.err) : null;
            return score == null ? null : { score, bytes: fs.statSync(piece).size };
          }));
          if (stop()) return p;
          if (got.some((x) => x == null)) break;
          scores.push(core.trialScore(got));
        }
        if (scores.length === 2) { known.settled = { ...(known.settled || {}), [tie.key]: tie.sizes[scores[1] > scores[0] ? 1 : 0] }; p = make(known); }
      }
      return p;
    } catch { return plan; } finally { dropDir(tmp); }
  }

  async function planFor(input, opts, { at = now(), measure = false, canCopy = true, stop, hold } = {}) {
    const p = await probe(input);
    if (!p.ok) return p;
    const bad = checkDir(opts);
    if (bad) return { ok: false, error: bad };
    // "Find black bars" is answered per file, by looking at the file itself.
    const wantAuto = opts && opts.filters && opts.filters.crop && opts.filters.crop.mode === 'auto' && p.probe.video;
    const found = wantAuto ? await detectCrop(p.file) : null;
    const c = await caps();
    const make = (measured = null) => core.planJob({ input: p.file, probe: p.probe, opts, caps: c, outDir, now: at, exists: fs.existsSync, autoCrop: found && found.ok ? found : null, measured, canCopy });
    let plan = make();
    if (measure && plan.ok && plan.measure && !plan.skip) plan = await weigh(plan, make, { stop, hold });
    return plan.ok ? { ...plan, inBytes: p.bytes, probe: p.probe } : plan;
  }

  const summary = (plan) => ({
    kind: plan.kind === 'image' ? 'image' : plan.hasVideo ? 'video' : 'audio', formatLabel: plan.formatLabel || null,
    srcWidth: plan.srcWidth || null, srcHeight: plan.srcHeight || null, crop: plan.crop || null, changes: plan.changes || [], skip: plan.skip || null,
    hdr: plan.hdr ? { source: plan.hdr.hdr, keep: plan.hdr.keep, tonemap: plan.hdr.tonemap } : null,
    subs: plan.subs ? { mode: plan.subs.mode, track: plan.subs.track, kept: plan.subs.keep.length } : null,
    sameShape: !(plan.changes || []).some((c) => c === 'crop' || c === 'turn'),
    ok: true, opts: plan.opts, notes: plan.notes, duration: plan.duration, encoder: plan.encoder, encoderLabel: plan.encoderLabel, hardware: plan.hardware,
    width: plan.width, height: plan.height, fps: plan.fps, videoKbps: plan.videoKbps, audioKbps: plan.audioKbps, passes: plan.passes,
    estimate: plan.estimate, targetBytes: plan.targetBytes, feasible: plan.feasible, outName: path.basename(plan.out), outDir: path.dirname(plan.out), inBytes: plan.inBytes,
  });

  /** What a run would do, without running it. */
  async function plan(input, opts) {
    const p = await planFor(input, opts);
    if (!p.ok || !p.measure || p.skip) return p.ok ? summary(p) : p;
    // Under a size limit the picture size is chosen by looking at the video, which estimate() and the run do. Until then nothing is claimed about it.
    return { ...summary(p), needsLook: true, width: null, height: null, fps: null, videoKbps: null, notes: p.notes.filter((n) => !/^The picture is made \d+p/.test(n)) };
  }

  /**
   * One real frame of the file with the Filters section's settings on it (crop, turn, deinterlace,
   * denoise, sharpen, burned-in subtitles, HDR mapping, the new size). ffmpeg draws it from the
   * file with the same filters the run will use. Nothing is encoded as video.
   */
  async function preview(input, opts, { t = null, width = 960 } = {}) {
    const p = await planFor(input, opts);
    if (!p.ok) return p;
    const still = p.kind === 'image';
    if (!still && !p.hasVideo) return { ok: false, error: 'This copy has no picture to show.' };
    const dur = p.probe.duration || 0;
    const at = still ? 0 : Math.max(0, Math.min(t == null ? p.opts.trim.start + p.duration * 0.1 : Number(t) || 0, Math.max(0, dur - 0.05)));
    const w = Math.max(160, Math.min(1280, Math.round(Number(width) || 960)));
    const key = crypto.createHash('sha1').update(JSON.stringify([statKey(p.input), at.toFixed(2), w, p.opts.filters, p.cut || p.crop, p.scale, p.hdr && p.hdr.tonemap, p.subs && p.subs.burn, still ? [p.flatten, p.format] : 0])).digest('hex').slice(0, 24);
    const out = path.join(cache, `${key}-view.${still ? 'png' : 'jpg'}`);
    const res = { ok: true, file: out, t: at, width: p.width, height: p.height, srcWidth: p.srcWidth, srcHeight: p.srcHeight, crop: p.crop };
    if (fs.existsSync(out)) return res;
    fs.mkdirSync(cache, { recursive: true }); pruneCache();
    const r = await capture(ffmpeg, core.previewArgs(p, { t: at, width: w, output: out }), { timeout: 60000 });
    if (r.code !== 0 || !fs.existsSync(out)) return { ok: false, error: 'The picture with these filters could not be made' + (lastLine(r.err) ? ': ' + lastLine(r.err) : '.') };
    return res;
  }

  /**
   * The size before the run. A size limit or a set bitrate is plain maths. A quality setting cannot
   * be worked out, so up to nine seconds of the real file are encoded with the real settings and
   * the result is scaled up; one of those test pieces also gives a real before and after frame.
   */
  async function estimate(input, opts) {
    const my = ++estToken;
    if (estChild) { try { estChild.kill(); } catch {} }
    const p = await planFor(input, opts, { measure: true, stop: () => my !== estToken, hold: (c) => { estChild = c; } });
    if (my !== estToken) return { ok: false, superseded: true };
    estChild = null;
    if (!p.ok) return p;
    if (p.estimate) return { ...summary(p), sampled: false };
    const tmp = fs.mkdtempSync(path.join(workRoot, 'limesauce-est-'));
    try {
      if (p.kind === 'image') {
        // A picture is quick to make, so it is simply made: the size shown is the real size, and
        // the after picture is the real result. Both sides are read back as PNG so the page adds no loss of its own.
        const out = path.join(tmp, 'picture.' + p.ext);
        const r = await runFfmpeg(core.buildArgs(p, { output: out }), { cwd: tmp, hold: (c) => { estChild = c; } });
        estChild = null;
        if (my !== estToken) return { ok: false, superseded: true };
        if (r.code !== 0 || !fs.existsSync(out)) return { ok: false, error: 'The picture could not be made: ' + (lastLine(r.err) || 'ffmpeg stopped.') };
        const res = { ...summary(p), sampled: false, estimate: { bytes: fs.statSync(out).size, kind: 'exact' } };
        const key = crypto.createHash('sha1').update(JSON.stringify([statKey(p.input), p.opts.image, p.opts.filters, p.crop, p.format])).digest('hex').slice(0, 24);
        // The after picture comes from the one thumbnail service, kept by these settings (the test file itself is gone after this).
        const a = await thumbs().still(out, { kind: 'image', width: Math.min(960, p.width), png: true, dir: cache, name: key + '-after' });
        const before = await frame(p.input, { width: 960, exact: true });
        if (before.ok && a.ok && fs.existsSync(a.file)) { res.before = before.file; res.after = a.file; res.stillAt = 0; }
        return my === estToken ? res : { ok: false, superseded: true };
      }
      const points = core.samplePoints(p.opts.trim.start, p.duration);
      let bytes = 0, secs = 0, mid = null;
      for (let i = 0; i < points.length; i++) {
        const out = path.join(tmp, `piece${i}.${p.opts.output.container}`);
        const r = await runFfmpeg(core.buildArgs(p, { output: out, clip: points[i] }), { cwd: tmp, hold: (c) => { estChild = c; } });
        estChild = null;
        if (my !== estToken) return { ok: false, superseded: true };
        if (r.code !== 0 || !fs.existsSync(out)) return { ok: false, error: 'The test encode did not work: ' + (lastLine(r.err) || 'ffmpeg stopped.') };
        bytes += fs.statSync(out).size; secs += points[i].duration;
        if (i === Math.floor(points.length / 2)) mid = { out, point: points[i] };
      }
      const res = { ...summary(p), sampled: true, sampleSeconds: Math.round(secs * 10) / 10, estimate: { bytes: Math.round(bytes / secs * p.duration), kind: 'sample' } };
      if (mid && p.hasVideo) {
        const off = Math.min(1, mid.point.duration / 2);
        const before = await frame(p.input, { t: mid.point.start + off, width: 960 });
        const key = crypto.createHash('sha1').update(JSON.stringify([p.input, p.inBytes, p.opts.video, p.opts.audio, p.opts.output.container, mid.point, p.opts.filters, p.cut, p.subs && p.subs.burn])).digest('hex').slice(0, 24);
        // The after picture comes from the one thumbnail service, kept by these settings (the test piece is gone after this).
        const a = await thumbs().still(mid.out, { kind: 'video', at: off, width: 960, upscale: true, filter: p.hdr && p.hdr.keep ? X.TONEMAP : '', q: 2, dir: cache, name: key + '-after' });
        if (before.ok && a.ok && fs.existsSync(a.file)) { res.before = before.file; res.after = a.file; res.stillAt = Math.round((mid.point.start + off) * 100) / 100; }
      }
      return my === estToken ? res : { ok: false, superseded: true };
    } finally { dropDir(tmp); }
  }

  /** One ffmpeg run with live progress. Resolves with the exit code; never rejects. */
  function runFfmpeg(args, { cwd, onProgress = null, hold = null } = {}) {
    return new Promise((resolve) => {
      let err = '', child;
      try { child = spawnFn(ffmpeg, args, { windowsHide: true, cwd }); } catch (e) { return resolve({ code: -1, err: e.message }); }
      if (hold) hold(child);
      const feed = core.createProgressParser((p) => { if (onProgress) onProgress(p); });
      child.stdout.on('data', feed);
      child.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
      child.on('error', (e) => resolve({ code: -1, err: e.message }));
      child.on('close', (code) => resolve({ code, err }));
    });
  }

  async function runJob(job) {
    running = job;
    Object.assign(job, { status: 'running', percent: 0, fps: null, speed: null, eta: null, pass: 1, attempt: 1, error: '', note: '', startedAt: now().toISOString(), endedAt: null, out: '', outBytes: null, skip: null, triedBytes: null, loudness: null });
    emit();
    let tmp = null;
    const stop = (status, error) => { Object.assign(job, { status, error: error || '', eta: null, fps: null, speed: null, endedAt: now().toISOString() }); };
    try {
      tmp = fs.mkdtempSync(path.join(workRoot, 'limesauce-shrink-'));
      const look = { measure: true, stop: () => !!job._cancel, hold: (c) => { job._child = c; } };
      if (job.opts && job.opts.video && job.opts.video.mode === 'size' && job.kind === 'video') { job.note = 'Looking at how much detail there is to keep'; emit(); }
      let plan = await planFor(job.file, job.opts, look);
      job._child = null; job.note = '';
      if (job._cancel) return stop('cancelled');
      if (!plan.ok) return stop('failed', plan.error);
      // Already under its size limit and nothing else was asked for: the original is the answer, so no copy is made.
      if (plan.skip) { Object.assign(job, { skip: plan.skip, inBytes: plan.inBytes, targetBytes: plan.targetBytes || null, percent: 100 }); return stop('skipped'); }
      fs.mkdirSync(path.dirname(plan.out), { recursive: true });
      Object.assign(job, { out: plan.out, passes: plan.passes, encoderLabel: plan.encoderLabel, hardware: plan.hardware, targetBytes: plan.targetBytes || null, notes: plan.notes, inBytes: plan.inBytes, outWidth: plan.width, outHeight: plan.height, duration: plan.duration, changes: plan.changes || [] });
      persist();
      // Loudness: the sound is measured first (EBU R128), then the whole file is moved by one even amount.
      let loudness = null;
      if (plan.loudTrack != null) {
        job.note = 'Listening to how loud the sound is'; emit();
        const trimmed = plan.opts.trim.start || plan.opts.trim.end;
        const m = await runFfmpeg(X.loudnessMeasureArgs({ input: plan.input, start: plan.opts.trim.start, length: trimmed ? plan.duration : 0, track: plan.loudTrack, mixdown: plan.audio.mixdown }), { cwd: tmp, hold: (c) => { job._child = c; } });
        job._child = null;
        if (job._cancel) return stop('cancelled');
        loudness = m.code === 0 ? X.parseLoudness(m.err) : null;
        job.loudness = loudness ? { from: loudness.i, to: X.LOUD.I, measured: true } : { from: null, to: X.LOUD.I, measured: false };
        job.note = '';
      }
      let kbps = plan.videoKbps;
      // The plan a try runs with: a later try can swap the encoder, the picture size or the frame rate.
      let run = plan, prev = null, looked = '';
      job.tries = [];
      const failed = (r) => { try { fs.rmSync(plan.out, { force: true }); } catch {} return job._cancel ? stop('cancelled') : stop('failed', 'ffmpeg could not shrink this file' + (lastLine(r.err) ? ': ' + lastLine(r.err) : '.')); };
      /** One try, start to finish. The first look at the file is kept between tries as long as only the bitrate changes. */
      const once = async (output) => {
        const same = JSON.stringify([run.encoder, run.width, run.height, run.setFps]);
        for (let pass = run.passes > 1 && looked === same ? 2 : 1; pass <= run.passes; pass++) {
          job.pass = pass;
          const args = core.buildArgs(run, { pass: run.passes > 1 ? pass : 0, videoKbps: kbps, loudness, output });
          const r = await runFfmpeg(args, { cwd: tmp, hold: (c) => { job._child = c; }, onProgress: (p) => { Object.assign(job, core.progressView(p, { duration: plan.duration, pass, passes: run.passes })); emit(); } });
          job._child = null;
          if (job._cancel || r.code !== 0) return r.code === 0 ? { code: 1, err: '' } : r;
          if (pass === 1) looked = same;
        }
        return { code: 0 };
      };
      for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        job.attempt = attempt;
        const r = await once(null);
        if (job._cancel || r.code !== 0) return failed(r);
        if (!fs.existsSync(plan.out)) return stop('failed', 'ffmpeg finished but no file was made.');
        const size = fs.statSync(plan.out).size;
        // The size to stay under: the limit, or the original's own weight when that is already under the limit.
        const goal = plan.capBytes ? Math.min(plan.targetBytes, plan.capBytes) : plan.targetBytes;
        job.tries.push({ attempt, bytes: size, kbps, encoder: run.encoder, width: run.width, height: run.height });
        // A copy without encoding can come out a hair bigger than the original. If that ever breaks the limit, it is encoded after all.
        if (run.remux && goal && size > goal) {
          try { fs.rmSync(job.out, { force: true }); } catch {}
          plan = await planFor(job.file, job.opts, { ...look, canCopy: false });
          job._child = null;
          if (job._cancel || !plan.ok || plan.skip) return failed({ err: '' });
          run = plan; kbps = plan.videoKbps; looked = '';
          Object.assign(job, { out: plan.out, passes: plan.passes, encoderLabel: plan.encoderLabel, hardware: plan.hardware, notes: plan.notes, outWidth: plan.width, outHeight: plan.height, changes: plan.changes });
          continue;
        }
        if (!goal || !kbps) break;
        if (size <= goal) {
          // Under the limit with room to spare: one more try with the bitrate that uses it. The first copy is kept unless the new one fits too.
          const more = plan.capBytes ? null : core.fillKbps({ plan: run, kbps, actualBytes: size, goal });
          if (!more) break;
          const was = kbps, spare = path.join(tmp, 'fuller' + path.extname(plan.out));
          kbps = more; job.attempt = attempt + 1; job.percent = 0;
          job.note = 'There is room left under the limit, so it is being made once more with a better picture.'; emit();
          const again = await once(spare);
          if (job._cancel) return failed(again);
          const fuller = again.code === 0 && fs.existsSync(spare) ? fs.statSync(spare).size : 0;
          if (fuller) job.tries.push({ attempt: attempt + 1, bytes: fuller, kbps, encoder: run.encoder, width: run.width, height: run.height });
          if (fuller > size && fuller <= goal) fs.copyFileSync(spare, plan.out); else kbps = was;
          break;
        }
        if (attempt === MAX_ATTEMPTS) break;
        const step = core.fitStep({ plan: run, kbps, actualBytes: size, goal, prev, caps: await caps() });
        prev = { kbps, bytes: size };
        run = step.plan; kbps = step.kbps;
        if (step.changed.length) Object.assign(job, { encoderLabel: run.encoderLabel, hardware: run.hardware, passes: run.passes, outWidth: run.width, outHeight: run.height });
        job.note = (size <= plan.targetBytes ? 'The last try came out bigger than the original' : 'The last try came out over the limit') + ', so it is being made again ' + core.fitNote(step.changed) + '.';
        job.percent = 0; emit();
      }
      const outBytes = fs.statSync(plan.out).size;
      // The copy came out no smaller and nothing else was asked for: it is thrown away and the row says so.
      if (X.skipAfter({ skipBigger: plan.opts.output.skipBigger, changes: plan.changes, inBytes: plan.inBytes, outBytes })) {
        try { fs.rmSync(plan.out, { force: true }); } catch {}
        Object.assign(job, { skip: 'bigger', triedBytes: outBytes, out: '', outBytes: null, percent: 100, note: '' });
        return stop('skipped');
      }
      Object.assign(job, { outBytes, savedPct: core.savedPct(plan.inBytes, outBytes), percent: 100, grew: outBytes >= plan.inBytes, underTarget: plan.targetBytes ? outBytes <= plan.targetBytes : null, videoKbps: kbps || null, note: '' });
      const shot = await frame(plan.out).catch(() => null);
      if (shot && shot.ok) job.outPoster = shot.file;
      if (assets && assets.add) { try { const a = assets.add(plan.out, { origin: 'Mission Control', title: path.basename(plan.out).replace(/\.[^.]+$/, '') + ' (shrunk)' }); job.assetId = a ? a.id : null; } catch {} }
      stop('done');
      job.seconds = Math.round((Date.parse(job.endedAt) - Date.parse(job.startedAt)) / 100) / 10;
    } catch (e) {
      stop('failed', 'The shrink stopped: ' + (e && e.message ? e.message : String(e)));
    } finally {
      job._child = null; job._cancel = false;
      running = null;
      if (tmp) dropDir(tmp);
      persist(); emit();
      setImmediate(pump);
    }
  }

  function pump() {
    if (running || paused) return;
    const next = jobs.find((j) => j.status === 'queued');
    if (next) runJob(next);
  }

  /** Add files to the queue. Each item is { file, opts }. Files that cannot be used are reported, the rest still go in. */
  async function add(items) {
    load();
    if (!available()) return needReply('ffmpeg');
    // A size test still running for the page is dropped, so it does not slow the real work.
    estToken++; if (estChild) { try { estChild.kill(); } catch {} }
    const added = [], errors = [];
    for (const it of [].concat(items || []).slice(0, 200)) {
      const p = await probe(it && it.file);
      if (!p.ok) { errors.push({ file: String((it && it.file) || ''), error: p.error }); continue; }
      const bad = checkDir(it.opts);
      const n = bad ? { ok: false, error: bad } : p.probe.kind === 'image' ? core.planJob({ input: p.file, probe: p.probe, opts: it.opts, caps: await caps(), outDir }) : core.normalizeOptions(it.opts, await caps(), p.probe);
      if (!n.ok) { errors.push({ file: p.file, error: n.error }); continue; }
      const job = { id: crypto.randomBytes(6).toString('hex'), file: p.file, name: p.name, kind: p.probe.kind, inBytes: p.bytes, opts: n.opts, status: 'queued', percent: 0, addedAt: now().toISOString(), poster: null };
      jobs.push(job); added.push(job.id);
      frame(p.file, { t: n.opts.trim.start || null, width: 320 }).then((f) => { if (f.ok) { job.poster = f.file; persist(); emit(); } }).catch(() => {});
    }
    // Old finished rows fall off the end; anything waiting or running stays.
    const finished = jobs.filter(FINISHED);
    for (const j of finished.slice(0, Math.max(0, jobs.length - MAX_JOBS))) jobs.splice(jobs.indexOf(j), 1);
    persist(); emit(); pump();
    return { ok: added.length > 0 || !errors.length, added, errors, error: added.length ? '' : (errors[0] && errors[0].error) || '' };
  }

  const find = (id) => { load(); return jobs.find((j) => j.id === String(id)) || null; };

  function cancel(id) {
    const j = find(id);
    if (!j) return { ok: false, error: 'That job is gone.' };
    if (j.status === 'running') { j._cancel = true; if (j._child) { try { j._child.kill(); } catch {} } return { ok: true }; }
    if (j.status === 'queued') { j.status = 'cancelled'; j.endedAt = now().toISOString(); persist(); emit(); return { ok: true }; }
    return { ok: false, error: 'That job is not running.' };
  }
  function retry(id) {
    const j = find(id);
    if (!j || ['queued', 'running'].includes(j.status)) return { ok: false, error: 'That job cannot be started again right now.' };
    if (!fs.existsSync(j.file)) return { ok: false, error: 'The original file is not there any more.' };
    // The old result stays on disk; the new run gets its own name.
    Object.assign(j, { status: 'queued', percent: 0, error: '', note: '', out: '', outBytes: null, savedPct: null, outPoster: null, underTarget: null, grew: false, endedAt: null, startedAt: null, skip: null, triedBytes: null, loudness: null });
    jobs.splice(jobs.indexOf(j), 1); jobs.push(j);
    persist(); emit(); pump();
    return { ok: true };
  }
  function remove(id) {
    const j = find(id);
    if (!j) return { ok: true };
    if (j.status === 'running') return { ok: false, error: 'Cancel it first.' };
    jobs.splice(jobs.indexOf(j), 1); persist(); emit();
    return { ok: true };
  }
  function clear() { load(); jobs = jobs.filter((j) => !FINISHED(j)); persist(); emit(); return { ok: true }; }
  function pause(flag) { paused = !!flag; if (!paused) pump(); emit(); return { ok: true, paused }; }

  /** Move a waiting job to a new place in the line (0 runs next). Running and finished rows stay where they are. */
  function move(id, to) {
    load();
    const next = X.moveQueued(jobs, String(id), to);
    if (next === jobs) return { ok: false, error: 'Only a file that is still waiting can be moved.' };
    jobs = next; persist(); emit();
    return { ok: true };
  }

  /**
   * Files and folders turned into the list of files the shrinker can take. Folders are read with
   * their subfolders, in name order. Hidden and system folders and the Shrunk folder itself are left out.
   */
  function scan(paths) {
    const files = [];
    let skipped = 0, capped = false;
    const own = path.resolve(outDir).toLowerCase();
    const walk = (p, depth) => {
      if (files.length >= SCAN_MAX) { capped = true; return; }
      let st; try { st = fs.statSync(p); } catch { return; }
      if (st.isDirectory()) {
        if (depth > SCAN_DEPTH || p.toLowerCase() === own) return;
        let names; try { names = fs.readdirSync(p).sort(byName); } catch { return; }
        for (const n of names) { if (/^[.$]/.test(n)) continue; walk(path.join(p, n), depth + 1); }
      } else if (st.isFile()) { if (core.accepts(p)) files.push(p); else skipped++; }
    };
    for (const p of [].concat(paths || []).slice(0, 200)) { if (typeof p === 'string' && p) walk(path.resolve(p), 0); }
    return { ok: true, files, skipped, capped, max: SCAN_MAX };
  }

  /**
   * After a run: the same moment of the original and of the smaller copy as two real frames,
   * read from the two files. `t` is seconds into the copy. Still pictures come back as PNG.
   */
  async function compare(id, { t = null, width = 960 } = {}) {
    const j = find(id);
    if (!j || j.status !== 'done' || !j.out || !fs.existsSync(j.out)) return { ok: false, error: 'The smaller copy is not there any more.' };
    if (!fs.existsSync(j.file)) return { ok: false, error: 'The original file is not there any more, so there is nothing to compare with.' };
    const [a, b] = await Promise.all([probe(j.file), probe(j.out)]);
    if (!a.ok || !b.ok || !a.probe.video || !b.probe.video) return { ok: false, error: 'There is no picture to compare in this copy.' };
    const still = b.probe.kind === 'image';
    const dur = still ? 0 : b.probe.duration || 0;
    const at = still ? 0 : Math.max(0, Math.min(t == null ? dur / 2 : Number(t) || 0, Math.max(0, dur - 0.05)));
    const from = (j.opts && j.opts.trim && j.opts.trim.start) || 0;
    const [before, after] = await Promise.all([frame(j.file, { t: from + at, width, q: 2, exact: true }), frame(j.out, { t: at, width, q: 2, exact: true })]);
    if (!before.ok || !after.ok) return { ok: false, error: 'A frame could not be read for the compare.' };
    return {
      ok: true, before: before.file, after: after.file, t: at, duration: dur, still, sameShape: !(j.changes || []).some((c) => c === 'crop' || c === 'turn'),
      inBytes: j.inBytes, outBytes: j.outBytes, inSize: [a.probe.video.width, a.probe.video.height], outSize: [b.probe.video.width, b.probe.video.height],
    };
  }

  /** A finished job's file, only while it is still on disk. Open and Show in folder go through this. */
  function outputOf(id) { const j = find(id); return j && j.status === 'done' && j.out && fs.existsSync(j.out) ? j.out : null; }

  function savePreset(label, opts, kind = 'media') {
    load();
    const name = core.cleanName(label).slice(0, 40);
    if (!name) return { ok: false, error: 'Give the preset a name.' };
    const d = core.defaultOptions();
    const o = opts && typeof opts === 'object' ? opts : {};
    const image = kind === 'image';
    // A preset holds how files are made. Crop, turn, trim, folder and name belong to one file and are left out.
    const f = X.normalizeFilters(o.filters).filters;
    const { preset: _p, ...img } = X.normalizeImage(o.image, core.IMAGE_SIDES);
    const clean = image ? { image: img }
      : { video: { ...d.video, ...(o.video || {}) }, audio: { ...d.audio, ...(o.audio || {}) }, filters: { deinterlace: f.deinterlace, denoise: f.denoise, sharpen: f.sharpen }, subs: { mode: X.SUB_MODES.includes(o.subs && o.subs.mode) ? o.subs.mode : 'keep' }, output: { container: (o.output && o.output.container) || 'mp4' } };
    const id = (image ? 'my-pic-' : 'my-') + name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    saved = saved.filter((p) => p.id !== id);
    if (saved.length >= MAX_SAVED) return { ok: false, error: `You can keep ${MAX_SAVED} presets. Delete one first.` };
    saved.push(image ? { id, label: name, kind: 'image', opts: clean } : { id, label: name, opts: clean });
    try { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(presetStore, JSON.stringify({ presets: saved })); } catch (e) { return { ok: false, error: 'The preset could not be saved: ' + e.message }; }
    return { ok: true, id, saved };
  }
  function deletePreset(id) {
    load();
    saved = saved.filter((p) => p.id !== String(id));
    try { fs.writeFileSync(presetStore, JSON.stringify({ presets: saved })); } catch {}
    return { ok: true, saved };
  }

  /** Everything the page needs to draw itself: what this PC can do, the presets it can really run, the queue. */
  async function status() {
    load();
    if (!available()) return { ok: true, available: false, outDir, jobs: list(), paused };
    const c = await caps();
    return {
      ok: true, available: true, outDir, paused, jobs: list(), caps: c, presets: core.availablePresets(c), saved,
      defaults: core.applyPreset(core.DEFAULT_PRESET), quality: core.QUALITY, containers: core.CONTAINERS,
      heights: core.HEIGHTS, fpsChoices: core.FPS_CHOICES, audioKbps: core.AUDIO_KBPS,
      imageFormats: Object.fromEntries(Object.keys(c.image || {}).map((k) => [k, core.IMAGE_FORMATS[k].label])), imageSides: core.IMAGE_SIDES, loudness: X.LOUD,
    };
  }

  function shutdown() {
    if (estChild) { try { estChild.kill(); } catch {} }
    if (running) { running._cancel = true; if (running._child) { try { running._child.kill(); } catch {} } }
  }

  return {
    outDir, available, caps, probe, frame, plan, preview, detectCrop, estimate, add, cancel, retry, remove, clear, pause, move, scan, compare, list, outputOf, status, savePreset, deletePreset, shutdown,
    isPaused: () => paused,
    onChange(cb) { listeners.add(cb); return () => listeners.delete(cb); },
  };
}

module.exports = { createFileShrinker, captureRun };
