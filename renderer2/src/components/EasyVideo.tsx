// "Make a video": the easy page of the Text to video tab. Say what happens, pick a length and a shape,
// press one button. While a video is being made the page shows only that, and when it is done it plays
// right there. The work happens in the main process (cc:easyvideo), so leaving the page is fine.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, ArrowLeft, ChevronRight, FolderOpen, Image as ImageIcon, Loader2, Pause, Play, RotateCcw, Trash2, X } from 'lucide-react'
import { FileDrop } from './FileDrop'
import { SendTo } from './SendTo'
import { Switch } from '../design/ui/switch'
import { cc, type EasyVideoJob, type EasyVideoReply, type EasyVideoStatus } from '../lib/api'
import { ambient } from '../lib/ambient'
import { fileUrl } from '../lib/fileUrl'
import { onFileSent } from '../lib/sendFile'
import { onHandoff } from '../lib/handoff'
import { usePoll, useVisibleEffect } from '../lib/visibility'
import {
  cutsPicture, emptyForm, factsLine, FORM_KEY, formFrom, IDEAS, isActive, jobInFront, leftWords, MAX_WORDS, newestFirst, newsOf, percentOf, ratioOf, readForm, requestOf, SECONDS, shapeFor, SHAPES, stageWords, type EasyForm,
} from '../lib/easyVideo'

const OOPS = 'That did not work. Try again.'
const LOCKED = 'Unlock LimeSauce first.'
const status = async (): Promise<EasyVideoStatus | null> => {
  const f = cc().easyVideo
  if (!f) return { ok: false, error: 'missing' }
  try { return await f('status') } catch { return null }
}
/** Every button on the page asks through here, so an answer is always one plain sentence. */
const ask = async (run: (f: NonNullable<ReturnType<typeof cc>['easyVideo']>) => Promise<EasyVideoReply>): Promise<EasyVideoReply> => {
  const f = cc().easyVideo
  if (!f) return { ok: false, error: OOPS }
  try {
    const r = await run(f)
    return r?.ok ? r : { ...r, ok: false, error: r?.locked ? LOCKED : r?.error || OOPS }
  } catch { return { ok: false, error: OOPS } }
}
const savedForm = () => { try { return readForm(localStorage.getItem(FORM_KEY)) } catch { return emptyForm() } }
const PICTURES = { test: /\.(png|jpe?g|webp)$/i, no: 'That kind of picture does not work here. Pick another one.' }
/** Videos seen being made since LimeSauce opened. One that ends while its card is not on the screen is news. */
const watched = new Set<string>()
const words = '[overflow-wrap:anywhere]'
const big = 'btn btn-lg'

/** A full bar means finished, so with no percent only a small piece moves, and a waiting video has no bar at all. */
function Bar({ job }: { job: EasyVideoJob }) {
  const pct = percentOf(job)
  if (job.status === 'queued') return null
  return (
    <div className="h-3 overflow-hidden rounded-full border border-line bg-elevated" role="progressbar" aria-label="Making your video" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct ?? undefined}>
      {pct == null
        ? <div className="h-full w-1/4 rounded-full bg-accent motion-reduce:hidden" style={{ animation: 'job-indeterminate 1.8s ease-in-out infinite' }} data-easy-bar="moving" />
        : <div className="h-full rounded-full bg-accent transition-[width] duration-500 motion-reduce:transition-none" style={{ width: `${pct}%` }} />}
    </div>
  )
}

