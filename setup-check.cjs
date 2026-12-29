'use strict';
// First-run setup check: what a new PC still needs before LimeSauce can make things. Install-oriented and
// plain: one line per thing, whether it is here, what it unlocks, and one way to fix it (pick a folder,
// open a download page, or open a page in the app). It never installs or downloads anything itself (helpers.cjs and comfy-install.cjs do, when a person presses the button).
// The health check (health-check.cjs) is different: it watches running services on a set-up PC.
const fs = require('node:fs');
const path = require('node:path');

const MODEL_EXT = /\.(safetensors|ckpt|gguf|sft)$/i;
const SKIP = new Set(['_model_browser', 'media', 'previews', 'author_examples', '.git', '.cache', 'node_modules', '__pycache__']);

/** Count model weight files under root (stops early at `enough`, depth-limited). */
function countModels(root, { maxDepth = 4, enough = 3, readdir = fs.readdirSync } = {}) {
  let n = 0;
  const walk = (dir, depth) => {
    if (n >= enough || depth > maxDepth) return;
    let ents = []; try { ents = readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (n >= enough) return;
      if (e.isDirectory()) { if (!SKIP.has(e.name.toLowerCase())) walk(path.join(dir, e.name), depth + 1); }
      else if (MODEL_EXT.test(e.name)) n++;
    }
  };
  walk(root, 0);
  return n;
}

