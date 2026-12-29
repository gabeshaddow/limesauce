// Lyrics videos, one page: 1 Song, 2 Template, 3 Make. The big preview on the right is a few real seconds of
// the video with the person's own words. The main process does the work (lyric-studio.cjs): it reads the song,
// listens for the words, draws the preview and makes the file. This page only shows what it reports.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, ArrowLeft, CheckCircle2, ChevronDown, Ear, FolderOpen, Loader2, Music2, Palette, PenLine, Play, Square, Upload, X } from 'lucide-react'
import { Segmented } from '../design/ui/toggle-group'
import { api, bridge, type Status } from '../lib/lyricApi'
import { HelpersButton, HelpersNote } from './GetHelpers'
import { useWhenHelpersChange } from '../lib/helpers'
import { isStepBack } from '../lib/modalKeys'
import { useViewVisible } from '../lib/visibility'
import { LyricGallery } from './LyricGallery'
import { LyricLook } from './LyricLook'
import { LyricPreview, type Clip } from './LyricPreview'
import { LyricVideos } from './LyricVideos'
import { LyricWords } from './LyricWords'
import {
  acceptsSong, countGuesses, countWords, emptyHistory, fmtClock, LENGTHS, lengthOf, linesToText, LYRIC_SONG_EVENT, matchLine, moveRange, progressLine, pushHistory, spanOf, stripBars, takeSong, wordsInside,
  type AspectId, type History, type LengthId, type Line, type ListenState, type LyricJob, type Project, type SongHandoff,
} from '../lib/lyricStudio'

type Song = { file: string; name: string; duration: number }
type ListedSong = { file: string; name: string; bytes: number; mtime: number; opened?: number }
type Panel = 'templates' | 'words' | 'look'

function Step({ n, title, children, right }: { n: number; title: string; right?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section aria-label={title} data-lyric-step={n}>
      <div className="mb-3 flex min-h-8 flex-wrap items-center gap-3">
        <span className="grid h-6 w-6 place-items-center rounded-full bg-elevated text-caption font-semibold text-ink" aria-hidden="true">{n}</span>
        <h2 className="section-title">{title}</h2>
        {right && <div className="ml-auto flex items-center gap-2">{right}</div>}
      </div>
      {children}
    </section>
  )
}

/** The whole song as a small strip with the part that will be in the video marked. Drag it to use another part. */
function SongStrip({ peaks, range, duration, onStart }: { peaks: Uint8Array | null; range: { start: number; end: number }; duration: number; onStart: (t: number) => void }) {
  const { start, end } = spanOf(range, duration), room = Math.max(0, duration - (end - start))
  const [drag, setDrag] = useState<number | null>(null)
  const at = drag ?? start, len = end - start
  const bars = useMemo(() => (peaks ? stripBars(peaks, 120) : []), [peaks])
  const send = () => { if (drag != null) { onStart(drag); setDrag(null) } }
  return (
    <div className="min-w-[170px] flex-1">
      <div className="relative h-8 overflow-hidden rounded-lg bg-elevated focus-within:ring-2 focus-within:ring-[var(--focus-ring)]">
        <svg viewBox="0 0 120 32" preserveAspectRatio="none" className="absolute inset-0 h-full w-full" aria-hidden="true">
          {bars.map((b, i) => { const t = (i + 0.5) / 120 * duration, h = Math.max(1.5, b * 28); return <rect key={i} x={i + 0.15} y={16 - h / 2} width={0.7} height={h} fill={t >= at && t <= at + len ? 'var(--color-ink)' : 'var(--color-faint)'} opacity={t >= at && t <= at + len ? 1 : 0.45} /> })}
        </svg>
        <div className="pointer-events-none absolute inset-y-0 rounded-lg border-2 border-accent" style={{ left: `${at / duration * 100}%`, width: `${Math.min(100, len / duration * 100)}%` }} aria-hidden="true" />
        <input type="range" min={0} max={room} step={0.1} value={Math.min(at, room)} disabled={room < 0.5} aria-label="Where the video starts in the song" aria-valuetext={fmtClock(at)} data-lyric-start
          onChange={e => setDrag(Number(e.target.value))} onPointerUp={send} onKeyUp={send} onBlur={send} className="absolute inset-0 h-full w-full cursor-pointer opacity-0" />
      </div>
      <p className="mt-0.5 truncate text-caption tabular-nums text-faint">{room < 0.5 ? `The whole song, ${fmtClock(duration)}` : `${fmtClock(at)} to ${fmtClock(at + len)}. Drag to move it.`}</p>
    </div>
  )
}

