'use strict';
// Post Studio schedule: suggested time per version from the account's posting windows (then the
// platform's research defaults), spread across accounts by hours and days so the same content never
// lands everywhere at once, with a minimum gap per platform and the Fireplace pacing guard
// (3 days between long releases). Suggestions only: nothing is scheduled until the owner approves.
const crypto = require('node:crypto');
const { PLATFORMS } = require('./post-platforms.cjs');

const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; // this PC's time zone
const MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const ROOT = { 'youtube-shorts': 'youtube', 'youtube-long': 'youtube', 'instagram-reels': 'instagram', 'instagram-feed': 'instagram', 'facebook-reels': 'facebook' };

/** Offset (ms) of a time zone from UTC at a given instant. */
function tzOffset(ms, tz = TZ) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map(x => [x.type, x.value]));
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
  return asUtc - Math.floor(ms / 1000) * 1000;
}
/** Local wall-clock parts for an instant. */
function localParts(ms, tz = TZ) {
  const d = new Date(ms + tzOffset(ms, tz));
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), min: d.getUTCMinutes(), dow: d.getUTCDay() };
}
/** UTC instant for a local wall-clock time. */
function zonedToUtc(y, m, d, h, min, tz = TZ) {
  const guess = Date.UTC(y, m - 1, d, h, min);
  const off1 = tzOffset(guess, tz);
  const t = guess - off1;
  const off2 = tzOffset(t, tz);
  return off2 === off1 ? t : guess - off2;
}
function fmtLocal(ms, tz = TZ) {
  return new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(ms));
}
const parseWin = (w) => { const m = /^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/.exec(w); return m ? { a: +m[1] * 60 + +m[2], b: +m[3] * 60 + +m[4] } : null; };
const jitter = (id) => parseInt(crypto.createHash('sha1').update(String(id)).digest('hex').slice(0, 4), 16) % 13;

function windowsFor(account, platform) {
  const w = (account && account.windows) || {};
  const root = ROOT[platform] || platform;
  const list = w[platform] || w[root] || w.default || PLATFORMS[platform].bestWindows || ['18:00-21:00'];
  return list.map(parseWin).filter(Boolean);
}

/**
 * plan(versions, accountsById, { now, tz, minGapMin, existing: [{platform, at}], lastFireplaceAt })
 * Sets v.schedule = { at (ISO UTC), local, window, reason } and returns { versions, warnings }.
 */
function plan(versions, accountsById, opts = {}) {
  const tz = opts.tz || TZ;
  const now = opts.now != null ? opts.now : Date.now();
  const earliest = now + (opts.leadMin != null ? opts.leadMin : 120) * MIN;
  const minGap = (opts.minGapMin || 40) * MIN;
  const taken = (opts.existing || []).map(e => ({ platform: e.platform, at: Date.parse(e.at) })).filter(e => Number.isFinite(e.at));
  const warnings = [];
  const accIdx = new Map();
  for (const v of versions) if (!accIdx.has(v.accountId)) accIdx.set(v.accountId, accIdx.size);
  const perAccPlat = new Map();
  for (const v of versions) {
    const account = accountsById[v.accountId] || {};
    const ai = accIdx.get(v.accountId);
    const pi = perAccPlat.get(v.accountId) || 0; perAccPlat.set(v.accountId, pi + 1);
    const wins = windowsFor(account, v.platform);
    const dayOffset = Math.floor(ai / 3) + (v.platform === 'youtube-long' ? 0 : 0);
    const minuteOffset = (ai % 3) * 50 + pi * 17 + jitter(v.id);
    let at = null, reason = '';
    const base = localParts(earliest, tz);
    for (let day = dayOffset; day < dayOffset + 14 && at == null; day++) {
      const dms = zonedToUtc(base.y, base.m, base.d, 12, 0, tz) + day * DAY;
      const lp = localParts(dms, tz);
      for (const w of wins) {
        const span = Math.max(1, w.b - w.a);
        let mins = w.a + (minuteOffset % span);
        let t = zonedToUtc(lp.y, lp.m, lp.d, Math.floor(mins / 60) % 24, mins % 60, tz);
        let guard = 0;
        while (guard++ < 12 && taken.some(x => x.platform === v.platform && Math.abs(x.at - t) < minGap)) { mins += Math.round(minGap / MIN); t = zonedToUtc(lp.y, lp.m, lp.d, Math.floor(mins / 60) % 24, mins % 60, tz); }
        if (mins > w.b + 30) continue;
        if (t < earliest) continue;
        at = t;
        reason = `${account.name || v.accountId} window ${String(Math.floor(w.a / 60)).padStart(2, '0')}:${String(w.a % 60).padStart(2, '0')}-${String(Math.floor(w.b / 60)).padStart(2, '0')}:${String(w.b % 60).padStart(2, '0')}` + (day ? `, day +${day} to spread accounts` : '');
        break;
      }
    }
    if (at == null) { at = earliest + ai * HOUR; reason = 'no window fit in 14 days; first free slot'; }
    if (v.platform === 'youtube-long' && opts.lastFireplaceAt) {
      const minAt = Date.parse(opts.lastFireplaceAt) + 3 * DAY;
      if (at < minAt) {
        const lp = localParts(minAt, tz);
        const w = wins[0] || { a: 15 * 60 };
        at = zonedToUtc(lp.y, lp.m, lp.d, Math.floor(w.a / 60), w.a % 60, tz);
        if (at < minAt) at += DAY;
        reason += '; Fireplace pacing: 3 days after the last release';
      }
    }
    taken.push({ platform: v.platform, at });
    v.schedule = { at: new Date(at).toISOString(), local: fmtLocal(at, tz), reason };
  }
  // Same platform, same minute across accounts would look mass-posted.
  const seen = new Map();
  for (const v of versions) {
    const k = v.platform + '@' + v.schedule.at.slice(0, 16);
    if (seen.has(k)) warnings.push(`${v.id} and ${seen.get(k)} are scheduled at the same minute.`);
    seen.set(k, v.id);
  }
  return { versions, warnings, tz };
}

/** Smallest gap (minutes) between two versions on the same platform. */
function minPlatformGap(versions) {
  let best = Infinity;
  for (let i = 0; i < versions.length; i++) for (let j = i + 1; j < versions.length; j++) {
    if (versions[i].platform !== versions[j].platform) continue;
    best = Math.min(best, Math.abs(Date.parse(versions[i].schedule.at) - Date.parse(versions[j].schedule.at)) / MIN);
  }
  return best;
}

module.exports = { plan, windowsFor, tzOffset, localParts, zonedToUtc, fmtLocal, minPlatformGap, TZ };
