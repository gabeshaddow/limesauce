'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createXportBridge, utmLink, livePromo, freeToolUrl, xportHostOk, DISMISS_MS } = require('../xport-bridge.cjs');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'xport-'));
const res = (body, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => body });

test('utmLink tags every link and keeps https only', () => {
  const u = new URL(utmLink('stems', 'https://xportstudio.com/download'));
  assert.equal(u.searchParams.get('utm_source'), 'limesauce');
  assert.equal(u.searchParams.get('utm_medium'), 'app');
  assert.equal(u.searchParams.get('utm_campaign'), 'music_tab');
  assert.equal(u.searchParams.get('utm_content'), 'stems');
  assert.equal(new URL(utmLink('x', 'javascript:alert(1)')).origin, 'https://xportstudio.com');
  assert.equal(new URL(utmLink('x', 'http://evil.test')).origin, 'https://xportstudio.com');
});

test('placeholder promo never shows; a filled one does until it expires', () => {
  assert.equal(livePromo({ enabled: false, code: 'A', percent: 20 }), null);
  assert.equal(livePromo({ enabled: true, code: null, percent: null }), null);
  assert.equal(livePromo({ enabled: true, code: 'A', percent: 0 }), null);
  const p = livePromo({ enabled: true, code: ' LIME ', percent: 20, expires: '2030-01-01' }, Date.parse('2029-01-01'));
  assert.equal(p.code, 'LIME'); assert.equal(p.percent, 20);
  assert.equal(livePromo({ enabled: true, code: 'A', percent: 20, expires: '2020-01-01' }), null);
  const amt = livePromo({ enabled: true, code: 'YZ0DK4NQ', amountOff: 15, percent: null });
  assert.equal(amt.amountOff, 15); assert.equal(amt.percent, null);
  assert.equal(livePromo({ enabled: true, code: 'A', amountOff: -5 }), null);
});

test('status reads health and entitlement; down engine reports not running', async () => {
  const d = tmp();
  const fetchImpl = async (u) => u.endsWith('/health') ? res({ version: '2.1.0' }) : res({ licensed: true, tier: 'pro', trial_active: false, trial_days_remaining: 0, pro_checkout: 'https://x/c' });
  const b = createXportBridge({ configFile: path.join(d, 'c.json'), stateFile: path.join(d, 's.json'), fetchImpl });
  const s = await b.status();
  assert.equal(s.running, true); assert.equal(s.licensed, true); assert.equal(s.tier, 'pro'); assert.equal(s.version, '2.1.0');
  const down = createXportBridge({ configFile: '', stateFile: path.join(d, 's.json'), fetchImpl: async () => { throw new Error('ECONNREFUSED'); } });
  assert.deepEqual(await down.status(), { running: false });
});

test('remote promo wins when it answers, local file is the fallback', async () => {
  const d = tmp(); const cf = path.join(d, 'c.json');
  fs.writeFileSync(cf, JSON.stringify({ enabled: false, remoteUrl: 'https://xportstudio.com/promo.json', prices: { pro: 79 } }));
  const on = createXportBridge({ configFile: cf, stateFile: path.join(d, 's.json'), fetchImpl: async () => res({ enabled: true, code: 'LS', percent: 15 }) });
  const r = await on.promo();
  assert.equal(r.source, 'remote'); assert.equal(r.promo.code, 'LS'); assert.equal(r.prices.pro, 79);
  const off = createXportBridge({ configFile: cf, stateFile: path.join(d, 's2.json'), fetchImpl: async () => { throw new Error('offline'); } });
  const l = await off.promo();
  assert.equal(l.source, 'local'); assert.equal(l.promo, null);
});

test('counters and 30-day dismissals stay local', () => {
  const d = tmp(); let t = 1000;
  const b = createXportBridge({ configFile: '', stateFile: path.join(d, 's.json'), now: () => t });
  b.track('view', 'promo'); b.track('view', 'promo'); b.track('click', 'promo');
  assert.equal(b.counts().promo.view, 2); assert.equal(b.counts().promo.click, 1);
  assert.throws(() => b.track('buy', 'promo'));
  b.dismiss('promo');
  assert.deepEqual(b.dismissed(), ['promo']);
  t += DISMISS_MS + 1;
  assert.deepEqual(b.dismissed(), []);
});

