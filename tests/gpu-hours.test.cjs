'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createGpuHours, dayKey } = require('../gpu-hours.cjs');

test('busy time is utilization x elapsed time, per day; gaps and failed reads add nothing', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gpuh-')), 'gpu-hours.json');
  let t = new Date(2026, 11, 7, 10, 0, 0).getTime(); const utils = [50, 100, null, 100, 100];
  const g = createGpuHours({ file, readUtil: async () => utils.shift(), now: () => t });
  assert.equal(await g.sample(), null);                 // first sample only sets the clock
  t += 60000; assert.equal(await g.sample(), 60000);    // 1 min at 100%
  t += 60000; assert.equal(await g.sample(), null);     // nvidia-smi failed
  t += 60000; assert.equal(await g.sample(), 60000);
  t += 10 * 60000; assert.equal(await g.sample(), null); // asleep for 10 min: not counted
  const s = g.summary(14);
  assert.equal(s.days.length, 14);
  assert.equal(s.days[13].date, dayKey(t));
  assert.equal(s.days[13].hours, 0.03);                 // 2 minutes
  assert.equal(s.days[0].hours, null);                  // no reading that day: unknown, not zero
  assert.equal(s.week, 0.03);
  const again = createGpuHours({ file, readUtil: async () => 0, now: () => t });
  assert.equal(again.summary(7).days[6].hours, 0.03);   // survives a restart
});