/** The finished file. When it cannot play here it says so and offers the PC's own player. */
function Film({ job, large, videoRef, onPlaying, onBad }: { job: EasyVideoJob; large?: boolean; videoRef?: React.RefObject<HTMLVideoElement>; onBad?: () => void; onPlaying?: (on: boolean) => void }) {
  const [bad, setBad] = useState(false)
  const [msg, setMsg] = useState('')
  const ar = ratioOf(job)
  if (bad || !job.file) return (
    <div className={'grid place-items-center gap-3 rounded-xl border border-line bg-elevated p-4 text-center ' + (large ? 'min-h-56' : 'aspect-video')}>
      <p className="text-body text-dim">{msg || 'This video will not play here. It may have been moved or deleted.'}</p>
      {job.file && <button type="button" className="btn btn-sm" onClick={() => { void ask(f => f('open', job.id)).then(r => setMsg(r.ok ? '' : r.error || OOPS)) }}>Try my video player</button>}
    </div>
  )
  const video = <video ref={videoRef} src={fileUrl(job.file)} controls playsInline preload="metadata" aria-label={'Your video: ' + job.prompt} onError={() => { setBad(true); onBad?.() }}
    onPlay={() => onPlaying?.(true)} onPause={() => onPlaying?.(false)} className="h-full w-full rounded-xl bg-black object-contain" />
  // Large: the whole video fits on the screen, whatever its shape.
  return large ? <div className="mx-auto" style={{ width: `min(100%, calc(58vh * ${ar}))`, aspectRatio: ar }}>{video}</div> : <div className="relative aspect-video"><div className="absolute inset-0">{video}</div></div>
}

function Making({ job, onCancel }: { job: EasyVideoJob; onCancel: () => void }) {
  const pct = percentOf(job), left = leftWords(job.eta)
  return (
    <div className="space-y-6" data-easy-making>
      <p className={`line-clamp-3 text-lead text-dim ${words}`}>{job.prompt}</p>
      <div className="space-y-3">
        <div className="flex items-baseline gap-3">
          <p className="flex-1 text-heading font-semibold" role="status" data-easy-stage>{stageWords(job)}</p>
          {pct != null && <p className="text-heading font-semibold tabular-nums">{pct}%</p>}
        </div>
        <Bar job={job} />
        {left && <p className="text-body text-dim" data-easy-left>{left}</p>}
      </div>
      <div className="flex flex-wrap items-center gap-4">
        <button type="button" className="btn btn-lg" onClick={onCancel}><X size={14} aria-hidden="true" /> Cancel</button>
        <p className="min-w-0 flex-1 basis-60 text-body text-dim">This can take several minutes. You can use other pages while you wait, but keep LimeSauce open.</p>
      </div>
    </div>
  )
}

function Done({ job, onAgain, onReveal }: { job: EasyVideoJob; onAgain: () => void; onReveal: () => void }) {
  const vid = useRef<HTMLVideoElement>(null)
  const [playing, setPlaying] = useState(false)
  const [bad, setBad] = useState(!job.file)
  const toggle = () => { const v = vid.current; if (!v) return; if (v.paused) void v.play().catch(() => { /* the player says why */ }); else v.pause() }
  return (
    <div className="space-y-4" data-easy-done>
      <Film job={job} large videoRef={vid} onPlaying={setPlaying} onBad={() => setBad(true)} />
      <p className={`line-clamp-3 text-body text-dim ${words}`}>{job.prompt}</p>
      <div className="flex flex-wrap items-center gap-3">
        {!bad && <button type="button" className={`${big} btn-accent`} onClick={toggle} data-easy-play>{playing ? <Pause size={16} aria-hidden="true" /> : <Play size={16} aria-hidden="true" />}{playing ? 'Pause' : 'Play'}</button>}
        <button type="button" className="btn btn-lg" onClick={onReveal}><FolderOpen size={14} aria-hidden="true" /> Show in folder</button>
        <SendTo item={{ type: 'video', file: job.file, title: 'this video' }} className="btn btn-lg" />
        <button type="button" className="btn btn-lg" onClick={onAgain}><RotateCcw size={14} aria-hidden="true" /> Make another like this</button>
      </div>
    </div>
  )
}

