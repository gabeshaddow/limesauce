'use strict';
// Makes a clean copy of this repo for publishing. It copies the tracked files into a NEW folder, leaves out private
// notes and one-off tools, and then reads every copied file. Anything private in there means: do not publish.
//
//   node scripts/public-export.cjs <new empty folder> --words <private-words.json> [--also <file or folder>]...
//
// --words  { "words": ["names, places, ids that must not be in the copy"], "look": ["words a person should look at"] }
//          The file must be outside the repo. A "words" hit fails the export, a "look" hit is only listed.
// --also   a file or folder that git does not track yet.
//
// It never runs git: the list of tracked files is read from git's own index file. Nothing is uploaded.
const fs = require('node:fs');
const path = require('node:path');

// ---- what goes in ------------------------------------------------------------------------------------------------

// Written into the copy under another name; the private file of that name stays behind.
const SWAP = { 'CHANGELOG.md': 'CHANGELOG-PUBLIC.md' };
const DOCS_KEEP = new Set(['docs/v3/DESIGN.md']);
// Test helpers the tests load. Every other file in tests/ that is not a *.test.cjs or a fixture is a hand-run tool.
const TEST_HELPERS = new Set(['tests/bundled-packages.cjs', 'tests/drawn-face.cjs', 'tests/repo-files.cjs', 'tests/sound-check.cjs']);
const TESTS_LEFT_OUT = new Set(['tests/projects-cleanup.test.cjs']);
// Every script is on one of these two lists. A new script on neither one stops the export until somebody decides.
const SCRIPTS_KEEP = [
  /^scripts\/(clipper|prompt-evolve|yue2|clip-examples|model-presets|licence-texts)\//,
  /^scripts\/(character-sheet-compose|lyric-analyze|script-library-whisper)\.py$/,
  /^scripts\/(civitai-production-refresh|collect-licences|daily-note|feedback-weekly|lyric-previews|public-export)\.cjs$/,
  /^scripts\/flashvsr-comfy-cancel\.patch$/,
  /^scripts\/viral\/(analyze|diarize|font-em|measure|speakers|words)\.py$/, /^scripts\/viral\/(ocr-boxes\.ps1|requirements-captions\.txt)$/,
];
const SCRIPTS_LEAVE = [
  /^scripts\/(audit|verify|siq|studio-iq)-[^/]+$/,
  /^scripts\/(backup-llm-bench|creator-contact-sheet|extract-last-json)\.py$/,
  /^scripts\/(fetch-civitai-previews-by-hash|findings-seed|model-previews-fallback|needs-rank-proof|projects-cleanup|projects-seed|shrink-bench(-[a-z]+)?|ui-count)\.cjs$/,
  /^scripts\/viral\/[^/]+$/, // what is left after the keep list: labelling, training and proof runs
];

