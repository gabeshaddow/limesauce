// Home bento: greeting, hero (latest thing you made), stat cards, made-per-day bars, creation
// heatmap, system gauges, schedule calendar, shortcuts, running jobs, today's ideas, YouTube pulse
// and GPU hours. Real data only, and only the cards that have some. Every box can be dragged and
// resized (components/HomeGrid.tsx, saved on this PC). On a PC where nothing was made yet, big tiles say what can be made instead.
import { useEffect, useMemo, useState } from 'react'
import { Sparkles, Eye, Clapperboard, Scissors, Music2, Radar, Play, Cpu, ArrowUpRight, Lightbulb, CalendarDays, TrendingUp, Gauge, RotateCcw, Image as ImageIcon, Film, Captions } from 'lucide-react'
import { BentoCard, ViewAll } from '../design/cards/BentoCard'
import { StatCard } from '../design/cards/StatCard'
import { CapsuleBars } from '../design/cards/CapsuleBars'
import { Heatmap } from '../design/cards/Heatmap'
import { SystemMeters } from './SystemGauges'
import { Shortcuts } from '../design/cards/Shortcuts'
import { CalendarView } from '../design/cards/CalendarCard'
import { Dialog, DialogContent, DialogTitle } from '../design/ui/dialog'
import { MediaThumb } from './MediaThumb'
import { mediaRef } from '../lib/thumbs'
import { useJobs } from './ActivityList'
import { homeApi, type DayNumbers, type IdeasReply, type GpuHoursReply } from '../lib/home'
import { assetsApi, originLabel, type Asset } from '../lib/assets'
import { cc } from '../lib/api'
import { isActive } from '../lib/jobs'
import { useVisibleEffect } from '../lib/visibility'
import { rankDelta } from '../lib/studioIq'
import { localIso } from '../design/cards/viz'
import { keepStart, weekMade } from '../lib/homeBento'
import { weekStats, madeSeries, latestHero, creationHeat, calendarEvents, jobPercent, HEAT_ROWS, HEAT_COLS, type PostJobLite } from '../lib/homeBento'
import { loadOrder, saveOrder, loadSizes, saveSizes, ROW, GAP, type Sizes } from '../lib/homeLayout'
import { HomeGrid, type HomeSlot } from './HomeGrid'

const ago = (ms: number) => { const m = Math.round((Date.now() - ms) / 60000); if (m < 60) return `${Math.max(1, m)} min ago`; if (m < 1440) return `${Math.round(m / 60)} h ago`; const d = Math.round(m / 1440); return d === 1 ? 'yesterday' : `${d} days ago` }
const fmt = (n: number) => n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? Math.round(n / 1e3) + 'K' : String(n)

type Pulse = { outliers: { id: string; title: string; channel: string; views: number; multiple: number }[]; ranks: { keyword: string; current: number | null; previous: number | null }[]; error?: string }
/** has: this card has something to show. Cards without it stay away. */
type Slot = HomeSlot & { has: boolean }
/** The size a card starts with, and how small or tall it may get: columns of 12, rows. */
const size = (w: number, h: number, minW: number, minH: number, maxH: number) => ({ w, h, minW, minH, maxH })
/** A one-line number, and a small list or chart. */
const LOW = size(4, 1, 3, 1, 2), LIST = size(6, 2, 4, 2, 4)
/** How many lines fit in a card this many rows high, under its title. */
const fits = (rows: number, line: number) => Math.max(1, Math.floor((rows * ROW + (rows - 1) * GAP - 56) / line))

