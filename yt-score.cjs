'use strict';
// Local scoring for the YouTube Suite. Pure functions only; every score returns
// its parts and the formula as text so the UI can show how it was computed.

const clamp = (n, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, n));
const r1 = (n) => Math.round(n * 10) / 10;
const DAY = 86400000;

function median(nums) {
  const a = (nums || []).filter(Number.isFinite).slice().sort((x, y) => x - y);
  if (!a.length) return null;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

function logScore(n, decades) { return Number.isFinite(n) && n > 0 ? clamp(100 * Math.log10(n + 1) / decades) : 0; }

function words(s) { return String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean); }
const STOP = new Set(['the', 'a', 'an', 'and', 'of', 'for', 'to', 'in', 'on', 'with', 'by', 'at', 'is', 'music', 'video']);
function contentWords(s) { return words(s).filter(w => !STOP.has(w)); }

/** yyyymmdd or ISO -> ms, null when unknown. */
function dateMs(d) {
  if (!d) return null;
  const s = String(d);
  if (/^\d{8}$/.test(s)) return Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8));
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : null;
}

const KEYWORD_FORMULA = [
  'Score = 0.5 x Demand + 0.4 x (100 - Competition) + 0.1 x Opportunity, rounded, 0 to 100.',
  'Demand = 0.6 x log10(median views of the top 20 + 1) / 6 x 100 + 0.25 x log10(total views of the top 20 + 1) / 8 x 100 + 0.15 x share of the top 5 uploaded in the last 12 months (dropped and reweighted when dates are unknown).',
  'Competition = 0.5 x log10(median subscribers of the ranking channels + 1) / 6.3 x 100 + 0.3 x share of top-20 titles containing every keyword word + 0.2 x share of the top 5 older than 2 years (dropped and reweighted when dates are unknown).',
  'Opportunity = share of the top 20 from channels under 50,000 subscribers that still beat the median views, x 100 x 2, capped at 100.',
].join('\n');

/**
 * keywordScore(keyword, results, { subsByChannel, datesById, now })
 * results: flat search rows { id, title, views, channelId }.
 */
function keywordScore(keyword, results, { subsByChannel = {}, datesById = {}, now = Date.now(), profile, ...evidence } = {}) {
  if (profile === 'opportunity-v1') return opportunityProfile(keyword, results, { subsByChannel, datesById, now, ...evidence });
  const rows = (results || []).slice(0, 20);
  const views = rows.map(r => r.views).filter(Number.isFinite);
  const medViews = median(views);
  const sumViews = views.reduce((a, b) => a + b, 0);
  const kw = contentWords(keyword);
  const titleMatch = rows.length ? rows.filter(r => { const t = new Set(words(r.title)); return kw.every(w => t.has(w)); }).length / rows.length : 0;
  const subs = [...new Set(rows.map(r => r.channelId).filter(Boolean))].map(id => subsByChannel[id]).filter(Number.isFinite);
  const medSubs = median(subs);
  const top5Dates = rows.slice(0, 5).map(r => dateMs(datesById[r.id] || r.uploadDate)).filter(Number.isFinite);
  const fresh = top5Dates.length ? top5Dates.filter(t => now - t <= 365 * DAY).length / top5Dates.length : null;
  const old = top5Dates.length ? top5Dates.filter(t => now - t > 730 * DAY).length / top5Dates.length : null;

  const dMed = logScore(medViews, 6), dSum = logScore(sumViews, 8);
  const demand = fresh == null ? (0.6 * dMed + 0.25 * dSum) / 0.85 : 0.6 * dMed + 0.25 * dSum + 0.15 * fresh * 100;
  const cSubs = logScore(medSubs, 6.3);
  const competition = old == null ? (0.5 * cSubs + 0.3 * titleMatch * 100) / 0.8 : 0.5 * cSubs + 0.3 * titleMatch * 100 + 0.2 * old * 100;
  const small = rows.filter(r => Number.isFinite(subsByChannel[r.channelId]) && subsByChannel[r.channelId] < 50000 && Number.isFinite(r.views) && medViews != null && r.views >= medViews).length;
  const opportunity = rows.length ? clamp((small / rows.length) * 200) : 0;
  const score = Math.round(clamp(0.5 * demand + 0.4 * (100 - competition) + 0.1 * opportunity));
  return {
    keyword, score,
    demand: r1(demand), competition: r1(competition), opportunity: r1(opportunity),
    inputs: { results: rows.length, medianViews: medViews, totalViews: sumViews, medianSubscribers: medSubs, channelsWithSubs: subs.length, titleMatchRate: r1(titleMatch * 100), top5Dated: top5Dates.length, top5FreshShare: fresh == null ? null : r1(fresh * 100), top5OldShare: old == null ? null : r1(old * 100), smallChannelWinners: small },
    formula: KEYWORD_FORMULA,
  };
}

