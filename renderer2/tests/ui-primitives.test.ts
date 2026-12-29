import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { cn } from '../src/design/ui/cn.ts'

const dir = join(import.meta.dirname, '../src/design/ui')

test('cn: later utilities win, token sizes and colors both survive', () => {
  assert.equal(cn('px-2', 'px-4'), 'px-4')
  assert.equal(cn('text-caption text-dim'), 'text-caption text-dim')
  assert.equal(cn('text-caption', 'text-body'), 'text-body')
  assert.equal(cn('btn', false && 'x', null, 'btn-sm'), 'btn btn-sm')
})

test('primitives: Radix is imported only inside design/ui', () => {
  const offenders: string[] = []
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name)
      if (e.isDirectory()) { if (!p.includes(join('design', 'ui'))) walk(p) }
      else if (/\.tsx?$/.test(e.name) && /from ['"](radix-ui|@radix-ui\/)/.test(readFileSync(p, 'utf8'))) offenders.push(p)
    }
  }
  walk(join(import.meta.dirname, '../src'))
  assert.deepEqual(offenders, [])
})

test('primitives: no raw hex colors, everything reads tokens', () => {
  for (const f of readdirSync(dir)) {
    const src = readFileSync(join(dir, f), 'utf8')
    assert.doesNotMatch(src, /#[0-9a-f]{3,8}\b/i, `${f} has a raw color`)
  }
})

test('primitives: dialog close and icon-only triggers carry an accessible name', () => {
  const dialog = readFileSync(join(dir, 'dialog.tsx'), 'utf8')
  assert.match(dialog, /aria-label="Close"/)
  const toggle = readFileSync(join(dir, 'toggle-group.tsx'), 'utf8')
  assert.match(toggle, /aria-label=\{label\}/)
})
