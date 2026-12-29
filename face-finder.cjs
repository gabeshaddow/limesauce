'use strict';
// Where the faces are in parts of a video. Nothing to install: the model ships in assets/face-finder, the engine is
// face-net.cjs on a few threads (face-worker.cjs), and the pictures come from ffmpeg, which Clips needs anyway.
//   look(file, [{ start, end }]) gives { w, h, spans: [{ start, end, close, samples: [{ t, faces: [{ cx, cy, fw, fh, s }], text?, cut?, extra? }] }] }.
//   Positions are fractions of the picture as it is shown. About one look a second (8 to 600 for a part), and one right
//   after the start and right before the end. cut is the moment the video itself jumped to another picture since the
//   look before. Seconds are the ones ffmpeg's -ss counts, so they are the seconds of the export.
//   One ffmpeg run per part gives both the pictures to look at and a tiny grey copy of every frame to find the cuts in.
//   text is where words are part of the picture (text-finder.cjs): [x0, y0, x1, y1] each.
//   After that a second, shorter run looks closer (four times a second) where somebody moves fast, and once in every
//   shot nobody looked at yet. Those looks say extra; close says that this was done.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { Worker } = require('node:worker_threads');
const { captureRun } = require('./file-shrinker.cjs');
const { addUp } = require('./clip-core.cjs');

const MODEL = path.join(__dirname, 'assets', 'face-finder', 'face_detection_yunet_2023mar.onnx');
const WIDTH = 960;                    // wider pictures are made this wide before a look
const TINY = { w: 64, h: 36 };        // the grey copies: enough to see that the picture changed
const JUMP = 8;                       // how much a grey copy must differ (0 to 255) to be another picture
const FLASH = 0.3;                    // seconds; a picture that is back this soon was a flash, not a cut
const MOVES = 0.05;                   // a face that goes this far (share of the width) between two looks is worth a closer look
const STEP = 0.25;                    // seconds between closer looks
const MAX_LOOKS = 600, MAX_EXTRA = 1000; // for one part, so time and memory stay in bounds however long a clip is
const EARLY = 0.01;                   // a cut is given a hair early, so rounding never moves the frame one picture late
const round = (n, d) => { const k = 10 ** d; return Math.round(n * k) / k; };
const rate = (s) => { const [a, b = 1] = String(s || '').split('/').map(Number); return a > 0 && b > 0 ? a / b : 0; };

/** The moments of one part that are looked at. */
function sampleTimes(start, end) {
  const span = Math.max(0.1, end - start), n = Math.max(8, Math.min(MAX_LOOKS, Math.round(end - start)));
  return [start + Math.min(0.05, span / 4), ...Array.from({ length: n }, (_, i) => start + span * (i + 0.5) / n), end - Math.min(0.15, span / 4)];
}

/** What ffprobe says about the picture: its size as shown, and how its frames are spaced. */
function readVideo(json) {
  let j; try { j = JSON.parse(json); } catch { return null; }
  const all = (j.streams || []).filter((s) => s.codec_type === 'video'), v = all.find((s) => !(s.disposition && s.disposition.attached_pic));
  if (!v || !(v.width > 0) || !(v.height > 0)) return null;
  const turn = (v.side_data_list || []).map((d) => Number(d.rotation) || 0).find((r) => r) || Number(v.tags && v.tags.rotate) || 0, turned = Math.abs(turn) % 180 === 90;
  const real = rate(v.r_frame_rate), mean = rate(v.avg_frame_rate) || real, even = real > 0 && real <= 240 && Math.abs(real - mean) < real * 0.002;
  // frames at uneven moments (most phones) are read on a fine even grid, where each frame stays until the next one
  return { index: v.index, w: turned ? v.height : v.width, h: turned ? v.width : v.height, even, fps: even ? real : 60 };
}

