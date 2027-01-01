'use strict';
// The LaMa model "Remove text" needs (big-lama.pt, Apache-2.0), fetched only when its button is pressed. Address, size and
// SHA-256 are fixed here; the download is the one of Get helpers, so a stopped one carries on and a wrong file is thrown away.
const fs = require('node:fs');
const path = require('node:path');
const { createFetcher, freeOn, move, plain } = require('./helpers.cjs');

const FILE = {
  id: 'big-lama', bytes: 205803670, sha256: '7ba7aa7ac37a4d41fdbbeba3a2af7ead18058552997e3a3cd1a3b2210c9e6b4c',
  url: 'https://huggingface.co/fashn-ai/LaMa/resolve/da55aaf971ce271b42eddca79831e0f646c7711e/big-lama.pt',
};

/** dest = the full place of big-lama.pt; python = ComfyUI's own Python, which runs it. */
function createTextModel({ dest, python, file = FILE, ...net }) {
  const dir = path.dirname(dest);
  const fetcher = createFetcher({ parts: () => dir, who: 'remove text', ...net });
  let job = null, aborter = null;
  const ready = () => fs.existsSync(dest);
  const engine = () => fs.existsSync(python);
  const status = () => ({ ok: true, ready: ready(), engine: engine(), total: file.bytes, got: job ? job.got : fetcher.partBytes(file), state: job ? job.state : 'idle', error: job ? job.error : '' });
  async function work(signal) {
    const left = file.bytes - fetcher.partBytes(file), free = freeOn(dir);
    if (free != null && free < left + 50e6) throw plain('This needs 200 MB of free space on the drive ComfyUI is on.');
    const part = await fetcher.fetchFile(file, (n) => { job.got = n; }, () => { job.state = 'checking'; }, signal);
    await move(part, dest);
  }
  function get() {
    if (ready()) return status();
    if (!engine()) return { ...status(), ok: false, error: 'Set up ComfyUI first. This tool runs on it.' };
    if (aborter) return status();
    const ac = aborter = new AbortController();
    job = { state: 'loading', got: 0, error: '' };
    work(ac.signal).then(() => { job = null; }, (e) => { job = ac.signal.aborted ? null : { ...job, state: 'failed', error: e.plain ? e.message : 'The download did not work: ' + e.message }; }).finally(() => { aborter = null; });
    return status();
  }
  const stop = () => { if (aborter) aborter.abort(); return { ok: true }; };
  return { status, get, stop, ready, engine };
}
module.exports = { createTextModel, FILE };
