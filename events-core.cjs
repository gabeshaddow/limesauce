// Event bus (DIRECTIVE-NEXT-EVOLUTION Phase 2.5): tools emit events, rules turn them into OFFERS that wait
// in Agents > Needs me (and the Home Now strip). An offer is one click away from running; nothing here
// runs GPU work, posts, uploads or spends by itself. The only automatic write is data: a Studio IQ
// breakout also lands as an Opportunity (text in opportunities.json), as the directive asks.
//
// Events: outlier.found (Studio IQ breakout in
// The owner's niches), comment.question (a question on his video with a reply draft), song.created (new Music
// Generator song). Watchers emit them by polling Studio IQ and the asset library;
// first runs seed a silent baseline so old items never flood Needs me.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const readJson = (f, fb) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return fb; } };
const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); const t = f + '.tmp'; fs.writeFileSync(t, JSON.stringify(v, null, 1)); fs.renameSync(t, f); };
// Open cards at once, counted per type: breakouts can never push out a song, a result suggestion or a question.
const MAX_OPEN = 30;
const MAX_OPEN_OF = { 'outlier.found': 3 };
const KEEP_PER_TYPE = 200; // offers of one type kept in the file
const SONG_RETURN_MS = 30 * 86400000; // a folded song older than this stays folded

// A breakout is worth a card only when it is far above its channel AND really about its niche. YouTube > Outliers keeps
// its own wider rule. Channels found through one search carry that niche on every video, so "songs" alone let children's
// songs into "how songs were made".
const MIN_MULTIPLE = 3;
const GENRE_WORDS = new Set(['fireplace', 'lofi', 'jazz', 'rain']); // one of these names the topic by itself
const FILLER_WORDS = new Set(['how', 'what', 'why', 'when', 'who', 'best', 'was', 'were', 'are', 'made', 'make', 'making']); // never enough without a topic word
const topicWords = (s) => require('./yt-score.cjs').contentWords(String(s || '').replace(/\blo[\s-]fi\b/gi, 'lofi')).map((w) => (w.length > 3 && !w.endsWith('ss') ? w.replace(/s$/, '') : w));
/** The title names the niche: all its words, a genre word, or two shared words with at least one real topic word. */
function matchesNiche(title, niche) {
  const want = [...new Set(topicWords(niche))]; const have = new Set(topicWords(title));
  if (!want.length) return String(title || '').toLowerCase().includes(String(niche || '').toLowerCase().trim());
  const hit = want.filter((w) => have.has(w));
  return hit.length === want.length || hit.some((w) => GENRE_WORDS.has(w)) || (hit.length > 1 && hit.some((w) => !FILLER_WORDS.has(w)));
}
const worthACard = ({ title, niche, multiple }) => (Number(multiple) || 0) >= MIN_MULTIPLE && matchesNiche(title, niche);
/** The same check for a saved offer (its full title and niche are in the action, the multiple in the reason). */
const offerWorthACard = (o) => worthACard({ title: (o.action && o.action.topic) || o.title, niche: (o.action && o.action.niche) || '', multiple: (/([\d.]+)x their usual/.exec(String(o.why || '')) || [])[1] });
/** Newest first: past the limit of its type an open offer is folded (still in the file); past KEEP_PER_TYPE it is dropped. */
function trimOffers(offers) {
  const kept = {}; const open = {};
  return offers.filter((o) => {
    kept[o.type] = (kept[o.type] || 0) + 1; if (kept[o.type] > KEEP_PER_TYPE) return false;
    if (o.state === 'open') { open[o.type] = (open[o.type] || 0) + 1; if (open[o.type] > (MAX_OPEN_OF[o.type] || MAX_OPEN)) o.state = 'folded'; }
    return true;
  });
}
// Same question rule as the Comments tab (a '?' or a question word at the start: "does somebody know which lamp...").
const isQuestion = (t) => require('./studio-iq-comments.cjs').heuristic({ text: String(t || '') }).question;

