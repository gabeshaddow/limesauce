// Health check (hardening Phase 6): one line per thing LimeSauce depends on, each with a status
// (ok / warn / bad) and, where possible, a Fix. Runs once on launch and from Activity > Is it working?
//
// Items: the chat model that really answers (Ollama), ComfyUI, the Studio IQ server, OpenShorts and the backup chat model (both rest until
// needed), the Hermes gateway (Discord), models on disk vs the registry (config/model-presets.json, the catalog cache, Effects
// templates, engine parts), free disk on the drives in use, VRAM, and the Postiz container.
//
// Fix buttons only START things (our ComfyUI through comfy-start.cjs, start-services.ps1 -Only <name>, the Studio IQ server, the Hermes gateway,
// Ollama, loading the model through the router API) or OPEN the right page. Nothing here deletes, renames or stops
// anything, and nothing touches a running ComfyUI prompt.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const childProcess = require('node:child_process');

const MODEL_EXT = /\.(safetensors|ckpt|pt|pth|gguf|sft|bin|onnx)$/i;
const SKIP_DIRS = new Set(['_model_browser', 'faceless youtube', 'captions and uploads', 'higgsfield free', 'media', 'author_examples', 'previews', '.git', '.cache', 'node_modules', '__pycache__']);
const GB = 1024 ** 3;

const slash = (p) => String(p || '').replace(/\\/g, '/');
const readJson = (f, fb = null) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return fb; } };

/** Every model file under the roots: lowercased basename -> [{ file, size }]. Depth-limited, never follows into media folders. */
function indexModels(roots, { maxDepth = 5 } = {}) {
  const index = new Map(); const dirs = new Set(); let count = 0;
  const walk = (dir, depth) => {
    let ents = []; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const f = path.join(dir, e.name);
      if (e.isDirectory() || (e.isSymbolicLink && e.isSymbolicLink() && isDir(f))) { if (depth < maxDepth && !SKIP_DIRS.has(e.name.toLowerCase())) { dirs.add(e.name.toLowerCase()); walk(f, depth + 1); } continue; }
      if (!MODEL_EXT.test(e.name)) continue;
      let size = null; try { size = fs.statSync(f).size; } catch { size = null; }
      const k = e.name.toLowerCase();
      if (!index.has(k)) index.set(k, []);
      index.get(k).push({ file: slash(f), size }); count++;
    }
  };
  for (const r of roots.filter(Boolean)) walk(r, 0);
  return { index, dirs, count };
}
function isDir(f) { try { return fs.statSync(f).isDirectory(); } catch { return false; } }

/** Engine cards from renderer2/src/lib/modelEngines.ts (the Models page): { id, label, usedBy, parts }. */
function engineParts(file) {
  let src = ''; try { src = fs.readFileSync(file, 'utf8'); } catch { return []; }
  const out = [];
  const re = /\{\s*id:\s*'([^']+)',\s*label:\s*'([^']+)'[\s\S]*?usedBy:\s*\[([^\]]*)\][\s\S]*?parts:\s*\[([^\]]*)\]/g;
  let m;
  while ((m = re.exec(src))) {
    const strs = (s) => [...s.matchAll(/'([^']*)'/g)].map((x) => x[1]);
    out.push({ id: m[1], label: m[2], usedBy: strs(m[3]), parts: strs(m[4]).map((x) => x.toLowerCase()) });
  }
  return out;
}

/**
 * What the registry expects on disk, with the pages each file serves.
 * Returns [{ file, pages:Set, sources:Set, size? }].
 */
function registryFiles({ configDir, studioDir, presets = readJson(path.join(configDir, 'model-presets.json'), {}) || {} }) {
  const want = new Map();
  const add = (file, page, source, size = null) => {
    const f = String(file || '').trim(); if (!f || !MODEL_EXT.test(f) || /^(built-in|unverified)$/i.test(f)) return;
    const k = path.basename(f).toLowerCase();
    if (!want.has(k)) want.set(k, { file: path.basename(f), pages: new Set(), sources: new Set(), size: null });
    const w = want.get(k); w.pages.add(page); w.sources.add(source); if (size && !w.size) w.size = size;
  };
  const mp = presets;
  for (const [name, m] of Object.entries(mp.models || {})) {
    if (m && m.role === 'support') add(name, 'Figgsfield', 'model-presets.json');
    else add(name, 'Figgsfield', 'model-presets.json');
  }
  for (const [fam, f] of Object.entries(mp.families || {})) {
    const label = (f && f.label) || fam;
    if (f && f.textEncoder && f.textEncoder.name) add(f.textEncoder.name, `Figgsfield (${label} models)`, 'model-presets.json families');
    if (f && typeof f.vae === 'string') add(f.vae, `Figgsfield (${label} models)`, 'model-presets.json families');
    if (f && typeof f.officialBase === 'string') add(f.officialBase, `Figgsfield (${label} models)`, 'model-presets.json families');
  }
  const sp = readJson(path.join(configDir, 'studio-presets.json'), {}) || {};
  for (const p of sp.presets || []) if (p && p.model) add(p.model, `Effects: ${p.name || p.id}`, 'studio-presets.json');
  const cache = readJson(path.join(studioDir, 'cache.json'), {}) || {};
  for (const v of Object.values(cache)) if (v && v.file) add(v.file, 'Models', 'model catalog', v.size || null);
  return want;
}

