// Downloader: its own small app inside Tools. Paste one link or many; each is looked up first, so you
// see the real title, channel, length and picture and pick from the qualities the link really offers,
// with their sizes. Then a queue with live progress, pause, resume and cancel, and a history that is
// still there after a restart. The work is done by yt-dlp and gallery-dl in the main process
// (downloader.cjs); this page only shows what it reports. Nothing starts without a click.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, CheckCircle2, ClipboardPaste, Download, Film, FolderOpen, Images, ListVideo, Loader2, Music2, Pause, Play, RefreshCw, RotateCcw, Search, Trash2, X } from 'lucide-react'
import { Segmented } from '../design/ui/toggle-group'
import { Switch } from '../design/ui/switch'
import { SendTo } from './SendTo'
import { fileUrl } from '../lib/kits'
import { ambient } from '../lib/ambient'
import { parseTime } from '../lib/shrink'
import { onFileSent } from '../lib/sendFile'
import { useHelpers, useWhenHelpersChange } from '../lib/helpers'
import { HelpersForError, HelpersNote } from './GetHelpers'
import type { DlChoice, DlInfo, DlPlaylistInfo, DlStatusReply, DlVersion, DlVideoInfo, DownloadJob } from '../lib/api'
import {
  BROWSER_NAMES, choiceLine, clipLine, defaultChoice, fmtBytes, fmtTime, jobName, looksLikePlaylist, progressLine, queueSummary, siteOf, sizeLabel,
  splitJobs, splitLinks, tookLine, totalSize, versionNote,
} from '../lib/downloads'

const bridge = () => (window as any).cc
const api = (op: string, ...args: unknown[]): Promise<any> => bridge()?.dl?.(op, ...args) ?? Promise.resolve({ ok: false, error: 'The downloader is not available here.' })
const CHOICE_KEY = 'ls.dl.choice'
const lastChoice = () => { try { return localStorage.getItem(CHOICE_KEY) } catch { return null } }
const img = (f: string) => fileUrl(f)

/** The general choices for playlist rows, which are not looked up one by one. Same ids as the main process uses. */
const GENERAL: { id: string; label: string }[] = [
  { id: 'best', label: 'Best quality' }, { id: 'v1080', label: '1080p' }, { id: 'v720', label: '720p' }, { id: 'v480', label: '480p' },
  { id: 'mp3', label: 'MP3 (sound only)' }, { id: 'm4a', label: 'M4A (sound only)' }, { id: 'wav', label: 'WAV (sound only)' },
]

/** A list longer than this starts with nothing picked, so one click cannot queue hundreds of downloads. */
const BIG_LIST = 50

type Staged = {
  url: string; state: 'loading' | 'ready' | 'error'; info?: DlInfo; error?: string; canUpdate?: boolean; wantsSignIn?: boolean
  choiceId: string
  /** Playlist rows that are ticked (their links). */
  picked?: string[]
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-2 @md:grid-cols-[132px_minmax(0,1fr)] @md:items-start">
      <div className="field-label @md:pt-2">{label}</div>
      <div className="min-w-0 space-y-2">{children}{hint && <p className="text-caption text-faint max-w-[68ch]">{hint}</p>}</div>
    </div>
  )
}

function Thumb({ src, kind, alt, className }: { src: string; kind: DownloadJob['kind']; alt: string; className: string }) {
  const [broken, setBroken] = useState(false)
  useEffect(() => { setBroken(false) }, [src])
  const Icon = kind === 'audio' ? Music2 : kind === 'images' ? Images : Film
  return (
    <div className={'shrink-0 overflow-hidden rounded-lg bg-black grid place-items-center ' + className}>
      {src && !broken ? <img src={src} alt={alt} loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)} className="h-full w-full object-cover" />
        : <Icon size={16} className="text-white/45" aria-hidden="true" />}
    </div>
  )
}

function TimeBox({ value, label, onCommit }: { value: number; label: string; onCommit: (sec: number) => void }) {
  const [text, setText] = useState(fmtTime(value))
  useEffect(() => { setText(fmtTime(value)) }, [value])
  const commit = () => { const v = parseTime(text); if (v == null) setText(fmtTime(value)); else onCommit(v) }
  return <input className="input w-[88px] tabular-nums" value={text} aria-label={label} onChange={e => setText(e.target.value)} onBlur={commit} onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} />
}

