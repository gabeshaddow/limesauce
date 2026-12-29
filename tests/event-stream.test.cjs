'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createEventStream, CHANNEL } = require('../event-stream.cjs');

const fakeWin = (sent, destroyed = false) => ({ isDestroyed: () => destroyed, webContents: { send: (ch, d) => sent.push([ch, d]) } });

test('progress topics go out at once on the one channel', () => {
  const sent = []; const s = createEventStream(); s.attach(fakeWin(sent));
  s.emit('cc:lyrics:progress', { pct: 10 }); s.emit('cc:lyrics:progress', { pct: 20 });
  assert.deepEqual(sent, [[CHANNEL, { topic: 'cc:lyrics:progress', payload: { pct: 10 } }], [CHANNEL, { topic: 'cc:lyrics:progress', payload: { pct: 20 } }]]);
});

test(':changed bursts are coalesced per topic, latest payload wins', () => {
  const sent = []; const timers = [];
  const s = createEventStream({ setTimer: (fn) => timers.push(fn) }); s.attach(fakeWin(sent));
  s.emit('cc:jobs:changed', [1]); s.emit('cc:jobs:changed', [1, 2]); s.emit('cc:hf:changed', ['a']);
  assert.equal(sent.length, 0);
  timers.forEach((fn) => fn());
  assert.deepEqual(sent.map(([, m]) => [m.topic, m.payload]), [['cc:jobs:changed', [1, 2]], ['cc:hf:changed', ['a']]]);
  assert.deepEqual(s.stats(), { sent: 2, coalesced: 1, pending: 0 });
});

test('no window or a destroyed window drops the push without throwing', () => {
  const s = createEventStream({ coalesceMs: 0 });
  s.emit('cc:x:changed', 1);
  const sent = []; s.attach(fakeWin(sent, true)); s.emit('cc:x:changed', 2);
  assert.equal(sent.length, 0);
});

test('preload fans cc:bus out per topic and nothing else listens on old push channels', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'preload.js'), 'utf8');
  const direct = [...src.matchAll(/ipcRenderer\.on\('([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(direct.sort(), ['cc:brain:stream', 'cc:bus']);
});
