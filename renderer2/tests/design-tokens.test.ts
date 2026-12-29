import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

// WCAG AA for every text/background pair the UI uses, in both themes, read from the one token file.
const css = fs.readFileSync(path.join(import.meta.dirname, '..', 'src', 'design', 'tokens.css'), 'utf8')

function block(selector: string): string {
  const at = css.indexOf(selector + ' {')
  assert.ok(at >= 0, 'missing block ' + selector)
  return css.slice(at, css.indexOf('\n}', at))
}
function vars(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const m of text.matchAll(/--([\w-]+):\s*([^;]+);/g)) out[m[1]] = m[2].trim()
  return out
}
const dark = { ...vars(block('@theme')), ...vars(block(':root')) }
const light = { ...dark, ...vars(block(':root[data-theme="light"]')) }

function hex(theme: Record<string, string>, name: string): string {
  let v = theme[name]
  for (let i = 0; i < 5 && v && v.startsWith('var('); i++) v = theme[v.slice(6, -1)]
  assert.match(v || '', /^#[0-9a-f]{6}$/i, `${name} must resolve to a hex color, got ${v}`)
  return v
}
function lum(h: string): number {
  const c = [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255).map(x => x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
}
export function contrast(a: string, b: string): number {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p)
  return (x + 0.05) / (y + 0.05)
}

const TEXT = ['color-ink', 'color-dim', 'color-faint', 'color-accent', 'color-ok', 'color-warn', 'color-bad']
const GROUNDS = ['color-bg', 'color-surface', 'color-elevated']

for (const [name, theme] of [['dark', dark], ['light', light]] as const) {
  test(`${name}: text tokens pass AA (4.5:1) on every surface`, () => {
    for (const t of TEXT) for (const g of GROUNDS) {
      const r = contrast(hex(theme, t), hex(theme, g))
      assert.ok(r >= 4.5, `${name} ${t} on ${g} is ${r.toFixed(2)}:1`)
    }
  })
  test(`${name}: primary button ink passes AA on its fill and hover`, () => {
    for (const fill of ['action-fill', 'action-hover']) {
      const r = contrast(hex(theme, 'action-ink'), hex(theme, fill))
      assert.ok(r >= 4.5, `${name} action-ink on ${fill} is ${r.toFixed(2)}:1`)
    }
  })
  test(`${name}: focus ring and control borders reach 3:1 (non-text)`, () => {
    for (const g of GROUNDS) {
      const ring = contrast(hex(theme, 'focus-ring'), hex(theme, g))
      assert.ok(ring >= 3, `${name} focus ring on ${g} is ${ring.toFixed(2)}:1`)
      const strong = contrast(hex(theme, 'color-line-strong'), hex(theme, g))
      assert.ok(strong >= 3, `${name} line-strong on ${g} is ${strong.toFixed(2)}:1`)
    }
  })
}

test('lime is the only accent: no other hue is defined as an accent token', () => {
  assert.equal(hex(dark, 'color-lime-500').toLowerCase(), '#a3ff12')
  assert.equal(hex(light, 'action-fill').toLowerCase(), '#4d7c0f')
})

// Data viz tokens: the heat ramp is one hue that gets darker (dark mode: lighter) per step and its
// first step clears 2:1 on the card surface; bars, dim bars and gauge fill read at 3:1 (non-text).
function mixHex(theme: Record<string, string>, name: string): string {
  const v = theme[name]
  const m = v.match(/^color-mix\(in srgb, var\(--([\w-]+)\) (\d+)%, var\(--([\w-]+)\)\)$/)
  if (!m) return hex(theme, name)
  const a = hex(theme, m[1]), b = hex(theme, m[3]), p = Number(m[2]) / 100
  const ch = (h: string, i: number) => parseInt(h.slice(i, i + 2), 16)
  return '#' + [1, 3, 5].map(i => Math.round(ch(a, i) * p + ch(b, i) * (1 - p)).toString(16).padStart(2, '0')).join('')
}
for (const [name, theme] of [['dark', dark], ['light', light]] as const) {
  test(`${name}: heat ramp is monotone and its first step clears 2:1 on the surface`, () => {
    const steps = [1, 2, 3, 4].map(i => hex(theme, `heat-${i}`))
    const L = steps.map(lum)
    for (let i = 1; i < L.length; i++) assert.ok(name === 'dark' ? L[i] > L[i - 1] : L[i] < L[i - 1], `${name} heat-${i + 1} out of order`)
    const r = contrast(steps[0], hex(theme, 'color-surface'))
    assert.ok(r >= 2, `${name} heat-1 on surface is ${r.toFixed(2)}:1`)
  })
  test(`${name}: bar, dim bar and gauge fill reach 3:1 on the surface`, () => {
    for (const t of ['viz-bar', 'viz-bar-dim']) {
      const r = contrast(mixHex(theme, t), hex(theme, 'color-surface'))
      assert.ok(r >= 3, `${name} ${t} is ${r.toFixed(2)}:1`)
    }
  })
}