// Versioned extension of keywordScore, not a separate service. Experimental,
// bounded-SERP heuristic: weights are a design hypothesis, not a win predictor.
const OPPORTUNITY_FORMULA = 'opportunity-v1: round(.40*demand + .30*supplyGap + .30*winnability). Demand: log10(1+median views/day)/4*100 (80%) and exact-query autocomplete count/10*100 (20%, omitted/reweighted if unavailable). Supply gap: .60*(1-mean title token coverage)*100 + .40*share of relevant dated results older than 730 days*100. Winnability: .50*share of known relevant channels under 10000 with views >= subscribers*100 + .30*log10(1+median views/subscribers)/log10(11)*100 + .20*old relevant share*100. Transforms clamped 0..100; final rounding only. Title relevance is token overlap, not semantic quality. No measured volume or corpus count; no quality assessment.';
function opportunityProfile(keyword, results, { subsByChannel = {}, datesById = {}, now, observedAt = null, suggestCount = null } = {}) {
  const kw = [...new Set(contentWords(keyword))];
  const validNumber = n => Number.isFinite(n) && n >= 0;
  const rows = (Array.isArray(results) ? results : []).filter(r => r && r.id).slice(0,20);
  const readings = rows.map(r => {
    const titleWords = new Set(words(r.title));
    const relevance = kw.length && r.title ? kw.filter(w => titleWords.has(w)).length / kw.length : null;
    const rawDate = datesById[r.id] ?? r.uploadDate;
    const t = typeof rawDate === 'number' ? rawDate : dateMs(rawDate);
    const ageDays = Number.isFinite(t) && t > 0 && t <= now ? (now-t)/DAY : null;
    const subs = subsByChannel[r.channelId];
    return {id:r.id, relevance, views:validNumber(r.views)?r.views:null, subscribers:validNumber(subs)&&subs>0?subs:null, ageDays};
  });
  const usable = readings.filter(r => r.relevance != null && r.views != null);
  const relevant = usable.filter(r => r.relevance >= .5);
  const dated = relevant.filter(r => r.ageDays != null);
  const sized = relevant.filter(r => r.subscribers != null);
  const rates = dated.map(r => r.views / Math.max(1,r.ageDays));
  const oldShare = dated.length ? dated.filter(r=>r.ageDays>730).length / dated.length : null;
  const meanRelevance = usable.length ? usable.reduce((a,r)=>a+r.relevance,0)/usable.length : null;
  const winners = sized.filter(r=>r.subscribers<10000 && r.views>=r.subscribers).length;
  const ratio = median(sized.map(r=>r.views/r.subscribers));
  const ac = validNumber(suggestCount)?suggestCount:null;
  const velocity = rates.length ? logScore(median(rates),4) : null;
  const demand = velocity == null ? null : ac == null ? velocity : .8*velocity+.2*clamp(ac*10);
  const gap = oldShare == null || meanRelevance == null ? null : .6*(1-meanRelevance)*100+.4*oldShare*100;
  const win = sized.length && oldShare != null ? .5*winners/sized.length*100+.3*clamp(Math.log10(1+ratio)/Math.log10(11)*100)+.2*oldShare*100 : null;
  const reasons = [];
  if (!kw.length) reasons.push('Target keyword required.');
  if (usable.length<5) reasons.push('At least five sampled titles with nonnegative view counts required.');
  if (dated.length<3) reasons.push('At least three relevant results with valid non-future upload dates required.');
  if (sized.length<3) reasons.push('At least three relevant results with positive known subscriber counts required.');
  if (!Number.isFinite(observedAt)||observedAt<=0||observedAt>now) reasons.push('Valid SERP source timestamp required.');
  const coverage = rows.length ? Math.round((usable.length+dated.length+sized.length)/(3*rows.length)*100) : 0;
  const stale = !Number.isFinite(observedAt)||now-observedAt>3*DAY;
  const factors = {
    demand:{value:demand,weight:.4,label:'Demand proxy: sampled views/day + autocomplete'},
    supplyGap:{value:gap,weight:.3,label:'Sampled title-relevance + stale-result gap proxy'},
    winnability:{value:win,weight:.3,label:'Under-10k wins + views/subscribers + stale results'},
  };
  const score = reasons.length ? null : Math.round(.4*demand+.3*gap+.3*win);
  // Factor panel: raw readings -> transform -> 0..100 sub-score -> weight, per factor. Unknowns stay null
  // and are listed as missing; they are never shown as 0 and never complete a factor on their own.
  const sub = (key, label, raw, transform, weight, value) => ({ key, label, raw, transform, weight, value: value == null ? null : r1(value) });
  const winShare = sized.length ? winners/sized.length*100 : null;
  const ratioScore = ratio == null ? null : clamp(Math.log10(1+ratio)/Math.log10(11)*100);
  const panel = [
    { key:'demand', label:factors.demand.label, weight:.4, value:demand==null?null:r1(demand), contribution:demand==null||score==null?null:r1(.4*demand),
      parts:[sub('velocity','Median views per day of relevant dated results',rates.length?r1(median(rates)):null,'log10(1 + v) / 4 x 100, clamped',ac==null?1:.8,velocity),
        sub('autocomplete','Exact-query autocomplete suggestions',ac,'min(count x 10, 100)',ac==null?0:.2,ac==null?null:clamp(ac*10))] },
    { key:'supplyGap', label:factors.supplyGap.label, weight:.3, value:gap==null?null:r1(gap), contribution:gap==null||score==null?null:r1(.3*gap),
      parts:[sub('relevance','Mean keyword-token coverage of sampled titles',meanRelevance==null?null:Math.round(meanRelevance*1000)/1000,'(1 - x) x 100',.6,meanRelevance==null?null:(1-meanRelevance)*100),
        sub('stale','Share of relevant dated results older than 730 days',oldShare==null?null:Math.round(oldShare*1000)/1000,'x x 100',.4,oldShare==null?null:oldShare*100)] },
    { key:'winnability', label:factors.winnability.label, weight:.3, value:win==null?null:r1(win), contribution:win==null||score==null?null:r1(.3*win),
      parts:[sub('smallWins','Relevant channels under 10,000 subscribers with views >= subscribers',sized.length?`${winners} of ${sized.length}`:null,'share x 100',.5,winShare),
        sub('viewsPerSub','Median views / subscribers (relevant, known subscribers)',ratio==null?null:Math.round(ratio*100)/100,'log10(1 + r) / log10(11) x 100, clamped',.3,ratioScore),
        sub('stale','Share of relevant dated results older than 730 days',oldShare==null?null:Math.round(oldShare*1000)/1000,'x x 100',.2,oldShare==null?null:oldShare*100)] },
  ];
  const missing = [
    'Measured search volume: no legitimate source; views and autocomplete are proxies.',
    'Google Trends direction: not joined into this score.',
    'Competitor quality rubric: not implemented.',
    ...(ac == null ? ['Autocomplete count: not recorded for this exact query; demand uses velocity only.'] : []),
    ...Object.entries(factors).filter(([, f]) => f.value == null).map(([, f]) => f.label + ': insufficient evidence.'),
  ];
  return {keyword, version:'opportunity-v1', status:reasons.length?'unscored':'scored', score, display: score == null ? 'Unscored' : String(score), panel, missing, rounding:'Only the final score is rounded (to an integer); factors and sub-scores are shown to 0.1 and combined unrounded.',
    confidence:reasons.length?'insufficient':stale||coverage<80||rows.length<10?'low':'medium', coverage, stale, observedAt, reasons, factors, formula:OPPORTUNITY_FORMULA,
    measuredVolume:{value:null,status:'unavailable',reason:'No measured search-volume source. Views and autocomplete are proxies, not searches/month.'},
    evidence:{sampleSize:rows.length, usable:usable.length, dated:dated.length, sized:sized.length, medianViewsPerDay:median(rates), meanTitleRelevance:meanRelevance, oldRelevantShare:oldShare, smallChannelWinners:winners, medianViewsPerSubscriber:ratio, autocompleteCount:ac, trends:null, quality:null, readings},
    limits:['Experimental, uncalibrated heuristic; not a probability of winning.', 'Bounded top-20 sample, not total competition.', 'Public counts may be rounded; precision unknown. Subscriber and upload snapshots may differ in time.', 'Trends and quality unavailable; channel-median outlier is a separate metric.'],
  };
}

