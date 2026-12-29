// cc is a function that returns the app's bridge. "cc.something" or "(cc as X).something" is always undefined, and a cast
// hides that from the type check. The "Bring it in" line was dead because of it.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

test('the bridge is always called as cc(), never used as an object', () => {
  const root = fileURLToPath(new URL('../src/', import.meta.url)), bad: string[] = []
  for (const f of fs.readdirSync(root, { recursive: true }) as string[]) {
    if (!/\.tsx?$/.test(f)) continue
    const text = fs.readFileSync(root + f, 'utf8')
    if (!/import[^;\n]*\bcc\b[^;\n]*from/.test(text)) continue
    text.split('\n').forEach((l, i) => { if (/\(cc as\b|(?<![\w.'"`/])cc\??\.[a-zA-Z]+(\?\.)?\(/.test(l.replace(/\/\/.*$/, ''))) bad.push(f + ':' + (i + 1)) })
  }
  assert.deepEqual(bad, [])
})
