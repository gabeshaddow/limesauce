// Music: its own rail entry, in the app's own look (tokens.css, shared classes), and Xport's room:
//   Songs         one page with one choice (components/SongMakerChoice.tsx):
//     Best        YuE2 3B (the Xport Music Studio, kept mounted so runs survive tab trips)
//     Quick       ACE-Step 1.5 turbo: fast full songs (MIT)
//   Sound effects MMAudio: sounds from words (code MIT, weights CC-BY-NC 4.0)
//   Xport Studio  Xport's tools and offer, in Xport's own colours (components/XportStudio.tsx)
import React, { useCallback, useEffect, useState } from 'react'
import { Music, Waves, Play, Loader2 } from 'lucide-react'
import { MusicStudio } from '../music/music-studio'
import { cc } from '../lib/api'
import { newStudioJobId } from '../lib/studioCancel'
import { waitLine, type EarlyWait, type StudioWait } from '../lib/studioWait'
import { MediaThumb } from '../components/MediaThumb'
import { WorkingDot, useWorkingTabs } from '../components/WorkingDot'
import { XportStudio } from '../components/XportStudio'
import { XPORT_BUSY_EVENT } from '../components/XportRoom'
import { SendTo } from '../components/SendTo'
import { SaveFile } from '../components/SaveFile'
import { NeedsSetup } from '../components/NeedsSetup'
import { MUSIC_TAB_EVENT, MUSIC_TAB_KEY } from '../lib/sendTo'
import { MusicHead } from '../components/XportRoom'
import { SongMakerChoice } from '../components/SongMakerChoice'
import { musicTabOf, type SongMaker } from '../lib/songMaker'
import type { MusicTab } from '../lib/railNav'
import xportIcon from '../brand/xport/icon.png'

/** 'songs' and 'acestep' are the two makers on the one Songs page. The saved ids stay, so an old choice still opens. */
type Tab = SongMaker | 'sfx' | 'xport'
const IDS: readonly string[] = ['songs', 'acestep', 'sfx', 'xport']
const TABS: { id: Exclude<Tab, 'acestep'>; label: string; icon: React.ReactNode }[] = [
  { id: 'songs', label: 'Songs', icon: <Music size={14} aria-hidden="true" /> },
  { id: 'sfx', label: 'Sound effects', icon: <Waves size={14} aria-hidden="true" /> },
  { id: 'xport', label: 'Xport Studio', icon: <img src={xportIcon} alt="" width={15} height={15} className="rounded" /> },
]
const KEY = MUSIC_TAB_KEY
const MAKER_KEY = 'ls.music.maker'

export function MusicHub({ open }: { open?: MusicTab }) {
  const [tab, setTab] = useState<Tab>(() => { const t = musicTabOf(open) || localStorage.getItem(KEY); return t && IDS.includes(t) ? t as Tab : 'songs' })
  const working = useWorkingTabs()
  const [xportBusy, setXportBusy] = useState(false)
  // Opened once, the Xport tab stays mounted, so a running tool and its result survive a trip to another tab.
  const [xportOpened, setXportOpened] = useState(tab === 'xport')
  useEffect(() => { if (tab === 'xport') setXportOpened(true) }, [tab])
  useEffect(() => {
    const go = (e: Event) => { const t = (e as CustomEvent).detail; if (IDS.includes(t)) pick(t as Tab) }
    const busy = (e: Event) => setXportBusy(Number((e as CustomEvent).detail) > 0)
    window.addEventListener(MUSIC_TAB_EVENT, go); window.addEventListener(XPORT_BUSY_EVENT, busy)
    return () => { window.removeEventListener(MUSIC_TAB_EVENT, go); window.removeEventListener(XPORT_BUSY_EVENT, busy) }
  }, [])
  const pick = (t: Tab) => { setTab(t); localStorage.setItem(KEY, t); if (t === 'songs' || t === 'acestep') localStorage.setItem(MAKER_KEY, t) }
  // A link to one of the tabs opens it, also when Music was already open on another one.
  useEffect(() => { const t = musicTabOf(open); if (t) pick(t) }, [open])
  const songs = tab === 'songs' || tab === 'acestep'
  // Songs opens the maker you used last.
  const press = (t: Exclude<Tab, 'acestep'>) => { if (t !== 'songs') pick(t); else if (!songs) pick(localStorage.getItem(MAKER_KEY) === 'acestep' ? 'acestep' : 'songs') }
  const choice = <SongMakerChoice value={tab === 'acestep' ? 'acestep' : 'songs'} onChange={pick} working={working} />
  return (
    <div className="h-full flex flex-col min-h-0" data-music-root>
      <div className="shrink-0 px-4 sm:px-6 pb-3">
        <div className="subnav-track" role="group" aria-label="Music sections">
          {TABS.map(t => <button key={t.id} data-music-tab={t.id} aria-pressed={t.id === 'songs' ? songs : tab === t.id} onClick={() => press(t.id)} className="subnav-pill gap-2">{t.icon}{t.label}<WorkingDot on={working.has('music:' + t.id) || (t.id === 'songs' && working.has('music:acestep')) || (t.id === 'xport' && xportBusy)} /></button>)}
        </div>
      </div>
      <div className="flex-1 min-h-0 relative">
        <div className="absolute inset-0" style={{ display: tab === 'songs' ? 'block' : 'none' }}><MusicStudio choice={choice} /></div>
        {xportOpened && <div className="absolute inset-0 overflow-y-auto z-10" style={{ display: tab === 'xport' ? 'block' : 'none' }} data-music-scroll><XportStudio /></div>}
        {(tab === 'acestep' || tab === 'sfx') && <div className="absolute inset-0 overflow-y-auto z-10" data-music-scroll><AudioMaker key={tab} kind={tab === 'sfx' ? 'sfx' : 'acestep'} choice={tab === 'acestep' ? choice : undefined} /></div>}
      </div>
    </div>
  )
}

