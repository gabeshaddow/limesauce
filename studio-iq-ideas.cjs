'use strict';
// Studio IQ helpers: Daily Ideas (LLM prompt, parser, no-LLM templates),
// TikTok/Instagram public-profile outliers through yt-dlp, and the Google
// OAuth URL for the owner's OWN client (YouTube Analytics is free; we never create
// the client for him).
const { execFile } = require('node:child_process');
const { median, contentWords, PLACES, SEASONS, INSTRUMENTS, MONTHS } = require('./yt-score.cjs');

function tasteLines(taste) {
  const t = taste || {}, out = [];
  const list = (a) => (Array.isArray(a) ? a : []).map(String).filter(Boolean).slice(0, 8).map((s) => '- ' + s.slice(0, 120)).join('\n');
  if (list(t.liked)) out.push('The creator liked these earlier ideas:\n' + list(t.liked));
  if (list(t.disliked)) out.push('They turned these down:\n' + list(t.disliked));
  return out.length ? '\n\n' + out.join('\n') + '\nLean toward what he liked and away from what he turned down.' : '';
}

function ideaPrompt(src, group, taste) {
  const lines = src.sources.slice(0, 18).map((s, i) => `${i + 1}. "${s.title}" (${s.channel}, ${s.niche}): ${s.views} views, ${s.why}`);
  const me = require('./owner-core.cjs').owner();
  const about = me.about ? `About the creator: ${me.about}\n` : '';
  const brief = about + (group === 'fireplace'
    ? 'The channel makes long fireplace jazz ambience videos (a cozy room with a real fireplace, slow jazz, 1 to 3 hours). Ideas must be scenes the creator can render: a specific place, a month or season, weather, one sound, the lead instrument. Always a real wood fireplace, never a stove; no people.'
    : 'The creator makes narrated videos: sleep stories, how songs were made, hip hop history, album breakdowns. Ideas must be specific (one story, one song, one album, one moment), doable with narration, stock or generated visuals and no face.');
  return [
    { role: 'system', content: 'You turn real YouTube outlier data into video ideas. Reply with JSON only: an array of 6 objects {"title": string under 90 characters, "angle": one sentence on why it should work, "basedOn": [source numbers], "keyword": the search phrase it targets}. No em dashes, no emojis, no all caps, never claim 4K.' },
    { role: 'user', content: `${brief}\n\nToday's outliers from our index (views vs their own channel median):\n${lines.join('\n')}\n\nWrite 6 ideas that borrow what made these outliers work without copying their titles.${tasteLines(taste)}` },
  ];
}

function predictFor(basedOn, src) {
  const ms = basedOn.map(n => src.sources[n - 1]).filter(Boolean).map(s => s.multiple).filter(Number.isFinite);
  if (!src.ownMedian || !ms.length) return src.predicted;
  const m = median(ms);
  const cap = src.nicheMedian || Infinity;
  const lo = Math.round(Math.min(src.ownMedian * Math.min(3, Math.max(1, m * 0.5)), cap));
  const hi = Math.round(Math.min(src.ownMedian * Math.min(10, Math.max(1.5, m)), cap));
  return [Math.min(lo, hi), Math.max(lo, hi)];
}

function parseIdeas(text, src) {
  const s = String(text || '');
  const a = s.indexOf('['), b = s.lastIndexOf(']');
  if (a < 0 || b <= a) return [];
  let arr; try { arr = JSON.parse(s.slice(a, b + 1)); } catch { return []; }
  return (Array.isArray(arr) ? arr : []).filter(x => x && x.title).slice(0, 8).map(x => {
    const basedOn = (Array.isArray(x.basedOn) ? x.basedOn : []).map(Number).filter(n => n >= 1 && n <= src.sources.length);
    return {
      title: String(x.title).replace(/\u2014/g, ', ').replace(/\b(4k|uhd)\b/gi, '').replace(/\s{2,}/g, ' ').trim().slice(0, 100),
      angle: String(x.angle || '').replace(/\u2014/g, ', ').slice(0, 300), keyword: String(x.keyword || '').toLowerCase().slice(0, 80),
      sources: basedOn.map(n => ({ id: src.sources[n - 1].id, title: src.sources[n - 1].title, channel: src.sources[n - 1].channel, multiple: src.sources[n - 1].multiple, views: src.sources[n - 1].views })),
      predicted: predictFor(basedOn, src), baseline: src.baseline,
    };
  });
}