/** One earlier video. A running one that is not in front shows its bar here. */
function Card({ job, act, onAgain }: { job: EasyVideoJob; act: (op: 'cancel' | 'retry' | 'remove' | 'reveal', id: string) => Promise<EasyVideoReply>; onAgain: () => void }) {
  const [msg, setMsg] = useState('')
  const go = async (op: 'cancel' | 'retry' | 'remove' | 'reveal') => { const r = await act(op, job.id); setMsg(r.ok ? '' : r.error || OOPS) }
  const done = job.status === 'done', active = isActive(job)
  return (
    <li className="card flex min-w-0 flex-col gap-3 p-4" data-easy-card={job.status}>
      {done && <Film job={job} />}
      {active && <div className="space-y-2"><p className="text-body font-semibold">{stageWords(job)}{percentOf(job) != null ? ` · ${percentOf(job)}%` : ''}</p><Bar job={job} />{leftWords(job.eta) && <p className="text-caption text-dim">{leftWords(job.eta)}</p>}</div>}
      {job.status === 'failed' && <p className="flex items-start gap-2 break-words text-body text-bad"><AlertCircle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />{job.error || 'This video could not be made.'}</p>}
      {job.status === 'cancelled' && <p className="text-body text-dim">You cancelled this one.</p>}
      <div className="min-w-0 flex-1">
        <p className={`line-clamp-2 text-body font-medium ${words}`} title={job.prompt}>{job.prompt}</p>
        <p className="mt-1 text-caption text-dim">{factsLine(job)}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {active && <button type="button" className="btn btn-sm" onClick={() => void go('cancel')}><X size={12} aria-hidden="true" /> Cancel</button>}
        {done && <button type="button" className="btn btn-sm" onClick={() => void go('reveal')}><FolderOpen size={12} aria-hidden="true" /> Show in folder</button>}
        {done && <SendTo item={{ type: 'video', file: job.file, title: 'this video' }} />}
        {done && <button type="button" className="btn btn-sm" onClick={onAgain}>Make another like this</button>}
        {(job.status === 'failed' || job.status === 'cancelled') && <button type="button" className="btn btn-sm" onClick={() => void go('retry')}><RotateCcw size={12} aria-hidden="true" /> Try again</button>}
        {!active && <button type="button" className="btn btn-sm btn-ghost btn-icon ml-auto" title={done ? 'Take off this list. The video is kept.' : 'Take off this list'} aria-label={done ? 'Take off this list. The video is kept.' : 'Take off this list'} onClick={() => void go('remove')}><Trash2 size={12} aria-hidden="true" /></button>}
      </div>
      {msg && <p className="text-caption text-bad" role="alert">{msg}</p>}
    </li>
  )
}

