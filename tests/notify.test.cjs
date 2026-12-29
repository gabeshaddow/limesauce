'use strict';
// Phone updates (Round 4A, upgrade 10): quiet hours in Los Angeles time, batching, rate limits, per-type off,
// the one-line messages, and that no token reaches the renderer.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const N = require('../notify-core.cjs');

// Made-up channel IDs. The app ships with none.
const CH = { builds: '100000000000000001', alerts: '100000000000000002' };
const SAVED = { tz: 'America/Los_Angeles', channels: { done: CH.builds, failed: CH.alerts, needs: CH.alerts } };
const seed = (dir, settings = SAVED) => fs.writeFileSync(path.join(dir, 'notify.json'), JSON.stringify({ settings }));
const FINISHED = 'the channel for Finished updates', PROBLEMS = 'the channel for Failed and Needs you updates';

// 2026-10-25 is PDT (UTC-7): 15:00 UTC = 08:00 LA, 10:00 UTC = 03:00 LA.
const LA = (h, m = 0) => Date.parse(`2026-10-25T${String((h + 7) % 24).padStart(2, '0')}:${String(m).padStart(2, '0')}:00Z`) + (h + 7 >= 24 ? 0 : 0);

test('quiet hours follow the saved time zone, 00:00 to 08:00 by default, across midnight too', () => {
  const tz = 'America/Los_Angeles'; const s = N.cleanSettings({ tz });
  assert.equal(N.cleanSettings({}).tz, Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
  assert.equal(N.inQuiet(LA(3), s), true);
  assert.equal(N.inQuiet(LA(7, 59), s), true);
  assert.equal(N.inQuiet(LA(8, 0), s), false);
  assert.equal(N.inQuiet(LA(13), s), false);
  const night = N.cleanSettings({ tz, quietStart: '22:00', quietEnd: '07:00' });
  assert.equal(N.inQuiet(LA(23), night), true); assert.equal(N.inQuiet(LA(6), night), true); assert.equal(N.inQuiet(LA(12), night), false);
  assert.equal(N.inQuiet(LA(3), N.cleanSettings({ tz, quietStart: '05:00', quietEnd: '05:00' })), false, 'same start and end = off');
  assert.equal(N.cleanSettings({ quietStart: '25:00' }).quietStart, '00:00');
});

test('one plain line per job: ready with the length, failed with the reason; chatty kinds stay quiet', () => {
  const done = { id: 'j1', kind: 'recipe:fireplace-video', title: 'Fireplace video: Night Lights', status: 'done', createdAt: '2026-10-25T10:00:00Z', updatedAt: '2026-10-25T10:20:00Z', result: { review: { items: [{ file: 'C:/x/night.mp4' }] } } };
  const u = N.updateForJob(done, N.DEFAULTS, { duration: 600 });
  assert.equal(u.line, 'Fireplace video ready: Night Lights, 10 min. Open in LimeSauce');
  assert.equal(u.media, 'C:/x/night.mp4'); assert.equal(u.type, 'done');
  const bad = N.updateForJob({ ...done, id: 'j2', status: 'error', error: 'ComfyUI stayed busy\nfor 45 min' }, N.DEFAULTS);
  assert.equal(bad.line, 'Fireplace video failed: Night Lights (ComfyUI stayed busy for 45 min). Open in LimeSauce');
  assert.equal(N.updateForJob({ ...done, kind: 'post' }, N.DEFAULTS), null);
  assert.equal(N.updateForJob({ ...done, updatedAt: '2026-10-25T10:00:05Z' }, N.DEFAULTS), null, 'a 5 s job does not ping');
  assert.equal(N.updateForOffer({ id: 'of1', title: 'Post the winner to the main feed: "Clip"' }).line, 'Needs you: Post the winner to the main feed: "Clip". Open in LimeSauce');
  assert.equal(N.mediaOf({ result: { a: { b: ['C:/out/render.png'] } } }), 'C:/out/render.png');
});

function harness(t0) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notify-')); seed(dir);
  const sent = []; let now = t0;
  const thumbFile = path.join(dir, 't.jpg'); fs.writeFileSync(thumbFile, 'x');
  const n = N.createNotifier({ dataDir: dir, now: () => now, send: async (m) => { sent.push(m); return { ok: true, messageId: 'm' + sent.length }; }, thumb: async () => thumbFile });
  return { n, sent, dir, thumbFile, at: (ms) => { now = ms; } };
}

