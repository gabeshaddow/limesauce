// music-barloop.cjs — music-analysis / bar-loop core (redesign slice 10).
//
// Separate from the video loop code (loop-perfect.cjs / loop-seal.cjs): it makes a
// MUSIC file loop on whole-bar boundaries with clean zero-crossing cuts, preserves the
// source metadata, and verifies a 3-copy join is seamless.
//
// Two layers:
//   * Pure core (beatGrid, planBarLoop, snapToZeroCrossing, joinCheck3x, preserveMetadata):
//     operates on numeric sample arrays and plain numbers, so it is fully unit-testable
//     with synthetic fixtures (known BPM / phase / bar / zero-crossings) and needs no
//     ffmpeg, Python or GPU. This is where the musical-correctness logic lives.
//   * Thin media layer (createMusicBarLoop): probes a real file, takes the tempo (typed BPM,
//     else the file's tag, else the beat finder scripts/lyric-analyze.py), picks the bars that
//     repeat best, cuts them sample-accurately, re-encodes preserving metadata, writes a 3-copy
//     proof file, checks the join on the finished file, and returns the same normalized report
//     shape the video pipeline returns (so the shared facade can treat both identically).
//
// The shared loop facade (loop-facade.cjs) is the one entry point that routes video to the
// existing perfect-loop pipeline and music here.

'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const os = require('node:os');

const LABELS = { verified: 'loop: verified', barLooped: 'loop: bar-looped', failed: 'loop: failed' };
const CLICK_RATIO = 0.05; // a join jump above this fraction of the region RMS is a click

const BPM_MIN = 20, BPM_MAX = 400;
const MAX_SECONDS = 600;     // only this much of a long file is searched for a loop
const HOP = 0.005;           // loudness frame, seconds
const FADE = 0.01;           // the loop's tail blends into what led up to its start
const MAX_SNAP = 0.02;       // never move a cut further than this to reach a zero crossing

function r4(x) { return x == null ? null : Math.round(x * 10000) / 10000; }
function r6(x) { return Math.round(x * 1e6) / 1e6; }
const okBpm = (x) => Number.isFinite(x) && x >= BPM_MIN && x <= BPM_MAX;

/** Every number that sizes a bar, checked in one place: a bad one is a plain message, never an endless grid. */
function checkGrid(who, { duration, bpm, beatsPerBar, phase }) {
  if (!okBpm(bpm)) throw new Error(`${who}: bpm must be between ${BPM_MIN} and ${BPM_MAX}`);
  if (!(duration > 0) || !Number.isFinite(duration)) throw new Error(`${who}: duration must be > 0`);
  if (!Number.isInteger(beatsPerBar) || beatsPerBar < 1 || beatsPerBar > 16) throw new Error(`${who}: beatsPerBar must be a whole number from 1 to 16`);
  if (!Number.isFinite(phase) || Math.abs(phase) > duration) throw new Error(`${who}: phase must be inside the clip`);
}

/**
 * Beat/bar grid for a piece of given duration and tempo. beatsPerBar defaults to 4 (common
 * time). `phase` (seconds) offsets the grid to align with a measured downbeat. Returns the
 * interval sizes plus the concrete beat and bar time arrays and their counts.
 */
function beatGrid({ duration, bpm, beatsPerBar, phase }) {
  beatsPerBar ??= 4; phase ??= 0; // null means "not given" here, exactly like undefined
  checkGrid('beatGrid', { duration, bpm, beatsPerBar, phase });
  const beatInterval = 60 / bpm;
  const barInterval = beatInterval * beatsPerBar;
  const beats = [];
  const bars = [];
  for (let i = 0; ; i++) { const t = phase + i * beatInterval; if (t > duration + 1e-6) break; beats.push(r4(t)); }
  for (let i = 0; ; i++) { const t = phase + i * barInterval; if (t > duration + 1e-6) break; bars.push(r4(t)); }
  return { beatInterval: r4(beatInterval), barInterval: r4(barInterval), beats, bars, beatCount: beats.length, barCount: bars.length };
}

