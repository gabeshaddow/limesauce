'use strict';
// Web page to text with nothing installed (page-reader.cjs).
const test = require('node:test');
const assert = require('node:assert/strict');
const { readPage, htmlToText } = require('../page-reader.cjs');
const page = (body, o = {}) => new Response(body, { status: o.status || 200, headers: { 'content-type': o.type || 'text/html; charset=utf-8', ...(o.to ? { location: o.to } : {}) } });

test('the words of a page: blocks on their own lines, scripts and styles out, letters decoded', () => {
  assert.equal(htmlToText('<html><head><title>Tea &amp; cake</title><style>p{}</style></head><body><script>if(a<b){}</script><h1>Hello&nbsp;there</h1><p>One<br>two &#8364;5 &#x41;</p><ul><li>x</li><li>y</li></ul><!-- no --><p>1 < 2</p></body>'), 'Tea & cake\n\nHello there\nOne\ntwo \u20ac5 A\n- x\n- y\n1 < 2');
});
test('a page without </head> keeps its words, and a broken huge page does not hang', () => {
  assert.equal(htmlToText('<!doctype html><head><title>T</title><meta charset=utf-8><body><p>Hello</p>'), 'T\n\nHello');
  const t0 = Date.now();
  for (const s of ['<a', '<title', '<li ']) htmlToText('<p>x</p>' + s.repeat(1e6));
  assert.ok(Date.now() - t0 < 5000, 'took ' + (Date.now() - t0) + ' ms');
});
test('every step of a redirect is checked, so a page cannot lead to this PC', async () => {
  const seen = [];
  const r = await readPage('https://example.com/a', { publicOnly: async () => true, fetchFn: async (u) => { seen.push(u); return page('', { status: 302, to: 'http://192.168.1.1/admin' }); } });
  assert.equal(r.ok, false); assert.match(r.error, /home network/); assert.deepEqual(seen, ['https://example.com/a']);
  const ok = await readPage('https://example.com/a', { publicOnly: async () => true, fetchFn: async (u) => (u.endsWith('/a') ? page('', { status: 301, to: '/b' }) : page('<p>there</p>')) });
  assert.deepEqual(ok, { ok: true, output: 'there' });
});
test('a page that is missing, a file, empty or off line says so in plain words', async () => {
  const go = (f) => readPage('https://example.com/', { publicOnly: async () => true, fetchFn: f });
  assert.match((await go(async () => page('x', { status: 404 }))).error, /answered 404/);
  assert.match((await go(async () => page('x', { type: 'image/png' }))).error, /is a file/);
  assert.match((await go(async () => page('<script>x</script>'))).error, /no words/);
  assert.match((await go(async () => { throw new Error('getaddrinfo ENOTFOUND'); })).error, /could not be opened/);
});