test('runTool: stems job polls to complete and returns each stem; cancel calls Xport cancel', async () => {
  const d = tmp(); const src = path.join(d, 'song.wav'); fs.writeFileSync(src, 'x');
  const calls = []; let polls = 0;
  const fetchImpl = async (u, init = {}) => {
    calls.push((init.method || 'GET') + ' ' + u.replace('http://127.0.0.1:7741', ''));
    if (u.endsWith('/stems/split')) return res({ job_id: 'j1', status: 'pending' });
    if (u.includes('/stems/status/')) return res(polls++ < 1 ? { status: 'processing', progress: 0.5 } : { status: 'complete', progress: 1, output_paths: { vocals: 'C:/x/vocals.wav', drums: 'C:/x/drums.wav' } });
    if (u.includes('/stems/cancel/')) return res({});
    throw new Error('unexpected ' + u);
  };
  const b = createXportBridge({ configFile: '', stateFile: path.join(d, 's.json'), fetchImpl });
  const prog = [];
  const r = await b.runTool('stems', src, {}, { pollMs: 1, onProgress: p => prog.push(p) });
  assert.deepEqual(r.files.map(f => f.name), ['vocals', 'drums']);
  assert.deepEqual(prog, [0.5, 1]);
  polls = -100;
  await assert.rejects(b.runTool('stems', src, {}, { pollMs: 1, isCancelled: () => true }), /Cancelled/);
  assert.ok(calls.some(c => c === 'POST /stems/cancel/j1'));
});

test('runTool: key/BPM, convert and trim map Xport replies; bad input refused', async () => {
  const d = tmp(); const src = path.join(d, 'song.wav'); fs.writeFileSync(src, 'x');
  const bodies = {};
  const fetchImpl = async (u, init = {}) => {
    const p = u.replace('http://127.0.0.1:7741', ''); bodies[p] = init.body ? JSON.parse(init.body) : null;
    if (p === '/analysis/analyze') return res({ key: 'A minor', bpm: 92, bpm_alt_half: 46, bpm_alt_double: 184 });
    if (p === '/convert/process') return res({ output_path: 'C:/o/song.flac' });
    if (p === '/trim/process') return res({ output_path: 'C:/o/song-trim.mp3' });
    return res({}, false);
  };
  const b = createXportBridge({ configFile: '', stateFile: path.join(d, 's.json'), fetchImpl });
  assert.equal((await b.runTool('keybpm', src)).analysis.key, 'A minor');
  assert.equal((await b.runTool('convert', src, { format: 'flac', outDir: 'C:/o' })).files[0].file, 'C:/o/song.flac');
  assert.equal(bodies['/convert/process'].output_format, 'flac');
  await b.runTool('trim', src, { start: 1, end: 3 });
  assert.equal(bodies['/trim/process'].end_sec, 3);
  await assert.rejects(b.runTool('trim', src, { start: 3, end: 1 }), /after the start/);
  await assert.rejects(b.runTool('stems', path.join(d, 'none.wav')), /Pick a file/);
});

test('engine token: sent from the session file on every engine call; a locked engine reports locked', async () => {
  const d = tmp();
  const sessionFile = path.join(d, 'engine-session.json');
  fs.writeFileSync(sessionFile, JSON.stringify({ port: 7799, token: 'tok123', pid: 1 }));
  const seen = [];
  const fetchImpl = async (u, o = {}) => { seen.push({ u, tok: (o.headers || {})['X-Xport-Token'] }); return u.endsWith('/health') ? res({ version: '2.2.0' }) : res({ licensed: false }); };
  const b = createXportBridge({ configFile: '', stateFile: path.join(d, 's.json'), sessionFile, fetchImpl });
  const s = await b.status();
  assert.equal(s.running, true); assert.equal(s.locked, false);
  assert.ok(seen.every(x => x.u.startsWith('http://127.0.0.1:7799/') && x.tok === 'tok123'));
  const r401 = { ok: false, status: 401, json: async () => ({ error: 'Missing or invalid engine token' }) };
  const locked = createXportBridge({ configFile: '', stateFile: path.join(d, 's.json'), sessionFile: path.join(d, 'none.json'), fetchImpl: async () => r401 });
  assert.deepEqual(await locked.status(), { running: true, locked: true });
  const f = path.join(d, 'a.mp3'); fs.writeFileSync(f, 'x');
  await assert.rejects(locked.runTool('keybpm', f), /locked to its own window/);
});

test('free tools: only xportstudio.com/freetools pages, UTM-tagged; the tool window loads only that site', () => {
  assert.match(freeToolUrl('stems', 'stem-splitter'), /^https:\/\/xportstudio\.com\/freetools\/stem-splitter\?utm_source=limesauce/);
  assert.match(freeToolUrl('all', '/freetools/'), /^https:\/\/xportstudio\.com\/freetools\?/);
  assert.equal(freeToolUrl('x', '../../etc'), null);
  assert.equal(freeToolUrl('x', 'https://evil.com/freetools/a'), null);
  assert.equal(xportHostOk('https://xportstudio.com/freetools/tuner'), true);
  assert.equal(xportHostOk('http://xportstudio.com/'), false);
  assert.equal(xportHostOk('https://xportstudio.com.evil.com/'), false);
});