test('quiet hours hold updates, then one batched message goes out with one thumbnail', async () => {
  const h = harness(LA(3));
  const media = path.join(h.dir, 'v.mp4'); fs.writeFileSync(media, 'x');
  h.n.push({ type: 'done', key: 'a', line: 'Clips ready: A, 30 s. Open in LimeSauce', media });
  h.n.push({ type: 'done', key: 'b', line: 'Fireplace video ready: Night Lights, 10 min. Open in LimeSauce' });
  h.n.push({ type: 'done', key: 'a', line: 'dup' });
  h.at(LA(5)); let r = await h.n.flush();
  assert.equal(r.quiet, true); assert.equal(h.sent.length, 0); assert.equal(r.held, 2);
  h.at(LA(8, 1)); r = await h.n.flush();
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0].text, '2 updates: Clips ready: A, 30 s; Fireplace video ready: Night Lights, 10 min. Open in LimeSauce');
  assert.equal(h.sent[0].media, h.thumbFile); assert.equal(h.sent[0].channel, CH.builds);
  assert.equal(h.n.status().pending.length, 0);
});

test('rate limit: one message per channel per gap, a batch window, an hourly cap; failures go to their own channel', async () => {
  const h = harness(LA(12));
  h.n.push({ type: 'done', key: 'a', line: 'A ready. Open in LimeSauce' });
  assert.equal((await h.n.flush()).sent, 0, 'waits for the batch window');
  h.at(LA(12, 1) + 1000); await h.n.flush(); assert.equal(h.sent.length, 1);
  h.n.push({ type: 'done', key: 'b', line: 'B ready. Open in LimeSauce' });
  h.at(LA(12, 2) + 30000); await h.n.flush(); assert.equal(h.sent.length, 1, 'inside the 2 min gap');
  h.n.push({ type: 'failed', key: 'c', line: 'C failed: x. Open in LimeSauce' });
  h.at(LA(12, 4)); await h.n.flush();
  assert.equal(h.sent.length, 3); assert.deepEqual(h.sent.slice(1).map((m) => m.channel).sort(), [CH.alerts, CH.builds].sort());
  h.n.setSettings({ maxPerHour: 1 });
  h.n.push({ type: 'done', key: 'd', line: 'D ready. Open in LimeSauce' });
  h.at(LA(12, 30)); await h.n.flush(); assert.equal(h.sent.length, 3, 'hourly cap reached for Finished');
});

test('a type turned off is dropped; all off sends nothing; settings are clamped', async () => {
  const h = harness(LA(12));
  h.n.setSettings({ types: { needs: false } });
  assert.equal(h.n.push({ type: 'needs', key: 'x', line: 'Needs you: y' }).off, true);
  h.n.setSettings({ enabled: false });
  assert.equal(h.n.push({ type: 'done', key: 'z', line: 'Z' }).off, true);
  const s = h.n.setSettings({ minGapSec: 1, channels: { done: 'not-a-channel' } }).settings;
  assert.equal(s.minGapSec, 30); assert.equal(s.channels.done, CH.builds); assert.equal(s.types.done, true); assert.equal(s.types.needs, false);
});

test('watchJobs: only jobs that finish after the start ping (silent baseline)', async () => {
  const h = harness(LA(12));
  let fns = []; let jobs = [{ id: 'old', kind: 'recipe:raw-to-edit', title: 'Raw video to finished edit: a', status: 'done', createdAt: '2026-10-25T01:00:00Z', updatedAt: '2026-10-25T01:05:00Z' }, { id: 'j', kind: 'recipe:variants', title: '10 versions, keep the winner: clip', status: 'running', createdAt: '2026-10-25T01:00:00Z', updatedAt: '2026-10-25T01:01:00Z' }];
  const core = { list: () => jobs, onChange: (fn) => { fns.push(fn); return () => {}; } };
  h.n.watchJobs(core);
  jobs = [jobs[0], { ...jobs[1], status: 'done', updatedAt: '2026-10-25T01:09:00Z' }];
  for (const f of fns) f(jobs);
  await new Promise((r) => setTimeout(r, 20));
  const p = h.n.status().pending;
  assert.equal(p.length, 1); assert.equal(p[0].line, '10 versions, keep the winner ready: clip. Open in LimeSauce');
});

