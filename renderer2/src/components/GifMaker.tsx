// GIF maker: its own small app inside Tools. A real, scrubbing preview of the video with trim
// handles on a strip of real frames, a crop frame you drag, a caption, and settings for size,
// smoothness, speed and looping. The size is worked out from a short test encode, a size limit is
// checked on the finished file, and the result is the real file, playing. The work is done by
// ffmpeg in the main process (gif-maker.cjs); this page only shows what it reports.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, CheckCircle2, Copy, FileVideo, FolderOpen, Image as ImageIcon, Loader2, Pause, Play, Trash2, Upload, X } from 'lucide-react'
import { AssetPicker } from './AssetPicker'
import { SendTo } from './SendTo'
import { Segmented } from '../design/ui/toggle-group'
import { Switch } from '../design/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../design/ui/tabs'
import { type Asset } from '../lib/assets'
import { motionStill } from '../lib/thumbs'
import { fileUrl } from '../lib/kits'
import { ambient } from '../lib/ambient'
import { onFileSent } from '../lib/sendFile'
import { useWhenHelpersChange } from '../lib/helpers'
import { HelpersNote } from './GetHelpers'
import {
  acceptsVideo, ASPECT_LABEL, baseName, clampRange, cropBox, cropWidth, dragCrop, fmtBytes, fmtClock, fmtSeconds, FORMAT_LABEL, limitLine, outFacts, resultFacts, sizeLine, slideRange, stageLine, timeAt, whenWord, widthChoices,
  type GifAspect, type GifFormat, type GifJob, type GifPlan, type GifProbe, type GifResult, type GifSettings,
} from '../lib/gif'

const bridge = () => (window as any).cc
const api = (op: string, ...args: any[]): Promise<any> => bridge()?.gif?.(op, ...args) ?? Promise.resolve({ ok: false, error: 'The GIF maker is not available here.' })

type Status = { available: boolean; outDir: string; limits: { seconds: [number, number] }; fpsChoices: number[]; widthChoices: number[]; speedChoices: number[]; targetChoices: number[]; colorChoices: number[]; aspects: GifAspect[]; defaults: GifSettings }
type Source = { file: string; name: string; bytes: number; probe: GifProbe }
type Frame = { t: number; file: string }

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-2 @md:grid-cols-[132px_minmax(0,1fr)] @md:items-start">
      <div className="field-label @md:pt-2">{label}</div>
      <div className="min-w-0 space-y-2">{children}{hint && <p className="text-caption text-faint">{hint}</p>}</div>
    </div>
  )
}

/** The strip of real frames with the two trim handles, the picked part and the playhead. */
function TrimStrip({ frames, duration, start, end, maxLen, playheadRef, onRange, onSeek, onScrubbing }: {
  frames: Frame[]; duration: number; start: number; end: number; maxLen: number; playheadRef: React.RefObject<HTMLDivElement>
  onRange: (r: { start: number; end: number }, moved: 'start' | 'end' | 'both') => void; onSeek: (t: number) => void; onScrubbing: (on: boolean) => void
}) {
  const track = useRef<HTMLDivElement>(null)
  const drag = useRef<{ kind: 'start' | 'end' | 'both' | 'seek'; t0: number; s0: number; e0: number } | null>(null)
  const at = (e: React.PointerEvent) => { const r = track.current!.getBoundingClientRect(); return timeAt(e.clientX, r.left, r.width, duration) }
  const down = (kind: 'start' | 'end' | 'both' | 'seek') => (e: React.PointerEvent) => {
    e.preventDefault(); e.stopPropagation()
    try { track.current!.setPointerCapture(e.pointerId) } catch { /* the pointer is already gone */ }
    drag.current = { kind, t0: at(e), s0: start, e0: end }
    onScrubbing(true)
    if (kind === 'seek') onSeek(at(e))
  }
  const move = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d) return
    const t = at(e)
    if (d.kind === 'seek') return onSeek(t)
    if (d.kind === 'both') return onRange(slideRange(d.s0, d.e0, t - d.t0, duration), 'both')
    onRange(d.kind === 'start' ? clampRange(t, d.e0, duration, 'start', 0.2, maxLen) : clampRange(d.s0, t, duration, 'end', 0.2, maxLen), d.kind)
  }
  const up = (e: React.PointerEvent) => { if (!drag.current) return; drag.current = null; try { track.current!.releasePointerCapture(e.pointerId) } catch { /* already released */ } onScrubbing(false) }
  const key = (which: 'start' | 'end') => (e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 1 : 0.1
    const by = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0
    if (!by) return
    e.preventDefault()
    onRange(which === 'start' ? clampRange(start + by, end, duration, 'start', 0.2, maxLen) : clampRange(start, end + by, duration, 'end', 0.2, maxLen), which)
  }
  const pct = (t: number) => (duration > 0 ? (t / duration) * 100 : 0)
  const handle = 'absolute top-0 bottom-0 w-3 cursor-ew-resize rounded-sm bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-accent)] grid place-items-center touch-none'
  return (
    <div ref={track} className="relative h-16 select-none overflow-hidden rounded-lg bg-black touch-none" onPointerDown={down('seek')} onPointerMove={move} onPointerUp={up} onPointerCancel={up} data-gif-strip>
      <div className="absolute inset-0 flex">
        {frames.map(f => <img key={f.file} src={fileUrl(f.file)} alt="" draggable={false} className="h-full min-w-0 flex-1 object-cover" />)}
      </div>
      <div className="absolute inset-y-0 left-0 bg-black/65 pointer-events-none" style={{ width: `${pct(start)}%` }} />
      <div className="absolute inset-y-0 right-0 bg-black/65 pointer-events-none" style={{ width: `${100 - pct(end)}%` }} />
      <div className="absolute inset-y-0 border-y-2 border-accent cursor-grab active:cursor-grabbing" style={{ left: `${pct(start)}%`, width: `${pct(end) - pct(start)}%` }} onPointerDown={down('both')} title="Drag to slide the picked part" />
      <div ref={playheadRef} className="absolute inset-y-0 w-0.5 -ml-px bg-white pointer-events-none" style={{ left: `${pct(start)}%` }} />
      <div role="slider" tabIndex={0} aria-label="Start of the GIF" aria-valuemin={0} aria-valuemax={Math.round(duration * 10) / 10} aria-valuenow={start} aria-valuetext={fmtClock(start)} className={handle} style={{ left: `${pct(start)}%`, transform: `translateX(-${pct(start)}%)` }} onPointerDown={down('start')} onKeyDown={key('start')}><span className="h-5 w-px bg-[var(--action-ink)]" /></div>
      <div role="slider" tabIndex={0} aria-label="End of the GIF" aria-valuemin={0} aria-valuemax={Math.round(duration * 10) / 10} aria-valuenow={end} aria-valuetext={fmtClock(end)} className={handle} style={{ left: `${pct(end)}%`, transform: `translateX(-${pct(end)}%)` }} onPointerDown={down('end')} onKeyDown={key('end')}><span className="h-5 w-px bg-[var(--action-ink)]" /></div>
    </div>
  )
}

