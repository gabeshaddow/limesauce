// updates-check: report-only versions for Control > Health > Updates.
// Reads local versions by running each tool with its version flag, and the latest release from the
// project's public release page. Never installs anything; the only update action is yt-dlp -U on a click.
// A new LimeSauce is looked up too, once config/app-release.json names its public GitHub repo. It is only reported: the
// button opens that repo's releases page, built from the config and never from the answer. No download, no install.
'use strict';
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const TOOLS = [
  { id: 'yt-dlp', name: 'yt-dlp', args: ['--version'], latest: 'https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest', page: 'https://github.com/yt-dlp/yt-dlp/releases', canUpdate: true },
  { id: 'gallery-dl', name: 'gallery-dl', args: ['--version'], latest: 'https://codeberg.org/api/v1/repos/mikf/gallery-dl/releases/latest', page: 'https://codeberg.org/mikf/gallery-dl/releases' },
  { id: 'ffmpeg', name: 'ffmpeg', args: ['-version'], latest: null, page: 'https://ffmpeg.org/download.html' },
];

/** First version-looking token in a tool's output: 2025.10.22, 1.29.7, n7.1 or 9.0.1. */
function parseVersion(out) {
  const m = /(?:version\s+)?n?(\d{1,4}(?:\.\d+){1,3})/i.exec(String(out || ''));
  return m ? m[1] : null;
}
const norm = (v) => String(v || '').replace(/^v/i, '').trim();
/** "v0.4.0-beta.2+build" -> { nums: [0, 4, 0], pre: ['beta', '2'] }; null when it is not a version. */
function readVersion(v) {
  const m = /^(\d+(?:\.\d+)*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(norm(v));
  return m ? { nums: m[1].split('.').map(Number), pre: m[2] ? m[2].split('.') : [] } : null;
}
/** Is latest above local? Numbers count as numbers (2025.10.2 < 2025.10.22); a test version comes before the finished one
 *  (0.4.0-beta.2 < 0.4.0-beta.10 < 0.4.0), as in semver. */
function newer(latest, local) {
  const a = readVersion(latest), b = readVersion(local);
  if (!a || !b) return false;
  for (let i = 0; i < Math.max(a.nums.length, b.nums.length); i++) { const x = a.nums[i] || 0, y = b.nums[i] || 0; if (x !== y) return x > y; }
  if (!a.pre.length || !b.pre.length) return !a.pre.length && b.pre.length > 0;
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i++) {
    const x = a.pre[i], y = b.pre[i];
    if (x === undefined || y === undefined) return y === undefined;
    if (x === y) continue;
    const nx = /^\d+$/.test(x), ny = /^\d+$/.test(y);
    if (nx && ny) { if (Number(x) !== Number(y)) return Number(x) > Number(y); } else return nx === ny ? x > y : ny;
  }
  return false;
}

/** Where LimeSauce is published: { owner, repo } from config/app-release.json -> its fixed addresses, or null while it is
 *  empty or is not a plain GitHub name. */
function releasePlace(cfg) {
  const owner = String((cfg && cfg.owner) || '').trim(), repo = String((cfg && cfg.repo) || '').trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(owner) || !/^[A-Za-z0-9._-]{1,100}$/.test(repo) || /^\.+$/.test(repo)) return null;
  return { latest: `https://api.github.com/repos/${owner}/${repo}/releases/latest`, page: `https://github.com/${owner}/${repo}/releases` };
}
function readRelease(file = path.join(__dirname, 'config', 'app-release.json')) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function createUpdatesCheck({ bins, appVersion, fetchImpl = globalThis.fetch, run = null, release = readRelease(), ttlMs = 6 * 3600 * 1000, now = () => Date.now() }) {
  const exec = run || ((bin, args) => new Promise((resolve) => execFile(bin, args, { windowsHide: true, timeout: 15000 }, (err, out) => resolve(err ? null : String(out)))));
  const place = releasePlace(release);
  let cache = null; // a look at LimeSauce's own page that failed is tried again after 10 minutes
  const latestOf = async (url) => {
    if (!url) return null;
    const ac = new AbortController(); const t = setTimeout(() => ac.abort(), 6000);
    try { const r = await fetchImpl(url, { signal: ac.signal, headers: { accept: 'application/json', 'user-agent': 'limesauce-updates' } }); if (!r.ok) return null; const j = await r.json(); return norm(j.tag_name || j.name) || null; }
    catch { return null; } finally { clearTimeout(t); }
  };
  return {
    async check({ force = false } = {}) {
      if (!force && cache && now() - cache.at < ttlMs) return cache.data;
      const appLatest = place ? latestOf(place.latest).then((v) => (readVersion(v) ? v : null)) : null; // no release yet (404), offline or an odd tag: null
      const tools = await Promise.all(TOOLS.map(async (t) => {
        const bin = bins[t.id];
        const present = !!bin && fs.existsSync(bin);
        const local = present ? parseVersion(await exec(bin, t.args)) : null;
        const latest = await latestOf(t.latest);
        return { id: t.id, name: t.name, present, local, latest, behind: !!(local && latest && newer(latest, local)), page: t.page, canUpdate: !!t.canUpdate && present };
      }));
      const app = { name: 'LimeSauce', version: appVersion || null };
      if (place) { app.latest = await appLatest; app.behind = !!app.latest && newer(app.latest, app.version); app.page = place.page; }
      const data = { app, tools, at: new Date(now()).toISOString() };
      cache = { at: place && !app.latest ? now() - ttlMs + Math.min(ttlMs, 600000) : now(), data };
      return data;
    },
  };
}

module.exports = { createUpdatesCheck, parseVersion, newer, releasePlace, readRelease, TOOLS };
