'use strict';
// Credits guard (ship pass stage 10). config/credits.json must name every outside program, Python package,
// npm package, ComfyUI add-on node, model file, linked repo and shipped font the app's code wires in, and
// must not keep a "uses" credit for something no code uses any more. THIRD-PARTY-NOTICES.md must list every
// "uses" credit. The signals come from the code itself, so a new program, model or package cannot be wired
// in without a credit: this test fails and names it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { repoFiles } = require('./repo-files.cjs');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const credits = JSON.parse(read('config/credits.json'));
const ITEMS = credits.groups.flatMap((g) => g.items.map((i) => ({ ...i, group: g.title })));

// Every file of the repo (tracked plus new, minus ignored).
const FILES = repoFiles();

// Not part of the running app: tests, docs, proof, the renderer (its packages are checked from package.json),
// brand art, data files generated from the owner's own model library, and the licence texts and their sources, which
// ship in THIRD-PARTY-LICENSES.txt (tests/third-party-licences.test.cjs checks those).
const NOT_RUNTIME = [/^tests\//, /^docs\//, /^proof\//, /^renderer2\//, /^brand\//, /^scratchpad\//, /^\.claude\//, /^scripts\/licence-texts\//, /(^|\/)node_modules\//,
  /^config\/model-presets\.json$/, /^config\/model-examples\.json$/, /^fetch-previews-report\.json$/, /^config\/credits\.json$/, /package-lock\.json$/];
// Developer scripts that the app never starts (checked below: no runtime file names them outside a comment).
// The public copy leaves most of them out (scripts/public-export.cjs), so only the maker's own repo must have them.
const OWN_REPO = fs.existsSync(path.join(ROOT, 'docs', 'evolve'));
const DEV_ONLY = new Set([
  'scripts/backup-llm-bench.py', 'scripts/creator-contact-sheet.py', 'scripts/extract-last-json.py', 'scripts/verify-bg-cuts.py',
  'scripts/model-presets/civitai_fetch.py', 'scripts/model-presets/civitai_models.py', 'scripts/model-presets/civitai_settings.py',
  'scripts/model-previews-fallback.cjs',
  'scripts/viral/caption-bench.py', 'scripts/viral/discover.py', 'scripts/viral/emoji-sheets.py', 'scripts/viral/label-sheet.py',
  'scripts/viral/mouth-strip.py', 'scripts/viral/ref-list.py', 'scripts/viral/run-refset.py', 'scripts/viral/sfx-eval.py',
  'scripts/viral/sfx-eval2.py', 'scripts/viral/sfx-refset.py', 'scripts/viral/sfx_detect.py', 'scripts/viral/sfx_train.py',
  'scripts/yue2/audio_metrics.py', 'scripts/yue2/vocal_check.py', 'scripts/yue2/words_check.py',
]);
const CODE_EXT = /\.(cjs|js|mjs|py|ps1|json|ya?ml)$/i;
const RUNTIME = FILES.filter((f) => CODE_EXT.test(f) && !NOT_RUNTIME.some((r) => r.test(f)) && !DEV_ONLY.has(f));
const TEXT = new Map(RUNTIME.map((f) => [f, read(f)]));
const RENDERER_SRC = FILES.filter((f) => /^renderer2\/src\/.*\.(ts|tsx|css)$/.test(f));
const ALL_TEXT = [...TEXT.values(), ...RENDERER_SRC.map(read)].join('\n');

// ---- what the code wires in -------------------------------------------------------------------------------------

// Programs: a name ending in .exe, .cmd or .bat right after a quote, slash, backslash or space, and the bare name
// given as the first argument of spawn, spawnSync, execFile or execFileSync (spawn('demucs', ...) starts a program too),
// or as the first item of a Python subprocess call.
// gpu-owners.cjs only names programs it sees holding the graphics card; it never starts them.
const EXE_NOT_STARTED = new Set(['gpu-owners.cjs']);
// Windows itself and the browsers a link may open in: part of the PC, not credited.
const SYSTEM_EXE = new Set(['python', 'pythonw', 'powershell', 'pwsh', 'cmd', 'explorer', 'taskkill', 'tasklist', 'netstat', 'tar', 'where', 'wmic', 'reg', 'rundll32', 'msedge', 'chrome', 'notepad', 'conhost', 'nvidia-smi',
  'claude', // the owner's own Claude Code: brain-connect.cjs runs its "mcp add" when the owner presses Connect, nothing of it is shipped or used
  'vc_redist.x64']); // Microsoft's own Visual C++ parts: Get helpers links to Microsoft's page for them, the app never starts the file
