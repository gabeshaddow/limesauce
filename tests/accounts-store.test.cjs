// Accounts: storage. Many accounts per platform, the move from the older files without loss, undo, and
// the rule that a number on screen is always a stored reading.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createAccountStore, changeOver, totals, cleanReading } = require('../accounts-store.cjs');

const tmp = () => fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'acct-store-'));
const done = (dir) => fs.rmSync(dir, { recursive: true, force: true });
const T0 = Date.parse('2026-12-19T12:00:00Z');
const at = (days) => new Date(T0 + days * 86400000).toISOString();

test('a fresh install has no accounts, no numbers and writes no file', () => {
  const dir = tmp();
  try {
    const s = createAccountStore({ dataDir: dir, now: () => T0 });
    assert.deepEqual(s.view(), []);
    assert.deepEqual(totals(s.view()), { accounts: 0, read: 0, rounded: 0, followers: null, weekDelta: null, weekFrom: 0, oldestReadAt: null });
    assert.equal(fs.existsSync(s.file), false);
    assert.deepEqual(s.migrated(), { at: at(0), from: [], accounts: 0, readings: 0, skipped: [] });
  } finally { done(dir); }
});

test('migration: owner.json, home-accounts.json and post-accounts.json move in, and the old files are untouched', () => {
  const dir = tmp();
  try {
    const owner = { name: 'Sam', youtube: { id: '', handle: 'SampleMaker', name: 'Sample Maker TV' }, socials: [{ platform: 'Instagram', handle: 'samplemaker' }, { platform: 'Instagram', handle: 'second_page' }, { platform: 'YouTube', handle: 'SampleMaker' }, { platform: 'TikTok', handle: 'samplemaker' }, { platform: 'X', handle: 'sample_x' }] };
    const home = { version: 1, accounts: {
      'instagram-samplemaker': { history: [{ count: 100, at: at(-9), source: 'public profile' }, { count: 110, at: at(-2), source: 'public profile' }, { count: 999, at: null, source: 'user snapshot' }], error: null, attemptedAt: at(-2) },
      'youtube-samplemaker': { history: [{ count: 810, at: at(-1), source: 'Studio IQ snapshot' }, { count: 813, at: at(0), source: 'Studio IQ snapshot' }], error: 'blocked', attemptedAt: at(0) },
      'tiktok-old-handle': { history: [{ count: 55, at: at(-30), source: 'public profile' }], error: null, attemptedAt: at(-30) },
      'tiktok-samplemaker': { history: [], error: 'Not refreshed yet', attemptedAt: null },
    } };
    const post = { v: 1, accounts: [{ id: 'main', name: 'Main feed', platforms: ['instagram', 'facebook', 'bluesky'], handles: { instagram: 'samplemaker', facebook: 'samplemakerpage', bluesky: 'Needs your input: handle', linkedin: 'not a number' } }] };
    const files = { 'owner.json': JSON.stringify(owner, null, 2), 'home-accounts.json': JSON.stringify(home, null, 2), 'post-accounts.json': JSON.stringify(post, null, 1) };
    for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), text);

    const s = createAccountStore({ dataDir: dir, now: () => T0 });
    assert.deepEqual(s.list().map((a) => a.id), ['instagram:samplemaker', 'instagram:second_page', 'youtube:samplemaker', 'tiktok:samplemaker', 'x:sample_x', 'tiktok:old-handle', 'facebook:samplemakerpage'].filter((id) => id !== 'tiktok:old-handle'), 'a handle TikTok could never have is left out');
    assert.equal(s.get('youtube:samplemaker').handle, 'SampleMaker', 'the handle keeps the way it was typed');
    assert.equal(s.get('youtube:samplemaker').label, 'Sample Maker TV');
    // Every dated reading came across, in time order.
    assert.deepEqual(s.readings('instagram:samplemaker').map((r) => [r.followers, r.at, r.source]), [[100, at(-9), 'public profile'], [110, at(-2), 'public profile']]);
    assert.deepEqual(s.readings('youtube:samplemaker').map((r) => r.followers), [810, 813]);
    // The old count with no date is kept, but it is not a reading and never shows as a number.
    assert.deepEqual(s.state('instagram:samplemaker').legacy, [{ count: 999, source: 'user snapshot' }]);
    const ig = s.view().find((v) => v.id === 'instagram:samplemaker');
    assert.equal(ig.followers, 110); assert.equal(ig.lastSuccessAt, at(-2)); assert.equal(ig.status, 'fine');
    // The newest reading is two days old, so its change is named by its real date, not as "this week".
    assert.deepEqual(ig.change.week, { delta: 10, since: at(-9), full: false });
    assert.equal(ig.stale, true);
    // What could not become an account is written down, not dropped: the TikTok id with a dash and the LinkedIn text.
    assert.deepEqual(s.migrated().skipped, [{ from: 'home-accounts.json', platform: 'tiktok', handle: 'old-handle' }, { from: 'post-accounts.json', platform: 'linkedin', handle: 'not a number' }]);
    // Accounts that were never read have no number.
    for (const id of ['tiktok:samplemaker', 'x:sample_x', 'facebook:samplemakerpage', 'instagram:second_page']) { const v = s.view().find((x) => x.id === id); assert.equal(v.followers, null, id); assert.equal(v.status, 'waiting', id); }
    assert.deepEqual(s.migrated().from, ['owner.json', 'home-accounts.json', 'post-accounts.json']);
    assert.equal(s.migrated().readings, 4);
    // The old files are byte for byte what they were.
    for (const [f, text] of Object.entries(files)) assert.equal(fs.readFileSync(path.join(dir, f), 'utf8'), text, f + ' changed');
    // It runs once: a second start reads accounts.json and does not import again.
    s.remove('x:sample_x');
    const again = createAccountStore({ dataDir: dir, now: () => T0 + 1000 });
    assert.equal(again.has('x:sample_x'), false);
    assert.equal(again.migrated().at, at(0));
    assert.equal(again.list().length, 5);
  } finally { done(dir); }
});

