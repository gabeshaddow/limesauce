'use strict';
// Idea Engine feedback: thumbs up or down on any idea, from any source (Studio IQ or the
// vault's Idea Engine notes). Kept in the app data folder, never in the vault.
// Ranking: thumbs up first, then unrated, thumbs down last (and hidden by the UI).
// taste() hands the newest votes to the next idea run so the model leans toward what the owner liked.
const fs = require('node:fs');
const path = require('node:path');

const keyOf = (title) => String(title || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 140);

function createIdeaFeedback({ file, now = () => Date.now() }) {
  let state = { votes: {} };
  try { const s = JSON.parse(fs.readFileSync(file, 'utf8')); if (s && typeof s.votes === 'object') state = s; } catch { /* first run */ }
  const save = () => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(state, null, 2)); };

  function vote({ title, source = '', vote: v }) {
    const key = keyOf(title);
    if (!key) return { ok: false, error: 'This idea has no title.' };
    if (v !== 1 && v !== -1 && v !== 0) return { ok: false, error: 'A vote is up, down or cleared.' };
    if (v === 0) delete state.votes[key];
    else state.votes[key] = { vote: v, title: String(title).slice(0, 200), source: String(source).slice(0, 40), at: new Date(now()).toISOString() };
    save();
    return { ok: true, key, vote: v };
  }
  const voteOf = (title) => (state.votes[keyOf(title)] || {}).vote || 0;
  function rank(list, titleOf = (x) => x.title) {
    const order = (x) => { const v = voteOf(titleOf(x)); return v > 0 ? 0 : v < 0 ? 2 : 1; };
    return list.map((x, i) => ({ x, i, o: order(x) })).sort((a, b) => a.o - b.o || a.i - b.i).map(({ x }) => ({ ...x, vote: voteOf(titleOf(x)) }));
  }
  function taste(limit = 8) {
    const all = Object.values(state.votes).sort((a, b) => String(b.at).localeCompare(String(a.at)));
    return { liked: all.filter((v) => v.vote > 0).slice(0, limit).map((v) => v.title), disliked: all.filter((v) => v.vote < 0).slice(0, limit).map((v) => v.title) };
  }
  function counts() { const vs = Object.values(state.votes); return { up: vs.filter((v) => v.vote > 0).length, down: vs.filter((v) => v.vote < 0).length }; }
  return { vote, voteOf, rank, taste, counts, votes: () => ({ ...state.votes }) };
}

module.exports = { createIdeaFeedback, keyOf };
