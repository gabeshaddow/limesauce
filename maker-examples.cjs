'use strict';
// Small example clips from a model maker's own page, for cards that would otherwise show no preview.
// Each clip is the maker's published sample, fetched from their repository at a pinned revision,
// cut to a few seconds at 480p with no sound so it costs little disk, and always labelled with
// where it came from. Nothing is generated or invented here.

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { pathToFileURL } = require('url');

const MINIMAX = { repo: 'MiniMaxAI/MiniMax-H3', rev: '12253298adb81e36757eabebb81d2ba1c0cc70cc', page: 'https://huggingface.co/MiniMaxAI/MiniMax-H3' };
const EXAMPLES = Object.freeze({
  'minimax-h3-t2va': { ...MINIMAX, file: 'assets/t2va.mp4', label: "MiniMax H3 sample from MiniMax's model page (text to video)" },
  'minimax-h3-ref2va': { ...MINIMAX, file: 'assets/ref2va.mp4', label: "MiniMax H3 sample from MiniMax's model page (reference to video, the base this effect runs on)" },
});

function createMakerExamples({ dir, ffmpeg, fetchImpl = fetch, run = execFile }) {
  const jobs = new Map();
  const out = (id) => path.join(dir, id + '.mp4');

  /** The small clip if it is here; otherwise starts fetching it once and says so. */
  function get(id) {
    const ex = EXAMPLES[id];
    if (!ex) return { ok: false, error: 'Unknown example.' };
    const f = out(id);
    if (fs.existsSync(f) && fs.statSync(f).size > 0) return { ok: true, url: pathToFileURL(f).href, label: ex.label, page: ex.page };
    if (!jobs.has(id)) jobs.set(id, fetchOne(id, ex).catch(e => ({ error: String(e.message || e) })).finally(() => jobs.delete(id)));
    return { ok: false, pending: true, label: ex.label, page: ex.page };
  }

  async function fetchOne(id, ex) {
    fs.mkdirSync(dir, { recursive: true });
    const r = await fetchImpl(`https://huggingface.co/${ex.repo}/resolve/${ex.rev}/${ex.file}`, { signal: AbortSignal.timeout(120000) });
    if (!r.ok) throw new Error('The model page said ' + r.status);
    const raw = path.join(dir, id + '.source.mp4'), tmp = path.join(dir, id + '.part.mp4');
    fs.writeFileSync(raw, Buffer.from(await r.arrayBuffer()));
    await new Promise((resolve, reject) => run(ffmpeg, ['-y', '-v', 'error', '-i', raw, '-t', '6', '-vf', 'scale=480:-2', '-an', '-c:v', 'libx264', '-crf', '30', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', tmp], { windowsHide: true, timeout: 120000 }, (err) => err ? reject(err) : resolve()));
    fs.renameSync(tmp, out(id));
    fs.rmSync(raw, { force: true });
    return { ok: true };
  }

  /** Waits for a fetch already in flight (tests and the first card that asked). */
  async function ready(id) { const j = jobs.get(id); if (j) await j; return get(id); }

  return { get, ready };
}

module.exports = { createMakerExamples, EXAMPLES };