// Fireplace, rain and other ambience videos have no talking, so there is no script to write. A title that asks or tells something does.
const AMBIENCE = /\b(fireplace|ambien(ce|t)|soundscapes?|(white|brown|pink) noise|(rain|nature|ocean|forest|fire|sleep) sounds?)\b/i;
const TALKING = /^\W*((how|why|what|when|who|i|we)(?!-)\b|top \d|learn\b)|\b(explained|tutorial|review|podcast|interview|history|story|stories|reasons|tips|facts|mistakes|guide|truth)\b|\?\W*$/i;
// Music counts too when the title says what it is for or how long it runs ("beats to relax to", "8 hours"), unless it is about making or learning it.
const MUSIC = /\b(lo[\s-]?fi|jazz|piano|rain|beats|music)\b/i;
const CUE = /\b(for|to)\s+((deep|better)\s+)?(sleep|sleeping|study|studying|relax|relaxing|relaxation|work|working|focus|reading)\b|(?<!\bin )\b\d+\s?(h|hrs?|hours?)\b/i;
const MAKING = /^\W*(making|learning|building)\b|\b(lesson|made|rise of)\b/i;
const noTalking = (title, niche) => !TALKING.test(title) && (AMBIENCE.test(title + ' ' + niche) || (MUSIC.test(title) && CUE.test(title) && !MAKING.test(title)));

/** A breakout offer: the owner's click opens YouTube > Scripts, or Make a video when nobody talks in it, with the topic filled in. Nothing starts until they press the button there. */
const breakoutOffer = ({ id, title, niche = '' }) => ({
  title: `Breakout: "${String(title).slice(0, 70)}"`, button: noTalking(title, niche) ? 'Make a video' : 'Write a script',
  action: { kind: 'page', page: noTalking(title, niche) ? 'studio?tab=textvideo' : 'youtube?tab=scripts', topic: String(title).slice(0, 200), niche: String(niche || '') }, page: 'studioiq', link: 'https://www.youtube.com/watch?v=' + id,
});
/** Saved offers keep their video. Ones from the removed Faceless recipe open a page that is there; ambience ones saved with a script button get theirs. */
function modernOffer(o) {
  if (o && o.type === 'outlier.found' && o.action && o.action.page === 'youtube?tab=scripts' && noTalking(o.action.topic || '', o.action.niche || '')) {
    const { button, action } = breakoutOffer({ title: o.action.topic, niche: o.action.niche });
    return { ...o, button, action: { ...o.action, page: action.page } };
  }
  if (!o || !o.action || o.action.recipe !== 'faceless-breakout') return o;
  const id = String((o.action.input && o.action.input.outlier) || String(o.key || '').replace(/^outlier:/, ''));
  const title = (/^Faceless Short from "([\s\S]*)"$/.exec(String(o.title || '')) || [])[1] || String(o.title || 'A breakout video');
  const niche = (/^Breakout in ([^:]+):/.exec(String(o.why || '')) || [])[1] || '';
  return { ...o, ...breakoutOffer({ id, title, niche }) };
}

