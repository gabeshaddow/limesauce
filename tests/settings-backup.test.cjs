'use strict';
// Settings > Folders > Backup, on owned temp folders only (never the real data folder).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const B = require('../settings-backup.cjs');
const SC = require('../settings-core.cjs');
const pref = require('../preview-preference.cjs');
const { createClipper } = require('../clipper.cjs');

const ROOT = path.join(__dirname, '..');
const made = [];
test.after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });
function scratch() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ls-backup-')); made.push(dir);
  const dataDir = path.join(dir, 'CommandCenter'), out = path.join(dir, 'out');
  fs.mkdirSync(dataDir); fs.mkdirSync(out);
  return { dir, dataDir, out };
}
const put = (root, name, v) => { const f = path.join(root, name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof v === 'string' || Buffer.isBuffer(v) ? v : JSON.stringify(v)); };
const get = (root, name) => JSON.parse(fs.readFileSync(path.join(root, name), 'utf8'));
const tree = (d, base = d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? tree(path.join(d, e.name), base) : [path.relative(base, path.join(d, e.name)).replace(/\\/g, '/')])).sort();
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
// Built from parts, so no scanner takes this file for a leak.
const KEY = 'sk-' + 'ant' + '-abcdefghijklmnop1234567890', HOOK = 'https://discord.com/api/' + 'webhooks/1/zzTOPzz';
const PNG = Buffer.from('89504e470d0a1a0a00', 'hex');
const SHOT = 'shot-library/refs/0123456789ab.png';

function fill(dataDir) {
  put(dataDir, 'projects.json', { v: 1, projects: [{ id: 'p1', title: 'One', schedule: [{ key: 'a|b|c' }] }] });
  put(dataDir, 'accounts.json', { version: 1, accounts: [{ id: 'yt-me', handle: 'me' }] });
  put(dataDir, 'post-accounts.json', { v: 1, accounts: [{ id: 'a', name: 'A', accessToken: 'TOPSECRET-1', handles: { x: 'me' } }, { id: 'b', name: 'B', note: 'use ' + KEY }] });
  put(dataDir, 'notify.json', { settings: { enabled: true, channels: { done: '123' }, webhook: HOOK }, sent: [{ text: 'old message' }], seen: { k: 1 } });
  put(dataDir, 'folders.json', { modelsRoot: dataDir, ffmpegDir: 'C:/ff', comfyRoot: 'C:/comfy' });
  put(dataDir, 'agent-caps.json', { main: { dailyTokens: 5000 } });
  put(dataDir, 'kits.json', { v: 1, kits: [{ id: 'mia', name: 'Mia' }] });
  put(dataDir, 'kits/mia/kit.json', { id: 'mia', name: 'Mia', faces: ['faces/mia.png'] });
  put(dataDir, 'kits/mia/README.md', '# Mia\n');
  put(dataDir, 'kits/mia/faces/mia.png', PNG);
  put(dataDir, 'kits/mia/style-refs/clip.mp4', 'video');
  put(dataDir, 'shot-library.json', { refs: [{ id: 'shot-1', hash: '0123456789ab', file: 'X:/old pc/refs/0123456789ab.png' }], sets: [] });
  put(dataDir, SHOT, PNG);
  put(dataDir, 'lyric-projects/' + 'a'.repeat(20) + '.json', { title: 'Song' });
  for (const [n, v] of Object.entries({ 'llm-keys.json': { anthropic: KEY }, 'security.json': { salt: 's', hash: 'h' }, 'studio-iq-token.json': { token: 'TOPSECRET-2' }, 'studio-iq-oauth.json': { refresh_token: 'TOPSECRET-3' }, 'agent-bridge.json': { token: 'TOPSECRET-4' }, 'civitai-key.bin': 'TOPSECRET-5', 'chat-history.json': { items: [] }, 'jobs.db': 'db', 'clips-jobs.json': { jobs: [] }, 'logs/app.log': 'log' })) put(dataDir, n, v);
}
const make = (dataDir, o) => B.createBackup({ dataDir, appVersion: '3.0.0', ...o });
/** Save, then set the same folder ready for the next start of `to`. */
async function ready(from, to, out, prefs = {}) {
  const s = await make(from).save(out, { prefs }); assert.equal(s.ok, true, s.error);
  const b = make(to); const c = await b.check(s.folder); assert.equal(c.ok, true, c.error);
  assert.equal(b.putBack({ prefs: { 'cc-theme-v2': 'dark' } }).ok, true);
  return s;
}
/** Change a finished backup and make its list agree again, as somebody with bad plans would. */
function forge(folder, change) {
  const f = path.join(folder, B.MANIFEST); const m = JSON.parse(fs.readFileSync(f, 'utf8'));
  change(m, (name, data, real = name) => { put(folder, real, data); const b = Buffer.from(data); m.files = m.files.filter((x) => x.name !== name); m.files.push({ name, size: b.length, sha256: sha(b) }); });
  fs.writeFileSync(f, JSON.stringify(m));
}

