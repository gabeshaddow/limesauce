// LimeSauce left rail: grouped small-caps sections, a pill on the active item,
// collapsible to a slim icon rail. Theme toggle and profile sit at the bottom.
import { useEffect, useRef, useState } from 'react'
import { type LucideIcon, Circle, HardDrive, PanelLeftClose, PanelLeftOpen } from 'lucide-react'
import { RAIL_ICONS } from './railIcons'
import { RAIL_NAV, type RailEntry } from '../../lib/railNav'
import { primaryForTask } from '../../lib/routes'
import { jobsApi, type EngineJob } from '../../lib/jobs'
import { workingPages } from '../../lib/working'
import { summarizeLibrary, libraryLabel } from '../../lib/librarySize'
import { Tooltip } from '../../design/ui/tooltip'
import { cn } from '../../design/ui/cn'
import ThemeSwitcher from '../ThemeSwitcher'
import { LimeMark, LimeSauceLogo } from '../brand/LimeSauceLogo'
import { useProfileName, initialOf } from '../../lib/profile'

const ENTRY_ICONS: Record<string, LucideIcon> = {
  ...RAIL_ICONS,
}
const COLLAPSE_KEY = 'ls-rail-collapsed'

export function Rail({ active, onPick, onProfile, modelsTotal, models, mobileOpen = false, onClose }: {
  active: string
  onPick: (to: string) => void
  onProfile: () => void
  modelsTotal?: number
  models?: { bytes: number }[]
  mobileOpen?: boolean
  onClose?: () => void
}) {
  const [collapsed, setCollapsed] = useState(() => { try { return localStorage.getItem(COLLAPSE_KEY) === '1' } catch { return false } })
  useEffect(() => { try { localStorage.setItem(COLLAPSE_KEY, collapsed ? '1' : '0') } catch {} }, [collapsed])
  const slim = collapsed && !mobileOpen
  const name = useProfileName()

  // Mobile drawer: focus trap and Escape, as before.
  const navRef = useRef<HTMLElement>(null)
  useEffect(() => {
    if (!mobileOpen) return
    const previous = document.activeElement as HTMLElement | null
    const controls = () => [...(navRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') || [])].filter(e => e.getClientRects().length)
    controls()[0]?.focus()
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); onClose?.() }
      if (e.key === 'Tab') {
        const list = controls(), first = list[0], last = list[list.length - 1]
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus() }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus() }
      }
    }
    document.addEventListener('keydown', key, true)
    return () => { document.removeEventListener('keydown', key, true); previous?.focus() }
  }, [mobileOpen, onClose])

  // Running/queued dots per destination (pushed on cc:jobs:changed).
  const [jobs, setJobs] = useState<EngineJob[]>([])
  useEffect(() => {
    let live = true
    jobsApi.list().then(r => { if (live && r.ok) setJobs(r.jobs || []) }).catch(() => {})
    const off = jobsApi.onChanged(j => { if (live) setJobs(j) })
    return () => { live = false; off() }
  }, [])
  const work = new Map<string, { running: number; queued: number }>()
  for (const [id, c] of workingPages(jobs)) {
    const p = primaryForTask(id)
    const n = work.get(p) || { running: 0, queued: 0 }
    work.set(p, { running: n.running + c.running, queued: n.queued + c.queued })
  }
  const workLabel = (id: string) => { const n = work.get(id); return n ? [n.running && `${n.running} working`, n.queued && `${n.queued} queued`].filter(Boolean).join(', ') : '' }

  const item = (e: RailEntry) => {
    const isActive = active === e.id
    const Icon = ENTRY_ICONS[e.id] || Circle
    const busy = !e.section ? work.get(e.destination) : undefined
    const btn = (
      <button
        key={e.id}
        onClick={() => onPick(e.to)}
        aria-current={isActive ? 'page' : undefined}
        aria-label={slim ? e.label + (busy ? `, ${workLabel(e.destination)}` : '') : undefined}
        data-primary-destination={e.section ? undefined : e.id}
        data-rail-entry={e.id}
        className={cn('rail-item group relative flex w-full items-center rounded-full text-left transition-colors',
          slim ? 'h-10 justify-center' : 'h-10 gap-3 pl-3 pr-3',
          isActive ? 'is-active text-ink' : 'text-dim hover:bg-elevated hover:text-ink')}
      >
        <Icon size={16} strokeWidth={1.75} className={cn('shrink-0', isActive ? 'text-accent' : 'text-faint group-hover:text-dim')} />
        {!slim && <span className={cn('truncate text-body', isActive ? 'font-semibold' : 'font-medium')}>{e.label}</span>}
        {busy && <span className={cn(slim ? 'absolute right-2 top-2' : 'ml-auto')} title={workLabel(e.destination)}>
          <span aria-hidden="true" className={`job-working-dot ${busy.running ? 'is-running' : 'is-queued'}`} />
          {!slim && <span className="sr-only">{workLabel(e.destination)}</span>}
        </span>}
      </button>
    )
    return slim ? <Tooltip key={e.id} label={e.label}>{btn}</Tooltip> : btn
  }

  const libraryText = modelsTotal ? libraryLabel(models ? summarizeLibrary(models) : { files: 0, bytes: modelsTotal }) : null

  return (
    <nav ref={navRef} id="primary-navigation" role={mobileOpen ? 'dialog' : undefined} aria-modal={mobileOpen || undefined} aria-label="Primary navigation"
      className={cn('rail shrink-0 flex-col border-r border-line',
        mobileOpen ? 'fixed inset-y-0 left-0 z-50 flex w-64 bg-surface' : 'relative z-10 hidden md:flex',
        !mobileOpen && (slim ? 'w-[68px]' : 'w-[232px]'))}>
      <div className={cn('flex h-[60px] shrink-0 items-center', slim ? 'justify-center px-2' : 'gap-3 pl-4 pr-2')}>
        {slim ? (
          <Tooltip label="Expand menu"><button className="btn btn-ghost btn-icon" onClick={() => setCollapsed(false)} aria-label="Expand menu"><LimeMark size={26} /></button></Tooltip>
        ) : (<>
          <LimeSauceLogo size={28} sub="Made on this PC" className="min-w-0" />
          {mobileOpen
            ? <button className="btn btn-ghost btn-sm ml-auto" onClick={onClose}>Close</button>
            : <Tooltip label="Collapse menu"><button className="btn btn-ghost btn-icon ml-auto" onClick={() => setCollapsed(true)} aria-label="Collapse menu"><PanelLeftClose size={16} aria-hidden="true" /></button></Tooltip>}
        </>)}
      </div>

      <div className={cn('flex-1 overflow-y-auto pb-3', slim ? 'px-3' : 'px-3')}>
        {RAIL_NAV.map((g, i) => (
          <div key={g.id} role="group" aria-labelledby={slim ? undefined : `rail-g-${g.id}`} aria-label={slim ? g.label : undefined} className={i ? 'mt-4' : 'mt-1'}>
            {slim ? (i > 0 && <div aria-hidden="true" className="mx-auto mb-3 h-px w-6 bg-line" />)
              : <div id={`rail-g-${g.id}`} className="ui-caps px-3 pb-2">{g.label}</div>}
            <div className="space-y-0.5">{g.entries.map(item)}</div>
          </div>
        ))}
      </div>

      <div className={cn('shrink-0 space-y-2 border-t border-line', slim ? 'px-3 py-3' : 'p-3')}>
        {!slim && libraryText && (
          <div className="flex items-center gap-2 px-1 text-caption text-faint" title="Every model file, LoRA, workflow and helper in the local library">
            <HardDrive size={12} aria-hidden="true" /><span className="truncate">Models: {libraryText.replace(/ on this PC$/, "")}</span>
          </div>
        )}
        <div className={cn('flex items-center', slim ? 'flex-col gap-2' : 'gap-1')}>
          <button onClick={onProfile} className={cn('flex min-w-0 items-center gap-3 rounded-full text-left hover:bg-elevated', slim ? 'p-0.5' : 'flex-1 py-1 pl-1 pr-2')}
            aria-label="Profile and settings" title="Profile and settings">
            <span aria-hidden="true" className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-elevated text-caption font-semibold text-ink ring-1 ring-line">{initialOf(name)}</span>
            {!slim && <span className="min-w-0"><span className="block truncate text-body font-medium text-ink">{name || 'Add your name'}</span><span className="block truncate text-caption text-faint">Profile and settings</span></span>}
          </button>
          <ThemeSwitcher side={slim ? 'right' : 'top'} />
          {slim && <Tooltip label="Expand menu"><button className="btn btn-ghost btn-icon" onClick={() => setCollapsed(false)} aria-label="Expand menu"><PanelLeftOpen size={16} aria-hidden="true" /></button></Tooltip>}
        </div>
      </div>
    </nav>
  )
}