test('migration: a typed-in number is never a reading, short forms are marked rounded, and nothing unreadable is lost', () => {
  const dir = tmp();
  try {
    fs.writeFileSync(path.join(dir, 'owner.json'), JSON.stringify({ socials: [{ platform: 'YouTube', handle: 'ab' }, { platform: 'Mastodon', handle: 'sam@example.social' }, { platform: 'Threads', handle: 'sam.makes' }, { platform: 'Twitter', handle: 'sam_x' }] }));
    fs.writeFileSync(path.join(dir, 'home-accounts.json'), JSON.stringify({ version: 1, accounts: {
      'instagram-sam': { history: [{ count: 33341, at: at(-20), source: 'user snapshot' }, { count: 33300, at: at(-3), source: 'public profile' }] },
      'youtube-samtv': { history: [{ count: 814, at: at(-5), source: 'public profile' }, { count: 1210, at: at(-4), source: 'public profile' }] },
      'tiktok-sam': { history: [{ count: 502, at: at(-4), source: 'public profile' }] },
    } }));
    const s = createAccountStore({ dataDir: dir, now: () => T0 });
    assert.deepEqual(s.list().map((a) => a.id), ['threads:sam.makes', 'x:sam_x', 'instagram:sam', 'youtube:samtv', 'tiktok:sam']);
    assert.deepEqual(s.readings('instagram:sam').map((r) => [r.followers, r.precision]), [[33300, 'rounded']], 'the typed-in 33,341 is not a reading');
    assert.deepEqual(s.state('instagram:sam').legacy, [{ count: 33341, source: 'user snapshot', at: at(-20) }]);
    assert.deepEqual(s.readings('youtube:samtv').map((r) => [r.followers, r.precision]), [[814, 'exact'], [1210, 'rounded']]);
    assert.deepEqual(s.readings('tiktok:sam').map((r) => r.precision), ['exact']);
    assert.deepEqual(s.migrated().skipped, [{ from: 'owner.json', platform: 'YouTube', handle: 'ab' }, { from: 'owner.json', platform: 'Mastodon', handle: 'sam@example.social' }]);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'accounts.json'), 'utf8')).migrated.skipped.length, 2, 'and it is on disk');
  } finally { done(dir); }
});

