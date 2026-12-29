// notify-core.cjs: phone updates (DIRECTIVE-UPGRADES-16 item 10, Round 4A). A one-line Discord message with a
// thumbnail when a job, recipe or render finishes, fails, or needs the owner. Notifications only: nothing is ever
// posted, approved or started from Discord, and Discord replies are not read.
// Sending goes through the Hermes CLI (`hermes send --to discord:<channel> "line MEDIA:<thumb>"`), which reuses
// the gateway's own bot credentials from the Hermes home. No token ever enters Mission Control or the renderer.
// Rate limit and batching: pending updates wait a short batch window, one message per channel at most every
// minGapSec and maxPerHour an hour; several pending updates go out as one message. Quiet hours (default
// 00:00 to 08:00, this PC's time zone) hold everything until they end, then send one batch. Each type can be turned off.
// Failures: every try counts toward the gap and the hourly limit, a failed channel waits 1, 5, then 60 minutes,
// and a refusal by Discord (no access, no such channel, bad sign-in) pauses that channel until Try again or a
// settings change. Updates older than 24 hours are dropped and listed as dropped. All of it lives in notify.json.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const childProcess = require('node:child_process');

const readJson = (f, fb) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return fb; } };
const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); const t = f + '.tmp'; fs.writeFileSync(t, JSON.stringify(v, null, 1)); fs.renameSync(t, f); };
const oneLine = (s, n = 120) => String(s || '').replace(/[\u2013\u2014]/g, ',').replace(/\s+/g, ' ').trim().slice(0, n);

// Channels start blank: each person pastes their own Discord channel IDs in Settings, Phone updates. Blank = nothing is sent.
const TYPES = { done: 'Finished', failed: 'Failed', needs: 'Needs you' };
const DEFAULTS = {
  enabled: true, quietStart: '00:00', quietEnd: '08:00', tz: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
  types: { done: true, failed: true, needs: true },
  channels: { done: '', failed: '', needs: '' },
  minGapSec: 120, maxPerHour: 12, batchSec: 60,
  // Short or chatty jobs never ping the phone: Post Studio drafts, downloads, Studio IQ crawls, quick previews.
  skipKinds: ['post', 'download', 'siq'], minRunSec: 20,
  // Ideas the app found by itself (a breakout to copy, a new song to release) wait in Needs me without a ping.
  skipOffers: ['outlier.found', 'song.created'],
};
const BACKOFF_MS = [60e3, 5 * 60e3, 60 * 60e3];
const MAX_AGE_MS = 24 * 3600e3;
// A backlog goes out a few at a time (one message per gap), never all at once.
const MAX_PER_MESSAGE = 5;
const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
function cleanSettings(s = {}, base = DEFAULTS) {
  const o = { ...base, ...(s || {}) };
  return {
    enabled: o.enabled !== false,
    quietStart: HHMM.test(o.quietStart) ? o.quietStart : base.quietStart,
    quietEnd: HHMM.test(o.quietEnd) ? o.quietEnd : base.quietEnd,
    tz: typeof o.tz === 'string' && o.tz.length < 60 ? o.tz : base.tz,
    types: Object.fromEntries(Object.keys(TYPES).map((k) => [k, ((s && s.types) || {})[k] != null ? !!s.types[k] : base.types[k] !== false])),
    // Blank clears a channel; a value that is not a channel ID keeps the one from before.
    channels: Object.fromEntries(Object.keys(TYPES).map((k) => { const v = s && s.channels && Object.hasOwn(s.channels, k) ? String(s.channels[k] ?? '').trim() : base.channels[k]; return [k, v === '' || /^\d{15,22}$/.test(v) ? v : base.channels[k]]; })),
    minGapSec: Math.max(30, Math.min(3600, Number(o.minGapSec) || base.minGapSec)),
    maxPerHour: Math.max(1, Math.min(60, Number(o.maxPerHour) || base.maxPerHour)),
    batchSec: Math.max(0, Math.min(900, Number.isFinite(Number(o.batchSec)) ? Number(o.batchSec) : base.batchSec)),
    skipKinds: Array.isArray(o.skipKinds) ? o.skipKinds.map(String).slice(0, 20) : base.skipKinds,
    skipOffers: Array.isArray(o.skipOffers) ? o.skipOffers.map(String).slice(0, 20) : base.skipOffers,
    minRunSec: Math.max(0, Math.min(3600, Number.isFinite(Number(o.minRunSec)) ? Number(o.minRunSec) : base.minRunSec)),
  };
}
/** Minutes after midnight in the given time zone. */
function localMinutes(ms, tz) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ms));
  const h = Number(parts.find((p) => p.type === 'hour').value) % 24, m = Number(parts.find((p) => p.type === 'minute').value);
  return h * 60 + m;
}
const toMin = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };
/** Inside quiet hours? Handles windows across midnight (22:00 to 07:00) and an empty window (same start and end = off). */
function inQuiet(ms, s) {
  const a = toMin(s.quietStart), b = toMin(s.quietEnd); if (a === b) return false;
  const t = localMinutes(ms, s.tz);
  return a < b ? t >= a && t < b : t >= a || t < b;
}