export function LyricStudio({ header }: { header?: React.ReactNode }) {
  const [status, setStatus] = useState<Status | null>(null)
  const [songs, setSongs] = useState<ListedSong[]>([])
  const [allSongs, setAllSongs] = useState(false)
  const [song, setSong] = useState<Song | null>(null)
  const [peaks, setPeaks] = useState<Uint8Array | null>(null)
  const [project, setProject] = useState<Project | null>(null)
  const [first, setFirst] = useState<{ template?: string; length?: LengthId; aspect?: AspectId }>({})  // what was picked before there is a song
  const [blockers, setBlockers] = useState<string[]>([])
  const [jobs, setJobs] = useState<LyricJob[]>([])
  const [listen, setListen] = useState<ListenState>({ status: 'idle', file: '', detail: '', startedAt: null })
  const [heard, setHeard] = useState<{ words: number } | null>(null)
  const [beats, setBeats] = useState<number[]>([])
  const [busy, setBusy] = useState('')
  const [note, setNote] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null)
  const [panel, setPanel] = useState<Panel>('templates')
  const [typing, setTyping] = useState(false)               // the paste box is open although there are words
  const [clip, setClip] = useState<Clip | null>(null)
  const [clipBusy, setClipBusy] = useState(false)
  const [clipNote, setClipNote] = useState<'' | 'empty' | string>('')
  const [at, setAt] = useState<number | null>(null)          // the moment of the song the preview starts from
  const [dragOver, setDragOver] = useState(false)
  const [lastJob, setLastJob] = useState('')
  const hist = useRef<History<Line[]>>(emptyHistory())
  const live = useRef({ project, song, first }); live.current = { project, song, first }

  const say = useCallback((tone: 'ok' | 'bad', text: string) => setNote({ tone, text }), [])
  const loadSongs = useCallback(() => { void api('songs').then(r => { if (r?.ok) setSongs(r.songs || []) }) }, [])

  useWhenHelpersChange(['ffmpeg', 'speech'], () => { void api('status').then(r => { if (r?.ok) setStatus(r) }) })
  // ---- start: what this PC can do, the finished videos, the songs to offer
  useEffect(() => {
    let on = true
    void api('status').then(r => { if (on && r?.ok) { setStatus(r); setJobs(r.jobs || []); setListen(r.listen) } })
    loadSongs()
    const off = bridge()?.onLyricChanged?.((s: { jobs: LyricJob[]; listen: ListenState }) => { setJobs(s.jobs || []); setListen(s.listen) })
    return () => { on = false; off?.() }
  }, [loadSongs])

  const openSong = useCallback(async (input: string | SongHandoff) => {
    setBusy('Reading the song'); setNote(null)
    const h = typeof input === 'string' ? { file: input } : input
    // The song on the page is saved first, so the last edits are not lost when another song takes its place.
    if (live.current.project && live.current.song) await api('save', live.current.project)
    const r = await api('open', h.file ? { file: h.file } : { musicFile: h.musicFile })
    setBusy('')
    if (!r?.ok) { say('bad', r?.error || 'The song could not be opened.'); return }
    let p: Project = r.project
    // A song that comes from the Music page brings its own lyrics and title the first time.
    if (r.fresh) p = { ...p, template: live.current.project?.template || p.template, title: h.title?.trim() || p.title, text: h.lyrics || p.text, mode: h.instrumental ? 'instrumental' : p.mode, visual: h.instrumental ? 'bars' : p.visual }
    // A template, shape or length picked before the song was opened is kept.
    const f = live.current.first
    if (f.template) p = { ...p, template: f.template }
    if (f.aspect) p = { ...p, aspect: f.aspect }
    if (f.length) { const best = f.length === 'all' ? { range: { start: 0, end: 0 } } : await api('range', { file: r.song.file, length: Number(f.length), lines: p.wordsFrom === 'spread' ? [] : p.lines }); if (best?.range) p = { ...p, range: best.range } }
    setFirst({})
    hist.current = emptyHistory()
    setSong(r.song); setPeaks(r.peaks); setProject(p); setHeard(r.heard); setBeats([]); setClip(null); setClipNote(''); setAt(null); setPanel('templates'); setTyping(false); setBlockers([])
  }, [say])

  useEffect(() => {
    // The event may also carry the song itself, for a sender that is not part of this bundle.
    const take = (e?: Event) => { const d = (e as CustomEvent<SongHandoff> | undefined)?.detail; const s = takeSong() || (d && (d.file || d.musicFile) ? d : null); if (s) void openSong(s) }
    take()
    window.addEventListener(LYRIC_SONG_EVENT, take)
    return () => window.removeEventListener(LYRIC_SONG_EVENT, take)
  }, [openSong])

  const change = useCallback((patch: Partial<Project> | ((p: Project) => Project)) => { setProject(p => (p ? (typeof patch === 'function' ? patch(p) : { ...p, ...patch }) : p)) }, [])
  // Every change is checked by the main process, and saved a moment later.
  useEffect(() => {
    if (!project || !song) return
    let on = true
    const a = setTimeout(() => { void api('plan', project).then(r => { if (on && r?.ok) setBlockers(r.blockers || []) }) }, 60)
    const b = setTimeout(() => { void api('save', project) }, 700)
    return () => { on = false; clearTimeout(a); clearTimeout(b) }
  }, [project, song])

  // ---- the preview: asked for again a blink after anything it shows has changed
  const ready = !!project && (project.mode === 'instrumental' ? !!project.title : project.lines.length > 0)
  const look = useMemo(() => { if (!project) return ''; const { text: _t, wordsFrom: _w, ...rest } = project; return JSON.stringify(rest) }, [project])
  useEffect(() => {
    if (!ready || !look) { setClip(null); setClipBusy(false); setClipNote(''); return }
    let on = true
    const id = setTimeout(async () => {
      setClipBusy(true)
      const r = await api('preview', live.current.project, { t: at })
      if (!on) return
      setClipBusy(false)
      if (r?.superseded) return
      if (r?.ok) { setClip({ file: r.file, start: r.start, end: r.end }); setClipNote('') } else { setClip(null); setClipNote(r?.empty ? 'empty' : r?.error || 'The preview could not be drawn.') }
    }, 110)
    return () => { on = false; clearTimeout(id) }
  }, [ready, look, at])

  // ---- the part of the song in the video
  const lay = async (range: { start: number; end: number }) => {
    const p = live.current.project, s = live.current.song
    if (!p || !s) return
    setAt(null)
    // Words that were only laid out, never timed, move along with the part of the song.
    if (p.wordsFrom === 'spread' && p.lines.length && countGuesses(p.lines) === countWords(p.lines)) {
      const r = await api('words', { file: s.file, text: linesToText(p.lines), how: 'spread', range })
      if (r?.ok) { change({ range, lines: r.lines }); return }
    }
    change({ range })
  }
  const setLength = async (id: LengthId) => {
    const p = live.current.project, s = live.current.song
    if (!p || !s) { setFirst(f => ({ ...f, length: id })); return }
    if (id === 'all') { void lay({ start: 0, end: 0 }); return }
    const r = await api('range', { file: s.file, length: Number(id), lines: p.wordsFrom === 'spread' ? [] : p.lines })
    if (r?.ok) void lay(r.range)
  }
  /** After the words got real times: the best part of the song that has them. */
  const aim = useCallback(async (lines: Line[]) => {
    const p = live.current.project, s = live.current.song
    if (!p || !s || !(p.range.end > p.range.start)) return
    const r = await api('range', { file: s.file, length: p.range.end - p.range.start, lines })
    setAt(null)
    if (r?.ok) change({ range: r.range })
  }, [change])

  // ---- the words
  const listening = listen.status === 'running' && listen.file === song?.file
  const makeWords = async (how: 'match' | 'heard' | 'spread') => {
    if (!song || !project) return
    setNote(null)
    if (how !== 'spread' && !heard) {
      const r = await api('listen', song.file)
      if (!r?.ok) { if (!r?.cancelled) say('bad', r?.error || 'The words could not be heard.'); return }
      setHeard({ words: r.words.length }); setBeats(r.beats || [])
      if (!r.words.length) { say('bad', 'No words were heard in this song. Paste them, then press Skip listening.'); return }
    }
    const r = await api('words', { file: song.file, text: live.current.project?.text || '', how, range: project.range })
    if (!r?.ok) { say('bad', r?.error || 'The words could not be placed.'); return }
    hist.current = pushHistory(hist.current, project.lines)
    setBeats(r.beats || []); setTyping(false); setAt(null)
    change(p => ({ ...p, lines: r.lines, text: how === 'heard' ? linesToText(r.lines) : p.text, wordsFrom: r.how === 'heard' ? 'heard' : r.how === 'spread' ? 'spread' : 'paste' }))
    say('ok', matchLine(r))
    if (r.how !== 'spread') void aim(r.lines)
  }
  const onLines = useCallback((lines: Line[]) => change({ lines }), [change])
  const onTapped = useCallback((lines: Line[]) => { change(p => ({ ...p, wordsFrom: 'paste' })); say('ok', 'The timing is kept. Watch the preview to check it.'); void aim(lines) }, [change, say, aim])
  const onError = useCallback((t: string) => say('bad', t), [say])

  // ---- files
  const pickSong = async () => { const r = await api('pickSong'); if (r?.ok) void openSong(r.file) }
  const drop = (e: React.DragEvent) => {
    e.preventDefault(); setDragOver(false)
    const f = [...e.dataTransfer.files].find(x => acceptsSong(x.name)), p = f ? (bridge()?.pathForFile?.(f) || '') : ''
    if (p) void openSong(p); else say('bad', 'Drop a sound file, or a video with sound.')
  }
  const pickBackground = async (kind: 'image' | 'video', add = false) => {
    const r = await api(kind === 'image' ? 'pickPicture' : 'pickVideo')
    if (!r?.ok) return
    const good: string[] = []
    for (const f of (r.files || [r.file]) as string[]) { const m = await api('media', f); if (m?.ok && m.kind === kind) good.push(m.file); else say('bad', m?.error || 'That file could not be used.') }
    if (good.length) change(p => ({ ...p, background: { ...p.background, kind, files: kind === 'video' ? good.slice(0, 1) : [...new Set([...(add ? p.background.files : []), ...good])].slice(0, 20) } }))
  }

  // ---- make the video
  const make = async () => {
    if (!project) return
    const r = await api('add', project)
    if (!r?.ok) say('bad', r?.error || 'The video could not be started.'); else { setLastJob(r.id); setNote(null) }
  }
  const step = (by: 1 | -1) => {
    if (!clip || !project || !song) return
    const span = spanOf(project.range, song.duration), to = by > 0 ? clip.end + 0.05 : clip.start - 4.2
    setAt(to >= span.end - 1 ? span.start : to < span.start ? (clip.start <= span.start + 0.4 ? Math.max(span.start, span.end - 4) : span.start) : to)
  }

  // Escape in Change the look goes back to the templates, not off the page. Fix words has more keys and does this itself.
  const visible = useViewVisible()
  const toTemplates = useCallback(() => setPanel('templates'), [])
  useEffect(() => {
    if (!visible || panel !== 'look') return
    const key = (e: KeyboardEvent) => { if (isStepBack(e)) { e.preventDefault(); toTemplates() } }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [visible, panel, toTemplates])

  // The panel that was opened is brought to the top, so its tools are not under the bottom bar.
  const side = useRef<HTMLElement>(null)
  useEffect(() => { if (panel !== 'templates') side.current?.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }) }, [panel])

  const lyrics = project?.mode !== 'instrumental'
  const words = project ? countWords(project.lines) : 0
  const template = project?.template || first.template || 'colour-fill', tpl = status?.templates.find(t => t.id === template)
  const shape = status?.aspects.find(a => a.id === (project?.aspect || first.aspect)) || { w: 9, h: 16 }
  const job = jobs.find(j => j.id === lastJob)
  const making = jobs.find(j => j.status === 'running')
  const pick = (id: string) => { if (project) change({ template: id }); else setFirst(f => ({ ...f, template: id })) }
  const askWords = !!project && lyrics && (!words || typing)
  const inside = !!project && !!song && wordsInside(project.lines, spanOf(project.range, song.duration)) > 0
  const why = !song ? 'Pick a song to start' : lyrics && !words ? 'Add the words first' : lyrics && !inside ? 'No words in this part' : blockers[0] || ''

  const banner = note && (
    <div role="status" className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-body ${note.tone === 'bad' ? 'border-bad/40 text-bad' : 'border-line text-dim'}`}>
      {note.tone === 'bad' ? <AlertCircle size={14} className="mt-1 shrink-0" /> : <CheckCircle2 size={14} className="mt-1 shrink-0 text-ok" />}
      <span className="min-w-0 flex-1">{note.text}</span>
      <button type="button" className="btn btn-sm btn-ghost btn-icon -my-1" aria-label="Close this message" title="Close" onClick={() => setNote(null)}><X size={12} /></button>
    </div>
  )

  return (
    <div className="@container" data-lyric-studio={song ? 'open' : 'empty'} onDragOver={e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDragOver(true) } }} onDragLeave={e => { if (e.currentTarget === e.target) setDragOver(false) }} onDrop={drop}>
      {status && !status.available && <HelpersNote className="mb-4" need={status.canListen ? ['ffmpeg'] : ['ffmpeg', 'speech']}>Lyric videos need a free video helper. It is not on this PC yet.</HelpersNote>}
      <div className="grid gap-x-8 gap-y-6 @3xl:grid-cols-[minmax(0,1fr)_minmax(270px,340px)] @3xl:grid-rows-[auto_1fr]">
        {/* The page name stays first when the parts stack; the preview comes right after it. */}
        <div className="order-first min-w-0 @3xl:order-none">{header}</div>
        <div className="min-w-0 space-y-6 @3xl:col-start-1 @3xl:row-start-2">
          {banner}
          <Step n={1} title={song ? 'Song' : 'Pick a song'}
            right={song && project && <button type="button" className="btn btn-sm" onClick={() => { void api('save', project); setSong(null); setProject(null); setClip(null); setPanel('templates'); setNote(null); loadSongs() }}>Change song</button>}>
            {!song || !project ? (
              <div className={`rounded-xl border border-dashed p-4 ${dragOver ? 'border-accent bg-elevated' : 'border-line-strong'}`}>
                <div className="flex flex-wrap items-center gap-3">
                  <button type="button" className="btn btn-accent" onClick={pickSong} disabled={!!busy}>{busy ? <Loader2 size={14} className="animate-spin" /> : <Upload size={14} />} {busy || 'Choose a song'}</button>
                  <span className="text-body text-dim">or drop one here</span>
                </div>
                {songs.length > 0 && (
                  <div className="mt-4">
                    <p className="mb-2 text-caption text-faint">Songs on this PC</p>
                    <ul className="flex flex-wrap gap-2">
                      {(allSongs ? songs : songs.slice(0, 6)).map(m => <li key={m.file} className="max-w-full"><button type="button" className="btn btn-sm max-w-[260px]" title={m.name} onClick={() => openSong(m.file)} disabled={!!busy} data-music-song><Music2 size={12} className="shrink-0" aria-hidden="true" /><span className="truncate">{m.name}</span></button></li>)}
                      {songs.length > 6 && <li><button type="button" className="btn btn-sm btn-ghost" aria-expanded={allSongs} onClick={() => setAllSongs(v => !v)}>{allSongs ? 'Fewer' : `${songs.length - 6} more`} <ChevronDown size={12} className={allSongs ? 'rotate-180' : ''} /></button></li>}
                    </ul>
                  </div>
                )}
              </div>
            ) : (
              <div className="card p-4">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-3">
                  <Music2 size={16} className="shrink-0 text-faint" aria-hidden="true" />
                  <span className="flex min-w-0 flex-[1_1_100px] gap-2 text-body font-medium text-ink" title={song.file}><span className="truncate">{project.title || song.name}</span><span className="shrink-0 font-normal tabular-nums text-faint">{fmtClock(song.duration)}</span></span>
                  {lyrics && words > 0 && !typing && (
                    <>
                      <span className="text-caption text-dim" data-words-count>{words} {words === 1 ? 'word' : 'words'}</span>
                      <button type="button" className="btn btn-sm" aria-pressed={panel === 'words'} onClick={() => setPanel(p => (p === 'words' ? 'templates' : 'words'))}><PenLine size={12} /> Fix words</button>
                      <button type="button" className="btn btn-sm btn-ghost" onClick={() => { change(p => ({ ...p, text: p.text || linesToText(p.lines) })); setTyping(true) }}>Paste again</button>
                    </>
                  )}
                  {!lyrics && <button type="button" className="btn btn-sm" onClick={() => change({ mode: 'lyrics', visual: 'none' })}>Add words</button>}
                </div>
                {askWords && (
                  <div className="mt-3 space-y-3" data-lyric-paste>
                    <textarea className="input h-36 w-full resize-y !py-2 leading-relaxed" spellCheck={false} placeholder={'Paste the words of the song here.\nOne line of the song on each line.'} aria-label="The words of the song" value={project.text} onChange={e => change({ text: e.target.value })} />
                    {!listening && status?.available && !status.canListen && <div className="flex flex-wrap items-center gap-2 text-body text-dim" data-lyric-need-speech><span className="min-w-[200px] flex-1">LimeSauce can listen and put every word on its time. It needs a free word listener first.</span><HelpersButton need={['speech']} className="btn btn-sm" /></div>}
                    {listening ? (
                      <div className="flex items-center gap-2 text-body text-dim" role="status"><Loader2 size={14} className="animate-spin" /> <span className="flex-1">{listen.detail}</span><button type="button" className="btn btn-sm" onClick={() => api('stopListening')}>Stop</button></div>
                    ) : (
                      <div className="flex flex-wrap items-center gap-2">
                        {project.text.trim() ? (
                          status?.canListen ? (
                            <>
                              <button type="button" className="btn btn-accent" onClick={() => makeWords('match')} title="Listens to the song and puts every word on its time"><Ear size={14} /> Match to the singing</button>
                              <button type="button" className="btn" onClick={() => makeWords('spread')} title="Puts the words in at an even pace. You set the timing yourself with Tap along.">Skip listening</button>
                            </>
                          ) : <button type="button" className="btn btn-accent" onClick={() => makeWords('spread')}>Use these words</button>
                        ) : status?.canListen ? <button type="button" className="btn btn-accent" onClick={() => makeWords('heard')} title="Listens to the song and writes the words down"><Ear size={14} /> Write the words for me</button> : null}
                        {typing && <button type="button" className="btn btn-ghost" onClick={() => setTyping(false)}>Keep the old words</button>}
                        {!typing && <button type="button" className="btn btn-ghost" onClick={() => change(p => ({ ...p, mode: 'instrumental', visual: p.visual === 'none' ? 'bars' : p.visual }))}>This song has no words</button>}
                      </div>
                    )}
                  </div>
                )}
                {!lyrics && <p className="mt-2 text-caption text-dim">The video shows the name of the song and moves with the sound. Change the name under Change the look.</p>}
              </div>
            )}
          </Step>

          {panel === 'templates' || !project || !song ? (
            <Step n={2} title="Pick a template">
              {status ? <LyricGallery groups={status.groups} templates={status.templates} value={template} onPick={pick} /> : <div className="skeleton h-64 rounded-xl" />}
            </Step>
          ) : (
            <section ref={side} className="scroll-mt-4" aria-label={panel === 'words' ? 'Fix words' : 'Change the look'}>
              <div className="mb-3 flex items-center gap-3"><button type="button" className="btn btn-sm" onClick={() => setPanel('templates')} data-lyric-back><ArrowLeft size={14} /> Templates</button><h2 className="section-title">{panel === 'words' ? 'Fix words' : 'Change the look'}</h2></div>
              {panel === 'words'
                ? <LyricWords project={project} song={song} peaks={peaks} beats={beats} hist={hist} onLines={onLines} onTapped={onTapped} onError={onError} onLeave={toTemplates} />
                : <LyricLook project={project} template={tpl} fonts={status?.fonts || []} change={change} onPick={pickBackground} />}
            </section>
          )}
          <LyricVideos jobs={jobs} />
        </div>

        <aside className="order-first min-w-0 @3xl:order-none @3xl:col-start-2 @3xl:row-span-2 @3xl:row-start-1" aria-label="Preview">
          <div className="@3xl:sticky @3xl:top-4">
            <LyricPreview clip={clip} sample={tpl?.preview || null} busy={clipBusy} shape={shape} onStep={clip && project && song && lyrics ? step : null}
              message={clipNote === 'empty' ? <>No words in this part of the song. <button type="button" className="min-h-6 underline" onClick={() => project && aim(project.lines)}>Go to the words</button></> : clipNote || (!ready ? (song ? 'Add the words to see them here.' : `${tpl?.name || ''}. Pick a song to see your own words.`) : '')} />
            {project && <div className="mt-2 flex justify-center"><button type="button" className="btn" aria-pressed={panel === 'look'} onClick={() => setPanel(p => (p === 'look' ? 'templates' : 'look'))} data-lyric-look-button><Palette size={14} /> Change the look</button></div>}
          </div>
        </aside>
      </div>

      {/* 3 Make: always on screen */}
      <div className="sticky bottom-0 z-30 -mx-2 mt-6 pb-3 pt-2" data-lyric-bar>
        <div className="rounded-2xl border border-line bg-surface px-4 py-3 shadow-[var(--shadow-overlay)]">
          {(making || job) && (
            <div className="mb-3 flex flex-wrap items-center gap-2 border-b border-line pb-3 text-caption" role="status" data-lyric-progress>
              {making ? (
                <><Loader2 size={14} className="animate-spin text-dim" /><span className="tabular-nums text-dim">Making {making.title || 'your video'}. {progressLine(making)}</span><span className="h-1.5 min-w-24 flex-1 overflow-hidden rounded-full bg-elevated"><span className="block h-full rounded-full bg-accent transition-[width] duration-300" style={{ width: `${making.percent || 0}%` }} /></span><button type="button" className="btn btn-sm" onClick={() => api('cancel', making.id)}><Square size={12} /> Cancel</button></>
              ) : job?.status === 'done' ? (
                <><CheckCircle2 size={14} className="text-ok" /><span className="min-w-0 flex-1 truncate text-ink">Your video is ready{job.seconds != null ? `. It took ${Math.max(1, Math.round(job.seconds))} seconds` : ''}.</span><button type="button" className="btn btn-sm" onClick={() => api('openFile', job.id)}><Play size={12} /> Play</button><button type="button" className="btn btn-sm" onClick={() => api('reveal', job.id)}><FolderOpen size={12} /> Show in folder</button><button type="button" className="btn btn-sm btn-ghost btn-icon" aria-label="Close this message" title="Close" onClick={() => setLastJob('')}><X size={12} /></button></>
              ) : job?.status === 'failed' ? <><AlertCircle size={14} className="text-bad" /><span className="flex-1 text-bad">{job.error}</span><button type="button" className="btn btn-sm" onClick={() => api('retry', job.id)}>Try again</button><button type="button" className="btn btn-sm btn-ghost btn-icon" aria-label="Close this message" title="Close" onClick={() => setLastJob('')}><X size={12} /></button></> : job?.status === 'cancelled' ? <><span className="flex-1 text-dim">Stopped. No file was left behind.</span><button type="button" className="btn btn-sm btn-ghost btn-icon" aria-label="Close this message" title="Close" onClick={() => setLastJob('')}><X size={12} /></button></> : <span className="text-dim">Waiting its turn.</span>}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 @5xl:gap-x-4" role="group" aria-label="3 Make the video">
            <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-elevated text-caption font-semibold text-ink" aria-hidden="true">3</span>
            <Segmented label="Length" value={(project && song ? lengthOf(project.range, song.duration) : first.length || '30') ?? ('' as LengthId)} onValueChange={v => { void setLength(v) }} items={LENGTHS.filter(l => l.value === 'all' || !song || song.duration > Number(l.value) + 2)} />
            {project && song && <SongStrip peaks={peaks} range={project.range} duration={song.duration} onStart={t => { void lay(moveRange(project.range, t, song.duration)) }} />}
            <Segmented label="Shape" value={project?.aspect || first.aspect || '9:16'} onValueChange={v => { if (project) change({ aspect: v as AspectId }); else setFirst(f => ({ ...f, aspect: v as AspectId })) }}
              items={(status?.aspects || []).map(a => ({ value: a.id, title: `${a.label}: ${a.hint}`, label: <><span className="inline-block rounded-[2px] border-[1.5px] border-current" style={{ width: Math.round(a.w / Math.max(a.w, a.h) * 13), height: Math.round(a.h / Math.max(a.w, a.h) * 13) }} aria-hidden="true" /> <span className="hidden @5xl:inline">{a.label}</span></> }))} />
            <div className="ml-auto flex items-center gap-3">
              {why && <span className="max-w-[30ch] text-right text-caption text-dim" data-lyric-blocker>{why}</span>}
              <button type="button" className="btn btn-accent btn-lg" onClick={make} disabled={!project || !!why || !status?.available} data-lyric-make>Make video</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