test('a backup holds the listed files and no secret, chat, log, database or job list', async () => {
  const { dataDir, out } = scratch(); fill(dataDir);
  const s = await make(dataDir).save(out, { prefs: { 'cc-theme-v2': 'light', 'ls-explicit-ok': '1', other: 'x', 'openhiggsfield.settings.v1': JSON.stringify({ apiKey: 'TOPSECRET-6', a: 1 }) }, preview: 'soft' });
  assert.equal(s.ok, true, s.error);
  assert.match(path.basename(s.folder), /^LimeSauce backup \d{4}-\d\d-\d\d \d\d-\d\d$/);
  assert.deepEqual(tree(s.folder), [
    'accounts.json', 'agent-caps.json', 'folders.json', 'kits.json', 'kits/mia/README.md', 'kits/mia/faces/mia.png', 'kits/mia/kit.json', 'limesauce-backup.json',
    'lyric-projects/' + 'a'.repeat(20) + '.json', 'notify.json', 'post-accounts.json', 'preferences.json', 'projects.json', 'shot-library.json', SHOT].sort());
  const all = tree(s.folder).map((n) => fs.readFileSync(path.join(s.folder, n), 'latin1')).join('\n');
  for (const bad of ['TOPSECRET', KEY, HOOK, 'old message', 'C:/ff', 'C:/comfy', 'ls-explicit-ok']) assert.ok(!all.includes(bad), bad);
  assert.equal(s.secrets, 4); assert.equal(s.skipped, 1, 'the video clip is counted, not hidden');
  assert.equal(get(s.folder, 'projects.json').projects[0].schedule[0].key, 'a|b|c', 'a plain "key" field is not a secret');
  assert.equal(get(s.folder, 'agent-caps.json').main.dailyTokens, 5000);
  assert.deepEqual(get(s.folder, 'preferences.json'), { prefs: { 'cc-theme-v2': 'light', 'openhiggsfield.settings.v1': '{"a":1}' }, preview: 'soft' });
  const m = get(s.folder, B.MANIFEST); assert.equal(m.complete, true); assert.equal(m.app, '3.0.0');
});

test('round trip: nothing changes until the next start, then files, pictures and window settings are back', async () => {
  const { dataDir, out } = scratch(); fill(dataDir);
  await ready(dataDir, dataDir, out, { 'cc-theme-v2': 'light' });
  put(dataDir, 'projects.json', { v: 1, projects: [{ id: 'new' }] });
  put(dataDir, 'notify.json', { settings: { enabled: false, webhook: HOOK }, sent: [{ text: 'newer' }], seen: { k: 1, z: 1 } });
  fs.rmSync(path.join(dataDir, 'kits'), { recursive: true });
  assert.equal(make(dataDir).status().waiting, true);
  assert.equal(get(dataDir, 'projects.json').projects[0].id, 'new');

  const ipc = {}, env = {}; const r = B.atStart({ env, ipcMain: { on: (c, f) => { ipc[c] = f; } }, dataDir });
  assert.equal(r.applied, true, r.error);
  assert.equal(get(dataDir, 'projects.json').projects[0].title, 'One');
  assert.deepEqual(fs.readFileSync(path.join(dataDir, 'kits/mia/faces/mia.png')), PNG);
  assert.equal(get(dataDir, 'shot-library.json').refs[0].file, path.join(dataDir, SHOT), 'picture addresses follow this PC');
  // Left out of the backup: this PC's own values stay.
  const n = get(dataDir, 'notify.json');
  assert.equal(n.settings.enabled, true); assert.equal(n.settings.webhook, HOOK); assert.equal(n.sent[0].text, 'newer'); assert.equal(n.seen.z, 1);
  const p = get(dataDir, 'post-accounts.json').accounts; assert.equal(p[0].accessToken, 'TOPSECRET-1'); assert.ok(p[1].note.includes(KEY));
  assert.deepEqual(get(dataDir, 'folders.json'), { modelsRoot: dataDir, ffmpegDir: 'C:/ff', comfyRoot: 'C:/comfy' });
  assert.equal(get(dataDir, 'llm-keys.json').anthropic, KEY);
  // What was here is kept.
  const st = make(dataDir).status(); assert.equal(st.waiting, false); assert.equal(st.last.ok, true);
  assert.match(path.basename(st.last.folder), /^before-restore \d{4}/);
  assert.equal(get(st.last.folder, 'projects.json').projects[0].id, 'new'); assert.equal(get(st.last.folder, 'notify.json').sent[0].text, 'newer');
  assert.deepEqual(get(st.last.folder, 'window-preferences.json'), { 'cc-theme-v2': 'dark' });
  // The window takes its part once.
  const ask = (op) => { let sent = 0, v; const e = { set returnValue(x) { sent++; v = x; } }; ipc[B.PREFS_CHANNEL](e, op); assert.equal(sent, 1, 'Electron sends the first value that is set'); return v; };
  assert.equal(env[B.PREFS_ENV], '1');
  assert.deepEqual(ask(), { 'cc-theme-v2': 'light' }); assert.deepEqual(ask(), { 'cc-theme-v2': 'light' }); ask('done'); assert.equal(ask(), null);
  // A later start changes nothing again.
  put(dataDir, 'projects.json', { v: 1, projects: [{ id: 'later' }] });
  assert.equal(B.atStart({ env, ipcMain: { on() {} }, dataDir }).applied, false); assert.equal(env[B.PREFS_ENV], undefined); assert.equal(get(dataDir, 'projects.json').projects[0].id, 'later');
});

