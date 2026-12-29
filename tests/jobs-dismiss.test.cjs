'use strict';
// Tray and Needs me 'Dismiss' for stopped jobs (Phase 0 hardening, issue d).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createDismissed } = require('../jobs-ipc.cjs');

test('dismiss hides a stopped job until it changes again, survives a restart, refuses running jobs', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'jd-')), 'jobs-dismissed.json');
  const d = createDismissed(file);
  const failed = { id: 'faceless:1', status: 'error', updatedAt: '2026-10-24T10:00:00Z' };
  const running = { id: 'hf:2', status: 'running', updatedAt: '2026-10-24T10:00:00Z' };
  assert.equal(d.dismiss(running).ok, false);
  assert.equal(d.dismiss(undefined).ok, false);
  assert.ok(d.dismiss(failed).ok);
  assert.equal(d.mark([failed, running])[0].dismissed, true);
  assert.equal(d.mark([failed, running])[1].dismissed, undefined);
  // Restart: read back from disk.
  assert.equal(createDismissed(file).mark([failed])[0].dismissed, true);
  // The job changed (a retry that failed again): it shows again.
  assert.equal(d.mark([{ ...failed, updatedAt: '2026-10-24T11:00:00Z' }])[0].dismissed, undefined);
});
