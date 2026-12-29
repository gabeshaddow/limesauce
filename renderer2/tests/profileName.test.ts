// The name box and the profile form save into the same owner.json, one right after the other
// (leaving the name box by pressing "Save profile" saves both). Run: node --test tests/profileName.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setProfileName, getProfileName } from '../src/lib/profile.ts'

test('saving the name never writes back an older copy of the rest of the profile', async () => {
  let owner: Record<string, unknown> = { name: 'Old', artist: '', about: '' }
  const kept = new Map<string, string>()
  const g = globalThis as unknown as Record<string, unknown>
  g.localStorage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v) }, removeItem: (k: string) => { kept.delete(k) } }
  // Like main.js: 'get' replies with a copy, 'set' merges what it is given over what is saved.
  const bridge = async (op: string, a?: { owner: Record<string, unknown> }) => {
    if (op === 'set') owner = { ...owner, ...a!.owner }
    return { ok: true, owner: { ...owner } }
  }
  g.window = { cc: { owner: bridge } }
  setProfileName('  New  ')
  void bridge('set', { owner: { artist: 'Sam Rivers', about: 'lofi' } }) // the form, saved at the same moment
  await new Promise(r => setTimeout(r, 5))
  assert.deepEqual(owner, { name: 'New', artist: 'Sam Rivers', about: 'lofi' })
  assert.equal(getProfileName(), 'New')
})