/** Pure rules: event -> offer (or null). */
const RULES = {
  'outlier.found': (e) => ({
    ...breakoutOffer(e), key: 'outlier:' + e.id, type: 'outlier.found',
    why: `Breakout in ${e.niche}: ${e.channel}, ${Number(e.views || 0).toLocaleString('en-US')} views${e.multiple ? `, ${e.multiple}x their usual` : ''}. Saved to Opportunities.`,
  }),
  'comment.question': (e) => ({
    key: 'comment:' + e.commentId, type: 'comment.question', title: `Reply to ${e.author || 'a viewer'}: "${String(e.text).slice(0, 80)}"`,
    why: `Question on "${String(e.videoTitle || '').slice(0, 60)}". Draft: ${String(e.reply || '').slice(0, 160)}`, button: 'Copy reply',
    action: { kind: 'copy', text: String(e.reply || ''), link: e.url || null }, page: 'studioiq', link: e.url || null,
  }),
  // Comments turn into money (comment-funnel.cjs): a keyword comment made a lead with a reply and DM drafted.
  // One card per lead, ever (a second comment from the same person adds to the lead, not to Needs me). Nothing is sent.
  'comment.lead': (e) => ({
    key: 'lead:' + e.leadId, type: 'comment.lead', title: `${e.name || 'A viewer'} wants the ${String(e.offer || 'offer').slice(0, 60)} ("${e.word}")`,
    why: `${e.platform === 'youtube' ? 'YouTube' : e.platform} comment${e.videoTitle ? ` on "${String(e.videoTitle).slice(0, 50)}"` : ''}: "${String(e.text || '').slice(0, 100)}". Reply and DM drafted in Opportunities, nothing sent.`, button: 'Copy DM',
    action: { kind: 'copy', text: String(e.dm || ''), link: e.url || null }, page: 'opportunities', link: e.url || null,
  }),
  // An agent (MCP, Hermes, a recipe) asked for something only the owner may do: post, upload, publish, spend, message,
  // or stop a job it did not start. It waits here; the button only opens the page where the owner can do it himself.
  'agent.request': (e) => ({
    key: 'agent:' + e.key, type: 'agent.request', title: `${e.who || 'An agent'} asks: ${String(e.label || '').slice(0, 90)}`,
    why: `${String(e.detail || '').slice(0, 220)} Nothing was ${e.verb || 'done'}.`, button: e.page ? 'Open ' + (e.pageLabel || e.page) : 'Open',
    action: { kind: 'page', page: e.page || 'fleet' }, page: e.page || 'fleet',
  }),
  // The weekly results check proposes a change (style target, title rule, caption prompt, recipe default). The owner applies it or not.
  'feedback.candidate': (e) => ({
    key: 'feedback:' + e.id, type: 'feedback.candidate', title: String(e.title || 'Change suggested from your results').slice(0, 110),
    why: String(e.why || '').slice(0, 300), button: e.button || 'Apply',
    action: { kind: 'feedback', candidate: e.id }, page: e.page || 'projects',
  }),
  // 10 versions, keep the winner (variants-core.cjs): the results picked a winner; it is already a draft for the main feed.
  'variants.winner': (e) => ({
    key: 'variants:' + e.groupId, type: 'variants.winner', title: `Post the winner to the main feed: "${String(e.title || 'your reel').slice(0, 70)}"`,
    why: `${String(e.reason || '').slice(0, 220)} A draft for ${e.account || 'the main feed'} is ready in Schedule post. Nothing was posted.`, button: 'Open the draft',
    action: { kind: 'page', page: 'post', job: e.postJobId || null }, page: 'post',
  }),
  'song.created': (e) => ({
    key: 'song:' + e.file, type: 'song.created', title: `Release "${String(e.title || path.basename(e.file)).slice(0, 70)}"`,
    why: `New song from Music Generator${e.madeAt ? ' (' + String(e.madeAt).slice(0, 10) + (e.instrumental ? ', instrumental' : '') + ')' : ''}. Lyric video, clips, titles, thumbnail and drafts in one run?`, button: 'Release it',
    action: { kind: 'recipe', recipe: 'release-song', input: { song: e.file } }, page: 'music',
  }),
};

