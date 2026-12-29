'use strict';
// Single source of truth for every machine path Mission Control touches.
//
// Every root is derived from the user's home directory and the standard
// Windows environment (USERPROFILE, LOCALAPPDATA, APPDATA, OneDrive) with the
// values this machine used before Phase 8 as defaults. Each root can be
// overridden with a CC_* environment variable so the app can run on another
// account or drive without editing source.
//
// Folders a person picks in Settings > Local folders are saved in <data dir>/folders.json and win over
// the defaults (a CC_* variable still wins over both). ComfyUI with nothing saved is found in its usual
// install places, so a fresh PC with ComfyUI on C: works without setup.
//
// Config files under config/ (workspaces.json, local-apps.json, tool-guides.json,
// comfy-model-paths.yaml) use {HOME}, {AGENT_APPS}, {MODELS_ROOT} and {COMFY_ROOT};
// expand() fills them in for this PC.
//
// All values use forward slashes so they can be concatenated with '/' the way
// the existing modules do, and compared without worrying about separators.
const os = require('node:os');
const path = require('node:path');

function norm(p) { return String(p || '').replace(/\\/g, '/').replace(/\/+$/, ''); }
function j(...parts) { return norm(path.join(...parts)); }

/** Folders saved from Settings: { comfyRoot?, modelsRoot? }. Missing or broken file = nothing saved. */
function readFolders(dataDir) {
  try { const o = JSON.parse(require('node:fs').readFileSync(j(dataDir, 'folders.json'), 'utf8')); return o && typeof o === 'object' ? o : {}; } catch { return {}; }
}
/** The folder on PATH that holds exe, or ''. */
function onPath(exe, env = process.env, exists = require('node:fs').existsSync) {
  for (const d of String(env.PATH || env.Path || '').split(path.delimiter)) {
    if (!d) continue;
    try { if (exists(path.join(d, exe))) return norm(d); } catch { /* bad PATH entry */ }
  }
  return '';
}
/** ffmpeg's bin folder: the newest Hermes ffmpeg, else one on PATH, else `fallback` (callers report it missing). */
function findFfmpegDir(hermesTools, env = process.env, fallback = '') {
  const fs = require('node:fs');
  try {
    const dirs = fs.readdirSync(hermesTools).filter((n) => /^ffmpeg-/i.test(n)).sort().reverse();
    for (const d of dirs) if (fs.existsSync(j(hermesTools, d, 'bin', 'ffmpeg.exe'))) return j(hermesTools, d, 'bin');
  } catch { /* no Hermes tools */ }
  return onPath('ffmpeg.exe', env) || fallback || j(hermesTools, 'ffmpeg-9.0.1-win32-x64', 'bin');
}

/** The first ComfyUI portable install found in its usual places (D: first, as on the original PC). None: spare, the place
    LimeSauce puts one when asked (comfy-install.cjs), so it works at once without a restart. */
function findComfy(home, exists = require('node:fs').existsSync, spare = '') {
  if (process.env.CC_NO_FIND) return spare || j(home, 'ComfyUI_windows_portable', 'ComfyUI');
  const tries = ['D:/ComfyUI_windows_portable/ComfyUI', 'C:/ComfyUI_windows_portable/ComfyUI', j(home, 'ComfyUI_windows_portable', 'ComfyUI'), j(home, 'Desktop', 'ComfyUI_windows_portable', 'ComfyUI'), j(home, 'Downloads', 'ComfyUI_windows_portable', 'ComfyUI'), 'E:/ComfyUI_windows_portable/ComfyUI'];
  return tries.find((p) => { try { return exists(p); } catch { return false; } }) || spare || tries[0];
}

/** Xport Studio's program: its normal install folder first, a developer's own build last. An explicit CC_XPORT_ROOT wins.
    Found nowhere: the normal install place, so an install made while the app runs is seen at once. */
function findXport(localAppData, root, picked = false, exists = require('node:fs').existsSync) {
  const installed = j(localAppData, 'Programs', 'Xport Studio', 'Xport Studio.exe');
  const own = j(root, 'electron', 'dist', 'win-unpacked', 'Xport Studio.exe');
  if (picked) return own;
  return !exists(installed) && exists(own) ? own : installed;
}

