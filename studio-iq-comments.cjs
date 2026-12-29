'use strict';
// Studio IQ comments: public comments read with yt-dlp (logged out, 1 request a
// second), stored in studio-iq.db, then analysed by the local 27B into themes,
// questions, requests and sentiment. Every quote shown is a real comment: the
// model only returns comment numbers, never text we display as a quote.
// Reply drafts are for the owner to copy into YouTube himself. Nothing here posts,
// likes, hearts or writes anything to YouTube.

const SCHEMA = `
CREATE TABLE IF NOT EXISTS comments (
  id TEXT PRIMARY KEY, video_id TEXT, parent TEXT, author TEXT, author_is_uploader INTEGER DEFAULT 0,
  text TEXT, likes INTEGER, published_at INTEGER, pinned INTEGER DEFAULT 0, hearted INTEGER DEFAULT 0, fetched_at INTEGER
);
CREATE INDEX IF NOT EXISTS comments_video ON comments(video_id);
CREATE TABLE IF NOT EXISTS comment_fetches (video_id TEXT PRIMARY KEY, at INTEGER, total INTEGER, stored INTEGER, title TEXT, channel_id TEXT);
CREATE TABLE IF NOT EXISTS comment_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT, scope TEXT, at INTEGER, data TEXT
);
`;

function ensureSchema(db) { db.exec(SCHEMA); }

/** yt-dlp arguments: top comments plus a few replies each, only the fields we use. */
function commentArgs(videoId, { max = 120, replies = 4 } = {}) {
  return ['--skip-download', '--write-comments', '--no-warnings', '--sleep-requests', '1',
    '--extractor-args', `youtube:max_comments=${max},all,${replies * 10},${replies};comment_sort=top`,
    '-O', '%(.{id,title,channel_id,channel,comment_count,comments})j', 'https://www.youtube.com/watch?v=' + videoId];
}

function parseComments(stdout) {
  const line = String(stdout || '').trim().split(/\r?\n/).filter(l => l.startsWith('{')).pop();
  if (!line) throw new Error('yt-dlp returned no comment data.');
  const j = JSON.parse(line);
  const comments = (j.comments || []).filter(c => c && c.id && c.text).map(c => ({
    id: String(c.id), parent: c.parent && c.parent !== 'root' ? String(c.parent) : null, author: String(c.author || ''),
    authorIsUploader: !!c.author_is_uploader, text: String(c.text).slice(0, 2000), likes: Number.isFinite(c.like_count) ? c.like_count : 0,
    publishedAt: Number.isFinite(c.timestamp) ? c.timestamp * 1000 : null, pinned: !!c.is_pinned, hearted: !!c.is_favorited,
  }));
  return { video: { id: j.id, title: j.title || '', channelId: j.channel_id || '', channel: j.channel || '', commentCount: Number.isFinite(j.comment_count) ? j.comment_count : null }, comments };
}

