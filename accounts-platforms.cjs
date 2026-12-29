'use strict';
// Accounts: the nine platforms and how each one is read. Read only: nothing here posts, follows or signs in.
//
// Two kinds of read path:
//   public  a page or API the platform serves to anyone, with no sign-in (YouTube channel page, TikTok
//           profile page, Instagram profile page, the Bluesky public API). The app already read the first three.
//   key     the platform's own API with the user's own key or token (kept encrypted, see accounts-keys.cjs).
// Platforms that only allow a key read say "needs your key" until the user adds one. Nothing is scraped behind
// a sign-in, no bot check is worked around, and a number is returned only when the response really held it for
// exactly this account. Everything else comes back as null or as a plain error.

// The short agent line the app has always sent for these public pages. It does not pose as a named browser:
// if a platform stops serving the page to it, the account says "could not read" rather than dressing up as Chrome.
const UA = 'Mozilla/5.0';
const TIMEOUT_MS = 15000;

class ReadError extends Error {
  /** kind: needs_key | key_refused | rate_limited | not_found | blocked | error */
  constructor(kind, message, extra = {}) { super(message); this.kind = kind; Object.assign(this, extra); }
}

/** A real count: a whole number, zero or more. Anything else is null, never a guess. */
function int(v) {
  if (typeof v === 'string' && /^\d{1,15}$/.test(v.trim())) v = Number(v.trim());
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null;
}
const WORDS = { k: 1e3, thousand: 1e3, m: 1e6, million: 1e6, b: 1e9, billion: 1e9 };
/** "33,341" -> 33341 (exact), "33.3K" or "531 million" -> rounded by the platform. Null when it is not a count. */
function parseCount(text) {
  const m = String(text == null ? '' : text).trim().match(/^([\d,]+(?:\.\d+)?)\s*(k|m|b|thousand|million|billion)?$/i);
  if (!m) return null;
  const mult = m[2] ? WORDS[m[2].toLowerCase()] : 1;
  const n = Math.round(Number(m[1].replace(/,/g, '')) * mult);
  if (!Number.isSafeInteger(n) || n < 0) return null;
  return { value: n, rounded: !!m[2] };
}
const str = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const httpsUrl = (v) => { const s = str(v, 2000).replace(/&amp;/g, '&'); return /^https:\/\/[^\s"'<>]+$/.test(s) ? s : ''; };
const same = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();
const metaContent = (html, name) => {
  const tag = [...String(html).matchAll(/<meta\b[^>]*>/gi)].map((m) => m[0]).find((s) => new RegExp(`(?:property|name)=["']${name}["']`, 'i').test(s));
  return tag ? (tag.match(/content=["']([^"']*)["']/i) || [])[1] || '' : '';
};

// ---------- handles ----------
/** Take what the user typed or pasted (a handle, @handle or a profile link) down to the bare handle. */
function bareHandle(input) {
  let s = str(input, 300);
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s) || /^(www\.)?[a-z0-9-]+\.(com|net|app|social)\//i.test(s)) {
    s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/[?#].*$/, '').replace(/\/+$/, '');
    const parts = s.split('/').slice(1).filter(Boolean);
    // linkedin.com/company/<x>, youtube.com/channel/<id>, bsky.app/profile/<handle>, pinterest.com/<x>
    s = parts.length > 1 && /^(company|channel|profile|c|user|in|showcase)$/i.test(parts[0]) ? parts[1] : parts[0] || '';
  }
  return s.replace(/^@+/, '').trim();
}

// ---------- the platforms ----------
// reads: the one plain line the Add account flow shows. keyScope: 'platform' = one key reads every account on
// that platform; 'account' = each account has its own token (it belongs to that account).
const PLATFORMS = {
  youtube: {
    label: 'YouTube', word: 'subscribers', handleHint: '@handle of the channel', handle: /^[A-Za-z0-9._-]{3,30}$/,
    url: (h) => (/^UC[A-Za-z0-9_-]{22}$/.test(h) ? `https://www.youtube.com/channel/${h}` : `https://www.youtube.com/@${h}`),
    reads: 'Reads the subscriber count, video count and picture from the public channel page. Nothing is posted.',
    paths: ['public', 'key'], keyScope: 'platform', keyName: 'YouTube Data API key',
    keyWhy: 'Optional. With your own key the total views are read too.', keyHelp: 'https://developers.google.com/youtube/v3/getting-started',
  },
  tiktok: {
    label: 'TikTok', word: 'followers', handleHint: '@handle', handle: /^[A-Za-z0-9._]{2,24}$/,
    url: (h) => `https://www.tiktok.com/@${h}`,
    reads: 'Reads followers, likes, video count and picture from the public profile page. Nothing is posted.',
    paths: ['public'], keyScope: null,
  },
  instagram: {
    label: 'Instagram', word: 'followers', handleHint: '@handle', handle: /^[A-Za-z0-9._]{1,30}$/,
    url: (h) => `https://www.instagram.com/${h}/`,
    reads: 'Reads followers and post count. Instagram often hides its public page behind a sign-in, so your own access token is the reliable way. Nothing is posted.',
    paths: ['public', 'key'], keyScope: 'account', keyName: 'Instagram access token',
    keyWhy: 'From your own Meta developer app, for this account. LimeSauce never asks for your Instagram password.', keyHelp: 'https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login',
  },
  x: {
    label: 'X', word: 'followers', handleHint: '@handle', handle: /^[A-Za-z0-9_]{1,15}$/,
    url: (h) => `https://x.com/${h}`,
    reads: 'Reads followers and post count through the X API. X shows no counts without a sign-in, so this needs your own API token. Nothing is posted.',
    paths: ['key'], keyScope: 'platform', keyName: 'X API bearer token',
    keyWhy: 'From your own X developer project. One token reads every X account you add.', keyHelp: 'https://docs.x.com/x-api/users/user-lookup-by-username',
  },
  threads: {
    label: 'Threads', word: 'followers', handleHint: '@handle', handle: /^[A-Za-z0-9._]{1,30}$/,
    url: (h) => `https://www.threads.net/@${h}`,
    reads: 'Reads followers through the Threads API with your own access token. Nothing is posted.',
    paths: ['key'], keyScope: 'account', keyName: 'Threads access token',
    keyWhy: 'From your own Meta developer app, for this account.', keyHelp: 'https://developers.facebook.com/docs/threads/insights',
  },
  facebook: {
    label: 'Facebook', word: 'followers', handleHint: 'Page name in its link, or the Page ID', handle: /^[A-Za-z0-9.-]{3,60}$/,
    url: (h) => `https://www.facebook.com/${h}`,
    reads: 'Reads the followers and likes of a Page you manage through the Graph API with your own Page token. Nothing is posted.',
    paths: ['key'], keyScope: 'account', keyName: 'Facebook Page access token',
    keyWhy: 'From your own Meta developer app, for this Page.', keyHelp: 'https://developers.facebook.com/docs/graph-api/reference/page/',
  },
  linkedin: {
    label: 'LinkedIn', word: 'followers', handleHint: 'Company page ID (the number in the page admin link)', handle: /^\d{3,14}$/,
    url: (h) => `https://www.linkedin.com/company/${h}/`,
    reads: 'Reads the follower count of a company page you manage through the LinkedIn API with your own token. LinkedIn gives no count for personal profiles. Nothing is posted.',
    paths: ['key'], keyScope: 'account', keyName: 'LinkedIn access token',
    keyWhy: 'From your own LinkedIn developer app with page admin access.', keyHelp: 'https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/organization-lookup-api',
  },
  bluesky: {
    label: 'Bluesky', word: 'followers', handleHint: 'handle, like name.bsky.social', handle: /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i,
    url: (h) => `https://bsky.app/profile/${h}`,
    reads: 'Reads followers, post count and picture from the Bluesky public API. No key needed. Nothing is posted.',
    paths: ['public'], keyScope: null,
  },
  pinterest: {
    label: 'Pinterest', word: 'followers', handleHint: 'username', handle: /^[A-Za-z0-9_]{3,30}$/,
    url: (h) => `https://www.pinterest.com/${h}/`,
    reads: 'Reads followers, monthly views and pin count through the Pinterest API with your own access token. Nothing is posted.',
    paths: ['key'], keyScope: 'account', keyName: 'Pinterest access token', viewsWord: 'monthly views',
    keyWhy: 'From your own Pinterest developer app, for this account.', keyHelp: 'https://developers.pinterest.com/docs/api/v5/user_account-get',
  },
};
const PLATFORM_IDS = Object.keys(PLATFORMS);
const platformId = (v) => { const s = String(v || '').trim().toLowerCase(); return s === 'twitter' ? 'x' : PLATFORMS[s] ? s : ''; };

/** Clean a typed handle for one platform. Returns { ok, handle } or { ok: false, error } in plain words. */
function cleanHandle(platform, input) {
  const p = PLATFORMS[platform];
  if (!p) return { ok: false, error: 'That platform is not supported.' };
  let h = bareHandle(input);
  if (platform === 'bluesky' && h && !h.includes('.')) h += '.bsky.social';
  if (platform === 'bluesky') h = h.toLowerCase();
  if (!h) return { ok: false, error: 'Type the ' + p.handleHint + '.' };
  if (!p.handle.test(h)) return { ok: false, error: `That is not a valid ${p.label} ${platform === 'linkedin' ? 'company page ID' : 'handle'}. Use the ${p.handleHint}.` };
  return { ok: true, handle: h };
}
const accountId = (platform, handle) => `${platform}:${String(handle).toLowerCase()}`;
/** Which secret a platform's key read uses: one per platform, or one per account. */
function keyScopeFor(account) {
  const p = PLATFORMS[account.platform];
  if (!p || !p.keyScope) return null;
  return p.keyScope === 'platform' ? 'platform:' + account.platform : 'account:' + account.id;
}

// ---------- public parsers (pure: text in, numbers out) ----------
const PUBLIC = {
  youtube: {
    request: (a) => ({ url: PLATFORMS.youtube.url(a.handle), headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9' } }),
    parse(a, html) {
      const raw = (String(html).match(/var ytInitialData\s*=\s*(\{[\s\S]*?\});\s*<\/script>/) || [])[1];
      if (!raw) throw new ReadError('blocked', 'YouTube did not send the channel page (a consent or sign-in page came back instead).');
      let d; try { d = JSON.parse(raw); } catch { throw new ReadError('error', 'The YouTube channel page could not be read.'); }
      const meta = (d.metadata && d.metadata.channelMetadataRenderer) || {};
      const vanity = (str(meta.vanityChannelUrl, 300).match(/\/@([^/?#]+)$/) || [])[1] || '';
      // Identity: this page must be exactly the channel that was asked for.
      if (!(same(vanity, a.handle) || same(meta.externalId, a.handle))) throw new ReadError('not_found', 'YouTube did not return this exact channel.');
      // Only the channel's own header. The page also lists other channels with their own counts.
      const header = JSON.stringify(d.header || {});
      const pick = (word) => { const m = header.match(new RegExp(`"(?:accessibilityLabel|content|simpleText|label)":"(?:[^"]*?, )?([\\d.,]+)\\s?(thousand|million|billion|[KMB])?\\s+${word}s?\\b`, 'i')); return m ? parseCount(m[1] + (m[2] ? ' ' + m[2] : '')) : null; };
      const subs = pick('subscriber');
      if (!subs) throw new ReadError('error', 'YouTube does not show a subscriber count for this channel.');
      const vids = pick('video');
      const thumbs = (meta.avatar && meta.avatar.thumbnails) || [];
      return { followers: subs.value, precision: subs.rounded ? 'rounded' : 'exact', posts: vids ? vids.value : null, views: null, likes: null, name: str(meta.title, 120), avatarUrl: httpsUrl(str(thumbs[0] && thumbs[0].url, 2000).replace(/=s\d+-/, '=s160-')) };
    },
  },
  tiktok: {
    request: (a) => ({ url: PLATFORMS.tiktok.url(a.handle), headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9' } }),
    parse(a, html) {
      const raw = (String(html).match(/<script[^>]+id=["']__UNIVERSAL_DATA_FOR_REHYDRATION__["'][^>]*>([\s\S]*?)<\/script>/i) || [])[1];
      if (!raw) throw new ReadError('blocked', 'TikTok did not send the profile page (it asked for a check or a sign-in).');
      let info; try { const scope = JSON.parse(raw).__DEFAULT_SCOPE__; info = scope && scope['webapp.user-detail'] && scope['webapp.user-detail'].userInfo; } catch { info = null; }
      if (!info || !info.user) throw new ReadError('not_found', 'TikTok has no public profile with this handle, or it hid the profile.');
      if (!same(info.user.uniqueId, a.handle)) throw new ReadError('not_found', 'TikTok did not return this exact account.');
      // statsV2 holds the exact numbers as text; stats is rounded and can overflow.
      const v2 = info.statsV2 || {}, v1 = info.stats || {};
      const exact = int(v2.followerCount);
      const followers = exact != null ? exact : int(v1.followerCount);
      if (followers == null) throw new ReadError('error', 'TikTok sent the profile without a follower count.');
      const first = (...xs) => { for (const x of xs) { const n = int(x); if (n != null) return n; } return null; };
      return { followers, precision: exact != null ? 'exact' : 'rounded', likes: first(v2.heartCount, v2.heart, v1.heart), posts: first(v2.videoCount, v1.videoCount), views: null, name: str(info.user.nickname, 120), avatarUrl: httpsUrl(info.user.avatarMedium || info.user.avatarLarger || info.user.avatarThumb) };
    },
  },
  instagram: {
    request: (a) => ({ url: PLATFORMS.instagram.url(a.handle), headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9' } }),
    parse(a, html) {
      const description = metaContent(html, 'og:description') || metaContent(html, 'description');
      // Only a description that names this exact account counts. A sign-in page never does.
      if (!description.toLowerCase().includes('@' + a.handle.toLowerCase())) throw new ReadError('blocked', 'Instagram asked for a sign-in instead of showing the public profile. Add your own access token to read this account.');
      const f = parseCount((description.match(/([\d,.]+\s*[KMB]?)\s+Followers/i) || [])[1]);
      if (!f) throw new ReadError('error', 'Instagram sent the profile without a follower count.');
      const p = parseCount((description.match(/([\d,.]+\s*[KMB]?)\s+Posts/i) || [])[1]);
      return { followers: f.value, precision: f.rounded ? 'rounded' : 'exact', posts: p ? p.value : null, views: null, likes: null, name: '', avatarUrl: httpsUrl(metaContent(html, 'og:image')) };
    },
  },
  bluesky: {
    source: 'public API',
    request: (a) => ({ url: 'https://public.api.bsky.app/xrpc/app.bsky.actor.getProfile?actor=' + encodeURIComponent(a.handle), headers: { Accept: 'application/json' }, json: true }),
    parse(a, j) {
      if (!j || typeof j !== 'object' || !same(j.handle, a.handle)) throw new ReadError('not_found', 'Bluesky has no profile with this handle.');
      const followers = int(j.followersCount);
      if (followers == null) throw new ReadError('error', 'Bluesky sent the profile without a follower count.');
      return { followers, precision: 'exact', posts: int(j.postsCount), views: null, likes: null, name: str(j.displayName, 120), avatarUrl: httpsUrl(j.avatar) };
    },
  },
};

// ---------- key parsers (the platform's own API, shapes from its public docs) ----------
const bearer = (key) => ({ Authorization: 'Bearer ' + key, Accept: 'application/json' });
const KEYED = {
  youtube: {
    // YouTube Data API v3 channels.list. The key goes in a header, never in the link.
    requests: (a, key) => [{ url: 'https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics&' + (/^UC[A-Za-z0-9_-]{22}$/.test(a.handle) ? 'id=' + a.handle : 'forHandle=' + encodeURIComponent('@' + a.handle)), headers: { 'X-goog-api-key': key, Accept: 'application/json' } }],
    parse(a, [j]) {
      const it = j && Array.isArray(j.items) ? j.items[0] : null;
      if (!it) throw new ReadError('not_found', 'YouTube has no channel with this handle.');
      const sn = it.snippet || {}, st = it.statistics || {};
      if (!(same(str(sn.customUrl).replace(/^@/, ''), a.handle) || same(it.id, a.handle))) throw new ReadError('not_found', 'YouTube did not return this exact channel.');
      const followers = st.hiddenSubscriberCount === true ? null : int(st.subscriberCount);
      if (followers == null) throw new ReadError('error', 'This channel hides its subscriber count.');
      const th = sn.thumbnails || {};
      // The API rounds subscribers to three figures; views and videos are exact.
      return { followers, precision: 'rounded', views: int(st.viewCount), posts: int(st.videoCount), likes: null, name: str(sn.title, 120), avatarUrl: httpsUrl((th.medium || th.default || th.high || {}).url) };
    },
  },
  instagram: {
    // Instagram API with Instagram Login: GET /me with the account's own token.
    requests: (a, key) => [{ url: 'https://graph.instagram.com/v21.0/me?fields=user_id,username,name,followers_count,media_count,profile_picture_url', headers: bearer(key) }],
    parse(a, [j]) {
      if (!j || !same(j.username, a.handle)) throw new ReadError('key_refused', j && j.username ? `This token belongs to @${str(j.username, 40)}, not @${a.handle}.` : 'Instagram did not say which account this token belongs to.');
      const followers = int(j.followers_count);
      if (followers == null) throw new ReadError('error', 'Instagram sent the account without a follower count.');
      return { followers, precision: 'exact', posts: int(j.media_count), views: null, likes: null, name: str(j.name, 120), avatarUrl: httpsUrl(j.profile_picture_url) };
    },
  },
  x: {
    // X API v2 user lookup by username.
    requests: (a, key) => [{ url: `https://api.x.com/2/users/by/username/${encodeURIComponent(a.handle)}?user.fields=public_metrics,profile_image_url,name,username`, headers: bearer(key) }],
    parse(a, [j]) {
      const u = j && j.data;
      if (!u || !same(u.username, a.handle)) throw new ReadError('not_found', 'X has no account with this handle.');
      const m = u.public_metrics || {};
      const followers = int(m.followers_count);
      if (followers == null) throw new ReadError('error', 'X sent the account without a follower count.');
      return { followers, precision: 'exact', posts: int(m.tweet_count), views: null, likes: null, name: str(u.name, 120), avatarUrl: httpsUrl(str(u.profile_image_url, 2000).replace('_normal.', '_200x200.')) };
    },
  },
  threads: {
    // Threads API: the profile, then the followers_count insight.
    requests: (a, key) => [
      { url: 'https://graph.threads.net/v1.0/me?fields=id,username,name,threads_profile_picture_url', headers: bearer(key) },
      { url: 'https://graph.threads.net/v1.0/me/threads_insights?metric=followers_count', headers: bearer(key) },
    ],
    parse(a, [me, ins]) {
      if (!me || !same(me.username, a.handle)) throw new ReadError('key_refused', me && me.username ? `This token belongs to @${str(me.username, 40)}, not @${a.handle}.` : 'Threads did not say which account this token belongs to.');
      const row = ins && Array.isArray(ins.data) ? ins.data.find((r) => r && r.name === 'followers_count') : null;
      const followers = int(row && row.total_value && row.total_value.value);
      if (followers == null) throw new ReadError('error', 'Threads sent no follower count. It gives one only to accounts with 100 followers or more.');
      return { followers, precision: 'exact', posts: null, views: null, likes: null, name: str(me.name, 120), avatarUrl: httpsUrl(me.threads_profile_picture_url) };
    },
  },
  facebook: {
    // Graph API Page node.
    requests: (a, key) => [{ url: `https://graph.facebook.com/v21.0/${encodeURIComponent(a.handle)}?fields=id,name,username,followers_count,fan_count,picture.type(large){url}`, headers: bearer(key) }],
    parse(a, [j]) {
      if (!j || !(same(j.username, a.handle) || same(j.id, a.handle))) throw new ReadError('not_found', 'Facebook did not return this exact Page.');
      const followers = int(j.followers_count);
      if (followers == null) throw new ReadError('error', 'Facebook sent the Page without a follower count.');
      return { followers, precision: 'exact', likes: int(j.fan_count), posts: null, views: null, name: str(j.name, 120), avatarUrl: httpsUrl(j.picture && j.picture.data && j.picture.data.url) };
    },
  },
  linkedin: {
    // LinkedIn networkSizes for an organization (company page followers).
    requests: (a, key) => [{ url: `https://api.linkedin.com/rest/networkSizes/${encodeURIComponent('urn:li:organization:' + a.handle)}?edgeType=COMPANY_FOLLOWED_BY_MEMBER`, headers: { ...bearer(key), 'LinkedIn-Version': '202411', 'X-Restli-Protocol-Version': '2.0.0' } }],
    parse(a, [j]) {
      const followers = int(j && j.firstDegreeSize);
      if (followers == null) throw new ReadError('error', 'LinkedIn sent no follower count for this company page.');
      return { followers, precision: 'exact', posts: null, views: null, likes: null, name: '', avatarUrl: '' };
    },
  },
  pinterest: {
    // Pinterest API v5 user_account (the token's own account).
    requests: (a, key) => [{ url: 'https://api.pinterest.com/v5/user_account', headers: bearer(key) }],
    parse(a, [j]) {
      if (!j || !same(j.username, a.handle)) throw new ReadError('key_refused', j && j.username ? `This token belongs to ${str(j.username, 40)}, not ${a.handle}.` : 'Pinterest did not say which account this token belongs to.');
      const followers = int(j.follower_count);
      if (followers == null) throw new ReadError('error', 'Pinterest sent the account without a follower count.');
      return { followers, precision: 'exact', views: int(j.monthly_views), posts: int(j.pin_count), likes: null, name: str(j.business_name, 120), avatarUrl: httpsUrl(j.profile_image) };
    },
  },
};

// ---------- reading ----------
/** How long a "slow down" answer asks us to wait, in ms (Retry-After seconds or date, or X's reset time). */
function retryAfterMs(headers, now) {
  const get = (k) => { try { return headers && typeof headers.get === 'function' ? headers.get(k) : null; } catch { return null; } };
  const ra = get('retry-after');
  if (ra && /^\d+$/.test(ra.trim())) return Math.min(Number(ra) * 1000, 24 * 3600000);
  if (ra && Number.isFinite(Date.parse(ra))) return Math.max(0, Math.min(Date.parse(ra) - now, 24 * 3600000));
  const reset = get('x-rate-limit-reset');
  if (reset && /^\d+$/.test(reset.trim())) return Math.max(0, Math.min(Number(reset) * 1000 - now, 24 * 3600000));
  return null;
}
const RETRY_WAIT_MS = 1200;
async function fetchOne(req, { fetchImpl, now, label, keyed, pause }) {
  let r;
  // A dropped connection is tried once more after a moment. A slow answer, an error page or "slow down" is not:
  // those are answers, and asking again at once would only add load.
  for (let attempt = 0; ; attempt++) {
    try { r = await fetchOnce(req, { fetchImpl, keyed }); break; }
    catch (e) {
      const slow = !!e && e.name === 'TimeoutError';
      if (attempt === 0 && !slow) { await pause(RETRY_WAIT_MS); continue; }
      throw new ReadError('error', `${label} could not be reached (${slow ? 'it took too long' : 'network error'}).`);
    }
  }
  return answer(r, req, { now, label, keyed });
}
function fetchOnce(req, { fetchImpl, keyed }) {
  // A request that carries the user's key never follows a redirect: the key goes to the platform's own API host only.
  return fetchImpl(req.url, { headers: req.headers, redirect: keyed ? 'error' : 'follow', signal: AbortSignal.timeout(TIMEOUT_MS) });
}
async function answer(r, req, { now, label, keyed }) {
  if (r.status === 429) throw new ReadError('rate_limited', `${label} asked us to slow down.`, { retryAfterMs: retryAfterMs(r.headers, now()) });
  if (keyed && (r.status === 401 || r.status === 403)) throw new ReadError('key_refused', `${label} refused your key. Check that it is still valid and has read access.`);
  if (r.status === 404) throw new ReadError('not_found', `${label} has no account with this handle.`);
  // Bluesky answers 400 for a handle that does not exist.
  if (r.status === 400 && !keyed) throw new ReadError('not_found', `${label} has no account with this handle.`);
  if (!r.ok) throw new ReadError(r.status === 403 ? 'blocked' : 'error', `${label} answered with an error (${r.status}).`);
  if (!keyed && !req.json) return r.text();
  try { return await r.json(); } catch { throw new ReadError('error', `${label} sent an answer that could not be read.`); }
}

/**
 * Read one account once. Returns
 *   { ok: true, source, followers, views, likes, posts, precision, name, avatarUrl }
 *   { ok: false, kind, error, retryAfterMs? }
 * getKey(scope) returns the user's key for that scope, or ''. A key read is tried first; a platform with a
 * public page falls back to it when there is no key.
 */
async function readAccount(account, { fetchImpl = globalThis.fetch, getKey = () => '', now = () => Date.now(), pause = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const p = PLATFORMS[account.platform];
  if (!p) return { ok: false, kind: 'error', error: 'That platform is not supported.' };
  const ctx = { fetchImpl, now, label: p.label, pause };
  const scope = keyScopeFor(account);
  let key = '';
  try { key = scope ? String((await getKey(scope)) || '') : ''; } catch { key = ''; }
  const done = (m, source) => {
    const followers = int(m.followers);
    if (followers == null) return { ok: false, kind: 'error', error: `${p.label} sent no follower count.` };
    return { ok: true, source, followers, views: int(m.views), likes: int(m.likes), posts: int(m.posts), precision: m.precision === 'rounded' ? 'rounded' : 'exact', name: str(m.name, 120), avatarUrl: httpsUrl(m.avatarUrl) };
  };
  const fail = (e) => ({ ok: false, kind: e instanceof ReadError ? e.kind : 'error', error: e instanceof ReadError ? e.message : `${p.label} could not be read.`, ...(e instanceof ReadError && e.retryAfterMs != null ? { retryAfterMs: e.retryAfterMs } : {}) });
  let keyFailure = null;
  if (key && KEYED[account.platform]) {
    try {
      const bodies = [];
      for (const req of KEYED[account.platform].requests(account, key)) bodies.push(await fetchOne(req, { ...ctx, keyed: true }));
      return done(KEYED[account.platform].parse(account, bodies), 'official API');
    } catch (e) {
      keyFailure = fail(e);
      if (keyFailure.kind === 'rate_limited' || !PUBLIC[account.platform]) return keyFailure;
    }
  }
  if (PUBLIC[account.platform]) {
    try {
      const req = PUBLIC[account.platform].request(account);
      return done(PUBLIC[account.platform].parse(account, await fetchOne(req, { ...ctx, keyed: false })), PUBLIC[account.platform].source || 'public page');
    } catch (e) {
      const f = fail(e);
      // A blocked public page on a platform that also takes a key: the honest next step is the key.
      if (f.kind === 'blocked' && KEYED[account.platform] && !key) return { ...f, kind: 'needs_key' };
      return keyFailure && f.kind !== 'rate_limited' ? keyFailure : f;
    }
  }
  return { ok: false, kind: 'needs_key', error: `${p.label} needs your own ${p.keyName} before it can be read.` };
}

/** What the renderer needs to draw the platform list. No functions, no patterns. */
function platformList() {
  return PLATFORM_IDS.map((id) => {
    const p = PLATFORMS[id];
    return { id, label: p.label, word: p.word, viewsWord: p.viewsWord || 'views', handleHint: p.handleHint, reads: p.reads, hasPublic: p.paths.includes('public'), hasKey: p.paths.includes('key'), keyScope: p.keyScope, keyName: p.keyName || '', keyWhy: p.keyWhy || '', keyHelp: p.keyHelp || '' };
  });
}

module.exports = { PLATFORMS, PLATFORM_IDS, PUBLIC, KEYED, ReadError, platformId, cleanHandle, bareHandle, accountId, keyScopeFor, parseCount, int, readAccount, retryAfterMs, platformList, UA };
