import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { startOn } from '../src/lib/startOn.ts'

test('Written by starts on a model that can answer', () => {
  const l = (a: string, b: string, c: string) => [{ id: 'qwen', status: a }, { id: 'chatgpt', status: b }, { id: 'claude', status: c }]
  assert.equal(startOn('chatgpt', l('online', 'online', 'online')), 'chatgpt')
  assert.equal(startOn('chatgpt', l('online', 'offline', 'needs-key')), 'qwen')
  assert.equal(startOn('chatgpt', l('offline', 'offline', 'online')), 'claude')
  assert.equal(startOn('chatgpt', l('offline', 'offline', 'needs-key')), 'qwen', 'nothing is ready: the one on this PC, never an account a new person does not have')
  assert.equal(startOn('chatgpt', null), 'chatgpt')
})

test('Make ideas says why it stopped, also with every kind of idea on show', () => {
  const page = readFileSync(new URL('../src/views/studio-iq/Ideas.tsx', import.meta.url), 'utf8')
  assert.match(page, /\|\| \[jobFire, jobFace\]\.find\(j => j\?\.status === 'error'\)/)
})