test('no Discord token or webhook in the renderer or the app code; only notify-core runs hermes send', () => {
  const root = path.join(__dirname, '..');
  const walk = (d, out = []) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (['node_modules', 'dist', '.git'].includes(e.name)) continue; const f = path.join(d, e.name); if (e.isDirectory()) walk(f, out); else if (/\.(tsx?|cjs|js)$/.test(e.name)) out.push(f); } return out; };
  for (const f of walk(path.join(root, 'renderer2', 'src'))) {
    const s = fs.readFileSync(f, 'utf8');
    assert.ok(!/DISCORD_(BOT_)?TOKEN|discord(app)?\.com\/api\/webhooks|hermes send/i.test(s), f);
  }
  const callers = fs.readdirSync(root).filter((f) => /\.(cjs|js)$/.test(f)).filter((f) => /\['send', '--to'/.test(fs.readFileSync(path.join(root, f), 'utf8')));
  assert.deepEqual(callers, ['notify-core.cjs']);
});

test('watchOffers: a new Needs me card pings, ideas the app found itself (breakouts, new songs) do not', () => {
  const h = harness(LA(12));
  let offers = [{ id: 'o0', type: 'agent.request', title: 'old' }]; const fns = [];
  const bus = { list: () => offers, onChange: (fn) => { fns.push(fn); return () => {}; } };
  h.n.watchOffers(bus);
  offers = [...offers, { id: 'o1', type: 'outlier.found', title: 'Faceless Short from x' }, { id: 'o2', type: 'variants.winner', title: 'Post the winner to the main feed: "Clip"' }];
  for (const f of fns) f();
  const p = h.n.status().pending;
  assert.deepEqual(p.map((x) => x.offerId), ['o2']); assert.equal(p[0].type, 'needs');
});

// ---- failures (fake sender only: nothing here ever reaches Hermes or Discord) ----
const NO_ACCESS = 'Discord API error (403): {"message": "Missing Access", "code": 50001}';
const MIN = 60e3;
function failing(t0, reply = { ok: false, error: 'Discord API error (503): upstream' }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notify-')); seed(dir); const calls = [];
  const st = { now: t0, reply };
  const open = () => N.createNotifier({ dataDir: dir, now: () => st.now, send: async (m) => { calls.push({ ...m, at: st.now }); return typeof st.reply === 'function' ? st.reply(m) : st.reply; } });
  /** The app's own timer: a flush every 30 s for some minutes. */
  const run = async (n, minutes) => { for (const end = st.now + minutes * MIN; st.now < end; st.now += 30e3) await n.flush(); };
  return { dir, calls, st, open, run };
}
const up = (key, type = 'done') => ({ type, key, line: `${key} ready. Open in LimeSauce` });

test('failed sends back off to once an hour instead of every 30 s, across a restart', async () => {
  const h = failing(LA(9)); const n = h.open(); n.setSettings({ minGapSec: 30 });
  n.push(up('a')); await h.run(n, 10);
  const gaps = () => h.calls.slice(1).map((c, i) => Math.round((c.at - h.calls[i].at) / MIN));
  assert.deepEqual(gaps(), [1, 5]);
  await h.run(h.open(), 125);
  assert.deepEqual(gaps(), [1, 5, 60, 60]);
  h.st.reply = { ok: true }; await h.run(h.open(), 61);
  assert.equal(h.open().status().pending.length, 0); assert.equal(h.open().status().trouble, null, 'a success clears it');
});