/** Nearest zero-crossing time to `t` from a (sorted) array of crossing times; `t` if none. */
function snapToZeroCrossing(t, zeroCrossings) {
  if (!zeroCrossings || !zeroCrossings.length) return r4(t);
  let best = zeroCrossings[0];
  let bestD = Math.abs(t - best);
  for (let i = 1; i < zeroCrossings.length; i++) {
    const zc = zeroCrossings[i];
    const d = Math.abs(t - zc);
    if (d < bestD) { best = zc; bestD = d; }
  }
  return r6(best);
}

/** The preferred length if it fits, else the longest of 8, 4, 2 or 1 bars that does. 0 when not even one bar fits. */
function barsThatFit(room, barInterval, preferred, maxBars = 16) {
  const fit = Math.floor((room + MAX_SNAP) / barInterval); // a decoded file can be a few ms short of its last bar
  return [preferred, 8, 4, 2, 1].find((n) => n <= preferred && n <= maxBars && n <= fit) || 0;
}

/**
 * A whole-bar loop region from `start` (seconds, default 0), both cuts snapped to the nearest
 * zero crossing when one is close. `barPreference` is the wanted length in bars (default 4);
 * shorter clips step down to the longest of 8, 4, 2 or 1 bars that fits. `shift` nudges the end
 * (seconds) to where the song's own next bar really lands. The end is measured from the snapped
 * start, so moving the start never makes the loop shorter or longer than its bars.
 */
function planBarLoop({ duration, bpm, beatsPerBar, barPreference, maxBars = 16, zeroCrossings = null, start = 0, shift = 0 }) {
  beatsPerBar ??= 4; barPreference ??= 4;
  checkGrid('planBarLoop', { duration, bpm, beatsPerBar, phase: start });
  if (!Number.isInteger(barPreference) || barPreference < 1) throw new Error('planBarLoop: barPreference must be a whole number of bars');
  const barInterval = (60 / bpm) * beatsPerBar;
  const bars = barsThatFit(duration - start, barInterval, Math.min(barPreference, maxBars), maxBars);
  if (!bars) throw new Error('planBarLoop: clip is shorter than one bar at this tempo');
  const snap = (t) => { const z = zeroCrossings && zeroCrossings.length ? snapToZeroCrossing(t, zeroCrossings) : t; return r6(Math.abs(z - t) <= MAX_SNAP ? z : t); };
  const length = bars * barInterval + shift;
  const cutIn = snap(start) + length <= duration ? snap(start) : r6(start); // no room to move it: keep the length
  const cutOut = Math.min(r6(duration), snap(Math.min(duration, cutIn + length)));
  return {
    loopStart: cutIn, loopEnd: cutOut,
    bars, beats: bars * beatsPerBar, seconds: r4(cutOut - cutIn),
    barInterval: r4(barInterval), bpm, aligned: true, cutIn, cutOut,
  };
}

/**
 * Tempo from a list of beat times: a straight line through them, which is far finer than the beat
 * finder's own rounded tempo. Where the beat finder slips (a break, a fill) the count of beats is
 * lost, so each steady stretch gets its own line and they share one slope.
 */
function tempoFromBeats(beats) {
  const b = (beats || []).map(Number).filter(Number.isFinite);
  if (b.length < 4) return null;
  const gaps = b.slice(1).map((t, i) => t - b[i]).filter((g) => g > 0).sort((x, y) => x - y);
  const med = gaps[gaps.length >> 1];
  if (!(med > 0)) return null;
  const stretches = [[[0, b[0]]]]; // [beat number, time]
  for (let i = 1; i < b.length; i++) {
    const last = stretches[stretches.length - 1], gap = (b[i] - b[i - 1]) / med, n = Math.max(1, Math.round(gap));
    if (Math.abs(gap - n) <= 0.12) last.push([last[last.length - 1][0] + n, b[i]]);
    else stretches.push([[0, b[i]]]);
  }
  let xy = 0, xx = 0;
  for (const st of stretches) {
    if (st.length < 4) continue;
    const mx = st.reduce((a, p) => a + p[0], 0) / st.length, my = st.reduce((a, p) => a + p[1], 0) / st.length;
    for (const [x, y] of st) { xy += (x - mx) * (y - my); xx += (x - mx) ** 2; }
  }
  const bpm = 60 * xx / xy;
  return okBpm(bpm) ? Math.round(bpm * 100) / 100 : null;
}