/** Build the path table from an environment object (defaults to process.env). */
function build(env = process.env, home = os.homedir()) {
  const HOME = norm(env.CC_HOME || env.USERPROFILE || home);
  const LOCALAPPDATA = norm(env.LOCALAPPDATA || j(HOME, 'AppData', 'Local'));
  const APPDATA = norm(env.APPDATA || j(HOME, 'AppData', 'Roaming'));
  const ONEDRIVE = norm(env.CC_ONEDRIVE || env.OneDrive || env.ONEDRIVE || j(HOME, 'OneDrive'));
  const DESKTOP = j(ONEDRIVE, 'Desktop');

  const DATA_DIR = norm(env.CC_DATA_DIR || j(APPDATA, 'CommandCenter'));
  const saved = readFolders(DATA_DIR);
  const pick = (v) => (typeof v === 'string' && v.trim() ? v.trim() : '');
  // The model library moved out of OneDrive to <home>/models on 2026-10-18 (474 GB). Prefer it when it exists.
  // A library already on the (OneDrive) desktop is kept; a PC with neither gets <home>/models.
  const MODELS_ROOT = norm(env.CC_MODELS_ROOT || pick(saved.modelsRoot) || (require('node:fs').existsSync(j(HOME, 'models', '_model_browser')) || !require('node:fs').existsSync(j(DESKTOP, 'models')) ? j(HOME, 'models') : j(DESKTOP, 'models')));
  const COMFY_ROOT = norm(env.CC_COMFY_ROOT || pick(saved.comfyRoot) || findComfy(HOME, undefined, j(DATA_DIR, 'ComfyUI', 'ComfyUI')));
  const COMFY_PYTHON = norm(env.CC_COMFY_PYTHON || j(path.dirname(COMFY_ROOT), 'python_embeded', 'python.exe'));
  const HERMES_HOME = norm(env.CC_HERMES_HOME || j(LOCALAPPDATA, 'hermes'));
  const XPORT_ROOT = norm(env.CC_XPORT_ROOT || j(HOME, 'xport-studio-v2'));
  const AGENT_APPS = norm(env.CC_AGENT_APPS || pick(saved.agentApps) || j(HOME, 'agent-apps'));
  const HERMES_TOOLS = j(HERMES_HOME, 'tools');
  // Helpers fetched by the app (helpers.cjs) live in the data folder. A person who fetched one gets that one. On a PC with
  // none at all the path still points there, so a helper that arrives while the app runs works at once.
  const here = require('node:fs').existsSync;
  const HELPERS_DIR = j(DATA_DIR, 'helpers');
  const ffFetched = j(HELPERS_DIR, 'ffmpeg', 'bin'), ytFetched = j(HELPERS_DIR, 'ytdlp', 'yt-dlp.exe');
  const ffPicked = pick(saved.ffmpegDir) && here(j(saved.ffmpegDir, 'ffmpeg.exe')) ? saved.ffmpegDir : '';
  const FFMPEG_DIR = norm(env.CC_FFMPEG_DIR || ffPicked || (here(j(ffFetched, 'ffmpeg.exe')) ? ffFetched : findFfmpegDir(HERMES_TOOLS, env, ffFetched)));
  const ytLocal = j(AGENT_APPS, 'yt-dlp', 'yt-dlp.exe');
  const ytPicked = pick(saved.ytdlpDir) && here(j(saved.ytdlpDir, 'yt-dlp.exe')) ? j(saved.ytdlpDir, 'yt-dlp.exe') : '';
  const ytOnPath = here(ytFetched) || here(ytLocal) ? '' : onPath('yt-dlp.exe', env);
  const YTDLP = norm(env.CC_YTDLP || ytPicked || (here(ytFetched) ? ytFetched : here(ytLocal) ? ytLocal : ytOnPath ? j(ytOnPath, 'yt-dlp.exe') : ytFetched));
  const TOOLS_ROOT = norm(env.CC_TOOLS_ROOT || j(DESKTOP, 'Tools'));

  return {
    HOME, LOCALAPPDATA, APPDATA, ONEDRIVE, DESKTOP,
    // Model library (catalog, previews, studio outputs)
    MODELS_ROOT,
    MODELS_REPOS: j(MODELS_ROOT, 'Models'),
    STUDIO_DIR: j(MODELS_ROOT, '_model_browser'),
    // Captions made here and files brought in. The old folder name stays in use where it is already there.
    FACELESS_ROOT: j(MODELS_ROOT, !here(MODELS_ROOT.slice(0, 3)) || here(j(MODELS_ROOT, 'Faceless Youtube')) ? 'Faceless Youtube' : 'Captions and uploads'),
    HIGGSFIELD_DIR: j(MODELS_ROOT, 'Higgsfield FREE'),
    // ComfyUI portable install
    COMFY_ROOT, COMFY_PYTHON,
    // Hermes agent
    HERMES_HOME,
    HERMES_EXE: j(HERMES_HOME, 'hermes-agent', '.hermes', 'bin', 'hermes.exe'),
    HERMES_TOOLS,
    // Media tools: ffmpeg (bin folder with ffmpeg.exe and ffprobe.exe) and yt-dlp
    FFMPEG_DIR, YTDLP, HELPERS_DIR,
    HERMES_SCRIPTS: j(HERMES_HOME, 'scripts'),
    HERMES_ENV: j(HERMES_HOME, '.env'),
    // Other local repos
    XPORT_ROOT,
    XPORT_EXE: findXport(LOCALAPPDATA, XPORT_ROOT, !!env.CC_XPORT_ROOT),
    AGENT_APPS,
    FONTS_DIR: norm(path.join(__dirname, 'config', 'lyrics-fonts')),
    TOOLS_ROOT,
    // Obsidian vault candidates, in resolution order (vault-config.cjs owns the
    // full order: env -> hermes .env -> these).
    VAULT_CANDIDATES: [j(HOME, 'Documents', 'Obsidian Vault'), j(HOME, 'Documents', 'LimeSauce Vault')],
    // App state (%APPDATA%/CommandCenter)
    DATA_DIR,
    LOG_DIR: j(DATA_DIR, 'logs'),
    VAULT_BACKUPS: j(DATA_DIR, 'vault-backups'),
    // Kits (one folder per artist, client or account; index in DATA_DIR/kits.json, kits-core.cjs)
    KITS_DIR: norm(env.CC_KITS_DIR || j(DATA_DIR, 'kits')),
  };
}

