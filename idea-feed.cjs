'use strict';
// Home > Today's ideas: the newest Idea Engine note (cron idea-engine-6h writes
// "Idea Engine/<date> <time> - Revenue Ideas.md"). Read only: the vault is the owner's.
// Returns the numbered ideas under "## Revenue ideas" with their Revenue / Effort / Confidence lines.
const fs = require('node:fs');
const path = require('node:path');

const DIR = path.normalize(require('./vault-layout.cjs').names().ideas);
const NOTE_RE = /^(\d{4}-\d{2}-\d{2}) (\d{4}) - Revenue Ideas\.md$/;
const clean = (s) => String(s || '').replace(/\[\[([^\]|]+)(\|[^\]]+)?\]\]?/g, '$1').replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();

function parseIdeas(md) {
  const text = String(md || '').replace(/\r\n/g, '\n');
  const start = text.search(/^## Revenue ideas\s*$/m);
  if (start < 0) return [];
  const rest = text.slice(start).split('\n').slice(1);
  const end = rest.findIndex((l) => /^## /.test(l));
  const body = (end < 0 ? rest : rest.slice(0, end));
  const ideas = [];
  let cur = null;
  for (const line of body) {
    const m = /^(\d+)\.\s+\*\*(.+?)\*\*(.*)$/.exec(line);
    if (m) { cur = { n: Number(m[1]), title: clean(m[2]).replace(/\.$/, ''), revenue: null, effort: null, confidence: null, firstStep: null }; ideas.push(cur); continue; }
    if (!cur) continue;
    const f = /^\s+(Revenue|Effort|Confidence|First step[^:]*):\s*(.*)$/.exec(line);
    if (!f) continue;
    const v = clean(f[2]);
    if (f[1] === 'Revenue') cur.revenue = v.replace(/\s*\(.*$/, '');
    else if (f[1] === 'Effort') cur.effort = v;
    else if (f[1] === 'Confidence') cur.confidence = (/^(\d)\s*\/\s*5/.exec(v) || [])[1] ? Number(/^(\d)/.exec(v)[1]) : null;
    else if (!cur.firstStep && v) cur.firstStep = v.slice(0, 220);
  }
  return ideas;
}

function latestIdeas(vaultRoot, { limit = 3 } = {}) {
  if (!vaultRoot) return { ok: false, error: 'The vault is not set up.' };
  const dir = path.join(vaultRoot, DIR);
  let names;
  try { names = fs.readdirSync(dir).filter((n) => NOTE_RE.test(n)).sort(); } catch { return { ok: false, error: 'No Idea Engine notes yet.' }; }
  for (let i = names.length - 1; i >= 0 && i >= names.length - 3; i--) {
    let md; try { md = fs.readFileSync(path.join(dir, names[i]), 'utf8'); } catch { continue; }
    const ideas = parseIdeas(md);
    if (!ideas.length) continue;
    const [, date, hm] = NOTE_RE.exec(names[i]);
    return { ok: true, note: names[i].replace(/\.md$/, ''), at: date + 'T' + hm.slice(0, 2) + ':' + hm.slice(2) + ':00', total: ideas.length, ideas: ideas.slice(0, limit) };
  }
  return { ok: true, note: null, at: null, total: 0, ideas: [] };
}

module.exports = { latestIdeas, parseIdeas };