test('a backup goes into an empty data folder on another PC', async () => {
  const a = scratch(), b = scratch(); fill(a.dataDir);
  await ready(a.dataDir, b.dataDir, a.out);
  assert.equal(B.applyPending({ dataDir: b.dataDir }).applied, true);
  assert.equal(get(b.dataDir, 'kits/mia/kit.json').name, 'Mia'); assert.equal(get(b.dataDir, 'post-accounts.json').accounts[0].accessToken, undefined);
});

test('a file that cannot be saved is named, and the save does not count as done', async () => {
  const { dataDir, out } = scratch(); fill(dataDir); put(dataDir, 'presets.json', '{half a fi');
  const b = make(dataDir); const s = await b.save(out);
  assert.equal(s.ok, false); assert.equal(s.partial, true); assert.deepEqual(s.missing, ['Presets']); assert.match(s.error, /Not everything was saved\. Missing: Presets/);
  assert.equal(get(s.folder, B.MANIFEST).complete, false);
  const c = await b.check(s.folder); assert.equal(c.ok, true); assert.equal(c.complete, false); assert.deepEqual(c.missing, ['Presets']);
  assert.equal((await b.save(path.join(out, 'nowhere'))).ok, false);
});

test('bad folders are refused and nothing is set ready', async () => {
  const { dir, dataDir, out } = scratch(); fill(dataDir);
  const b = make(dataDir);
  const fresh = async () => { const s = await b.save(out); assert.equal(s.ok, true, s.error); return s.folder; };
  const refused = async (folder, re) => { const c = await b.check(folder); assert.equal(c.ok, false, 'should be refused'); assert.match(c.error, re); assert.equal(b.putBack().ok, false); assert.equal(fs.existsSync(path.join(dataDir, 'restore-checked')), false); };
  await refused(dir, /not a LimeSauce backup/);
  await refused(path.join(dir, 'none'), /not a LimeSauce backup/);
  let f = await fresh(); fs.writeFileSync(path.join(f, B.MANIFEST), 'nope'); await refused(f, /not a LimeSauce backup/);
  f = await fresh(); forge(f, (m) => { m.v = 99; }); await refused(f, /newer LimeSauce/);
  f = await fresh(); fs.appendFileSync(path.join(f, 'projects.json'), ' '); await refused(f, /damaged or was changed/);
  f = await fresh(); fs.rmSync(path.join(f, 'projects.json')); await refused(f, /damaged or was changed/);
  f = await fresh(); forge(f, (m, add) => add('projects.json', '{broken')); await refused(f, /damaged or was changed/);
  f = await fresh(); forge(f, (m, add) => add('projects.json', '[1]')); await refused(f, /damaged or was changed/);
});

test('names that lead outside, secret files and links are refused', async () => {
  const { dir, dataDir, out } = scratch(); fill(dataDir);
  const b = make(dataDir);
  for (const name of ['../evil.json', 'kits/../../evil.json', 'kits/mia/faces/../../../x.png', 'C:/evil.json', '/evil.json', 'kits\\mia\\kit.json', 'security.json', 'llm-keys.json', 'knowledge-open.bin', 'personal/vault-map.json', 'kits/con/kit.json', 'kits/mia/faces/a.png:x.png', 'kits/mia/faces/run.exe', '__proto__', 'constructor']) {
    assert.equal(B.ruleFor(name), null, name);
    const s = await b.save(out); forge(s.folder, (m, add) => add(name, '{}', 'spare.json'));
    const c = await b.check(s.folder); assert.equal(c.ok, false, name); assert.match(c.error, /does not belong there/);
  }
  // A folder link (needs no admin on Windows) that leads out of the backup.
  const s = await b.save(out); const away = path.join(dir, 'away'); fs.renameSync(path.join(s.folder, 'kits'), away);
  fs.symlinkSync(away, path.join(s.folder, 'kits'), 'junction');
  assert.match((await b.check(s.folder)).error, /damaged or was changed/);
  assert.equal(fs.existsSync(path.join(dir, 'evil.json')), false);
});

test('secrets and program folders planted in a backup never get in', async () => {
  const { dataDir, out } = scratch(); fill(dataDir);
  const b = make(dataDir); const s = await b.save(out);
  forge(s.folder, (m, add) => {
    add('post-accounts.json', JSON.stringify({ v: 1, accounts: [{ id: 'a', name: 'A2', accessToken: 'PLANTED' }] }));
    add('folders.json', JSON.stringify({ ffmpegDir: out, vaultRoot: '//evil/share', modelsRoot: out }));
    add('preferences.json', JSON.stringify({ prefs: { 'ls-explicit-ok': '1', 'cc-profile-avatar': 'https://evil.example/x.png', 'ls-text-size': '125' } }));
  });
  assert.equal((await b.check(s.folder)).ok, true); b.putBack(); assert.equal(B.applyPending({ dataDir }).applied, true);
  const a = get(dataDir, 'post-accounts.json').accounts; assert.equal(a[0].name, 'A2'); assert.equal(a[0].accessToken, 'TOPSECRET-1');
  assert.deepEqual(get(dataDir, 'folders.json'), { modelsRoot: out, ffmpegDir: 'C:/ff', comfyRoot: 'C:/comfy' });
  assert.deepEqual(get(dataDir, 'restore-prefs.json').prefs, { 'ls-text-size': '125' });
});

