import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

// docs/v3/DESIGN.md: one spacing scale, one type scale, one set of corners. A page that hand-types a size fails here.
const src = path.join(import.meta.dirname, '..', 'src')
const all: string[] = []
const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(tsx|css)$/.test(e.name)) all.push(p) } }
walk(src)
const rel = (p: string) => path.relative(src, p).replace(/\\/g, '/')
// Not interface: a copy of a YouTube page, and the logo.
const CONTENT = /SearchMock\.tsx$|LimeSauceLogo\.tsx$|^brand\//
const pages = all.filter(p => !CONTENT.test(rel(p)))

function offenders(files: string[], re: RegExp, ok: (m: RegExpMatchArray) => boolean = () => false) {
  const out: string[] = []
  for (const f of files) {
    const text = fs.readFileSync(f, 'utf8')
    for (const m of text.matchAll(re)) if (!ok(m)) out.push(`${rel(f)}:${text.slice(0, m.index).split('\n').length} ${m[0].trim()}`)
  }
  return out
}
const none = (list: string[], why: string) => assert.equal(list.length, 0, `${why}\n${list.slice(0, 25).join('\n')}`)
const tsx = pages.filter(p => p.endsWith('.tsx')), css = pages.filter(p => p.endsWith('.css') && !p.endsWith('tokens.css'))
const SCALE = [0, 1, 2, 4, 8, 12, 16, 24, 32, 40, 48, 64]

test('pages use the type scale: no hand-typed or stock Tailwind text sizes', () => {
  none(offenders(tsx, /(?<![\w-])text-(?:\[\d[\d.]*px\]|xs|sm|base|lg|xl|\dxl)(?![\w-])/g), 'use text-micro, caption, body, section, lead, heading, title, headline, stat or display')
  none(offenders(css, /(?<![\w-])font-size\s*:\s*[\d.]+px/g), 'use var(--text-...)')
})
test('pages use the spacing scale: 2 4 8 12 16 24 32 40 48 64', () => {
  none(offenders(tsx, /(?<![\w-])(?:p|px|py|pt|pb|pl|pr|m|mx|my|mt|mb|ml|mr|gap|gap-x|gap-y|space-x|space-y)-(?:1\.5|2\.5|3\.5|5|7|9|11)(?![\w.\[-])/g), 'off the scale')
  none(offenders(css, /(?<![\w-])(?:padding|margin|gap|row-gap|column-gap)(?:-\w+)*\s*:\s*([^;{}]+)/g, m => {
    if (/calc|clamp|min\(|max\(/.test(m[1])) return true
    return [...m[1].matchAll(/(?<![\w.-])([\d.]+)px/g)].every(x => SCALE.includes(Number(x[1])) || Number(x[1]) > 40)
  }), 'off the scale')
})
test('pages use the corner scale: 4 8 12 16 and full round', () => {
  none(offenders(tsx, /(?<![\w-])rounded(?:-[trbl]{1,2})?-(?:md|3xl|\[(?:[3-9]|\d\d+)px\])(?![\w-])/g), 'use rounded, rounded-lg, rounded-xl, rounded-2xl or rounded-full')
  none(offenders(css, /(?<![\w-])border-radius\s*:\s*[^;{}]*?(?<![\w.])(\d+)px/g, m => Number(m[1]) <= 2), 'use var(--radius-...)')
})
test('every text size brings its own line height, on the 4 px grid', () => {
  const tokens = fs.readFileSync(path.join(src, 'design', 'tokens.css'), 'utf8')
  for (const m of tokens.matchAll(/--text-(\w+): (\d+)px;/g)) {
    const lh = tokens.match(new RegExp(`--text-${m[1]}--line-height: calc\\((\\d+) / (\\d+)\\)`))
    assert.ok(lh, `--text-${m[1]} has no line height`)
    assert.equal(Number(lh[2]), Number(m[2]), `--text-${m[1]} line height is for another size`)
    assert.equal(Number(lh[1]) % 4, 0, `--text-${m[1]} line height is off the grid`)
    assert.ok(Number(m[2]) >= 11, `--text-${m[1]} is under 11 px`)
  }
})
