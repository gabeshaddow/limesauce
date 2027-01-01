'use strict';
// Who the coach is helping, from this PC's owner profile (Settings > Profile).
function coachWho() {
  const me = require('./owner-core.cjs').owner();
  const ch = require('./owner-core.cjs').ownChannel(me);
  return (me.name || 'the creator') + (ch.handle ? ' (channel ' + ch.handle + ')' : '') + (me.about ? ': ' + me.about : '');
}
// Studio IQ local server (system Node 22.5+). Listens on 127.0.0.1 only.
// - /health                  no token, says only that the server is up
// - POST /api/<name>         JSON args in, JSON out; header x-siq-token required
// - /oauth/callback          the loopback redirect for the owner's OWN Google OAuth client
// The Electron app (studio-iq-ipc.cjs) and the browser extension both use it;
// the token lives in %APPDATA%/CommandCenter/studio-iq-token.json and never
// reaches the renderer. No telemetry, no outbound calls except the free
// collectors (yt-dlp, suggest, RSS), the local LLM and, when the owner connects it,
// Google's YouTube Analytics API with his own client.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawn, execFile } = require('node:child_process');
const { nodeEnv } = require('./node-runtime.cjs'); // yt-dlp runs YouTube's player code in Node
const { openDb, createIndex, defaultDbPath } = require('./studio-iq-db.cjs');
const { createQueries, FORMULAS } = require('./studio-iq-query.cjs');
const { createCrawler, OWN_CHANNEL, COMPETITORS, NICHES, myTopic, cleanTopics, saveTopics } = require('./studio-iq-crawl.cjs');
const { createYtData } = require('./yt-data.cjs');
const pack = require('./yt-pack.cjs');
const score = require('./yt-score.cjs');
const ideasLib = require('./studio-iq-ideas.cjs');
const fmtLib = require('./studio-iq-format.cjs');
const comm = require('./studio-iq-comments.cjs');
const ach = require('./studio-iq-achievements.cjs');
const liveLib = require('./studio-iq-live.cjs');
const watchLib = require('./studio-iq-watch.cjs');
const brollLib = require('./studio-iq-broll.cjs');
const { createLimiter } = require('./yt-data.cjs');

const PORT = Number(process.env.SIQ_PORT || 37831);
const HOME = os.homedir();
const DATA = process.env.CC_DATA_DIR || path.join(process.env.APPDATA || path.join(HOME, 'AppData', 'Roaming'), 'CommandCenter');
const TOKEN_FILE = path.join(DATA, 'studio-iq-token.json');
const OAUTH_FILE = path.join(DATA, 'studio-iq-oauth.json');
const YTDLP = process.env.CC_YTDLP || require('./paths.cjs').YTDLP;
const SERVER_JSON = path.join(process.env.LOCALAPPDATA || path.join(HOME, 'AppData', 'Local'), 'hermes', 'runtimes', 'llamacpp', 'server.json');
const VAULT = require('./vault-config.cjs').VAULT;

function token() {
  try { const t = JSON.parse(fs.readFileSync(TOKEN_FILE, 'utf8')).token; if (t && t.length >= 32) return t; } catch {}
  const t = crypto.randomBytes(24).toString('hex');
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(TOKEN_FILE, JSON.stringify({ token: t, createdAt: new Date().toISOString(), note: 'Local pairing token for Studio IQ (app and browser extension). Not a Google or vidIQ credential.' }));
  return t;
}

