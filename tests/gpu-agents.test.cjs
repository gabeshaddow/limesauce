'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ga = require('../gpu-agents.cjs');
const { createGpuHours } = require('../gpu-hours.cjs');

const MIN = 60000;

test('a busy minute goes to whoever ran in it, split evenly, and to nobody when none did', () => {
  const samples = [
    { end: 10 * MIN, gap: MIN, busyMs: 60000 }, // agent alone
    { end: 11 * MIN, gap: MIN, busyMs: 30000 }, // agent and your job: split
    { end: 12 * MIN, gap: MIN, busyMs: 20000 }, // nobody
  ];
  const spans = [
    { who: 'default', start: 9 * MIN + 5000, end: 10 * MIN + 30000 },
    { who: '_you', start: 10 * MIN + 10000, end: 11 * MIN - 1000 },
  ];
  const out = ga.attribute(samples, spans);
  assert.equal(out.default, 60000 + 15000);
  assert.equal(out._you, 15000);
  assert.equal(out._none, 20000);
});

test('turn spans: reply windows in seconds to ms, bad pairs dropped', () => {
  assert.deepEqual(ga.turnSpans('writer', [[100, 160], [200, 150], null, [300, 300]]).map((x) => [x.start, x.end]), [[100000, 160000], [300000, 300000]]);
});

test('job spans: GPU steps only, agent-started jobs apart from your own', () => {
  const jobs = [
    { id: 'a', steps: [{ gpu: true, startedAt: '2026-12-07T10:00:00Z', endedAt: '2026-12-07T10:05:00Z' }, { gpu: false, startedAt: '2026-12-07T10:00:00Z', endedAt: '2026-12-07T10:09:00Z' }] },
    { id: 'b', steps: [{ gpu: true, startedAt: '2026-12-07T11:00:00Z', endedAt: null, state: 'running' }] },
  ];
  const now = Date.parse('2026-12-07T11:02:00Z');
  const s = ga.jobSpans(jobs, new Set(['a']), { now });
  assert.equal(s.length, 2);
  assert.equal(s[0].who, '_agentJobs');
  assert.equal(s[0].end - s[0].start, 5 * MIN);
  assert.equal(s[1].who, '_you');
  assert.equal(s[1].end, now);
});

test('gpuMinutes: today and 7 days in minutes', () => {
  const now = new Date(2026, 11, 7, 12, 0, 0).getTime();
  const mid = ga.startOfDay(now);
  const samples = [{ end: mid + MIN, gap: MIN, busyMs: 30000 }, { end: mid - 2 * 86400000, gap: MIN, busyMs: 60000 }, { end: mid - 9 * 86400000, gap: MIN, busyMs: 60000 }];
  const spans = [{ who: 'default', start: mid - 10 * 86400000, end: now }];
  const m = ga.gpuMinutes(samples, spans, { now });
  assert.equal(m.today.default, 0.5);
  assert.equal(m.week.default, 1.5);
});

test('gpu-hours keeps busy samples for the per-agent split', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gpuh-'));
  let t = Date.parse('2026-12-07T10:00:00Z');
  const utils = [50, 50, 0];
  const g = createGpuHours({ file: path.join(dir, 'g.json'), readUtil: async () => utils.shift(), now: () => t });
  await g.sample(); t += MIN; await g.sample(); t += MIN; await g.sample();
  const s = g.samples(0);
  assert.equal(s.list.length, 1); // the idle minute is not kept
  assert.equal(s.list[0].busyMs, 30000);
  assert.ok(s.since);
  const again = createGpuHours({ file: path.join(dir, 'g.json'), readUtil: async () => 0, now: () => t });
  assert.equal(again.samples(0).list.length, 1);
});
