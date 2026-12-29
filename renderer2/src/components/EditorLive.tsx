// Editor monitor. Every settled picture here comes from the export's own ffmpeg graph (editor-graph.cjs):
//   paused or scrubbing: the file itself seeks at once (a plain <video>, so dragging is smooth), then one
//   exact frame at the playhead replaces it (cc:editor:frame: every lane, text and captions drawn in);
//   playing (Space, L, the play button): a preview window rendered from the playhead (cc:editor:preview, the
//   same graph, small and fast), played with sound and chained window to window; J steps back on frames.
// Requests are coalesced: while one frame renders, only the newest playhead is asked for next. Nothing
// here runs while the page is idle: the only timers are the play loop and the J step, both while playing.
import React, { useEffect, useRef, useState } from 'react'
import { useVisibleEffect } from '../lib/visibility'
import { ChevronLeft, ChevronRight, Pause, Play, SkipBack, SkipForward } from 'lucide-react'
import { cc, type EditorProject } from '../lib/api'
import { fileUrl } from '../lib/fileUrl'
import { recordLatency } from '../lib/livePreview'
import { fontFamily } from '../lib/liveCaptions'
import { fmtTc, isStill, itemLen, projectLength, snapFrame, speedOf } from '../lib/editorTimeline'
import { monitorSize, wrapText } from '../lib/editorView'

const api = () => cc() as any
const WINDOW = 8

// The quick picture under the exact frame: the clip on the Video lane at the playhead, at its own moment,
// with a CSS stand-in for its colour change. It is only ever on screen for the moment before the exact frame.
const cssGrade = (g: any): string => {
  if (!g) return ''
  const parts: string[] = []
  const b = Number(g.brightness), c = Number(g.contrast), s = Number(g.saturation)
  if (Number.isFinite(b) && b !== 0) parts.push(`brightness(${1 + b})`)
  if (Number.isFinite(c) && c !== 1) parts.push(`contrast(${c})`)
  if (Number.isFinite(s) && s !== 1) parts.push(`saturate(${s})`)
  return parts.join(' ')
}
const liveTarget = (p: EditorProject, tt: number): { src: string; pos: number; grade: string } | null => {
  const v1 = (p.items || []).find(it => it.track === 'v1' && it.start <= tt && tt < it.start + itemLen(it))
  if (!v1 || !v1.source) return null
  const pos = v1.inSec + (tt - v1.start) * speedOf(v1)
  if (!Number.isFinite(pos) || pos < 0) return null
  return { src: v1.source, pos, grade: cssGrade((v1 as any).grade) }
}