const P = build();

/** The subset the renderer may see (plain folders, no key files). */
function forRenderer(p = P) {
  return {
    modelsRoot: p.MODELS_REPOS,
    modelsLibrary: p.MODELS_ROOT,
    comfyRoot: p.COMFY_ROOT,
    agentApps: p.AGENT_APPS,
    ffmpegDir: p.FFMPEG_DIR,
    facelessRoot: p.FACELESS_ROOT,
    // Where finished things go. The older pictures folder only where it is really there.
    higgsfieldDir: require('node:fs').existsSync(p.HIGGSFIELD_DIR) ? p.HIGGSFIELD_DIR : j(p.HOME, 'Videos', require('./app-folder.cjs').APP_FOLDER),
    vaultBackups: p.VAULT_BACKUPS,
  };
}

/**
 * A real python.exe for a child process. Never a bare 'python': in the app's PATH that resolves to the
 * WindowsApps store stub ("Python was not found", exit 9009). `need` picks the order:
 *   'stdlib' (launchers): CC_PYTHON, the Hermes tools python, ComfyUI's embedded python
 *   'pillow' (thumbnails): CC_PYTHON, ComfyUI's embedded python (has Pillow), the Hermes tools python
 * Returns the first file that exists, else null (callers say so instead of spawning the stub).
 */
function resolvePython(need = 'stdlib', env = process.env, p = env === process.env ? P : build(env)) {
  const fs = require('node:fs');
  const hermes = [];
  try {
    for (const d of fs.readdirSync(p.HERMES_TOOLS).filter((n) => /^python-\d/i.test(n)).sort().reverse()) hermes.push(j(p.HERMES_TOOLS, d, 'python.exe'));
  } catch { /* no Hermes tools dir */ }
  const order = need === 'pillow' ? [env.CC_PYTHON, p.COMFY_PYTHON, ...hermes]
    : [env.CC_PYTHON, ...hermes, p.COMFY_PYTHON];
  for (const c of order) if (c && !/[\\/]WindowsApps[\\/]/i.test(c) && fs.existsSync(c)) return c;
  return null;
}

/**
 * Config files say {HOME}, {AGENT_APPS}, {MODELS_ROOT} or {COMFY_ROOT} instead of one person's folders.
 * expand() fills them in for this PC, deep through objects and arrays.
 */
function expand(v, p = P) {
  if (typeof v === 'string') return v.replace(/\{(HOME|DESKTOP|AGENT_APPS|MODELS_ROOT|COMFY_ROOT)\}/g, (_, k) => p[k]);
  if (Array.isArray(v)) return v.map((x) => expand(x, p));
  if (v && typeof v === 'object') { const o = {}; for (const [k, x] of Object.entries(v)) o[k] = expand(x, p); return o; }
  return v;
}

/** ComfyUI's extra model paths for this PC: config/comfy-model-paths.yaml with its {TOKENS} filled, written to the data dir. */
function comfyModelPathsFile(p = P, configDir = path.join(__dirname, 'config')) {
  const fs = require('node:fs');
  const out = j(p.DATA_DIR, 'comfy-model-paths.yaml');
  try {
    const text = expand(fs.readFileSync(path.join(configDir, 'comfy-model-paths.yaml'), 'utf8'), p);
    fs.mkdirSync(p.DATA_DIR, { recursive: true });
    fs.writeFileSync(out, text);
  } catch { /* ComfyUI starts without the extra paths */ }
  return out;
}

module.exports = { ...P, build, forRenderer, norm, resolvePython, findComfy, findXport, findFfmpegDir, onPath, expand, comfyModelPathsFile };