/** No-LLM ideas (the 7:30 cron): keep each outlier's setting words and remix them into the owner's format. */
function templateIdeas(src, group) {
  const out = [];
  const pick = (t, list) => list.find(w => new RegExp('\\b' + w + '\\b', 'i').test(t));
  const cap = (w) => w ? w.replace(/\b\w/g, c => c.toUpperCase()) : '';
  const month = MONTHS[new Date().getMonth()];
  src.sources.slice(0, 6).forEach((s, i) => {
    let title;
    if (group === 'fireplace') {
      const place = pick(s.title, PLACES) || ['cabin', 'library', 'apartment', 'lodge', 'loft', 'cottage'][i % 6];
      const season = pick(s.title, SEASONS) || month;
      const inst = pick(s.title, INSTRUMENTS) || ['piano', 'saxophone', 'upright bass', 'guitar', 'vibraphone', 'trumpet'][i % 6];
      title = `${cap(season)} ${cap(place)} Fireplace, Slow ${cap(inst)} Jazz for Reading and Sleep`;
    } else {
      const words = contentWords(s.title).filter(w => w.length > 3).slice(0, 4).join(' ');
      title = `${cap(words)}: the story told in one sitting`;
    }
    out.push({ title, angle: `Same setting as "${s.title}" (${s.why}).`, keyword: s.niche || '', sources: [{ id: s.id, title: s.title, channel: s.channel, multiple: s.multiple, views: s.views }], predicted: predictFor([i + 1], src), baseline: src.baseline });
  });
  return out;
}

/** TikTok public profile -> videos with views vs the profile median (Instagram profiles need a login in yt-dlp, so they are refused). */
function socialOutliers({ url, ytdlp, index, q, run = defaultRun, limit = 60 }) {
  const u = String(url || '').trim();
  if (/instagram\.com/i.test(u)) return Promise.reject(new Error('Instagram profiles cannot be read without logging in (yt-dlp marks its Instagram profile reader broken), and Studio IQ never uses logged-in pages.'));
  if (!/^https:\/\/(www\.)?tiktok\.com\/@[\w.-]+\/?$/i.test(u)) return Promise.reject(new Error('Paste a public TikTok profile link like https://www.tiktok.com/@name'));
  return run(ytdlp, ['-J', '--no-warnings', '--flat-playlist', '--playlist-end', String(limit), u]).then((out) => {
    const d = JSON.parse(out);
    const rows = (d.entries || []).filter(e => e && e.id).map(e => ({ id: 'tt:' + e.id, title: String(e.title || e.description || '').slice(0, 200), views: e.view_count ?? null, likes: e.like_count ?? null, comments: e.comment_count ?? null, duration: e.duration ?? null, timestamp: e.timestamp ?? null, channel: e.channel || e.uploader }));
    const chId = 'tt:' + (d.id || u);
    index.upsertChannel({ id: chId, name: rows[0] ? rows[0].channel : u, handle: u.split('@')[1], role: 'discovered', source: 'yt-dlp tiktok profile', platform: 'tiktok' });
    index.ingestVideos(rows.map(r => ({ ...r, channelId: chId, uploadDate: r.timestamp })), { source: 'yt-dlp tiktok profile', channelId: chId, isShortTab: true, platform: 'tiktok' });
    const med = median(rows.map(r => r.views));
    const res = rows.map(r => ({ ...r, url: u.replace(/\/$/, '') + '/video/' + r.id.slice(3), multiple: med && r.views != null ? Math.round(r.views / med * 10) / 10 : null })).sort((a, b) => (b.multiple || 0) - (a.multiple || 0));
    return { profile: u, median: med, rows: res, source: 'yt-dlp TikTok public profile (logged out)', at: new Date().toISOString() };
  });
}

function defaultRun(exe, args) {
  return new Promise((resolve, reject) => execFile(exe, args, { windowsHide: true, maxBuffer: 64 * 1024 * 1024, timeout: 120000 }, (err, out, errOut) => err ? reject(new Error(String(errOut || err.message).trim().split(/\r?\n/).slice(-2).join(' '))) : resolve(String(out))));
}

const OAUTH_SCOPES = ['https://www.googleapis.com/auth/yt-analytics.readonly', 'https://www.googleapis.com/auth/youtube.readonly'];
function oauthUrl({ clientId, redirect, state, challenge }) {
  return 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({ client_id: clientId, redirect_uri: redirect, response_type: 'code', scope: OAUTH_SCOPES.join(' '), access_type: 'offline', prompt: 'consent', state, code_challenge: challenge, code_challenge_method: 'S256' });
}

module.exports = { ideaPrompt, parseIdeas, templateIdeas, predictFor, socialOutliers, oauthUrl, OAUTH_SCOPES };
