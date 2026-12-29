// The first script stays small: what only some pages need is loaded when it is needed. This walks the static imports
// from main.tsx, so it fails as soon as a heavy file is pulled back in.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const src = fileURLToPath(new URL('../src/', import.meta.url))
const resolve = (from: string, spec: string) => {
  const base = path.resolve(path.dirname(from), spec)
  return [base, base + '.ts', base + '.tsx', path.join(base, 'index.ts'), path.join(base, 'index.tsx')].find(f => fs.existsSync(f) && fs.statSync(f).isFile())
}
function firstScript(): string[] {
  const seen = new Set<string>(), todo = [path.join(src, 'main.tsx')]
  while (todo.length) {
    const f = todo.pop()!
    if (seen.has(f)) continue
    seen.add(f)
    if (!/\.tsx?$/.test(f)) continue
    const code = fs.readFileSync(f, 'utf8')
    for (const m of code.matchAll(/^(?:import|export)\s+(?!type\b)(?:[^'"]*?\bfrom\s+)?['"](\.[^'"]+)['"]/gm)) {
      const hit = resolve(f, m[1]); if (hit) todo.push(hit)
    }
  }
  return [...seen].map(f => f.replace(/\\/g, '/').replace(/.*\/renderer2\/src\//, '').replace(/.*\/config\//, 'config/'))
}

test('pages, windows over them and long lists are not in the first script', () => {
  const files = firstScript()
  assert.ok(files.includes('App.tsx') && files.includes('views/Home.tsx') && files.length > 40, 'the walk works')
  for (const heavy of ['config/credits.json', 'config/model-presets.json', 'components/ModelsGrid.tsx', 'components/CivitaiBrowser.tsx', 'components/ChatPanel.tsx', 'components/CommandPalette.tsx',
    'components/WelcomeOverlay.tsx', 'components/AccountsPanel.tsx', 'components/RecipeLauncher.tsx', 'components/TemplateGallery.tsx', 'views/Projects.tsx', 'views/Editor.tsx', 'views/Lyrics.tsx']) assert.ok(!files.includes(heavy), heavy + ' is loaded with the first screen')
})
