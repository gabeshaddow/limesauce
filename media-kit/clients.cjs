'use strict';
// ComfyUI HTTP client (never cancels) and the child-process runner with a stall watch.
const fs = require('node:fs');
const path = require('node:path');
const childProcess = require('node:child_process');
const { waitForPrompt } = require('../comfy-wait.cjs');
const { watchChild } = require('../stall-watch.cjs');
const { COMFY_CLIENT_ID } = require('./comfy-workflows.cjs');

// ---------- process runner ----------
// No fixed deadline (Leftovers a): a child is stopped only after idleMs with no output and no growth of its
// output file (stall-watch.cjs). A 3-hour export that keeps writing is never killed.
function runProc(exe, args, { cwd, onChild, onLine, capture = false, idleMs = 20 * 60000, files = null } = {}) {
  return new Promise((resolve, reject) => {
    let p;
    try { p = childProcess.spawn(exe, args, { cwd, windowsHide: true, shell: false }); } catch (e) { return reject(e); }
    if (onChild) onChild(p);
    const outBufs = []; let out = '', err = '', buf = '';
    const last = Array.isArray(args) && args.length ? String(args[args.length - 1]) : '';
    const watched = files || (/\.(mp4|mkv|mov|wav|flac|m4a|aac|mp3|png|jpe?g|webm)$/i.test(last) ? [last] : []);
    const w = watchChild(p, { idleMs, files: watched, label: path.basename(String(exe)).replace(/\.exe$/i, '') });
    p.stdout.on('data', (d) => {
      if (capture) { outBufs.push(d); return; }
      out += d; if (out.length > 40000) out = out.slice(-20000);
      if (onLine) { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); try { onLine(l); } catch {} } }
    });
    p.stderr.on('data', (d) => { err += d; if (err.length > 200000) err = err.slice(-100000); });
    p.on('error', (e) => { w.stop(); reject(e); });
    p.on('close', (code) => {
      w.stop();
      if (w.stalled()) return reject(Object.assign(new Error(w.message()), { code, err, stalled: true }));
      if (code === 0) resolve({ out: capture ? Buffer.concat(outBufs) : out, err });
      else reject(Object.assign(new Error((err.trim().split(/\r?\n/).slice(-3).join(' | ') || 'exit ' + code).slice(0, 700)), { code, err }));
    });
  });
}