interface Track { id: string | null; ts: number; modelId: string; prompt: string; status: string; error?: string; media: { url: string; filename: string }[]; settings?: Record<string, unknown> }
interface Ready { ready: boolean; why: string; need?: 'engine' | 'model' | null }

function AudioMaker({ kind, choice }: { kind: 'acestep' | 'sfx'; choice?: React.ReactNode }) {
  const sfx = kind === 'sfx'
  const api = cc() as unknown as {
    audioStatus?: () => Promise<{ ok: boolean; error?: string; acestep?: Ready; sounds?: Ready }>
    audioGenerate?: (k: string, p: Record<string, unknown>) => Promise<{ ok: boolean; error?: string; record?: Track }>
    musicHistory?: () => Promise<unknown[]>
    studioActive?: () => Promise<{ jobId: string; modelId?: string; startedAt?: number; promptId?: string | null; wait?: StudioWait | EarlyWait | null }[]>
  }
  const [status, setStatus] = useState<Ready | null>(null)
  const [text, setText] = useState('')
  const [lyrics, setLyrics] = useState('')
  const [instrumental, setInstrumental] = useState(false)
  const [seconds, setSeconds] = useState(sfx ? 8 : 60)
  const [busy, setBusy] = useState(false)
  const [live, setLive] = useState<{ line: string; since: number } | null>(null)
  const [error, setError] = useState('')
  const [tracks, setTracks] = useState<Track[]>([])
  const [drawn, setDrawn] = useState(40)
  const modelId = sfx ? 'music-sfx' : 'music-acestep'

  const load = useCallback(async () => {
    const s = await api.audioStatus?.().catch(() => null)
    setStatus(s?.ok ? (sfx ? s.sounds : s.acestep) || null : { ready: false, why: s?.error || 'Could not check this PC. Try again in a moment.' })
    const h = ((await api.musicHistory?.().catch(() => [])) || []) as Track[]
    setTracks(h.filter(t => t.modelId === modelId))
  }, [sfx, modelId])
  useEffect(() => { void load() }, [load])
  // What the run is really doing: waiting its turn on the GPU, or making the sound. Read from the running job, so it
  // is still right after leaving this tab and coming back.
  useEffect(() => {
    let on = true, had = false
    const read = async () => {
      const list = await api.studioActive?.().catch(() => null)
      if (!on || !list) return
      const j = list.find(x => x.modelId === modelId)
      if (j) { had = true; const waiting = j.wait?.phase === 'queued'; setLive({ line: j.wait && ['chat', 'line', 'room'].includes(j.wait.phase) ? waitLine(j.wait)! : !j.promptId ? 'Getting ready' : waiting ? `${waitLine(j.wait)}. Something else is using the graphics card` : sfx ? 'Making your sound' : 'Making your song', since: j.startedAt || Date.now() }) }
      else { setLive(null); if (had) { had = false; void load() } }
    }
    void read()
    const t = setInterval(() => void read(), 1500)
    return () => { on = false; clearInterval(t) }
  }, [modelId, load]) // eslint-disable-line react-hooks/exhaustive-deps

  const make = async () => {
    if (!text.trim()) { setError(sfx ? 'Type the sound first.' : 'Say what the song should sound like first.'); return }
    setBusy(true); setError('')
    const r = await api.audioGenerate?.(kind, sfx ? { prompt: text.trim(), seconds, jobId: newStudioJobId() } : { style: text.trim(), lyrics, instrumental, seconds, jobId: newStudioJobId() })
    setBusy(false); setLive(null)
    if (!r?.ok) setError(r?.error || 'It did not finish.')
    void load()
  }

  return (
    <div className="page-inner w-full flex flex-col gap-4" data-audio-maker={kind}>
      {sfx ? <header className="page-head pb-2">
        <div className="min-w-0 flex-1">
          <h1 className="page-title">Sound effects</h1>
          <p className="page-sub">Type a sound, like rain or footsteps.</p>
        </div>
      </header> : <MusicHead />}
      {choice}
      {status && !status.ready && <div data-audio-not-ready><NeedsSetup why={status.why} need={status.need} onReady={() => void load()} /></div>}
      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] gap-4 items-start">
      <section className="card p-4 flex flex-col gap-4">
        <div className="flex flex-col gap-2">
        <label className="field-label" htmlFor={`audio-${kind}-text`}>{sfx ? 'What sound do you want?' : 'What should it sound like?'}</label>
        <textarea id={`audio-${kind}-text`} className="input w-full !py-2 leading-relaxed resize-y" rows={3} value={text} onChange={e => setText(e.target.value)} placeholder={sfx ? 'Heavy rain and thunder' : 'Happy pop song, a girl singing'} />
        </div>
        {!sfx && <>
          <label className="flex items-center gap-3 rounded-[var(--radius-control)] border border-line bg-bg px-3 py-2 text-body text-ink cursor-pointer hover:border-line-strong"><input type="checkbox" checked={instrumental} onChange={e => setInstrumental(e.target.checked)} />No singing, just music</label>
          {!instrumental && <div className="flex flex-col gap-2">
            <label className="field-label" htmlFor="audio-acestep-lyrics">Words to sing <span className="font-normal text-faint">you can leave this empty</span></label>
            <textarea id="audio-acestep-lyrics" className="input w-full !py-2 leading-relaxed resize-y" rows={5} value={lyrics} onChange={e => setLyrics(e.target.value)} placeholder={'[Verse]\nCity lights are calling me\n\n[Chorus]\nWe run until the morning'} />
          </div>}
        </>}
        <div className="flex flex-col gap-2">
        <label className="field-label" htmlFor={`audio-${kind}-len`}>How long: {seconds} seconds</label>
        <input id={`audio-${kind}-len`} type="range" className="w-full cursor-pointer" min={sfx ? 1 : 10} max={sfx ? 30 : 300} value={seconds} onChange={e => setSeconds(Number(e.target.value))} />
        </div>
        {error && <p className="text-body text-bad" role="alert">{error}</p>}
        <button type="button" className="btn btn-accent mus-generate" disabled={busy || !!live || (status ? !status.ready : false)} onClick={make} data-audio-make>
          {(busy || live) && <Loader2 size={16} className="animate-spin" aria-hidden="true" />}{busy || live ? 'Working on it' : sfx ? 'Make the sound' : 'Make the song'}
        </button>
        {live && <p className="text-body text-dim tabular-nums" role="status" data-audio-live>{live.line}. {fmtAgo(live.since)} so far.</p>}
        {!live && !busy && <p className="text-caption text-faint">{status && !status.ready ? 'Finish the setup at the top first.' : sfx ? 'Takes about 30 seconds.' : 'Takes about a minute.'}</p>}
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="section-title">{sfx ? 'Your sounds' : 'Your quick songs'}</h2>
        {!tracks.length ? <p className="text-body text-dim">Nothing yet. Your first one shows up here.</p> :
          <ul className="flex flex-col gap-2">{tracks.slice(0, drawn).map((t, i) => <TrackRow key={(t.id || '') + i} t={t} />)}</ul>}
        {tracks.length > drawn && <button type="button" className="btn btn-sm self-start" onClick={() => setDrawn(n => n + 40)}>Show older ({tracks.length - drawn})</button>}
      </section>
      </div>
    </div>
  )
}

const fmtAgo = (since: number) => { const s = Math.max(0, Math.floor((Date.now() - since) / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` }

function TrackRow({ t }: { t: Track }) {
  const m = t.media?.[0]
  return (
    <li className="rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 flex flex-col gap-2">
      <div className="flex items-center gap-3 text-body">
        <Play size={14} aria-hidden="true" className="shrink-0 text-faint" />
        <span className="flex-1 min-w-0 truncate text-ink" title={t.prompt}>{t.prompt}</span>
        <span className="text-caption text-faint tabular-nums">{new Date(t.ts).toLocaleDateString()}</span>
        {m && <SendTo iconOnly className="btn btn-ghost btn-sm btn-icon" item={{ type: 'audio', url: m.url, title: t.prompt || m.filename }} />}
        {m && <SaveFile className="btn btn-ghost btn-sm btn-icon" url={m.url} name={m.filename} />}
      </div>
      {t.status === 'error' ? <p className="text-caption text-bad">{t.error}</p> : m ? <><MediaThumb file={m.url} kind="audio" alt="The shape of this sound" width={480} label={false} className="w-full h-12" /><audio controls preload="none" src={m.url} className="w-full h-8" /></> : null}
    </li>
  )
}
