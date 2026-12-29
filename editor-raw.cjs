// editor-raw.cjs: raw talking video to a finished, editable Editor project (R3A, upgrade 4).
//
// Built on the Phase 4 Editor, not beside it: the result is a v2 Editor project (editor-graph cleanItem /
// buildRender) stored through the Editor's own store, so every cut, grade, B-roll shot and caption stays
// editable on the timeline, and the optional export is the Editor's exportRun (the one render path).
//   1 listen : WhisperX words (viral-engine analyse, the default caption engine)
//   2 cut    : pauses longer than `gap` between words are cut (keepSegments), a little air kept each side
//   3 grade  : a light auto colour balance from signalstats on sampled frames (gradeFrom) as item.grade,
//              which editor-graph turns into eq + colorbalance in the clip's own filter chain
//   4 B-roll : moments picked from the transcript (local 27B, a plain fallback without it); the owner's own media
//              first (Studio IQ B-roll search), then a local Wan 2.2 shot only when the ComfyUI /queue is
//              empty and VRAM allows (guarded LLM unload through llm-guard when present; never stops the
//              router, never cancels a ComfyUI job). Each shot sits on the Overlay track.
//   5 captions in a chosen Clips style, loudness target -14 LUFS on the project (2-pass on export)
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const G = require('./editor-graph.cjs');

const r3 = (n) => Math.round(Number(n) * 1000) / 1000;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const sha = (s) => crypto.createHash('sha1').update(String(s)).digest('hex');

// ---------- pure helpers ----------

/** Keep ranges of the source: speech with `pad` of air, pauses longer than `gap` cut out. */
function keepSegments(words, duration, { gap = 0.55, pad = 0.12, minKeep = 0.3 } = {}) {
  const D = Number(duration) || 0;
  const ws = (words || []).filter((w) => w && Number(w.e) > Number(w.s)).map((w) => ({ s: Number(w.s), e: Number(w.e) })).sort((a, b) => a.s - b.s);
  if (!ws.length) return D > 0 ? [{ s: 0, e: r3(D) }] : [];
  const segs = [];
  let cur = { s: ws[0].s, e: ws[0].e };
  for (let i = 1; i < ws.length; i++) {
    if (ws[i].s - cur.e > gap) { segs.push(cur); cur = { s: ws[i].s, e: ws[i].e }; } else cur.e = Math.max(cur.e, ws[i].e);
  }
  segs.push(cur);
  const out = [];
  for (const g of segs) {
    const s = Math.max(0, g.s - pad), e = D ? Math.min(D, g.e + pad) : g.e + pad;
    const last = out[out.length - 1];
    if (last && s <= last.e + 0.02) last.e = Math.max(last.e, e); else out.push({ s, e });
  }
  return out.filter((g) => g.e - g.s >= minKeep).map((g) => ({ s: r3(g.s), e: r3(g.e) }));
}
/** Segments with their timeline start (back to back on the Video track). */
function onTimeline(segs) {
  let t = 0;
  return segs.map((g) => { const o = { ...g, start: r3(t) }; t += g.e - g.s; return o; });
}
/** Source time -> timeline time, or null when that moment was cut. */
function toTimeline(t, placed) {
  for (const g of placed) if (t >= g.s - 1e-6 && t <= g.e + 1e-6) return r3(g.start + (t - g.s));
  return null;
}
/** What the cut removed: totals for the report. */
function cutStats(segs, duration) {
  const kept = segs.reduce((a, g) => a + (g.e - g.s), 0);
  return { sourceSec: r3(duration), keptSec: r3(kept), cutSec: r3(Math.max(0, duration - kept)), cuts: Math.max(0, segs.length - 1) };
}

