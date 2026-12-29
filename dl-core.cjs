'use strict';
// Downloader rules: everything here is pure (no files, no programs), so it can be tested line by line.
// It reads what yt-dlp says about a link (its --dump-single-json), builds the list of qualities the
// link really offers with their real sizes, builds the exact yt-dlp arguments for one download,
// reads yt-dlp's progress lines, and turns its error text into plain words.
// yt-dlp itself is only ever run as an outside program (downloader.cjs). Protected (DRM) formats are
// never offered and no flag that touches them is ever passed.
const path = require('node:path');

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v, max = 300) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, max) : '');

// Web links only: this PC and the home network are never a download (net-safe.cjs).
const validUrl = (url) => !!require('./net-safe.cjs').webUrl(url);

function platformOf(url) {
  const u = String(url || '').toLowerCase();
  if (/youtube\.com|youtu\.be/.test(u)) return 'YouTube';
  if (/tiktok\.com/.test(u)) return 'TikTok';
  if (/instagram\.com/.test(u)) return 'Instagram';
  if (/\/\/([^/]*\.)?(twitter|x)\.com/.test(u)) return 'X';
  if (/soundcloud\.com/.test(u)) return 'SoundCloud';
  if (/vimeo\.com/.test(u)) return 'Vimeo';
  if (/twitch\.tv/.test(u)) return 'Twitch';
  if (/facebook\.com|fb\.watch/.test(u)) return 'Facebook';
  if (/pinterest\./.test(u)) return 'Pinterest';
  if (/reddit\.com|redd\.it/.test(u)) return 'Reddit';
  if (/deviantart\.com/.test(u)) return 'DeviantArt';
  return 'Web';
}