// ---------- ComfyUI client (never cancels, never interrupts) ----------
function createComfyClient({ base = require('../comfy-address.cjs').BASE, fetchImpl = require('../comfy-start.cjs').comfyFetch, comfyRoot, progress = null } = {}) {
  const j = async (url, opts = {}, ms = 15000) => { const r = await fetchImpl(base + url, { ...opts, signal: AbortSignal.timeout(ms) }); if (!r.ok) { const t = await r.text().catch(() => ''); throw new Error(`ComfyUI ${url} answered ${r.status}: ${t.slice(0, 600)}`); } return r.json(); };
  return {
    async queue() { const q = await j('/queue', {}, 5000); return { running: (q.queue_running || []).map((x) => x[1]), pending: (q.queue_pending || []).map((x) => x[1]) }; },
    /** False when ComfyUI is closed. submit() starts it, so a job can say why it waits. */
    isUp: () => require('../comfy-start.cjs').isUp(),
    /** Picture models ComfyUI can load as one file. */
    async checkpoints() { const c = (await j('/object_info/CheckpointLoaderSimple')).CheckpointLoaderSimple; const s = c && c.input && c.input.required && c.input.required.ckpt_name; return s && Array.isArray(s[0]) ? s[0] : s && s[1] && Array.isArray(s[1].options) ? s[1].options : []; },
    async upload(file) {
      const form = new FormData();
      form.append('image', new Blob([fs.readFileSync(file)]), path.basename(file));
      form.append('overwrite', 'true'); form.append('type', 'input'); form.append('subfolder', 'limesauce');
      const r = await j('/upload/image', { method: 'POST', body: form }, 60000);
      return (r.subfolder ? r.subfolder + '/' : '') + r.name;
    },
    async submit(workflow) {
      const r = await j('/prompt', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: workflow, client_id: COMFY_CLIENT_ID }) }, 30000);
      if (r.node_errors && Object.keys(r.node_errors).length) throw new Error('ComfyUI refused the workflow: ' + JSON.stringify(r.node_errors).slice(0, 600));
      return r.prompt_id;
    },
    async status(promptId) {
      const h = await j('/history/' + encodeURIComponent(promptId), {}, 10000);
      const e = h[promptId];
      if (e && e.status && e.status.status_str === 'success') return { state: 'done', outputs: e.outputs };
      if (e && e.status && e.status.status_str === 'error') {
        const f = (e.status.messages || []).find((m) => m[0] === 'execution_error');
        return { state: 'error', error: String((f && f[1] && (f[1].exception_message || f[1].message)) || 'ComfyUI could not finish this run.').trim().slice(0, 800) + (f && f[1] && f[1].node_type ? ` (${f[1].node_type})` : '') };
      }
      const q = await this.queue().catch(() => ({ running: [], pending: [] }));
      if (q.running.includes(promptId)) return { state: 'running' };
      const pos = q.pending.indexOf(promptId);
      if (pos >= 0) return { state: 'queued', position: pos + 1 };
      return { state: 'unknown' };
    },
    // Heartbeat wait (Leftovers a, same rule as comfy-wait.cjs in Creative Studio): never gives up while the
    // prompt waits in ComfyUI's queue; while it runs, every progress step, node change or queue move is a
    // heartbeat and only stallMs without one is called stalled. Nothing is ever cancelled in ComfyUI.
    async wait(promptId, { isCancelled = () => false, onTick = () => {}, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), stallMs = 20 * 60000, pollMs = 2000, now = () => Date.now() } = {}) {
      const t0 = now(); let st = { phase: 'queued', ahead: null };
      const tick = () => {
        const pr = progress ? progress() : null;
        const mine = pr && pr.promptId === promptId;
        try { onTick({ state: st.phase === 'queued' ? 'queued' : 'running', position: st.ahead != null ? st.ahead + 1 : null, elapsedSec: Math.round((now() - t0) / 1000), pct: mine ? pr.pct : null, etaSec: mine ? pr.etaSec : null }); } catch {}
      };
      try {
        const entry = await waitForPrompt(promptId, {
          base, fetchImpl, stallMs, pollMs, now, shouldStop: () => !!isCancelled(), progress,
          sleep: async (ms) => { tick(); await sleep(ms); },
          onState: (x) => { st = x; },
        });
        return entry.outputs;
      } catch (e) {
        const kind = e && e.detail && e.detail.kind;
        if (kind === 'cancelled') throw Object.assign(new Error('Cancelled. The ComfyUI prompt keeps running on its own and is never cancelled from here.'), { cancelled: true });
        if (kind === 'error') throw new Error('ComfyUI: ' + String(e.message).replace(/^Generation error: /, ''));
        if (kind === 'lost') throw new Error('ComfyUI was closed or restarted while this was running. Press Resume to carry on from here.');
        throw e;
      }
    },
    /** history output entries -> absolute file paths */
    files(outputs) {
      const list = [];
      for (const o of Object.values(outputs || {})) {
        for (const g of [].concat(o.images || [], o.gifs || [], o.videos || [])) {
          if (!g || !g.filename) continue;
          if (g.fullpath && fs.existsSync(g.fullpath)) { list.push(g.fullpath); continue; }
          list.push(path.join(comfyRoot, g.type === 'temp' ? 'temp' : g.type === 'input' ? 'input' : 'output', g.subfolder || '', g.filename));
        }
      }
      return list;
    },
    /** Values ComfyUI currently offers for a loader field (re-read from object_info; never restarts ComfyUI). */
    async options(nodeType, field) {
      const info = await j('/object_info/' + encodeURIComponent(nodeType), {}, 20000);
      if (!info[nodeType]) throw new Error('ComfyUI has no ' + nodeType + ' node.');
      const inp = info[nodeType].input || {};
      for (const sec of ['required', 'optional']) { const spec = (inp[sec] || {})[field]; if (spec) return Array.isArray(spec[0]) ? spec[0] : ((spec[1] && spec[1].options) || []); }
      return [];
    },
    texts(outputs) { const t = []; for (const o of Object.values(outputs || {})) for (const x of [].concat(o.text || [])) t.push(String(x)); return t; },
  };
}

module.exports = { runProc, createComfyClient };