function saveComments(db, video, comments, at = Date.now()) {
  ensureSchema(db);
  const ins = db.prepare(`INSERT OR REPLACE INTO comments (id, video_id, parent, author, author_is_uploader, text, likes, published_at, pinned, hearted, fetched_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
  db.exec('BEGIN');
  try {
    for (const c of comments) ins.run(c.id, video.id, c.parent, c.author, c.authorIsUploader ? 1 : 0, c.text, c.likes, c.publishedAt, c.pinned ? 1 : 0, c.hearted ? 1 : 0, at);
    db.prepare(`INSERT OR REPLACE INTO comment_fetches VALUES (?,?,?,?,?,?)`).run(video.id, at, video.commentCount, comments.length, video.title, video.channelId);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return comments.length;
}

function loadComments(db, videoIds) {
  ensureSchema(db);
  if (!videoIds.length) return [];
  return db.prepare(`SELECT c.*, f.title FROM comments c LEFT JOIN comment_fetches f ON f.video_id=c.video_id WHERE c.video_id IN (${videoIds.map(() => '?').join(',')}) ORDER BY c.likes DESC`).all(...videoIds)
    .map(r => ({ id: r.id, videoId: r.video_id, videoTitle: r.title, parent: r.parent, author: r.author, authorIsUploader: !!r.author_is_uploader, text: r.text, likes: r.likes, publishedAt: r.published_at, pinned: !!r.pinned, hearted: !!r.hearted }));
}

// ---------- heuristics (no LLM; also the fallback) ----------
const POS = /\b(love|loved|beautiful|amazing|awesome|great|best|perfect|fire|dope|relax(ing|ed)?|calm(ing)?|peaceful|cozy|thank(s| you)|goat|legend|banger|hard|vibes?|nice|gorgeous|incredible|favou?rite|good)\b|❤|🔥|😍|🙏|💯/i;
const NEG = /\b(hate|boring|bad|worst|trash|annoying|loud|ads?|fake|ai generated|ai slop|stolen|scam|clickbait|terrible|awful|stop|ruined|garbage|dislike|disappoint\w*|too short|cringe)\b|👎|😡/i;
const REQ = /\b(can you|could you|would you|please|pls|plz|make (a|an|more|one|another)|do (a|an|one|more)|part 2|next (video|one)|we need|need (a|more)|upload (more|the)|drop (the|a|it)|bring back|longer version|\d+ ?hours? version|more of (this|these))\b/i;
const QW = /^(how|what|why|when|where|who|which|is|are|can|could|does|do|did|will|would|anyone|anybody|any|somebody)\b/i;

function heuristic(c) {
  const t = c.text;
  const pos = POS.test(t), neg = NEG.test(t);
  return { question: /\?/.test(t) || QW.test(t.trim()), request: REQ.test(t), sentiment: pos && !neg ? 'positive' : neg && !pos ? 'negative' : neg && pos ? 'mixed' : 'neutral' };
}

const STOP = new Set('the a an and or but to of in on for is it this that i you me my your so just with at be are was its im be all have has not no yes lol like what how get got one up out can do dont more from they he she we us our them his her their there here when who will would about been really very much too also only then than'.split(' '));
function topWords(comments, n = 12) {
  const m = new Map();
  for (const c of comments) for (const w of new Set(String(c.text).toLowerCase().replace(/[^a-z0-9'\s]/g, ' ').split(/\s+/))) if (w.length > 2 && !STOP.has(w)) m.set(w, (m.get(w) || 0) + 1);
  return [...m].sort((a, b) => b[1] - a[1]).slice(0, n).map(([word, count]) => ({ word, count }));
}

function heuristicReport(comments) {
  const tops = comments.filter(c => !c.authorIsUploader);
  const lab = tops.map(c => ({ c, h: heuristic(c) }));
  const s = { positive: 0, neutral: 0, negative: 0, mixed: 0 };
  for (const x of lab) s[x.h.sentiment]++;
  const pick = (f) => lab.filter(f).slice(0, 8).map(x => quote(x.c));
  return {
    method: 'keyword rules (no LLM)', analysed: tops.length,
    sentiment: s,
    themes: topWords(tops, 8).map(w => ({ name: w.word, count: w.count, summary: `${w.count} comments mention "${w.word}"`, quotes: tops.filter(c => c.text.toLowerCase().includes(w.word)).slice(0, 2).map(quote) })),
    questions: pick(x => x.h.question), requests: pick(x => x.h.request),
    positive: pick(x => x.h.sentiment === 'positive').slice(0, 3), negative: pick(x => x.h.sentiment === 'negative').slice(0, 3), summary: null,
  };
}

const quote = (c) => ({ id: c.id, videoId: c.videoId, videoTitle: c.videoTitle, author: c.author, text: c.text, likes: c.likes, url: c.videoId ? `https://www.youtube.com/watch?v=${c.videoId}&lc=${encodeURIComponent(c.id)}` : null });

/** Comments sent to the model: top-level and replies, not the uploader's own, most liked first. */
function sample(comments, max = 120) {
  return comments.filter(c => !c.authorIsUploader && c.text.trim().length >= 3).sort((a, b) => b.likes - a.likes).slice(0, max);
}

function analysisPrompt(list, { scopeLabel = 'these videos' } = {}) {
  const lines = list.map((c, i) => `[${i + 1}] (${c.likes} likes${c.videoTitle ? ', on "' + String(c.videoTitle).slice(0, 60) + '"' : ''}) ${c.text.replace(/\s+/g, ' ').slice(0, 280)}`).join('\n');
  return [
    { role: 'system', content: 'You analyse YouTube comments for a creator. Use only the numbered comments. Refer to comments by their number; never rewrite or invent comment text. Plain words, no em dashes. Reply with JSON only.' },
    { role: 'user', content: `Comments on ${scopeLabel}:\n${lines}\n\nReturn JSON exactly like:\n{"summary":"two sentences on what viewers say","themes":[{"name":"short theme","summary":"one sentence","comments":[1,4]}],"questions":[3,9],"requests":[2],"positive":[1,5],"negative":[7]}\nthemes: 3 to 6, most common first, each with 1 to 4 comment numbers. questions: comments that ask something. requests: comments asking for a video, a version, a song or a change. positive / negative: every comment number that is clearly positive or clearly negative (the rest count as neutral).` },
  ];
}

function nums(a, n) { return [...new Set((Array.isArray(a) ? a : []).map(Number).filter(x => Number.isInteger(x) && x >= 1 && x <= n))]; }

/** Parse the model's JSON. Quotes are looked up by number, so they are always real comments. Null when unusable. */
function parseAnalysis(text, list) {
  const t = String(text || ''); const i = t.indexOf('{'), j = t.lastIndexOf('}');
  if (i < 0 || j <= i) return null;
  let o; try { o = JSON.parse(t.slice(i, j + 1)); } catch { return null; }
  const n = list.length; const by = (k) => list[k - 1];
  const themes = (Array.isArray(o.themes) ? o.themes : []).map(th => ({ name: String(th && th.name || '').replace(/\u2014/g, ', ').slice(0, 60), summary: String(th && th.summary || '').replace(/\u2014/g, ', ').slice(0, 240), count: nums(th && th.comments, n).length, quotes: nums(th && th.comments, n).slice(0, 4).map(k => quote(by(k))) })).filter(th => th.name && th.quotes.length);
  if (!themes.length) return null;
  const pos = nums(o.positive, n), neg = nums(o.negative, n).filter(k => !pos.includes(k));
  return {
    summary: String(o.summary || '').replace(/\u2014/g, ', ').slice(0, 500) || null,
    analysed: n,
    sentiment: { positive: pos.length, negative: neg.length, neutral: n - pos.length - neg.length, mixed: 0 },
    themes,
    questions: nums(o.questions, n).slice(0, 10).map(k => quote(by(k))),
    requests: nums(o.requests, n).slice(0, 10).map(k => quote(by(k))),
    positive: pos.slice(0, 3).map(k => quote(by(k))), negative: neg.slice(0, 3).map(k => quote(by(k))),
  };
}

/** Top-level comments on the owner's videos with no reply from the channel yet, most liked first (questions first when asked). */
function unanswered(comments, max = 10, { questionsFirst = false } = {}) {
  const answered = new Set(comments.filter(c => c.authorIsUploader && c.parent).map(c => c.parent));
  const q = (c) => (questionsFirst && heuristic(c).question ? 1 : 0);
  return comments.filter(c => !c.parent && !c.authorIsUploader && !answered.has(c.id) && c.text.trim().length >= 3).sort((a, b) => q(b) - q(a) || b.likes - a.likes || (b.publishedAt || 0) - (a.publishedAt || 0)).slice(0, max);
}

function replyPrompt(list, { channel = require('./owner-core.cjs').ownChannel().name || 'this channel', voice = 'warm, short, a real person, not a brand' } = {}) {
  const lines = list.map((c, i) => `[${i + 1}] on "${String(c.videoTitle || '').slice(0, 70)}": ${c.text.replace(/\s+/g, ' ').slice(0, 300)}`).join('\n');
  return [
    { role: 'system', content: `You draft replies to YouTube comments for ${channel}. Voice: ${voice}. One or two sentences, under 220 characters. Answer questions only with what the comment or video title says; if you do not know, say you will check. No links, no promises of dates, no hashtags, no em dashes, never repeat slurs or insults. Reply with JSON only.` },
    { role: 'user', content: `Comments:\n${lines}\n\nReturn JSON: [{"n":1,"reply":"..."}] with one reply per comment number.` },
  ];
}

const SLUR = /\bn[i1]gg?(a|er|as|ers|uh)\b|\bf[a@]gg?ots?\b|\bretard(ed)?\b/gi;
function cleanReply(s) { return String(s || '').replace(/\u2014|\u2013/g, ', ').replace(SLUR, (w) => w[0] + '*'.repeat(w.length - 1)).replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim().slice(0, 300); }

function parseReplies(text, list) {
  const t = String(text || '');
  // The model answers either [{"n":1,"reply":"..."}] or {"1":"...","2":"..."}; accept both.
  let a = null;
  const i = t.indexOf('['), j = t.lastIndexOf(']');
  if (i >= 0 && j > i) { try { a = JSON.parse(t.slice(i, j + 1)); } catch { a = null; } }
  if (!Array.isArray(a)) {
    const oi = t.indexOf('{'), oj = t.lastIndexOf('}');
    try { const o = JSON.parse(t.slice(oi, oj + 1)); a = Object.entries(o).map(([n, v]) => ({ n: Number(n), reply: typeof v === 'string' ? v : v && v.reply })); } catch { return []; }
  }
  const out = [];
  for (const r of Array.isArray(a) ? a : []) {
    const k = Number(r && r.n); const c = list[k - 1];
    const reply = cleanReply(r && r.reply);
    if (c && reply && !out.some(o => o.comment.id === c.id)) out.push({ comment: quote(c), reply });
  }
  return out;
}

/** Fetch one video's comments through the shared limiter (one yt-dlp call; yt-dlp itself sleeps 1 s between its page requests). */
async function fetchVideoComments({ runExe, ytdlp, limiter, videoId, max = 120 }) {
  if (!/^[\w-]{11}$/.test(String(videoId))) throw new Error('Not a YouTube video id.');
  const go = () => runExe(ytdlp, commentArgs(videoId, { max }), { timeoutMs: 180000 });
  const out = limiter ? await limiter.run(go) : await go();
  return parseComments(out);
}

function saveReport(db, scope, data, at = Date.now()) {
  ensureSchema(db);
  db.prepare('INSERT INTO comment_reports (scope, at, data) VALUES (?,?,?)').run(scope, at, JSON.stringify(data));
}
function latestReports(db) {
  ensureSchema(db);
  return db.prepare(`SELECT r.* FROM comment_reports r JOIN (SELECT scope, MAX(at) at FROM comment_reports GROUP BY scope) m ON m.scope=r.scope AND m.at=r.at ORDER BY r.at DESC`).all()
    .map(r => ({ scope: r.scope, at: new Date(r.at).toISOString(), ...JSON.parse(r.data) }));
}

module.exports = { SCHEMA, ensureSchema, commentArgs, parseComments, saveComments, loadComments, heuristic, heuristicReport, sample, analysisPrompt, parseAnalysis, unanswered, replyPrompt, parseReplies, cleanReply, fetchVideoComments, saveReport, latestReports, topWords };
