// Live caption editor: the captionless edit plays with the exact ASS the burn uses, rendered live by libass
// in WebAssembly (JASSUB), inside the same 9:16 frame and safe zones. Fix words, emphasis, masks, lines,
// timing and the style; Save re-burns only the caption step in main (cc:captions:save) with progress and Cancel.
// Used by Clips (per clip) and Post Studio.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useVisibleEffect } from '../lib/visibility'
import { createPortal } from 'react-dom'
import JASSUB from 'jassub'
import jassubWorkerUrl from 'jassub/dist/worker/worker.js?worker&url'
import jassubWasmUrl from 'jassub/dist/wasm/jassub-worker.wasm?url'
import jassubModernWasmUrl from 'jassub/dist/wasm/jassub-worker-modern.wasm?url'
import { AlertCircle, Check, ChevronLeft, ChevronRight, Pause, Play, Redo2, RotateCcw, Save, Search, Scissors, Undo2, X, Merge, Sparkles, EyeOff, Loader2 } from 'lucide-react'
import { cc, type ViralStyle } from '../lib/api'
import { fileUrl } from '../lib/fileUrl'
import {
  ANIMATIONS, SAFE, safePosition, applyPreset, b64ToBytes, commit, countMatches, findReplace, fmtSec, fontLabel, history, isMasked, linesOf, lineOfWord, mergeWithNext,
  nudgeLine, nudgeWord, pendingChanges, redo, setStyle, setTrackField, setWordText, shownText, splitAt, toggleEmphasis, toggleMask, undo, wordAt,
  type CaptionTrack, type CaptionsJob, type CaptionsVersion, type History,
} from '../lib/liveCaptions'
import { JobProgress } from './JobProgress'
import { CssCaptionOverlay } from './CssCaptionOverlay'
import { phaseOf } from '../lib/jobProgress'
import { EmptyState, Pill } from './ui'
import { ColorField } from './fields'

const api = () => cc()
type Overlay = 'none' | 'tiktok' | 'reels' | 'shorts'
const EMPTY_ASS = '[Script Info]\nScriptType: v4.00+\nPlayResX: 1080\nPlayResY: 1920\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n'
let fontCache: Promise<{ family: string; bytes: Uint8Array; lineEm?: number | null }[]> | null = null
export function loadFonts() {
  if (!fontCache) fontCache = (api().captionsFonts?.() || Promise.resolve({ ok: false, fonts: [] })).then(r => (r.fonts || []).map(f => ({ family: f.family, lineEm: f.lineEm, bytes: b64ToBytes(f.data) })))
  return fontCache
}

/** Full-screen dialog wrapper (Clips, Post Studio), portalled to body so no page transform clips it. */
export function LiveCaptionsDialog({ video, title, onClose, onSaved }: { video: string; title?: string; onClose: () => void; onSaved?: () => void }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => { const tag = (e.target as HTMLElement | null)?.tagName; if (e.key === 'Escape' && tag !== 'INPUT' && tag !== 'SELECT') onClose() }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])
  return createPortal(
    <div className="fixed inset-0 z-[90] bg-black/70 flex items-stretch justify-center" role="dialog" aria-modal="true" aria-label={`Live captions: ${title || 'video'}`}>
      <div className="w-[min(1400px,100%)] h-full bg-surface border-x border-line shadow-2xl flex flex-col">
        <LiveCaptionsEditor video={video} title={title} onClose={onClose} onSaved={onSaved} />
      </div>
    </div>,
    document.body,
  )
}