const OUTLIER_TIERS = [20, 10, 5, 3];
function outlierTier(multiple) { for (const t of OUTLIER_TIERS) if (multiple >= t) return t; return 0; }

/**
 * outliers(videos, { now, baseline }) -> each video with multiple vs the channel median,
 * views per day when the upload date is known, and the tier (3, 5, 10, 20 or 0).
 * Shorts (under 60 s) and live streams are excluded from the median.
 */
function outliers(videos, { now = Date.now(), minDuration = 61 } = {}) {
  const list = (videos || []).filter(v => Number.isFinite(v.views) && !(v.liveStatus && v.liveStatus !== 'not_live' && v.liveStatus !== 'was_live'));
  const base = list.filter(v => !Number.isFinite(v.duration) || v.duration >= minDuration);
  const med = median(base.map(v => v.views));
  const rows = list.map(v => {
    const t = dateMs(v.uploadDate || v.published);
    const days = t ? Math.max(1, (now - t) / DAY) : null;
    const multiple = med ? v.views / med : null;
    return { ...v, channelMedian: med, multiple: multiple == null ? null : r1(multiple), tier: multiple == null ? 0 : outlierTier(multiple), viewsPerDay: days ? Math.round(v.views / days) : null, ageDays: days ? Math.round(days) : null, short: Number.isFinite(v.duration) && v.duration < minDuration };
  });
  rows.sort((a, b) => (b.multiple || 0) - (a.multiple || 0));
  return { median: med, count: base.length, rows, tiers: OUTLIER_TIERS };
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const SEASONS = ['winter', 'spring', 'summer', 'autumn', 'fall', 'christmas', 'holiday', 'frost', 'snow', 'snowfall', 'rain', 'rainy', 'storm', 'harvest', 'halloween', 'thanksgiving', 'midnight', 'night', 'evening', 'morning'];
const PLACES = ['cabin', 'apartment', 'library', 'cafe', 'café', 'lodge', 'loft', 'tokyo', 'paris', 'new york', 'harlem', 'chicago', 'chalet', 'cottage', 'study', 'balcony', 'lake', 'forest', 'mountain', 'hotel', 'lounge', 'bar', 'club', 'kitchen', 'bedroom', 'living room', 'reading nook'];
const INSTRUMENTS = ['piano', 'saxophone', 'sax', 'guitar', 'trumpet', 'bass', 'upright bass', 'vibraphone', 'organ', 'drums', 'brushes', 'strings', 'clarinet', 'violin', 'cello'];

function hasAny(text, list) { const t = ' ' + String(text || '').toLowerCase() + ' '; return list.filter(w => new RegExp('[^a-z]' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[^a-z]').test(t)); }

function jaccard(a, b) {
  const A = new Set(contentWords(a)), B = new Set(contentWords(b));
  if (!A.size || !B.size) return 0;
  let inter = 0; for (const w of A) if (B.has(w)) inter++;
  return inter / (A.size + B.size - inter);
}

const TITLE_FORMULA = 'Title score = keyword coverage (0 to 30) + length (0 to 20, best 40 to 70 characters and at most 15 words) + specificity (10 each for a place, a month or season, and a lead instrument) + novelty (20 x (1 - highest word overlap with the last 10 releases)). Honesty flags: "4K" without a verified 3840x2160 export, em dashes, all caps.';

/** titleScore(title, { keywords, recent, verified4k }) */
function titleScore(title, { keywords = [], recent = [], verified4k = false, profile = 'ambience-v1' } = {}) {
  const t = String(title || '').trim();
  const tw = new Set(words(t));
  const kwWords = [...new Set(keywords.flatMap(k => contentWords(k)))];
  const coverage = kwWords.length ? kwWords.filter(w => tw.has(w)).length / kwWords.length : 0;
  const len = t.length, wc = words(t).length;
  const lengthPts = wc > 15 ? 5 : (len >= 40 && len <= 70) ? 20 : ((len >= 30 && len < 40) || (len > 70 && len <= 90)) ? 12 : 5;
  const place = profile === 'general-v1' ? [] : hasAny(t, PLACES), when = profile === 'general-v1' ? [] : [...hasAny(t, MONTHS), ...hasAny(t, SEASONS)], inst = profile === 'general-v1' ? [] : hasAny(t, INSTRUMENTS);
  const specificity = (place.length ? 10 : 0) + (when.length ? 10 : 0) + (inst.length ? 10 : 0);
  const recentList = (recent || []).slice(0, 10);
  let maxSim = 0, closest = null;
  for (const r of recentList) { const s = jaccard(t, r); if (s > maxSim) { maxSim = s; closest = r; } }
  const novelty = 20 * (1 - maxSim);
  const flags = [];
  if (/\b4k\b/i.test(t) && !verified4k) flags.push('Says 4K but the export is not verified 3840x2160.');
  if (/\u2014/.test(t)) flags.push('Contains an em dash.');
  if (t.length > 8 && t === t.toUpperCase() && /[A-Z]/.test(t)) flags.push('All caps.');
  if (len > 100) flags.push('Longer than YouTube\'s 100 character limit.');
  const general = profile === 'general-v1';
  const score = Math.round(clamp(coverage * (general ? 45 : 30) + lengthPts * (general ? 1.5 : 1) + specificity + novelty * (general ? 1.25 : 1) - flags.length * 10));
  const formula = general ? 'general-v1: keyword token coverage (45) + length (30, scaled from existing 20-point rubric) + novelty vs supplied recent titles (25); honesty flags -10 each. No subject-specific bonuses. Heuristic, not CTR prediction.' : TITLE_FORMULA;
  return { title: t, profile, characters:t.length, score, parts: { coverage: r1(coverage * (general ? 45 : 30)), length: lengthPts * (general ? 1.5 : 1), specificity, novelty: r1(novelty * (general ? 1.25 : 1)) }, found: { place, when, instruments: inst }, closestRecent: closest, closestSimilarity: r1(maxSim * 100), flags, formula };
}

/** Earnings estimate from the research RPM range (labelled as an estimate everywhere). */
const RPM_RANGES = { ambience: [2, 6], faceless: [1, 5], default: [1, 4] };
function earningsEstimate(views, niche = 'ambience') {
  const [lo, hi] = RPM_RANGES[niche] || RPM_RANGES.default;
  const v = Number(views) || 0;
  return { low: Math.round(v / 1000 * lo), high: Math.round(v / 1000 * hi), rpm: [lo, hi], label: 'Estimate from the RPM range in the vault research (' + niche + ' $' + lo + ' to $' + hi + ' per 1,000 views), not a measurement.' };
}

// Publishing windows from the vault research (Fireplace Ambience Research 2026-10-17).
const SEASON_WINDOWS = [
  { id: 'autumn', label: 'Autumn', start: [9, 15], end: [10, 10], scenes: ['October library', 'autumn cabin'], note: 'Early autumn wave.' },
  { id: 'harvest', label: 'Late autumn, harvest mood', start: [10, 15], end: [11, 5], scenes: ['first-frost November', 'October library'], note: 'Harvest and first frost.' },
  { id: 'christmas', label: 'Christmas and winter', start: [10, 25], end: [11, 20], scenes: ['Christmas cabin', 'snowy lodge'], note: 'The biggest wave: top videos reach 3 to 5M views. Viewing peaks Dec 24 to 25.' },
  { id: 'january', label: 'January focus', start: [12, 10], end: [1, 10], scenes: ['January frost morning'], note: 'New year focus and study.' },
  { id: 'romance', label: 'Candlelit romance', start: [1, 15], end: [2, 7], scenes: ['candlelit romance'], note: 'Valentine season.' },
  { id: 'spring', label: 'Spring rain', start: [3, 1], end: [4, 15], scenes: ['spring rain'], note: 'Rain on glass.' },
];

/** Status of every window for a date: open now, upcoming (with days until it opens), or closed; upload-by = window end. */
function seasonCalendar(now = Date.now()) {
  const d = new Date(now);
  const y = d.getFullYear();
  const day = (yy, [m, dd]) => new Date(yy, m - 1, dd).getTime();
  const rows = SEASON_WINDOWS.map(w => {
    const wrap = w.end[0] < w.start[0] ? 1 : 0;
    let s = 0, e = 0;
    for (const sy of [y - 1, y, y + 1]) { s = day(sy, w.start); e = day(sy + wrap, w.end); if (e + DAY > now) break; }
    const open = now >= s && now <= e + DAY - 1;
    const iso = (t) => { const x = new Date(t); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
    return { ...w, opens: iso(s), uploadBy: iso(e), status: open ? 'open' : 'upcoming', daysUntilOpen: open ? 0 : Math.ceil((s - now) / DAY), daysLeft: open ? Math.ceil((e - now) / DAY) : null };
  }).sort((a, b) => (a.status === 'open' ? -1 : 0) - (b.status === 'open' ? -1 : 0) || a.daysUntilOpen - b.daysUntilOpen);
  return { today: (() => { const x = new Date(now); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; })(), windows: rows, rule: 'Seasonal videos need 4 to 8 weeks to get found, so upload by the window end.', source: 'research notes of 2026-10-17' };
}

module.exports = { seasonCalendar, SEASON_WINDOWS, median, keywordScore, outliers, outlierTier, titleScore, earningsEstimate, jaccard, words, contentWords, dateMs, KEYWORD_FORMULA, TITLE_FORMULA, OUTLIER_TIERS, MONTHS, SEASONS, PLACES, INSTRUMENTS };
