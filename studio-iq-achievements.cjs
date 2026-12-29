'use strict';
// Studio IQ achievements: milestones for the owner's own channel, computed only from
// our own index (channel_snapshots, per-video snapshots, publish dates). A
// milestone already passed when our history began says so instead of
// inventing a date. Next milestones show progress and, when our snapshots show
// growth, a straight-line ETA labelled as an estimate.
const DAY = 86400000;

const LADDERS = {
  subscribers: [100, 250, 500, 1000, 2500, 5000, 10000, 25000, 50000, 100000, 250000, 500000, 1000000],
  channelViews: [1000, 10000, 50000, 100000, 250000, 500000, 1000000, 2500000, 5000000, 10000000],
  videoViews: [1000, 10000, 100000, 1000000, 10000000],
  uploads: [1, 10, 25, 50, 100, 250, 500],
  outlier: [3, 5, 10, 20],
};
const fmt = (n) => n >= 1e6 ? (n / 1e6).toFixed(n % 1e6 ? 1 : 0).replace(/\.0$/, '') + 'M' : n >= 1e3 ? (n / 1e3).toFixed(n % 1e3 ? 1 : 0).replace(/\.0$/, '') + 'K' : String(n);
const iso = (t) => t == null ? null : new Date(t).toISOString();

/** First time a series (sorted [{at, v}]) reached `goal`; 'before' when its first point was already there. */
function firstReach(series, goal) {
  const pts = series.filter(p => Number.isFinite(p.v));
  if (!pts.length) return null;
  if (pts[0].v >= goal) return { at: pts[0].at, before: true };
  const hit = pts.find(p => p.v >= goal);
  return hit ? { at: hit.at, before: false } : null;
}

/** Linear growth per day over the series (needs 2+ points 12+ hours apart and real growth). */
function ratePerDay(series) {
  const pts = series.filter(p => Number.isFinite(p.v));
  if (pts.length < 2) return null;
  const a = pts[0], b = pts[pts.length - 1];
  const days = (b.at - a.at) / DAY;
  if (days < 0.5 || b.v <= a.v) return null;
  return (b.v - a.v) / days;
}

function ladder(kind, label, unit, series, current, { historyStart, now }) {
  const goals = LADDERS[kind];
  const out = [];
  for (const g of goals) {
    if (current != null && current >= g) {
      const r = firstReach(series, g);
      out.push({ id: `${kind}-${g}`, group: label, label: `${fmt(g)} ${unit}`, reached: true, at: r && !r.before ? iso(r.at) : null, before: !r || r.before, detail: r && !r.before ? `Reached ${iso(r.at).slice(0, 10)} (seen in our snapshots)` : `Already passed when our history began (${historyStart ? iso(historyStart).slice(0, 10) : 'first crawl'})` });
    }
  }
  const next = goals.find(g => current == null || current < g);
  if (next != null && current != null) {
    const prev = goals.filter(g => g <= current).pop() || 0;
    const rate = ratePerDay(series);
    const eta = rate ? Math.ceil((next - current) / rate) : null;
    out.push({ id: `${kind}-${next}`, group: label, label: `${fmt(next)} ${unit}`, reached: false, progress: Math.max(0, Math.min(100, Math.round((current - prev) / (next - prev) * 100))), current, goal: next,
      detail: `${fmt(current)} of ${fmt(next)}` + (eta != null ? `, about ${eta} day${eta === 1 ? '' : 's'} at the current pace (estimate from ${Math.round((series[series.length - 1].at - series[0].at) / DAY * 10) / 10} days of snapshots)` : ', no growth measured yet in our snapshots'),
      etaDate: eta != null ? iso(now + eta * DAY) : null });
  }
  return out;
}

/** Longest and current run of consecutive ISO weeks with at least one upload. */
function weekStreaks(dates, now) {
  const wk = (t) => Math.floor((t - 4 * DAY) / (7 * DAY)); // weeks since the epoch's first Monday
  const weeks = [...new Set(dates.map(wk))].sort((a, b) => a - b);
  let best = 0, run = 0, prev = null, bestEnd = null;
  for (const w of weeks) { run = prev != null && w === prev + 1 ? run + 1 : 1; if (run > best) { best = run; bestEnd = w; } prev = w; }
  const nowW = wk(now);
  let cur = 0;
  if (weeks.length && (weeks[weeks.length - 1] === nowW || weeks[weeks.length - 1] === nowW - 1)) { cur = 1; for (let i = weeks.length - 1; i > 0 && weeks[i - 1] === weeks[i] - 1; i--) cur++; }
  return { best, current: cur, bestEndWeekStart: bestEnd == null ? null : iso(bestEnd * 7 * DAY + 4 * DAY) };
}

/**
 * Achievements for one channel. db = studio-iq.db, q = createQueries(db) (for outlier multiples).
 * Returns { channel, achievements:[{id, group, label, reached, at, before, detail, progress?}], streak, source, at }.
 */
