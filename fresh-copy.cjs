'use strict';
// A second copy that starts like a new PC: start the app with --fresh=C:/some/folder
// Everything it reads and writes (settings, keys, models, notes, downloads, browser data) stays inside that folder, and it
// does not look for programs that are already on this PC. Your normal LimeSauce is not touched and can stay open.
// main.js calls this before it loads anything that reads a path. Without --fresh nothing changes.
const fs = require('node:fs');
const path = require('node:path');

const folderFrom = (argv) => { const a = (argv || []).find((x) => /^--fresh=./.test(String(x))); return a ? path.resolve(String(a).slice(8).replace(/^"|"$/g, '')) : ''; };

/** The environment such a copy runs with. */
function freshEnv(dir, env = process.env) {
  const j = (...p) => path.join(dir, ...p);
  const windir = env.SystemRoot || env.windir || 'C:\\Windows';
  const out = { ...env,
    USERPROFILE: dir, HOME: dir, HOMEDRIVE: path.parse(dir).root.replace(/[\\/]+$/, ''), HOMEPATH: dir.slice(path.parse(dir).root.length - 1),
    APPDATA: j('AppData', 'Roaming'), LOCALAPPDATA: j('AppData', 'Local'), OneDrive: j('OneDrive'),
    CC_APPDATA: j('AppData', 'Roaming'), CC_DATA_DIR: j('AppData', 'Roaming', 'CommandCenter'), CC_NO_FIND: '1', CC_NOTIFY: 'off',
    TEMP: j('AppData', 'Local', 'Temp'), TMP: j('AppData', 'Local', 'Temp'),
    CC_COMFY_PORT: '8388', SIQ_PORT: '37931', CC_OLLAMA_URL: 'http://127.0.0.1:11534',
    PATH: [path.join(windir, 'System32'), windir, path.join(windir, 'System32', 'WindowsPowerShell', 'v1.0')].join(path.delimiter) };
  // Settings made for the normal copy would lead back to it.
  for (const k of Object.keys(out)) if (/^(Path|OBSIDIAN_VAULT_PATH|CC_(HOME|MODELS_ROOT|COMFY_ROOT|COMFY_PYTHON|HERMES_HOME|XPORT_ROOT|AGENT_APPS|FFMPEG_DIR|YTDLP|TOOLS_ROOT|KITS_DIR|ONEDRIVE)|FFMPEG|FFMPEG_DIR|SPK_MODEL|YUNET_MODEL|OLLAMA_(MODELS|HOST)|ONEDRIVE)$/.test(k)) delete out[k];
  return out;
}

/** Turns this process into a fresh copy when it was started with --fresh=folder. Returns the folder, or ''. */
function apply({ argv = process.argv, env = process.env, app = null, exit = process.exit } = {}) {
  const dir = folderFrom(argv);
  if (!dir) {
    // Asked for a fresh copy but named no folder: stop, never fall back to the real data.
    if ((argv || []).some((a) => /^--fresh(=|$)/i.test(String(a)))) {
      if (app) require('electron').dialog.showErrorBox('LimeSauce', 'A fresh copy needs a folder, like this: --fresh=C:\\LimeSauce-test');
      exit(1);
    }
    return '';
  }
  const next = freshEnv(dir, env);
  for (const k of Object.keys(env)) if (!(k in next)) delete env[k];
  Object.assign(env, next);
  for (const d of ['AppData/Roaming/CommandCenter', 'AppData/Local/Temp', 'Documents', 'Videos', 'Pictures', 'Music', 'Downloads', 'Desktop']) fs.mkdirSync(path.join(dir, d), { recursive: true });
  if (app) {
    app.setPath('appData', env.APPDATA);
    app.setPath('temp', env.TEMP);
    app.setPath('userData', path.join(env.APPDATA, 'LimeSauce'));
    for (const [k, d] of [['documents', 'Documents'], ['videos', 'Videos'], ['pictures', 'Pictures'], ['music', 'Music'], ['downloads', 'Downloads'], ['desktop', 'Desktop']]) app.setPath(k, path.join(dir, d));
  }
  return dir;
}

module.exports = { folderFrom, freshEnv, apply };
