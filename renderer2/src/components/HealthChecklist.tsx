// "Is it working?": one big answer, one button that fixes what LimeSauce can fix alone, then one line per thing.
// Fixing only starts things or opens the right page; it never deletes anything. What rests is not a fault.
// Addresses, ports and process numbers, and Start, Restart and Stop, sit under Details. This is the only health
// list. HealthChecklist sits in Activity > Is it working?; LaunchHealth shows on Home after launch when something
// needs a look, as one line that leads there.
import React, { useCallback, useEffect, useState } from 'react'
import { Boxes, CalendarClock, Check, ChevronDown, Cpu, HardDrive, Image, LifeBuoy, Loader2, MessageCircle, RefreshCw, Scissors, Smartphone, TriangleAlert, Wrench, X, Youtube, type LucideIcon } from 'lucide-react'
import { Pill } from './ui'
import { healthAnswer, healthApi, healthRows, needsLook, sortHealth, healthWord, type FixAllReply, type HealthCheckReply, type HealthItem, type HealthWork } from '../lib/automation'
import { jobsApi, type HealthReply, type HealthService, type ServiceAction } from '../lib/jobs'
import { usePoll } from '../lib/visibility'
import { setupChat } from '../lib/chatModel'
import { openSettingsOn } from './NeedsSetup'
import { BentoCard } from '../design/cards/BentoCard'
import { SystemGauges } from './SystemGauges'

function useHealth(auto: 'run' | 'last') {
  const [h, setH] = useState<HealthCheckReply | null>(null)
  const [running, setRunning] = useState(false)
  const run = useCallback(async () => { setRunning(true); try { setH(await healthApi.run()) } catch (e: any) { setH({ ok: false, error: String(e?.message || e) }) } finally { setRunning(false) } }, [])
  useEffect(() => {
    if (!healthApi.available()) return
    const off = healthApi.onChanged(r => setH(r))
    if (auto === 'run') run(); else healthApi.last().then(r => { if (r.ok && !r.pending) setH(r) }).catch(() => {})
    return off
  }, [auto, run])
  return { h, run, running }
}

const ICONS: Record<string, LucideIcon> = { chat: MessageCircle, comfyui: Image, postiz: CalendarClock, studioiq: Youtube, gateway: Smartphone, vram: Cpu, models: Boxes, openshorts: Scissors, 'backup-llm': LifeBuoy }

function Line({ it, work, service, onOpenPage, after }: { it: HealthItem; work?: HealthWork; service?: HealthService; onOpenPage?: (page: string) => void; after: () => void }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const [acting, setActing] = useState<ServiceAction | null>(null)
  const act = async (action: ServiceAction) => {
    if (!service) return
    setActing(action); setMsg(null)
    try {
      const r = await jobsApi.service(service.id, action)
      setMsg(r.ok ? (action === 'stop' ? 'Stopped.' : 'Starting. This can take a minute.') : (r.error || 'That did not work.'))
    } catch { setMsg('That did not work.') } finally { setActing(null); after() }
  }
  const can = it.state === 'missing' ? undefined : service?.can
  const fix = async () => {
    if (!it.fix) return
    if (it.fix.kind === 'chat-setup') { setupChat(); return }
    if (it.fix.kind === 'page' && it.fix.page) { if (it.fix.page === 'setup') openSettingsOn('setup'); else if (it.fix.page.startsWith('settings:')) openSettingsOn(it.fix.page.slice(9)); else onOpenPage?.(it.fix.page); return }
    setBusy(true); setMsg(null)
    // A start tells its own story through `work`; the rest answer here.
    try { const r = await healthApi.fix(it.id); if (!r.ok || it.fix.kind === 'external') setMsg(r.ok ? r.note || null : r.error || 'That did not work.') } catch { setMsg('That did not work.') } finally { setBusy(false) }
  }
  const w = healthWord(it), look = needsLook(it), working = work?.state === 'working' || it.state === 'starting'
  const Icon = ICONS[it.id] || HardDrive
  const said = work && work.state !== 'working' && !(work.state === 'failed' && !look) ? work : null
  const starts = it.state === 'resting' && it.fix ? it.fix : null // it starts by itself, so its button waits under Details
  const more = !!(it.tech || work?.tech || it.details?.length || starts || can?.start || can?.restart || can?.stop)
  const fixButton = it.fix && !starts && !working
  return (
    <li className={`rounded-xl border p-3 transition-colors ${look ? 'border-warn/50 bg-warn/[0.05] lg:col-span-2' : 'border-line hover:border-line-strong'}`} data-health={it.id} data-status={it.status} data-state={it.state} data-service={service ? service.id : undefined}>
      <div className="flex items-center gap-3">
        <span className="icon-chip" aria-hidden="true"><Icon size={16} /></span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1"><span className="text-body font-semibold text-ink">{it.name}</span><Pill tone={w.tone}>{w.label}</Pill></div>
          <p className="text-body text-dim">{it.text}</p>
          {(said || msg) && <p className={`text-caption ${said?.state === 'failed' ? 'text-bad' : said ? 'text-ok' : 'text-dim'}`} role="status">{said?.text || msg}</p>}
        </div>
        {fixButton && <button className="btn btn-sm shrink-0" disabled={busy} aria-busy={busy || undefined} onClick={fix} aria-label={`${it.fix!.label}: ${it.name}`}>{it.fix!.label}</button>}
        {more && <button className="btn btn-sm btn-ghost btn-icon shrink-0" aria-expanded={open} aria-label={`Details: ${it.name}`} title="Details" onClick={() => setOpen(o => !o)}><ChevronDown size={14} aria-hidden="true" className={`transition-transform motion-reduce:transition-none ${open ? 'rotate-180' : ''}`} /></button>}
      </div>
      {!!it.steps?.length && <ol className="mt-3 space-y-1 border-t border-line pt-3 text-body text-ink">{it.steps.map((s, i) => <li key={s} className="flex gap-2"><span className="w-4 shrink-0 text-right font-semibold text-accent tabular-nums">{i + 1}</span><span>{s}</span></li>)}</ol>}
      {open && (
        <div className="mt-3 space-y-2 border-t border-line pt-3 text-caption text-dim" data-health-details>
          {it.tech && <p className="break-words">{it.tech}</p>}
          {work?.tech && <p className="break-words">{work.tech}</p>}
          {!!it.details?.length && <ul className="space-y-1">{it.details.slice(0, 8).map(d => <li key={d.file} className="break-words">{d.text}</li>)}</ul>}
          <div className="flex flex-wrap gap-2">
            {starts && <button className="btn btn-sm" disabled={busy || working} onClick={fix} aria-label={`Start ${it.name} now`}>Start it now</button>}
            {can?.start && !it.fix && <button className="btn btn-sm" disabled={!!acting} onClick={() => act('start')} aria-label={`Start ${it.name}`}>{acting === 'start' ? 'Starting' : 'Start'}</button>}
            {can?.restart && <button className="btn btn-sm" disabled={!!acting} onClick={() => act('restart')} aria-label={`Restart ${it.name}`}>{acting === 'restart' ? 'Restarting' : 'Restart'}</button>}
            {can?.stop && <button className="btn btn-sm" disabled={!!acting} onClick={() => act('stop')} aria-label={`Stop ${it.name}`}>{acting === 'stop' ? 'Stopping' : 'Stop'}</button>}
          </div>
        </div>
      )}
    </li>
  )
}

