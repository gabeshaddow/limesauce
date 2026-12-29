'use strict';
// settings-backup.cjs: Settings > Folders > Backup. "Save a backup" copies the owner's own settings and creations into a
// folder they pick; "Put a backup back" checks such a folder and puts it in place at the NEXT app start, before anything
// reads those files (atStart(), called by main.js ahead of paths.cjs).
// - Only names on the list below are ever saved or put back. Secrets live in files that are not on it (*.bin, llm-keys.json,
//   security.json, studio-iq-token.json, studio-iq-oauth.json, agent-bridge.json, brain-access.json). As a second lock, a field that is named
//   like a secret or looks like a key is left out, and putting a backup back keeps the value this PC has now.
// - Left out on purpose: caches, logs, databases, job lists, chats (they can quote locked notes), made media, the folders
//   programs are started from, and the notes map (it decides where agents may write).
// - A backup folder is not trusted: listed names only, no links, exact size and checksum, JSON must parse. An address of another
//   computer in it becomes a file that is not there: Windows can send the person's sign-in to a computer it opens a file on.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');

const VERSION = 1;
const MANIFEST = 'limesauce-backup.json';
const PREFS = 'preferences.json';
const PENDING = 'restore-pending', CHECKED = 'restore-checked', PREFS_WAITING = 'restore-prefs.json', RESULT = 'restore-result.json';
const PREFS_CHANNEL = 'cc:settings:prefs', PREFS_ENV = 'LS_WINDOW_SETTINGS_WAITING';
const OWNER = 'picked-by.json', MARK = 'before-restore.json', BEFORE = /^before-restore [\d -]+$/;
const MB = 1024 * 1024;
const LIMITS = { manifest: 8 * MB, json: 64 * MB, text: 2 * MB, picture: 64 * MB, prefs: 4 * MB, pref: 1 * MB, files: 20000 };

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const words = (e) => (e && e.code === 'ENOSPC' ? 'the disk is full' : e && e.code === 'ENOENT' ? 'a file it needs is missing' : e && ['EBUSY', 'EPERM', 'EACCES'].includes(e.code) ? 'another program is using it' : String((e && e.message) || e));

// ---------- what is in a backup ----------
const okFolder = (p) => typeof p === 'string' && /^[a-z]:[\\/]/i.test(p) && (() => { try { return fs.statSync(p).isDirectory(); } catch { return false; } })();
const pictureHere = (f) => (typeof f === 'string' && /^[a-z]:[\\/]/i.test(f) && fs.existsSync(f) ? f : null);
// only: just these fields are saved, and the rest of the file on this PC stays as it is (base: the rest when there is no file). fix: runs before it is put in place.
const FILES = {
  'accounts.json': { label: 'Accounts' },
  'home-accounts.json': { label: 'Accounts' },
  'owner.json': { label: 'Your profile' },
  'post-accounts.json': { label: 'Post accounts' },
  'presets.json': { label: 'Presets' },
  'clips-presets.json': { label: 'Presets' },
  'studio-presets-user.json': { label: 'Presets', any: true },
  // Only what readPersonal would use is put back, so a changed backup cannot bring in anything else.
  'model-presets.json': { label: 'Model settings', fix: (d) => { const { doc } = require('./model-presets.cjs').cleanPersonal(d); return doc ? JSON.parse(JSON.stringify(doc)) : {}; } },
  'shrink-presets.json': { label: 'Presets', any: true },
  'viral-styles.json': { label: 'Clip looks' },
  'template-prefs.json': { label: 'Templates' },
  'recipe-defaults.json': { label: 'Recipes' },
  'prompt-library.json': { label: 'Prompts' },
  'projects.json': { label: 'Projects' },
  'edit-projects.json': { label: 'Editor projects' },
  // The videos stay where they are: the Clips page shows such a project and asks where its video is now. What was already saved
  // (exports) belongs to this PC. The ids become file names, so only real ones come in. A small picture that is not here is left empty.
  'clipper.json': { label: 'Clips projects', only: ['projects'], base: { v: 1, speeds: {}, exports: [] }, fix: (d) => ({ projects: (Array.isArray(d.projects) ? d.projects : []).filter((p) => isObj(p) && /^[a-f0-9]{12}$/.test(p.id)).map((p) => ({ ...p, poster: pictureHere(p.poster), clips: (Array.isArray(p.clips) ? p.clips : []).filter(isObj).map((c) => ({ ...c, poster: pictureHere(c.poster) })) })) }) },
  'variant-groups.json': { label: 'Version tests' },
  'pipeline.json': { label: 'Plans' },
  'kits.json': { label: 'People' },
  'script-library.json': { label: 'Scripts' },
  // The pictures come along, so their addresses must point at this PC's own folder.
  'shot-library.json': { label: 'Shots', fix: (d, { dataDir }) => ({ ...d, refs: (Array.isArray(d.refs) ? d.refs : []).filter(isObj).map((r) => ({ ...r, file: path.join(dataDir, 'shot-library', 'refs', path.basename(String(r.file || ''))) })) }) },
  'lyric-songs.json': { label: 'Lyric videos' },
  'assets.json': { label: 'Library names and tags' },
  'favorites.json': { label: 'Favorites', any: true },
  'idea-feedback.json': { label: 'Ideas' },
  'idea-links.json': { label: 'Ideas' },
  'studio-iq-topics.json': { label: 'Topics' },
  'yt-suite.json': { label: 'Channels you watch', only: ['competitorList'], base: { keywords: {}, niches: {}, competitors: null, audit: null, titles: null } },
  'schedules-dismissed.json': { label: 'Automations', any: true },
  'agent-caps.json': { label: 'Agents' },
  'budgets.json': { label: 'Spending limits' },
  'chat-model.json': { label: 'Chat model' },
  'notify.json': { label: 'Phone updates', only: ['settings'] },
  'downloads.json': { label: 'Download settings', only: ['settings'] },
  // Never the folders programs are started from (ffmpeg, yt-dlp, ComfyUI, helper apps).
  'folders.json': { label: 'Folders', only: ['modelsRoot', 'vaultRoot'], fix: (d) => Object.fromEntries(Object.entries(d).filter(([, p]) => okFolder(p))) },
};
for (const n of ['brand-kits', 'health', 'model-examples', 'panel-examples', 'post-accounts', 'viral-style-accounts', 'youtube-research']) FILES['personal/' + n + '.json'] = { label: 'Personal lists' };