/** The real file, playing: a GIF or WebP as a picture, an MP4 as a silent looping video. */
function Moving({ item, className, play = true }: { item: Pick<GifResult, 'file' | 'format' | 'bytes' | 'poster' | 'name'>; className?: string; play?: boolean }) {
  const src = fileUrl(item.file) + '?v=' + item.bytes
  if (item.format === 'mp4') return <video src={play ? src : undefined} poster={item.poster ? fileUrl(item.poster) : undefined} autoPlay={play} loop muted playsInline preload="none" className={className} aria-label={item.name} />
  // A still first frame until asked to play, so a long list does not animate all at once. A WebP has no still, so it shows itself.
  return <img src={play || !item.poster ? src : fileUrl(item.poster)} alt={item.name} loading="lazy" className={className} />
}

/** A GIF or a moving WebP only goes to Chat: every other page reads a picture as one still frame. */
function SendLoop({ item, iconOnly }: { item: GifResult; iconOnly?: boolean }) {
  return <SendTo iconOnly={iconOnly} className={iconOnly ? 'btn btn-sm btn-icon' : undefined} item={{ file: item.file, title: item.name }}
    exclude={item.format === 'mp4' ? ['gif'] : ['studio', 'easyvideo', 'upscale', 'thumbnail', 'shrink', 'post']} />
}

function RecentCard({ item, onShow }: { item: GifResult; onShow: () => void }) {
  const [hover, setHover] = useState(false)
  const [msg, setMsg] = useState('')
  const act = (op: string, okText = '') => api(op, item.id).then(r => setMsg(r?.ok ? okText : r?.error || 'That did not work.')).catch(e => setMsg(String(e?.message || e)))
  return (
    <li className="card overflow-hidden flex flex-col" data-gif-recent={item.format} onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)} onFocus={() => setHover(true)} onBlur={() => setHover(false)}>
      <button type="button" className="relative block aspect-video w-full overflow-hidden bg-black disabled:cursor-default" onClick={onShow} disabled={item.missing} title={item.missing ? undefined : 'Show it large'}>
        {item.missing ? <span className="absolute inset-0 grid place-items-center px-3 text-caption text-white/70">The file was moved or deleted.</span> : <Moving item={item} play={hover} className="absolute inset-0 h-full w-full object-contain" />}
      </button>
      <div className="p-4 space-y-2 min-w-0">
        <div className="truncate text-body font-medium" title={item.file}>{item.name}</div>
        <div className="text-caption text-dim tabular-nums">{FORMAT_LABEL[item.format]} · {fmtBytes(item.bytes)} · {item.width} x {item.height} · {whenWord(item.createdAt)}</div>
        <div className="flex flex-wrap items-center gap-2">
          {!item.missing && <>
            <button className="btn btn-sm" onClick={() => act('copy', 'Copied. Paste it into a chat or a folder.')}><Copy size={12} aria-hidden="true" /> Copy</button>
            <button className="btn btn-sm" onClick={() => act('open')}>Open</button>
            <button className="btn btn-sm btn-icon" title="Show in folder" aria-label={'Show ' + item.name + ' in its folder'} onClick={() => act('reveal')}><FolderOpen size={12} /></button>
            <SendLoop item={item} iconOnly />
          </>}
          <button className="btn btn-sm btn-ghost btn-icon ml-auto" title="Take off this list. The file stays." aria-label={'Take ' + item.name + ' off this list'} onClick={() => act('remove')}><Trash2 size={12} /></button>
        </div>
        {msg && <p className="text-caption text-dim" role="status">{msg}</p>}
      </div>
    </li>
  )
}