/** Tempo a tagged file carries (bpm, tempo, TBPM or tmpo). Empty, zero and nonsense tags count as no tag. */
function tempoFromTags(tags = {}) {
  for (const k of ['bpm', 'tbpm', 'tempo', 'tmpo']) {
    const v = Number(String(tags[k] ?? '').trim().replace(',', '.'));
    if (okBpm(v)) return v;
  }
  return null;
}

/** Loudness (log) of each HOP-long frame. */
function loudness(mono, sampleRate) {
  const n = Math.floor(mono.length / sampleRate / HOP + 1e-6);
  const out = new Float32Array(n);
  for (let f = 0; f < n; f++) {
    const a = Math.round(f * HOP * sampleRate), b = Math.min(mono.length, Math.round((f + 1) * HOP * sampleRate));
    let s = 0;
    for (let i = a; i < b; i++) s += mono[i] * mono[i];
    out[f] = Math.log10(Math.sqrt(s / Math.max(1, b - a)) + 1e-4);
  }
  return out;
}

/** How alike two stretches of the loudness curve are: 1 the same shape, 0 unrelated. */
function alike(env, a, b, len) {
  let ma = 0, mb = 0;
  for (let i = 0; i < len; i++) { ma += env[a + i]; mb += env[b + i]; }
  ma /= len; mb /= len;
  let ab = 0, aa = 0, bb = 0;
  for (let i = 0; i < len; i++) { const x = env[a + i] - ma, y = env[b + i] - mb; ab += x * y; aa += x * x; bb += y * y; }
  if (aa < 1e-6 && bb < 1e-6) return Math.abs(ma - mb) < 0.05 ? 1 : 0; // two flat stretches
  return aa < 1e-6 || bb < 1e-6 ? 0 : ab / Math.sqrt(aa * bb);
}

/**
 * Pick where the loop starts. The bar grid is lined up with the strongest hits, then every bar
 * that leaves room is scored: the best one is where the song's own next bar sounds most like the
 * bar the loop jumps back to, and it is not a quiet intro or outro. `match` is null when the
 * song ends with the loop, so there is no next bar to compare with.
 */
function pickSection({ mono, sampleRate, bpm, beatsPerBar = 4, barPreference = 4 }) {
  const duration = mono.length / sampleRate;
  checkGrid('pickSection', { duration, bpm, beatsPerBar, phase: 0 });
  const env = loudness(mono, sampleRate);
  const beat = 60 / bpm, bar = beat * beatsPerBar;
  const at = (t) => Math.round(t / HOP);
  const hit = (f) => Math.max(0, (env[f] ?? -4) - (f > 0 ? env[f - 1] : -4));
  const sum = (from, every) => { let s = 0; for (let t = from; t < duration; t += every) { const f = at(t); s += Math.max(hit(f), hit(f + 1)); } return s; };
  let phase = 0, best = -1;
  for (let t = 0; t < beat; t += HOP) { const v = sum(t, beat); if (v > best + 1e-6) { best = v; phase = t; } }
  const firstBeat = phase; best = -1;
  for (let b = 0; b < beatsPerBar; b++) { const v = sum(firstBeat + b * beat, bar); if (v > best + 1e-6) { best = v; phase = firstBeat + b * beat; } }

  let bars = barsThatFit(duration - phase, bar, barPreference);
  const whole = barsThatFit(duration, bar, barPreference);
  if (bars < whole) { bars = whole; phase = 0; } // a short clip: keep the bars rather than the first hit
  if (!bars) return null;
  const len = bars * bar, frames = at(bar);
  const level = (s) => { let v = 0; const a = at(s), b = Math.min(env.length, at(s + len)); for (let i = a; i < b; i++) v += 10 ** env[i]; return v / Math.max(1, b - a); };
  const list = [];
  for (let s = phase; s + len <= duration + MAX_SNAP; s += bar) list.push({ start: s, level: level(s), match: null, shift: 0 });
  const loud = Math.max(...list.map((c) => c.level)) || 1;
  let pick = null;
  for (const c of list) {
    const a = at(c.start), b = at(c.start + len);
    if (b + frames <= env.length) {
      c.match = alike(env, a, b, frames);
      for (let d = 1; d <= 12; d++) for (const k of [-d, d]) { // up to 60 ms: a tempo that is slightly off
        if (b + k + frames > env.length) continue;
        const m = alike(env, a, b + k, frames);
        if (m > 0.5 && m > c.match + (c.shift ? 0 : 0.03)) { c.match = m; c.shift = k * HOP; } // a poor match says nothing about timing
      }
    }
    c.score = Math.min(1, c.level / loud / 0.5) * (0.1 + Math.max(0, c.match || 0));
    if (!pick || c.score > pick.score + 0.005) pick = c;
  }
  return { start: pick.start, shift: pick.shift, bars, match: pick.match == null ? null : r4(pick.match) };
}