const KIT_ID = '[a-z0-9][a-z0-9-]{0,63}';
const PICTURE = '[\\p{L}\\p{N}_(][\\p{L}\\p{N} ._()-]{0,120}\\.(?:png|jpe?g|webp|svg)';
const PATTERNS = [
  { re: new RegExp(`^kits/${KIT_ID}/kit\\.json$`), label: 'People' },
  { re: new RegExp(`^kits/${KIT_ID}/README\\.md$`), label: 'People', kind: 'text' },
  { re: new RegExp(`^kits/${KIT_ID}/(?:faces|style-refs|brand|character-sheet)/${PICTURE}$`, 'iu'), label: 'People', kind: 'picture' },
  { re: /^shot-library\/refs\/[a-f0-9]{12}\.(?:png|jpg|jpeg|webp)$/, label: 'Shots', kind: 'picture' },
  { re: /^lyric-projects\/[a-f0-9]{20}\.json$/, label: 'Lyric videos' },
  { re: /^clipper-words\/[a-f0-9]{12}\.json$/, label: 'Clips projects' }, // the captions of a Clips project
];
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i; // names Windows keeps for itself

/** The rule for one name, or null when it is not on the list. Names use forward slashes. */
function ruleFor(name) {
  if (typeof name !== 'string' || name.length > 300 || name.includes('..') || name.split('/').some((s) => RESERVED.test(s))) return null;
  if (Object.hasOwn(FILES, name)) return { kind: 'json', ...FILES[name] };
  const p = PATTERNS.find((x) => x.re.test(name));
  return p ? { kind: 'json', label: p.label, ...(p.kind ? { kind: p.kind } : {}) } : null;
}

// Window settings (localStorage). Not here: yes answers to warnings and licences, the notes lock timer, histories.
const PREF_KEYS = Object.freeze([
  'cc-theme-v2', 'cc-reduced-motion', 'cc-sounds', 'ls-text-size', 'ls-rail-collapsed',
  'ls.home.order', 'ls.home.sizes', 'ls.home.amikaHidden', 'cc-profile-avatar', 'ls-profile-name', 'ls-welcome-seen', 'ls.setupHidden',
  'ls-library-layout', 'limesauce.prompts.tab', 'ls.music.tab', 'ls.music.maker', 'ls.dl.choice', 'ls.effects.adult', 'ls.easyVideo.form', 'ls.studio.hidden',
  'ohf.advanced', 'openhiggsfield.settings.v1', 'openhiggsfield.active.v2', 'openhiggsfield.imagePrompt.v1', 'openhiggsfield.videoPrompt.v1', 'openhiggsfield.videoPrompt.moves',
]);
/** The Create page notes here which movement line it added to the video prompt. It belongs to that prompt, so the two go in together. */
const PROMPT_KEY = 'openhiggsfield.videoPrompt.v1', MOVES_KEY = 'openhiggsfield.videoPrompt.moves';

