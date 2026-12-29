'use strict';
// Owner profile: who this copy of LimeSauce belongs to (owner.json in the data dir, never in the repo).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const O = require('../owner-core.cjs');
const { ownerAccounts, validateAccount } = require('../post-accounts.cjs');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'owner-'));

test('a fresh install reads a blank profile', () => {
  const o = O.read(tmp());
  assert.deepEqual(o, O.BLANK);
  assert.deepEqual(O.ownChannel(o), { id: '', handle: '', name: '' });
});

test('clean keeps known fields, checks the channel id and the social platforms, and strips @', () => {
  const o = O.clean({
    name: ' Sam ', artist: 'Sam Rivers', mainAccount: 'samrivers', about: 'lofi beats', extra: 'dropped',
    github: 'https://github.com/samrivers/',
    youtube: { id: 'not-an-id', handle: '@@samrivers', name: 'Sam Rivers' },
    socials: [{ platform: 'instagram', handle: '@sam.rivers' }, { platform: 'MySpace', handle: 'x' }, { platform: 'TikTok', handle: '' }],
  });
  assert.equal(o.name, 'Sam');
  assert.equal(o.extra, undefined);
  assert.equal(o.github, 'samrivers'); // pasted URL + trailing slash kept as a bare username
  assert.equal(O.clean({ github: '@@gabor' }).github, 'gabor');
  assert.equal(o.youtube.id, '');
  assert.equal(o.youtube.handle, 'samrivers');
  assert.deepEqual(o.socials, [{ platform: 'Instagram', handle: 'sam.rivers' }]);
  assert.equal(O.clean({ youtube: { id: 'UC' + 'a'.repeat(22) } }).youtube.id, 'UC' + 'a'.repeat(22));
});

test('write then read round-trips, and ownChannel adds the @', () => {
  const dir = tmp();
  O.write(dir, { youtube: { id: 'UC' + 'b'.repeat(22), handle: 'samrivers', name: '' } });
  const o = O.read(dir);
  assert.deepEqual(O.ownChannel(o), { id: 'UC' + 'b'.repeat(22), handle: '@samrivers', name: 'samrivers' });
  assert.ok(fs.existsSync(path.join(dir, 'owner.json')));
});

test('patch changes only what it is given: a profile form saved without the name keeps the name, and never touches the accounts', () => {
  const dir = tmp();
  O.write(dir, { name: 'New', about: 'lofi', socials: [{ platform: 'TikTok', handle: 'sam' }] });
  const o = O.patch(dir, { artist: 'Sam Rivers', about: '', socials: [] });
  assert.deepEqual([o.name, o.artist, o.about], ['New', 'Sam Rivers', '']);
  assert.deepEqual(O.read(dir), o);
  assert.deepEqual(o.socials, [{ platform: 'TikTok', handle: 'sam' }]);
  assert.equal(O.patch(dir, null).name, 'New');
  const root = path.join(__dirname, '..');
  assert.match(fs.readFileSync(path.join(root, 'main.js'), 'utf8'), /op === 'set'\) return \{ ok: true, owner: O\.patch\(DATA_DIR/);
  assert.match(fs.readFileSync(path.join(root, 'renderer2/src/components/OwnerProfile.tsx'), 'utf8'), /name: _name, \.\.\.rest \} = o[\s\S]*'set', \{ owner: rest \}/);
});

test('useForThisProcess fixes the owner for tests', () => {
  O.useForThisProcess({ artist: 'Test Artist' });
  assert.equal(O.owner().artist, 'Test Artist');
});

test('post accounts on a fresh install: none without a profile, one valid account from it', () => {
  assert.deepEqual(ownerAccounts(O.BLANK), []);
  const [a, ...rest] = ownerAccounts(O.clean({ artist: 'Sam Rivers', mainAccount: 'SamRivers', socials: [{ platform: 'Instagram', handle: 'sam.rivers' }, { platform: 'YouTube', handle: 'samrivers' }] }));
  assert.equal(rest.length, 0);
  assert.equal(a.id, 'samrivers');
  assert.equal(a.name, 'Sam Rivers');
  assert.deepEqual(a.platforms, ['instagram', 'youtube']);
  assert.deepEqual(validateAccount(a), []);
});

test('Brain chat prompts name the owner, or say the user when the profile is blank', () => {
  const { loadModes } = require('../brain-chat.cjs');
  O.useForThisProcess({});
  let m = loadModes();
  assert.match(m.shared, /You are the user's thinking partner/);
  O.useForThisProcess({ name: 'Sam' });
  m = loadModes();
  assert.match(m.shared, /You are Sam's thinking partner/);
  const all = m.shared + m.modes.map((x) => x.system).join('\n');
  assert.ok(!all.includes('{OWNER}'));
  const shipped = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'config', 'brain-modes.json'), 'utf8');
  assert.ok(shipped.includes('{OWNER}') && !/\bSam\b/.test(shipped), 'the shipped file has a slot for the name, never a name');
});