function createEvents({ dataDir, now = () => Date.now(), rules = RULES, ctx = {} }) {
  const file = path.join(dataDir, 'offers.json');
  const load = () => { const db = readJson(file, { v: 1, offers: [], seen: {} }); return { ...db, offers: (db.offers || []).map(modernOffer) }; };
  const listeners = new Map();
  const changeFns = new Set();
  const changed = () => { for (const fn of changeFns) { try { fn(); } catch { /* ignore */ } } };
  function on(type, fn) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(fn); return () => listeners.get(type).delete(fn); }
  /** Emit an event. Rules make at most one offer per key, ever (taken or dismissed offers never come back). */
  function emit(type, payload = {}) {
    for (const fn of listeners.get(type) || []) { try { fn(payload); } catch { /* a bad subscriber never breaks the bus */ } }
    const rule = rules[type]; if (!rule) return null;
    const offer = rule(payload, ctx); if (!offer) return null;
    const db = load();
    if (db.seen[offer.key]) return null;
    const o = { id: 'of-' + now().toString(36) + Math.random().toString(36).slice(2, 5), state: 'open', createdAt: new Date(now()).toISOString(), ...offer };
    db.seen[offer.key] = o.createdAt;
    db.offers = trimOffers([o, ...db.offers]); // keeps Needs me short
    writeJson(file, db); changed();
    return o;
  }
  const list = ({ all = false } = {}) => load().offers.filter((o) => all || o.state === 'open');
  function setState(id, state) {
    const db = load(); const o = db.offers.find((x) => x.id === id);
    if (!o) return { ok: false, error: 'No such offer.' };
    if (o.state !== 'open') return { ok: false, error: 'Already handled.' };
    o.state = state; o.at = new Date(now()).toISOString(); writeJson(file, db); changed();
    return { ok: true, offer: o };
  }
  /** The owner's click: returns the action for the renderer to perform (open the recipe launcher, copy a reply). */
  const take = (id) => setState(id, 'taken');
  const dismiss = (id) => setState(id, 'dismissed');
  /** A folded song or result suggestion that can still be used: the song file is there, the suggestion is the newest of its kind and unanswered. */
  function canReturn(o, candidates) {
    if (o.type === 'song.created') { const f = o.action && o.action.input && o.action.input.song; return !!f && now() - Date.parse(o.createdAt) < SONG_RETURN_MS && fs.existsSync(f); }
    if (o.type !== 'feedback.candidate') return false;
    const c = candidates[o.action && o.action.candidate]; if (!c || c.status !== 'waiting') return false;
    if (c.kind === 'recipe-default' && !require('./recipes.cjs').RECIPES.some((r) => r.id === c.recipe)) return false; // its recipe was removed, so the button would do nothing
    const about = (x) => String(x.key || '').replace(/:[^:]*$/, '');
    return !Object.values(candidates).some((x) => x !== c && about(x) === about(c) && String(x.at) > String(c.at));
  }
  /** Once at app start: fold open breakouts that no longer qualify, bring back what they had pushed out. Nothing is deleted. */
  function tidy() {
    const db = load(); const before = JSON.stringify(db.offers.map((o) => o.state));
    const candidates = readJson(path.join(dataDir, 'feedback.json'), {}).candidates || {};
    for (const o of db.offers) {
      if (o.state === 'open' && o.type === 'outlier.found' && !offerWorthACard(o)) o.state = 'folded';
      else if (o.state === 'folded' && canReturn(o, candidates)) o.state = 'open';
    }
    db.offers = trimOffers(db.offers);
    if (JSON.stringify(db.offers.map((o) => o.state)) === before) return false;
    writeJson(file, db); changed();
    return true;
  }
  /** Silent baseline: mark keys as seen without making offers (first run of a watcher). */
  function seed(keys) { const db = load(); for (const k of keys) if (!db.seen[k]) db.seen[k] = 'baseline'; writeJson(file, db); }
  const seenAny = (prefix) => Object.keys(load().seen).some((k) => k.startsWith(prefix));
  return { emit, on, list, take, dismiss, tidy, seed, seenAny, file, onChange: (fn) => { changeFns.add(fn); return () => changeFns.delete(fn); } };
}

// ---------- watchers (sources of events) ----------
/** Studio IQ breakouts at 3x or more that match the owner's niches (never his own; any length: few Shorts in his niches are marked relevant yet). The first poll is a silent baseline; at most 3 offers per poll. */
async function pollOutliers(bus, siq, { addOpportunity = null, max = 3 } = {}) {
  const r = await siq.call('outliers', { type: 'all', sort: 'vph', minMultiple: MIN_MULTIPLE, limit: 200 });
  if (!r || !r.ok) return { ok: false, error: (r && r.error) || 'YouTube research did not answer.' };
  const rows = (r.rows || []).filter((x) => x.role !== 'own' && x.niche && x.relevant !== false && worthACard(x));
  if (!bus.seenAny('outlier:')) { bus.seed(['outlier:baseline', ...rows.map((x) => 'outlier:' + x.id)]); return { ok: true, baseline: rows.length, offers: 0 }; }
  let n = 0;
  for (const x of rows) {
    if (n >= max) break;
    const o = bus.emit('outlier.found', x);
    if (o) { n++; if (addOpportunity) { try { addOpportunity({ ideas: [{ title: `Breakout: ${x.title}`.slice(0, 120), body: `Breakout in ${x.niche}: ${x.channel}, ${x.views} views. https://www.youtube.com/watch?v=${x.id}` }], question: 'YouTube breakout', mode: 'event', provider: 'studio-iq' }); } catch { /* data only */ } } }
  }
  return { ok: true, offers: n };
}
/** Questions in the latest reply-draft report become reply offers (drafts are never posted). */
async function pollComments(bus, siq, { max = 5 } = {}) {
  const r = await siq.call('commentReports', {});
  if (!r || !r.ok) return { ok: false };
  const drafts = (r.reports || []).filter((x) => x.scope === 'replies').flatMap((x) => x.drafts || []).filter((d) => d.comment && d.reply && isQuestion(d.comment.text));
  if (!bus.seenAny('comment:')) { bus.seed(drafts.map((d) => 'comment:' + d.comment.id)); return { ok: true, baseline: drafts.length, offers: 0 }; }
  let n = 0;
  for (const d of drafts) { if (n >= max) break; if (bus.emit('comment.question', { commentId: d.comment.id, author: d.comment.author, text: d.comment.text, videoTitle: d.comment.videoTitle, url: d.comment.url, reply: d.reply })) n++; }
  return { ok: true, offers: n };
}
/** Music Generator history record for a file (matched by file name): its style prompt and when it was made. */
function songInfo(file, history) {
  const name = path.basename(String(file || '')).toLowerCase();
  const r = (history || []).find((h) => (h.media || []).some((m) => m && String(m.filename || '').toLowerCase() === name));
  if (!r) return null;
  const style = String(r.prompt || '').replace(/\s*\[instrumental\]\s*/i, '').trim();
  return { style, instrumental: /\[instrumental\]/i.test(String(r.prompt || '')), madeAt: r.ts ? new Date(r.ts).toISOString() : null };
}
/** New songs in the asset library (Music Generator). `musicHistory()` (optional) names them by their style prompt. */
function pollSongs(bus, assets, { max = 2, musicHistory = null } = {}) {
  // Quick songs and sound effects (their own MusicStudio folder) are tries, not releases: no offer for those.
  const songs = assets.list({ types: ['audio'], origin: 'Music', limit: 5000 }).filter((s) => !/\/MusicStudio\/[^/]*$/i.test(String(s.file || ''))).slice(0, 40);
  if (!bus.seenAny('song:')) { bus.seed(songs.map((s) => 'song:' + s.file)); return { ok: true, baseline: songs.length, offers: 0 }; }
  let hist = []; try { hist = musicHistory ? musicHistory() || [] : []; } catch { hist = []; }
  let n = 0;
  for (const s of songs) {
    if (n >= max) break;
    const info = songInfo(s.file, hist);
    if (bus.emit('song.created', { file: s.file, title: info && info.style ? info.style : s.title, style: info && info.style, instrumental: info && info.instrumental, madeAt: info && info.madeAt })) n++;
  }
  return { ok: true, offers: n };
}

