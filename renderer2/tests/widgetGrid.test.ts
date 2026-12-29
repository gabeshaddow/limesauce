// Tools card grid regression: the grid must follow its items prop, because the
// Tools page loads its list after the first render. Run: node --test tests/widgetGrid.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'

const src = readFileSync(new URL('../src/components/DraggableWidgetGrid.tsx', import.meta.url), 'utf8')

test('the grid re-reads its items prop when the list changes (zero-cards bug)', () => {
  assert.match(src, /useState\(\(\) => initialItems \?\? DEFAULT_ITEMS\)/)
  // An effect keyed on the prop that replaces the internal list when the signature changes.
  assert.match(src, /useEffect\(\(\) => \{[\s\S]{0,300}itemsKey\(initialItems\)[\s\S]{0,300}setItems\([\s\S]{0,120}\}, \[initialItems\]\)/)
})

test('the signature covers order and size, so a drag result does not loop', async () => {
  // Load only the pure helper (the module itself imports React and motion).
  const fn = src.match(/export function widgetItemsKey[\s\S]*?\n\}/)![0]
    .replace('export function widgetItemsKey(list: readonly WidgetItem[] | null | undefined): string {', 'return function (list) {')
    .replace(/\r/g, '') + '\n'
  const widgetItemsKey = new Function(fn)() as (l: unknown) => string
  assert.equal(widgetItemsKey([]), '')
  assert.equal(widgetItemsKey(null), '')
  const a = [{ id: 'a', size: 'wide' }, { id: 'b', size: 'wide' }]
  assert.equal(widgetItemsKey(a), 'a:wide|b:wide')
  assert.notEqual(widgetItemsKey(a), widgetItemsKey([a[1], a[0]]))
  assert.notEqual(widgetItemsKey(a), widgetItemsKey([{ id: 'a', size: 'small' }, a[1]]))
})
