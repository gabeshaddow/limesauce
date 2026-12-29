import React, { lazy, Suspense } from 'react'
import { ArrowLeft, ArrowUpRight, Scissors, Clapperboard, Images, Database, Brain, UsersRound, FolderKanban, Music, UserRound, type LucideIcon } from 'lucide-react'

const TASK_ICONS: Record<string, LucideIcon> = { outputs: Images, models: Database, memory: Brain, kits: UsersRound, projects: FolderKanban }
const RECIPE_ICONS: Record<string, LucideIcon> = { 'long-to-shorts': Scissors, 'release-song': Music, 'character-reel': UserRound }
import { PRIMARY_DESTINATIONS } from '../lib/railNav'
import { TASK_LINKS, type RouteView, primaryForView, routeId } from '../lib/routes'
import type { Workspace } from '../lib/api'
import { CreateCards, IconTile } from './CreateCards'
import { RECIPE_IDS, RECIPE_TITLES, RECIPE_HINTS, launchRecipe } from '../lib/recipes'

const TemplateGallery = lazy(() => import('./TemplateGallery').then(m => ({ default: m.TemplateGallery })))

/** One place to go: a coloured icon, its name and a few words. Library and Tools use this card; Create has pictures. */
export function TaskCard({ icon, n = 0, label, hint, onClick, ...data }: { icon: LucideIcon; /** Which colour the icon gets. */ n?: number; label: string; hint: string; onClick: () => void } & Record<`data-${string}`, string>) {
  return <button {...data} onClick={onClick} className="card group flex items-center gap-3 border border-line p-3 text-left active:scale-[0.99] motion-reduce:transform-none">
    <IconTile icon={icon} n={n} />
    <span className="min-w-0 flex-1">
      <span className="block text-section font-semibold text-ink">{label}</span>
      <span className="block text-body text-dim">{hint}</span>
    </span>
  </button>
}
/** Task links open existing workspaces; these are not generation templates. */
export function TaskDestination({ primary, workspaces, onPick }: { primary: 'create' | 'library'; workspaces: Workspace[]; onPick: (id: string) => void }) {
  const destination = PRIMARY_DESTINATIONS.find(p => p.id === primary)!
  const tasks = TASK_LINKS.filter(t => t.primary === primary)
  return <section className="page" aria-labelledby={`${primary}-title`}>
    <div className="page-inner" data-width="wide">
      <header className="mb-4">
        <h1 id={`${primary}-title`} className="page-title">{destination.label}</h1>
        <p className="page-sub text-dim mt-2">{primary === 'create' ? 'Pick what you want to make.' : 'Everything you made or saved.'}</p>
      </header>
      {primary === 'create' ? <CreateCards onPick={onPick} />
        : <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {tasks.map((t, i) => <TaskCard key={t.id} data-task={t.id} n={i} icon={TASK_ICONS[t.id] || ArrowUpRight} label={t.label} hint={t.hint} onClick={() => onPick(t.id)} />)}
        </div>}
      {/* Do it all for me (recipes): whole jobs from one start. The same launcher the palette opens (estimate first, then Start). */}
      {primary === 'create' && <section className="mt-6" aria-labelledby="create-recipes" data-create-recipes>
        <h2 id="create-recipes" className="text-section font-semibold text-ink">Do it all for me</h2>
        <p className="text-body text-dim mt-1">One press does every step. You see how long it takes first. Nothing is posted.</p>
        <div className="mt-3 grid grid-cols-1 md:grid-cols-3 gap-4">
          {RECIPE_IDS.map((id, i) => <button key={id} data-recipe={id} onClick={() => launchRecipe(id)} className="card group flex items-center gap-3 border border-line p-3 text-left active:scale-[0.99] motion-reduce:transform-none">
            <IconTile icon={RECIPE_ICONS[id] || Clapperboard} n={i + 1} />
            <span className="min-w-0 flex-1">
              <span className="block text-section font-semibold text-ink">{RECIPE_TITLES[id]}</span>
              <span className="block text-body text-dim">{RECIPE_HINTS[id].charAt(0).toUpperCase() + RECIPE_HINTS[id].slice(1)}.</span>
            </span>
          </button>)}
        </div>
      </section>}
      {/* Templates the owner imported. None ships with the app, so this draws nothing on a fresh install. */}
      {primary === 'create' && <div className="mt-10 empty:hidden" data-create-templates><Suspense fallback={null}><TemplateGallery embedded ownOnly /></Suspense></div>}
    </div>
  </section>
}
export function RouteContext({ view, crumb, workspaces, canGoBack, onBack, onPick }: { view: RouteView; /** The name of the open tool. */ crumb?: string; workspaces: Workspace[]; canGoBack: boolean; onBack: () => void; onPick: (id: string) => void }) {
  const primary = primaryForView(view)
  const destination = PRIMARY_DESTINATIONS.find(p => p.id === primary)!
  const id = routeId(view)
  const task = TASK_LINKS.find(t => t.id === id)
  const contextual = !(['home', 'create', 'library', 'studioiq', 'fleet', 'studio', 'music', 'tools'].includes(view.type))
  return <div data-route-context className="shrink-0 flex flex-wrap items-center gap-3 px-4 sm:px-6 pb-2">
    {/* Pulled left by its own padding, so the arrow sits on the same edge as every title below it. */}
    <button className="btn btn-sm btn-ghost -ml-3" onClick={onBack} disabled={!canGoBack && !contextual} aria-label="Back"><ArrowLeft size={14} />Back</button>
    <button className="min-h-6 text-body text-dim hover:text-ink" onClick={() => onPick(primary)}>{destination.label}</button>
    {(contextual || crumb) && <><span aria-hidden className="text-faint">/</span><span className="text-body font-medium" aria-current="page">{crumb || task?.label || (view.type === 'projects' ? 'Projects' : id)}</span></>}
  </div>
}
