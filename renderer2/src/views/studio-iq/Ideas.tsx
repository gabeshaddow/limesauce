import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { ArrowRight, Copy, Lightbulb, ThumbsDown, ThumbsUp } from 'lucide-react'
import { requestHandoff } from '../../lib/handoff'
import { makeItActions, MUSIC_RE } from '../../lib/ideaActions'
import { rankIdeas, perfLine, historyLine, linkedLine, madeLine, type IdeaSignal, type IdeaLink } from '../../lib/ideaRank'
import { launchRecipe } from '../../lib/recipes'
import { OPEN_PAGE_EVENT } from '../../lib/kits'
import { EmptyState } from '../../components/ui'
import { fmtNum } from '../../lib/youtube'
import { cc } from '../../lib/api'
import { SiqJob } from '../../lib/studioIq'
import { focus, sel, siq, yt, Source, JobLine, lastJob, Skel, Loading } from './shared'
import { useSiq } from './hooks'
import { YtThumb } from './thumbs'

const FIRST = 12
/** One short fact about an idea: words, coloured only when it says good or bad. */
function Fact({ tone, title, children }: { tone?: 'ok' | 'warn'; title?: string; children: React.ReactNode }) { return <li className={tone === 'ok' ? 'text-ok' : tone === 'warn' ? 'text-warn' : ''} title={title}>{children}</li> }

// ---------- Ideas: one list from every idea source, ranked by your thumbs ----------
type Group = 'all' | 'fireplace' | 'faceless' | 'music' | 'engine' | 'notes' | 'library'
type Vote = { vote: number; title: string; at: string }
type Votes = { votes: Record<string, Vote>; counts: { up: number; down: number }; taste: { liked: string[]; disliked: string[] } }
type EngineIdea = { n: number; title: string; revenue: string | null; effort: string | null; confidence: number | null; firstStep: string | null }
type Engine = { ok: boolean; note?: string | null; at?: string | null; total?: number; ideas?: EngineIdea[]; error?: string }
type BrainIdea = { title: string; first: string; last: string; seen: number; status: string; note: string }
type LibIdea = { id: string; group: 'clips' | 'music'; title: string; why: string; file: string; at: string; recipe: { id: string; input: Record<string, unknown> } }
type NoteIdea = { title: string; where: 'journal' | 'chat'; at: string; line: string }
type Sources = { ok: boolean; brain?: BrainIdea[]; brainError?: string | null; library?: LibIdea[]; libraryError?: string | null; notes?: NoteIdea[]; notesError?: string | null; error?: string }
type Signals = { ok: boolean; signals?: Record<string, IdeaSignal>; ownVideos?: number; perfError?: string | null; error?: string }
type Item = { key: string; title: string; source: string; group: Exclude<Group, 'all' | 'music'>; music: boolean; siq?: any; engine?: EngineIdea; brain?: BrainIdea; lib?: LibIdea; note?: NoteIdea }

const keyOf = (t: string) => String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 140)
const GROUPS: Array<[Group, string]> = [['all', 'All'], ['fireplace', 'Fireplace'], ['faceless', 'Other topics'], ['music', 'Music'], ['engine', 'To earn'], ['notes', 'Your notes'], ['library', 'From your Library']]
const ideasApi = (op: 'engine' | 'votes' | 'vote' | 'sources' | 'signals' | 'made' | 'linkVideo', a?: Record<string, unknown>) =>
  cc().ideas?.(op, a) ?? Promise.resolve({ ok: false, error: 'Restart LimeSauce to load the Idea Engine.' })

function MakeIt({ item, onMade }: { item: Item; onMade: () => void }) {
  const acts = makeItActions({ group: item.music && item.group !== 'library' ? 'music' : item.group, title: item.title, angle: item.siq?.angle, firstStep: item.engine?.firstStep, recipe: item.lib?.recipe })
  return (
    <div className="flex flex-wrap gap-2" data-make-it>
      {acts.map((a, i) => (
        <button key={a.label} className={`btn btn-sm ${i ? 'btn-ghost' : ''} ${focus}`} onClick={() => { if (a.recipe) { launchRecipe(a.recipe.id, a.recipe.input, { idea: item.title }); return } void ideasApi('made', { title: item.title, kind: 'page', ref: a.page, label: a.label }).then(onMade); if (a.to) requestHandoff({ to: a.to, text: a.text || '' }); window.dispatchEvent(new CustomEvent(OPEN_PAGE_EVENT, { detail: a.page })) }}>
          {a.label} <ArrowRight size={14} aria-hidden="true" />
        </button>
      ))}
    </div>
  )
}