/** 'keep', a plain reason to leave the file out, or null when nobody has decided yet. */
function decide(rel) {
  if (SWAP[rel]) return 'swapped for ' + SWAP[rel];
  if (Object.values(SWAP).includes(rel)) return 'written under its public name';
  if (rel.startsWith('docs/')) return DOCS_KEEP.has(rel) ? 'keep' : 'private notes';
  if (rel === 'fetch-previews-report.json') return 'a report of one PC';
  if (rel.startsWith('tests/')) return !TESTS_LEFT_OUT.has(rel) && (/^tests\/[^/]+\.test\.cjs$/.test(rel) || rel.startsWith('tests/fixtures/') || TEST_HELPERS.has(rel)) ? 'keep' : 'a hand-run test tool';
  if (rel.startsWith('renderer2/tests/')) return /\.test\.ts$/.test(rel) ? 'keep' : 'a hand-run test tool';
  if (rel.startsWith('scripts/')) return SCRIPTS_KEEP.some((r) => r.test(rel)) ? 'keep' : SCRIPTS_LEAVE.some((r) => r.test(rel)) ? 'a one-off script' : null;
  if (/^(proof|scratchpad|brag-output|\.claude)\//.test(rel) || /^brand\/launch(\/|$)/i.test(rel)) return 'private run output';
  return 'keep';
}

// ---- the tracked files, without git --------------------------------------------------------------------------------

/** The folder that holds git's index: .git, or the place a worktree's .git file points at. */
function gitDir(root) {
  const g = path.join(root, '.git');
  if (fs.statSync(g).isDirectory()) return g;
  const m = /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(g, 'utf8'));
  if (!m) throw new Error('The .git file says nothing about where git keeps its list.');
  return path.resolve(root, m[1]);
}
/** Every path in a git index (versions 2 to 4): [{ path, mode }]. */
function readIndex(buf) {
  if (buf.toString('latin1', 0, 4) !== 'DIRC') throw new Error('This is not a git index.');
  const version = buf.readUInt32BE(4), count = buf.readUInt32BE(8), out = [];
  if (version < 2 || version > 4) throw new Error(`Git index version ${version} is not known here.`);
  let at = 12, last = Buffer.alloc(0);
  for (let i = 0; i < count; i++) {
    const start = at, mode = buf.readUInt32BE(at + 24), flags = buf.readUInt16BE(at + 60);
    at += 62 + (version > 2 && flags & 0x4000 ? 2 : 0);
    let name;
    if (version === 4) { // each name is stored as: drop this many bytes from the last name, then add these
      let b = buf[at++], drop = b & 127;
      while (b & 128) { b = buf[at++]; drop = ((drop + 1) << 7) | (b & 127); }
      const end = buf.indexOf(0, at);
      name = Buffer.concat([last.subarray(0, last.length - drop), buf.subarray(at, end)]); at = end + 1;
    } else {
      const end = buf.indexOf(0, at);
      name = Buffer.from(buf.subarray(at, end)); at = start + ((end - start + 8) & ~7);
    }
    last = name; out.push({ path: name.toString('utf8'), mode });
  }
  return out;
}
const trackedFiles = (root) => readIndex(fs.readFileSync(path.join(gitDir(root), 'index')));

// ---- what must not be in there -------------------------------------------------------------------------------------

