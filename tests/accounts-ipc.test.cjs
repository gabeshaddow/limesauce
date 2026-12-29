// Accounts: the door the window uses (accounts-ipc.cjs) and the key vault (accounts-keys.cjs).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createAccounts, registerAccountsIpc } = require('../accounts-ipc.cjs');
const { createKeyVault, cleanKey } = require('../accounts-keys.cjs');

const tmp = () => fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'acct-ipc-'));
const done = (dir) => fs.rmSync(dir, { recursive: true, force: true });
const fx = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', 'accounts', name), 'utf8');
const KEY = 'SECRET-example-key-0123456789';
// Stand-in for the OS keychain: reversible, and the stored bytes never hold the key as typed.
const fakeCrypto = (available = true) => ({ available: () => available, encrypt: (s) => Buffer.from(Buffer.from(s, 'utf8').map((b) => b ^ 0x5a)), decrypt: (b) => Buffer.from(Buffer.from(b).map((x) => x ^ 0x5a)).toString('utf8') });
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r)); };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
function net(routes) {
  const calls = [];
  const impl = async (url, init = {}) => {
    calls.push({ url, headers: init.headers || {} });
    const hit = routes.find(([part]) => url.includes(part));
    if (!hit) return { ok: false, status: 404, headers: new Headers(), text: async () => '', json: async () => ({}) };
    const r = hit[1];
    return { ok: true, status: 200, headers: new Headers(r.type ? { 'content-type': r.type } : {}), text: async () => (typeof r.body === 'string' ? r.body : JSON.stringify(r.body)), json: async () => (typeof r.body === 'string' ? JSON.parse(r.body) : r.body), arrayBuffer: async () => r.bytes };
  };
  return { impl, calls };
}

test('key vault: encrypted on disk, names only on the way out, refused when this PC cannot encrypt', () => {
  const dir = tmp();
  try {
    const file = path.join(dir, 'accounts-keys.bin');
    const v = createKeyVault({ file, crypto: fakeCrypto() });
    assert.equal(v.has('platform:x'), false); assert.equal(v.get('platform:x'), '');
    assert.equal(v.set('platform:x', '  ' + KEY + '\n').ok, true);
    assert.equal(v.set('account:instagram:some.one', KEY + '2').ok, true);
    assert.ok(!fs.readFileSync(file).includes(KEY), 'the file never holds the key as typed');
    assert.deepEqual(createKeyVault({ file, crypto: fakeCrypto() }).scopes().sort(), ['account:instagram:some.one', 'platform:x']);
    assert.equal(createKeyVault({ file, crypto: fakeCrypto() }).get('platform:x'), KEY);
    for (const bad of ['', 'short', 'has a space in it', 'line\nbreak-in-the-key', 'x'.repeat(5000), null, 42]) assert.equal(v.set('platform:x', bad).ok, false, String(bad).slice(0, 20));
    assert.equal(v.get('platform:x'), KEY, 'a bad key never replaces a good one');
    assert.equal(v.set('../../etc/passwd', KEY).ok, false);
    assert.equal(v.clear('platform:x').ok, true); assert.equal(v.clear('account:instagram:some.one').ok, true);
    assert.equal(fs.existsSync(file), false, 'no keys, no file');
    const none = createKeyVault({ file, crypto: fakeCrypto(false) });
    const r = none.set('platform:x', KEY);
    assert.equal(r.ok, false); assert.match(r.error, /cannot encrypt/); assert.equal(fs.existsSync(file), false);
    assert.equal(cleanKey(' abcdefgh '), 'abcdefgh');
  } finally { done(dir); }
});

test('add an account: it is read at once, the picture is saved, and every change is pushed', async () => {
  const dir = tmp();
  try {
    const pushes = [];
    const n = net([['public.api.bsky.app', { body: fx('bluesky-profile.json') }], ['cdn.bsky.app', { type: 'image/png', bytes: PNG }]]);
    const A = createAccounts({ dataDir: dir, keys: createKeyVault({ file: path.join(dir, 'k.bin'), crypto: fakeCrypto() }), fetchImpl: n.impl, emit: (topic, payload) => pushes.push({ topic, payload }), now: () => Date.parse('2026-12-19T12:00:00Z') });
    const empty = A.call('list');
    assert.deepEqual([empty.accounts.length, empty.totals.followers, empty.totals.accounts], [0, null, 0]);
    const r = A.call('add', { platform: 'bluesky', handle: 'https://bsky.app/profile/maker.example' });
    assert.equal(r.ok, true); assert.equal(r.id, 'bluesky:maker.example');
    assert.equal(r.accounts[0].followers, null, 'no number before the first real read');
    await settle();
    const s = A.call('list');
    const a = s.accounts[0];
    assert.equal(a.followers, JSON.parse(fx('bluesky-profile.json')).followersCount); assert.equal(a.status, 'fine'); assert.equal(a.source, 'public API');
    assert.equal(a.lastSuccessAt, '2026-12-19T12:00:00.000Z'); assert.equal(a.name, 'Example Maker');
    assert.ok(a.avatarFile && fs.readFileSync(a.avatarFile).equals(PNG), 'the real picture is saved on this PC');
    assert.equal(s.totals.followers, a.followers);
    assert.ok(pushes.length >= 3 && pushes.every((p) => p.topic === 'cc:accounts:changed'));
    assert.equal(pushes.at(-1).payload.accounts[0].followers, a.followers, 'the push carries the same data as list');
    assert.equal(A.call('add', { platform: 'bluesky', handle: 'maker.example' }).ok, false);
    assert.equal(A.call('nope').ok, false);
    A.updater.stop();
  } finally { done(dir); }
});

