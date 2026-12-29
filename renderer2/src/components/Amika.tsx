// Amika on Home. Her Live2D model and the player libraries live on this PC only (amika.cjs);
// LimeSauce never ships them. Until she is here, Home shows a small card to get her, with her
// licence terms and a box the owner ticks.
import React, { useEffect, useRef, useState } from 'react'
import { Download, ExternalLink, Loader2, X } from 'lucide-react'
import { cc } from '../lib/api'
import { useJobs } from './ActivityList'
import { useViewVisible } from '../lib/visibility'
import { MOOD_FACE, MOOD_MOTIONS, POKE_LINES, jobNews, withMoodMotions, type Line, type Mood } from '../lib/amikaMoods'

interface AmikaStatus { ok: boolean; ready: boolean; needsLibs?: boolean; model: string | null; vendor: string[]; licenceUrl: string; downloading: { done: number; total: number; bytes: number } | null; error: string | null }
type AmikaApi = { amika?: (op: 'status' | 'download' | 'repair' | 'remove', arg?: unknown) => Promise<AmikaStatus & { error?: string }> }
const api = () => (cc() as unknown as AmikaApi).amika

const fileUrl = (p: string) => 'file:///' + p.replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/').replace(/^([A-Za-z])%3A/, '$1:')

function loadScript(src: string): Promise<void> {
  if (document.querySelector(`script[data-amika="${src}"]`)) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const s = document.createElement('script'); s.src = src; s.async = false; s.dataset.amika = src
    s.onload = () => resolve(); s.onerror = () => reject(new Error('Could not load ' + src.split('/').pop()))
    document.head.appendChild(s)
  })
}

export function useAmika() {
  const [status, setStatus] = useState<AmikaStatus | null>(null)
  useEffect(() => {
    let alive = true, repaired = false, t: number | undefined
    const tick = async () => {
      let s = await api()?.('status').catch(() => null)
      if (!alive) return
      // Her model is here but an app update added a player library: fetch just that, once.
      if (s?.needsLibs && !s.downloading && !s.error && !repaired) { repaired = true; await api()?.('repair').catch(() => null); s = await api()?.('status').catch(() => null); if (!alive) return }
      setStatus(s || null)
      if (s?.downloading) t = window.setTimeout(tick, 1000)
    }
    void tick()
    const again = () => { void tick() }
    window.addEventListener('amika:changed', again)
    return () => { alive = false; window.clearTimeout(t); window.removeEventListener('amika:changed', again) }
  }, [])
  return status
}

function readJson(url: string): Promise<any> {
  // file:// URLs: XHR works in the app where fetch may not.
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest(); x.open('GET', url); x.responseType = 'json'
    x.onload = () => (x.response ? resolve(x.response) : reject(new Error('Her model settings could not be read')))
    x.onerror = () => reject(new Error('Her model settings could not be read')); x.send()
  })
}

function readBlob(url: string): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest(); x.open('GET', url); x.responseType = 'blob'
    x.onload = () => (x.response ? resolve(x.response) : reject(new Error('Her picture could not be read')))
    x.onerror = () => reject(new Error('Her picture could not be read')); x.send()
  })
}

/**
 * Her texture ships at 8192 x 8192 (18 MB). Decoding and uploading it in one frame held the window for about
 * 2 s right after start. She is drawn about 280 px tall, so a 2048 copy per screen pixel ratio is plenty:
 * it is decoded and shrunk off the main thread (createImageBitmap), and only that small copy is uploaded.
 * The size is a power of two, so it keeps smooth scaling. Returns null to fall back to the full file.
 */
async function smallTexture(PIXI: any, url: string): Promise<any | null> {
  if (typeof createImageBitmap !== 'function') return null
  try {
    const blob = await readBlob(url)
    // The size from the PNG header (bytes 16 to 24), so the picture is decoded only once.
    const head = new DataView(await blob.slice(0, 24).arrayBuffer())
    if (head.byteLength < 24 || head.getUint32(0) !== 0x89504e47 || head.getUint32(12) !== 0x49484452) return null
    const width = head.getUint32(16), height = head.getUint32(20)
    const side = Math.min(8192, 2048 * Math.ceil(Math.min(2, window.devicePixelRatio || 1)))
    if (width <= side && height <= side) return null
    const k = side / Math.max(width, height)
    // Premultiplied, as PixiJS expects for its default alpha mode (an ImageBitmap ignores the upload flag).
    const bitmap = await createImageBitmap(blob, { resizeWidth: Math.round(width * k), resizeHeight: Math.round(height * k), resizeQuality: 'high', premultiplyAlpha: 'premultiply' })
    return PIXI.Texture.from(bitmap)
  } catch { return null }
}