test('failed sends count toward the gap and the hourly limit', async () => {
  const h = failing(LA(9)); const n = h.open(); n.setSettings({ minGapSec: 600, maxPerHour: 2 });
  n.push(up('a')); await h.run(n, 10); assert.equal(h.calls.length, 1, 'the 10 min gap holds after a failure');
  await h.run(n, 45); assert.equal(h.calls.length, 2);
  // A click is never held back, but it uses up the hour like any other try.
  h.st.reply = { ok: true }; await n.flush({ force: true }); n.push(up('b')); await h.run(n, 11); assert.equal(h.calls.length, 3, 'hourly limit reached');
});

test('a sender that throws is recorded and backs off too', async () => {
  const h = failing(LA(9), () => { throw new Error('spawn failed'); }); const n = h.open();
  n.push(up('a')); await h.run(n, 4);
  assert.equal(h.calls.length, 2); assert.equal(n.status().sent[0].error, 'spawn failed');
});

test('no access pauses that channel only, survives a restart, and Try again or a settings change lifts it', async () => {
  const h = failing(LA(9), (m) => (m.channel === CH.alerts ? { ok: false, error: NO_ACCESS } : { ok: true })); let n = h.open();
  n.push(up('a', 'failed')); await h.run(n, 5); assert.equal(h.calls.length, 1);
  n = h.open(); await h.run(n, 300); assert.equal(h.calls.length, 1, 'still paused after a restart');
  const t = n.status().trouble;
  assert.equal(t.paused, true); assert.equal(t.text, `Discord does not let the bot post in ${PROBLEMS}.`);
  assert.ok(t.how.includes(`Edit Channel on ${PROBLEMS}`)); assert.match(t.how, /View Channel, Send Messages/);
  n.push(up('b')); await h.run(n, 3); assert.equal(h.calls.at(-1).channel, CH.builds, 'the other channel keeps working');
  await n.flush({ force: true }); assert.equal(h.calls.length, 2, 'a test click does not lift the pause');
  n.setSettings({ minGapSec: 120 }); await h.run(n, 5); assert.equal(h.calls.length, 2, 'saving the same settings changes nothing');
  n.setSettings({ quietEnd: '07:30' }); await h.run(n, 5); assert.equal(h.calls.length, 3, 'a real change tries once, then pauses again');
  h.st.reply = { ok: true }; const r = await n.retry();
  assert.equal(r.sent, 1); assert.equal(h.calls.length, 4); assert.equal(n.status().trouble, null); assert.equal(n.status().pending.length, 0);
});

test('Try again with nothing waiting sends one check line, and does not keep it when it fails', async () => {
  const h = failing(LA(9), { ok: false, error: NO_ACCESS }); const n = h.open();
  n.push(up('a')); await h.run(n, 3); h.st.now += 25 * 3600e3;
  await n.retry(); assert.equal(h.calls.length, 2); assert.match(h.calls[1].text, /reach this channel again/);
  assert.equal(n.status().pending.length, 0); assert.equal(n.status().trouble.paused, true);
  h.st.reply = { ok: true }; await n.retry(); assert.equal(n.status().trouble, null);
});

test('updates older than 24 hours are dropped and recorded; a backlog goes out 5 at a time, one message per gap', async () => {
  const h = failing(LA(9), { ok: true }); let n = h.open();
  const at = (ms) => new Date(ms).toISOString();
  fs.writeFileSync(n.file, JSON.stringify({ settings: SAVED, pending: [
    ...['old1', 'old2'].map((k) => ({ ...up(k), at: at(LA(9) - 25 * 3600e3) })), ...Array.from({ length: 12 }, (_, i) => ({ ...up('n' + i), at: at(LA(9) - 3600e3) })),
  ], sent: [] }));
  await h.run(n, 1);
  assert.equal(h.calls.length, 1); assert.match(h.calls[0].text, /^5 updates: n0/);
  assert.deepEqual(n.status().dropped.map((d) => [d.key, d.reason]), [['old2', 'older than 24 hours'], ['old1', 'older than 24 hours']]);
  await h.run(n, 10); assert.equal(h.calls.length, 3); assert.equal(n.status().pending.length, 0);
  assert.ok(h.calls[1].at - h.calls[0].at >= 2 * MIN);
});