/**
 * Build `copies` repeats of the loop region [loopStart, loopEnd] (seconds) and measure the
 * amplitude jump at each join (end of one copy into the start of the next). A clean loop has
 * ~no jump: the region is periodic and the cuts land on zero crossings. A join whose jump
 * exceeds `clickRatio` x the region RMS is counted as a click, unless the music itself makes
 * steps that big within 20 ms of the join (any bright sound does), where it cannot stand out.
 */
function joinCheck3x({ samples, sampleRate, loopStart, loopEnd, copies = 3, clickRatio = CLICK_RATIO }) {
  if (!samples || !samples.length) throw new Error('joinCheck3x: no samples');
  if (!(sampleRate > 0)) throw new Error('joinCheck3x: sampleRate must be > 0');
  const i0 = Math.max(0, Math.floor(loopStart * sampleRate));
  const i1 = Math.min(samples.length, Math.ceil(loopEnd * sampleRate));
  if (i1 <= i0) throw new Error('joinCheck3x: empty loop region');
  const region = samples.slice(i0, i1);
  let sumsq = 0;
  for (let i = 0; i < region.length; i++) sumsq += region[i] * region[i];
  const rms = Math.sqrt(sumsq / region.length) || 1e-9;
  const joins = [];
  for (let c = 0; c < copies - 1; c++) joins.push(r4(Math.abs(region[region.length - 1] - region[0]) / rms));
  const maxJumpRatio = Math.max(...joins);
  const near = Math.min(region.length - 1, Math.round(0.02 * sampleRate));
  let step = 0;
  for (let i = 1; i <= near; i++) step = Math.max(step, Math.abs(region[i] - region[i - 1]), Math.abs(region[region.length - i] - region[region.length - i - 1]));
  const nearbyStep = r4(step / rms);
  const clicks = joins.filter((j) => j > clickRatio && j > nearbyStep).length;
  return { ok: clicks === 0, copies, joins, maxJumpRatio: r4(maxJumpRatio), nearbyStep, clicks, rms: r4(rms) };
}

/** Keep the source tags that identify the track so the re-encoded loop is not anonymous. */
function preserveMetadata(tags = {}) {
  const out = {};
  for (const k of ['title', 'artist', 'album', 'album_artist', 'comment', 'genre', 'date', 'track', 'composer']) {
    if (tags[k] != null && String(tags[k]).trim() !== '') out[k] = String(tags[k]).trim();
  }
  return out;
}

function run(exe, args, { timeoutMs = 30 * 60000, env } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(exe, args, { windowsHide: true, ...(env ? { env } : {}) });
    const out = [];
    let err = '';
    p.stdout.on('data', (d) => out.push(d));
    p.stderr.on('data', (d) => { err += d; if (err.length > 2e6) err = err.slice(-1e6); });
    const t = setTimeout(() => { try { p.kill(); } catch {} }, timeoutMs);
    p.on('error', (e) => { clearTimeout(t); reject(e); });
    p.on('close', (code) => { clearTimeout(t); const o = Buffer.concat(out); if (code === 0) resolve({ out: o, err }); else reject(new Error(`${path.basename(exe)} exited ${code}: ${err.slice(-400)}`)); });
  });
}

// How each kind of song is written back: the same kind it came in as. Anything else becomes a WAV.
const ENCODE = {
  '.mp3': ['-c:a', 'libmp3lame', '-b:a', '192k'],
  '.flac': ['-c:a', 'flac'],
  '.wav': ['-c:a', 'pcm_s24le'],
  '.m4a': ['-c:a', 'aac', '-b:a', '256k'],
  '.ogg': ['-c:a', 'libvorbis', '-q:a', '7'],
};

