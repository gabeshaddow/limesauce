// One clip, playing the way its export will look. The real video plays unseen and every frame is painted on a
// canvas from the same lists the export gets (lib/clipDraw.ts): the frame on the face, the blur, the words, the
// headline, the pauses jumped over. If this window cannot play the video, the engine makes a small copy instead.
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { fileUrl } from '../lib/fileUrl'
import { fontName, paintItems, paintView, skipTo, toPlay, toSource } from '../lib/clipDraw'
import { clipperApi as api, type Clip, type ClipEdit, type ClipProject, type ClipScene } from '../lib/clipper'

const fonts = new Map<string, Promise<unknown>>()
/** The caption fonts of a drawing, read once from the files the export uses. */
function loadFonts(sc: ClipScene): Promise<unknown> {
  return Promise.all(sc.draw.fonts.map(f => {
    const key = f.family + '|' + f.file
    if (!fonts.has(key) && sc.fontsDir) {
      const face = new FontFace(fontName(f.family), `url("${fileUrl(sc.fontsDir + '/' + f.file)}")`)
      fonts.set(key, face.load().then(x => { document.fonts.add(x) }).catch(() => { fonts.delete(key) }))
    }
    return fonts.get(key)
  }))
}

/** What the engine will draw for a clip, fetched again when anything about it changes. trying = an edit that is not saved yet. */
export function useScene(project: ClipProject, clip: Clip, trying: Partial<ClipEdit> | null = null): ClipScene | null {
  const [got, setGot] = useState<{ id: string; scene: ClipScene } | null>(null)
  const busy = useRef(false), next = useRef<(() => void) | null>(null)
  const key = JSON.stringify([project.id, clip.id, clip.start, clip.end, clip.edit, clip.text, trying])
  useEffect(() => {
    let live = true
    const ask = () => {
      busy.current = true
      void api('scene', project.id, clip.id, trying).then((r: ClipScene) => { if (live && r?.ok) return loadFonts(r).then(() => { if (live) setGot({ id: clip.id, scene: r }) }) })
        .finally(() => { busy.current = false; const n = next.current; next.current = null; n?.() })
    }
    // while something is dragged only the newest change is worth asking about
    if (busy.current) next.current = ask; else ask()
    return () => { live = false }
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  return got && got.id === clip.id ? got.scene : null // never the drawing of the clip that was open before
}

/** The like, talk and share buttons a phone app lays over a video, so nothing important ends up under them. */
function PhoneButtons() {
  const dot = 'grid h-[5.2cqw] w-[5.2cqw] min-h-3 min-w-3 place-items-center rounded-full bg-white/85'
  return (
    <div className="pointer-events-none absolute inset-0 [container-type:inline-size]" aria-hidden="true" data-phone-buttons>
      <div className="absolute inset-x-0 bottom-0 h-[25%] bg-gradient-to-t from-black/70 to-transparent" />
      <div className="absolute bottom-[24%] right-[3%] flex w-[10%] flex-col items-center gap-[7cqw]">
        {['M12 21s-8-5-8-11a4.5 4.5 0 0 1 8-3 4.5 4.5 0 0 1 8 3c0 6-8 11-8 11z', 'M4 5h16v11H11l-5 4v-4H4z', 'M13 5l8 7-8 7v-4c-5 0-8 1-10 4 1-6 4-10 10-10z'].map(d => (
          <svg key={d} viewBox="0 0 24 24" className="w-full fill-white/90"><path d={d} /></svg>
        ))}
      </div>
      <div className="absolute bottom-[13%] left-[5%] w-[60%] space-y-[2cqw]">
        <div className="h-[3cqw] w-1/2 rounded-full bg-white/90" /><div className="h-[2.4cqw] rounded-full bg-white/60" /><div className="h-[2.4cqw] w-3/4 rounded-full bg-white/60" />
      </div>
      <div className="absolute inset-x-[6%] bottom-[2.5%] flex justify-between">{[0, 1, 2, 3, 4].map(i => <span key={i} className={dot} />)}</div>
    </div>
  )
}

export interface StageHandle { seek(t: number): void; time(): number }
export function ClipStage({ project, clip, scene, playing, muted = true, buttons = false, loop = true, className = '', onTime, onEnd, handle }: {
  project: ClipProject; clip: Clip; scene: ClipScene | null; playing: boolean; muted?: boolean; buttons?: boolean; loop?: boolean; className?: string
  /** Seconds into the clip as it is in the long video, pauses included. */
  onTime?(t: number): void; onEnd?(): void; handle?: React.MutableRefObject<StageHandle | null>
}) {
  const canvas = useRef<HTMLCanvasElement>(null), video = useRef<HTMLVideoElement>(null), at = useRef(-1)
  const poster = useRef<HTMLImageElement | null>(null)
  const [wanted, setWanted] = useState(false), [bad, setBad] = useState(false), [copy, setCopy] = useState(''), [fail, setFail] = useState('')
  const now = useRef({ scene, onTime, onEnd, loop }); now.current = { scene, onTime, onEnd, loop }
  const src = useMemo(() => fileUrl(project.file), [project.file])
  useEffect(() => { if (playing) setWanted(true) }, [playing])

  const draw = useRef(() => {})
  draw.current = () => {
    const c = canvas.current, sc = now.current.scene, v = video.current, box = c?.getBoundingClientRect()
    if (!c || !sc || !box?.width) return
    const w = Math.min(sc.w, Math.round(box.width * Math.min(2, window.devicePixelRatio || 1))), h = Math.round((w * sc.h) / sc.w)
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h }
    const g = c.getContext('2d')!
    const live = v && at.current >= 0 && v.readyState >= 2, img = poster.current
    if (!live && !img) return
    g.setTransform(w / sc.w, 0, 0, w / sc.w, 0, 0)
    g.imageSmoothingQuality = 'high'
    let t = live ? v.currentTime - sc.start : sc.still
    paintView(g, live ? v : img!, sc.view, t, sc.w, sc.h, live ? 1 : img!.naturalWidth / sc.srcW, sc.wipe)
    let p = toPlay(t, sc.keep)
    if (!live) {
      // a still always shows its words: the ones being said, or the nearest ones
      const words = sc.draw.items.filter(i => i.l < 5 && i.k === 't')
      if (words.length && !words.some(i => p >= i.s + 0.15 && p < i.e)) p = words.reduce((a, b) => (Math.abs(b.s - p) < Math.abs(a.s - p) ? b : a)).e - 0.02
    }
    paintItems(g, sc.draw, p)
  }

  // the still
  useEffect(() => {
    if (!clip.poster) return
    const img = new Image()
    let live = true
    img.onload = () => { if (live) { poster.current = img; draw.current() } }
    img.src = fileUrl(clip.poster)
    return () => { live = false }
  }, [clip.poster])
  useEffect(() => { draw.current() }, [scene])
  useEffect(() => {
    const c = canvas.current; if (!c) return
    const ro = new ResizeObserver(() => draw.current()); ro.observe(c)
    return () => ro.disconnect()
  }, [])

  // playing: every painted frame of the video becomes a painted frame of the clip
  useEffect(() => {
    const v = video.current, sc = now.current.scene
    if (!v || !sc || bad) return
    if (!playing) { v.pause(); return }
    let on = true, raf = 0
    const begin = () => { if (!on) return; const s = now.current.scene!; if (at.current < 0 || v.currentTime < s.start - 0.05 || v.currentTime > s.end - 0.05) v.currentTime = s.start + toSource(0, s.keep); at.current = 0; void v.play().catch(() => {}) }
    if (v.readyState >= 1) begin(); else v.addEventListener('loadedmetadata', begin, { once: true })
    const tick = () => {
      if (!on) return
      const s = now.current.scene
      if (s && at.current >= 0 && !v.seeking) {
        const t = v.currentTime - s.start, over = toPlay(t, s.keep) >= s.duration - 0.03 || t >= s.end - s.start, jump = skipTo(t, s.keep)
        if (over) { v.currentTime = s.start + toSource(0, s.keep); if (!now.current.loop) { v.pause(); on = false; now.current.onEnd?.() } }
        else if (jump != null) v.currentTime = s.start + jump
        else { draw.current(); now.current.onTime?.(t) }
      }
      if (on) raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => { on = false; cancelAnimationFrame(raf); v.removeEventListener('loadedmetadata', begin); v.pause() }
  }, [playing, wanted, bad, !!scene]) // eslint-disable-line react-hooks/exhaustive-deps

  if (handle) handle.current = {
    seek(t) {
      setWanted(true)
      const v = video.current, s = now.current.scene
      if (!v || !s) return
      const go = () => { at.current = 0; v.addEventListener('seeked', () => { draw.current(); now.current.onTime?.(v.currentTime - s.start) }, { once: true }); v.currentTime = s.start + Math.max(0, Math.min(s.end - s.start - 0.05, t)) }
      if (v.readyState >= 1) go(); else v.addEventListener('loadedmetadata', go, { once: true })
    },
    time: () => (video.current && now.current.scene && at.current >= 0 ? video.current.currentTime - now.current.scene.start : 0),
  }

  // a video this window cannot play: the engine makes a small copy of the finished clip
  const look = JSON.stringify([clip.start, clip.end, clip.edit, clip.text])
  useEffect(() => { setCopy(''); setFail('') }, [look])
  useEffect(() => {
    if (!bad || !playing || copy) return
    let live = true
    setFail('')
    void api('preview', project.id, clip.id).then((r: { ok: boolean; file?: string; superseded?: boolean; error?: string }) => { if (!live || r?.superseded) return; if (r?.ok && r.file) setCopy(r.file); else setFail('This clip cannot play here. You can still save it.') })
    return () => { live = false }
  }, [bad, playing, copy, project.id, clip.id])

  return (
    <div className={'relative overflow-hidden bg-black ' + className} style={{ aspectRatio: scene ? `${scene.w} / ${scene.h}` : '9 / 16' }} data-clip-stage={playing ? 'playing' : 'still'}>
      <canvas ref={canvas} className="absolute inset-0 h-full w-full" role="img" aria-label={'The clip ' + clip.title} />
      <video ref={video} src={wanted && !bad ? src : undefined} preload="auto" muted={muted} playsInline className="pointer-events-none absolute left-0 top-0 h-px w-px opacity-0" aria-hidden="true" tabIndex={-1} onError={() => { if (wanted) setBad(true) }} />
      {bad && playing && (copy ? <video src={fileUrl(copy)} autoPlay muted={muted} loop={loop} playsInline className="absolute inset-0 h-full w-full" aria-label={'The clip ' + clip.title} />
        : <span className="absolute inset-x-2 bottom-2 rounded bg-black/70 px-2 py-1 text-center text-caption text-white" role="status">{fail || 'Getting this clip ready'}</span>)}
      {buttons && <PhoneButtons />}
    </div>
  )
}