/** A light auto colour balance from frame means (signalstats YAVG/UAVG/VAVG, 8 bit, U/V centred at 128). */
function gradeFrom(stats) {
  const xs = (Array.isArray(stats) ? stats : [stats]).filter((x) => x && Number.isFinite(x.y));
  if (!xs.length) return null;
  const m = (k) => xs.reduce((a, x) => a + Number(x[k] || 0), 0) / xs.length;
  const y = m('y'), u = m('u') || 128, v = m('v') || 128;
  // Exposure toward a mid-bright 112 (limited range), gently; a slight contrast and saturation lift.
  const brightness = clamp((112 - y) / 255 * 0.6, -0.08, 0.08);
  // Colour cast: V above 128 leans red, U above 128 leans blue. Pull the midtones back toward neutral.
  const rm = clamp(-(v - 128) / 128 * 1.5, -0.12, 0.12);
  const bm = clamp(-(u - 128) / 128 * 1.5, -0.12, 0.12);
  const gm = clamp(-(rm + bm) / 3, -0.06, 0.06);
  return G.cleanGrade({ brightness: r3(brightness), contrast: 1.05, saturation: 1.06, gamma: 1, rm: r3(rm), gm: r3(gm), bm: r3(bm) }) || { brightness: 0, contrast: 1.05, saturation: 1.06, gamma: 1, rm: 0, gm: 0, bm: 0 };
}
function parseSignalstats(stderr) {
  const out = [];
  let cur = {};
  for (const line of String(stderr || '').split(/\r?\n/)) {
    const m = /lavfi\.signalstats\.(YAVG|UAVG|VAVG|SATAVG)=([\d.]+)/.exec(line);
    if (!m) continue;
    const k = { YAVG: 'y', UAVG: 'u', VAVG: 'v', SATAVG: 'sat' }[m[1]];
    if (k === 'y' && cur.y != null) { out.push(cur); cur = {}; }
    cur[k] = Number(m[2]);
  }
  if (cur.y != null) out.push(cur);
  return out;
}

const STOP = new Set('the and that this with have from they them then than what when where which while your you our are was were been being just like know really yeah okay gonna wanna there their about into because said says going doing thing things people right well also very much more some only even would could should said dont didnt cant wont aint got get its it\'s im i\'m he she him her his hers we us me my mine who whom how why all any each every one two out off over under again back down here now still too not no yes'.split(/\s+/));
/** Transcript lines with their source times, about one per sentence or 8 s. */
function transcriptLines(words, { maxSec = 8 } = {}) {
  const lines = []; let cur = null;
  for (const w of words || []) {
    if (!cur) cur = { s: w.s, e: w.e, text: '' };
    cur.text += (cur.text ? ' ' : '') + String(w.w).trim(); cur.e = w.e;
    if (/[.?!]$/.test(String(w.w).trim()) || cur.e - cur.s >= maxSec) { lines.push(cur); cur = null; }
  }
  if (cur) lines.push(cur);
  return lines.map((l) => ({ s: r3(l.s), e: r3(l.e), text: l.text }));
}
function brollMessages(lines, n, { duration = 0, findings = '' } = {}) {
  const body = lines.map((l) => `[${l.s.toFixed(1)}] ${l.text}`).join('\n').slice(0, 9000);
  return [
    { role: 'system', content: 'You pick B-roll for a talking video. Answer with JSON only: {"shots":[{"at": seconds, "query": "3 to 6 plain words for what is shown", "prompt": "one sentence for a video model: the place or object, light and camera move; no faces, no text"}]}. Pick moments where a picture helps the listener (a place, an object, an action that is named). Plain words, no em dashes.' + (findings ? '\nWhat worked before:\n' + findings : '') },
    { role: 'user', content: `Pick ${n} B-roll moments, at least 6 seconds apart, not in the first 2 seconds${duration ? ` and before ${Math.max(0, Math.floor(duration - 3))} s` : ''}. Transcript with start seconds:\n${body}` },
  ];
}
function parseShots(text, { n = 3, duration = Infinity } = {}) {
  const m = String(text || '').match(/\{[\s\S]*\}/);
  let j = null; try { j = m ? JSON.parse(m[0]) : null; } catch { j = null; }
  const list = Array.isArray(j && j.shots) ? j.shots : [];
  return list.map((x) => ({ at: Number(x && x.at), query: String(x && x.query || '').replace(/[\u2014]/g, ',').trim().slice(0, 80), prompt: String(x && x.prompt || x && x.query || '').replace(/[\u2014]/g, ',').trim().slice(0, 300) }))
    .filter((x) => Number.isFinite(x.at) && x.at >= 0 && x.at < duration && x.query).slice(0, n);
}
/** Without the 27B: spread n moments over the speech and take the longest plain words near each. */
function fallbackShots(words, n, { duration = 0 } = {}) {
  const ws = (words || []).filter((w) => w && w.e > w.s);
  if (!ws.length) return [];
  const D = duration || ws[ws.length - 1].e;
  const out = [];
  for (let i = 0; i < n; i++) {
    const at = D * (i + 1) / (n + 1);
    const near = ws.filter((w) => Math.abs(w.s - at) < 4).map((w) => String(w.w).toLowerCase().replace(/[^a-z]/g, '')).filter((w) => w.length > 3 && !STOP.has(w));
    const pick = [...new Set(near)].sort((a, b) => b.length - a.length).slice(0, 3);
    if (pick.length) out.push({ at: r3(at), query: pick.join(' '), prompt: pick.join(' ') + ', cinematic B-roll, natural light, slow push in' });
  }
  return out;
}
/** Timeline slots for the shots: inside kept speech, not over each other, not at the very start or end. */
function placeShots(shots, placed, { len = 2.6, minGap = 1.0, head = 1.5, total = Infinity } = {}) {
  const out = [];
  for (const sh of [...shots].sort((a, b) => a.at - b.at)) {
    let t = toTimeline(sh.at, placed);
    if (t == null) { const next = placed.find((g) => g.s > sh.at); if (!next) continue; t = next.start; }
    t = Math.max(head, t);
    if (t + len > total - 0.5) continue;
    const last = out[out.length - 1];
    // Too close to the previous shot: slide it later while it still fits.
    if (last && t < last.start + last.len + minGap) t = last.start + last.len + minGap;
    if (t + len > total - 0.5) continue;
    out.push({ ...sh, start: r3(t), len });
  }
  return out;
}

