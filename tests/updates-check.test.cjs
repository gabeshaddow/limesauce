'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createUpdatesCheck, parseVersion, newer, releasePlace, readRelease } = require('../updates-check.cjs');

test('parseVersion reads each tool\'s own output', () => {
  assert.equal(parseVersion('2025.10.22\n'), '2025.10.22');
  assert.equal(parseVersion('1.29.7'), '1.29.7');
  assert.equal(parseVersion('ffmpeg version 9.0.1-essentials_build Copyright'), '9.0.1');
  assert.equal(parseVersion(''), null);
});

test('newer compares numerically', () => {
  assert.equal(newer('2025.10.22', '2025.10.2'), true);
  assert.equal(newer('v1.29.7', '1.29.7'), false);
  assert.equal(newer('1.30.0', '1.29.9'), true);
  assert.equal(newer('nightly', '1.0'), false);
});

test('check: local and latest per tool, missing tools reported honestly, cached', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'upd-'));
  const yt = path.join(d, 'yt-dlp.exe'); fs.writeFileSync(yt, 'x');
  let fetches = 0;
  const u = createUpdatesCheck({
    bins: { 'yt-dlp': yt, 'gallery-dl': path.join(d, 'none.exe'), ffmpeg: null }, appVersion: '3.0.0',
    run: async () => '2025.10.2', fetchImpl: async (url) => { fetches++; return { ok: true, json: async () => ({ tag_name: url.includes('yt-dlp') ? '2025.10.22' : 'v1.30.0' }) }; },
  });
  const r = await u.check();
  const y = r.tools.find(t => t.id === 'yt-dlp'), g = r.tools.find(t => t.id === 'gallery-dl');
  assert.equal(y.local, '2025.10.2'); assert.equal(y.latest, '2025.10.22'); assert.equal(y.behind, true); assert.equal(y.canUpdate, true);
  assert.equal(g.present, false); assert.equal(g.local, null); assert.equal(g.behind, false);
  assert.equal(r.app.version, '3.0.0');
  const n = fetches; await u.check(); assert.equal(fetches, n);
});

test('newer knows test versions: they come before the finished one', () => {
  const up = ['0.3.0', '0.4.0-alpha', '0.4.0-beta', '0.4.0-beta.2', '0.4.0-beta.10', '0.4.0', '0.4.1', '0.10.0'];
  for (let i = 0; i < up.length; i++) for (let k = 0; k < up.length; k++) assert.equal(newer('v' + up[i], up[k]), i > k, up[i] + ' over ' + up[k]);
  assert.equal(newer('v0.3.0+build5', '0.3.0'), false);
  assert.equal(newer('v0.4', '0.4.0'), false);
  for (const odd of ['', null, 'latest', 'v', '1.x', '<b>9</b>']) assert.equal(newer(odd, '0.3.0'), false, String(odd));
});

const asked = [];
const check = (release, reply, appVersion = '0.3.0') => { asked.length = 0; return createUpdatesCheck({ bins: {}, appVersion, release, run: async () => null, fetchImpl: async (url) => { asked.push(url); return /limesauce/.test(url) ? reply() : { ok: false, status: 404 }; } }).check(); };
const HERE = { owner: 'someone', repo: 'limesauce' };

test('no release page yet: LimeSauce is never looked up and nothing is said about it', async () => {
  const shipped = readRelease(); // the file that ships
  assert.equal(typeof shipped.owner, 'string'); assert.equal(typeof shipped.repo, 'string');
  for (const r of [{ owner: '', repo: '' }, { owner: 'someone', repo: '' }, null, { owner: 'a/b', repo: 'x' }, { owner: 'a', repo: '..' }, { owner: 'evil.com', repo: 'x?y' }]) {
    assert.equal(releasePlace(r), null);
    const { app } = await check(r, () => { throw new Error('asked'); });
    assert.deepEqual(app, { name: 'LimeSauce', version: '0.3.0' });
    assert.ok(!asked.some((u) => /limesauce/.test(u)));
  }
});

test('a new LimeSauce is reported with the fixed page, whatever the answer says', async () => {
  const { app } = await check(HERE, () => ({ ok: true, json: async () => ({ tag_name: 'v0.4.0-beta', html_url: 'https://bad.example/x', assets: [{ browser_download_url: 'https://bad.example/x.exe' }] }) }));
  assert.deepEqual(app, { name: 'LimeSauce', version: '0.3.0', latest: '0.4.0-beta', behind: true, page: 'https://github.com/someone/limesauce/releases' });
  assert.deepEqual(asked.filter((u) => /limesauce/.test(u)), ['https://api.github.com/repos/someone/limesauce/releases/latest']);
  assert.equal((await check(HERE, () => ({ ok: true, json: async () => ({ tag_name: 'v0.3.0' }) }))).app.behind, false);
});

test('no release yet, offline or an odd answer: quiet', async () => {
  for (const reply of [() => ({ ok: false, status: 404 }), () => { throw new Error('offline'); }, () => ({ ok: true, json: async () => ({ tag_name: 'nightly' }) }), () => ({ ok: true, json: async () => null })]) {
    const { app } = await check(HERE, reply);
    assert.equal(app.latest, null); assert.equal(app.behind, false);
  }
});