/** Waits for a quiet moment after start (or 2.5 s at most), so she never competes with the first screen. */
const whenIdle = (): Promise<void> => new Promise(r => {
  const w = window as any
  if (typeof w.requestIdleCallback === 'function') w.requestIdleCallback(() => r(), { timeout: 2500 })
  else window.setTimeout(r, 600)
})

const pick = <T,>(a: T[]) => a[Math.floor(Math.random() * a.length)]
const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

/**
 * Her animated stage: she breathes, idles and follows the pointer. Click her for a tip; she
 * cheers when a job finishes, looks sad when one stops, and talks while the Home chat answers.
 */
export function AmikaStage({ status, className = '' }: { status: AmikaStatus; className?: string }) {
  const host = useRef<HTMLDivElement>(null)
  const model = useRef<any>(null)
  const [err, setErr] = useState('')
  const [line, setLine] = useState<Line | null>(null)
  const lineTimer = useRef<number>()
  const faceTimer = useRef<number>()
  const pokeIdx = useRef(0)
  const lastTalk = useRef(0)
  // She draws only while this page is on screen, and at 30 frames a second: she looks the same and the PC rests.
  const visible = useViewVisible()
  const visibleRef = useRef(visible); visibleRef.current = visible
  // Scrolled half away she would be a body without a head under the top bar, so she steps out of view until there is room.
  const stage = useRef<HTMLDivElement>(null)
  const [whole, setWhole] = useState(true)
  useEffect(() => {
    if (!stage.current || typeof IntersectionObserver !== 'function') return
    const o = new IntersectionObserver(es => { const e = es[es.length - 1]; if (e.boundingClientRect.height) setWhole(e.intersectionRect.top - e.boundingClientRect.top < e.boundingClientRect.height * 0.1) }, { threshold: [0, 0.8, 0.85, 0.9, 0.95, 1] })
    o.observe(stage.current)
    return () => o.disconnect()
  }, [])
  const appRef = useRef<any>(null)
  const clock = (on: boolean) => {
    const w = window as any, a = appRef.current
    if (!a) return
    try { if (on) { a.ticker.start(); w.PIXI.Ticker.shared.start() } else { a.ticker.stop(); w.PIXI.Ticker.shared.stop() } } catch { /* she is going away */ }
  }
  useEffect(() => { clock(visible) }, [visible])

  const play = (mood: Mood) => {
    const m = model.current
    if (!m) return
    try {
      m.motion(mood === 'idle' ? 'Idle' : mood, Math.floor(Math.random() * MOOD_MOTIONS[mood].length), 3)
      const face = MOOD_FACE[mood]
      window.clearTimeout(faceTimer.current)
      if (face) {
        m.expression(face)
        faceTimer.current = window.setTimeout(() => { try { m.internalModel?.motionManager?.expressionManager?.resetExpression?.() } catch {} }, 4000)
      }
    } catch {}
  }

  const say = (l: Line) => {
    setLine(l); play(l.mood)
    window.clearTimeout(lineTimer.current)
    lineTimer.current = window.setTimeout(() => setLine(null), l.action ? 12000 : 7000)
  }

  const poke = () => { const l = POKE_LINES[pokeIdx.current % POKE_LINES.length]; pokeIdx.current++; say(l) }

  // Job news: compare each job's state with the last one she saw.
  const { jobs, ready } = useJobs()
  const seen = useRef(new Map<string, string>())
  const first = useRef(true)
  useEffect(() => {
    if (!ready) return
    const news = jobNews(seen.current, jobs, first.current)
    first.current = false
    if (news) say(news)
  }, [jobs, ready])

  // She talks while the Home chat is answering, unless she is in the middle of a line.
  useEffect(() => {
    const on = (cc() as any).onBrainStream as undefined | ((cb: (ev: { type: string }) => void) => () => void)
    if (!on) return
    return on(ev => {
      if (ev.type !== 'delta' || reducedMotion()) return
      const now = Date.now()
      if (now - lastTalk.current < 2200) return
      lastTalk.current = now
      play('talk')
    })
  }, [])

  useEffect(() => () => { window.clearTimeout(lineTimer.current); window.clearTimeout(faceTimer.current) }, [])

  useEffect(() => {
    const el = host.current
    if (!el || !status.model) return
    let app: any = null, gone = false, sized: ResizeObserver | null = null
    const onMove = (e: PointerEvent) => { const m = app?.stage?.children?.[0]; if (m?.focus) { const r = el.getBoundingClientRect(); m.focus(e.clientX - r.left, e.clientY - r.top) } }
    ;(async () => {
      try {
        await whenIdle()
        if (gone) return
        for (const v of status.vendor) await loadScript(fileUrl(v))
        const w = window as any
        if (gone) return
        // Without the frame clock the model never updates, so she would never be drawn.
        w.PIXI.live2d.Live2DModel.registerTicker?.(w.PIXI.Ticker)
        // PixiJS 6 drops to its canvas renderer when Chromium flags a "performance caveat",
        // and Live2D draws only with WebGL, so she came out blank. Accept WebGL as it is.
        if (w.PIXI.settings) w.PIXI.settings.FAIL_IF_MAJOR_PERFORMANCE_CAVEAT = false
        const sharp = () => Math.min(2, window.devicePixelRatio || 1)
        app = new w.PIXI.Application({ backgroundAlpha: 0, antialias: true, autoDensity: true, resolution: sharp(), width: el.clientWidth || 1, height: el.clientHeight || 1 })
        if (app.renderer.type !== w.PIXI.RENDERER_TYPE.WEBGL) throw new Error('this PC did not give her a WebGL drawing surface')
        el.appendChild(app.view)
        const url = fileUrl(status.model!)
        // Her own settings plus the mood groups; if they cannot be read, load her as she ships.
        const settings = await readJson(url).then(j => ({ ...withMoodMotions(j), url })).catch(() => url)
        // Small copies of her textures, made off the main thread; the player gets them in place of the full files.
        const textures: string[] = typeof settings === 'string' ? [] : (settings.FileReferences?.Textures || []).map((t: string) => String(t).replace(/\\/g, '/'))
        const small = await Promise.all(textures.map(t => smallTexture(w.PIXI, new URL(t, url).href)))
        if (gone) { small.forEach(s => s?.destroy(true)); return }
        const fromURL = w.PIXI.Texture.fromURL
        w.PIXI.Texture.fromURL = (u: string, o: unknown) => {
          const i = textures.findIndex(t => decodeURIComponent(String(u)).replace(/\\/g, '/').endsWith('/' + t))
          return i >= 0 && small[i] ? Promise.resolve(small[i]) : fromURL.call(w.PIXI.Texture, u, o)
        }
        let m: any
        try { m = await w.PIXI.live2d.Live2DModel.from(settings, { autoInteract: false }) }
        finally { w.PIXI.Texture.fromURL = fromURL }
        if (gone) { m.destroy(); return }
        m.anchor.set(0.5, 0.5)
        // Head to thigh, with room above her hair for the livelier moves. While another page is open her stage measures 0:
        // keep the last size then, or she would come back as an empty canvas.
        const fit = () => {
          const { clientWidth: wide, clientHeight: high } = el
          if (!wide || !high) return
          const s = (high * 1.84) / m.internalModel.originalHeight
          m.scale.set(s, s); m.x = wide / 2; m.y = high * 0.875
          app.renderer.resolution = sharp()
          app.renderer.resize(wide, high)
        }
        fit(); app.stage.addChild(m)
        model.current = m
        appRef.current = app
        app.ticker.maxFPS = 30; w.PIXI.Ticker.shared.maxFPS = 30
        clock(visibleRef.current)
        // Also runs when Home comes back into view, and when the window moves to a sharper screen.
        sized = new ResizeObserver(fit); sized.observe(el)
        window.addEventListener('resize', fit)
        window.addEventListener('pointermove', onMove)
        ;(app as any)._fit = fit
      } catch (e) { setErr(String((e as Error).message || e)) }
    })()
    return () => { gone = true; sized?.disconnect(); model.current = null; appRef.current = null; window.removeEventListener('pointermove', onMove); if (app) { window.removeEventListener('resize', (app as any)._fit); app.destroy(true, { children: true }) } }
  }, [status.model, status.vendor.join('|')])

  return (
    <div ref={stage} className={`relative transition-opacity duration-150 motion-reduce:transition-none ${whole ? '' : 'pointer-events-none opacity-0'} ${className}`} data-amika-stage data-whole={whole}>
      <div ref={host} className="absolute inset-0" aria-hidden="true" />
      {!err && <button type="button" className="amika-hit absolute left-1/4 right-1/4 top-[12%] bottom-0 rounded-[40%] cursor-pointer" aria-label="Amika. Click for a tip" onClick={poke} data-amika-poke />}
      <div className="absolute right-[82%] top-0 w-72" role="status" aria-live="polite">
        {line && (
          <div className="amika-bubble card p-4 pr-10 text-body text-ink relative" data-amika-line>
            <p>{line.text}</p>
            {line.action && <a href={line.action.href} className="btn btn-sm btn-ghost mt-2 -ml-2" onClick={() => setLine(null)}>{line.action.label}</a>}
            <button type="button" className="absolute top-2 right-2 grid size-6 place-items-center rounded text-faint hover:text-ink" title="Close" aria-label="Close" onClick={() => setLine(null)}><X size={14} aria-hidden="true" /></button>
          </div>
        )}
      </div>
      {err && <p className="absolute inset-x-0 bottom-2 text-center text-caption text-faint">Amika could not load: {err}</p>}
    </div>
  )
}

