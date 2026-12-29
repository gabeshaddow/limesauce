// The command palette's Pages list: one entry per place. A place is a destination, a section of
// one, a place inside a page that has its own link (Figgsfield > History), or a task link. A
// section that has a task link is listed once, under the task link's name. Things that used to be
// separate "actions" but only opened a page (Health, Agents and schedule, Ask my brain, Find Shorts
// in a video, Find YouTube keywords, Write post drafts) are search words on that page's entry, so
// typing them still finds the page. Names, hints and words come from the route contract's places.
import { DESTINATIONS, inViewPlaces, place, sectionLabel } from './routeContract.ts'
import { resolveRoute, routeHash, TASK_LINKS } from './routes.ts'
import { paletteCapabilities } from './capabilities.ts'
import type { Workspace } from './api'

export interface PalettePlace { route: string; label: string; hint: string; keywords: string; icon: string }

const where = (route: string, workspaces: Workspace[]) => routeHash(resolveRoute(route, workspaces).view)

export function palettePlaces(workspaces: Workspace[], sectionsOf: (id: string) => string[] = id => DESTINATIONS.find(d => d.id === id)?.sections || []): PalettePlace[] {
  const out: PalettePlace[] = []
  const tasks = TASK_LINKS
  const taskAt = new Set(tasks.map(t => where(t.id, workspaces)))
  for (const d of DESTINATIONS) {
    out.push({ route: d.id, label: d.label, hint: d.hint, keywords: place(d.id).keywords || '', icon: d.id })
    for (const s of sectionsOf(d.id)) {
      const route = d.id + '?tab=' + s
      // The destination's own default and sections with a task link are already listed.
      if (where(route, workspaces) === where(d.id, workspaces) || taskAt.has(where(route, workspaces))) continue
      out.push({ route, label: d.label + ' · ' + sectionLabel(s), hint: place(s).hint || 'Section of ' + d.label, keywords: place(s).keywords || '', icon: d.id })
    }
    for (const p of inViewPlaces().filter(x => x.of === d.id)) {
      out.push({ route: p.route, label: d.label + ' · ' + p.label, hint: p.hint, keywords: p.keywords, icon: d.id })
    }
  }
  for (const t of tasks) {
    const key = t.id === 'memory' ? 'knowledge' : t.id
    const words = place(key).keywords || ''
    // A task link that opens what a destination already opens (Outputs is Library's first screen) is that entry's search word.
    const same = out.find(p => where(p.route, workspaces) === where(t.id, workspaces))
    if (same) { same.keywords = [same.keywords, t.label, words].filter(Boolean).join(' '); continue }
    out.push({ route: t.id, label: t.label, hint: t.hint, keywords: words, icon: t.id })
  }
  // Registry tools that only open a page: their name and hint become search words of that page.
  for (const c of paletteCapabilities().filter(c => c.id !== 'recipe.run')) {
    const at = where(c.page, workspaces)
    const hit = out.find(p => where(p.route, workspaces) === at)
    if (hit) hit.keywords = [hit.keywords, c.label, c.hint].filter(Boolean).join(' ')
  }
  return out
}
