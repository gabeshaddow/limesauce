'use strict';
/**
 * Source-text removal for clips: find burned-in text/logos in the source footage and
 * remove them locally before the viral render.
 *
 * Detection: sample frames, run each through the local ComfyUI vision model
 * (qwen3vl_4b via the built-in TextGenerate node) and ask for burned-in text boxes.
 * No cloud calls, no installs: the model already lives on this machine.
 * Removal, two tiers:
 *   - fast: ffmpeg delogo over the merged regions (a single re-encode, a flat blur
 *     left behind);
 *   - AI: local LaMa model (inpaint/lama-remove.py via video-remove.cjs, ComfyUI's python) reconstructs
 *     the pixels; slower, but no blur patch.
 * The render pipeline then uses the cleaned file as the base.
 *
 * Boxes are fractions of the frame (0..1, top-left origin). A region is "stable"
 * when it shows up in more than one sampled frame; glitchy logos that jump a few
 * pixels merge into one padded region instead of many.
 */

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { spawnSync } = require('node:child_process');
const { waitForPrompt } = require('./comfy-wait.cjs');

const OWN_COMFY = require('./comfy-address.cjs').BASE;
const COMFY = process.env.COMFYUI_URL || OWN_COMFY;
const VISION_MODEL = 'qwen3vl_4b_fp8_scaled.safetensors';
const SAMPLE_FRAMES = 12;
const MIN_BOX_AREA = 0.0006; // ~ 0.8% of the frame: below this it is a speck, not text
const MERGE_GAP = 0.045;     // boxes within this much of each other (any frame) are one region
const PRESENCE_MIN = 2;      // seen in at least this many sampled frames to be a real overlay
// LaMa inpaint tier (the "AI" removal next to fast delogo). Runs in ComfyUI's embedded
// python, which already has torch + CUDA; the checkpoint is the self-contained
// TorchScript big-lama.pt (lama-cleaner release; pickle stream scanned for dangerous
// globals before first use). See inpaint/lama-remove.py (shared with Fireplace tune).
const LAMA_MODEL = require('./paths.cjs').COMFY_ROOT + '/models/lama/big-lama.pt';
const LAMA_PY = require('./paths.cjs').COMFY_PYTHON;
const LAMA_TOOL = path.join(__dirname, 'inpaint', 'lama-remove.py');

// Qwen3-VL answers reliably in its own grounding format (bbox_2d, 0-1000). The older
// '{"boxes":[{x1..}]}' prompt made it echo the template with zeros (no regions found on a clear logo);
// parseDetect still accepts both shapes.
const DETECT_PROMPT =
  'Locate every piece of burned-in overlay text or logo in this video frame: channel logos, watermarks, ' +
  'subtitles, captions, tickers, title cards, credit text. IGNORE text that is physically part of the real scene ' +
  '(signs, clothing, screens, slides, product labels). Output a JSON list, one entry per overlay, in your ' +
  'grounding format: [{"bbox_2d": [x1, y1, x2, y2], "label": "what it is"}] with coordinates 0-1000. ' +
  'Output [] if there is none.';

/** Boxes from the vision model's answer: [{bbox_2d:[0..1000]}] or {boxes:[{x1..y2 as 0..1}]}. */
function parseDetect(text) {
  const t = String(text || '');
  const tryJson = (re) => { const m = re.exec(t); if (!m) return null; try { return JSON.parse(m[0]); } catch { return null; } };
  const arr = tryJson(/\[[\s\S]*\]/);
  const out = [];
  if (Array.isArray(arr)) {
    for (const e of arr) {
      const b = e && Array.isArray(e.bbox_2d) ? e.bbox_2d.map(Number) : null;
      if (!b || b.length !== 4 || !b.every(Number.isFinite)) continue;
      const k = Math.max(...b) > 1.5 ? 1000 : 1;
      out.push({ x1: b[0] / k, y1: b[1] / k, x2: b[2] / k, y2: b[3] / k, label: typeof e.label === 'string' ? e.label : '' });
    }
    if (out.length || !/"boxes"/.test(t)) return out;
  }
  const obj = tryJson(/\{[\s\S]*\}/);
  return obj && Array.isArray(obj.boxes) ? obj.boxes.filter((x) => x && typeof x.x1 === 'number') : [];
}

/** POST a JSON workflow to ComfyUI and wait for it to finish. No fixed deadline (Leftovers a): comfy-wait's
 *  heartbeat never gives up while the prompt waits in ComfyUI's queue, and fails only after stallMs with no
 *  progress while it runs. Nothing is cancelled in ComfyUI either way. */