// ---------- secrets ----------
const SECRET_NAME = /(token|secrets?|passwords?|passwd|pwd|passphrase|apikeys?|accesskeys?|privatekeys?|secretkeys?|authorization|auth|bearer|credentials?|webhooks?|webhookurl|cookies?|sessionid)$/;
const SECRET_VALUES = [
  /\b(?:gh[pousr]_|hf_|gsk_|r8_|xai-|apify_api_)[A-Za-z0-9]{20,}/, /\b(?:github_pat_|xox[abeprs]-|glpat-|nvapi-|GOCSPX-)[A-Za-z0-9_-]{16,}/, /\bAIza[A-Za-z0-9_-]{30,}/, /\bAKIA[A-Z0-9]{16}\b/,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}/i, /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/, /discord(?:app)?\.com\/api\/webhooks\//i, /hooks\.slack\.com\/services\//i, /-----BEGIN [A-Z ]*PRIVATE KEY/,
  /\bya29\.[A-Za-z0-9_-]{16,}/, /\b1\/\/0[A-Za-z0-9_-]{20,}/, /\b\d{8,10}:[A-Za-z0-9_-]{35}(?![A-Za-z0-9_-])/, /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/, // Google sign-in, Telegram bot, SendGrid
  // In a link: ?api_key=... or name:password@. Not YOUR_KEY and the like, and a plain ?key= only with a digit in it.
  /[?&#;](?:x[-_])?(?:api[-_]?key|access[-_]?key|(?:(?:access|auth|refresh|id|bot|api|client|session)[-_]?)?token|(?:(?:client|app)[-_]?)?secret|password|passwd|pwd|auth)=(?!your|my[-_]|%7b|[<{[])[^&\s#"']{8,}/i,
  /[?&]key=(?=[^&\s#"']*\d)[^&\s#"']{16,}/i, /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s\/:@]{1,200}:[^\s\/@]{3,200}@/i,
];
/** sk-, rk- and pk- also start ordinary names (sk-learn-tutorial, pk_model_v2_final). A key has a long run of mixed letters and digits. */
const longKey = (v) => (v.match(/\b(?:sk|rk|pk)[-_][A-Za-z0-9_-]{16,}/g) || []).some((t) => t.split(/[-_]/).some((p) => p.length >= 16 && /\d/.test(p) && /[a-z]/i.test(p))
  || (t.length >= 36 && /[a-z]/.test(t) && /[A-Z]/.test(t) && t.replace(/\D/g, '').length >= 4));
const secretValue = (v) => typeof v === 'string' && (longKey(v) || SECRET_VALUES.some((re) => re.test(v)));
const holdsText = (v, depth = 0) => (typeof v === 'string' ? /[^\d\s.,]/.test(v) : !!v && typeof v === 'object' && depth < 20 && Object.values(v).some((x) => holdsText(x, depth + 1)));
/** An empty field holds no secret, and "tokens" is mostly a count of words: only text in it is a secret. */
function secretField(k, v) {
  if (secretValue(v)) return true;
  if (v == null || v === '' || typeof v === 'boolean') return false;
  const name = String(k).replace(/[^a-z0-9]/gi, '').toLowerCase();
  return SECRET_NAME.test(name) || (name.endsWith('tokens') && holdsText(v));
}

/** A copy without secret fields. count.n goes up by one for each field left out. */
function strip(v, count = { n: 0 }, depth = 0) {
  if (depth > 80) throw new Error('it is nested too deep');
  if (Array.isArray(v)) return v.filter((x) => { const s = secretValue(x); if (s) count.n++; return !s; }).map((x) => strip(x, count, depth + 1));
  if (!isObj(v)) return v;
  const out = {};
  for (const k of Object.keys(v)) {
    if (k === '__proto__') continue;
    if (secretField(k, v[k])) count.n++; else out[k] = strip(v[k], count, depth + 1);
  }
  return out;
}
const hasSecrets = (v) => { const c = { n: 0 }; strip(v, c); return c.n > 0; };

/** What came from a backup, plus the secret fields this PC has at the same places. List rows are matched by id, else by being the same row. */
function keepSecrets(now, next) {
  if (!hasSecrets(now)) return next;
  if (isObj(now) && isObj(next)) {
    const out = { ...next };
    for (const k of Object.keys(now)) {
      if (k === '__proto__') continue;
      if (secretField(k, now[k])) out[k] = now[k]; else if (Object.hasOwn(next, k)) out[k] = keepSecrets(now[k], next[k]);
    }
    return out;
  }
  if (Array.isArray(now) && Array.isArray(next)) {
    const rows = now.filter((x) => x && typeof x === 'object' && hasSecrets(x)).map((x) => ({ x, id: x.id, same: JSON.stringify(strip(x)) }));
    return [...next.map((n) => { const m = n && typeof n === 'object' && rows.find((r) => (r.id != null ? r.id === n.id : r.same === JSON.stringify(n))); return m ? keepSecrets(m.x, n) : n; }), ...now.filter(secretValue)];
  }
  return next;
}

function cleanPrefs(input, count = { n: 0 }) {
  const out = {};
  if (!isObj(input)) return out;
  for (const k of PREF_KEYS) {
    const v = Object.hasOwn(input, k) ? input[k] : null;
    if (typeof v !== 'string' || v.length > LIMITS.pref) continue;
    if (k === 'cc-profile-avatar') { if (/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]*$/.test(v)) out[k] = v; continue; }
    let doc; try { doc = JSON.parse(v); } catch { doc = null; }
    if (!doc || typeof doc !== 'object') { if (secretValue(v)) count.n++; else out[k] = v; continue; }
    out[k] = JSON.stringify(strip(doc, count));
  }
  return out;
}

// ---------- addresses of other computers ----------
/** Is this whole value a file address on another computer: \\pc\share\x, //pc/x, file://pc/x? Drive letters and web links are not. */
function awayPath(v) {
  if (typeof v !== 'string') return false;
  const s = v.replace(/[\u0000-\u001f]/g, '').trim(); // left out by the readers of an address too
  return /^[\\/]{2,}[^\\/\s]+(?:[\\/].*)?$/s.test(s) || (/^file:[\\/]/i.test(s) && !/^file:[\\/]*[a-z][:|](?:[\\/]|$)/i.test(s));
}
/** The same name in a folder nobody has: the page shows it as missing and can ask where it is. */
const notHere = (v) => path.join('C:\\', 'not on this PC', v.split(/[\\/]/).pop().replace(/[\u0000-\u001f<>:"|?*%]/g, '').trim().slice(0, 150) || 'file');
/** What came from a backup, without file addresses on other computers. An address this PC has in the same file already is kept. */
function stayHome(v, mine = null) {
  const own = new Set(); const look = (x) => { if (typeof x === 'string') { if (awayPath(x)) own.add(x); } else if (x && typeof x === 'object') for (const [k, y] of Object.entries(x)) { look(k); look(y); } };
  look(mine);
  const away = (x) => awayPath(x) && !own.has(x);
  const walk = (x) => (typeof x === 'string' ? (away(x) ? notHere(x) : x) : Array.isArray(x) ? x.map(walk) : isObj(x) ? Object.fromEntries(Object.entries(x).filter(([k]) => !away(k)).map(([k, y]) => [k, walk(y)])) : x);
  return walk(v);
}
/** The window settings of a backup, made fit for this PC. */
function prefsIn(input) {
  const out = cleanPrefs(input);
  for (const k of Object.keys(out)) {
    let doc; try { doc = JSON.parse(out[k]); } catch { doc = null; }
    out[k] = doc && typeof doc === 'object' ? JSON.stringify(stayHome(doc)) : stayHome(out[k]);
  }
  // An older backup has the prompt without the note: a note left from the prompt this PC has now would describe the wrong one.
  if (Object.hasOwn(out, PROMPT_KEY) && !Object.hasOwn(out, MOVES_KEY)) out[MOVES_KEY] = '';
  return out;
}

// ---------- files ----------
const parse = (buf) => JSON.parse(buf.toString('utf8').replace(/^\uFEFF/, ''));
const readJson = (f) => { try { return parse(fs.readFileSync(f)); } catch { return null; } };
const LOCKED = ['EBUSY', 'EPERM', 'EACCES'];
/** A virus scanner holds a file for a moment: try a few times before giving up. */
function patiently(fn) {
  for (let i = 0; ; i++) { try { return fn(); } catch (e) { if (i >= 8 || !LOCKED.includes(e.code)) throw e; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60); } }
}
/** Like readJson, but a file that is there and cannot be opened is an error, not "nothing there". */
function readOwn(f) {
  let b; try { b = patiently(() => fs.readFileSync(f)); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  try { return parse(b); } catch { return null; }
}
/** A safety copy that must be there: null only when what was here was damaged already. */
function readCopy(f) { const b = patiently(() => fs.readFileSync(f)); try { return parse(b); } catch { return null; } }
/** Whole or not at all: a stopped PC leaves the old file or the new one, never half of one. */
function put(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const t = file + '.restore-tmp';
  try {
    const fd = fs.openSync(t, 'w');
    try { fs.writeFileSync(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    patiently(() => fs.renameSync(t, file));
  } catch (e) { try { fs.rmSync(t, { force: true }); } catch { /* the first error is the one that counts */ } throw e; }
}
const drop = (p) => { try { fs.rmSync(p, { recursive: true, force: true }); return true; } catch { return false; } };
const inside = (root, name) => path.join(root, ...name.split('/'));
const pad = (n) => String(n).padStart(2, '0');
const stamp = (d, sec = false) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}-${pad(d.getMinutes())}${sec ? '-' + pad(d.getSeconds()) : ''}`;

/** The listed files that are on this PC now, and how many others sit in the same people folders (video clips, for one). */
function present(dataDir) {
  const names = []; let skipped = 0;
  const failed = [];
  const isFile = (n) => { try { return fs.statSync(inside(dataDir, n)).isFile(); } catch { return false; } };
  const dirs = (rel) => { try { return fs.readdirSync(inside(dataDir, rel), { withFileTypes: true }); } catch (e) { if (e.code !== 'ENOENT') failed.push({ name: rel, label: rel.startsWith('kits') ? 'People' : rel.startsWith('shot') ? 'Shots' : rel.startsWith('clipper') ? 'Clips projects' : 'Lyric videos', why: words(e) }); return []; } };
  for (const n of Object.keys(FILES)) if (isFile(n)) names.push(n);
  const take = (rel) => { for (const e of dirs(rel)) if (e.isFile()) { const n = rel + '/' + e.name; if (ruleFor(n)) names.push(n); else skipped++; } };
  for (const k of dirs('kits')) if (k.isDirectory()) { take('kits/' + k.name); for (const s of ['faces', 'style-refs', 'brand', 'character-sheet']) take(`kits/${k.name}/${s}`); } else if (k.isSymbolicLink()) skipped++;
  take('shot-library/refs'); take('lyric-projects'); take('clipper-words');
  return { names, skipped, failed };
}

/** The bytes that go into the backup for one file. Throws with plain words when it cannot be used. */
function bytesFor(name, rule, buf, count) {
  if (buf.length > LIMITS[rule.kind]) throw new Error('it is too big');
  if (rule.kind === 'picture') return buf;
  if (rule.kind === 'text') { const all = buf.toString('utf8'), text = all.replace(/-----BEGIN [A-Z ]*PRIVATE KEY[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, () => { count.n++; return ''; }); const lines = text.split('\n'); const keep = lines.filter((l) => !secretValue(l)); count.n += lines.length - keep.length; return keep.join('\n') === all ? buf : Buffer.from(keep.join('\n')); }
  let doc; try { doc = parse(buf); } catch { throw new Error('it is damaged'); }
  if (!(rule.any ? doc && typeof doc === 'object' : isObj(doc))) throw new Error('it is damaged');
  if (rule.only) doc = Object.fromEntries(rule.only.filter((k) => Object.hasOwn(doc, k)).map((k) => [k, doc[k]]));
  return Buffer.from(JSON.stringify(strip(doc, count), null, 1));
}

function createBackup({ dataDir, appVersion = '', now = () => new Date(), pid = process.pid }) {
  if (!dataDir) throw new Error('createBackup needs dataDir');
  const at = (n) => path.join(dataDir, n);

  /** Save everything on the list into a new folder inside dest. ok is true only when every file arrived and read back the same. */
  async function save(dest, { prefs = null, preview = null } = {}) {
    try { if (!fs.statSync(dest).isDirectory()) throw new Error('not a folder'); } catch { return { ok: false, error: 'That folder is not there.' }; }
    const base = path.join(dest, 'LimeSauce backup ' + stamp(now()));
    let folder = base;
    try {
      for (let i = 2; ; i++) { try { fs.mkdirSync(folder); break; } catch (e) { if (e.code !== 'EEXIST' || i > 99) throw e; folder = `${base} ${i}`; } }
    } catch (e) { return { ok: false, error: 'A backup could not be made there: ' + words(e) + '.' }; }
    const count = { n: 0 };
    const found = present(dataDir), files = [], failed = found.failed;
    const write = async (name, data) => {
      const to = inside(folder, name);
      await fs.promises.mkdir(path.dirname(to), { recursive: true });
      await fs.promises.writeFile(to, data);
      const sum = sha(data);
      if (sha(await fs.promises.readFile(to)) !== sum) throw new Error('the copy is not the same');
      files.push({ name, size: data.length, sha256: sum });
    };
    for (const name of found.names) {
      const rule = ruleFor(name);
      try { await write(name, bytesFor(name, rule, await fs.promises.readFile(inside(dataDir, name)), count)); } catch (e) { failed.push({ name, label: rule.label, why: words(e) }); }
    }
    try { await write(PREFS, Buffer.from(JSON.stringify({ prefs: cleanPrefs(prefs, count), preview: typeof preview === 'string' ? preview : null }, null, 1))); } catch (e) { failed.push({ name: PREFS, label: 'Look of the window', why: words(e) }); }
    const missing = [...new Set(failed.map((f) => f.label))];
    try {
      put(path.join(folder, MANIFEST), JSON.stringify({ kind: 'limesauce-backup', v: VERSION, app: appVersion, at: now().toISOString(), complete: !failed.length, missing, files }, null, 1));
    } catch (e) { return { ok: false, folder, error: 'The backup could not be finished: ' + words(e) + '. Do not use that folder.' }; }
    const done = { folder, saved: files.length, skipped: found.skipped, secrets: count.n };
    return failed.length ? { ok: false, partial: true, ...done, failed, missing, error: `Not everything was saved. Missing: ${missing.join(', ')}. Why: ${failed[0].why}.` } : { ok: true, ...done };
  }

  /** Read a picked folder as something a stranger made. The good copy waits in restore-checked until the person says yes. */
  async function check(folder) {
    const no = (error) => { drop(at(CHECKED)); return { ok: false, error }; };
    const NOT = 'That is not a LimeSauce backup. Pick a folder called "LimeSauce backup" with a date.';
    const readSafe = async (name, max) => {
      let p = folder;
      const parts = name.split('/');
      for (const [i, s] of parts.entries()) {
        p = path.join(p, s);
        const st = await fs.promises.lstat(p);
        if (st.isSymbolicLink() || !(i === parts.length - 1 ? st.isFile() : st.isDirectory())) throw new Error('link');
        if (i === parts.length - 1 && st.size > max) throw new Error('size');
      }
      return fs.promises.readFile(p);
    };
    ready = null;
    const id = crypto.randomBytes(8).toString('hex');
    if (!drop(at(CHECKED))) return { ok: false, error: 'LimeSauce could not get ready. Close and open it, then try again.' };
    let m;
    try { const st = fs.lstatSync(folder); if (st.isSymbolicLink() || !st.isDirectory()) return no(NOT); m = parse(await readSafe(MANIFEST, LIMITS.manifest)); } catch { return no(NOT); }
    if (!isObj(m) || m.kind !== 'limesauce-backup' || !Number.isInteger(m.v) || !Array.isArray(m.files) || !m.files.length || m.files.length > LIMITS.files) return no(NOT);
    if (m.v > VERSION) return no('This backup was made by a newer LimeSauce. Update LimeSauce first.');
    const seen = new Set();
    for (const f of m.files) {
      if (!isObj(f) || !(f.name === PREFS || ruleFor(f.name)) || seen.has(f.name.toLowerCase()) || !Number.isInteger(f.size) || f.size < 0 || !/^[a-f0-9]{64}$/.test(String(f.sha256))) return no('This backup has something in it that does not belong there, so nothing was used.');
      seen.add(f.name.toLowerCase());
    }
    // Who picked it: a second start of LimeSauce leaves it alone while this one is open.
    try { put(path.join(at(CHECKED), OWNER), JSON.stringify({ id, pid, boot: bootAt() })); } catch (e) { return no('The backup could not be copied: ' + words(e) + '.'); }
    const names = [];
    for (const f of m.files) {
      const rule = f.name === PREFS ? { kind: 'prefs' } : ruleFor(f.name);
      let data;
      try {
        data = await readSafe(f.name, LIMITS[rule.kind]);
        if (data.length !== f.size || sha(data) !== f.sha256) throw new Error('changed');
        if (f.name === PREFS) { const d = parse(data); data = Buffer.from(JSON.stringify({ prefs: cleanPrefs(d && d.prefs), preview: d && typeof d.preview === 'string' ? d.preview.slice(0, 20) : null })); }
        else data = bytesFor(f.name, rule, data, { n: 0 });
      } catch { return no(`This backup is damaged or was changed (${f.name}), so nothing was used.`); }
      try { const to = inside(path.join(at(CHECKED), 'files'), f.name); await fs.promises.mkdir(path.dirname(to), { recursive: true }); await fs.promises.writeFile(to, data); } catch (e) { return no('The backup could not be copied: ' + words(e) + '.'); }
      if (f.name !== PREFS) names.push(f.name);
    }
    const made = Number.isFinite(Date.parse(m.at)) ? new Date(m.at).toISOString() : null;
    const missing = m.complete === true ? [] : (Array.isArray(m.missing) ? m.missing : []).filter((x) => Object.values(FILES).some((r) => r.label === x) || x === 'Look of the window');
    ready = { id, names, made };
    return { ok: true, made, app: typeof m.app === 'string' ? m.app.replace(/[^\w.+-]/g, '').slice(0, 30) : '', count: names.length, complete: m.complete === true, missing };
  }
  let ready = null;

  /** The person said yes: the checked copy waits for the next start. Nothing in use changes now. */
  function putBack({ prefs = null } = {}) {
    const owner = readJson(path.join(at(CHECKED), OWNER));
    if (!ready || !isObj(owner) || owner.id !== ready.id) return { ok: false, error: 'Pick the backup folder again.' };
    if (halfIn()) return { ok: false, error: HALF };
    const t = now();
    let before = 'before-restore ' + stamp(t, true);
    for (let i = 2; fs.existsSync(at(before)); i++) before = `before-restore ${stamp(t, true)} ${i}`;
    try {
      put(path.join(at(CHECKED), 'window-now.json'), JSON.stringify(cleanPrefs(prefs), null, 1));
      put(path.join(at(CHECKED), 'plan.json'), JSON.stringify({ id: crypto.randomBytes(8).toString('hex'), at: t.toISOString(), made: ready.made, before, names: ready.names, pid, boot: bootAt() }));
      fs.rmSync(at(PENDING), { recursive: true, force: true });
      fs.renameSync(at(CHECKED), at(PENDING));
    } catch (e) { return { ok: false, error: 'The backup could not be set ready: ' + words(e) + '. Nothing was changed.' }; }
    ready = null;
    return { ok: true, waiting: true };
  }

  /** Some files of the waiting backup may already be in place. Only the next start can finish that or undo it. */
  const HALF = 'A backup is already going in. Close and open LimeSauce to finish it.';
  function halfIn() {
    let plan; try { plan = readOwn(path.join(at(PENDING), 'plan.json')); } catch { return true; } // cannot be opened now, so do not touch it
    if (!isObj(plan) || !BEFORE.test(String(plan.before))) return false;
    return fs.existsSync(path.join(at(plan.before), MARK));
  }
  /** The person changed their mind before the next start. Without its plan a waiting backup does nothing. */
  function cancelBack() {
    if (halfIn()) return { ok: false, error: HALF };
    try { patiently(() => fs.rmSync(path.join(at(PENDING), 'plan.json'), { force: true })); } catch (e) { return { ok: false, error: 'The backup is still set to go in: ' + words(e) + '. Try again.' }; }
    drop(at(PENDING)); // anything left of it goes at the next start
    return { ok: true, waiting: false };
  }

  function status() {
    const r = readJson(at(RESULT));
    return { waiting: fs.existsSync(path.join(at(PENDING), 'plan.json')), last: isObj(r) ? { ok: r.ok === true, at: r.at || null, made: r.made || null, count: r.count || 0, folder: r.before ? at(r.before) : null, error: r.error || null } : null };
  }
  /** The model preview choice that came with a backup, until the window has taken its part too. */
  const previewWaiting = () => { const w = readJson(at(PREFS_WAITING)); return isObj(w) && typeof w.preview === 'string' ? w.preview : null; };
  return { save, check, putBack, cancelBack, status, previewWaiting, prefKeys: PREF_KEYS };
}

// ---------- the next start ----------
const bootAt = () => Math.round(Date.now() - os.uptime() * 1000);
/** The app that set this ready is still open (a second window of it): wait until it is closed. */
function stillOpen(plan) {
  if (!Number.isInteger(plan.pid) || plan.pid === process.pid || Math.abs((plan.boot || 0) - bootAt()) > 5 * 60000) return false;
  try { process.kill(plan.pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

/**
 * Put a waiting backup in place. Order: copy what is here now, note that the copies are complete, replace file by file (each
 * whole or not at all), then forget the plan. Stopped halfway: the next start does the rest from the same copies.
 * A file that cannot be replaced: everything goes back to how it was, also what an earlier, stopped start had placed. onStep is for tests.
 */
function applyPending({ dataDir, onStep = () => {}, now = () => new Date() }) {
  const at = (n) => path.join(dataDir, n);
  // Its own notes cannot be opened now: change nothing and keep the plan, the next start tries again.
  const later = (e) => ({ applied: false, waiting: true, error: 'The backup has to wait: ' + words(e) + '.' });
  let plan; try { plan = readOwn(path.join(at(PENDING), 'plan.json')); } catch (e) { return later(e); }
  if (!isObj(plan) || !Array.isArray(plan.names) || !BEFORE.test(String(plan.before)) || !plan.names.every(ruleFor)) { drop(at(PENDING)); return { applied: false }; }
  if (stillOpen(plan)) return { applied: false, waiting: true };
  const clean = () => { try { fs.rmSync(path.join(at(PENDING), 'plan.json'), { force: true }); } catch { /* the result says it is done */ } drop(at(PENDING)); };
  let last; try { last = readOwn(at(RESULT)); } catch (e) { return later(e); }
  if (isObj(last) && last.id === plan.id) { clean(); return { applied: false }; } // done before, only the tidying was cut off
  const before = at(plan.before), markFile = path.join(before, MARK);
  const staged = (n) => inside(path.join(at(PENDING), 'files'), n);
  const finish = (r) => { try { put(at(RESULT), JSON.stringify({ id: plan.id, at: now().toISOString(), made: plan.made, ...r }, null, 1)); } catch { /* full disk: the plan still has to go, or it would run again later */ } clean(); return { applied: r.ok, ...r }; };

  // 1. Copies of what is here now.
  let mark; try { mark = readOwn(markFile); } catch (e) { return later(e); }
  if (!isObj(mark) || mark.id !== plan.id) {
    mark = { id: plan.id, had: [], fresh: [], same: [] };
    try {
      fs.mkdirSync(before, { recursive: true });
      for (const n of plan.names) {
        let cur = null;
        try { cur = patiently(() => fs.readFileSync(inside(dataDir, n))); } catch (e) { if (e.code !== 'ENOENT') throw e; }
        if (!cur) { mark.fresh.push(n); continue; }
        if (ruleFor(n).kind !== 'json' && cur.equals(fs.readFileSync(staged(n)))) { mark.same.push(n); continue; }
        put(inside(before, n), cur); mark.had.push(n);
        onStep('copied', n);
      }
      put(path.join(before, 'window-preferences.json'), fs.readFileSync(path.join(at(PENDING), 'window-now.json')));
      put(markFile, JSON.stringify(mark, null, 1));
    } catch (e) { drop(before); return finish({ ok: false, error: 'The backup was not put back: ' + words(e) + '. Nothing was changed.' }); }
  }

  // 2. Replace. Always worked out from the copies, so doing it twice gives the same files.
  const all = [...mark.had, ...mark.fresh];
  try {
    for (const n of all) {
      const rule = ruleFor(n);
      let data = patiently(() => fs.readFileSync(staged(n)));
      if (rule.kind === 'json') {
        const here = mark.had.includes(n) ? readCopy(inside(before, n)) : null; // a copy that cannot be read stops the restore: nothing of this PC may be lost
        let next = stayHome(parse(data), here);
        if (rule.fix) next = rule.fix(next, { dataDir });
        next = keepSecrets(rule.only && isObj(here) ? Object.fromEntries(rule.only.filter((k) => Object.hasOwn(here, k)).map((k) => [k, here[k]])) : here, next);
        if (rule.only) next = { ...(isObj(here) ? here : rule.base || {}), ...next };
        data = Buffer.from(JSON.stringify(next, null, 1));
      }
      put(inside(dataDir, n), data);
      onStep('placed', n);
    }
    const w = readOwn(staged(PREFS));
    if (w) put(at(PREFS_WAITING), JSON.stringify({ prefs: prefsIn(w.prefs), preview: w.preview }));
  } catch (e) {
    // Every file, not only the ones of this start: an earlier start may have been stopped halfway. A file that is still the same is left alone.
    const stuck = [];
    const same = (f, data) => { try { return fs.readFileSync(f).equals(data); } catch { return false; } };
    for (const n of all) {
      const f = inside(dataDir, n);
      try {
        if (mark.had.includes(n)) { const own = patiently(() => fs.readFileSync(inside(before, n))); if (!same(f, own)) put(f, own); } else patiently(() => fs.rmSync(f, { force: true }));
      } catch { stuck.push(ruleFor(n).label); }
      try { fs.rmSync(f + '.restore-tmp', { force: true }); } catch { /* a leftover nobody reads */ }
    }
    drop(at(PREFS_WAITING)); // the window keeps its settings too
    return finish({ ok: false, before: plan.before, error: 'The backup was not put back: ' + words(e) + (stuck.length ? `. These could not be set back: ${[...new Set(stuck)].join(', ')}. Your own copies are in the folder below.` : '. Everything is as it was.') });
  }
  return finish({ ok: true, count: plan.names.length, before: plan.before });
}

/** Called once by main.js before anything reads a settings file. Never throws: a broken backup must not stop the app. */
function atStart({ ipcMain, dataDir, env = process.env, log = (m) => console.error('[backup]', m) }) {
  const file = path.join(dataDir, PREFS_WAITING);
  // The window's part: preload.js asks before the page runs, writes the values, then says done.
  ipcMain.on(PREFS_CHANNEL, (e, op) => {
    let reply = null; // returnValue may be set only once: setting it sends the answer
    try {
      if (op === 'done') fs.rmSync(file, { force: true });
      else { const w = readJson(file); reply = isObj(w) ? cleanPrefs(w.prefs) : null; }
    } catch (err) { log(err.message); }
    e.returnValue = reply;
  });
  try {
    const picked = readJson(path.join(dataDir, CHECKED, OWNER));
    if (!isObj(picked) || !stillOpen(picked)) drop(path.join(dataDir, CHECKED)); // picked, but nobody said yes
    if (!fs.existsSync(path.join(dataDir, PENDING))) return { applied: false };
    const r = applyPending({ dataDir });
    if (r.error) log(r.error);
    return r;
  } catch (err) { log(err.message); return { applied: false, error: err.message }; }
  // The window process gets this variable. preload.js asks only when it is set: asking with nobody listening would hang a window.
  finally { if (fs.existsSync(file)) env[PREFS_ENV] = '1'; else delete env[PREFS_ENV]; }
}

module.exports = { MANIFEST, PREFS, FILES, PREF_KEYS, PREFS_CHANNEL, PREFS_ENV, ruleFor, strip, keepSecrets, cleanPrefs, createBackup, applyPending, atStart };