const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A private word on its own, in any case, also with an s behind it or stuck in a path or id. Ids and phrases match as they are. */
const wordRe = (w) => new RegExp(`(?<![\\p{L}])${esc(w).replace(/ /g, '[\\s_-]+')}(?:'?s)?(?![\\p{L}])`, 'iu');
const STANDINS = 'Public|Default|All Users|you|your-?name|name|user|username|me|alice|bob|sam|someone|somebody|example|test|x|u|g';
const LICENCE_FILE = /(^|\/)(LICEN[CS]E|COPYING|NOTICE|OFL|THIRD-PARTY)[^/]*$|-(OFL|LICEN[CS]E)\.txt$|^scripts\/licence-texts\/|^brand\/licence\.txt$/i;
/** [what, pattern, () => fine to have]. Patterns only: a real name, place or id belongs in the --words file. */
const RULES = [
  ['a Windows user folder', new RegExp(`(?:\\b[A-Z]:|(?<![\\w.])/[a-z])[\\\\/]+Users[\\\\/]+(?!(?:${STANDINS})(?![\\w-])|[<{%$(\\[.*'"\`\\\\/|])[A-Za-z0-9]`, 'i')],
  ['a home folder', new RegExp(`(?<![\\w.:])/(?:home|Users)/(?!(?:${STANDINS}|runner|root|node|app)(?![\\w-]))[a-z][a-z0-9_-]+/`)],
  ['a place in one person\'s OneDrive', /OneDrive[\\/]+(Desktop|Documents)[\\/]+(?!models\b)[A-Za-z]/],
  ['a numbered folder of one person\'s vault', /['"`/\\][01]\d (?!(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\b)[A-Z][a-z]+(?: [A-Za-z]+)*(?=['"`/\\])/],
  ['one person\'s vault', /Documents['"\s,/\\]+[A-Z]{2}(?=['"/\\])/],
  ['a private network address', /\b(192\.168|10\.\d{1,3})\.\d{1,3}\.\d{1,3}\b|\b[a-z0-9-]+\.ts\.net\b|:\/\/[a-z0-9.-]+\.(local|lan)\b/i, (l) => /net-safe|:\/\/(router|nas)\b|169\.254\.169\.254|10\.0\.0\.0|192\.168\.0\.0|192\.168\.[01]\.1\b/.test(l)],
  ['a mail address', /\b[A-Za-z0-9._%+-]+@(?!(?:[a-z0-9-]+\.)*(?:example|test|invalid)\b|example\.|users\.noreply\.github\.com|anthropic\.com)[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.(?!(?:png|jpe?g|svg|webp|gif)\b)[a-z]{2,24}\b/i, (l, f) => LICENCE_FILE.test(f) || /(^|\/)package-lock\.json$|\/vendor\//.test(f) || /\b\w{1,2}@\w{1,2}\.com\b/.test(l) || /copyright|\(c\)|©/i.test(l) || /\bgit@|:\/\/[^\s/]*@/.test(l)],
  // Made-up ids are full of zeros or count up. The two others are the largest whole numbers a program can hold.
  ['a Discord id', /(?<![\w-]|\d\.)\d{17,20}(?![\w-]|\.\d)/, (l) => l.match(/\d{17,20}/g).every((id) => /0{8}|0?123456789|^18446744073709|^922337203685477/.test(id))],
  ['a Discord webhook link', /discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\d+/i],
  ['a YouTube channel id', /(?<![\w-])UC[A-Za-z0-9_-]{22}(?![\w-])/g, (l) => l.match(/(?<![\w-])UC[A-Za-z0-9_-]{22}(?![\w-])/g).every((id) => /0{4}|(.)\1{5}|example|abcdef|012345/i.test(id))],
  ['a key or token', /\b(sk-(ant-|proj-)?(?=[\w-]*[A-Z])(?=[\w-]*\d)[A-Za-z0-9_-]{24,}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|AIza[A-Za-z0-9_-]{33,}|xox[bp]-[A-Za-z0-9-]{20,}|hf_(?=\w*[A-Z])[A-Za-z0-9]{30,}|[MN][A-Za-z\d]{23,}\.[\w-]{6}\.[\w-]{27,}|AKIA[A-Z0-9]{16}|[rs]k_live_[A-Za-z0-9]{10,}|whsec_[A-Za-z0-9]{20,})\b|-----BEGIN [A-Z ]*PRIVATE KEY-----/, (l) => /FAKE|abcdefghijklmnop|(.)\1{9}/i.test(l)],
];

/** The words file: { words, look } as patterns. It has to be outside the repo and hold at least one word. */
function readWords(file, root) {
  if (!file) throw new Error('Say which words are private: --words <file.json>');
  const full = path.resolve(file);
  if (inside(root, full)) throw new Error('The words file must be outside the repo.');
  const j = JSON.parse(fs.readFileSync(full, 'utf8'));
  const list = (v) => [...new Set((Array.isArray(v) ? v : []).map((w) => String(w).trim()).filter(Boolean))];
  const words = list(j.words); if (!words.length) throw new Error('The words file holds no words.');
  return { words: words.map((w) => ({ w, re: wordRe(w) })), look: list(j.look).map((w) => ({ w, re: wordRe(w) })) };
}
const hint = (w) => w.slice(0, 2) + '*'.repeat(Math.max(1, Math.min(10, w.length - 2))); // enough for the owner, nothing in a log

/** The maker's own public pages, put on purpose in config/maker.json for Credits, the top bar and the prompt builder. Only a whole line that is such a link counts. */
const MAKER_PAGE = 'https:\\/\\/(?:buymeacoffee\\.com\\/|www\\.youtube\\.com\\/@|www\\.tiktok\\.com\\/@|www\\.instagram\\.com\\/|x\\.com\\/)[\\w.]+\\/?';
const MAKER_LINE = new RegExp('^\\s*(?:"coffeeUrl": "' + MAKER_PAGE + '"|\\{ "place": "[\\w ]+", "handle": "@[\\w.]+", "url": "' + MAKER_PAGE + '" \\}|"taste": \\{ "name": "[A-Z][a-z]+ [A-Z][a-z]+", "url": "https:\\/\\/[a-z]+\\.com\\/taste\\/" \\}|"github": "[\\w-]+"|"starUrl": "https:\\/\\/github\\.com\\/[\\w-]+\\/limesauce"),?\\s*$');
/** The one other place: the GitHub account LimeSauce is published on, in config/app-release.json. */
const OWNER_LINE = /^\s*"owner": "[\w-]+",?\s*$/;
const makerLink = (file, line) => ({ 'config/maker.json': MAKER_LINE, 'config/app-release.json': OWNER_LINE })[String(file).replace(/\\/g, '/')]?.test(line) === true;

/** Everything private in one text: [{ file, line, what, look? }]. The text itself is never in the answer. */
function scanText(text, file, words = { words: [], look: [] }) {
  const out = [];
  text.split(/\r?\n/).forEach((l, i) => {
    for (const [what, re, fine] of RULES) { re.lastIndex = 0; if (re.test(l) && !(fine && fine(l, file))) out.push({ file, line: i + 1, what }); }
    for (const { w, re } of words.words) if (re.test(l) && !makerLink(file, l)) out.push({ file, line: i + 1, what: `a private word (${hint(w)})` });
    for (const { w, re } of words.look) if (re.test(l)) out.push({ file, line: i + 1, what: `look at this word (${w})`, look: true });
  });
  return out;
}
/** Pictures, fonts and films can hold a name or a folder in their notes. Only whole private words and home folders count there. */
function scanBinary(buf, file, words) {
  const out = [], text = buf.toString('latin1');
  if (/[A-Z]:[\\/]Users[\\/][A-Za-z0-9._-]{2,30}[\\/]/i.test(text)) out.push({ file, line: 0, what: 'a Windows user folder inside the file' });
  for (const { w, re } of words.words) if (w.length > 4 && re.test(text)) out.push({ file, line: 0, what: `a private word inside the file (${hint(w)})` });
  return out;
}
const isText = (buf) => !buf.subarray(0, 8192).includes(0);
function scanFile(root, rel, words) {
  const buf = fs.readFileSync(path.join(root, rel));
  return [...scanText(rel, rel, words).map((h) => ({ ...h, line: 0, what: h.what + ' in the file name' })), ...(isText(buf) ? scanText(buf.toString('utf8'), rel, words) : scanBinary(buf, rel, words))];
}

/** Local files the copied code loads that are not in the copy: a file left out by mistake, or not tracked yet. */
function missingParts(out, files) {
  const have = new Set(files), bad = [];
  const there = (p) => ['', '.cjs', '.js', '.json', '/index.js', '/index.cjs'].some((e) => have.has(p + e));
  for (const f of files.filter((x) => /\.(cjs|js|mjs)$/.test(x) && !/\/(vendor|node_modules)\//.test(x))) {
    const src = fs.readFileSync(path.join(out, f), 'utf8').replace(/^\s*(\/\/|\*).*$/gm, '');
    for (const m of src.matchAll(/(?<![\w.'"`])require\(\s*'(\.{1,2}\/[^']+)'\s*\)/g)) {
      const want = path.posix.normalize(path.posix.join(path.posix.dirname(f), m[1]));
      if (/^tests\//.test(f) && there(path.posix.normalize(m[1]))) continue; // a snippet a test runs from the main folder
      if (!there(want) && !/(^|\/)node_modules\//.test(want)) bad.push({ file: f, line: src.slice(0, m.index).split('\n').length, what: 'needs a file that is not in the copy: ' + want });
    }
  }
  if (have.has('package.json')) for (const cmd of Object.values(JSON.parse(fs.readFileSync(path.join(out, 'package.json'), 'utf8')).scripts || {})) {
    for (const m of String(cmd).matchAll(/\bnode ([\w./-]+\.c?js)\b/g)) if (!have.has(m[1])) bad.push({ file: 'package.json', line: 0, what: 'needs a file that is not in the copy: ' + m[1] });
  }
  return bad;
}

// ---- the copy ------------------------------------------------------------------------------------------------------

/** The real place of a path, also when its last parts are not there yet (a link must not lead back into the repo). */
function realOf(p) { let d = path.resolve(p); const rest = []; while (!fs.existsSync(d)) { rest.unshift(path.basename(d)); const up = path.dirname(d); if (up === d) break; d = up; } return path.join(fs.realpathSync.native(d), ...rest); }
function inside(root, p) { const r = path.relative(realOf(root), realOf(p)); return !r || (!r.startsWith('..' + path.sep) && r !== '..' && !path.isAbsolute(r)); }
function walk(root, rel) {
  const full = path.join(root, rel); if (!fs.statSync(full).isDirectory()) return [rel];
  return fs.readdirSync(full).filter((n) => !['node_modules', '__pycache__', '.git'].includes(n)).flatMap((n) => walk(root, rel + '/' + n));
}

/** Makes the copy and checks it. -> { ok, out, copied, left: [{file, why}], gone, problems, look } */
function exportPublic({ root, out, wordsFile, also = [] }) {
  if (!out) throw new Error('Say where the copy goes: a new, empty folder.');
  out = path.resolve(out);
  if (inside(root, out) || inside(out, root)) throw new Error('The copy must go outside the repo.');
  if (fs.existsSync(out) && (!fs.statSync(out).isDirectory() || fs.readdirSync(out).length)) throw new Error('That folder is not empty. Pick a new one.');
  const words = readWords(wordsFile, root);
  const extra = also.flatMap((a) => { const rel = path.relative(root, path.resolve(root, a)).replace(/\\/g, '/'); if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('--also takes files inside the repo: ' + a); return walk(root, rel); });
  const list = new Map(trackedFiles(root).map((e) => [e.path, e.mode])); for (const e of extra) if (!list.has(e)) list.set(e, 0o100644);

  const files = [], left = [], gone = [], problems = [];
  const put = (from, to) => { const dst = path.join(out, to); fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.copyFileSync(path.join(root, from), dst); files.push(to); };
  fs.mkdirSync(out, { recursive: true });
  for (const [rel, mode] of [...list].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const why = decide(rel);
    if (why !== 'keep') { left.push({ file: rel, why: why || 'nobody decided yet' }); if (!why) problems.push({ file: rel, line: 0, what: 'a new script: put it on the keep or the leave list in scripts/public-export.cjs' }); continue; }
    if (!fs.existsSync(path.join(root, rel))) { gone.push(rel); continue; }
    if ((mode & 0o170000) !== 0o100000 || fs.lstatSync(path.join(root, rel)).isSymbolicLink()) { problems.push({ file: rel, line: 0, what: 'a link or a repo inside the repo, not copied' }); continue; }
    put(rel, rel);
  }
  for (const [to, from] of Object.entries(SWAP)) { if (fs.existsSync(path.join(root, from))) put(from, to); else problems.push({ file: from, line: 0, what: 'the public version is not there' }); }

  const found = files.flatMap((f) => scanFile(out, f, words));
  problems.push(...found.filter((h) => !h.look), ...missingParts(out, files));
  return { ok: !problems.length, out, copied: files, left, gone, problems, look: found.filter((h) => h.look) };
}

function main(argv) {
  const also = []; let out = '', wordsFile = '';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--words') wordsFile = argv[++i];
    else if (argv[i] === '--also') also.push(argv[++i] || '');
    else if (argv[i].startsWith('--') || out) throw new Error('Not understood: ' + argv[i]);
    else out = argv[i];
  }
  const r = exportPublic({ root: path.join(__dirname, '..'), out, wordsFile, also });
  const at = (h) => `  ${h.file}${h.line ? ':' + h.line : ''}  ${h.what}`;
  console.log(`Copied ${r.copied.length} files to ${r.out}. Left out ${r.left.length}.${r.gone.length ? ` Tracked but deleted here: ${r.gone.length}.` : ''}`);
  if (r.look.length) console.log(`\nLook at these ${r.look.length} by hand:\n` + r.look.map(at).join('\n'));
  if (r.problems.length) console.log(`\nNOT ready to publish. ${r.problems.length} to fix:\n` + r.problems.map(at).join('\n'));
  else console.log('\nNothing private was found.');
  return r.ok ? 0 : 1;
}

if (require.main === module) { try { process.exitCode = main(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exitCode = 2; } }
module.exports = { exportPublic, decide, readIndex, trackedFiles, readWords, scanText, wordRe, RULES };