/** The qualities one video really offers, as a list to pick from. Sizes are the site's own numbers. */
function QualityList({ choices, value, onChange, name }: { choices: DlChoice[]; value: string; onChange: (id: string) => void; name: string }) {
  const groups = [{ label: 'Video', items: choices.filter(c => c.kind === 'video') }, { label: 'Sound only', items: choices.filter(c => c.kind === 'audio') }].filter(g => g.items.length)
  return (
    <div className="grid gap-4 @2xl:grid-cols-2" role="radiogroup" aria-label="Quality" data-dl-quality>
      {groups.map(g => (
        <div key={g.label} className="min-w-0">
          <div className="ui-caps pb-2">{g.label}</div>
          <div className="space-y-1">
            {g.items.map(c => {
              const on = c.id === value
              return (
                <label key={c.id} data-choice={c.id} className={'flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2 transition-colors has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-[var(--color-accent)] ' + (on ? 'bg-elevated text-ink' : 'text-dim hover:bg-elevated hover:text-ink')}>
                  <input type="radio" name={name} className="sr-only" checked={on} onChange={() => onChange(c.id)} />
                  <span className="status-dot shrink-0" data-state={on ? 'ok' : undefined} style={on ? undefined : { opacity: 0.25 }} aria-hidden="true" />
                  <span className="min-w-0 flex-1">
                    <span className={'block text-body ' + (on ? 'font-semibold' : 'font-medium')}>{c.label}</span>
                    <span className="block truncate text-caption text-faint">{c.detail}</span>
                  </span>
                  <span className="shrink-0 text-caption tabular-nums text-dim">{sizeLabel(c) || 'size not stated'}</span>
                </label>
              )
            })}
          </div>
        </div>
      ))}
    </div>
  )
}

function Bar({ job }: { job: DownloadJob }) {
  const known = job.percent != null && job.stage === 'Downloading'
  return (
    <div className="relative h-1.5 rounded-full bg-elevated overflow-hidden" role="progressbar" aria-label={'Downloading ' + jobName(job)} aria-valuemin={0} aria-valuemax={100} aria-valuenow={known ? Math.floor(job.percent!) : undefined}>
      {known ? <div className="h-full bg-accent transition-[width] duration-300 motion-reduce:transition-none" style={{ width: `${job.percent}%` }} />
        : job.status === 'running' ? <div className="job-progress-indeterminate" />
          : <div className="h-full bg-[var(--color-faint)]" style={{ width: `${job.percent || 0}%` }} />}
    </div>
  )
}

/** Which browser's sign-in the downloader reads. LimeSauce never asks for a password and never sees one. */
function SignInSelect({ value, browsers, onChange }: { value: string; browsers: string[]; onChange: (browser: string) => void }) {
  return (
    <select className="input w-[260px] max-w-full" value={value} aria-label="Sign-in" data-dl-signin onChange={e => onChange(e.target.value)}>
      <option value="">Not signed in</option>
      {browsers.map(b => <option key={b} value={b}>Use my {BROWSER_NAMES[b] || b} sign-in</option>)}
    </select>
  )
}