export function LiveCaptionsEditor({ video, title, onClose, onSaved }: { video: string; title?: string; onClose?: () => void; onSaved?: () => void }) {
  const [state, setState] = useState<'loading' | 'ready' | 'needs' | 'error'>('loading')
  const [msg, setMsg] = useState('')
  const [nocap, setNocap] = useState('')
  const [h, setH] = useState<History | null>(null)
  const [saved, setSaved] = useState<CaptionTrack | null>(null)
  const [versions, setVersions] = useState<CaptionsVersion[]>([])
  const [ass, setAss] = useState('')
  const [sel, setSel] = useState(0)
  const [job, setJob] = useState<CaptionsJob | null>(null)
  const [note, setNote] = useState('')
  const [overlay, setOverlay] = useState<Overlay>('none')
  const [backfilling, setBackfilling] = useState(false)
  const [styles, setStyles] = useState<ViralStyle[]>([])
  const [fonts, setFonts] = useState<{ family: string; bytes: Uint8Array; lineEm?: number | null }[] | null>(null)
  const track = h?.present || null

  const load = useCallback(async () => {
    setState('loading')
    const r = await api().captionsOpen?.(video)
    if (!r) { setState('error'); setMsg('The live caption editor needs the app bridge.'); return }
    if (r.locked) { setState('error'); setMsg('Unlock LimeSauce to edit captions.'); return }
    if (!r.ok || !r.track) { setState(r.needsRerun ? 'needs' : 'error'); setMsg(r.error || 'Could not open the captions.'); return }
    setNocap(r.nocap || ''); setH(history(r.track)); setSaved(r.track); setVersions(r.versions || []); setAss(r.ass || ''); setState('ready')
  }, [video])
  useEffect(() => { load() }, [load])
  useEffect(() => { loadFonts().then(setFonts).catch(() => setFonts([])) }, [])
  useEffect(() => { api().viralStylesList?.().then(r => setStyles(r.styles || [])).catch(() => {}) }, [])

  // Rebuild the ASS in main (same function the burn uses) whenever the track changes.
  useEffect(() => {
    if (!track) return
    let dead = false
    const t = setTimeout(() => { api().captionsAss?.(track).then(r => { if (!dead && r.ok && r.ass) setAss(r.ass) }) }, 25)
    return () => { dead = true; clearTimeout(t) }
  }, [track])

  // Save job progress
  const jobRef = useRef<{ id: string; track: CaptionTrack } | null>(null)
  const refreshVersions = useCallback(async () => { const r = await api().captionsOpen?.(video); if (r && r.ok) setVersions(r.versions || []) }, [video])
  useEffect(() => {
    const off = api().onCaptionsChanged?.((list) => {
      const mine = jobRef.current
      if (!mine) return
      const j = list.find(x => x.id === mine.id)
      if (!j) return
      setJob(j)
      if (j.state === 'done') { jobRef.current = null; setSaved(mine.track); setNote(`Saved in ${j.seconds ?? '?'} s: ${j.changes.join(', ') || 'no changes'}.`); refreshVersions(); onSaved?.() }
      else if (j.state === 'failed') { jobRef.current = null; setNote(j.error || 'The save failed. The video was not changed.') }
      else if (j.state === 'cancelled') { jobRef.current = null; setNote('Save cancelled. The video was not changed.') }
    })
    return () => { off && off() }
  }, [refreshVersions, onSaved])
  // Fallback poll while a save runs (in case a change event is missed).
  useVisibleEffect(() => {
    if (!job || (job.state !== 'queued' && job.state !== 'running')) return
    const t = setInterval(async () => {
      const mine = jobRef.current; if (!mine) return
      const r = await api().captionsJobs?.().catch(() => null)
      const j = r?.jobs?.find(x => x.id === mine.id)
      if (!j || j.state === 'queued' || j.state === 'running') { if (j) setJob(j); return }
      setJob(j); jobRef.current = null
      if (j.state === 'done') { setSaved(mine.track); setNote(`Saved in ${j.seconds ?? '?'} s: ${j.changes.join(', ') || 'no changes'}.`); refreshVersions(); onSaved?.() }
      else setNote(j.state === 'cancelled' ? 'Save cancelled. The video was not changed.' : j.error || 'The save failed. The video was not changed.')
    }, 1000)
    return () => clearInterval(t)
  }, [job, refreshVersions, onSaved])

  const apply = useCallback((fn: (t: CaptionTrack) => CaptionTrack) => setH(cur => (cur ? commit(cur, fn(cur.present)) : cur)), [])
  const dirty = useMemo(() => (saved && track ? pendingChanges(saved, track) : []), [saved, track])
  const saving = !!job && (job.state === 'queued' || job.state === 'running')

  const save = async () => {
    if (!track || saving) return
    setNote('')
    const r = await api().captionsSave?.(video, track)
    if (!r || !r.ok || !r.jobId) { setNote(r?.error || 'Could not start the save.'); return }
    jobRef.current = { id: r.jobId, track }
    setJob({ id: r.jobId, video, state: 'queued', progress: 0, queuedAt: Date.now(), startedAt: Date.now(), finishedAt: null, error: null, seconds: null, changes: r.changes || [] })
  }
  const cancelSave = async () => { if (job) await api().captionsCancel?.(job.id) }
  const undoSave = async () => {
    const r = await api().captionsUndo?.(video)
    if (!r || !r.ok) { setNote(r?.error || 'Could not go back.'); return }
    setNote('The previous version is back.'); await load(); onSaved?.()
  }
  const backfill = async () => {
    setBackfilling(true); setNote('')
    const r = await api().captionsBackfill?.(video)
    setBackfilling(false)
    if (r && r.ok) await load(); else setMsg(r?.error || 'Re-run style once to enable live captions.')
  }

  if (state === 'loading') return <Shell title={title} onClose={onClose}><div className="p-8 text-body text-dim inline-flex items-center gap-2"><Loader2 size={14} className="spin" /> Opening the captions</div></Shell>
  if (state === 'needs' || state === 'error') return (
    <Shell title={title} onClose={onClose}>
      <EmptyState icon={<AlertCircle size={20} />} title={state === 'needs' ? 'Live captions are not ready for this video' : 'Could not open the captions'} body={msg}
        action={state === 'needs' ? <button className="btn btn-accent" disabled={backfilling} onClick={backfill}>{backfilling ? <Loader2 size={14} className="spin" /> : <RotateCcw size={14} />} {backfilling ? 'Rebuilding the captionless copy' : 'Try to rebuild from saved steps'}</button> : undefined} />
    </Shell>
  )
  if (!track || !h || !saved) return null
  return (
    <Shell title={title} onClose={onClose} right={<>
      <button className="btn" disabled={!h.past.length} onClick={() => setH(undo(h))} title="Undo (Ctrl+Z)"><Undo2 size={14} /> Undo</button>
      <button className="btn" disabled={!h.future.length} onClick={() => setH(redo(h))} title="Redo (Ctrl+Shift+Z)"><Redo2 size={14} /> Redo</button>
      <button className="btn" disabled={!dirty.length || saving} onClick={() => setH(commit(h, saved))} title="Throw away the changes since the last save">Revert</button>
      <button className="btn btn-accent" disabled={!dirty.length || saving} onClick={save}><Save size={14} /> Save captions</button>
    </>}>
      <EditorBody video={video} nocap={nocap} track={track} ass={ass} fonts={fonts} sel={sel} setSel={setSel} apply={apply} overlay={overlay} setOverlay={setOverlay}
        styles={styles} undoKeys={{ undo: () => setH(cur => cur && undo(cur)), redo: () => setH(cur => cur && redo(cur)) }}
        footer={<div className="flex flex-col gap-2">
          {saving && job && <JobProgress title="Saving captions" stage={job.state === 'queued' ? 'Waiting to start' : 'Burning the captions onto the video'} phase={phaseOf(job.state)} pct={Math.round((job.progress || 0) * 100)} startedAt={job.startedAt} onCancel={cancelSave}
            detail="Only the caption step runs again. The cut, zooms and sound stay as they are." />}
          {!saving && <p className="text-caption text-dim" role="status">{dirty.length ? `Not saved yet: ${dirty.join(', ')}.` : note || 'Everything is saved. What you see here is what the video will show.'}</p>}
          {!saving && dirty.length > 0 && note && <p className="text-caption text-faint">{note}</p>}
          {versions.length > 0 && !saving && <p className="text-caption text-faint flex items-center gap-2 flex-wrap">Earlier saves kept: {versions.length}.
            <button className="btn btn-sm" onClick={undoSave} title={`Put back the version before the last save (${(versions[versions.length - 1].changes || []).join(', ') || 'no listed changes'})`}><RotateCcw size={14} /> Undo last save</button></p>}
        </div>} />
    </Shell>
  )
}

