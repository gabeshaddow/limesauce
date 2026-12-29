import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
// The page shell (index.css) plus the one token file (design/tokens.css).
const tokensCss = fs.readFileSync(new URL('../src/design/tokens.css', import.meta.url), 'utf8')
const css = fs.readFileSync(new URL('../src/index.css', import.meta.url), 'utf8') + tokensCss
const ui = fs.readFileSync(new URL('../src/components/ui.tsx', import.meta.url), 'utf8')
const theme = fs.readFileSync(new URL('../src/lib/theme.tsx', import.meta.url), 'utf8')
/** Every css file of the Figgsfield page, joined. */
const figgsfieldCss = () => {
  const ui = new URL('../src/figgsfield/ui/', import.meta.url)
  return (fs.readdirSync(ui, { recursive: true }) as string[]).filter(f => f.endsWith('.css')).map(f => fs.readFileSync(new URL(f.replace(/\\/g, '/'), ui), 'utf8')).join('\n')
}
function palette(light: boolean) {
  const read = (re: RegExp) => Object.fromEntries([...tokensCss.match(re)![1].matchAll(/--color-([\w-]+):\s*(#[\da-f]+)/g)].map(m => [m[1], m[2]]))
  const dark = read(/@theme \{([^}]+)\}/)
  return light ? { ...dark, ...read(/:root\[data-theme="light"\] \{([^}]+)\}/) } : dark
}
function luminance(hex: string) {
  const channels = hex.slice(1).match(/../g)!.map(n => parseInt(n, 16) / 255).map(n => n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4)
  return channels[0] * .2126 + channels[1] * .7152 + channels[2] * .0722
}
function contrast(a: string, b: string) { const x = luminance(a), y = luminance(b); return (Math.max(x, y) + .05) / (Math.min(x, y) + .05) }
test('dark/light semantic text colors meet AA on all shared base surfaces', () => {
  for (const light of [false, true]) {
    const p = palette(light)
    for (const text of ['ink', 'dim', 'faint', 'accent', 'ok', 'warn', 'bad']) for (const surface of ['bg', 'surface', 'elevated']) {
      assert.ok(contrast(p[text], p[surface]) >= 4.5, `${light ? 'light' : 'dark'} ${text}/${surface}: ${contrast(p[text], p[surface])}`)
    }
    for (const surface of ['bg', 'surface', 'elevated']) assert.ok(contrast(p.accent, p[surface]) >= 3, 'focus >= 3:1')
    for (const surface of ['bg', 'surface', 'elevated']) assert.ok(contrast(p['line-strong'], p[surface]) >= 3, 'control edge >= 3:1')
  }
  // Primary buttons: near-black ink on lime (dark), white ink on deep lime (light).
  for (const [ink, fill] of [['#0b1400', '#a3ff12'], ['#0b1400', '#b4ff45'], ['#ffffff', '#4d7c0f'], ['#ffffff', '#436c0c']]) assert.ok(contrast(ink, fill) >= 4.5, fill)
})
test('one accent and foundation scales; old exported components preserved', () => {
  assert.match(css, /--color-accent2: var\(--color-accent\)/)
  for (const duration of ['150ms', '200ms', '250ms']) assert.ok(css.includes(duration))
  for (const n of [4, 8, 12, 16, 20, 24, 32, 40, 48]) assert.ok(css.includes(`${n}px`))
  for (const name of ['Card', 'CardHead', 'StatusDot', 'agentState', 'Kbd', 'EmptyNote', 'Page', 'PageHeader', 'Pill', 'PageLoading', 'EmptyState', 'LoadingState', 'ErrorState', 'SuccessState', 'Skeleton']) assert.match(ui, new RegExp(`export function ${name}\\b`))
  assert.ok(!css.includes('@import "./theme/rune.css"'))
  // One radial gradient only: the pointer spotlight on clickable cards (no decorative glows elsewhere).
  assert.equal(css.match(/radial-gradient/g)?.length || 0, 1)
  assert.ok(css.includes('background: radial-gradient(420px circle at var(--mx, 50%) var(--my, 50%), var(--spot)'))
  assert.match(fs.readFileSync(new URL('../src/figgsfield/ui/base.css', import.meta.url), 'utf8'), /--fg-fill: var\(--action-fill\)/)
})
test('OS and app reduction, opaque focus and accessible state semantics are present', () => {
  assert.match(css, /prefers-reduced-motion: reduce/)
  assert.match(css, /data-motion="static"/)
  assert.match(css, /animation: none !important; transition: none !important/)
  assert.match(css, /:root \.fg-root :focus-visible \{ outline: 2px solid var\(--focus-ring\)/)
  assert.match(theme, /motionPreference \|\| systemReducedMotion/)
  assert.match(theme, /addEventListener\('change', update\)/)
  assert.match(ui, /kind === 'error' \? 'alert'/)
  assert.match(ui, /disabled=\{disabled \|\| busy\}/)
  assert.ok(!ui.includes('shadow-['))
})

test('disabled controls keep readable semantic colors, and narrow Page width has an implementation', () => {
  assert.match(css, /\.btn:disabled \{ opacity: 1; background: var\(--control-disabled-bg\); color: var\(--control-disabled-ink\)/)
  assert.match(css, /--control-disabled-ink: var\(--color-dim\)/)
  assert.match(css, /--control-border: var\(--color-line-strong\)/)
  assert.match(css, /data-width="narrow"\] \{ max-width: 960px/)
  assert.match(css, /text-wrap: balance; overflow-wrap: anywhere/)
})

test('the Figgsfield page takes its colours from the shared tokens', () => {
  const page = figgsfieldCss()
  for (const token of ['var(--color-accent)', 'var(--color-warn)', 'var(--action-fill)', 'var(--action-hover)', 'var(--action-ink)']) assert.ok(page.includes(token), `the page uses ${token}`)
  assert.ok(!/#8b7cf6/i.test(page), 'no purple is left')
})