test('when notify.json cannot be saved nothing is sent, instead of the same message every 30 s', async () => {
  const h = failing(LA(9), { ok: true }); const n = h.open(); n.push(up('a'));
  fs.mkdirSync(n.file + '.tmp');
  for (let i = 0; i < 40; i++) { h.st.now += 30e3; await n.flush().catch(() => {}); }
  assert.equal(h.calls.length, 0);
  fs.rmdirSync(n.file + '.tmp'); await h.run(n, 5); assert.equal(h.calls.length, 1); assert.equal(n.status().pending.length, 0);
});

test('the app closing in the middle of a send does not start it again at once', async () => {
  const h = failing(LA(9), () => new Promise(() => {})); const n = h.open(); n.push(up('a'));
  h.st.now += MIN; n.flush(); await new Promise((r) => setTimeout(r, 20)); assert.equal(h.calls.length, 1);
  h.st.reply = { ok: true }; const n2 = h.open(); h.st.now += 30e3; await n2.flush(); assert.equal(h.calls.length, 1);
  await h.run(n2, 2); assert.equal(h.calls.length, 2); assert.equal(n2.status().pending.length, 0);
});

test('the notice names only the paused channel when the other one just failed once', async () => {
  const h = failing(LA(9), (m) => ({ ok: false, error: m.channel === CH.alerts ? NO_ACCESS : 'Discord API error (503): upstream' })); const n = h.open();
  n.push(up('a', 'failed')); n.push(up('b')); await h.run(n, 2);
  const t = n.status().trouble; assert.deepEqual(t.channels.slice().sort(), [PROBLEMS, FINISHED]); assert.deepEqual(t.pausedIn, [PROBLEMS]);
});

test('quiet hours still hold retries', async () => {
  const h = failing(LA(3)); const n = h.open(); n.push(up('a')); await h.run(n, 120); assert.equal(h.calls.length, 0);
});

/** A stand-in for hermes.exe: answers from a list and writes down what it was asked. */
function fakeHermes(answers) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-fake-')); const media = path.join(dir, 't.jpg'); fs.writeFileSync(media, 'x');
  const cp = require('node:child_process'); const real = cp.execFile; const bodies = [];
  cp.execFile = (_bin, args, _o, cb) => { bodies.push(args.at(-1)); const a = answers.shift(); setImmediate(() => cb(a.success ? null : new Error('exit 1'), JSON.stringify(a), '')); };
  return { media, bodies, send: N.hermesSender({ bin: 'fake' }), done: () => { cp.execFile = real; } };
}
const lostUpload = (why) => ({ error: 'No deliverable text or media remained after processing', warnings: ['Failed to send media C:/x/t.jpg: ' + why] });

test('hermes sender: a refused picture upload reports what Discord said, not "No deliverable text"', async (t) => {
  const f = fakeHermes([lostUpload(NO_ACCESS)]); t.after(f.done);
  const r = await f.send({ channel: '1', text: 'hello', media: f.media });
  assert.equal(r.ok, false); assert.equal(r.error, NO_ACCESS); assert.equal(N.blockReason(r.error), 'access');
  assert.equal(f.bodies.length, 1, 'no second try when the bot cannot see the channel');
});

test('hermes sender: text goes out alone when only the picture is refused; a dropped picture is not a failed send', async (t) => {
  const f = fakeHermes([lostUpload('Discord API error (413): too large'), { success: true, message_id: 'm1' }, { success: false, partial_success: true, message_id: 'm2', error: 'Delivery incomplete: 1 requested MEDIA attachment(s) dropped' }]); t.after(f.done);
  let r = await f.send({ channel: '1', text: 'hello', media: f.media });
  assert.equal(r.ok, true); assert.equal(r.messageId, 'm1'); assert.match(r.mediaError, /413/); assert.deepEqual(f.bodies, ['hello\nMEDIA:' + f.media, 'hello']);
  r = await f.send({ channel: '1', text: 'hello', media: f.media });
  assert.equal(r.ok, true); assert.equal(f.bodies.length, 3, 'the text already arrived, so it is not sent twice');
});

