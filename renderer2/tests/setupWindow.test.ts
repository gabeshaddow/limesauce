// The one setup window: every connection is in it, every part can be skipped, and the list tells the truth.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { PARTS, PART_NAMES, cleanPart, partState, type Facts } from '../src/lib/setupWindow.ts'

const src = (p: string) => readFileSync(new URL('../src/' + p, import.meta.url), 'utf8')
const none: Facts = { name: '', helpersReady: 0, helpersAll: 3, helpersPercent: null, comfy: false, comfyPercent: null, model: false, modelPercent: null, chat: false, chatPercent: null, accounts: 0, extras: 0 }

test('a new PC: nothing is called ready', () => {
  for (const p of PARTS) assert.equal(partState(p, none).kind, 'empty', p)
  assert.equal(partState('helpers', { ...none, helpersAll: 0 }).kind, 'empty', 'not known yet is not ready')
})

test('half done says what is missing, a download shows how far it is, done is ready', () => {
  assert.deepEqual(partState('helpers', { ...none, helpersReady: 2 }), { kind: 'some', words: '2 of 3 ready' })
  assert.equal(partState('pictures', { ...none, comfy: true }).words, 'Needs a model')
  assert.equal(partState('pictures', { ...none, model: true }).words, 'Needs ComfyUI')
  assert.equal(partState('pictures', { ...none, comfy: true, model: true }).kind, 'ready')
  assert.deepEqual(partState('pictures', { ...none, comfyPercent: 40, model: true }), { kind: 'working', words: 'Getting it, 40%' })
  assert.deepEqual(partState('helpers', { ...none, helpersPercent: 40 }), { kind: 'working', words: 'Getting it, 40%' })
  assert.equal(partState('chat', { ...none, chatPercent: 0 }).kind, 'working')
  assert.equal(partState('accounts', { ...none, accounts: 1 }).words, '1 added'); assert.equal(partState('accounts', { ...none, accounts: 4 }).words, '4 added')
  assert.equal(partState('you', { ...none, name: ' Sam ' }).words, 'Sam')
})

test('everything there is to connect is in the window', () => {
  const w = src('components/WelcomeOverlay.tsx')
  for (const part of ['<HelpersPanel inline', '<GetComfy inWindow', '<StarterModels', '<CivitaiKey', '<ChatPart', '<ClaudeKey', '<AddAccount', '<KeySetup', '<Notes', '<OwnerProfile', '<PostingKey', '<PhoneUpdates bare']) assert.ok(w.includes(part), part)
  for (const p of PARTS) assert.ok(w.includes(`part === '${p}'`) && PART_NAMES[p], p)
  assert.match(w, /onPointerDownOutside=\{e => e\.preventDefault\(\)\}/, 'a click beside it does not throw the setup away')
})

test('one door: Home, Settings and the menu open the same window', () => {
  assert.match(src('components/SetupCheck.tsx'), /openSetup\(helper \? 'helpers' : 'pictures'\)/)
  assert.match(src('components/SettingsSheet.tsx'), /openSetup\(\)/)
  assert.match(src('App.tsx'), /addEventListener\(SETUP_OPEN/)
  assert.equal(cleanPart('chat'), 'chat'); assert.equal(cleanPart('nope'), ''); assert.equal(cleanPart(undefined), '')
})

test('a pasted key leaves the page before it is sent', () => {
  assert.match(src('components/WelcomeOverlay.tsx'), /const put = async \(k: string\) => \{\s*setKey\(''\)\s*const r = await/)
  assert.match(src('components/CivitaiBrowser.tsx'), /const key = text; setText\(''\); const r = await/)
})

test('the window says what is so: a folder that cannot start is not ready, and every saved thing that waits for a restart asks for one', () => {
  const w = src('components/WelcomeOverlay.tsx')
  assert.match(w, /comfy: !!comfy\?\.ok, comfyPercent/)
  assert.match(w, /const restart = notesWait \|\| helperSet \|\| profileSaved \|\| !!comfy\?\.restart/)
  assert.match(w, /Key saved\. Postiz is not running\./)
  assert.match(src('views/Post.tsx'), /addEventListener\(POSTIZ_KEY_CHANGED/)
  assert.match(src('lib/helpers.ts'), /addEventListener\('focus', look\)/)
})

test('a restart is not offered while a download would be cut off', () => {
  assert.match(src('components/WelcomeOverlay.tsx'), /restart && !downloading\s*\n?\s*\? <>/)
})