test('migration: old files that name only things that cannot be read still leave a record', () => {
  const dir = tmp();
  try {
    fs.writeFileSync(path.join(dir, 'owner.json'), JSON.stringify({ socials: [{ platform: 'Mastodon', handle: 'sam@example.social' }] }));
    const s = createAccountStore({ dataDir: dir, now: () => T0 });
    assert.equal(s.list().length, 0);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'accounts.json'), 'utf8')).migrated.skipped[0].handle, 'sam@example.social');
  } finally { done(dir); }
});

test('any number of accounts on one platform, each with its own history', () => {
  const dir = tmp();
  try {
    const s = createAccountStore({ dataDir: dir, now: () => T0 });
    for (let i = 0; i < 40; i++) assert.equal(s.add({ platform: 'instagram', handle: 'page_' + i }).ok, true);
    for (let i = 0; i < 25; i++) assert.equal(s.add({ platform: 'YouTube', handle: '@channel' + i }).ok, true);
    assert.equal(s.list().length, 65);
    assert.equal(s.add({ platform: 'instagram', handle: '@PAGE_3' }).ok, false, 'the same account twice is refused');
    assert.match(s.add({ platform: 'instagram', handle: 'page_3' }).error, /already in your accounts/);
    assert.equal(s.add({ platform: 'twitch', handle: 'x' }).ok, false);
    assert.equal(s.add({ platform: 'x', handle: 'bad handle!' }).ok, false);
    s.addReading('instagram:page_3', { at: at(0), followers: 7, source: 'public page' });
    const again = createAccountStore({ dataDir: dir });
    assert.equal(again.list().length, 65);
    assert.equal(again.view().find((v) => v.id === 'instagram:page_3').followers, 7);
    assert.equal(again.view().find((v) => v.id === 'instagram:page_4').followers, null);
  } finally { done(dir); }
});

test('rename, reorder, remove with undo', () => {
  const dir = tmp();
  try {
    const s = createAccountStore({ dataDir: dir, now: () => T0 });
    for (const h of ['one', 'two', 'three']) s.add({ platform: 'tiktok', handle: h });
    s.addReading('tiktok:two', { at: at(-1), followers: 20, source: 'public page' });
    s.addReading('tiktok:two', { at: at(0), followers: 25, source: 'public page' });
    assert.equal(s.rename('tiktok:two', '  Second   page \n').account.label, 'Second   page');
    s.reorder(['tiktok:three', 'tiktok:one', 'nope', 'tiktok:three']);
    assert.deepEqual(s.list().map((a) => a.handle), ['three', 'one', 'two']);
    assert.equal(s.remove('tiktok:two').ok, true);
    assert.deepEqual(s.list().map((a) => a.handle), ['three', 'one']);
    assert.deepEqual(s.readings('tiktok:two'), []);
    assert.deepEqual(s.trash().map((t) => t.id), ['tiktok:two']);
    // Undo survives a restart and brings the label, the place and every reading back.
    const again = createAccountStore({ dataDir: dir, now: () => T0 });
    assert.equal(again.restore('tiktok:two').ok, true);
    assert.deepEqual(again.list().map((a) => a.handle), ['three', 'one', 'two']);
    assert.equal(again.get('tiktok:two').label, 'Second   page');
    assert.deepEqual(again.readings('tiktok:two').map((r) => r.followers), [20, 25]);
    assert.equal(again.restore('tiktok:two').ok, false, 'nothing left to bring back');
    // Removed, then typed in again: the history comes back with it.
    again.remove('tiktok:two');
    assert.equal(again.add({ platform: 'tiktok', handle: 'two' }).ok, true);
    assert.deepEqual(again.readings('tiktok:two').map((r) => r.followers), [20, 25]);
    assert.deepEqual(again.trash(), []);
  } finally { done(dir); }
});