/** Models on disk vs the registry. Missing = a file the catalog saw on this PC before, or a support file (text
 *  encoder, VAE) that an installed model needs. A model that was never here is not missing. A missing file names itself,
 *  the pages it breaks and, when a file of the same size sits on disk under another name, the likely new name. */
function checkModels({ P, configDir, rendererDir }) {
  // The brain's GGUF files live in the local runtime's own folder (HERMES_HOME/models), not the models root.
  const roots = [P.MODELS_ROOT, P.COMFY_ROOT && path.join(P.COMFY_ROOT, 'models'), P.HERMES_HOME && path.join(P.HERMES_HOME, 'models')];
  const { index, dirs, count } = indexModels(roots);
  // The shipped presets with this PC's own on top (model-presets.cjs), so its own models count as known files too.
  const mpc = require('./model-presets.cjs'), presets = mpc.mergePersonal(readJson(path.join(configDir, 'model-presets.json'), {}) || {}, P.DATA_DIR ? mpc.readPersonal(P.DATA_DIR) : null);
  const want = registryFiles({ configDir, studioDir: P.STUDIO_DIR || path.join(P.MODELS_ROOT, '_model_browser'), presets });
  const missing = [];
  const needed = new Set();
  for (const fam of new Set(Object.entries(presets.models || {}).filter(([n, m]) => m && m.family && index.has(path.basename(n).toLowerCase())).map(([, m]) => m.family))) {
    const f = (presets.families || {})[fam] || {};
    for (const n of [f.textEncoder && f.textEncoder.name, f.vae]) if (typeof n === 'string') needed.add(path.basename(n).toLowerCase());
  }
  for (const [k, w] of want) if (!index.has(k) && (w.sources.has('model catalog') || needed.has(k))) missing.push(w);
  // Renamed? A model file on disk that no registry entry names, with exactly the size the catalog recorded.
  const known = new Set(want.keys());
  const bySize = new Map();
  for (const [k, list] of index) if (!known.has(k)) for (const x of list) if (x.size) { if (!bySize.has(x.size)) bySize.set(x.size, []); bySize.get(x.size).push(x.file); }
  const engines = engineParts(path.join(rendererDir, 'src', 'lib', 'modelEngines.ts'));
  const names = [...index.keys(), ...dirs]; // repo folders (diffusers trees, GGUF repos) are catalog entries too
  const enginesBroken = engines.filter((e) => e.parts.length && !e.parts.some((part) => names.some((n) => n.includes(part)))).map((e) => ({ id: e.id, label: e.label, pages: e.usedBy }));
  const lines = missing.map((w) => {
    const pages = [...w.pages];
    const also = enginesFor(engines, w.file).flatMap((e) => e.usedBy);
    const allPages = [...new Set([...pages, ...also].map((p) => (p === 'Creative Studio' ? 'Figgsfield' : p)))];
    const renamedTo = w.size && bySize.get(w.size) ? bySize.get(w.size).map((f) => path.basename(f)) : [];
    return { file: w.file, pages: allPages, sources: [...w.sources], renamedTo,
      text: `${w.file} is missing${renamedTo.length ? ` (a file of the same size is on disk as ${renamedTo.join(', ')}: renamed?)` : ''}. Needed by: ${allPages.join(', ')}.` };
  });
  const status = lines.length ? 'bad' : count ? 'ok' : 'warn';
  const engineText = !engines.length ? ' Engines were not checked.' : enginesBroken.length ? ` Not installed: ${enginesBroken.map((e) => e.label).join(', ')}.` : '';
  const text = lines.length
    ? `${lines.length} model file${lines.length === 1 ? ' is' : 's are'} gone. Some things cannot be made.`
    : !count ? 'None on this PC yet.'
      : `Ready. ${count} model file${count === 1 ? '' : 's'} on this PC.`;
  return { id: 'models', name: 'Models', status, ...(!count && !lines.length ? { state: 'missing' } : {}), text, ...(count ? { tech: `${lines.length ? '' : 'Nothing that was here before is missing.'}${engineText}`.trim() } : {}), details: lines, enginesBroken, roots: roots.filter(Boolean).map(slash), indexed: count, expected: want.size,
    fix: lines.length ? { kind: 'page', page: 'models', label: 'Open Models' } : count ? null : { kind: 'page', page: 'models', label: 'Get models' } };
}
function enginesFor(engines, file) { const n = String(file).toLowerCase(); return engines.filter((e) => e.parts.some((p) => n.includes(p))); }

