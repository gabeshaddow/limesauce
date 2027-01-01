import test from 'node:test'
import assert from 'node:assert/strict'
import { reportUrl } from '../src/lib/report.ts'

test('a report opens the form with the version, and never holds a folder name', () => {
  const u = new URL(reportUrl('0.3.1', 'ENOENT: no such file D:\\Ann\\secret.png at file:///D:/Ann/app.js:3'))
  assert.equal(u.hostname, 'github.com'); assert.match(u.pathname, /\/issues\/new$/)
  assert.equal(u.searchParams.get('version'), '0.3.1'); assert.match(u.searchParams.get('more') || '', /ENOENT/)
  assert.doesNotMatch(decodeURIComponent(u.href), /Ann/)
})