function Shell({ title, onClose, right, children }: { title?: string; onClose?: () => void; right?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="flex flex-col h-full min-h-0">
      <header className="flex flex-wrap items-center gap-2 px-4 py-3 border-b border-line">
        <div className="flex-1 min-w-[220px]">
          <h2 className="text-heading font-semibold truncate">Live captions{title ? `: ${title}` : ''}</h2>
          <p className="text-caption text-faint">The preview uses the same subtitle file and renderer (libass) as the final video.</p>
        </div>
        {right}
        {onClose && <button className="btn btn-ghost btn-icon" onClick={onClose} aria-label="Close the caption editor" title="Close"><X size={16} /></button>}
      </header>
      <div className="flex-1 min-h-0">{children}</div>
    </div>
  )
}

export function useJassub(videoRef: React.RefObject<HTMLVideoElement | null>, ass: string, fonts: { family: string; bytes: Uint8Array; lineEm?: number | null }[] | null, src: string) {
  const inst = useRef<JASSUB | null>(null)
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading')
  const [err, setErr] = useState('')
  const assRef = useRef(ass); assRef.current = ass
  useEffect(() => {
    const v = videoRef.current
    if (!v || !fonts) return
    let dead = false
    setStatus('loading')
    // Fallback switch for checking the approximate renderer: localStorage cc-captions-renderer = css
    let forced = false; try { forced = localStorage.getItem('cc-captions-renderer') === 'css' } catch { /* no storage */ }
    if (forced) { setStatus('failed'); setErr('the approximate preview was chosen'); return }
    const timer = setTimeout(() => { if (!dead) setStatus(s => { if (s === 'loading') { setErr('it did not start within 15 s'); return 'failed' } return s }) }, 15000)
    try {
      const j = new JASSUB({ video: v, subContent: assRef.current || EMPTY_ASS, workerUrl: jassubWorkerUrl, wasmUrl: jassubWasmUrl, modernWasmUrl: jassubModernWasmUrl, fonts: fonts.map(f => f.bytes), queryFonts: false })
      inst.current = j
      j.ready.then(() => { if (!dead) { setStatus('ready'); j.renderer.setTrack(assRef.current || EMPTY_ASS); j.resize(true) } }).catch((e: unknown) => { if (!dead) { setStatus('failed'); setErr(String((e as Error)?.message || e)) } })
    } catch (e) { setStatus('failed'); setErr(String((e as Error)?.message || e)) }
    return () => { dead = true; clearTimeout(timer); const j = inst.current; inst.current = null; if (j) j.destroy().catch(() => {}) }
  }, [fonts, src, videoRef])
  useEffect(() => {
    const j = inst.current
    if (!j || status !== 'ready' || !ass) return
    Promise.resolve(j.renderer.setTrack(ass)).then(() => j.resize(true)).catch(() => {})
  }, [ass, status])
  return { status, err }
}