test('a key is set through the vault, used at once, and never comes back to the window', async () => {
  const dir = tmp();
  try {
    const pushes = [];
    const n = net([['api.x.com', { body: fx('x-api-user.json') }], ['graph.instagram.com', { body: fx('instagram-api-me.json') }]]);
    const keys = createKeyVault({ file: path.join(dir, 'k.bin'), crypto: fakeCrypto() });
    const A = createAccounts({ dataDir: dir, keys, fetchImpl: n.impl, emit: (t, p) => pushes.push(p), updaterOptions: { manualCooldownMs: 0, gapMs: 0 } });
    A.call('add', { platform: 'x', handle: 'examplemaker' }); A.call('add', { platform: 'instagram', handle: 'examplemaker' }); A.call('add', { platform: 'instagram', handle: 'second_page' });
    await settle();
    assert.equal(A.call('list').accounts[0].status, 'needs_key');
    assert.equal(n.calls.filter((c) => c.url.includes('api.x.com')).length, 0);
    assert.equal(A.call('setKey', { platform: 'x', key: 'bad key' }).ok, false);
    assert.equal(A.call('setKey', { platform: 'tiktok', key: KEY }).ok, false, 'TikTok takes no key');
    assert.equal(A.call('setKey', { platform: 'x', key: KEY }).ok, true);
    assert.equal(A.call('setKey', { id: 'instagram:examplemaker', key: KEY + 'ig' }).ok, true);
    await settle();
    const s = A.call('list');
    assert.deepEqual(s.accounts.map((a) => [a.id, a.status, a.followers, a.hasKey]), [['x:examplemaker', 'fine', 5120, true], ['instagram:examplemaker', 'fine', 33341, true], ['instagram:second_page', 'could_not_read', null, false]], 'the page with no token of its own is not read with the other one');
    assert.deepEqual(s.platformKeys, { youtube: false, x: true });
    assert.equal(keys.get('account:instagram:second_page'), '', 'a token belongs to one account only');
    const everything = JSON.stringify([s, pushes, fs.readFileSync(path.join(dir, 'accounts.json'), 'utf8')]);
    assert.ok(!everything.includes(KEY), 'no key in any reply, push or data file');
    assert.equal(A.call('clearKey', { platform: 'x' }).ok, true);
    await settle();
    const after = A.call('list').accounts[0];
    assert.deepEqual([after.status, after.followers, after.hasKey], ['needs_key', 5120, false], 'the last real number stays, marked as needing a key');
    A.updater.stop();
  } finally { done(dir); }
});

test('rename, reorder, remove and undo through the door; the account list is mirrored for older readers', async () => {
  const dir = tmp();
  try {
    const mirrored = [];
    const A = createAccounts({ dataDir: dir, keys: createKeyVault({ file: path.join(dir, 'k.bin'), crypto: fakeCrypto() }), fetchImpl: net([]).impl, updaterOptions: { gapMs: 0 }, onAccountsChanged: (list) => mirrored.push(list.map((a) => a.id)) });
    for (const h of ['one', 'two']) A.call('add', { platform: 'x', handle: h });
    await settle();
    assert.equal(A.call('rename', { id: 'x:two', label: 'Brand' }).accounts[1].label, 'Brand');
    assert.deepEqual(A.call('reorder', { ids: ['x:two', 'x:one'] }).accounts.map((a) => a.id), ['x:two', 'x:one']);
    const gone = A.call('remove', { id: 'x:two' });
    assert.equal(gone.removedId, 'x:two'); assert.deepEqual(gone.trash.map((t) => t.id), ['x:two']);
    assert.deepEqual(mirrored.at(-1), ['x:one']);
    const back = A.call('restore', { id: 'x:two' });
    assert.deepEqual(back.accounts.map((a) => [a.id, a.label]), [['x:two', 'Brand'], ['x:one', '']]);
    assert.deepEqual(mirrored.at(-1), ['x:two', 'x:one']);
    assert.equal(A.call('history', { id: 'x:one' }).ok, true); assert.equal(A.call('history', { id: 'nope' }).ok, false);
    A.updater.stop();
  } finally { done(dir); }
});