function Row({ job, onUpdate, updating, signIn }: { job: DownloadJob; onUpdate: () => void; updating: boolean; signIn: React.ReactNode }) {
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null)
  const act = (op: string) => api(op, job.id).then(r => setMsg(r?.ok ? null : { text: r?.error || 'That did not work.', bad: true })).catch(e => setMsg({ text: String(e?.message || e), bad: true }))
  const name = jobName(job)
  const toLibrary = () => { void api('toLibrary', job.id).then(r => setMsg(r?.ok ? { text: 'Added to the Library.', bad: false } : { text: r?.error || 'Could not add it to the Library.', bad: true })) }
  const facts = [job.choiceLabel, job.status === 'done' && job.kind === 'images' ? `${job.count || 0} ${job.count === 1 ? 'picture' : 'pictures'}` : '', job.status === 'done' ? fmtBytes(job.bytes) : '',
    job.duration ? fmtTime(job.duration) : '', clipLine(job.opts?.clip), job.channel, job.platform !== 'Web' ? job.platform : '', job.status === 'done' ? tookLine(job) : ''].filter(Boolean)
  return (
    <li className="flex flex-wrap items-center gap-3 px-4 py-3" data-dl-job={job.status}>
      <Thumb src={job.thumb ? img(job.thumb) : ''} kind={job.kind} alt={'Picture of ' + name} className="h-[54px] w-24" />
      {/* The name keeps its room: in a small window the buttons drop to a line of their own instead of squeezing it out. */}
      <div className="min-w-[11rem] flex-1">
        <div className="truncate text-body font-medium" title={job.file || job.url}>{name}</div>
        <div className="truncate text-caption text-faint">{facts.join(' · ')}</div>
        {(job.status === 'running' || job.status === 'paused' || (job.status === 'queued' && !!job.percent)) && (
          <div className="mt-2">
            <Bar job={job} />
            <div className="mt-1 text-caption text-dim tabular-nums">{job.status === 'running' ? progressLine(job) : job.status === 'paused' ? (/^Stopping/.test(job.stage || '') ? job.stage : `Paused${job.percent ? ` at ${Math.floor(job.percent)}%` : ''}`) : `Waiting, ${Math.floor(job.percent || 0)}% already saved`}</div>
          </div>
        )}
        {job.status === 'queued' && !job.percent && <div className="text-caption text-dim">Waiting for its turn</div>}
        {job.note && <div className="text-caption text-faint">{job.note}</div>}
        {job.status === 'done' && job.missing && <div className="text-caption text-warn">The file was moved or deleted since.</div>}
        {job.status === 'failed' && <div className="text-caption text-bad break-words" title={job.detail || undefined}>{job.error || 'This download did not work.'}</div>}
        {job.status === 'failed' && <HelpersForError error={job.error} />}
        {job.status === 'failed' && job.wantsSignIn && <div className="mt-2 flex flex-wrap items-center gap-2 text-caption text-dim"><span>Sign-in</span>{signIn}</div>}
        {job.status === 'cancelled' && <div className="text-caption text-faint">Cancelled</div>}
        {msg && <div className={'text-caption ' + (msg.bad ? 'text-bad' : 'text-ok')} role={msg.bad ? 'alert' : 'status'}>{msg.text}</div>}
      </div>
      <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
        {(job.status === 'running' || job.status === 'queued') && <button className="btn btn-sm" onClick={() => act('pause')} title="Stops it and keeps what is already saved"><Pause size={12} aria-hidden="true" /> Pause</button>}
        {job.status === 'paused' && <button className="btn btn-sm" onClick={() => act('resume')} title="Carries on from the part already saved, when the site allows it"><Play size={12} aria-hidden="true" /> Resume</button>}
        {(job.status === 'running' || job.status === 'queued' || job.status === 'paused') && <button className="btn btn-sm" onClick={() => act('cancel')}><X size={12} aria-hidden="true" /> Cancel</button>}
        {job.status === 'done' && !job.missing && <>
          <CheckCircle2 size={14} className="text-ok" aria-hidden="true" />
          <button className="btn btn-sm" onClick={() => act('open')}><Play size={12} aria-hidden="true" /> {job.kind === 'images' ? 'Open folder' : 'Open'}</button>
          {job.kind !== 'images' && <button className="btn btn-sm" onClick={() => act('reveal')}><FolderOpen size={12} aria-hidden="true" /> Show in folder</button>}
          {job.kind !== 'images' && job.file && (
            <span className="contents" data-dl-send>
              <SendTo item={{ type: job.kind === 'audio' ? 'audio' : 'video', file: job.file, title: name }} extra={job.inLibrary ? [] : [{ id: 'library', label: 'Library', onSelect: toLibrary }]} />
            </span>
          )}
        </>}
        {job.status === 'failed' && job.canUpdate && <button className="btn btn-sm" onClick={onUpdate} disabled={updating}>{updating ? <Loader2 size={12} className="spin" aria-hidden="true" /> : <RefreshCw size={12} aria-hidden="true" />} Update the downloader</button>}
        {(job.status === 'failed' || job.status === 'cancelled') && <button className="btn btn-sm" onClick={() => act('retry')}><RotateCcw size={12} aria-hidden="true" /> Try again</button>}
        {(job.status === 'done' || job.status === 'failed' || job.status === 'cancelled') && <button className="btn btn-sm btn-ghost btn-icon" title="Remove from the list. The file stays." aria-label="Remove from the list" onClick={() => act('remove')}><Trash2 size={12} /></button>}
      </div>
    </li>
  )
}

function PlaylistBlock({ item, info, onChange }: { item: Staged; info: DlPlaylistInfo; onChange: (next: Partial<Staged>) => void }) {
  const picked = new Set(item.picked || [])
  const toggle = (url: string) => { const n = new Set(picked); if (n.has(url)) n.delete(url); else n.add(url); onChange({ picked: info.entries.filter(e => n.has(e.url)).map(e => e.url) }) }
  return (
    <div className="space-y-3" data-dl-playlist>
      <div className="flex flex-wrap items-center gap-3">
        <ListVideo size={16} className="text-accent shrink-0" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-body font-semibold">{info.title}</div>
          <div className="text-caption text-faint">{[info.channel, `${info.count} ${info.count === 1 ? 'video' : 'videos'}${info.total > info.count ? ` of ${info.total} listed` : ''}`, `${picked.size} picked`].filter(Boolean).join(' · ')}</div>
        </div>
        <button className="btn" onClick={() => onChange({ picked: picked.size === info.entries.length ? [] : info.entries.map(e => e.url) })}>{picked.size === info.entries.length ? 'Pick none' : 'Pick all'}</button>
        <select className="input w-[200px]" value={item.choiceId} aria-label="Quality for every video in the playlist" onChange={e => onChange({ choiceId: e.target.value })}>
          {GENERAL.map(g => <option key={g.id} value={g.id}>{g.label}</option>)}
        </select>
      </div>
      <ul className="max-h-[300px] overflow-y-auto rounded-lg border border-line divide-y divide-line/60">
        {info.entries.map((e, i) => (
          <li key={e.url}>
            <label className="flex cursor-pointer items-center gap-3 px-3 py-2 hover:bg-elevated">
              <input type="checkbox" className="accent-[var(--color-accent)]" checked={picked.has(e.url)} onChange={() => toggle(e.url)} aria-label={'Download ' + e.title} />
              <span className="w-6 shrink-0 text-right text-caption tabular-nums text-faint">{i + 1}</span>
              <Thumb src={e.thumbnail} kind="video" alt={'Picture of ' + e.title} className="h-9 w-16" />
              <span className="min-w-0 flex-1 truncate text-body">{e.title}</span>
              <span className="shrink-0 text-caption tabular-nums text-faint">{e.duration ? fmtTime(e.duration) : ''}</span>
            </label>
          </li>
        ))}
      </ul>
      {info.entries.length > BIG_LIST && <p className="text-caption text-faint">This is a long list, so nothing is picked to start with. Tick the videos you want, or press Pick all.</p>}
      <p className="text-caption text-faint">Each video is checked when its turn comes, so sizes are not known yet. If a video does not have the quality you picked, the closest one under it is saved.</p>
    </div>
  )
}

