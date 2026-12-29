// assets-core: every file LimeSauce makes or imports, as one list of asset records
// (DIRECTIVE-NEXT-EVOLUTION Phase 2.2). Indexed from the outputs that already exist, so nothing moves:
//   Clips (clips-jobs.json), Fireplace job folders + fireplace-runs.json, Creative Studio and Music
//   renders in ComfyUI/output, Faceless renders, the app's own videos, Downloads, and files a recipe
//   or a picker registered with add().
// A record: { id, file, url, type: video|audio|image, origin, title, size, mtime, at,
//   source: {tool, jobId}, parents: [asset ids or links], probe (ffprobe once, cached by size+mtime),
//   transcript (path of a caption/transcript sidecar), scores, published: [{account, platform, at, ref}] }
// Extra facts (scores, published links, tags, parents) live in %APPDATA%/CommandCenter/assets.json;
// probe results in assets-probe.json. Files are never moved or deleted here.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const childProcess = require('node:child_process');

const VIDEO = /\.(mp4|mov|mkv|webm|m4v)$/i;
const AUDIO = /\.(mp3|wav|flac|m4a|aac|ogg)$/i;
const IMAGE = /\.(png|jpe?g|webp|gif|avif)$/i;
const typeOf = (f) => (VIDEO.test(f) ? 'video' : AUDIO.test(f) ? 'audio' : IMAGE.test(f) ? 'image' : null);
const slash = (p) => String(p || '').replace(/\\/g, '/');
const idOf = (file) => 'a_' + crypto.createHash('sha1').update(slash(file).toLowerCase()).digest('hex').slice(0, 14);
const fileUrl = (p) => 'file:///' + encodeURI(slash(p)).replace(/#/g, '%23').replace(/\?/g, '%3F').replace(/\$/g, '%24').replace(/@/g, '%40');
const readJson = (f, fb) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return fb; } };
const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); const t = f + '.tmp'; fs.writeFileSync(t, JSON.stringify(v, null, 1)); fs.renameSync(t, f); };
/** Display names only: a file is never renamed. "Studio_00077_.mp4" says nothing, so it is named by what was asked for,
 *  else by what it is and when it was made. Names a person typed always win. */
const COUNTER_NAME = /^(studio|musicstudio|acestep|sfx|missioncontrol|comfyui|video|image|img|output|h3|krea2?|anima|yue\w*)[ _-]*\d{1,6}[ _]*$/i;
function promptTitle(prompt) {
  const t = String(prompt || '').replace(/\s*\[instrumental\]\s*/i, ' ').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  if (t.length <= 60) return t;
  const first = t.split(/[.\n;!?]\s|,\s/)[0];
  const cut = first.length >= 12 && first.length <= 60 ? first : t.slice(0, 60).replace(/\s+\S*$/, '');
  return cut.replace(/[\s,.;:]+$/, '');
}
function madeTitle(type, ms, kind = '') {
  const d = new Date(ms);
  return (kind === 'sound effect' ? 'Sound' : { video: 'Video', audio: 'Song' }[type] || 'Picture') + ' from ' + d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + ', ' + d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}
const prettyName = (f) => path.basename(f).replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').trim();

/**
 * Origin for a file in the ComfyUI output folder, by filename prefix. Every engine the app
 * drives writes there (Creative Studio, effects runs, character swaps, Xport, Fireplace, Faceless,
 * music models), so the whole top level is asset material; unknown prefixes are Creative
 * Studio runs (model-card one-clicks, PromptEvolve, example renders).
 */
// The origin values are keys in saved data and filters, so they never change; originLabel() turns them into words.
const COMFY_PREFIXES = [
  [/^Nexora/i, { origin: 'NEXORA', title: 'Character video', tool: 'NEXORA' }],
  [/^ripple/i, { origin: 'NEXORA', title: 'Character swap', tool: 'NEXORA' }],
  [/^XPORT/i, { origin: 'Xport', title: 'Xport Studio render', tool: 'Xport' }],
  [/^swap/i, { origin: 'Creative Studio', title: 'Character Swap', tool: 'Creative Studio' }],
  [/^fireplace/i, { origin: 'Fireplace', title: 'Fireplace render', tool: 'Fireplace' }],
  [/^retro/i, { origin: 'Creative Studio', title: 'Old film look', tool: 'Creative Studio' }],
  [/^MissionControl/i, { origin: 'Creative Studio', title: 'Studio render', tool: 'Creative Studio' }],
  [/^ModelsExample/i, { origin: 'Creative Studio', title: 'Model example', tool: 'Creative Studio' }],
  [/^PromptEvolve/i, { origin: 'Creative Studio', title: 'Prompt Evolve', tool: 'Creative Studio' }],
];
function comfyExtra(name) {
  const hit = COMFY_PREFIXES.find(([re]) => re.test(name));
  return hit ? { origin: hit[1].origin, title: hit[1].title, source: { tool: hit[1].tool } } : { origin: 'Creative Studio', source: { tool: 'Creative Studio' } };
}