function EditorBody({ video, nocap, track, ass, fonts, sel, setSel, apply, overlay, setOverlay, styles, undoKeys, footer }: {
  video: string; nocap: string; track: CaptionTrack; ass: string; fonts: { family: string; bytes: Uint8Array; lineEm?: number | null }[] | null; sel: number; setSel: (n: number) => void
  apply: (fn: (t: CaptionTrack) => CaptionTrack) => void; overlay: Overlay; setOverlay: (o: Overlay) => void; styles: ViralStyle[]
  undoKeys: { undo: () => void; redo: () => void }; footer: React.ReactNode
}) {
  const vref = useRef<HTMLVideoElement | null>(null)
  const src = useMemo(() => fileUrl(nocap) + '?v=' + encodeURIComponent(video), [nocap, video])
  const { status, err } = useJassub(vref, ass, fonts, src)
  const [time, setTime] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [edit, setEdit] = useState<string | null>(null)
  useEffect(() => {
    const v = vref.current; if (!v) return
    let raf = 0
    const tick = () => { setTime(v.currentTime); if (!v.paused) raf = requestAnimationFrame(tick) }
    const onPlay = () => { setPlaying(true); raf = requestAnimationFrame(tick) }
    const onPause = () => { setPlaying(false); cancelAnimationFrame(raf); setTime(v.currentTime) }
    const onSeek = () => setTime(v.currentTime)
    v.addEventListener('play', onPlay); v.addEventListener('pause', onPause); v.addEventListener('seeked', onSeek); v.addEventListener('timeupdate', onSeek)
    return () => { cancelAnimationFrame(raf); v.removeEventListener('play', onPlay); v.removeEventListener('pause', onPause); v.removeEventListener('seeked', onSeek); v.removeEventListener('timeupdate', onSeek) }
  }, [src])
  const seek = useCallback((t: number) => { const v = vref.current; if (v) { v.currentTime = Math.max(0, Math.min(track.duration - 0.01, t)); setTime(v.currentTime) } }, [track.duration])
  const toggle = useCallback(() => { const v = vref.current; if (!v) return; if (v.paused) v.play().catch(() => {}); else v.pause() }, [])
  const pick = useCallback((i: number, go = true) => { const k = Math.max(0, Math.min(track.words.length - 1, i)); setSel(k); setEdit(null); if (go && track.words[k]) seek(track.words[k].s + 0.01) }, [track.words, seek, setSel])
  const active = wordAt(track, time)

  // keyboard: space play/pause, arrows step words, E emphasis, M mask, Ctrl+Z / Ctrl+Shift+Z
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target as HTMLElement | null)?.isContentEditable) return
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) undoKeys.redo(); else undoKeys.undo(); return }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); undoKeys.redo(); return }
      if (e.key === ' ') { e.preventDefault(); toggle() }
      else if (e.key === 'ArrowRight') { e.preventDefault(); pick(sel + 1) }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); pick(sel - 1) }
      else if (e.key.toLowerCase() === 'e' && !e.ctrlKey) apply(t => toggleEmphasis(t, sel))
      else if (e.key.toLowerCase() === 'm' && !e.ctrlKey) apply(t => toggleMask(t, sel))
      else if (e.key === 'Enter' || e.key === 'F2') { e.preventDefault(); setEdit(track.words[sel]?.w ?? '') }
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [sel, pick, toggle, apply, undoKeys, track.words])

  const lines = linesOf(track)
  const w = track.words[sel]
  const line = lineOfWord(track, sel)
  return (
    <div className="h-full min-h-0 grid overflow-y-auto lg:overflow-hidden lg:grid-cols-[minmax(320px,420px)_minmax(0,1fr)]">
      <div className="p-4 border-b lg:border-b-0 lg:border-r border-line bg-elevated/30 flex flex-col gap-3 lg:min-h-0 lg:overflow-y-auto">
        <div className="relative mx-auto w-full max-w-[380px]" style={{ aspectRatio: `${track.W} / ${track.H}` }} data-testid="caption-preview">
          <div className="absolute inset-0 bg-black rounded-lg overflow-hidden">
            <video ref={vref} src={src} playsInline preload="auto" className="absolute inset-0 w-full h-full" onClick={toggle} aria-label="Captionless edit with live captions" />
          </div>
          {overlay !== 'none' && <PlatformOverlay platform={overlay} />}
          {status === 'failed' && <CssCaptionOverlay track={track} time={time} fonts={fonts} />}
          {status !== 'ready' && <div className="absolute left-2 right-2 top-2 text-caption bg-black/70 text-ink rounded px-2 py-1" role="status">{status === 'loading' ? 'Starting the caption renderer' : `Approximate preview: the exact caption renderer did not start (${err}). The saved video can differ a little in outline, spacing and animation.`}</div>}
        </div>
        <div className="flex items-center gap-2 justify-center">
          <button className="btn btn-sm btn-icon" onClick={() => pick(sel - 1)} aria-label="Previous word" title="Previous word"><ChevronLeft size={14} /></button>
          <button className="btn btn-sm" onClick={toggle} aria-label={playing ? 'Pause' : 'Play'}>{playing ? <Pause size={14} /> : <Play size={14} />} {playing ? 'Pause' : 'Play'}</button>
          <button className="btn btn-sm btn-icon" onClick={() => pick(sel + 1)} aria-label="Next word" title="Next word"><ChevronRight size={14} /></button>
          <span className="text-caption text-dim tabular-nums" data-testid="caption-time">{fmtSec(time)} / {fmtSec(track.duration)}</span>
        </div>
        <div className="flex items-center gap-2 flex-wrap justify-center" role="group" aria-label="Show the app buttons on top">
          <span className="field-label">Check placement</span>
          {(['none', 'tiktok', 'reels', 'shorts'] as Overlay[]).map(o => <button key={o} className="btn btn-sm" aria-pressed={overlay === o} onClick={() => setOverlay(o)}>{o === 'none' ? 'Off' : o === 'tiktok' ? 'TikTok' : o === 'reels' ? 'Reels' : 'Shorts'}</button>)}
        </div>
        <p className="text-caption text-faint text-center">Space plays or pauses. Left and right arrows step through words. E toggles emphasis, M toggles the mask, Enter edits the word.</p>
      </div>
      <div className="min-w-0 lg:min-h-0 lg:overflow-y-auto p-4 flex flex-col gap-6">
        <section aria-label="Words" className="flex flex-col gap-2">
          <div className="flex items-center gap-2"><h3 className="section-title flex-1">Words</h3><Pill tone="neutral">{track.words.length} words, {lines.length} lines</Pill></div>
          <div className="flex flex-col gap-1 max-h-[220px] overflow-y-auto rounded-lg border border-line p-2 bg-elevated/40" data-testid="caption-lines">
            {lines.map(l => (
              <div key={l.start} className="flex flex-wrap items-center gap-1">
                <span className="text-caption text-faint tabular-nums w-11 shrink-0">{fmtSec(l.s)}</span>
                {track.words.slice(l.start, l.end).map((x, k) => {
                  const i = l.start + k
                  return (
                    <button key={i} data-word={i} onClick={() => pick(i)} onDoubleClick={() => { pick(i); setEdit(x.w) }}
                      className={`min-h-6 px-2 py-0.5 rounded text-caption border ${i === sel ? 'border-accent bg-accent/20 text-ink' : 'border-transparent hover:border-line text-dim'} ${i === active ? 'underline underline-offset-4' : ''} ${x.emph ? 'font-semibold text-warn' : ''}`}
                      title={`${fmtSec(x.s)} to ${fmtSec(x.e)}${x.w !== x.orig ? ` (was "${x.orig}")` : ''}`}>
                      {shownText(track, i)}{isMasked(track, i) && <EyeOff size={12} className="inline ml-0.5 -mt-0.5" aria-label="masked" />}
                    </button>
                  )
                })}
              </div>
            ))}
          </div>
          {w && (
            <div className="rounded-lg border border-line p-3 flex flex-wrap items-center gap-2" data-testid="word-inspector">
              {edit != null ? (
                <span className="inline-flex items-center gap-2">
                  <input autoFocus aria-label="Word text" value={edit} onChange={e => setEdit(e.target.value)} onKeyDown={e => {
                    if (e.key === 'Enter') { const v = (e.currentTarget as HTMLInputElement).value; apply(t => setWordText(t, sel, v)); setEdit(null) }
                    if (e.key === 'Escape') setEdit(null)
                  }} className="input !min-h-7 w-44" />
                  <button className="btn btn-sm" onClick={() => { apply(t => setWordText(t, sel, edit)); setEdit(null) }}><Check size={14} /> Done</button>
                </span>
              ) : <button className="btn btn-sm" onClick={() => setEdit(w.w)} title="Fix a typo or a name (Enter)">Edit "{w.w}"</button>}
              <button className="btn btn-sm" aria-pressed={w.emph} onClick={() => apply(t => toggleEmphasis(t, sel))} title="Emphasis colour and size (E)"><Sparkles size={14} /> Emphasis</button>
              <button className="btn btn-sm" aria-pressed={isMasked(track, sel)} onClick={() => apply(t => toggleMask(t, sel))} title="Hide the letters after the first one (M)"><EyeOff size={14} /> Mask</button>
              <button className="btn btn-sm" disabled={!line || line.start === sel} onClick={() => apply(t => splitAt(t, sel))} title="Start a new caption line at this word"><Scissors size={14} /> Split here</button>
              <button className="btn btn-sm" disabled={!line || line.end >= track.words.length} onClick={() => apply(t => mergeWithNext(t, sel))} title="Join this line with the next one"><Merge size={14} /> Merge with next</button>
              <span className="text-caption text-faint tabular-nums">{fmtSec(w.s)} to {fmtSec(w.e)}{w.w !== w.orig ? ` · was "${w.orig}"` : ''}</span>
            </div>
          )}
        </section>
        <Timeline track={track} sel={sel} time={time} onPick={pick} onSeek={seek} apply={apply} />
        <FindReplace track={track} apply={apply} />
        <StylePanel track={track} apply={apply} styles={styles} fonts={fonts} />
        {footer}
      </div>
    </div>
  )
}

