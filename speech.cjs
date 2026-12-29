'use strict';
// Listening: one way in for everything that needs the words of a video or song with a time for each word
// (Clips, captions in the Editor, lyrics, scripts). The engine that is already on this PC (WhisperX or
// faster-whisper through scripts/clipper/transcribe.py) is used when it is there; otherwise the word listener
// fetched by Get helpers (whisper.cpp, helpers.cjs). Both run as outside programs and answer in one shape:
//   { ok, duration, words: [{ w, s, e, p }], segments: [{ start, end, text }], loud: { hop, db }, info, seconds }
// Nothing is uploaded.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { needReply } = require('./helpers.cjs');

const SR = 16000;
const r3 = (n) => Math.round(n * 1000) / 1000;
const has = (f) => { try { return !!f && fs.existsSync(f); } catch { return false; } };

// ---------- whisper.cpp's answer ----------

/** A timestamp mark or another token that is not text. */
const special = (t) => /^\[_[A-Z]+_?\d*\]?$|^<\|.*\|>$/.test(t.trim());
/** "[Music]", "(applause)", "*sighs*" and note signs are sounds, not words. */
const soundOnly = (t) => /^\s*([\[(*\u266a\u266b][^\])*]*[\])*\u266a\u266b]?\s*)+$/.test(t) || !/[\p{L}\p{N}]/u.test(t);

/** Below this a stretch of the sound is a pause. fine = how loud each hundredth of a second is. -Infinity when talk does not stand out (music underneath). */
function quietLine(fine) {
  if (!fine || fine.length < 50) return -Infinity;
  const all = Float32Array.from(fine).sort(), lo = all[Math.floor(all.length * 0.08)], hi = all[Math.floor(all.length * 0.85)];
  return hi - lo >= 12 ? lo + (hi - lo) * 0.3 : -Infinity;
}
/** The last pause of 0.12 s or longer between two times: [start, end] in seconds, or null. */
function pauseIn(fine, line, from, to) {
  if (line === -Infinity) return null;
  let best = null, s = -1;
  const a = Math.max(0, Math.round(from * 100)), b = Math.round(to * 100);
  for (let i = a; i <= b; i++) {
    const quiet = i < fine.length && fine[i] < line;
    if (quiet && s < 0) s = i;
    if ((!quiet || i === b) && s >= 0) { const e = quiet ? i + 1 : i; if (e - s >= 12) best = [s / 100, e / 100]; s = -1; }
  }
  return best;
}

/**
 * The words in whisper.cpp's full JSON. A piece that starts with a space starts a word; the pieces after it belong to it.
 * The time the model gives a piece (t_dtw, hundredths of a second) is where that piece ENDS. So a word starts where the
 * word before it ended, or, after a pause, where the sound comes back (fine, from readLoud). Checked against a voice whose
 * word times are known: the middle miss went from 0.17 s late to 0.03 s. Without t_dtw a piece's own estimate is used.
 */