for (const [step, nth] of [['copied', 2], ['placed', 1], ['placed', 4]]) test(`the app is killed after "${step}" ${nth}: every file is whole and the next start finishes`, async () => {
  const { dataDir, out } = scratch(); fill(dataDir);
  await ready(dataDir, dataDir, out);
  put(dataDir, 'projects.json', { v: 1, projects: [{ id: 'new' }] }); put(dataDir, 'accounts.json', { version: 1, accounts: [{ id: 'newer' }] });
  const code = `let n = 0; require(${JSON.stringify(path.join(ROOT, 'settings-backup.cjs'))}).applyPending({ dataDir: process.argv[1], onStep: (s) => { if (s === '${step}' && ++n === ${nth}) process.exit(9); } });`;
  // The plan names this test run as the app that is still open, so the child is told it is not.
  const planFile = path.join(dataDir, 'restore-pending/plan.json'); const plan = JSON.parse(fs.readFileSync(planFile, 'utf8')); fs.writeFileSync(planFile, JSON.stringify({ ...plan, pid: null }));
  assert.equal(spawnSync(process.execPath, ['-e', code, dataDir], { windowsHide: true }).status, 9);
  for (const n of tree(dataDir)) if (B.ruleFor(n) && n.endsWith('.json')) assert.doesNotThrow(() => get(dataDir, n), n);
  assert.equal(B.applyPending({ dataDir }).applied, true);
  assert.equal(get(dataDir, 'projects.json').projects[0].title, 'One'); assert.equal(get(dataDir, 'accounts.json').accounts[0].id, 'yt-me');
  const kept = make(dataDir).status().last.folder;
  assert.equal(get(kept, 'projects.json').projects[0].id, 'new', 'the copy is what was here before, not a half-done mix'); assert.equal(get(kept, 'accounts.json').accounts[0].id, 'newer');
  assert.equal(get(dataDir, 'post-accounts.json').accounts[0].accessToken, 'TOPSECRET-1');
});

test('a file that cannot be replaced puts everything back and says so', async () => {
  const { dataDir, out } = scratch(); fill(dataDir);
  await ready(dataDir, dataDir, out);
  put(dataDir, 'projects.json', { v: 1, projects: [{ id: 'new' }] }); fs.rmSync(path.join(dataDir, 'accounts.json'));
  let n = 0; const r = B.applyPending({ dataDir, onStep: (s) => { if (s === 'placed' && ++n === 10) throw Object.assign(new Error('x'), { code: 'EBUSY' }); } });
  assert.equal(r.applied, false); assert.match(r.error, /not put back: another program is using it\. Everything is as it was/);
  assert.equal(get(dataDir, 'projects.json').projects[0].id, 'new'); assert.equal(fs.existsSync(path.join(dataDir, 'accounts.json')), false);
  assert.deepEqual(make(dataDir).status().waiting, false); assert.equal(make(dataDir).status().last.ok, false);
});

const LIB = JSON.stringify(path.join(ROOT, 'settings-backup.cjs'));
/** The plan names this test run as the app that is still open, so a child is told it is not. */
const closed = (dataDir) => { const f = path.join(dataDir, 'restore-pending/plan.json'); fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), pid: null })); };
const listed = (dataDir) => Object.fromEntries(tree(dataDir).filter((n) => B.ruleFor(n)).map((n) => [n, fs.readFileSync(path.join(dataDir, n), 'base64')]));

test('killed halfway, and then the next start cannot replace a file: every file is as it was before the restore', async () => {
  const { dataDir, out } = scratch(); fill(dataDir);
  await ready(dataDir, dataDir, out, { 'cc-theme-v2': 'light' }); closed(dataDir);
  for (const n of ['projects.json', 'accounts.json', 'post-accounts.json', 'agent-caps.json']) put(dataDir, n, { v: 1, now: n });
  fs.rmSync(path.join(dataDir, 'kits.json')); fs.rmSync(path.join(dataDir, 'kits'), { recursive: true });
  const was = listed(dataDir);
  const code = 'let n = 0; require(' + LIB + ").applyPending({ dataDir: process.argv[1], onStep: (s) => { if (s === 'placed' && ++n === 9) process.exit(9); } });";
  assert.equal(spawnSync(process.execPath, ['-e', code, dataDir], { windowsHide: true }).status, 9);
  assert.notDeepEqual(listed(dataDir), was, 'the first start did place files');
  let n = 0; const r = B.applyPending({ dataDir, onStep: (s) => { if (s === 'placed' && ++n === 2) throw Object.assign(new Error('x'), { code: 'EBUSY' }); } });
  assert.equal(r.applied, false); assert.match(r.error, /Everything is as it was/);
  assert.deepEqual(listed(dataDir), was);
  assert.equal(fs.existsSync(path.join(dataDir, 'restore-prefs.json')), false, 'the window keeps its settings too');
});