/** What was made from the idea, and which of your videos came from it (you pick; nothing is linked by itself). */
function IdeaMadeFrom({ title, link, onChanged }: { title: string; link: IdeaLink; onChanged: () => void }) {
  const [pick, setPick] = useState('')
  const [err, setErr] = useState('')
  const save = async (video: { id: string; title: string } | null) => {
    const r = await ideasApi('linkVideo', { title, video })
    if (!r.ok) { setErr(r.error || 'Could not save.'); return }
    setErr(''); setPick(''); onChanged()
  }
  const day = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  return (
    <div className="yt-tile text-body space-y-2" data-idea-made>
      <div className="text-dim">{madeLine(link.made)}</div>
      {link.video ? (
        <div className="flex flex-wrap items-center gap-2">
          <a className="text-ink hover:text-accent truncate max-w-[18rem]" href={yt(link.video.id)} target="_blank" rel="noreferrer">{link.video.title || link.video.id}</a>
          <button className={`btn btn-sm btn-ghost ${focus}`} onClick={() => void save(null)}>Unlink</button>
        </div>
      ) : link.choices.length ? (
        <form className="flex flex-wrap items-center gap-2" onSubmit={e => { e.preventDefault(); const c = link.choices.find(x => x.id === pick); if (c) void save({ id: c.id, title: c.title }) }}>
          <label className="text-dim" htmlFor={'iv-' + title}>Which video came from it?</label>
          <select id={'iv-' + title} className={`${sel} max-w-full`} value={pick} onChange={e => setPick(e.target.value)}>
            <option value="">Pick one of your videos</option>
            {link.choices.map(c => <option key={c.id} value={c.id}>{c.title} ({day(c.publishedAt)})</option>)}
          </select>
          <button type="submit" className={`btn btn-sm btn-ghost ${focus}`} disabled={!pick}>Link</button>
        </form>
      ) : <div className="yt-note">Once the video is on your channel and the numbers are updated, pick it here to see how it did.</div>}
      {err && <div className="text-bad" role="alert">{err}</div>}
    </div>
  )
}

function Thumbs({ item, vote, onVote }: { item: Item; vote: number; onVote: (v: number) => void }) {
  return (
    <div className="flex shrink-0 gap-0.5">
      <button className={`btn btn-sm btn-ghost btn-icon ${focus}`} title="More like this" aria-pressed={vote > 0} aria-label={`More like ${item.title}`} onClick={() => onVote(vote > 0 ? 0 : 1)}><ThumbsUp size={14} /></button>
      <button className={`btn btn-sm btn-ghost btn-icon ${focus}`} title="Fewer like this" aria-pressed={vote < 0} aria-label={`Fewer like ${item.title}`} onClick={() => onVote(vote < 0 ? 0 : -1)}><ThumbsDown size={14} /></button>
    </div>
  )
}