function parseWhisper(json, duration = Infinity, fine = null) {
  const words = [], segments = [];
  for (const seg of (json && json.transcription) || []) {
    const from = Number(seg.offsets && seg.offsets.from) / 1000, to = Number(seg.offsets && seg.offsets.to) / 1000;
    if (!(to >= from) || from >= duration || soundOnly(String(seg.text || ''))) continue;
    segments.push({ start: r3(from), end: r3(Math.min(to, duration)), text: String(seg.text).trim() });
    const list = [];
    let hush = false; // inside a "[...]" or "(...)" that shares a line with real words
    for (const tok of seg.tokens || []) {
      const text = String(tok.text || '');
      if (!text || special(text)) continue;
      if (/^\s*[\[(]/.test(text)) hush = true;
      if (hush) { if (/[\])]\s*$/.test(text)) hush = false; continue; }
      const dtw = Number(tok.t_dtw) >= 0 ? Number(tok.t_dtw) / 100 : NaN;
      const known = Number.isFinite(dtw) && dtw >= from - 1 && dtw <= to + 1;
      const est = tok.offsets ? Number(tok.offsets.from) / 1000 : from, end = known ? dtw : tok.offsets ? Number(tok.offsets.to) / 1000 : to;
      const last = list[list.length - 1];
      // Text without spaces (Chinese, Japanese) comes as one word per piece, which is how captions show it too.
      const glued = last && !/^\s/.test(text) && !/^[\u3040-\u30ff\u3400-\u9fff]/.test(text);
      if (glued) { last.w += text; last.ps.push(Number(tok.p) || 0); last.tail = end; } else list.push({ w: text.trim(), first: end, est: known ? null : est, ps: [Number(tok.p) || 0], tail: end });
    }
    for (const w of list) if (/[\p{L}\p{N}]/u.test(w.w)) words.push({ ...w, segEnd: to });
  }
  const line = quietLine(fine), out = [];
  // The last word before a pause is often said to end somewhere in that pause. It ended where the sound went away.
  const settle = (t, from) => { const p = pauseIn(fine, line, from, t); return p && p[1] >= t && p[0] > from + 0.1 ? p[0] : t; };
  for (let i = 0; i < words.length; i++) {
    const w = words[i], prev = words[i - 1];
    let s = w.est;
    if (s == null) { const at = prev ? prev.tail : Math.max(0, w.first - 3); w.first = settle(w.first, at); w.tail = Math.max(w.first, settle(w.tail, w.first - 0.2)); }
    if (s == null) {
      const pause = pauseIn(fine, line, prev ? prev.tail - 0.08 : Math.max(0, w.first - 3), w.first);
      if (pause && pause[1] < w.first + 0.02) { s = pause[1] - 0.01; w.after = pause[0]; }
      else s = prev ? Math.min(w.first, Math.max(prev.tail + 0.04, w.first - 0.7)) : Math.max(0, w.first - 0.25);
    }
    w.s = Math.max(prev ? prev.s + 0.02 : 0, s);
  }
  for (let i = 0; i < words.length && words[i].s < duration; i++) {
    const w = words[i], next = words[i + 1];
    // Up to the next word when it follows at once. Before a pause a word ends where it was heard to end.
    let e = next ? Math.max(next.s, w.s + 0.02) : w.segEnd;
    if (!next || e - w.tail > 0.3) e = Math.min(e, Math.max(next && next.after > w.s ? next.after + 0.03 : w.tail + 0.08, w.s + 0.12));
    e = Math.min(e, w.s + 2.5, duration);
    out.push({ w: w.w, s: r3(w.s), e: r3(Math.max(e, w.s + 0.04)), p: Math.round(1000 * w.ps.reduce((x, y) => x + y, 0) / w.ps.length) / 1000 });
  }
  for (let i = 0; i + 1 < out.length; i++) if (out[i].e > out[i + 1].s) out[i].e = Math.max(r3(out[i].s + 0.01), out[i + 1].s);
  return { words: out, segments };
}

/** How far whisper.cpp is, from one line it prints: a finished stretch of the sound, or its own percent. 0 to 1, or null. */
function whisperProgress(line, duration) {
  const seg = /-->\s*(\d+):(\d\d):(\d\d)[.,](\d+)\]/.exec(line);
  if (seg && duration > 0) return Math.min(1, (Number(seg[1]) * 3600 + Number(seg[2]) * 60 + Number(seg[3]) + Number('0.' + seg[4])) / duration);
  const pc = /progress\s*=\s*(\d+)%/.exec(line);
  return pc ? Math.min(1, Number(pc[1]) / 100) : null;
}

/** The arguments. Paths are relative to the folder it runs in, so a user name with accents never reaches the program. */
function whisperArgs({ model, wav, out, dtw, language = null, threads = 4 }) {
  // -ojf: the full JSON. -dtw: real word times (needs -nfa). -mc 0: no text carried over, which stops it repeating a line for ever. -sns: words only.
  return ['-m', model, '-f', wav, '-of', out, '-ojf', '-dtw', dtw, '-nfa', '-mc', '0', '-sns', '-pp', '-l', /^[a-z]{2,3}$/.test(language || '') ? language : 'auto', '-t', String(threads)];
}

