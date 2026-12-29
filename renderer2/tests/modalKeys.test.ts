// Tab stays inside an open window: it wraps at both ends and otherwise leaves the browser's own step alone.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { isStepBack, nextStop } from '../src/lib/modalKeys.ts'

test('Tab wraps at the ends of a window and enters it from outside', () => {
  assert.equal(nextStop(3, 2, false), 0)
  assert.equal(nextStop(3, 0, true), 2)
  assert.equal(nextStop(3, 1, false), null)
  assert.equal(nextStop(3, 1, true), null)
  assert.equal(nextStop(3, -1, false), 0)
  assert.equal(nextStop(3, -1, true), 2)
  assert.equal(nextStop(0, -1, false), null)
})

test('the guard is switched on once, when the app starts', () => {
  assert.equal(readFileSync(new URL('../src/main.tsx', import.meta.url), 'utf8').split('installModalKeys()').length - 1, 1)
})

test('Escape is one step back on the page, except while typing or while a window is open', () => {
  const at = (found: boolean) => ({ closest: () => (found ? {} : null) }) as unknown as EventTarget
  const esc = { key: 'Escape', defaultPrevented: false, target: at(false) }
  assert.equal(isStepBack(esc, () => false), true)
  assert.equal(isStepBack(esc, () => true), false)
  assert.equal(isStepBack({ ...esc, target: at(true) }, () => false), false)
  assert.equal(isStepBack({ ...esc, defaultPrevented: true }, () => false), false)
  assert.equal(isStepBack({ ...esc, key: 'Enter' }, () => false), false)
  // The lyric page takes it on the way down, before the app shell reads Escape as Back and leaves the page.
  for (const file of ['LyricWords', 'LyricStudio']) assert.match(readFileSync(new URL('../src/components/' + file + '.tsx', import.meta.url), 'utf8'), /isStepBack\(e\)[\s\S]{0,4500}addEventListener\('keydown', key, true\)/)
})