// ---------- lines ----------
const KIND_LABEL = { fireplace: 'Fireplace video', oneshot: 'Fireplace video', hyperframes: 'Render', 'studio-gen': 'Creative Studio render', clips: 'Clips', evolve: 'Prompt evolve', editor: 'Editor export', upscale: 'Make it sharper' };
const fmtDur = (sec) => (!Number.isFinite(sec) || sec <= 0 ? '' : sec >= 90 ? `${Math.round(sec / 60)} min` : `${Math.round(sec)} s`);
const MEDIA = /\.(mp4|mov|webm|mkv|m4v|png|jpe?g|webp)$/i;
/** The first media file a job's result points at (review items first). */
function mediaOf(j) {
  const r = j && j.result; if (!r) return null;
  const items = (r.review && r.review.items) || [];
  for (const it of items) if (it && typeof it.file === 'string' && MEDIA.test(it.file)) return it.file;
  const seen = new Set();
  const walk = (x, d) => {
    if (d > 4 || x == null || seen.has(x)) return null;
    if (typeof x === 'string') return MEDIA.test(x) && /^[a-z]:[\\/]|^\//i.test(x) ? x : null;
    if (typeof x !== 'object') return null; seen.add(x);
    for (const v of Array.isArray(x) ? x : Object.values(x)) { const f = walk(v, d + 1); if (f) return f; }
    return null;
  };
  return walk(r, 0);
}
function splitTitle(j) {
  const t = oneLine(j.title || '', 140);
  const m = t.match(/^([^:]{2,40}):\s*(.+)$/);
  if (m) return { label: m[1], name: m[2] };
  const base = String(j.kind || '').split(':');
  return { label: KIND_LABEL[base[0]] || (base[0] === 'recipe' ? 'Recipe' : 'Job'), name: t || base.slice(-1)[0] };
}
/** A finished or failed jobs-core job -> one update (null when it should not ping the phone). */
function updateForJob(j, s = DEFAULTS, { duration = null } = {}) {
  const kind = String(j.kind || ''); const base = kind.split(':')[0];
  if ((s.skipKinds || []).includes(base) || (s.skipKinds || []).includes(kind)) return null;
  const t = splitTitle(j); const label = t.label;
  // A run labelled by an id (an Editor project, a job) reads better by its review title.
  const rt = j.result && j.result.review && j.result.review.title;
  const name = rt && /^(edp|vg|job|recipe|of)[-:_]/i.test(t.name) ? oneLine(rt, 100) : t.name;
  if (j.status === 'done') {
    const ran = (Date.parse(j.updatedAt) - Date.parse(j.createdAt)) / 1000;
    if (Number.isFinite(ran) && ran < (s.minRunSec || 0)) return null;
    const d = fmtDur(duration);
    return { type: 'done', key: 'job:' + j.id + ':done', line: `${label} ready: ${name}${d ? ', ' + d : ''}. Open in LimeSauce`, media: mediaOf(j), jobId: j.id };
  }
  if (j.status === 'error') return { type: 'failed', key: 'job:' + j.id + ':error', line: `${label} failed: ${name}${j.error ? ' (' + oneLine(j.error, 90) + ')' : ''}. Open in LimeSauce`, media: mediaOf(j), jobId: j.id };
  return null;
}
const updateForOffer = (o) => ({ type: 'needs', key: 'offer:' + o.id, line: `Needs you: ${oneLine(o.title, 120)}. Open in LimeSauce`, media: o.thumb || null, offerId: o.id });
/** Several pending updates for one channel -> one message. */
function compose(list) {
  if (list.length === 1) return list[0].line;
  const strip = (l) => l.replace(/\.\s*Open in LimeSauce$/, '');
  return `${list.length} updates: ${list.map((u) => strip(u.line)).join('; ')}. Open in LimeSauce`.slice(0, 1900);
}