export function Ideas({ jobs, refreshJobs, niches = [] }: { jobs: SiqJob[]; refreshJobs: () => void; niches?: { id: string; group: string }[] }) {
  const [group, setGroup] = useState<Group>('all')
  const [day, setDay] = useState<string | undefined>()
  const [showDown, setShowDown] = useState(false)
  const [more12, setMore12] = useState(false)
  const [engine, setEngine] = useState<Engine | null>(null)
  const [votes, setVotes] = useState<Votes | null>(null)
  const [more, setMore] = useState<Sources | null>(null)
  const [sig, setSig] = useState<Signals | null>(null)
  const [sigTick, setSigTick] = useState(0)
  const { data, err, reload } = useSiq<any>('ideas', day ? { day } : {}, [])
  const jobFire = lastJob(jobs, 'ideas', 'fireplace'), jobFace = lastJob(jobs, 'ideas', 'faceless')
  useEffect(() => { if (jobFire?.status === 'done' || jobFace?.status === 'done') reload() }, [jobFire?.status, jobFace?.status, reload])

  const loadVotes = useCallback(async () => { const v = await ideasApi('votes'); if (v?.ok) setVotes(v) }, [])
  useEffect(() => { void ideasApi('engine').then(setEngine); void ideasApi('sources').then(setMore); void loadVotes() }, [loadVotes])

  const items = useMemo<Item[]>(() => {
    const out: Item[] = (data?.ideas || []).map((i: any) => ({ key: 'siq:' + i.id, title: i.title, group: i.niche === 'faceless' ? 'faceless' : 'fireplace', source: i.niche === 'faceless' ? 'YouTube, other topics' : 'YouTube, fireplace', siq: i }))
    for (const e of engine?.ideas || []) out.push({ key: 'engine:' + e.n, title: e.title, group: 'engine', source: 'Idea Engine note', engine: e, music: false })
    for (const b of more?.brain || []) out.push({ key: 'brain:' + b.title, title: b.title, group: 'engine', source: 'Idea Ledger, still open', brain: b, music: false })
    for (const n of more?.notes || []) out.push({ key: 'note:' + n.title, title: n.title, group: 'notes', source: n.where === 'journal' ? 'Your journal' : 'Your Brain chat', note: n, music: false })
    for (const l of more?.library || []) out.push({ key: l.id, title: l.title, group: 'library', source: l.group === 'music' ? 'Library, songs' : 'Library, videos', lib: l, music: l.group === 'music' })
    for (const i of out) if (!i.music && i.group !== 'faceless' && MUSIC_RE.test(i.title)) i.music = true
    return out
  }, [data, engine, more])
  // Signals for every title: how the owner's own similar videos did and the Idea Ledger history (read only).
  const titleKey = items.map(i => i.title).join('\n')
  useEffect(() => { if (!items.length) return; let live = true; void ideasApi('signals', { titles: items.map(i => i.title) }).then(r => { if (live) setSig(r) }); return () => { live = false } }, [titleKey, sigTick])
  // A recipe started from an idea card records itself in the launcher, which then says so with this event.
  useEffect(() => { const on = () => setSigTick(t => t + 1); window.addEventListener('cc:idea-made', on); return () => window.removeEventListener('cc:idea-made', on) }, [])
  // The Fireplace group is one of the owner's own niche groups. It shows only when the owner has
  // fireplace niches set, or already has ideas from it. A fresh install has neither.
  const hasFire = niches.some(n => n.group === 'fireplace') || items.some(i => i.group === 'fireplace')
  const voteOf = (t: string) => votes?.votes[keyOf(t)]?.vote || 0
  const signalOf = (t: string) => sig?.signals?.[t]
  const inGroup = items.filter(i => group === 'all' || i.group === group || (group === 'music' && i.music))
  const ranked = rankIdeas(inGroup, { title: x => x.title, vote: voteOf, signal: signalOf })
  const down = ranked.filter(i => voteOf(i.title) < 0)
  const shown = showDown ? ranked : ranked.filter(i => voteOf(i.title) >= 0)

  const vote = async (item: Item, v: number) => { await ideasApi('vote', { title: item.title, source: item.source, vote: v }); await loadVotes() }
  const make = async (g: 'fireplace' | 'faceless') => { await siq('makeIdeas', { group: g, taste: votes?.taste || null }); refreshJobs() }
  const count = (g: Exclude<Group, 'all' | 'music'>) => items.filter(i => i.group === g).length
  const withPerf = items.filter(i => signalOf(i.title)?.perf).length

  const sources = [
    ...(hasFire ? [{ label: 'YouTube, fireplace', n: count('fireplace'), where: `Today's breakouts in your fireplace niches and your best videos${data?.day ? ', ' + data.day : ''}` }] : []),
    { label: 'YouTube, other topics', n: count('faceless'), where: `Today's breakouts in your other niches${data?.day ? ', ' + data.day : ''}` },
    { label: 'Idea Engine note', n: count('engine'), where: engine?.ok ? (engine.note ? `Your notes, Idea Engine, "${engine.note}"` : 'Your notes, Idea Engine: no note yet') : (engine?.error || 'Reading the vault') },
    { label: 'Idea Ledger', n: items.filter(i => i.brain).length, where: more ? (more.brainError || 'Your notes, Idea Ledger: ideas still open from earlier notes') : 'Reading the vault' },
    { label: 'Journal and Brain chat', n: count('notes'), where: more ? (more.notesError || 'Lines you wrote that start with "idea:", or say "I should make" or "let\'s try", in the last 30 days of the Home journal and in saved Brain chat questions') : 'Reading your notes' },
    { label: 'Library', n: count('library'), where: more ? (more.libraryError || 'What you made: long videos with no Shorts, songs with no lyric video, strong clips never posted') : 'Reading the Library' },
    { label: 'Your videos', n: withPerf, where: sig ? (sig.perfError ? `YouTube: ${sig.perfError}` : (sig.ownVideos ? `${sig.ownVideos} of your videos were read. Ideas like the ones that beat your usual views rank higher.` : 'None of your videos are here yet. Press Update numbers to read your channel.')) : 'Loading' },
    { label: 'Your thumbs', n: (votes?.counts.up || 0) + (votes?.counts.down || 0), where: votes ? `${votes.counts.up} up, ${votes.counts.down} down. They sort this list and steer the next Make ideas run.` : 'Loading' },
  ]

  return (
    <div className="yt-stack">
      <div className="yt-toolbar">
        <div className="yt-seg" role="group" aria-label="Kind of idea">{GROUPS.filter(([g]) => g !== 'fireplace' || hasFire).map(([g, label]) => <button key={g} type="button" aria-pressed={group === g} onClick={() => { setGroup(g); setMore12(false) }}>{label}</button>)}</div>
        {(data?.days || []).length > 1 && <select className={sel} value={data?.day} onChange={e => setDay(e.target.value)} aria-label="Day">{data.days.map((d: any) => <option key={d.day} value={d.day}>{d.day}</option>)}</select>}
        <span className="flex-1" />
        {hasFire && (group === 'all' || group === 'fireplace') && <button className={`btn ${group === 'fireplace' ? 'btn-accent' : ''} ${focus}`} onClick={() => make('fireplace')} disabled={jobFire?.status === 'running'}><Lightbulb size={14} /> Make fireplace ideas</button>}
        {(group === 'all' || group === 'faceless') && <button className={`btn ${group === 'faceless' || (group === 'all' && !hasFire) ? 'btn-accent' : ''} ${focus}`} onClick={() => make('faceless')} disabled={jobFace?.status === 'running'}><Lightbulb size={14} /> {hasFire ? 'Make other ideas' : 'Make ideas'}</button>}
      </div>

      <details className="yt-how" data-idea-sources>
        <summary>Where these ideas come from: {sources.filter(s => s.n).length} of {sources.length} sources have some</summary>
        <ul className="yt-how-body" style={{ whiteSpace: 'normal' }}>
          {sources.map(s => <li key={s.label} className="flex flex-wrap gap-x-3"><span className="w-44 shrink-0 text-ink">{s.label}</span><span className="w-8 shrink-0 text-right tabular-nums text-dim">{s.n}</span><span className="min-w-[200px] flex-1 text-faint">{s.where}</span></li>)}
        </ul>
      </details>

      {group !== 'engine' && <JobLine job={group === 'faceless' ? jobFace : group === 'fireplace' ? jobFire : [jobFire, jobFace].find(j => j?.status === 'running') || [jobFire, jobFace].find(j => j?.status === 'error')} />}
      {err && <p className="yt-error" role="alert">{err}</p>}
      {!shown.length && !down.length && (!data && !err || !engine || !more) ? <Loading label="Loading ideas"><Skel shape="panels" n={4} /></Loading> : !shown.length && !down.length
        ? <EmptyState icon={<Lightbulb size={16} />} title={group === 'engine' ? 'No Idea Engine note yet' : group === 'notes' ? 'No ideas in your notes yet' : group === 'library' ? 'Nothing to follow up in the Library' : group === 'music' ? 'No music ideas yet' : `No ideas for ${data?.day || 'today'} yet`} body={group === 'engine' ? 'The Idea Engine writes a note every 6 hours. It shows here once one is in your notes.' : group === 'notes' ? 'Write "idea: ..." in the Home journal or ask Brain chat "I should make ...", and it shows here.' : group === 'library' ? 'Every recent long video has Shorts, every song has a lyric video, and every strong clip was posted.' : group === 'music' ? 'Songs in the Library without a lyric video, and ideas about songs, albums or releases, show here.' : 'Press Make ideas. It builds on videos that beat their channel, so read YouTube first under Best ideas.'} />
        : <div className="grid gap-4 lg:grid-cols-2 items-start">{shown.slice(0, more12 ? undefined : FIRST).map(item => {
          const v = voteOf(item.title), i = item.siq, e = item.engine
          return (
            <article key={item.key} className={`bento yt-panel ${v < 0 ? 'opacity-60' : ''}`}>
              <div className="flex items-start gap-2">
                {i?.sources?.[0]?.id && <YtThumb id={i.sources[0].id} className="w-32 shrink-0" />}
                <div className="flex-1 min-w-0"><h3 className="text-section font-semibold">{item.title}</h3><p className="yt-note mt-1">{item.source}</p></div>
                <button className={`btn btn-sm btn-ghost btn-icon ${focus}`} title="Copy title" onClick={() => navigator.clipboard.writeText(item.title)} aria-label="Copy title"><Copy size={14} /></button>
                <Thumbs item={item} vote={v} onVote={n => void vote(item, n)} />
              </div>
              {i?.angle && <p className="yt-help">{i.angle}</p>}
              {e?.firstStep && <p className="yt-help">First step: {e.firstStep}</p>}
              {item.lib && <p className="yt-help">{item.lib.why}</p>}
              <ul className="yt-facts">
                {i && (i.predicted ? <Fact title={`${i.baseline || 'Baseline'} x the source multiples, capped at the niche median`}>Could get {fmtNum(i.predicted[0])} to {fmtNum(i.predicted[1])} views (estimate)</Fact> : <Fact>No view estimate yet</Fact>)}
                {i?.keyword && <Fact>Keyword: {i.keyword}</Fact>}
                {e?.revenue && <Fact>{e.revenue}</Fact>}
                {e?.effort && <Fact>Effort: {e.effort}</Fact>}
                {e?.confidence != null && <Fact>Confidence {e.confidence} of 5</Fact>}
                {signalOf(item.title)?.link?.video && <Fact tone={(signalOf(item.title)!.link!.video!.multiple ?? 1) >= 1 ? 'ok' : 'warn'} title="This video's views next to your channel median. It ranks the idea instead of similar titles.">{linkedLine(signalOf(item.title)!.link!.video!)}</Fact>}
                {signalOf(item.title)?.perf && !signalOf(item.title)?.link?.video && <Fact tone={signalOf(item.title)!.perf!.median >= 1 ? 'ok' : 'warn'} title={`Closest: "${signalOf(item.title)!.perf!.best.title}" at ${signalOf(item.title)!.perf!.best.multiple}x the normal views of your channel.`}>{perfLine(signalOf(item.title)!.perf!)}</Fact>}
                {signalOf(item.title)?.history && <Fact>{historyLine(signalOf(item.title)!.history!)}</Fact>}
              </ul>
              {(i?.sources || []).map((s: any) => <div key={s.id} className="yt-note truncate">From <a className="yt-link text-dim" href={yt(s.id)} target="_blank" rel="noreferrer">{s.title}</a> ({s.channel}, {s.multiple}x, {fmtNum(s.views)} views)</div>)}
              {signalOf(item.title)?.link && <IdeaMadeFrom title={item.title} link={signalOf(item.title)!.link!} onChanged={() => setSigTick(t => t + 1)} />}
              <MakeIt item={item} onMade={() => setSigTick(t => t + 1)} />
              {i && <Source text={i.method} at={i.at} />}
              {e && <Source text={`Idea Engine note "${engine?.note}"`} at={engine?.at} />}
              {item.brain && <Source text={`Idea Ledger, from "${item.brain.note}"`} at={item.brain.last.replace(/^(\S+) (\d\d)(\d\d)$/, '$1T$2:$3:00')} />}
              {item.lib && <div className="yt-note truncate" title={item.lib.file}>File: {item.lib.file}</div>}
              {item.note && <div className="yt-note truncate" title={item.note.line}>{item.note.where === 'journal' ? 'Journal' : 'Brain chat'}, {item.note.at.slice(0, 10)}: "{item.note.line}"</div>}
            </article>)
        })}</div>}
      {shown.length > FIRST && <button className={`btn w-fit ${focus}`} aria-expanded={more12} onClick={() => setMore12(m => !m)}>{more12 ? 'Show fewer' : `Show all ${shown.length} ideas`}</button>}
      {down.length > 0 && <button className={`btn btn-sm btn-ghost w-fit ${focus}`} aria-expanded={showDown} onClick={() => setShowDown(s => !s)}>{showDown ? 'Hide' : 'Show'} {down.length} you turned down</button>}
    </div>
  )
}
