// Studio IQ: the local, free vidIQ-style suite. Every number comes from our own
// index (studio-iq.db) through cc().siq(); every block shows its source and when
// the data was taken. Empty states say what to press. No vidIQ, no paid service.
// Each tab and card lives in ./studio-iq/; this file is the entry the shell lazy-loads.
import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, Gauge, Radar, RefreshCw } from 'lucide-react'
import { PageHeader, EmptyState } from '../components/ui'
import { ago, fmtNum } from '../lib/youtube'
import { SiqTab, SiqStats } from '../lib/studioIq'
import { sectionLabel } from '../lib/routeContract'
import { sectionForView } from '../lib/routes'
import { YT_HOME_LABEL, youtubeJob } from '../lib/youtubeJobs'
import { OPEN_PAGE_EVENT } from '../lib/kits'
import { CaptionsAndTitles } from '../components/CaptionsAndTitles'
import { ScriptLibrary } from '../components/ScriptLibrary'
import { YouTubeOpportunities } from '../components/YouTubeOpportunities'
import { plain, focus, siq, Source, Stat, JobLine, lastJob, Skel, Loading } from './studio-iq/shared'
import { FLOW, SECTIONS } from './studio-iq/sections'
import { useJobs, useSiq } from './studio-iq/hooks'
import { Keywords } from './studio-iq/Keywords'
import { Ideas } from './studio-iq/Ideas'
import { Outliers } from './studio-iq/Outliers'
import { Trends } from './studio-iq/Trends'
import { Competitors } from './studio-iq/Competitors'
import { MyChannel } from './studio-iq/MyChannel'
import { VideoSeo } from './studio-iq/VideoSeo'
import { Ranks } from './studio-iq/Ranks'
import { Comments } from './studio-iq/Comments'
import { Coach } from './studio-iq/Coach'
import { Tools } from './studio-iq/Tools'
import { FirstRead } from './studio-iq/FirstRead'

/** These work without a single video read from YouTube, so they never wait for the first update. */
const NO_INDEX_NEEDED: readonly SiqTab[] = ['tools', 'ideas', 'coach', 'comments', 'scripts', 'captions', 'channel']
/** These read nothing from the saved YouTube numbers before they show, so they open at once and stay open without them. */
const OWN_FEET: readonly SiqTab[] = ['scripts', 'captions', 'comments', 'coach']
/** Nothing on these pages comes from the saved YouTube numbers, so they have no "Update numbers". */
const NO_NUMBERS: readonly SiqTab[] = ['scripts', 'captions', 'coach']

/** The pages of the open job (What to make, Write it, How it is doing). */
function JobPages({ active, onGo }: { active: SiqTab; onGo: (to: string) => void }) {
  const section = sectionForView({ type: 'studioiq', tab: active }) || '', job = youtubeJob(section)
  return (
    <nav className="yt-seg w-fit" aria-label={job.label}>
      {job.sections.map(s => <button key={s} type="button" data-youtube-more={s || 'best'} aria-current={s === section ? 'page' : undefined} aria-pressed={s === section} onClick={() => onGo(s)}>{s ? sectionLabel(s) : YT_HOME_LABEL}</button>)}
    </nav>
  )
}

/** The next step for the video you are working on, as one button. */
function NextStep({ active, onGo }: { active: SiqTab; onGo: (to: string) => void }) {
  const info = SECTIONS[active], next = FLOW.find(f => f.id === info.next)!
  return (
    <div className="card yt-flow">
      <p className="yt-help">{info.why}</p>
      <button type="button" className={`btn ${focus}`} data-next-step={next.id} onClick={() => onGo(next.to)}>{next.label} <ArrowRight size={14} aria-hidden="true" /></button>
    </div>
  )
}

