'use strict';
require('./fixtures/mapped-vault.cjs');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { latestIdeas, parseIdeas } = require('../idea-feed.cjs');

const NOTE = `---\ntitle: x\n---\n\n## What changed\n\n1. **Not an idea**\n\n## Revenue ideas\n\n1. **Ticket counter on the [[Early Bird]] copy.**\n   Revenue: $0 to $800 (assumes 2 seats).\n   Effort: 1 hour.\n   First step (under 30 min): pull the count.\n   Confidence: 4/5. Real number.\n\n2. **Second idea**\n   Revenue: $10/month\n\n## Related\n- [[Home]]\n`;

test('parses only the Revenue ideas section, cleans links and bold', () => {
  const ideas = parseIdeas(NOTE);
  assert.equal(ideas.length, 2);
  assert.deepEqual(ideas[0], { n: 1, title: 'Ticket counter on the Early Bird copy', revenue: '$0 to $800', effort: '1 hour.', confidence: 4, firstStep: 'pull the count.' });
  assert.equal(ideas[1].confidence, null);
});

test('latestIdeas reads the newest Revenue Ideas note and never writes', () => {
  const v = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-'));
  const d = path.join(v, '3 Projects', 'Idea Engine'); fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, '2026-12-01 0900 - Revenue Ideas.md'), NOTE.replace('Ticket counter', 'Old idea'));
  fs.writeFileSync(path.join(d, '2026-12-07 0815 - Revenue Ideas.md'), NOTE);
  fs.writeFileSync(path.join(d, 'Idea Ledger.md'), 'x');
  const before = fs.readdirSync(d).sort().join();
  const r = latestIdeas(v, { limit: 1 });
  assert.equal(r.ok, true); assert.equal(r.total, 2); assert.equal(r.ideas.length, 1);
  assert.equal(r.note, '2026-12-07 0815 - Revenue Ideas'); assert.equal(r.at, '2026-12-07T08:15:00');
  assert.equal(r.ideas[0].title, 'Ticket counter on the Early Bird copy');
  assert.equal(fs.readdirSync(d).sort().join(), before);
  assert.equal(latestIdeas(path.join(v, 'none')).ok, false);
});