/** Turn a stretch of any video into a looping GIF, WebP or MP4, on this PC with ffmpeg. */
export function GifMaker() {
  const [status, setStatus] = useState<Status | null>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'missing' | 'locked'>('loading')
  const [src, setSrc] = useState<Source | null>(null)
  const [opts, setOpts] = useState<GifSettings | null>(null)
  const [frames, setFrames] = useState<Frame[]>([])
  const [plan, setPlan] = useState<GifPlan | null>(null)
  const [sizing, setSizing] = useState(false)
  const [job, setJob] = useState<GifJob | null>(null)
  const [recent, setRecent] = useState<GifResult[]>([])
  const [result, setResult] = useState<GifResult | null>(null)
  const [resultMsg, setResultMsg] = useState('')
  const [err, setErr] = useState('')
  const [adding, setAdding] = useState(false)
  const [over, setOver] = useState(false)
  const [tab, setTab] = useState('picture')
  const [playing, setPlaying] = useState(false)
  const [videoBad, setVideoBad] = useState(false)
  const [still, setStill] = useState('')
  const [scrubT, setScrubT] = useState(0)
  const [stageW, setStageW] = useState(0)
  const vid = useRef<HTMLVideoElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const playhead = useRef<HTMLDivElement>(null)
  const range = useRef({ start: 0, end: 0 })
  const cropDrag = useRef<{ x: number; y: number; cx: number; cy: number } | null>(null)

  const [look, setLook] = useState(0)
  useWhenHelpersChange(['ffmpeg'], () => setLook(n => n + 1))
  useEffect(() => {
    let live = true
    api('status').then(r => {
      if (!live) return
      if (r?.locked) return setState('locked')
      setRecent(r?.recent || [])
      if (!r?.ok || !r.available) return setState('missing')
      setStatus(r); setOpts(r.defaults); setJob(r.job || null); setState('ready')
    }).catch(() => live && setState('missing'))
    // Progress and the list are pushed from the main process when they change. Nothing is polled.
    const off = bridge()?.onGifChanged?.((s: { job: GifJob | null; recent: GifResult[] }) => { setJob(s.job || null); setRecent(s.recent || []) })
    return () => { live = false; off?.() }
  }, [look])

  const pick = useCallback(async (file: string) => {
    if (!file) return
    setAdding(true); setErr('')
    const r = await api('probe', file).catch((e: any) => ({ ok: false, error: String(e?.message || e) }))
    setAdding(false)
    if (r?.locked) return setState('locked')
    if (!r?.ok) return setErr(`${baseName(file)}: ${r?.error || 'could not be read'}`)
    setSrc({ file: r.file, name: r.name, bytes: r.bytes, probe: r.probe })
    setFrames([]); setPlan(null); setVideoBad(false); setStill(''); setPlaying(false); setScrubT(0)
    setOpts(o => o && ({ ...o, start: 0, seconds: Math.min(4, r.probe.duration), crop: { ...o.crop, cx: 0.5, cy: 0.5 } }))
    // The strip is real frames of this file, made after the preview is already on screen.
    api('strip', r.file, { count: 14, height: 72 }).then(s => { if (s?.ok) setFrames(s.frames) }).catch(() => {})
  }, [])
  // A video handed over by another tool ("Send to" in the Downloader) is picked here. Nothing is made until Make.
  useEffect(() => (state === 'ready' ? onFileSent('gif', f => { void pick(f) }) : undefined), [state, pick])

  const browse = async () => { const r = await api('pickFile'); if (r?.ok) pick(r.file) }
  const drop = (e: React.DragEvent) => {
    e.preventDefault(); setOver(false)
    const paths = Array.from(e.dataTransfer.files || []).map(f => bridge()?.pathForFile?.(f) || '').filter(Boolean)
    const ok = paths.find(acceptsVideo)
    if (paths.length && !ok) return setErr('Drop a video file here.')
    if (ok) pick(ok)
  }

  const duration = src?.probe.duration || 0
  const start = opts?.start || 0
  const end = Math.min(duration, start + (opts?.seconds || 0))
  range.current = { start, end }
  const set = (p: Partial<GifSettings>) => setOpts(o => o && ({ ...o, ...p }))
  const seek = useCallback((t: number) => {
    setScrubT(t)
    const v = vid.current
    if (v && !videoBad) { try { v.currentTime = t } catch { /* not ready yet */ } }
    if (playhead.current && duration > 0) playhead.current.style.left = `${(t / duration) * 100}%`
  }, [duration, videoBad])
  const onRange = (r: { start: number; end: number }, moved: 'start' | 'end' | 'both') => {
    set({ start: r.start, seconds: Math.round((r.end - r.start) * 100) / 100 })
    seek(moved === 'end' ? Math.max(r.start, r.end - 0.05) : r.start)
  }
  const onScrubbing = (on: boolean) => { if (on) { vid.current?.pause(); setPlaying(false) } }

  // The preview is the real video, looping over the picked part at the picked speed.
  useEffect(() => { if (vid.current) vid.current.playbackRate = Math.max(0.25, Math.min(4, opts?.speed || 1)) }, [opts?.speed, src?.file])
  useEffect(() => {
    if (!playing) return
    let raf = 0
    const tick = () => {
      const v = vid.current
      if (v) {
        const { start: s, end: e } = range.current
        if (v.currentTime >= e - 0.02 || v.currentTime < s - 0.05) { try { v.currentTime = s } catch { /* seeking */ } }
        if (playhead.current && duration > 0) playhead.current.style.left = `${(v.currentTime / duration) * 100}%`
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [playing, duration])
  const togglePlay = () => {
    const v = vid.current
    if (!v || videoBad) return
    if (playing) { v.pause(); setPlaying(false) } else { if (v.currentTime < start || v.currentTime >= end - 0.02) v.currentTime = start; v.play().then(() => setPlaying(true)).catch(() => setVideoBad(true)) }
  }
  // A video this window cannot play still gets a real picture: one frame from ffmpeg at the scrub point.
  useEffect(() => {
    if (!videoBad || !src) return
    let live = true
    const id = setTimeout(() => { api('frame', src.file, { t: scrubT, height: 480 }).then(r => { if (live && r?.ok) setStill(r.file) }).catch(() => {}) }, 140)
    return () => { live = false; clearTimeout(id) }
  }, [videoBad, src, scrubT])
  useEffect(() => {
    const el = stage.current
    if (!el) return
    const ro = new ResizeObserver(() => setStageW(el.clientWidth))
    ro.observe(el); setStageW(el.clientWidth)
    return () => ro.disconnect()
  }, [src?.file])

  // The plan is plain maths and comes back at once. The size needs a short test encode of the real
  // video, so it follows only after the settings have stopped moving, and never while a file is being made.
  const busy = !!job
  const planKey = src && opts ? JSON.stringify([src.file, opts]) : ''
  const sized = useRef('')
  useEffect(() => {
    if (!src || !opts) { setPlan(null); setSizing(false); return }
    if (sized.current === planKey) return // the size for exactly these settings is already on screen
    let live = true
    let t2: ReturnType<typeof setTimeout> | undefined
    const t1 = setTimeout(async () => {
      const p: GifPlan = await api('plan', src.file, opts).catch((e: any) => ({ ok: false, error: String(e?.message || e) }))
      if (!live) return
      setPlan(p)
      if (!p.ok || busy) return setSizing(false)
      setSizing(true)
      t2 = setTimeout(async () => {
        const e: GifPlan = await api('estimate', src.file, opts).catch((x: any) => ({ ok: false, error: String(x?.message || x) }))
        if (!live || e?.superseded) return
        setSizing(false)
        if (e.ok) { sized.current = planKey; setPlan(e) } else setErr(e.error || 'The size could not be worked out.')
      }, 500)
    }, 100)
    return () => { live = false; clearTimeout(t1); if (t2) clearTimeout(t2) }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planKey, busy])

  const make = async () => {
    if (!src || !opts || busy) return
    setErr(''); setResultMsg('')
    vid.current?.pause(); setPlaying(false)
    const r = await api('make', src.file, opts).catch((e: any) => ({ ok: false, error: String(e?.message || e) }))
    if (r?.locked) return setState('locked')
    if (r?.cancelled) return
    if (!r?.ok) return setErr(r?.error || 'The file could not be made.')
    setResult(r); ambient.blip('pop')
    // The result opens below the picture, out of sight on most screens: go to it.
    requestAnimationFrame(() => requestAnimationFrame(() => document.querySelector('[data-gif-result]')?.scrollIntoView({ block: 'center', behavior: motionStill() ? 'auto' : 'smooth' })))
  }
  const act = (op: string, okText = '') => { if (result) api(op, result.id).then(r => setResultMsg(r?.ok ? okText : r?.error || 'That did not work.')).catch(e => setResultMsg(String(e?.message || e))) }

  const box = useMemo(() => (src && opts ? cropBox(src.probe.width, src.probe.height, opts.crop.aspect, opts.crop.cx, opts.crop.cy) : null), [src, opts])
  const cropDown = (e: React.PointerEvent) => { if (!box?.free || !opts) return; e.preventDefault(); try { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId) } catch { /* the pointer is already gone */ } cropDrag.current = { x: e.clientX, y: e.clientY, cx: opts.crop.cx, cy: opts.crop.cy } }
  const cropMove = (e: React.PointerEvent) => {
    const d = cropDrag.current, el = stage.current
    if (!d || !el || !box || !opts) return
    const r = el.getBoundingClientRect()
    const n = dragCrop(box, d.cx, d.cy, ((e.clientX - d.x) / r.width) * 100, ((e.clientY - d.y) / r.height) * 100)
    set({ crop: { ...opts.crop, cx: Math.round(n.cx * 1000) / 1000, cy: Math.round(n.cy * 1000) / 1000 } })
  }
  const cropUp = () => { cropDrag.current = null }

  const head = (
    <header className="flex flex-wrap items-start gap-3 pb-2">
      <div className="min-w-0 flex-1">
        <h1 className="page-title">GIF maker</h1>
        <p className="page-sub text-dim mt-2 max-w-[70ch]">Turn part of a video into a looping GIF, WebP or MP4 on this PC. The video itself is never changed.</p>
      </div>
      {state === 'ready' && <button className="btn btn-sm" onClick={() => api('reveal', null)}><FolderOpen size={12} aria-hidden="true" /> GIFs folder</button>}
    </header>
  )
  const recentList = recent.length > 0 && (
    <div className="space-y-3" data-gif-recents>
      <div className="flex items-center gap-3">
        <h3 className="text-section font-semibold flex-1">Made here <span className="font-normal text-faint">· {recent.length}</span></h3>
        <button className="btn btn-sm btn-ghost" onClick={() => api('clear')} title="Empties this list. The files stay in the folder.">Clear the list</button>
      </div>
      <ul className="grid gap-4 grid-cols-2 @2xl:grid-cols-3 @5xl:grid-cols-4">{recent.map(r => <RecentCard key={r.id} item={r} onShow={() => { setResult(r); setResultMsg('') }} />)}</ul>
    </div>
  )
  if (state === 'loading') return <section className="space-y-4" aria-label="GIF maker" data-gifmaker>{head}<p className="text-body text-dim flex items-center gap-2" role="status"><Loader2 size={14} className="spin" aria-hidden="true" /> Getting ready</p></section>
  if (state === 'locked') return <section className="space-y-4" aria-label="GIF maker" data-gifmaker>{head}<p className="text-body text-dim">Unlock LimeSauce to make GIFs.</p></section>
  if (state === 'missing' || !status || !opts) return <section className="@container space-y-4" aria-label="GIF maker" data-gifmaker>{head}<HelpersNote need={['ffmpeg']}>Making GIFs needs a free video and sound helper. It is not on this PC yet.</HelpersNote>{recentList}</section>

  const maxLen = status.limits.seconds[1]
  const facts = outFacts(opts)
  const est = sizeLine(plan, sizing, opts.targetMB)
  // The width list comes from the video and the crop shape, not from the plan, so it is right at once and stays right when a plan is refused.
  const cropW = src ? cropWidth(src.probe.width, src.probe.height, opts.crop.aspect) : null
  const widths = widthChoices(status.widthChoices, cropW)
  const shownWidth = cropW ? Math.min(opts.width, cropW) : opts.width
  const cap = plan?.ok ? plan.caption : null
  const scale = box && plan?.ok && plan.width ? (stageW * box.width) / 100 / plan.width : 0
  const resultCur = result && recent.find(r => r.id === result.id)
  const shown = result && (!resultCur || !resultCur.missing) ? result : null

  // The progress of a run. It is shown whenever one is running, with or without a video on the page
  // (the video can be changed, or the page reopened, while a file is still being made).
  const jobBar = job && (
    <>
      <div className="min-w-0 flex-1 basis-[280px]" role="status">
        <div className="relative h-1.5 rounded-full bg-elevated overflow-hidden" role="progressbar" aria-label={'Making ' + job.name} aria-valuemin={0} aria-valuemax={100} aria-valuenow={job.stage === 'drawing' ? job.percent : undefined}>
          {job.stage === 'drawing' || job.stage === 'finishing' ? <div className="h-full bg-accent transition-[width] duration-300 motion-reduce:transition-none" style={{ width: `${job.percent}%` }} /> : <div className="job-progress-indeterminate" />}
        </div>
        <div className="mt-2 text-caption text-dim tabular-nums">{!src || src.name !== job.name ? job.name + ' · ' : ''}{stageLine(job)}{job.width ? ` · ${job.width} x ${job.height}` : ''}</div>
        {job.note && <div className="text-caption text-faint">{job.note}</div>}
        <div className="text-caption text-faint" data-gif-running-note>This file keeps the settings it started with. A change you make now is used for the next one.</div>
      </div>
      <button className="btn" onClick={() => api('cancel')}><X size={14} aria-hidden="true" /> Cancel</button>
    </>
  )
  const barClass = 'card p-4 flex flex-wrap items-center gap-x-6 gap-y-3 z-10 [@media(min-height:780px)]:sticky [@media(min-height:780px)]:bottom-3'

  return (
    <section className="@container space-y-4" aria-label="GIF maker" data-gifmaker
      onDragOver={e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setOver(true) } }} onDragLeave={e => { if (e.currentTarget === e.target) setOver(false) }} onDrop={drop}>
      {head}

      {!src ? (<>
        <div className={'card grid place-items-center px-6 py-12 text-center transition-colors ' + (over ? 'border-accent' : '')} data-gif-empty>
          <Upload size={24} className="text-faint" aria-hidden="true" />
          <h3 className="mt-3 text-section font-semibold">Drop a video here</h3>
          <p className="mt-1 text-body text-dim max-w-[52ch]">Pick the part you want, crop it, add a caption, and get a file small enough to send.</p>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            <button className="btn btn-accent" onClick={browse} disabled={adding}>{adding ? <Loader2 size={14} className="spin" aria-hidden="true" /> : <FileVideo size={14} aria-hidden="true" />} Pick a video</button>
            <AssetPicker types={['video']} label="From the Library" title="Pick a video for the GIF" className="btn" onPick={(a: Asset[]) => a[0] && pick(a[0].file)} />
          </div>
        </div>
        {jobBar && <div className={barClass} data-gif-bar>{jobBar}</div>}
      </>) : (
        <>
          <div className="card overflow-hidden grid @3xl:grid-cols-[minmax(0,6fr)_minmax(0,5fr)]" data-gif-editor>
            <div className="min-w-0 flex flex-col border-b border-line @3xl:border-b-0 @3xl:border-r">
              <div className="bg-black grid place-items-center px-3 py-3">
                <div ref={stage} className="relative overflow-hidden" style={{ aspectRatio: `${src.probe.width} / ${src.probe.height}`, width: `min(100%, calc(min(420px, 46vh) * ${(src.probe.width / src.probe.height).toFixed(4)}))` }} data-gif-stage>
                  {videoBad
                    ? (still ? <img src={fileUrl(still)} alt={`A frame of the video at ${fmtClock(scrubT)}`} className="absolute inset-0 h-full w-full object-contain" /> : <div className="absolute inset-0 grid place-items-center text-caption text-white/60" role="status">Reading a frame</div>)
                    : <video ref={vid} src={fileUrl(src.file)} muted playsInline preload="auto" className="absolute inset-0 h-full w-full object-contain" onError={() => { setVideoBad(true); setPlaying(false) }} onPause={() => setPlaying(false)} onLoadedMetadata={() => seek(start)} />}
                  {box && (
                    <div className={'absolute ' + (box.free ? 'cursor-move touch-none' : 'pointer-events-none')} style={{ left: `${box.left}%`, top: `${box.top}%`, width: `${box.width}%`, height: `${box.height}%`, boxShadow: box.free ? '0 0 0 9999px rgba(0,0,0,.62)' : undefined, outline: box.free ? '1px solid rgba(255,255,255,.85)' : undefined }}
                      onPointerDown={cropDown} onPointerMove={cropMove} onPointerUp={cropUp} onPointerCancel={cropUp} data-gif-crop={opts.crop.aspect}>
                      {cap && scale > 0 && cap.lines.map((l, i) => (
                        <div key={i} className="absolute inset-x-0 text-center whitespace-nowrap pointer-events-none" aria-hidden="true"
                          style={{ top: cap.ys[i] * scale, fontFamily: 'Arial, "Segoe UI", sans-serif', fontWeight: 700, fontSize: cap.fontSize * scale, lineHeight: `${cap.lineHeight * scale}px`, color: 'white', WebkitTextStroke: `${Math.max(1, cap.border * 2 * scale)}px black`, paintOrder: 'stroke fill' }}>{l}</div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
              <div className="p-4 space-y-3">
                {frames.length > 0
                  ? <TrimStrip frames={frames} duration={duration} start={start} end={end} maxLen={maxLen} playheadRef={playhead} onRange={onRange} onSeek={seek} onScrubbing={onScrubbing} />
                  : <div className="h-16 rounded-lg bg-elevated grid place-items-center text-caption text-faint" role="status">Cutting frames for the strip</div>}
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                  <button className="btn btn-sm" onClick={togglePlay} disabled={videoBad} aria-pressed={playing}>{playing ? <Pause size={12} aria-hidden="true" /> : <Play size={12} aria-hidden="true" />} {playing ? 'Pause' : 'Play the loop'}</button>
                  <span className="text-caption text-dim tabular-nums" role="status">{fmtClock(start)} to {fmtClock(end)} · {fmtSeconds(end - start)} of {fmtClock(duration)}</span>
                  <span className="ml-auto flex shrink-0 items-center gap-2">
                    <button className="btn btn-sm" onClick={() => { const t = vid.current?.currentTime ?? scrubT; onRange(clampRange(t, end, duration, 'start', 0.2, maxLen), 'start') }} title="Start the GIF where the white line is"><span className="whitespace-nowrap">Start here</span></button>
                    <button className="btn btn-sm" onClick={() => { const t = vid.current?.currentTime ?? scrubT; onRange(clampRange(start, t, duration, 'end', 0.2, maxLen), 'end') }} title="End the GIF where the white line is"><span className="whitespace-nowrap">End here</span></button>
                  </span>
                </div>
                <p className="text-caption text-faint">{videoBad ? 'This window cannot play this kind of video, so the preview is one real frame at a time. The file is still made from the video itself.' : 'Drag the green handles to trim. Click the strip to look anywhere. Arrow keys nudge a handle.'}</p>
              </div>
            </div>

            <div className="@container min-w-0 p-4 space-y-4" data-gif-settings>
              <div className="flex items-start gap-3">
                <h3 className="min-w-0 flex-1 truncate text-section font-semibold" title={src.file}>{src.name}</h3>
                <button className="btn btn-sm btn-ghost shrink-0" onClick={() => { setSrc(null); setPlan(null); setFrames([]); setPlaying(false) }}><X size={12} aria-hidden="true" /> Change video</button>
              </div>
              <p className="text-caption text-dim tabular-nums -mt-2">{src.probe.width} x {src.probe.height} · {fmtClock(duration)} · {fmtBytes(src.bytes)}</p>
              <Tabs value={tab} onValueChange={setTab}>
                <TabsList aria-label="Settings" className="max-w-full flex-wrap rounded-2xl">
                  <TabsTrigger value="picture">Picture</TabsTrigger>
                  <TabsTrigger value="crop">Crop</TabsTrigger>
                  <TabsTrigger value="caption">Caption</TabsTrigger>
                  <TabsTrigger value="output">Output</TabsTrigger>
                </TabsList>

                <TabsContent value="picture" className="mt-4 space-y-4">
                  <Field label="Width" hint={plan?.ok ? `The picture will be ${plan.width} x ${plan.height}.` : undefined}>
                    <select className="input w-[200px]" value={widths.some(w => w.value === shownWidth) ? shownWidth : widths[widths.length - 1].value} aria-label="Width of the picture" onChange={e => set({ width: Number(e.target.value) })}>
                      {widths.map(w => <option key={w.value} value={w.value}>{w.label}</option>)}
                    </select>
                  </Field>
                  <Field label="Smoothness" hint="More frames a second is smoother and heavier.">
                    <select className="input w-[200px]" value={opts.fps} aria-label="Frames a second" onChange={e => set({ fps: Number(e.target.value) })}>
                      {status.fpsChoices.map(f => <option key={f} value={f}>{f} frames a second</option>)}
                    </select>
                  </Field>
                  <Field label="Speed">
                    <Segmented label="Playback speed" value={String(opts.speed)} onValueChange={v => set({ speed: Number(v) })} items={status.speedChoices.map(s => ({ value: String(s), label: s + 'x' }))} />
                  </Field>
                  <Field label="Loop" hint={opts.format === 'mp4' ? 'An MP4 has no loop setting of its own. Chat apps loop short silent clips themselves.' : undefined}>
                    <Segmented label="How many times it plays" value={String(opts.loops)} onValueChange={v => set({ loops: Number(v) })} items={[{ value: '0', label: 'Forever' }, { value: '1', label: 'Once' }, { value: '3', label: '3 times' }]} />
                    <label className="flex items-center gap-2 pt-1 text-body text-dim"><Switch checked={opts.boomerang} onCheckedChange={c => set({ boomerang: c })} aria-label="Back and forth" /> Back and forth, so the loop has no jump</label>
                  </Field>
                </TabsContent>

                <TabsContent value="crop" className="mt-4 space-y-4">
                  <Field label="Shape" hint={box?.free ? 'Drag the bright frame on the preview to choose what stays in.' : opts.crop.aspect === 'original' ? 'The whole picture is kept.' : 'The video already has this shape.'}>
                    <div className="flex flex-wrap gap-2">
                      {status.aspects.map(a => <button key={a} className="btn btn-sm" aria-pressed={opts.crop.aspect === a} onClick={() => set({ crop: { ...opts.crop, aspect: a } })}>{ASPECT_LABEL[a]}</button>)}
                    </div>
                  </Field>
                  {box?.free && <button className="btn btn-sm" onClick={() => set({ crop: { ...opts.crop, cx: 0.5, cy: 0.5 } })} disabled={opts.crop.cx === 0.5 && opts.crop.cy === 0.5}>Back to the middle</button>}
                </TabsContent>

                <TabsContent value="caption" className="mt-4 space-y-4">
                  <Field label="Text" hint="Leave it empty for no caption. White letters with a black edge, drawn into every frame.">
                    <input className="input w-full" value={opts.caption.text} maxLength={120} placeholder="Type a caption" aria-label="Caption text" onChange={e => set({ caption: { ...opts.caption, text: e.target.value } })} />
                  </Field>
                  <Field label="Place">
                    <Segmented label="Where the caption sits" value={opts.caption.position} onValueChange={v => set({ caption: { ...opts.caption, position: v } })} items={[{ value: 'top', label: 'Top' }, { value: 'bottom', label: 'Bottom' }]} />
                  </Field>
                  <Field label="Letters">
                    <Segmented label="Caption size" value={opts.caption.size} onValueChange={v => set({ caption: { ...opts.caption, size: v } })} items={[{ value: 'small', label: 'Small' }, { value: 'medium', label: 'Medium' }, { value: 'large', label: 'Large' }]} />
                  </Field>
                </TabsContent>

                <TabsContent value="output" className="mt-4 space-y-4">
                  <Field label="Type" hint={opts.format === 'gif' ? 'Plays everywhere. The heaviest of the three.' : opts.format === 'webp' ? 'Much lighter than a GIF. Some older apps will not show it.' : 'The lightest by far. A silent video that loops in most chat apps.'}>
                    <Segmented label="File type" value={opts.format} onValueChange={(v: GifFormat) => set({ format: v })} items={(['gif', 'webp', 'mp4'] as GifFormat[]).map(f => ({ value: f, label: FORMAT_LABEL[f] }))} />
                  </Field>
                  {opts.format === 'gif' ? (
                    <>
                      <Field label="Shading" hint="A GIF holds 256 colors at most. Shading mixes them so the picture looks smooth. Made in two passes: the best colors are picked first.">
                        <Segmented label="Shading" value={opts.dither} onValueChange={v => set({ dither: v })} items={[{ value: 'soft', label: 'Soft', title: 'Best for video' }, { value: 'dots', label: 'Dotted', title: 'A fine pattern, lighter file' }, { value: 'sharp', label: 'Grainy', title: 'Crisp, heavier file' }, { value: 'none', label: 'None', title: 'Flat colors, lightest file' }]} />
                      </Field>
                      <Field label="Colors">
                        <Segmented label="Number of colors" value={String(opts.colors)} onValueChange={v => set({ colors: Number(v) })} items={status.colorChoices.map(c => ({ value: String(c), label: String(c) }))} />
                      </Field>
                    </>
                  ) : (
                    <Field label="Quality">
                      <Segmented label="Picture quality" value={opts.quality} onValueChange={v => set({ quality: v })} items={[{ value: 'high', label: 'High' }, { value: 'medium', label: 'Medium' }, { value: 'small', label: 'Small file' }]} />
                    </Field>
                  )}
                  <Field label="Size limit" hint={opts.targetMB ? 'The finished file is weighed. If it is over, it is made again smaller until it is under.' : 'Pick a limit and the file is made to fit under it.'}>
                    <div className="flex flex-wrap items-center gap-2">
                      <button className="btn btn-sm" aria-pressed={!opts.targetMB} onClick={() => set({ targetMB: 0 })}>No limit</button>
                      {status.targetChoices.map(n => <button key={n} className="btn btn-sm" aria-pressed={opts.targetMB === n} onClick={() => set({ targetMB: n })}>{n} MB</button>)}
                      <input type="number" className="input w-[84px] !min-h-7 tabular-nums" min={0.25} max={100} step={0.5} value={opts.targetMB || ''} placeholder="MB" aria-label="Size limit in megabytes" onChange={e => set({ targetMB: Math.max(0, Math.min(100, Number(e.target.value) || 0)) })} />
                    </div>
                  </Field>
                </TabsContent>
              </Tabs>
            </div>
          </div>

          <div className={barClass} data-gif-bar>
            {jobBar || <>
            <div className="min-w-0 flex-1 basis-[280px]" role="status">
                  <div className="text-body"><span className={'font-semibold tabular-nums ' + (est?.tone === 'ok' ? 'text-ok' : '')}>{est ? est.size : plan && !plan.ok ? 'This cannot be made' : 'Size'}</span>
                    <span className="text-dim tabular-nums"> · {FORMAT_LABEL[opts.format]}{plan?.ok ? ` · ${plan.width} x ${plan.height}` : ''} · {fmtSeconds(plan?.ok && plan.seconds ? plan.seconds : facts.seconds)} · {plan?.ok && plan.frames ? plan.frames : facts.frames} frames</span></div>
                  <div className="text-caption text-faint">{plan && !plan.ok ? plan.error : est?.detail || ''}{plan?.ok && plan.notes?.length ? ' ' + plan.notes.join(' ') : ''}</div>
            </div>
            <button className="btn btn-accent" onClick={make} disabled={!plan?.ok}><ImageIcon size={14} aria-hidden="true" /> Make the {FORMAT_LABEL[opts.format] === 'MP4 loop' ? 'MP4' : FORMAT_LABEL[opts.format]}</button>
            </>}
          </div>
        </>
      )}

      {err && <p className="text-body text-bad flex items-start gap-2" role="alert"><AlertCircle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />{err}</p>}

      {shown && (
        <div className="card overflow-hidden grid @2xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]" data-gif-result={shown.format}>
          <div className="bg-black grid place-items-center p-4"><Moving key={shown.id} item={shown} className="max-h-[360px] max-w-full object-contain" /></div>
          <div className="min-w-0 p-4 space-y-3">
            <div className="flex items-start gap-2">
              <CheckCircle2 size={16} className="text-ok mt-0.5 shrink-0" aria-hidden="true" />
              <h3 className="min-w-0 flex-1 text-section font-semibold break-words" title={shown.file}>{shown.name}</h3>
              <button className="btn btn-sm btn-ghost btn-icon shrink-0" aria-label="Close this result" title="Close. The file stays." onClick={() => setResult(null)}><X size={12} /></button>
            </div>
            <dl className="grid grid-cols-2 gap-x-6 gap-y-2">
              {resultFacts(shown).map(f => <div key={f.label} className="min-w-0"><dt className="ui-caps">{f.label}</dt><dd className="mt-0.5 text-body tabular-nums break-words">{f.value}</dd></div>)}
            </dl>
            {shown.targetBytes ? <p className="text-caption text-ok">{limitLine(shown)}</p> : null}
            <div className="flex flex-wrap gap-2">
              <button className="btn btn-sm" onClick={() => act('copy', 'Copied. Paste it into a chat or a folder.')}><Copy size={12} aria-hidden="true" /> Copy</button>
              <button className="btn btn-sm" onClick={() => act('open')}><Play size={12} aria-hidden="true" /> Open</button>
              <button className="btn btn-sm" onClick={() => act('reveal')}><FolderOpen size={12} aria-hidden="true" /> Show in folder</button>
              <SendLoop item={shown} />
            </div>
            <p className="text-caption text-faint" role="status">{resultMsg || (shown.assetId ? 'Also saved to your Library.' : 'Saved in the GIFs folder.')}</p>
          </div>
        </div>
      )}

      {recentList}
    </section>
  )
}
