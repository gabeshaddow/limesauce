'use strict';
// Thumbnail maker (Tools): one title, four thumbnails. The words are drawn from a real font (thumb-layout.py),
// so the spelling is always right; the person is cut out of a real frame or photo (SAM 3.1), so the face stays
// theirs; the scene behind them is painted by Krea 2 Turbo. All in the local ComfyUI and Pillow, nothing online.
// Words can be changed afterwards without painting again. Finished pictures: Downloads/Mission Control/Thumbnails.
const { safeStem, dayName } = require('./safe-stem.cjs');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { titleLines, LOOKS, defaultPython } = require('./thumb-service.cjs');
const { queuePlace } = require('./comfy-wait.cjs');

const SCRIPT = path.join(__dirname, 'thumb-layout.py');
const FONTS = path.join(__dirname, 'config', 'lyrics-fonts');
const VIDEO = /\.(mp4|mov|m4v|webm|mkv|avi)$/i;
const PHOTO = /\.(png|jpe?g|webp|bmp)$/i;
const CLIP = 'qwen3vl_4b_fp8_scaled.safetensors';
/** The four choices: three type styles, both sides, two accent colours. */
const CHOICES = [
  { style: 'loud', side: 'right', accent: '#FFE600' },
  { style: 'clean', side: 'right', accent: '#B6FF3C' },
  { style: 'cinema', side: 'left', accent: '#FFFFFF' },
  { style: 'loud', side: 'left', accent: '#B6FF3C' },
];
const firstThere = (list) => list.find((f) => fs.existsSync(f)) || list[list.length - 1];
const fontFor = (style) => (style === 'cinema' ? path.join(FONTS, 'Staatliches-Regular.ttf')
  : style === 'loud' ? firstThere(['C:/Windows/Fonts/impact.ttf', path.join(FONTS, 'Inter-Black.ttf')]) : path.join(FONTS, 'InterTight-ExtraBold.ttf'));
const clean = (s, n) => String(s == null ? '' : s).replace(/[\u2014\u2013]/g, ', ').replace(/\s+/g, ' ').trim().slice(0, n);