function achievements(db, q, channelId, { now = Date.now() } = {}) {
  const ch = db.prepare('SELECT * FROM channels WHERE id=?').get(channelId);
  if (!ch) return null;
  const snaps = db.prepare('SELECT at, subscribers, views_seen FROM channel_snapshots WHERE channel_id=? ORDER BY at').all(channelId);
  const historyStart = snaps.length ? snaps[0].at : null;
  const subsSeries = snaps.map(s => ({ at: s.at, v: s.subscribers }));
  const viewsSeries = snaps.map(s => ({ at: s.at, v: s.views_seen }));
  const vids = q.withMultiples(q.videoRows('v.channel_id=?', channelId));
  const subsNow = ch.subscribers != null ? ch.subscribers : (subsSeries.length ? subsSeries[subsSeries.length - 1].v : null);
  const viewsNow = vids.reduce((a, v) => a + (v.views || 0), 0) || (viewsSeries.length ? viewsSeries[viewsSeries.length - 1].v : null);
  const ctx = { historyStart, now };
  const out = [];
  out.push(...ladder('subscribers', 'Subscribers', 'subscribers', subsSeries, subsNow, ctx));
  out.push(...ladder('channelViews', 'Channel views', 'views across all videos', viewsSeries, viewsNow, ctx));

  // Best single video: which video, and when our snapshots first saw it past each goal.
  const best = vids.slice().sort((a, b) => (b.views || 0) - (a.views || 0))[0];
  if (best) {
    for (const g of LADDERS.videoViews) {
      const v = vids.filter(x => (x.views || 0) >= g).sort((a, b) => (a.published_at || 0) - (b.published_at || 0))[0];
      if (!v) { const prev = LADDERS.videoViews.filter(x => x <= best.views).pop() || 0; out.push({ id: `videoViews-${g}`, group: 'Best video', label: `A video at ${fmt(g)} views`, reached: false, progress: Math.round((best.views - prev) / (g - prev) * 100), current: best.views, goal: g, detail: `Best so far "${best.title}" at ${fmt(best.views)}` }); break; }
      const s = db.prepare('SELECT at, views FROM snapshots WHERE video_id=? ORDER BY at').all(v.id).map(r => ({ at: r.at, v: r.views }));
      const r = firstReach(s, g);
      out.push({ id: `videoViews-${g}`, group: 'Best video', label: `A video at ${fmt(g)} views`, reached: true, at: r && !r.before ? iso(r.at) : null, before: !r || r.before, video: { id: v.id, title: v.title }, detail: `First one: "${v.title}" (published ${v.published_at ? iso(v.published_at).slice(0, 10) : 'date unknown'})` });
    }
  }
  // Uploads count, dated by the publish date of the Nth video (public dates, so these are real).
  const dated = vids.filter(v => v.published_at).sort((a, b) => a.published_at - b.published_at);
  for (const g of LADDERS.uploads) {
    if (vids.length >= g) { const v = dated[g - 1]; out.push({ id: `uploads-${g}`, group: 'Uploads', label: `${g} upload${g === 1 ? '' : 's'}`, reached: true, at: v ? iso(v.published_at) : null, before: false, detail: v ? `Video #${g}: "${v.title}" (publish date${v.published_exact ? '' : ', approximate'})` : 'Publish date not known' }); }
    else { const prev = LADDERS.uploads.filter(x => x <= vids.length).pop() || 0; out.push({ id: `uploads-${g}`, group: 'Uploads', label: `${g} uploads`, reached: false, progress: Math.round((vids.length - prev) / (g - prev) * 100), current: vids.length, goal: g, detail: `${vids.length} of ${g} in the index (long videos and Shorts)` }); break; }
  }
  // Outliers against the channel's own median.
  const mult = vids.filter(v => v.multiple != null);
  const topMult = mult.reduce((a, v) => Math.max(a, v.multiple), 0);
  for (const g of LADDERS.outlier) {
    const v = mult.filter(x => x.multiple >= g).sort((a, b) => (a.published_at || 0) - (b.published_at || 0))[0];
    if (v) out.push({ id: `outlier-${g}`, group: 'Outliers', label: `A ${g}x outlier`, reached: true, at: v.published_at ? iso(v.published_at) : null, before: false, video: { id: v.id, title: v.title }, detail: `"${v.title}" at ${v.multiple}x your median (date is its publish date)` });
    else { out.push({ id: `outlier-${g}`, group: 'Outliers', label: `A ${g}x outlier`, reached: false, progress: mult.length ? Math.round(Math.min(1, topMult / g) * 100) : 0, current: topMult || null, goal: g, detail: mult.length ? `Best so far ${topMult}x` : 'Needs 5 long videos in the index' }); break; }
  }
  const streak = weekStreaks(vids.map(v => v.published_at).filter(Boolean), now);
  out.push({ id: 'streak-best', group: 'Consistency', label: `${streak.best}-week upload streak`, reached: streak.best >= 2, at: streak.bestEndWeekStart, before: false, detail: `Best run of weeks in a row with an upload (from publish dates). Current run: ${streak.current} week${streak.current === 1 ? '' : 's'}.` });
  return {
    channel: { id: channelId, name: ch.name }, achievements: out, reached: out.filter(a => a.reached).length, streak,
    historyStart: iso(historyStart), source: 'Studio IQ index: channel snapshots, video snapshots and public publish dates', at: iso(now),
  };
}

module.exports = { achievements, firstReach, ratePerDay, weekStreaks, LADDERS };