const HIDE_AMIKA = 'ls.home.amikaHidden'
/** Home, low on the page: one line that offers her. The licence and the download open under it. */
export function AmikaOffer({ status }: { status: AmikaStatus }) {
  const [open, setOpen] = useState(!!status.downloading)
  const [hidden, setHidden] = useState(() => { try { return localStorage.getItem(HIDE_AMIKA) === '1' } catch { return false } })
  if (hidden) return null
  if (open || status.error) return <AmikaGet status={status} />
  return (
    <div className="card px-4 py-2 flex items-center gap-3 flex-wrap" data-amika-offer>
      <p className="flex-1 min-w-[200px] text-body text-dim"><span className="font-medium text-ink">Want company?</span> Amika is an animated helper who can stand on this page.</p>
      <button type="button" className="btn btn-sm" onClick={() => setOpen(true)}>Meet Amika</button>
      <button type="button" className="btn btn-ghost btn-sm btn-icon" title="Hide this" aria-label="Hide this" onClick={() => { try { localStorage.setItem(HIDE_AMIKA, '1') } catch { /* private mode */ } setHidden(true) }}><X size={14} aria-hidden="true" /></button>
    </div>
  )
}

/** Get her: her licence in short, a box the owner ticks, then about 88 MB from MekaHime's own page. */
export function AmikaGet({ status, onDone }: { status: AmikaStatus | null; onDone?: () => void }) {
  const [ok, setOk] = useState(false)
  const [msg, setMsg] = useState('')
  const d = status?.downloading
  const start = async () => {
    setMsg('')
    const r = await api()?.('download', { accepted: ok })
    if (!r?.ok) setMsg(r?.error || 'It did not start.')
    window.dispatchEvent(new Event('amika:changed'))
    onDone?.()
  }
  return (
    <div className="card p-4 flex flex-col gap-2 text-body" data-amika-get>
      <h2 className="text-section font-semibold text-ink">Meet Amika</h2>
      <p className="text-dim">An animated helper who stands beside the bar at the top of this page. Made by MekaHime. About 88 MB, kept on this PC only.</p>
      <p className="text-faint text-caption">Her character, art and model are MekaHime's, free for personal use only, 18+, no sharing or re-uploading her files. Credit MekaHime.AI when she appears in your posts.{' '}
        <button type="button" className="underline hover:text-ink inline-flex min-h-6 items-center gap-1" onClick={() => cc().openExternal?.(status?.licenceUrl || 'https://huggingface.co/MekaHime/MekaHime_Amika')}>Full licence <ExternalLink size={12} /></button></p>
      {d ? <p className="text-dim inline-flex items-center gap-2"><Loader2 size={14} className="animate-spin" />Getting her: {d.done} of {d.total || '...'} files</p> : <>
        <label className="flex items-start gap-2 text-dim"><input type="checkbox" checked={ok} onChange={e => setOk(e.target.checked)} className="mt-0.5" data-amika-accept />I am 18 or older and accept MekaHime's personal-use licence.</label>
        <button type="button" className="btn btn-sm btn-accent self-start" disabled={!ok} onClick={start} data-amika-download><Download size={14} />Get Amika</button>
      </>}
      {(msg || status?.error) && <p className="text-bad text-caption">{msg || status?.error}</p>}
    </div>
  )
}
