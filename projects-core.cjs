// Projects (DIRECTIVE-NEXT-EVOLUTION Phase 3.1): a project is one release or idea (a song, an album, a
// fireplace video, a video series, a client shoot). It groups the assets, jobs, drafts, schedule,
// published links and results that belong to it, and reads as ONE timeline from idea to published to
// measured, with one next step.
//
// State: %APPDATA%/CommandCenter/projects.json. Assets, jobs and drafts are stored as small snapshots
// (file path, job id, status) so a project still reads right when a job has left the job store; the
// live job status wins when the job is still there. Recipes attach their job at start and their
// outputs when they finish (attachRecipeJob); a run without a project gets one (ensureFor).
// Nothing here posts, uploads or spends.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { idOf, typeOf, fileUrl } = require('./assets-core.cjs');

const readJson = (f, fb) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return fb; } };
const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); const t = f + '.tmp'; fs.writeFileSync(t, JSON.stringify(v, null, 1)); fs.renameSync(t, f); };
const slash = (p) => String(p || '').replace(/\\/g, '/');
const exists = (f) => { try { return fs.statSync(f).isFile(); } catch { return false; } };

const KINDS = ['song', 'album', 'fireplace', 'faceless', 'clips', 'character', 'client', 'idea'];
const KIND_LABEL = { song: 'Song', album: 'Album', fireplace: 'Fireplace video', faceless: 'Video series', clips: 'Clips', character: 'Character reel', client: 'Client shoot', idea: 'Idea' };
/** Which recipe makes the next thing for a project of this kind. */
const RECIPE_FOR = { song: 'release-song', album: 'release-song', fireplace: 'fireplace-video', faceless: null, clips: 'long-to-shorts', character: 'character-reel', client: 'long-to-shorts', idea: null };
const KIND_OF_RECIPE = { 'release-song': 'song', 'fireplace-video': 'fireplace', 'faceless-breakout': 'faceless', 'long-to-shorts': 'clips', 'character-reel': 'character', 'raw-to-edit': 'clips' };

/**
 * Projects are only made for real runs (the owner's releases), never for test or proof runs: a run flagged
 * proof/test in its input, or any run while CC_PROOF=1 (proof scripts and harnesses), joins a project
 * that already holds it but never creates one.
 */
function isRealRun(input = {}, env = process.env) {
  if (input && (input.proof || input.test)) return false;
  if (String(env.CC_PROOF || '') === '1') return false;
  return true;
}
const STAGES = ['idea', 'making', 'made', 'drafts', 'scheduled', 'published', 'measured'];
const STAGE_LABEL = { idea: 'Idea', making: 'Making', made: 'Made', drafts: 'Drafts', scheduled: 'Scheduled', published: 'Published', measured: 'Measured' };
const ACTIVE = new Set(['queued', 'running', 'waiting', 'waiting-gpu', 'paused']);
/** Readings of what this project published (not of the long video its clips came from). */
const ownResults = (p) => p.results.filter((r) => r.role !== 'source' && !/^Source video: /.test(r.label || ''));

function defaultFfmpeg() {
  try { return path.join(require('./paths.cjs').FFMPEG_DIR, 'ffmpeg.exe'); } catch { return null; }
}

