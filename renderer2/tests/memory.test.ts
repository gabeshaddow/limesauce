// TDD tests for src/lib/memory.ts pure logic (run: node tests/memory.test.ts)
import assert from 'node:assert/strict'

import {
  normalizeNoteList,
  normalizeDoc,
  writeBody,
  isStaleWrite,
  formatMtime,
  MEMORY_ROUTES,
} from '../src/lib/memory.ts'

let passed = 0
const test = (name: string, fn: () => void) => {
  try { fn(); passed++; console.log('  ok -', name) } catch (e) { console.error('  FAIL -', name); console.error(e); process.exitCode = 1 }
}

console.log('memory.ts')

test('writeBody carries baseMtime for stale-write refusal', () => {
  assert.deepEqual(writeBody('inbox/note.md', 'new content', 1700000000000), {
    rel: 'inbox/note.md',
    content: 'new content',
    baseMtime: 1700000000000,
  })
})

test('normalizeNoteList keeps real path + mtime', () => {
  const out = normalizeNoteList({
    notes: [
      { rel: 'inbox/a.md', title: 'A', path: 'C:/vault/inbox/a.md', mtime: 1700000000000 },
      { rel: 'inbox/b.md' },
    ],
  })
  assert.equal(out.length, 2)
  assert.equal(out[0].path, 'C:/vault/inbox/a.md')
  assert.equal(out[0].mtime, 1700000000000)
  assert.equal(out[1].rel, 'inbox/b.md')
})
test('normalizeNoteList empty for garbage (no fake notes)', () => {
  assert.deepEqual(normalizeNoteList(null), [])
  assert.deepEqual(normalizeNoteList({ wrong: 1 }), [])
  assert.deepEqual(normalizeNoteList('x'), [])
})

test('normalizeDoc keeps content, path, mtime, backup', () => {
  const doc = normalizeDoc({
    rel: 'x.md',
    content: 'hello world',
    path: 'C:/vault/x.md',
    mtime: 1700000000123,
    backup: 'C:/vault/backups/x.md.bak',
  })
  assert.equal(doc.content, 'hello world')
  assert.equal(doc.path, 'C:/vault/x.md')
  assert.equal(doc.mtime, 1700000000123)
  assert.equal(doc.backup, 'C:/vault/backups/x.md.bak')
})
test('normalizeDoc throws on missing content (never show empty as real)', () => {
  assert.throws(() => normalizeDoc({ rel: 'x.md' }))
  assert.throws(() => normalizeDoc(null))
})

test('isStaleWrite detects backend stale/conflict refusals', () => {
  assert.equal(isStaleWrite({ ok: false, error: 'stale write refused: file changed on disk' }), true)
  assert.equal(isStaleWrite({ ok: false, error: 'conflict: mtime mismatch' }), true)
  assert.equal(isStaleWrite({ ok: false, error: '409 file modified since read' }), true)
  assert.equal(isStaleWrite('stale: note was modified'), true)
})
test('isStaleWrite false for success and unrelated errors', () => {
  assert.equal(isStaleWrite({ ok: true, mtime: 1 }), false)
  assert.equal(isStaleWrite({ ok: false, error: 'disk full' }), false)
  assert.equal(isStaleWrite(null), false)
})

test('formatMtime handles ms, seconds, ISO strings, and garbage', () => {
  const ms = formatMtime(1700000000000)
  assert.match(ms, /[A-Z][a-z]{2} \d{1,2}, \d{4}/) // a real formatted date, not a raw number
  const sec = formatMtime(1700000000)
  assert.equal(sec, ms) // seconds auto-scaled to the same instant
  assert.equal(formatMtime('2026-10-13T12:00:00Z'), '2026-10-13T12:00:00Z') // strings pass through
  assert.equal(formatMtime(undefined), 'unknown')
  assert.equal(formatMtime(0), 'unknown')
  assert.equal(formatMtime(NaN as any), 'unknown')
})

test('MEMORY_ROUTES documents the /api/memory/* surface', () => {
  const paths = MEMORY_ROUTES.map(r => r.method + ' ' + r.path)
  assert.ok(paths.some(p => p.includes('/api/memory/search')))
  assert.ok(paths.some(p => p.includes('/api/memory/read')))
  assert.ok(paths.some(p => p.includes('/api/memory/write')))
})

console.log(passed + ' memory tests passed' + (process.exitCode ? ' (with failures)' : ''))