/** What the last press of the big button did, in one line. */
function fixedLine(r: FixAllReply): string {
  if (r.error) return r.error
  const good = r.fixed?.length ? `Fixed: ${r.fixed.join(', ')}.` : '', bad = r.failed?.length ? `Not fixed yet: ${r.failed.map(f => f.name).join(', ')}.` : ''
  return [good, bad].filter(Boolean).join(' ') || 'There was nothing left to fix.'
}

export function HealthChecklist({ onOpenPage }: { onOpenPage?: (page: string) => void }) {
  const { h, run, running } = useHealth('run')
  // The job engine's view of the same PC: which services it can start and stop, plus live readings.
  const [live, setLive] = useState<HealthReply | null>(null)
  const loadLive = useCallback(async () => { try { setLive(await jobsApi.health()) } catch (e: any) { setLive({ ok: false, error: String(e?.message || e) }) } }, [])
  usePoll(loadLive, 60000)
  const starting = (live?.services || []).some(s => s.state === 'starting')
  usePoll(loadLive, 5000, starting, { immediate: false }) // while something starts, check every 5 s
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<FixAllReply | null>(null)
  const [numbers, setNumbers] = useState(false)
  const again = useCallback(() => { void run(); void loadLive() }, [run, loadLive])
  const fixAll = async () => { setBusy(true); setResult(null); try { setResult(await healthApi.fixAll()) } catch (e: any) { setResult({ ok: false, error: String(e?.message || e) }) } finally { setBusy(false); void loadLive() } }
  if (!healthApi.available()) return null
  const rows = healthRows(h?.items || [], live?.ok ? live.services || [] : [])
  const a = healthAnswer(rows.map(r => r.item))
  const g = live?.system?.gpu, d = live?.system?.disk, b = live?.brain, p = live?.apify
  const known = !!h?.ok, Big = !known || busy || a.tone === 'busy' ? Loader2 : a.tone === 'ok' ? Check : TriangleAlert
  return (
    <section className="px-6 pt-4 space-y-4" aria-label="Is it working?">
      <div className="bento flex flex-wrap items-center gap-4 p-4" data-health-answer={known ? a.tone : 'none'}>
        <span className={`grid h-12 w-12 shrink-0 place-items-center rounded-full ${known && a.tone === 'ok' ? 'bg-ok/15 text-ok' : known && a.tone === 'warn' ? 'bg-warn/15 text-warn' : 'bg-elevated text-accent'}`} aria-hidden="true"><Big size={24} className={Big === Loader2 ? 'spin' : undefined} /></span>
        <div className="min-w-[200px] flex-1" role="status" aria-live="polite">
          <h2 className="text-title font-semibold text-ink">{!h ? 'Checking…' : !h.ok ? (h.locked ? 'Unlock to see this' : 'The check did not work') : busy ? 'Fixing…' : a.title}</h2>
          <p className="text-body text-dim">{!h ? 'This takes a few seconds.' : !h.ok ? (h.locked ? '' : h.error) : busy ? 'This can take a minute. Watch the list.' : result ? fixedLine(result) : a.sub}</p>
        </div>
        {known && (a.fixable > 0 || busy) && <button className="btn btn-accent" disabled={busy} aria-busy={busy || undefined} onClick={fixAll} data-fix-all title="Starts what is off. Never stops or deletes anything."><Wrench size={14} aria-hidden="true" /> {busy ? 'Fixing…' : 'Fix it for me'}</button>}
        <button className="btn btn-ghost" disabled={running || busy} aria-busy={running || undefined} onClick={() => { setResult(null); again() }} aria-label="Run the health check again"><RefreshCw size={14} className={running ? 'spin' : undefined} aria-hidden="true" /> Check again</button>
      </div>
      {rows.length > 0 && <ul className="grid items-start gap-2 lg:grid-cols-2" data-health-list>{rows.map(r => <Line key={r.item.id} it={r.item} work={h?.work?.[r.item.id]} service={r.service as HealthService | undefined} onOpenPage={onOpenPage} after={again} />)}</ul>}
      <BentoCard title="This PC right now" source="Live readings from this computer, every 5 seconds."
        action={live?.ok ? <button type="button" className="btn btn-sm btn-ghost" aria-expanded={numbers} onClick={() => setNumbers(o => !o)}>{numbers ? 'Fewer numbers' : 'More numbers'}</button> : undefined}>
        <SystemGauges size={96} columns={4} />
        {live?.ok && numbers && (
          <div className="mt-4 grid grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-4 border-t border-line pt-4 text-caption" data-health-readings>
            <div className="space-y-1">
              <h3 className="text-body font-semibold text-ink">Graphics card</h3>
              <p>{g ? `${g.usage ?? '?'}% busy, ${g.vramUsedGB ?? '?'} of ${g.vramTotalGB ?? '?'} GB memory, ${g.tempC == null ? '?' : Math.round(g.tempC)}°C` : 'No reading'}</p>
              <p className="text-faint">{live.jobs?.gpu?.holder ? `In use by ${live.jobs.gpu.holder.label}` : live.jobs?.gpu?.claims?.length ? `In use by ${live.jobs.gpu.claims[0].label}` : 'No LimeSauce job on it'}{live.jobs?.gpu?.queue?.length ? `, ${live.jobs.gpu.queue.length} waiting` : ''}</p>
            </div>
            <div className="space-y-1">
              <h3 className="text-body font-semibold text-ink">Chat model</h3>
              <p>{b?.error ? 'Not answering' : b?.model ? (b.slots ? `${b.busy ?? 0} of ${b.slots} answers in progress` : b.loaded ? 'Awake' : 'Wakes up when you ask something') : b?.note || 'No reading'}</p>
              <p className="text-faint truncate" title={b?.model || ''}>{b?.model || ''}</p>
            </div>
            <div className="space-y-1">
              <h3 className="text-body font-semibold text-ink">Space and jobs</h3>
              <p>{d?.freeGB != null ? `${d.freeGB} GB free` : 'No reading'}</p>
              {p?.usedUsd != null && <p title="Apify stops at 80% of the free monthly credit">{`Apify this month: $${p.usedUsd.toFixed(2)}${p.limitUsd ? ` of $${p.limitUsd} free` : ''}`}</p>}
              <p className="text-faint">Jobs: {live.jobs?.running ?? 0} running, {live.jobs?.failed ?? 0} stopped</p>
            </div>
          </div>
        )}
      </BentoCard>
    </section>
  )
}

