'use strict';
// Get ComfyUI: fetches the free program that makes pictures and video, for a person who presses the button.
// ComfyUI stays an outside program (GPL 3.0). It comes from its own GitHub page and is never part of LimeSauce.
//  - What can be fetched, how big and with which SHA-256 is fixed in config/comfy-install.json.
//  - The download is the one of Get helpers (helpers.cjs createFetcher): parts that carry on, size and SHA-256 checked.
//  - It is unpacked by Windows' own tar.exe, in a new folder beside its place. The list inside is read first: one top
//    folder, no path that leads out, no links. Its Python is started once, and only then the folder is moved in.
//  - A folder that is already there is never written to. An existing ComfyUI is never touched.
//  - Its usual place, <data folder>/ComfyUI, is where paths.cjs looks on a PC without one, so it works at once. In any
//    other place LimeSauce needs one restart.
//  - Remove deletes only what was put there by this file, and never when the person's own files are in it.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { createFetcher, speedMeter, defaultRun, freeOn, move, drop, plain } = require('./helpers.cjs');
const folders = require('./folders-core.cjs');

const GB = 1e9, SPARE = 1.5 * GB; // room left over for ComfyUI's own files and the first pictures
const MAX_PATH = 259;
const MARK = 'limesauce-put-this-here.json';
const VC = { text: 'Windows is missing a small part this needs, called Microsoft Visual C++. Get it from Microsoft, then press Try again.', label: 'Get it from Microsoft', url: 'https://aka.ms/vs/17/release/vc_redist.x64.exe' };
const DRIVER = { label: 'Get the newest driver', url: 'https://www.nvidia.com/Download/index.aspx' };
const gb = (n) => (Math.max(0, n) / GB).toFixed(1).replace(/\.0$/, '') + ' GB';
const fwd = (p) => String(p || '').replace(/\\/g, '/');
const same = (a, b) => path.resolve(String(a || '.')).toLowerCase() === path.resolve(String(b || '.')).toLowerCase();
const within = (p, dir) => !!dir && (same(p, dir) || path.resolve(p).toLowerCase().startsWith(path.resolve(dir).toLowerCase().replace(/\\$/, '') + path.sep));
const driveOf = (p) => path.parse(path.resolve(p)).root.toLowerCase();

/** The cards and fixed drives of this PC: { nvidia: [{ name, gb, cap, driver }], cards: [names], drives: ['C:'] }. */
async function readPc(run = defaultRun) {
  const [n, w] = await Promise.all([
    run('nvidia-smi', ['--query-gpu=name,memory.total,compute_cap,driver_version', '--format=csv,noheader,nounits'], { timeout: 15000 }),
    run('powershell.exe', ['-NoProfile', '-Command', 'ConvertTo-Json -Compress @{cards=@(Get-CimInstance Win32_VideoController | ForEach-Object { [string]$_.Name }); drives=@(Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3" | ForEach-Object { [string]$_.DeviceID })}'], { timeout: 30000 }),
  ]);
  const nvidia = n.code !== 0 ? [] : n.out.split(/\r?\n/).map((l) => l.split(',').map((s) => s.trim())).filter((c) => c.length >= 4 && Number(c[1]) > 0)
    .map(([name, mb, cap, driver]) => ({ name, gb: Math.round(Number(mb) / 1024), cap: Number(cap) || 0, driver: Number(driver) || 0 })).sort((a, b) => b.gb - a.gb);
  let o = {}; try { o = JSON.parse(w.out); } catch { /* Windows did not say */ }
  return { nvidia, cards: [].concat(o.cards || []).filter(Boolean), drives: [].concat(o.drives || []).filter((d) => /^[A-Z]:$/i.test(d)) };
}

// GTX 10 and older: the newest build does not know them any more.
const OLD_NVIDIA = /\bGT[XS]?\s?(?:[4-9]\d\d|10\d\d)|\bGT 1030|TITAN (?:X|V|Z|Black)|Quadro (?:[KMPGV]|NVS)|Tesla [KMPV]\d|\bMX(?:1|2|3)\d\d/i;
// Only the cards the AMD build has files for: RX 7000 and 9000, their PRO kin, and the newest built-in ones.
const AMD = /\bRX\s?(?:7[3-9]\d0|90\d0)|PRO W7\d00|R9700|Radeon (?:8[89]0M|80[4-6]0S)/i;
const short = (n) => String(n).replace(/\((?:TM|R)\)/gi, '').replace(/\s+/g, ' ').trim();

