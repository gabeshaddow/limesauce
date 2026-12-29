// Activity (Control until 2026-12-26): what needs me and what is running (PRUNE.md, redesign slice 12). The destination's one-level
// sections (Running / Waiting for you / Agents / Is it working?) are owned by the shell's single segmented selector
// (role=group, aria-pressed) and arrive here as `request.tab`; this view never renders a second selector.
// Each section mounts on first open and then stays mounted (jobs and polls survive section switches).
// Settings is a window of its own (App.tsx, components/SettingsSheet.tsx).
import React, { useEffect, useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import Automations from './Automations'
import Integrations from './Integrations'
import type { AgentsTab } from '../lib/railNav'
import { sectionLabel } from '../lib/routeContract'
import { ActivityList, useJobs } from '../components/ActivityList'
import { NeedsMe } from '../components/NeedsMe'
import { UpdatesPanel, UsagePanel } from '../components/UpdatesUsage'
import { HealthChecklist } from '../components/HealthChecklist'
import ObsidianDiagnostics from '../components/ObsidianDiagnostics'
import { openSettingsOn } from '../components/NeedsSetup'
import { Pill } from '../components/ui'
import { controlPills, controlSummary, sectionForTab } from '../lib/control'
import { useBoardSources } from '../components/useBoardSources'
import { HermesAgents } from '../components/HermesAgents'

export const AGENTS_TABS: { id: AgentsTab; label: string }[] = [
  { id: 'live', label: sectionLabel('activity') },
  { id: 'needs', label: sectionLabel('needs') },
  { id: 'schedule', label: sectionLabel('schedule') },
  { id: 'health', label: sectionLabel('health') },
]

/** Every service with its keys, the usage counts and the vault check: useful to a few people, so it opens on a click and is only read then. */
function ExpertDetails({ onOpenSettings }: { onOpenSettings: () => void }) {
  const [open, setOpen] = useState(false)
  return (
    <section className="space-y-4 px-6 pt-4" data-expert-details>
      <button type="button" className="btn btn-sm" aria-expanded={open} onClick={() => setOpen(o => !o)}>{open ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}More details</button>
      {open && <div className="space-y-6"><UsagePanel /><Integrations onOpenSettings={onOpenSettings} /><div data-vault-diagnostics><ObsidianDiagnostics compact /></div></div>}
    </section>
  )
}

export interface AgentsSlots {
  live?: React.ReactNode
  needs?: React.ReactNode
  schedule?: React.ReactNode
  health?: React.ReactNode
}

/** One line answering "what is running and what needs me", from the real job list and the Needs me board. */
function ControlNow() {
  const { jobs, ready, error } = useJobs()
  const { board } = useBoardSources()
  const sum = ready && !error ? controlSummary(jobs) : null
  const pills = ready ? controlPills(sum || { running: 0, queued: 0 }, board.waiting.length) : [] // the bell and the list count also when the job list cannot be read
  return (
    <div className="shrink-0 flex flex-wrap items-end gap-3 px-6 pt-6 pb-2" data-control-now>
      <div className="min-w-0">
      <h1 className="page-title">Activity</h1>
      <span role="status" aria-live="polite" className="mt-2 flex flex-wrap items-center gap-2">
        {!ready && <span className="text-caption text-faint">Looking</span>}
        {ready && error && <Pill tone="bad" title={error}>The list did not load</Pill>}
        {sum && pills.length === 0 && <span className="page-sub !mt-0 text-dim">All quiet. Nothing to do.</span>}
        {pills.map(p => <Pill key={p.text} tone={p.tone}>{p.text}</Pill>)}
      </span>
      </div>
    </div>
  )
}

/** `request` is the routed view object: a new object (palette, status strip, deep link,
    section selector) re-applies its section (Activity when none). */
export default function Agents({ request, slots = {}, onNavigate }: { request?: { tab?: AgentsTab; job?: string; settings?: boolean }; slots?: AgentsSlots; onNavigate?: (id: string) => void }) {
  const tab = request?.tab
  const [cur, setCur] = useState<AgentsTab>(tab || 'live')
  const [seen, setSeen] = useState<Record<string, boolean>>({ [tab || 'live']: true })
  useEffect(() => {
    if (!request) return
    // A routed Control view without a tab is Activity (the contract default), so the segmented
    // selector's Activity button always lands on Activity.
    setCur(request.tab || 'live')
  }, [request])
  useEffect(() => { setSeen(s => (s[cur] ? s : { ...s, [cur]: true })) }, [cur])
  // Section changes go through the router so the shell's selector, the hash and Back stay in step.
  const openSection = (t: AgentsTab) => { if (onNavigate) onNavigate('control?tab=' + sectionForTab(t)); else setCur(t) }
  // In-page targets switch sections; anything else goes through the app's router (rail ids).
  const go = (id: string) => { if (id === 'activity' || id === 'fleet') openSection('live'); else if (id === 'schedule') openSection('schedule'); else if (id === 'health') openSection('health'); else onNavigate?.(id) }
  const body: Record<AgentsTab, React.ReactNode> = {
    live: <>{slots.live ?? <ActivityList onOpenPage={go} focus={request?.job} focusKey={request} />}</>,
    needs: slots.needs ?? <NeedsMe onOpenPage={go} />,
    schedule: <>{slots.schedule}<HermesAgents /><Automations /></>,
    health: <><HealthChecklist onOpenPage={go} />{slots.health}<div className="px-6 pt-4"><UpdatesPanel /></div><ExpertDetails onOpenSettings={() => openSettingsOn('')} /></>,
  }
  return (
    <div className="h-full flex flex-col" data-control>
      <div className="flex-1 min-h-0 flex">
        <div className="flex-1 min-w-0 min-h-0 overflow-y-auto">
          <div className="w-full max-w-[1280px] pb-12">
          <ControlNow />
          {AGENTS_TABS.map(t => seen[t.id] ? <div key={t.id} style={{ display: cur === t.id ? undefined : 'none' }}>{body[t.id]}</div> : null)}
          </div>
        </div>
      </div>
    </div>
  )
}
