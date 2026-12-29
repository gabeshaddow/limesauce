'use strict';
// Post Studio main-process runtime + IPC (cc:post:*). One click: content -> understand -> per-account
// per-platform versions (render) -> captions (local 27B) -> schedule -> review. Jobs persist in
// <dataDir>/post-jobs.json, survive restarts (unfinished steps resume), and stop only on Cancel.
// Publishing: the ONLY path that schedules anything is the approve handler, which issues a one-time
// approval token and hands it to postiz-client.schedule. Drafts go through createDrafts. Nothing else
// in Mission Control can publish.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createPostAccounts } = require('./post-accounts.cjs');
const { planVersions, classifyContent, duplicateWarnings, createVariantRunner } = require('./post-variants.cjs');
const { createCaptioner, varietyReport, fitCaption, scoreCaption } = require('./post-captions.cjs');
const schedule = require('./post-schedule.cjs');
const { createPostizClient, createApprovals, postIds } = require('./postiz-client.cjs');
const { PLATFORMS } = require('./post-platforms.cjs');

const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); const t = f + '.tmp'; fs.writeFileSync(t, JSON.stringify(v, null, 1)); fs.renameSync(t, f); };
const fileUrl = (p) => p ? 'file:///' + String(p).replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/').replace(/^([A-Za-z])%3A/, '$1:') : null;
const STEPS = ['understand', 'render', 'captions', 'schedule'];

/**
 * Origin of a file in ComfyUI output, by filename prefix. The app's engines all write there
 * (Studio renders, effects runs, character swaps, Xport, Fireplace, Faceless, music models), so the
 * Post picker offers the whole top level; unknown prefixes are Creative Studio runs.
 */
const comfyOriginOf = (n) => {
  if (/^Nexora/i.test(n) || /^ripple/i.test(n)) return 'NEXORA';
  if (/^XPORT/i.test(n)) return 'Xport';
  if (/^fireplace/i.test(n)) return 'Fireplace';
  if (/^MusicStudio_/i.test(n) || /^YuE/i.test(n)) return 'Music';
  return 'Creative Studio';
};
const { promptsByFile, shownName } = require('./assets-core.cjs');
const POST_MEDIA = /\.(mp4|mov|webm|m4v|png|jpe?g|webp)$/i;

/** Finished outputs Mission Control knows about (newest first). */
function listSources({ dataDir, comfyOutput, downloadsDir, generationsFile = null, limit = 60 }) {
  const out = [];
  const prompts = promptsByFile(generationsFile);
  const jobs = readJson(path.join(dataDir, 'clips-jobs.json'), []);
  for (const j of (Array.isArray(jobs) ? jobs : jobs.jobs || [])) for (const c of j.clips || []) {
    if (c.file && fs.existsSync(c.file)) out.push({ id: 'clip:' + j.id + ':' + c.index, kind: 'clip', origin: 'Clips', file: c.file, title: c.title || '', hook: c.hook || '', why: c.why || '', score: c.score, at: j.finishedAt || j.updatedAt || j.createdAt || null, source: (j.input && (j.input.url || j.input.file)) || '' });
  }
  const runs = readJson(path.join(dataDir, 'fireplace-runs.json'), []);
  for (const r of (Array.isArray(runs) ? runs : runs.runs || [])) {
    const f = r.video || r.output || r.file;
    if (f && fs.existsSync(f)) out.push({ id: 'fireplace:' + (r.id || path.basename(f)), kind: 'fireplace', origin: 'Fireplace', file: f, title: r.title || '', hook: r.title || '', at: r.at || null, packageDir: r.folder || null });
  }
  // Lyric videos made with the older Quick reel page (its list is still read, nothing writes it any more).
  const lyricRenders = readJson(path.join(dataDir, 'lyrics-renders.json'), []);
  for (const r of (Array.isArray(lyricRenders) ? lyricRenders : [])) {
    if (r.out && fs.existsSync(r.out)) out.push({ id: 'lyrics:' + (r.jobId || r.id) + ':' + path.basename(r.out), kind: 'lyrics', origin: 'Lyrics', file: r.out, title: (r.artist ? r.artist + ', ' : '') + (r.name || path.basename(r.out).replace(/\.[^.]+$/, '')), hook: r.template || '', at: r.created || null });
  }
  const scan = (dir, re, kind, origin) => {
    const ok = re === null ? (n) => POST_MEDIA.test(n) : (n) => re.test(n);
    let names = [];
    try { names = fs.readdirSync(dir).filter(ok); } catch { return; }
    const items = names.map(n => { const f = path.join(dir, n); let st; try { st = fs.statSync(f); } catch { return null; } return { f, n, t: st.mtimeMs }; }).filter(Boolean).sort((a, b) => b.t - a.t).slice(0, 40);
    for (const x of items) out.push({ id: kind + ':' + x.n, kind: /\.(png|jpe?g|webp)$/i.test(x.n) ? 'image' : kind, origin: typeof origin === 'function' ? origin(x.n) : origin, file: x.f, title: shownName(x.f, prompts, x.t) || x.n.replace(/\.[^.]+$/, '').replace(/_/g, ' '), hook: '', at: new Date(x.t).toISOString() });
  };
  if (comfyOutput) scan(comfyOutput, null, 'studio', comfyOriginOf);
  if (comfyOutput) scan(path.join(comfyOutput, 'Faceless'), null, 'faceless-comfy', 'Faceless');
  if (downloadsDir) scan(downloadsDir, /\.(mp4|mov|png|jpe?g)$/i, 'download', 'Downloads');
  return out.map(s => ({ ...s, url: fileUrl(s.file) })).slice(0, limit);
}

