import { homedir } from 'node:os'
// Panel examples: every creative panel has 3 to 6 real local examples with settings. Run: node --test tests/panelExamples.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import { panelExamples, PANEL_IDS } from '../src/lib/panelExamples.ts'

// The lists are the owner's own renders in the personal pack; on a PC without one there is nothing to check.
const packFile = (process.env.APPDATA || '').replace(/\\/g, '/') + '/CommandCenter/personal/' + 'panel-examples.json'
const ALL_PANEL_EXAMPLES: Record<string, unknown[]> = fs.existsSync(packFile) ? JSON.parse(fs.readFileSync(packFile, 'utf8')).panels || {} : {}

const localUrl = (u: string) => u.replace('{MODELS_ROOT}', homedir().split('\\').join('/') + '/models').replace('{HOME}', homedir().split('\\').join('/'))
test('each creative panel has 3 to 6 examples in the pack, local files only, each with settings to fill in', { skip: !Object.keys(ALL_PANEL_EXAMPLES).length && 'no personal pack here' }, () => {
  for (const p of PANEL_IDS) {
    const list = panelExamples(p, ALL_PANEL_EXAMPLES)
    assert.ok(list.length >= 3 && list.length <= 6, `${p}: ${list.length} examples`)
    for (const e of list) {
      assert.match(e.url, /^file:\/\/\//)
      assert.ok(Object.keys(e.settings).length > 0, `${e.id} has settings`)
      const file = decodeURIComponent(localUrl(e.url).replace('file:///', ''))
      assert.ok(fs.existsSync(file), `${e.id} media on disk: ${file}`)
    }
  }
})

test('malformed or remote examples are dropped', () => {
  const all = { studio: [{ id: 'a', title: 'x', type: 'image', url: 'https://example.com/x.jpg', settings: {} }, { id: 'b', title: 'y', type: 'gif', url: 'file:///C:/y.gif', settings: {} }, { id: 'c', title: 'z', type: 'video', url: 'file:///C:/z.mp4', settings: { a: 1 } }] } as never
  assert.deepEqual(panelExamples('studio', all).map(e => e.id), ['c'])
  assert.deepEqual(panelExamples('studio', {}), [])
})
