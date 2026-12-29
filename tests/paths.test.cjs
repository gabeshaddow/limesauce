// paths.cjs: every machine root derives from the environment, with overrides.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const P = require('../paths.cjs');

test('defaults derive from USERPROFILE / LOCALAPPDATA / APPDATA / OneDrive', () => {
  const p = P.build({ USERPROFILE: 'D:\\Home\\alice', LOCALAPPDATA: 'D:\\Home\\alice\\AppData\\Local', APPDATA: 'D:\\Home\\alice\\AppData\\Roaming', OneDrive: 'E:\\Cloud' }, '/ignored');
  assert.equal(p.HOME, 'D:/Home/alice');
  assert.equal(p.MODELS_ROOT, 'D:/Home/alice/models');
  assert.equal(p.MODELS_REPOS, 'D:/Home/alice/models/Models');
  assert.equal(p.HERMES_HOME, 'D:/Home/alice/AppData/Local/hermes');
  assert.equal(p.HERMES_EXE, 'D:/Home/alice/AppData/Local/hermes/hermes-agent/.hermes/bin/hermes.exe');
  assert.equal(p.XPORT_EXE, 'D:/Home/alice/AppData/Local/Programs/Xport Studio/Xport Studio.exe');
  assert.equal(p.AGENT_APPS, 'D:/Home/alice/agent-apps');
  assert.equal(p.DATA_DIR, 'D:/Home/alice/AppData/Roaming/CommandCenter');
  assert.deepEqual(p.VAULT_CANDIDATES, ['D:/Home/alice/Documents/Obsidian Vault', 'D:/Home/alice/Documents/LimeSauce Vault']);
});

test('Xport Studio: the normal install first, a developer build last, the normal place when there is none', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'xport-')), env = { USERPROFILE: home, LOCALAPPDATA: path.join(home, 'Local') };
  const put = (...p) => { const f = path.join(home, ...p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, ''); return P.norm(f); };
  const normal = P.norm(path.join(home, 'Local', 'Programs', 'Xport Studio', 'Xport Studio.exe'));
  assert.equal(P.build(env).XPORT_EXE, normal);
  const own = put('xport-studio-v2', 'electron', 'dist', 'win-unpacked', 'Xport Studio.exe');
  assert.equal(P.build(env).XPORT_EXE, own);
  put('Local', 'Programs', 'Xport Studio', 'Xport Studio.exe');
  assert.equal(P.build(env).XPORT_EXE, normal);
  assert.equal(P.build({ ...env, CC_XPORT_ROOT: path.join(home, 'xport-studio-v2') }).XPORT_EXE, own, 'a folder picked by hand wins');
  fs.rmSync(home, { recursive: true, force: true });
});

test('missing env falls back to os.homedir() shaped defaults', () => {
  const p = P.build({}, '/home/bob');
  assert.equal(p.HOME, '/home/bob');
  assert.equal(p.LOCALAPPDATA, '/home/bob/AppData/Local');
  assert.equal(p.ONEDRIVE, '/home/bob/OneDrive');
  // The first usual place that has one; on a PC without ComfyUI the place LimeSauce puts it.
  const no = () => false, spare = '/home/bob/AppData/Roaming/CommandCenter/ComfyUI/ComfyUI';
  assert.equal(P.findComfy('/home/bob', (f) => /^D:/.test(f), spare), 'D:/ComfyUI_windows_portable/ComfyUI');
  assert.equal(P.findComfy('/home/bob', no, spare), spare);
  assert.equal(p.COMFY_ROOT, P.findComfy('/home/bob', undefined, spare));
  assert.equal(p.COMFY_PYTHON, p.COMFY_ROOT.replace(/\/ComfyUI$/, '/python_embeded/python.exe'));
});

test('CC_* overrides win over the derived defaults', () => {
  const p = P.build({ USERPROFILE: 'C:\\Users\\x', CC_MODELS_ROOT: 'F:\\models\\', CC_HERMES_HOME: 'F:/hermes', CC_COMFY_ROOT: 'G:/Comfy/ComfyUI', CC_XPORT_ROOT: 'F:/xp', CC_AGENT_APPS: 'F:/apps', CC_TOOLS_ROOT: 'F:/tools', CC_DATA_DIR: 'F:/state' });
  assert.equal(p.MODELS_ROOT, 'F:/models');
  assert.equal(p.STUDIO_DIR, 'F:/models/_model_browser');
  assert.equal(p.HERMES_TOOLS, 'F:/hermes/tools');
  assert.equal(p.COMFY_PYTHON, 'G:/Comfy/python_embeded/python.exe');
  assert.equal(p.XPORT_ROOT, 'F:/xp');
  assert.equal(p.AGENT_APPS, 'F:/apps');
  assert.equal(p.TOOLS_ROOT, 'F:/tools');
  assert.equal('TOOLS_MD' in p, false, 'the toolchain index left the app with the palette entry');
  assert.equal(p.LOG_DIR, 'F:/state/logs');
  assert.equal(p.VAULT_BACKUPS, 'F:/state/vault-backups');
});