/** Every link in a pasted block of text: one per line, or split by spaces or commas. Each link once, in order. */
function splitLinks(text, max = 200) {
  const links = [], bad = [], seen = new Set();
  for (const raw of String(text || '').split(/[\s,]+/)) {
    const t = raw.trim().replace(/^[<("']+|[>)"']+$/g, '');
    if (!t) continue;
    if (!validUrl(t)) { bad.push(t.slice(0, 80)); continue; }
    if (seen.has(t) || links.length >= max) continue;
    seen.add(t); links.push(t);
  }
  return { links, bad };
}

// ---------- what a link offers ----------

const CODEC_NAMES = [[/^avc|^h264/i, 'H.264'], [/^av01|^av1/i, 'AV1'], [/^vp0?9/i, 'VP9'], [/^hev|^hvc|^h265/i, 'HEVC'], [/^vp0?8/i, 'VP8']];
const codecName = (v) => { const s = String(v || ''); const hit = CODEC_NAMES.find(([re]) => re.test(s)); return hit ? hit[1] : ''; };
const codecRank = (v) => { const n = codecName(v); return n === 'H.264' ? 3 : n === 'AV1' ? 2 : n === 'VP9' ? 1 : 0; };
const hasVideo = (f) => !!f && f.vcodec !== 'none' && (num(f.height) || (f.vcodec && f.vcodec !== 'none'));
const hasAudio = (f) => !!f && typeof f.acodec === 'string' && f.acodec !== 'none';
const sizeOf = (f) => num(f.filesize) || num(f.filesize_approx) || null;
/** Bytes of one format: the size the site states, or bitrate times length when it states none. */
function formatBytes(f, duration) {
  const exact = num(f.filesize);
  if (exact) return { bytes: exact, known: 'exact' };
  const approx = num(f.filesize_approx) || (num(f.tbr) && num(duration) ? Math.round(f.tbr * 125 * duration) : null);
  return approx ? { bytes: approx, known: 'about' } : { bytes: null, known: null };
}
/** Formats that can really be saved: no storyboards, nothing protected. */
function usableFormats(info) {
  return (Array.isArray(info && info.formats) ? info.formats : []).filter((f) => f && typeof f.format_id === 'string'
    && !f.has_drm && f.ext !== 'mhtml' && f.protocol !== 'mhtml' && (hasVideo(f) || hasAudio(f) || (f.vcodec == null && f.acodec == null)));
}
const SAFE_ID = /^[\w.\-]+$/;
const shortSide = (f) => { const h = num(f.height), w = num(f.width); return h && w ? Math.min(h, w) : h; };
const resLabel = (p) => (p >= 4320 ? '8K' : p >= 2160 ? '4K' : p >= 1440 ? '1440p' : `${p}p`);

const AUDIO_OUT = {
  mp3: { label: 'MP3', detail: 'Sound only. Plays everywhere.', bytesPerSec: 245000 / 8 },
  m4a: { label: 'M4A', detail: 'Sound only. Small, good quality.', bytesPerSec: 128000 / 8 },
  wav: { label: 'WAV', detail: 'Sound only. Full quality, big file.', bytesPerSec: 48000 * 2 * 2 },
};

/** The choices for a link whose formats are not known yet (a playlist row). yt-dlp picks the closest it finds. */
function genericChoices() {
  const v = (id, label, cap) => ({ id, kind: 'video', label, detail: cap ? `Up to ${cap}p, MP4` : 'The best the link offers, MP4', height: cap || null,
    format: cap ? `bv*[height<=${cap}]+ba/b[height<=${cap}]/bv*+ba/b` : 'bv*+ba/b', parts: 2, bytes: null, known: null, extract: null });
  return [v('best', 'Best quality', 0), v('v1080', '1080p', 1080), v('v720', '720p', 720), v('v480', '480p', 480),
    ...Object.entries(AUDIO_OUT).map(([id, a]) => ({ id, kind: 'audio', label: a.label, detail: a.detail, height: null, format: 'ba/b', parts: 1, bytes: null, known: null, extract: id }))];
}

/**
 * The quality list for one video, built only from the formats the link really lists.
 * Each video choice names the exact formats it will fetch, so the size shown is the size of that pair.
 */
function formatChoices(info) {
  const duration = num(info && info.duration);
  const all = usableFormats(info).filter((f) => SAFE_ID.test(f.format_id));
  const videos = all.filter(hasVideo);
  const audios = all.filter((f) => !hasVideo(f) && hasAudio(f))
    .sort((a, b) => (num(b.language_preference) ?? 0) - (num(a.language_preference) ?? 0) || (/drc/i.test(a.format_id) ? 1 : 0) - (/drc/i.test(b.format_id) ? 1 : 0) || (num(b.abr) || num(b.tbr) || 0) - (num(a.abr) || num(a.tbr) || 0));
  const bestAudio = (ext) => audios.find((a) => a.ext === ext) || null;
  const anyAudio = audios[0] || null;
  const out = [];

  const byRes = new Map();
  for (const f of videos) {
    const p = shortSide(f);
    if (!p) continue;
    const cur = byRes.get(p);
    const score = (x) => [sizeOf(x) ? 1 : 0, x.ext === 'mp4' ? 1 : 0, codecRank(x.vcodec), num(x.fps) || 0, num(x.tbr) || 0];
    const better = (a, b) => { const sa = score(a), sb = score(b); for (let i = 0; i < sa.length; i++) if (sa[i] !== sb[i]) return sa[i] > sb[i]; return false; };
    if (!cur || better(f, cur)) byRes.set(p, f);
  }
  const ladder = [...byRes.entries()].sort((a, b) => b[0] - a[0]);
  ladder.forEach(([p, f], i) => {
    const own = hasAudio(f);
    const a = own ? null : (f.ext === 'mp4' && bestAudio('m4a')) || anyAudio;
    const vb = formatBytes(f, duration), ab = a ? formatBytes(a, duration) : { bytes: 0, known: 'exact' };
    const bytes = vb.bytes != null && ab.bytes != null ? vb.bytes + ab.bytes : null;
    const known = bytes == null ? null : vb.known === 'exact' && ab.known === 'exact' ? 'exact' : 'about';
    const h = num(f.height) || p;
    const fps = num(f.fps) ? Math.round(f.fps) : null;
    const bits = ['MP4', codecName(f.vcodec), fps && fps > 30 ? `${fps} fps` : ''].filter(Boolean).join(', ');
    const choice = {
      id: 'v' + p, kind: 'video', label: resLabel(p), detail: bits + (!own && !a ? ', no sound' : ''), height: h,
      format: (a ? `${f.format_id}+${a.format_id}` : f.format_id) + `/bv*[height<=${h}]+ba/b[height<=${h}]/b`,
      parts: a ? 2 : 1, bytes, known, extract: null,
    };
    // The top rung is "Best quality"; the rest are named by their height.
    out.push(i === 0 ? { ...choice, id: 'best', label: 'Best quality', detail: `${resLabel(p)}${p >= 2160 && p < 4320 ? ' (2160p)' : ''}, ${choice.detail}` } : choice);
  });
  // A link that is one plain file (no sizes or heights listed): offer the file as it is.
  if (!out.length && videos.length) out.push({ id: 'best', kind: 'video', label: 'Original file', detail: 'The file as the site has it', height: null, format: 'bv*+ba/b', parts: 1, ...formatBytes(videos[0], duration), extract: null });
  if (!out.length && !audios.length && all.length) out.push({ id: 'best', kind: 'video', label: 'Original file', detail: 'The file as the site has it', height: null, format: 'b/bv*+ba', parts: 1, ...formatBytes(all[0], duration), extract: null });

  const soundSource = anyAudio || videos.find(hasAudio) || (out.length && !videos.length ? all[0] : null) || (all.some((f) => f.acodec == null) ? all[0] : null);
  if (soundSource) {
    const native = bestAudio('m4a');
    for (const [id, a] of Object.entries(AUDIO_OUT)) {
      const keep = id === 'm4a' && native; // an m4a the site already has is saved as it is, so its size is exact
      const size = keep ? formatBytes(native, duration) : duration ? { bytes: Math.round(a.bytesPerSec * duration), known: 'about' } : { bytes: null, known: null };
      out.push({ id, kind: 'audio', label: a.label, detail: a.detail, height: null, format: keep ? `${native.format_id}/ba/b` : 'ba/b', parts: 1, bytes: size.bytes, known: size.known, extract: keep ? null : id });
    }
  }
  return out;
}

let langNames = null;
function langLabel(code) {
  try { langNames = langNames || new Intl.DisplayNames(['en'], { type: 'language' }); const n = langNames.of(String(code).replace(/-orig$/, '')); return n && n !== code ? n : String(code); } catch { return String(code); }
}
/** Subtitle languages the link really has. Ones written by people come first, then the site's automatic ones. */
function subtitleChoices(info) {
  const ok = (k) => /^[A-Za-z]{2,3}([-_][A-Za-z0-9]{2,8})*$/.test(k) && k !== 'live_chat';
  const manual = Object.keys((info && info.subtitles) || {}).filter(ok);
  const autoAll = Object.keys((info && info.automatic_captions) || {}).filter(ok);
  // The automatic list is every language a machine can translate into. Keep the spoken language and English.
  const spoken = str(info && info.language, 12);
  const base = (k) => k.replace(/-orig$/, '');
  const auto = [...new Set([...autoAll.filter((k) => /-orig$/.test(k)).map((k) => (autoAll.includes(base(k)) ? base(k) : k)), ...(spoken && autoAll.includes(spoken) ? [spoken] : []), ...(autoAll.includes('en') ? ['en'] : [])])]
    .filter((k) => !manual.includes(base(k)));
  return [...manual.map((lang) => ({ lang, auto: false, label: langLabel(lang) })), ...auto.map((lang) => ({ lang, auto: true, label: langLabel(lang) + ' (made by the site)' }))].slice(0, 60);
}

function pickThumb(e, want = 0) {
  const list = (Array.isArray(e && e.thumbnails) ? e.thumbnails : []).filter((t) => t && validUrl(t.url));
  if (want) { const fit = list.find((t) => (num(t.width) || 0) >= want); if (fit) return fit.url; }
  if (e && validUrl(e.thumbnail)) return e.thumbnail;
  return list.length ? list[list.length - 1].url : '';
}

/** What the page shows for a link, from yt-dlp's JSON: one video with its choices, or a playlist with its rows. */
function summarize(j, askedUrl = '') {
  if (!j || typeof j !== 'object') return null;
  if (j._type === 'playlist' || Array.isArray(j.entries)) {
    const owner = str(j.channel || j.uploader, 120);
    const entries = (j.entries || []).filter((e) => e && validUrl(e.url || e.webpage_url)).slice(0, PLAYLIST_MAX).map((e) => ({
      id: str(e.id, 80), url: e.url || e.webpage_url, title: str(e.title) || str(e.id, 80) || 'Untitled', channel: str(e.channel || e.uploader, 120) || owner,
      duration: num(e.duration), thumbnail: pickThumb(e, 240),
    }));
    return { type: 'playlist', id: str(j.id, 80), url: validUrl(j.webpage_url) ? j.webpage_url : askedUrl, title: str(j.title) || 'Playlist', channel: owner,
      site: str(j.extractor_key, 40), count: entries.length, total: num(j.playlist_count) || entries.length, entries };
  }
  const live = j.is_live === true || j.live_status === 'is_live';
  return {
    type: 'video', id: str(j.id, 80), url: validUrl(j.webpage_url) ? j.webpage_url : askedUrl, title: str(j.title) || 'Untitled',
    channel: str(j.channel || j.uploader || j.creator, 120), duration: num(j.duration), thumbnail: pickThumb(j), site: str(j.extractor_key, 40),
    live, upcoming: j.live_status === 'is_upcoming', protectedOnly: (Array.isArray(j.formats) && j.formats.length > 0 && j.formats.every((f) => f && f.has_drm)) || false,
    inPlaylist: /[?&]list=/.test(String(askedUrl)) && !!j.id,
    subs: subtitleChoices(j), choices: formatChoices(j),
  };
}

// ---------- one download ----------

/** The most rows of a playlist that are listed in one look-up. */
const PLAYLIST_MAX = 500;
const BROWSERS = ['chrome', 'edge', 'firefox', 'brave', 'opera', 'vivaldi'];
const PROGRESS_TEMPLATE = 'download:PROG|%(progress.status)s|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s|%(progress.filename)s';
const POST_TEMPLATE = 'postprocess:POST|%(progress.status)s|%(progress.postprocessor)s';
const SAFE_FORMAT = /^[\w.\-+/*\[\]<>=!?^$:,() ]{1,300}$/;

/** A clip range in whole tenths of a second, or null for the whole video. end 0 means "to the end". */
function normalizeClip(clip, duration = null) {
  if (!clip) return null;
  const d = num(duration);
  let s = Math.max(0, Number(clip.start) || 0), e = Math.max(0, Number(clip.end) || 0);
  if (d) { s = Math.min(s, d); e = Math.min(e, d); if (e >= d) e = 0; }
  if (e && e - s < 0.5) return null;
  if (!s && !e) return null;
  const r = (n) => Math.round(n * 10) / 10;
  return { start: r(s), end: r(e) };
}
// A time in a file name, where a colon is not allowed: "1m05s", "1h02m03s". (Dots read as a decimal: "0.04" looked like a fraction of a second.)
const stamp = (sec) => { const t = Math.round(sec); const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60; return (h ? h + 'h' : '') + String(m).padStart(h ? 2 : 1, '0') + 'm' + String(s).padStart(2, '0') + 's'; };

/** The arguments for the look-up that runs before any download. Nothing is saved by this call. */
function buildInfoArgs({ url, playlist = false, cookies = '' }) {
  const a = ['--ignore-config', '--no-update', '--encoding', 'utf-8', '--no-warnings', '--color', 'never', '--dump-single-json', '--flat-playlist', playlist ? '--yes-playlist' : '--no-playlist', '--playlist-end', String(PLAYLIST_MAX), '--socket-timeout', '20'];
  if (BROWSERS.includes(cookies)) a.push('--cookies-from-browser', cookies);
  a.push(String(url).trim());
  return a;
}

/**
 * The exact yt-dlp arguments for one download. choice is one row of formatChoices() or genericChoices().
 * outDir is the download's own work folder, never the folder the person saves to: yt-dlp deletes the file it
 * converts from, and in a shared folder that file can be a video saved earlier. The runner moves the result out.
 * subs: { lang, auto } or null. clip: { start, end } in seconds or null. cookies: a browser name or ''.
 */
function buildArgs({ url, choice, outDir, ffmpeg = '', subs = null, clip = null, cookies = '' }) {
  const c = choice && SAFE_FORMAT.test(String(choice.format || '')) ? choice : genericChoices()[0];
  const cut = normalizeClip(clip);
  const name = '%(uploader&{} - |)s%(title).120B %(height&{}p |)s' + (cut ? `clip ${stamp(cut.start)}-${cut.end ? stamp(cut.end) : 'end'} ` : '') + '[%(id)s].%(ext)s';
  const a = ['--ignore-config', '--no-update', '--encoding', 'utf-8', '--color', 'never', '--newline', '--progress', '--no-playlist', '--windows-filenames', '--no-mtime',
    '--socket-timeout', '30', '--retries', '5', '--fragment-retries', '5',
    '--progress-template', PROGRESS_TEMPLATE, '--progress-template', POST_TEMPLATE,
    '--print', 'after_move:FILE %(filepath)s',
    '-P', outDir, '-o', name];
  if (ffmpeg) a.push('--ffmpeg-location', ffmpeg);
  a.push('-f', c.format);
  if (c.kind === 'audio') {
    if (c.extract) a.push('-x', '--audio-format', c.extract, '--audio-quality', '0');
    if (c.extract !== 'wav') a.push('--embed-metadata');
    if (c.extract === 'mp3') a.push('--embed-thumbnail');
  } else a.push('--merge-output-format', 'mp4');
  if (subs && /^[A-Za-z]{2,3}([-_][A-Za-z0-9]{2,8})*$/.test(String(subs.lang || '')) && c.kind !== 'audio') a.push(subs.auto ? '--write-auto-subs' : '--write-subs', '--sub-langs', subs.lang, '--convert-subs', 'srt');
  if (cut) a.push('--download-sections', `*${cut.start}-${cut.end || 'inf'}`, '--force-keyframes-at-cuts');
  if (BROWSERS.includes(cookies)) a.push('--cookies-from-browser', cookies);
  a.push(String(url).trim());
  return a;
}

/** A file name that is free in a folder: "name.mp4", then "name (2).mp4", "name (3).mp4"... taken holds lower-case names. */
function uniqueName(name, taken) {
  const has = (n) => taken.has(n.toLowerCase());
  if (!has(name)) return name;
  const ext = path.extname(name), stem = name.slice(0, name.length - ext.length);
  for (let i = 2; i < 1000; i++) { const n = `${stem} (${i})${ext}`; if (!has(n)) return n; }
  return `${stem} (${Date.now()})${ext}`;
}
/**
 * A plain file link has no id of its own, so yt-dlp repeats the title as the id: "clip [clip].mp4",
 * "clip 720p [clip].mp4". Say it once. A real id ("Title [dQw4w9WgXcQ].mp4") is kept.
 */
function tidyName(name) {
  const m = String(name).match(/^(.+?)( \d+p)?( clip [\dhms.]+-(?:[\dhms.]+|end))? \[(.+)\]((?:\.[A-Za-z0-9-]+)+)$/);
  if (!m) return String(name);
  const head = m[1] + (m[2] || '');
  // The title itself may end in "1080p", so the id is compared with and without that part.
  return m[4] === m[1] || m[4] === head ? head + (m[3] || '') + m[5] : String(name);
}
/** Files in a work folder that are only half-saved pieces, not results. */
const isPiece = (name) => /\.(part|ytdl)$/i.test(name) || /\.part-Frag\d+/i.test(name);

/** One folder per image download: Images/<Platform> <yyyymmdd-hhmmss>. */
function galleryFolder(outDir, url, now = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  const s = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
  return path.join(outDir, 'Images', `${platformOf(url)} ${s}`);
}
/** Exact gallery-dl arguments: every image of the link, straight into one folder. */
function buildGalleryArgs({ url, dir }) { return ['--no-mtime', '-D', dir, String(url).trim()]; }

/** Parse one line of gallery-dl output: a saved file path ("# " = already there), or an error. */
function parseGalleryLine(line) {
  const s = String(line).trim();
  if (!s) return null;
  let m = s.match(/^\[[^\]]*\]\[error\]\s*(.+)$/i);
  if (m) return { error: m[1] };
  m = s.match(/^(?:#\s+)?([A-Za-z]:[\\/].+|\/.+)$/);
  if (m) return { saved: m[1] };
  return null;
}

const n0 = (v) => { const n = Number(v); return v === 'NA' || v === '' || v == null || !Number.isFinite(n) ? null : n; };
/** Parse one line of yt-dlp output into an update, or null for a line that says nothing we use. */
function parseLine(line) {
  const s = String(line).trim();
  if (!s) return null;
  if (s.startsWith('PROG|')) {
    const p = s.split('|');
    if (p.length < 8) return null;
    return { progress: { status: p[1], downloaded: n0(p[2]) || 0, total: n0(p[3]) || n0(p[4]), exact: n0(p[3]) != null, speed: n0(p[5]), eta: n0(p[6]), filename: p.slice(7).join('|') } };
  }
  if (s.startsWith('POST|')) { const p = s.split('|'); return { post: { status: p[1] || '', name: p[2] || '' } }; }
  let m = s.match(/^FILE\s+(.+)$/);
  if (m) return { file: m[1] };
  if (/^ERROR:/.test(s)) return { error: s.replace(/^ERROR:\s*/, '') };
  if (/^WARNING:/.test(s)) return { warning: s.replace(/^WARNING:\s*/, '') };
  return null;
}

const SIDE_FILE = /\.(vtt|srt|ass|ssa|lrc|ttml|srv\d|json3?|jpg|jpeg|png|webp|description)(\.part)?$/i;
const POST_WORDS = { Merger: 'Joining picture and sound', ExtractAudio: 'Making the sound file', VideoConvertor: 'Converting', VideoRemuxer: 'Converting', FixupM3u8: 'Finishing', FixupM4a: 'Finishing',
  EmbedThumbnail: 'Adding the cover picture', Metadata: 'Adding the title', FFmpegSubtitlesConvertor: 'Making the subtitle file', SubtitlesConvertor: 'Making the subtitle file', MoveFiles: 'Finishing', ModifyChapters: 'Cutting the part you picked' };
const postWord = (name) => POST_WORDS[name] || 'Finishing';

/** A fresh progress tracker. parts is how many files the download is made of (picture and sound is 2). */
function newTracker({ parts = 1, expect = null } = {}) {
  return { parts: Math.max(1, parts), expect: num(expect), index: -1, file: '', prior: 0, cur: 0, curTotal: 0, exact: false, side: false, percent: null, downloaded: 0, total: num(expect), speed: null, eta: null };
}
/**
 * Fold one progress update into the tracker. The picture and the sound download one after the other,
 * each counting from zero, so the percent shown is over both: done bytes over all expected bytes.
 */
function track(t, p) {
  const n = { ...t };
  if (p.filename !== n.file) {
    n.file = p.filename;
    n.side = SIDE_FILE.test(p.filename);
    if (!n.side) { if (n.index >= 0) n.prior += Math.max(n.cur, n.exact ? n.curTotal : 0); n.index += 1; n.cur = 0; n.curTotal = 0; n.exact = false; }
  }
  if (n.side) return n;
  n.cur = Math.max(0, p.downloaded || 0);
  if (p.total) { n.curTotal = p.total; n.exact = !!p.exact; }
  if (p.status === 'finished') { n.curTotal = n.cur; n.exact = true; }
  const done = n.prior + n.cur;
  const partsLeft = Math.max(0, n.parts - n.index - 1);
  // The total, best source first: the size the site states for the last piece, then the size worked out
  // at look-up, then yt-dlp's own running guess (which jumps about early in a download made of many pieces).
  let total = null;
  if (n.exact && n.curTotal && partsLeft === 0) total = n.prior + n.curTotal;
  else if (n.expect) total = Math.max(n.expect, done);
  else if (n.curTotal && partsLeft === 0) total = n.prior + n.curTotal;
  n.downloaded = done;
  n.total = total;
  if (total) n.percent = Math.min(100, (done / total) * 100);
  else if (n.curTotal) n.percent = Math.min(100, ((n.index + Math.min(1, n.cur / n.curTotal)) / Math.max(n.parts, n.index + 1)) * 100);
  else n.percent = null;
  n.speed = p.speed && p.speed > 0 ? p.speed : null;
  n.eta = n.speed && n.total ? Math.max(0, Math.round((n.total - done) / n.speed)) : (partsLeft === 0 && p.eta != null ? p.eta : null);
  return n;
}

// ---------- errors in plain words ----------

const ERRORS = [
  ['missing', /^(ERROR:\s*)?spawn\b.*\bENOENT\b/i, 'The downloader program was not found on this PC. Put it back in its folder, then try again.'],
  ['protected', /\bdrm\b|protected content|widevine/i, 'This video is copy protected. LimeSauce does not download protected videos.'],
  ['private', /private video|video is private|this video is private|is private\b/i, 'This video is private. Only people its owner invited can watch it.'],
  ['age', /confirm your age|age.restrict|inappropriate for some users|age verification/i, 'This video is age restricted, so the site only shows it to a signed-in viewer. Pick your browser under Sign-in, then try again.'],
  ['members', /members.only|join this channel|subscriber.only|premium (member|user|account)|requires? (a )?(payment|purchase|subscription)|\brent(al)?\b/i, 'This video is for paying members only. If your account can watch it, pick your browser under Sign-in, then try again.'],
  ['geo', /not available in your country|not available from your location|geo.?restrict|geo.?block|blocked in your country|in your country|your region/i, 'This video is blocked in your country, so it cannot be downloaded from here.'],
  ['cookies', /could not (copy|find).*cookie|cookie(s)? database|failed to decrypt|permission denied.*cookie|unable to (read|load).*cookie/i, 'Could not read the sign-in from that browser. Close the browser fully and try again, or pick another browser.'],
  ['login', /sign in to confirm|not a bot|login required|log in to|logged.in|requires authentication|need to log in|use --cookies|account.*required|authenticat|http error 401|401: unauthorized/i, 'The site wants a signed-in viewer for this one. Pick your browser under Sign-in, then try again.'],
  ['ffmpeg', /ffmpeg.*not (found|installed)|ffprobe.*not (found|installed)|ffmpeg is not installed|ffprobe and ffmpeg not found/i, 'The picture and the sound could not be joined, because the video and sound helper is not on this PC. Press Get helpers, then try again.'],
  ['disk', /no space left|not enough (free )?space|disk.*full|errno 28/i, 'The disk is full. Free some space or pick another folder.'],
  ['upcoming', /live event will begin|premieres in|will begin in|has not started|is_upcoming|offline\b/i, 'This video has not started yet. Try again once it is live or published.'],
  ['gone', /video unavailable|has been removed|no longer available|does not exist|been deleted|account.*(terminated|suspended)|http error 404|404: not found|not found\b|removed by/i, 'This video is not there any more. It was removed, or the link is wrong.'],
  ['unsupported', /unsupported url|no suitable extractor|is not a valid url/i, 'No video was found at that link. Check that it opens a page with a video on it.'],
  ['nomedia', /no video formats found|no media found|no formats found|there is no video|no video could be found/i, 'No video was found at that link. If it is a post with pictures, use Save images.'],
  ['format', /requested format is not available|format is not available/i, 'That quality is not offered any more. Look the link up again and pick another.'],
  ['busy', /http error 429|too many requests|rate.?limit/i, 'The site says too many requests came from this PC. Wait a few minutes and try again.'],
  // No line to the site at all. Before 'outdated': yt-dlp adds "report this issue, confirm you are on the latest version" to some of these too.
  ['network', /getaddrinfo failed|failed to resolve|unable to connect to proxy|failed to establish a new connection|unreachable network|network is unreachable/i, 'Could not reach the site. Check the internet connection and try again.'],
  ['outdated', /unable to extract|nsig|signature extraction|please report this issue|confirm you are on the latest version|player response|http error 403/i, 'The site changed something and the downloader could not read it. Update the downloader and try again.'],
  ['network', /getaddrinfo|name resolution|timed out|timeout|connection (reset|refused|aborted)|actively refused|network is unreachable|unable to download webpage|temporary failure|urlopen error|ssl|failed to establish|remote end closed|read operation/i, 'Could not reach the site. Check the internet connection and try again.'],
];
/** Turn yt-dlp's error text into one plain sentence and a short code the page can act on. */
function plainError(text) {
  const raw = String(text || '').replace(/\s+/g, ' ').trim();
  for (const [code, re, message] of ERRORS) if (re.test(raw)) return { code, message, canUpdate: code === 'outdated', wantsSignIn: ['age', 'members', 'login'].includes(code) };
  const tail = raw.replace(/^ERROR:\s*/i, '').replace(/^\[[^\]]+\]\s*[^:]{0,40}:\s*/, '').replace(/\s*\(caused by .*$/i, '').replace(/;? ?please report this issue.*$/i, '').slice(0, 220);
  return { code: 'other', message: tail ? 'The download did not work. The downloader said: ' + tail : 'The download did not work.', canUpdate: false, wantsSignIn: false };
}

/** yt-dlp names its versions by date (2026.08.19). Older than about two months is worth a note. */
function versionInfo(version, now = Date.now()) {
  const v = str(version, 40);
  const m = v.match(/^(\d{4})\.(\d{1,2})\.(\d{1,2})/);
  if (!m) return { version: v, days: null, old: false };
  const days = Math.floor((now - Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) / 86400000);
  return { version: v, days, old: days > 60 };
}

/** Where the next job starts: the oldest waiting ones, up to the number allowed at once. */
function nextToStart(jobs, limit) {
  const running = jobs.filter((j) => j.status === 'running').length;
  const room = Math.max(0, clampConcurrency(limit) - running);
  return jobs.filter((j) => j.status === 'queued').sort((a, b) => (a.addedAt || 0) - (b.addedAt || 0)).slice(0, room).map((j) => j.id);
}
const clampConcurrency = (n) => Math.min(5, Math.max(1, Math.round(Number(n) || 2)));

/** A saved row from an older version of the app, in today's shape. */
function migrateJob(j) {
  if (!j || typeof j !== 'object' || !j.id || !validUrl(j.url)) return null;
  const kind = j.kind === 'mp3' ? 'audio' : ['video', 'audio', 'images'].includes(j.kind) ? j.kind : 'video';
  return {
    ...j, kind, choiceId: j.choiceId || (j.kind === 'mp3' ? 'mp3' : kind === 'video' ? 'best' : ''), choiceLabel: j.choiceLabel || (j.kind === 'mp3' ? 'MP3' : kind === 'video' ? 'Best quality' : kind === 'images' ? 'Images' : ''),
    title: str(j.title) || '', channel: str(j.channel, 120) || '', platform: j.platform || platformOf(j.url), addedAt: j.addedAt || j.startedAt || 0,
    speed: typeof j.speed === 'number' ? j.speed : null, eta: typeof j.eta === 'number' ? j.eta : null,
    // Rows saved before downloads had options have none. Every later step reads them, so they are always there.
    opts: { subs: null, clip: null, cookies: '', outDir: '', ...(j.opts && typeof j.opts === 'object' ? j.opts : {}) },
  };
}

module.exports = {
  validUrl, platformOf, splitLinks, usableFormats, formatChoices, genericChoices, subtitleChoices, summarize, pickThumb,
  buildInfoArgs, buildArgs, normalizeClip, galleryFolder, buildGalleryArgs, parseGalleryLine, parseLine, newTracker, track, postWord,
  uniqueName, tidyName, isPiece, PLAYLIST_MAX, plainError, versionInfo, nextToStart, clampConcurrency, migrateJob, BROWSERS, AUDIO_OUT, SIDE_FILE, PROGRESS_TEMPLATE,
};