function exesInText(t, isPy) {
  const out = new Set();
  const add = (n) => { n = n.toLowerCase().replace(/\.(exe|cmd|bat)$/, ''); if (n && !SYSTEM_EXE.has(n)) out.add(n); };
  if (isPy) {
    for (const m of t.matchAll(/subprocess\.(?:run|Popen|call|check_call|check_output)\(\s*\[\s*['"]([A-Za-z0-9_.-]+)['"]/g)) add(m[1]);
    return out;
  }
  for (const m of t.matchAll(/["'`/\\ ]([A-Za-z0-9_.-]+)\.exe\b/gi)) add(m[1]);
  // .cmd and .bat only inside a string ('npx.cmd'), so a property such as t.cmd is not read as a program.
  for (const m of t.matchAll(/["'`/\\]([A-Za-z0-9_.-]+)\.(?:cmd|bat)["'`\s]/gi)) add(m[1]);
  for (const m of t.matchAll(/\b(?:spawn|spawnSync|execFile|execFileSync)\(\s*['"`]([A-Za-z0-9_.-]+)['"`]/g)) add(m[1]);
  return out;
}
function exesInCode() {
  const out = new Map();
  for (const [f, t] of TEXT) {
    if (EXE_NOT_STARTED.has(f)) continue;
    for (const n of exesInText(t, f.endsWith('.py'))) (out.get(n) || out.set(n, new Set()).get(n)).add(f);
  }
  return out;
}

// Python: imports in the Python files the app runs, and in Python the JS code hands to python -c.
const PY_STDLIB = new Set(['__future__', 'abc', 'argparse', 'array', 'ast', 'asyncio', 'base64', 'bisect', 'collections', 'concurrent', 'contextlib', 'copy', 'csv', 'ctypes', 'dataclasses', 'datetime', 'decimal', 'difflib', 'enum', 'errno', 'fractions', 'functools', 'gc', 'glob', 'gzip', 'hashlib', 'heapq', 'hmac', 'html', 'http', 'importlib', 'inspect', 'io', 'itertools', 'json', 'logging', 'math', 'mimetypes', 'multiprocessing', 'operator', 'os', 'pathlib', 'pickle', 'platform', 'queue', 'random', 're', 'shlex', 'shutil', 'signal', 'socket', 'sqlite3', 'statistics', 'string', 'struct', 'subprocess', 'sys', 'tempfile', 'textwrap', 'threading', 'time', 'traceback', 'types', 'typing', 'unicodedata', 'urllib', 'uuid', 'warnings', 'wave', 'zipfile', 'zlib']);
const PY_LOCAL = new Set(FILES.filter((f) => f.endsWith('.py')).map((f) => path.basename(f, '.py')));
function pyImportsInCode() {
  const out = new Map();
  // The four YuE2 score files are copied in (MIT), so they count as outside code even though they live in this repo.
  const VENDORED = new Set(['abc_tools', 'compile_score', 'instrumentalize', 'common']);
  const add = (mod, f) => { if (!PY_STDLIB.has(mod) && (!PY_LOCAL.has(mod) || VENDORED.has(mod))) (out.get(mod) || out.set(mod, new Set()).get(mod)).add(f); };
  for (const [f, t] of TEXT) {
    if (f.endsWith('.py')) {
      for (const m of t.matchAll(/^\s*(?:from|import)\s+([A-Za-z_]\w*)/gm)) add(m[1], f);
    } else if (/\.(cjs|js|mjs)$/.test(f)) {
      // python -c code kept as JS strings: 'from face_extraction import analyze_frame'
      for (const m of t.matchAll(/["'`]\s*(?:from\s+([A-Za-z_]\w*)\s+import\s|import\s+([A-Za-z_]\w*)\s*(?:,|["'`]|$))/gm)) add(m[1] || m[2], f);
    }
  }
  return out;
}

// npm packages the app ships or builds with. @types packages hold only type names and ship nothing.
function npmPackages() {
  const out = new Map();
  for (const f of ['package.json', 'renderer2/package.json']) {
    const p = JSON.parse(read(f));
    for (const n of Object.keys({ ...(p.dependencies || {}), ...(p.devDependencies || {}) })) if (!/^@types\//.test(n)) out.set(n, new Set([f]));
  }
  return out;
}

// ComfyUI nodes in the graphs the app builds. The core nodes come with ComfyUI itself (checked against
// ComfyUI v0.45.3's nodes.py and comfy_extras on 2026-12-20); any other node is an add-on and needs a credit.
const COMFY_CORE = new Set(['QwenImage21Cache', 'TextEncodeQwenImage21', 'AudioEncoderEncode', 'AudioEncoderLoader', 'BasicGuider', 'BasicScheduler', 'CFGGuider', 'CLIPLoader', 'CLIPTextEncode', 'CLIPVisionEncode', 'CLIPVisionLoader', 'CheckpointLoaderSimple', 'ComfyMathExpression', 'ConditioningZeroOut', 'CreateVideo', 'EmptyImage', 'EmptyLatentImage', 'EmptySD3LatentImage', 'EmptyYuE2LatentAudio', 'GetImageSize', 'GetVideoComponents', 'GrowMask', 'ImageBatch', 'ImageFromBatch', 'ImageScale', 'ImageToMask', 'ImageUpscaleWithModel', 'KSampler', 'KSamplerAdvanced', 'KSamplerSelect', 'LoadAudio', 'LoadImage', 'LoadVideo', 'LoraLoader', 'LoraLoaderModelOnly', 'MaskToImage', 'MiniMaxH3ImageToVideo', 'MiniMaxH3ReferenceToVideo', 'ModelPatchLoader', 'ModelSamplingAuraFlow', 'ModelSamplingSD3', 'PreviewAny', 'PreviewImage', 'RandomNoise', 'SAM3_Detect', 'SamplerCustomAdvanced', 'SaveAudio', 'SaveAudioMP3', 'SaveImage', 'SaveText', 'SaveVideo', 'SheetSage2AudioToABC', 'TextGenerate', 'ThresholdMask', 'TrimVideoLatent', 'UNETLoader', 'UpscaleModelLoader', 'VAEDecode', 'VAEDecodeAudio', 'VAEEncode', 'VAELoader', 'WanAnimateToVideo', 'WanFirstLastFrameToVideo', 'WanImageToVideo', 'WanInfiniteTalkToVideo', 'WanVaceToVideo', 'YuE2GenerateABC', 'YuE2GenerateMusic', 'EmptyAceStep1.5LatentAudio', 'TextEncodeAceStepAudio1.5']);
function comfyNodesInCode() {
  const out = new Map();
  for (const [f, t] of TEXT) for (const m of t.matchAll(/class_type['"]?\s*:\s*['"]([^'"]+)['"]/g)) if (!COMFY_CORE.has(m[1])) (out.get(m[1]) || out.set(m[1], new Set()).get(m[1])).add(f);
  return out;
}

// Model files named in the code.
function modelFilesInCode() {
  const out = new Map();
  for (const [f, t] of TEXT) for (const m of t.matchAll(/[A-Za-z0-9_+-][A-Za-z0-9_.+-]*\.(?:onnx|gguf|safetensors|pt|pth|ckpt)\b/g)) (out.get(m[0]) || out.set(m[0], new Set()).get(m[0])).add(f);
  return out;
}

// Repos the code links to or runs: GitHub and Hugging Face addresses, and the repo field of each local engine.
// Links that are not something the app runs (help pages, examples, issue pages) are listed here with why.
const HOME = require('../config/app-release.json');
const REPO_NOT_A_DEPENDENCY = new Map([
  [`github.com/${HOME.owner}/${HOME.repo}`, 'LimeSauce itself, where it is published'],
  ['huggingface.co/api/models', 'Hugging Face API path, credited as the Hugging Face service'],
  ['huggingface.co/models', 'search page'],
  ['huggingface.co/OpenVDN/vdn-minimax-h3', 'a model card pinned on the Faceless workspace; the app runs MiniMax H3 from its ComfyUI weights (credited), not these files'],
]);
// config/model-ages.json says how old each model family is. Its "sources" are the pages those dates and ratings were read from:
// evidence for a person who checks them again. The app never opens, runs or downloads them (checked below), so they get no
// credit: that would say LimeSauce uses code it does not. A repo in any other field of that file still needs one.
const EVIDENCE = 'config/model-ages.json';
const withoutSources = (text) => JSON.stringify(JSON.parse(text, (k, v) => (k === 'sources' ? undefined : v)));
function reposInCode(texts = TEXT) {
  const out = new Map();
  const add = (r, f) => { const k = r.replace(/\.git$/, '').replace(/[).,'"`]+$/, ''); (out.get(k) || out.set(k, new Set()).get(k)).add(f); };
  for (const [f, raw] of texts) for (const m of (f === EVIDENCE ? withoutSources(raw) : raw).matchAll(/(?:github\.com|huggingface\.co)\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)/g)) {
    if (/^(api|repos|spaces|datasets|docs|blog|settings|login|join|search)$/i.test(m[1]) || m[1].includes('$') || m[1].includes('{')) continue;
    add(m[1] + '/' + m[2], f);
  }
  const apps = JSON.parse(read('config/local-apps.json'));
  for (const a of (Array.isArray(apps) ? apps : apps.apps || Object.values(apps))) if (a && a.repo) add(a.repo, 'config/local-apps.json');
  return out;
}

// Fonts that ship with the app.
function shippedFonts() {
  const out = new Map();
  // The renderer and brand folders count here: a font file there ships in the app's screens.
  for (const f of FILES) if (/\.(ttf|otf|woff2?)$/i.test(f) && ![/^tests\//, /^docs\//, /^proof\//, /^scratchpad\//, /(^|\/)node_modules\//].some((r) => r.test(f))) out.set(path.basename(f), new Set([f]));
  return out;
}

// ---- matching ---------------------------------------------------------------------------------------------------

const glob = (pat) => new RegExp('^' + pat.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$', 'i');
const CLAIMS = ITEMS.flatMap((i) => (i.code || []).map((c) => { const k = c.indexOf(':'); return { item: i, kind: c.slice(0, k), pat: c.slice(k + 1) }; }));
function claimed(kind, name) {
  const names = kind === 'file' ? [name, name.replace(/^[A-Za-z0-9_]+\./, '')] : [name];
  return CLAIMS.find((c) => c.kind === kind && names.some((n) => glob(c.pat).test(n)));
}
function repoClaimed(repo) {
  const r = repo.toLowerCase();
  return ITEMS.find((i) => (i.url || '').toLowerCase().replace(/\.git$/, '').split(/[?#]/)[0].endsWith('/' + r) || (i.code || []).some((c) => c.toLowerCase() === 'repo:' + r));
}
function unclaimed(kind, found) {
  return [...found].filter(([n]) => !claimed(kind, n)).map(([n, fs_]) => `${kind}:${n} (in ${[...fs_].slice(0, 3).join(', ')})`);
}

const FOUND = { exe: exesInCode(), py: pyImportsInCode(), npm: npmPackages(), node: comfyNodesInCode(), file: modelFilesInCode(), repo: reposInCode(), font: shippedFonts() };

// ---- tests ------------------------------------------------------------------------------------------------------

test('every credit is complete: name, by, licence, link, what it does, and a known kind', () => {
  const kinds = Object.keys(credits.kinds);
  assert.deepEqual(kinds.sort(), ['inspired', 'reference', 'uses']);
  const names = new Set();
  for (const i of ITEMS) {
    assert.ok(kinds.includes(i.kind), i.name + ' has a known kind');
    for (const k of ['name', 'by', 'licence', 'use']) assert.ok(typeof i[k] === 'string' && i[k].trim(), `${i.name}: ${k} is filled in`);
    assert.ok(!names.has(i.name.toLowerCase()), 'one credit per name: ' + i.name); names.add(i.name.toLowerCase());
    if (i.url) assert.match(i.url, /^https:\/\//, i.name + ' links over https');
    else assert.ok(i.limits, i.name + ' has no link, so it must say why in limits');
    for (const k of ['name', 'by', 'licence', 'use', 'limits']) if (i[k]) assert.doesNotMatch(i[k], /\u2014|\u2013/, `${i.name}: no em or en dash in ${k}`);
    if (i.within) assert.ok(ITEMS.some((p) => p.name === i.within && p.kind === 'uses'), `${i.name}: "within" names a credit (${i.within})`);
    if (i.kind === 'uses') assert.ok((i.code || []).length, i.name + ' is a "uses" credit, so it lists the code that uses it');
    else assert.ok(!i.code, i.name + ' is an idea or a reference, so no code may use it');
  }
});

test('no repo link is spelled two ways', () => {
  const seen = new Map();
  for (const i of ITEMS) {
    if (!i.url) continue;
    const k = i.url.toLowerCase();
    if (seen.has(k)) assert.equal(i.url, seen.get(k), `${i.name}: same link, same spelling`);
    seen.set(k, i.url);
  }
  // Every repo the code links to is spelled the same way as its credit.
  for (const [repo] of FOUND.repo) {
    const c = repoClaimed(repo);
    if (c && c.url && c.url.toLowerCase().includes(repo.toLowerCase())) assert.ok(c.url.includes(repo), `${repo} is spelled as in its credit (${c.url})`);
  }
});

test('every outside program the code starts has a credit', () => {
  assert.ok(FOUND.exe.has('ffmpeg') && FOUND.exe.has('yt-dlp'), 'the scan finds programs');
  // The scan also sees a program started by its bare name, a .cmd or .bat, and a Python subprocess list.
  assert.deepEqual([...exesInText("spawn('demucs', ['-n']); execFileSync(\"newtool\", []); const c = 'helper.cmd'; if (t.cmd) db.exec('BEGIN')", false)].sort(), ['demucs', 'helper', 'newtool']);
  assert.deepEqual([...exesInText("subprocess.run(['sox', 'a.wav'])\nsubprocess.run(['nvidia-smi'])", true)], ['sox']);
  assert.deepEqual(unclaimed('exe', FOUND.exe), []);
});

test('every Python package the app runs has a credit', () => {
  assert.ok(FOUND.py.has('librosa') && FOUND.py.has('faster_whisper'), 'the scan finds Python packages');
  assert.deepEqual(unclaimed('py', FOUND.py), []);
});

test('every npm package the app ships or builds with has a credit', () => {
  assert.ok(FOUND.npm.has('react') && FOUND.npm.has('electron'), 'the scan finds packages');
  assert.deepEqual(unclaimed('npm', FOUND.npm), []);
});

test('every ComfyUI add-on node in the app\'s graphs has a credit', () => {
  assert.ok(FOUND.node.has('VHS_VideoCombine'), 'the scan finds add-on nodes');
  assert.deepEqual(unclaimed('node', FOUND.node), []);
});

test('every model file the code names has a credit', () => {
  assert.ok(FOUND.file.has('big-lama.pt') && FOUND.file.has('face_detection_yunet_2023mar.onnx'), 'the scan finds model files');
  assert.deepEqual(unclaimed('file', FOUND.file), []);
});

test('every repo the code runs or links to has a credit', () => {
  assert.ok(FOUND.repo.has('D4Vinci/Scrapling'), 'the scan finds repos');
  const missing = [...FOUND.repo].filter(([r]) => !repoClaimed(r) && ![...REPO_NOT_A_DEPENDENCY.keys()].some((k) => ('huggingface.co/' + r).startsWith(k) || ('github.com/' + r).startsWith(k)))
    .map(([r, f]) => `${r} (in ${[...f].slice(0, 3).join(', ')})`);
  assert.deepEqual(missing, []);
});

test('links that are only evidence for a model\'s age need no credit, and nothing opens them', () => {
  const t = (o) => new Map([[EVIDENCE, JSON.stringify({ families: [{ id: 'x', ...o }] })]]);
  const link = 'https://github.com/some-lab/some-model';
  assert.ok(!reposInCode(t({ sources: [link] })).has('some-lab/some-model'));
  assert.ok(reposInCode(t({ newer: link })).has('some-lab/some-model'), 'the same link anywhere else in that file counts');
  assert.ok(reposInCode(new Map([['x.cjs', link]])).has('some-lab/some-model'), 'and in any other file');
  assert.ok(JSON.parse(read(EVIDENCE)).families.every((f) => f.sources.length), 'the file still keeps its evidence');
  // Who reads the file, and does any of them touch the sources?
  const readers = [...RUNTIME, ...RENDERER_SRC].filter((f) => f !== EVIDENCE && read(f).includes('model-ages.json'));
  assert.ok(readers.length); for (const f of readers) assert.doesNotMatch(read(f), /\.sources\b|\[['"]sources['"]\]/, f + ' uses the sources, so they are more than evidence now');
});

test('every font that ships with the app has a credit', () => {
  assert.ok(FOUND.font.size >= 2, 'the scan finds fonts');
  assert.deepEqual(unclaimed('font', FOUND.font), []);
});

test('no "uses" credit for something the code no longer uses', () => {
  const present = (c) => {
    if (c.kind === 'text') return ALL_TEXT.includes(c.pat);
    if (c.kind === 'repo') return FOUND.repo.has(c.pat) || [...FOUND.repo.keys()].some((r) => r.toLowerCase() === c.pat.toLowerCase());
    const found = FOUND[c.kind];
    assert.ok(found, 'known code signal kind: ' + c.kind);
    const re = glob(c.pat);
    return [...found.keys()].some((n) => re.test(n) || (c.kind === 'file' && re.test(n.replace(/^[A-Za-z0-9_]+\./, ''))));
  };
  const stale = ITEMS.filter((i) => i.kind === 'uses' && !CLAIMS.filter((c) => c.item === i).some(present)).map((i) => i.name);
  assert.deepEqual(stale, []);
});

test('the developer-only scripts are really not started by the app', () => {
  for (const f of DEV_ONLY) {
    if (OWN_REPO) assert.ok(fs.existsSync(path.join(ROOT, f)), f + ' exists (drop it from DEV_ONLY when it is deleted)');
    const base = path.basename(f);
    for (const [g, t] of TEXT) {
      const lines = t.split(/\r?\n/).filter((l) => l.includes(base) && !/^\s*(\/\/|#|\*|\/\*)/.test(l));
      assert.deepEqual(lines, [], `${g} names ${f} in code, so it is not developer-only`);
    }
  }
});

test('THIRD-PARTY-NOTICES.md lists every "uses" credit', () => {
  const notices = read('THIRD-PARTY-NOTICES.md');
  const missing = ITEMS.filter((i) => i.kind === 'uses' && !notices.includes(i.name)).map((i) => i.name);
  assert.deepEqual(missing, []);
  // In step, not just named: each "uses" credit has a line with its own licence, what it does and its link,
  // so a licence or link changed in credits.json cannot leave the notices file saying something else.
  const lines = notices.split(/\r?\n/);
  const drift = ITEMS.filter((i) => i.kind === 'uses' && !lines.some((l) => l.startsWith('- **' + i.name + '**') && l.includes('Licence: ' + i.licence) && l.includes(i.use) && (!i.url || l.includes(i.url))))
    .map((i) => i.name);
  assert.deepEqual(drift, []);
  // Ideas and look references are listed too, with their label.
  for (const i of ITEMS.filter((x) => x.kind !== 'uses')) assert.ok(notices.includes('- ' + i.name + ', by ' + i.by + ' (' + credits.kinds[i.kind] + ')'), i.name + ' is in the notices with its label');
});

test('references and ideas are labelled as such, never as used', () => {
  assert.equal(credits.kinds.reference, 'Look and feel reference, no code or media used');
  for (const n of ['CapCut', 'Opus Clip', 'Higgsfield', 'Linear', 'Raycast', 'HandBrake', 'Maestro']) {
    const i = ITEMS.find((x) => x.name === n);
    assert.ok(i, n + ' is credited'); assert.equal(i.kind, 'reference', n + ' is a reference');
  }
  // Things with no working code path are not "uses".
  for (const n of ['Open Design', 'scroll-craft', 'free-b-roll', 'OpenAmika']) assert.equal(ITEMS.find((x) => x.name === n).kind, 'inspired', n);
  assert.ok(!ITEMS.some((i) => /phosphene/i.test(i.name)), 'phosphene was studied only and is not credited as part of the app');
});
