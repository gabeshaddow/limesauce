'use strict';
// no-window.cjs — make every child process the app starts invisible by default.
// Windows Terminal is the default console host on this machine, so a console
// program (powershell, nvidia-smi, ffmpeg, python, git, wsl...) started from the
// GUI app without windowsHide pops a terminal window for a split second.
// Required first in main.js, before any module destructures child_process, so
// spawn/exec/execFile/fork (and the Sync variants) default to windowsHide: true.
// A caller that explicitly passes windowsHide: false still gets a window.

const cp = require('child_process');
const util = require('util');

const FLAG = Symbol.for('cc.noWindow.installed');

function withHide(opts) {
  if (opts == null) return { windowsHide: true };
  if (opts.windowsHide !== undefined) return opts;
  return { ...opts, windowsHide: true };
}

const isOpts = (v) => v != null && typeof v === 'object' && !Array.isArray(v);

/** Arguments with windowsHide defaulted. hasArgv: (cmd, args?, opts?, cb?) vs exec's (cmd, opts?, cb?). */
function patchArgs(args, hasArgv) {
  const a = Array.from(args);
  if (!hasArgv) {
    if (isOpts(a[1])) a[1] = withHide(a[1]);
    else if (a[1] == null && a.length > 2) a[1] = withHide(null);
    else a.splice(1, a.length === 2 && a[1] === undefined ? 1 : 0, withHide(null));
    return a;
  }
  if (Array.isArray(a[1]) || (a[1] == null && a.length > 2)) {
    if (isOpts(a[2])) a[2] = withHide(a[2]);
    else if (a[2] == null && a.length > 3) a[2] = withHide(null);
    else a.splice(2, a.length === 3 && a[2] === undefined ? 1 : 0, withHide(null));
  } else if (isOpts(a[1])) {
    a[1] = withHide(a[1]);
  } else {
    a.splice(1, a.length === 2 && a[1] === undefined ? 1 : 0, withHide(null));
  }
  return a;
}

function install(mod = cp, platform = process.platform) {
  if (platform !== 'win32' || mod[FLAG]) return mod;
  const wrap = (name, hasArgv) => {
    const orig = mod[name];
    if (typeof orig !== 'function') return;
    const fn = function (...args) { return orig.apply(this, patchArgs(args, hasArgv)); };
    Object.defineProperty(fn, 'name', { value: name });
    const custom = orig[util.promisify.custom];
    if (typeof custom === 'function') fn[util.promisify.custom] = (...args) => custom(...patchArgs(args, hasArgv));
    mod[name] = fn;
  };
  for (const n of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'fork']) wrap(n, true);
  for (const n of ['exec', 'execSync']) wrap(n, false);
  mod[FLAG] = true;
  return mod;
}

module.exports = { install, withHide, patchArgs };