/** Refs that identify the same release across tools (so an offer finds the project its video belongs to). */
function refsForRecipe(recipe, input = {}) {
  const r = [];
  if (input.oneshotId) r.push('oneshot:' + input.oneshotId);
  if (input.song) r.push('file:' + slash(input.song).toLowerCase());
  if (input.video) r.push(/^https?:/i.test(input.video) ? 'url:' + ytId(input.video) : 'file:' + slash(input.video).toLowerCase());
  if (input.outlier) r.push('outlier:' + input.outlier);
  return r;
}
/** YouTube video id from a link, else the link itself (lowercased, no query). */
function ytId(u) {
  const s = String(u || '');
  const m = s.match(/(?:youtu\.be\/|v=|\/shorts\/|\/embed\/)([A-Za-z0-9_-]{11})/);
  return m ? m[1] : s.toLowerCase().replace(/[?#].*$/, '');
}

function newId(now) { return 'pr-' + now().toString(36) + crypto.randomBytes(2).toString('hex'); }

function createProjects({ dataDir, core = null, now = () => Date.now(), postJobs = null, ffmpeg = defaultFfmpeg(), fetchImpl = globalThis.fetch } = {}) {
  const file = path.join(dataDir, 'projects.json');
  const load = () => { const d = readJson(file, null); return d && Array.isArray(d.projects) ? d : { v: 1, projects: [] }; };
  const save = (d) => writeJson(file, d);
  const iso = () => new Date(now()).toISOString();
  const listeners = new Set();
  const changed = () => { for (const fn of listeners) { try { fn(); } catch { /* ignore */ } } };

  function blank({ title, kind = 'idea', refs = [], note = '' }) {
    const k = KINDS.includes(kind) ? kind : 'idea';
    return { id: newId(now), title: String(title || KIND_LABEL[k]).trim().slice(0, 120), kind: k, createdAt: iso(), updatedAt: iso(), refs: [...new Set(refs.map(String))], note: String(note || '').slice(0, 400), assets: [], jobs: [], drafts: [], schedule: [], links: [], results: [] };
  }
  function create(o = {}) {
    if (!String(o.title || '').trim()) return { ok: false, error: 'Give the project a name.' };
    const d = load(); const p = blank(o); if (o.createdAt) p.createdAt = o.createdAt;
    d.projects.unshift(p); save(d); changed();
    return { ok: true, project: p };
  }
  const findIn = (d, id) => d.projects.find((p) => p.id === id) || null;
  function findByRef(ref) { const r = String(ref); return load().projects.find((p) => p.refs.includes(r)) || null; }
  /** The project that holds any of these refs, or a new one. */
  function ensureFor({ title, kind, refs = [], projectId = null } = {}) {
    if (projectId) { const p = findIn(load(), projectId); if (p) return { ok: true, project: p, created: false }; }
    for (const r of refs) { const p = findByRef(r); if (p) return { ok: true, project: p, created: false }; }
    const c = create({ title, kind, refs });
    return c.ok ? { ...c, created: true } : c;
  }

  const upsert = (list, item, key) => { const i = list.findIndex((x) => x[key] === item[key]); if (i >= 0) list[i] = { ...list[i], ...item }; else list.push(item); };
  /** Attach facts to a project. Every list is de-duplicated (files by path, jobs by id, links by URL). */
  function attach(id, patch = {}) {
    const d = load(); const p = findIn(d, id);
    if (!p) return { ok: false, error: 'No such project.' };
    for (const a of [].concat(patch.assets || [])) {
      const f = slash(typeof a === 'string' ? a : a.file); if (!f || !typeOf(f)) continue;
      // A file that is here already keeps its name and kind unless new ones are given. (A bare path is a string, and strings have an "at" of their own.)
      const had = p.assets.find((x) => x.id === idOf(f)) || {};
      upsert(p.assets, { id: idOf(f), file: f, type: typeOf(f), kind: (a && a.kind) || had.kind || typeOf(f), title: (a && a.title) || had.title || path.basename(f).replace(/\.[^.]+$/, ''), at: (typeof a === 'object' && a.at) || had.at || mtimeIso(f) || iso(), ...(a && a.role ? { role: a.role } : {}) }, 'id');
    }
    for (const j of [].concat(patch.jobs || [])) if (j && j.id) { upsert(p.jobs, { id: j.id, kind: j.kind || '', title: j.title || j.id, status: j.status || 'queued', at: j.at || iso(), ...(j.endedAt ? { endedAt: j.endedAt } : {}), ...(j.error ? { error: String(j.error).slice(0, 200) } : {}) }, 'id'); p.refs = [...new Set([...p.refs, 'job:' + j.id])]; }
    for (const x of [].concat(patch.drafts || [])) if (x && x.postJobId) upsert(p.drafts, { postJobId: x.postJobId, file: slash(x.file || ''), status: x.status || 'review', versions: x.versions || 0, at: x.at || iso() }, 'postJobId');
    for (const s of [].concat(patch.schedule || [])) if (s && s.at) upsert(p.schedule, { key: `${s.account}|${s.platform}|${s.at}`, account: s.account || '', platform: s.platform || '', at: s.at, file: slash(s.file || '') }, 'key');
    for (const l of [].concat(patch.links || [])) if (l && l.url) { upsert(p.links, { url: l.url, label: l.label || l.url, platform: l.platform || (/youtu/i.test(l.url) ? 'YouTube' : ''), at: l.at || iso(), videoId: l.videoId || (/youtu/i.test(l.url) ? ytId(l.url) : null) }, 'url'); if (/youtu/i.test(l.url)) p.refs = [...new Set([...p.refs, 'yt:' + ytId(l.url)])]; }
    for (const r of [].concat(patch.results || [])) if (r && r.ref) upsert(p.results, { ...r, key: `${r.source || 'result'}|${r.ref}|${String(r.at || '').slice(0, 10)}` }, 'key');
    if (patch.refs) p.refs = [...new Set([...p.refs, ...[].concat(patch.refs).map(String)])];
    if (patch.title) p.title = String(patch.title).slice(0, 120);
    if (patch.note != null) p.note = String(patch.note).slice(0, 400);
    p.updatedAt = iso(); save(d); changed();
    return { ok: true, project: p };
  }
  function mtimeIso(f) { try { return new Date(fs.statSync(f).mtimeMs).toISOString(); } catch { return null; } }
  function remove(id) { const d = load(); const n = d.projects.length; d.projects = d.projects.filter((p) => p.id !== id); if (d.projects.length === n) return { ok: false, error: 'No such project.' }; save(d); changed(); return { ok: true }; }

  // ---------- reading: live status, stage, timeline, next step ----------
  function liveJobs(p) {
    let live = [];
    try { live = core ? core.list({ limit: 400 }) : []; } catch { live = []; }
    const byId = new Map(live.map((j) => [j.id, j]));
    // A run of a tool that was taken out cannot continue or be retried, so an unfinished one counts as cancelled.
    const { RETIRED_KINDS } = require('./jobs-core.cjs');
    const gone = (j) => RETIRED_KINDS.has(j.kind) || RETIRED_KINDS.has(String(j.id).replace(/:[^:]*$/, ''));
    return p.jobs.map((j) => { if (gone(j)) return j.status === 'done' ? j : { ...j, status: 'cancelled' }; const l = byId.get(j.id); return l ? { ...j, status: l.status, title: l.title || j.title, at: l.createdAt || j.at, endedAt: ['done', 'error', 'cancelled'].includes(l.status) ? l.updatedAt : null, error: l.error || null, step: (l.steps || []).find((s) => s.state === 'running' || s.state === 'error')?.label || null, live: true } : { ...j, live: false }; });
  }
  function liveDrafts(p) {
    let jobs = [];
    try { jobs = postJobs ? postJobs() || [] : []; } catch { jobs = []; }
    const byId = new Map(jobs.map((j) => [j.id, j]));
    return p.drafts.map((x) => { const l = byId.get(x.postJobId); if (!l) return x; const vs = l.versions || []; return { ...x, status: l.status, versions: vs.length, scheduled: vs.filter((v) => v.state === 'scheduled').length, published: vs.filter((v) => v.state === 'published').length }; });
  }
  function stageOf(p, jobs = p.jobs, drafts = p.drafts) {
    if (ownResults(p).length) return 'measured';
    if (p.links.length || drafts.some((x) => x.published)) return 'published';
    if (p.schedule.length || drafts.some((x) => x.scheduled)) return 'scheduled';
    if (drafts.length) return 'drafts';
    if (jobs.some((j) => ACTIVE.has(j.status))) return 'making';
    if (p.assets.length) return 'made';
    if (jobs.length) return 'making';
    return 'idea';
  }
  /** One timeline, oldest first: idea -> jobs -> what was made -> drafts -> schedule -> published -> measured. */
  function timeline(p, jobs, drafts) {
    const t = [{ at: p.createdAt, stage: 'idea', label: `${KIND_LABEL[p.kind]}: ${p.title}` }];
    for (const j of jobs) {
      t.push({ at: j.at, stage: 'making', label: `Started ${j.title}`, jobId: j.id });
      if (j.status === 'done') t.push({ at: j.endedAt || j.at, stage: 'made', label: `Finished ${j.title}`, jobId: j.id });
      else if (j.status === 'error' || j.status === 'interrupted') t.push({ at: j.endedAt || j.at, stage: 'making', label: `Stopped${j.step ? ' at ' + j.step : ''}${j.error ? ': ' + j.error : ''}`, jobId: j.id, bad: true });
      else if (ACTIVE.has(j.status)) t.push({ at: j.at, stage: 'making', label: j.step ? `Running: ${j.step}` : 'Running', jobId: j.id, live: true });
    }
    // What was made: one line per kind of output (3 teasers, 1 fireplace video), with the files.
    const byKind = new Map();
    for (const a of p.assets) { const k = a.kind || a.type; if (!byKind.has(k)) byKind.set(k, []); byKind.get(k).push(a); }
    for (const [k, list] of byKind) {
      const at = list.map((a) => a.at).sort().slice(-1)[0];
      t.push({ at, stage: 'made', label: `${list.length} ${plural(k, list.length)}`, assets: list.map((a) => a.id) });
    }
    if (drafts.length) {
      const n = drafts.reduce((s, x) => s + (Number(x.versions) || 0), 0);
      const waiting = drafts.filter((x) => x.status === 'review').length;
      const proof = drafts.filter((x) => x.status === 'proof').length;
      t.push({ at: drafts.map((x) => x.at).sort().slice(-1)[0], stage: 'drafts', label: `${n || drafts.length} post drafts${waiting ? `, ${waiting} ${waiting === 1 ? 'file waits' : 'files wait'} for your OK` : ''}${proof ? ' (made in a test run, not in Schedule post)' : ''}`, page: waiting ? 'post' : null });
    }
    for (const s of p.schedule) t.push({ at: s.at, stage: 'scheduled', label: `Scheduled on ${s.platform || s.account}` });
    // Results: the newest reading per published thing, shown on its published line (one line per video).
    const latest = new Map();
    for (const r of p.results) { const cur = latest.get(r.ref); if (!cur || String(r.at) > String(cur.at)) latest.set(r.ref, r); }
    for (const l of p.links) {
      const ref = l.videoId ? 'yt:' + l.videoId : null; const r = ref && latest.get(ref);
      if (r) latest.delete(ref);
      t.push({ at: l.at, stage: r ? 'measured' : 'published', label: `Published: ${l.label}${r ? '. ' + resultLine({ ...r, label: 'Now' }).replace(/^Now: /, 'Now ') : ''}`, url: l.url, ...(r ? { ref, measuredAt: r.at } : {}) });
    }
    for (const r of latest.values()) t.push({ at: r.at, stage: 'measured', label: resultLine(r), url: r.url || null, ref: r.ref });
    return t.filter((x) => x.at).sort((a, b) => String(a.at).localeCompare(String(b.at)));
  }
  /** The one primary action on the project page. */
  function nextStep(p, jobs, drafts) {
    const recipe = RECIPE_FOR[p.kind];
    const running = jobs.find((j) => ACTIVE.has(j.status));
    if (running) return { label: 'Watch it run', kind: 'page', page: 'activity', why: running.step ? `Running: ${running.step}` : 'A job is running.' };
    const failed = jobs.find((j) => j.status === 'error' || j.status === 'interrupted');
    if (failed && !jobs.some((j) => j.status === 'done' && String(j.at) > String(failed.at))) return { label: 'Retry the stopped step', kind: 'page', page: 'needs', why: failed.error || 'A step stopped.' };
    if (drafts.some((x) => x.status === 'review')) return { label: 'Review drafts', kind: 'page', page: 'post', why: 'Drafts wait for your OK. Nothing posts without it.' };
    if (p.links.length && !ownResults(p).length) return { label: 'Measure results', kind: 'measure', why: 'Read views and comments for what was published.' };
    // Drafts exist but nothing is published yet: The owner uploads or approves himself, then the link brings results back.
    if (drafts.length && !p.links.length && !ownResults(p).length) return { label: 'Add the published link', kind: 'link', why: 'Post or upload it yourself, then paste the link so views and comments come back here.' };
    const input = { projectId: p.id };
    const fp = p.refs.find((r) => r.startsWith('oneshot:'));
    const song = p.assets.find((a) => a.type === 'audio');
    // The source of a Clips project: a long video it came from, else a plain video the owner added from the library.
    const long = p.assets.find((a) => a.kind === 'long video') || p.assets.find((a) => a.kind === 'video' && a.type === 'video' && exists(a.file)) || null;
    const link = p.refs.find((r) => r.startsWith('url:'));
    const image = p.assets.find((a) => a.type === 'image' && !a.missing && exists(a.file));
    if (p.kind === 'character' && !drafts.length && !ownResults(p).length) return { label: 'Run next step', kind: 'recipe', recipe, input: { ...input, character: p.title, ...(p.note ? { backstory: p.note } : {}), ...(image ? { image: image.file } : {}) }, why: 'Type the lines, tick that the face is fictional, then the reel is made, cut in the Editor and exported.' };
    if (p.kind === 'fireplace' && fp && !drafts.length) return { label: 'Run next step', kind: 'recipe', recipe, input: { ...input, oneshotId: fp.slice(8) }, why: 'Cards and the release package (title, description, thumbnails) from this video.' };
    if ((p.kind === 'song' || p.kind === 'album') && song && !drafts.length) return { label: 'Run next step', kind: 'recipe', recipe, input: { ...input, song: song.file, title: p.title }, why: 'Lyric video, clips, package and post drafts for this song.' };
    if (p.kind === 'clips' && (long || link) && !drafts.length) return { label: 'Run next step', kind: 'recipe', recipe, input: { ...input, video: long ? long.file : 'https://youtu.be/' + link.slice(4) }, why: 'Find the best moments, edit them and write drafts.' };
    if (ownResults(p).length) return recipe ? { label: 'Make the next one', kind: 'recipe', recipe, input: {}, why: 'Start the next release with what worked here.' } : { label: 'Open results', kind: 'page', page: 'studioiq', why: '' };
    if (recipe) return { label: 'Run next step', kind: 'recipe', recipe, input, why: 'Start the recipe for this project.' };
    return { label: 'Open Home chat', kind: 'page', page: 'home', why: 'Ask what to make for this idea.' };
  }
  function view(p) {
    const jobs = liveJobs(p); const drafts = liveDrafts(p);
    const assets = p.assets.map((a) => ({ ...a, url: fileUrl(a.file), missing: !exists(a.file) }));
    const stage = stageOf(p, jobs, drafts);
    return { ...p, assets, jobs, drafts, stage, stageLabel: STAGE_LABEL[stage], kindLabel: KIND_LABEL[p.kind], timeline: timeline(p, jobs, drafts), next: nextStep(p, jobs, drafts), cover: cover(assets, p) };
  }
  // Every project card has a thumbnail. Order: the hero asset (a thumbnail image), the newest image or
  // video output (a video gives its first frame as a cached JPG), clips the project's Clips jobs still
  // have on disk (following a re-make), then the YouTube thumbnail of what it published or came from,
  // cached locally in yt-cache/thumbs (never hotlinked). Missing files are skipped.
  const coverDir = path.join(dataDir, 'project-covers');
  const ytThumb = (id) => path.join(dataDir, 'yt-cache', 'thumbs', id + '.jpg');
  function firstFrame(file) {
    let st; try { st = fs.statSync(file); } catch { return null; }
    const out = path.join(coverDir, crypto.createHash('sha1').update(slash(file).toLowerCase() + '|' + st.size + '|' + Math.round(st.mtimeMs)).digest('hex').slice(0, 16) + '.jpg');
    if (exists(out)) return out;
    if (!ffmpeg || !exists(ffmpeg)) return null;
    try {
      fs.mkdirSync(coverDir, { recursive: true });
      require('node:child_process').execFileSync(ffmpeg, ['-v', 'error', '-y', '-ss', '0', '-i', file, '-frames:v', '1', '-vf', "scale='min(720,iw)':-2", '-q:v', '4', out], { windowsHide: true, timeout: 20000 });
      return exists(out) ? out : null;
    } catch { return null; }
  }
  function clipsJobFiles(p) {
    const ids = p.refs.filter((r) => r.startsWith('clips:')).map((r) => r.slice(6));
    if (!ids.length) return [];
    const doc = readJson(path.join(dataDir, 'clips-jobs.json'), {}); const all = Array.isArray(doc.jobs) ? doc.jobs : Array.isArray(doc) ? doc : Object.values(doc.jobs || {});
    const byId = new Map(all.map((j) => [j && j.id, j]));
    const out = [];
    for (let id of ids) {
      for (let hop = 0; hop < 4 && byId.get(id) && byId.get(id).remadeAs; hop++) id = byId.get(id).remadeAs;
      for (const c of ((byId.get(id) || {}).clips || [])) { const fl = c && (c.video || c.file || c.path); if (fl && exists(fl)) out.push(fl); }
    }
    return out;
  }
  function ytIds(p) {
    const links = p.links.slice().sort((a, b) => String(b.at).localeCompare(String(a.at))).map((l) => l.videoId).filter(Boolean);
    return [...links, ...p.refs.filter((r) => r.startsWith('url:') || r.startsWith('yt:')).map((r) => r.replace(/^(url|yt):/, ''))].filter((id) => /^[\w-]{11}$/.test(id));
  }
  function cover(assets, p = null) {
    const ok = assets.filter((a) => !a.missing);
    const newest = ok.slice().sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
    const hero = ok.find((a) => a.type === 'image' && /thumb/i.test(a.file));
    const pick = hero || newest.find((a) => a.type === 'image' || a.type === 'video');
    if (pick && pick.type === 'image') return { url: pick.url, type: 'image', from: hero ? 'hero' : 'output' };
    const video = pick ? pick.file : p ? clipsJobFiles(p)[0] : null;
    if (video) { const jpg = firstFrame(video); return jpg ? { url: fileUrl(jpg), type: 'image', from: 'first frame', video: fileUrl(video) } : { url: fileUrl(video), type: 'video', from: 'output' }; }
    for (const id of p ? ytIds(p) : []) if (exists(ytThumb(id))) return { url: fileUrl(ytThumb(id)), type: 'image', from: 'youtube' };
    return null;
  }
  /** Fetch the missing YouTube thumbnails and first frames once, so the next list() has every cover. */
  async function ensureCovers() {
    const done = [];
    for (const p of load().projects) {
      const v = view(p);
      if (v.cover) continue;
      for (const id of ytIds(p).slice(0, 3)) {
        if (exists(ytThumb(id))) break;
        try {
          const r = await fetchImpl(`https://i.ytimg.com/vi/${id}/hqdefault.jpg`, { signal: AbortSignal.timeout(15000) });
          if (!r.ok) continue;
          const buf = Buffer.from(await r.arrayBuffer());
          if (buf.length < 2000) continue;
          fs.mkdirSync(path.dirname(ytThumb(id)), { recursive: true }); fs.writeFileSync(ytThumb(id), buf); done.push(id); break;
        } catch { /* offline: the card keeps its title tile */ }
      }
    }
    return { ok: true, fetched: done };
  }
  function list({ limit = 60 } = {}) {
    return load().projects.slice().sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))).slice(0, limit).map((p) => {
      const v = view(p);
      return { id: v.id, title: v.title, kind: v.kind, kindLabel: v.kindLabel, stage: v.stage, stageLabel: v.stageLabel, updatedAt: v.updatedAt, next: v.next, cover: v.cover, counts: { assets: v.assets.length, jobs: v.jobs.length, drafts: v.drafts.length, links: v.links.length, results: v.results.length } };
    });
  }
  const get = (id) => { const p = findIn(load(), String(id || '')); return p ? view(p) : null; };

  // ---------- recipes ----------
  /** At recipe start: the given project, the project that already holds this input, or a new one. */
  function forRecipeStart({ recipe, input = {}, jobId, title, projectId = null, env = process.env }) {
    const refs = refsForRecipe(recipe, input);
    if (!isRealRun(input, env)) {
      // A test or proof run: join a project that already holds it, never make a new one.
      const held = (projectId && findIn(load(), projectId)) || refs.map(findByRef).find(Boolean);
      if (!held) return { ok: false, skipped: true, error: 'Test run: no project made.' };
    }
    const e = ensureFor({ projectId, refs, title: projectTitle(recipe, input, title), kind: KIND_OF_RECIPE[recipe] || 'idea' });
    if (!e.ok) return e;
    const extra = { jobs: [{ id: jobId, kind: 'recipe:' + recipe, title: title || recipe, status: 'queued' }], refs: refsForRecipe(recipe, input) };
    if (input.song) extra.assets = [{ file: input.song, kind: 'song', role: 'source' }];
    if (input.video && !/^https?:/i.test(input.video)) extra.assets = [{ file: input.video, kind: 'long video', role: 'source' }];
    const a = attach(e.project.id, extra);
    return { ok: true, project: a.project, created: e.created };
  }
  /** When a recipe job finishes: its outputs, drafts and package join the project (once). */
  function attachRecipeJob(job, run = {}) {
    const p = findByRef('job:' + job.id) || (run.projectId && findIn(load(), run.projectId));
    if (!p) return { ok: false, error: 'No project for this job.' };
    const patch = { jobs: [{ id: job.id, kind: job.kind, title: job.title, status: job.status, at: job.createdAt, endedAt: job.updatedAt, error: job.error || null }] };
    const rev = job.result && job.result.review;
    if (job.status === 'done' && rev) {
      patch.assets = (rev.items || []).filter((it) => it && it.file && exists(it.file)).map((it) => ({ file: it.file, kind: it.kind || kindOfFile(it.file), title: it.title || null }));
      const pk = rev.package || {};
      for (const f of [pk.thumbnail, ...(pk.thumbnails || [])].filter((x) => typeof x === 'string' && exists(x))) patch.assets.push({ file: f, kind: 'thumbnail' });
      const ids = run.postJobIds || {};
      patch.drafts = Object.entries(ids).map(([file, postJobId]) => ({ postJobId, file, status: 'review' }));
      for (const x of rev.drafts || []) if (x && x.id) patch.drafts.push({ postJobId: x.id, status: x.status || 'review', versions: x.versions || 0 });
    }
    return attach(p.id, patch);
  }
  /** Keep project job snapshots in step with jobs-core (status, and outputs when a recipe finishes). */
  function watch(coreRef = core, runs = () => ({})) {
    if (!coreRef || !coreRef.onChange) return () => {};
    const seen = new Map();
    const tick = () => {
      let jobs = []; try { jobs = coreRef.list({ limit: 200 }); } catch { return; }
      const d = load(); const refs = new Set(d.projects.flatMap((p) => p.refs));
      for (const j of jobs) {
        if (!refs.has('job:' + j.id)) continue;
        if (seen.get(j.id) === j.status) continue;
        seen.set(j.id, j.status);
        try { attachRecipeJob(j, (runs() || {})[j.id] || {}); } catch { /* never break the job engine */ }
      }
    };
    tick();
    return coreRef.onChange(tick);
  }

  return { create, get, list, attach, remove, ensureFor, findByRef, forRecipeStart, attachRecipeJob, watch, ensureCovers, file, onChange: (fn) => { listeners.add(fn); return () => listeners.delete(fn); }, _raw: load };
}

