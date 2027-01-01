import React, { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Coffee, MessageSquare, Search, Brain, HardDrive, Sparkles, Plug, Clock3, Circle, FolderKanban, Settings2, Menu, Wrench, ScrollText, SunMoon } from 'lucide-react'
import { StatusStrip } from './components/panels'
import { NewVersion } from './components/NewVersion'
import { RAIL_ICONS } from './components/shell/railIcons'
import { Rail } from './components/shell/Rail'
import { Tooltip, TooltipProvider } from './design/ui/tooltip'
import { requestHandoff } from './lib/handoff'
import { activeRailEntry, shellSubnav } from './lib/railNav'
import { Kbd } from './components/ui'
import { ActivityTray } from './components/ActivityTray'
import { ModelPicker } from './components/ModelPicker'
import { CHAT_NOW, openChat, type ChatNow } from './lib/chatModel'
import { GithubMark, ProfileMenu } from './components/ProfileMenu'
import type { PaletteAction } from './components/CommandPalette'
import { hasSeenWelcome } from './lib/welcomeSeen'
import { SETUP_OPEN, cleanPart, type PartId } from './lib/setupWindow'
import { openCredits } from './lib/openCredits'
import { HelpersHost } from './components/GetHelpers'
import { openGetHelpers } from './lib/helpers'
import { OPEN_PAGE_EVENT } from './lib/kits'
import { Home } from './views/Home'
import maker from '../../config/maker.json' with { type: 'json' }
import { ThemeProvider } from './lib/theme'
import { ErrorBoundary, ViewStatus } from './components/ErrorBoundary'
import { cc, MissionData, LlmStatus, AppStatus, Workspace, IntegrationRecord, type OwnerProfile } from './lib/api'
import { resolveRoute, routeHash, primaryForView, paneKey, sectionForView, type RouteView } from './lib/routes'
import { destinationById, sectionLabel } from './lib/routeContract'
import { palettePlaces } from './lib/palettePlaces'
import { projectsApi, type ProjectSummary } from './lib/projects'
import { TaskDestination, RouteContext } from './components/TaskNavigation'
import configuredWorkspaces from '../../config/workspaces.json'
import { usePaths } from './lib/paths'
import { paletteCapabilities } from './lib/capabilities'
import { RECIPE_IDS, RECIPE_TITLES, RECIPE_HINTS, launchRecipe } from './lib/recipes'
import { PaneVisible, usePoll } from './lib/visibility'
import { toolPaletteEntries, type ToolCard, pickTool, toolPlaces } from './lib/tools'

// v3 Phase 2: every view except Home loads on first open (route-level code splitting).
const StudioIQ = lazy(() => import('./views/StudioIQ').then(m => ({ default: m.StudioIQ })))
const Post = lazy(() => import('./views/Post').then(m => ({ default: m.Post })))
const Kits = lazy(() => import('./views/Kits').then(m => ({ default: m.Kits })))
const Clips = lazy(() => import('./views/Clips').then(m => ({ default: m.Clips })))
const CreativeStudio = lazy(() => import('./views/CreativeStudio').then(m => ({ default: m.CreativeStudio })))
const Upscaler = lazy(() => import('./views/Upscaler').then(m => ({ default: m.Upscaler })))
const LibraryOutputs = lazy(() => import('./views/LibraryOutputs').then(m => ({ default: m.LibraryOutputs })))
const MusicHub = lazy(() => import('./views/MusicHub').then(m => ({ default: m.MusicHub })))
const Agents = lazy(() => import('./views/Agents'))
const MemoryWorkspace = lazy(() => import('./views/MemoryWorkspace'))
const Lyrics = lazy(() => import('./views/Lyrics'))
const Editor = lazy(() => import('./views/Editor').then(m => ({ default: m.Editor })))
const BRoll = lazy(() => import('./views/BRoll').then(m => ({ default: m.BRoll })))
const Tools = lazy(() => import('./views/Tools').then(m => ({ default: m.Tools })))
const Projects = lazy(() => import('./views/Projects').then(m => ({ default: m.Projects })))
const ModelsGrid = lazy(() => import('./components/ModelsGrid').then(m => ({ default: m.ModelsGrid })))
const SecurityGate = lazy(() => import('./components/SecurityGate'))
const VaultGate = lazy(() => import('./components/VaultSetup').then(m => ({ default: m.VaultGate })))
// Panels that open over any page. They load right after the first screen, so the first script stays small.
const ChatPanel = lazy(() => import('./components/ChatPanel').then(m => ({ default: m.ChatPanel })))
const CommandPalette = lazy(() => import('./components/CommandPalette').then(m => ({ default: m.CommandPalette })))
const SettingsSheet = lazy(() => import('./components/SettingsSheet').then(m => ({ default: m.SettingsSheet })))
const RecipeLauncherHost = lazy(() => import('./components/RecipeLauncher').then(m => ({ default: m.RecipeLauncherHost })))
const AccountsHost = lazy(() => import('./components/AccountsPanel').then(m => ({ default: m.AccountsHost })))
const CreditsHost = lazy(() => import('./components/Credits').then(m => ({ default: m.CreditsHost })))
const WelcomeOverlay = lazy(() => import('./components/WelcomeOverlay').then(m => ({ default: m.WelcomeOverlay })))

