'use strict';
// Studio IQ Video Watch (vidIQ "Video Watch", parity row 42), local and free: the first 60 seconds of any
// public YouTube video are read with yt-dlp (360p, plus YouTube's auto captions), measured with ffmpeg
// (shot changes, silences, loudness), two opening frames are described by the local vision model in
// ComfyUI (Qwen3-VL 4B, waits while someone else's render runs, skipped after a limit), and the local 27B
// writes the verdict from those numbers only. Drop-off risks are rules over the measurements, labelled
// as such: there is no learned retention model (YouTube's retention data is private to each channel).
const fs = require('node:fs');
const path = require('node:path');

/** The VL model sometimes leaks its chat role ("assistant ..."); strip it. */
const cleanVision = (t) => String(t || '').replace(/^\s*(assistant|<\|im_start\|>assistant)[:\s]*/i, '').trim();
/** ffmpeg: CC_FFMPEG, then PATH, then Hermes' bundled build (a server started outside a shell may not have it on PATH). */
function findFfmpeg({ env = process.env, exists = fs.existsSync, readdir = fs.readdirSync, which = null } = {}) {
  if (env.CC_FFMPEG && exists(env.CC_FFMPEG)) return env.CC_FFMPEG;
  if (env.FFMPEG && exists(env.FFMPEG)) return env.FFMPEG; // the one the app uses, a fetched one included (main.js sets it)
  for (const d of String(env.PATH || env.Path || '').split(path.delimiter)) { const f = path.join(d, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'); if (d && exists(f)) return f; }
  const tools = path.join(env.LOCALAPPDATA || '', 'hermes', 'tools');
  try { for (const d of readdir(tools).filter((n) => /^ffmpeg/i.test(n)).sort().reverse()) { const f = path.join(tools, d, 'bin', 'ffmpeg.exe'); if (exists(f)) return f; } } catch { /* none */ }
  return which || 'ffmpeg';
}
const AMBIENCE = /\b(ambience|ambient|fireplace|fire place|sleep|rain sounds|white noise|\d+\s*hours?|lofi|lo-fi|study music|relaxing music|jazz for)\b/i;

/** yt-dlp args: the first `seconds` at 360p (video + audio) and English auto captions as json3. Read-only. */
function downloadArgs(videoId, dir, { seconds = 60, nodeExe = require('./node-runtime.cjs').nodeRuntime().bin } = {}) {
  return ['--no-playlist', '--js-runtimes', 'node:' + nodeExe, '-f', 'bv*[height<=360][ext=mp4]+ba[ext=m4a]/b[height<=360]/bv*[height<=480]+ba/b',
    '--download-sections', `*0-${seconds}`, '--merge-output-format', 'mp4', '--write-info-json', '--write-auto-subs', '--write-subs', '--sub-langs', 'en.*,en', '--sub-format', 'json3',
    '--sleep-requests', '1', '--no-progress', '-o', path.join(dir, 'clip.%(ext)s'), 'https://www.youtube.com/watch?v=' + videoId];
}

/** ffmpeg showinfo output -> scene-change times (seconds). */
function parseScenes(stderr) {
  const out = []; const re = /pts_time:([\d.]+)/g; let m;
  while ((m = re.exec(String(stderr || '')))) out.push(Math.round(Number(m[1]) * 10) / 10);
  return out;
}
/** ffmpeg silencedetect output -> [{start, end}] (an open silence ends at `until`). */
function parseSilences(stderr, until = 60) {
  const s = String(stderr || ''); const out = []; let cur = null;
  for (const line of s.split(/\r?\n/)) {
    const a = /silence_start:\s*(-?[\d.]+)/.exec(line); if (a) cur = Math.max(0, Number(a[1]));
    const b = /silence_end:\s*([\d.]+)/.exec(line); if (b && cur != null) { out.push({ start: Math.round(cur * 10) / 10, end: Math.round(Number(b[1]) * 10) / 10 }); cur = null; }
  }
  if (cur != null) out.push({ start: Math.round(cur * 10) / 10, end: until });
  return out;
}
function parseVolume(stderr) { const m = /mean_volume:\s*(-?[\d.]+) dB/.exec(String(stderr || '')); const x = /max_volume:\s*(-?[\d.]+) dB/.exec(String(stderr || '')); return { meanDb: m ? Number(m[1]) : null, maxDb: x ? Number(x[1]) : null }; }
/** YouTube json3 captions -> timed lines inside the window. */
function parseJson3(text, until = 60) {
  let j; try { j = JSON.parse(text); } catch { return []; }
  return (j.events || []).filter((e) => e.segs && e.tStartMs != null).map((e) => ({ t: Math.round(e.tStartMs / 100) / 10, text: e.segs.map((s) => s.utf8 || '').join('').replace(/\s+/g, ' ').trim() })).filter((l) => l.text && l.t < until);
}

/** Rules over the measurements (labelled heuristics, not a learned model). */
function analyse({ seconds = 60, scenes = [], silences = [], captions = [], volume = {}, title = '', duration = 0 }) {
  const ambience = AMBIENCE.test(title) || duration >= 3600;
  const cuts = scenes.filter((t) => t > 0.2 && t <= seconds);
  const firstCut = cuts[0] ?? null;
  const per = (a, b) => cuts.filter((t) => t > a && t <= b).length;
  const speechStart = captions.length ? captions[0].t : null;
  const opening = captions.filter((c) => c.t < 15).map((c) => c.text).join(' ').slice(0, 400);
  const silentStart = silences.filter((s) => s.start < 5).reduce((a, s) => a + Math.min(5, s.end) - s.start, 0);
  const longest = (() => { const pts = [0, ...cuts, seconds]; let g = { from: 0, to: 0, len: 0 }; for (let i = 1; i < pts.length; i++) if (pts[i] - pts[i - 1] > g.len) g = { from: pts[i - 1], to: pts[i], len: Math.round((pts[i] - pts[i - 1]) * 10) / 10 }; return g; })();
  const risks = [];
  if (!ambience) {
    if (firstCut == null || firstCut > 4) risks.push({ t: 0, rule: 'static opening', why: firstCut == null ? `no shot change in the first ${seconds} s` : `first shot change at ${firstCut} s (over 4 s)` });
    if (speechStart != null && speechStart > 3) risks.push({ t: 0, rule: 'late first words', why: `captions start at ${speechStart} s` });
    if (longest.len > 12) risks.push({ t: longest.from, rule: 'long shot', why: `${longest.len} s without a shot change (${longest.from} to ${longest.to} s)` });
  }
  if (silentStart >= 1) risks.push({ t: 0, rule: 'silent start', why: `${Math.round(silentStart * 10) / 10} s of silence in the first 5 s` });
  for (const s of silences) if (s.start >= 5 && s.end - s.start >= 2) risks.push({ t: s.start, rule: 'dead air', why: `${Math.round((s.end - s.start) * 10) / 10} s of silence` });
  if (volume.meanDb != null && volume.meanDb < -32) risks.push({ t: 0, rule: 'quiet', why: `mean loudness ${volume.meanDb} dB (under -32 dB)` });
  // Hook score: 100 minus a fixed penalty per opening risk (shown with the formula in the UI).
  const PEN = { 'static opening': 25, 'late first words': 20, 'silent start': 20, quiet: 15, 'long shot': 10, 'dead air': 5 };
  const hookScore = Math.max(0, 100 - risks.reduce((a, r) => a + (PEN[r.rule] || 0), 0));
  return {
    kind: ambience ? 'ambience (long, calm by design: cut and speech rules off)' : 'talk or edit',
    cuts: cuts.length, cutsPerMin: Math.round(cuts.length / seconds * 600) / 10, firstCut, cutsBy: { '0-10 s': per(0, 10), '10-30 s': per(10, 30), '30-60 s': per(30, 60) }, longestShot: longest,
    speechStart, captionLines: captions.length, opening, silences, silentStartSec: Math.round(silentStart * 10) / 10, volume, risks, hookScore,
    formula: 'Hook score = 100 minus 25 static opening (first cut after 4 s), 20 late first words (after 3 s), 20 silent start (1 s+ in the first 5 s), 15 quiet (mean under -32 dB), 10 a shot over 12 s, 5 each dead air of 2 s+. Ambience videos skip the cut and speech rules. Rules over our measurements, not a learned retention model.',
  };
}

function verdictPrompt(m, frames, title) {
  return [
    { role: 'system', content: 'You review the opening of YouTube videos for a creator. Use only the measurements and frame descriptions given; do not invent views or retention numbers. Plain language, no em dashes. Reply with JSON only: {"hook":"one sentence on what the first 5 seconds promise","strengths":["..."],"risks":[{"t":seconds,"why":"..."}],"fixes":["three concrete edits"]}' },
    { role: 'user', content: `Title: ${title}\nKind: ${m.kind}\nShot changes: ${m.cuts} in ${m.window} s (first at ${m.firstCut ?? 'none'} s; 0-10 s: ${m.cutsBy['0-10 s']}, 10-30 s: ${m.cutsBy['10-30 s']}, 30-60 s: ${m.cutsBy['30-60 s']}); longest shot ${m.longestShot.len} s\nFirst words at: ${m.speechStart ?? 'no captions'} s\nOpening captions: ${m.opening || '(none)'}\nSilences: ${m.silences.map((s) => s.start + '-' + s.end + ' s').join(', ') || 'none'}\nLoudness: mean ${m.volume.meanDb} dB, max ${m.volume.maxDb} dB\nFrame at 0.5 s: ${frames[0] || 'not described'}\nFrame at 3 s: ${frames[1] || 'not described'}\nRule risks: ${m.risks.map((r) => r.t + ' s ' + r.rule).join('; ') || 'none'}` },
  ];
}
function parseVerdict(text) {
  const t = String(text || ''); const i = t.indexOf('{'), j = t.lastIndexOf('}');
  try { const o = JSON.parse(t.slice(i, j + 1)); const clean = (s) => String(s || '').replace(/\u2014|\u2013/g, ', ').slice(0, 300); return { hook: clean(o.hook), strengths: (o.strengths || []).slice(0, 4).map(clean), risks: (o.risks || []).slice(0, 5).map((r) => ({ t: Number(r.t) || 0, why: clean(r.why) })), fixes: (o.fixes || []).slice(0, 3).map(clean) }; } catch { return null; }
}

/** Full run. `run(exe, args, {timeoutMs})` -> {stdout, stderr}; `vision.describe(file)`; `chat(messages, opts)`. */
async function watchVideo({ videoId, ytdlp, run, workDir, vision = null, chat = null, seconds = 60, ffmpeg = findFfmpeg(), onStep = () => {} }) {
  if (!/^[\w-]{11}$/.test(String(videoId))) throw new Error('Not a YouTube video id.');
  const dir = path.join(workDir, videoId); fs.mkdirSync(dir, { recursive: true });
  const t0 = Date.now();
  onStep(`Reading the first ${seconds} s with yt-dlp (360p)`);
  if (!fs.existsSync(path.join(dir, 'clip.mp4'))) await run(ytdlp, downloadArgs(videoId, dir, { seconds }), { timeoutMs: 300000 });
  const clip = path.join(dir, 'clip.mp4');
  if (!fs.existsSync(clip)) throw new Error('yt-dlp did not save the opening (the video may be private, a premiere or members only).');
  let info = {}; try { info = JSON.parse(fs.readFileSync(path.join(dir, 'clip.info.json'), 'utf8')); } catch { info = {}; }
  const subF = fs.readdirSync(dir).find((f) => /\.json3$/.test(f));
  const captions = subF ? parseJson3(fs.readFileSync(path.join(dir, subF), 'utf8'), seconds) : [];
  onStep('Measuring shots, silences and loudness with ffmpeg');
  const sc = await run(ffmpeg, ['-hide_banner', '-i', clip, '-t', String(seconds), '-vf', "select='gt(scene,0.3)',showinfo", '-an', '-f', 'null', '-'], { timeoutMs: 180000 });
  const si = await run(ffmpeg, ['-hide_banner', '-i', clip, '-t', String(seconds), '-af', 'silencedetect=n=-40dB:d=0.6,volumedetect', '-vn', '-f', 'null', '-'], { timeoutMs: 180000 });
  if (sc.code === 'ENOENT' || !/Duration|Input #0/.test(sc.stderr || '')) throw new Error(sc.code === 'ENOENT' ? require('./helpers.cjs').SAY.ffmpeg : 'The video could not be read.');
  const m = analyse({ seconds, scenes: parseScenes(sc.stderr), silences: parseSilences(si.stderr, seconds), captions, volume: parseVolume(si.stderr), title: info.title || '', duration: info.duration || 0 });
  m.window = seconds;
  const frames = [];
  for (const t of [0.5, 3]) { const f = path.join(dir, `frame-${t}.jpg`); if (!fs.existsSync(f)) await run(ffmpeg, ['-hide_banner', '-y', '-ss', String(t), '-i', clip, '-frames:v', '1', '-q:v', '3', f], { timeoutMs: 60000 }); frames.push(f); }
  const described = [];
  let visionNote = 'vision off';
  if (vision) {
    onStep('Describing the opening frames with the local vision model (waits while the GPU is busy)');
    for (const f of frames) { let r = await vision.describe(f, { onWait: (w) => onStep('Vision: ' + w) }); if (r.ok && !cleanVision(r.text)) r = await vision.describe(f, { onWait: (w) => onStep('Vision (second try): ' + w) }); const text = r.ok ? cleanVision(r.text) : ''; described.push(text || null); if (!r.ok) { visionNote = r.error; break; } }
    if (described.length === frames.length) { const n = described.filter(Boolean).length; visionNote = `Qwen3-VL 4B in ComfyUI described ${n} of ${frames.length} frames` + (n < frames.length ? ' (the others came back as empty text twice)' : ''); }
  }
  let verdict = null, model = null;
  if (chat) { onStep('Writing the verdict with the local chat model'); try { const r = await chat(verdictPrompt(m, described, info.title || ''), { maxTokens: 700, temperature: 0.3 }); verdict = parseVerdict(r.text); model = r.model; } catch (e) { verdict = null; } }
  return { videoId, title: info.title || null, channel: info.channel || null, views: info.view_count ?? null, duration: info.duration ?? null, window: seconds, metrics: m, frames: frames.map((f, i) => ({ file: f, at: [0.5, 3][i], description: described[i] || null })), vision: visionNote, verdict, model, ms: Date.now() - t0, source: 'yt-dlp (first 60 s, 360p, auto captions) + ffmpeg + local vision + local chat model', at: new Date().toISOString() };
}

module.exports = { findFfmpeg, cleanVision, watchVideo, downloadArgs, parseScenes, parseSilences, parseVolume, parseJson3, analyse, verdictPrompt, parseVerdict, AMBIENCE };