// ---------- what went wrong, in plain words ----------
/** A refusal that trying again cannot fix: 'access' (403), 'channel' (unknown channel), 'token' (401). Else null. */
function blockReason(error) {
  const e = String(error || '');
  if (/"code":\s*10003\b|Unknown Channel/i.test(e)) return 'channel';
  if (/\(401\)|401: Unauthorized/i.test(e)) return 'token';
  if (/\(403\)|"code":\s*(50001|50013)\b|Missing (Access|Permissions)/i.test(e)) return 'access';
  return null;
}
/** A channel by what goes there, for example 'the channel for Failed and Needs you updates'. */
const channelName = (id, s) => `the channel for ${Object.keys(TYPES).filter((k) => s.channels[k] === id).map((k) => TYPES[k]).join(' and ')} updates`;
const BLOCKED = {
  access: { text: (c) => `Discord does not let the bot post in ${c}.`, how: (c) => `In Discord, make sure the bot is in that server. Open Edit Channel on ${c}, go to Permissions, add the bot, and turn on View Channel, Send Messages and Attach Files. Then press Try again in Settings, Phone updates.` },
  channel: { text: (c) => `Discord cannot find ${c}.`, how: () => 'The channel may have been deleted. Put the ID of another channel in Settings, Phone updates, then press Try again.' },
  token: { text: () => 'Discord does not accept the bot sign-in that Hermes uses.', how: () => 'Give Hermes a new bot token and restart its gateway, then press Try again in Settings, Phone updates.' },
};
/** Channels in use whose latest message did not arrive -> { paused, pausedIn, channels, text, how, nextAt, error }, or null when all is well. */
function troubleOf(d) {
  const s = d.settings; if (!s.enabled) return null;
  const bad = [];
  for (const id of new Set(Object.keys(TYPES).filter((k) => s.types[k] && s.channels[k]).map((k) => s.channels[k]))) {
    const last = d.sent.filter((x) => x.channel === id).pop();
    const st = d.delivery[id] || {};
    if (!st.paused && !(last && !last.ok)) continue;
    const error = (last && last.error) || null;
    bad.push({ id, paused: !!st.paused, reason: st.paused || blockReason(error), nextAt: st.nextAt || null, error });
  }
  if (!bad.length) return null;
  const text = [], how = [];
  for (const reason of new Set(bad.map((b) => b.reason))) {
    const names = bad.filter((b) => b.reason === reason).map((b) => channelName(b.id, s)).join(' and ');
    text.push(reason ? BLOCKED[reason].text(names) : `The last message did not arrive in ${names}.`);
    if (reason) how.push(BLOCKED[reason].how(names));
  }
  const next = bad.filter((b) => !b.paused && b.nextAt).map((b) => b.nextAt);
  return { paused: bad.some((b) => b.paused), pausedIn: bad.filter((b) => b.paused).map((b) => channelName(b.id, s)), channels: bad.map((b) => channelName(b.id, s)), text: text.join(' '), how: how.join(' ') || null, nextAt: next.length ? new Date(Math.min(...next)).toISOString() : null, error: bad[0].error };
}
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
function readStore(file) {
  const d = obj(readJson(file, {})); const arr = (v) => (Array.isArray(v) ? v : []);
  return { settings: cleanSettings(d.settings), pending: arr(d.pending), sent: arr(d.sent), dropped: arr(d.dropped), delivery: obj(d.delivery), seen: obj(d.seen) };
}
/** For Health and Integrations: are phone updates arriving? (null = nothing wrong that we know of) */
const deliveryTrouble = (dataDir) => (dataDir ? troubleOf(readStore(path.join(dataDir, 'notify.json'))) : null);
/** Are phone updates turned on with a channel to go to? Says nothing about whether a message arrived. */
const updatesSetUp = (dataDir) => { if (!dataDir) return false; const s = readStore(path.join(dataDir, 'notify.json')).settings; return s.enabled && Object.keys(TYPES).some((k) => s.types[k] && s.channels[k]); };
/** The newest message this app tried to send, or null. */
const lastSent = (dataDir) => readStore(path.join(dataDir, 'notify.json')).sent.pop() || null;
/** Where other messages about problems go (the lyrics batch digest); '' when updates are off or no channel is set. */
const alertsChannel = (dataDir) => { const s = readStore(path.join(dataDir, 'notify.json')).settings; return s.enabled ? s.channels.failed || s.channels.needs : ''; };

