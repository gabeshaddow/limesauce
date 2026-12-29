'use strict';
// A Node to run helper scripts with. A PC that only has LimeSauce installed has no Node.js, but Electron
// is one: the app's own exe started with ELECTRON_RUN_AS_NODE=1 behaves as plain Node (node:sqlite included).
// Scripts that need node:sqlite use the app's own Node first (an older system Node has no node:sqlite); everything
// else (yt-dlp, the motion renderer) uses system Node when it is there. CC_SYSTEM_NODE overrides both.
const fs = require('node:fs');
const path = require('node:path');

/** node.exe installed on this PC, or null. */
function findSystemNode(env = process.env, exists = fs.existsSync) {
  const cands = [env.CC_SYSTEM_NODE, 'C:/Program Files/nodejs/node.exe', path.join(env.ProgramFiles || 'C:/Program Files', 'nodejs', 'node.exe')].filter(Boolean);
  return cands.find((p) => { try { return exists(p); } catch { return false; } }) || null;
}

/**
 * { bin, env }: what to spawn, and the extra environment that spawn must carry (pass it on with nodeEnv()).
 * Without the extra environment the app's exe would open a second LimeSauce window instead of running the script.
 */
function nodeRuntime({ sqlite = false, env = process.env, exists = fs.existsSync, versions = process.versions, execPath = process.execPath } = {}) {
  const self = versions.electron ? { bin: execPath, env: { ELECTRON_RUN_AS_NODE: '1' } } : { bin: execPath, env: {} };
  if (sqlite && !env.CC_SYSTEM_NODE) return self;
  const sys = findSystemNode(env, exists);
  if (sys) return { bin: sys, env: {} };
  return self;
}

/** The full environment for a child that is, or that itself starts, the Node from nodeRuntime(). */
function nodeEnv(extra = {}, rt = nodeRuntime()) { return { ...process.env, ...rt.env, ...extra }; }

module.exports = { findSystemNode, nodeRuntime, nodeEnv };
