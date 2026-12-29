// Regression: pages that stay mounted (Fireplace, Studio, Clips, Music, every pane()) must not sit
// inside an ErrorBoundary keyed on the active tab. A changing key remounts the whole subtree, which
// wiped an in-progress Fireplace loop every time the owner switched tabs.
import { test } from 'node:test'
import assert from 'node:assert'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const app = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'App.tsx'), 'utf8')

test('no active-primary-keyed boundary can remount kept pages, including Home', () => {
  assert.ok(!app.includes('<ErrorBoundary key={activeId}'), 'changing primary never keys a shared ancestor')
  assert.ok(app.includes("pane('home',"), 'Home assistant/history now stays mounted too')
  assert.ok(app.includes('Every page stays mounted once opened'))
})

test('kept generation views each have their own boundary', () => {
  for (const name of ['clips', 'music', 'studio']) assert.ok(app.includes(`<ErrorBoundary name="${name}">`), name)
  assert.ok(app.includes('<ErrorBoundary name={k}>{node}</ErrorBoundary>'), 'pane() wraps its own boundary')
})
