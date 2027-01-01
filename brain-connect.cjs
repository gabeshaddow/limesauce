'use strict';
// Puts LimeSauce's notes connector (brain-mcp.cjs) into the settings of other AI apps, after the owner's click, and
// takes it out again. Only our own entry is touched. The file from before is kept next to it (.before-limesauce.bak).
// Formats checked 2026-12-29 against the makers' pages: Claude Code `claude mcp add`, claude_desktop_config.json,
// ~/.codex/config.toml (shared by the ChatGPT desktop app and Codex), ~/.gemini/settings.json.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

const NAME = 'limesauce-brain'; // Gemini CLI: no underscores in a server name
const SECTION = /^\s*\[\s*["']?mcp_servers["']?\s*\.\s*["']?limesauce-brain["']?\s*(?:\.[^\]]*)?\]/;

const readText = (f) => { try { return fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, ''); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };
/** before: the text that was there. ours: it already held our entry, so the copy from before LimeSauce stays as it is. */
function put(file, text, before, ours = false) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (before !== null && !(ours && fs.existsSync(file + '.before-limesauce.bak'))) fs.copyFileSync(file, file + '.before-limesauce.bak');
  // A settings file that is a link (dotfiles) keeps being one.
  let real = file; try { real = fs.realpathSync(file); } catch { /* new file */ }
  fs.writeFileSync(real + '.limesauce.tmp', text, 'utf8'); fs.renameSync(real + '.limesauce.tmp', real);
}
/** The TOML without our sections; everything else stays letter for letter, the owner's comments inside them too. */
function withoutToml(text) {
  const out = []; let mine = false;
  for (const l of String(text).split('\n')) { if (/^\s*\[/.test(l)) mine = SECTION.test(l); if (!mine || /^\s*#/.test(l)) out.push(l); }
  return out.join('\n');
}
const T = (s) => JSON.stringify(String(s));
const toml = (e) => `[mcp_servers.${NAME}]\ncommand = ${T(e.command)}\nargs = [${e.args.map(T).join(', ')}]\n\n[mcp_servers.${NAME}.env]\n${Object.entries(e.env).map(([k, v]) => `${k} = ${T(v)}`).join('\n')}\n`;

function createConnector({ env = process.env, home = env.USERPROFILE || os.homedir(), command = process.execPath, script = path.join(__dirname, 'brain-mcp.cjs'), dataDir, run = execFile }) {
  const roaming = env.APPDATA || path.join(home, 'AppData', 'Roaming'), local = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
  const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
  const dirs = (p) => { try { return fs.readdirSync(p); } catch { return []; } };
  /** The Claude app as a Windows package keeps its own copy of AppData. Its file wins over the usual one when both are there. */
  const claudeDirs = () => [...dirs(path.join(local, 'Packages')).filter((n) => /^Claude_/i.test(n)).map((n) => path.join(local, 'Packages', n, 'LocalCache', 'Roaming', 'Claude')), path.join(roaming, 'Claude')];
  function claudeApp() {
    const all = claudeDirs(), dir = all.find((d) => isFile(path.join(d, 'claude_desktop_config.json'))) || all.find(isDir) || all.at(-1);
    return path.join(dir, 'claude_desktop_config.json');
  }
  function claudeExe() {
    const places = [path.join(home, '.local', 'bin', 'claude.exe'), ...String(env.PATH || env.Path || '').split(path.delimiter).filter(Boolean).map((d) => path.join(d, 'claude.exe')),
      path.join(roaming, 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe'),
      // The copy the Claude desktop app brings along, newest first.
      ...claudeDirs().flatMap((d) => dirs(path.join(d, 'claude-code')).sort((a, b) => b.localeCompare(a, 'en', { numeric: true })).map((v) => path.join(d, 'claude-code', v, 'claude.exe')))];
    return places.find(isFile) || null;
  }
  const FILES = {
    'claude-code': () => path.join(home, '.claude.json'),
    'claude-app': claudeApp,
    'chatgpt-app': () => path.join(env.CODEX_HOME || path.join(home, '.codex'), 'config.toml'),
    'gemini-cli': () => path.join(home, '.gemini', 'settings.json'),
  };
  const found = {
    'claude-code': () => !!claudeExe() || isFile(FILES['claude-code']()),
    'claude-app': () => isDir(path.dirname(claudeApp())),
    'chatgpt-app': () => isDir(path.dirname(FILES['chatgpt-app']())),
    'gemini-cli': () => isDir(path.dirname(FILES['gemini-cli']())),
  };
  // LimeSauce itself runs the connector, so nobody has to install Node.
  const entry = (key) => ({ command, args: [script], env: { ELECTRON_RUN_AS_NODE: '1', CC_DATA_DIR: dataDir, LIMESAUCE_BRAIN_KEY: key } });
  const words = (key) => JSON.stringify({ mcpServers: { [NAME]: entry(key) } }, null, 2);

  function json(file, change) {
    const before = readText(file); let j = {};
    if (before && before.trim()) { try { j = JSON.parse(before); } catch { throw new Error('Its settings file could not be read, so nothing was changed: ' + file); } }
    if (!j || typeof j !== 'object' || Array.isArray(j) || (j.mcpServers !== undefined && (typeof j.mcpServers !== 'object' || !j.mcpServers || Array.isArray(j.mcpServers)))) throw new Error('Its settings file looks different than expected, so nothing was changed: ' + file);
    const had = !!(j.mcpServers && j.mcpServers[NAME]);
    if (change(j) === false) return;
    put(file, JSON.stringify(j, null, 2) + '\n', before, had);
  }
  const claude = (args) => new Promise((ok) => run(claudeExe(), args, { windowsHide: true, timeout: 30000, cwd: home }, (err, out, bad) => ok({ ok: !err, error: String(bad || out || (err && err.message) || '').trim().slice(0, 200) })));

  /** Is our entry in that app's settings right now? */
  function has(id) {
    try {
      const t = FILES[id] && readText(FILES[id]()); if (!t) return false;
      if (id === 'chatgpt-app') return t.split('\n').some((l) => SECTION.test(l));
      const j = JSON.parse(t); return !!(j.mcpServers && j.mcpServers[NAME]);
    } catch { return false; }
  }
  async function add(id, key) {
    const e = entry(key);
    if (id === 'claude-code') {
      // Its settings file is in use while it runs, so its own command writes it.
      if (!claudeExe()) throw new Error('Claude Code was not found on this PC. Use Another app and paste the text into its settings.');
      if (has(id)) await claude(['mcp', 'remove', '--scope', 'user', NAME]);
      const r = await claude(['mcp', 'add', '--scope', 'user', ...Object.entries(e.env).flatMap(([k, v]) => ['--env', `${k}=${v}`]), '--transport', 'stdio', NAME, '--', e.command, ...e.args]);
      // Its answer can hold the command with the key in it.
      if (!r.ok) throw new Error('Claude Code did not accept it: ' + r.error.split(key).join('(key)'));
    } else if (id === 'chatgpt-app') {
      const f = FILES[id](), before = readText(f), rest = withoutToml(before || '').replace(/\s+$/, '');
      if (/^\s*mcp_servers\s*=/m.test(rest)) throw new Error('Its settings file looks different than expected, so nothing was changed: ' + f);
      put(f, (rest ? rest + '\n\n' : '') + toml(e), before, has(id));
    } else if (FILES[id]) json(FILES[id](), (j) => { j.mcpServers = { ...(j.mcpServers || {}), [NAME]: e }; });
    else throw new Error('That app is not on the list.');
  }
  async function remove(id) {
    if (!FILES[id] || !has(id)) return;
    if (id === 'claude-code') { if (!claudeExe()) throw new Error('Claude Code was not found on this PC.'); const r = await claude(['mcp', 'remove', '--scope', 'user', NAME]); if (!r.ok) throw new Error('Claude Code did not remove it: ' + r.error); return; }
    if (id === 'chatgpt-app') { const f = FILES[id](), before = readText(f); put(f, withoutToml(before).replace(/\s+$/, '') + '\n', before, true); return; }
    json(FILES[id](), (j) => { const { [NAME]: _x, ...rest } = j.mcpServers || {}; j.mcpServers = rest; });
  }
  return { add, remove, has, words, found: (id) => !!(found[id] && found[id]()), files: FILES };
}
module.exports = { createConnector, withoutToml, NAME };
