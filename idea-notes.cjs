// Idea Engine note parser: reads "YYYY-MM-DD - Revenue Ideas.md" notes from the Idea Engine folder.
// Split out of opportunities.cjs (cut in v3 Phase 1); the unified Idea Engine (section 7) builds on it.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

// 'YYYY-MM-DD - Revenue Ideas.md' (weekly era) or 'YYYY-MM-DD HHmm - Revenue Ideas.md' (every 6 hours).
const NOTE_RE = /^(\d{4}-\d{2}-\d{2})(?: (\d{4}))? - Revenue Ideas\.md$/;

function sections(md) {
  const out = {};
  let cur = null;
  for (const line of String(md).replace(/\r/g, '').split('\n')) {
    const h = /^##\s+(.+?)\s*$/.exec(line);
    if (h) { cur = h[1].toLowerCase(); out[cur] = []; continue; }
    if (cur) out[cur].push(line);
  }
  return out;
}

const stripLinks = (s) => String(s || '').replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, a, b) => b || a).replace(/<br>/g, '').trim();
const field = (body, name) => {
  const m = new RegExp('^\\s*' + name + '(?:\\s*\\([^)]*\\))?:\\s*(.+)$', 'im').exec(body);
  return m ? stripLinks(m[1]) : null;
};

function parseIdeas(lines) {
  const ideas = [];
  let cur = null;
  for (const line of lines || []) {
    const m = /^(\d+)\.\s+\*\*(.+?)\*\*\s*(.*)$/.exec(line);
    if (m) { if (cur) ideas.push(cur); cur = { rank: Number(m[1]), title: stripLinks(m[2]), body: m[3] ? m[3] + '\n' : '' }; continue; }
    if (cur) cur.body += line + '\n';
  }
  if (cur) ideas.push(cur);
  return ideas.map((i) => {
    const conf = field(i.body, 'Confidence');
    const cm = conf && /(\d)\s*\/\s*5/.exec(conf);
    return {
      rank: i.rank,
      title: i.title,
      carriedOver: /carried over/i.test(i.body),
      assets: field(i.body, 'Assets'),
      revenue: field(i.body, 'Revenue'),
      effort: field(i.body, 'Effort'),
      firstStep: field(i.body, 'First step'),
      offer: field(i.body, 'Offer'),
      confidence: cm ? Number(cm[1]) : null,
      confidenceNote: conf,
    };
  });
}

function bullets(lines) {
  const out = [];
  for (const line of lines || []) {
    const m = /^\s*(?:[-*]|\d+\.)\s+(.+)$/.exec(line);
    if (m) out.push(stripLinks(m[1]).replace(/\*\*/g, ''));
  }
  return out;
}

function parseNote(md, file) {
  const s = sections(md);
  const m = NOTE_RE.exec(path.basename(file || '')) || [];
  const date = m[1] || null;
  const time = m[2] ? m[2].slice(0, 2) + ':' + m[2].slice(2) : null;
  return {
    date,
    time,
    stamp: date ? date + (m[2] ? ' ' + m[2] : '') : null,
    file: file || null,
    changed: bullets(s['what changed this week']),
    ideas: parseIdeas(s['revenue ideas']),
    collisions: bullets(s['idea collisions']),
    killOrPause: bullets(s['kill or pause']),
    questions: bullets(s[Object.keys(s).find((k) => /^questions for /.test(k))]),
  };
}

module.exports = { NOTE_RE, parseNote, parseIdeas };