/** The Editor project: speech segments (graded) on Video, B-roll on Overlay, captions in a Clips style. */
function buildProject({ name, source, info, segs, grade = null, shots = [], words = [], styleId = 'hormozi-education', loudness = -14, now = Date.now() }) {
  const portrait = info.h > info.w, square = info.h === info.w;
  const dims = square ? { width: 1080, height: 1080 } : portrait ? { width: 1080, height: 1920 } : { width: 1920, height: 1080 };
  const placed = onTimeline(segs);
  const id36 = now.toString(36);
  const items = placed.map((g, i) => ({ id: `raw-${id36}-v${i}`, track: 'v1', source, label: `${path.basename(source)} ${g.s.toFixed(1)}-${g.e.toFixed(1)} s`, start: g.start, inSec: g.s, outSec: g.e, srcDur: info.duration || null, hasAudio: info.audio !== false, ...(grade ? { grade } : {}) }));
  for (const [i, sh] of shots.filter((x) => x.file).entries()) {
    items.push({ id: `raw-${id36}-b${i}`, track: 'v2', source: sh.file, label: `B-roll (${sh.from === 'generated' ? 'made locally' : 'your media'}): ${sh.query}`, start: sh.start, inSec: 0, outSec: r3(Math.min(sh.len, sh.srcDur || sh.len)), srcDur: sh.srcDur || sh.len, hasAudio: false, muted: true });
  }
  const project = { v: 2, id: 'edp-raw-' + id36, name: String(name || 'Raw edit').slice(0, 120), ts: now, ...dims, fps: Math.min(60, Math.round(info.fps) || 30), loudness, preset: null, items, texts: [] };
  const capWords = G.captionWords(G.migrate(project), { [source]: words });
  project.captions = { enabled: capWords.length > 0, styleId, words: capWords };
  return project;
}

