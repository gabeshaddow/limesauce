'use strict';
// YouTube packaging for both creative tabs (and Clips): titles from the local
// 27B, description, tags, chapters and the honesty gates. One owner for
// title/description/tags/chapters in the app. Chapter maths and the Studio
// folder layout are reused from media-kit/video-helpers.cjs (not copied).
const fs = require('node:fs');
const { buildChapters, formatTimestamp, planAudio, writePublishPack, slugify } = require('./media-kit/video-helpers.cjs');
const { titleScore } = require('./yt-score.cjs');

const EXACT_SIZES = [[1920, 1080], [3840, 2160]];

/** Exact 1920x1080 or 3840x2160 only (the audit found 1920x1068 uploads). */
function resolutionGate(probe) {
  const w = Number(probe && probe.width), h = Number(probe && probe.height);
  const ok = EXACT_SIZES.some(([a, b]) => a === w && b === h);
  return { ok, width: w || null, height: h || null, is4k: w === 3840 && h === 2160, reason: ok ? '' : `Export is ${w || '?'}x${h || '?'}; it must be exactly 1920x1080 or 3840x2160.` };
}

/** 30 fps minimum, 60 for the 4K tier. */
function fpsGate(probe, { tier4k = false } = {}) {
  const f = Number(probe && probe.fps);
  const min = tier4k ? 60 : 30;
  const ok = Number.isFinite(f) && f >= min - 0.05;
  return { ok, fps: Number.isFinite(f) ? f : null, min, reason: ok ? '' : `Frame rate is ${Number.isFinite(f) ? f : 'unknown'}; it must be at least ${min} fps.` };
}

/** "4K" may appear only when the export really is 3840x2160. Removes it otherwise and reports where. */
function scrub4k(text, verified4k) {
  const s = String(text || '');
  if (verified4k) return { text: s, removed: 0 };
  let removed = 0;
  const out = s.replace(/[ \t]*[|(\[]?[ \t]*\b(?:4k|ultra\s*hd|uhd|2160p)\b(?:[ \t]*ultra\s*hd)?[ \t]*[)\]]?/gi, () => { removed++; return ''; });
  if (!removed) return { text: s, removed: 0 };
  return { text: out.replace(/[ \t]{2,}/g, ' ').replace(/[ \t]+([,.!?:;])/g, '$1').replace(/[ \t]*[|,:;][ \t]*$/gm, '').trim(), removed };
}

function noEmDash(s) { return String(s || '').replace(/\s*\u2014\s*/g, ', ').replace(/\u2013/g, '-'); }

/** Chapters from probed tracks (title, duration). Adds a final "Keep Going" chapter when the album repeats. */
function chaptersFromTracks(tracks, totalSec, { keepGoing = true } = {}) {
  const list = (tracks || []).filter(t => Number(t.duration) > 0);
  const albumLen = list.reduce((a, t) => a + Number(t.duration), 0);
  const total = Number(totalSec) || albumLen;
  if (!list.length) return { chapters: [], text: '', valid: false, reason: 'No tracks, so no chapters.' };
  if (keepGoing && albumLen < total - 10) {
    const plan = planAudio(list, albumLen);
    const ch = buildChapters(plan.entries);
    const start = albumLen;
    ch.chapters.push({ start, label: 'Keep Going', line: `${formatTimestamp(start)} Keep Going` });
    ch.text = ch.chapters.map(c => c.line).join('\n');
    ch.valid = ch.chapters.length >= 3;
    return { ...ch, reason: ch.valid ? '' : 'Fewer than 3 chapters.' };
  }
  const ch = buildChapters(planAudio(list, total).entries);
  return { ...ch, reason: ch.valid ? '' : 'Fewer than 3 chapters.' };
}