/** Small timeline: words as boxes, lines as bars. Drag a word's edge to nudge it, the middle to move it, a line bar to move the line. */
function Timeline({ track, sel, time, onPick, onSeek, apply }: { track: CaptionTrack; sel: number; time: number; onPick: (i: number, go?: boolean) => void; onSeek: (t: number) => void; apply: (fn: (t: CaptionTrack) => CaptionTrack) => void }) {
  const span = 6
  const centre = track.words[sel] ? track.words[sel].s : time
  const from = Math.max(0, Math.min(Math.max(0, track.duration - span), centre - span / 3))
  const to = from + span
  const box = useRef<HTMLDivElement | null>(null)
  const [drag, setDrag] = useState<{ kind: 's' | 'e' | 'both' | 'line'; i: number; x0: number; d: number } | null>(null)
  const pxPerSec = () => (box.current ? box.current.clientWidth / span : 100)
  const preview = useMemo(() => {
    if (!drag || !drag.d) return track
    return drag.kind === 'line' ? nudgeLine(track, drag.i, drag.d) : nudgeWord(track, drag.i, drag.kind, drag.d)
  }, [drag, track])
  useEffect(() => {
    if (!drag) return
    const move = (e: PointerEvent) => setDrag(d => (d ? { ...d, d: Math.round(((e.clientX - d.x0) / pxPerSec()) * 100) / 100 } : d))
    const up = () => { setDrag(d => { if (d && d.d) apply(t => (d.kind === 'line' ? nudgeLine(t, d.i, d.d) : nudgeWord(t, d.i, d.kind, d.d))); return null }) }
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up)
    return () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up) }
  }, [drag, apply])
  const pct = (t: number) => `${((t - from) / span) * 100}%`
  const start = (kind: 's' | 'e' | 'both' | 'line', i: number) => (e: React.PointerEvent) => { e.preventDefault(); e.stopPropagation(); onPick(i, false); setDrag({ kind, i, x0: e.clientX, d: 0 }) }
  const t = preview
  const nudge = (edge: 's' | 'e' | 'both', d: number) => apply(x => nudgeWord(x, sel, edge, d))
  return (
    <section aria-label="Timing" className="flex flex-col gap-2">
      <div className="flex items-center gap-2 flex-wrap">
        <h3 className="section-title flex-1">Timing</h3>
        <span className="text-caption text-faint">Nudge the selected word:</span>
        <button className="btn btn-sm" onClick={() => nudge('s', -0.05)} title="Start 0.05 s earlier">Start -</button>
        <button className="btn btn-sm" onClick={() => nudge('s', 0.05)} title="Start 0.05 s later">Start +</button>
        <button className="btn btn-sm" onClick={() => nudge('e', -0.05)} title="End 0.05 s earlier">End -</button>
        <button className="btn btn-sm" onClick={() => nudge('e', 0.05)} title="End 0.05 s later">End +</button>
      </div>
      <div ref={box} className="relative h-[74px] rounded-lg border border-line bg-elevated/40 overflow-hidden select-none touch-none" data-testid="caption-timeline"
        onPointerDown={e => { const r = (e.currentTarget as HTMLDivElement).getBoundingClientRect(); onSeek(from + ((e.clientX - r.left) / r.width) * span) }}>
        {linesOf(t).filter(l => l.e >= from && l.s <= to).map(l => (
          <div key={'l' + l.start} className="absolute top-1 h-[14px] rounded-sm bg-accent/25 border border-accent/40 cursor-grab text-micro text-dim px-1 truncate"
            style={{ left: pct(l.s), width: `calc(${pct(l.e)} - ${pct(l.s)})` }} onPointerDown={start('line', l.start)} title="Drag to move the whole line">line {l.index + 1}</div>
        ))}
        {t.words.map((x, i) => (x.e < from || x.s > to) ? null : (
          <div key={i} className={`absolute top-[22px] h-[30px] rounded-sm border text-micro px-1 flex items-center overflow-hidden whitespace-nowrap cursor-grab ${i === sel ? 'border-accent bg-accent/30 text-ink' : 'border-line bg-surface text-dim'}`}
            style={{ left: pct(x.s), width: `max(4px, calc(${pct(x.e)} - ${pct(x.s)}))` }} onPointerDown={start('both', i)} title={`${x.w}: ${fmtSec(x.s)} to ${fmtSec(x.e)}`}>
            <span className="absolute left-0 top-0 bottom-0 w-[5px] cursor-ew-resize bg-accent/40" onPointerDown={start('s', i)} aria-hidden="true" />
            <span className="pl-1 pr-1">{x.w}</span>
            <span className="absolute right-0 top-0 bottom-0 w-[5px] cursor-ew-resize bg-accent/40" onPointerDown={start('e', i)} aria-hidden="true" />
          </div>
        ))}
        <div className="absolute top-0 bottom-0 w-px bg-bad" style={{ left: pct(time) }} aria-hidden="true" />
        <div className="absolute bottom-0.5 left-1 right-1 flex justify-between text-micro text-faint tabular-nums pointer-events-none"><span>{fmtSec(from)}</span><span>{fmtSec(to)}</span></div>
      </div>
    </section>
  )
}