function diskFree(drive) {
  try { const s = fs.statfsSync(drive); return (s.bavail * s.bsize) / GB; } catch { return null; }
}

async function probe(url, fetchImpl, ms = 2500) {
  const t0 = Date.now();
  try { const r = await fetchImpl(url, { signal: AbortSignal.timeout(ms) }); return { up: true, code: r.status, ms: Date.now() - t0, r }; } catch (e) { return { up: false, error: String((e && e.message) || e).slice(0, 120) }; }
}

function runFile(file, args, { timeout = 20000 } = {}) {
  return new Promise((resolve) => childProcess.execFile(file, args, { windowsHide: true, timeout }, (err, stdout, stderr) => resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout || ''), stderr: String(stderr || ''), missing: !!err && err.code === 'ENOENT' })));
}

function nvidia(bin = 'nvidia-smi') {
  return runFile(bin, ['--query-gpu=memory.total,memory.used,memory.free,utilization.gpu', '--format=csv,noheader,nounits'], { timeout: 10000 }).then((r) => {
    if (r.code) return r.missing ? { none: true } : null;
    const [total, used, free, util] = r.stdout.trim().split(/\r?\n/)[0].split(',').map((x) => Number(x.trim()));
    return Number.isFinite(total) ? { totalMb: total, usedMb: used, freeMb: free, util } : null;
  });
}

/**
 * createHealthCheck(deps) -> { run(), fix(id), fixAll(), keepScheduler(), last() }.
 * deps: P (paths), configDir, rendererDir, fetchImpl, startServicesPs1, exec(file,args,opts), siq ({ensure}),
 * chatNow() (the chat model picked in the top bar, chat-models.cjs now()), ollama, ollamaExe, route (llm-route.cjs answering),
 * llm (llm-guard), gpu (scheduler, for 'is a job on the GPU'), hermesBin, phoneTrouble() (notify-core deliveryTrouble), lastPhone() (its lastSent),
 * openExternal(url), drives (default: C:, D: and where the models, ComfyUI and app data are), nvidiaImpl, services, onChange(result).
 * services: extra checks for things one person runs at home (router, llm, gateway, postiz). Default:
 * the personal pack's health.json { services: [...] }; a fresh install checks only what the app needs.
 *
 * An item: { id, name, status, text, state?, fix, tech?, steps?, details? }. text is for anyone; addresses, ports and
 * process numbers go in tech. state: missing (never set up here), resting (off, starts by itself), starting.
 */
const PERSONAL_SERVICES = ['router', 'llm', 'gateway', 'postiz'];
function packServices() {
  const h = require('./personal-pack.cjs').read('health', {}) || {};
  return Array.isArray(h.services) ? h.services.map(String).filter((s) => PERSONAL_SERVICES.includes(s)) : [];
}
/** Fixes the app can do alone. The others open a page. */
const AUTO = new Set(['start-services', 'siq', 'gateway', 'llm-load', 'ollama']);
/** How many looks (3 seconds apart) a started thing gets before it counts as not started. */
const LOOKS = { comfyui: 60, postiz: 40, openshorts: 40, 'backup-llm': 30, chat: 20, gateway: 12, studioiq: 10 };
const canFix = (i) => i.status !== 'ok' && i.state !== 'missing' && !!i.fix && AUTO.has(i.fix.kind);
const sentences = (s) => String(s || '').split(/(?<=[.!?])\s+(?=[A-Z])/).filter(Boolean);
/** What to do when Discord refuses the bot. Only the owner can do this, in Discord. */
function discordSteps(trouble) {
  if (!/does not let the bot post/i.test(trouble.text || '')) return sentences(trouble.how);
  const where = (trouble.channels || []).join(' and ') || 'the channel you picked';
  return [`Open Discord. Find ${where}.`, 'Right click it. Press Edit Channel, then Permissions.', 'Add the bot. Turn on View Channel, Send Messages and Attach Files.', 'Come back here. Open phone settings and press Try again.'];
}