/**
 * Thin media layer for real files. perfectLoop() returns the same normalized shape as the video
 * pipeline; anything the person can fix comes back as { ok:false, error } in plain words, with
 * needsBpm when typing the BPM is the way forward.
 */
function createMusicBarLoop({ ffmpeg, ffprobe, python = null, script = path.join(__dirname, 'scripts', 'lyric-analyze.py'), workDir = null, onStep = () => {} } = {}) {
  const step = (detail) => { try { onStep(detail); } catch {} };

  async function probe(file) {
    const r = await run(ffprobe, ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'format=duration:format_tags:stream=sample_rate,channels:stream_tags', '-of', 'json', file]);
    const j = JSON.parse(r.out);
    const st = (j.streams || [])[0] || {};
    // FLAC names its tags in capitals and Ogg keeps them on the stream, so read both and ignore case.
    const tags = {};
    for (const [k, v] of Object.entries({ ...st.tags, ...((j.format && j.format.tags) || {}) })) tags[k.toLowerCase()] = v;
    return { file, duration: Number(j.format && j.format.duration) || 0, sampleRate: Number(st.sample_rate) || 0, channels: Number(st.channels) || 0, tags };
  }

  /** The file's own samples: one array per channel (at most 2) and their average. */
  async function decode(file, { sampleRate, channels }) {
    const ch = Math.min(2, channels);
    const { out: buf } = await run(ffmpeg, ['-v', 'error', '-nostdin', '-i', file, '-map', '0:a:0', '-t', String(MAX_SECONDS), '-ac', String(ch), '-ar', String(sampleRate), '-f', 'f32le', 'pipe:1'], { timeoutMs: 5 * 60000 });
    const n = Math.floor(buf.length / 4 / ch);
    const all = new Float32Array(buf.byteOffset % 4 ? Uint8Array.from(buf).buffer : buf.buffer, buf.byteOffset % 4 ? 0 : buf.byteOffset, n * ch);
    const chans = Array.from({ length: ch }, () => new Float32Array(n));
    const mono = new Float32Array(n);
    for (let i = 0; i < n; i++) for (let c = 0; c < ch; c++) { const v = all[i * ch + c]; chans[c][i] = v; mono[i] += v / ch; }
    return { chans, mono, sampleRate };
  }

  async function readZeroCrossings(file, { sampleRate = 44100 } = {}) {
    const { mono } = await decode(file, { sampleRate, channels: 1 });
    return { samples: mono, zeroCrossings: risingCrossings(mono, sampleRate), sampleRate, duration: mono.length / sampleRate };
  }

  const ask = (why) => ({ ok: false, needsBpm: true, error: why + ' Type the BPM and run it again.' });

  /** Typed BPM, else the tag, else the beat finder (processor only). { bpm, from } or a plain failure. */
  async function findTempo(p, typed, s = step) {
    if (typed != null) return okBpm(Number(typed)) ? { bpm: Number(typed), from: 'typed' } : { ok: false, needsBpm: true, error: `The BPM has to be a number from ${BPM_MIN} to ${BPM_MAX}.` };
    const tag = tempoFromTags(p.tags);
    if (tag) return { bpm: tag, from: 'tag' };
    if (!python || !fs.existsSync(python) || !fs.existsSync(script)) return ask('This song has no BPM tag, and the beat finder is not on this PC.');
    s('Finding the beat (this can take a minute)');
    // The script leaves its scratch WAV in TEMP, so give it a TEMP of its own and clear that.
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'barloop-'));
    try {
      const r = await run(python, [script, p.file, '--whisper', 'none'], { timeoutMs: 180000, env: { ...process.env, FFMPEG_DIR: path.dirname(ffmpeg), CUDA_VISIBLE_DEVICES: '-1', TEMP: tmp, TMP: tmp, PYTHONIOENCODING: 'utf-8' } });
      const bpm = tempoFromBeats(JSON.parse(r.out).beats);
      return bpm ? { bpm, from: 'beat' } : ask('No steady beat was found in this song.');
    } catch {
      return ask('The beat finder could not read this song.');
    } finally {
      try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
    }
  }

  // Next to the song, like the video loop, and never over an earlier loop (it may be playing right now).
  function freeName(file, ext) {
    const base = path.join(path.dirname(file), path.basename(file, path.extname(file)) + '-perfectloop');
    let f = base + ext;
    for (let i = 2; fs.existsSync(f); i++) f = `${base}-${i}${ext}`;
    return f;
  }

  async function perfectLoop(file, { out, bpm, beatsPerBar, barPreference, onStep: s2 = null } = {}) {
    const s = s2 || step;
    beatsPerBar ??= 4; barPreference ??= 4;
    if (!Number.isInteger(beatsPerBar) || beatsPerBar < 1 || beatsPerBar > 16) return { ok: false, file, error: 'Beats in a bar has to be a whole number from 1 to 16.' };
    if (!Number.isInteger(barPreference) || barPreference < 1 || barPreference > 16) return { ok: false, file, error: 'Bars has to be a whole number from 1 to 16.' };
    s('Reading the song');
    const p = await probe(file);
    if (!(p.sampleRate > 0) || !(p.channels > 0)) return { ok: false, file, error: 'This file has no sound to loop.' };
    const tempo = await findTempo(p, bpm, s);
    if (!tempo.bpm) return { file, ...tempo };

    s('Picking the bars that repeat best');
    const { chans, mono, sampleRate } = await decode(file, p);
    const section = mono.length ? pickSection({ mono, sampleRate, bpm: tempo.bpm, beatsPerBar, barPreference }) : null;
    if (!section) return { ok: false, needsBpm: true, file, error: `This song is shorter than one bar at ${tempo.bpm} BPM. If the tempo is wrong, type the BPM and run it again.` };
    const plan = planBarLoop({ duration: mono.length / sampleRate, bpm: tempo.bpm, beatsPerBar, barPreference: section.bars, start: section.start, shift: section.shift, zeroCrossings: risingCrossings(mono, sampleRate) });

    const exact = plan.cutIn + plan.bars * (60 / tempo.bpm) * beatsPerBar + section.shift;
    const from = Math.round(plan.cutIn * sampleRate), end = Math.min(mono.length, Math.round(exact * sampleRate));
    // The blend below makes the join smooth, and a song that already joins needs no help, so both keep
    // the exact bar length. Only a loop from the very start of the file needs its end moved to a zero crossing.
    const joins = (samples) => joinCheck3x({ samples, sampleRate, loopStart: from / sampleRate, loopEnd: end / sampleRate }).ok;
    if (from >= Math.round(FADE * sampleRate) || chans.every(joins)) plan.cutOut = plan.loopEnd = r6(end / sampleRate);
    plan.seconds = r4(plan.cutOut - plan.cutIn);

    s(`Cutting ${plan.bars} bars`);
    const to = Math.min(mono.length, Math.round(plan.cutOut * sampleRate)), n = to - from;
    // Over the last few ms, blend into what really led up to the start: the join is then the song's own.
    const fade = Math.min(from, n, Math.round(FADE * sampleRate));
    const pcm = Buffer.alloc(n * chans.length * 4);
    for (let i = 0; i < n; i++) for (let c = 0; c < chans.length; c++) {
      const k = i - (n - fade); // >= 0 inside the blend
      const w = k >= 0 ? (k + 1) / fade : 0;
      const v = chans[c][from + i] * (1 - w) + (w ? chans[c][from - fade + k] * w : 0);
      pcm.writeFloatLE(v, (i * chans.length + c) * 4);
    }
    const ownExt = path.extname(out || file).toLowerCase();
    const ext = ENCODE[ownExt] ? ownExt : '.wav';
    let outFile = out || freeName(file, ext);
    if (samePath(outFile, file)) return { ok: false, file, error: 'The loop cannot be saved over the song itself. Pick another name.' };
    const work = workDir || fs.mkdtempSync(path.join(os.tmpdir(), 'barloop-'));
    fs.mkdirSync(work, { recursive: true });
    const metaArgs = Object.entries({ ...preserveMetadata(p.tags), bpm: String(tempo.bpm) }).flatMap(([k, v]) => ['-metadata', `${k}=${v}`]);
    const raw = path.join(work, 'loop.f32');
    const made = path.join(work, 'loop' + ext); // finished here first, so a failure never leaves half a file beside the song
    const proofOut = path.join(work, path.basename(outFile, path.extname(outFile)) + '.3x' + ext);
    try {
      fs.writeFileSync(raw, pcm);
      const input = ['-f', 'f32le', '-ar', String(sampleRate), '-ac', String(chans.length), '-i', raw];
      await run(ffmpeg, ['-y', '-v', 'error', '-nostdin', ...input, ...metaArgs, ...ENCODE[ext], made], { timeoutMs: 10 * 60000 });
      s('Checking the join');
      await run(ffmpeg, ['-y', '-v', 'error', '-nostdin', '-i', made, '-i', made, '-i', made, '-filter_complex', '[0:a][1:a][2:a]concat=n=3:v=0:a=1[a]', '-map', '[a]', ...ENCODE[ext], proofOut], { timeoutMs: 10 * 60000 });
      try {
        fs.mkdirSync(path.dirname(outFile), { recursive: true });
        if (out) fs.copyFileSync(made, outFile);
        else for (let tries = 0; ; tries++) { // another loop of this song may have taken the name meanwhile
          try { fs.copyFileSync(made, outFile, fs.constants.COPYFILE_EXCL); break; }
          catch (e) { if (e.code !== 'EEXIST' || tries >= 50) throw e; outFile = freeName(file, ext); }
        }
      } catch (e) { return { ok: false, file, error: `The loop could not be saved in ${path.dirname(outFile)} (${e.code || e.message}). Check that the folder can be written to and the disk is not full.` }; }
    } finally {
      for (const f of [raw, made]) try { fs.rmSync(f, { force: true }); } catch {}
    }
    // Checked on the finished file as a player hears it, left and right apart, not on the plan.
    const done = await decode(outFile, await probe(outFile));
    const checks = done.chans.map((samples) => joinCheck3x({ samples, sampleRate: done.sampleRate, loopStart: 0, loopEnd: samples.length / done.sampleRate, copies: 3 }));
    const jc = checks.reduce((a, b) => (b.clicks > a.clicks || (b.clicks === a.clicks && b.maxJumpRatio > a.maxJumpRatio) ? b : a));
    const status = jc.ok ? 'verified' : 'barLooped';
    const alikePct = section.match == null ? null : Math.round(Math.max(0, section.match) * 100);
    return {
      ok: true, file: outFile, status, label: LABELS[status], changed: true,
      verification: { pass: jc.ok, maxJumpRatio: jc.maxJumpRatio, nearbyStep: jc.nearbyStep, clicks: jc.clicks, sectionMatch: section.match, bars: plan.bars, beats: plan.beats, bpm: tempo.bpm, summary: `Jump at the join ${jc.maxJumpRatio} x the average level, biggest step beside it ${jc.nearbyStep} x, over ${plan.bars} bars` },
      note: (jc.ok ? 'No click at the join.' : 'There is a measurable click at the join. Listen before you use it.')
        + (alikePct == null ? ' The song ends with this section, so there was no next bar to compare with.' : ` The rhythm after the join is ${alikePct}% like what the song does there.${alikePct < 50 ? ' The change may be easy to hear, so try another Bars setting.' : ''}`)
        + ' How it sounds is for you to judge.',
      plan: { ...plan, bpmFrom: tempo.from, barMs: Math.round(plan.barInterval * 1000), cutInMs: Math.round(plan.cutIn * 1000), cutOutMs: Math.round(plan.cutOut * 1000) },
      proof: proofOut, reports: [proofOut],
    };
  }

  return { perfectLoop, probe, findTempo, readZeroCrossings, beatGrid, planBarLoop, snapToZeroCrossing, joinCheck3x, preserveMetadata, LABELS };
}

/** The same file on disk, however the path is written. */
function samePath(a, b) {
  const real = (p) => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } };
  return real(a).toLowerCase() === real(b).toLowerCase();
}

/** Times (seconds) where the wave rises through zero. One direction only, so both ends of a loop are heading the same way. */
function risingCrossings(samples, sampleRate) {
  const out = [];
  for (let i = 1; i < samples.length; i++) if (samples[i - 1] < 0 && samples[i] >= 0) out.push(i / sampleRate);
  return out;
}

module.exports = { createMusicBarLoop, beatGrid, planBarLoop, pickSection, tempoFromBeats, tempoFromTags, snapToZeroCrossing, joinCheck3x, preserveMetadata, LABELS, CLICK_RATIO };