/** Home, right after launch: what needs a look, in one line. Hidden when all is well. */
export function LaunchHealth({ onOpenPage }: { onOpenPage?: (page: string) => void }) {
  const { h } = useHealth('last')
  const [hidden, setHidden] = useState(false)
  if (!healthApi.available() || hidden || !h?.ok) return null
  // Things nobody set up are not a fault (the setup card has them), and broken comes before worth-a-look.
  const bad = sortHealth(h.items || []).filter(needsLook)
  if (!bad.length) return null
  return (
    <section className="rounded-2xl border border-warn/40 bg-warn/[0.04] px-4 py-3" aria-label="Launch health check" data-testid="launch-health">
      <div className="flex items-center gap-2 flex-wrap">
        <span className="text-body font-medium flex-1 min-w-[200px]">{healthAnswer(bad).title}: <span className="text-dim font-normal">{bad.slice(0, 3).map(i => i.name).join(', ')}{bad.length > 3 ? ' and more' : ''}</span></span>
        <button className="btn btn-sm" onClick={() => onOpenPage?.('health')}>See what to do</button>
        <button className="btn btn-sm btn-ghost btn-icon" onClick={() => setHidden(true)} aria-label="Hide the launch health check" title="Hide"><X size={14} aria-hidden="true" /></button>
      </div>
    </section>
  )
}
