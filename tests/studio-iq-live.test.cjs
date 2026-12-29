'use strict';
// Studio IQ growth per day, live views and Google Trends interest (all offline here: in-memory db, fake fetch).
const test = require('node:test');
const assert = require('node:assert');
const { openDb, createIndex } = require('../studio-iq-db.cjs');
const L = require('../studio-iq-live.cjs');
const { ALLOWED } = require('../studio-iq-ipc.cjs');

const CH = 'UCownerchannel0000000000';
const T0 = Date.UTC(2026, 9, 18, 12);
const H = 3600000;

test('growth: daily subscriber change and views gained by the same videos (exact counts only)', () => {
  const db = openDb(':memory:');
  const ix = createIndex(db, { now: () => T0 });
  ix.channelSnapshot(CH, { subscribers: 803, videosSeen: 31, viewsSeen: 1000, at: T0 });
  ix.channelSnapshot(CH, { subscribers: 805, videosSeen: 32, viewsSeen: 1600, at: T0 + 24 * H });
  ix.ingestVideos([{ id: 'aaaaaaaaaaa', channelId: CH, title: 'A', views: 1066 }, { id: 'bbbbbbbbbbb', channelId: CH, title: 'B', views: 1100000 }], { at: T0 });
  ix.ingestVideos([{ id: 'aaaaaaaaaaa', channelId: CH, title: 'A', views: 1366 }, { id: 'bbbbbbbbbbb', channelId: CH, title: 'B', views: 1200000 }], { at: T0 + 24 * H });
  const g = L.growth(db, CH, { now: T0 + 25 * H });
  assert.equal(g.days.length, 2);
  assert.equal(g.days[1].subsChange, 2);
  assert.equal(g.days[1].viewsGained, 300, 'rounded 1.1M -> 1.2M is ignored');
  assert.equal(g.subsPerDay, 2);
  assert.equal(g.viewsPerDay, 300);
  const empty = L.growth(db, 'UCnothing', { now: T0 });
  assert.equal(empty.subsPerDay, null);
  assert.match(empty.note, /20 hours/);
});

test('live: newest uploads re-read with yt-dlp, VPH only against the same kind of source 10+ minutes older', async () => {
  const db = openDb(':memory:');
  let t = T0;
  const ix = createIndex(db, { now: () => t });
  ix.saveVideoMeta({ id: 'aaaaaaaaaaa', channelId: CH, title: 'A', views: 1003 }); // yt-dlp reading at T0
  ix.ingestVideos([{ id: 'aaaaaaaaaaa', channelId: CH, title: 'A', views: 900 }], { source: 'YouTube RSS live', at: T0 + 1000 });
  t = T0 + H;
  const rss = [{ id: 'ppppppppppp', channelId: CH, title: 'Premiere', published: new Date(T0 - H).toISOString(), views: 0 }, { id: 'aaaaaaaaaaa', channelId: CH, title: 'A', published: new Date(T0 - 48 * H).toISOString(), views: 950 }];
  const data = { rss: async () => ({ ok: true, data: rss }), video: async (id) => (id === 'aaaaaaaaaaa' ? { ok: true, data: { id, channelId: CH, title: 'A', views: 1120 } } : { ok: false, error: 'ERROR: Premieres in 17 hours' }) };
  const r = await L.live({ db, data, index: ix, channelId: CH, now: () => t });
  const a = r.videos.find((v) => v.id === 'aaaaaaaaaaa');
  assert.equal(a.views, 1120); assert.equal(a.vph, 117); assert.match(a.countFrom, /yt-dlp/);
  const p = r.videos.find((v) => v.id === 'ppppppppppp');
  assert.equal(p.upcoming, true); assert.match(p.countFrom, /RSS/);
  assert.equal(r.exactRead, 1);
});

test('interest: cookie, explore, multiline and related lists parsed; cached 3 days; summary', async () => {
  const db = openDb(':memory:');
  const calls = [];
  const weeks = Array.from({ length: 70 }, (_, i) => ({ time: String(Math.floor((T0 - (69 - i) * 7 * 24 * H) / 1000)), value: [i < 44 ? 10 : i < 57 ? 20 : 40] }));
  const res = (status, body, cookie) => ({ status, text: async () => body, headers: { getSetCookie: () => (cookie ? [cookie + '; path=/'] : []) } });
  const fetchImpl = async (url, o) => {
    calls.push({ url, cookie: o.headers.cookie || '' });
    if (url.includes('/trends/explore?')) return res(429, 'busy', 'NID=abc');
    if (url.includes('/api/explore')) return res(200, ")]}'\n" + JSON.stringify({ widgets: [{ id: 'TIMESERIES', token: 't1', request: { a: 1 } }, { id: 'RELATED_QUERIES', token: 't2', request: { b: 1 } }] }));
    if (url.includes('multiline')) return res(200, ")]}',\n" + JSON.stringify({ default: { timelineData: weeks } }));
    if (url.includes('relatedsearches')) return res(200, ")]}',\n" + JSON.stringify({ default: { rankedList: [{ rankedKeyword: [{ query: 'jazz music', value: 100, formattedValue: '100' }] }, { rankedKeyword: [{ query: 'fireplace no ads', value: 2150, formattedValue: '+2,150%' }] }] } }));
    return res(404, '');
  };
  let now = T0;
  const I = L.createInterest({ db, fetchImpl, sleep: async (ms) => { now += ms; }, now: () => now });
  const r = await I.interest('Fireplace Jazz');
  assert.equal(r.keyword, 'fireplace jazz');
  assert.equal(r.points.length, 70);
  assert.equal(calls[1].cookie, 'NID=abc', 'explore call carries the cookie');
  assert.equal(r.rising[0].query, 'fireplace no ads');
  assert.equal(r.summary.last3Months, 40); assert.equal(r.summary.previous3Months, 20);
  assert.equal(r.summary.changeVsPrevious, 100); assert.equal(r.summary.direction, 'rising');
  const n = calls.length;
  const again = await I.interest('fireplace jazz');
  assert.equal(again.cached, true); assert.equal(calls.length, n, 'no new request within 3 days');
});

test('the three new calls are allow-listed for the app', () => {
  for (const k of ['growth', 'live', 'interest']) assert.ok(ALLOWED.has(k), k);
});