type View = RouteView

export default function App() {
  return (
    <AppShell />
  )
}

function AppShell() {
  const [view, setCurrentView] = useState<View>(() => resolveRoute(window.location.hash, configuredWorkspaces).view)
  const [unknownRoute, setUnknownRoute] = useState<string | undefined>(() => resolveRoute(window.location.hash, configuredWorkspaces).unknown)
  const [historyDepth, setHistoryDepth] = useState(0)
  const depthRef = useRef(0)
  // Every explicit Figgsfield open (rail, palette, home link, back button) re-lands on
  // the composer. The studio canvas stays mounted for the whole session, so without this
  // signal the last disclosure (e.g. the templates gallery) sticks across navigation.
  // Deep links that carry a model or tab still win: CreativeStudio applies those effects
  // after the open-signal reset.
  const [studioOpenSignal, setStudioOpenSignal] = useState(0)
  const setView = (next: View) => {
    if (next.type === 'mission') next = { type: 'home' }
    if (next.type === 'studio') setStudioOpenSignal(n => n + 1)
    const hash = routeHash(next)
    if (hash !== window.location.hash) {
      depthRef.current += 1
      window.history.pushState({ ccNavigation: true, depth: depthRef.current }, '', hash)
      setHistoryDepth(depthRef.current)
    }
    setUnknownRoute(undefined)
    setCurrentView(next)
  }
  // A Tools link that named a tool that does not exist: fix the address in place (no new history entry).
  const correctTool = useCallback((id: string | null) => {
    const next: View = id ? { type: 'tools', tool: id } : { type: 'tools' }
    window.history.replaceState(window.history.state, '', routeHash(next))
    setCurrentView(v => (v.type === 'tools' ? next : v))
  }, [])
  // Keep-alive for generation views: once opened they stay mounted (hidden) so in-progress work survives tab switches.
  const [kept, setKept] = useState<{ music?: boolean; studio?: boolean; clips?: boolean }>({})
  useEffect(() => {
    // 'mission' (rail alias for the app itself) lands on Home now that the DeepSeek harness page is gone.
    if (view.type === 'mission') { setView({ type: 'home' }); return }
    if (view.type === 'music' && !kept.music) setKept(k => ({ ...k, music: true }))
    if (view.type === 'clips' && !kept.clips) setKept(k => ({ ...k, clips: true }))
    if (view.type === 'studio') {
      if (!kept.studio) setKept(k => ({ ...k, studio: true }))
      // An explicit deep link (model or tab) re-opens the studio on that model/tab; plain navigation keeps state.
      // Deep links (model or tab) are applied by CreativeStudio's own effects; never remount, a render may be running.
    }
  }, [view])
  // Generic keep-alive: remember every page opened this session and keep it mounted.
  const viewKey = paneKey
  const [visited, setVisited] = useState<Record<string, true>>({})
  useEffect(() => {
    const k = viewKey(view)
    setVisited(m => m[k] ? m : { ...m, [k]: true })
  }, [view])
  const curKey = viewKey(view)
  const pane = (k: string, node: React.ReactNode) => visited[k]
    ? <div key={k} className="h-full" style={{ display: curKey === k ? undefined : 'none' }}><PaneVisible value={curKey === k}><ErrorBoundary name={k}>{node}</ErrorBoundary></PaneVisible></div>
    : null
  const [data, setData] = useState<MissionData | null>(null)
  const [llm, setLlm] = useState<LlmStatus | undefined>()
  const [apps, setApps] = useState<AppStatus[]>([])
  // Control > Agents runs on Hermes. Unknown (null) shows it; only a confirmed "not installed" hides it.
  const [hermes, setHermes] = useState<boolean | null>(null)
  useEffect(() => { void window.cc?.hermesInstalled?.().then(v => setHermes(!!v)).catch(() => {}) }, [])
  const sectionsOf = useCallback((id: string) => (destinationById(id)?.sections || []).filter(s => !(id === 'control' && s === 'schedule' && hermes === false)), [hermes])
  const [workspaces, setWorkspaces] = useState<Workspace[]>(configuredWorkspaces)
  const [integrations, setIntegrations] = useState<IntegrationRecord[] | null>(null)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [chatOpen, setChatOpen] = useState(false)
  const [chatNow, setChatNow] = useState<ChatNow>('')
  const showChat = useCallback(() => setChatOpen(true), [])
  // The one setup window: helpers, ComfyUI, a model, chat, accounts and extras. Opens by itself once per PC, and again
  // from Home, Settings and the profile menu ('ls:open-setup', lib/setupWindow).
  const [welcomeOpen, setWelcomeOpen] = useState<boolean>(() => { try { return !hasSeenWelcome() } catch { return false } })
  const [setupPart, setSetupPart] = useState<PartId | ''>('')
  useEffect(() => { const h = (e: Event) => { setSetupPart(cleanPart((e as CustomEvent).detail)); setSettingsAt(null); setWelcomeOpen(true) }; window.addEventListener(SETUP_OPEN, h); return () => window.removeEventListener(SETUP_OPEN, h) }, [])
  const [navigationOpen, setNavigationOpen] = useState(false)
  const closeNavigation = useCallback(() => setNavigationOpen(false), [])
  const [pendingNote, setPendingNote] = useState<string | null>(null)
  const [refreshError, setRefreshError] = useState<string | null>(null)
  const paths = usePaths()

  const refresh = useCallback(async () => {
    try {
      const api = cc()
      const [md, ls, as, ig] = await Promise.all([
        api.missionData(),
        api.llmStatus(),
        api.appsStatus(),
        // Phase 4: the topbar pills read the same records as the Integrations view.
        api.integrationsStatus ? api.integrationsStatus().catch(() => null) : Promise.resolve(null),
      ])
      setData(md)
      setLlm(ls)
      setApps(as)
      if (ig && ig.ok && Array.isArray(ig.records)) setIntegrations(ig.records)
      setRefreshError(null)
    } catch (e: any) {
      // D32: a broken cc:mission:data used to show an empty dashboard with no message.
      setRefreshError(e?.message || String(e))
    }
  }, [])

  useEffect(() => {
    cc().config().then(c => {
      setWorkspaces(c?.workspaces || [])
    }).catch(() => {})
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setNavigationOpen(false)
        setPaletteOpen(o => !o)
      }
      if (e.key === 'Escape') setPaletteOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey) }
  }, [])
  // Shell status every 20 s while the window shows (paused when minimized).
  usePoll(refresh, 20000)

  const openApp = (id: string) => { cc().openApp(id) }

  const activeId = primaryForView(view)
  // The active destination's one-level section selector data (from the committed contract).
  const activeDest = destinationById(activeId)
  const activeSection = sectionForView(view)
  const railActive = activeRailEntry(activeId, activeSection)
  
  // Project records are palette-addressable like every other record (project:ID).
  const [projRows, setProjRows] = useState<ProjectSummary[]>([])
  // Only the palette needs them: load when it opens (and every 30 s while it stays open), not in the background.
  usePoll(() => projectsApi.list().then(r => { if (r.ok) setProjRows(r.projects || []) }).catch(() => {}), 30000, paletteOpen)

  // Tool cards (the apps on this PC) for the palette's "Tools · <name>" entries. Like the project
  // records, they load when the palette opens; the four quick tools are listed without waiting.
  const [toolCards, setToolCards] = useState<ToolCard[]>([])
  // Whether Knowledge has a vault (same check as its setup screen). An older bridge without the check counts as yes.
  const [vaultFound, setVaultFound] = useState(false)
  useEffect(() => {
    if (!paletteOpen) return
    const status = cc().vaultSetup
    if (!status) { setVaultFound(true); return }
    void status('status').then(r => setVaultFound(r?.found !== false)).catch(() => setVaultFound(false))
  }, [paletteOpen])
  usePoll(() => { const list = cc().toolsList; return list ? list('tools').then(l => { if (Array.isArray(l)) setToolCards(l as ToolCard[]) }).catch(() => {}) : Promise.resolve() }, 30000, paletteOpen || activeId === 'tools')
  // Tools: its pills are the tools themselves, so one click goes from any tool to the next. Other places: their sections.
  const openTool = view.type === 'tools' ? pickTool(view.tool, toolCards.length ? toolCards : null) : null
  const toolRow = activeId === 'tools' ? toolPlaces(toolCards) : []
  const subnav = activeId === 'tools' ? { owner: 'tools', items: toolRow.map(t => ({ key: t.id, to: t.to, label: t.label, active: t.id === (view.type === 'post' ? 'post' : openTool) })) }
    : activeDest ? shellSubnav(activeDest.id, activeSection, sectionsOf) : { owner: '', items: [] }
  const subnavOwner = destinationById(subnav.owner)

  // Command palette: Pages = one entry per place (lib/palettePlaces.ts), every tool and every
  // project record. Direct jumps, no parent traversal. Actions = things that do something.
  const palettePages: PaletteAction[] = useMemo(() => {
    const pages: PaletteAction[] = []
    for (const p of palettePlaces(workspaces, sectionsOf)) {
      const Icon = RAIL_ICONS[p.icon] || Circle
      pages.push({ kind: 'page' as const, label: p.label, hint: p.hint, keywords: p.keywords, icon: <Icon size={14} />, run: () => pickRef.current(p.route) })
    }
    // One entry per tool: each opens that tool directly on the Tools page.
    for (const t of toolPaletteEntries(toolCards)) {
      pages.push({ kind: 'page' as const, label: t.label, hint: t.hint, keywords: t.keywords, icon: <Wrench size={14} />, run: () => pickRef.current(t.to) })
    }
    for (const p of projRows) {
      pages.push({ kind: 'page' as const, label: 'Project · ' + p.title, hint: 'project record', icon: <FolderKanban size={14} />, run: () => pickRef.current('project:' + p.id) })
    }
    return pages
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaces, projRows, sectionsOf, toolCards])

  const paletteActions: PaletteAction[] = useMemo(() => [
    // Recipes: whole workflows from one button (estimate, one Start, one review in Waiting for you).
    ...RECIPE_IDS.map(id => ({ label: RECIPE_TITLES[id], hint: RECIPE_HINTS[id], icon: <Sparkles size={14} />, keywords: 'recipe do it all for me shorts captions drafts lyric video clips titles thumbnail character reel', run: () => launchRecipe(id) })),
    { label: 'Light or dark', hint: 'Switch the look of the app', keywords: 'light mode dark mode theme appearance color bright night', icon: <SunMoon size={14} />, run: () => window.dispatchEvent(new Event('ls:flip-theme')) },
    { label: 'Settings', hint: 'Setup, look, folders, accounts and notifications', keywords: 'setup set up install ffmpeg comfyui engine missing folder folders password lock name profile phone notifications shortcuts options preferences', icon: <Settings2 size={14} />, run: () => openSettingsRef.current() },
    { label: 'Get helpers', hint: 'The free programs for clips, lyric videos and links', keywords: 'helper helpers ffmpeg yt-dlp whisper word listener missing install download', icon: <Wrench size={14} />, run: () => openGetHelpers() },
    { label: 'Credits', hint: 'Everything LimeSauce is built with', keywords: 'licence license about fonts programs', icon: <ScrollText size={14} />, run: () => openCredits() },
    { label: 'Open models folder', icon: <HardDrive size={14} />, run: () => { if (paths?.modelsRoot) cc().openPath(paths.modelsRoot) } },
    // Only when Notes has a vault to open; a fresh install sets one up in Notes first.
    ...(vaultFound ? [{ label: 'Open Obsidian vault', hint: 'Your notes in their own app', icon: <Brain size={14} />, run: () => openApp('obsidian') }] : []),
  ], [paths, vaultFound])

  const pick = (id: string) => {
    setNavigationOpen(false)
    const target = resolveRoute(id, workspaces)
    setView(target.view)
    setUnknownRoute(target.unknown)
  }
  // Any page can open another by id (lib/kits.ts openKitsPage: the kit pickers' 'Make one' link).
  const pickRef = useRef(pick); pickRef.current = pick
  const back = () => {
    if (depthRef.current > 0) window.history.back()
    else pick(primaryForView(view))
  }
  const backRef = useRef(back); backRef.current = back
  // Settings is a window over the page you are on: one click from anywhere, and the page underneath stays put.
  const [settingsAt, setSettingsAt] = useState<string | null>(null)
  // Agents needs the Hermes program: an old link to it opens Activity where there is none.
  const controlView = useMemo(() => view.type !== 'fleet' ? undefined : view.tab === 'schedule' && hermes === false ? { ...view, tab: 'live' as const } : view, [view, hermes])
  // An old link (#/control?settings=1) still opens it.
  useEffect(() => { if (view.type === 'fleet' && view.settings) setSettingsAt('') }, [view])
  // A button in Settings that opens a page shows that page, not Settings still on top of it.
  useEffect(() => { const h = () => { if (!window.location.hash.includes('settings=1')) setSettingsAt(null) }; window.addEventListener('hashchange', h); return () => window.removeEventListener('hashchange', h) }, [])
  const openSettings = (section = '') => { setNavigationOpen(false); setSettingsAt(section) }
  const openSettingsRef = useRef(openSettings); openSettingsRef.current = openSettings
  // Any page can ask for Settings, and name the page of it (components/NeedsSetup.tsx openSettingsOn).
  useEffect(() => { const h = (e: Event) => { const at = (e as CustomEvent).detail; openSettingsRef.current(typeof at === 'string' ? at : '') }; window.addEventListener('ls:open-settings', h); return () => window.removeEventListener('ls:open-settings', h) }, [])
  useEffect(() => { window.history.replaceState({ ccNavigation: true, depth: 0 }, '', window.location.href) }, [])
  useEffect(() => {
    const restore = () => {
      const target = resolveRoute(window.location.hash, workspaces)
      depthRef.current = window.history.state?.ccNavigation ? window.history.state.depth : 0
      setHistoryDepth(depthRef.current)
      if (target.view.type === 'studio') setStudioOpenSignal(n => n + 1)
      setCurrentView(target.view); setUnknownRoute(target.unknown)
    }
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || paletteOpen || [...document.querySelectorAll('[role="dialog"], dialog[open], [role="alertdialog"]')].some(el => el.getClientRects().length > 0)) return
      if (e.target instanceof Element && e.target.closest('input,textarea,select,[contenteditable="true"]')) return
      if (!['home', 'create', 'library', 'studio', 'studioiq', 'fleet', 'music', 'tools'].includes(view.type)) { e.preventDefault(); pickRef.current(primaryForView(view)) }
    }
    window.addEventListener('popstate', restore); window.addEventListener('hashchange', restore); window.addEventListener('keydown', escape)
    return () => { window.removeEventListener('popstate', restore); window.removeEventListener('hashchange', restore); window.removeEventListener('keydown', escape) }
  }, [workspaces, view, paletteOpen])
  useEffect(() => { const h = (e: Event) => { const id = (e as CustomEvent).detail; if (typeof id === 'string') pickRef.current(id) }; window.addEventListener(OPEN_PAGE_EVENT, h); return () => window.removeEventListener(OPEN_PAGE_EVENT, h) }, [])

  // Owner profile (owner.json, Settings > Profile): the top bar shows the GitHub + X links from it.
  // Read on start and every 20 s (a local file read), so a change in Settings shows without a restart.
  const [owner, setOwner] = useState<OwnerProfile | null>(null)
  useEffect(() => {
    const ask = cc().owner
    if (!ask) return
    let live = true
    const load = () => { void ask('get').then(r => { if (live && r && r.ok) setOwner(r.owner || null) }).catch(() => {}) }
    load()
    const t = window.setInterval(load, 20000)
    return () => { live = false; window.clearInterval(t) }
  }, [])

  return (
    <ThemeProvider>
    <TooltipProvider delayDuration={300}>
    <div className="h-full flex flex-col relative z-10">
      {/* top bar */}
      {/* body: rail on the left, header + page on the right */}
      <div className="flex-1 flex min-h-0">
        <Rail
          mobileOpen={navigationOpen}
          onClose={closeNavigation}
          active={railActive}
          onPick={pick}
          onProfile={() => openSettings('profile')}
          modelsTotal={data?.modelsTotal}
          models={data?.models}
        />
        {navigationOpen && <button className="fixed inset-0 bg-bg/80 z-40 md:hidden" aria-label="Close navigation" onClick={() => setNavigationOpen(false)} />}
        <div className="flex-1 min-w-0 min-h-0 flex flex-col" {...(navigationOpen ? { inert: '' } : {})}>
        <header className="h-[60px] shrink-0 flex items-center gap-2 px-4 sm:px-6 relative z-20">
          <div className="md:hidden"><button className="btn btn-ghost btn-icon" aria-expanded={navigationOpen} aria-controls="primary-navigation" aria-label="Menu" onClick={() => setNavigationOpen(o => !o)}><Menu size={16} aria-hidden="true" /></button></div>
          <button onClick={() => setPaletteOpen(true)} aria-label="Search or make anything" className="header-search min-w-0 flex-[6] max-w-[560px]">
            <Search size={16} aria-hidden="true" />
            <span className="flex-1 truncate text-left text-body">Search or make anything</span>
            <span className="hidden md:inline"><Kbd>Ctrl K</Kbd></span>
          </button>
          <ModelPicker />
          <Tooltip label={chatOpen ? 'Close chat' : 'Chat'} side="bottom"><button className="btn btn-ghost btn-icon relative" aria-label={'Chat' + CHAT_NOW[chatNow]} aria-pressed={chatOpen} data-chat-toggle onClick={() => (chatOpen ? setChatOpen(false) : openChat())}><MessageSquare size={16} aria-hidden="true" />{chatNow && <span className="chat-dot" data-now={chatNow} aria-hidden="true" />}</button></Tooltip>
          <div className="flex-1" />
          <ActivityTray onOpen={() => setView({ type: 'fleet', tab: 'live' })} onOpenJob={(job) => setView({ type: 'fleet', tab: 'live', job })} onOpenNeeds={() => setView({ type: 'fleet', tab: 'needs' })} onOpenPage={pick}
            footer={<div className="flex flex-wrap gap-2"><StatusStrip data={data} llm={llm} apps={apps} integrations={integrations} onOpenIntegrations={() => setView({ type: 'fleet', tab: 'health' })} /></div>} />
          <NewVersion />
          {owner?.github && (
            <Tooltip label={'GitHub: ' + owner.github} side="bottom">
              <a className="btn btn-ghost btn-icon" href={'https://github.com/' + owner.github} target="_blank" rel="noreferrer" aria-label={'GitHub: ' + owner.github} data-profile-github><GithubMark size={16} /></a>
            </Tooltip>
          )}
          {maker.coffeeUrl && (
            <Tooltip label="Buy me a coffee" side="bottom">
              <a className="btn btn-ghost btn-icon" href={maker.coffeeUrl} target="_blank" rel="noreferrer" aria-label="Buy me a coffee" data-maker-coffee><Coffee size={16} aria-hidden="true" /></a>
            </Tooltip>
          )}
          <Tooltip label="Settings" side="bottom"><button className="btn btn-ghost btn-icon" onClick={() => openSettings()} aria-label="Settings" data-open-settings-global><Settings2 size={16} aria-hidden="true" /></button></Tooltip>
          <ProfileMenu owner={owner} onOpenSettings={() => openSettings()} onShowAbout={() => { setSetupPart('you'); setWelcomeOpen(true) }} />
        </header>
        <RouteContext view={view} crumb={openTool ? toolRow.find(t => t.id === openTool)?.label : activeSection && ['studioiq', 'fleet'].includes(view.type) ? sectionLabel(activeSection) : undefined} workspaces={workspaces} canGoBack={historyDepth > 0} onBack={() => backRef.current()} onPick={pick} />
        {/* The Tools list has a card per tool, so its pills wait until a tool is open. */}
        {subnavOwner && view.type !== 'create' && !(view.type === 'tools' && !openTool) && subnav.items.length > 1 && railActive === subnavOwner.id && (
          // The destination's one-level section selector (segmented pills, not a
          // tab tree): declared by config/route-aliases.json, one per destination.
          <div className="shrink-0 px-4 sm:px-6 pb-3"><div className="subnav-track" role="group" aria-label={subnavOwner.label + ' sections'}>
            {subnav.items.map(it => {
              const active = it.active
              return (
                <button key={it.key} data-section={it.key} aria-pressed={active} onClick={() => pick(it.to)} className="subnav-pill">
                  {it.label || sectionLabel(it.key)}
                </button>
              )
            })}
          </div></div>
        )}
        <main id="workspace-content" tabIndex={-1} className="flex-1 min-w-0 min-h-0 overflow-y-auto overscroll-contain relative" data-primary={activeId}>
          {unknownRoute && <div role="status" className="m-4 p-3 rounded-lg border border-line text-body text-dim">There is no page called “{unknownRoute}”. This is Home. Use the search at the top to find what you need.</div>}
          {refreshError && !data && <ViewStatus kind="error" message={'Status refresh failed: ' + refreshError} onRetry={refresh} className="m-3" />}
          {/* One boundary per routed view (keyed on the view id, so a crash in
              one view resets when you move to another). */}
          {pane('create', <TaskDestination primary="create" workspaces={workspaces} onPick={pick} />)}
          {pane('outputs', <LibraryOutputs />)}
          {pane('home', (
            <Home
              onOpenStudio={(modelId) => setView({ type: 'studio', modelId })}
              onOpenModels={() => setView({ type: 'models' })}
              onOpenMission={() => setView({ type: 'home' })}
              onOpenFleet={() => setView({ type: 'fleet' })}
              onOpenMemory={() => setView({ type: 'memory' })}
              onOpenNote={(rel) => { setPendingNote(rel); setView({ type: 'memory' }) }}
              onOpenHiggsfield={() => setView({ type: 'studio' })}
              onOpenPlace={(rail, studioTab) => (rail === 'studio' ? setView({ type: 'studio', tab: studioTab }) : pick(rail))}
            />
          ))}
          {/* Every page stays mounted once opened (hidden when not active). Jobs, renders, uploads and
              chat answers keep running and keep their progress until you cancel them. */}
          {pane('models', <ModelsGrid onStudio={(id) => { requestHandoff({ to: 'studio-model', text: id }); setView({ type: 'studio', modelId: id }) }} handoff={view.type === 'models' ? view : undefined} />)}
          {/* The YuE2 music generator lives in the Music Generator tab, not inside Figgsfield. */}
          {/* Generation views stay mounted once opened (hidden when not active) so an in-progress
              render, picked image or progress bar survives switching tabs. */}
          {kept.clips && <div className="page" style={{ display: view.type === 'clips' ? undefined : 'none' }}><div className="page-inner" data-width="wide"><PaneVisible value={view.type === 'clips'}><ErrorBoundary name="clips"><Clips onNavigate={pick} /></ErrorBoundary></PaneVisible></div></div>}
          {kept.music && <div className="h-full" style={{ display: view.type === 'music' ? undefined : 'none' }}><PaneVisible value={view.type === 'music'}><ErrorBoundary name="music"><MusicHub open={view.type === 'music' ? view.tab : undefined} /></ErrorBoundary></PaneVisible></div>}
          {kept.studio && <div className="h-full" style={{ display: view.type === 'studio' ? undefined : 'none' }}><PaneVisible value={view.type === 'studio'}><ErrorBoundary name="studio"><CreativeStudio initialModelId={view.type === 'studio' ? view.modelId : undefined} initialTab={view.type === 'studio' ? view.tab : undefined} openSignal={studioOpenSignal} /></ErrorBoundary></PaneVisible></div>}
          {pane('fleet', <Agents request={controlView} onNavigate={pick} />)}
          {pane('studioiq', <div className="page"><div className="page-inner" data-width="wide"><StudioIQ tab={view.type === 'studioiq' ? view.tab : undefined} onOpenSection={(s) => pick('youtube?tab=' + s)} /></div></div>)}
          {pane('post', <div className="page"><div className="page-inner" data-width="wide"><Post /></div></div>)}
          {pane('upscale', <Upscaler />)}
          {pane('lyrics', <Lyrics />)}
          {pane('editor', <Editor onNavigate={pick} />)}
          {pane('broll', <BRoll />)}
          {pane('kits', <Kits />)}
          {pane('tools', <Tools tool={view.type === 'tools' ? view.tool : undefined} onCorrect={correctTool} onNavigate={pick} />)}
          {pane('projects', <Projects request={view.type === 'projects' ? view : undefined} onNavigate={pick} />)}
          {pane('memory', <VaultGate><SecurityGate><MemoryWorkspace onOpenPlace={(id) => pickRef.current(id)} pendingNote={pendingNote} onPendingNoteConsumed={() => setPendingNote(null)} /></SecurityGate></VaultGate>)}
        </main>
        </div>
        <Suspense fallback={null}><ChatPanel open={chatOpen} onOpen={showChat} onClose={() => setChatOpen(false)} onNow={setChatNow} onPage={(id) => pickRef.current(id)} /></Suspense>
      </div>

      <Suspense fallback={null}>
      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        actions={paletteActions}
        pages={palettePages}
        onOpenNote={(rel) => { setPendingNote(rel); setView({ type: 'memory' }) }}
        onOpenModels={() => setView({ type: 'models' })}
        models={data?.models || []}
        onAsk={openChat}
        hasNotes={vaultFound}
      />
      <RecipeLauncherHost />
      {settingsAt != null && <SettingsSheet section={settingsAt} onClose={() => setSettingsAt(null)} onOpenSection={s => { setSettingsAt(null); pick(s === 'health' ? 'control?tab=health' : 'control') }} />}
      <AccountsHost />
      <CreditsHost />
      <HelpersHost />
      {welcomeOpen && <WelcomeOverlay start={setupPart} onClose={() => { setWelcomeOpen(false); setSetupPart('') }} onOpenPlace={(place) => pickRef.current(place)} />}
      </Suspense>
    </div>
    </TooltipProvider>
    </ThemeProvider>
  )
}