/** The largest NVIDIA card nvidia-smi lists: { name, gb }, or null when it lists none. Throws when it cannot run. */
async function askGpu(run) {
  const out = await run('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits']);
  const cards = String(out || '').split(/\r?\n/).map((line) => {
    const [name, mb] = line.split(',').map((s) => s.trim());
    return { name, gb: Math.round(Number(mb) / 1024) };
  }).filter((c) => c.name && c.gb > 0);
  return cards.sort((a, b) => b.gb - a.gb)[0] || null;
}
const readGpu = (run = defaultRun) => askGpu(run).catch(() => null);
function defaultRun(cmd, args, timeout = 5000) {
  return new Promise((resolve, reject) => {
    require('node:child_process').execFile(cmd, args, { timeout, windowsHide: true }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });
}

// A tool that ran once is not run again until its file changes, so Check again is quick.
const ranOk = new Map();
/** Does this tool start? Its first line of output, or null when it does not. */
async function toolStarts(run, file, args, timeout) {
  let key = file; try { key += '|' + fs.statSync(file).mtimeMs; } catch { /* the path alone */ }
  if (ranOk.has(key)) return ranOk.get(key);
  try { const line = String(await run(file, args, timeout) || '').trim().split(/\r?\n/)[0]; ranOk.set(key, line); return line; } catch { return null; }
}

/** Can Create make a picture or a video with this catalog row? Same rule as toStudioModel (renderer2/src/figgsfield/core/modelRows.ts). */
function usableModel(m) {
  if (!m.compatible || ['workflow', 'dependency'].includes(m.role) || m.modelFamily === 'music') return false;
  if (m.action === 'generate' || m.action === 'lora') return true;
  if (m.action !== 'load' && m.action !== 'lora-load') return false;
  return !/ltx/i.test(m.name) && (/h3|minimax|wan/i.test(m.name) || m.base === 'MiniMax H3' || /wan/i.test(m.base || ''));
}
/** The model line. Without a catalog only the files are counted, and the text says so. */
function modelState(P, catalog, readdir) {
  let rows = null;
  try { rows = catalog ? catalog() : null; } catch { rows = null; }
  const none = 'No model files on this PC yet.';
  if (!Array.isArray(rows)) { const ok = countModels(P.MODELS_ROOT, { readdir }) > 0; return { ok, text: ok ? 'Model files found. Whether they run was not checked.' : none }; }
  const n = rows.filter(usableModel).length;
  if (n) return { ok: true, text: n === 1 ? '1 picture or video model can run here.' : `${n} picture or video models can run here.` };
  return { ok: false, text: !rows.length ? none : rows.length === 1 ? '1 model file found, but it cannot make a picture or a video here yet.' : `${rows.length} model files found, but none of them can make a picture or a video here yet.` };
}
function musicModel(P) {
  const { index } = require('./health-check.cjs').indexModels([P.MODELS_ROOT, path.join(P.COMFY_ROOT, 'models')]);
  return [...Object.values(require('./music-yue2.cjs').MODELS), require('./music-audio.cjs').ACE.ckpt].some((f) => index.has(f.toLowerCase()));
}

const NO_CARD = 'Clips, the Editor, lyric videos and the tools work without one. Pictures work too, slowly, with a small model. Video and songs are made for one.';
/** What a card of this size can run, in plain words. */
function gpuNote(gb) {
  if (gb >= 24) return 'Enough for images, video and music.';
  if (gb >= 12) return 'Enough for images and short videos. Long or high resolution video may be slow.';
  if (gb >= 8) return 'Enough for images. Video will be slow or may not fit.';
  return 'Images may run slowly. Video will not fit.';
}

/**
 * The checklist. deps: { P (paths.cjs), exists, readdir, catalog() -> model rows (local-models.cjs), run(file, args, ms) -> output,
 * gpu() -> Promise<{name,gb}|null> (throws when the card could not be read), owner() }
 * Each item: { id, name, need: 'required' | 'recommended' | 'optional', ok, text, unlocks, fix? }
 * fix: { kind: 'helpers', need, key? } (the Get helpers window; key: a folder a person can pick when they have it) | { kind: 'folder', key } | { kind: 'link', url, label } | { kind: 'page', hash, label }
 */
async function runSetupCheck({ P, running = P, exists = fs.existsSync, readdir = fs.readdirSync, catalog = null, run = defaultRun, gpu = () => askGpu(run), owner = () => require('./owner-core.cjs').read(P.DATA_DIR),
  speech = () => exists(path.join(String(P.AGENT_APPS), 'viral-edit', '.venv', 'Scripts', 'python.exe')) } = {}) {
  const items = [];
  const ffmpeg = path.join(P.FFMPEG_DIR, 'ffmpeg.exe');
  const ffHere = exists(ffmpeg), probeHere = exists(path.join(P.FFMPEG_DIR, 'ffprobe.exe')), ytHere = exists(P.YTDLP);
  const [card, ffRuns, ytVersion] = await Promise.all([
    Promise.resolve().then(gpu).catch(() => undefined),
    ffHere && probeHere ? toolStarts(run, ffmpeg, ['-version'], 5000) : null,
    ytHere ? toolStarts(run, P.YTDLP, ['--version'], 15000) : null,
  ]);
  const comfyOk = exists(path.join(P.COMFY_ROOT, 'main.py')) && exists(P.COMFY_PYTHON);
  const later = comfyOk && running.COMFY_ROOT !== P.COMFY_ROOT;
  items.push({ id: 'comfyui', name: 'ComfyUI', need: 'required', ok: comfyOk, ...(later ? { restart: true } : {}),
    text: later ? `Found at ${P.COMFY_ROOT}. LimeSauce uses it after a restart.` : comfyOk ? `Files found at ${P.COMFY_ROOT}. It starts the first time you make something.` : 'Not found. ComfyUI is the free program that makes pictures and video.',
    unlocks: 'Pictures, Text to video, Make it sharper',
    fix: comfyOk ? null : { kind: 'folder', key: 'comfyRoot', label: 'I already have it', url: 'https://github.com/Comfy-Org/ComfyUI/releases', urlLabel: 'Get ComfyUI' } });

  const models = modelState(P, catalog, readdir);
  items.push({ id: 'models', name: 'A model', need: 'required', ok: models.ok, text: models.text,
    unlocks: 'Making pictures and videos',
    fix: models.ok ? null : { kind: 'page', hash: '#/models?get=pictures', label: 'Get your first model' } });

  const ffOk = ffRuns != null;
  items.push({ id: 'ffmpeg', name: 'Video and sound helper', need: 'required', ok: ffOk,
    text: ffOk ? `Found at ${P.FFMPEG_DIR}.` : ffHere && !probeHere ? 'One of its two programs is missing. They come together in the same download.' : ffHere ? 'It was found but did not start.' : 'Not found. It cuts, joins and converts every video and sound.',
    unlocks: 'Clips, Editor, Lyric videos, Schedule post, previews',
    fix: ffOk ? null : { kind: 'helpers', need: ['ffmpeg'], label: 'Get helpers', key: 'ffmpegDir', keyLabel: 'I already have it' } });

  const hears = !!speech();
  items.push({ id: 'speech', name: 'Word listener', need: 'recommended', ok: hears,
    text: hears ? 'Ready. It writes down the words in a video or song on this PC.' : 'Not found. It writes down the words in a video or song, with the time of each word.',
    unlocks: 'Captions, Clips, Lyric videos', fix: hears ? null : { kind: 'helpers', need: ['speech'], label: 'Get helpers' } });

  items.push({ id: 'gpu', name: 'Graphics card', need: 'recommended', ok: !!card && card.gb >= 8,
    text: card ? `${card.name}, ${card.gb} GB. ${gpuNote(card.gb)}` : card === undefined ? 'Could not read an NVIDIA card. If you have one, install or update its driver. ' + NO_CARD : 'No NVIDIA card found. ' + NO_CARD,
    unlocks: 'Pictures, video and songs at a usable speed', fix: null });

  const ytOk = ytVersion != null;
  items.push({ id: 'ytdlp', name: 'Link helper', need: 'optional', ok: ytOk,
    text: ytOk ? (ytVersion ? `Version ${ytVersion}.` : 'It starts.') : ytHere ? 'Found, but it did not start.' : 'Not found. Needed to work from video links.',
    unlocks: 'Clips from a link, YouTube research',
    fix: ytOk ? null : { kind: 'helpers', need: ['ytdlp'], label: 'Get helpers', key: 'ytdlpDir', keyLabel: 'I already have it' } });

  const clipsOk = !!P.AGENT_APPS && exists(path.join(P.AGENT_APPS, 'openshorts', 'launch-local.py'));
  // Only old clip jobs still use it, so a PC without it never hears about it.
  if (clipsOk) items.push({ id: 'openshorts', name: 'Older clip maker', need: 'optional', ok: true, text: 'OpenShorts files found. New clips do not need it.', unlocks: 'Trying old clip jobs again', fix: null });

  const musicOk = musicModel(P);
  items.push({ id: 'musicmodel', name: 'A music model', need: 'optional', ok: musicOk,
    text: musicOk ? 'Music model file found.' : 'No music model found yet.',
    unlocks: 'Making songs', fix: musicOk ? null : { kind: 'page', hash: '#/models', label: 'Open Models' } });

  const me = owner();
  const profileOk = !!(me.name || me.artist || me.mainAccount || me.youtube.id);
  items.push({ id: 'profile', name: 'Your profile', need: 'optional', ok: profileOk,
    text: profileOk ? 'Started. You can add more in Settings.' : 'Empty. Your name, channel and accounts make prompts and posting fit you.',
    unlocks: 'YouTube research on your channel, posting defaults',
    fix: profileOk ? null : { kind: 'settings', label: 'Open Settings' } });

  const missing = items.filter((i) => !i.ok && i.need === 'required').map((i) => i.id);
  return { ok: true, items, missing, ready: missing.length === 0, at: new Date().toISOString() };
}

module.exports = { runSetupCheck, countModels, readGpu, gpuNote };