function FindReplace({ track, apply }: { track: CaptionTrack; apply: (fn: (t: CaptionTrack) => CaptionTrack) => void }) {
  const [find, setFind] = useState('')
  const [repl, setRepl] = useState('')
  const [whole, setWhole] = useState(true)
  const [msg, setMsg] = useState('')
  const n = find.trim() ? countMatches(track, find, { wholeWord: whole }) : 0
  return (
    <section aria-label="Find and replace" className="flex flex-wrap items-center gap-2">
      <h3 className="section-title w-full">Find and replace</h3>
      <span className="inline-flex items-center gap-1"><Search size={12} className="text-faint" /><input aria-label="Find" value={find} onChange={e => { setFind(e.target.value); setMsg('') }} placeholder="Find a word" className="input !min-h-7 !px-2 !text-caption w-40" /></span>
      <input aria-label="Replace with" value={repl} onChange={e => setRepl(e.target.value)} placeholder="Replace with" className="input !min-h-7 !px-2 !text-caption w-40" />
      <label className="text-caption text-dim inline-flex min-h-6 items-center gap-2"><input type="checkbox" checked={whole} onChange={e => setWhole(e.target.checked)} /> Whole words</label>
      <button className="btn btn-sm" disabled={!n || !repl.trim()} onClick={() => { let c = 0; apply(t => { const r = findReplace(t, find, repl.trim(), { wholeWord: whole }); c = r.count; return r.track }); setMsg(`Replaced ${n}.`); void c }}>Replace all{n ? ` (${n})` : ''}</button>
      {msg && <span className="text-caption text-faint" role="status">{msg}</span>}
    </section>
  )
}

