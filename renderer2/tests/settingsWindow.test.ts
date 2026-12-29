import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const src = (p: string) => readFileSync(new URL('../src/' + p, import.meta.url), 'utf8')

test('a page button inside Settings closes the Settings window', () => {
  // Settings, Setup, "Get your first model" only changes the address; Settings used to stay on top of the page.
  assert.match(src('App.tsx'), /includes\('settings=1'\)\) setSettingsAt\(null\) \}; window\.addEventListener\('hashchange', h\)/)
})

test('"Open Settings" on the profile line goes to the Profile page of Settings', () => {
  assert.match(src('components/SetupCheck.tsx'), /detail: it\.id === 'profile' \? 'profile' : ''/)
})

test('looking for styles with no model leads to the first models list', () => {
  assert.match(src('components/CivitaiBrowser.tsx'), /if \(base\) modelsFor\(base\); else window\.location\.hash = '#\/' \+ GET_PICTURES_ROUTE/)
})

test('a library with files but no cards shows the files, not an empty page', () => {
  const s = src('components/ModelsGrid.tsx')
  assert.match(s, /useEffect\(\(\) => \{ if \(noCards\) setShowFiles\(true\) \}, \[noCards\]\)/)
})