export function HomeBento({ onOpenPlace }: { onOpenPlace: (place: string) => void }) {
  const [days, setDays] = useState<DayNumbers[] | null>(null)
  const [assets, setAssets] = useState<Asset[] | null>(null)
  const [events, setEvents] = useState<ReturnType<typeof calendarEvents> | null>(null)
  const [ideas, setIdeas] = useState<IdeasReply | null>(null)
  const [pulse, setPulse] = useState<Pulse | null>(null)
  const [calendar, setCalendar] = useState(false)
  const [gpu, setGpu] = useState<GpuHoursReply | null>(null)
  const { jobs } = useJobs()

  // Home stays open behind the other pages, so what was made there is read again when Home comes back.
  useVisibleEffect(() => {
    homeApi.days(14).then(r => setDays(r.ok && r.days ? r.days : [])).catch(() => setDays(d => d || []))
    assetsApi.list({ limit: 2000 }).then(r => setAssets(r.ok ? r.assets || [] : [])).catch(() => setAssets(a => a || []))
  }, [])
  useEffect(() => {
    homeApi.ideas().then(setIdeas).catch(e => setIdeas({ ok: false, error: String(e) }))
    homeApi.gpu().then(setGpu).catch(e => setGpu({ ok: false, error: String(e) }))
    const api = cc() as any
    if (!api.siq) setPulse({ outliers: [], ranks: [], error: 'YouTube numbers show after you close LimeSauce and open it again.' })
    else Promise.all([
      api.siq('outliers', { type: 'long', maxAgeDays: 7, minMultiple: 3, sort: 'multiple', breakoutsOnly: false, limit: 8 }).catch(() => null),
      api.siq('ranks').catch(() => null),
    ]).then(([o, r]) => setPulse({
      outliers: (o?.rows || []).slice(0, 8).map((x: any) => ({ id: x.id, title: x.title, channel: x.channel, views: x.views, multiple: x.multiple })),
      ranks: (r?.keywords || []).filter((k: any) => k.current != null || k.previous != null).sort((a: any, b: any) => Math.abs((b.previous ?? 99) - (b.current ?? 99)) - Math.abs((a.previous ?? 99) - (a.current ?? 99))).slice(0, 8),
      error: !o?.ok && !r?.ok ? (o?.error || r?.error || 'YouTube research did not answer.') : undefined,
    }))
  }, [])
  // Read again each time Home is shown, so a post scheduled a moment ago is there.
  useVisibleEffect(() => {
    const api = cc() as any
    Promise.all([
      api.automationsList ? api.automationsList().catch(() => null) : null,
      api.post ? api.post('state').catch(() => null) : null,
    ]).then(([a, p]) => setEvents(calendarEvents(a?.jobs || [], (p?.jobs || []) as PostJobLite[]))).catch(() => setEvents(e => e || []))
  }, [])

  const stats = useMemo(() => (days ? weekStats(days) : null), [days])
  const series = useMemo(() => (days ? madeSeries(days) : []), [days])
  const week = useMemo(() => (assets ? weekMade(assets, Date.now(), 24) : null), [assets])
  const hero = useMemo(() => (assets ? latestHero(assets) : null), [assets])
  const heat = useMemo(() => (assets ? creationHeat(assets, Date.now()) : null), [assets])
  const active = jobs.filter(isActive)
  const gpuKnown = !!gpu?.ok && (gpu.days || []).some(d => d.hours != null)

  // Follower and subscriber counts live in the Accounts strip above the bento (HomeAccounts), not here.
  const numbersSource = 'Daily numbers from your daily notes (yt views, songs, renders and clips made).'
  const slots: Slot[] = [
    { id: 'hero', title: 'Latest thing you made', has: assets == null || !!hero, ...size(5, 3, 4, 2, 6), node: () => (
      <BentoCard glow className="h-full overflow-hidden" bodyClassName="p-0 h-full" as="article" aria-label="Latest thing you made">
      {/* The whole picture (object-contain), so a tall lyric video is not cut to a band. */}
      <div className="relative h-full w-full overflow-hidden rounded-[calc(var(--radius-card)-1px)] bg-black">
        {assets == null ? <div className="h-full w-full animate-pulse bg-elevated" />
          : !hero ? null
          : hero.type === 'video' ? <MediaThumb file={mediaRef(hero.file, hero.url)} kind="video" alt={hero.title} width={720} fit="contain" playing label={false} className="h-full w-full !bg-black" />
          : <img src={hero.url} alt={hero.title} className="h-full w-full object-contain" />}
          {hero && (
            <div className="hero-scrim absolute inset-x-0 bottom-0 flex items-end gap-3 p-3">
              <div className="min-w-0 flex-1">
                <span className="ui-caps !text-white/70">Latest from {originLabel(hero.origin)}</span>
                <h2 className="truncate text-section font-semibold text-white" title={hero.title}>{hero.title}</h2>
                <p className="text-caption text-white/75">{ago(hero.mtime)}</p>
              </div>
              <button type="button" className="btn btn-sm" onClick={() => onOpenPlace('library?tab=outputs')}><Play size={12} aria-hidden="true" />Open</button>
            </div>
          )}
      </div>
      </BentoCard>) },
    { id: 'made', title: 'Your week', has: (week?.total || stats?.made.value || 0) > 0, ...size(4, 2, 3, 2, 4), node: rows => <WeekCard lines={rows === 2 ? 1 : fits(rows - 0.5, 64)} week={week} fallback={stats?.made.note || ''} fallbackTotal={stats?.made.value ?? null} onOpen={() => onOpenPlace('library?tab=outputs')} /> },
    { id: 'perday', title: 'Made per day', has: series.some(d => (d.value || 0) > 0), ...size(4, 2, 3, 2, 4), node: rows => (
      <BentoCard className="h-full" title="Made per day" icon={<Sparkles size={16} />} source={numbersSource}>
        {series.length ? <CapsuleBars data={series} height={96 + (rows - 2) * (ROW + GAP)} label="Things made per day, last 7 days" />
          : <p className="text-caption text-faint">{days == null ? 'Reading daily numbers' : 'No daily numbers yet.'}</p>}
      </BentoCard>) },
    { id: 'views', title: 'YouTube views', has: stats?.views.value != null, ...LOW, node: () => <StatCard className="h-full" label="YouTube views, 7 days" icon={<Eye size={16} />} value={stats?.views.value ?? null}
      delta={stats?.views.delta} note={stats?.views.note} source={numbersSource} onViewAll={() => onOpenPlace('youtube')} /> },
    { id: 'gpu', title: 'Graphics card hours', has: gpuKnown && (gpu!.week ?? 0) >= 0.1, ...LOW, node: () => <StatCard className="h-full" label="Card busy, 7 days" icon={<Gauge size={16} />} unit="h"
      value={gpuKnown ? gpu!.week ?? 0 : null}
      note={!gpu ? 'Reading' : !gpu.ok ? (gpu.error || 'Not available') : gpuKnown ? undefined : 'Counting starts now. Check back in a few minutes.'}
      source={`Graphics card use, read once a minute while LimeSauce is open${gpu?.since ? ', since ' + new Date(gpu.since).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : ''}. An hour at 50% counts as half an hour. Includes everything on the card, not only LimeSauce.`}
      onViewAll={() => onOpenPlace('control?tab=health')} /> },
    { id: 'shortcuts', title: 'Shortcuts', has: !!hero, ...LOW, minW: 4, node: () => (
      <BentoCard className="h-full" bodyClassName="h-full p-2" aria-label="Shortcuts">
        <Shortcuts items={[
          { id: 'higgsfield', label: 'Figgsfield', icon: <Clapperboard size={16} />, onOpen: () => onOpenPlace('higgsfield') },
          { id: 'clips', label: 'Clips', icon: <Scissors size={16} />, onOpen: () => onOpenPlace('clips') },
          { id: 'music', label: 'Music', icon: <Music2 size={16} />, onOpen: () => onOpenPlace('music') },
          { id: 'youtube', label: 'YouTube', icon: <Radar size={16} />, onOpen: () => onOpenPlace('youtube') },
          { id: 'tools', label: 'All tools', icon: <Sparkles size={16} />, onOpen: () => onOpenPlace('tools') },
        ]} />
      </BentoCard>) },
    { id: 'pc', title: 'This PC', has: !!hero, ...LOW, w: 6, minW: 4, node: () => (
      <section className="bento flex h-full items-center gap-3 px-4 py-2" aria-label="This PC">
        <span className="icon-chip" aria-hidden="true"><Cpu size={16} /></span>
        <SystemMeters />
        <button type="button" className="btn btn-ghost btn-icon btn-sm text-dim" aria-label="Is it working?" title="Is it working?" onClick={() => onOpenPlace('control?tab=health')}><ArrowUpRight size={14} aria-hidden="true" /></button>
      </section>) },
    { id: 'ideas', title: "Today's ideas", has: !!ideas?.ok && !!ideas.ideas?.length, ...LIST, node: rows => (
      <BentoCard className="h-full" title="Today's ideas" icon={<Lightbulb size={16} />}
        source={ideas?.note ? `The newest Idea Engine note in your vault: ${ideas.note}. Read only.` : 'The newest Idea Engine note in your vault. Read only.'}
        action={ideas?.at && ideas.ideas?.length ? <span className="shrink-0 text-caption text-faint">{ideas.total} ideas, {ago(Date.parse(ideas.at))}</span> : undefined}>
        {ideas == null ? <p className="text-caption text-faint">Reading the Idea Engine</p>
          : !ideas.ok ? <p className="text-caption text-faint">{ideas.locked ? 'Unlock LimeSauce to see ideas.' : ideas.error}</p>
          : !ideas.ideas?.length ? <p className="text-caption text-faint">No ideas yet. The Idea Engine runs every 6 hours.</p>
          : <ol className="flex flex-col gap-1">
              {ideas.ideas.slice(0, fits(rows, 40)).map(i => (
                <li key={i.n} className="min-w-0">
                  <p className="truncate text-body font-medium text-ink" title={i.title}>{i.title}</p>
                  <p className="truncate text-caption text-faint">{[i.revenue, i.effort?.replace(/\.$/, ''), i.confidence != null ? `confidence ${i.confidence} of 5` : null].filter(Boolean).join(' · ')}</p>
                </li>
              ))}
            </ol>}
      </BentoCard>) },
    { id: 'pulse', title: 'YouTube pulse', has: !!(pulse?.outliers.length || pulse?.ranks.length), ...LIST, node: rows => {
      // Mostly videos, with room kept for your ranks.
      const lines = fits(rows, 24), ranks = Math.min(pulse?.ranks.length || 0, Math.max(2, lines - (pulse?.outliers.length || 0))), videos = lines - ranks
      return (
      <BentoCard className="h-full" title="YouTube pulse" icon={<TrendingUp size={16} />} source="Your saved YouTube numbers: long videos from the last 7 days doing 3x or more their channel's usual views, and your tracked keyword ranks."
        action={<ViewAll label="YouTube" onClick={() => onOpenPlace('youtube')} />}>
        {pulse == null ? <p className="text-caption text-faint">Reading your YouTube numbers</p> : (
          <div className="flex flex-col">
            {pulse.error && <p className="text-caption text-faint">{pulse.error}</p>}
            {pulse.outliers.slice(0, videos).map(o => (
              <a key={o.id} href={`https://www.youtube.com/watch?v=${o.id}`} target="_blank" rel="noreferrer" className="flex min-h-6 items-center gap-2 hover:text-accent" title={`${o.title}, ${o.channel}: ${Math.round(o.multiple)} times its channel's usual views this week`}>
                <span className="w-8 shrink-0 text-caption font-semibold tabular-nums text-accent">{Math.round(o.multiple)}x</span>
                <span className="min-w-0 flex-1 truncate text-body">{o.title}</span>
                <span className="shrink-0 text-caption text-faint">{fmt(o.views)} views</span>
              </a>))}
            {pulse.ranks.slice(0, ranks).map(r => { const d = rankDelta(r.current, r.previous); return (
              <div key={r.keyword} className="flex min-h-6 items-center gap-2" title={`Where you rank on YouTube for "${r.keyword}"`}>
                <span className="w-8 shrink-0 text-caption font-semibold tabular-nums text-dim">{r.current ? '#' + r.current : '50+'}</span>
                <span className="min-w-0 flex-1 truncate text-body">{r.keyword}</span>
                <span className={`shrink-0 text-caption ${d.tone === 'ok' ? 'text-ok' : d.tone === 'bad' ? 'text-bad' : 'text-faint'}`}>{d.text}</span>
              </div>) })}
          </div>)}
      </BentoCard>) } },
    { id: 'heat', title: 'When you make things', has: !!heat && heat.total > 0, ...size(4, 2, 4, 2, 4), node: rows => (
      <BentoCard className="h-full" bodyClassName="pt-1" title="When you make things" icon={<Clapperboard size={16} />}
        source="Files in your asset library that the app made (not downloads), by the time each was saved, over the last 8 weeks.">
        {heat ? <Heatmap cell={10 + Math.floor((rows - 2) * (ROW + GAP) / HEAT_ROWS.length)} rows={HEAT_ROWS} cols={HEAT_COLS} values={heat.values} label="Made files by weekday and time of day, last 8 weeks" colLabelEvery={2}
          describe={(v, r, c) => `${v} made, ${r} ${c.padStart(2, '0')}:00 to ${String(Number(c) + 3).padStart(2, '0')}:00`} />
          : <p className="text-caption text-faint">Reading the asset library</p>}
      </BentoCard>) },
    { id: 'schedule', title: 'Schedule', has: !!events?.length, ...LIST, w: 4, node: rows => (
      <BentoCard className="h-full" title="Coming up" icon={<CalendarDays size={16} />} source="Next run of each Hermes schedule and every post scheduled in Schedule post."
        action={<ViewAll label="Calendar" onClick={() => setCalendar(true)} />}>
        <ComingUp events={events || []} show={fits(rows, 28)} />
      </BentoCard>) },
    { id: 'running', title: 'Running now', has: active.length > 0, ...LIST, w: 4, node: rows => { const running = active.slice(0, fits(rows, 48)); return (
      <BentoCard className="h-full" title="Running now" icon={<Play size={16} />} action={<ViewAll label="Activity" onClick={() => onOpenPlace('control?tab=activity')} />}>
        {(
          <div className="flex flex-col gap-2">
            {running.map(j => {
              const pct = jobPercent(j.steps)
              const step = j.steps.find(s => s.state === 'running') || j.steps.find(s => s.state === 'waiting-gpu')
              return (
                <div key={j.id} title={j.title}>
                  <p className="flex items-baseline gap-2"><span className="min-w-0 flex-1 truncate text-body font-medium text-ink">{j.title}</span><span className="shrink-0 text-caption tabular-nums text-dim">{pct == null ? '' : `${pct}%`}</span></p>
                  <p className="truncate text-caption text-faint">{step ? step.label : 'Cooking...'}</p>
                </div>
              )
            })}
            {active.length > running.length && <p className="text-caption text-faint">and {active.length - running.length} more</p>}
          </div>
        )}
      </BentoCard>) } },
  ]

  const ids = slots.map(s => s.id)
  const [order, setOrder] = useState<string[]>(() => loadOrder(ids))
  const [sizes, setSizes] = useState<Sizes>(loadSizes)
  const reorder = (next: string[]) => { setOrder(next); saveOrder(next) }
  const resize = (next: Sizes) => { setSizes(next); saveSizes(next) }
  const moved = order.join() !== ids.join() || Object.keys(sizes).length > 0

  if (assets && !hero) return <StartTiles onOpenPlace={onOpenPlace} />
  return (<>
    <Dialog open={calendar} onOpenChange={setCalendar}>
      <DialogContent className="w-[min(420px,calc(100vw-32px))] space-y-3" aria-describedby={undefined}>
        <DialogTitle>Schedule</DialogTitle>
        <CalendarView events={events || []} onCreate={() => { setCalendar(false); onOpenPlace('create') }} empty="Nothing scheduled that day." />
      </DialogContent>
    </Dialog>
    {keepStart(assets) && <StartTiles onOpenPlace={onOpenPlace} />}
    <div className="flex flex-col gap-2">
      <HomeGrid slots={slots.filter(s => s.has)} order={order} sizes={sizes} onOrder={reorder} onSizes={resize} />
      <div className="flex min-h-7 items-center gap-2">
        <p className="flex-1 text-caption text-faint" data-home-hint>Drag any box to move it. Pull its bottom corner to resize it.</p>
        {moved && <button type="button" className="btn btn-ghost btn-sm" data-home-reset onClick={() => { reorder(ids); resize({}) }}><RotateCcw size={14} aria-hidden="true" />Put the boxes back</button>}
      </div>
    </div>
  </>)
}