function createServer({ db, dataDir = DATA, ytdlp = YTDLP, chat = pack.createLocalLlm({ serverJson: SERVER_JSON }), nodeExe = process.execPath, tokenValue = token(), now = () => Date.now(), vault = VAULT, fetchImpl = globalThis.fetch, runExe = undefined } = {}) {
  const index = createIndex(db);
  comm.ensureSchema(db);
  const commentLimiter = createLimiter();
  const q = createQueries(db, { now });
  const data = createYtData({ ytdlp, cacheDir: path.join(dataDir, 'yt-cache') });
  const jobs = new Map();
  const interestLib = liveLib.createInterest({ db, fetchImpl, now });
  let brollCache = null;
  function brollItems(fresh = false) {
    if (!fresh && brollCache && Date.now() - brollCache.at < 60000) return brollCache.items;
    const P = require('./paths.cjs');
    let generations = []; try { generations = JSON.parse(fs.readFileSync(path.join(P.STUDIO_DIR, 'studio-generations.json'), 'utf8')); } catch { generations = []; }
    const items = brollLib.collect({ comfyOutput: P.COMFY_ROOT ? path.join(P.COMFY_ROOT, 'output') : null, generations, facelessRoot: P.FACELESS_ROOT, stored: brollLib.storedCaptions(db) });
    brollCache = { at: Date.now(), items };
    return items;
  }
  /** Bring the per-video summary up to date in short slices, answering requests in between, then warm the default view. */
  let catching = false;
  function catchUp() {
    if (catching) return; catching = true;
    const slice = () => {
      try {
        if (!q.summary.step(60)) { setTimeout(slice, 10); return; }
        q.warmBaseStats(); q.opportunities({});
      } catch { /* busy or replaced index: the next call or tick carries on */ }
      catching = false;
    };
    slice();
  }
  const listJobs = () => [...jobs.values()].slice(-30).map(({ proc, ...j }) => j);

  function startJob(kind, label, fn) {
    for (const j of jobs.values()) if (j.kind === kind && j.label === label && j.status === 'running') return { ok: true, id: j.id, already: true };
    const id = kind + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
    const job = { id, kind, label, status: 'running', step: 'Starting', startedAt: new Date().toISOString() };
    jobs.set(id, job);
    Promise.resolve().then(() => fn(job)).then((r) => { if (job.status === 'running') {
      if (r && r.ok === false) throw new Error(r.error || 'That did not work. Try again in a minute.');
      job.status = 'done'; job.step = 'Done'; job.result = r; }
      // A finished crawl invalidates the whole-index aggregates. Rebuild them now, in the
      // background of the job's completion, so the owner's next click reads from memory
      // instead of paying a 15-20 second rebuild on the critical path.
      if (job.kind === 'crawl') setImmediate(catchUp); })
      .catch((e) => { if (job.status !== 'running') return; job.status = 'error'; job.error = String(e && e.message || e); }).finally(() => { job.endedAt = new Date().toISOString(); delete job.proc; });
    return { ok: true, id };
  }

  /** The channel in what a person pasted: an id, '@name', a bare name or a link. '' when it is none of those. */
  function channelRef(text) {
    const s = String(text || '').trim();
    const id = /(?:^|\/channel\/)(UC[\w-]{22})(?:[/?#]|$)/.exec(s); if (id) return id[1];
    const at = /(?:^|youtube\.com\/)@([\w.\-\u00b7\u00c0-\uffff]{2,60})(?:[/?#]|$)/i.exec(s); if (at) return '@' + at[1];
    return /^[\w.-]{3,60}$/.test(s) && !/\.(com|be)$/i.test(s) ? '@' + s : '';
  }
  /** The first read: the person's channel (may be left out) and one to three topics, saved, then a full read. */
  function firstRead({ channel = '', topics = [], minutes = 30 } = {}) {
    const typed = String(channel || '').trim(), ref = channelRef(typed), words = cleanTopics(topics);
    if (typed && !ref) return { ok: false, error: 'That does not look like a YouTube channel. Paste its link, or its name with an @ in front.' };
    if (!ref && !words.length && !OWN_CHANNEL.id && !NICHES.length && !db.prepare(`SELECT COUNT(*) n FROM channels WHERE role='competitor'`).get().n && !COMPETITORS.length) return { ok: false, error: 'Add a channel or a topic first.' };
    return crawl('nightly', Math.max(1, Math.min(120, Number(minutes) || 30)), async (job) => {
      if (words.length) saveTopics(dataDir, words);
      if (!ref) return;
      job.step = 'Finding your channel';
      const r = await data.channel(ref, 1);
      const id = /^UC/.test(ref) ? ref : r.ok && r.data.channelId;
      if (!r.ok || !/^UC[\w-]{22}$/.test(id || '')) throw new Error('That channel was not found on YouTube. Check the name, or leave it empty.');
      const mine = { id, handle: r.data.handle || (ref.startsWith('@') ? ref : ''), name: r.data.channel || '' };
      const O = require('./owner-core.cjs');
      O.patch(dataDir, { youtube: mine });
      Object.assign(OWN_CHANNEL, O.ownChannel(O.clean({ youtube: mine })));
    });
  }
  function crawl(plan, minutes, before = null) {
    return startJob('crawl', plan, async (job) => { if (before) await before(job); if (job.status !== 'running') return null; return crawlRun(job, plan, minutes); });
  }
  function crawlRun(job, plan, minutes) {
    return new Promise((resolve, reject) => {
      const p = spawn(nodeExe, [path.join(__dirname, 'studio-iq-run.cjs'), plan, '--minutes', String(minutes)], { cwd: __dirname, windowsHide: true, env: { ...process.env, ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}), CC_DATA_DIR: dataDir } });
      job.proc = p; job.step = 'Reading YouTube, for up to ' + minutes + ' minutes';
      let out = '';
      p.stdout.on('data', d => { out += d; });
      p.on('close', () => { try { const j = JSON.parse(out.trim().split(/\r?\n/).pop()); if (j.ok) resolve(j); else reject(new Error(j.error)); } catch { reject(new Error('The read stopped before it was done. Try again in a minute.')); } });
      p.on('error', reject);
    });
  }

  const crawler = (budgetMs = 5 * 60000) => createCrawler({ data, index, now, budgetMs });

  /** Keyword Inspector: answer from the index, or run a live search + suggestions (about 12 requests) first. */
  async function inspect({ keyword, refresh = false }) {
    const k = String(keyword || '').toLowerCase().trim().slice(0, 100);
    if (!k) return { ok: false, error: 'Type a keyword first.' };
    const have = q.keyword(k);
    const stale = !have.found || refresh || (Date.parse(have.at) || 0) < now() - 3 * 86400000;
    if (!stale) return { ok: true, ...have };
    const c = crawler();
    await c.suggestNiche(k, { maxLetters: 4 });
    const r = await c.keyword(k, { tracked: 0, n: 20 });
    if (!r) return { ok: false, error: 'The search failed. Try again in a minute.' };
    // Learn subscriber counts for the ranking channels we have never crawled (up to 8), then rescore.
    const unknown = db.prepare(`SELECT DISTINCT s.channel_id id FROM serp s JOIN channels c ON c.id=s.channel_id WHERE s.keyword=? AND c.subscribers IS NULL LIMIT 8`).all(k);
    for (const u of unknown) await c.crawlChannel({ id: u.id }, { n: 30, role: 'discovered' });
    c.rescore();
    return { ok: true, ...q.keyword(k), live: true, requests: c.stats.requests };
  }

  async function tagRanks({ videoId }) {
    const v = db.prepare('SELECT * FROM videos WHERE id=?').get(String(videoId || ''));
    if (!v) throw new Error('That video is not in the index yet.');
    let tags = []; try { tags = JSON.parse(v.tags || '[]'); } catch {}
    if (!tags.length) throw new Error('No tags read for this video yet. Run "Read metadata" first.');
    const out = [];
    for (const t of tags.slice(0, 8)) {
      const r = await data.search(t, 50);
      if (!r.ok) { out.push({ tag: t, error: r.error }); continue; }
      index.saveSerp(t.toLowerCase(), r.data, now(), 50);
      const i = r.data.findIndex(x => x.id === v.id);
      out.push({ tag: t, pos: i < 0 ? null : i + 1, depth: r.data.length });
    }
    return { videoId: v.id, title: v.title, tags: out, source: 'yt-dlp ytsearch50 (logged out)', at: new Date(now()).toISOString() };
  }

  function vaultSearch(question, max = 3) {
    const terms = score.contentWords(question).filter(w => w.length > 3).slice(0, 6);
    if (!terms.length) return [];
    const hits = [];
    const walk = (dir, depth) => {
      if (depth > 3) return;
      let ents = []; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of ents) {
        if (e.name.startsWith('.')) continue;
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p, depth + 1);
        else if (e.name.endsWith('.md')) {
          let t = ''; try { t = fs.readFileSync(p, 'utf8'); } catch { continue; }
          const low = t.toLowerCase();
          const n = terms.reduce((a, w) => a + (low.includes(w) ? 1 : 0), 0);
          if (n >= Math.min(2, terms.length)) { const i = Math.max(0, low.indexOf(terms.find(w => low.includes(w)))); hits.push({ file: path.relative(vault, p), n, snippet: t.slice(Math.max(0, i - 200), i + 500).replace(/\s+/g, ' ') }); }
        }
      }
    };
    walk(vault, 0);
    return hits.sort((a, b) => b.n - a.n).slice(0, max);
  }

  async function coach({ question, history = [], deep = false }) {
    const qn = String(question || '').trim().slice(0, 1000);
    if (!qn) throw new Error('Ask a question first.');
    const sources = [];
    const own = q.channelSummary(OWN_CHANNEL.id);
    if (own) sources.push({ title: 'Your channel (saved YouTube numbers)', text: `${own.name}: ${own.subscribers} subscribers, ${own.videos} videos in the index, median ${own.medianViews} views, VPH now ${own.vphNow ?? 'n/a'}, ${own.uploadsLast30} uploads in 30 days, posts every ${own.cadenceDays ?? '?'} days. Best: ${own.best.slice(0, 5).map(b => `"${b.title}" ${b.views} views ${b.multiple}x`).join('; ')}.` });
    const comp = q.competitors().channels;
    if (comp.length) sources.push({ title: 'Competitors (saved YouTube numbers)', text: comp.map(c => `${c.name}: ${c.subscribers} subs, median ${c.medianViews} views, posts every ${c.cadenceDays ?? '?'} days, typical length ${c.medianLengthSec ? Math.round(c.medianLengthSec / 60) + ' min' : '?'}, best "${c.best[0] ? c.best[0].title : ''}" ${c.best[0] ? c.best[0].multiple + 'x' : ''}`).join('\n') });
    const outs = q.outliers({ type: 'long', minMultiple: 3, maxAgeDays: 180, sort: 'multiple', limit: deep ? 30 : 12 }).rows;
    if (outs.length) sources.push({ title: 'Niche outliers, last 180 days (saved YouTube numbers)', text: outs.map(o => `"${o.title}" (${o.channel}, ${o.niche}) ${o.views} views, ${o.multiple}x channel median`).join('\n') });
    const kws = q.keywordList().slice(0, deep ? 40 : 15);
    if (kws.length) sources.push({ title: 'Keyword scores (saved YouTube numbers)', text: kws.map(k => `${k.keyword}: ${k.score}`).join(', ') });
    const bt = q.bestTime({});
    if (bt.bestHours.length) sources.push({ title: 'Best time to post (RSS publish times)', text: `Top-quartile videos were published most at hours ${bt.bestHours.map(h => h.hour + ':00').join(', ')} and on ${bt.bestDays.map(d => d.day).join(', ')} (${bt.tz}).` });
    for (const r of comm.latestReports(db).filter(r => r.scope === 'own' || r.scope === 'outliers').slice(0, 2)) {
      sources.push({ title: `Comments on ${r.scopeLabel || r.scope} (${r.comments} read, ${r.at.slice(0, 10)})`, text: [r.summary, 'Themes: ' + (r.themes || []).map(t => `${t.name} (${t.count || t.quotes.length}): "${(t.quotes[0] || {}).text || ''}"`).join('; '), 'Requests: ' + (r.requests || []).slice(0, deep ? 8 : 4).map(c => `"${c.text.slice(0, 140)}"`).join('; ')].filter(Boolean).join('\n') });
    }
    if (deep) {
      const a = ach.achievements(db, q, OWN_CHANNEL.id, { now: now() });
      if (a) sources.push({ title: 'Milestones (saved YouTube numbers)', text: a.achievements.filter(x => !x.reached).map(x => `Next ${x.label}: ${x.detail}`).join('\n') });
      const tr = q.trends({});
      if (tr && tr.risingKeywords && tr.risingKeywords.length) sources.push({ title: 'Rising keywords (saved YouTube numbers)', text: tr.risingKeywords.slice(0, 15).map(k => `${k.keyword} score ${k.scoreFrom} -> ${k.scoreTo}`).join(', ') });
      if (tr && tr.risingVideos && tr.risingVideos.length) sources.push({ title: 'Rising videos, last 30 days by VPH (saved YouTube numbers)', text: tr.risingVideos.slice(0, 12).map(v => `"${v.title}" (${v.channel}) ${v.vph}/h`).join('\n') });
    }
    for (const v of vaultSearch(qn, deep ? 6 : 3)) sources.push({ title: 'Vault: ' + v.file, text: v.snippet });
    const ctx = sources.map((s, i) => `[${i + 1}] ${s.title}\n${s.text}`).join('\n\n');
    const messages = [
      { role: 'system', content: 'You are Studio IQ Coach, a YouTube growth coach for ' + coachWho() + '. Answer only from the numbered sources. Cite them like [1] after each claim. If the sources do not answer, say what to crawl or measure. Plain language, short paragraphs or bullets, no em dashes, no hype.' + (deep ? ' Deep mode: first write a section "Reasoning" that compares the sources against each other (numbers side by side, what agrees, what conflicts, what is missing), then "Answer", then "Next 3 steps" with a measurable target each.' : '') },
      ...history.slice(-6).map(h => ({ role: h.role === 'assistant' ? 'assistant' : 'user', content: String(h.content || '').slice(0, 2000) })),
      { role: 'user', content: `Sources:\n${ctx}\n\nQuestion: ${qn}` },
    ];
    const r = await chat(messages, { maxTokens: deep ? 1800 : 700, temperature: deep ? 0.3 : 0.4 });
    const answer = String(r.text || '').replace(/\u2014/g, ', ').trim();
    const cited = [...new Set((answer.match(/\[(\d+)\]/g) || []).map(x => Number(x.slice(1, -1))))].filter(n => n >= 1 && n <= sources.length);
    return { answer, deep: !!deep, sources: sources.map((s, i) => ({ n: i + 1, title: s.title, cited: cited.includes(i + 1) })), model: r.model, at: new Date(now()).toISOString() };
  }

  async function makeIdeas({ group = 'fireplace', useLlm = true, taste = null }) {
    const src = q.ideaSources({ group });
    if (!src.sources.length) throw new Error('There are no breakout videos to build ideas on yet. Open YouTube, Best ideas, and read YouTube first.');
    let ideas = null, model = null;
    if (useLlm) {
      try {
        const r = await chat(ideasLib.ideaPrompt(src, group, taste), { maxTokens: 900, temperature: 0.8 });
        ideas = ideasLib.parseIdeas(r.text, src); model = r.model;
      } catch (e) { ideas = null; }
    }
    if (!ideas || !ideas.length) ideas = ideasLib.templateIdeas(src, group);
    const day = new Date(now()).toISOString().slice(0, 10);
    db.prepare('DELETE FROM ideas WHERE day=? AND niche=?').run(day, group);
    const ins = db.prepare('INSERT INTO ideas (day, niche, title, data, at) VALUES (?,?,?,?,?)');
    for (const i of ideas) ins.run(day, group, i.title, JSON.stringify({ ...i, method: model ? 'local chat model (' + model + ') from index outliers' : 'template from index outliers (no LLM)' }), now());
    return { day, group, count: ideas.length, model };
  }

  // ---------- comments (read only; nothing is ever posted) ----------
  const ytRun = runExe || ((exe, args, o) => new Promise((resolve, reject) => execFile(exe, args, { env: nodeEnv(), windowsHide: true, maxBuffer: 256 * 1024 * 1024, timeout: (o && o.timeoutMs) || 180000 }, (err, out, errOut) => {
    if (err) { const e = new Error(String(errOut || err.message).trim().split(/\r?\n/).slice(-2).join(' ')); e.rateLimited = /\b429\b|too many requests/i.test(String(errOut)); return reject(e); }
    resolve(String(out));
  })));
  function commentVideos({ scope = 'own', videoId = '', limit = 0 } = {}) {
    if (scope === 'video') {
      if (!/^[\w-]{11}$/.test(String(videoId))) throw new Error('Not a YouTube video id.');
      return { ids: [String(videoId)], label: 'one video', key: 'video:' + videoId };
    }
    if (scope === 'outliers') {
      const rows = q.outliers({ type: 'long', minMultiple: 3, maxAgeDays: 365, sort: 'multiple', limit: 40 }).rows.filter(r => r.relevant && r.channelId !== OWN_CHANNEL.id && (r.platform || 'youtube') === 'youtube');
      return { ids: rows.slice(0, limit || 5).map(r => r.id), label: 'competitor outliers (3x or more, last 365 days)', key: 'outliers' };
    }
    const rows = db.prepare(`SELECT v.id, (SELECT comments FROM snapshots s WHERE s.video_id=v.id AND s.comments IS NOT NULL ORDER BY at DESC LIMIT 1) c,
      (SELECT views FROM snapshots s WHERE s.video_id=v.id ORDER BY at DESC LIMIT 1) views FROM videos v WHERE v.channel_id=?`).all(OWN_CHANNEL.id);
    const ids = rows.filter(r => r.c == null || r.c > 0).sort((a, b) => (b.c || 0) - (a.c || 0) || (b.views || 0) - (a.views || 0)).slice(0, limit || 10).map(r => r.id);
    return { ids, label: 'your videos (most commented first)', key: 'own' };
  }
  async function readComments(ids, job, { refresh = false, maxAgeMs = 3 * 86400000 } = {}) {
    const errors = []; let fetched = 0;
    for (const [i, id] of ids.entries()) {
      const f = db.prepare('SELECT at FROM comment_fetches WHERE video_id=?').get(id);
      if (!refresh && f && f.at > now() - maxAgeMs) continue;
      if (job) job.step = `Reading public comments with yt-dlp (${i + 1} of ${ids.length})`;
      try { const r = await comm.fetchVideoComments({ runExe: ytRun, ytdlp, limiter: commentLimiter, videoId: id }); comm.saveComments(db, r.video, r.comments, now()); fetched++; }
      catch (e) { errors.push({ videoId: id, error: String(e.message || e).slice(0, 200) }); }
    }
    return { errors, fetched };
  }
  async function commentAnalysis(args = {}, job) {
    const pick = commentVideos(args);
    if (!pick.ids.length) throw new Error(args.scope === 'outliers' ? 'No standout videos from other channels are saved yet. Open YouTube, Best ideas, and read YouTube first.' : 'None of your videos are saved yet. Open YouTube, Best ideas, add your channel and read YouTube first.');
    const rd = await readComments(pick.ids, job, args);
    const all = comm.loadComments(db, pick.ids);
    if (!all.length) throw new Error('No public comments on these videos' + (rd.errors.length ? ': ' + rd.errors[0].error : '.'));
    const list = comm.sample(all, 120);
    let rep = null, model = null;
    if (args.useLlm !== false) {
      if (job) job.step = `The local chat model is reading ${list.length} comments`;
      try { const r = await chat(comm.analysisPrompt(list, { scopeLabel: pick.label }), { maxTokens: 1400, temperature: 0.2 }); rep = comm.parseAnalysis(r.text, list); model = r.model; } catch { rep = null; }
    }
    if (rep) rep.method = 'local chat model (' + model + ')'; else rep = comm.heuristicReport(all);
    const vids = db.prepare(`SELECT video_id id, title, total, stored, at FROM comment_fetches WHERE video_id IN (${pick.ids.map(() => '?').join(',')})`).all(...pick.ids).map(v => ({ ...v, at: new Date(v.at).toISOString() }));
    const data = { ...rep, scopeLabel: pick.label, videos: vids, comments: all.length, fetchErrors: rd.errors, source: 'Public comments read with yt-dlp (logged out, 1 request a second)' + (model ? ' + local ' + model : ' + keyword rules') };
    comm.saveReport(db, pick.key, data, now());
    return { scope: pick.key, at: new Date(now()).toISOString(), ...data };
  }
  async function commentReplies(args = {}, job) {
    const pick = commentVideos({ ...args, scope: args.videoId ? 'video' : 'own' });
    const rd = await readComments(pick.ids, job, args);
    const all = comm.loadComments(db, pick.ids);
    const open = comm.unanswered(all, Math.min(15, Number(args.max) || 10), { questionsFirst: true }); // questions first: they become reply offers in Needs me
    if (!open.length) return { drafts: [], note: 'There is no comment to answer: none were found, or your channel answered them all.', fetchErrors: rd.errors, at: new Date(now()).toISOString() };
    if (job) job.step = `Drafting ${open.length} replies with the local chat model`;
    let r = await chat(comm.replyPrompt(open), { maxTokens: 1200, temperature: 0.6 });
    let drafts = comm.parseReplies(r.text, open);
    if (!drafts.length) { if (job) job.step = 'Drafting again (the first answer was not clean JSON)'; r = await chat(comm.replyPrompt(open), { maxTokens: 1200, temperature: 0.3 }); drafts = comm.parseReplies(r.text, open); }
    if (!drafts.length) throw new Error('The local model did not return usable drafts. Try again.');
    const data = { drafts, unanswered: open.length, model: r.model, fetchErrors: rd.errors, note: 'Drafts only. Copy one, open the comment on YouTube and post it yourself if you like it. LimeSauce never posts.', source: 'Public comments (yt-dlp) + local ' + r.model };
    comm.saveReport(db, 'replies', data, now());
    return { scope: 'replies', at: new Date(now()).toISOString(), ...data };
  }

  // ---------- thumbnail in a mock search page (row 32) ----------
  const thumbLimiter = createLimiter();
  async function thumbData(id) {
    if (!/^[\w-]{11}$/.test(String(id))) return null;
    const dir = path.join(dataDir, 'yt-cache', 'thumbimg'); fs.mkdirSync(dir, { recursive: true });
    const f = path.join(dir, id + '.jpg');
    if (!fs.existsSync(f)) {
      try {
        const buf = await thumbLimiter.run(async () => { const r = await fetchImpl(`https://i.ytimg.com/vi/${id}/mqdefault.jpg`, { signal: AbortSignal.timeout(15000) }); if (r.status === 429) { const e = new Error('429'); e.rateLimited = true; throw e; } if (!r.ok) throw new Error('HTTP ' + r.status); return Buffer.from(await r.arrayBuffer()); });
        fs.writeFileSync(f, buf);
      } catch { return null; }
    }
    return 'data:image/jpeg;base64,' + fs.readFileSync(f).toString('base64');
  }
  async function searchMock({ keyword, ownVideoId = '', n = 8 } = {}, job) {
    const k = String(keyword || '').toLowerCase().trim();
    if (!k) throw new Error('Type a keyword first.');
    let kd = q.keyword(k);
    if (!kd.found || !(kd.top || []).length) { if (job) job.step = 'Searching YouTube for the keyword first'; await inspect({ keyword: k }); kd = q.keyword(k); }
    if (!kd.found) throw new Error('No search results stored for that keyword.');
    const top = (kd.top || []).filter(v => v.id !== ownVideoId).slice(0, Math.max(3, Math.min(12, Number(n) || 8)));
    const out = [];
    for (const [i, v] of top.entries()) { if (job) job.step = `Loading thumbnails (${i + 1} of ${top.length})`; out.push({ id: v.id, title: v.title, channel: v.channel, views: v.views, ageDays: v.ageDays, duration: v.duration, thumb: await thumbData(v.id) }); }
    let own = null;
    if (ownVideoId) { const c = q.videoCard(String(ownVideoId)); own = { id: ownVideoId, title: c && c.title || '', channel: c && c.channel || OWN_CHANNEL.name, views: c && c.views, ageDays: c && c.ageDays, duration: c && c.duration, thumb: await thumbData(ownVideoId), own: true }; }
    return { keyword: k, results: out, own, source: 'Real top results for the keyword from our index (yt-dlp search) with their public thumbnails', at: kd.at || new Date(now()).toISOString() };
  }

  function readOauth() { try { return JSON.parse(fs.readFileSync(OAUTH_FILE, 'utf8')); } catch { return null; } }
  function writeOauth(o) { fs.writeFileSync(OAUTH_FILE, JSON.stringify(o)); }
  const oauthPending = new Map();

  async function accessToken() {
    const o = readOauth();
    if (!o || !o.refresh_token) throw new Error('YouTube Analytics is not connected.');
    if (o.access_token && o.expires_at > now() + 60000) return o.access_token;
    const r = await fetchImpl('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: o.client_id, client_secret: o.client_secret, refresh_token: o.refresh_token, grant_type: 'refresh_token' }) });
    const j = await r.json();
    if (!r.ok) throw new Error('Google refused the refresh: ' + (j.error || r.status));
    writeOauth({ ...o, access_token: j.access_token, expires_at: now() + (j.expires_in || 3600) * 1000 });
    return j.access_token;
  }

  const api = {
    ping: () => ({ ok: true, at: new Date(now()).toISOString() }),
    stats: () => ({ ok: true, ...q.indexStats(), jobs: listJobs(), niches: NICHES, competitors: COMPETITORS, own: OWN_CHANNEL, formulas: FORMULAS, extension: { port: PORT } }),
    jobs: () => ({ ok: true, jobs: listJobs() }),
    crawl: ({ plan = 'light', minutes = 20 } = {}) => crawl(['nightly', 'light', 'dense', 'enrich-own', 'rescore'].includes(plan) ? plan : 'light', Math.max(1, Math.min(120, Number(minutes) || 20))),
    cancel: ({ id }) => { const j = jobs.get(String(id)); if (!j || j.status !== 'running') return { ok: false, error: 'No running job with that id.' }; if (j.proc) try { j.proc.kill(); } catch {} j.status = 'cancelled'; j.step = 'Cancelled'; return { ok: true }; },
    firstRead,
    inspect: (a) => startJob('inspect', String(a.keyword || '').toLowerCase().trim(), () => inspect(a)),
    keyword: ({ keyword }) => ({ ok: true, ...q.keyword(keyword) }),
    keywords: () => ({ ok: true, keywords: q.keywordList() }),
    // Thumbnails for the inspector's top five: local cache first, then i.ytimg.com through the shared thumb limiter.
    opportunityThumbs: async ({ ids = [] } = {}) => { const out = {}; for (const id of (Array.isArray(ids) ? ids : []).map(String).filter(i => /^[\w-]{11}$/.test(i)).slice(0, 5)) out[id] = await thumbData(id); return { ok: true, thumbs: out, source: 'i.ytimg.com mqdefault, cached in yt-cache/thumbimg' }; },
    // Ranked opportunities from the cache only; the one permitted refresh is inspect({ keyword, refresh: true }).
    opportunities: (a = {}) => ({ ok: true, ...q.opportunities({ niche: a.niche, type: a.type, maxAgeDays: a.maxAgeDays, limit: a.limit }), jobs: listJobs().filter(j => j.kind === 'inspect') }),
    outliers: (a = {}) => ({ ok: true, ...q.outliers(a) }),
    exportCsv: (a = {}) => ({ ok: true, ...q.outliersCsv(a), filename: 'studio-iq-outliers-' + new Date(now()).toISOString().slice(0, 10) + '.csv' }),
    trends: (a = {}) => ({ ok: true, ...q.trends(a), alerts: q.alerts({ limit: 30 }) }),
    competitors: () => ({ ok: true, ...q.competitors() }),
    addCompetitor: ({ id, name }) => { if (!/^UC[\w-]{22}$/.test(String(id || ''))) return { ok: false, error: 'Use a channel id that starts with UC.' }; index.upsertChannel({ id, name: String(name || '').slice(0, 60), role: 'competitor' }); db.prepare(`UPDATE channels SET role='competitor' WHERE id=?`).run(id); return { ok: true }; },
    removeCompetitor: ({ id }) => { db.prepare(`UPDATE channels SET role='discovered' WHERE id=? AND role='competitor'`).run(String(id || '')); return { ok: true }; },
    channel: ({ id = OWN_CHANNEL.id } = {}) => { const c = q.channelSummary(String(id)); return c ? { ok: true, ...c } : { ok: false, error: 'Channel not in the index yet.' }; },
    myChannel: () => { const c = q.channelSummary(OWN_CHANNEL.id); return { ok: true, channel: c, bestTime: q.bestTime({ niche: myTopic() }), bestTimeAll: q.bestTime({}), earnings: q.earnings({}), analytics: { connected: !!(readOauth() || {}).refresh_token, hasClient: !!(readOauth() || {}).client_id } }; },
    videoSeo: () => {
      const thumbs = {};
      const dir = path.join(dataDir, 'yt-cache', 'thumbs');
      try { for (const f of fs.readdirSync(dir)) if (f.endsWith('.txt')) thumbs[f.slice(0, -4)] = fs.readFileSync(path.join(dir, f), 'utf8').trim() || null; } catch {}
      return { ok: true, ...q.videoSeo({ thumbTexts: thumbs }) };
    },
    enrichOwn: () => crawl('enrich-own', 10),
    tagRanks: (a) => startJob('tagranks', String(a.videoId || ''), () => tagRanks(a)),
    ranks: () => ({ ok: true, ...q.ranks() }),
    addRank: ({ keyword }) => { const k = String(keyword || '').toLowerCase().trim().slice(0, 100); if (!k) return { ok: false, error: 'Type a keyword.' }; db.prepare('INSERT OR IGNORE INTO rank_targets VALUES (?,?)').run(k, now()); return { ok: true }; },
    removeRank: ({ keyword }) => { db.prepare('DELETE FROM rank_targets WHERE keyword=?').run(String(keyword || '')); return { ok: true }; },
    checkRanks: () => startJob('ranks', 'rank tracker', async (job) => {
      const c = crawler(15 * 60000);
      const ks = db.prepare('SELECT keyword FROM rank_targets').all().map(r => r.keyword);
      let failed = 0;
      for (const [i, k] of ks.entries()) { if (job.status !== 'running') break; job.step = `Searching "${k}" (${i + 1} of ${ks.length})`; if (!await c.keyword(k, { tracked: 1, n: 50, suggestCount: null })) failed++; }
      if (failed && failed === ks.length) throw new Error('YouTube did not answer. Try again in a minute.');
      return { ...q.ranks(), failed };
    }),
    ideas: ({ day } = {}) => { const days = q.ideaDays(); const d = day || (days[0] && days[0].day) || new Date(now()).toISOString().slice(0, 10); return { ok: true, day: d, days, ideas: q.ideasFor(d), formula: FORMULAS.idea }; },
    makeIdeas: (a = {}) => startJob('ideas', a.group || 'fireplace', () => makeIdeas(a)),
    coach: (a) => startJob('coach', String(a.question || '').slice(0, 40), () => coach(a)),
    bestTime: (a = {}) => ({ ok: true, ...q.bestTime(a) }),
    earnings: () => ({ ok: true, ...q.earnings({}) }),
    translate: (a = {}) => startJob('translate', String(a.title || '').slice(0, 30), async () => {
      const langs = (Array.isArray(a.langs) && a.langs.length ? a.langs : ['Spanish', 'Portuguese', 'German', 'French', 'Japanese']).slice(0, 8).map(String);
      const title = String(a.title || '').slice(0, 100), description = String(a.description || '').slice(0, 1500);
      if (!title) throw new Error('Type a title first.');
      const r = await chat([
        { role: 'system', content: 'Translate YouTube titles and descriptions. Keep names, numbers and timestamps (0:00) unchanged. Titles under 100 characters. No em dashes. Reply with JSON only: {"<language>": {"title": "...", "description": "..."}}' },
        { role: 'user', content: `Languages: ${langs.join(', ')}\nTitle: ${title}\nDescription:\n${description}` },
      ], { maxTokens: 1800, temperature: 0.2 });
      const t = String(r.text || ''); const i = t.indexOf('{'), j = t.lastIndexOf('}');
      let out = {}; try { out = JSON.parse(t.slice(i, j + 1)); } catch { throw new Error('The local model did not return clean JSON. Try again.'); }
      const rows = Object.entries(out).map(([lang, v]) => ({ lang, title: String(v && v.title || '').replace(/\u2014/g, ', ').slice(0, 100), description: String(v && v.description || '').replace(/\u2014/g, ', ') }));
      return { rows, model: r.model, source: 'local ' + r.model, at: new Date(now()).toISOString() };
    }),
    stealFormat: (a = {}) => startJob('format', String(a.id || ''), async () => {
      const id = String(a.id || '');
      if (!/^[\w-]{11}$/.test(id)) throw new Error('Pick a YouTube video from the index.');
      const card = q.videoCard(id);
      if (!card.inIndex) throw new Error('That video is not in the index yet. Add it first.');
      const full = db.prepare('SELECT description, chapters FROM videos WHERE id=?').get(id) || {};
      const facts = fmtLib.formatFacts({ ...card, description: full.description, chapters: full.chapters });
      const r = await chat(fmtLib.stealPrompt(facts, a.niche || myTopic() || undefined), { maxTokens: 1200, temperature: 0.5 });
      return { id, title: card.title, channel: card.channel, ...fmtLib.parseFormat(r.text), facts, model: r.model, source: 'Studio IQ index facts, local ' + r.model, at: new Date(now()).toISOString() };
    }),
    draftSeo: (a = {}) => startJob('draftseo', String(a.topic || '').slice(0, 30), async () => {
      const topic = String(a.topic || '').trim(), keyword = String(a.keyword || '').toLowerCase().trim().slice(0, 100);
      if (!topic) throw new Error('Say what the video is about first.');
      const kd = keyword ? q.keyword(keyword) : { found: false };
      const tagsIn = keyword ? (api.tagSuggest({ keyword }).tags || []) : [];
      const r = await chat(fmtLib.draftSeoPrompt({ topic, keyword, tags: tagsIn, top: kd.found ? kd.top : [] }), { maxTokens: 1200, temperature: 0.5 });
      const d = fmtLib.parseSeo(r.text);
      const check = q.seoScore({ title: d.title, description: d.description, tags: JSON.stringify(d.tags), chapters: 0, duration: 0 }, { keyword, thumbText: null });
      return { ...d, keyword, score: check.score, checks: check.checks, model: r.model, source: (kd.found ? 'top-ranking titles and tags for "' + keyword + '" from the index, ' : '') + 'local ' + r.model, at: new Date(now()).toISOString() };
    }),
    titleScore: ({ title, keywords = [] }) => ({ ok: true, ...score.titleScore(String(title || ''), { keywords }) }),
    seoCheck: ({ title = '', description = '', tags = [], chapters = 0, duration = 0, keyword = '', thumbText = '' }) => ({ ok: true, ...q.seoScore({ title, description, tags: JSON.stringify(tags), chapters, duration }, { keyword, thumbText: thumbText || null }) }),
    tagSuggest: ({ keyword }) => {
      const k = String(keyword || '').toLowerCase().trim();
      const kd = q.keyword(k);
      const fromTop = new Map();
      if (kd.found) for (const t of kd.top) { const v = db.prepare('SELECT tags FROM videos WHERE id=?').get(t.id); let tg = []; try { tg = JSON.parse(v && v.tags || '[]'); } catch {} for (const x of tg) { const key = x.toLowerCase(); fromTop.set(key, (fromTop.get(key) || 0) + 1); } }
      const sugg = kd.found ? [...kd.matching, ...kd.related].map(s => s.keyword) : [];
      const tags = pack.tagsFrom([k, ...sugg.slice(0, 12), ...[...fromTop].sort((a, b) => b[1] - a[1]).map(x => x[0]).slice(0, 12)]);
      return { ok: true, keyword: k, tags, fromTopVideos: [...fromTop].sort((a, b) => b[1] - a[1]).slice(0, 20).map(([tag, n]) => ({ tag, videos: n })), source: kd.found ? 'YouTube suggestions + tags of the top-ranking videos in our index' : 'Inspect the keyword first for suggestion-based tags', at: kd.at || null };
    },
    social: (a) => startJob('social', String(a.url || ''), async () => ideasLib.socialOutliers({ url: a.url, ytdlp, index, q })),
    videoCard: ({ id }) => ({ ok: true, ...q.videoCard(String(id || '')) }),
    videoCards: ({ ids = [] }) => ({ ok: true, cards: (Array.isArray(ids) ? ids : []).slice(0, 60).map(i => String(i)).filter(i => /^[\w-]{11}$/.test(i)).map(i => q.videoCard(i)) }),
    indexVideo: ({ id }) => startJob('indexVideo', String(id || ''), async () => {
      const vid = String(id || '');
      if (!/^[\w-]{11}$/.test(vid)) throw new Error('Not a YouTube video id.');
      const m = await data.video(vid, { ttl: 0, fresh: true });
      if (!m.ok) throw new Error(m.error);
      index.saveVideoMeta(m.data);
      if (m.data.channelId) await crawler(3 * 60000).crawlChannel({ id: m.data.channelId, name: m.data.channel }, { n: 60, role: 'discovered' });
      return q.videoCard(vid);
    }),
    oauthStatus: () => { const o = readOauth() || {}; return { ok: true, hasClient: !!o.client_id, connected: !!o.refresh_token, connectedAt: o.connected_at || null, channelTitle: o.channel_title || null }; },
    oauthSetClient: ({ clientId, clientSecret }) => {
      const id = String(clientId || '').trim(), sec = String(clientSecret || '').trim();
      if (!/\.apps\.googleusercontent\.com$/.test(id) || sec.length < 10) return { ok: false, error: 'Paste the Client ID (ends in .apps.googleusercontent.com) and Client secret of your own Desktop OAuth client.' };
      writeOauth({ client_id: id, client_secret: sec }); return { ok: true };
    },
    oauthStart: () => {
      const o = readOauth(); if (!o || !o.client_id) return { ok: false, error: 'Add your own OAuth client first.' };
      const state = crypto.randomBytes(12).toString('hex');
      const verifier = crypto.randomBytes(32).toString('base64url');
      oauthPending.set(state, verifier);
      return { ok: true, url: ideasLib.oauthUrl({ clientId: o.client_id, redirect: `http://127.0.0.1:${PORT}/oauth/callback`, state, challenge: crypto.createHash('sha256').update(verifier).digest('base64url') }) };
    },
    oauthDisconnect: () => { try { fs.unlinkSync(OAUTH_FILE); } catch {} return { ok: true }; },
    commentAnalysis: (a = {}) => startJob('comments', String(a.scope || 'own') + (a.videoId ? ':' + a.videoId : ''), (job) => commentAnalysis(a, job)),
    commentReplies: (a = {}) => startJob('replies', String(a.videoId || 'own'), (job) => commentReplies(a, job)),
    commentReports: () => ({ ok: true, reports: comm.latestReports(db) }),
    // Comment funnel (Mission Control comment-funnel.cjs): every stored public comment on the owner's own videos, no model.
    ownComments: () => {
      comm.ensureSchema(db);
      const vids = db.prepare('SELECT video_id id, title, at, stored FROM comment_fetches WHERE channel_id=? ORDER BY at DESC').all(OWN_CHANNEL.id);
      const comments = comm.loadComments(db, vids.map((v) => v.id)).map((c) => ({ id: c.id, videoId: c.videoId, videoTitle: c.videoTitle, author: c.author, authorIsUploader: c.authorIsUploader, parent: c.parent, text: c.text, likes: c.likes, publishedAt: c.publishedAt, url: 'https://www.youtube.com/watch?v=' + c.videoId + '&lc=' + c.id }));
      return { ok: true, comments, videos: vids.map((v) => ({ ...v, at: new Date(v.at).toISOString() })) };
    },
    // Read comments again on the most commented own videos (yt-dlp, logged out, 1 request a second). No model.
    commentRefresh: (a = {}) => startJob('commentread', 'own', async (job) => { const pick = commentVideos({ scope: 'own', limit: Math.min(20, Number(a.limit) || 10) }); const r = await readComments(pick.ids, job, { refresh: !!a.force, maxAgeMs: 6 * 3600000 }); return { videos: pick.ids.length, fetched: r.fetched, errors: r.errors }; }),
    searchMock: (a = {}) => startJob('searchmock', String(a.keyword || '') + ':' + String(a.ownVideoId || ''), (job) => searchMock(a, job)),
    growth: ({ id = OWN_CHANNEL.id } = {}) => ({ ok: true, ...liveLib.growth(db, String(id), { now: now() }) }),
    live: ({ id = OWN_CHANNEL.id } = {}) => startJob('live', String(id), () => liveLib.live({ db, data, index, channelId: String(id), now })),
    interest: (a = {}) => startJob('interest', String(a.keyword || '').toLowerCase().trim(), () => interestLib.interest(a.keyword, { refresh: !!a.refresh })),
    watch: (a = {}) => startJob('watch', String(a.videoId || ''), async (job) => {
      // Never throws on a non-zero exit: yt-dlp can fail the captions (429) and still save the video.
      const run = (exe, args, o = {}) => new Promise((resolve) => execFile(exe, args, { env: nodeEnv(), windowsHide: true, maxBuffer: 64 * 1024 * 1024, timeout: o.timeoutMs || 180000 }, (err, stdout, stderr) => resolve({ code: err ? (err.code ?? 1) : 0, stdout: String(stdout || ''), stderr: String(stderr || '') })));
      const vision = a.vision === false ? null : require('./post-vision.cjs').createVision({ maxWaitMs: Math.max(1, Math.min(30, Number(a.visionWaitMin) || 10)) * 60000 });
      const r = await watchLib.watchVideo({ videoId: String(a.videoId || ''), ytdlp, run, workDir: path.join(dataDir, 'yt-cache', 'watch'), vision, chat, onStep: (t) => { job.step = t; } });
      try { fs.writeFileSync(path.join(dataDir, 'yt-cache', 'watch', r.videoId, 'report.json'), JSON.stringify(r, null, 1)); } catch { /* cache only */ }
      return r;
    }),
    broll: ({ q = '', kind = null, limit = 12 } = {}) => { const items = brollItems(); const hits = brollLib.search(items, String(q).slice(0, 200), { limit: Math.max(1, Math.min(40, Number(limit) || 12)), kind: kind === 'video' || kind === 'image' ? kind : null }); return { ok: true, q, hits: hits.map((h) => ({ ...h, url: require('./assets-core.cjs').fileUrl(h.file) })), library: items.length, byCaption: items.reduce((a, it) => { a[it.captionFrom] = (a[it.captionFrom] || 0) + 1; return a; }, {}), source: 'Your own media: Creative Studio prompts, Faceless scene lines, local vision captions', at: new Date(now()).toISOString() }; },
    brollDescribe: (a = {}) => startJob('brolldescribe', 'library', async (job) => { const items = brollItems(true); const r = await brollLib.describeMissing(db, items, require('./post-vision.cjs').createVision({ maxWaitMs: Math.max(1, Math.min(30, Number(a.visionWaitMin) || 10)) * 60000 }), { max: Math.max(1, Math.min(40, Number(a.max) || 12)), onStep: (t) => { job.step = t; } }); brollCache = null; return r; }),
    achievements: ({ id = OWN_CHANNEL.id } = {}) => { const r = ach.achievements(db, q, String(id), { now: now() }); return r ? { ok: true, ...r } : { ok: false, error: 'Channel not in the index yet.' }; },
    analytics: async ({ days = 28 } = {}) => {
      const at = await accessToken();
      const end = new Date(now()).toISOString().slice(0, 10), start = new Date(now() - days * 86400000).toISOString().slice(0, 10);
      const u = 'https://youtubeanalytics.googleapis.com/v2/reports?' + new URLSearchParams({ ids: 'channel==MINE', startDate: start, endDate: end, metrics: 'views,estimatedMinutesWatched,averageViewDuration,subscribersGained,subscribersLost', dimensions: 'day', sort: 'day' });
      const r = await fetchImpl(u, { headers: { authorization: 'Bearer ' + at } });
      const j = await r.json();
      if (!r.ok) return { ok: false, error: 'YouTube Analytics: ' + ((j.error && j.error.message) || r.status) };
      return { ok: true, columns: (j.columnHeaders || []).map(c => c.name), rows: j.rows || [], source: 'YouTube Analytics API (your own OAuth client)', at: new Date(now()).toISOString() };
    },
  };

  async function oauthCallback(url, res) {
    const st = url.searchParams.get('state'), code = url.searchParams.get('code');
    const verifier = oauthPending.get(st);
    const page = (msg) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(`<!doctype html><meta charset="utf-8"><title>Studio IQ</title><body style="font:15px system-ui;padding:40px">${msg}</body>`); };
    if (!verifier || !code) return page('This sign-in link is not valid any more. Start again from the YouTube page.');
    oauthPending.delete(st);
    const o = readOauth();
    const r = await fetchImpl('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ code, client_id: o.client_id, client_secret: o.client_secret, redirect_uri: `http://127.0.0.1:${PORT}/oauth/callback`, grant_type: 'authorization_code', code_verifier: verifier }) });
    const j = await r.json();
    if (!r.ok || !j.refresh_token) return page('Google did not return a refresh token (' + (j.error || r.status) + '). Try again.');
    writeOauth({ ...o, refresh_token: j.refresh_token, access_token: j.access_token, expires_at: now() + (j.expires_in || 3600) * 1000, connected_at: new Date(now()).toISOString() });
    page('YouTube Analytics is connected. You can close this tab and go back to LimeSauce.');
  }

  function handler(req, res) {
    const send = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(obj)); };
    let url; try { url = new URL(req.url, 'http://127.0.0.1'); } catch { return send(400, { ok: false, error: 'Bad address.' }); }
    if (req.socket.remoteAddress && !/^(::ffff:)?127\.0\.0\.1$|^::1$/.test(req.socket.remoteAddress)) return send(403, { ok: false });
    if (process.env.SIQ_LOG) console.error(new Date().toISOString(), req.method, url.pathname, req.headers.origin || '');
    // The browser overlay is a chrome-extension:// origin; allow it (and only it) through CORS and
    // Chrome's local-network preflight. The token check below still applies to every call.
    const origin = String(req.headers.origin || '');
    if (/^chrome-extension:\/\/[a-p]{32}$/.test(origin)) {
      res.setHeader('access-control-allow-origin', origin);
      res.setHeader('access-control-allow-headers', 'content-type, x-siq-token');
      res.setHeader('access-control-allow-methods', 'POST, GET, OPTIONS');
      res.setHeader('access-control-allow-private-network', 'true');
      res.setHeader('vary', 'origin');
      if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
    }
    if (url.pathname === '/health') return send(200, { ok: true, app: 'studio-iq' });
    if (url.pathname === '/oauth/callback') return oauthCallback(url, res).catch(e => send(500, { ok: false, error: e.message }));
    const m = /^\/api\/(\w+)$/.exec(url.pathname);
    if (!m || req.method !== 'POST') return send(404, { ok: false, error: 'Not found.' });
    const given = String(req.headers['x-siq-token'] || '');
    const x = Buffer.from(given), y = Buffer.from(tokenValue); // as bytes: one odd letter in a header is longer than it looks
    if (x.length !== y.length || !crypto.timingSafeEqual(x, y)) return send(401, { ok: false, error: 'Wrong or missing pairing code. Copy it again in LimeSauce: YouTube, browser add-on.' });
    const fn = api[m[1]];
    if (!fn) return send(404, { ok: false, error: 'Unknown call.' });
    let body = '';
    req.on('data', (d) => { body += d; if (body.length > 1e6) req.destroy(); });
    req.on('end', async () => {
      let args = {}; try { args = body ? JSON.parse(body) : {}; } catch { return send(400, { ok: false, error: 'Bad JSON.' }); }
      try { send(200, await fn(args || {})); } catch (e) { send(200, { ok: false, error: String(e && e.message || e) }); }
    });
  }

  return { catchUp, handler, api, jobs, listJobs, coach, makeIdeas, inspect, commentAnalysis, commentReplies, warmBaseStats: () => { try { q.warmBaseStats(); } catch { /* stale or empty index; next real call rebuilds */ } }, warmOpportunities: () => { try { q.opportunities({}); } catch { /* stale or empty index; next real call rebuilds */ } } };
}

if (require.main === module) {
  const db = openDb(process.env.SIQ_DB || defaultDbPath());
  const s = createServer({ db });
  const srv = http.createServer(s.handler);
  srv.on('error', (e) => { console.error('studio-iq-server: ' + e.message); process.exit(e.code === 'EADDRINUSE' ? 0 : 1); });
  srv.listen(PORT, '127.0.0.1', () => {
    console.error('studio-iq-server on 127.0.0.1:' + PORT);
    // Start on the per-video summary once the health probe that started this server is answered, and keep it
    // current while a refresh writes new snapshots, so opening YouTube only reads what is ready.
    setTimeout(s.catchUp, 1000);
    setInterval(s.catchUp, 30000).unref();
  });
}

module.exports = { createServer, token, PORT, TOKEN_FILE };
