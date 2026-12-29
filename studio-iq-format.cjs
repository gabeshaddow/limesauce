'use strict';
// Studio IQ: "Steal this format" and "Draft SEO". Both send only facts from the local index
// to the local model and return text for the owner to edit. Nothing is posted or uploaded.

const clean = (s, n = 2000) => String(s == null ? '' : s).replace(/\s*[—–]\s*/g, ', ').replace(/\s+\n/g, '\n').trim().slice(0, n);
const mins = (sec) => { const m = Math.round(Number(sec) / 60); return !sec ? 'unknown length' : m >= 120 ? +(m / 60).toFixed(1) + ' h' : m + ' min'; };

/** Plain facts about one indexed video, for the prompt and for the UI's Sources line. */
function formatFacts(v) {
  if (!v) return '';
  let tags = []; try { tags = Array.isArray(v.tags) ? v.tags : JSON.parse(v.tags || '[]'); } catch {}
  return [
    `Title: ${clean(v.title, 200)}`,
    `Channel: ${clean(v.channel || v.channel_name || '', 80)}`,
    `Length: ${mins(v.duration)}${v.isShort || v.is_short ? ' (Short)' : ''}`,
    v.views != null ? `Views: ${v.views}${v.multiple ? `, ${v.multiple}x the channel's usual video` : ''}` : '',
    v.chapters ? `Chapters: ${v.chapters}` : '',
    tags.length ? `Tags: ${tags.slice(0, 20).join(', ')}` : '',
    v.description ? `Description (start): ${clean(v.description, 700)}` : '',
  ].filter(Boolean).join('\n');
}

function stealPrompt(facts, myNiche = 'not said') {
  return [
    { role: 'system', content: 'You study why a YouTube video worked and describe its format so another creator can make their own version. Use only the facts given; do not guess numbers you were not given. Do not copy the title. Plain words, no em dashes. Reply with JSON only: {"hook":"...","titlePattern":"...","structure":["...","..."],"length":"...","why":"...","titles":["...","...","..."],"brief":"..."}. "titles" are three new titles for the creator\'s own niche, under 70 characters. "brief" is two or three sentences the creator can paste into a script tool.' },
    { role: 'user', content: `Creator's niche: ${clean(myNiche, 80)}\n\nThe video that worked:\n${facts}` },
  ];
}

function draftSeoPrompt({ topic, keyword = '', tags = [], top = [] }) {
  const tops = top.slice(0, 8).map(t => `- "${clean(t.title, 120)}" ${t.views != null ? t.views + ' views' : ''}`).join('\n');
  return [
    { role: 'system', content: 'Write a YouTube title, description and tags for the video described. Put the target keyword near the start of the title and in the first line of the description. Title under 70 characters. Description 3 short paragraphs, no links, no hashtags spam, no invented timestamps. 10 to 15 tags. Plain words, no em dashes. Reply with JSON only: {"title":"...","description":"...","tags":["..."]}' },
    { role: 'user', content: `Video: ${clean(topic, 600)}\nTarget keyword: ${clean(keyword, 80) || '(none)'}${tags.length ? `\nTags people search with: ${tags.slice(0, 20).join(', ')}` : ''}${tops ? `\nTitles ranking for this keyword now (do not copy):\n${tops}` : ''}` },
  ];
}

function parseJson(text) {
  const t = String(text || ''); const i = t.indexOf('{'), j = t.lastIndexOf('}');
  if (i < 0 || j <= i) throw new Error('The local model did not return clean JSON. Try again.');
  try { return JSON.parse(t.slice(i, j + 1)); } catch { throw new Error('The local model did not return clean JSON. Try again.'); }
}

function parseFormat(text) {
  const o = parseJson(text);
  const list = (x, n) => (Array.isArray(x) ? x : []).map(s => clean(s, 200)).filter(Boolean).slice(0, n);
  const out = { hook: clean(o.hook, 400), titlePattern: clean(o.titlePattern, 300), structure: list(o.structure, 8), length: clean(o.length, 120), why: clean(o.why, 600), titles: list(o.titles, 3).map(t => t.slice(0, 100)), brief: clean(o.brief, 800) };
  if (!out.hook && !out.structure.length && !out.titles.length) throw new Error('The local model returned an empty answer. Try again.');
  return out;
}

function parseSeo(text) {
  const o = parseJson(text);
  const tags = (Array.isArray(o.tags) ? o.tags : String(o.tags || '').split(',')).map(s => clean(s, 60).replace(/^#/, '')).filter(Boolean);
  const out = { title: clean(o.title, 100), description: clean(o.description, 4500), tags: [...new Set(tags)].slice(0, 20) };
  if (!out.title) throw new Error('The local model returned no title. Try again.');
  return out;
}

module.exports = { formatFacts, stealPrompt, draftSeoPrompt, parseFormat, parseSeo };
