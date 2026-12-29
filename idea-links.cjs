'use strict';
// Idea Engine: what was made from an idea, and which of the owner's videos came from it.
// - made(): Make it on an idea card records what it started (a recipe job, or the page it opened).
// - setVideo(): The owner picks the published video that came from the idea (never guessed for him). From then
//   on that video's own results (Studio IQ, views vs his usual) rank the idea instead of similar titles.
// Kept in DATA_DIR/idea-links.json. Nothing here posts, writes to the vault or changes a video.
const fs = require('node:fs');
const path = require('node:path');
const { keyOf } = require('./idea-feedback.cjs');

const MAX_MADE = 10;
const WORD = /[a-z0-9]+/g;
const STOP = new Set(['the', 'and', 'for', 'with', 'you', 'your', 'from', 'that', 'this', 'how', 'what', 'why', 'into', 'are', 'was', 'its', 'our', 'out', 'new', 'video', 'videos']);
const words = (t) => new Set((String(t || '').toLowerCase().match(WORD) || []).filter((w) => w.length > 2 && !STOP.has(w)));

function createIdeaLinks({ file, now = () => Date.now() }) {
  const read = () => { try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); return j && j.links && typeof j.links === 'object' ? j : { links: {} }; } catch { return { links: {} }; } };
  const write = (d) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(d, null, 1)); };

  function made({ title, kind, ref, label } = {}) {
    const t = String(title || '').trim();
    const k = keyOf(t);
    if (!t || !k) return { ok: false, error: 'No idea title.' };
    if (!['recipe', 'page'].includes(kind)) return { ok: false, error: 'Unknown kind.' };
    const d = read();
    const l = d.links[k] || { title: t, made: [], video: null };
    const r = String(ref || '').slice(0, 200);
    l.made = [{ kind, ref: r, label: String(label || '').slice(0, 120), at: new Date(now()).toISOString() }, ...l.made.filter((m) => !(m.kind === kind && m.ref === r))].slice(0, MAX_MADE);
    d.links[k] = l; write(d);
    return { ok: true, link: l };
  }

  function setVideo({ title, video } = {}) {
    const k = keyOf(String(title || ''));
    const d = read();
    const l = d.links[k];
    if (!l) return { ok: false, error: 'Nothing was made from this idea yet.' };
    if (video == null) l.video = null;
    else {
      const id = String(video.id || '').trim();
      if (!/^[A-Za-z0-9_-]{6,20}$/.test(id)) return { ok: false, error: 'Pick one of your videos.' };
      l.video = { id, title: String(video.title || '').slice(0, 200), linkedAt: new Date(now()).toISOString() };
    }
    write(d);
    return { ok: true, link: l };
  }

  const get = (title) => read().links[keyOf(String(title || ''))] || null;
  return { made, setVideo, get, all: () => read().links };
}

/**
 * Own videos that could have come from this idea: published after the first thing made from it, most shared
 * title words first, then newest. Up to `limit`. Only a list to pick from; nothing is linked by itself.
 */
function suggestVideos(link, own, { limit = 6 } = {}) {
  if (!link || !link.made || !link.made.length) return [];
  const since = Math.min(...link.made.map((m) => Date.parse(m.at)).filter(Number.isFinite));
  const iw = words(link.title);
  return (own || []).filter((v) => v && v.id && v.publishedAt && Date.parse(v.publishedAt) >= since - 86400000)
    .map((v) => { const vw = words(v.title); let n = 0; for (const w of iw) if (vw.has(w)) n++; return { v, n }; })
    .sort((a, b) => b.n - a.n || Date.parse(b.v.publishedAt) - Date.parse(a.v.publishedAt))
    .slice(0, limit)
    .map(({ v, n }) => ({ id: v.id, title: v.title, publishedAt: v.publishedAt, views: v.views ?? null, multiple: Number.isFinite(v.multiple) ? v.multiple : null, shared: n }));
}

/** The linked video's current numbers from Studio IQ, or null when it is not in the index (yet). */
function linkedResult(link, own) {
  if (!link || !link.video) return null;
  const v = (own || []).find((x) => x && x.id === link.video.id);
  if (!v) return { id: link.video.id, title: link.video.title, views: null, multiple: null, missing: true };
  return { id: v.id, title: v.title, views: v.views ?? null, multiple: Number.isFinite(v.multiple) ? Math.round(v.multiple * 10) / 10 : null, missing: false };
}

module.exports = { createIdeaLinks, suggestVideos, linkedResult };