test('a reading is stored only when it holds a real count and a real time', () => {
  const dir = tmp();
  try {
    const s = createAccountStore({ dataDir: dir, now: () => T0 });
    s.add({ platform: 'bluesky', handle: 'someone.bsky.social' });
    const id = 'bluesky:someone.bsky.social';
    for (const bad of [{ at: at(0), followers: null }, { at: at(0), followers: -1 }, { at: at(0), followers: 12.5 }, { at: at(0), followers: 'many' }, { at: at(0), followers: NaN }, { at: 'yesterday', followers: 5 }, { followers: 5 }, null, {}, { at: at(0) }]) {
      assert.equal(s.addReading(id, bad), false, JSON.stringify(bad));
    }
    assert.equal(s.addReading('bluesky:nobody', { at: at(0), followers: 5 }), false, 'an unknown account stores nothing');
    assert.equal(s.view()[0].followers, null);
    assert.equal(s.view()[0].readings, 0);
    assert.equal(s.addReading(id, { at: at(0), followers: 0, views: 'x', likes: -3, posts: 4.2, source: 'public page' }), true, 'zero is a real count');
    assert.deepEqual(s.readings(id)[0], { at: at(0), followers: 0, views: null, likes: null, posts: null, source: 'public page', precision: 'exact' });
    assert.equal(s.addReading(id, { at: at(0), followers: 9 }), false, 'one reading per moment');
    assert.equal(cleanReading({ at: at(0), followers: '12' }).followers, 12);
  } finally { done(dir); }
});

test('views, likes and posts show only when the newest reading holds them', () => {
  const dir = tmp();
  try {
    let t = T0;
    const s = createAccountStore({ dataDir: dir, now: () => t });
    s.add({ platform: 'youtube', handle: 'somechannel' });
    s.addReading('youtube:somechannel', { at: at(-1), followers: 100, views: 5000, posts: 10, source: 'official API', precision: 'rounded' });
    s.addReading('youtube:somechannel', { at: at(0), followers: 101, source: 'public page', precision: 'rounded' });
    const v = s.view()[0];
    assert.deepEqual([v.followers, v.views, v.posts, v.source, v.precision], [101, null, null, 'public page', 'rounded']);
    assert.equal(v.stale, false);
    t = T0 + 37 * 3600000;
    assert.equal(s.view()[0].stale, true, 'older than a day and a half is marked old');
    assert.equal(s.view()[0].followers, 101, 'an old number stays, with its time');
  } finally { done(dir); }
});

test('change over a day, a week and a month comes from real readings only', () => {
  const r = (days, followers) => ({ at: at(days), followers });
  const h = [r(-40, 100), r(-31, 110), r(-8, 150), r(-7, 152), r(-2, 170), r(-1, 174), r(0, 180)];
  assert.deepEqual(changeOver(h, 1), { delta: 6, since: at(-1), full: true });
  assert.deepEqual(changeOver(h, 7), { delta: 28, since: at(-7), full: true });
  assert.deepEqual(changeOver(h, 30), { delta: 70, since: at(-31), full: true });
  // Shorter history: the oldest reading is the base and the result says it is not a full period.
  assert.deepEqual(changeOver(h.slice(4), 7), { delta: 10, since: at(-2), full: false });
  assert.equal(changeOver(h.slice(6), 7), null, 'one reading has nothing to compare with');
  assert.equal(changeOver([], 7), null);
  assert.deepEqual(changeOver([r(-1.5, 50), r(0, 40)], 1), { delta: -10, since: at(-1.5), full: true });
});