/** Reduce ffprobe JSON to what tools need. */
function reduceProbe(j) {
  const v = (j.streams || []).find((s) => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic));
  const a = (j.streams || []).find((s) => s.codec_type === 'audio');
  const fr = v && String(v.avg_frame_rate || v.r_frame_rate || '');
  const [n, d] = fr ? fr.split('/').map(Number) : [0, 0];
  return {
    duration: Number(j.format && j.format.duration) || (v && Number(v.duration)) || (a && Number(a.duration)) || null,
    width: v ? v.width : null, height: v ? v.height : null, fps: n && d ? Math.round((n / d) * 100) / 100 : null,
    vcodec: v ? v.codec_name : null, acodec: a ? a.codec_name : null,
    bitrate: Number(j.format && j.format.bit_rate) || null, videoBitrate: v ? Number(v.bit_rate) || null : null,
  };
}

/** The most files read from one folder, newest first. */
const MAX_FILES = 5000;

function createAssets({ dataDir, sources = {}, ffprobe = null, now = () => Date.now(), cacheMs = 20000, exec = null } = {}) {
  const metaFile = path.join(dataDir, 'assets.json');
  const probeFile = path.join(dataDir, 'assets-probe.json');
  let meta = readJson(metaFile, { v: 1, assets: {} });
  if (!meta.assets) meta = { v: 1, assets: {} };
  let probes = readJson(probeFile, {});
  let cache = null;
  const saveMeta = () => { writeJson(metaFile, meta); cache = null; };

  function stat(f) { try { const s = fs.statSync(f); return s.isFile() ? s : null; } catch { return null; } }
  function record(file, extra = {}, known = null) {
    const f = slash(file); const t = typeOf(f); const s = known || stat(f);
    if (!t || !s) return null;
    const id = idOf(f);
    const m = meta.assets[id] || {};
    const p = probes[id];
    const sidecar = transcriptOf(f);
    return {
      id, file: f, url: fileUrl(f), type: t, origin: extra.origin || m.origin || 'Files', kind: extra.kind || m.kind || t,
      title: m.title || extra.title || (COUNTER_NAME.test(path.parse(f).name) ? madeTitle(t, s.mtimeMs, extra.kind) : prettyName(f)), size: s.size, mtime: s.mtimeMs, at: new Date(s.mtimeMs).toISOString(),
      source: { tool: (extra.source && extra.source.tool) || (m.source && m.source.tool) || extra.origin || 'Files', jobId: (extra.source && extra.source.jobId) || (m.source && m.source.jobId) || null },
      parents: [...new Set([...(extra.parents || []), ...(m.parents || [])])],
      probe: p && p.size === s.size && p.mtime === s.mtimeMs ? p.data : null,
      transcript: sidecar || m.transcript || null,
      scores: { ...(extra.scores || {}), ...(m.scores || {}) },
      published: m.published || [],
      tags: m.tags || [],
      hook: extra.hook || '', why: extra.why || '', prompt: '',
    };
  }
  // While the whole list is built, each folder is read once instead of asking the disk twice per file.
  let folders = null;
  const inFolder = (file) => {
    if (!folders) return !!stat(file);
    const dir = path.dirname(file);
    if (!folders.has(dir)) { let names = []; try { names = fs.readdirSync(dir); } catch { /* no such folder */ } folders.set(dir, new Set(names.map((n) => n.toLowerCase()))); }
    return folders.get(dir).has(path.basename(file).toLowerCase());
  };
  function transcriptOf(f) {
    const side = path.join(path.dirname(f), '.live-captions', path.basename(f).replace(/\.[^.]+$/, '') + '.captions.json');
    if (inFolder(side)) return slash(side);
    const srt = f.replace(/\.[^.]+$/, '.srt');
    return inFolder(srt) ? slash(srt) : null;
  }

  function scanDir(dir, re, extra, limit = MAX_FILES) {
    let names = [];
    const ok = typeof re === 'function' ? re : (n) => re.test(n);
    try { names = fs.readdirSync(dir).filter(ok); } catch { return []; }
    return names.map((n) => path.join(dir, n)).map((f) => ({ f, s: stat(f) })).filter((x) => x.s)
      .sort((a, b) => b.s.mtimeMs - a.s.mtimeMs).slice(0, limit).map((x) => record(x.f, typeof extra === 'function' ? extra(x.f) : extra, x.s)).filter(Boolean);
  }

  function build() {
    const out = [];
    // Clips: every clip with its title, hook, score and the long video it came from.
    if (sources.clipsJobsFile) {
      const raw = readJson(sources.clipsJobsFile, []);
      for (const j of Array.isArray(raw) ? raw : raw.jobs || []) {
        const parent = j.source ? (j.source.kind === 'file' ? idOf(j.source.path) : j.source.url) : null;
        if (j.source && j.source.kind === 'file') { const r = record(j.source.path, { origin: 'Imports', kind: 'long video' }); if (r) out.push(r); }
        for (const c of j.clips || []) {
          const r = c.file && record(c.file, { origin: 'Clips', kind: 'clip', title: c.title, hook: c.hook, why: c.why, scores: c.score != null ? { viral: c.score } : {}, source: { tool: 'Clips', jobId: j.id }, parents: parent ? [parent] : [] });
          if (r) out.push(r);
        }
      }
    }
    // Fireplace: finished masters and stills in each job folder.
    for (const dir of sources.fireplaceDirs || []) {
      // Fireplace/<artist>/<job>/ (two levels); _work and thumbnails folders are skipped.
      const subdirs = (d) => { try { return fs.readdirSync(d, { withFileTypes: true }).filter((x) => x.isDirectory() && !/^(_work|thumbnails|\.)/i.test(x.name)).map((x) => path.join(d, x.name)); } catch { return []; } };
      const jobsDirs = subdirs(dir).flatMap((a) => { const s = subdirs(a); return s.length ? s : [a]; });
      for (const jd of jobsDirs) {
        for (const r of scanDir(jd, /^(?!seam-preview|frame-\d).*\.(mp4|png|jpe?g)$/i, { origin: 'Fireplace', source: { tool: 'Fireplace', jobId: path.basename(jd) } }, 12)) {
          r.kind = /loop/i.test(r.file) ? 'loop' : /still|thumb/i.test(r.file) ? (/thumb/i.test(r.file) ? 'thumbnail' : 'still') : r.type === 'video' ? 'fireplace video' : r.type;
          // Every job folder holds files with the same names: the folder (date + scene) is the useful title.
          if (!(meta.assets[r.id] && meta.assets[r.id].title)) r.title = path.basename(jd) + (r.kind === 'fireplace video' ? '' : ' (' + r.kind + ')');
          out.push(r);
        }
      }
    }
    if (sources.fireplaceRunsFile) {
      const runs = readJson(sources.fireplaceRunsFile, []);
      for (const r0 of Array.isArray(runs) ? runs : runs.runs || []) { const f = r0.video || r0.output || r0.file; const r = f && record(f, { origin: 'Fireplace', kind: 'fireplace video', title: r0.title }); if (r) out.push(r); }
    }
    if (sources.comfyOutput) {
      // Songs: the Music Generator (MusicStudio_) and YuE runs. Titled by the prompt the owner gave
      // the Music Generator (studio-generations.json), not MusicStudio_00006.
      const prompts = new Map();
      if (sources.generationsFile) { const g = readJson(sources.generationsFile, []); for (const r of Array.isArray(g) ? g : g.items || []) for (const m of (r && r.media) || []) if (m && m.filename && r.prompt) prompts.set(String(m.filename).replace(/\.[^.]+$/, '').toLowerCase(), String(r.prompt)); }
      const songs = scanDir(sources.comfyOutput, /^(MusicStudio_|YuE).*\.(mp3|flac|wav)$/i, { origin: 'Music', kind: 'song', source: { tool: 'Music' } });
      // Quick songs and sound effects are saved in their own folder (music-audio.cjs).
      songs.push(...scanDir(path.join(sources.comfyOutput, 'MusicStudio'), AUDIO, (f) => ({ origin: 'Music', kind: /^sfx/i.test(path.basename(f)) ? 'sound effect' : 'song', source: { tool: 'Music' } })));
      const mp3s = new Set(songs.filter((r) => /\.mp3$/i.test(r.file)).map((r) => r.file.replace(/\.[^.]+$/, '').toLowerCase()));
      // One entry per song: the Music Generator writes the same song as .mp3 and .flac.
      for (const r of songs.filter((x) => /\.mp3$/i.test(x.file) || !mp3s.has(x.file.replace(/\.[^.]+$/, '').toLowerCase()))) {
        const p = prompts.get(path.basename(r.file).replace(/\.[^.]+$/, '').toLowerCase());
        if (p) r.prompt = p.slice(0, 600);
        if (p && !(meta.assets[r.id] && meta.assets[r.id].title)) { r.title = p.replace(/\s*\[instrumental\]\s*/i, '').trim().slice(0, 80) || r.title; if (/\[instrumental\]/i.test(p)) r.tags = [...new Set([...r.tags, 'instrumental'])]; }
        out.push(r);
      }
      // Everything else the app generates lands in this folder too (one prefix per engine:
      // Studio_ renders, effects runs, character swaps, Xport, Fireplace, model-card one-clicks).
      // Index the whole top level; comfyExtra attributes the origin by filename prefix.
      const named = scanDir(sources.comfyOutput, (n) => (VIDEO.test(n) || IMAGE.test(n)) && !/^(MusicStudio_|YuE).*\.(mp3|flac|wav)$/i.test(n), (f) => comfyExtra(path.basename(f)));
      for (const r of named) {
        const p = prompts.get(path.basename(r.file).replace(/\.[^.]+$/, '').toLowerCase());
        if (!p) continue;
        r.prompt = p.slice(0, 600);
        if (!(meta.assets[r.id] && meta.assets[r.id].title) && COUNTER_NAME.test(path.parse(r.file).name)) r.title = promptTitle(p) || r.title;
      }
      out.push(...named);
      // Faceless proof renders land in a subfolder.
      out.push(...scanDir(path.join(sources.comfyOutput, 'Faceless'), (n) => VIDEO.test(n) || IMAGE.test(n), { origin: 'Faceless', kind: 'proof', source: { tool: 'Faceless' } }));
    }
    for (const d of sources.facelessDirs || []) out.push(...scanDir(d, VIDEO, { origin: 'Faceless', kind: 'short', source: { tool: 'Faceless' } }));
    for (const d of sources.videoDirs || []) out.push(...scanDir(d, /\.(mp4|mov|png|jpe?g|mp3|flac)$/i, { origin: 'Mission Control', source: { tool: 'Mission Control' } }));
    for (const d of sources.downloadDirs || []) out.push(...scanDir(d, /\.(mp4|mov|mkv|webm|mp3|m4a|png|jpe?g)$/i, { origin: 'Downloads', source: { tool: 'Downloads' } }));
    // Files registered by recipes, pickers and tools.
    const listed = new Set(out.map((a) => a.id));
    for (const [id, m] of Object.entries(meta.assets)) if (m.file && !listed.has(id)) { const r = record(m.file, {}); if (r) out.push(r); }
    // Published links from Post Studio.
    if (sources.postJobsFile) {
      const pj = readJson(sources.postJobsFile, { jobs: [] });
      const byId = new Map(out.map((a) => [a.id, a]));
      for (const j of pj.jobs || []) {
        const a = j.content && j.content.file && byId.get(idOf(j.content.file));
        if (!a) continue;
        for (const v of j.versions || []) if (v.state === 'scheduled' || v.state === 'published') a.published.push({ account: v.account, platform: v.platformLabel || v.platform, at: (v.schedule && v.schedule.iso) || null, ref: (v.postizIds || [])[0] || null, state: v.state });
      }
    }
    // One record per file (the first source wins, it knows the most).
    const seen = new Set();
    return out.filter((a) => (seen.has(a.id) ? false : (seen.add(a.id), true))).sort((a, b) => b.mtime - a.mtime);
  }

  function all() {
    if (!cache || now() - cache.at > cacheMs) {
      folders = new Map();
      try { cache = { at: now(), list: build() }; } finally { folders = null; }
    }
    return cache.list;
  }
  function list({ types = null, origin = null, q = '', limit = 120 } = {}) {
    const want = types ? new Set([].concat(types)) : null;
    const needle = String(q || '').toLowerCase().trim();
    return all().filter((a) => (!want || want.has(a.type)) && (!origin || a.origin === origin) && (!needle || (a.title + ' ' + a.file + ' ' + a.kind + ' ' + a.origin + ' ' + originLabel(a.origin) + ' ' + a.prompt).toLowerCase().includes(needle))).slice(0, limit);
  }
  const get = (id) => all().find((a) => a.id === id) || null;
  const byFile = (file) => get(idOf(file)) || record(file, {});

  /** Register a file (an output of a recipe or a file the owner picked). Returns the record. */
  function add(file, { origin = 'Files', kind = null, title = null, source = null, parents = [], scores = null } = {}) {
    const f = slash(file);
    if (!typeOf(f) || !stat(f)) return null;
    const id = idOf(f);
    const m = meta.assets[id] || {};
    meta.assets[id] = { ...m, file: f, origin: m.origin || origin, ...(kind ? { kind } : {}), ...(title ? { title } : {}), ...(source ? { source } : {}), parents: [...new Set([...(m.parents || []), ...parents])], ...(scores ? { scores: { ...(m.scores || {}), ...scores } } : {}) };
    saveMeta();
    return record(f, {});
  }
  /** Attach facts to an asset: scores, published links, transcript path, tags. */
  function attach(id, { scores, published, transcript, tags } = {}) {
    const a = get(id); if (!a) return { ok: false, error: 'No such asset.' };
    const m = meta.assets[id] || { file: a.file, origin: a.origin };
    if (scores) m.scores = { ...(m.scores || {}), ...scores };
    if (published) m.published = [...(m.published || []), ...[].concat(published)];
    if (transcript) m.transcript = slash(transcript);
    if (tags) m.tags = [...new Set([...(m.tags || []), ...[].concat(tags)])];
    meta.assets[id] = m; saveMeta();
    return { ok: true, asset: get(id) };
  }

  /** ffprobe once per file version (size + mtime), cached on disk. */
  async function probe(idOrFile) {
    const a = String(idOrFile).startsWith('a_') ? get(idOrFile) : byFile(idOrFile);
    if (!a) return { ok: false, error: 'No such asset.' };
    if (a.probe) return { ok: true, probe: a.probe, cached: true };
    if (a.type === 'image') return { ok: true, probe: null };
    if (!ffprobe && !exec) return { ok: false, error: 'ffprobe is not available.' };
    const run = exec || ((args) => new Promise((resolve, reject) => childProcess.execFile(ffprobe, args, { windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, out) => (err ? reject(err) : resolve(out)))));
    const out = await run(['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', a.file]);
    const data = reduceProbe(JSON.parse(out));
    probes[a.id] = { size: a.size, mtime: a.mtime, data };
    writeJson(probeFile, probes);
    if (cache) { const c = cache.list.find((x) => x.id === a.id); if (c) c.probe = data; }
    return { ok: true, probe: data, cached: false };
  }

  return { list, get, byFile, add, attach, probe, refresh: () => { cache = null; return all().length; }, idOf };
}

/** file name -> the words that made it, from the Studio history. */
function promptsByFile(generationsFile) {
  const by = new Map();
  if (!generationsFile) return by;
  const g = readJson(generationsFile, []);
  for (const r of Array.isArray(g) ? g : g.items || []) for (const m of (r && r.media) || []) if (m && m.filename && r.prompt) by.set(String(m.filename), String(r.prompt));
  return by;
}
/** The name to show for a made file whose own name is only a counter; null keeps the name it has. */
function shownName(file, prompts, ms) {
  if (!COUNTER_NAME.test(path.parse(file).name)) return null;
  return promptTitle(prompts.get(path.basename(file))) || madeTitle(typeOf(file), ms);
}

/** The name people read for an origin. Records keep the old values, which the Library filters compare. */
const ORIGIN_LABELS = { 'Mission Control': 'LimeSauce', NEXORA: 'Character swap' };
const originLabel = (o) => (Object.hasOwn(ORIGIN_LABELS, o) ? ORIGIN_LABELS[o] : o);

module.exports = { MAX_FILES, originLabel, promptsByFile, shownName, createAssets, reduceProbe, idOf, typeOf, fileUrl };