// ---------- the sound ----------

/** Length and how loud each half second is, read from a 16 kHz mono 16-bit wav (same sums as scripts/clipper/transcribe.py). fine: the same for each hundredth of a second. */
async function readLoud(wav, hop = 0.5) {
  const fh = await fs.promises.open(wav, 'r');
  try {
    const head = Buffer.alloc(4096);
    const { bytesRead } = await fh.read(head, 0, 4096, 0);
    let at = 12;
    if (head.toString('latin1', 0, 4) !== 'RIFF') throw new Error('not a wav file');
    while (at + 8 <= bytesRead && head.toString('latin1', at, at + 4) !== 'data') at += 8 + head.readUInt32LE(at + 4) + (head.readUInt32LE(at + 4) & 1);
    if (at + 8 > bytesRead) throw new Error('no sound in the wav file');
    const start = at + 8, end = (await fh.stat()).size;
    const step = Math.round(SR * hop) * 2, buf = Buffer.alloc(step * 128);
    const db = [], fine = [], bit = SR / 100;
    for (let pos = start; pos < end;) {
      const { bytesRead: n } = await fh.read(buf, 0, buf.length, pos);
      if (!n) break;
      for (let i = 0; i + 1 < n; i += step) {
        let sum = 0, c = 0, part = 0;
        for (let k = i; k + 1 < Math.min(n, i + step); k += 2) {
          const v = buf.readInt16LE(k) / 32768; sum += v * v; part += v * v; c++;
          if (c % bit === 0) { fine.push(part > 1e-9 ? Math.round(100 * Math.log10(part / bit)) / 10 : -90); part = 0; }
        }
        const rms = Math.sqrt(sum / Math.max(1, c));
        db.push(rms > 1e-6 ? Math.round(200 * Math.log10(rms)) / 10 : -90);
      }
      pos += n;
    }
    return { duration: Math.max(0, end - start) / 2 / SR, loud: { hop, db }, fine };
  } finally { await fh.close(); }
}

const wavArgs = (input, output) => ['-hide_banner', '-nostdin', '-y', '-v', 'error', '-i', input, '-vn', '-map', '0:a:0', '-ac', '1', '-ar', String(SR), '-c:a', 'pcm_s16le', output];