const START: { id: string; label: string; says: string; icon: React.ReactNode; to: string }[] = [
  { id: 'picture', label: 'Make a picture', says: 'Describe it, get it', icon: <ImageIcon size={20} />, to: 'studio' },
  { id: 'video', label: 'Make a video', says: 'Say what happens in it', icon: <Film size={20} />, to: 'freevideo' },
  { id: 'song', label: 'Make a song', says: 'Words in, music out', icon: <Music2 size={20} />, to: 'music' },
  { id: 'clips', label: 'Cut clips', says: 'Short clips from a long video', icon: <Scissors size={20} />, to: 'clips' },
  { id: 'lyrics', label: 'Lyric video', says: 'Your song with moving words', icon: <Captions size={20} />, to: 'lyrics' },
  { id: 'editor', label: 'Edit a video', says: 'Trim, join, add text', icon: <Clapperboard size={20} />, to: 'editor' },
]
/** What LimeSauce can do, one click each. The first thing made brings the real cards under it; the tiles stay for the first few. */
function StartTiles({ onOpenPlace }: { onOpenPlace: (place: string) => void }) {
  return (
    <section aria-label="Start here" data-home-start className="order-first grid grid-cols-2 md:grid-cols-3 gap-3">
      {START.map(s => (
        <button key={s.id} type="button" className="card px-4 py-3 flex items-center gap-3 text-left min-w-0" data-start={s.id} onClick={() => onOpenPlace(s.to)}>
          <span className="icon-chip" aria-hidden="true">{s.icon}</span>
          <span className="min-w-0"><span className="block text-body font-semibold text-ink">{s.label}</span><span className="block text-caption text-dim">{s.says}</span></span>
        </button>))}
    </section>
  )
}