/** Which build fits this PC, and why, in plain words. */
function pickBuild({ nvidia = [], cards = [] } = {}) {
  // Cards from before 2014: no build knows them any more.
  const known = nvidia.filter((c) => !(c.cap > 0 && c.cap < 5));
  const nv = known[0] || (nvidia.length ? null : (() => { const c = cards.find((x) => /nvidia|geforce|\bRTX\b/i.test(x)); return c ? { name: c, cap: 0, driver: 0, mute: true } : null; })());
  if (nv) {
    const old = nv.cap ? nv.cap < 7.5 : OLD_NVIDIA.test(nv.name);
    const stale = nv.mute || (nv.driver > 0 && nv.driver < (old ? 528 : 580));
    return { id: old ? 'nvidia-older' : 'nvidia', card: short(nv.name), slow: false, words: `Made for your ${short(nv.name)}.`,
      ...(stale ? { fix: { text: nv.mute ? 'Your NVIDIA card does not answer. It needs a new driver.' : 'Your NVIDIA driver is old. Update it too, or pictures will be slow.', ...DRIVER } } : {}) };
  }
  const amd = cards.find((c) => AMD.test(c));
  if (amd) return { id: 'amd', card: short(amd), slow: false, words: `Made for your ${short(amd)}. Pictures work. Some video and song tools need an NVIDIA card.` };
  const intel = cards.find((c) => /\bArc\b/i.test(c));
  if (intel) return { id: 'intel', card: short(intel), slow: false, words: `Made for your ${short(intel)}. Pictures work. Some video and song tools need an NVIDIA card.` };
  // No card it can use: every build also runs on the processor. The NVIDIA one ships a start file for that.
  return { id: 'nvidia', card: '', slow: true, words: 'No graphics card it can use was found. Small pictures work, but each one takes minutes. Video and songs need an NVIDIA card.' };
}

/** What tar said is inside: names (tar -tf) and lines with kind and size (tar -tvf). Returns the sizes in order, or throws. */
function checkList(names, lines, top) {
  if (!names.length || names.length !== lines.length) throw plain('The download could not be read.');
  return names.map((n, i) => {
    const bits = n.replace(/\/$/, '').split('/');
    if (!/^[-d]/.test(lines[i])) throw plain('The download holds a link, so it was not unpacked.');
    if (/[\\:\0]/.test(n) || bits[0] !== top || bits.some((b) => !b || b === '.' || b === '..')) throw plain('The download holds a file that wants to go somewhere else, so it was not unpacked.');
    const m = /^\S+\s+\d+\s+\S+\s+\S+\s+(\d+)\s/.exec(lines[i]);
    return m ? Number(m[1]) : 0;
  });
}

