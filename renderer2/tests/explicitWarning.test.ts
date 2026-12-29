import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { EXPLICIT_TITLE, EXPLICIT_TEXT, EXPLICIT_WHERE } from '../src/lib/explicitWarning.ts'

const src = (f: string) => readFileSync(new URL('../src/' + f, import.meta.url), 'utf8')

test('the warning says what it is, for whom, and how to hide the pictures', () => {
  assert.match(EXPLICIT_TITLE, /18\+/)
  assert.match(EXPLICIT_TEXT, /nudity and sex/)
  assert.match(EXPLICIT_WHERE, /Safe only/)
})
test('it is on the first welcome screen for good, and above every list of models', () => {
  assert.match(src('components/WelcomeOverlay.tsx'), /<ExplicitWarning always \/>/)
  for (const f of ['components/ModelsGrid.tsx', 'components/CivitaiBrowser.tsx', 'figgsfield/ui/make/ModelPicker.tsx', 'figgsfield/ui/make/StylePicker.tsx']) assert.match(src(f), /<ExplicitWarning (blurred )?className/, f)
  assert.match(src('components/SettingsSheet.tsx'), /EXPLICIT_TEXT/)
})
