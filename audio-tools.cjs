// audio-tools: LimeSauce's own open-source fallbacks for the free Xport cards in Create > Music.
// ffmpeg only: convert between common formats and trim a range. Results land in the Library.
// (Stem splitting, noise removal and key/BPM need extra Python packages; not here yet.)
'use strict';
const { safeStem, timeName } = require('./safe-stem.cjs');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const AUDIO = /\.(mp3|wav|flac|m4a|aac|ogg|opus|aiff?|mp4|mov|mkv|webm)$/i;
const FORMATS = { mp3: ['-c:a', 'libmp3lame', '-q:a', '2'], wav: ['-c:a', 'pcm_s16le'], flac: ['-c:a', 'flac'], m4a: ['-c:a', 'aac', '-b:a', '256k'], ogg: ['-c:a', 'libvorbis', '-q:a', '6'] };

const stamp = timeName;
const base = (f) => safeStem(path.basename(f).replace(/\.[^.]+$/, ''), 'audio');

/** Exact ffmpeg arguments for a convert or trim. Video inputs keep only the audio. */
function buildArgs(op, file, out, o = {}) {
  const fmt = FORMATS[o.format] ? o.format : 'mp3';
  if (op === 'convert') return ['-y', '-i', file, '-vn', ...FORMATS[fmt], out];
  const start = Math.max(0, Number(o.start) || 0);
  // No end given: cut from the start second to the end of the file.
  if (o.end == null || o.end === '') { if (!(start > 0)) throw new Error('Give a start or an end.'); return ['-y', '-ss', String(start), '-i', file, '-vn', ...FORMATS[fmt], out]; }
  const end = Number(o.end);
  if (!(end > start)) throw new Error('The end must be after the start.');
  return ['-y', '-ss', String(start), '-to', String(end), '-i', file, '-vn', ...FORMATS[fmt], out];
}

function createAudioTools({ ffmpeg, outDir, assets = null, run = null }) {
  let busy = false;
  const exec = run || ((bin, args, signal) => new Promise((resolve) => {
    const p = spawn(bin, args, { windowsHide: true });
    if (signal) signal.addEventListener('abort', () => { try { p.kill(); } catch { /* it had just ended */ } }, { once: true });
    let err = ''; p.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
    p.on('error', (e) => resolve({ code: -1, err: e.message }));
    p.on('close', (code) => resolve({ code, err }));
  }));
  return {
    outDir,
    available: () => !!ffmpeg && fs.existsSync(ffmpeg),
    formats: Object.keys(FORMATS),
    async run(op, input, opts = {}) {
      if (op !== 'convert' && op !== 'trim') return { ok: false, error: 'Unknown tool.' };
      const file = path.resolve(String(input || ''));
      if (!AUDIO.test(file) || !fs.existsSync(file)) return { ok: false, error: 'Pick an audio or video file on this PC.' };
      if (!ffmpeg || !fs.existsSync(ffmpeg)) return { ok: false, error: 'ffmpeg is missing, so this tool cannot run yet.' };
      if (busy) return { ok: false, error: 'Another audio job is running. Try again when it is done.' };
      busy = true;
      try {
        const fmt = FORMATS[opts.format] ? opts.format : 'mp3';
        fs.mkdirSync(outDir, { recursive: true });
        const out = path.join(outDir, `${base(file)} ${op === 'trim' ? 'trim' : 'convert'} ${stamp()}.${fmt}`);
        let args; try { args = buildArgs(op, file, out, { ...opts, format: fmt }); } catch (e) { return { ok: false, error: e.message }; }
        const r = await exec(ffmpeg, args, opts.signal);
        if (opts.signal && opts.signal.aborted) { try { fs.rmSync(out, { force: true }); } catch { /* still open, left behind */ } return { ok: false, cancelled: true, error: 'Stopped.' }; }
        if (r.code !== 0 || !fs.existsSync(out)) return { ok: false, error: 'ffmpeg could not finish' + (r.err ? ': ' + r.err.trim().split('\n').pop() : '.') };
        const asset = assets && assets.add ? assets.add(out, { origin: 'Music', title: path.basename(out) }) : null;
        return { ok: true, file: out, bytes: fs.statSync(out).size, assetId: asset ? asset.id : null };
      } finally { busy = false; }
    },
  };
}

module.exports = { createAudioTools, buildArgs, FORMATS };