function createHealthCheck({ P, configDir, rendererDir, fetchImpl = globalThis.fetch, startServicesPs1 = null, exec = runFile, siq = null, llm = null, gpu = null, hermesBin = null, phoneTrouble = null, lastPhone = null, engine = require('./comfy-start.cjs'), openExternal = null, drives = null, nvidiaImpl = nvidia, diskImpl = diskFree, warnGb = 50, badGb = 15, services = null,
  chatNow = null, ollama = null, ollamaExe = require('./ollama-start.cjs').ollamaExe(), startOllama = null, route = null, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), onChange = () => {} } = {}) {
  const on = new Set(Array.isArray(services) ? services : packServices());
  let last = null;
  const roots = drives || [...new Set(['C:/', 'D:/', ...[P.MODELS_ROOT, P.COMFY_ROOT, P.DATA_DIR].map((p) => (/^[a-z]:/i.exec(p || '') || [''])[0].toUpperCase()).filter(Boolean).map((d) => d + '/')])];
  const ps1 = startServicesPs1 || require('./service-control.cjs').starterFile();
  const starterHere = () => fs.existsSync(ps1);
  const svcFix = (only, label = 'Start it') => ({ kind: 'start-services', only, label });
  const oll = ollama || require('./ollama.cjs').createOllama({ fetchImpl });
  const localRoute = route || require('./llm-route.cjs').createLlmRoute({ ...(P.HERMES_HOME ? { serverJson: path.join(P.HERMES_HOME, 'runtimes', 'llamacpp', 'server.json') } : {}), fetchImpl, ollama: oll, starter: null });

  const fine = (r) => r.up && r.code >= 200 && r.code < 400;
  const at = (url) => url.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  async function service(id, name, url, fix, { okText = 'Ready.', downText = 'It is off.' } = {}) {
    const r = await probe(url, fetchImpl);
    const base = { id, name, tech: `${at(url)}, ${r.up ? `answer ${r.code} in ${r.ms} ms` : 'no answer'}` };
    if (r.up && !fine(r)) return { ...base, status: 'bad', text: 'It is on, but it answers with an error.', fix };
    return { ...base, status: r.up ? 'ok' : 'bad', text: r.up ? okText : downText, fix: r.up ? null : fix };
  }
  /** Something that is off until it is needed. Off is fine, as long as this PC can really start it. */
  async function resting(id, name, url, only, texts) {
    const it = await service(id, name, url, starterHere() ? svcFix(only) : null, { okText: texts.on });
    if (it.status !== 'bad' || !/no answer$/.test(it.tech)) return it;
    return starterHere() ? { ...it, status: 'ok', state: 'resting', text: texts.off } : { ...it, status: 'warn', state: 'missing', text: texts.none };
  }
  const openshorts = () => resting('openshorts', 'Old clips', 'http://127.0.0.1:18744/health', 'openshorts', { on: 'Ready. Only old clips use it.', off: 'Off. Starts by itself when an old clip needs it.', none: 'Off. Only old clips need it. New clips work without it.' });
  const backup = () => resting('backup-llm', 'Backup chat', 'http://127.0.0.1:18435/health', 'backup', { on: 'Ready. It helps when the main chat cannot answer.', off: 'Off. Starts by itself when the main chat cannot answer.', none: 'Not on this PC. The main chat works without it.' });
  const studioiq = () => service('studioiq', 'YouTube helper', `http://127.0.0.1:${Number(process.env.SIQ_PORT) || 37831}/health`, { kind: 'siq', label: 'Start it' }, { downText: 'It is off. YouTube pages cannot get new numbers.' });
  const postiz = () => service('postiz', 'Post scheduler', 'http://127.0.0.1:4007/', starterHere() ? svcFix('wsl') : null, { okText: 'Ready. It sends your planned posts on time.', downText: 'It is off. Planned posts will not go out.' });
  async function comfyui() {
    const t0 = Date.now(), name = 'Pictures and video', id = 'comfyui';
    const s = await engine.look({ fetchImpl, ms: 2500 });
    const ok = s.state === 'ours', tech = `ComfyUI, ${at(require('./comfy-address.cjs').BASE)}, ${ok ? `answer in ${Date.now() - t0} ms` : 'state ' + s.state}`;
    const here = !P.COMFY_PYTHON || (fs.existsSync(path.join(P.COMFY_ROOT, 'main.py')) && fs.existsSync(P.COMFY_PYTHON));
    if (!ok && !here) return { id, name, status: 'warn', state: 'missing', text: 'Not on this PC yet. Pictures, video and songs need it.', fix: { kind: 'page', page: 'setup', label: 'Set it up' } };
    // Closed is not broken: it starts by itself with the first thing you make.
    if (s.state === 'down') return { id, name, tech, status: 'ok', state: 'resting', text: 'Off. Starts by itself when you make something.', fix: svcFix('comfy') };
    return { id, name, tech, status: ok ? 'ok' : 'bad', text: ok ? 'Ready.' : s.state === 'foreign' ? s.error : 'It does not answer. Pictures, video and songs have to wait.', fix: ok || s.state === 'foreign' ? null : svcFix('comfy') };
  }
  /** The chat model that really answers: the one in the top bar. The old router on :18434 is retired and is named only when it serves a model. */
  async function chat() {
    const id = 'chat', name = 'Chat';
    const cur = chatNow ? await Promise.resolve(chatNow()).catch(() => null) : null;
    if (cur && cur.ready && cur.online) return { id, name, status: 'ok', text: `Ready. ${cur.label} answers online.`, tech: cur.model, fix: null };
    if (cur && cur.missing === 'signin') return { id, name, status: 'warn', text: 'The chat model you picked needs you to sign in. Or pick another one.', fix: { kind: 'chat-setup', label: 'Pick a model' } };
    const a = await localRoute.answering({ model: cur && cur.ready ? cur.model : null });
    if (a.by === 'ollama') return { id, name, status: 'ok', text: a.inMemory ? `Ready. ${a.label} is awake.` : `Ready. ${a.label} wakes up when you ask something.`, tech: `Ollama, ${at(oll.base || '')}, ${a.id}`, fix: null };
    if (a.by === 'router') {
      const st = llm ? await Promise.resolve(llm.status()).catch(() => null) : null, awake = a.inMemory || st === 'loaded';
      return { id, name, status: 'ok', ...(awake ? {} : { state: 'resting' }), text: awake ? 'Ready.' : 'Asleep. Wakes up when you ask something.', tech: `llama.cpp, 127.0.0.1:18434, ${a.id}`, fix: awake || !llm ? null : { kind: 'llm-load', label: 'Wake it up' } };
    }
    const canStart = !a.ollamaUp && fs.existsSync(ollamaExe);
    const fix = canStart ? { kind: 'ollama', label: 'Start it' } : { kind: 'chat-setup', label: 'Set up chat' }, tech = `Ollama, ${at(oll.base || '')}, ${a.ollamaUp ? 'on, no model' : 'no answer'}`;
    if (a.by === 'backup') return { id, name, status: canStart ? 'warn' : 'ok', text: 'The main chat is off. The small backup answers for now.', tech, fix };
    return canStart ? { id, name, status: 'bad', text: 'The chat is off.', tech, fix } : { id, name, status: 'warn', state: 'missing', text: 'No chat model yet. You can get a free one.', tech, fix };
  }
  async function gateway() {
    const id = 'gateway', name = 'Phone messages';
    const r = await exec(hermesBin || 'hermes', ['gateway', 'status'], { timeout: 20000 });
    const txt = (r.stdout + r.stderr).replace(/\x1b\[[0-9;]*m/g, '');
    const running = /process running|is running|running \(pid/i.test(txt) && !/not running/i.test(txt);
    const pid = (txt.match(/PID:?\s*(\d+)/i) || [])[1], tech = `Hermes gateway to Discord, ${running ? 'on' + (pid ? `, process ${pid}` : '') : r.code && !txt.trim() ? 'the hermes program did not answer' : 'off'}`;
    const trouble = running && phoneTrouble ? phoneTrouble() : null;
    if (trouble) return { id, name, status: 'warn', text: `Messages do not reach your phone. ${trouble.text}${/does not let the bot post/i.test(trouble.text || '') ? ' Only you can change that, in Discord.' : ''}`, steps: discordSteps(trouble), tech, fix: { kind: 'page', page: 'settings:notifications', label: 'Open phone settings' } };
    const sent = running && lastPhone ? lastPhone() : undefined;
    const phone = sent === null ? ' No message sent yet.' : sent && sent.ok ? ' The last message arrived.' : '';
    return { id, name, status: running ? 'ok' : 'bad', text: running ? `Ready.${phone}` : 'It is off. You get no messages on your phone.', tech, fix: running ? null : { kind: 'gateway', label: 'Start it' } };
  }
  async function disks() {
    return roots.map((d) => {
      const free = diskImpl(d);
      const letter = d.replace(/[:/\\]+$/, ''), id = 'disk-' + letter.toLowerCase(), name = `Space on ${letter}:`;
      if (free == null && !/^c$/i.test(letter)) return null; // no such drive on this PC
      if (free == null) return { id, name, status: 'warn', text: `Could not read ${letter}:.`, fix: null };
      const status = free < badGb ? 'bad' : free < warnGb ? 'warn' : 'ok';
      return { id, name, status, text: `${Math.round(free)} GB free.${status === 'ok' ? '' : status === 'warn' ? ' Long videos may not fit.' : ' New videos will not fit. Delete some big files.'}`, ...(status === 'ok' ? {} : { tech: `Warns under ${status === 'warn' ? warnGb : badGb} GB.` }), fix: status === 'ok' ? null : { kind: 'external', url: 'ms-settings:storagesense', label: 'Make room' } };
    }).filter(Boolean);
  }
  async function vram() {
    const n = await nvidiaImpl(), id = 'vram', name = 'Graphics card';
    // No driver at all is a PC without such a card: nothing is wrong, so it is not counted as something to look at.
    const work = 'Clips, the Editor, lyric videos and the tools work without one. Pictures work too, slowly, with a small model. Video and songs are made for one.';
    if (n && n.none) return { id, name, status: 'warn', state: 'missing', text: `This PC has no NVIDIA graphics card. ${work}`, fix: null };
    if (!n) return { id, name, status: 'warn', text: `The NVIDIA graphics card did not answer. Restart this PC. ${work}`, fix: null };
    const s = gpu && gpu.state ? gpu.state() : null;
    const ours = s ? [...(s.holders || []), ...(s.claims || [])].map((h) => h.label).filter(Boolean) : [];
    const waiting = s && s.queue && s.queue.length ? ` ${s.queue.length} waiting.` : '';
    const freeGb = Math.round(n.freeMb / 102.4) / 10; const totalGb = Math.round(n.totalMb / 1024);
    const tight = n.freeMb < 4096 && !ours.length;
    // A chat model or the picture engine that keeps its model ready makes room by itself.
    const own = tight && ((await Promise.resolve(oll.loaded()).catch(() => [])).length > 0 || (await engine.look({ fetchImpl, ms: 2500 }).catch(() => ({}))).state === 'ours');
    const low = tight && !own;
    return { id, name, status: low ? 'warn' : 'ok', text: ours.length ? `Working on ${ours.join(', ')}.${waiting}` : low ? 'Another program is using it. Close games and big programs.' : own ? 'Ready. It keeps a model in memory and makes room when needed.' : `Ready.${waiting}`, tech: `${freeGb} of ${totalGb} GB free, ${n.util}% busy`, fix: null };
  }

  const failed = (id, name) => (e) => ({ id, name, status: 'warn', text: 'Could not check this one.', unknown: true, tech: String((e && e.message) || e).slice(0, 120), fix: null });
  // One look per thing, so a fix can look again at just that one.
  const checks = {
    chat, comfyui, studioiq,
    ...(on.has('postiz') ? { postiz } : {}), ...(on.has('gateway') ? { gateway } : {}),
    // Not installed is not a fault: the setup check covers that.
    ...(P.AGENT_APPS && fs.existsSync(path.join(P.AGENT_APPS, 'openshorts', 'launch-local.py')) ? { openshorts } : {}),
    ...(on.has('router') || on.has('llm') ? { 'backup-llm': backup } : {}),
  };
  const NAMES = { chat: 'Chat', comfyui: 'Pictures and video', studioiq: 'YouTube helper', postiz: 'Post scheduler', gateway: 'Phone messages', openshorts: 'Old clips', 'backup-llm': 'Backup chat' };
  const lookAt = (id) => checks[id]().catch(failed(id, NAMES[id]));

  // ---------- fixes: what is being fixed now and how the last ones went ----------
  const work = new Map(); // id -> { state: 'working' | 'done' | 'failed', text }
  const fixing = new Map(); // id -> promise
  const quiet = new Set(); // started by the app itself, so it is not shown as broken meanwhile
  const count = (items) => ({ ok: items.filter((i) => i.status === 'ok').length, warn: items.filter((i) => i.status === 'warn').length, bad: items.filter((i) => i.status === 'bad').length });
  function view() {
    if (!last) return null;
    const items = last.items.map((i) => ((work.get(i.id) || {}).state === 'working' || (quiet.has(i.id) && i.status !== 'ok') ? { ...i, status: 'ok', state: 'starting', text: i.id === 'postiz' ? 'Starting. This takes about half a minute.' : 'Starting. This can take a minute.', fix: null } : i));
    return { ...last, items, counts: count(items), work: Object.fromEntries(work) };
  }
  const changed = () => { const v = view(); if (v) onChange(v); };
  const put = (item) => { if (last) last = { ...last, items: last.items.map((i) => (i.id === item.id ? item : i)) }; };

  let running = null;
  /** Look at everything. A look that is already on its way is shared. */
  function run() {
    if (!running) running = runAll().finally(() => { running = null; });
    return running;
  }
  async function runAll() {
    const t0 = Date.now();
    const settled = await Promise.all([
      ...Object.keys(checks).map(lookAt),
      Promise.resolve().then(() => checkModels({ P, configDir, rendererDir })).catch(failed('models', 'Models')),
      disks(),
      vram().catch(failed('vram', 'Graphics card')),
    ]);
    last = { ok: true, at: new Date().toISOString(), ms: Date.now() - t0, items: settled.flat() };
    return view();
  }
  /** After a fix: a look that began before it is over is old news. */
  async function fresh() { if (running) await running.catch(() => {}); await run(); changed(); return view(); }

  /** Do one fix, then watch until the thing really works. -> { ok, note?, error? } */
  async function act(id, f) {
    let err = null;
    if (f.only === 'comfy') { const r = await engine.startComfy({ onFail: (x) => { err = (x && x.error) || 'It did not start.'; } }); if (!r.ok) return { ok: false, error: r.error }; }
    else if (f.kind === 'start-services') {
      if (!starterHere()) return { ok: false, error: 'The program that starts it is not on this PC.' };
      const r = await exec('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1, '-Only', f.only], { timeout: 180000 });
      if (r.code !== 0) return { ok: false, error: 'It did not start. Restart this PC and try again.', tech: String(r.stderr || '').slice(0, 300) || 'exit code ' + r.code };
      if (/missing/i.test(r.stdout || '')) return { ok: false, error: 'A file it needs is not on this PC.', tech: String(r.stdout).trim().slice(0, 300) };
    } else if (f.kind === 'siq') { if (!siq || !siq.ensure) return { ok: false, error: 'It cannot be started from here.' }; await siq.ensure(); }
    else if (f.kind === 'gateway') { const r = await exec(hermesBin || 'hermes', ['gateway', 'start'], { timeout: 60000 }); if (r.code !== 0) return { ok: false, error: 'It did not start. Open Hermes and try again.', tech: (r.stderr || r.stdout || '').trim().slice(0, 300) }; }
    else if (f.kind === 'ollama') await (startOllama || require('./ollama-start.cjs').spawnOllama)(ollamaExe);
    else if (f.kind === 'llm-load') {
      if (!llm || !llm.restore) return { ok: false, error: 'It cannot be started from here.' };
      const s = gpu && gpu.state ? gpu.state() : null;
      if (s && ((s.holders || []).length || (s.claims || []).length)) return { ok: false, error: 'The graphics card is busy. The chat wakes up by itself when there is room.' };
      const r = await llm.restore();
      if (!r.answered) return { ok: false, error: 'It did not wake up yet. Ask the chat something.', tech: `status ${r.status}` };
    } else return { ok: false, error: 'Unknown fix.' };
    for (let n = 0; n < (LOOKS[id] || 10); n++) {
      const item = await lookAt(id);
      if (item.status !== 'bad' && !item.unknown && item.state !== 'resting' && !canFix(item)) {
        put(item);
        // On, but not done: Ollama without a model, or Discord that refuses the bot. The line itself says what to do.
        return item.status === 'ok' ? { ok: true, note: 'It works now.' } : { ok: false, error: 'It is on now, but it still needs you.' };
      }
      if (err) { put(item); return { ok: false, error: err }; }
      await sleep(3000);
    }
    return { ok: false, error: 'It was started but does not answer yet. Wait a minute, then press Check again.' };
  }
  function start(id, f) {
    if (fixing.has(id)) return fixing.get(id); // pressed twice: the same fix
    work.set(id, { state: 'working', text: 'Starting' }); changed();
    const p = act(id, f).catch((e) => ({ ok: false, error: 'That did not work.', tech: String((e && e.message) || e).slice(0, 300) }))
      .then((r) => { work.set(id, { state: r.ok ? 'done' : 'failed', text: r.ok ? r.note : r.error, ...(r.tech ? { tech: r.tech } : {}) }); return r; })
      .finally(() => { fixing.delete(id); changed(); });
    fixing.set(id, p);
    return p;
  }
  async function fix(id) {
    if (fixing.has(id)) return fixing.get(id);
    const item = last && last.items.find((i) => i.id === id);
    const f = item && item.fix;
    if (!f) return { ok: false, error: 'Nothing to fix there right now. Press Check again.' };
    if (f.kind === 'page' || f.kind === 'chat-setup') return { ok: true, page: f.page || f.kind };
    if (f.kind === 'external') { if (openExternal) await openExternal(f.url); return { ok: true, note: 'Windows shows you what takes up space.' }; }
    return start(id, f);
  }
  /** Fix everything the app can fix alone, all at once. -> { ok, fixed: [names], failed: [{ name, error }] } */
  let all = null;
  function fixAll() {
    if (!all) all = (async () => {
      for (const [k, w] of work) if (w.state !== 'working') work.delete(k);
      await fresh();
      const todo = last.items.filter((i) => canFix(i) || fixing.has(i.id));
      const done = await Promise.all(todo.map(async (i) => ({ name: i.name, r: await start(i.id, i.fix) })));
      if (todo.length) await fresh();
      const failedOnes = done.filter((d) => !d.r.ok).map((d) => ({ name: d.name, error: d.r.error }));
      return { ok: !failedOnes.length, fixed: done.filter((d) => d.r.ok).map((d) => d.name), failed: failedOnes };
    })().finally(() => { all = null; });
    return all;
  }
  /** Planned posts need the scheduler: start it after launch when it is down, at most `tries` times. */
  async function keepScheduler({ tries = 3, gapMs = 60000 } = {}) {
    if (!on.has('postiz') || !starterHere()) return { ok: false, skipped: true };
    quiet.add('postiz');
    try {
      for (let n = 1; n <= tries; n++) {
        const item = await lookAt('postiz'); // already answering: nothing is started
        if (item.status === 'ok') { put(item); return { ok: true, tries: n - 1 }; }
        if ((await start('postiz', item.fix)).ok) return { ok: true, tries: n };
        quiet.delete('postiz'); changed(); // it did not come up: say so while the next try waits
        if (n < tries) await sleep(gapMs);
      }
      return { ok: false, tries };
    } finally { quiet.delete('postiz'); if ((work.get('postiz') || {}).state === 'done') work.delete('postiz'); changed(); }
  }
  /** Forget how old fixes went (a person asked for a new look). */
  const clear = () => { for (const [k, w] of work) if (w.state !== 'working') work.delete(k); };
  return { run, fix, fixAll, keepScheduler, clear, fresh, last: view };
}

/** Start the Ollama that is installed here. It loads no model until someone asks something. */

/**
 * IPC cc:health (run | last | fix | fixAll). Runs once on launch (after `delayMs`) and pushes 'cc:health:changed'
 * on every step, so pages show what is wrong and how a fix is going. Every handler is behind the security lock.
 * autoStart: after launch the post scheduler is started when it is down (never in --fresh copies or tests).
 */
function registerHealthIpc({ ipcMain, isLocked, lockedReply, getWin = () => null, delayMs = 20000, autoStart = false, log = () => {}, ...deps }) {
  const send = (v) => { try { const w = getWin(); if (w && !w.isDestroyed()) require('./event-stream.cjs').emit('cc:health:changed', v); } catch { /* window gone */ } };
  const hc = createHealthCheck({ ...deps, onChange: send });
  const run = async () => { const r = await hc.run(); send(r); const bad = r.items.filter((i) => i.status !== 'ok'); log(`health: ${r.counts.ok} ok, ${r.counts.warn} warn, ${r.counts.bad} bad${bad.length ? ' (' + bad.map((i) => i.id).join(', ') + ')' : ''}`); return r; };
  const gate = (fn) => async (e, ...a) => { if (isLocked()) return lockedReply(); try { return await fn(...a); } catch (err) { return { ok: false, error: String((err && err.message) || err) }; } };
  const OPS = {
    run: () => { hc.clear(); return run(); },
    last: () => hc.last() || { ok: true, pending: true, items: [] },
    fix: async (id) => { const r = await hc.fix(String(id || '')); if (r && !r.page) hc.fresh().catch(() => {}); return r; },
    fixAll: () => hc.fixAll(),
  };
  ipcMain.handle('cc:health', gate((op, ...args) => (OPS[String(op || '')] ? OPS[String(op)](...args) : { ok: false, error: 'unknown op' })));
  if (delayMs != null) {
    const t = setTimeout(() => {
      const kept = autoStart ? hc.keepScheduler().then((r) => { if (r.tries) hc.fresh().catch(() => {}); if (!r.skipped) log(`post scheduler: ${r.ok ? r.tries ? 'started' : 'was on' : `did not start after ${r.tries} tries`}`); }) : null;
      if (kept) kept.catch((e) => log('post scheduler failed: ' + e.message));
      run().catch((e) => log('health failed: ' + e.message));
    }, delayMs);
    if (t.unref) t.unref();
  }
  return { ...hc, run };
}

module.exports = { PERSONAL_SERVICES, createHealthCheck, registerHealthIpc, checkModels, registryFiles, indexModels, engineParts, diskFree };