/** The ffmpeg run for one part, and which picture on its even grid belongs to which moment. */
function partPlan({ file, video, start, end, width = WIDTH, threads = 0, times = sampleTimes(start, end), cuts = true }) {
  const { fps } = video;
  // begin a quarter frame before a frame, so every frame falls on its own place of the grid
  const first = Math.floor(Math.max(0, start) * fps), from = Math.max(0, (first - 0.25) / fps);
  const at = times.map((t) => Math.max(0, Math.round(t * fps) - first)), grid = [...new Set(at)].sort((a, b) => a - b);
  const k = Math.min(1, width / video.w), w = Math.max(2, Math.floor(video.w * k)), h = Math.max(2, Math.floor(video.h * k));
  const big = `fps=fps=${fps}:start_time=0,select='${addUp(grid.map((n) => `eq(n\\,${n})`))}',scale=${w}:${h}:flags=area,format=bgr24[big]`;
  const graph = !cuts ? `[0:${video.index}]${big}` : `[0:${video.index}]split=2[a][b];[a]${big};` +
    `[b]scale=${TINY.w}:${TINY.h}:flags=area:out_range=pc,format=gray,showinfo=checksum=0[tiny]`;
  const args = ['-hide_banner', '-nostdin', '-nostats', '-v', 'info', ...(threads ? ['-threads', String(threads), '-filter_threads', String(threads), '-filter_complex_threads', String(threads)] : []),
    '-ss', from.toFixed(6), '-t', (end - from + 1 / fps).toFixed(6),
    // a recording may change its size half way (a call, a turned phone); starting the filters again would count the pictures from the front
    '-reinit_filter', '0', '-i', file, '-filter_complex', graph,
    '-map', '[big]', '-fps_mode', 'passthrough', '-f', 'rawvideo', 'pipe:1', ...(cuts ? ['-map', '[tiny]', '-fps_mode', 'passthrough', '-f', 'rawvideo', 'pipe:3'] : [])];
  return { args, from, times, w, h, which: at.map((n) => grid.indexOf(n)), pictures: grid.length };
}

const differ = (a, b) => { let n = 0; for (let i = 0; i < a.length; i++) n += Math.abs(a[i] - b[i]); return n / a.length; };
const midOf = (list) => [...list].sort((a, b) => a - b)[list.length >> 1] || 0;
/**
 * Finds every cut while the grey copies come in, and keeps only the last few of them. push(t, grey), then end() gives
 * { cuts, steps }: the moments, and how much each frame differs from the one before it.
 */
function cutWatcher() {
  const NEAR = 10, near = [], cuts = [], steps = []; // near = the frames around the one being judged
  let at = 0;                                        // the next one to judge
  const judge = (k) => {
    const s = near[k];
    if (!(s.d > JUMP)) return;
    if (s.d <= midOf(near.filter((x, i) => i !== k && x.d != null).map((x) => x.d)) * 4) return; // a pan or a busy picture changes all the time
    // the old picture is back in a moment, or this is it coming back: a flash, a glitch
    for (let i = k + 1; i < near.length && near[i].t - s.t <= FLASH; i++) if (differ(near[k - 1].g, near[i].g) < JUMP / 2) return;
    for (let i = k - 2; i >= 0 && s.t - near[i].t <= FLASH; i--) if (differ(near[i].g, s.g) < JUMP / 2) return;
    const last = cuts[cuts.length - 1];
    if (last && s.t - last.t < 0.12) { if (s.d >= last.d * 0.5) cuts[cuts.length - 1] = { t: s.t, d: Math.max(s.d, last.d) }; } // blended over a few frames: one cut
    else cuts.push({ t: s.t, d: s.d });
  };
  return {
    push(t, g) {
      const last = near[near.length - 1], d = last ? differ(g, last.g) : null;
      if (d != null) steps.push({ t, d });
      near.push({ t, g, d });
      while (at < near.length - NEAR) judge(at++);
      while (at > NEAR) { near.shift(); at--; }
    },
    end() { while (at < near.length) judge(at++); return { cuts: cuts.map((c) => round(c.t - EARLY, 3)), steps }; },
  };
}
const biggest = (faces) => (faces.length ? faces.reduce((a, b) => (b.fw * b.fh > a.fw * a.fh ? b : a)) : null);
/** Looks where the picture itself was cut since the one before get the moment. */
function markCuts(samples, cuts, steps = []) {
  for (let i = 1, k = 0; i < samples.length; i++) {
    const a = samples[i - 1], b = samples[i]; let cut = null;
    for (; k < cuts.length && cuts[k] <= b.t; k++) if (cuts[k] >= a.t - EARLY) cut = cuts[k];
    const p = biggest(a.faces), q = biggest(b.faces), size = p && q ? p.fh / Math.max(q.fh, 0.001) : 0, far = p && q ? Math.abs(p.cx - q.cx) : 0;
    // the person is still in the same place: nothing to jump to. A look without a face (a blink) must not hide the cut next to it.
    if (cut != null && p && q && far <= 0.05 && size > 0.7 && size < 1.43) continue;
    // a small cut (a pause taken out in the same room) changes little of the picture, but the head is somewhere else at once
    if (cut == null && far > 0.05 && b.t - a.t < STEP * 1.6) {
      const some = steps.filter((s) => s.t > a.t && s.t <= b.t + 0.02), top = some.reduce((x, y) => (y.d > x.d ? y : x), { d: 0 });
      if (some.length > 2 && top.d > 1.5 && top.d > midOf(some.map((s) => s.d)) * 4) cut = round(top.t - EARLY, 3);
    }
    if (cut != null) b.cut = cut;
  }
}

