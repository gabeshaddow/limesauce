// variants-core.cjs: "Make 10 versions and keep the winner" (DIRECTIVE-UPGRADES-16 item 5, Round 4A).
// From one finished reel (an Editor project, or a Clips / Faceless / Character reel / Editor export file) we plan
// N versions that each change ONE thing: the hook text, the first frame (a cold open), the caption look, the
// length, or the title and caption copy. The recipe (recipes-variants.cjs) renders every version through the
// Editor's one render path and lands each as Post Studio drafts tagged with a variant group. After a window
// (default 48 h from the first post) the results pick the winner: Post stats when Postiz reports them and
// Studio IQ readings of the published video (feedback-core reading()). The winner becomes a fresh draft for the
// main feed and an offer in Needs me ('Post the winner to the main feed'); the findings note records which
// change won. Nothing here posts, schedules or approves anything.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const r3 = (v) => Math.round(v * 1000) / 1000;
const readJson = (f, fb) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return fb; } };
const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); const t = f + '.tmp'; fs.writeFileSync(t, JSON.stringify(v, null, 1)); fs.renameSync(t, f); };
const median = (a) => { const s = a.filter(Number.isFinite).sort((x, y) => x - y); if (!s.length) return null; const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const noDash = (s) => String(s || '').replace(/[\u2013\u2014]/g, ',').replace(/\s+/g, ' ').trim();
const HOUR = 3600e3;

const KINDS = {
  hook: 'Hook text',
  open: 'First frame (cold open)',
  caption: 'Caption look',
  length: 'Length',
  title: 'Title and caption copy',
};
// Order the plan fills in, and how many of each at most (before topping up hooks and titles).
const ORDER = ['hook', 'open', 'caption', 'length', 'title'];
const CAPS = { hook: 3, open: 2, caption: 2, length: 2, title: 3 };
// Caption looks to try when the source has its own captions track (distinct looks first).
const CAPTION_LOOKS = ['podcast-clip', 'hiphop-interview', 'story-voice', 'hormozi-education'];

// ---------- the source ----------
const v1Of = (p) => (p.items || []).filter((it) => it.track === 'v1').sort((a, b) => a.start - b.start);
const itemEnd = (it) => r3(it.start + Math.max(0, it.outSec - it.inSec));
function durationOf(p) { let end = 0; for (const it of p.items || []) if (!/^a/.test(it.track)) end = Math.max(end, itemEnd(it)); return r3(end); }
/** A plain file as a one-clip project (Clips / Faceless / Character reel exports have their captions burned in). */
function projectFromFile(file, info, { name } = {}) {
  const portrait = info.h > info.w, square = info.h === info.w;
  const dims = square ? { width: 1080, height: 1080 } : portrait ? { width: 1080, height: 1920 } : { width: 1920, height: 1080 };
  const d = r3(Math.max(0.5, info.duration || 1));
  return { v: 2, name: name || path.basename(file).replace(/\.[^.]+$/, ''), ...dims, fps: Math.min(60, Math.round(info.fps || 30)) || 30, loudness: -14, preset: null,
    items: [{ id: 'var-src', track: 'v1', source: file, label: path.basename(file), start: 0, inSec: 0, outSec: d, srcDur: d, hasAudio: info.audio !== false }], texts: [], captions: { enabled: false, styleId: null, words: [] } };
}

// ---------- the plan ----------
/** Moments for a cold open, best first: the busiest stretches of words after the first quarter, the ending,
 *  then fixed points. max > 2 gives spares for the recipe's picture check (a whip pan reads as a blank frame). */
function moments(words, duration, len = 2.5, { max = 2 } = {}) {
  const out = [];
  const far = (a) => !out.some((m) => Math.abs(m.at - a) < len);
  const w = (words || []).filter((x) => x.e > x.s);
  if (w.length >= 4 && duration > len * 3) {
    const wins = [];
    for (let i = 0; i < w.length; i++) {
      const a = w[i].s; if (a < duration * 0.25 || a + len > duration - 0.3) continue;
      wins.push({ a, n: w.filter((x) => x.s >= a && x.e <= a + len).length });
    }
    wins.sort((x, y) => y.n - x.n || x.a - y.a);
    const busy = []; for (const x of wins) if (!busy.some((b) => Math.abs(b - x.a) < len)) busy.push(x.a);
    if (busy.length) out.push({ at: r3(busy[0]), len, why: 'the busiest line first' });
    const a2 = Math.max(0, w[w.length - 1].e - len);
    if (far(a2)) out.push({ at: r3(a2), len, why: 'the ending first' });
    for (const a of busy.slice(1)) if (far(a)) out.push({ at: r3(a), len, why: `the line at ${Math.round(a)} s first` });
  }
  for (const f of [0.4, 0.7, 0.55]) if (duration > len * 3) { const a = r3(duration * f); if (far(a)) out.push({ at: a, len, why: `the moment at ${Math.round(a)} s first` }); }
  return out.slice(0, max);
}
/** The source file and time under timeline time t (main track), for a picture check. */
function sourceFrameAt(p, t) { const at = sourceAt(p, t); return at ? { file: at.it.source, t: at.src } : null; }
/** Wrap a hook to short lines that fit the frame (drawtext does not wrap). */
function wrapHook(text, perLine = 18) {
  const words = noDash(text).split(' ').filter(Boolean); const lines = []; let cur = '';
  for (const w of words) { if (cur && (cur + ' ' + w).length > perLine) { lines.push(cur); cur = w; } else cur = cur ? cur + ' ' + w : w; }
  if (cur) lines.push(cur);
  return lines.slice(0, 3).join('\n');
}
/**
 * planVariants({ count, duration, hasCaptions, styleId, styles, hooks, titles, moments })
 * -> [{ n, kind, label, change }]. Every version changes exactly one thing from the source.
 */
function planVariants({ count = 10, duration = 0, hasCaptions = false, styleId = null, styles = CAPTION_LOOKS, hooks = [], titles = [], moments: ms = [] } = {}) {
  const n = Math.max(2, Math.min(20, Math.round(Number(count) || 10)));
  const pools = {
    hook: hooks.map((h) => ({ label: `Hook: "${noDash(h).slice(0, 60)}"`, change: { hook: noDash(h).slice(0, 80) } })),
    open: ms.map((m) => ({ label: `Cold open: ${m.why} (${m.at} s)`, change: { openAt: m.at, openLen: m.len } })),
    caption: hasCaptions ? styles.filter((s) => s && s !== styleId).map((s) => ({ label: `Captions in ${s}`, change: { styleId: s } })) : [],
    length: duration >= 12 ? [0.75, 0.55].map((f) => ({ label: `Cut to ${Math.round(f * 100)} % (${Math.round(duration * f)} s)`, change: { keep: f } })) : [],
    title: titles.map((t) => ({ label: `Title: "${noDash(t).slice(0, 70)}"`, change: { title: noDash(t).slice(0, 100) } })),
  };
  const taken = Object.fromEntries(ORDER.map((k) => [k, 0]));
  const out = [];
  const add = (k) => { const x = pools[k][taken[k]]; if (!x) return false; taken[k]++; out.push({ n: out.length + 1, kind: k, ...x }); return true; };
  // Round robin within the caps, then top up with hooks and titles (the cheapest one-thing changes).
  for (let round = 0; out.length < n && round < 6; round++) for (const k of ORDER) { if (out.length >= n) break; if (taken[k] < CAPS[k]) add(k); }
  for (const k of ['hook', 'title', 'open', 'caption', 'length']) while (out.length < n && add(k)) { /* top up */ }
  return out;
}

// ---------- one change applied to a copy of the project ----------
const clone = (x) => JSON.parse(JSON.stringify(x));
/** The item on the main track at timeline time t, and the source time there. */
function sourceAt(p, t) { for (const it of v1Of(p)) if (t >= it.start - 1e-6 && t < itemEnd(it) - 1e-6) return { it, src: r3(it.inSec + (t - it.start)) }; return null; }
function applyVariant(src, v) {
  const p = clone(src);
  const D = durationOf(p);
  p.name = `${String(src.name || 'Reel').slice(0, 80)} v${v.n} ${v.kind}`;
  p.id = undefined; p.ts = undefined;
  const c = v.change || {};
  if (v.kind === 'hook') {
    // A hook card for the first 2.4 s, at the top (the captions sit lower), on a dark box so it reads.
    p.texts = [...(p.texts || []).filter((t) => t.id !== 'var-hook'), { id: 'var-hook', text: wrapHook(c.hook).toUpperCase(), startSec: 0, endSec: r3(Math.min(2.4, D)), x: 0.5, y: 0.17, size: 0.058, color: '#FFFFFF', box: true }];
  } else if (v.kind === 'open') {
    // Cold open: a copy of the chosen moment plays first, then the whole reel from the start.
    const L = r3(Math.min(c.openLen || 2.5, Math.max(0.5, D - c.openAt))); const a = c.openAt;
    const pieces = []; let t = a;
    while (t < a + L - 1e-3) {
      const at = sourceAt(src, t); if (!at) break;
      const len = Math.min(a + L - t, itemEnd(at.it) - t);
      pieces.push({ ...clone(at.it), id: `${at.it.id}-open${pieces.length}`, start: r3(t - a), inSec: at.src, outSec: r3(at.src + len), tin: null, label: `Cold open ${r3(t)}-${r3(t + len)} s` });
      t = r3(t + len);
    }
    const L2 = r3(pieces.reduce((s, x) => s + (x.outSec - x.inSec), 0));
    p.items = [...pieces, ...p.items.map((it) => ({ ...it, start: r3(it.start + L2) }))];
    const w = (p.captions && p.captions.words) || [];
    if (w.length) p.captions.words = [...w.filter((x) => x.s >= a && x.e <= a + L2).map((x) => ({ ...x, s: r3(x.s - a), e: r3(x.e - a) })), ...w.map((x) => ({ ...x, s: r3(x.s + L2), e: r3(x.e + L2) }))];
    p.texts = (p.texts || []).map((x) => ({ ...x, startSec: r3(x.startSec + L2), endSec: r3(x.endSec + L2) }));
  } else if (v.kind === 'caption') {
    p.captions = { ...(p.captions || {}), styleId: c.styleId };
  } else if (v.kind === 'length') {
    // Keep the start (the hook stays), cut the tail at the end of a word near the target.
    const w = (p.captions && p.captions.words) || [];
    const target = D * (c.keep || 0.75);
    const lastWord = w.filter((x) => x.e <= target + 0.4).pop();
    const T = r3(lastWord ? Math.min(D, lastWord.e + 0.25) : target);
    p.items = p.items.filter((it) => it.start < T - 0.05).map((it) => (itemEnd(it) > T ? { ...it, outSec: r3(it.inSec + (T - it.start)) } : it));
    if (w.length) p.captions.words = w.filter((x) => x.s < T).map((x) => ({ ...x, e: r3(Math.min(x.e, T)) }));
    p.texts = (p.texts || []).filter((x) => x.startSec < T).map((x) => ({ ...x, endSec: r3(Math.min(x.endSec, T)) }));
  }
  return p;
}

// ---------- hooks and titles from the local 27B ----------
function ideaMessages({ title, transcript, n = 3 }) {
  return [
    { role: 'system', content: `You write test variants for a short vertical video. Answer with JSON only: {"hooks": [${n} different opening hook lines, each 3 to 7 words, shown on screen for 2 seconds], "titles": [${n} different post titles, each under 70 characters]}. Each one tries a different angle (a question, a bold claim, a number, curiosity). Plain words, no hashtags, no emoji, no em dashes, nothing the video does not show.` },
    { role: 'user', content: `Current title: ${String(title || '').slice(0, 120)}\nWhat is said: ${String(transcript || '').slice(0, 1600)}` },
  ];
}
function parseIdeas(text, n = 3) {
  const m = String(text || '').match(/\{[\s\S]*\}/); let j = {}; try { j = m ? JSON.parse(m[0]) : {}; } catch { j = {}; }
  const clean = (a, max) => [...new Set((Array.isArray(a) ? a : []).map((s) => noDash(String(s).replace(/^["'\s]+|["'\s]+$/g, '').replace(/#\S+/g, '')).slice(0, max)).filter((s) => s.length > 2))].slice(0, n);
  return { hooks: clean(j.hooks, 60), titles: clean(j.titles, 90) };
}
/** Plain fallbacks when the 27B is not answering: lines from the transcript, the title reworded. */
function fallbackIdeas({ title, words = [], n = 3 }) {
  const text = words.map((w) => w.w).join(' ');
  const sentences = text.split(/(?<=[.?!])\s+/).map((s) => noDash(s)).filter((s) => s.split(' ').length >= 3);
  const hooks = sentences.sort((a, b) => (b.includes('?') - a.includes('?')) || a.length - b.length).slice(0, n).map((s) => s.split(' ').slice(0, 7).join(' ').replace(/[.,]$/, ''));
  const base = noDash(title || 'This one');
  const titles = [base, `Wait for the end: ${base}`, `${base} (watch this)`].slice(0, n);
  return { hooks, titles };
}

// ---------- results and the winner ----------
/** The readings of one variant: Post stats (Postiz) for its published versions, Studio IQ readings of the same video. */
function readingsOfPostJob(job, siqReadings = []) {
  const out = [];
  for (const v of (job && job.versions) || []) {
    if (v.state !== 'published') continue;
    const st = v.stats || {};
    out.push({ source: 'post', platform: v.platform || null, publishedAt: v.publishedAt || null, views: Number(st.views) || 0, likes: Number(st.likes) || 0, comments: Number(st.comments) || 0, videoId: v.videoId || null });
  }
  for (const r of siqReadings) out.push({ source: 'studio-iq', platform: 'youtube', publishedAt: r.publishedAt, views: Number(r.views) || 0, likes: Number(r.likes) || 0, comments: Number(r.comments) || 0, videoId: r.id || null });
  return out;
}
/** One number per variant: views and engagement summed across platforms; YouTube counted once (Studio IQ wins over Post stats). */
function summarise(readings = [], now) {
  if (!readings.length) return null;
  const byPlat = new Map();
  for (const r of readings) { const k = r.platform || r.source; const old = byPlat.get(k); if (!old || r.source === 'studio-iq' || r.views > old.views) byPlat.set(k, r); }
  const rs = [...byPlat.values()];
  const pubs = rs.map((r) => Date.parse(r.publishedAt || '')).filter(Number.isFinite);
  if (!pubs.length) return null;
  const first = Math.min(...pubs);
  const views = rs.reduce((s, r) => s + r.views, 0), eng = rs.reduce((s, r) => s + r.likes + r.comments, 0);
  const hours = Math.max(1, (now - first) / HOUR);
  return { publishedAt: new Date(first).toISOString(), hours: Math.round(hours * 10) / 10, views, engagement: eng, perHour: Math.round((views / hours) * 100) / 100, engagementRate: views ? Math.round((eng / views) * 10000) / 10000 : 0, platforms: rs.map((r) => r.platform || r.source) };
}
/**
 * pickWinner(group, readingsByVariant, { now, windowH, minMeasured, clearLift })
 *  waiting  -> { status: 'waiting', reason, dueAt? }
 *  decided  -> { status: 'decided', winner, lift, clear, table, byKind, reason }
 * Fair comparison: views an hour since each version's own first post; engagement breaks ties.
 */
function pickWinner(group, readings = {}, { now = Date.now(), windowH = group.windowH || 48, minMeasured = 2, clearLift = 1.25 } = {}) {
  const rows = group.variants.map((v) => ({ v, s: summarise(readings[v.id] || [], now) }));
  const posted = rows.filter((r) => r.s);
  if (!posted.length) return { status: 'waiting', reason: 'No version is posted yet. Post the drafts you like from Post; the clock starts at the first post.' };
  const first = Math.min(...posted.map((r) => Date.parse(r.s.publishedAt)));
  const dueAt = first + windowH * HOUR;
  if (now < dueAt) return { status: 'waiting', dueAt: new Date(dueAt).toISOString(), reason: `Measuring: ${posted.length} of ${rows.length} versions posted; the winner is picked ${Math.round((dueAt - now) / HOUR)} h from now.` };
  if (posted.length < minMeasured) return { status: 'waiting', dueAt: new Date(dueAt).toISOString(), reason: `Only ${posted.length} version is posted; at least ${minMeasured} are needed to compare.` };
  const score = (r) => r.s.perHour * (1 + Math.min(0.25, r.s.engagementRate * 2));
  const ranked = posted.slice().sort((a, b) => score(b) - score(a) || b.s.engagementRate - a.s.engagementRate);
  const top = ranked[0]; const others = ranked.slice(1).map(score);
  const med = median(others) || 0;
  const lift = med > 0 ? Math.round((score(top) / med) * 100) / 100 : null;
  const clear = lift == null ? score(top) > 0 : lift >= clearLift;
  const byKind = {};
  for (const r of posted) (byKind[r.v.kind] = byKind[r.v.kind] || []).push(r.s.perHour);
  for (const k of Object.keys(byKind)) byKind[k] = Math.round(median(byKind[k]) * 100) / 100;
  const table = ranked.map((r) => ({ id: r.v.id, n: r.v.n, kind: r.v.kind, label: r.v.label, views: r.s.views, perHour: r.s.perHour, engagementRate: r.s.engagementRate, hours: r.s.hours }));
  const reason = `${KINDS[top.v.kind]} won: v${top.v.n} ${top.v.label}, ${top.s.views.toLocaleString('en-US')} views, ${top.s.perHour} an hour` + (lift ? `, ${lift}x the median of the other ${others.length}` : '') + (clear ? '' : ' (close: not a clear lead)');
  return { status: 'decided', winner: top.v.id, kind: top.v.kind, lift, clear, table, byKind, reason, decidedAt: new Date(now).toISOString() };
}
/** The findings line: which change won (goes under What worked in the source workflow's note). */
function findingsLine(group, d) {
  const w = group.variants.find((v) => v.id === d.winner);
  return { section: 'worked', made: `${group.variants.length} versions of "${String(group.title || '').slice(0, 80)}" (variant group ${group.id})`,
    result: `${KINDS[d.kind]} change won${d.clear ? '' : ' narrowly'}: v${w.n} ${w.label}; ${d.table[0].views} views, ${d.table[0].perHour} an hour over ${d.table[0].hours} h` + (d.lift ? `, ${d.lift}x the others' median` : '') + `. Medians by change: ${Object.entries(d.byKind).map(([k, x]) => `${k} ${x}`).join(', ')}`,
    source: 'variants-core pickWinner (Post stats, Studio IQ readings)', key: 'variants:' + group.id };
}
const WF_OF = { clips: 'clips', 'long-to-shorts': 'clips', faceless: 'faceless', 'faceless-breakout': 'faceless', 'character-reel': 'character', fireplace: 'fireplace', 'fireplace-video': 'fireplace', 'release-song': 'music', music: 'music' };

/** Studio IQ readings of the owner's own videos (videoSeo + channel lists), matched by video id or exact title. */
function siqReadingsFrom(siq, { reading = require('./feedback-core.cjs').reading, now = () => Date.now() } = {}) {
  let cache = null, cacheAt = 0;
  const rows = async () => {
    if (cache && now() - cacheAt < 10 * 60e3) return cache;
    const out = new Map();
    const take = (x) => { for (const v of Array.isArray(x) ? x : []) if (v && /^[A-Za-z0-9_-]{11}$/.test(String(v.id || '')) && v.title) out.set(v.id, { ...(out.get(v.id) || {}), ...v }); };
    try { const r = await siq.call('videoSeo', {}); if (r && r.ok !== false) for (const k of Object.keys(r)) take(r[k]); } catch { /* Studio IQ may be down */ }
    try { const r = await siq.call('channel', {}); if (r && r.ok !== false) for (const k of ['best', 'trendingNow', 'mostViewed', 'recent', 'videos']) take(r[k]); } catch { /* ignore */ }
    cache = [...out.values()]; cacheAt = now(); return cache;
  };
  return async ({ ids = [], title = '' } = {}) => {
    if (!siq) return [];
    const all = await rows(); const t = String(title || '').trim().toLowerCase();
    return all.filter((v) => ids.includes(v.id) || (t && String(v.title).trim().toLowerCase() === t)).map((v) => reading(v, now()));
  };
}

// ---------- the store and the watcher ----------
function createVariants({ dataDir, now = () => Date.now(), postStudio = null, siqReadings = async () => [], bus = null, findings = null, mainAccount = require('./owner-core.cjs').owner().mainAccount, log = () => {} }) {
  const file = path.join(dataDir, 'variant-groups.json');
  const load = () => readJson(file, { v: 1, groups: {} });
  const save = (d) => writeJson(file, d);
  function create(g) {
    const d = load();
    const id = g.id || 'vg-' + now().toString(36);
    d.groups[id] = { id, createdAt: new Date(now()).toISOString(), status: 'drafted', windowH: g.windowH || 48, account: g.account || mainAccount, title: g.title || '', source: g.source || null, workflow: g.workflow || null, jobId: g.jobId || null, sheet: g.sheet || null, variants: g.variants || [], decision: null };
    save(d); return d.groups[id];
  }
  const get = (id) => load().groups[id] || null;
  const list = () => Object.values(load().groups).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  async function readingsFor(g) {
    const out = {};
    for (const v of g.variants) {
      const j = postStudio && v.postJobId ? postStudio.job(v.postJobId) : null;
      const job = j && j.ok ? j.job : null;
      const ids = job ? (job.versions || []).map((x) => x.videoId).filter(Boolean) : [];
      let siq = []; try { siq = ids.length || v.title ? await siqReadings({ ids, title: v.title }) : []; } catch { siq = []; }
      out[v.id] = readingsOfPostJob(job, siq);
    }
    return out;
  }
  /** Decide one group when its window is over; the winner becomes a main-feed draft and an offer. */
  async function decide(id, { readings = null } = {}) {
    const d = load(); const g = d.groups[id];
    if (!g) return { ok: false, error: 'No such variant group.' };
    if (g.status === 'decided') return { ok: true, group: g, already: true };
    const rd = readings || await readingsFor(g);
    const res = pickWinner(g, rd, { now: now(), windowH: g.windowH });
    g.lastCheck = { at: new Date(now()).toISOString(), status: res.status, reason: res.reason };
    if (res.status !== 'decided') { g.status = res.status === 'waiting' && /Measuring/.test(res.reason) ? 'measuring' : g.status; save(d); return { ok: true, group: g, result: res }; }
    g.status = 'decided'; g.decision = res;
    const w = g.variants.find((v) => v.id === res.winner);
    // Drafts only: the winner goes to Post as a fresh draft for the main feed; the owner approves it himself there.
    if (postStudio && w && w.file && fs.existsSync(w.file)) {
      try {
        const r = postStudio.start({ item: { id: 'variant-winner:' + g.id, kind: 'clip', origin: 'Variants', file: w.file, title: w.title || g.title, hook: w.hook || '', variantGroup: g.id, variant: { n: w.n, kind: w.kind, label: w.label }, variantWinner: true }, accountIds: [g.account || mainAccount] });
        if (r && r.ok) g.winnerPostJobId = r.id;
      } catch (e) { log('winner draft failed: ' + e.message); }
    }
    save(d);
    if (findings && g.workflow) { try { findings.append(g.workflow, findingsLine(g, res)); } catch (e) { log('findings append failed: ' + e.message); } }
    if (bus) { try { bus.emit('variants.winner', { groupId: g.id, title: g.title, reason: res.reason, kind: res.kind, account: g.account || mainAccount, postJobId: g.winnerPostJobId || null }); } catch { /* the bus never breaks a decision */ } }
    return { ok: true, group: g, result: res };
  }
  async function check() {
    const out = [];
    for (const g of list()) if (g.status !== 'decided') out.push({ id: g.id, ...(await decide(g.id)).result });
    return out;
  }
  let timer = null;
  function watch(everyMs = 30 * 60e3) { if (timer) return; timer = setInterval(() => { check().catch(() => {}); }, everyMs); if (timer.unref) timer.unref(); setTimeout(() => check().catch(() => {}), 60e3).unref?.(); }
  return { create, get, list, decide, check, readingsFor, watch, file };
}

function registerVariantsIpc({ ipcMain, isLocked, lockedReply, variants }) {
  ipcMain.handle('cc:variants', async (_e, op, ...args) => {
    if (isLocked()) return lockedReply();
    if (op === 'list') return { ok: true, groups: variants.list() };
    if (op === 'get') { const g = variants.get(String(args[0] || '')); return g ? { ok: true, group: g } : { ok: false, error: 'No such variant group.' }; }
    if (op === 'check') return { ok: true, results: await variants.check() };
    return { ok: false, error: 'Unknown variants action.' };
  });
}

module.exports = { KINDS, ORDER, CAPS, CAPTION_LOOKS, planVariants, applyVariant, projectFromFile, moments, sourceFrameAt, wrapHook, durationOf, ideaMessages, parseIdeas, fallbackIdeas, readingsOfPostJob, summarise, pickWinner, findingsLine, WF_OF, siqReadingsFrom, createVariants, registerVariantsIpc };
