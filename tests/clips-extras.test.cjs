'use strict';
// Clips extras: settings, finish plan, account templates from real records, template build.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const S = require('../clips-settings.cjs');
const X = require('../clips-extras.cjs');
const HF = require('../hyperframes-render.cjs');

test('extras settings validate and only plan a pass when an account and a piece are on', () => {
  const d = S.normalizeSettings({});
  assert.strictEqual(d.extrasAccount, ''); assert.strictEqual(S.finishPlan(d).extras, null);
  const s = S.normalizeSettings({ extrasAccount: 'samrivera', extrasIntro: false, extrasVariant: 'weird' });
  assert.deepStrictEqual(S.finishPlan(s).extras, { account: 'samrivera', intro: false, lowerThird: true, outro: true, variant: 'bold' });
  assert.strictEqual(S.normalizeSettings({ extrasAccount: '../x' }).extrasAccount, '');
  assert.strictEqual(S.finishPlan(S.normalizeSettings({ extrasAccount: 'a', extrasIntro: false, extrasLowerThird: false, extrasOutro: false })).extras, null);
});

test('account templates use real handles and skip Needs Sam; accent from the viral style', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-'));
  fs.writeFileSync(path.join(dir, 'post-accounts.json'), JSON.stringify({ accounts: [
    { id: 'a1', name: 'Alpha', handles: { instagram: 'Needs Sam', tiktok: 'alpha_tt' }, linkInBio: 'Needs Sam', viralStyle: 'hiphop-interview' },
    { id: 'a2', name: 'Beta', handles: {}, linkInBio: 'https://beta.example', viralStyle: '' },
  ] }));
  const t = X.accountTemplates({ dataDir: dir });
  assert.deepStrictEqual(t.map((a) => [a.id, a.handle, a.cta]), [['a1', 'alpha_tt', 'Follow @alpha_tt'], ['a2', '', 'beta.example']]);
  const style = require('../config/viral-styles/hiphop-interview.json');
  assert.strictEqual(t[0].accent, style.render.captions.emphasisColor || style.render.captions.highlight);
  assert.ok(!JSON.stringify(t).includes('Needs Sam'));
});

test('the extras template lays out sting -> clip -> outro on one timeline', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cxt-'));
  const meta = HF.buildProject({ template: 'clip-extras', data: { width: 1080, height: 1920, clipSeconds: 10, account: { name: 'Sam Rivera', handle: 'samrivera', cta: 'Follow' }, intro: true, lowerThird: true, outro: true }, dir });
  assert.strictEqual(meta.duration, 1.4 + 10 + 2.6);
  const off = HF.buildProject({ template: 'clip-extras', data: { width: 1080, height: 1920, clipSeconds: 10, account: { name: 'G' }, intro: false, lowerThird: true, outro: false }, dir: dir + '-b' });
  assert.strictEqual(off.duration, 10);
  const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
  assert.match(html, /@samrivera/);
});

test('extrasPass refuses an account that is gone', async () => {
  await assert.rejects(X.extrasPass({ renderer: {}, probe: async () => ({}), input: 'x.mp4', output: 'y.mp4', s: { extrasAccount: 'nope' }, accounts: [] }), /gone from Schedule post/);
});