function vaultLogLines(versions, kind, when = new Date()) {
  return versions.map(v => `- ${when.toISOString().slice(0, 16).replace('T', ' ')} ${kind}: ${v.account} on ${v.platformLabel}, ${v.schedule ? 'for ' + v.schedule.local : ''}${v.postizIds && v.postizIds.length ? ', Postiz ' + v.postizIds.join(' ') : ''}. "${String(v.caption || '').split('\n')[0].slice(0, 90)}"`);
}

function createPostStudio(deps) {
  const { dataDir, ffmpegDir, fontFile, hermesEnv, serverJson, vaultRoot = null, chat = null, vision = null, fetchImpl, push = () => {}, now = () => Date.now(), postizBase } = deps;
  const jobsFile = path.join(dataDir, 'post-jobs.json');
  const logFile = path.join(dataDir, 'post-log.json');
  const outRoot = deps.outRoot || path.join(dataDir, 'post-studio');
  const accounts = createPostAccounts({ dataDir, styles: deps.styles || null, ...(deps.accountsSeed ? { seed: deps.accountsSeed } : {}) });
  /** The saved time zone; one that does not exist (a typing mistake in the file) falls back to this PC's. */
  const savedTz = () => { const tz = accounts.tz(); try { Intl.DateTimeFormat('en-US', { timeZone: tz }); return tz; } catch { return undefined; } };
  const approvals = deps.approvals || createApprovals();
  const postiz = deps.postiz || createPostizClient({ baseUrl: postizBase, envFile: hermesEnv, savedKey: deps.postizKey, fetchImpl, approvals });
  const runner = deps.runner || createVariantRunner({ ffmpeg: path.join(ffmpegDir, 'ffmpeg.exe'), ffprobe: path.join(ffmpegDir, 'ffprobe.exe'), fontFile, scratchDir: path.join(outRoot, '_scratch') });
  const captioner = createCaptioner({ chat, log: (m) => deps.log && deps.log(m) });
  // Key frames come from the one thumbnail service (media-thumbs.cjs). The app passes its shared one; on its own
  // this makes one that runs ffmpeg the way the rest of Post does.
  const thumbs = deps.thumbs || require('./media-thumbs.cjs').createMediaThumbs({ ffmpeg: path.join(ffmpegDir, 'ffmpeg.exe'), cacheDir: path.join(outRoot, '_thumbs'), run: (bin, args, { timeoutMs } = {}) => require('./clips-post.cjs').run(bin, args, { timeoutMs }).then((r) => r.code === 0) });

  let jobs = readJson(jobsFile, { v: 1, jobs: [] }).jobs || [];
  const live = new Map(); // id -> { cancel: bool }
  const save = () => writeJson(jobsFile, { v: 1, jobs: jobs.slice(-40) });
  const find = (id) => jobs.find(j => j.id === id);
  const summary = (j) => ({ id: j.id, status: j.status, step: j.step, title: j.content.title, origin: j.content.origin, createdAt: j.createdAt, versions: (j.versions || []).length, approved: (j.versions || []).filter(v => v.state === 'scheduled').length, drafts: (j.versions || []).filter(v => v.state === 'draft').length, scheduled: (j.versions || []).filter(v => v.state === 'scheduled' && v.schedule && v.schedule.at).map(v => ({ at: v.schedule.at, platformLabel: v.platformLabel })), error: j.error || null });
  const changed = (j) => { save(); push({ jobs: jobs.map(summary), job: j ? publicJob(j) : null }); };
  const sending = new Set(); // "jobId|versionId" on its way to Postiz right now, so nothing goes out twice
  const publicJob = (j) => ({ ...j, versions: (j.versions || []).map(v => ({ ...v, ...(sending.has(j.id + '|' + v.id) ? { sending: true } : {}), url: fileUrl(v.output), thumbnailUrl: fileUrl(v.thumbnail), urls: (v.files || [v.output]).filter(Boolean).map(fileUrl) })), content: { ...j.content, url: fileUrl(j.content.file) } });

  async function understand(j, ctl) {
    const c = j.content;
    const pr = await runner.probe(c.file);
    Object.assign(c, { w: pr.w, h: pr.h, duration: pr.duration || 0, hasAudio: pr.hasAudio, isImage: /\.(png|jpe?g|webp)$/i.test(c.file) });
    const cls = classifyContent(c);
    c.contentType = c.contentType || cls.type;
    c.hook = c.hook || cls.hook;
    // Key frames for the review screen and the vision description.
    const framesDir = path.join(outRoot, j.id, 'frames');
    fs.mkdirSync(framesDir, { recursive: true });
    c.frames = c.frames || [];
    if (!c.frames.length && !c.isImage) {
      for (const f of [0.2, 0.5, 0.8]) {
        const r = await thumbs.still(c.file, { kind: 'video', at: Math.max(0, c.duration * f), width: 540, upscale: true, q: 3, dir: framesDir });
        if (r.ok) c.frames.push({ at: Math.round(c.duration * f * 10) / 10, file: r.file });
      }
    }
    if (vision && !c.visionDone) {
      for (const fr of c.frames) {
        if (ctl.cancel) return;
        const r = await vision.describe(fr.file, { onWait: (s) => { j.status = 'waiting-gpu'; j.step = 'Waiting for GPU to describe frames'; changed(j); }, cancelled: () => ctl.cancel });
        j.status = 'running';
        fr.description = r.ok ? r.text : null;
        if (!r.ok) { j.notes = [...(j.notes || []), r.error]; break; }
      }
      c.visionDone = true;
      c.summary = c.frames.map(f => f.description).filter(Boolean).join(' ').slice(0, 600);
    }
  }

  async function runJob(j) {
    const ctl = { cancel: false };
    live.set(j.id, ctl);
    j.status = 'running'; j.error = null; changed(j);
    try {
      const accs = j.accountIds.map(id => accounts.resolved(id)).filter(Boolean);
      const byId = Object.fromEntries(accs.map(a => [a.id, a]));
      if (!j.done.understand) { j.step = 'Understanding the content'; changed(j); await understand(j, ctl); if (ctl.cancel) throw new Error('Stopped.'); j.done.understand = true; changed(j); }
      if (!j.versions || !j.versions.length) {
        const plan = planVersions(j.content, accs, { outDir: path.join(outRoot, j.id), only: j.only || null, aiVisuals: !!j.content.aiVisuals });
        j.versions = plan.versions.map(v => ({ ...v, state: 'planned', selected: true, title: j.content.title || v.hook }));
        changed(j);
      }
      if (!j.done.render) {
        let i = 0;
        for (const v of j.versions) {
          i++;
          if (ctl.cancel) throw new Error('Stopped.');
          if (v.rendered && v.output && fs.existsSync(v.output)) continue;
          j.step = `Making version ${i} of ${j.versions.length}: ${v.account} ${v.platformLabel}`; changed(j);
          const r = await runner.render(j.content.file, v);
          Object.assign(v, { probe: r.probe, phash: r.phash, files: r.files, output: r.output, rendered: true, state: 'rendered' });
          changed(j);
        }
        j.done.render = true;
      }
      if (!j.done.captions) {
        j.step = 'Writing captions with the local model'; changed(j);
        const credits = (j.content.credits || []);
        const r = await captioner.write({ versions: j.versions, accountsById: byId, content: j.content, keywords: j.keywords || [], credits });
        j.captionSource = r.source; j.variety = r.variety;
        j.done.captions = true; changed(j);
      }
      if (!j.done.schedule) {
        j.step = 'Suggesting times'; changed(j);
        const existing = (readJson(logFile, { posts: [] }).posts || []).filter(p => p.at).map(p => ({ platform: p.platform, at: p.at }));
        const r = schedule.plan(j.versions, byId, { now: now(), tz: savedTz(), existing, lastFireplaceAt: deps.lastFireplaceAt ? deps.lastFireplaceAt() : null });
        j.scheduleWarnings = r.warnings;
        j.done.schedule = true;
      }
      j.duplicates = duplicateWarnings(j.versions);
      j.status = 'review'; j.step = 'Ready for your review';
    } catch (e) {
      if (ctl.cancel) { j.status = 'cancelled'; j.step = 'Cancelled'; }
      else { j.status = 'error'; j.error = String(e && e.message || e); j.step = 'Stopped with an error'; }
    } finally { live.delete(j.id); changed(j); }
    return j;
  }

  function start({ item, accountIds, only = null, keywords = [], credits = [], aiVisuals = false, youtubeOnly = false }) {
    if (!item || !item.file || !fs.existsSync(item.file)) return { ok: false, error: 'Pick a finished file first.' };
    if (youtubeOnly && /\.(png|jpe?g|webp)$/i.test(item.file)) return { ok: false, error: 'Pick a video. A picture cannot go to YouTube as a video.' };
    let ids = (Array.isArray(accountIds) ? accountIds : accounts.list().filter(a => a.active).map(a => a.id)).filter(id => accounts.get(id));
    if (!ids.length) return { ok: false, error: 'Pick at least one account.' };
    if (youtubeOnly) ids = ids.filter(id => (accounts.get(id).platforms || []).includes('youtube'));
    if (!ids.length) return { ok: false, error: 'Pick an account that has YouTube.' };
    const id = 'post-' + now().toString(36) + Math.random().toString(36).slice(2, 5);
    const j = { id, createdAt: new Date(now()).toISOString(), status: 'queued', step: 'Queued', content: { ...item, credits, aiVisuals, youtubeOnly, burnedHook: item.burnedHook != null ? !!item.burnedHook : item.kind === 'clip' }, accountIds: ids, only, keywords, done: {}, versions: [] };
    jobs.push(j); changed(j);
    runJob(j);
    return { ok: true, id };
  }

  function cancel(id) { const c = live.get(id); if (!c) return { ok: false, error: 'That job is not running.' }; c.cancel = true; return { ok: true }; }
  /** The source's captions were edited and re-burned (live captions): make the video versions again from it. Posted ones stay. */
  function rerender(id) {
    const j = find(id); if (!j) return { ok: false, error: 'No such job.' };
    if (live.has(id)) return { ok: false, error: 'Already running.' };
    let n = 0;
    for (const v of j.versions || []) if (v.kind === 'video' && !['sent', 'scheduled', 'posted'].includes(v.state) && !(v.postizIds && v.postizIds.length)) { v.rendered = false; v.state = 'planned'; n++; }
    if (!n) return { ok: false, error: 'No video versions to make again.' };
    j.done = { ...(j.done || {}), render: false };
    runJob(j);
    return { ok: true, count: n };
  }
  function retry(id) { const j = find(id); if (!j) return { ok: false, error: 'No such job.' }; if (live.has(id)) return { ok: false, error: 'Already running.' }; runJob(j); return { ok: true }; }
  /** Resume unfinished jobs after a restart (status running/queued/waiting-gpu). */
  function resume() { for (const j of jobs) if (['running', 'queued', 'waiting-gpu'].includes(j.status) && !live.has(j.id)) runJob(j); }

  /** Keep a copy of the picked thumbnail with the job: Thumbnail maker writes over its own file when the words change. */
  function keepThumbnail(j, v, file) {
    if (v.platform !== 'youtube-long') return { ok: false, error: 'Only full YouTube videos take a thumbnail.' };
    if (!/\.(png|jpe?g)$/i.test(file)) return { ok: false, error: 'Use a PNG or JPG picture.' };
    let st = null; try { st = fs.statSync(file); } catch { /* missing */ }
    if (!st || !st.isFile()) return { ok: false, error: 'That picture is not there any more. Pick it again.' };
    if (st.size > 2 * 1024 * 1024) return { ok: false, error: 'That picture is over 2 MB, which is the limit for a YouTube thumbnail. Make it smaller in File shrinker first.' };
    const copy = path.join(outRoot, j.id, v.id + '-thumbnail-' + now().toString(36) + path.extname(file).toLowerCase());
    fs.mkdirSync(path.dirname(copy), { recursive: true });
    fs.copyFileSync(file, copy);
    v.thumbnail = copy;
    return { ok: true };
  }

  /** Inline edits from the review grid and the upload card. */
  function update(id, versionId, patch = {}) {
    const j = find(id); const v = j && (j.versions || []).find(x => x.id === versionId);
    if (!v) return { ok: false, error: 'No such version.' };
    if (v.state === 'scheduled') return { ok: false, error: 'Already sent to Postiz.' };
    const length = v.platform === 'youtube-long' && typeof patch.caption === 'string' ? Array.from(patch.caption).length : 0;
    if (length > PLATFORMS['youtube-long'].captionMax) return { ok: false, error: `A YouTube description can be 5,000 characters at most. This one has ${length.toLocaleString('en-US')}, so it was not saved.` };
    // First, so a refused picture changes nothing else.
    if (patch.thumbnail === null) v.thumbnail = null;
    else if (typeof patch.thumbnail === 'string') { const kept = keepThumbnail(j, v, patch.thumbnail); if (!kept.ok) return kept; }
    if (typeof patch.selected === 'boolean') v.selected = patch.selected;
    if (Number.isInteger(patch.captionIndex) && v.variants && v.variants[patch.captionIndex]) { v.captionIndex = patch.captionIndex; v.caption = v.variants[patch.captionIndex].text; }
    if (typeof patch.caption === 'string') {
      // A full YouTube description is kept exactly as typed: links, chapters and hashtags stay where they are.
      const fit = v.platform === 'youtube-long' ? { text: patch.caption, notes: [] } : fitCaption(patch.caption, v.platform);
      v.caption = fit.text; v.captionEdited = true; v.captionNotes = fit.notes;
      v.captionScore = scoreCaption(v.caption, v.platform, { keywords: j.keywords || [] });
    }
    if (patch.scheduleAt) { const t = Date.parse(patch.scheduleAt); if (!Number.isFinite(t)) return { ok: false, error: 'That time is not valid.' }; v.schedule = { ...(v.schedule || {}), at: new Date(t).toISOString(), local: schedule.fmtLocal(t, savedTz()), reason: 'set by you' }; }
    if (typeof patch.title === 'string') v.title = patch.title.replace(/\u2014/g, ',').slice(0, 100);
    if (typeof patch.board === 'string') v.board = patch.board;
    if (Array.isArray(patch.tags)) v.tags = require('./yt-pack.cjs').tagsFrom([], patch.tags.map(String), { verified4k: !!(v.probe && v.probe.w === 3840 && v.probe.h === 2160) }).slice(0, 15);
    if (typeof patch.keyword === 'string') v.keyword = patch.keyword.trim().slice(0, 100);
    j.variety = varietyReport(j.versions.filter(x => x.caption));
    j.duplicates = duplicateWarnings(j.versions);
    changed(j);
    return { ok: true, job: publicJob(j) };
  }

  async function channelMap() {
    const r = await postiz.integrations();
    if (!r.ok) return { ok: false, error: r.error, needsKey: r.needsKey };
    const map = {};
    for (const it of r.data || []) if (!it.disabled) map[it.identifier + '|' + String(it.name || '').toLowerCase()] = it.id, map[it.identifier + '|' + String(it.profile || '').toLowerCase()] = it.id;
    return { ok: true, list: r.data || [], find: (v, acc) => {
      const names = [acc && acc.name, ...Object.values((acc && acc.handles) || {})].filter(Boolean).map(s => String(s).toLowerCase().replace(/^@/, ''));
      for (const n of names) { const id = map[v.postiz + '|' + n]; if (id) return id; }
      return (acc && acc.postizIds && acc.postizIds[v.postiz]) || null;
    } };
  }

  async function sendToPostiz(id, versionIds, mode, authorize) {
    const j = find(id);
    if (!j || j.status !== 'review') return { ok: false, error: 'Nothing ready to review in that job.' };
    const wanted = j.versions.filter(v => versionIds.includes(v.id) && v.state !== 'scheduled' && v.state !== 'skipped');
    if (!wanted.length) return { ok: false, error: 'Select at least one version.' };
    // Uploads take a while, and two buttons can send the same version: the first press keeps it until it is done.
    const key = (v) => j.id + '|' + v.id;
    const busy = wanted.filter(v => sending.has(key(v))), chosen = wanted.filter(v => !busy.includes(v));
    if (!chosen.length) return { ok: false, error: 'This is already being sent.' };
    chosen.forEach(v => sending.add(key(v)));
    try {
      changed(j);
      return await sendChosen(j, chosen, mode, authorize, busy.map(v => ({ id: v.id, ok: false, error: 'This is already being sent.' })));
    } finally { chosen.forEach(v => sending.delete(key(v))); changed(j); }
  }

  async function sendChosen(j, chosen, mode, authorize, results) {
    const ch = await channelMap();
    if (!ch.ok) return { ok: false, error: ch.error, needsKey: ch.needsKey };
    const items = [];
    for (const v of chosen) {
      const acc = accounts.get(v.accountId);
      const integrationId = ch.find(v, acc);
      if (!integrationId) { results.push({ id: v.id, ok: false, error: `Connect ${v.account} on ${v.platformLabel} in Postiz first.` }); continue; }
      const media = [], files = v.files && v.files.length ? v.files : [v.output];
      for (const f of files) {
        const up = await postiz.upload(f);
        if (!up.ok) { results.push({ id: v.id, ok: false, error: up.error }); break; }
        media.push(up.media);
      }
      if (media.length !== files.length) continue; // never a post with some of its pictures missing
      // A picked thumbnail that cannot be sent stops this one post, so it never goes out without its picture.
      let thumbnail = null;
      if (v.platform === 'youtube-long' && v.thumbnail) {
        const up = fs.existsSync(v.thumbnail) ? await postiz.upload(v.thumbnail) : { ok: false, error: 'The thumbnail file is missing. Pick it again.' };
        if (!up.ok) { results.push({ id: v.id, ok: false, error: up.error }); continue; }
        thumbnail = up.media;
      }
      items.push({ version: v, integrationId, media, thumbnail });
    }
    let sent;
    if (mode === 'schedule') {
      if (typeof authorize !== 'function') return { ok: false, error: 'Scheduling needs the Approve selected click.' };
      sent = items.length ? await postiz.schedule(items, authorize(items.map(i => i.version.id))) : [];
    } else sent = await postiz.createDrafts(items);
    for (const r of sent) {
      const v = j.versions.find(x => x.id === r.id);
      if (r.ok) { v.state = mode === 'schedule' ? 'scheduled' : 'draft'; v.postizIds = postIds(r.postiz); v.sentAt = new Date(now()).toISOString(); }
      else v.lastError = r.error;
      results.push(r);
    }
    const okOnes = j.versions.filter(v => sent.some(r => r.ok && r.id === v.id));
    if (okOnes.length) {
      const log = readJson(logFile, { v: 1, posts: [] });
      for (const v of okOnes) log.posts.push({ jobId: j.id, versionId: v.id, account: v.account, platform: v.platform, postizIds: v.postizIds, at: v.schedule && v.schedule.at, state: v.state, caption: String(v.caption || '').slice(0, 200), sentAt: v.sentAt });
      writeJson(logFile, log);
      appendVault(okOnes, mode === 'schedule' ? 'Scheduled (approved)' : 'Draft in Postiz');
    }
    return { ok: results.every(r => r.ok), results };
  }

  function appendVault(versions, kind) {
    if (!vaultRoot) return;
    try {
      const d = new Date(now());
      const f = path.join(vaultRoot, require('./vault-layout.cjs').names().postLog, `${d.toISOString().slice(0, 7)}.md`);
      require('./vault-guard.cjs').createVaultGuard({ vaultRoot }).appendFileSync(f, vaultLogLines(versions, kind, d).join('\n') + '\n', { actor: 'agent', header: `---\ntitle: "Post Log ${d.toISOString().slice(0, 7)}"\ntype: "log"\ntags: ["post-studio"]\n---\n\n# Post Log ${d.toISOString().slice(0, 7)}\n\nWritten by LimeSauce, Schedule post. Every line was approved by you or saved as a draft.\n\n` });
    } catch (e) { deps.log && deps.log('vault log failed: ' + e.message); }
  }

  /** The Approve selected click. The only code path that can schedule a post. */
  async function approve(id, versionIds) {
    return sendToPostiz(id, versionIds, 'schedule', (readyIds) => approvals.issue(readyIds, { by: 'approve-click', jobId: id }));
  }
  const saveDrafts = (id, versionIds) => sendToPostiz(id, versionIds, 'draft');
  function skip(id, versionIds) {
    const j = find(id); if (!j) return { ok: false, error: 'No such job.' };
    for (const v of j.versions) if (versionIds.includes(v.id) && v.state !== 'scheduled') { v.state = 'skipped'; v.selected = false; }
    changed(j); return { ok: true };
  }

  /** Pull status back from Postiz into post-log.json. */
  async function refreshLog() {
    const log = readJson(logFile, { v: 1, posts: [] });
    if (!log.posts.length) return { ok: true, posts: [] };
    const times = log.posts.map(p => Date.parse(p.at || p.sentAt)).filter(Number.isFinite);
    const r = await postiz.listPosts(Math.min(...times) - 86400000, Math.max(...times) + 86400000);
    if (!r.ok) return { ok: false, error: r.error, posts: log.posts };
    const all = Array.isArray(r.data) ? r.data : (r.data && r.data.posts) || [];
    const byId = new Map(all.map(p => [p.id, p]));
    for (const p of log.posts) for (const pid of p.postizIds || []) {
      const x = byId.get(pid);
      if (x) { p.postizState = x.state || x.status || null; p.releaseURL = x.releaseURL || null; p.checkedAt = new Date(now()).toISOString(); }
    }
    writeJson(logFile, log);
    return { ok: true, posts: log.posts };
  }

  async function state() {
    let up = false;
    try { const r = await (fetchImpl || fetch)((postizBase || 'http://localhost:4007/api/public/v1').replace(/\/api.*$/, '/'), { redirect: 'manual', signal: AbortSignal.timeout(2500) }); up = r.status < 500; } catch { up = false; }
    return { ok: true, tz: savedTz(), accounts: accounts.list(), artists: accounts.artists(), needs: accounts.needs(), platforms: PLATFORMS, jobs: jobs.map(summary).reverse(), postiz: { url: 'http://localhost:4007', up, hasKey: postiz.hasKey(), pasted: !!(deps.postizKey && deps.postizKey()) }, log: readJson(logFile, { posts: [] }).posts.slice(-50).reverse() };
  }

  /** What crons and agents may use: prepare jobs and save drafts. No approve, no schedule. */
  const forCron = () => Object.freeze({ start, saveDrafts, state });

  return { forCron, start, cancel, retry, rerender, resume, update, approve, saveDrafts, skip, refreshLog, state, job: (id) => { const j = find(id); return j ? { ok: true, job: publicJob(j) } : { ok: false, error: 'No such job.' }; }, accounts, postiz, approvals, runJob, _jobs: () => jobs, listSources: () => listSources({ dataDir, comfyOutput: deps.comfyOutput, generationsFile: deps.generationsFile, downloadsDir: deps.downloadsDir }) };
}