// Adult words: renders made for other projects must never land in an edit as B-roll.
const ADULT = /\b(nsfw|nude|naked|nudity|tits?|boobs?|breasts?|pussy|nipples?|porn\w*|sex|sexy|hentai|lingerie|topless|erotic\w*|explicit|fetish|bdsm|onlyfans|xxx|cum|dick|cock|penis|vagina|ass)\b/i;
const tokensOf = (q) => String(q || '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !STOP.has(w)).length || 1;

// ---------- runtime ----------

function runProc(exe, args, { signal = null, binary = false } = {}) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) { reject(Object.assign(new Error('Cancelled.'), { cancelled: true })); return; }
    const child = spawn(exe, args, { windowsHide: true });
    const out = []; let err = '';
    const onAbort = () => { try { child.kill(); } catch { /* gone */ } };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', (d) => out.push(d)); child.stderr.on('data', (d) => { err += d; if (err.length > 400000) err = err.slice(-200000); });
    child.on('error', reject);
    child.on('close', (code) => { if (signal) signal.removeEventListener('abort', onAbort); if (signal && signal.aborted) return reject(Object.assign(new Error('Cancelled.'), { cancelled: true })); code === 0 ? resolve({ stdout: binary ? Buffer.concat(out) : Buffer.concat(out).toString('utf8'), stderr: err }) : reject(new Error(`${path.basename(exe)} exited ${code}: ${err.slice(-400)}`)); });
  });
}

/** ffmpeg args that turn a found file (video or still) into a muted B-roll clip exactly the canvas size. */
function shotArgs({ file, kind, W, H, len, at = null, out, fps = 30 }) {
  const fill = `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1`;
  if (kind === 'image') {
    const frames = Math.round(len * fps);
    // A slow push-in on the still (zoompan works on a pre-scaled frame to stay smooth).
    return ['-hide_banner', '-nostdin', '-y', '-loop', '1', '-t', String(len), '-i', file, '-vf', `scale=${W * 2}:${H * 2}:force_original_aspect_ratio=increase,crop=${W * 2}:${H * 2},zoompan=z='min(1.0+0.0009*on,1.12)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${W}x${H}:fps=${fps},setsar=1,format=yuv420p`, '-frames:v', String(frames), '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', out];
  }
  return ['-hide_banner', '-nostdin', '-y', ...(at != null ? ['-ss', String(at)] : []), '-t', String(len), '-i', file, '-vf', `${fill},fps=${fps},format=yuv420p`, '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', out];
}

/**
 * deps: { analyse(file) -> { words }, probe(file) -> info, storeProject(p) -> clean, exportRun(project, opts, ctx),
 *         ffmpeg, cacheDir, siq ({ call(op, args) }), chat(messages, opts) -> { text }, comfy (createComfyClient),
 *         llmGuard ({ freeFor(mb), restore() }) | null, vramFree() -> MB | null, gpuWaitMs, pollMs, sleep }
 */