// ---------- sending (main process only) ----------
function hermesBin(P = {}) {
  if (process.env.CC_HERMES_BIN) return process.env.CC_HERMES_BIN;
  const home = P.HERMES_HOME || path.join(process.env.LOCALAPPDATA || '', 'hermes');
  const exe = path.join(home, 'hermes-agent', '.hermes', 'bin', process.platform === 'win32' ? 'hermes.exe' : 'hermes');
  return fs.existsSync(exe) ? exe : 'hermes';
}
/**
 * send({ channel, text, media }) through `hermes send` -> { ok, messageId?, error?, mediaError? }.
 * With a picture, Hermes posts the text as the picture's caption, so a refused upload loses both. It then answers
 * "No deliverable text or media remained" and puts Discord's real answer in `warnings`: that is the error we report.
 * When only the picture is the problem, the text goes out on its own.
 */
function hermesSender({ bin = hermesBin(), timeoutMs = 60000 } = {}) {
  const run = (channel, body) => new Promise((resolve) => {
    childProcess.execFile(bin, ['send', '--to', `discord:${channel}`, '--json', body], { windowsHide: true, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } }, (e, so, se) => {
      let j = null; try { j = JSON.parse(String(so).slice(String(so).indexOf('{'))); } catch { j = null; }
      const messageId = j && (j.message_id || j.messageId || (j.result && j.result.message_id) || null);
      // The text arrived but Hermes dropped the picture: sending it again would post it twice.
      if (j && j.partial_success) return resolve({ ok: true, messageId, mediaError: oneLine(j.error, 300), raw: j });
      if (e || !j || j.error || j.success === false) {
        const nothingLeft = !!j && /^No deliverable text or media/i.test(String(j.error || ''));
        const cause = nothingLeft && Array.isArray(j.warnings) ? j.warnings.map((w) => String(w).replace(/^Failed to send media .*?\.\w+: /i, '')).join('; ') : '';
        return resolve({ ok: false, nothingLeft, error: oneLine(cause || (j && j.error) || se || (e && e.message) || 'hermes send failed', 300) });
      }
      const warned = Array.isArray(j.warnings) && j.warnings.length ? { mediaError: oneLine(j.warnings.join('; '), 300) } : {};
      resolve({ ok: true, messageId, ...warned, raw: j });
    });
  });
  return async ({ channel, text, media }) => {
    if (!channel) return { ok: false, error: 'No Discord channel is set.' };
    if (!media || !fs.existsSync(media)) return run(channel, text);
    const first = await run(channel, `${text}\nMEDIA:${media}`);
    if (first.ok || !first.nothingLeft) return first;
    // Text cannot get through either when the bot cannot see the channel. "Missing Permissions" may be about files only.
    if (blockReason(first.error) && !/50013|Missing Permissions/i.test(first.error)) return first;
    const plain = await run(channel, text);
    return plain.ok ? { ...plain, mediaError: first.error } : plain;
  };
}
/** A small JPEG for the message: a frame from a video, or the image scaled down. */
function makeThumb({ ffmpeg, cacheDir }) {
  return async (file) => {
    if (!file || !fs.existsSync(file)) return null;
    const out = path.join(cacheDir, crypto.createHash('sha1').update(file + fs.statSync(file).mtimeMs).digest('hex').slice(0, 16) + '.jpg');
    if (fs.existsSync(out)) return out;
    fs.mkdirSync(cacheDir, { recursive: true });
    const video = /\.(mp4|mov|webm|mkv|m4v)$/i.test(file);
    const args = ['-y', '-v', 'error', ...(video ? ['-ss', '1'] : []), '-i', file, '-frames:v', '1', '-vf', 'scale=480:480:force_original_aspect_ratio=decrease', '-q:v', '4', out];
    await new Promise((resolve) => childProcess.execFile(ffmpeg, args, { windowsHide: true, timeout: 60000 }, () => resolve()));
    if (!fs.existsSync(out) && video) await new Promise((resolve) => childProcess.execFile(ffmpeg, args.filter((a, i) => !(a === '-ss' || args[i - 1] === '-ss')), { windowsHide: true, timeout: 60000 }, () => resolve()));
    return fs.existsSync(out) ? out : null;
  };
}
function probeDuration(ffprobe) {
  return (file) => new Promise((resolve) => {
    if (!file || !/\.(mp4|mov|webm|mkv|m4v)$/i.test(file) || !fs.existsSync(file)) return resolve(null);
    childProcess.execFile(ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { windowsHide: true, timeout: 30000 }, (e, so) => resolve(e ? null : Number(String(so).trim()) || null));
  });
}