function StylePanel({ track, apply, styles, fonts }: { track: CaptionTrack; apply: (fn: (t: CaptionTrack) => CaptionTrack) => void; styles: ViralStyle[]; fonts: { family: string }[] | null }) {
  const c = track.captions
  const set = (patch: Partial<CaptionTrack['captions']>) => apply(t => setStyle(t, patch))
  const presets = styles.filter(s => s.render && s.render.captions)
  const families = [...new Set([...(fonts || []).map(f => f.family), c.font || 'Anton'])]
  // Shared caption colour field (components/fields.tsx): same white fallback for unset colours, upper-case hex.
  const color = (k: 'color' | 'highlight' | 'emphasisColor', label: string) => (
    <ColorField caption={label} label={label} value={String(c[k] || '')} fallback="#FFFFFF" onChange={v => set({ [k]: v })} />
  )
  return (
    <section aria-label="Caption style" className="flex flex-col gap-3" data-testid="style-panel">
      <h3 className="section-title">Style</h3>
      <div className="flex flex-wrap items-center gap-2">
        <span className="field-label w-24">Preset</span>
        <select aria-label="Style preset" value={presets.some(p => p.id === track.styleId) ? track.styleId || '' : ''} onChange={e => { const p = presets.find(x => x.id === e.target.value); if (p) apply(t => applyPreset(t, { id: p.id, name: p.name, captions: { profanity: c.profanity, ...p.render.captions } })) }}
          className="input !min-h-7 !px-2 !text-caption">
          {!presets.some(p => p.id === track.styleId) && <option value="">{track.styleName || 'Current look'}</option>}
          {presets.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <label className="text-caption text-dim inline-flex min-h-6 items-center gap-2"><input type="checkbox" checked={track.enabled} onChange={e => apply(t => setTrackField(t, 'enabled', e.target.checked))} /> Captions on</label>
      </div>
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Animation">
        <span className="field-label w-24">Animation</span>
        {ANIMATIONS.map(a => <button key={a.id} className="btn btn-sm" aria-pressed={(c.style || 'pop') === a.id} onClick={() => set({ style: a.id })}>{a.label}</button>)}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="field-label w-24">Font</span>
        <select aria-label="Font" value={c.font || 'Anton'} onChange={e => set({ font: e.target.value })} className="input !min-h-7 !px-2 !text-caption">
          {families.map(f => <option key={f} value={f}>{fontLabel(f)}</option>)}
        </select>
        <label className="text-caption text-dim inline-flex items-center gap-2">Size
          <input type="range" min={0.03} max={0.09} step={0.002} value={c.size || 0.055} onChange={e => set({ size: Number(e.target.value) })} aria-label="Size" className="w-28" />
          <span className="tabular-nums w-8">{Math.round((c.size || 0.055) * 1000) / 10}%</span></label>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <span className="field-label w-24">Colours</span>
        {color('color', 'Text')}{color('highlight', 'Spoken word')}{color('emphasisColor', 'Emphasis')}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="field-label w-24">Position</span>
        <input type="range" min={20} max={85} step={1} value={c.positionPct || 62} onChange={e => set({ positionPct: Number(e.target.value) })} aria-label="Position from the top" className="w-36" />
        <span className="text-caption text-dim tabular-nums w-24">{c.positionPct || 62}% from top</span>
        <span className="field-label">Safe zone</span>
        {(['all', 'tiktok', 'reels', 'shorts'] as const).map(p => <button key={p} className="btn btn-sm" aria-pressed={track.platform === p} onClick={() => apply(t => setTrackField(t, 'platform', p))}>{p === 'all' ? 'All apps' : p === 'tiktok' ? 'TikTok' : p === 'reels' ? 'Reels' : 'Shorts'}</button>)}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="field-label w-24">Words per line</span>
        {[1, 2, 3, 4, 5].map(n => <button key={n} className="btn btn-sm" aria-pressed={(c.wordsPerLine || 3) === n} onClick={() => set({ wordsPerLine: n })} title="Regroups the lines (your splits and merges are reset)">{n}</button>)}
        <span className="field-label ml-2">Case</span>
        <button className="btn btn-sm" aria-pressed={c.uppercase !== false} onClick={() => set({ uppercase: true })}>UPPER</button>
        <button className="btn btn-sm" aria-pressed={c.uppercase === false} onClick={() => set({ uppercase: false })}>As spoken</button>
        <label className="text-caption text-dim inline-flex min-h-6 items-center gap-2 ml-2"><input type="checkbox" checked={!!c.profanity} onChange={e => set({ profanity: e.target.checked })} /> Mask swear words</label>
      </div>
      {track.hook && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="field-label w-24">Title card</span>
          <input aria-label="Title card text" defaultValue={track.hook.text} onBlur={e => { const v = e.target.value.trim(); if (v && v !== track.hook!.text) apply(t => setTrackField(t, 'hook', { ...t.hook!, text: v })) }} className="input !min-h-7 !px-2 !text-caption flex-1 min-w-[200px]" />
        </div>
      )}
    </section>
  )
}

