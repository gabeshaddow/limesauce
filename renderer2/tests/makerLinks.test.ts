import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8')
const maker = JSON.parse(read('../../config/maker.json'))

test('the top bar has the coffee link beside GitHub, and X lives in Music > Xport Studio', () => {
  const app = read('../src/App.tsx'), room = read('../src/components/XportStudio.tsx')
  assert.ok(app.indexOf('data-profile-github') < app.indexOf('data-maker-coffee')); assert.doesNotMatch(app, /x\.com\//)
  assert.match(app, /maker\.coffeeUrl && \(/, 'no link, no button')
  assert.match(room, /data-xport-follow/); assert.match(room, /Follow us for AI news/)
})
test('the coffee link is empty or a real Buy Me a Coffee page', () => {
  assert.match(maker.coffeeUrl, /^$|^https:\/\/(www\.)?(buymeacoffee\.com|coff\.ee)\/[\w.-]+$/); assert.match(maker.x, /^\w{1,15}$/)
})
test('Credits has the coffee button and the five places to follow, all real https pages', () => {
  const pages = [/^https:\/\/www\.youtube\.com\/@/, /^https:\/\/www\.tiktok\.com\/@/, /^https:\/\/www\.instagram\.com\//, /^https:\/\/x\.com\//, /^https:\/\/www\.instagram\.com\//]
  assert.equal(maker.follow.length, pages.length)
  maker.follow.forEach((f: { url: string; handle: string }, i: number) => { assert.match(f.url, pages[i]); assert.ok(f.url.includes(f.handle.slice(1)), 'the link goes to the name shown') })
  assert.equal(read('../src/components/Credits.tsx').split('<MakerLinks />').length, 3, 'in the window and in Settings')
})
