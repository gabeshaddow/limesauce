'use strict';
// Which files belong to this repo. With git: tracked and new files, without the ignored ones. In a copy that was downloaded
// as a zip there is no git: then every file in the folder, without what gets installed or built.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const ask = (args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', windowsHide: true, maxBuffer: 1e8, stdio: ['ignore', 'pipe', 'ignore'] }).split('\0').filter(Boolean);
/** Is this folder itself a git checkout? A zip unpacked inside somebody else's repo is not. */
const HAS_GIT = fs.existsSync(path.join(ROOT, '.git')) && (() => { try { ask(['ls-files', '-c', '-z', '--', 'package.json']); return true; } catch { return false; } })();
const LEFT_OUT = /^(node_modules|dist|\.git|\.cache|proof|__pycache__)$/;
const walk = (at) => fs.readdirSync(path.join(ROOT, at), { withFileTypes: true })
  .flatMap((e) => (LEFT_OUT.test(e.name) || /\.log$/.test(e.name) ? [] : e.isDirectory() ? walk(at + e.name + '/') : [at + e.name]));
const repoFiles = () => (HAS_GIT ? ask(['ls-files', '-co', '--exclude-standard', '-z']).filter((f) => fs.existsSync(path.join(ROOT, f))) : walk(''));

module.exports = { HAS_GIT, repoFiles };