function createSpeech({ python = null, script = path.join(__dirname, 'scripts', 'clipper', 'transcribe.py'), ffmpeg = null, helpers = null, workRoot = os.tmpdir(), engine = process.env.CC_CAPTIONS_ENGINE || 'auto', spawnFn = spawn, log = () => {}, threads = Math.max(2, Math.min(8, Math.floor(os.cpus().length / 2))) } = {}) {
  /** Which engine will do the listening: 'pc', 'app' (fetched) or null. */
  const from = () => (has(python) && has(script) ? 'pc' : helpers && helpers.whisper() ? 'app' : null);
  const status = () => { const f = from(); return { ready: !!f, from: f, engine: f === 'pc' ? engine : f === 'app' ? 'whisper.cpp' : null }; };

  /** Run a program, hand over its lines, stop it when asked. Never rejects. */
  function run(bin, args, { cwd, env, onLine = () => {}, hold = null, signal = null } = {}) {
    return new Promise((resolve) => {
      let child, err = '', done = false;
      const end = (code) => { if (done) return; done = true; if (signal) signal.removeEventListener('abort', kill); resolve({ code, err }); };
      const kill = () => { try { child.kill(); } catch { /* gone */ } };
      try { child = spawnFn(bin, args, { cwd, env, windowsHide: true }); } catch (e) { err = e.message; return end(-1); }
      if (hold) hold(child);
      if (signal) { if (signal.aborted) kill(); else signal.addEventListener('abort', kill, { once: true }); }
      try { if (child.pid) os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* keeps its normal place in line */ }
      const lines = (stream, keep) => { let rest = ''; stream.on('data', (d) => { const t = d.toString('utf8'); if (keep) err = (err + t).slice(-6000); rest += t; const all = rest.split(/\r?\n/); rest = all.pop(); for (const l of all) onLine(l); }); };
      if (child.stdout) lines(child.stdout, false);
      if (child.stderr) lines(child.stderr, true);
      child.on('error', (e) => { err = e.message; end(-1); });
      child.on('close', (code) => end(code));
    });
  }

  /**
   * Listen to a 16 kHz mono wav (hear() makes one from any file). onProgress({ p, words, left }), p from 0 to 1.
   * hold(child) gets the program so the caller can stop it; signal does the same.
   */
  async function hearWav(wav, { onProgress = () => {}, hold = null, signal = null, language = null } = {}) {
    const kind = from();
    if (!kind) return needReply('speech');
    const t0 = Date.now();
    const tell = (p, words) => onProgress({ p, words, left: p > 0.02 && p < 1 ? Math.round((Date.now() - t0) / 1000 * (1 - p) / p) : null });
    const tmp = fs.mkdtempSync(path.join(kind === 'app' ? (fs.mkdirSync(path.join(helpers.root, '.work'), { recursive: true }), path.join(helpers.root, '.work')) : workRoot, 'listen-'));
    const cut = () => !!(signal && signal.aborted);
    try {
      if (kind === 'pc') {
        const out = path.join(tmp, 'words.json');
        let said = '';
        const r = await run(python, [script, wav, '--out', out, '--engine', engine], { cwd: tmp, hold, signal, env: { ...process.env, ...(ffmpeg ? { FFMPEG_DIR: path.dirname(ffmpeg) } : {}), PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' },
          onLine: (l) => { if (!l.startsWith('@@')) return; let m; try { m = JSON.parse(l.slice(2)); } catch { return; } if (m.error) said = String(m.error); else if (typeof m.p === 'number') tell(m.p, m.words); } });
        if (cut()) return { ok: false, cancelled: true, error: 'Stopped.' };
        if (r.code !== 0 || !has(out)) { log('listen: ' + (said || r.err.slice(-600))); return { ok: false, error: 'The words could not be written down. Try again in a moment.' }; }
        const j = JSON.parse(fs.readFileSync(out, 'utf8'));
        return { ok: true, duration: j.duration, words: j.words || [], segments: linesOf(j.words || []), loud: j.loud, info: j.info || {}, pieces: j.pieces || 1, seconds: j.seconds };
      }
      const w = helpers.whisper();
      const { duration, loud, fine } = await readLoud(wav);
      const home = path.dirname(w.model.file), rel = (f) => path.relative(home, f);
      const sound = path.join(tmp, 'sound.wav');
      try { fs.linkSync(wav, sound); } catch { await fs.promises.copyFile(wav, sound); }
      let far = 0, heard = 0;
      const r = await run(w.exe, whisperArgs({ model: path.basename(w.model.file), wav: rel(sound), out: rel(path.join(tmp, 'words')), dtw: w.model.dtw, language, threads }), { cwd: home, hold, signal,
        onLine: (l) => { const p = whisperProgress(l, duration); if (/-->/.test(l)) heard += (l.split(']').slice(1).join(']').match(/\S+/g) || []).length; if (p != null && p > far) { far = p; tell(Math.min(0.99, p), heard); } } });
      if (cut()) return { ok: false, cancelled: true, error: 'Stopped.' };
      const out = path.join(tmp, 'words.json');
      if (r.code !== 0 || !has(out)) { log('listen: ' + r.code + ' ' + r.err.slice(-600)); return { ok: false, error: 'The word listener stopped before it was done. Try again, or fetch it once more in Get helpers.' }; }
      let j; try { j = JSON.parse(fs.readFileSync(out, 'utf8')); } catch { return { ok: false, error: 'The word listener answered in a way that could not be read. Try again.' }; }
      const got = parseWhisper(j, duration, fine);
      tell(1, got.words.length);
      return { ok: true, duration: r3(duration), ...got, loud, info: { engine: 'whisper.cpp', model: w.model.name, device: 'cpu', language: (j.result && j.result.language) || null }, pieces: 1, seconds: Math.round((Date.now() - t0) / 100) / 10 };
    } catch (e) {
      if (cut()) return { ok: false, cancelled: true, error: 'Stopped.' };
      log('listen: ' + ((e && e.stack) || e));
      return { ok: false, error: 'The words could not be written down. Try again in a moment.' };
    } finally { try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 4, retryDelay: 120 }); } catch { /* cleaned next time */ } }
  }

  /** Listen to any video or sound file. */
  async function hear(file, opts = {}) {
    if (!from()) return needReply('speech');
    if (!has(ffmpeg)) return needReply('ffmpeg');
    if (!has(file)) return { ok: false, error: 'That file is not there any more.' };
    const tmp = fs.mkdtempSync(path.join(workRoot, 'limesauce-listen-'));
    try {
      const wav = path.join(tmp, 'sound.wav');
      const r = await run(ffmpeg, wavArgs(path.resolve(file), wav), { cwd: tmp, hold: opts.hold, signal: opts.signal });
      if (opts.signal && opts.signal.aborted) return { ok: false, cancelled: true, error: 'Stopped.' };
      if (r.code !== 0 || !has(wav)) { log('listen: ' + r.err.slice(-400)); return { ok: false, error: /matches no streams/i.test(r.err) ? 'This file has no sound, so there are no words to write down.' : 'The sound of this file could not be read.' }; }
      return await hearWav(wav, opts);
    } finally { try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 4, retryDelay: 120 }); } catch { /* cleaned next time */ } }
  }
  return { status, ready: () => !!from(), from, hear, hearWav };
}