function registerPostIpc({ ipcMain, dialog, shell, getWin, isLocked, lockedReply, P, dataDir, vaultRoot, configDir, mediaThumbs = null }) {
  const ffmpegDir = P.FFMPEG_DIR;
  const serverJson = path.join(P.HERMES_HOME, 'runtimes', 'llamacpp', 'server.json');
  const llm = require('./local-llm.cjs').createLocalLlm({ serverJson });
  const postizKey = require('./saved-key.cjs').savedKey(path.join(dataDir, 'postiz-key.bin'));
  const styles = require('./viral-styles.cjs').createStyles({ configDir: path.join(configDir, 'viral-styles'), dataDir });
  const studio = createPostStudio({
    dataDir, ffmpegDir, fontFile: path.join(__dirname, 'config', 'lyrics-fonts', 'Anton-Regular.ttf'), hermesEnv: P.HERMES_ENV, serverJson, vaultRoot, styles,
    accountsSeed: require('./post-accounts.cjs').packSeed() ? null : require('./post-accounts.cjs').ownerAccounts(require('./owner-core.cjs').read(dataDir)),
    chat: llm.chat, vision: require('./post-vision.cjs').createVision(), generationsFile: require('./workhorse-ipc.cjs').assetSources({ dataDir, P }).generationsFile, comfyOutput: path.join(P.COMFY_ROOT, 'output'), downloadsDir: path.join(os.homedir(), 'Downloads', require('./app-folder.cjs').APP_FOLDER),
    push: (payload) => { try { const w = getWin(); if (w && !w.isDestroyed()) require('./event-stream.cjs').emit('cc:post:changed', payload); } catch { /* window gone */ } },
    lastFireplaceAt: () => { const r = readJson(path.join(dataDir, 'fireplace-runs.json'), []); const a = Array.isArray(r) ? r : r.runs || []; return a.length ? a[0].at || null : null; },
    log: (m) => console.log('[post]', m),
    thumbs: mediaThumbs,
    postizKey: () => postizKey.read(),
  });
  const gate = (fn) => async (_e, ...args) => { if (isLocked()) return lockedReply(); try { return await fn(...args); } catch (e) { return { ok: false, error: String(e && e.message || e) }; } };
  const ids = (x) => (Array.isArray(x) ? x : []).map(String).slice(0, 200);
  ipcMain.handle('cc:post:state', gate(() => studio.state()));
  ipcMain.handle('cc:post:sources', gate(() => ({ ok: true, sources: studio.listSources() })));
  ipcMain.handle('cc:post:pickFile', gate(async () => {
    const r = await dialog.showOpenDialog(getWin(), { properties: ['openFile', 'multiSelections'], filters: [{ name: 'Video or image', extensions: ['mp4', 'mov', 'png', 'jpg', 'jpeg', 'webp'] }] });
    if (r.canceled) return { ok: false, canceled: true };
    return { ok: true, items: r.filePaths.map(f => ({ id: 'file:' + f, kind: /\.(png|jpe?g|webp)$/i.test(f) ? 'image' : 'file', origin: 'Your file', file: f, title: path.basename(f).replace(/\.[^.]+$/, ''), hook: '', url: fileUrl(f) })) };
  }));
  ipcMain.handle('cc:post:start', gate((o = {}) => {
    const items = Array.isArray(o.items) ? o.items.slice(0, 20) : [];
    // No accounts set up: the places ticked on the page become the person's own account.
    if (Array.isArray(o.platforms)) { const a = studio.accounts.own(o.platforms); if (!a.ok) return a; o = { ...o, accountIds: [a.account.id] }; }
    const started = items.map(item => studio.start({ item, accountIds: ids(o.accountIds), aiVisuals: !!o.aiVisuals, youtubeOnly: o.youtubeOnly === true, credits: Array.isArray(o.credits) ? o.credits.map(String).slice(0, 6) : [] }));
    return { ok: started.some(s => s.ok), started };
  }));
  ipcMain.handle('cc:post:job', gate((id) => studio.job(String(id))));
  ipcMain.handle('cc:post:cancel', gate((id) => studio.cancel(String(id))));
  ipcMain.handle('cc:post:retry', gate((id) => studio.retry(String(id))));
  ipcMain.handle('cc:post:rerender', gate((id) => studio.rerender(String(id))));
  ipcMain.handle('cc:post:update', gate((id, versionId, patch) => studio.update(String(id), String(versionId), patch && typeof patch === 'object' ? patch : {})));
  ipcMain.handle('cc:post:approve', gate((id, versionIds) => studio.approve(String(id), ids(versionIds))));
  ipcMain.handle('cc:post:drafts', gate((id, versionIds) => studio.saveDrafts(String(id), ids(versionIds))));
  ipcMain.handle('cc:post:skip', gate((id, versionIds) => studio.skip(String(id), ids(versionIds))));
  ipcMain.handle('cc:post:refresh', gate(() => studio.refreshLog()));
  // The Postiz key a person pastes: encrypted on this PC, never sent back to the window.
  ipcMain.handle('cc:post:setKey', gate((k) => postizKey.save(k, 'Postiz')));
  ipcMain.handle('cc:post:saveAccount', gate((a) => studio.accounts.save(a)));
  // Save one finished version where the person wants it, to upload by hand.
  ipcMain.handle('cc:post:saveCopy', gate(async (f, name) => {
    if (typeof f !== 'string' || !path.isAbsolute(f) || !POST_MEDIA.test(f) || !fs.existsSync(f)) return { ok: false, error: 'That file is not there any more. Make the versions again.' };
    const clean = String(name || path.parse(f).name).replace(/[<>:"/\\|?*\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100) || 'post';
    const r = await dialog.showSaveDialog(getWin(), { defaultPath: path.join(require('node:os').homedir(), 'Downloads', clean + path.extname(f)) });
    if (r.canceled || !r.filePath) return { ok: false, canceled: true };
    if (path.resolve(r.filePath) !== path.resolve(f)) await fs.promises.copyFile(f, r.filePath);
    return { ok: true, file: r.filePath };
  }));
  ipcMain.handle('cc:post:openPostiz', gate(() => { shell.openExternal('http://localhost:4007'); return { ok: true }; }));
  ipcMain.handle('cc:post:showFile', gate((f) => { if (typeof f === 'string' && fs.existsSync(f)) shell.showItemInFolder(f); return { ok: true }; }));
  setTimeout(() => studio.resume(), 4000);
  return studio;
}

module.exports = { createPostStudio, registerPostIpc, listSources, vaultLogLines, fileUrl, STEPS };
