'use strict';
// Clips jobs: pure helpers (no job state). Link parsing, OpenShorts log reading, clip mapping and
// file URLs. clips-jobs.cjs re-exports the public ones unchanged.
const fs = require('node:fs');
const path = require('node:path');
const S = require('../clips-settings.cjs');

const API_BASE = 'http://127.0.0.1:18744';
const VIDEO_EXT = /\.(mp4|mov|mkv|webm|m4v|avi|wmv|flv|mpg|mpeg|ts)$/i;
const BUSY = new Set(['submitting', 'queued', 'processing']);
const ACTIVE = new Set(['waiting', 'submitting', 'queued', 'processing', 'finishing']);
const { normalizeSettings } = S;
const layoutsFor = (s) => S.layoutsFor(normalizeSettings(typeof s === 'string' ? { layout: s } : s));

function platformOf(url) {
  const u = String(url || '').toLowerCase();
  if (/youtube\.com|youtu\.be/.test(u)) return 'YouTube';
  if (/tiktok\.com/.test(u)) return 'TikTok';
  if (/instagram\.com/.test(u)) return 'Instagram';
  if (/(^|\.|\/)(twitter|x)\.com/.test(u)) return 'X';
  if (/vimeo\.com/.test(u)) return 'Vimeo';
  return 'Link';
}

function validUrl(url) {
  try { const u = new URL(String(url).trim()); return u.protocol === 'https:' || u.protocol === 'http:'; } catch { return false; }
}

/** Split pasted text into links, one per line (or space separated), de-duplicated. */
function parseLinks(text) {
  const seen = new Set(), ok = [], bad = [];
  for (const raw of String(text || '').split(/[\r\n\s]+/)) {
    const t = raw.trim();
    if (!t) continue;
    if (!validUrl(t)) { bad.push(t); continue; }
    if (!seen.has(t)) { seen.add(t); ok.push(t); }
  }
  return { ok, bad };
}