/** Your week: how many things you made, split by kind, with the newest pieces as small previews. */
function WeekCard({ lines, week, fallback, fallbackTotal, onOpen }: { /** Rows of small previews that fit whole. */ lines: number; week: ReturnType<typeof weekMade> | null; fallback: string; fallbackTotal: number | null; onOpen: () => void }) {
  const total = week ? week.total : fallbackTotal
  return (
    <BentoCard className="h-full" title="Your week" icon={<Sparkles size={16} />} action={<ViewAll onClick={onOpen} />} source="Files LimeSauce made in the last 7 days, from your library.">
      <p className="flex items-baseline gap-2">
        <span className="font-display text-title font-semibold text-ink">{total == null ? '-' : total}</span>
        <span className="text-body text-dim">{total === 1 ? 'thing made' : 'things made'}</span>
      </p>
      <p className="truncate text-caption text-dim">{week && week.parts.length ? week.parts.join(' · ') : fallback || 'Nothing made in the last 7 days'}</p>
      {week && week.recent.length > 0 && (
        <div className="mt-2 flex flex-wrap content-start gap-2 overflow-hidden" style={{ maxHeight: lines * 64 - 8 }} data-week-recent>
          {week.recent.map(a => (
            <button key={a.id} onClick={onOpen} title={a.title} aria-label={`Open ${a.title} in Library`}
              className="relative w-14 h-14 shrink-0 rounded-lg overflow-hidden border border-line bg-elevated hover:border-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
              <MediaThumb file={mediaRef(a.file, a.url)} kind={a.type} alt="" width={160} hoverPlay={false} label={false} className="w-full h-full" />
              {a.type === 'video' && <Play size={12} className="absolute bottom-1 right-1 text-white drop-shadow" />}
            </button>
          ))}
        </div>
      )}
    </BentoCard>
  )
}

/** The next few things on the calendar, soonest first. The whole month opens from the card. */
function ComingUp({ events, show }: { events: ReturnType<typeof calendarEvents>; show: number }) {
  const today = localIso()
  const next = events.filter(e => e.date >= today).slice(0, show)
  if (!next.length) return <p className="text-caption text-faint">Nothing ahead. Past days are in the calendar.</p>
  const day = (iso: string) => (iso === today ? 'Today' : new Date(iso + 'T12:00:00').toLocaleDateString(undefined, { weekday: 'short', day: 'numeric' }))
  return (
    <ul className="flex flex-col gap-2">
      {next.map((e, i) => (
        <li key={i} className="flex items-baseline gap-2 text-body" title={e.detail}>
          <span className="w-20 shrink-0 text-caption tabular-nums text-dim">{day(e.date)} {e.time}</span>
          <span className="min-w-0 truncate text-ink">{e.title}</span>
        </li>
      ))}
    </ul>
  )
}