export function EasyVideo({ onFull, licenseText }: { onFull: () => void; licenseText: React.ReactNode }) {
  const [st, setSt] = useState<EasyVideoStatus | null>(null)
  const [jobs, setJobs] = useState<EasyVideoJob[]>([])
  const [form, setForm] = useState<EasyForm>(savedForm)
  const [mine, setMine] = useState('')            // the person's own words, kept when an idea replaced them
  const [front, setFront] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [empty, setEmpty] = useState(false)       // Make was pressed with nothing written
  const [news, setNews] = useState<string | null>(null)
  const [pic, setPic] = useState({ file: '', ratio: 0 })
  const [picOpen, setPicOpen] = useState(!!form.picture)
  const [showLicense, setShowLicense] = useState(false)
  const [all, setAll] = useState(false)
  const box = useRef<HTMLTextAreaElement>(null)
  const head = useRef<HTMLHeadingElement>(null)
  const seenDone = useRef<Set<string> | null>(null)
  const frontRef = useRef<string | null>(null)
  const justSent = useRef(false)                  // a picture just came in from a Send to menu: keep the form in front
  const patch = (p: Partial<EasyForm>) => { setErr(''); if (p.words != null) setEmpty(false); setForm(f => ({ ...f, ...p })) }

  useEffect(() => { try { localStorage.setItem(FORM_KEY, JSON.stringify(form)) } catch { /* kept while the page is open */ } }, [form])

  const takeJobs = useCallback((list: EasyVideoJob[] | undefined) => {
    const next = newestFirst(list)
    const done = next.filter(j => j.status === 'done').map(j => j.id)
    if (seenDone.current && done.some(id => !seenDone.current!.has(id))) ambient.blip('pop')
    seenDone.current = new Set(done)
    for (const j of next) {
      if (isActive(j)) watched.add(j.id)
      else if (watched.delete(j.id) && j.id !== frontRef.current && j.status !== 'cancelled') setNews(j.id)
    }
    setJobs(next)
  }, [])
  const load = useCallback(async () => {
    const r = await status()
    if (!r) return
    setSt(r)
    if (r.jobs) takeJobs(r.jobs)
    return r
  }, [takeJobs])

  // Asked again each time the page comes back in view: things may have changed in the meantime.
  useVisibleEffect(() => {
    let live = true
    void load().then(r => { if (!live || !r?.jobs) return; if (justSent.current) justSent.current = false; else setFront(f => f || jobInFront(r.jobs!)) })
    return () => { live = false }
  }, [load])
  useEffect(() => { const off = cc().onEasyVideoChanged?.(s => takeJobs(s?.jobs)); return () => { off?.() } }, [takeJobs])
  // Jobs are pushed. This only keeps the "getting ready" words true while something is going on.
  const working = jobs.some(isActive) || st?.engine === 'starting'
  usePoll(load, 5000, working || !st || !!st.locked, { immediate: false })

  useEffect(() => { frontRef.current = front }, [front])
  // How wide the picked picture is, so a cut can be told. `fit` also picks the closest shape: only for a new picture.
  const measure = useCallback((file: string, fit: boolean) => {
    const img = new Image()
    img.onload = () => { const ratio = img.naturalWidth / img.naturalHeight; if (!ratio) return; setPic({ file, ratio }); if (fit) setForm(f => f.picture === file ? { ...f, shape: shapeFor(ratio) } : f) }
    img.src = fileUrl(file)
  }, [])
  useEffect(() => { if (form.picture) measure(form.picture, false) }, [form.picture, measure])
  // A picture from a Send to menu goes into the form. No video is started.
  useEffect(() => onFileSent('easyvideo', f => { justSent.current = true; setFront(null); patch({ picture: f }); setPicOpen(true); measure(f, true) }), [measure])
  const job = useMemo(() => jobs.find(j => j.id === front) || null, [jobs, front])
  // A cancelled video, or one taken off the list, brings the form back with the words still in it.
  const shown = job && job.status !== 'cancelled' ? job : null

  const toBox = () => { box.current?.focus({ preventScroll: true }); box.current?.scrollIntoView({ block: 'center' }) }
  const toForm = (f?: EasyForm) => {
    if (f) { setForm(f); setPicOpen(!!f.picture); setMine('') }
    setErr(''); setEmpty(false); setFront(null)
    requestAnimationFrame(toBox)
  }
  const toJob = (id: string) => { setErr(''); setFront(id); setNews(n => n === id ? null : n); requestAnimationFrame(() => { head.current?.focus(); head.current?.scrollIntoView({ block: 'nearest' }) }) }
  const act = useCallback(async (op: 'cancel' | 'retry' | 'remove' | 'reveal', id: string) => { const r = await ask(f => f(op, id)); if (r.ok && op !== 'reveal') await load(); return r }, [load])

  const make = async () => {
    if (busy) return
    if (!form.words.trim()) { setErr(''); setEmpty(true); toBox(); return }
    setBusy(true); setErr('')
    const r = await ask(f => f('start', requestOf(form)))
    await load()
    setBusy(false)
    if (r.ok && r.id) toJob(r.id)
    else setErr(r.error || OOPS)
  }
  const again = async (id: string) => {
    if (busy) return
    setBusy(true); setErr('')
    const r = await act('retry', id)
    setBusy(false)
    if (r.ok) toJob(r.id || id); else setErr(r.error || OOPS)
  }
  const idea = (text: string) => { const w = form.words.trim(); if (w && !IDEAS.includes(w)) setMine(form.words); patch({ words: text }); box.current?.focus() }
  const ideaRef = useRef(idea); ideaRef.current = idea
  // A scene from a breakout card goes into the form like an idea does, so your own words can be put back. No video is started.
  useEffect(() => onHandoff('easyvideo', h => { justSent.current = true; setFront(null); ideaRef.current(h.text) }), [])

  if (st?.error === 'missing' || st?.locked) return (
    <section className="page-inner" data-width="narrow" aria-label="Make a video">
      <h1 className="page-title">Make a video</h1>
      <p className="page-sub" role="status">{st.locked ? LOCKED : 'This page needs the newest LimeSauce. Close LimeSauce and open it again.'}</p>
    </section>
  )

  const rest = jobs.filter(j => j !== shown)
  const cards = all ? rest : rest.slice(0, 6)
  const line = shown ? null : newsOf(jobs, news)
  const notice = !shown && (st?.engine === 'setup' || st?.engine === 'error') ? st.text || (st.engine === 'setup' ? 'The video maker needs to finish setting up first.' : 'The video maker is not working right now.') : ''

  return (
    <section className="page-inner space-y-6" data-width="narrow" aria-label="Make a video" data-easy-video>
      <header className="page-head">
        <div className="min-w-0 flex-1 basis-72">
          <h1 ref={head} tabIndex={-1} className="page-title outline-none">{!shown ? 'Make a video' : shown.status === 'done' ? 'Your video is ready' : shown.status === 'failed' ? 'That one did not work' : 'Making your video'}</h1>
          {!shown && <p className="page-sub">Say what you want to see. Get a short video.</p>}
        </div>
        {shown && <button type="button" className="btn" onClick={() => toForm()} data-easy-back><ArrowLeft size={14} aria-hidden="true" /> {isActive(shown) ? 'Make another while you wait' : 'Make a new video'}</button>}
      </header>

      {notice && <div className="flex flex-wrap items-center gap-3 rounded-xl border border-warn/40 bg-surface p-4" role="alert" data-easy-notice>
        <AlertCircle size={16} className="shrink-0 text-warn" aria-hidden="true" /><p className="min-w-0 flex-1 basis-60 text-body">{notice}</p>
        {st?.engine === 'setup' && <button type="button" className="btn" onClick={onFull}>Finish setting up</button>}
      </div>}

      {line && <div className={`flex flex-wrap items-center gap-3 rounded-xl border bg-surface px-4 py-3 ${line.good ? 'border-accent/60' : 'border-line'}`} data-easy-news>
        <p className="min-w-0 flex-1 basis-40 text-section font-semibold" role="status">{line.text}</p>
        <button type="button" className="btn" onClick={() => toJob(line.id)}>{line.button}</button>
      </div>}

      {shown ? (
        <div className="card p-4 md:p-6" data-easy-front={shown.status}>
          {isActive(shown) && <Making job={shown} onCancel={() => { void act('cancel', shown.id).then(r => r.ok ? toForm() : setErr(r.error || OOPS)) }} />}
          {shown.status === 'done' && <Done key={shown.id} job={shown} onAgain={() => toForm(formFrom(shown))} onReveal={() => { setErr(''); void act('reveal', shown.id).then(r => { if (!r.ok) setErr(r.error || OOPS) }) }} />}
          {shown.status === 'failed' && <div className="space-y-6" data-easy-failed>
            <p className={`line-clamp-3 text-body text-dim ${words}`}>{shown.prompt}</p>
            <p className="flex items-start gap-2 break-words text-lead" role="alert"><AlertCircle size={20} className="mt-0.5 shrink-0 text-bad" aria-hidden="true" />{shown.error || 'This video could not be made.'}</p>
            <div className="flex flex-wrap gap-3">
              <button type="button" className={`${big} btn-accent`} disabled={busy} onClick={() => void again(shown.id)}><RotateCcw size={16} aria-hidden="true" /> Try again</button>
              <button type="button" className="btn btn-lg" onClick={() => toForm(formFrom(shown))}>Change it first</button>
            </div>
          </div>}
          {err && <p className="mt-4 text-body text-bad" role="alert">{err}</p>}
        </div>
      ) : (
        <form className="space-y-6 [&_button]:scroll-mb-28 [&_button]:scroll-mt-4" onSubmit={e => { e.preventDefault(); void make() }} data-easy-form>
          <div className="space-y-2">
            <label htmlFor="easy-words" className="block text-section font-semibold">What happens in your video?</label>
            <textarea id="easy-words" ref={box} rows={3} maxLength={MAX_WORDS} value={form.words} placeholder="Write it like you would tell a friend." aria-describedby={empty ? 'easy-empty' : form.words.length >= MAX_WORDS ? 'easy-full' : undefined} aria-invalid={empty || undefined}
              onChange={e => { setMine(''); patch({ words: e.target.value }) }} onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void make() } }}
              className="input block w-full resize-y !rounded-xl !px-4 !py-3 !text-lead leading-relaxed" />
            {empty && <p className="flex items-center gap-2 text-lead text-bad" id="easy-empty" role="alert"><AlertCircle size={16} className="shrink-0" aria-hidden="true" />First write what happens in your video.</p>}
            {form.words.length >= MAX_WORDS && <p className="text-body text-warn" id="easy-full" role="status">That is as long as it can be. Words after this are left out.</p>}
            <div className="space-y-2 pt-2">
              <p className="text-body text-dim" id="easy-ideas">Need an idea? Press one.</p>
              <div className="flex flex-wrap gap-2" role="group" aria-labelledby="easy-ideas">
                {IDEAS.map(t => <button key={t} type="button" className="btn max-w-full !whitespace-normal !rounded-2xl text-left !font-normal" onClick={() => idea(t)} data-easy-idea>{t}</button>)}
              </div>
              {mine && <button type="button" className="btn btn-sm" onClick={() => { patch({ words: mine }); setMine(''); box.current?.focus() }}>Put my own words back</button>}
            </div>
          </div>

          <div className="space-y-2">
            <p className="text-section font-semibold" id="easy-long">How long</p>
            <div className="grid grid-cols-3 gap-4" role="group" aria-labelledby="easy-long">
              {SECONDS.map(s => (
                <button key={s} type="button" aria-pressed={form.seconds === s} onClick={() => patch({ seconds: s })} className="btn h-14 min-w-0 !gap-2 !rounded-2xl !px-2 justify-center" data-easy-seconds={s}>
                  <span className="text-title font-semibold tabular-nums">{s}</span><span className="text-body font-medium">seconds</span>
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            <p className="text-section font-semibold" id="easy-shape">Shape</p>
            <div className="grid grid-cols-3 gap-4" role="group" aria-labelledby="easy-shape">
              {SHAPES.map(s => (
                <button key={s.id} type="button" aria-pressed={form.shape === s.id} onClick={() => patch({ shape: s.id })} className="btn min-h-[104px] min-w-0 flex-col !gap-1 !whitespace-normal !rounded-2xl !px-2 justify-center text-center" data-easy-shape={s.id}>
                  <span className="mb-1 grid h-10 place-items-center" aria-hidden="true"><span className="block rounded border-2 border-current" style={{ width: s.w, height: s.h }} /></span>
                  <span className="text-section font-semibold">{s.label}</span><span className="text-caption font-normal">{s.use}</span>
                </button>
              ))}
            </div>
          </div>

          {picOpen ? (
            <div className="space-y-3" data-easy-picture>
              <div className="flex items-center gap-3"><p className="flex-1 text-section font-semibold">Start from a picture</p>
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => { patch({ picture: '' }); setPicOpen(false) }}>{form.picture ? 'Do not use a picture' : 'Skip this'}</button></div>
              <FileDrop kind="image" compact accept={PICTURES} file={form.picture} onFile={picture => { patch({ picture }); if (picture) measure(picture, true) }} title="Drop a picture here" hint="Your video starts with this picture and then it moves." />
              {form.picture && pic.file === form.picture && cutsPicture(pic.ratio, form.shape) && <p className="text-body text-dim" role="status" data-easy-cut>The edges of your picture will be cut off to fit this shape.</p>}
            </div>
          ) : <button type="button" className="btn btn-lg" onClick={() => setPicOpen(true)} data-easy-add-picture><ImageIcon size={16} aria-hidden="true" /> Start from a picture <span className="font-normal text-dim">(only if you want)</span></button>}

          {/* Always in sight: it stays at the bottom of the window until its own place in the form is reached. */}
          <div className="sticky bottom-0 z-10 -mx-2 space-y-2 bg-bg px-2 py-3" data-easy-bar-make>
            {err && <p className="flex items-center justify-center gap-2 text-lead text-bad" id="easy-err" role="alert"><AlertCircle size={16} className="shrink-0" aria-hidden="true" />{err}</p>}
            <button type="submit" className="btn btn-accent btn-lg w-full justify-center" aria-busy={busy || undefined} disabled={busy} data-easy-make>{busy && <Loader2 size={16} className="spin" aria-hidden="true" />}{busy ? 'Starting' : 'Make my video'}</button>
          </div>
          <p className="!mt-1 text-center text-body text-dim">It can take several minutes. Longer videos take longer to make.</p>
        </form>
      )}

      <details className="card group" data-easy-more>
        <summary className="flex cursor-pointer list-none items-center gap-2 rounded-2xl px-4 py-3 text-body font-semibold [&::-webkit-details-marker]:hidden">
          <ChevronRight size={14} className="text-dim transition-transform group-open:rotate-90 motion-reduce:transition-none" aria-hidden="true" />More<span className="font-normal text-dim">{shown ? 'the full FreeVideo' : 'nicer picture, the full FreeVideo'}</span>
        </summary>
        <div className="space-y-4 border-t border-line p-4">
          {!shown && <label className="flex items-center gap-3 text-body"><Switch checked={form.quality === 'best'} onCheckedChange={on => patch({ quality: on ? 'best' : 'fast' })} aria-label="Nicer picture, but it takes longer" data-easy-best />Nicer picture, but it takes longer</label>}
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" className="btn" onClick={onFull} data-easy-full>Open the full FreeVideo</button>
            <p className="min-w-0 flex-1 basis-60 text-body text-dim">The big screen of the video maker, with every button. You can come back here any time.</p>
          </div>
        </div>
      </details>

      {rest.length > 0 && <div className="space-y-3" data-easy-list>
        <h2 className="text-section font-semibold">Your videos</h2>
        <ul className="grid items-start gap-4 sm:grid-cols-2">
          {cards.map(j => <Card key={j.id} job={j} act={act} onAgain={() => toForm(formFrom(j))} />)}
        </ul>
        {rest.length > cards.length && <button type="button" className="btn" onClick={() => setAll(true)}>Show all {rest.length}</button>}
      </div>}

      <footer className="space-y-3 text-caption text-dim">
        <p className="flex flex-wrap items-center gap-2"><span data-h3-name>Made on your computer with MiniMax H3.</span>
          <button type="button" className="min-h-6 underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent" aria-expanded={showLicense} onClick={() => setShowLicense(v => !v)} data-h3-license>Rules</button></p>
        {showLicense && <div className="card p-4">{licenseText}</div>}
      </footer>
    </section>
  )
}