function createRawEdit(deps) {
  const { ffmpeg = 'ffmpeg', cacheDir, siq = null, chat = null, comfy = null, llmGuard = null, vramFree = null, gpuWaitMs = 20 * 60000, pollMs = 10000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), needMb = 22000, stillModel = null } = deps;
  const dir = (n) => { const d = path.join(cacheDir, n); fs.mkdirSync(d, { recursive: true }); return d; };

  async function listen(file) {
    const a = await deps.analyse(file);
    const words = ((a && a.words) || []).map((w) => ({ w: String(w.w || w.word || '').trim(), s: r3(w.s != null ? w.s : w.start), e: r3(w.e != null ? w.e : w.end) })).filter((w) => w.w && w.e > w.s);
    return { words, engine: (a && a.asr && (a.asr.engine || a.asr.requested)) || (a && a.engine) || null };
  }
  async function measure(file, segs, { signal } = {}) {
    const picks = segs.length ? [0.2, 0.4, 0.6, 0.8, 0.95].map((f) => { const g = segs[Math.min(segs.length - 1, Math.floor(f * segs.length))]; return r3((g.s + g.e) / 2); }) : [1];
    const stats = [];
    for (const at of picks) {
      const r = await runProc(ffmpeg, ['-hide_banner', '-nostdin', '-ss', String(at), '-i', file, '-frames:v', '1', '-vf', 'scale=480:-2,signalstats,metadata=print', '-f', 'null', '-'], { signal });
      stats.push(...parseSignalstats(r.stderr));
    }
    return stats;
  }
  async function pickShots(words, n, duration) {
    const lines = transcriptLines(words);
    if (chat) {
      try {
        const r = await chat(brollMessages(lines, n, { duration }), { maxTokens: 700, temperature: 0.4 });
        const shots = parseShots(r && r.text, { n, duration });
        if (shots.length) return { shots, by: 'local chat model' };
      } catch { /* fall back */ }
    }
    return { shots: fallbackShots(words, n, { duration }), by: 'transcript words' };
  }
  /** The owner's own media first (Studio IQ B-roll search over his renders). A hit needs two matched words and
   *  60%, and adult renders never land in an edit (caption or file name). Returns { hit | null, error? }. */
  async function searchOwn(shot, { exclude = [], minScore = 60, minWords = 2 } = {}) {
    if (!siq) return { hit: null, error: 'YouTube research is not available' };
    let r; try { r = await siq.call('broll', { q: shot.query, limit: 12 }); } catch (e) { return { hit: null, error: e.message }; }
    if (!r || r.ok === false) return { hit: null, error: (r && r.error) || 'YouTube research did not answer' };
    const ex = new Set(exclude.map((f) => path.resolve(f).toLowerCase()));
    const hits = (r.hits || []).filter((h) => h && h.file && h.score >= minScore && (Array.isArray(h.hits) ? h.hits.length >= Math.min(minWords, tokensOf(shot.query)) : true)
      && !ex.has(path.resolve(h.file).toLowerCase()) && !ADULT.test(String(h.caption || '') + ' ' + path.basename(h.file)) && fs.existsSync(h.file));
    hits.sort((a, b) => b.score - a.score || (a.kind === 'video' ? -1 : 1));
    return { hit: hits[0] ? { file: hits[0].file, kind: hits[0].kind, score: hits[0].score, words: hits[0].hits || [], caption: String(hits[0].caption || '').slice(0, 160) } : null, searched: (r.hits || []).length, library: r.library || null };
  }
  async function findOwn(shot, opts) { return (await searchOwn(shot, opts)).hit; }
  async function prepare(found, W, H, len, { signal } = {}) {
    let at = null;
    if (found.kind === 'video') { try { const info = deps.probe(found.file); at = info.duration > len + 0.5 ? r3((info.duration - len) / 2) : 0; } catch { at = 0; } }
    const out = path.join(dir('raw-edit-broll'), sha([found.file, W, H, len, at].join('|')).slice(0, 20) + '.mp4');
    if (!fs.existsSync(out)) { const part = out.replace(/\.mp4$/, '.part.mp4'); await runProc(ffmpeg, shotArgs({ file: found.file, kind: found.kind, W, H, len, at, out: part }), { signal }); fs.renameSync(part, out); }
    return out;
  }
  /** Wait for an empty ComfyUI queue (never cancels anyone), up to gpuWaitMs. */
  async function waitQueue(signal, onWait) {
    const until = Date.now() + gpuWaitMs;
    for (;;) {
      if (signal && signal.aborted) throw Object.assign(new Error('Cancelled.'), { cancelled: true });
      const q = await comfy.queue();
      if (!q.running.length && !q.pending.length) return { ok: true };
      if (Date.now() >= until) return { ok: false, reason: `ComfyUI stayed busy (${q.running.length} running, ${q.pending.length} waiting)` };
      onWait(`ComfyUI is busy (${q.running.length} running, ${q.pending.length} waiting). Waiting for an empty queue.`);
      await sleep(pollMs);
    }
  }
  /** One local shot: a still (a realistic model on this PC, still-model.cjs) then Wan 2.2 i2v with the still as first and last frame. */
  // A guarded unload is held across all shots of one run (restore() once at the end), so the 27B is not
  // reloaded between shots and never loads while Wan 2.2 is on the card.
  let heldUnload = false;
  async function restoreLlm() {
    if (!heldUnload || !llmGuard || !llmGuard.restore) return null;
    heldUnload = false;
    try { return await llmGuard.restore(); } catch (e) { return { error: e.message }; }
  }
  async function generate(shot, W, H, { signal, onWait = () => {}, holdUnload = false } = {}) {
    if (!comfy) return { ok: false, reason: 'ComfyUI is not available' };
    const q = await waitQueue(signal, onWait);
    if (!q.ok) return q;
    const free0 = vramFree ? await vramFree() : null;
    if (free0 != null && free0 < needMb) {
      if (!llmGuard) return { ok: false, reason: `only ${free0} MB of VRAM free (needs ${needMb}) and no guarded unload here` };
      const g = await llmGuard.freeFor(needMb, { signal });
      if (g.unloaded) heldUnload = true;
      if (!(g.freeMb >= needMb)) return { ok: false, reason: `only ${g.freeMb} MB of VRAM free after the guarded unload (${g.reason || 'busy'})` };
    }
    try {
      const OS = require('./media-kit.cjs');
      const portrait = H > W;
      const [sw, sh] = portrait ? [512, 912] : [912, 512];
      const tag = 'RawEdit/' + Date.now().toString(36);
      const ckpt = stillModel || require('./still-model.cjs').pickStillFile(comfy.checkpoints ? await comfy.checkpoints().catch(() => []) : []);
      if (!ckpt) return { ok: false, reason: 'no realistic picture model (SD 1.5 or SDXL) is on this PC, get one in Models' };
      const p1 = await comfy.submit(OS.WF.stills({ ckpt, prompt: shot.prompt + ', photographic, no people, no text', width: sw, height: sh, batch: 1, steps: 28, prefix: tag + '/still' }));
      const o1 = await comfy.wait(p1, { isCancelled: () => !!(signal && signal.aborted) });
      const still = comfy.files(o1).find((f) => /\.(png|jpe?g)$/i.test(f));
      if (!still) return { ok: false, reason: 'the still did not render' };
      const name = await comfy.upload(still);
      const [vw, vh] = portrait ? [480, 832] : [832, 480];
      const p2 = await comfy.submit(OS.WF.wan22Flf({ image: name, width: vw, height: vh, length: 49, prompt: shot.prompt, prefix: tag + '/shot' }));
      const o2 = await comfy.wait(p2, { isCancelled: () => !!(signal && signal.aborted) });
      const file = comfy.files(o2).find((f) => /\.(mp4|webm|mov)$/i.test(f));
      return file ? { ok: true, file, still } : { ok: false, reason: 'Wan 2.2 finished without a video' };
    } finally {
      if (!holdUnload) await restoreLlm();
    }
  }
  return { listen, measure, pickShots, findOwn, searchOwn, prepare, generate, waitQueue, restoreLlm };
}