function createComfyInstall({
  dataDir, P = {}, manifest = require('./config/comfy-install.json'), appDirs = [__dirname, path.dirname(process.execPath)], cloudDirs = [process.env.OneDrive, process.env.OneDriveConsumer, process.env.OneDriveCommercial],
  fetchFn = globalThis.fetch, backupFetch = null, allowHttp = false, stallMs = 45000, tries = 5, waitMs = 1500, run = defaultRun,
  tar = path.join(process.env.SystemRoot || 'C:/Windows', 'System32', 'tar.exe'), pc = null, free = freeOn, spare = SPARE, now = () => Date.now(), log = () => {},
  stopEngine = () => require('./comfy-start.cjs').stopComfy(),
} = {}) {
  const stateFile = path.join(dataDir, 'comfy-install.json');
  const listeners = new Set();
  let job = null, aborter = null, timer = null, machine = null, tarOk = null, busy = false, planned = null, clearing = null;

  const has = (f) => { try { return !!f && fs.existsSync(f); } catch { return false; } };
  const read = () => { try { const o = JSON.parse(fs.readFileSync(stateFile, 'utf8')); return o && typeof o === 'object' ? o : {}; } catch { return {}; } };
  const write = (more) => { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(stateFile + '.tmp', JSON.stringify({ ...read(), ...more }, null, 1)); fs.renameSync(stateFile + '.tmp', stateFile); };
  const works = (root) => has(path.join(String(root), 'main.py')) && has(path.join(path.dirname(String(root)), 'python_embeded', 'python.exe'));
  const here = () => has(path.join(String(P.COMFY_ROOT || ''), 'main.py')) && has(P.COMFY_PYTHON);
  /** Saved, working, but not the one this running LimeSauce uses. */
  const waits = () => { const r = folders.read(dataDir).comfyRoot; return !here() && !!r && !same(r, P.COMFY_ROOT) && works(r); };
  /** The one put there by this file, when it is still there: { target, id, ... } */
  function ours() {
    const i = read().installed;
    try { return i && i.id && JSON.parse(fs.readFileSync(path.join(i.target, MARK), 'utf8')).id === i.id ? i : null; } catch { return null; }
  }

  let partsDir = read().parts || path.join(dataDir, '.comfy-parts');
  const fetcher = createFetcher({ parts: () => partsDir, fetchFn, backupFetch, allowHttp, stallMs, tries, waitMs, log, who: 'comfy' });

  async function canUnpack() {
    if (tarOk == null) { const r = await run(tar, ['--version'], { timeout: 15000 }); tarOk = r.code === 0 && /liblzma/i.test(r.out); }
    return tarOk;
  }

  // ---------- where it goes ----------

  const emptyOrNew = (p) => { try { return fs.readdirSync(p).length === 0; } catch (e) { return e.code === 'ENOENT'; } };
  /** A new folder called ComfyUI in here. One that has something in it is left alone, and the next name is taken. */
  function placeIn(dir) { for (let n = 1; n < 20; n++) { const p = path.join(dir, n === 1 ? 'ComfyUI' : 'ComfyUI-' + n); if (emptyOrNew(p)) return p; } return null; }
  /** Room this needs on each drive: { target, parts } in bytes still to come. */
  function room(build, target) {
    const left = build.bytes - (partsDir ? fetcher.partBytes(build) : 0), keeps = partsDir && fetcher.partBytes(build) > 0 ? partsDir : target;
    const one = driveOf(keeps) === driveOf(target);
    return { need: build.unpacked + spare + (one ? left : 0), partNeed: one || !left ? 0 : left + 0.1 * GB, partsAt: keeps };
  }
  /** Too long for Windows? It is unpacked in a folder beside its place first, and that name counts too. */
  const tooLong = (build, target) => Math.max(path.resolve(target).length, path.join(path.dirname(path.resolve(target)), '.new-000000').length) + 1 + build.longest > MAX_PATH;
  /** Why it cannot go here, or ''. */
  function whyNot(build, target) {
    if (tooLong(build, target)) return 'The name of that folder is too long for Windows. Pick one closer to the start of the drive.';
    const r = room(build, target), f = free(target), g = r.partNeed ? free(r.partsAt) : null;
    if (f != null && f < r.need) return `That drive needs ${gb(r.need)} free, and has ${gb(f)}. Pick another folder.`;
    if (g != null && g < r.partNeed) return `The rest of the download needs ${gb(r.partNeed)} free on drive ${driveOf(r.partsAt)[0].toUpperCase()}, and it has ${gb(g)}. Make room there, then look again.`;
    return '';
  }
  const fits = (build, target) => !!target && !whyNot(build, target);
  /** Why a folder a person picked cannot be used, or ''. */
  function badFolder(dir) {
    if (!dir || !path.isAbsolute(dir) || !has(dir)) return 'That folder does not exist.';
    if (appDirs.some((d) => within(dir, d))) return 'That is the folder LimeSauce itself is in. Pick another one.';
    if (cloudDirs.some((d) => within(dir, d))) return 'That folder is copied to the internet by OneDrive. This is too big for that. Pick another one.';
    for (let d = path.resolve(dir); ; d = path.dirname(d)) {
      if ((has(path.join(d, 'main.py')) && has(path.join(d, 'comfy'))) || (has(path.join(d, 'ComfyUI', 'main.py')) && has(path.join(d, 'python_embeded')))) return 'A ComfyUI is in that folder already. To use it, press I already have it.';
      if (path.dirname(d) === d) return '';
    }
  }

  /** What pressing the button would do on this PC. */
  async function plan() { planned = await look(); return planned; }
  async function look() {
    // Several pages can ask at once: the PC is looked at once.
    if (!machine) machine = pc ? pc() : readPc(run);
    const at = await machine, pick = pickBuild(at), build = manifest.builds.find((b) => b.id === pick.id);
    const base = { build: build.id, words: pick.words, slow: pick.slow, fix: pick.fix || null, bytes: build.bytes, half: partsDir ? fetcher.partBytes(build) : 0, unpacked: build.unpacked };
    if (!(await canUnpack())) return { ...base, ok: false, manual: true, place: null, error: 'This Windows is too old to unpack ComfyUI by itself. Update Windows, or do it by hand, as it says below.' };
    const picked = read().picked || '';
    if (picked) {
      const bad = badFolder(picked), target = bad ? null : placeIn(picked);
      if (bad || !target) return { ...base, ok: false, place: fwd(picked), error: bad || 'That folder has too many ComfyUI folders already. Pick another one.' };
      const no = whyNot(build, target);
      return { ...base, ok: !no, place: fwd(target), picked: true, ...(no ? { error: no } : {}) };
    }
    const usual = placeIn(dataDir);
    if (fits(build, usual)) return { ...base, ok: true, place: fwd(usual) };
    const others = at.drives.map((d) => placeIn(path.join(d + '\\', 'LimeSauce'))).filter((t) => t && has(path.parse(t).root) && fits(build, t)).sort((a, b) => (free(b) || 0) - (free(a) || 0));
    if (others.length) return { ...base, ok: true, place: fwd(others[0]) };
    // Room enough, but the folder of this Windows user has a very long name.
    if (usual && tooLong(build, usual) && !((free(usual) ?? Infinity) < room(build, usual).need)) return { ...base, ok: false, place: fwd(usual), error: whyNot(build, usual) };
    return { ...base, ok: false, place: fwd(usual), error: `This needs ${gb(room(build, usual || dataDir).need)} free, and no drive has that much. Make room, then look again.` };
  }

  async function status() {
    // The plan first: it can take seconds, and the rest must be as it is when this is sent.
    const p = here() || waits() ? null : job && job.state === 'running' && planned ? planned : await plan();
    const o = ours(), i = here(), w = waits();
    return { ok: true, here: i || w, restart: w, mine: !!o, place: fwd(o ? o.target : i ? path.dirname(P.COMFY_ROOT) : ''), job: job ? { ...job } : null, plan: i || w ? null : p,
      version: manifest.version, licence: manifest.licence, licenceUrl: manifest.licenceUrl, source: manifest.source, sourceUrl: manifest.sourceUrl };
  }
  const emitNow = () => { clearTimeout(timer); timer = null; void status().then((s) => { for (const cb of listeners) { try { cb(s); } catch { /* a listener must not stop a download */ } } }).catch(() => {}); };
  const emitSoon = () => { if (!timer) { timer = setTimeout(emitNow, 250); if (timer.unref) timer.unref(); } };

  // ---------- unpacking ----------

  /** Windows' tar, line by line. Throws when it fails or is stopped. */
  function runTar(args, { cwd, signal, onLine }) {
    return new Promise((resolve, reject) => {
      const p = spawn(tar, args, { cwd, signal, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      const tail = []; let bad = null;
      const feed = (stream, use) => { let rest = ''; stream.setEncoding('utf8'); stream.on('data', (d) => { const l = (rest + d).split(/\r?\n/); rest = l.pop(); l.forEach(use); }); stream.on('end', () => { if (rest) use(rest); }); };
      const note = (l) => { tail.push(l); if (tail.length > 5) tail.shift(); };
      feed(p.stdout, (l) => { if (l) onLine(l); });
      feed(p.stderr, (l) => { if (/^x /.test(l)) onLine(l); else if (l) note(l); });
      p.on('error', (e) => { bad = e; });
      p.on('close', (code) => {
        if (signal.aborted) return reject(new Error('stopped'));
        if (!bad && code === 0) return resolve();
        const said = tail.join(' ') || String(bad || code);
        log('comfy: tar: ' + said);
        reject(/no space|not enough space/i.test(said) ? plain('This PC is out of space.') : plain('It could not be unpacked. A virus checker may be holding it. Wait a minute, then press Try again.'));
      });
    });
  }
  async function unpack(part, fresh, signal, onPercent) {
    fs.mkdirSync(fresh);
    // From inside the new folder, so a user name with odd letters never reaches tar's command line.
    const from = driveOf(part) === driveOf(fresh) ? path.relative(fresh, part) : part;
    const names = [], lines = [];
    await runTar(['-tf', from], { cwd: fresh, signal, onLine: (l) => names.push(l) });
    await runTar(['-tvf', from], { cwd: fresh, signal, onLine: (l) => lines.push(l) });
    const sizes = checkList(names, lines, manifest.folder), all = sizes.reduce((a, b) => a + b, 0) || 1;
    let n = 0, done = 0;
    await runTar(['-xvf', from, '--strip-components', '1'], { cwd: fresh, signal, onLine: () => { done += sizes[n] || 0; n++; onPercent(Math.min(99, Math.floor(50 * (n / sizes.length) + 50 * (done / all)))); } });
    // Looked at once more on the disk: nothing in it may lead out.
    const walk = async (d) => { for (const e of await fs.promises.readdir(d, { withFileTypes: true })) { if (e.isSymbolicLink()) throw plain('The download holds a link, so it was thrown away.'); if (e.isDirectory()) await walk(path.join(d, e.name)); } };
    await walk(fresh);
    if (!works(path.join(fresh, 'ComfyUI'))) throw plain('Some files are gone. A virus checker may have taken them. Allow them there, then press Try again.');
  }
  /** Its own Python, once, without using the card. */
  async function tryOut(fresh, signal) {
    const py = path.join(fresh, 'python_embeded', 'python.exe');
    for (const [args, timeout] of [[['-s', '--version'], 120000], [['-s', '-c', 'import torch; print(torch.__version__)'], 600000]]) {
      const r = await run(py, args, { cwd: fresh, timeout, signal });
      if (signal.aborted) throw new Error('stopped');
      if (r.code === 0) continue;
      log('comfy: ' + args.join(' ') + ': ' + r.code + ' ' + r.err.slice(-500));
      if (/WinError 126|vcruntime|msvcp/i.test(r.err)) throw plain('It is here, but it does not start yet.', { fix: VC });
      throw plain(has(py) ? 'It came down fine, but it does not start on this PC.' : 'Your virus checker took a file away. Allow it there, then press Try again.');
    }
  }

  // ---------- the person's own files ----------

  const OWN = ['models', 'output', 'input', 'custom_nodes', 'user'];
  // Written by ComfyUI itself: not something a person would miss.
  const NOISE = /(^|\/)(__pycache__|\.cache)(\/|$)|\.pyc$|\.log(\.\w+)?$|^user\/comfyui\.db|^user\/default\/comfy\.settings\.json$|^user\/__manager\//i;
  /** Every file in the folders people put things in, and every name at the top. A link counts as one thing and is not followed. */
  function listOwn(target) {
    const root = path.join(target, 'ComfyUI'), out = [];
    // A folder that cannot be read may hold something, so it counts.
    const walk = (rel) => { let l = []; try { l = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch (e) { if (e.code !== 'ENOENT') out.push(rel + '/?'); return; } for (const e of l) { const r = rel + '/' + e.name; if (NOISE.test(r)) continue; if (e.isDirectory() && !e.isSymbolicLink()) walk(r); else out.push(r); } };
    OWN.forEach(walk);
    const tops = (d, pre) => { try { return fs.readdirSync(d).filter((n) => !(pre === '/' && /^(__pycache__|temp|user)$/.test(n)) && !/\.log$/.test(n) && n !== MARK).map((n) => pre + n); } catch { return [pre + '?']; } };
    return [...out, ...tops(target, '//'), ...tops(root, '/')];
  }
  /** What a person has put or made in it, in words, or null. */
  function holds(i) {
    const came = new Set(i.came || []), more = listOwn(i.target).filter((f) => !came.has(f));
    if (!more.length) return null;
    const count = (re, by = (f) => f) => new Set(more.filter((f) => re.test(f)).map(by)).size;
    const say = (n, one, many) => (n ? `${n} ${n === 1 ? one : many}` : '');
    const list = [say(count(/^models\//), 'model file', 'model files'), say(count(/^output\//), 'thing you made', 'things you made'), say(count(/^input\//), 'file you put in', 'files you put in'),
      say(count(/^custom_nodes\//, (f) => f.split('/')[1]), 'add-on', 'add-ons'), say(count(/^user\//), 'saved file', 'saved files'), say(count(/^\//), 'other file or folder', 'other files or folders')].filter(Boolean);
    return list.length > 1 ? list.slice(0, -1).join(', ') + ' and ' + list[list.length - 1] : list[0];
  }

  // ---------- the button ----------

  async function start() {
    if (busy || (job && job.state === 'running')) return { ok: false, error: 'ComfyUI is already on its way.' };
    busy = true;
    try {
      if (here() || waits()) return { ok: false, error: 'ComfyUI is already on this PC.' };
      await clearing; // a half unpacked folder of the last go takes room until it is gone
      const p = await plan();
      if (!p.ok) return { ok: false, error: p.error };
      const build = manifest.builds.find((b) => b.id === p.build), target = path.resolve(p.place), parent = path.dirname(target);
      if (!p.half) partsDir = path.join(parent, '.comfy-parts');
      const fresh = path.join(parent, '.new-' + crypto.randomBytes(3).toString('hex'));
      try { fs.mkdirSync(parent, { recursive: true }); fs.mkdirSync(partsDir, { recursive: true }); } catch { return { ok: false, error: 'Windows does not let LimeSauce save in that folder. Pick another one.' }; }
      write({ parts: partsDir, fresh });
      job = { state: 'running', step: 'download', got: p.half, total: build.bytes, percent: 0, speed: null, left: null, error: '', fix: null };
      aborter = new AbortController();
      emitNow();
      void work(job, build, target, fresh, aborter);
      return { ok: true };
    } catch (e) { log('comfy: ' + ((e && e.stack) || e)); return { ok: false, error: 'It could not be started. Try again.' }; } finally { busy = false; }
  }
  async function work(job, build, target, fresh, mine) {
    const signal = mine.signal, meter = speedMeter(job, now), step = (s) => { Object.assign(job, { step: s, speed: null, left: null }); emitNow(); };
    try {
      const part = await fetcher.fetchFile(build, (n) => { meter(n); emitSoon(); }, () => step('check'), signal);
      step('unpack');
      await unpack(part, fresh, signal, (n) => { if (n !== job.percent) { job.percent = n; emitSoon(); } });
      step('try');
      await tryOut(fresh, signal);
      const id = crypto.randomBytes(8).toString('hex'), came = listOwn(fresh);
      fs.writeFileSync(path.join(fresh, MARK), JSON.stringify({ id, by: 'LimeSauce', version: manifest.version, build: build.id, from: build.url, at: new Date().toISOString() }, null, 1));
      if (signal.aborted) throw new Error('stopped');
      if (!emptyOrNew(target)) throw plain('Something else was put in that folder meanwhile. Press Try again.');
      if (has(target)) fs.rmdirSync(target);
      // Written down before the move: without its mark in that folder it counts for nothing, and a cut in between loses nothing.
      write({ installed: { target, id, build: build.id, version: manifest.version, came } });
      await move(fresh, target, 40);
      write({ fresh: '', picked: '' });
      const s = folders.saveFolder(dataDir, 'comfyRoot', target);
      if (!s.ok) throw plain(s.error);
      await dropPart(build);
      Object.assign(job, { state: 'done', step: '', percent: 100, speed: null, left: null });
    } catch (e) {
      const stopped = signal.aborted;
      if (!stopped) log('comfy: ' + ((e && e.stack) || e));
      Object.assign(job, { state: stopped ? 'stopped' : 'failed', speed: null, left: null, fix: (!stopped && e.fix) || null, error: stopped ? '' : e.plain ? e.message : e.code === 'ENOSPC' ? 'This PC is out of space.'
        : ['EPERM', 'EBUSY', 'EACCES'].includes(e.code) ? 'Windows would not let the files be saved. A virus checker may be holding them. Wait a minute, then press Try again.' : 'Something went wrong. Press Try again.' });
      if (aborter === mine) aborter = null;
      emitNow(); // clearing a half unpacked folder takes a while
      clearing = drop(fresh).catch(() => {});
      await clearing;
    } finally { if (aborter === mine) aborter = null; emitNow(); }
  }
  async function dropPart(build) {
    await drop(fetcher.partOf(build)).catch(() => {});
    try { fs.rmdirSync(partsDir); } catch { /* not empty, or gone */ }
    partsDir = ''; write({ parts: '' });
  }
  /** Stop. What came down so far is kept, so the next go carries on. */
  function cancel() { if (!aborter) return { ok: false, error: 'Nothing is being fetched.' }; aborter.abort(); return { ok: true }; }

  /** Use this folder for it (a new folder is made inside). '' = let LimeSauce choose. */
  async function useFolder(dir) {
    if (job && job.state === 'running') return { ok: false, error: 'ComfyUI is on its way. Press Stop first.' };
    const bad = dir ? badFolder(dir) : '';
    if (bad) return { ok: false, error: bad };
    write({ picked: dir ? path.resolve(dir) : '' });
    const p = here() || waits() ? null : await plan();
    emitNow();
    return p && !p.ok ? { ok: false, error: p.error } : { ok: true };
  }

  /** May it go? { ok: true } or why not. */
  function canRemove() {
    const i = ours();
    if (!i) return { ok: false, error: 'LimeSauce did not put this ComfyUI here, so it leaves it alone.' };
    const h = holds(i);
    return h ? { ok: false, holds: h, error: `Your own files are in it: ${h}. Move them somewhere else first.` } : { ok: true };
  }
  /** Delete the ComfyUI this file put here, or a half download. Nothing else. */
  async function remove() {
    if (busy || (job && job.state === 'running')) return { ok: false, error: 'ComfyUI is on its way. Press Stop first.' };
    busy = true;
    let resume = null;
    try {
      if (!ours() && partsDir) { for (const b of manifest.builds) await drop(fetcher.partOf(b)); await dropPart(manifest.builds[0]); job = null; return { ok: true }; }
      const c = canRemove(), i = ours();
      if (!c.ok) return c;
      // Only the one this LimeSauce uses can be running for it. When it cannot be stopped the rename below fails and nothing is lost.
      if (within(String(P.COMFY_ROOT || ''), i.target)) await stopEngine();
      const now = canRemove(); // it may have finished a picture just before it stopped
      if (!now.ok) return now;
      // LimeSauce looks out for new models in there, and Windows does not move a folder that is being watched.
      resume = require('./watch-memo.cjs').release(i.target);
      const gone = path.join(path.dirname(i.target), '.old-' + crypto.randomBytes(3).toString('hex'));
      // Renamed first: when a program in it is still running nothing is half deleted.
      try { await move(i.target, gone, 8); } catch { return { ok: false, error: 'It is being used right now. Close what uses it, then press Remove again.' }; }
      write({ installed: null, fresh: gone });
      if (within(folders.read(dataDir).comfyRoot || '', i.target)) folders.resetFolder(dataDir, 'comfyRoot');
      job = null;
      await drop(gone).then(() => write({ fresh: '' })).catch(() => {});
      return { ok: true };
    } finally { if (resume) resume(); busy = false; emitNow(); }
  }
  /** Forget the last result. */
  function clear() { if (job && job.state !== 'running') { job = null; emitNow(); } return { ok: true }; }

  // A folder that was half unpacked or half deleted when LimeSauce closed.
  const left = read().fresh;
  if (left && /^\.(new|old)-[0-9a-f]{6}$/.test(path.basename(left))) clearing = drop(left).then(() => { if (read().fresh === left) write({ fresh: '' }); }).catch(() => {});

  return { status, plan, start, cancel, clear, remove, canRemove, useFolder, forget: () => { machine = null; tarOk = null; emitNow(); return { ok: true }; }, onChange: (cb) => { listeners.add(cb); return () => listeners.delete(cb); }, shutdown: () => { if (aborter) aborter.abort(); } };
}

module.exports = { createComfyInstall, pickBuild, checkList, readPc, MARK };
