import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { styleConflict } from '../src/lib/modelPresets.ts'
import { lintStyle } from '../src/lib/promptLint.ts'

// Same fixture as tests/prompt-lint.test.cjs (main copy), so the two linters cannot drift apart.
const { cases } = JSON.parse(fs.readFileSync(new URL('../../tests/fixtures/prompt-lint-cases.json', import.meta.url), 'utf8')) as { cases: { name: string; style: string; triggers: string[]; prompt: string; expect: string[] | null }[] }

test('ten Create prompts get the right verdict in the Create box', () => {
  assert.equal(cases.length, 10)
  for (const c of cases) {
    const r = styleConflict(c.prompt, c.style, { triggers: c.triggers })
    assert.deepEqual(r ? r.words : null, c.expect, c.name)
  }
})

test('negations and the negative prompt never warn; positive asks still do', () => {
  assert.equal(styleConflict('cozy anime room. Avoid: people, text, and photorealism.', 'anime'), null)
  assert.equal(styleConflict('a quiet harbour, no photorealism, without film grain', 'anime'), null)
  assert.equal(styleConflict('a quiet harbour', 'anime', { negative: 'photorealistic' }), null)
  assert.deepEqual(styleConflict('a quiet harbour, photorealistic', 'anime')?.words, ['photorealistic'])
  assert.equal(lintStyle('x', null), null)
})