/** Free VRAM in MiB from nvidia-smi, or null when it cannot be read. */
function nvidiaFreeMb(bin = 'nvidia-smi') {
  try { const r = require('node:child_process').spawnSync(bin, ['--query-gpu=memory.free', '--format=csv,noheader,nounits'], { encoding: 'utf8', timeout: 15000, windowsHide: true }); const v = Number(String(r.stdout || '').trim().split(/\r?\n/)[0]); return Number.isFinite(v) ? v : null; } catch { return null; }
}
/** The guarded LLM unload (llm-guard.cjs, a port of the NEXORA supervisor) when it is installed here. */
function defaultLlmGuard() {
  try { return require('./llm-guard.cjs').createSharedGuard({ vramFree: async () => nvidiaFreeMb() }); } catch { return null; }
}

// The Editor registers its store and render path here when it starts (editor-ipc), so recipes can land
// projects in the same store without a second copy of the sanitizer.
let hooks = null;
function setEditorHooks(h) { hooks = h || null; }
function editorHooks() { return hooks; }

module.exports = { ADULT, setEditorHooks, editorHooks, nvidiaFreeMb, defaultLlmGuard, keepSegments, onTimeline, toTimeline, cutStats, gradeFrom, parseSignalstats, transcriptLines, brollMessages, parseShots, fallbackShots, placeShots, buildProject, shotArgs, createRawEdit, runProc };