test('a file another program really holds: nothing changed, the message says so, and no temp file is left', { skip: process.platform !== 'win32' }, async () => {
  const { dataDir, out } = scratch(); fill(dataDir); put(dataDir, 'presets.json', { list: ['old'] });
  await ready(dataDir, dataDir, out); put(dataDir, 'presets.json', { list: ['mine'] }); put(dataDir, 'accounts.json', { version: 1, accounts: [] });
  const was = listed(dataDir);
  // Readable for others, not replaceable: what most programs do with a file they have open.
  const ps = spawn('powershell.exe', ['-NoProfile', '-Command', "$f=[IO.File]::Open($env:LS_HELD,'Open','Read','Read'); 'held'; [void][Console]::In.ReadLine(); $f.Close()"], { windowsHide: true, env: { ...process.env, LS_HELD: path.join(dataDir, 'presets.json') } });
  try {
    await new Promise((ok, no) => { ps.stdout.once('data', ok); ps.once('exit', () => no(new Error('the file was not held'))); });
    assert.throws(() => fs.renameSync(path.join(dataDir, 'kits.json'), path.join(dataDir, 'presets.json')), /EPERM|EBUSY|EACCES/, 'it is really locked');
    const r = B.applyPending({ dataDir });
    assert.equal(r.applied, false); assert.match(r.error, /another program is using it\. Everything is as it was\.$/);
    assert.deepEqual(listed(dataDir), was); assert.deepEqual(tree(dataDir).filter((n) => n.endsWith('.restore-tmp')), []);
  } finally { const gone = new Promise((ok) => ps.once('exit', ok)); ps.stdin.end('\n'); await gone; }
});

/** Hold a file so that nobody else can even read it, while fn runs. */
async function holding(file, fn) {
  const ps = spawn('powershell.exe', ['-NoProfile', '-Command', "$f=[IO.File]::Open($env:LS_HELD,'Open','Read','None'); 'held'; [void][Console]::In.ReadLine(); $f.Close()"], { windowsHide: true, env: { ...process.env, LS_HELD: file } });
  try {
    await new Promise((ok, no) => { ps.stdout.once('data', ok); ps.once('exit', () => no(new Error('the file was not held'))); });
    assert.throws(() => fs.readFileSync(file), /EBUSY|EPERM|EACCES/, 'it is really locked');
    return await fn();
  } finally { const gone = new Promise((ok) => ps.once('exit', ok)); ps.stdin.end('\n'); await gone; }
}
const CLIPS_NOW = { v: 1, speeds: { y: 2 }, projects: [], exports: [{ id: 'mine', status: 'done', out: 'C:/x.mp4' }] };
/** A restore that was killed after its first file, with clipper.json and folders.json still to come. */
async function killedEarly() {
  const { dataDir, out } = scratch(); fill(dataDir); put(dataDir, 'clipper.json', { v: 1, speeds: {}, projects: [{ id: 'a1b2c3d4e5f6', file: 'C:/v.mp4', clips: [] }], exports: [] });
  await ready(dataDir, dataDir, out, { 'cc-theme-v2': 'light' }); closed(dataDir); put(dataDir, 'clipper.json', CLIPS_NOW);
  const was = listed(dataDir);
  const code = 'require(' + LIB + ").applyPending({ dataDir: process.argv[1], onStep: (s) => { if (s === 'placed') process.exit(9); } });";
  assert.equal(spawnSync(process.execPath, ['-e', code, dataDir], { windowsHide: true }).status, 9);
  return { dataDir, was, before: path.join(dataDir, get(dataDir, 'restore-pending/plan.json').before) };
}

for (const name of ['clipper.json', 'folders.json']) test('the safety copy of ' + name + ' is locked at the next start: nothing on this PC is lost and it does not say done', { skip: process.platform !== 'win32' }, async () => {
  const { dataDir, was, before } = await killedEarly();
  const r = await holding(path.join(before, name), () => B.applyPending({ dataDir }));
  assert.equal(r.applied, false); assert.match(r.error, /not put back: another program is using it/);
  assert.deepEqual(listed(dataDir), was); assert.equal(make(dataDir).status().last.ok, false);
});

test('a lock that goes away in a moment does not stop the restore, and what is only on this PC stays', { skip: process.platform !== 'win32' }, async () => {
  const { dataDir, before } = await killedEarly(), real = fs.readFileSync, held = path.join(before, 'clipper.json'); let n = 0;
  fs.readFileSync = (f, ...a) => { if (f === held && ++n < 3) throw Object.assign(new Error('x'), { code: 'EBUSY' }); return real(f, ...a); };
  try { assert.equal(B.applyPending({ dataDir }).applied, true); } finally { fs.readFileSync = real; }
  const c = get(dataDir, 'clipper.json'); assert.deepEqual([c.speeds, c.exports[0].id, c.projects.length], [{ y: 2 }, 'mine', 1]); assert.equal(get(dataDir, 'folders.json').ffmpegDir, 'C:/ff');
});

test('a safety copy that is gone, or window settings that are locked, stop the restore too', { skip: process.platform !== 'win32' }, async () => {
  const a = await killedEarly(); fs.rmSync(path.join(a.before, 'clipper.json'));
  const r = B.applyPending({ dataDir: a.dataDir }); assert.equal(r.applied, false); assert.match(r.error, /a file it needs is missing/); assert.deepEqual(get(a.dataDir, 'clipper.json'), CLIPS_NOW);
  const b = await killedEarly();
  const q = await holding(path.join(b.dataDir, 'restore-pending/files/preferences.json'), () => B.applyPending({ dataDir: b.dataDir }));
  assert.equal(q.applied, false); assert.match(q.error, /Everything is as it was/); assert.deepEqual(listed(b.dataDir), b.was);
});

