require('./fixtures/mapped-vault.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildContextPack, rankNotes, estimateTokens, redact, HARD_CAP } = require('../brain-context.cjs');

const doc = (rel, content, extra = {}) => ({ rel, title: rel.split('/').pop().replace(/\.md$/, ''), tags: extra.tags || [], content, lower: content.toLowerCase(), mtime: extra.mtime || 1_700_000_000 });
const filler = (word, n) => Array.from({ length: n }, (_, i) => `- ${word} line ${i} with some ordinary words in it`).join('\n');

const DOCS = [
  doc('8 Reference/Agent OS/Sam - Shared Agent Profile.md', '# Sam\nMakes songs and pictures.'),
  doc('1 Personal/profile.md', '---\ntags: [profile, claude-memory]\n---\n# Sam Rivera\n- Founder of Beat Lab'),
  doc('1 Personal/writing-style.md', '# Writing style\n- No em dashes\n\n## Related\n- [[How I Work]]'),
  doc('2 Business/Beat Lab and Xport Studio.md', '# Xport\n**Live pricing (confirmed): Free $0 / Pro $79 one-time / Early bird lifetime $300.**\n- The old $200 early bird figure is superseded.'),
  doc('2 Business/Lofi Lounge.md', '# Lofi Lounge\nArtists Nico Vale, Ida Moss, Otto Lane.'),
  doc('2 Business/Business Index.md', '# Index'),
  doc('0 Home/Current Priorities.md', '# Current Priorities\n| Xport launch | Oct |'),
  doc('7 Tasks/Open Loops.md', '# Open Loops\n- [ ] Ship Xport store\n- [x] done thing\n- [ ] Otto packaging'),
  doc('3 Projects/Idea Engine/2026-10-09 - Revenue Ideas.md', '## Revenue ideas\n\n1. **Old idea**\n   Revenue: $1\n'),
  doc('3 Projects/Idea Engine/2026-10-16 - Revenue Ideas.md', '## Revenue ideas\n\n1. **Sample pack bundle**\n   Revenue: $300-$900/month, assuming 1% conversion.\n   Effort: 6 hours.\n   First step (under 30 min): list 20 loops.\n   Confidence: 3/5\n\n## Questions for Sam\n\n- Is the stem library cleared?\n'),
  doc('9 History/Source Records/2026-10-01 chat dump.md', 'saxophone saxophone saxophone raw conversation dump'),
  doc('6 Workflows/Video Packaging Rules.md', '# Packaging\nsaxophone thumbnail workflow\napi_key = sk-ant-THISISAFAKESECRET1234567890\nghp_abcdefghijklmnopqrstuvwxyz123456'),
  doc('6 Workflows/Big Note.md', '# Big\nsaxophone\n' + filler('saxophone', 4000)),
];

test('pack carries vault paths for citation and keeps the core', () => {
  const p = buildContextPack({ message: 'saxophone thumbnail', docs: DOCS, modeConfig: { context: { include: ['priorities', 'openLoops', 'ideas'], topN: 5 } } });
  assert.equal(p.chunks[0].id, 'core');
  assert.ok(p.sources.includes('2 Business/Beat Lab and Xport Studio.md'));
  assert.ok(p.sources.includes('0 Home/Current Priorities.md'));
  assert.ok(p.sources.includes('6 Workflows/Video Packaging Rules.md'));
  assert.match(p.text, /SOURCE: 6 Workflows\/Video Packaging Rules\.md/);
  assert.match(p.text, /Pro \$79 one-time/);
  assert.doesNotMatch(p.text.split('LIVE PRICING')[1].split('###')[0], /superseded/);
  // Business index note is skipped from the core; latest Idea Engine note wins.
  assert.ok(!p.chunks[0].paths.includes('2 Business/Business Index.md'));
  assert.match(p.text, /Sample pack bundle/);
  assert.doesNotMatch(p.text, /Old idea/);
  assert.match(p.text, /Is the stem library cleared/);
  // Open loops: unchecked only.
  assert.match(p.text, /Ship Xport store/);
  assert.doesNotMatch(p.text, /done thing/);
  for (const c of p.chunks) if (c.id.startsWith('note:')) assert.equal(c.path, c.id.slice(5));
});

test('Source Records are never retrieved, even when they match best', () => {
  const p = buildContextPack({ message: 'saxophone raw conversation dump', docs: DOCS, modeConfig: { context: { topN: 10 } } });
  assert.ok(!p.sources.some(s => s.startsWith('9 History/Source Records/')));
  assert.doesNotMatch(p.text, /raw conversation dump/);
  assert.ok(!rankNotes(DOCS, 'saxophone', { topN: 20 }).some(r => r.doc.rel.startsWith('9 History/')));
});

test('secrets are redacted before anything enters the pack', () => {
  const p = buildContextPack({ message: 'saxophone thumbnail', docs: DOCS, modeConfig: {} });
  assert.doesNotMatch(p.text, /THISISAFAKESECRET/);
  assert.doesNotMatch(p.text, /ghp_abcdefghij/);
  assert.match(p.text, /\[REDACTED\]|\[redacted\]/);
  assert.equal(redact('token=abcdef123456 ok').includes('abcdef123456'), false);
});

test('budget: hard cap holds, big notes are trimmed, overflow is reported', () => {
  const many = [...DOCS];
  for (let i = 0; i < 30; i++) many.push(doc(`3 Projects/Sax ${i}.md`, '# Sax\nsaxophone\n' + filler('saxophone', 200)));
  const p = buildContextPack({ message: 'saxophone', docs: many, modeConfig: { context: { topN: 30, include: ['priorities', 'openLoops', 'ideas'] } }, budget: 999999 });
  assert.ok(p.tokens <= HARD_CAP, 'tokens ' + p.tokens);
  assert.equal(p.budget, HARD_CAP);
  assert.ok(p.dropped.length > 0);
  assert.ok(p.chunks.some(c => c.trimmed));
  const small = buildContextPack({ message: 'saxophone', docs: many, modeConfig: { context: { topN: 30 } }, budget: 1500 });
  assert.ok(small.tokens <= 1500, 'small ' + small.tokens);
  assert.equal(small.chunks[0].id, 'core');
  assert.equal(estimateTokens('abcdefgh'), 2);
});

test('failures and activity are included by mode or by topic', () => {
  const failures = [{ at: '2026-10-15T10:00:00Z', name: 'idea-engine-weekly', error: 'timeout' }];
  const activity = [{ at: '2026-10-15T09:00:00Z', kind: 'fireplace', text: 'Otto Lane 1h video packaged' }];
  const a = buildContextPack({ message: 'what is my priority', docs: DOCS, failures, activity, modeConfig: { context: { include: ['failures'] } } });
  assert.match(a.text, /idea-engine-weekly: failed \(timeout\)/);
  assert.doesNotMatch(a.text, /Otto Lane 1h/);
  const b = buildContextPack({ message: 'how did the fireplace render go', docs: DOCS, failures, activity, modeConfig: {} });
  assert.match(b.text, /Otto Lane 1h video packaged/);
});

test('people mode lists the people and organizations notes', () => {
  const docs = [...DOCS, doc('4 People/Otto Lane.md', '# Otto Lane\nJazz artist.'), doc('4 People/People Index.md', '# idx')];
  const p = buildContextPack({ message: 'who', docs, modeConfig: { context: { include: ['people'] } } });
  const people = p.chunks.find(c => c.id === 'people');
  assert.deepEqual(people.paths, ['4 People/Otto Lane.md']);
});

test('what worked: results with links go into the pack for the Coach, or when the question asks what worked', () => {
  const results = { text: 'Fireplace videos (10): best is "Settle In Tonight" with 1,956 views, 108.4 a day (https://www.youtube.com/watch?v=ownVideo001).', paths: ['Results check (feedback.json)'] };
  const coach = buildContextPack({ message: 'hi', results, modeConfig: { context: { include: ['results'] } } });
  assert.match(coach.text, /ownVideo001/);
  const ask = buildContextPack({ message: 'what worked on my channel and why?', results, modeConfig: { context: { include: [] } } });
  assert.match(ask.text, /Settle In Tonight/);
  const other = buildContextPack({ message: 'write a poem', results, modeConfig: { context: { include: [] } } });
  assert.doesNotMatch(other.text, /Settle In Tonight/);
});
