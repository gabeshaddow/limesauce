'use strict';
// Post Studio captions: per platform AND per account, written by the local 27B in the account's voice,
// 3 variants each, scored (hook strength, keyword coverage, length fit, banned words), and picked so no
// two accounts carry captions that share more than 60 percent of their words. Pure functions + a small
// orchestrator with the LLM injected (local-llm.cjs createLocalLlm().chat in production).
const { PLATFORMS, charLen } = require('./post-platforms.cjs');
const { ENGAGEMENT_BAIT } = require('./post-accounts.cjs');

const STOP = new Set('a an and are as at be but by for from has have i in is it its me my of on or our so that the their this to was we with you your just not no do did can will'.split(' '));
const STRONG = /\b(never|nobody|secret|truth|mistake|why|how|stop|first|last|only|real|actually|still|day \d+|every day|before|after|wait|you)\b/i;
const MAX_OVERLAP = 0.6;
// Patterns the owner's writing-style note calls AI-sounding: three-beat fragment lists and parallel "It is not X. It is Y." lines.
const AI_PATTERNS = [
  { re: /(?:\b(?:The|No|More|Every) [\w'-]+\.\s+){2,}(?:The|No|More|Every) [\w'-]+\./, why: 'three-part fragment list' },
  { re: /\b(?:It|This) is not (?:just |always )?[^.]{2,60}\.\s+(?:It|This) is\b/i, why: '"It is not X. It is Y."' },
  { re: /\bnot just [^,.]{2,40}, (?:it|this) is\b/i, why: '"not just X, it is Y"' },
  { re: /(?:\bIt requires [^.]+\.\s+){2,}/i, why: 'repeated parallel sentences' },
  { re: /(?:\bWe [a-z]+ [^.]{0,30}\.\s+){3,}/, why: 'repeated parallel sentences' },
];
const aiPatterns = (t) => AI_PATTERNS.filter(p => p.re.test(String(t))).map(p => p.why);

const wordsOf = (s) => String(s || '').toLowerCase().replace(/#\w+/g, ' ').replace(/https?:\S+/g, ' ').normalize('NFKD').replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(w => w && !STOP.has(w));
/** Share of words two captions have in common (Jaccard on content words, hashtags and links ignored). */
function overlap(a, b) {
  const A = new Set(wordsOf(a)), B = new Set(wordsOf(b));
  if (!A.size || !B.size) return 0;
  let n = 0; for (const w of A) if (B.has(w)) n++;
  return n / (A.size + B.size - n);
}

/** Remove em and en dashes, tidy spacing; never leaves an em dash anywhere. */
function clean(s) {
  return String(s || '').replace(/\s*[\u2014\u2013]\s*/g, ', ').replace(/ ,/g, ',').replace(/,\s*,/g, ',').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

const hashtagsIn = (s) => (String(s).match(/#[\p{L}\p{N}_]+/gu) || []);

/** Make a caption fit its platform: hashtag count, length, no em dash. Returns { text, notes }. */
function fitCaption(text, platform, { fallbackTags = [] } = {}) {
  const P = PLATFORMS[platform];
  const notes = [];
  let body = clean(text).replace(/(^|\s)#[\p{L}\p{N}_]+/gu, '').replace(/[ \t]+$/gm, '').trim();
  let tags = [...new Set([...hashtagsIn(text), ...fallbackTags].map(t => t.toLowerCase()))];
  const [lo, hi] = P.hashtags;
  if (tags.length > hi) { notes.push(`kept ${hi} of ${tags.length} hashtags`); tags = tags.slice(0, hi); }
  if (tags.length < lo) notes.push(`only ${tags.length} hashtags (aim for ${lo})`);
  if (P.hashtagWhere === 'none') tags = [];
  const limit = P.captionSoft || P.captionMax;
  const tagStr = tags.length ? (platform === 'x' || platform === 'bluesky' || platform === 'threads' ? ' ' : '\n\n') + tags.join(' ') : '';
  const room = limit - charLen(tagStr);
  if (charLen(body) > room) {
    const cut = Array.from(body).slice(0, room).join('');
    const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('\n'), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
    body = (end > room * 0.5 ? cut.slice(0, end + 1) : cut.replace(/\s+\S*$/, '')).trim();
    notes.push('shortened to fit ' + limit);
  }
  return { text: body + tagStr, notes };
}

/** Score 0-100 with the parts shown, so the owner can see why a variant won. */
function scoreCaption(text, platform, { keywords = [], avoid = [], hook = '' } = {}) {
  const P = PLATFORMS[platform];
  const first = String(text).split('\n')[0].trim();
  const len = charLen(text);
  let hookPts = 0;
  if (first) hookPts += 10;
  if (charLen(first) <= 80) hookPts += 8;
  if (STRONG.test(first)) hookPts += 7;
  if (/\d/.test(first) || /\?$/.test(first)) hookPts += 5;
  hookPts = Math.min(30, hookPts);
  const kws = keywords.map(k => String(k).toLowerCase()).filter(Boolean);
  const lower = String(text).toLowerCase();
  const kwHit = kws.filter(k => lower.includes(k));
  const kwPts = kws.length ? Math.round(25 * kwHit.length / Math.min(kws.length, 3)) : 15;
  const ideal = P.captionSoft || Math.min(P.captionMax, platform === 'x' ? 240 : platform === 'bluesky' ? 260 : platform === 'threads' ? 400 : 400);
  const lenPts = len > P.captionMax ? 0 : len <= ideal ? 25 : Math.round(25 * Math.max(0, 1 - (len - ideal) / ideal));
  const banned = [...avoid, ...ENGAGEMENT_BAIT].filter(w => w && lower.includes(String(w).toLowerCase()));
  const bannedPts = banned.length ? 0 : 20;
  const style = aiPatterns(text);
  const stylePenalty = Math.min(30, style.length * 15);
  return { total: Math.max(0, Math.min(100, hookPts + Math.min(25, kwPts) + lenPts + bannedPts) - stylePenalty), hook: hookPts, keywords: Math.min(25, kwPts), length: lenPts, banned, aiPatterns: style, keywordHits: kwHit, chars: len, limit: P.captionMax, withinLimit: len <= P.captionMax };
}

/** One prompt per account: all its platform versions at once, so the model varies them on purpose. */
// findings: newest Post (and Clips, for Shorts) FINDINGS blocks (findings.cjs, upgrade 1).
function buildPrompt({ account, versions, content, keywords = [], credits = [], avoidPhrases = [], findings = '' }) {
  const v = account.voice || {};
  const lines = versions.map(x => {
    const P = PLATFORMS[x.platform];
    return `- ${x.id}: ${P.label}. Max ${P.captionSoft || P.captionMax} characters. Hashtags ${P.hashtags[0]} to ${P.hashtags[1]}${P.hashtagWhere === 'none' ? ' (none)' : ''}. CTA idea: ${P.cta || 'none'}.`;
  }).join('\n');
  const system = [
    `You write social captions for ${account.name}. Voice: ${v.tone || 'plain'}. Emoji level: ${v.emoji || 'low'}.`,
    v.use && v.use.length ? `Words that fit: ${v.use.join(', ')}.` : '',
    `Never use: em dashes, ${[...(v.avoid || []).filter(w => w !== '\u2014'), ...ENGAGEMENT_BAIT].join(', ')}.`,
    'No three-part lists, no parallel phrasing (never "The X. The Y. The Z." or "It is not X. It is Y."), nothing that sounds written by AI. Plain words. First line is the hook. Line breaks between ideas. Keep it short: most captions under 400 characters.',
    'Only use facts given below. Never invent clients, briefs, quotes, events, numbers or what the song means.',
    v.note ? 'Notes: ' + v.note : '',
    account.note ? 'Context: ' + account.note : '',
  ].filter(Boolean).join('\n');
  const user = [
    `Content: ${content.contentType || 'clip'}. Title: ${content.title || ''}. On-screen hook: ${content.hook || ''}.`,
    content.why ? `About it: ${content.why}` : '',
    content.summary ? `What the frames show: ${content.summary}` : '',
    keywords.length ? `Search keywords to work in naturally where they fit: ${keywords.slice(0, 6).join(', ')}.` : '',
    credits.length ? `Credit these exactly: ${credits.join('; ')}.` : '',
    account.hashtags ? `Hashtag pool: ${[...(account.hashtags.core || []), ...(account.hashtags.rotate || [])].join(' ')}.` : '',
    account.linkInBio && !String(account.linkInBio).startsWith('Needs') ? `Link in bio: ${account.linkInBio} (only mention "link in bio" on Instagram and TikTok).` : '',
    avoidPhrases.length ? `Other accounts already use these lines, do not reuse their wording: ${avoidPhrases.slice(0, 6).map(s => '"' + s.slice(0, 80) + '"').join(' ')}` : '',
    findings ? String(findings).trim() : '',
    'Write 3 different caption variants for each version below. Each variant must open differently.',
    lines,
    'Answer with JSON only: {"<version id>": ["variant 1", "variant 2", "variant 3"], ...}',
  ].filter(Boolean).join('\n');
  return { system, user };
}

function parseVariants(text, ids) {
  let s = String(text || '').trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const i = s.indexOf('{'), j = s.lastIndexOf('}');
  if (i < 0 || j < i) return {};
  try {
    const o = JSON.parse(s.slice(i, j + 1));
    const out = {};
    for (const id of ids) if (Array.isArray(o[id])) out[id] = o[id].map(x => String(typeof x === 'object' && x ? (x.caption || x.text || '') : x)).filter(Boolean).slice(0, 3);
    return out;
  } catch { return {}; }
}

/** Deterministic fallback when the local model is not answering (still per account and per platform). */
function fallbackVariants(account, version, content, n) {
  const hook = String(content.hook || content.title || '').replace(/[.!]+$/, '');
  const tags = [...((account.hashtags && account.hashtags.core) || []), ...((account.hashtags && account.hashtags.rotate) || [])];
  const rot = (k) => tags.slice(k % Math.max(1, tags.length)).concat(tags).slice(0, 5).join(' ');
  const opener = [hook, `${account.name}: ${hook.toLowerCase()}`, `${hook}?`.replace('??', '?')];
  const body = { 'music promo': 'The song does the talking.', 'behind the scenes': 'Straight from the shoot.', ambience: 'Put it on and let the room get quiet.', 'interview clip': 'Full talk on the channel.', education: 'Try it on your next session.', photo: 'One frame from the day.', story: 'Watch it to the end.' }[content.contentType] || 'Watch it to the end.';
  return [0, 1, 2].map(k => `${opener[(k + n) % 3]}\n\n${body}${PLATFORMS[version.platform].cta ? '\n' + PLATFORMS[version.platform].cta : ''}\n\n${rot(k + n)}`);
}

/**
 * Pick one variant per version so captions differ across accounts (overlap <= 0.6) and within an
 * account. versions carry .variants = [{text, score}]. Mutates and returns versions with .captionIndex.
 */
function pickDistinct(versions) {
  const chosen = [];
  for (const v of versions) {
    // Safe variants first (a variant without the safe field counts as safe), then by score.
    const order = v.variants.map((x, i) => i).sort((a, b) => ((v.variants[a].safe === false) - (v.variants[b].safe === false)) || (v.variants[b].score.total - v.variants[a].score.total));
    let pick = order.find(i => chosen.every(c => overlap(c, v.variants[i].text) <= MAX_OVERLAP));
    v.overlapWarning = pick == null;
    if (pick == null) pick = order[0];
    v.captionIndex = pick;
    v.caption = v.variants[pick].text;
    chosen.push(v.caption);
  }
  return versions;
}

/** Worst pair overlap across all chosen captions (for the variety check in the proof). */
function varietyReport(versions) {
  let worst = { overlap: 0, a: null, b: null };
  for (let i = 0; i < versions.length; i++) for (let j = i + 1; j < versions.length; j++) {
    const o = overlap(versions[i].caption, versions[j].caption);
    if (o > worst.overlap) worst = { overlap: Math.round(o * 1000) / 1000, a: versions[i].id, b: versions[j].id };
  }
  const overLimit = versions.filter(v => charLen(v.caption) > PLATFORMS[v.platform].captionMax).map(v => v.id);
  const emDash = versions.filter(v => /[\u2014]/.test(v.caption)).map(v => v.id);
  return { worst, ok: worst.overlap <= MAX_OVERLAP && !overLimit.length && !emDash.length, overLimit, emDash };
}

function createCaptioner({ chat = null, log = () => {}, timeoutMs = 15 * 60000 } = {}) {
  /**
   * versions: planned versions (all accounts). accountsById: id -> account. content: {title, hook,
   * contentType, summary}. keywords: Studio IQ keywords. credits: lines like "Music: Artist, Song title".
   */
  async function write({ versions, accountsById, content, keywords = [], credits = [], signal } = {}) {
    const byAcc = new Map();
    for (const v of versions) { if (!byAcc.has(v.accountId)) byAcc.set(v.accountId, []); byAcc.get(v.accountId).push(v); }
    const used = [];
    let source = 'local-27b';
    for (const [accId, list] of byAcc) {
      const account = accountsById[accId];
      let got = {};
      if (chat) {
        const F = require('./findings.cjs');
        const fb = [F.promptBlock('post', { budget: 900 }), /clip|short/i.test(String(content.contentType || '')) ? F.promptBlock('clips', { budget: 700 }) : ''].filter(Boolean).join('\n\n');
        const { system, user } = buildPrompt({ account, versions: list, content, keywords, credits, avoidPhrases: used, findings: fb });
        const r = await chat([{ role: 'user', content: user }], { system, maxTokens: 3500, temperature: 0.85, thinking: false, signal, timeoutMs });
        if (r && r.ok) got = parseVariants(r.content, list.map(v => v.id));
        else log('captions: local model failed for ' + account.name + ': ' + (r && r.error));
      }
      list.forEach((v, n) => {
        let raw = got[v.id] && got[v.id].length ? got[v.id] : null;
        if (!raw) { raw = fallbackVariants(account, v, content, n); source = chat ? 'mixed' : 'fallback'; v.captionSource = 'fallback'; } else v.captionSource = 'local-27b';
        const pool = [...((account.hashtags && account.hashtags.core) || []), ...((account.hashtags && account.hashtags.rotate) || [])];
        v.variants = raw.slice(0, 3).map((t, k) => {
          const P = PLATFORMS[v.platform];
          const need = Math.max(0, P.hashtags[0] - hashtagsIn(t).length);
          const fit = fitCaption(t, v.platform, { fallbackTags: need ? pool.slice(k, k + need) : [] });
          return { text: fit.text, notes: fit.notes, score: scoreCaption(fit.text, v.platform, { keywords, avoid: (account.voice && account.voice.avoid) || [] }) };
        });
        // Title safety (hardening Phase 5): no slurs or explicit words in a caption. When every variant is flagged,
        // the plain fallback captions (built on the already safe clip hook) take their place.
        const TS = require('./title-safety.cjs');
        v.variants.forEach((x) => { x.safe = TS.isSafe(x.text); });
        if (v.variants.length && v.variants.every((x) => !x.safe)) {
          v.safetyFallback = true;
          v.variants = fallbackVariants(account, v, content, n).map((t) => { const fit = fitCaption(t, v.platform, {}); return { text: fit.text, notes: [...fit.notes, 'written plain: the model captions had flagged words'], score: scoreCaption(fit.text, v.platform, { keywords }), safe: TS.isSafe(fit.text) }; });
        }
        while (v.variants.length < 3) v.variants.push({ ...v.variants[v.variants.length - 1] });
        used.push(v.variants[0].text.split('\n')[0]);
      });
    }
    pickDistinct(versions);
    return { versions, source, variety: varietyReport(versions) };
  }
  return { write };
}

module.exports = { aiPatterns, createCaptioner, buildPrompt, parseVariants, fitCaption, scoreCaption, overlap, clean, pickDistinct, varietyReport, fallbackVariants, hashtagsIn, MAX_OVERLAP };