test('a backup cannot send LimeSauce to another computer: every stored file address stays on this PC', async () => {
  const { dataDir, out, dir } = scratch(); fill(dataDir); const NAS = '\\\\my-nas\\films\\holiday.mp4', id = 'a1b2c3d4e5f6', lyric = 'lyric-projects/' + 'a'.repeat(20) + '.json';
  put(dataDir, 'edit-projects.json', { projects: [{ id: 'mine', items: [{ source: NAS }] }] });
  const s = await make(dataDir).save(out);
  const bad = ['\\\\evil.invalid\\share\\x.mp4', '//evil.invalid/share/x.mp4', '\\/evil.invalid\\share\\x.mp4', '\\\\?\\UNC\\evil.invalid\\share\\x.mp4', '\\\\.\\UNC\\evil.invalid\\s\\x.mp4', ' \\\\evil.invalid\\share\\x.mp4', '\\\t\\evil.invalid\\share\\x.mp4', '//evil.invalid', 'file://evil.invalid/share/x.mp4', 'FILE:\\\\evil.invalid\\x.mp4', 'file:////evil.invalid/share/x.mp4', '\\\\evil.invalid\\share\\x\u2028.mp4', '//evil.invalid/share/x\u2029.mp4'];
  const fine = ['C:\\films\\x.mp4', 'D:/films/x.mp4', 'https://www.youtube.com/watch?v=1', 'file:///C:/films/x.mp4', '// a note about it', 'and/or', '/r/videos', 'say "hi" \\N there'];
  forge(s.folder, (m, add) => {
    add('clipper.json', JSON.stringify({ projects: bad.map((file, i) => ({ id: id.slice(0, 10) + String(i).padStart(2, '0'), status: 'ready', file, poster: file, clips: [{ id: 'c', poster: file, broll: { file } }] })) }));
    add('edit-projects.json', JSON.stringify({ projects: [{ id: 'p', items: [...bad, NAS].map((source) => ({ source })), notes: fine }] }));
    add('assets.json', JSON.stringify({ assets: { a: { file: bad[0] }, [bad[1]]: { tags: ['x'] } } }));
    add(lyric, JSON.stringify({ background: { file: bad[0] } }));
    add('preferences.json', JSON.stringify({ prefs: { 'openhiggsfield.settings.v1': JSON.stringify({ start: bad[0], text: fine[4] }), 'ls-profile-name': bad[1] } }));
  });
  const to = make(dataDir); assert.equal((await to.check(s.folder)).ok, true); to.putBack(); assert.equal(B.applyPending({ dataDir }).applied, true);
  const texts = (v) => (typeof v === 'string' ? (/^[[{]/.test(v) ? texts(JSON.parse(v)) : [v]) : v && typeof v === 'object' ? [...Object.keys(v), ...Object.values(v).flatMap(texts)] : []);
  const all = ['clipper.json', 'edit-projects.json', 'assets.json', lyric, 'restore-prefs.json'].flatMap((n) => texts(get(dataDir, n)));
  assert.ok(all.length > 50); assert.deepEqual(all.filter((t) => /evil/.test(t) && !/^C:\\not on this PC\\evil\.invalid$/.test(t)), [], 'no address of the other computer is left');
  const p = get(dataDir, 'edit-projects.json').projects[0]; assert.deepEqual(p.notes, fine, 'drive letters, links and words stay as they were');
  assert.equal(p.items[0].source, 'C:\\not on this PC\\x.mp4', 'the name is still readable'); assert.equal(p.items.at(-1).source, NAS, 'an address this PC used already stays');
  assert.deepEqual(Object.keys(get(dataDir, 'assets.json').assets), ['a']);
  // The real Clips page looks at every one of them: none of those looks leaves this PC, and each project asks where its video is.
  const real = fs.existsSync, asked = []; fs.existsSync = (f) => { asked.push(String(f)); return /^[\\/]{2}/.test(String(f)) ? false : real(f); };
  let st; try { st = createClipper({ ffmpeg: '', outDir: out, dataDir, workRoot: dir }).state(); } finally { fs.existsSync = real; }
  assert.equal(st.projects.length, bad.length); assert.ok(st.projects.every((x) => x.lost)); assert.deepEqual(asked.filter((f) => /^\s*([\\/]{2}|file:)/i.test(f)), []);
});

test('the movement line goes along with the video prompt it belongs to', async () => {
  const P = 'openhiggsfield.videoPrompt.v1', M = 'openhiggsfield.videoPrompt.moves';
  const back = async (prefs) => { const { dataDir, out } = scratch(); fill(dataDir); await ready(dataDir, dataDir, out, prefs); assert.equal(B.applyPending({ dataDir }).applied, true); return get(dataDir, 'restore-prefs.json').prefs; };
  assert.deepEqual(await back({ [P]: 'A dance', [M]: 'How it moves: Slow camera' }), { [P]: 'A dance', [M]: 'How it moves: Slow camera' });
  assert.deepEqual(await back({ [P]: 'A dance' }), { [P]: 'A dance', [M]: '' }, 'a note about the old prompt is cleared');
  assert.deepEqual(await back({ 'cc-theme-v2': 'light' }), { 'cc-theme-v2': 'light' }, 'no prompt in the backup: this PC keeps its prompt and its note');
  assert.ok(fs.readFileSync(path.join(ROOT, 'renderer2/src/views/CreativeStudio.tsx'), 'utf8').includes("'" + M + "'"), 'the page still uses this name');
});

test('a waiting backup can be called off, but not once files are already going in', async () => {
  const { dataDir, out } = scratch(); fill(dataDir);
  await ready(dataDir, dataDir, out); put(dataDir, 'projects.json', { v: 1, projects: [{ id: 'new' }] });
  assert.deepEqual(make(dataDir).cancelBack(), { ok: true, waiting: false });
  assert.equal(make(dataDir).status().waiting, false); assert.equal(fs.existsSync(path.join(dataDir, 'restore-pending')), false);
  assert.equal(B.atStart({ env: {}, ipcMain: { on() {} }, dataDir }).applied, false); assert.equal(get(dataDir, 'projects.json').projects[0].id, 'new');
  assert.equal(make(dataDir).cancelBack().ok, true, 'nothing waiting is fine too');

  await ready(dataDir, dataDir, out); closed(dataDir);
  const code = 'require(' + LIB + ").applyPending({ dataDir: process.argv[1], onStep: (s) => { if (s === 'placed') process.exit(9); } });";
  assert.equal(spawnSync(process.execPath, ['-e', code, dataDir], { windowsHide: true }).status, 9);
  assert.match(make(dataDir).cancelBack().error, /already going in/); assert.equal(make(dataDir).status().waiting, true);
  assert.equal(B.applyPending({ dataDir }).applied, true);
});

test('LimeSauce started again while the question is open: the picked backup stays usable', async () => {
  const { dataDir, out } = scratch(); fill(dataDir);
  const b = make(dataDir); const s = await b.save(out); assert.equal((await b.check(s.folder)).ok, true);
  const code = 'require(' + LIB + ').atStart({ env: {}, ipcMain: { on() {} }, dataDir: process.argv[1] })';
  assert.equal(spawnSync(process.execPath, ['-e', code, dataDir], { windowsHide: true }).status, 0);
  assert.equal(fs.existsSync(path.join(dataDir, 'restore-checked')), true);
  assert.equal(b.putBack().ok, true);
  // The one that picked it is gone: the next start tidies up.
  await b.check(s.folder); const f = path.join(dataDir, 'restore-checked/picked-by.json'); fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), boot: 0 }));
  spawnSync(process.execPath, ['-e', code, dataDir], { windowsHide: true }); assert.equal(fs.existsSync(path.join(dataDir, 'restore-checked')), false);
});