test('renderer subset only exposes folders', () => {
  const r = P.forRenderer(P.build({ USERPROFILE: 'C:\\Users\\x' }));
  assert.deepEqual(Object.keys(r).sort(), ['agentApps', 'comfyRoot', 'facelessRoot', 'ffmpegDir', 'higgsfieldDir', 'modelsLibrary', 'modelsRoot', 'vaultBackups']);
  for (const v of Object.values(r)) assert.equal(typeof v, 'string');
  assert.ok(!JSON.stringify(r).includes('llama-key'));
});

test('a new PC gets plain folder names; a PC with the old ones keeps them', () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'paths-new-')), at = () => P.build({ USERPROFILE: home, CC_MODELS_ROOT: path.join(home, 'models') });
  try {
    let p = at();
    assert.match(p.FACELESS_ROOT, /\/Captions and uploads$/);
    assert.match(P.forRenderer(p).higgsfieldDir, /\/Videos\/(LimeSauce|Mission Control)$/, 'Settings names the folder things really go to');
    for (const d of ['Faceless Youtube', 'Higgsfield FREE']) fs.mkdirSync(path.join(home, 'models', d), { recursive: true });
    p = at();
    assert.match(p.FACELESS_ROOT, /\/Faceless Youtube$/); assert.match(P.forRenderer(p).higgsfieldDir, /\/Higgsfield FREE$/);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('no C:/Users/<name> literal remains in source modules (configs excepted)', () => {
  const root = path.join(__dirname, '..');
  const skip = new Set(['node_modules', 'dist', 'renderer', 'config', 'tests', 'docs', '.git', 'data']);
  const offenders = [];
  // Only check files TRACKED by git: the repo tree also holds untracked scratch work from
  // other workstreams (fireplace-recovery scripts etc.) that are not modules of this repo.
  // Stage a file (git add) and it becomes covered — a committed literal still fails this test.
  let tracked = null;
  try {
    const out = require('node:child_process').execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' });
    tracked = new Set(out.split('\0').filter(Boolean));
  } catch { tracked = null; } // git unavailable: fall back to scanning everything
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (skip.has(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { walk(full); continue; }
      if (!/\.(cjs|js|ts|tsx)$/.test(e.name)) continue;
      if (/\.(test|spec)\.(ts|cjs)$/.test(e.name)) continue;
      const rel = path.relative(root, full).split(path.sep).join('/');
      if (tracked && !tracked.has(rel)) continue;
      const text = fs.readFileSync(full, 'utf8');
      if (/[A-Z]:[\\/]+Users[\\/]+(?!Public\b|you\b|name\b|me\b|alice\b|sam\b)[a-z0-9]/i.test(text)) offenders.push(rel);
    }
  })(root);
  assert.deepEqual(offenders, []);
});

test('resolvePython never returns the WindowsApps stub and picks a real interpreter per need', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { resolvePython, build } = require('../paths.cjs');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'py-res-'));
  const local = path.join(home, 'AppData', 'Local');
  const hermesPy = path.join(local, 'hermes', 'tools', 'python-3.14.7-win32-x64', 'python.exe');
  const comfyPy = path.join(home, 'Comfy', 'python_embeded', 'python.exe');
  for (const f of [hermesPy, comfyPy]) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, ''); }
  const env = { USERPROFILE: home, LOCALAPPDATA: local, CC_COMFY_ROOT: path.join(home, 'Comfy', 'ComfyUI') };
  const norm = (p) => p.split(path.sep).join('/');
  assert.equal(resolvePython('stdlib', env), norm(hermesPy));
  assert.equal(resolvePython('pillow', env), norm(comfyPy));
  assert.equal(resolvePython('stdlib', { ...env, CC_PYTHON: 'C:/Users/x/AppData/Local/Microsoft/WindowsApps/python.exe' }), norm(hermesPy));
  assert.ok(build(env));
  const real = resolvePython('stdlib');
  if (real) assert.doesNotMatch(real, /WindowsApps/i);
});

