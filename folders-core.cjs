'use strict';
// Folders a person picks in Settings > Local folders (ComfyUI and the model library).
// Saved in <data dir>/folders.json; paths.cjs reads it at start, so a change takes effect after a restart.
const fs = require('node:fs');
const path = require('node:path');

const KEYS = { comfyRoot: 'ComfyUI', modelsRoot: 'Model library', agentApps: 'Helper apps', ffmpegDir: 'ffmpeg', ytdlpDir: 'yt-dlp', vaultRoot: 'Obsidian vault' };
const norm = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '');

/** ComfyUI is the folder holding main.py. The portable install's outer folder is accepted too, and the one Extract All puts around it. */
function resolveComfy(dir, exists = fs.existsSync) {
  const d = norm(dir);
  if (exists(d + '/main.py')) return d;
  for (const sub of ['/ComfyUI', '/ComfyUI_windows_portable/ComfyUI']) if (exists(d + sub + '/main.py')) return d + sub;
  return null;
}

function read(dataDir) {
  try { const o = JSON.parse(fs.readFileSync(path.join(dataDir, 'folders.json'), 'utf8')); return o && typeof o === 'object' ? o : {}; } catch { return {}; }
}

function write(dataDir, obj) {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'folders.json');
  fs.writeFileSync(file + '.tmp', JSON.stringify(obj, null, 2));
  fs.renameSync(file + '.tmp', file);
}

/** Check and save one folder. Returns { ok, path, restart } or { ok:false, error }. needs: 'openshorts' = the folder must hold OpenShorts. */
function saveFolder(dataDir, key, dir, { needs = null, exists = fs.existsSync, isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } } } = {}) {
  if (!KEYS[key]) return { ok: false, error: 'Unknown folder.' };
  if (!dir || !isDir(dir)) return { ok: false, error: 'That folder does not exist.' };
  let chosen = norm(dir);
  if (key === 'comfyRoot') {
    chosen = resolveComfy(dir, exists);
    if (!chosen) return { ok: false, error: 'That is not a ComfyUI folder. Pick the one called ComfyUI_windows_portable.' };
  }
  if (key === 'ffmpegDir') {
    chosen = [chosen, chosen + '/bin'].find((d) => exists(d + '/ffmpeg.exe') && exists(d + '/ffprobe.exe'));
    if (!chosen) return { ok: false, error: 'That folder needs both ffmpeg.exe and ffprobe.exe. Pick the bin folder from the ffmpeg download.' };
  }
  if (key === 'ytdlpDir' && !exists(chosen + '/yt-dlp.exe')) return { ok: false, error: 'yt-dlp.exe is not in that folder. Pick the folder that holds it.' };
  if (key === 'agentApps') {
    // The OpenShorts folder itself is an easy one to pick. The helper apps are looked for in the folder around it.
    const inside = exists(chosen + '/launch-local.py');
    if (inside && /\/openshorts$/i.test(chosen)) chosen = chosen.replace(/\/[^/]+$/, '');
    else if (inside) return { ok: false, error: 'That is OpenShorts itself. Name its folder openshorts, then pick the folder around it.' };
    if (needs === 'openshorts' && !exists(chosen + '/openshorts/launch-local.py')) return { ok: false, error: 'OpenShorts is not in that folder. Pick the folder that holds the openshorts folder.' };
  }
  write(dataDir, { ...read(dataDir), [key]: chosen });
  // agents: the one folder LimeSauce writes in, for the page to say.
  if (key === 'vaultRoot') return { ok: true, path: chosen, agents: require('./vault-layout.cjs').noteVault(chosen, dataDir), restart: true };
  return { ok: true, path: chosen, restart: true };
}

/** Forget a saved folder, so the app goes back to finding it by itself. */
function resetFolder(dataDir, key) {
  if (!KEYS[key]) return { ok: false, error: 'Unknown folder.' };
  const o = read(dataDir);
  delete o[key];
  write(dataDir, o);
  return { ok: true, restart: true };
}

/** Knowledge first run: make a new, empty Obsidian vault (a plain folder with a welcome note and an Inbox)
    and save it as the vault. Never touches a folder that already has files in it. */
function createVault(dataDir, parentDir, { name = 'LimeSauce Vault', now = () => new Date() } = {}) {
  if (!parentDir) return { ok: false, error: 'No folder to make the vault in.' };
  const dir = norm(path.join(parentDir, name));
  let existing = [];
  try { existing = fs.readdirSync(dir); } catch { /* new folder */ }
  if (existing.length) return { ok: false, error: 'A folder called ' + name + ' already has files in it. Pick it as your vault instead, or move it first.' };
  fs.mkdirSync(path.join(dir, 'Inbox'), { recursive: true });
  const day = now().toISOString().slice(0, 10);
  fs.writeFileSync(path.join(dir, 'Welcome.md'), [
    '# Welcome', '',
    'This is your LimeSauce vault, made on ' + day + '. It is a normal Obsidian vault: plain notes in a folder on this PC.', '',
    '- Open it in Obsidian with Open folder as vault, and pick this folder.',
    '- Notes you save from LimeSauce land in Inbox.',
    '- Notes in LimeSauce shows a map of your notes, and you can ask questions about them.', '',
  ].join('\n'));
  write(dataDir, { ...read(dataDir), vaultRoot: dir });
  const agents = require('./vault-layout.cjs').noteVault(dir, dataDir);
  return { ok: true, path: dir, agents, restart: true };
}

module.exports = { KEYS, read, saveFolder, resetFolder, resolveComfy, createVault };