/** Where the TikTok, Reels or Shorts buttons and caption area sit (the same safe zones the captions avoid). */
function PlatformOverlay({ platform }: { platform: 'tiktok' | 'reels' | 'shorts' }) {
  const z = SAFE[platform]
  const label = platform === 'tiktok' ? 'TikTok' : platform === 'reels' ? 'Reels' : 'Shorts'
  return (
    <div className="absolute inset-0 pointer-events-none rounded-lg overflow-hidden" data-testid="platform-overlay" aria-hidden="true">
      <div className="absolute left-0 right-0 top-0 bg-black/35 border-b border-white/40 text-micro text-white/90 px-2 pt-1" style={{ height: `${z.top * 100}%` }}>{label} top bar</div>
      <div className="absolute left-0 right-0 bottom-0 bg-black/35 border-t border-white/40 text-micro text-white/90 px-2 pt-1" style={{ height: `${z.bottom * 100}%` }}>
        <div className="font-semibold">@yourname</div><div className="opacity-80">Caption text and sound sit here</div>
      </div>
      <div className="absolute right-0 flex flex-col items-center justify-end gap-3 pb-2 bg-black/20 border-l border-white/30" style={{ top: `${z.top * 100}%`, bottom: `${z.bottom * 100}%`, width: `${z.right * 100}%` }}>
        {['Like', 'Talk', 'Save', 'Share'].map(s => <span key={s} className="w-[70%] aspect-square rounded-full bg-white/70" title={s} />)}
      </div>
    </div>
  )
}