test('ffmpeg and yt-dlp: Hermes ffmpeg first, then PATH; yt-dlp in helper apps, then PATH; env wins', () => {
  const { build, findFfmpegDir } = require('../paths.cjs');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-res-'));
  const norm = (p) => p.split(path.sep).join('/');
  const local = path.join(home, 'AppData', 'Local');
  const onPathDir = path.join(home, 'bin');
  fs.mkdirSync(onPathDir, { recursive: true });
  fs.writeFileSync(path.join(onPathDir, 'ffmpeg.exe'), ''); fs.writeFileSync(path.join(onPathDir, 'yt-dlp.exe'), '');
  const env = { USERPROFILE: home, LOCALAPPDATA: local, PATH: onPathDir, CC_DATA_DIR: path.join(home, 'data') };
  // No Hermes: found on PATH
  assert.equal(build(env).FFMPEG_DIR, norm(onPathDir));
  assert.equal(build(env).YTDLP, norm(path.join(onPathDir, 'yt-dlp.exe')));
  // Hermes ffmpeg present: newest wins
  for (const v of ['ffmpeg-8.0-win32-x64', 'ffmpeg-9.0.1-win32-x64']) { const b = path.join(local, 'hermes', 'tools', v, 'bin'); fs.mkdirSync(b, { recursive: true }); fs.writeFileSync(path.join(b, 'ffmpeg.exe'), ''); }
  assert.equal(findFfmpegDir(norm(path.join(local, 'hermes', 'tools')), env), norm(path.join(local, 'hermes', 'tools', 'ffmpeg-9.0.1-win32-x64', 'bin')));
  // yt-dlp in helper apps wins over PATH; env wins over both
  const yt = path.join(home, 'agent-apps', 'yt-dlp', 'yt-dlp.exe'); fs.mkdirSync(path.dirname(yt), { recursive: true }); fs.writeFileSync(yt, '');
  assert.equal(build(env).YTDLP, norm(yt));
  assert.equal(build({ ...env, CC_FFMPEG_DIR: 'X:/ff', CC_YTDLP: 'X:/y.exe' }).FFMPEG_DIR, 'X:/ff');
  assert.equal(build({ ...env, CC_YTDLP: 'X:/y.exe' }).YTDLP, 'X:/y.exe');
});

test('config tokens fill in for this PC, deep, and the ComfyUI extra paths file is written per PC', () => {
  const { expand, comfyModelPathsFile, build } = require('../paths.cjs');
  const p = { HOME: 'H:/me', AGENT_APPS: 'H:/me/apps', MODELS_ROOT: 'M:/models', COMFY_ROOT: 'C:/Comfy' };
  assert.deepEqual(expand({ a: '{AGENT_APPS}/x', b: ['{MODELS_ROOT}', 3], c: { d: '{HOME}/{UNKNOWN}' } }, p), { a: 'H:/me/apps/x', b: ['M:/models', 3], c: { d: 'H:/me/{UNKNOWN}' } });
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cfg-tok-'));
  const cfg = path.join(home, 'config'); fs.mkdirSync(cfg);
  fs.writeFileSync(path.join(cfg, 'comfy-model-paths.yaml'), 'a:\n  base_path: {MODELS_ROOT}\n');
  const pb = { ...build({ USERPROFILE: home, CC_DATA_DIR: path.join(home, 'data'), CC_MODELS_ROOT: 'M:/models' }) };
  const out = comfyModelPathsFile(pb, cfg);
  assert.equal(fs.readFileSync(out, 'utf8'), 'a:\n  base_path: M:/models\n');
  // shipped config files carry no personal home folder
  for (const f of ['local-apps.json', 'tool-guides.json', 'workspaces.json', 'comfy-model-paths.yaml']) assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '..', 'config', f), 'utf8'), /[A-Z]:[\\/]+Users[\\/]+(?!Public\b|you\b|name\b|me\b|alice\b|sam\b)[a-z0-9]/i, f);
});

test('a model library already on the desktop keeps being used; a new PC gets <home>/models', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-models-')); const fwd = home.replace(/\\/g, '/');
  try {
    assert.equal(P.build({ USERPROFILE: home }).MODELS_ROOT, fwd + '/models');
    fs.mkdirSync(path.join(home, 'OneDrive', 'Desktop', 'models'), { recursive: true });
    assert.equal(P.build({ USERPROFILE: home }).MODELS_ROOT, fwd + '/OneDrive/Desktop/models');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('the model catalog of a PC without a library folder is empty, not an error', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-empty-'));
  try {
    const out = require('node:child_process').execFileSync(process.execPath, ['-e', "const b=require('./local-models.cjs').createModelBridge(require('node:path').resolve('config'));const c=b.catalog();const list=Array.isArray(c)?c:(c.models||c.items||[]);console.log('N='+list.length);process.exit(0)"],
      { cwd: path.join(__dirname, '..'), encoding: 'utf8', windowsHide: true, env: { ...process.env, CC_MODELS_ROOT: path.join(home, 'nope'), CC_COMFY_ROOT: path.join(home, 'none'), CC_DATA_DIR: path.join(home, 'data') } });
    assert.match(out, /N=0/);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});