/** One register call in main.js: the bus, its watchers and cc:events (gated). */
function registerEventsIpc({ ipcMain, isLocked, lockedReply, dataDir, core = null, siq = null, assets = null, musicHistory = null, addOpportunity = null, recipeRuns = null, getWin = () => null, everyMs = 30 * 60000, setIntervalImpl = setInterval }) {
  const bus = createEvents({ dataDir });
  try { bus.tidy(); } catch { /* the cards stay as they were */ } // before anything listens, so a returning card sends no phone message
  const pollAll = async () => {
    const out = {};
    if (siq) { try { out.outliers = await pollOutliers(bus, siq, { addOpportunity }); } catch (e) { out.outliers = { ok: false, error: e.message }; } try { out.comments = await pollComments(bus, siq); } catch (e) { out.comments = { ok: false, error: e.message }; } }
    if (assets) { try { out.songs = pollSongs(bus, assets, { musicHistory }); } catch (e) { out.songs = { ok: false, error: e.message }; } }
    return out;
  };
  const t0 = setTimeout(pollAll, 60000); if (t0 && t0.unref) t0.unref();
  const t = setIntervalImpl(pollAll, everyMs); if (t && t.unref) t.unref();
  bus.onChange(() => { try { const w = getWin(); if (w && !w.isDestroyed()) require('./event-stream.cjs').emit('cc:events:changed', bus.list()); } catch { /* window gone */ } });
  const gate = (fn) => async (_e, ...a) => { if (isLocked()) return lockedReply(); try { return await fn(...a); } catch (err) { return { ok: false, error: String((err && err.message) || err) }; } };
  const OPS = {
    list: () => ({ ok: true, offers: bus.list() }),
    take: (id) => bus.take(String(id || '')),
    dismiss: (id) => bus.dismiss(String(id || '')),
    check: () => pollAll().then((r) => ({ ok: true, ...r, offers: bus.list() })),
  };
  ipcMain.handle('cc:events', gate((op, ...a) => (OPS[String(op || '')] ? OPS[String(op)](...a) : { ok: false, error: 'unknown op' })));
  return { bus, pollAll };
}

module.exports = { modernOffer, matchesNiche, worthACard, offerWorthACard, createEvents, RULES, pollOutliers, pollComments, pollSongs, songInfo, registerEventsIpc };
