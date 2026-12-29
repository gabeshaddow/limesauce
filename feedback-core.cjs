// Feedback loop (DIRECTIVE-NEXT-EVOLUTION Phase 5): published results flow back onto the projects and assets
// that produced them, a weekly comparison says what worked and why, and changes it suggests wait in Needs me
// as candidates. Nothing is applied without the owner's click (apply() refuses any other caller).
//
// Results: Studio IQ readings of the owner's own videos (views, views a day, likes, comments, his usual multiple),
// Post Studio stats when a published version carries them, viral style scores from recipe reviews.
// Candidates: a viral style target (duration from his best Shorts), the title rules and the caption prompt
// (a GEPA Evolve run whose winner still needs his approval in the Prompt Library), recipe defaults.
// State: %APPDATA%/CommandCenter/feedback.json. The weekly cron is scripts/feedback-weekly.cjs.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { ytId } = require('./projects-core.cjs');

const readJson = (f, fb) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return fb; } };
const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); const t = f + '.tmp'; fs.writeFileSync(t, JSON.stringify(v, null, 1)); fs.renameSync(t, f); };
const DAY = 86400000;
const median = (a) => { const s = a.filter((x) => Number.isFinite(x)).sort((x, y) => x - y); if (!s.length) return null; const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const pct = (a, p) => { const s = a.filter(Number.isFinite).sort((x, y) => x - y); if (!s.length) return null; return s[Math.min(s.length - 1, Math.max(0, Math.round((s.length - 1) * p)))]; };
const r1 = (x) => Math.round(x * 10) / 10;
const n0 = (x) => Number(x || 0).toLocaleString('en-US');
const EMOJI = /\p{Extended_Pictographic}/u;
const ytUrl = (id) => 'https://www.youtube.com/watch?v=' + id;

/** One reading of a video: views a day since it went up (the fair number for videos of different ages). */
function reading(v, now = Date.now()) {
  const pub = typeof v.publishedAt === 'number' ? v.publishedAt : Date.parse(v.publishedAt || '');
  const ageDays = Number.isFinite(pub) ? Math.max(1, (now - pub) / DAY) : null;
  return { id: v.id, title: v.title, isShort: !!v.isShort, duration: Number(v.duration) || null, publishedAt: Number.isFinite(pub) ? new Date(pub).toISOString() : null, ageDays: ageDays ? r1(ageDays) : null, views: Number(v.views) || 0, likes: v.likes ?? null, comments: v.comments ?? null, viewsPerDay: ageDays ? r1((Number(v.views) || 0) / ageDays) : null, multiple: v.multiple ?? null, url: ytUrl(v.id) };
}

/** Title traits we can read without a model. */
function traits(t) {
  const s = String(t || '');
  const opener = (s.split(/[:|]/)[0] || '').trim();
  return {
    emoji: EMOJI.test(s),
    moodOpener: /[:|]/.test(s) && opener.split(/\s+/).length <= 5 && /^(warm|escape|cozy|late|rainy|soft|slow|quiet)/i.test(opener),
    city: /tokyo|paris|new york|london|city/i.test(s),
    hoursInTitle: /\(\s*\d+\+?\s*hours?|\d+\s*hours?\)|\d+\+?\s*hours/i.test(s),
    words: s.split(/\s+/).filter(Boolean).length,
  };
}
const TRAIT_WORDS = { emoji: 'an emoji in the title', moodOpener: 'a short mood phrase before the colon (like "Settle In Tonight:")', city: 'a city in the title', hoursInTitle: 'the length in hours in the title' };

/** Split a group by a yes/no trait and compare median views a day. Returns only clear differences (2x, 2+ videos each side). */
function splits(rows, fns) {
  const out = [];
  for (const [key, fn] of Object.entries(fns)) {
    const yes = rows.filter((r) => fn(r)); const no = rows.filter((r) => !fn(r));
    if (yes.length < 2 || no.length < 2) continue;
    const a = median(yes.map((r) => r.viewsPerDay)); const b = median(no.map((r) => r.viewsPerDay));
    if (a == null || b == null) continue;
    const ratio = b > 0 ? a / b : a > 0 ? 99 : 1;
    if (ratio >= 2 || ratio <= 0.5) out.push({ key, yes: yes.length, no: no.length, withMedian: r1(a), withoutMedian: r1(b), ratio: r1(ratio), better: ratio >= 2 });
  }
  return out.sort((x, y) => Math.abs(Math.log(y.ratio)) - Math.abs(Math.log(x.ratio)));
}

/**
 * Compare what performed. rows = readings of the owner's own videos. Returns plain lines (with links) and candidates.
 * ctx: { styleId, style (effective duration target), recipeLength (current fireplace default seconds) }.
 */
function compare(rows, ctx = {}) {
  const lines = [];
  const candidates = [];
  const usable = rows.filter((r) => r.viewsPerDay != null && r.ageDays >= 2);
  // ---- fireplace jazz long videos ----
  const fire = usable.filter((r) => !r.isShort && /fireplace|jazz/i.test(r.title)).sort((a, b) => b.viewsPerDay - a.viewsPerDay);
  if (fire.length >= 3) {
    const best = fire[0]; const restMed = median(fire.slice(1).map((r) => r.viewsPerDay));
    lines.push(`Fireplace videos (${fire.length}): best is "${best.title}" with ${n0(best.views)} views, ${best.viewsPerDay} a day (${best.url}). The other ${fire.length - 1}: ${restMed} a day in the middle.`);
    const t = traits(best.title);
    const tr = splits(fire.map((r) => ({ ...r, t: traits(r.title) })), { emoji: (r) => r.t.emoji, moodOpener: (r) => r.t.moodOpener, city: (r) => r.t.city, hoursInTitle: (r) => r.t.hoursInTitle, long5h: (r) => (r.duration || 0) >= 5 * 3600 });
    for (const s of tr.slice(0, 3)) lines.push(`${s.key === 'long5h' ? 'Videos of 5 hours or more' : 'Titles with ' + TRAIT_WORDS[s.key]}: ${s.withMedian} a day vs ${s.withoutMedian} without (${s.yes} vs ${s.no} videos).`);
    lines.push(`Small sample: ${fire.length} videos, one clear winner, so treat this as a hint, not a rule.`);
    const titleSignals = tr.filter((s) => s.key !== 'long5h');
    if (titleSignals.length || restMed > 0 && best.viewsPerDay / restMed >= 3) {
      const top = fire.slice(0, 2).map((r) => r.title);
      const why = [`"${best.title}" gets ${best.viewsPerDay} views a day, the others ${restMed} in the middle.`, ...titleSignals.slice(0, 2).map((s) => `Titles with ${TRAIT_WORDS[s.key]}: ${s.withMedian} vs ${s.withoutMedian} a day.`), t.moodOpener ? 'It opens with a short mood phrase and names the room.' : ''].filter(Boolean).join(' ');
      candidates.push({ key: 'title-rules:' + best.id, kind: 'evolve', promptId: 'yt-title-rules', title: 'Teach the title rules what worked on your fireplace videos', why: why + ' Runs GEPA Evolve on the title rules with your best titles as examples; the winner still waits for your OK in the Prompt Library.', button: 'Run Evolve', examples: titleExamples(top), evidence: fire.slice(0, 5).map((r) => ({ title: r.title, url: r.url, viewsPerDay: r.viewsPerDay })) });
    }
    const len = tr.find((s) => s.key === 'long5h');
    if (len && ctx.recipeLength != null) {
      const want = len.better ? Math.round(median(fire.filter((r) => (r.duration || 0) >= 5 * 3600).map((r) => r.duration)) / 3600) * 3600 : 3 * 3600;
      if (want && Math.abs(want - ctx.recipeLength) >= 1800) candidates.push({ key: 'recipe-length:' + want, kind: 'recipe-default', recipe: 'fireplace-video', field: 'length', value: want, title: `Fireplace video: default length ${want / 3600} hours`, why: `${len.better ? 'Videos of 5 hours or more' : 'Shorter videos'} get ${len.better ? len.withMedian : len.withoutMedian} views a day vs ${len.better ? len.withoutMedian : len.withMedian}. The recipe now defaults to ${r1(ctx.recipeLength / 3600)} hours.`, button: `Use ${want / 3600} hours` });
    }
  }
  // ---- Shorts: how long the best ones run, against the account's viral style ----
  const shorts = usable.filter((r) => r.isShort && r.duration && r.ageDays <= 150).sort((a, b) => b.viewsPerDay - a.viewsPerDay);
  if (shorts.length >= 6) {
    const third = Math.max(2, Math.floor(shorts.length / 3));
    const top = shorts.slice(0, third); const bottom = shorts.slice(-third);
    const topDur = median(top.map((r) => r.duration)); const botDur = median(bottom.map((r) => r.duration));
    lines.push(`Shorts from the last 5 months (${shorts.length}): the best third get ${median(top.map((r) => r.viewsPerDay))} views a day and run ${topDur} s in the middle; the weakest third get ${median(bottom.map((r) => r.viewsPerDay))} and run ${botDur} s. Best: "${top[0].title}" (${top[0].url}).`);
    const emojiTop = top.filter((r) => EMOJI.test(r.title)).length; const emojiBot = bottom.filter((r) => EMOJI.test(r.title)).length;
    if (Math.abs(emojiTop - emojiBot) >= Math.ceil(third / 3)) lines.push(`Emoji in the title: ${emojiTop} of the best ${third}, ${emojiBot} of the weakest ${third}.`);
    const cur = ctx.style && ctx.style.duration;
    // Only when length separates the best from the weakest (25%+) AND the style aims somewhere else: otherwise
    // the best Shorts' length is just habit, not what made them work.
    const lengthMatters = topDur && botDur && Math.abs(topDur - botDur) / Math.max(topDur, botDur) >= 0.25;
    if (!lengthMatters) lines.push(`Length does not explain it: the best and the weakest Shorts run about the same (${topDur} s vs ${botDur} s), so no style change is suggested.`);
    if (lengthMatters && cur && cur.median && Math.abs(topDur - cur.median) / cur.median >= 0.25) {
      const lo = pct(top.map((r) => r.duration), 0.25); const hi = pct(top.map((r) => r.duration), 0.75);
      candidates.push({ key: `style-duration:${ctx.styleId}:${Math.round(topDur)}`, kind: 'style', styleId: ctx.styleId, target: 'duration', value: { lo, hi, median: topDur }, title: `${ctx.styleName || ctx.styleId} style: aim for about ${Math.round(topDur)} s`, why: `Your best Shorts run ${lo} to ${hi} s (${Math.round(topDur)} in the middle); the style aims for ${Math.round(cur.median)} s from the reference set. Weakest third run ${botDur} s.`, button: `Aim for ${Math.round(topDur)} s` });
    }
  }
  // What counts as 'something new' for the weekly message: a new best video, a new upload, a new suggestion (not daily number drift).
  const signature = JSON.stringify({ fire: fire.length ? [fire.length, fire[0].id] : null, shorts: (() => { const s = usable.filter((r) => r.isShort && r.duration && r.ageDays <= 150).sort((a, b) => b.viewsPerDay - a.viewsPerDay); return s.length ? [s.length, s[0].id] : null; })(), cands: candidates.map((c) => c.key).sort() });
  if (!candidates.some((c) => c.promptId === 'clips-caption')) lines.push('Caption prompt: no change suggested yet. None of the Shorts with results was captioned by LimeSauce, so there is nothing to learn from.');
  return { lines, candidates, signature };
}

function titleExamples(top) {
  const briefs = [
    { brief: 'A stone cottage living room in November, first frost on the windows, logs settling in the grate. Slow jazz piano and upright bass. 3 hours for reading and studying.', keywords: ['fireplace jazz', 'jazz for studying', 'cozy jazz'] },
    { brief: 'A city apartment at night, rain on tall windows, skyline lights, a fire in a modern fireplace. Soft saxophone and piano. 6 hours for relaxing and sleep.', keywords: ['cozy apartment', 'rainy night jazz', 'fireplace ambience'] },
    { brief: 'A log cabin in autumn, leaves outside, pine logs crackling. Warm jazz trio. 4 hours for a quiet evening.', keywords: ['autumn jazz', 'cozy cabin', 'fireplace jazz'] },
  ];
  return briefs.map((b) => ({ ...b, recent: top }));
}

/** Readings for the videos a project published, attached to the project (one per video per day). */
// findings (optional, upgrade 1): createFindings() instance; each measured project appends one performance line per day.
const KIND_WF = { fireplace: 'fireplace', clips: 'clips', faceless: 'faceless', song: 'music', music: 'music', post: 'post', character: 'character' };
function findingsLineFor(p, results, at) {
  const pub = results.filter((r) => r.role === 'published');
  if (!pub.length) return null;
  const sorted = pub.slice().sort((a, b) => (b.viewsPerDay || 0) - (a.viewsPerDay || 0));
  const mid = sorted[Math.floor(sorted.length / 2)];
  const fmt = (r) => `"${String(r.label).slice(0, 90)}" ${Number(r.views || 0).toLocaleString('en-US')} views, ${r.viewsPerDay} a day`;
  return { made: `${p.title} (${pub.length} published)`, result: `best ${fmt(sorted[0])}` + (sorted.length > 2 ? `; middle ${mid.viewsPerDay} a day; weakest ${fmt(sorted[sorted.length - 1])}` : ''), source: 'feedback-core measure, Studio IQ readings ' + String(at).slice(0, 10), key: `measure:${p.id}:${String(at).slice(0, 10)}` };
}
function measureProjects({ projects, cardOf, now = Date.now(), findings = null }) {
  let n = 0; const touched = [];
  for (const s of projects.list({ limit: 200 })) {
    const p = projects.get(s.id);
    const ids = [...new Set([...p.links.map((l) => l.videoId || ytId(l.url)), ...p.refs.filter((r) => r.startsWith('url:') || r.startsWith('yt:')).map((r) => r.split(':')[1])].filter((x) => /^[A-Za-z0-9_-]{11}$/.test(x || '')))];
    const results = [];
    for (const id of ids) {
      const c = cardOf(id); if (!c) continue;
      const r = reading(c, now);
      const source = !p.links.some((l) => (l.videoId || ytId(l.url)) === id);
      results.push({ source: 'studio-iq', role: source ? 'source' : 'published', ref: 'yt:' + id, at: new Date(now).toISOString(), label: (source ? 'Source video: ' : '') + r.title, url: r.url, views: r.views, viewsPerDay: r.viewsPerDay, likes: r.likes, comments: r.comments, multiple: r.multiple });
    }
    if (results.length) {
      projects.attach(p.id, { results }); n += results.length; touched.push(p.title);
      const wf = KIND_WF[p.kind]; const line = findings && wf ? findingsLineFor(p, results, new Date(now).toISOString()) : null;
      if (line) { try { findings.append(wf, line); } catch { /* never break a measure */ } }
    }
  }
  return { readings: n, projects: touched };
}

/** Post Studio stats (when a published version has them) and viral style scores onto assets. */
function attachAssetResults({ assets, postJobs = [], reviews = [] }) {
  let n = 0;
  if (!assets) return 0;
  for (const j of postJobs) for (const v of j.versions || []) {
    if (v.state !== 'published' || !v.stats || !j.content || !j.content.file) continue;
    const a = assets.byFile(j.content.file); if (!a) continue;
    assets.attach(a.id, { scores: { [`${v.platform}Views`]: v.stats.views ?? null }, published: [{ account: v.account, platform: v.platformLabel || v.platform, at: v.publishedAt || null, ref: (v.postizIds || [])[0] || null, state: 'published', stats: v.stats }] }); n++;
  }
  for (const r of reviews) for (const it of (r.review && r.review.items) || []) {
    if (it.styleScore == null || !it.file) continue;
    const a = assets.byFile(it.file); if (!a) continue;
    if (a.scores && a.scores.style === it.styleScore) continue;
    assets.attach(a.id, { scores: { style: it.styleScore } }); n++;
  }
  return n;
}

// Results-check lines -> the matching workflow's What worked section (upgrade 1). Fireplace and title lines, Shorts lines, caption lines.
function lessonWorkflow(line) {
  const l = String(line || '');
  if (/^(Fireplace videos|Titles with)/i.test(l)) return 'fireplace';
  if (/^(Shorts|Length does not)/i.test(l)) return 'clips';
  if (/^Caption prompt/i.test(l)) return 'post';
  return null;
}
function createFeedback({ dataDir, bus = null, now = () => Date.now(), findings = null }) {
  const file = path.join(dataDir, 'feedback.json');
  const load = () => { const d = readJson(file, null); return d && d.candidates ? d : { v: 1, runs: [], candidates: {} }; };
  /** Save a run; queue only candidates never seen before. Returns the new ones. */
  function record({ lines, candidates, readings = 0, signature = null }) {
    const d = load();
    const fresh = [];
    for (const c of candidates) {
      const id = 'fb-' + crypto.createHash('sha1').update(c.key).digest('hex').slice(0, 10);
      if (d.candidates[id]) continue;
      d.candidates[id] = { ...c, id, status: 'waiting', at: new Date(now()).toISOString() };
      fresh.push(d.candidates[id]);
    }
    const prev = d.runs[0];
    const sig = signature || JSON.stringify(lines);
    const changed = !prev || (prev.signature || JSON.stringify(prev.lines)) !== sig;
    d.runs = [{ at: new Date(now()).toISOString(), lines, readings, candidates: candidates.length, signature: sig }, ...d.runs].slice(0, 26);
    writeJson(file, d);
    if (findings && changed) for (const l of lines) { const wf = lessonWorkflow(l); if (!wf) continue; try { findings.append(wf, { section: 'worked', lesson: l, source: 'results check (feedback.json) ' + new Date(now()).toISOString().slice(0, 10), key: 'lesson:' + crypto.createHash('sha1').update(l).digest('hex').slice(0, 12) }); } catch { /* never break the results check */ } }
    if (bus) for (const c of fresh) bus.emit('feedback.candidate', { id: c.id, title: c.title, why: c.why, button: c.button, page: c.kind === 'evolve' ? 'memory' : c.kind === 'style' ? 'clips' : 'projects' });
    return { fresh, changed };
  }
  const latest = () => load().runs[0] || null;
  const candidates = () => Object.values(load().candidates);
  /** The owner's click applies one candidate. deps: { styles, recipeDefaults, evolve }. */
  async function apply(id, { caller = 'click', styles = null, recipeDefaults = null, evolve = null } = {}) {
    if (caller !== 'click') return { ok: false, error: 'Only you apply changes, with a click in LimeSauce.' };
    const d = load(); const c = d.candidates[id];
    if (!c) return { ok: false, error: 'No such suggestion.' };
    if (c.status !== 'waiting') return { ok: false, error: 'Already handled.' };
    let note = '';
    if (c.kind === 'style') {
      const s = styles && styles.get(c.styleId); if (!s) return { ok: false, error: 'That style is gone.' };
      const r = styles.save({ ...s, targetOverrides: { ...(s.targetOverrides || {}), [c.target]: c.value } }); if (!r.ok) return r;
      note = `${s.name} now aims for about ${Math.round(c.value.median)} s. Undo by resetting the style in Clips.`;
    } else if (c.kind === 'recipe-default') {
      if (!recipeDefaults) return { ok: false, error: 'Recipe defaults are not available.' };
      const f = recipeDefaults; const dd = readJson(f, {}); const k = c.recipe + ':last';
      dd[k] = { ...(dd[k] || {}), [c.field]: c.value }; writeJson(f, dd);
      note = `${c.recipe} now defaults to ${c.field} ${c.value}.`;
    } else if (c.kind === 'evolve') {
      if (!evolve) return { ok: false, error: 'Evolve is not set up.' };
      const r = evolve.start({ promptId: c.promptId, candidates: 6, examples: c.examples });
      if (!r || !r.ok) return { ok: false, error: (r && r.error) || 'Evolve did not start.' };
      if (r.promise) r.promise.catch(() => {});
      note = 'Evolve started on the title rules. Its best version waits for your OK in the Prompt Library; nothing changes until then.';
    } else return { ok: false, error: 'Unknown suggestion.' };
    c.status = 'applied'; c.appliedAt = new Date(now()).toISOString(); writeJson(file, d);
    return { ok: true, note };
  }
  function dismiss(id) { const d = load(); const c = d.candidates[id]; if (!c) return { ok: false, error: 'No such suggestion.' }; c.status = 'dismissed'; writeJson(file, d); return { ok: true }; }
  /** What worked and why, for the Home chat and Coach (with links). */
  function whatWorked() {
    const r = latest(); if (!r) return null;
    const cands = candidates().filter((c) => c.status === 'waiting').map((c) => `Suggested (in Waiting for you): ${c.title}.`);
    return { at: r.at, text: [...r.lines, ...cands].join('\n') };
  }
  return { record, latest, candidates, apply, dismiss, whatWorked, file };
}

/** IPC in the app: measure (one project or all), report, apply/dismiss (click only). */
function registerFeedbackIpc({ ipcMain, isLocked, lockedReply, dataDir, bus = null, projects = null, assets = null, siq = null, styles = null, evolve = null }) {
  const fb = createFeedback({ dataDir, bus });
  const gate = (fn) => async (_e, ...a) => { if (isLocked()) return lockedReply(); try { return await fn(...a); } catch (e) { return { ok: false, error: String((e && e.message) || e) }; } };
  const OPS = {
    measure: async () => {
      if (!projects || !siq) return { ok: false, error: 'YouTube research is not running.' };
      const cards = new Map();
      for (const s of projects.list({ limit: 200 })) { const p = projects.get(s.id); for (const id of [...p.links.map((l) => l.videoId), ...p.refs.filter((r) => /^(url|yt):/.test(r)).map((r) => r.split(':')[1])].filter((x) => /^[A-Za-z0-9_-]{11}$/.test(x || ''))) if (!cards.has(id)) { const c = await siq.call('videoCard', { id }); if (c && c.ok && c.inIndex) cards.set(id, c); } }
      const r = measureProjects({ projects, cardOf: (id) => cards.get(id) || null, findings: require('./findings.cjs').createFindings() });
      return { ok: true, ...r, note: r.readings ? `Read ${r.readings} published ${r.readings === 1 ? 'video' : 'videos'} from your saved YouTube numbers.` : 'Nothing published with a YouTube link yet.' };
    },
    report: () => ({ ok: true, latest: fb.latest(), candidates: fb.candidates() }),
    apply: (id) => fb.apply(String(id || ''), { caller: 'click', styles, evolve, recipeDefaults: path.join(dataDir, 'recipe-defaults.json') }),
    dismiss: (id) => fb.dismiss(String(id || '')),
  };
  ipcMain.handle('cc:feedback', gate((op, ...a) => (OPS[String(op || '')] ? OPS[String(op)](...a) : { ok: false, error: 'unknown op' })));
  return fb;
}

module.exports = { createFeedback, registerFeedbackIpc, compare, reading, traits, splits, measureProjects, attachAssetResults, lessonWorkflow, findingsLineFor };

/** Context for the Home chat and Coach: the latest results check plus every project's readings, with links and files. */
function resultsContext(dataDir) {
  const fb = createFeedback({ dataDir });
  const w = fb.whatWorked();
  const pj = require('./projects-core.cjs').createProjects({ dataDir });
  const lines = [];
  if (w) lines.push(`Results check ${w.at.slice(0, 10)}:`, w.text);
  for (const s of pj.list({ limit: 40 }).filter((x) => x.counts.results)) {
    const p = pj.get(s.id);
    const latest = new Map(); for (const r of p.results) { const c = latest.get(r.ref); if (!c || String(r.at) > String(c.at)) latest.set(r.ref, r); }
    const best = [...latest.values()].sort((a, b) => (b.viewsPerDay || 0) - (a.viewsPerDay || 0)).slice(0, 3);
    lines.push(`Project "${p.title}" (${p.stageLabel}): ` + best.map((r) => `${r.label}: ${Number(r.views || 0).toLocaleString('en-US')} views, ${r.viewsPerDay} a day, ${r.url}`).join('; ') + (p.assets.length ? `. Files: ${p.assets.slice(0, 3).map((a) => a.file).join(', ')}` : ''));
  }
  return lines.length ? { text: lines.join('\n'), paths: ['Results check (feedback.json)', 'Projects'] } : null;
}
module.exports.resultsContext = resultsContext;