test('cc:notify: a test while paused says why without sending; retry is allowed by the preload', async () => {
  const h = failing(Date.now()); let handler; const calls = [];
  N.registerNotifyIpc({ ipcMain: { handle: (_n, fn) => { handler = fn; } }, isLocked: () => false, dataDir: h.dir, autoStart: false, send: async (m) => { calls.push(m); return h.st.reply; } });
  h.st.reply = { ok: false, error: NO_ACCESS };
  let r = await handler(null, 'test'); assert.equal(r.ok, false); assert.equal(r.error, `Discord does not let the bot post in ${FINISHED}.`);
  r = await handler(null, 'test'); assert.equal(calls.length, 1); assert.match(r.error, /does not let the bot/);
  h.st.reply = { ok: true }; r = await handler(null, 'retry'); assert.equal(r.ok, true); assert.equal(calls.length, 2);
  assert.equal((await handler(null, 'status')).trouble, null);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8'), /'status', 'set', 'test', 'retry'/);
});

test('a new PC has no channel: nothing piles up, nothing is sent, and the card is told', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notify-')); const calls = []; let handler;
  assert.deepEqual(N.cleanSettings({}).channels, { done: '', failed: '', needs: '' });
  const n = N.registerNotifyIpc({ ipcMain: { handle: (_n, fn) => { handler = fn; } }, isLocked: () => false, dataDir: dir, autoStart: false, send: async (m) => { calls.push(m); return { ok: true }; } });
  const r = n.push(up('a')); assert.equal(r.off, true); assert.equal(r.noChannel, true);
  assert.equal(n.status().pending.length, 0); await n.flush({ force: true }); await n.retry();
  const st = await handler(null, 'status'); assert.equal(st.configured, false); assert.equal(typeof st.hermes, 'boolean'); assert.equal(st.trouble, null);
  assert.equal((await handler(null, 'test')).error, 'Add a channel for Finished first.');
  assert.equal(calls.length, 0);
  n.setSettings({ channels: { done: CH.builds } }); assert.equal((await handler(null, 'status')).configured, true);
});

test('a saved notify.json keeps its own channels and sends to them; an update for a cleared channel is dropped', async () => {
  const h = harness(LA(12)); const three = { done: CH.builds, failed: CH.alerts, needs: '100000000000000003' };
  seed(h.dir, { ...SAVED, channels: three });
  assert.deepEqual(h.n.settings().channels, three);
  h.n.push(up('a')); h.n.push(up('b', 'failed')); h.n.push(up('c', 'needs')); await h.n.flush({ force: true });
  assert.deepEqual(h.sent.map((m) => m.channel).sort(), Object.values(three).sort());
  h.n.push(up('d')); assert.equal(h.n.setSettings({ channels: { done: '' } }).settings.channels.done, '');
  await h.n.flush({ force: true }); assert.equal(h.sent.length, 3); assert.equal(h.n.status().dropped[0].reason, 'no channel set');
  assert.equal(h.n.setSettings({ channels: { failed: 'abc' } }).settings.channels.failed, CH.alerts);
});

test('hermes sender: without a channel nothing starts', async (t) => {
  const f = fakeHermes([]); t.after(f.done);
  assert.deepEqual(await f.send({ channel: '', text: 'hello' }), { ok: false, error: 'No Discord channel is set.' }); assert.equal(f.bodies.length, 0);
});

test('alertsChannel: Failed first, then Needs you, nothing when updates are off', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notify-')); const of = (s) => { seed(dir, s); return N.alertsChannel(dir); };
  assert.equal(N.alertsChannel(dir), ''); assert.equal(N.lastSent(dir), null);
  assert.equal(of({ channels: { failed: CH.alerts, needs: CH.builds } }), CH.alerts);
  assert.equal(of({ channels: { needs: CH.builds } }), CH.builds);
  assert.equal(of({ enabled: false, channels: { failed: CH.alerts } }), '');
});
