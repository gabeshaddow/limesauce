// Found by tests/navigation-drive.cjs: two pages crashed when the app answered a question with an
// error ({ ok: false, error }) instead of data. A page must show the error, not fall over.
// Run: node --test tests/errorAnswers.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'

// A file can be saved with either line ending; the checks below see one.
const src = (rel: string) => fs.readFileSync(new URL('../src/' + rel, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('Music: the Xport cards take only a real list of dismissed cards', () => {
  const room = src('components/XportRoom.tsx')
  assert.match(room, /setDismissed\(Array\.isArray\(d\) \? d : \[\]\)/)
  assert.doesNotMatch(room, /setDismissed\(d\) \}/)
})

test('Control: the vault check shows an error answer as an error, never as a report', () => {
  const diag = src('components/ObsidianDiagnostics.tsx')
  assert.match(diag, /\(d as any\)\.ok === false \|\| typeof \(d as any\)\.vaultPath !== 'string'/)
  assert.match(diag, /\(state\.diag\.triedPaths \|\| \[\]\)\.map/)
  assert.match(diag, /Object\.keys\(state\.diag\.folderCounts \|\| \{\}\)/)
})

test('Welcome: no long dash in what the window says', () => {
  const lines = src('components/WelcomeOverlay.tsx').split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l))
  assert.equal(lines.filter(l => /[\u2014\u2013]/.test(l)).length, 0)
})

test('A moving progress stripe always sits inside a bar that holds it', () => {
  // .job-progress-indeterminate is placed absolutely: without a positioned bar it paints over the text below.
  for (const f of ['components/GifMaker.tsx', 'components/Downloader.tsx']) {
    const lines = src(f).split('\n')
    lines.forEach((l, i) => {
      if (!l.includes('job-progress-indeterminate')) return
      const bar = lines.slice(Math.max(0, i - 3), i + 1).find(x => x.includes('role="progressbar"')) || ''
      assert.match(bar, /className="relative /, f + ':' + (i + 1))
    })
  }
})

test('Prompt library: Escape on a changed edit form asks first, and a plain note goes away by itself', () => {
  const lib = src('components/PromptLibrary.tsx')
  assert.match(lib, /if \(!escArmed && JSON\.stringify\(draft\) !== draftBase\.current\) setEscArmed\(true\); else setDraft\(null\)/)
  assert.match(lib, /data-pl-esc-warn>Not saved yet\. Press Escape again to drop what you typed\./)
  // A note with Undo or Show folder stays; the others clear after a few seconds.
  assert.match(lib, /if \(!note \|\| note\.undo \|\| \(exported && note\.text\.includes\(exported\)\)\) return\n\s+const t = setTimeout\(\(\) => setNote\(n => \(n === note \? null : n\)\), 8000\)/)
})

test('GIF maker: a run says its settings are fixed; File shrinker: the size bar only sticks on a tall window', () => {
  assert.match(src('components/GifMaker.tsx'), /data-gif-running-note>This file keeps the settings it started with\. A change you make now is used for the next one\./)
  assert.match(src('components/FileShrinker.tsx'), /\[@media\(min-height:780px\)\]:sticky \[@media\(min-height:780px\)\]:bottom-2" data-shrink-summary/)
})

test('Tool cards: the note under a card is written for a creator, not a developer', () => {
  const apps = JSON.parse(fs.readFileSync(new URL('../../config/local-apps.json', import.meta.url), 'utf8'))
  const pages = JSON.parse(fs.readFileSync(new URL('../../config/tool-pages.json', import.meta.url), 'utf8')).pages
  const guides = JSON.parse(fs.readFileSync(new URL('../../config/tool-guides.json', import.meta.url), 'utf8'))
  const list: any[] = Array.isArray(apps) ? apps : (apps.apps || apps.tools || Object.values(apps).find(Array.isArray))
  const cards = list.filter(a => !pages[a.id])
  assert.deepEqual(cards.map(a => a.id).sort(), ['scrapling'])
  const dev = /venv|\.env\b|API_KEY|local-tools|stealth|dry-run|ONNX|\bURL\b|[\u2014\u2013]|->/i
  for (const c of cards) {
    assert.doesNotMatch(String(c.blocker || ''), dev, c.id + ' note')
    assert.doesNotMatch(String(c.label || ''), dev, c.id + ' name')
    const g = (guides.guides || guides)[c.id]
    for (const t of [g.plain, g.give, g.get, ...(g.steps || [])]) assert.doesNotMatch(String(t), dev, c.id + ' guide: ' + t)
  }
  assert.equal(cards.find(a => a.id === 'scrapling').label, 'Web page to text')
})
