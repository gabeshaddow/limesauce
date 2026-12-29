// Run: node --test tests/brandLogo.test.ts
// The LimeSauce logo: one component, used wherever the brand shows, with readable colours in both themes.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'

const read = (f: string) => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8')

test('the rail, Welcome and Credits use the one logo component; the old play mark is gone', () => {
  assert.equal(fs.existsSync(new URL('../src/components/shell/BrandMark.tsx', import.meta.url)), false)
  const rail = read('src/components/shell/Rail.tsx')
  assert.match(rail, /<LimeSauceLogo size=\{28\} sub="Made on this PC"/)
  assert.match(rail, /aria-label="Expand menu"><LimeMark size=\{26\} \/>/, 'collapsed rail shows the mark only')
  assert.match(read('src/components/WelcomeOverlay.tsx'), /<LimeMark size=\{24\} \/>/)
  assert.match(read('src/components/Credits.tsx'), /<LimeSauceLogo size=\{28\}/)
  const logo = read('src/components/brand/LimeSauceLogo.tsx')
  assert.match(logo, /size <= 24 \? markSmallUrl : markUrl/, 'small sizes switch to the simplified mark')
  assert.match(logo, /text-brand-lime">Lime<\/span><span className="text-brand-sauce">Sauce/)
  assert.match(logo, /className="sr-only">LimeSauce</, 'screen readers hear the name once')
})

test('wordmark colours: logo lime and off-white on dark, deeper lime and near black on light', () => {
  const css = read('src/design/tokens.css')
  const light = css.slice(css.indexOf(':root[data-theme="light"]'))
  assert.match(css, /--color-brand-lime: #b4fe02;/)
  assert.match(css, /--color-brand-sauce: #f8faee;/)
  assert.match(light, /--color-brand-lime: #437600;/)
  assert.match(light, /--color-brand-sauce: #141810;/)
  assert.match(light, /--brand-mark-edge: drop-shadow/)
})

test('page icon and boot splash use the lime mark file that ships with the build', () => {
  const html = read('index.html')
  assert.match(html, /<link rel="icon" type="image\/svg\+xml" href="\.\/limesauce-mark\.svg" \/>/)
  assert.match(html, /<img class="ls-boot-mark" src="\.\/limesauce-mark\.svg"/)
  const svg = read('public/limesauce-mark.svg')
  assert.match(svg, /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" viewBox="188 330 450 450">/)
  assert.doesNotMatch(svg, /<image|href="http/)
})