/** Save video, sound or pictures from a link with yt-dlp and gallery-dl, run as outside programs on this PC. */
export function Downloader() {
  const [state, setState] = useState<'loading' | 'ready' | 'missing' | 'locked'>('loading')
  const [status, setStatus] = useState<DlStatusReply>({ ok: false })
  const [jobs, setJobs] = useState<DownloadJob[]>([])
  const [version, setVersion] = useState<DlVersion | null>(null)
  const [updating, setUpdating] = useState(false)
  const [updateMsg, setUpdateMsg] = useState<{ text: string; bad: boolean } | null>(null)
  const [text, setText] = useState('')
  const [playlist, setPlaylist] = useState(false)
  const [staged, setStaged] = useState<Staged[]>([])
  const [subs, setSubs] = useState('')
  const [clipOn, setClipOn] = useState(false)
  const [clip, setClip] = useState({ start: 0, end: 0 })
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const doneCount = useRef(0)
  const round = useRef(0)

  const helpers = useHelpers()
  const refresh = useCallback(() => api('status').then((r: DlStatusReply) => {
    if (r?.locked) return setState('locked')
    setStatus(r || { ok: false }); setJobs(r?.jobs || [])
    doneCount.current = (r?.jobs || []).filter(j => j.status === 'done').length
    setState(r?.ok && r.available ? 'ready' : 'missing')
  }).catch(() => setState('missing')), [])

  useWhenHelpersChange(['ytdlp', 'ffmpeg'], () => void refresh())
  useEffect(() => {
    void refresh()
    // The list is pushed from the main process when it changes. Nothing is polled.
    const off = bridge()?.onDlChanged?.((list: DownloadJob[]) => {
      setJobs(list || [])
      const n = (list || []).filter(j => j.status === 'done').length
      if (n > doneCount.current) ambient.blip('pop')
      doneCount.current = n
    })
    return () => { off?.() }
  }, [refresh])
  // Which yt-dlp this is and how old: asked once, when the tool is first opened.
  useEffect(() => { if (state === 'ready') void api('version').then((v: DlVersion) => setVersion(v?.ok ? v : null)).catch(() => {}) }, [state])

  // A link pasted on the Tools page waits in the box; Look it up is still your click.
  useEffect(() => onFileSent('downloader', setText), [])

  const parsed = useMemo(() => splitLinks(text), [text])
  const canPlaylist = parsed.links.some(looksLikePlaylist)

  const lookUp = async () => {
    setErr('')
    const links = parsed.links
    if (!links.length) { setErr(text.trim() ? 'That does not look like a link. Copy it from the address bar.' : 'Paste a link first.'); inputRef.current?.focus(); return }
    const mine = ++round.current
    const wantList = playlist && canPlaylist
    setStaged(links.map(url => ({ url, state: 'loading' as const, choiceId: '' })))
    setSubs(''); setClipOn(false); setClip({ start: 0, end: 0 })
    setBusy(true)
    const todo = [...links]
    const one = async () => {
      for (let url = todo.shift(); url; url = todo.shift()) {
        const u = url
        const r = await api('info', u, { playlist: wantList && looksLikePlaylist(u) }).catch((e: any) => ({ ok: false, error: String(e?.message || e) }))
        if (mine !== round.current) return
        setStaged(old => old.map(s => (s.url !== u ? s : r?.ok
          ? { url: u, state: 'ready', info: r.info as DlInfo, choiceId: r.info.type === 'playlist' ? (GENERAL.some(g => g.id === lastChoice()) ? lastChoice()! : 'v1080') : defaultChoice((r.info as DlVideoInfo).choices, lastChoice()), picked: r.info.type === 'playlist' ? ((r.info as DlPlaylistInfo).entries.length > BIG_LIST ? [] : (r.info as DlPlaylistInfo).entries.map(e => e.url)) : undefined }
          : { url: u, state: 'error', error: r?.locked ? 'Unlock LimeSauce first.' : r?.error || 'This link could not be read.', canUpdate: !!r?.canUpdate, wantsSignIn: !!r?.wantsSignIn, choiceId: '' })))
      }
    }
    await Promise.all([one(), one(), one()]) // three look-ups at a time
    if (mine === round.current) setBusy(false)
  }

  const ready = staged.filter(s => s.state === 'ready')
  const videos = ready.filter(s => s.info!.type === 'video')
  const single = staged.length === 1 && videos.length === 1 ? (videos[0].info as DlVideoInfo) : null
  const singleChoice = single ? single.choices.find(c => c.id === videos[0].choiceId) : undefined
  const count = ready.reduce((n, s) => n + (s.info!.type === 'playlist' ? (s.picked || []).length : 1), 0)
  const total = totalSize(videos.map(s => (s.info as DlVideoInfo).choices.find(c => c.id === s.choiceId)))
  const loading = staged.some(s => s.state === 'loading')
  const patch = (url: string, next: Partial<Staged>) => setStaged(old => old.map(s => (s.url === url ? { ...s, ...next } : s)))
  // The quality picked on a single video's card is remembered for next time. A pick made for one row of a batch is not.
  const pick = (url: string, id: string) => { patch(url, { choiceId: id }); try { localStorage.setItem(CHOICE_KEY, id) } catch { /* private mode */ } }
  const clearStaged = () => { round.current++; setStaged([]); setBusy(false); setErr('') }

  const start = async () => {
    const items: any[] = []
    for (const s of ready) {
      if (s.info!.type === 'video') items.push({ url: s.url, choiceId: s.choiceId })
      else for (const e of (s.info as DlPlaylistInfo).entries) if ((s.picked || []).includes(e.url)) items.push({ url: e.url, choiceId: s.choiceId, title: e.title, channel: e.channel, duration: e.duration, thumbnail: e.thumbnail })
    }
    if (!items.length) { setErr('Pick at least one video.'); return }
    const sub = single && singleChoice?.kind === 'video' ? single.subs.find(x => `${x.lang}|${x.auto}` === subs) : undefined
    const shared = { subs: sub ? { lang: sub.lang, auto: sub.auto } : null, clip: single && clipOn ? clip : null }
    setErr('')
    const r = await api('add', items, shared).catch((e: any) => ({ ok: false, error: String(e?.message || e) }))
    if (!r?.ok) { setErr(r?.locked ? 'Unlock LimeSauce first.' : r?.error || 'Could not start the download.'); return }
    setStaged([]); setText('')
  }
  const saveImages = async () => {
    const links = parsed.links.length ? parsed.links : staged.map(s => s.url)
    const r = await api('addImages', links).catch((e: any) => ({ ok: false, error: String(e?.message || e) }))
    if (!r?.ok) { setErr(r?.error || 'Could not start saving the pictures.'); return }
    setStaged([]); setText(''); setErr('')
  }
  const paste = async () => { try { const t = await navigator.clipboard.readText(); if (t) { setText(t.trim()); setErr('') } } catch { inputRef.current?.focus() } }
  const update = async () => {
    setUpdating(true); setUpdateMsg(null)
    const r = await api('update').catch((e: any) => ({ ok: false, error: String(e?.message || e) }))
    setUpdateMsg({ text: r?.ok ? r.message || 'The downloader was updated.' : r?.error || 'The update did not work.', bad: !r?.ok })
    if (r?.ok && r.version) setVersion({ ok: true, ...r.version })
    setUpdating(false)
  }
  const signIn = <SignInSelect value={status.cookies || ''} browsers={status.browsers || []} onChange={b => api('setCookies', b).then(refresh)} />
  const needsSignIn = staged.some(s => s.state === 'error' && s.wantsSignIn)
  const changeFolder = async () => { const r = await api('pickFolder'); if (r?.ok) void refresh(); else if (!r?.cancelled) setErr(r?.error || 'That folder could not be used.') }

  const head = (
    <header className="flex flex-wrap items-start gap-3 pb-2">
      <div className="min-w-0 flex-1">
        <h1 className="page-title">Downloader</h1>
        <p className="page-sub text-dim mt-2 max-w-[70ch]">Save a video, its sound or its pictures from a link. You see what you will get before anything is saved.</p>
      </div>
      {(state === 'ready' || state === 'missing') && <button className="btn btn-sm" onClick={() => api('reveal', null)} title={status.outDir}><FolderOpen size={12} aria-hidden="true" /> Downloads folder</button>}
    </header>
  )
  if (state === 'loading') return <section className="space-y-4" aria-label="Downloader" data-downloader>{head}<p className="text-body text-dim flex items-center gap-2" role="status"><Loader2 size={14} className="spin" aria-hidden="true" /> Getting the downloader ready</p></section>
  if (state === 'locked') return <section className="space-y-4" aria-label="Downloader" data-downloader>{head}<p className="text-body text-dim">Unlock LimeSauce to download.</p></section>
  // With the program missing nothing new can be downloaded, but what was saved before is still listed and can be opened.
  const missing = state === 'missing'
  const noJoin = helpers?.items.find(i => i.id === 'ffmpeg')?.ready === false

  const { queue, history } = splitJobs(jobs)
  const oldNote = versionNote(version)
  const rows = Math.min(6, Math.max(1, text.split('\n').length))
  const site = parsed.links.length === 1 ? siteOf(parsed.links[0]) : ''

  return (
    <section className="@container space-y-4" aria-label="Downloader" data-downloader>
      {head}

      {missing && (
        <div className="space-y-2" data-dl-missing>
          <HelpersNote need={['ytdlp', 'ffmpeg']}>Saving videos from links needs a free link helper. It is not on this PC yet.{history.length > 0 ? ' What you saved before is still listed below.' : ''}</HelpersNote>
        </div>
      )}

      {state === 'ready' && noJoin && <HelpersNote need={['ffmpeg']}>The best quality comes as picture and sound apart. Joining them needs a free video and sound helper.</HelpersNote>}

      {!missing && (oldNote || updateMsg) && (
        <div className="flex flex-wrap items-center gap-3 text-caption" data-dl-version>
          <p className={'min-w-0 flex-1 ' + (updateMsg ? (updateMsg.bad ? 'text-bad' : 'text-ok') : 'text-dim')} role="status">{updateMsg ? updateMsg.text : oldNote}</p>
          {oldNote && !updateMsg && <button className="btn btn-sm" onClick={update} disabled={updating}>{updating ? <Loader2 size={12} className="spin" aria-hidden="true" /> : <RefreshCw size={12} aria-hidden="true" />} {updating ? 'Updating' : 'Update the downloader'}</button>}
        </div>
      )}

      {!missing && <div className="card p-4 space-y-3" data-dl-paste>
        <div className="flex flex-wrap items-start gap-2">
          <div className="min-w-[260px] flex-1 flex min-h-8 items-center gap-2 rounded-[var(--radius-control)] border border-[var(--control-border)] bg-bg px-3 focus-within:border-accent focus-within:ring-2 focus-within:ring-[var(--focus-ring)]">
            <textarea ref={inputRef} value={text} rows={rows} spellCheck={false} aria-label="Links to download" placeholder="Paste a link, or many links, one per line"
              onChange={e => { setText(e.target.value); setErr('') }} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void lookUp() } }}
              className="min-w-0 flex-1 resize-none bg-transparent py-1 text-body outline-none placeholder:text-faint" />
            {(site || parsed.links.length > 1) && <span className="shrink-0 py-1 text-caption text-faint">{site || `${parsed.links.length} links`}</span>}
          </div>
          <button className="btn" onClick={paste}><ClipboardPaste size={14} aria-hidden="true" /> Paste</button>
          <button className={`btn ${staged.length ? '' : 'btn-accent'}`} onClick={lookUp} disabled={busy} data-dl-lookup>{busy ? <Loader2 size={14} className="spin" aria-hidden="true" /> : <Search size={14} aria-hidden="true" />} {busy ? 'Looking it up' : 'Look it up'}</button>
        </div>
        {canPlaylist && (
          <label className="flex flex-wrap items-center gap-2 text-body text-dim">
            <Switch checked={playlist} onCheckedChange={setPlaylist} aria-label="Get the whole playlist" /> Get the whole playlist
            <span className="text-caption text-faint">{playlist ? 'Every video in the playlist is listed, and you tick the ones you want.' : 'Off: only the one video the link points at.'}</span>
          </label>
        )}
        {parsed.bad.length > 0 && parsed.links.length > 0 && <p className="text-caption text-faint">{parsed.bad.length === 1 ? `"${parsed.bad[0]}" is not a link and is left out.` : `${parsed.bad.length} lines are not links and are left out.`}</p>}
        {err && <p className="text-body text-bad flex items-start gap-2" role="alert"><AlertCircle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />{err}</p>}
        {!staged.length && !jobs.length && <p className="text-caption text-faint">Works with YouTube, TikTok, Instagram, X, Vimeo, SoundCloud and most other sites. Press Enter to look a link up. Shift and Enter adds a line.</p>}
      </div>}

      {!missing && staged.length > 0 && (
        <div className="@container card p-4 space-y-4" data-dl-staged>
          {single ? (
            <>
              <div className="grid gap-4 @2xl:grid-cols-[minmax(0,300px)_minmax(0,1fr)]" data-dl-card>
                <Thumb src={single.thumbFile ? img(single.thumbFile) : single.thumbnail} kind={singleChoice?.kind || 'video'} alt={'Picture of ' + single.title} className="aspect-video w-full !rounded-lg" />
                <div className="min-w-0 space-y-2">
                  <h3 className="text-section font-semibold" data-dl-title>{single.title}</h3>
                  <p className="text-body text-dim">{[single.channel, single.duration ? fmtTime(single.duration) : '', siteOf(single.url) || (single.site !== 'Generic' ? single.site : '')].filter(Boolean).join(' · ') || 'A file at this link'}</p>
                  {single.live && <p className="text-caption text-warn">This is live right now. The download keeps going until the stream ends or you cancel it.</p>}
                  {single.upcoming && <p className="text-caption text-warn">This has not started yet, so there may be nothing to save.</p>}
                  {single.inPlaylist && !playlist && <p className="text-caption text-faint">This video is part of a playlist. Turn on "Get the whole playlist" above and look it up again to list them all.</p>}
                  {!single.thumbnail && !single.thumbFile && <p className="text-caption text-faint">This link has no picture of its own. History shows a real frame once it is saved.</p>}
                </div>
              </div>
              <QualityList choices={single.choices} value={videos[0].choiceId} onChange={id => pick(videos[0].url, id)} name={'q-' + single.id} />
            </>
          ) : (
            <ul className="divide-y divide-line/60" data-dl-list>
              {staged.map(s => (
                <li key={s.url} className="py-3 first:pt-0 last:pb-0">
                  {s.state === 'loading' && <div className="flex items-center gap-3 text-body text-dim" role="status"><Loader2 size={14} className="spin shrink-0" aria-hidden="true" /><span className="min-w-0 flex-1 truncate">Looking up {s.url}</span></div>}
                  {s.state === 'error' && (
                    <div className="flex items-start gap-3">
                      <AlertCircle size={14} className="mt-0.5 shrink-0 text-bad" aria-hidden="true" />
                      <div className="min-w-0 flex-1"><div className="truncate text-caption text-faint">{s.url}</div><div className="text-body text-bad">{s.error}</div></div>
                      {s.canUpdate && <button className="btn btn-sm" onClick={update} disabled={updating}><RefreshCw size={12} aria-hidden="true" /> Update the downloader</button>}
                      <button className="btn btn-sm btn-ghost btn-icon" aria-label="Leave this link out" title="Leave this link out" onClick={() => setStaged(old => old.filter(x => x.url !== s.url))}><X size={12} /></button>
                    </div>
                  )}
                  {s.state === 'ready' && s.info!.type === 'playlist' && <PlaylistBlock item={s} info={s.info as DlPlaylistInfo} onChange={n => patch(s.url, n)} />}
                  {s.state === 'ready' && s.info!.type === 'video' && (() => {
                    const v = s.info as DlVideoInfo
                    return (
                      <div className="flex flex-wrap items-center gap-3">
                        <Thumb src={v.thumbFile ? img(v.thumbFile) : v.thumbnail} kind="video" alt={'Picture of ' + v.title} className="h-[54px] w-24" />
                        <div className="min-w-[160px] flex-1">
                          <div className="truncate text-body font-medium">{v.title}</div>
                          <div className="truncate text-caption text-faint">{[v.channel, v.duration ? fmtTime(v.duration) : '', siteOf(v.url)].filter(Boolean).join(' · ')}</div>
                        </div>
                        <select className="input w-[360px] max-w-full" value={s.choiceId} aria-label={'Quality for ' + v.title} onChange={e => patch(s.url, { choiceId: e.target.value })}>
                          {v.choices.map(c => <option key={c.id} value={c.id}>{choiceLine(c)}</option>)}
                        </select>
                        <button className="btn btn-sm btn-ghost btn-icon" aria-label="Leave this link out" title="Leave this link out" onClick={() => setStaged(old => old.filter(x => x.url !== s.url))}><X size={12} /></button>
                      </div>
                    )
                  })()}
                </li>
              ))}
            </ul>
          )}

          {(ready.length > 0 || needsSignIn) && (
            <div className="space-y-4 border-t border-line pt-4" data-dl-options>
              {single && singleChoice?.kind === 'video' && (
                <Field label="Subtitles" hint={single.subs.length && !clipOn ? 'Saved as an .srt file next to the video.' : undefined}>
                  {clipOn ? <p className="text-body text-dim @md:pt-2">Subtitles are only saved with the whole video, not with a part of it.</p> : single.subs.length ? (
                    <select className="input w-[260px] max-w-full" value={subs} aria-label="Subtitles" onChange={e => setSubs(e.target.value)}>
                      <option value="">None</option>
                      {single.subs.map(x => <option key={`${x.lang}|${x.auto}`} value={`${x.lang}|${x.auto}`}>{x.label}</option>)}
                    </select>
                  ) : <p className="text-body text-dim @md:pt-2">This video has no subtitles.</p>}
                </Field>
              )}
              {single && !!single.duration && !single.live && (
                <Field label="Part of it" hint={clipOn ? 'Cuts at exactly these times. That takes longer than saving the whole video, and the size is not known ahead.' : undefined}>
                  <div className="flex flex-wrap items-center gap-3">
                    <label className="flex items-center gap-2 text-body text-dim"><Switch checked={clipOn} onCheckedChange={on => { setClipOn(on); if (on && !clip.end) setClip({ start: 0, end: Math.min(single.duration!, 30) }) }} aria-label="Save only a part" /> Save only a part</label>
                    {clipOn && <>
                      <TimeBox value={clip.start} label="Start of the part" onCommit={v => setClip(c => ({ start: Math.max(0, Math.min(v, single.duration! - 1)), end: c.end }))} />
                      <span className="text-caption text-faint">to</span>
                      <TimeBox value={clip.end || single.duration!} label="End of the part" onCommit={v => setClip(c => ({ start: c.start, end: Math.max(c.start + 1, Math.min(v, single.duration!)) }))} />
                      <span className="text-caption text-faint tabular-nums">of {fmtTime(single.duration)}</span>
                    </>}
                  </div>
                </Field>
              )}
              {ready.length > 0 && <Field label="Save to">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="min-w-0 flex-1 truncate text-body text-dim @md:pt-0.5" title={status.outDir}>{status.outDir}</span>
                  <button className="btn btn-sm" onClick={changeFolder}>Change</button>
                  {status.customFolder && <button className="btn btn-sm btn-ghost" onClick={() => api('resetFolder').then(refresh)}>Use the usual folder</button>}
                </div>
              </Field>}
              <Field label="Sign-in" hint={'For videos that only show to a signed-in viewer. The downloader reads the sign-in your browser already has on this PC. LimeSauce never asks for a password and never sees one.' + (needsSignIn ? ' After you pick a browser, press Look it up again.' : '')}>
                {signIn}
              </Field>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-3 border-t border-line pt-4" data-dl-summary>
            <p className="min-w-[12rem] flex-1 text-body text-dim" role="status">
              {loading ? 'Looking the links up' : !count ? 'Nothing to download here.' : (
                <>{count} {count === 1 ? 'download' : 'downloads'}{single && singleChoice ? ` · ${singleChoice.label}` : ''}
                  {total.known > 0 && !(single && clipOn) && <> · <span className="tabular-nums font-semibold text-ink" data-dl-total>{total.exact && total.known === count ? '' : 'about '}{fmtBytes(total.bytes)}</span>{total.known < count ? ' for the ones with a known size' : ''}</>}
                </>
              )}
            </p>
            <button className="btn btn-ghost" onClick={clearStaged}>Clear</button>
            {status.imagesAvailable && <button className="btn" onClick={saveImages} title="Every picture in the post, pin, board or gallery, into its own folder"><Images size={14} aria-hidden="true" /> Save the pictures instead</button>}
            <button className="btn btn-accent" onClick={start} disabled={loading || !count} data-dl-start><Download size={14} aria-hidden="true" /> {count > 1 ? `Download ${count}` : 'Download'}</button>
          </div>
        </div>
      )}

      {queue.length > 0 && (
        <div className="card overflow-hidden" data-dl-queue>
          <div className="flex flex-wrap items-center gap-3 px-4 py-3 border-b border-line">
            <h3 className="text-section font-semibold flex-1">Queue <span className="font-normal text-faint">{queueSummary(queue)}</span></h3>
            <span className="text-caption text-dim">At once</span>
            <Segmented label="How many download at once" value={String(status.concurrency || 2)} onValueChange={v => api('setConcurrency', Number(v)).then(refresh)} items={['1', '2', '3', '4'].map(n => ({ value: n, label: n }))} />
            {queue.some(j => j.status !== 'paused') ? <button className="btn btn-sm" onClick={() => api('pauseAll')}><Pause size={12} aria-hidden="true" /> Pause all</button>
              : <button className="btn btn-sm" onClick={() => api('resumeAll')}><Play size={12} aria-hidden="true" /> Resume all</button>}
          </div>
          <ul className="divide-y divide-line/60 max-h-[460px] overflow-y-auto">{queue.map(j => <Row key={j.id} job={j} onUpdate={update} updating={updating} signIn={signIn} />)}</ul>
        </div>
      )}

      {history.length > 0 && (
        <div className="card overflow-hidden" data-dl-history>
          <div className="flex flex-wrap items-center gap-2 px-4 py-3 border-b border-line">
            <h3 className="text-section font-semibold flex-1">History <span className="font-normal text-faint">{history.length}</span></h3>
            <button className="btn btn-sm btn-ghost" onClick={() => api('clear')}>Clear history</button>
          </div>
          <ul className="divide-y divide-line/60 max-h-[520px] overflow-y-auto">{history.map(j => <Row key={j.id} job={j} onUpdate={update} updating={updating} signIn={signIn} />)}</ul>
          <p className="px-4 py-2 border-t border-line text-caption text-faint">Clearing the history never deletes a file.</p>
        </div>
      )}

      {!missing && <p className="text-caption text-faint">Runs on yt-dlp{status.imagesAvailable ? ' and gallery-dl' : ''} on this PC{version?.version ? `, version ${version.version}` : ''}. Copy protected videos are not downloaded. Only save what you have the right to keep.</p>}
    </section>
  )
}