// ---------- the notifier ----------
function createNotifier({ dataDir, now = () => Date.now(), send = null, thumb = async () => null, duration = async () => null, log = () => {} }) {
  const file = path.join(dataDir, 'notify.json');
  const load = () => readStore(file);
  const save = (d) => { const keys = Object.keys(d.seen); if (keys.length > 2000) for (const k of keys.slice(0, keys.length - 2000)) delete d.seen[k]; d.sent = d.sent.slice(-200); d.dropped = d.dropped.slice(-100); writeJson(file, d); };
  const settings = () => load().settings;
  function setSettings(patch = {}) {
    const d = load();
    const merged = { ...d.settings, ...patch, types: { ...d.settings.types, ...((patch && patch.types) || {}) }, channels: { ...d.settings.channels, ...((patch && patch.channels) || {}) } };
    const before = JSON.stringify(d.settings);
    d.settings = cleanSettings(merged, d.settings);
    // A real change lifts a pause: the person may just have fixed it.
    if (JSON.stringify(d.settings) !== before) for (const ch of Object.keys(d.delivery)) if (d.delivery[ch].paused) delete d.delivery[ch];
    save(d); return { ok: true, settings: d.settings };
  }
  /** Queue one update (deduped by key, forever). Turned-off types are dropped, not held. */
  function push(u) {
    if (!u || !u.key) return { ok: false };
    const d = load();
    if (d.seen[u.key]) return { ok: true, duplicate: true };
    d.seen[u.key] = new Date(now()).toISOString();
    if (!d.settings.enabled || !d.settings.types[u.type]) { save(d); return { ok: true, off: true }; }
    if (!d.settings.channels[u.type]) { save(d); return { ok: true, off: true, noChannel: true }; }
    d.pending.push({ ...u, at: new Date(now()).toISOString() }); save(d);
    return { ok: true, queued: true };
  }
  /** Take out updates that are too old, have no channel, or whose type was turned off, and record them as dropped. */
  function prune(d, t) {
    const why = (u) => (!d.settings.enabled || !d.settings.types[u.type] ? 'turned off' : !d.settings.channels[u.type] ? 'no channel set' : t - Date.parse(u.at) < MAX_AGE_MS ? null : 'older than 24 hours');
    const out = d.pending.filter(why); if (!out.length) return;
    for (const u of out) d.dropped.push({ at: new Date(t).toISOString(), queuedAt: u.at || null, type: u.type, key: u.key, line: u.line, reason: why(u) });
    d.pending = d.pending.filter((u) => !out.includes(u)); save(d);
  }
  let flushing = null;
  /** Send what is due: batch per channel, respect quiet hours, the gap, the hourly cap and the wait after a failure.
   *  force = a click (Send a test, Try again): skips those, but never a pause. only = just these channels. */
  async function flush({ force = false, only = null } = {}) {
    while (flushing) { if (!force) return flushing; try { await flushing; } catch { /* the click still gets its own try */ } }
    flushing = (async () => {
      const d = load(); const s = d.settings; const t = now(); prune(d, t);
      if (!d.pending.length) return { ok: true, sent: 0 };
      if (!send) return { ok: false, error: 'No sender.' };
      if (!force && inQuiet(t, s)) return { ok: true, sent: 0, held: d.pending.length, quiet: true };
      const byCh = new Map();
      for (const u of d.pending) { const ch = s.channels[u.type]; if (!byCh.has(ch)) byCh.set(ch, []); byCh.get(ch).push(u); }
      let sent = 0; const results = [];
      for (const [ch, waiting] of byCh) {
        const state = d.delivery[ch] || {};
        if (state.paused || (only && !only.includes(ch))) continue;
        const last = d.sent.filter((x) => x.channel === ch).map((x) => Date.parse(x.at)).sort((a, b) => b - a);
        if (!force) {
          if (state.nextAt > t) continue;
          if (last[0] && t - last[0] < s.minGapSec * 1000) continue;
          if (last.filter((x) => t - x < 3600e3).length >= s.maxPerHour) continue;
          // Let a batch form: wait until the newest pending update is batchSec old.
          const newest = Math.max(...waiting.map((u) => Date.parse(u.at)));
          if (t - newest < s.batchSec * 1000) continue;
        }
        const list = waiting.slice(0, MAX_PER_MESSAGE);
        const text = compose(list);
        const withMedia = list.find((u) => u.media && fs.existsSync(u.media));
        let media = null; try { media = withMedia ? await thumb(withMedia.media) : null; } catch { media = null; }
        // Save the wait before sending: if notify.json cannot be written, or the app closes mid-send, nothing repeats every 30 s.
        const pre = load(); const fails = ((pre.delivery[ch] || {}).fails || 0) + 1;
        const wait = BACKOFF_MS[Math.min(fails, BACKOFF_MS.length) - 1];
        pre.delivery[ch] = { ...pre.delivery[ch], nextAt: now() + wait }; save(pre);
        let r; try { r = await send({ channel: ch, text, media }); } catch (e) { r = { ok: false, error: oneLine((e && e.message) || e, 300) }; }
        const rec = { at: new Date(now()).toISOString(), channel: ch, text, media, keys: list.map((u) => u.key), ok: !!r.ok, messageId: r.messageId || null, error: r.error || null, ...(r.mediaError ? { mediaError: r.mediaError } : {}) };
        const cur = load(); cur.sent.push(rec);
        // A test or check line is only worth sending once.
        cur.pending = cur.pending.filter((u) => !(rec.keys.includes(u.key) && (r.ok || u.once)));
        if (r.ok) delete cur.delivery[ch];
        else cur.delivery[ch] = { fails, nextAt: now() + wait, paused: blockReason(r.error) };
        save(cur); results.push(rec); if (r.ok) sent++; else log('notify send failed: ' + r.error);
      }
      return { ok: true, sent, results };
    })();
    try { return await flushing; } finally { flushing = null; }
  }
  /** The Try again button: lift the pause and the wait, then try those channels now (a short check line when nothing waits). */
  async function retry() {
    while (flushing) { try { await flushing; } catch { /* already recorded */ } }
    const d = load(); const s = d.settings; const t = now();
    if (!s.enabled) return { ok: false, error: 'Phone updates are turned off.' };
    prune(d, t);
    const only = [...new Set(Object.keys(TYPES).filter((k) => s.types[k] && s.channels[k]).map((k) => s.channels[k]))].filter((ch) => d.delivery[ch] || (d.sent.filter((x) => x.channel === ch).pop() || { ok: true }).ok === false);
    for (const ch of only) {
      delete d.delivery[ch];
      const type = Object.keys(TYPES).find((k) => s.types[k] && s.channels[k] === ch);
      if (!d.pending.some((u) => s.channels[u.type] === ch)) d.pending.push({ type, key: `check:${ch}:${t}`, line: 'Phone updates from LimeSauce reach this channel again', media: null, once: true, at: new Date(t).toISOString() });
    }
    save(d);
    return only.length ? flush({ force: true, only }) : { ok: true, sent: 0, results: [] };
  }
  // ---- sources ----
  /** jobs-core: a job turning done or error after this start (first scan = silent baseline). */
  function watchJobs(core) {
    const last = new Map(); let first = true;
    const scan = async (jobs) => {
      const s = settings();
      for (const j of jobs || []) {
        const was = last.get(j.id); last.set(j.id, j.status);
        if (first || !was || was === j.status || !['done', 'error'].includes(j.status)) continue;
        let dur = null; const m = mediaOf(j); if (j.status === 'done' && m) { try { dur = await duration(m); } catch { dur = null; } }
        const u = updateForJob(j, s, { duration: dur });
        if (u) push(u);
      }
      first = false;
    };
    scan(core.list({ limit: 200 }));
    return core.onChange((jobs) => { scan(jobs).catch(() => {}); });
  }
  /** events bus: a new offer in Needs me (first read = silent baseline). */
  function watchOffers(bus) {
    const known = new Set(bus.list().map((o) => o.id));
    return bus.onChange(() => { const skip = settings().skipOffers || []; for (const o of bus.list()) if (!known.has(o.id)) { known.add(o.id); if (!skip.includes(o.type)) push(updateForOffer(o)); } });
  }
  let timer = null;
  function start(everyMs = 30000) { if (timer) return; timer = setInterval(() => { flush().catch(() => {}); }, everyMs); if (timer.unref) timer.unref(); }
  const stop = () => { if (timer) clearInterval(timer); timer = null; };
  const status = () => { const d = load(); return { settings: d.settings, pending: d.pending, sent: d.sent.slice(-20).reverse(), quietNow: inQuiet(now(), d.settings), dropped: d.dropped.slice().reverse(), trouble: troubleOf(d) }; };
  const isPaused = (ch) => !!(load().delivery[ch] || {}).paused;
  return { settings, setSettings, push, flush, retry, isPaused, watchJobs, watchOffers, start, stop, status, file };
}

