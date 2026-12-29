'use strict';
// Comments on several videos at once (upgrade 13). The owner picks 5 to 10 videos (Studio IQ outliers or pasted
// links); their public comments are read with yt-dlp --write-comments (logged out, capped per video,
// yt-dlp sleeps 1 s between its page requests and we wait between videos). The local 27B groups them into
// the topics people ask for, answering with comment numbers only so every quote shown is a real comment.
// Each topic is ranked by rules against the owner's findings and his own channel results
// (Studio IQ), with the formula shown. "Write a script" opens the Script tool prefilled.
// Read only: nothing is posted, liked or replied to.
const fs = require('node:fs');
const path = require('node:path');
const comm = require('./studio-iq-comments.cjs');
const { videoIdFrom, firstJsonObject, waitForGpu } = require('./script-library.cjs');

const DIR = 'comment-research';
const MAX_VIDEOS = 10;
const STOP = new Set('the a an and or but to of in on for is it this that i you me my your so just with at be are was its im all have has not no yes lol like what how get got one up out can do dont from they he she we us our them his her their there here when who will would about been really very much too also only then than more make video videos please song songs part next some any need want know think love good great man bro'.split(' '));
const noDash = (s) => String(s == null ? '' : s).replace(/\s*[\u2014\u2013]\s*/g, ', ');
const clip = (s, n) => noDash(s).replace(/\s+/g, ' ').trim().slice(0, n);
const terms = (s) => [...new Set(String(s || '').toLowerCase().replace(/[^a-z0-9'\s]/g, ' ').split(/\s+/).filter((w) => w.length > 3 && !STOP.has(w)))];

/** Pasted links / ids (any separator) -> unique ids, capped. */
function idsFrom(text, max = MAX_VIDEOS) {
  const out = [];
  for (const part of String(text || '').split(/[\s,]+/)) { const id = videoIdFrom(part); if (id && !out.includes(id)) out.push(id); }
  return out.slice(0, max);
}

/** Comments sent to the model: balanced across videos (most liked first in each), never the uploader's own. */
function balancedSample(byVideo, max = 160) {
  const lists = byVideo.map((v) => v.comments.filter((c) => !c.authorIsUploader && c.text.trim().length >= 8).sort((a, b) => b.likes - a.likes).map((c) => ({ ...c, videoId: v.video.id, videoTitle: v.video.title })));
  const out = []; let i = 0;
  while (out.length < max && lists.some((l) => l.length > i)) { for (const l of lists) if (l[i] && out.length < max) out.push(l[i]); i++; }
  return out;
}

function topicMessages(list, videos) {
  const vids = videos.map((v, i) => `V${i + 1}: "${clip(v.title, 80)}" (${v.channel || ''})`).join('\n');
  const vix = new Map(videos.map((v, i) => [v.id, i + 1]));
  const lines = list.map((c, i) => `[${i + 1}] (V${vix.get(c.videoId) || '?'}, ${c.likes} likes) ${c.text.replace(/\s+/g, ' ').slice(0, 240)}`).join('\n');
  return [
    { role: 'system', content: 'You read YouTube comments for a creator and find what viewers ask for. Use only the numbered comments; refer to them by number and never rewrite or invent comment text. Plain words, no em dashes. Reply with one JSON object only.' },
    { role: 'user', content: `Videos:\n${vids}\n\nComments:\n${lines}\n\nGroup the comments into the topics people ask for or want next: questions they want answered, videos or versions they request, things they want explained, complaints that point to a better video. Skip plain praise.\nReturn JSON exactly like {"topics":[{"name":"short topic","ask":"what viewers want, one sentence","comments":[3,8,12],"make":"a video title the creator could make that answers it","format":"short or long"}]}\n4 to 8 topics, biggest first, each with 2 or more comment numbers.` },
  ];
}

/** Model topics -> real comments by number. Accepts {topics:[...]} or an object keyed by number. */
function parseTopics(text, list) {
  const o = firstJsonObject(text); if (!o) return null;
  let arr = Array.isArray(o.topics) ? o.topics : Object.values(o).filter((x) => x && typeof x === 'object' && x.name);
  const n = list.length;
  const topics = arr.map((t) => {
    const nums = [...new Set((Array.isArray(t.comments) ? t.comments : []).map(Number).filter((k) => Number.isInteger(k) && k >= 1 && k <= n))];
    return { name: clip(t.name, 70), ask: clip(t.ask, 240), make: clip(t.make, 120), format: /long/i.test(String(t.format)) ? 'long' : 'short', comments: nums.map((k) => list[k - 1]) };
  }).filter((t) => t.name && t.comments.length >= 2);
  return topics.length ? topics : null;
}

const REQ_OR_Q = (c) => { const h = comm.heuristic(c); return h.request || h.question; };
/** No model: requests and questions grouped by the words they share (labelled as keyword rules). */
function ruleTopics(list) {
  const asks = list.filter(REQ_OR_Q);
  const used = new Set(); const topics = [];
  const counts = new Map();
  for (const c of asks) for (const w of terms(c.text)) counts.set(w, (counts.get(w) || 0) + 1);
  for (const [w, k] of [...counts].sort((a, b) => b[1] - a[1])) {
    if (k < 2 || topics.length >= 8) break;
    const cs = asks.filter((c) => !used.has(c.id) && terms(c.text).includes(w));
    if (cs.length < 2) continue;
    cs.forEach((c) => used.add(c.id));
    topics.push({ name: w, ask: `${cs.length} comments ask or request something about "${w}"`, make: '', format: 'short', comments: cs });
  }
  return topics;
}

/** What-worked lines from every findings note, without the hidden keys. */
function findingsLines(vaultRoot) {
  const dir = path.join(vaultRoot, require('./vault-layout.cjs').names().findings); const out = [];
  let files = []; try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.md')); } catch { return out; }
  for (const f of files) {
    const t = fs.readFileSync(path.join(dir, f), 'utf8');
    const m = /## What worked\s*\n([\s\S]*?)(\n## |$)/.exec(t);
    if (m) for (const l of m[1].split(/\r?\n/)) if (l.startsWith('- ')) out.push({ note: f.replace(/\.md$/, ''), text: l.slice(2).replace(/%%[^%]*%%/g, '').trim() });
  }
  return out;
}

/**
 * Rules ranking (shown in the UI): score = demand x spread + channel fit + findings fit.
 * demand = comments + likes/25 (likes part capped at 10); spread = 1 + share of the picked videos the topic shows up on;
 * channel fit = 3 per word shared with one of the owner's 10 best videos (by views a day), 6 max;
 * findings fit = 2 per What worked line that shares a word, 4 max.
 */
function rankTopics(topics, { videoCount = 1, channelVideos = [], findings = [] } = {}) {
  return topics.map((t) => {
    const likes = t.comments.reduce((a, c) => a + (c.likes || 0), 0);
    const vids = new Set(t.comments.map((c) => c.videoId)).size;
    const demand = t.comments.length + Math.min(10, likes / 25);
    const spread = 1 + vids / Math.max(1, videoCount);
    const words = terms(`${t.name} ${t.ask} ${t.make}`);
    const ch = channelVideos.map((v) => ({ v, shared: terms(v.title).filter((w) => words.includes(w)) })).filter((x) => x.shared.length).sort((a, b) => b.v.perDay - a.v.perDay);
    const fi = findings.map((f) => ({ f, shared: terms(f.text).filter((w) => words.includes(w)) })).filter((x) => x.shared.length);
    const channelFit = Math.min(6, ch.length * 3), findingsFit = Math.min(4, fi.length * 2);
    const score = Math.round((demand * spread + channelFit + findingsFit) * 10) / 10;
    const why = [`${t.comments.length} comments (${likes} likes) on ${vids} of ${videoCount} videos`];
    if (ch[0]) why.push(`your video "${clip(ch[0].v.title, 60)}" (${ch[0].v.perDay} views a day) shares "${ch[0].shared.slice(0, 3).join(', ')}"`);
    else why.push('no match in your best videos yet');
    if (fi[0]) why.push(`${fi[0].f.note}: "${clip(fi[0].f.text, 110)}" shares "${fi[0].shared.slice(0, 3).join(', ')}"`);
    else why.push('no findings line on this yet');
    return { ...t, likes, videos: vids, score, parts: { demand: Math.round(demand * 10) / 10, spread: Math.round(spread * 100) / 100, channelFit, findingsFit }, why,
      quotes: t.comments.slice().sort((a, b) => b.likes - a.likes).slice(0, 4).map((c) => ({ id: c.id, videoId: c.videoId, videoTitle: c.videoTitle, author: c.author, text: c.text.slice(0, 400), likes: c.likes, url: `https://www.youtube.com/watch?v=${c.videoId}&lc=${encodeURIComponent(c.id)}` })), comments: undefined };
  }).sort((a, b) => b.score - a.score);
}
const FORMULA = 'Score = demand x spread + channel fit + findings fit. Demand = comments in the topic + likes / 25 (at most 10 from likes). Spread = 1 + the share of the picked videos it shows up on. Channel fit = 3 per one of your 10 best videos (views a day) that shares a word with the topic, 6 at most. Findings fit = 2 per What worked line that shares a word, 4 at most. Rules over real numbers, not a model guess.';

function defaultRun(exe, args, { timeoutMs = 240000 } = {}) {
  const { execFile } = require('node:child_process');
  return new Promise((resolve, reject) => execFile(exe, args, { windowsHide: true, maxBuffer: 256 * 1024 * 1024, timeout: timeoutMs }, (err, out, errOut) => {
    if (err) { const e = new Error(String(errOut || err.message).trim().split(/\r?\n/).slice(-2).join(' ')); e.rateLimited = /\b429\b|too many requests/i.test(String(errOut)); return reject(e); }
    resolve(String(out));
  }));
}

/** createCommentTopics({dataDir, chat, run, ytdlp, gate, channelVideos, vaultRoot, now, sleep}) */
function createCommentTopics({ dataDir, chat = null, run = defaultRun, ytdlp = process.env.CC_YTDLP || require('./paths.cjs').YTDLP, gate = (o) => waitForGpu(o), channelVideos = async () => [], vaultRoot = null, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), betweenVideosMs = 3000, maxAgeMs = 3 * 86400000 }) {
  const dir = path.join(dataDir, DIR);
  const reportsFile = path.join(dataDir, 'comment-topics.json');
  const readReports = () => { try { return JSON.parse(fs.readFileSync(reportsFile, 'utf8')).reports || []; } catch { return []; } };

  async function fetchOne(id, { max = 150, refresh = false } = {}) {
    fs.mkdirSync(dir, { recursive: true });
    const f = path.join(dir, id + '.json');
    if (!refresh && fs.existsSync(f)) { const j = JSON.parse(fs.readFileSync(f, 'utf8')); if (now() - Date.parse(j.at) < maxAgeMs) return { ...j, cached: true }; }
    const out = await run(ytdlp, comm.commentArgs(id, { max, replies: 2 }), { timeoutMs: 240000 });
    const r = comm.parseComments(out);
    const rec = { video: r.video, comments: r.comments.slice(0, max * 3), at: new Date(now()).toISOString() };
    fs.writeFileSync(f, JSON.stringify(rec));
    return rec;
  }

  async function research({ videos = [], links = '', maxPerVideo = 150, useLlm = true, refresh = false } = {}, { onStep = () => {} } = {}) {
    const ids = [...new Set([...(videos || []).map((v) => videoIdFrom(v && (v.id || v))).filter(Boolean), ...idsFrom(links)])].slice(0, MAX_VIDEOS);
    if (ids.length < 2) return { ok: false, error: 'Pick at least 2 videos (5 to 10 works best).' };
    const cap = Math.max(20, Math.min(300, Number(maxPerVideo) || 150));
    const got = [], errors = [];
    for (const [i, id] of ids.entries()) {
      onStep(`Reading public comments with yt-dlp (${i + 1} of ${ids.length}, up to ${cap} each)`);
      try { const r = await fetchOne(id, { max: cap, refresh }); got.push(r); if (!r.cached && i < ids.length - 1) await sleep(betweenVideosMs); }
      catch (e) { errors.push({ videoId: id, error: clip(e.message, 200) }); }
    }
    if (!got.length) return { ok: false, error: 'No comments could be read' + (errors[0] ? ': ' + errors[0].error : '.'), errors };
    const vids = got.map((g) => ({ id: g.video.id, title: g.video.title, channel: g.video.channel, commentCount: g.video.commentCount, read: g.comments.length }));
    const list = balancedSample(got, 160);
    let topics = null, method = null, model = null;
    if (useLlm && chat) {
      onStep('Checking the GPU before asking the local chat model');
      const g = await gate({ onWait: onStep });
      if (g.ok) {
        onStep(`The local chat model is grouping ${list.length} comments into topics`);
        try {
          let r = await chat(topicMessages(list, vids), { maxTokens: 1500, temperature: 0.2 });
          topics = parseTopics(r.text, list);
          if (!topics) { onStep('Asking again (the first answer was not clean JSON)'); r = await chat(topicMessages(list, vids), { maxTokens: 1500, temperature: 0.1 }); topics = parseTopics(r.text, list); }
          model = r.model; if (topics) method = 'local chat model (' + model + ')';
        } catch (e) { errors.push({ videoId: null, error: 'Local chat model: ' + clip(e.message, 160) }); }
      } else errors.push({ videoId: null, error: g.error });
    }
    if (!topics) { topics = ruleTopics(list); method = 'keyword rules (the local chat model was not available; press Again later for model topics)'; }
    onStep('Ranking topics against your findings and channel results');
    let mine = []; try { mine = await channelVideos(); } catch { mine = []; }
    const fl = vaultRoot ? findingsLines(vaultRoot) : [];
    const ranked = rankTopics(topics, { videoCount: vids.length, channelVideos: mine, findings: fl });
    const rep = { id: 'ct-' + now().toString(36), at: new Date(now()).toISOString(), videos: vids, comments: got.reduce((a, g) => a + g.comments.length, 0), sampled: list.length, method, topics: ranked, formula: FORMULA, channelVideos: mine.length, findingsLines: fl.length, errors, source: `Public comments read with yt-dlp (logged out, up to ${cap} a video, 1 request a second) + ${method}` };
    const all = [rep, ...readReports()].slice(0, 12);
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(reportsFile, JSON.stringify({ reports: all }, null, 1));
    return { ok: true, report: rep };
  }

  return { research, fetchOne, list: () => ({ ok: true, reports: readReports() }) };
}

/** The owner's best videos by views a day, from a Studio IQ `channel` answer. */
function channelVideosFrom(ch) {
  const seen = new Set(); const out = [];
  for (const v of [...((ch && ch.best) || []), ...((ch && ch.trendingNow) || []), ...((ch && ch.mostViewed) || [])]) {
    if (!v || seen.has(v.id)) continue; seen.add(v.id);
    out.push({ id: v.id, title: v.title, views: v.views, perDay: Math.round((v.views || 0) / Math.max(1, v.ageDays || 1) * 10) / 10 });
  }
  return out.sort((a, b) => b.perDay - a.perDay).slice(0, 10);
}

module.exports = { createCommentTopics, idsFrom, balancedSample, topicMessages, parseTopics, ruleTopics, rankTopics, findingsLines, channelVideosFrom, FORMULA, MAX_VIDEOS, terms };
