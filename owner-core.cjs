'use strict';
// Who this copy of LimeSauce belongs to: their YouTube channel, main posting account, artist name,
// social handles and a line about what they make. Saved in <data dir>/owner.json, never in the repo,
// so a fresh install starts blank and nothing in the code names one person.
// Read once per process (Studio IQ runs in its own process): a change takes effect after a restart.
const fs = require('node:fs');
const path = require('node:path');

// The nine platforms of accounts-platforms.cjs, by the names older readers use. The account list itself lives in
// accounts.json (accounts-store.cjs); `socials` here is a copy kept for the modules that still read owner.json.
const SOCIAL_PLATFORMS = ['Instagram', 'TikTok', 'YouTube', 'X', 'Threads', 'Facebook', 'LinkedIn', 'Bluesky', 'Pinterest'];
const MAX_SOCIALS = 500;
const BLANK = {
  name: '',          // the person, for prompts ("You are helping <name>")
  artist: '',        // default artist name on lyric videos and song releases
  mainAccount: '',   // default Post account id
  about: '',         // one line on what they make, used by idea and coach prompts
  github: '',        // GitHub username — the top bar links github.com/<github>
  youtube: { id: '', handle: '', name: '' },
  socials: [],       // [{ platform, handle }]
};

const str = (v, max = 300) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const handle = (v) => str(v, 80).replace(/^@+/, '');
// A GitHub username: accept a pasted profile URL (any scheme), a bare github.com/ path or @handle.
const githubName = (v) => str(v, 80).replace(/^@+/, '').replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/^github\.com\//i, '').replace(/^\/+|\/+$/g, '');

/** Clean any input into the owner shape. Unknown fields are dropped. */
function clean(o) {
  const src = o && typeof o === 'object' ? o : {};
  const yt = src.youtube && typeof src.youtube === 'object' ? src.youtube : {};
  const id = str(yt.id, 40);
  return {
    name: str(src.name, 80),
    artist: str(src.artist, 80),
    mainAccount: str(src.mainAccount, 80),
    about: str(src.about, 600),
    github: githubName(src.github),
    youtube: { id: /^UC[A-Za-z0-9_-]{22}$/.test(id) ? id : '', handle: handle(yt.handle), name: str(yt.name, 120) },
    socials: (Array.isArray(src.socials) ? src.socials : [])
      .map((s) => ({ platform: SOCIAL_PLATFORMS.find((p) => p.toLowerCase() === str(s && s.platform, 20).toLowerCase()) || '', handle: handle(s && s.handle) }))
      .filter((s) => s.platform && s.handle).slice(0, MAX_SOCIALS),
  };
}

let cached = null;

function fileFor(dataDir) { return path.join(dataDir, 'owner.json'); }

function read(dataDir) {
  try { return clean(JSON.parse(fs.readFileSync(fileFor(dataDir), 'utf8'))); } catch { return clean(BLANK); }
}

function write(dataDir, o) {
  const next = clean(o);
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(fileFor(dataDir) + '.tmp', JSON.stringify(next, null, 2));
  fs.renameSync(fileFor(dataDir) + '.tmp', fileFor(dataDir));
  cached = null; // owner() re-reads; modules that captured it at load see it after a restart
  return next;
}

/** Save only the fields given; the rest stay as saved. Accounts keep their own list, so socials are never taken from here. */
function patch(dataDir, p) {
  const cur = read(dataDir);
  return write(dataDir, { ...cur, ...(p || {}), socials: cur.socials });
}

/** This process's owner (paths.cjs data dir), read once. */
function owner() {
  if (!cached) cached = read(require('./paths.cjs').DATA_DIR);
  return cached;
}

/** Tests: fix this process's owner before loading modules that read it, so no test depends on the machine's owner.json. */
function useForThisProcess(o) { cached = clean(o); return cached; }

/** The YouTube channel Studio IQ treats as "mine": { id, handle: '@x', name }. id '' = not set. */
function ownChannel(o = owner()) {
  const y = o.youtube;
  return { id: y.id, handle: y.handle ? '@' + y.handle : '', name: y.name || y.handle || '' };
}

module.exports = { BLANK, SOCIAL_PLATFORMS, MAX_SOCIALS, clean, read, write, patch, owner, ownChannel, fileFor, useForThisProcess };