test('a gap in the readings or an old number is never called "in 7 days"', () => {
  const r = (days, followers) => ({ at: at(days), followers });
  // The app was closed for three months: the base is far older than a week, so the real date is named.
  assert.deepEqual(changeOver([r(-109, 100), r(0, 400)], 7), { delta: 300, since: at(-109), full: false });
  assert.deepEqual(changeOver([r(-3, 50), r(0, 40)], 1), { delta: -10, since: at(-3), full: false });
  assert.deepEqual(changeOver([r(-70, 10), r(0, 40)], 30), { delta: 30, since: at(-70), full: false });
  // Close is not enough: 46 days is not "30 days", 10 days is not "7 days", two days is not "a day".
  assert.equal(changeOver([r(-46, 10), r(0, 40)], 30).full, false);
  assert.equal(changeOver([r(-10, 10), r(0, 40)], 7).full, false);
  assert.equal(changeOver([r(-2, 10), r(0, 40)], 1).full, false);
  // A reading taken a little before the mark still counts: the app is not open at the same minute every day.
  assert.equal(changeOver([r(-36, 10), r(0, 40)], 30).full, true);
  assert.equal(changeOver([r(-8.5, 10), r(0, 40)], 7).full, true);
  assert.equal(changeOver([r(-1.4, 10), r(0, 40)], 1).full, true);
  // The newest reading is itself weeks old: its week is not "this week".
  const old = [r(-50, 100), r(-43, 120)];
  assert.equal(changeOver(old, 7).full, true, 'with no time given it only compares the readings');
  assert.deepEqual(changeOver(old, 7, T0), { delta: 20, since: at(-50), full: false });
  const dir = tmp();
  try {
    const s = createAccountStore({ dataDir: dir, now: () => T0 });
    s.add({ platform: 'tiktok', handle: 'gap_maker' }); s.add({ platform: 'tiktok', handle: 'old_maker' }); s.add({ platform: 'tiktok', handle: 'week_maker' });
    s.addReading('tiktok:gap_maker', r(-109, 100)); s.addReading('tiktok:gap_maker', r(0, 400));
    s.addReading('tiktok:old_maker', r(-50, 100)); s.addReading('tiktok:old_maker', r(-43, 120));
    s.addReading('tiktok:week_maker', r(-7, 10)); s.addReading('tiktok:week_maker', r(0, 15));
    const t = totals(s.view());
    assert.equal(t.weekDelta, 5, 'only the account with a real week counts towards this week');
    assert.equal(t.weekFrom, 1);
  } finally { done(dir); }
});

test('totals count only accounts that were really read', () => {
  const dir = tmp();
  try {
    const s = createAccountStore({ dataDir: dir, now: () => T0 });
    for (const h of ['a_one', 'b_two', 'c_three']) s.add({ platform: 'instagram', handle: h });
    s.addReading('instagram:a_one', { at: at(-8), followers: 100 }); s.addReading('instagram:a_one', { at: at(0), followers: 130 });
    s.addReading('instagram:b_two', { at: at(0), followers: 20 });
    assert.deepEqual(totals(s.view()), { accounts: 3, read: 2, rounded: 0, followers: 150, weekDelta: 30, weekFrom: 1, oldestReadAt: at(0) });
  } finally { done(dir); }
});

test('a "slow down" pause is kept per platform and ends by itself', () => {
  const dir = tmp();
  try {
    let t = T0;
    const s = createAccountStore({ dataDir: dir, now: () => t });
    s.add({ platform: 'tiktok', handle: 'someone' });
    s.pause('tiktok', T0 + 600000);
    assert.equal(createAccountStore({ dataDir: dir, now: () => t }).pausedUntil('tiktok'), T0 + 600000, 'the pause survives a restart');
    assert.equal(s.pausedUntil('youtube'), 0);
    s.pause('tiktok', T0 + 1000); assert.equal(s.pausedUntil('tiktok'), T0 + 600000, 'a shorter pause never cuts a longer one');
    t = T0 + 600001; assert.equal(s.pausedUntil('tiktok'), 0);
  } finally { done(dir); }
});