/** Chapters from transcript segments [{start, text}] for talking videos: split at the biggest pauses. */
function chaptersFromTranscript(segments, { count = 4, minGap = 30 } = {}) {
  const segs = (segments || []).filter(s => Number.isFinite(s.start) && String(s.text || '').trim()).sort((a, b) => a.start - b.start);
  if (segs.length < 3) return { chapters: [], text: '', valid: false, reason: 'Transcript too short for chapters.' };
  const end = segs[segs.length - 1].start;
  const step = end / count;
  const picks = [segs[0]];
  for (let i = 1; i < count; i++) {
    const target = i * step;
    const s = segs.find(x => x.start >= target && x.start - picks[picks.length - 1].start >= minGap);
    if (s) picks.push(s);
  }
  const label = (t) => { const w = String(t).replace(/[^\w\s']/g, ' ').trim().split(/\s+/).slice(0, 6).join(' '); return w.charAt(0).toUpperCase() + w.slice(1); };
  const chapters = picks.map((s, i) => { const start = i === 0 ? 0 : Math.floor(s.start); return { start, label: label(s.text), line: `${formatTimestamp(start)} ${label(s.text)}` }; });
  return { chapters, text: chapters.map(c => c.line).join('\n'), valid: chapters.length >= 3, reason: chapters.length >= 3 ? '' : 'Fewer than 3 chapters.' };
}

/** YouTube chapter rules: first at 0:00, ascending, each at least 10 s, at least 3. */
function validateChapters(chapters) {
  const c = chapters || [];
  const errs = [];
  if (c.length < 3) errs.push('Needs at least 3 chapters.');
  if (c.length && c[0].start !== 0) errs.push('First chapter must start at 0:00.');
  for (let i = 1; i < c.length; i++) if (c[i].start - c[i - 1].start < 10) errs.push(`Chapter ${i + 1} starts less than 10 seconds after the previous one.`);
  return { ok: errs.length === 0, errors: errs };
}

/** Tags from keyword research, deduped, total under YouTube's 500 character limit. */
function tagsFrom(keywords, extra = [], { verified4k = false, limit = 480 } = {}) {
  const out = []; let len = 0;
  for (const raw of [...extra, ...(keywords || [])]) {
    let t = String(raw && raw.keyword || raw || '').replace(/[<>,]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
    if (!t || (!verified4k && /\b(4k|uhd|2160p)\b/i.test(t))) continue;
    if (out.includes(t)) continue;
    if (len + t.length + 1 > limit) break;
    out.push(t); len += t.length + 1;
  }
  return out;
}

const FIREPLACE_TITLE_RULES = [
  'Formula: specific place + month or season + weather + one detail you can almost hear + what it is for + the lead instruments.',
  'Under 15 words and under 90 characters. Readable mood or setting first. Truthful genre.',
  'Never write 4K, UHD or Ultra HD unless told the export is verified 3840x2160.',
  'No em dashes. No emojis. No all caps. No clickbait or "viral" promises.',
  'Each title must use a different place or detail from the recent releases listed.',
].join('\n');

const FACELESS_TITLE_RULES = [
  'Lead with the concrete payoff or question, under 70 characters, curiosity without lying.',
  'No em dashes. No emojis. No all caps. No clickbait that the video does not deliver.',
].join('\n');

// `rulesText`: the approved 'yt-title-rules' library version (Fireplace titles only), replacing the built-in rules.
// findings: newest FINDINGS block for this workflow (findings.cjs, upgrade 1); generateTitles fills it from the vault.
function buildTitlePrompt({ kind = 'fireplace', brief, keywords = [], recent = [], verified4k = false, n = 5, rulesText = null, findings = '' }) {
  const rules = kind === 'fireplace' ? (rulesText && String(rulesText).trim() ? String(rulesText).trim() : FIREPLACE_TITLE_RULES) : FACELESS_TITLE_RULES;
  return [
    { role: 'system', content: 'You write YouTube titles. Reply with a JSON array of strings only.' },
    { role: 'user', content: [
      `Write ${n} titles for this video.`,
      'Brief: ' + String(brief || '').slice(0, 800),
      keywords.length ? 'Keywords people search (use the strongest naturally): ' + keywords.slice(0, 12).join(', ') : '',
      recent.length ? 'Recent releases (do not repeat their pattern):\n- ' + recent.slice(0, 10).join('\n- ') : '',
      verified4k ? 'The export is verified 3840x2160, so 4K may be mentioned once.' : 'The export is NOT verified 4K.',
      'Rules:\n' + rules,
      findings ? String(findings).trim() : '',
    ].filter(Boolean).join('\n\n') },
  ];
}

/** Model output -> clean title list (JSON array, numbered list or lines). */
function parseTitles(text) {
  const s = String(text || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  let arr = null;
  const m = s.match(/\[[\s\S]*\]/);
  if (m) { try { const j = JSON.parse(m[0]); if (Array.isArray(j)) arr = j.map(x => typeof x === 'string' ? x : (x && x.title) || ''); } catch {} }
  if (!arr) arr = s.split(/\r?\n/).map(l => l.replace(/^\s*(?:\d+[.)]|[-*])\s*/, '').replace(/^["']|["']$/g, ''));
  return [...new Set(arr.map(t => noEmDash(String(t).trim()).replace(/\s+/g, ' ')).filter(t => t.length >= 8 && t.length <= 100))];
}

/** Calls an OpenAI-compatible chat endpoint (the local 27B). Injected fetch for tests. */
function createLocalLlm({ serverJson, fetchImpl = globalThis.fetch, timeoutMs = 240000, route = undefined } = {}) {
  // Backup routing (llm-route.cjs) in the app; tests that inject fetchImpl get none unless they pass a route.
  if (route === undefined) route = fetchImpl === globalThis.fetch ? require('./llm-route.cjs').createLlmRoute({ serverJson }) : null;
  return async function chat(messages, { maxTokens = 600, temperature = 0.8, model: asked = null } = {}) {
    const rt = route ? await route.pick() : null;
    let base, h, model;
    if (rt) {
      base = rt.base; model = rt.model;
      h = { 'content-type': 'application/json', ...(rt.key ? { authorization: 'Bearer ' + rt.key } : {}) };
    } else {
      const j = JSON.parse(fs.readFileSync(serverJson, 'utf8'));
      base = String(j.base_url || 'http://127.0.0.1:18434/v1').replace(/\/+$/, '');
      h = { authorization: 'Bearer ' + j.api_key, 'content-type': 'application/json' };
      model = asked || (await (await fetchImpl(base + '/models', { headers: h, signal: AbortSignal.timeout(15000) })).json()).data[0].id;
    }
    const r = await require('./ollama.cjs').track(() => fetchImpl(base + '/chat/completions', { method: 'POST', headers: h, signal: AbortSignal.timeout(timeoutMs), body: JSON.stringify({ ...((rt && rt.extra) || {}), model, messages, temperature, max_tokens: maxTokens, chat_template_kwargs: { enable_thinking: false } }) }));
    if (!r.ok) throw new Error('The local model answered ' + r.status + '. It may be busy with a GPU render.');
    const d = await r.json();
    const msg = d.choices && d.choices[0] && d.choices[0].message;
    return { text: (msg && (msg.content || msg.reasoning_content)) || '', model: rt ? rt.label : model, backup: !!(rt && rt.backup), timings: d.timings || null };
  };
}

/** Titles via the LLM, then scrubbed by the honesty gates and scored locally. */
async function generateTitles(chat, opts) {
  const wf = opts.findingsWorkflow || ((opts.kind || 'fireplace') === 'fireplace' ? 'fireplace' : 'faceless');
  const r = await chat(buildTitlePrompt({ ...opts, findings: opts.findings != null ? opts.findings : require('./findings.cjs').promptBlock(wf) }), { maxTokens: 500 });
  const all = parseTitles(r.text).map(t => scrub4k(t, !!opts.verified4k).text).filter(Boolean);
  // Title safety (hardening Phase 5): flagged titles drop out, so the next-best one leads. Counted, never shown.
  const TS = require('./title-safety.cjs');
  const titles = all.filter(t => TS.isSafe(t));
  const scored = titles.map(t => titleScore(t, { keywords: opts.keywords || [], recent: opts.recent || [], verified4k: !!opts.verified4k })).sort((a, b) => b.score - a.score);
  const lib = opts.rulesText && (opts.kind || 'fireplace') === 'fireplace' ? `, title rules from the prompt library v${opts.rulesVersion || '?'}` : '';
  return { titles: scored, flaggedDropped: all.length - titles.length, model: r.model, source: (r.backup ? r.model : 'local chat model (' + r.model + ')') + lib, rulesVersion: lib ? (opts.rulesVersion || null) : null, at: new Date().toISOString() };
}

/** Description: hook, credits, chapters, links (TODO when unknown), tags line. No em dashes, 4K only when verified. */
function buildDescription({ title, hook, artist, album, links = {}, chapters, verified4k = false, noMidrollAds = false, extra = '' }) {
  const linkLines = Object.entries(links).map(([k, v]) => `${k}: ${v || 'TODO add link'}`);
  const parts = [
    hook || title || '',
    artist ? `Music: ${artist}${album ? ', from the album ' + album : ''}.` : '',
    noMidrollAds ? 'No mid-roll ads.' : '',
    chapters && chapters.text ? 'Chapters\n' + chapters.text : '',
    linkLines.length ? linkLines.join('\n') : '',
    extra,
  ].filter(Boolean);
  return scrub4k(noEmDash(parts.join('\n\n')), verified4k).text.replace(/\n{3,}/g, '\n\n').trim();
}

/** The pre-publish package check every export must pass before it can be marked ready. */
function prepublishAudit({ probe = {}, title = '', description = '', tags = [], thumbnailText = '', chapters = null, tier4k = false, loudness = null, seam = null, variety = null, bitrate = null }) {
  const verified4k = resolutionGate(probe).is4k;
  const checks = [];
  const add = (id, ok, detail, blocking = true) => checks.push({ id, ok, detail, blocking });
  const rg = resolutionGate(probe); add('resolution', rg.ok, rg.ok ? `${rg.width}x${rg.height}` : rg.reason);
  const fg = fpsGate(probe, { tier4k }); add('fps', fg.ok, fg.ok ? `${fg.fps} fps` : fg.reason);
  const claim = [title, description, (tags || []).join(' '), thumbnailText].join(' ');
  const false4k = /\b(4k|uhd|ultra\s*hd|2160p)\b/i.test(claim) && !verified4k;
  add('honest-4k', !false4k, false4k ? 'Says 4K but the file is not 3840x2160.' : (verified4k ? '4K verified' : 'No 4K claim'));
  const vc = chapters ? validateChapters(chapters.chapters || chapters) : { ok: false, errors: ['No chapters.'] };
  add('chapters', vc.ok, vc.ok ? `${(chapters.chapters || chapters).length} chapters from 0:00` : vc.errors.join(' '));
  add('no-em-dash', !/\u2014/.test(title + description), /\u2014/.test(title + description) ? 'Em dash in title or description.' : 'ok', false);
  add('title-length', title.length > 0 && title.length <= 100, `${title.length} characters`);
  add('audio', !!probe.hasAudio, probe.hasAudio ? 'audio present' : 'No audio stream.');
  if (loudness && Number.isFinite(loudness.lufs)) add('loudness', loudness.lufs >= -17 && loudness.lufs <= -13 && (!Number.isFinite(loudness.truePeak) || loudness.truePeak <= -1), `${loudness.lufs} LUFS, true peak ${loudness.truePeak ?? '?'} dB (target -16 to -14, peak under -1)`, false);
  if (seam) add('seam', !!seam.pass, seam.detail || (seam.pass ? 'seam passes' : 'seam visible'));
  if (variety) add('variety', !!variety.ok, variety.detail || '', false);
  // Video bitrate floor (YouTube guidance: 8 Mb/s for 1080p30, 35 to 45 for 4K60). Thin files band in dark gradients after recompression.
  if (bitrate && Number(bitrate.floorMbps) > 0) {
    const mb = Number(bitrate.mbps);
    add('bitrate', Number.isFinite(mb) && mb >= bitrate.floorMbps, Number.isFinite(mb) ? `video ${mb} Mb/s (floor ${bitrate.floorMbps} Mb/s)` : 'Video bitrate not reported.');
  }
  return { ready: checks.every(c => c.ok || !c.blocking), verified4k, checks };
}

// ---- Opportunity titles and the title-to-Create handoff (redesign slice 9) ----------------------
// Deterministic title drafts from versioned hook templates, scored by the existing titleScore under a
// niche-aware versioned profile. Drafts, not model output and not CTR predictions: every claim in a
// template must be made true by the video. Character counts are computed from the final string.
const OPPORTUNITY_TITLES_VERSION = 'opportunity-titles-v1';
const TITLE_TEMPLATES = {
  'general-v1': [
    { hook: 'how-to', make: k => `How to Start ${k}: A Step by Step Guide for Beginners` },
    { hook: 'mistakes', make: k => `7 ${k} Mistakes to Avoid and What to Do Instead` },
    { hook: 'list', make: k => `${k}: 5 Tips That Make the Biggest Difference` },
    { hook: 'wish-i-knew', make: k => `What I Wish I Knew Before Starting ${k}` },
    { hook: 'timeframe', make: k => `${k} in 30 Days: A Realistic Practice Plan` },
    { hook: 'explainer', make: k => `${k} Explained Simply, From Zero to Confident` },
  ],
  'ambience-v1': [
    { hook: 'use-case', make: k => `${k} for Sleep, Study and Slow Evenings` },
    { hook: 'scene', make: k => `${k} on a Rainy Night by the Fire` },
    { hook: 'duration', make: k => `3 Hours of ${k} to Help You Focus and Unwind` },
    { hook: 'season', make: k => `Winter ${k} in a Quiet Cabin` },
    { hook: 'mood', make: k => `Cozy ${k} for a Calm Reset After a Long Day` },
    { hook: 'place', make: k => `${k} in an Old Library After Midnight` },
  ],
};
const TITLE_PROFILE_DOC = {
  'general-v1': 'Any niche. Scored with titleScore profile general-v1: keyword coverage, length and novelty only, no place/season/instrument bonuses.',
  'ambience-v1': 'Fireplace and ambience niches (Studio IQ fireplace group). Scored with the original ambience rubric, which rewards place, season and lead instrument.',
};
/** Niche-aware profile: only the Studio IQ fireplace/ambience niches use the ambience rubric. */
function titleProfileFor(niche) {
  const { NICHES } = require('./studio-iq-crawl.cjs');
  const n = String(niche || '').toLowerCase().trim();
  return NICHES.some(x => x.group === 'fireplace' && x.id === n) ? 'ambience-v1' : 'general-v1';
}
const titleCase = s => String(s).split(/\s+/).filter(Boolean).map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');

/** 5 to 10 scored title drafts for one target keyword. Empty keyword: no titles. */
function opportunityTitles({ keyword, niche = '', recent = [], max = 10 } = {}) {
  const k = String(keyword || '').replace(/\s+/g, ' ').trim();
  if (!k) return [];
  const profile = titleProfileFor(niche);
  const K = titleCase(k);
  const seen = new Set();
  const out = [];
  for (const t of TITLE_TEMPLATES[profile]) {
    const title = noEmDash(t.make(K)).replace(/\s+/g, ' ').trim();
    if (!title || title.length > 100 || seen.has(title.toLowerCase())) continue;
    seen.add(title.toLowerCase());
    const s = titleScore(title, { keywords: [k], recent, profile });
    out.push({ title, characters: title.length, keyword: k.toLowerCase(), profile, hook: t.hook, score: s.score, parts: s.parts, flags: s.flags, formula: s.formula, source: `template draft (${OPPORTUNITY_TITLES_VERSION}); edit before publishing so every claim is true`, version: OPPORTUNITY_TITLES_VERSION });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, Math.max(5, Math.min(10, max)));
}

const OUTLINES = {
  'how-to': ['Hook: the result a beginner gets by the end', 'What you need before starting', 'Step by step walkthrough', 'The most common sticking point and the fix', 'Recap and the next step'],
  mistakes: ['Hook: the mistake that costs the most', 'Mistakes 1 to 7, each with the fix', 'Which fix to try first', 'Recap'],
  list: ['Hook: the single tip with the biggest payoff', 'Tips 1 to 5 with a quick demo each', 'How to combine them', 'Recap'],
  'wish-i-knew': ['Hook: the one thing that would have saved the most time', 'What I got wrong at the start', 'What actually works', 'Where to start today'],
  timeframe: ['Hook: where you can realistically be in 30 days', 'Week by week plan', 'How to measure progress', 'What to do after day 30'],
  explainer: ['Hook: the simplest way to understand it', 'The core idea', 'A worked example', 'Common misunderstandings', 'Recap'],
};
const AMBIENCE_OUTLINE = ['Opening scene and sound bed', 'Main loop: steady ambience, no sudden changes', 'Chapters at natural music or scene changes', 'Long continuous section for sleep or study'];

/** The typed brief "Create this video" hands to the existing Create task. No retyping, provenance kept. */
function videoBrief({ opportunity, title, projectId = null, format = 'any', at = new Date().toISOString() } = {}) {
  if (!opportunity || !title || !title.title) throw new TypeError('videoBrief needs an opportunity row and a scored title');
  const o = opportunity.opportunity || {};
  const outline = title.profile === 'ambience-v1' ? AMBIENCE_OUTLINE : (OUTLINES[title.hook] || OUTLINES.explainer);
  return {
    kind: 'yt-opportunity-brief', version: 1,
    topic: opportunity.keyword, niche: opportunity.niche || null, format: ['short', 'long'].includes(format) ? format : 'any',
    title: title.title, titleCharacters: title.title.length, hook: title.hook, keyword: title.keyword,
    outline: [...outline],
    projectId: typeof projectId === 'string' && projectId.trim() ? projectId.trim() : null,
    provenance: { source: 'Studio IQ opportunity (local index)', scoreVersion: o.version || null, score: o.score ?? null, display: o.display || (o.score == null ? 'Unscored' : String(o.score)), confidence: o.confidence || null, serpAt: opportunity.at || null, titleProfile: title.profile, titleScore: title.score, titleSource: title.source, createdAt: at },
  };
}
function validateBrief(b) {
  const e = [];
  if (!b || b.kind !== 'yt-opportunity-brief' || b.version !== 1) e.push('Not a version-1 opportunity brief.');
  else {
    for (const k of ['topic', 'title', 'keyword']) if (typeof b[k] !== 'string' || !b[k].trim()) e.push(k + ' is required.');
    if (b.titleCharacters !== String(b.title || '').length) e.push('titleCharacters must equal the title length.');
    if (!Array.isArray(b.outline) || !b.outline.length || b.outline.some(x => typeof x !== 'string' || !x.trim())) e.push('outline must be a non-empty list of text.');
    if (b.projectId !== null && (typeof b.projectId !== 'string' || !b.projectId)) e.push('projectId must be a project id or null.');
    if (!b.provenance || !b.provenance.source || !b.provenance.createdAt) e.push('provenance is required.');
  }
  return e;
}

module.exports = {
  resolutionGate, fpsGate, scrub4k, noEmDash, chaptersFromTracks, chaptersFromTranscript, validateChapters, tagsFrom,
  buildTitlePrompt, parseTitles, createLocalLlm, generateTitles, buildDescription, prepublishAudit, writePublishPack, slugify,
  FIREPLACE_TITLE_RULES, FACELESS_TITLE_RULES,
  opportunityTitles, titleProfileFor, videoBrief, validateBrief, TITLE_TEMPLATES, TITLE_PROFILE_DOC, OPPORTUNITY_TITLES_VERSION,
};