export function StudioIQ({ tab, onOpenSection }: { tab?: SiqTab; onOpenSection?: (section: string) => void }) {
  // Which page is open comes from the link (route-aliases.json): the shell shows the three jobs, this page the job's own pages.
  const active: SiqTab = tab || 'keywords'
  const home = active === 'keywords'
  const [details, setDetails] = useState(false)
  // The best ideas are the first view; the keyword inspector opens from them (null = the ideas).
  const [search, setSearch] = useState<{ keyword: string; start: boolean } | null>(null)
  // Once opened, the ideas stay loaded behind the other pages, so coming back is instant.
  const [ideasOpened, setIdeasOpened] = useState(home)
  useEffect(() => { if (home) setIdeasOpened(true) }, [home])
  const top = useRef<HTMLElement>(null)
  // Every page opens at its start, not where the last one was scrolled to.
  const toTop = () => requestAnimationFrame(() => { let el = top.current?.parentElement; while (el && !(el.scrollTop > 0)) el = el.parentElement; el?.scrollTo({ top: 0 }) })
  useEffect(() => { setSearch(null); toTop() }, [tab])
  const info = SECTIONS[active]
  const look = (keyword: string, start = false) => { setSearch({ keyword, start }); toTop() }
  const go = (to: string) => {
    if (to) onOpenSection?.(to)
    else if (home) setSearch(null)
    else window.dispatchEvent(new CustomEvent(OPEN_PAGE_EVENT, { detail: 'youtube' }))
    toTop()
  }
  const { jobs, refresh } = useJobs()
  const { data: stats, err, reload } = useSiq<SiqStats>('stats', {}, [jobs.filter(j => j.status !== 'running').length])
  const building = stats?.building || null
  useEffect(() => { if (!building) return; const t = setTimeout(reload, 1500); return () => clearTimeout(t) }, [building, reload])
  const crawlJob = lastJob(jobs, 'crawl')
  const updating = crawlJob?.status === 'running'
  const crawl = async (plan: string, minutes: number) => { await siq('crawl', { plan, minutes }); refresh() }
  const cancel = async (id: string) => { await siq('cancel', { id }); refresh() }
  const onKeyword = home && search !== null
  const head = <>
    <PageHeader title={onKeyword ? 'Check a keyword' : info.title} sub={onKeyword ? 'See if people look for it, and how hard it is.' : info.sub}
      actions={<>
        {onKeyword && <button className={`btn btn-ghost ${focus}`} onClick={() => go('')}><ArrowLeft size={14} /> {YT_HOME_LABEL}</button>}
        {!NO_NUMBERS.includes(active) && !!stats?.videos && <button className={`btn ${focus}`} onClick={() => crawl('light', 20)} disabled={updating} title="Get the newest numbers from YouTube"><RefreshCw size={14} className={updating ? 'spin' : ''} /> {updating ? 'Updating' : 'Update numbers'}</button>}</>} />
    <JobPages active={active} onGo={go} />
  </>
  const ownFeet = OWN_FEET.includes(active)
  if (!stats && !ownFeet) return err
    ? <section ref={top} className="yt-stack">{head}<EmptyState icon={<Radar size={16} />} title="YouTube is not ready yet" body={err} action={<button className={`btn btn-accent ${focus}`} onClick={reload} data-siq-retry><RefreshCw size={14} /> Try again</button>} /></section>
    : <section ref={top} className="yt-stack">{head}<p className="yt-help" role="status" data-siq-opening>Getting your YouTube numbers.</p><Skel shape={home ? 'cards' : active === 'channel' ? 'stats' : 'table'} /></section>
  const nothingRead = !!stats && !stats.videos && !NO_INDEX_NEEDED.includes(active)
  return (
    <section ref={top} className="yt-stack" data-youtube-section={active}>
      {head}
      {building && <p className="yt-help" role="status" data-siq-building>Getting ready: {fmtNum(building.done)} of {fmtNum(building.total)} videos. This happens once.</p>}
      <JobLine job={crawlJob} onCancel={cancel} />
      {stats && !stats.videos && (active === 'comments' || active === 'scripts') && <div className="card flex flex-wrap items-center gap-3 p-4" data-nothing-read>
        <p className="yt-help min-w-[240px] !max-w-none flex-1">No videos here yet. LimeSauce has to look at YouTube first.{active === 'scripts' ? ' You can still paste links.' : ''}</p>
        <button type="button" className={`btn ${focus}`} onClick={() => go('')}>Look at YouTube</button>
      </div>}
      {nothingRead ? <FirstRead stats={stats!} updating={updating} onStarted={refresh} />
        : <div className="yt-stack">
          {stats && !!stats.videos && (home || ideasOpened) && <div style={{ display: home ? undefined : 'none' }}>
            <div style={{ display: search ? 'none' : undefined }}><YouTubeOpportunities niches={stats.niches || []} own={stats.own} onSearch={look} onOutliers={() => go('outliers')} /></div>
            {search && <Keywords key={search.keyword} initial={search.keyword || undefined} autoStart={search.start} stats={stats} jobs={jobs} refreshJobs={refresh} />}</div>}
          {active === 'scripts' && <ScriptLibrary />}
          {active === 'captions' && <CaptionsAndTitles />}
          {active === 'comments' && <Comments jobs={jobs} refreshJobs={refresh} onWriteScript={() => onOpenSection?.('scripts')} />}
          {active === 'coach' && <Coach jobs={jobs} refreshJobs={refresh} />}
          {active === 'ranks' && <Ranks jobs={jobs} refreshJobs={refresh} />}
          {stats && <>
            {active === 'ideas' && <Ideas jobs={jobs} refreshJobs={refresh} niches={stats.niches || []} />}
            {active === 'outliers' && <Outliers stats={stats} jobs={jobs} refreshJobs={refresh} />}
            {active === 'trends' && <Trends stats={stats} />}
            {active === 'competitors' && <Competitors stats={stats} />}
            {active === 'channel' && <MyChannel stats={stats} updating={updating} onStarted={refresh} />}
            {active === 'seo' && <VideoSeo jobs={jobs} refreshJobs={refresh} stats={stats} />}
            {active === 'tools' && <Tools jobs={jobs} refreshJobs={refresh} niches={stats.niches || []} />}
          </>}
        </div>}
      {!nothingRead && <NextStep active={active} onGo={go} />}
      {stats && Number(stats.channels) > 0 && !NO_NUMBERS.includes(active) && <div className="yt-stack">
        <button className={`yt-note inline-flex min-h-6 items-center gap-2 w-fit text-left hover:text-ink ${focus}`} aria-expanded={details} onClick={() => setDetails(d => !d)}><Radar size={14} /> {fmtNum(stats.videos)} videos saved, updated {ago(stats.at)}. {details ? 'Hide' : 'See'} more</button>
        {details && <>
          <div className="yt-stats">
            <Stat label="Channels" value={fmtNum(stats.channels)} sub={`${fmtNum(stats.discovered)} found on their own`} />
            <Stat label="Videos" value={fmtNum(stats.videos)} sub={`${fmtNum(stats.snapped)} with a view count`} />
            <Stat label="View counts saved" value={fmtNum(stats.snapshots)} sub={`${fmtNum(stats.withVph)} videos with views per hour`} title={stats.formulas.vph} />
            <Stat label="Keywords scored" value={fmtNum(stats.keywordsScored)} sub={`${fmtNum(stats.suggestions)} suggestions`} />
            <Stat label="First number saved" value={stats.oldest ? stats.oldest.slice(0, 10) : 'none'} sub={stats.newest ? 'newest ' + ago(stats.newest) : ''} />
            <Stat label="Search results saved" value={fmtNum(stats.serpRows)} sub="for your rank history" />
          </div>
          <div className="yt-toolbar"><button className={`btn ${focus}`} onClick={() => crawl('nightly', 60)} disabled={updating}><Gauge size={14} /> Run a full update</button><span className="yt-note">Reads everything again. Takes up to an hour.</span></div>
          <Source text={stats.source} at={stats.at}>{Object.values(stats.formulas || {}).map(t => <p key={t}>{plain(t)}</p>)}</Source>
        </>}
      </div>}
    </section>
  )
}