const NOISE = /^(\[debug\]|\[download\]|\[youtube\]|\[info\]|\[Merger\]|W0000|INFO:|WARNING: All log|Analyzing Scenes|Deleting original|tensor =|original url|C:\\|\s*$)/;
/** Strip leading emoji/symbols so log lines read as plain text. */
function cleanLine(line) {
  return String(line || '').replace(/\r/g, ' ').replace(/^[^\p{L}\p{N}[(]+/u, '').trim();
}
function meaningful(logs) {
  return (logs || []).map(String).filter(l => !NOISE.test(l.trim())).map(cleanLine).filter(Boolean);
}

/** Plain-language stage from OpenShorts status + logs. */
function stageOf(status, logs = []) {
  if (status === 'completed') return { stage: 'Done', detail: '' };
  if (status === 'failed') return { stage: 'Failed', detail: '' };
  if (status === 'queued') return { stage: 'Waiting in line', detail: '' };
  const text = (logs || []).map(String);
  let total = 0, ready = 0, transcribePct = null;
  let hasRender = false, hasPick = false, hasTranscribe = false, hasDownload = false;
  for (const l of text) {
    let m;
    if ((m = l.match(/Found (\d+) clips/))) { total = Number(m[1]); hasRender = true; }
    if (/Clip \d+ ready/.test(l)) ready++;
    if (/Processing Clip \d+|Reframe engine|Burning subtitles/.test(l)) hasRender = true;
    if (/Analyzing with|scoring window|Shortlisted \d+|Total cost/.test(l)) hasPick = true;
    if ((m = l.match(/Transcribing\D*(\d+)%/))) { transcribePct = Number(m[1]); hasTranscribe = true; }
    else if (/Transcrib/.test(l)) hasTranscribe = true;
    if (/Downloading video|\[download\]|Download attempt|Video downloaded/.test(l)) hasDownload = true;
  }
  if (hasRender) return { stage: 'Rendering', detail: total ? `${ready} of ${total} clips ready` : '', ready, total };
  if (hasPick) return { stage: 'Picking moments', detail: 'The local model is reading the transcript' };
  if (hasTranscribe && transcribePct !== 100) return { stage: 'Transcribing', detail: transcribePct != null ? `${transcribePct}%` : '' };
  if (hasTranscribe) return { stage: 'Picking moments', detail: '' };
  if (hasDownload) {
    const last = [...text].reverse().find(l => /\[download\]\s+[\d.]+%/.test(l));
    const m = last && last.match(/([\d.]+)%/);
    return { stage: 'Downloading', detail: m ? `${Math.round(Number(m[1]))}%` : '' };
  }
  return { stage: 'Starting', detail: '' };
}

/** The best line to show for a failed job. */
function failureReason(logs) {
  const lines = meaningful(logs);
  const hit = [...lines].reverse().find(l => /error|failed|could not|unable|exception|not available|refused/i.test(l));
  return (hit || lines[lines.length - 1] || 'OpenShorts reported a failure without a reason.').slice(0, 400);
}

const slash = (p) => String(p).replace(/\\/g, '/');
const fileUrl = (p) => 'file:///' + slash(p).replace(/^\/+/, '').split('/').map((seg, i) => i === 0 && /^[A-Za-z]:$/.test(seg) ? seg : encodeURIComponent(seg)).join('/');
const bust = (p) => { try { return fileUrl(p) + '?v=' + Math.round(fs.statSync(p).mtimeMs); } catch { return null; } };

function setVideo(clip, videoUrl, { outputRoot, jobId, apiBase = API_BASE }) {
  const vu = videoUrl ? String(videoUrl) : '';
  const name = vu ? decodeURIComponent(vu.split('?')[0].split('/').pop()) : '';
  const file = name && outputRoot && jobId ? path.join(outputRoot, jobId, path.basename(name)) : null;
  clip.videoUrl = vu ? apiBase + (vu.startsWith('/') ? vu : '/' + vu) : null;
  clip.file = file ? slash(file) : null;
  clip.baseFile = clip.file;
  clip.exists = !!(file && fs.existsSync(file));
  clip.fileUrl = clip.exists ? bust(file) : null;
  return clip;
}

/** Model text without em/en dashes (the studio's plain-text rule). */
const tidy = (v) => String(v || '').replace(/\s*[\u2014\u2013]\s*/g, ', ').trim();

/** One OpenShorts clip to the shape the UI needs. Local file comes from video_url (/videos/JOB/name). */
function mapClip(c, index, { outputRoot, jobId, apiBase = API_BASE }) {
  const start = Number(c && c.start) || 0, end = Number(c && c.end) || 0;
  const score = Number.isFinite(Number(c && c.predicted_score)) ? Math.round(Number(c.predicted_score)) : null;
  const clip = {
    index,
    start, end, duration: Math.max(0, Math.round((end - start) * 10) / 10),
    score,
    title: tidy(c && c.video_title_for_youtube_short),
    hook: tidy(c && c.viral_hook_text),
    why: tidy(c && c.why),
    tiktok: tidy(c && c.video_description_for_tiktok),
    instagram: tidy(c && c.video_description_for_instagram),
    videoUrl: null, file: null, fileUrl: null, exists: false, baseFile: null,
    thumb: null, thumbUrl: null, finished: false, finishError: null, edits: 0,
  };
  // Auto-title safety (hardening Phase 5): no slurs or explicit words in the title or the burned hook.
  // The clip's own audio and captions are untouched; the flagged original stays on the clip for the record.
  const safe = require('../title-safety.cjs').safeClipCopy(clip);
  clip.title = safe.title; clip.hook = safe.hook; clip.titleSafety = safe.safety;
  return setVideo(clip, c && c.video_url, { outputRoot, jobId, apiBase });
}

/** Highest score first; clips without a score go last, then by position. */
function sortByScore(clips) {
  return [...(clips || [])].sort((a, b) => ((b.score ?? -1) - (a.score ?? -1)) || (a.index - b.index));
}

module.exports = {
  API_BASE, VIDEO_EXT, BUSY, ACTIVE, layoutsFor, platformOf, validUrl, parseLinks, cleanLine, meaningful,
  stageOf, failureReason, slash, fileUrl, bust, setVideo, tidy, mapClip, sortByScore,
};