test('older history for an account is merged in before its read (Studio IQ snapshots)', async () => {
  const dir = tmp();
  try {
    const A = createAccounts({ dataDir: dir, keys: createKeyVault({ file: path.join(dir, 'k.bin'), crypto: fakeCrypto() }), fetchImpl: async () => { throw new Error('blocked'); }, pause: async () => {}, now: () => Date.parse('2026-12-19T12:00:00Z'),
      extraReadings: async (a) => (a.platform === 'youtube' ? [{ at: '2026-12-10T12:00:00Z', followers: 810, source: 'Studio IQ snapshot' }, { at: '2026-12-18T12:00:00Z', followers: 813, source: 'Studio IQ snapshot' }, { at: 'bad', followers: 1 }] : []) });
    A.call('add', { platform: 'youtube', handle: 'SampleMaker' });
    await settle();
    const a = A.call('list').accounts[0];
    assert.deepEqual([a.followers, a.source, a.status, a.readings], [813, 'Studio IQ snapshot', 'could_not_read', 2]);
    assert.deepEqual(a.change.week, { delta: 3, since: '2026-12-10T12:00:00.000Z', full: true });
    A.updater.stop();
  } finally { done(dir); }
});

test('the IPC handler: gated by the lock, errors come back as plain replies', async () => {
  const dir = tmp();
  try {
    let handler = null, locked = true;
    const A = registerAccountsIpc({ ipcMain: { handle: (ch, fn) => { assert.equal(ch, 'cc:accounts'); handler = fn; } }, isLocked: () => locked, lockedReply: () => ({ ok: false, locked: true }), dataDir: dir, keys: createKeyVault({ file: path.join(dir, 'k.bin'), crypto: fakeCrypto() }), fetchImpl: net([]).impl });
    assert.deepEqual(await handler(null, 'list'), { ok: false, locked: true });
    locked = false;
    assert.equal((await handler(null, 'list')).ok, true);
    assert.equal((await handler(null, 'platforms')).platforms.length, 9);
    assert.equal((await handler(null, 'constructor')).ok, false);
    A.updater.stop();
  } finally { done(dir); }
});

test('a token goes when its account goes: kept a day for Undo, then deleted from the key file', async () => {
  const dir = tmp();
  try {
    let t = Date.parse('2026-12-19T12:00:00Z');
    const n = net([['graph.instagram.com', { body: fx('instagram-api-me.json') }]]);
    const file = path.join(dir, 'k.bin');
    const keys = createKeyVault({ file, crypto: fakeCrypto() });
    const opts = { dataDir: dir, keys, fetchImpl: n.impl, now: () => t, updaterOptions: { manualCooldownMs: 0, gapMs: 0 } };
    const A = createAccounts(opts);
    A.call('add', { platform: 'instagram', handle: 'examplemaker' }); A.call('add', { platform: 'x', handle: 'examplemaker' });
    A.call('setKey', { id: 'instagram:examplemaker', key: KEY }); A.call('setKey', { platform: 'x', key: KEY + 'x' });
    await settle();
    A.call('remove', { id: 'instagram:examplemaker' }); A.call('remove', { id: 'x:examplemaker' });
    assert.equal(keys.has('account:instagram:examplemaker'), true, 'still there, so Undo brings the account back working');
    A.call('restore', { id: 'instagram:examplemaker' }); await settle();
    assert.equal(A.call('list').accounts.find((a) => a.id === 'instagram:examplemaker').hasKey, true);
    A.call('remove', { id: 'instagram:examplemaker' });
    A.updater.stop();
    // The next day, at the next start: the removed account's token is gone. A platform key is the user's to remove.
    t += 25 * 3600000;
    const B = createAccounts(opts);
    assert.equal(keys.has('account:instagram:examplemaker'), false);
    assert.deepEqual(keys.scopes(), ['platform:x']);
    assert.ok(fs.existsSync(file));
    B.updater.stop();
  } finally { done(dir); }
});

test('offline is said only while it is true: the list stops saying it as soon as the connection is back', async () => {
  const dir = tmp();
  try {
    let online = false;
    const n = net([['public.api.bsky.app', { body: fx('bluesky-profile.json') }]]);
    const A = createAccounts({ dataDir: dir, keys: createKeyVault({ file: path.join(dir, 'k.bin'), crypto: fakeCrypto() }), fetchImpl: n.impl, isOnline: () => online, updaterOptions: { manualCooldownMs: 0, gapMs: 0 } });
    A.call('add', { platform: 'bluesky', handle: 'examplemaker.bsky.social' }); await settle();
    assert.equal(n.calls.length, 0, 'nothing is asked while offline');
    assert.equal(A.call('list').offline, true);
    assert.equal(A.call('list').accounts[0].status, 'waiting', 'offline is not a failed read');
    online = true;
    assert.equal(A.call('list').offline, false, 'before the updater has even looked again');
    A.updater.stop();
  } finally { done(dir); }
});
