'use strict';
// "Update now" in the top bar. Works for a copy people got from GitHub, with git or as a ZIP. It only starts on a click.
// This part checks that an update can work, opens self-update-run.cjs in its own window, and then LimeSauce closes: npm cannot
// replace Electron while it runs. That window gets the new version, builds it and opens LimeSauce again.
const fs = require('node:fs');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');

const VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/;
/** Files an install or a build writes itself. Changes in them are not the person's own. */
const MADE = ['package-lock.json', 'renderer2/package-lock.json', 'THIRD-PARTY-LICENSES.txt'];
const ask = (bin, args, cwd) => new Promise((resolve) => execFile(bin, args, { cwd, windowsHide: true, timeout: 20000, shell: false }, (e, out) => resolve(e ? null : String(out).trim())));

function createSelfUpdate({ dir, packaged, release, pid = process.pid, args = [], run = ask, open = null, platform = process.platform }) {
  const slug = release && release.owner && release.repo ? release.owner + '/' + release.repo : '';
  /** How this copy can update itself: { way: 'git' | 'zip' } or { way: null, why }. */
  async function how() {
    const no = (why) => ({ way: null, why });
    if (packaged || !slug) return no('This copy is not one from GitHub, so it cannot update itself.');
    if (platform !== 'win32') return no('Updating with one click only works on Windows so far.');
    if (/["%]/.test(dir)) return no('The name of the LimeSauce folder has a sign in it that stops this. Update by hand.');
    try { fs.accessSync(dir, fs.constants.W_OK); } catch { return no('LimeSauce may not write in its own folder. Update by hand.'); }
    if (!(await run('node', ['--version'], dir))) return no('Node.js was not found. Install it from nodejs.org, then try again.');
    if (!fs.existsSync(path.join(dir, '.git'))) return { way: 'zip' };
    const from = await run('git', ['config', '--get', 'remote.origin.url'], dir);
    if (from == null) return no('Git was not found, or this copy has no link to GitHub. Update by hand.');
    if (!new RegExp('[/:]' + slug.replace(/[.]/g, '\\.') + '(\\.git)?/?$', 'i').test(from)) return no('This copy comes from another GitHub page. Update by hand.');
    const changed = await run('git', ['status', '--porcelain', '--untracked-files=no'], dir);
    if (changed == null) return no('Git could not read this copy. Update by hand.');
    if (changed.split('\n').map((l) => l.trim().replace(/^\S+\s+/, '')).some((f) => f && !MADE.includes(f))) return no('You changed some of the files of LimeSauce. Update by hand, so your changes stay.');
    return { way: 'git' };
  }
  async function start(version) {
    if (!VERSION.test(String(version || ''))) return { ok: false, error: 'There is no new version to get.' };
    const h = await how();
    if (!h.way) return { ok: false, error: h.why };
    const job = Buffer.from(JSON.stringify({ dir, slug, version, way: h.way, pid, args })).toString('base64url');
    const go = open || (() => new Promise((resolve, reject) => {
      const p = spawn('cmd.exe', ['/d', '/s', '/c', `"start "Updating LimeSauce" /D "${dir}" node "${path.join(dir, 'self-update-run.cjs')}" ${job}"`], { windowsVerbatimArguments: true, windowsHide: true, stdio: 'ignore' });
      p.on('error', reject); p.on('close', (c) => (c ? reject(new Error('code ' + c)) : resolve()));
    }));
    try { await go(job); } catch (e) { return { ok: false, error: 'The update window did not open: ' + e.message }; }
    return { ok: true };
  }
  return { how, start };
}
module.exports = { createSelfUpdate, MADE, VERSION };