test('Clips projects come back with their changes and words, also when the video is not on this PC', async () => {
  const a = scratch(), b = scratch(), id = 'a1b2c3d4e5f6';
  const video = path.join(a.dir, 'talk.mp4').replace(/\\/g, '/'); fs.writeFileSync(video, 'v'); const pic = path.join(a.dir, 'pic.jpg'); fs.writeFileSync(pic, 'p');
  const project = { id, file: video, name: 'talk.mp4', key: video + '|1|1', status: 'ready', probe: { duration: 60, width: 1920, height: 1080 }, settings: {}, poster: pic, clips: [{ id: 'c1', start: 1, end: 9, title: 'Best bit', poster: pic, edit: { title: 'My own title' } }] };
  put(a.dataDir, 'clipper.json', { v: 1, speeds: { x: 1 }, projects: [project], exports: [{ id: 'e1', status: 'done', out: 'C:/old/out.mp4' }] });
  put(a.dataDir, 'clipper-words/' + id + '.json', { words: [{ w: 'Hello', s: 1, e: 2 }], loud: null, info: {} });
  const s = await make(a.dataDir).save(a.out); assert.equal(s.ok, true, s.error);
  assert.deepEqual(Object.keys(get(s.folder, 'clipper.json')), ['projects']);
  forge(s.folder, (m, add) => add('clipper.json', JSON.stringify({ projects: [project, { ...project, id: '../../evil' }] })));
  put(b.dataDir, 'clipper.json', { v: 1, speeds: { y: 2 }, projects: [], exports: [{ id: 'mine', status: 'done', out: 'C:/x.mp4' }] });
  fs.rmSync(video); fs.rmSync(pic);
  const to = make(b.dataDir); assert.equal((await to.check(s.folder)).ok, true); to.putBack(); assert.equal(B.applyPending({ dataDir: b.dataDir }).applied, true);
  assert.deepEqual(get(b.dataDir, 'clipper.json').speeds, { y: 2 });
  const clips = createClipper({ ffmpeg: '', outDir: b.out, dataDir: b.dataDir, workRoot: b.dir }); const st = clips.state();
  assert.deepEqual(st.projects.map((p) => p.id), [id]); assert.equal(st.projects[0].lost, true, 'the page asks where the video is now'); assert.equal(st.projects[0].poster, null);
  assert.equal(st.projects[0].clips[0].edit.title, 'My own title'); assert.equal(st.exports[0].id, 'mine');
  assert.equal(clips.words(id).words[0].w, 'Hello');
});

