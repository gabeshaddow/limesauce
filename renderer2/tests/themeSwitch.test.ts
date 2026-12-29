// Light started, then Dark picked, left the page light: the first-paint style in index.html outranked the theme.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
const read = (f: string) => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8')

test('the first-paint colour is handed over to the theme as soon as the app sets one', () => {
  assert.match(read('index.html'), /html\[data-boot-theme="light"\] body/, 'the boot style this guards against')
  const theme = read('src/lib/theme.tsx')
  const set = theme.indexOf("setAttribute('data-theme', theme)"), drop = theme.indexOf("removeAttribute('data-boot-theme')")
  assert.ok(set > 0 && drop > set, 'every theme change clears the boot theme')
  assert.match(read('src/index.css'), /html \{ background: var\(--color-bg\); \}/, 'the page itself follows the theme')
})