// A saved person's colours. Big letters need a contrast of 3 to 1 (WCAG); a painted scene or a photo is darkened
// behind the words (thumb-layout.py), so there a colour has to be lighter than a dark grey: black letters would vanish.
const READABLE = 3, SCENE = '#5A5A5A';
const hex6 = (c) => { let h = String((c && c.hex) || c || '').replace('#', ''); if (/^[0-9a-f]{3,4}$/i.test(h)) h = [...h.slice(0, 3)].map((x) => x + x).join(''); return /^([0-9a-f]{6}|[0-9a-f]{8})$/i.test(h) ? '#' + h.slice(0, 6).toUpperCase() : null; };
const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const light = (h) => { const [r, g, b] = rgb(h).map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a, b) => { const [x, y] = [light(a), light(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const mix = (a, b, t) => '#' + rgb(a).map((v, i) => Math.round(v + (rgb(b)[i] - v) * t).toString(16).padStart(2, '0')).join('').toUpperCase();
const readable = (c, grounds) => grounds.every((g) => contrast(c, g) >= READABLE);
const readableOnScene = (c) => light(c) > light(SCENE) && readable(c, [SCENE]);
/** "Their colours" behind the words: the one saved as a background, else the first. The words are white or near black, whichever reads better. lib/kits.ts draws the same two colours on the button. */
function theirLook(colors) {
  const all = (Array.isArray(colors) ? colors : []).filter(hex6); if (!all.length) return null;
  const bg = hex6(all.find((c) => /background/i.test(String(c.use || ''))) || all[0]);
  return contrast(bg, '#FFFFFF') >= contrast(bg, '#0A0F0A') ? { text: '#FFFFFF', grad: [bg, mix(bg, '#000000', 0.3)] } : { text: '#0A0F0A', grad: [mix(bg, '#FFFFFF', 0.2), bg] };
}
/** The saved colours that can be read on this background, for the coloured line. None: the usual colours stay. */
const theirAccents = (colors, grad) => [...new Set((Array.isArray(colors) ? colors : []).map(hex6).filter((c) => c && (grad ? readable(c, grad) : readableOnScene(c))))];

const planPrompt = (title) => `You plan YouTube thumbnails. The video is called "${title}". Reply with JSON only: {"words":["","",""],"scenes":["",""]}. "words": three different thumbnail texts, each 2 to 4 short words, that make people curious and do not just repeat the title; only claim what the title says. "scenes": two different real places or settings to stand behind the person, each one sentence of 25 to 40 words: the place, the objects that show the topic, dramatic coloured light, strong depth. No people, no writing, no logos.`;
/** The plan as {words, scenes}. Long or empty answers are dropped, never cut mid-word. */
function parsePlan(raw) {
  const out = { words: [], scenes: [] };
  const m = /\{[\s\S]*\}/.exec(String(raw || '')); if (!m) return out;
  let o; try { o = JSON.parse(m[0]); } catch { return out; }
  const list = (v) => (Array.isArray(v) ? v : []).filter((x) => typeof x === 'string');
  out.words = [...new Set(list(o.words).map((w) => clean(w, 80).replace(/["“”]/g, '')).filter((w) => w && w.length <= 30 && w.split(' ').length <= 5))].slice(0, 3);
  out.scenes = list(o.scenes).map((s) => clean(s, 500)).filter((s) => s.split(' ').length >= 8).slice(0, 2);
  return out;
}
/** Words for each of the four: the typed words on all, or the title when it is short plus the suggestions. */
function wordsFor(title, typed, plan) {
  if (typed) return CHOICES.map(() => typed);
  const own = title.split(/\s+/).length <= 5 ? [title] : [];
  const all = [...own, ...plan.words];
  if (!all.length) all.push(title.split(/\s+/).slice(0, 5).join(' '));
  return CHOICES.map((_, i) => all[i % all.length]);
}

const graphs = {
  plan: (title) => ({
    1: { class_type: 'CLIPLoader', inputs: { clip_name: CLIP, type: 'krea2', device: 'default' } },
    2: { class_type: 'TextGenerate', inputs: { clip: ['1', 0], prompt: planPrompt(title), max_length: 320, sampling_mode: 'off' } },
    3: { class_type: 'PreviewAny', inputs: { source: ['2', 0] } },
  }),
  cut: (image) => ({
    1: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'sam3.1_multiplex_fp16.safetensors' } },
    2: { class_type: 'CLIPTextEncode', inputs: { clip: ['1', 1], text: 'person' } },
    3: { class_type: 'LoadImage', inputs: { image } },
    4: { class_type: 'SAM3_Detect', inputs: { model: ['1', 0], image: ['3', 0], conditioning: ['2', 0], threshold: 0.5, refine_iterations: 2, individual_masks: true } },
    5: { class_type: 'MaskToImage', inputs: { mask: ['4', 0] } },
    6: { class_type: 'PreviewImage', inputs: { images: ['5', 0] } },
  }),
  scene: (words, seed) => ({
    1: { class_type: 'UNETLoader', inputs: { unet_name: 'krea2_turbo_fp8_scaled.safetensors', weight_dtype: 'default' } },
    2: { class_type: 'CLIPLoader', inputs: { clip_name: CLIP, type: 'krea2', device: 'default' } },
    3: { class_type: 'VAELoader', inputs: { vae_name: 'qwen_image_vae.safetensors' } },
    4: { class_type: 'CLIPTextEncode', inputs: { clip: ['2', 0], text: words + ' Empty scene without people. Cinematic photo, bright practical lights, rich contrast, vivid colour, sharp.' } },
    5: { class_type: 'ConditioningZeroOut', inputs: { conditioning: ['4', 0] } },
    6: { class_type: 'EmptySD3LatentImage', inputs: { width: 1536, height: 864, batch_size: 1 } },
    7: { class_type: 'KSampler', inputs: { model: ['1', 0], positive: ['4', 0], negative: ['5', 0], latent_image: ['6', 0], seed, steps: 8, cfg: 1, sampler_name: 'euler', scheduler: 'simple', denoise: 1 } },
    8: { class_type: 'VAEDecode', inputs: { samples: ['7', 0], vae: ['3', 0] } },
    9: { class_type: 'PreviewImage', inputs: { images: ['8', 0] } },
  }),
};

const NO_ENGINE = 'Thumbnails need ComfyUI, the free app that does the drawing. It is not on this PC yet.';

function createThumbMaker({ dataDir, faces = null, ffmpeg = 'ffmpeg', findPython = defaultPython, python = findPython(), fetchImpl = require('./comfy-start.cjs').comfyFetch, ensure = () => require('./comfy-start.cjs').ensureComfy(), comfy = require('./comfy-address.cjs').BASE,
  outRoot = path.join(os.homedir(), 'Downloads', require('./app-folder.cjs').APP_FOLDER, 'Thumbnails'), layout = null, pollMs = 400, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = () => Date.now(), keep = 12, seed = () => Math.floor(Math.random() * 2 ** 31) }) {
  const root = path.join(dataDir, 'thumb-maker');
  const jobs = new Map();
  const view = (j) => ({ id: j.id, status: j.status, step: j.step, error: j.error, note: j.note, dir: j.dir, items: j.items.map(({ n, file, words, style, v }) => ({ n, file, words, style, v })), total: j.total });

  // The python that puts the picture together comes with ComfyUI. Without it nothing here can work, colours included.
  const py = () => (python && fs.existsSync(python) ? python : findPython());
  const missing = () => (layout || fs.existsSync(py()) ? null : 'engine');
  const draw = layout || ((items) => new Promise((resolve, reject) => {
    const p = spawn(py(), [SCRIPT], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
    let out = '', err = ''; const t = setTimeout(() => p.kill(), 90000);
    p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { err += d; });
    p.on('error', (e) => { clearTimeout(t); reject(e); });
    p.on('close', (c) => { clearTimeout(t); const l = out.split(/\r?\n/).find((x) => x.startsWith('@@json ')); if (c === 0 && l) resolve(JSON.parse(l.slice(7))); else reject(new Error('The picture could not be put together. ' + (err.trim().split(/\r?\n/).pop() || ''))); });
    p.stdin.on('error', () => {}); p.stdin.end(JSON.stringify({ items }));
  }));

  const json = async (p, o = {}) => (await fetchImpl(comfy + p, { signal: AbortSignal.timeout(20000), ...o })).json();
  /** One ComfyUI job, next in line after whatever is rendering. Stop takes it out of the line again. */
  async function comfyRun(j, graph, what) {
    const s = await json('/prompt', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: graph, client_id: 'limesauce-thumbs', front: true }) });
    if (!s.prompt_id) throw new Error(`ComfyUI could not ${what}. ` + (s.error ? s.error.message || '' : ''));
    const pid = s.prompt_id; let misses = 0, gone = 0;
    for (;;) {
      if (j.stop) {
        const body = (b) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
        await json('/queue', body({ delete: [pid] })).catch(() => {}); await json('/interrupt', body({ prompt_id: pid })).catch(() => {});
        throw new Error('Stopped.');
      }
      let h, asked = false; try { h = (await json('/history/' + pid))[pid]; misses = 0; asked = true; } catch (e) { if (++misses > 20) throw e; }
      if (h) { if (h.status && h.status.status_str === 'error') throw new Error(`ComfyUI could not ${what}.`); return h.outputs || {}; }
      if (asked) {
        // Not finished and, four looks in a row, not in the line either: a restarted ComfyUI has forgotten this job.
        if (gone >= 4) throw new Error(`ComfyUI was restarted while this was running. Press ${j.items.length ? 'Make 4 more' : 'Make 4 thumbnails'} to try again.`);
        const q = await json('/queue').catch(() => null);
        gone = q && Array.isArray(q.queue_running) && queuePlace(q, pid).state === 'absent' ? gone + 1 : 0;
      }
      await sleep(pollMs);
    }
  }
  const grab = async (im, to) => { const q = new URLSearchParams({ filename: im.filename, subfolder: im.subfolder || '', type: im.type || 'temp' }); fs.writeFileSync(to, Buffer.from(await (await fetchImpl(comfy + '/view?' + q, { signal: AbortSignal.timeout(30000) })).arrayBuffer())); return to; };

  /** Old work folders (painted scenes and cut-outs) go; finished thumbnails are never touched. */
  function tidy() {
    try { const all = fs.readdirSync(root).filter((d) => /^tm-/.test(d)).map((d) => path.join(root, d)).map((d) => ({ d, t: fs.statSync(d).mtimeMs })).sort((a, b) => b.t - a.t); for (const x of all.slice(keep)) if (![...jobs.values()].some((j) => j.work === x.d)) fs.rmSync(x.d, { recursive: true, force: true }); } catch { /* nothing kept yet */ }
  }
  const step = (j, s) => { j.step = s; };
  async function person(j, src) {
    let photo = src, face = null;
    if (VIDEO.test(src)) {
      step(j, 'Finding the moment you look best');
      const r = await faces.faceFrames(src, { work: fs.mkdtempSync(path.join(j.work, 'frames-')) });
      if (!r.ok) throw new Error(r.error);
      if (!r.ranked.length) throw new Error('No clear face was found in this video. Try one where you face the camera, or add a photo.');
      photo = r.ranked[0].frame; face = r.ranked[0].bbox;
    } else if (faces && faces.scoreFrames) {
      const r = await faces.scoreFrames([src]).catch(() => null);
      if (r && r.ok && r.rows[0]) face = r.rows[0].bbox || null; // no face model here: the biggest person is used
    }
    step(j, 'Cutting you out of the picture');
    const form = new FormData();
    const name = 'thumbmaker-' + j.id + path.extname(photo).toLowerCase();
    form.append('image', new Blob([fs.readFileSync(photo)]), name); form.append('overwrite', 'true');
    const up = await json('/upload/image', { method: 'POST', body: form });
    const out = await comfyRun(j, graphs.cut(up.name), 'cut you out');
    const masks = []; for (const im of ((out['6'] || {}).images || []).slice(0, 6)) masks.push(await grab(im, path.join(j.work, `mask-${masks.length}.png`)));
    return { photo, face, masks };
  }

  const job = (j, it) => ({ out: it.file, style: it.style, side: it.side, accent: it.accent, lines: titleLines(it.words), bg: it.bg || null, grad: it.grad || null, ink: it.ink || null, own: !!it.own, photo: it.photo || null, masks: it.masks || [], face: it.face || null, font: require('./text-font.cjs').fontFileFor(fontFor(it.style), it.words.toUpperCase()) });

  async function work(j, o) {
    const colour = o.back === 'theirs' ? theirLook(o.colors) : LOOKS[o.back] || null, own = o.back === 'photo';
    const accents = theirAccents(o.colors, colour && colour.grad);
    const needsComfy = !!o.source && !own || !colour && !own || !o.words;
    if (needsComfy) { step(j, 'Opening ComfyUI'); await ensure(); }
    let plan = { words: [], scenes: [] };
    if (!o.words || (!colour && !own)) { step(j, 'Thinking of words and a scene'); plan = parsePlan(String((((await comfyRun(j, graphs.plan(o.title), 'plan it'))['3'] || {}).text || []))); }
    const words = wordsFor(o.title, o.words, plan);
    const who = o.source && !own ? await person(j, o.source) : null;
    if (who && !who.masks.length) j.note = 'No person was found in it, so the thumbnails have words only.';
    let still = null;
    if (own) { still = o.source; if (VIDEO.test(still)) { const r = await faces.faceFrames(still, { work: fs.mkdtempSync(path.join(j.work, 'frames-')) }); if (!r.ok) throw new Error(r.error); if (!r.frames.length) throw new Error('No picture could be read from that video.'); still = (r.ranked[0] || r.frames[Math.floor(r.frames.length / 2)]).frame; } }
    fs.mkdirSync(j.dir, { recursive: true });
    for (let n = 1; n <= CHOICES.length; n++) {
      const it = { n, v: 1, ...CHOICES[n - 1], words: words[n - 1], file: path.join(j.dir, `thumbnail-${n}.jpg`) };
      if (who) Object.assign(it, who);
      if (colour) { it.grad = colour.grad; it.ink = colour.text; if (sum(colour.text) < 300 || (o.back === 'theirs' && !readable(it.accent, colour.grad))) it.accent = null; }
      else if (own) { it.bg = still; it.own = true; }
      else {
        step(j, `Painting picture ${n} of ${CHOICES.length}`);
        const scene = plan.scenes[(n - 1) % Math.max(1, plan.scenes.length)] || `A striking real place that fits a video called "${o.title}", dramatic coloured light, strong depth.`;
        const out = await comfyRun(j, graphs.scene(scene, (o.seed + n) % 2 ** 32), 'paint the scene');
        it.bg = await grab(out['9'].images[0], path.join(j.work, `scene-${n}.png`));
      }
      if (accents.length) it.accent = accents[(n - 1) % accents.length];
      if (j.stop) throw new Error('Stopped.');
      await draw([job(j, it)]);
      j.items.push(it);
    }
  }
  const sum = (h) => [1, 3, 5].reduce((a, i) => a + parseInt(h.slice(i, i + 2), 16), 0);

  return {
    /** {title, words?, source? (video or photo of you), back: 'scene' | 'photo' | 'theirs' | a colour id, colors? (a saved person's)} -> {ok, job}. Runs on; ask state(id). */
    start(input = {}) {
      const title = clean(input.title, 120), words = clean(input.words, 60), source = String(input.source || '').trim();
      if (!title && !words) return { ok: false, error: 'Type what your video is called first.' };
      if (source && !((VIDEO.test(source) || PHOTO.test(source)) && fs.existsSync(source))) return { ok: false, error: 'That file could not be opened. Use a video, or a PNG, JPG or WebP photo.' };
      if (input.back === 'photo' && !source) return { ok: false, error: 'Add a photo or a video first.' };
      const colors = (Array.isArray(input.colors) ? input.colors : []).filter(hex6).slice(0, 12);
      if (input.back === 'theirs' && !colors.length) return { ok: false, error: 'Pick a person with saved colours first.' };
      if (missing()) return { ok: false, missing: 'engine', error: NO_ENGINE };
      if ([...jobs.values()].some((j) => j.status === 'running')) return { ok: false, error: 'Thumbnails are already being made. Wait for them or press Stop.' };
      const id = 'tm-' + now().toString(36);
      const base = path.join(outRoot, `${dayName(new Date(now()))} ${safeStem(title || words, 'thumbnail', 50)}`);
      let dir = base; for (let i = 2; fs.existsSync(dir); i++) dir = `${base} ${i}`;
      const j = { id, status: 'running', step: 'Starting', error: null, note: '', items: [], total: CHOICES.length, dir, work: path.join(root, id), stop: false };
      fs.mkdirSync(j.work, { recursive: true });
      jobs.set(id, j); if (jobs.size > 20) jobs.delete(jobs.keys().next().value);
      tidy();
      j.done = work(j, { title: title || words, words, source, back: String(input.back || 'scene'), colors, seed: seed() }).then(() => { j.status = 'done'; j.step = ''; }, (e) => { j.status = j.stop ? 'stopped' : 'error'; j.error = j.stop ? null : String((e && e.message) || e); j.step = ''; });
      return { ok: true, job: view(j) };
    },
    state(id) { const j = id ? jobs.get(String(id)) : [...jobs.values()].pop(); return j ? { ok: true, job: view(j), missing: missing() } : { ok: false, missing: missing(), error: 'Those thumbnails are from before LimeSauce was restarted. The pictures are still in your folder.' }; },
    stop(id) { const j = jobs.get(String(id || '')); if (j && j.status === 'running') j.stop = true; return { ok: true }; },
    /** New words on one finished picture. Same scene, same person, about two seconds. */
    async words(id, n, text) {
      const j = jobs.get(String(id || '')), it = j && j.items.find((x) => x.n === Number(n)), w = clean(text, 60);
      if (!it) return { ok: false, error: 'Make it again to change the words.' };
      if (!w) return { ok: false, error: 'Type the words first.' };
      try { await draw([job(j, { ...it, words: w })]); } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
      it.words = w; it.v++;
      return { ok: true, job: view(j) };
    },
    settled: (id) => jobs.get(id).done,
  };
}
module.exports = { createThumbMaker, parsePlan, wordsFor, planPrompt, graphs, CHOICES, theirLook, theirAccents, contrast };
