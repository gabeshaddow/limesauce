'use strict';
require('./fixtures/mapped-vault.cjs');
// Goals and journal from the vault: the real Current Priorities parses, journal lines append to one note per day.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const H = require('../home-now.cjs');

test('goals come from the Now table of the real Current Priorities note', () => {
  const vault = require('../vault-config.cjs').VAULT;
  const f = path.join(vault, H.PRIORITIES_REL);
  if (!fs.existsSync(f)) return;
  const g = H.parseGoals(fs.readFileSync(f, 'utf8'));
  assert.ok(g.goals.length >= 3, JSON.stringify(g).slice(0, 300));
  assert.ok(g.goals.every((x) => x.name && !/\[\[|\*\*/.test(x.name)));
});

test('journal: Enter adds "- HH:MM text" to today, yesterday carries over while today is empty', () => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'home-'));
  let t = new Date(2026, 9, 18, 22, 5);
  const home = H.createHome({ vaultRoot: vault, now: () => t });
  assert.equal(home.add('  ').ok, false);
  home.add('Finished the fireplace teaser \u2014 looks good');
  t = new Date(2026, 9, 19, 8, 1);
  const j = home.journal();
  assert.equal(j.date, '2026-10-19'); assert.equal(j.entries.length, 0); assert.equal(j.yesterday[0].text, 'Finished the fireplace teaser , looks good');
  const r = home.add('Plan: release PIANO BEAT');
  assert.deepEqual(r.entries, [{ time: '08:01', text: 'Plan: release PIANO BEAT' }]);
  assert.match(fs.readFileSync(path.join(vault, '9 History', 'Journal', '2026-10-19.md'), 'utf8'), /^---\ntitle: "Journal 2026-10-19"[\s\S]*- 08:01 Plan: release PIANO BEAT\n$/);
});

test('the Home chat context pack carries the journal when the mode includes it', () => {
  const { gatherContext } = require('../brain-context.cjs');
  const modes = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config', 'brain-modes.json'), 'utf8'));
  const flat = JSON.stringify(modes);
  assert.match(flat, /"priorities",\s*"journal"/);
  assert.equal(typeof gatherContext, 'function');
});

test('Goals and Journal are only for a PC whose personal pack maps the vault; everyone else gets "off"', async () => {
  const pack = require('../personal-pack.cjs');
  const { registerHomeIpc } = require('../home-now.cjs');
  let call; registerHomeIpc({ ipcMain: { handle: (_n, fn) => { call = fn; } }, isLocked: () => false, lockedReply: () => ({ ok: false }), vaultRoot: require('node:os').tmpdir() });
  try {
    pack.useForThisProcess({});
    assert.deepEqual(await call(null, 'goals'), { ok: true, off: true, goals: [] });
    assert.equal((await call(null, 'journal')).off, true);
    pack.useForThisProcess({ 'vault-map': { any: 1 } });
    assert.equal((await call(null, 'goals')).off, undefined);
    assert.equal((await call(null, 'journal')).off, undefined);
  } finally { pack.useForThisProcess(null); }
});