function comfyRun(workflow, { stallMs = 10 * 60000 } = {}) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ prompt: workflow });
    const req = http.request(new URL('/prompt', COMFY), { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } }, (res) => {
      let data = '';
      res.on('data', (c) => data += c);
      res.on('end', () => {
        let j;
        try { j = JSON.parse(data); } catch (e) { return reject(new Error(`ComfyUI /prompt bad reply: ${data.slice(0, 200)}`)); }
        if (res.statusCode !== 200) return reject(new Error(`ComfyUI /prompt HTTP ${res.statusCode}: ${(j && j.error && j.error.message) || data.slice(0, 200)}`));
        waitForPrompt(j.prompt_id, { base: COMFY, stallMs, pollMs: 3000 })
          .then(resolve, (e) => reject(e && e.detail && e.detail.kind === 'error' ? new Error('ComfyUI run failed: ' + String(e.message).replace(/^Generation error: /, '').slice(0, 300)) : e));
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}

/** Upload a file to ComfyUI's input dir (multipart) and return the stored name. */
function comfyUpload(file, name) {
  return new Promise((resolve, reject) => {
    const data = fs.readFileSync(file);
    const boundary = '----cc' + Date.now().toString(16);
    const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="image"; filename="${name}"\r\nContent-Type: image/jpeg\r\n\r\n`);
    const mid = Buffer.from(`\r\n--${boundary}\r\nContent-Disposition: form-data; name="overwrite"\r\n\r\ntrue\r\n--${boundary}--\r\n`);
    const body = Buffer.concat([head, data, mid]);
    const req = http.request(new URL('/upload/image', COMFY), { method: 'POST', headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}`, 'Content-Length': body.length } }, (res) => {
      let d = '';
      res.on('data', (c) => d += c);
      res.on('end', () => {
        try { const j = JSON.parse(d); resolve(j.name || name); } catch (e) { reject(new Error(`ComfyUI upload bad reply: ${d.slice(0, 150)}`)); }
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}

/**
 * Ask the local vision model for the burned-in text boxes in one frame image.
 * Returns an array of {x1,y1,x2,y2,label} (fractions, clamped 0..1).
 */
async function detectBoxesInFrame(frameFile, frameName, prompt = DETECT_PROMPT) {
  if (COMFY === OWN_COMFY) await require('./comfy-start.cjs').ensureComfy();
  const stored = await comfyUpload(frameFile, frameName);
  const wf = {
    '1': { class_type: 'LoadImage', inputs: { image: stored } },
    '2': { class_type: 'CLIPLoader', inputs: { clip_name: VISION_MODEL, type: 'krea2' } },
    '3': { class_type: 'TextGenerate', inputs: {
      clip: ['2', 0], prompt, max_length: 384,
      'sampling_mode': 'on',
      'sampling_mode.temperature': 0.1,
      'sampling_mode.top_k': 64,
      'sampling_mode.top_p': 0.9,
      'sampling_mode.min_p': 0.05,
      'sampling_mode.repetition_penalty': 1.05,
      'sampling_mode.seed': 7,
      image: ['1', 0], use_default_template: true,
      system_prompt: 'You are a strict JSON-only vision detector. Output the JSON object requested, nothing else.',
    } },
    '4': { class_type: 'SaveText', inputs: { text: ['3', 0], filename_prefix: 'cc_findtext', format: 'txt' } },
  };
  const out = await comfyRun(wf);
  let text = '';
  for (const res of Object.values(out.outputs || {})) {
    if (Array.isArray(res.text)) text = res.text[0];
  }
  if (!text) return [];
  const boxes = parseDetect(text);
  return boxes.filter((b) => {
    if (!b || typeof b.x1 !== 'number') return false;
    const x1 = Math.max(0, Math.min(1, b.x1)), y1 = Math.max(0, Math.min(1, b.y1));
    const x2 = Math.max(0, Math.min(1, b.x2)), y2 = Math.max(0, Math.min(1, b.y2));
    return (x2 - x1) * (y2 - y1) >= MIN_BOX_AREA;
  }).map((b) => ({
    x1: Math.max(0, Math.min(1, b.x1)), y1: Math.max(0, Math.min(1, b.y1)),
    x2: Math.max(0, Math.min(1, b.x2)), y2: Math.max(0, Math.min(1, b.y2)),
    label: typeof b.label === 'string' ? b.label.slice(0, 40) : '',
  }));
}

/**
 * Merge per-frame boxes into stable regions. Boxes within MERGE_GAP of each other
 * (in any frame) grow one region; a region survives when PRESENCE_MIN+ frames saw
 * something in it. Returns [{x1,y1,x2,y2,frames:n}] with the union box.
 */
function mergeRegions(perFrameBoxes) {
  const regions = [];
  const near = (a, b) => a.x1 - MERGE_GAP <= b.x2 && b.x1 - MERGE_GAP <= a.x2 && a.y1 - MERGE_GAP <= b.y2 && b.y1 - MERGE_GAP <= a.y2;
  for (const box of perFrameBoxes) {
    const hit = regions.find((r) => near(r, box));
    if (hit) {
      hit.x1 = Math.min(hit.x1, box.x1); hit.y1 = Math.min(hit.y1, box.y1);
      hit.x2 = Math.max(hit.x2, box.x2); hit.y2 = Math.max(hit.y2, box.y2);
    } else regions.push({ ...box });
  }
  const counts = regions.map((r) => perFrameBoxes.filter((b) => near(r, b)).length);
  return regions
    .map((r, i) => ({ x1: r.x1, y1: r.y1, x2: r.x2, y2: r.y2, frames: counts[i] }))
    .filter((r) => r.frames >= PRESENCE_MIN)
    .sort((a, b) => a.y1 - b.y1 || a.x1 - b.x1);
}

/**
 * delogo filter chain for the regions. Fractions -> pixels with pad (fraction of
 * frame size, both directions) so glitch motion and anti-aliasing edges are covered.
 * delogo rejects areas touching the frame border ("Logo area is outside of the
 * frame") and needs even x/y/w/h on yuv420p, so regions are inset 2px and floored
 * to even.
 */
function delogoFilter(regions, W, H, pad = 0.012) {
  const even = (n) => Math.max(0, n & ~1);
  return regions.map((r) => {
    const x = even(Math.max(2, Math.round((r.x1 - pad) * W)));
    const y = even(Math.max(2, Math.round((r.y1 - pad) * H)));
    const w = Math.min(even(W - x - 2), even(Math.max(8, Math.round(((r.x2 - r.x1) + 2 * pad) * W))));
    const h = Math.min(even(H - y - 2), even(Math.max(8, Math.round(((r.y2 - r.y1) + 2 * pad) * H))));
    return `delogo=x=${x}:y=${y}:w=${w}:h=${h}`;
  }).join(',');
}

function ffprobeSize(file, ffbin) {
  const r = spawnSync(path.join(ffbin, 'ffprobe.exe'), ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'json', file], { encoding: 'utf8' });
  const s = JSON.parse(r.stdout).streams[0];
  return { W: s.width, H: s.height };
}

/**
 * Remove the regions from the video with ffmpeg delogo. Writes a sibling
 * `cleantext_<basename>` and returns its path. `onProgress` is a no-op stub here
 * (a single re-encode; callers can wrap it).
 */
async function removeRegions({ video, regions, outDir, ffbin, onProgress = () => {} }) {
  const { W, H } = ffprobeSize(video, ffbin);
  const filter = delogoFilter(regions, W, H);
  if (!filter) throw new Error('no regions to remove');
  const base = path.basename(video).replace(/\.[^.]+$/, '');
  const out = path.join(outDir, `cleantext_${base}.mp4`);
  const args = ['-y', '-hide_banner', '-loglevel', 'error', '-i', video,
    '-vf', filter,
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '192k', out];
  onProgress('Removing text locally (delogo re-encode)...');
  const r = spawnSync(path.join(ffbin, 'ffmpeg.exe'), args, { encoding: 'utf8', timeout: 1800000 });
  if (r.status !== 0) throw new Error(`delogo failed: ${(r.stderr || r.stdout || '').slice(-300)}`);
  return out;
}

/**
 * Is the local LaMa inpaint tier usable on this machine (model + ComfyUI python
 * + tool present)? The UI shows the AI button only when this is true.
 */
function inpaintAvailable() {
  return {
    ok: fs.existsSync(LAMA_MODEL) && fs.existsSync(LAMA_PY) && fs.existsSync(LAMA_TOOL),
    model: fs.existsSync(LAMA_MODEL),
    py: fs.existsSync(LAMA_PY),
    tool: fs.existsSync(LAMA_TOOL),
  };
}

/**
 * Remove the regions from the video with the local LaMa model. This is the shared removal step
 * (video-remove.cjs, also used by Fireplace tune): a jobs-core 'video:remove' job when the app registered
 * it, so it waits on the shared GPU queue, reports progress and can be cancelled from the Jobs tray.
 * Same sibling `cleantext_<basename>` naming as removeRegions, same region fractions; static mask with
 * temporal smoothing (overlays do not move). onStep(msg) gets the per-frame progress text.
 */
async function removeRegionsInpaint({ video, regions, outDir, onStep = () => {}, pad = 0.012 }) {
  const base = path.basename(video).replace(/\.[^.]+$/, '');
  const out = path.join(outDir, `cleantext_${base}.mp4`);
  onStep('Removing text locally (AI inpaint, LaMa)...');
  const r = await require('./video-remove.cjs').getShared().run(
    { video, regions, mode: 'static', out, pad, what: 'text', origin: 'clips' },
    { title: `Clips: remove text (${path.basename(video)})`, onProgress: (d) => onStep(`AI inpaint: ${d}`) },
  );
  return r.file;
}

/**
 * Find burned-in text in a video: sample SAMPLE_FRAMES stills across its runtime
 * (skipping the first/last second), detect boxes in each, merge to regions.
 * Returns { regions, perFrame: [{ t, boxes, file }], frames: SAMPLE_FRAMES } or
 * { regions: [] } when ComfyUI is unreachable. onStep(msg) is called per stage.
 */
async function findSourceText({ video, workDir, ffbin, onStep = () => {}, framePrefix = 'x' }) {
  fs.mkdirSync(workDir, { recursive: true });
  const dur = (() => {
    const r = spawnSync(path.join(ffbin, 'ffprobe.exe'), ['-v', 'error', '-show_entries', 'format=duration', '-of', 'json', video], { encoding: 'utf8' });
    return Number(JSON.parse(r.stdout).format.duration);
  })();
  const times = Array.from({ length: SAMPLE_FRAMES }, (_, i) => {
    const t = Math.min(dur - 0.3, Math.max(0.2, 0.5 + (i + 0.5) * ((dur - 1.0) / SAMPLE_FRAMES)));
    return Number(t.toFixed(2));
  });
  const files = [];
  for (const old of fs.readdirSync(workDir).filter((n) => n.startsWith(`ft_${framePrefix}_`) && n.endsWith('.jpg'))) fs.rmSync(path.join(workDir, old));
  for (let i = 0; i < times.length; i++) {
    const f = path.join(workDir, `ft_${framePrefix}_${i}.jpg`);
    const r = spawnSync(path.join(ffbin, 'ffmpeg.exe'), ['-y', '-hide_banner', '-loglevel', 'error', '-ss', String(times[i]), '-i', video, '-frames:v', '1', '-q:v', '4', f], { encoding: 'utf8', timeout: 120000 });
    if (r.status !== 0 || !fs.existsSync(f)) throw new Error(`frame extract failed at ${times[i]}s: ${(r.stderr || '').slice(-200)}`);
    files.push(f);
  }
  // ComfyUI liveness first: a dead server should fail fast with a clear message.
  let up = false;
  try {
    await new Promise((resolve, reject) => {
      http.get(new URL('/system_stats', COMFY), (res) => { res.resume(); res.on('end', resolve); }).on('error', reject).setTimeout(4000, function () { this.destroy(new Error('timeout')); });
    });
    up = true;
  } catch (e) { throw new Error('the local ComfyUI vision service is not running (' + COMFY + '): ' + e.message); }
  if (!up) throw new Error('ComfyUI unreachable');

  const perFrame = [];
  const all = [];
  for (let i = 0; i < times.length; i++) {
    onStep(`Detecting text in frame ${i + 1}/${times.length} (local vision model)...`);
    const boxes = await detectBoxesInFrame(files[i], `cc_findtext_${Date.now()}_${i}.jpg`);
    perFrame.push({ t: times[i], boxes, file: files[i] });
    all.push(...boxes);
  }
  return { regions: mergeRegions(all), perFrame, frames: times.length };
}

module.exports = { parseDetect, findSourceText, removeRegions, removeRegionsInpaint, inpaintAvailable, delogoFilter, mergeRegions, detectBoxesInFrame, comfyRun, COMFY, VISION_MODEL, SAMPLE_FRAMES, LAMA_MODEL, LAMA_PY, LAMA_TOOL };