/** IPC: settings and the log for the Settings card; 'test' sends the newest finished job now (a click, so quiet hours do not apply). */
function registerNotifyIpc({ ipcMain, isLocked, lockedReply, dataDir, core = null, bus = null, ffmpeg = 'ffmpeg', ffprobe = 'ffprobe', P = {}, send = null, autoStart = true }) {
  const notifier = createNotifier({ dataDir, send: send || hermesSender({ bin: hermesBin(P) }), thumb: makeThumb({ ffmpeg, cacheDir: path.join(dataDir, 'cache', 'notify-thumbs') }), duration: probeDuration(ffprobe) });
  if (core) { try { notifier.watchJobs(core); } catch { /* updates never block the app */ } }
  if (bus) { try { notifier.watchOffers(bus); } catch { /* ignore */ } }
  if (autoStart && process.env.CC_NOTIFY !== 'off') notifier.start();
  /** One answer for a click: fine only when every message of that click arrived. */
  const outcome = (r) => {
    const bad = (r.results || []).find((x) => !x.ok); const rec = bad || (r.results || [])[0];
    if (!rec) return { ok: false, error: r.error || 'Nothing was sent.' };
    const tr = bad ? notifier.status().trouble : null;
    return { ok: !bad, sent: rec, error: bad ? (tr && tr.text) || rec.error : null };
  };
  ipcMain.handle('cc:notify', async (_e, op, arg) => {
    if (isLocked()) return lockedReply();
    if (op === 'status') { const st = notifier.status(); return { ok: true, ...st, types: TYPES, configured: Object.values(st.settings.channels).some(Boolean), hermes: hermesBin(P) !== 'hermes' }; }
    if (op === 'set') return notifier.setSettings(arg || {});
    if (op === 'retry') { const r = await notifier.retry(); return r.ok && !(r.results || []).length ? { ok: true, sent: null } : outcome(r); }
    if (op === 'test') {
      const { settings: now, pending, trouble } = notifier.status();
      if (!now.channels.done) return { ok: false, error: 'Add a channel for Finished first.' };
      const paused = (type) => !!trouble && trouble.paused && notifier.isPaused(now.channels[type]);
      // Updates already waiting (held by quiet hours or the gap) go out now; otherwise the newest finished job.
      if (pending.some((u) => !paused(u.type))) { const r = await notifier.flush({ force: true }); if ((r.results || []).length) return outcome(r); }
      if (paused('done')) return { ok: false, error: trouble.text };
      const jobs = core ? core.list({ limit: 100 }).filter((j) => j.status === 'done' && mediaOf(j)) : [];
      const j = jobs[0];
      const s = notifier.settings();
      const dur = j ? await probeDuration(ffprobe)(mediaOf(j)) : null;
      const u = j ? { ...updateForJob(j, { ...s, skipKinds: [], minRunSec: 0 }, { duration: dur }), key: 'test:' + Date.now(), once: true } : { type: 'done', key: 'test:' + Date.now(), line: 'Test from LimeSauce: phone updates work. Open in LimeSauce', media: null, once: true };
      const d = notifier.push(u); if (d.off) return { ok: false, error: 'Finished updates are turned off.' };
      const r = await notifier.flush({ force: true });
      return outcome({ ...r, results: (r.results || []).filter((x) => x.keys.includes(u.key)) });
    }
    return { ok: false, error: 'Unknown phone update action.' };
  });
  return notifier;
}

module.exports = { TYPES, DEFAULTS, cleanSettings, inQuiet, localMinutes, mediaOf, updateForJob, updateForOffer, compose, blockReason, deliveryTrouble, updatesSetUp, lastSent, alertsChannel, hermesBin, hermesSender, makeThumb, createNotifier, registerNotifyIpc };