/** The moments of a part that need a closer look: shots nobody looked at, and stretches where the main face moves fast. */
function closerTimes(samples, cuts, start, end) {
  const edges = [start, ...cuts.filter((c) => c > start + 0.05 && c < end - 0.05).map((c) => c + EARLY), end], once = [], ways = [];
  for (let i = 1; i < edges.length; i++) {
    const from = edges[i - 1] + 0.04, to = edges[i] - 0.1, here = samples.filter((s) => s.t >= edges[i - 1] - 0.005 && s.t < edges[i] - 0.005);
    if (to <= from) continue;
    if (!here.length) { once.push((from + to) / 2); if (to - from > 0.8) once.push(from, to); continue; }
    const at = here.map((s) => biggest(s.faces)), fast = here.map((s, j) => j > 0 && !!at[j - 1] && !!at[j] && Math.abs(at[j].cx - at[j - 1].cx) > MOVES);
    // somebody who runs in or out: the stretch without a face next to a fast one counts too
    const wide = fast.map((x, j) => x || (j > 0 && !at[j - 1] !== !at[j] && !!(fast[j - 1] || fast[j + 1])));
    for (let j = 1; j < here.length; j++) if (wide[j]) ways.push([here[j - 1].t, here[j].t, null]);
    if (here.length === 1 || wide[1]) ways.push([from, here[0].t, from]);
    if (here.length === 1 || wide[here.length - 1]) ways.push([here[here.length - 1].t, to, to]);
  }
  const out = once.slice(0, MAX_EXTRA / 2), long = ways.reduce((n, [a, b]) => n + Math.max(0, b - a), 0), step = Math.max(STEP, long / (MAX_EXTRA - out.length));
  for (const [a, b, edge] of ways) {
    if (b - a < 0.12) continue;
    for (let k = 1, n = Math.ceil((b - a) / step - 0.01); k < n; k++) out.push(a + ((b - a) * k) / n);
    if (edge != null) out.push(edge);
  }
  return [...new Set(out.map((t) => round(t, 2)))].filter((t) => t >= start && t < end).sort((a, b) => a - b).slice(0, MAX_EXTRA);
}
/** Closer looks that are near each other share one run of ffmpeg; it does not read the long quiet stretches between them. */
function closerRuns(times, gap = 4) {
  const out = [];
  for (const t of times) { const r = out[out.length - 1]; if (r && t - r[r.length - 1] <= gap) r.push(t); else out.push([t]); }
  return out;
}

/** Threads for this PC: a quarter of it for looking (4 at most) and half of it, 8 at most, for reading the video. */
const share = (cores) => ({ workers: Math.max(1, Math.min(4, cores >> 2)), threads: Math.max(1, Math.min(8, cores >> 1)) });