function projectTitle(recipe, input, title) {
  if (input.title && recipe === 'release-song') return `${input.artist ? input.artist + ' - ' : ''}${input.title}`;
  if (title) return String(title).replace(/^[^:]+:\s*/, '');
  return recipe;
}
function kindOfFile(f) { const s = slash(f).toLowerCase(); return /teaser/.test(s) ? 'teaser' : /thumb/.test(s) ? 'thumbnail' : /lyric/.test(s) ? 'lyric video' : /clip/.test(s) ? 'clip' : typeOf(f) || 'file'; }
const PLURALS = { 'fireplace video': 'fireplace videos', 'long video': 'long videos', 'lyric video': 'lyric videos' };
function plural(k, n) { return n === 1 ? k : PLURALS[k] || (k.endsWith('s') ? k : k + 's'); }
function resultLine(r) {
  const bits = [];
  if (r.views != null) bits.push(`${Number(r.views).toLocaleString('en-US')} views`);
  if (r.viewsPerDay != null) bits.push(`${Number(r.viewsPerDay).toLocaleString('en-US', { maximumFractionDigits: 1 })} a day`);
  if (r.comments) bits.push(`${r.comments} comments`);
  if (r.score != null && r.scoreLabel) bits.push(`${r.scoreLabel} ${r.score}`);
  return `${r.label || 'Result'}: ${bits.join(', ') || 'measured'}`;
}

module.exports = { createProjects, refsForRecipe, isRealRun, ytId, KINDS, KIND_LABEL, RECIPE_FOR, KIND_OF_RECIPE, STAGES, STAGE_LABEL, resultLine };