test('the second secret check: what it catches and what it leaves alone', () => {
  const R = 'aB3dE5gH7jK9mN1pQ3sT5vW7yZ9', left = (v) => { const c = { n: 0 }; const o = B.strip(v, c); return [o, c.n]; };
  for (const [k, v] of Object.entries({ tokens: ['abc-def'], apiKeys: { a: 'x' }, api_keys: 'x', auth: 'abc', pwd: 'hunter', cookies: 'a=b', clientSecrets: 'x' })) assert.deepEqual(left({ [k]: v }), [{}, 1], k);
  for (const v of ['https://x.example/v1?api_key=' + R, 'https://x.example/v1?a=1&access_token=' + R, 'https://maps.example/js?key=' + R, 'https://me:' + 'hunter2@x.example/', 'ya29.' + R, '123456789:' + 'AAH' + 'b1c2d3e4'.repeat(4), 'xai-' + R, 'use ' + KEY + ' here', 'sk-' + 'proj-' + R + '_' + R, 'gsk_' + R, 'hf_' + R]) assert.deepEqual(left({ note: v }), [{}, 1], v);
  for (const v of [{ a: 'sk-learn-pipeline-tutorial-for-beginners' }, { a: 'pk_dedistill_model_v2_final.safetensors' }, { a: 'hf_model_name_that_is_long_enough' }, { a: 'https://x.example/v1?api_key=YOUR_API_KEY' }, { a: 'https://www.tiktok.com/@me?key=home' }, { a: 'http://localhost:8080/@me' }, { a: '2026-12-27 10:30:00' },
    { tokens: 5000, max_tokens: '4096', dailyTokens: { used: 5 } }, { author: 'me', key: 'a|b' }, { token: '', password: null, secret: false }]) assert.deepEqual(left(v), [v, 0], JSON.stringify(v));
});

test('what the person reads after a save', async () => {
  const S = await import(require('node:url').pathToFileURL(path.join(ROOT, 'renderer2/src/lib/settings.ts')).href);
  assert.equal(S.backupLine({ ok: true, saved: 3 }).text, 'Saved 3 files.');
  assert.equal(S.backupLine({ ok: true, saved: 3, secrets: 2 }).text, 'Saved 3 files. 2 things that looked like keys or passwords were left out.');
  assert.match(S.backupLine({ ok: false, error: 'Not everything was saved.', secrets: 1 }).text, /saved\. 1 thing that looked like a key or password was left out\.$/);
});

test('a second window waits while the first one is still open', async () => {
  const { dataDir, out } = scratch(); fill(dataDir);
  await ready(dataDir, dataDir, out);
  const code = `process.stdout.write(JSON.stringify(require(${JSON.stringify(path.join(ROOT, 'settings-backup.cjs'))}).applyPending({ dataDir: process.argv[1] })))`;
  assert.deepEqual(JSON.parse(spawnSync(process.execPath, ['-e', code, dataDir], { windowsHide: true, encoding: 'utf8' }).stdout), { applied: false, waiting: true });
  assert.equal(make(dataDir).status().waiting, true);
});

test('the settings bridge: folder windows, a cancel, the lock and the preview choice', async () => {
  const { dir, dataDir, out } = scratch(); fill(dataDir); const previewDir = path.join(dir, 'models');
  pref.writePreference(previewDir, 'soft');
  const h = {}; let picked = null, locked = false;
  const wire = () => SC.registerSettingsIpc({ ipcMain: { handle: (c, f) => { h[c] = f; } }, isLocked: () => locked, lockedReply: () => ({ ok: false, locked: true }), pickFolder: async () => picked, settings: SC.createSettings({ dataDir, previewDir, backup: make(dataDir) }) });
  wire(); const call = (...a) => h['cc:settings']({}, ...a);
  assert.deepEqual((await call('read')).backup, { waiting: false, last: null, prefKeys: [...B.PREF_KEYS] });
  assert.deepEqual(await call('saveBackup', {}), { ok: false, cancelled: true });
  locked = true; assert.equal((await call('saveBackup', {})).locked, true); locked = false;
  picked = out; const s = await call('saveBackup', { 'cc-theme-v2': 'light' }); assert.equal(s.ok, true, s.error);
  picked = s.folder; assert.equal((await call('pickBackup')).count, s.saved - 1); assert.equal((await call('putBack', {})).ok, true);
  locked = true; assert.equal((await call('cancelBack')).locked, true); locked = false; assert.equal((await call('read')).backup.waiting, true);
  assert.equal((await call('cancelBack')).ok, true); assert.equal((await call('read')).backup.waiting, false);
  await call('pickBackup'); assert.equal((await call('putBack', {})).ok, true);
  pref.writePreference(previewDir, 'adult'); B.applyPending({ dataDir }); wire();
  assert.equal((await call('read')).preview.maxLevel, 'soft');
});

test('main.js puts a waiting backup in place before paths.cjs reads folders.json, and preload hands the window its part', () => {
  const main = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  const a = main.indexOf("require('./settings-backup.cjs').atStart("); assert.ok(a > main.indexOf("require('./fresh-copy.cjs')") && a < main.indexOf("require('./paths.cjs')"));
  const pre = fs.readFileSync(path.join(ROOT, 'preload.js'), 'utf8'); assert.ok(pre.includes(`process.env.${B.PREFS_ENV} ? ipcRenderer.sendSync('${B.PREFS_CHANNEL}') : null`), 'asks only when something is waiting: with nobody listening the window would hang');
});