function createFaceFinder({ ffmpeg, ffprobe = null, model = MODEL, cores = os.cpus().length, workers = 0, threads = 0, simd = true, width = WIDTH, spawnFn = spawn, capture = captureRun } = {}) {
  const probeBin = ffprobe || (ffmpeg ? path.join(path.dirname(ffmpeg), 'ffprobe' + path.extname(ffmpeg)) : null);
  const mine = share(cores); if (workers) mine.workers = workers; if (threads) mine.threads = threads;
  const has = (f) => { try { return !!f && fs.existsSync(f); } catch { return false; } };
  const ready = () => has(ffmpeg) && has(probeBin) && has(model);

  /** A few threads that share one line of pictures. The rooms for the pictures go round, so memory stays the same. */
  function team(size, fail) {
    const bytes = fs.readFileSync(model), idle = [], line = [], rooms = [], waiting = new Map(); let n = 0, roomy = () => {};
    const next = () => { while (idle.length && line.length) { const w = idle.pop(), job = line.shift(); w.postMessage(job, [job.room]); } };
    const crew = Array.from({ length: size }, () => {
      const w = new Worker(path.join(__dirname, 'face-worker.cjs'), { workerData: { model: bytes, simd } });
      w.on('message', ({ id, faces, text = [], room }) => { idle.push(w); rooms.push(room); const done = waiting.get(id); waiting.delete(id); done({ faces, text }); next(); roomy(); });
      w.on('error', fail);
      w.on('exit', () => fail(new Error('Looking for faces stopped by itself.'))); // after a normal end nobody listens any more
      idle.push(w); return w;
    });
    return {
      room: (len) => { for (let r; (r = rooms.pop());) if (r.byteLength === len) return r; return new ArrayBuffer(len); },
      find: (room, w, h) => new Promise((resolve) => { const id = ++n; waiting.set(id, resolve); line.push({ id, room, w, h }); next(); }),
      full: () => line.length >= size, onRoom: (f) => { roomy = f; }, end: () => Promise.all(crew.map((w) => w.terminate())),
    };
  }

  /**
   * hold gets { kill() } at once: it stops ffmpeg and the threads, and look fails with `stopped` set.
   * onStep(done, of) counts the looks over all parts.
   */
  function look(file, parts, { hold = null, onStep = null } = {}) {
    return new Promise((resolve, reject) => {
      let over = false, child = null, crew = null, bad = null;
      const finish = (err, value) => {
        if (over) return; over = true;
        if (child) { try { child.kill(); } catch { /* already gone */ } }
        Promise.resolve(crew && crew.end()).catch(() => {}).then(() => (err ? reject(err) : resolve(value)));
      };
      if (hold) hold({ kill: () => finish(Object.assign(new Error('Stopped.'), { stopped: true })) });

      /** One run of ffmpeg over a part: the faces of every moment asked for. watch gets every grey copy, when there is one. */
      async function read(P, watch, tick) {
        const size = P.w * P.h * 3, found = [], stamps = [], greys = [];
        let room = null, fill = 0, tiny = Buffer.alloc(0), note = '';
        /** Grey copies and their moments come through two pipes; each pair is used as soon as both are here. */
        const pair = () => { while (watch && stamps.length && greys.length) watch.push(P.from + stamps.shift(), greys.shift()); };
        const code = await new Promise((done) => {
          try { child = spawnFn(ffmpeg, P.args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'pipe'] }); } catch (e) { note = e.message; return done(-1); }
          try { os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* it runs all the same */ }
          const big = child.stdout, small = child.stdio[3];
          crew.onRoom(() => { if (big.isPaused() && !crew.full()) big.resume(); });
          big.on('data', (d) => {
            for (let i = 0; i < d.length && !over;) {
              if (!room) { room = crew.room(size); fill = 0; }
              const n = Math.min(size - fill, d.length - i); new Uint8Array(room, fill, n).set(d.subarray(i, i + n)); fill += n; i += n;
              if (fill === size) { found.push(crew.find(room, P.w, P.h).then((f) => { tick(); return f; })); room = null; }
            }
            if (crew.full()) big.pause();
          });
          small.on('data', (d) => {
            tiny = tiny.length ? Buffer.concat([tiny, d]) : d; const n = TINY.w * TINY.h; let i = 0;
            for (; i + n <= tiny.length; i += n) greys.push(Uint8Array.prototype.slice.call(tiny, i, i + n));
            tiny = tiny.subarray(i); pair();
          });
          let rest = '';
          child.stderr.on('data', (d) => {
            const lines = (rest + d).split('\n'); rest = lines.pop();
            for (const l of lines) { const m = /showinfo.*\bn:\s*\d+ .*\bpts_time:\s*(-?[\d.]+)/.exec(l); if (m) stamps.push(Number(m[1])); else if (!/showinfo/.test(l) && l.trim()) note = l.trim(); }
            pair();
          });
          for (const s of [big, small, child.stderr]) s.on('error', () => {});
          child.on('error', (e) => { note = e.message; done(-1); });
          child.on('close', done);
        });
        child = null;
        const faces = over ? [] : await Promise.all(found), samples = [];
        P.times.forEach((t, i) => {
          const f = faces[P.which[i]]; if (!f) return; // the video ended before this moment
          samples.push({ t: round(t, 2), ...(f.text.length ? { text: f.text.map((b) => [b.x0, b.y0, b.x1, b.y1].map((v) => round(v, 3))) } : {}), faces: f.faces.map((b) => ({ cx: round((b.x + b.w / 2) / P.w, 4), cy: round((b.y + b.h / 2) / P.h, 4), fw: round(b.w / P.w, 4), fh: round(b.h / P.h, 4), s: round(b.s, 3) })) });
        });
        return { ok: code === 0 || faces.length > 0, note, samples };
      }

      async function onePart(video, { start, end }, tick) {
        const plan = (o) => partPlan({ file, video, width, threads: mine.threads, ...o }), watch = cutWatcher();
        const first = await read(plan({ start, end }), watch, tick);
        if (over) return null;
        // a part nobody can read has nobody in it; the other parts of a damaged video still count
        if (!first.ok) { bad = new Error('The video could not be read' + (first.note ? ': ' + first.note.slice(0, 200) : '.')); return { start, end, close: false, samples: [] }; }
        const { cuts, steps } = watch.end(), last = steps.length ? steps[steps.length - 1].t : end, samples = first.samples, seen = new Set(samples.map((s) => s.t));
        for (const times of closerRuns(closerTimes(samples, cuts, start, Math.min(end, last + 0.05)))) {
          const more = await read(plan({ start: times[0], end: times[times.length - 1] + 0.1, times, cuts: false }), null, () => {});
          if (over) return null;
          for (const s of more.samples) if (!seen.has(s.t)) { seen.add(s.t); samples.push({ ...s, extra: true }); }
        }
        samples.sort((a, b) => a.t - b.t);
        markCuts(samples, cuts, steps);
        return { start, end, close: true, samples };
      }

      (async () => {
        const r = await capture(probeBin, ['-v', 'error', '-show_streams', '-of', 'json', file], { timeout: 60000 });
        if (over) return;
        const video = r.code === 0 ? readVideo(r.out) : null;
        if (!video) throw new Error('The video could not be opened.');
        crew = team(mine.workers, finish);
        const of = parts.reduce((n, p) => n + sampleTimes(p.start, p.end).length, 0), spans = []; let before = 0, here = 0;
        for (const p of parts) {
          here = 0;
          const s = await onePart(video, p, () => { here++; if (onStep && !over) onStep(before + here, of); });
          if (over) return;
          spans.push(s); before += sampleTimes(p.start, p.end).length;
          if (onStep) onStep(before, of);
        }
        if (bad && !spans.some((s) => s.samples.length)) throw bad;
        finish(null, { w: video.w, h: video.h, spans });
      })().catch(finish);
    });
  }
  return { ready, look };
}

module.exports = { createFaceFinder, sampleTimes, readVideo, partPlan, cutWatcher, markCuts, closerTimes, closerRuns, share, MODEL };