/** Words into lines: a new line after a pause or the end of a sentence. */
function linesOf(words) {
  const out = [];
  for (const w of words) {
    const last = out[out.length - 1];
    if (last && w.s - last.end < 0.8 && !/[.!?]$/.test(last.text) && last.end - last.start < 12) { last.text += ' ' + w.w; last.end = w.e; } else out.push({ start: w.s, end: w.e, text: w.w });
  }
  return out;
}

/** A song listened to with the fetched word listener, in the shape scripts/lyric-analyze.py prints. It hears words, not beats, so the beat lists are empty. */
function asSong(r) {
  const top = Math.max(-90, ...r.loud.db);
  return { duration: r.duration, tempo: 0, beats: [], downbeats: [], rms: { hop: r.loud.hop, db: r.loud.db.map((d) => Math.round((d - top) * 10) / 10) }, words: r.words, whisper: { engine: r.info.engine, model: r.info.model, device: r.info.device, language: r.info.language, languageProbability: null } };
}

/** Words as a SubRip captions file: short lines that break at the end of a sentence, a pause, 7 words or 42 letters. */
function srtOf(words) {
  const cues = []; let cur = [];
  const shut = () => { if (cur.length) cues.push(cur); cur = []; };
  for (const w of words || []) {
    const t = String(w.w || '').trim(); if (!t) continue;
    if (cur.length && (cur.length >= 7 || cur.map((x) => x.w).join(' ').length + 1 + t.length > 42 || w.s - cur[cur.length - 1].e > 0.6)) shut();
    cur.push({ ...w, w: t });
    if (/[.?!]$/.test(t)) shut();
  }
  shut();
  const at = (s) => { const ms = Math.max(0, Math.round(s * 1000)), p = (n, l = 2) => String(n).padStart(l, '0'); return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`; };
  return cues.map((c, i) => {
    const start = c[0].s, next = cues[i + 1] ? cues[i + 1][0].s : Infinity;
    return `${i + 1}\n${at(start)} --> ${at(Math.max(start + 0.05, Math.min(next, Math.max(c[c.length - 1].e + 0.15, start + 0.3))))}\n${c.map((x) => x.w).join(' ')}\n`;
  }).join('\n');
}

module.exports = { srtOf, createSpeech, parseWhisper, whisperProgress, whisperArgs, readLoud, linesOf, asSong };