export function EditorLive({ project, t, shuttle, onSeek, onShuttle, pickedText = null, onPickText, onMoveText }: {
  project: EditorProject; t: number; shuttle: number; onSeek: (t: number) => void; onShuttle: (s: number) => void
  pickedText?: string | null; onPickText?: (id: string) => void; onMoveText?: (id: string, x: number, y: number) => void
}) {
  // A text dragged on the picture: where it is now, until the exact frame shows it there.
  const [drag, setDrag] = useState<{ id: string; x: number; y: number } | null>(null)
  const [frame, setFrame] = useState<{ url: string; ms: number; t: number } | null>(null)
  const [err, setErr] = useState('')
  const [win, setWin] = useState<{ url: string; start: number; seconds: number } | null>(null)
  const [busy, setBusy] = useState('')
  const vref = useRef<HTMLVideoElement>(null)
  const lvref = useRef<HTMLVideoElement>(null) // the quick picture (the file itself, seeking)
  const liveSrcRef = useRef<string | null>(null)
  const [liveStill, setLiveStill] = useState<{ url: string; grade: string } | null>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const [stage, setStage] = useState({ w: 0, h: 0 })
  const [capStyle, setCapStyle] = useState<any>(null)
  const capSig = JSON.stringify(project.captions || null)
  const projRef = useRef(project); projRef.current = project
  const tRef = useRef(t); tRef.current = t
  const total = projectLength(project)
  const fps = project.fps || 30
  // Right at the end there is no picture any more, so the last one stays on screen instead of black.
  const shown = total > 0 ? Math.max(0, Math.min(t, snapFrame(total - 1 / fps, fps))) : t
  const sig = JSON.stringify([project.items, project.texts, project.captions, project.width, project.height, project.fps])
  const box = monitorSize(stage.w, stage.h, project.width, project.height)

  // Exact frame (coalesced): one request in flight, the newest playhead goes next.
  const inflight = useRef(false); const want = useRef<{ t: number; sig: string } | null>(null)
  const pump = async () => {
    if (inflight.current || !want.current) return
    const job = want.current; want.current = null; inflight.current = true
    const t0 = performance.now()
    const r = await api().editorFrame?.(projRef.current, job.t, 540).catch((e: any) => ({ ok: false, error: String(e?.message || e) }))
    inflight.current = false
    if (!r) setErr('Restart LimeSauce once to load the editor monitor.')
    else if (!r.ok) setErr(r.error || 'The frame did not render.')
    else { setErr(''); const ms = performance.now() - t0; recordLatency('editorScrubFrame', ms); setFrame({ url: r.dataUrl, ms, t: r.t }) }
    pump()
  }
  useEffect(() => {
    if (shuttle > 0 || !project.items.length) return
    want.current = { t: shown, sig }; pump()
  }, [t, sig, shuttle]) // eslint-disable-line react-hooks/exhaustive-deps

  // The quick picture: the file seeks to the playhead at once. Same clip, just a seek; crossing into
  // another clip loads that file. The exact frame takes over the moment it is ready.
  useEffect(() => {
    const v = lvref.current
    if (!v || shuttle > 0) { if (shuttle > 0) liveSrcRef.current = null; return }
    const lt = liveTarget(projRef.current, shown)
    // A picture has no moment to seek to: it is drawn as it is, under the same exact frame.
    const still = !!lt && isStill(lt.src)
    setLiveStill(still ? { url: fileUrl(lt!.src), grade: lt!.grade } : null)
    if (!lt || still) { liveSrcRef.current = null; v.removeAttribute('src'); v.load(); return }
    if (liveSrcRef.current !== lt.src) { liveSrcRef.current = lt.src; v.src = fileUrl(lt.src); v.load() }
    v.style.filter = lt.grade || 'none'
    const apply = () => { try { v.currentTime = Math.max(0, Math.min(lt.pos, (v.duration || lt.pos + 1) - 0.01)) } catch { /* not ready yet */ } }
    if (v.readyState >= 1) apply()
    else v.addEventListener('loadedmetadata', apply, { once: true })
  }, [t, sig, shuttle]) // eslint-disable-line react-hooks/exhaustive-deps

  // The stage's size, so the monitor fills what room there is and keeps the project's shape.
  useEffect(() => {
    const el = stageRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => setStage({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el)
    setStage({ w: el.clientWidth, h: el.clientHeight })
    return () => ro.disconnect()
  }, [])

  // The caption look for the quick picture (the same style the export burns in).
  useEffect(() => {
    const c = projRef.current.captions
    if (!c || !c.enabled || !(c.words || []).length) { setCapStyle(null); return }
    let dead = false
    api().editorCaptionStyle?.(projRef.current).then((r: any) => { if (!dead) setCapStyle(r && r.enabled ? r : null) }).catch(() => { if (!dead) setCapStyle(null) })
    return () => { dead = true }
  }, [capSig]) // eslint-disable-line react-hooks/exhaustive-deps

  // Playback through preview windows of the same graph.
  const playStart = useRef(0); const nextWin = useRef<Promise<any> | null>(null)
  const renderWin = (start: number) => api().editorPreview?.(projRef.current, start, WINDOW, 540)
  useEffect(() => {
    if (shuttle <= 0) { setWin(null); setBusy(''); nextWin.current = null; return }
    let dead = false
    const start = tRef.current >= total - 0.05 ? 0 : tRef.current
    playStart.current = performance.now()
    setBusy('Getting the preview ready')
    renderWin(start)?.then((r: any) => {
      if (dead) return
      if (!r?.ok) { if (!r?.cancelled) setErr(r?.error || 'The preview did not render.'); onShuttle(0); return }
      setWin({ url: fileUrl(r.path), start: r.start, seconds: r.seconds })
    })
    return () => { dead = true }
  }, [shuttle > 0, sig]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const v = vref.current; if (v) v.playbackRate = Math.max(1, shuttle) }, [shuttle, win])
  const onPlaying = () => { if (playStart.current) { recordLatency('editorPreviewStart', performance.now() - playStart.current); playStart.current = 0 } setBusy('') }
  // While it plays, the playhead follows the video every screen frame (not four times a second), and the
  // next window is asked for three seconds before this one ends.
  const winRef = useRef(win); winRef.current = win
  useEffect(() => {
    if (!(shuttle > 0) || !win) return
    let raf = 0
    const tick = () => {
      const v = vref.current, w = winRef.current
      if (v && w && !v.paused) {
        onSeek(Math.min(total, w.start + v.currentTime))
        const end = w.start + w.seconds
        if (!nextWin.current && end < total - 0.05 && w.seconds - v.currentTime < 3) nextWin.current = renderWin(end)
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [shuttle > 0, win]) // eslint-disable-line react-hooks/exhaustive-deps
  const onEnded = async () => {
    const end = win ? win.start + win.seconds : total
    if (end >= total - 0.05 || !nextWin.current) { onSeek(snapFrame(Math.min(total, end), fps)); onShuttle(0); return }
    const r = await nextWin.current; nextWin.current = null
    if (r?.ok) setWin({ url: fileUrl(r.path), start: r.start, seconds: r.seconds }); else onShuttle(0)
  }
  useEffect(() => { const v = vref.current; if (v && win) { v.play().catch(() => {}) } }, [win])
  // J: step backwards on exact frames.
  useVisibleEffect(() => {
    if (shuttle >= 0) return
    const id = setInterval(() => { const n = Math.max(0, tRef.current - 0.1 * Math.abs(shuttle)); onSeek(n); if (n <= 0) onShuttle(0) }, 100)
    return () => clearInterval(id)
  }, [shuttle]) // eslint-disable-line react-hooks/exhaustive-deps

  const grabText = (e: React.PointerEvent, tx: { id: string; x: number; y: number }) => {
    if (e.button !== 0) return
    e.preventDefault(); onShuttle(0); onPickText?.(tx.id)
    const x0 = e.clientX, y0 = e.clientY; let at: { id: string; x: number; y: number } | null = null
    const pull = (v: number) => (Math.abs(v - 0.5) < 0.02 ? 0.5 : Math.round(Math.max(0.05, Math.min(0.95, v)) * 100) / 100)
    const move = (ev: PointerEvent) => {
      if (!at && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 4) return
      at = { id: tx.id, x: pull(tx.x + (ev.clientX - x0) / Math.max(1, box.width)), y: pull(tx.y + (ev.clientY - y0) / Math.max(1, box.height)) }
      setDrag(at)
    }
    const up = () => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up)
      setDrag(null); if (at) onMoveText?.(at.id, at.x, at.y)
    }
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up)
  }
  const playing = shuttle > 0 && !!win
  const frameFresh = !playing && !!frame && Math.abs(frame.t - shown) < 1 / Math.max(1, fps)
  const quick = (shuttle <= 0 && (!frameFresh || !!drag)) || (shuttle > 0 && !win)
  const label = playing ? `Playing${shuttle > 1 ? ` at ${shuttle}x` : ''}` : shuttle < 0 ? `Going back${shuttle < -1 ? ` at ${-shuttle}x` : ''}` : busy ? busy : frameFresh ? 'Exact frame, as it will export' : project.items.length ? 'Quick picture' : ''
  const step = (d: number) => { onShuttle(0); onSeek(snapFrame(Math.max(0, Math.min(total, t + d / fps)), fps)) }
  return (
    <div className="flex h-full min-h-0 flex-col gap-2" data-testid="editor-live">
      <div ref={stageRef} className="grid min-h-0 flex-1 place-items-center overflow-hidden">
        <div className="relative overflow-hidden rounded-lg bg-black" style={{ width: box.width, height: box.height }} data-testid="editor-monitor">
          {!playing && <video ref={lvref} muted playsInline preload="auto" className="absolute inset-0 h-full w-full object-contain" style={{ opacity: (shuttle > 0 ? (win ? 0 : 1) : (frameFresh && !drag ? 0 : 1)), transition: 'opacity 120ms linear' }} data-testid="editor-live-preview" />}
          {!playing && liveStill && <img src={liveStill.url} alt="" draggable={false} className="absolute inset-0 h-full w-full object-contain" style={{ filter: liveStill.grade || 'none' }} data-testid="editor-live-still" />}
          {quick && (project.texts || []).filter(tx => t >= tx.startSec && t < tx.endSec).map(tx => (drag?.id === tx.id ? { ...tx, ...drag } : tx)).map(tx => (
            <div key={tx.id} className="pointer-events-none absolute select-none font-bold" style={{ left: `${tx.x * 100}%`, top: `${tx.y * 100}%`, transform: 'translate(-50%, -50%)', fontSize: `${Math.max(1, tx.size * Math.min(box.width, box.height))}px`, color: tx.color, background: tx.box ? 'rgba(0,0,0,0.55)' : 'transparent', padding: tx.box ? '0.06em 0.2em' : 0, fontFamily: 'Montserrat, system-ui, "Segoe UI", sans-serif', whiteSpace: 'pre', textAlign: 'center', lineHeight: 1.05 }} data-testid="editor-live-text">{wrapText(tx.text, project.width, project.height, tx.size)}</div>
          ))}
          {quick && capStyle && capStyle.enabled && (() => {
            const words = (project.captions?.words || []).filter(w => t >= w.s && t < w.e).map(w => w.w)
            if (!words.length) return null
            // The export sizes captions by the frame's height; the monitor is a smaller copy of the frame.
            const sizePx = Math.max(1, (capStyle.size || 0.055) * box.height / 1.6)
            return (
              <div className="pointer-events-none absolute left-1/2 select-none text-center font-extrabold uppercase" style={{ top: `${capStyle.positionPct || 78}%`, transform: 'translate(-50%, -50%)', fontSize: `${sizePx}px`, color: capStyle.color || '#FFFFFF', fontFamily: `'${fontFamily(capStyle.font)}', Impact, system-ui, sans-serif`, WebkitTextStroke: capStyle.strokeColor ? `${Math.max(0.5, (capStyle.stroke || 0) * 0.4)}px ${capStyle.strokeColor}` : undefined, lineHeight: 1.05, whiteSpace: 'nowrap' }} data-testid="editor-live-captions">{words.join(' ')}</div>
            )
          })()}
          {!playing && frameFresh && !drag && frame && <img src={frame.url} alt="The frame at the playhead" draggable={false} className="absolute inset-0 h-full w-full object-contain" data-testid="editor-exact-frame" />}
          {shuttle > 0 && win && <video ref={vref} key={win.url} src={win.url} playsInline className="absolute inset-0 h-full w-full object-contain" onPlaying={onPlaying} onEnded={onEnded} data-testid="editor-preview-video" />}
          {/* Take hold of a text right on the picture and put it where you want it. It holds on to the middle. */}
          {drag && (drag.x === 0.5 || drag.y === 0.5) && <>{drag.x === 0.5 && <div className="pointer-events-none absolute inset-y-0 left-1/2 w-px bg-accent" />}{drag.y === 0.5 && <div className="pointer-events-none absolute inset-x-0 top-1/2 h-px bg-accent" />}</>}
          {!playing && onMoveText && (project.texts || []).filter(tx => tx.text.trim() && t >= tx.startSec && t < tx.endSec).map(tx => (drag?.id === tx.id ? { ...tx, ...drag } : tx)).map(tx => (
            <div key={'grab-' + tx.id} onPointerDown={e => grabText(e, tx)} title="Drag to move this text" data-testid="editor-grab-text"
              className={'absolute cursor-move select-none rounded border font-bold text-transparent ' + (pickedText === tx.id ? 'border-dashed border-white shadow-[0_0_0_1px_rgb(0_0_0/0.6)]' : 'border-transparent hover:border-white/60')}
              style={{ left: `${tx.x * 100}%`, top: `${tx.y * 100}%`, transform: 'translate(-50%, -50%)', fontSize: `${Math.max(1, tx.size * Math.min(box.width, box.height))}px`, padding: '0.1em 0.3em', fontFamily: 'Montserrat, system-ui, "Segoe UI", sans-serif', whiteSpace: 'pre', textAlign: 'center', lineHeight: 1.05 }}>{wrapText(tx.text, project.width, project.height, tx.size)}</div>
          ))}
          {!project.items.length && <div className="absolute inset-0 grid place-items-center px-6 text-center text-caption text-white/70">Bring in a video or a picture to see it here.</div>}
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <button className="btn btn-sm btn-ghost btn-icon" onClick={() => { onShuttle(0); onSeek(0) }} aria-label="Go to the start" title="Go to the start"><SkipBack size={14} /></button>
        <button className="btn btn-sm btn-ghost btn-icon" onClick={() => step(-1)} aria-label="One frame back" title="One frame back (Left)"><ChevronLeft size={14} /></button>
        <button className="btn btn-sm btn-icon" onClick={() => onShuttle(shuttle > 0 ? 0 : 1)} disabled={!project.items.length} aria-label={shuttle > 0 ? 'Pause' : 'Play'} title="Play or pause (Space)" data-testid="editor-play">{shuttle > 0 ? <Pause size={14} /> : <Play size={14} />}</button>
        <button className="btn btn-sm btn-ghost btn-icon" onClick={() => step(1)} aria-label="One frame forward" title="One frame forward (Right)"><ChevronRight size={14} /></button>
        <button className="btn btn-sm btn-ghost btn-icon" onClick={() => { onShuttle(0); onSeek(snapFrame(total, fps)) }} aria-label="Go to the end" title="Go to the end"><SkipForward size={14} /></button>
        <span className="ml-1 font-mono text-caption tabular-nums text-ink" data-testid="editor-timecode">{fmtTc(t, fps)}<span className="text-faint"> / {fmtTc(total, fps)}</span></span>
        <span className="ml-auto text-caption text-faint" data-testid="editor-monitor-label" role="status">{err ? <span className="text-warn">{err}</span> : label}</span>
      </div>
    </div>
  )
}
