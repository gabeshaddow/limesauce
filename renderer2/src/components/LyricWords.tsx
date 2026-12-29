// "Fix words" on the Lyrics videos page: hear the song, see the line being sung, tap along to set the
// timing, and slide or stretch any word on the timeline.
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Hand, Pause, Play, Redo2, Scissors, Square, Trash2, Undo2 } from 'lucide-react'
import { fileUrl } from '../lib/fileUrl'
import { useViewVisible } from '../lib/visibility'
import { isStepBack } from '../lib/modalKeys'
import { LyricTimeline, type TimelineHandle } from './LyricTimeline'
import {
  fmtClock, joinLine, keyZone, moveWord, parseClock, pushHistory, redo, removeWord, setWordText, shiftAll, spanOf, splitLine, startWordAt, stepSel, tapLine, trimWord, undo, wordAt, wordsLine,
  type History, type Line, type Project, type Sel,
} from '../lib/lyricStudio'

function TimeBox({ value, label, onCommit }: { value: number; label: string; onCommit: (sec: number) => void }) {
  const [text, setText] = useState(fmtClock(value, true))
  useEffect(() => { setText(fmtClock(value, true)) }, [value])
  const commit = () => { const v = parseClock(text); if (v == null) setText(fmtClock(value, true)); else onCommit(v) }
  return <input className="input w-[84px] tabular-nums" value={text} aria-label={label} onChange={e => setText(e.target.value)} onBlur={commit} onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} />
}
/** The spelling of one word. It is kept as you type, and an empty box changes nothing. */
function WordBox({ value, onCommit }: { value: string; onCommit: (v: string) => void }) {
  const [text, setText] = useState(value)
  useEffect(() => { setText(t => (t.trim() === value ? t : value)) }, [value])
  return <input className="input w-40" aria-label="The word" value={text} onChange={e => { setText(e.target.value); if (e.target.value.trim()) onCommit(e.target.value) }} onBlur={() => setText(value)} />
}
const textOf = (l: Line | undefined) => (l ? l.words.map(w => w.w).join(' ') : '')

export function LyricWords({ project, song, peaks, beats, hist, onLines, onTapped, onError, onLeave }: {
  project: Project; song: { file: string; duration: number }; peaks: Uint8Array | null; beats: number[]; hist: React.MutableRefObject<History<Line[]>>
  onLines: (lines: Line[]) => void; onTapped: (lines: Line[]) => void; onError: (text: string) => void; onLeave: () => void
}) {
  const visible = useViewVisible()
  const lines = project.lines, span = spanOf(project.range, song.duration)
  const audio = useRef<HTMLAudioElement>(null), timeline = useRef<TimelineHandle>(null), t = useRef(span.start)
  const [playing, setPlaying] = useState(false)
  const [clock, setClock] = useState(span.start)
  const [sel, setSel] = useState<Sel>(null)
  const [tap, setTap] = useState<number | null>(null)         // the line the next tap starts
  const live = useRef({ lines, playing, tap, sel }); live.current = { lines, playing, tap, sel }

  const edit = useCallback((next: Line[], record = true) => { if (next === live.current.lines) return; if (record) hist.current = pushHistory(hist.current, live.current.lines); live.current.lines = next; onLines(next) }, [hist, onLines])
  const seek = useCallback((to: number, follow = false) => {
    t.current = Math.max(0, Math.min(song.duration, to))
    if (audio.current) audio.current.currentTime = t.current
    timeline.current?.setTime(t.current, follow); setClock(t.current)
  }, [song.duration])
  useEffect(() => { seek(span.start, true) }, [])   // eslint-disable-line react-hooks/exhaustive-deps

  // While the song plays one loop moves the playhead. It stops with the song, and when the page is hidden.
  useEffect(() => {
    if (!playing) return
    if (!visible) { audio.current?.pause(); setPlaying(false); setTap(null); return }
    let raf = 0, last = 0
    const loop = (now: number) => {
      const a = audio.current
      if (a) { t.current = a.currentTime; timeline.current?.setTime(t.current, true); if (now - last > 60) { last = now; setClock(t.current) } }
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
  }, [playing, visible])

  const play = useCallback(async () => { try { await audio.current?.play(); setPlaying(true) } catch { onError('This song could not be played here.') } }, [onError])
  const endTap = useCallback((done: boolean) => { setTap(null); audio.current?.pause(); setPlaying(false); if (done) onTapped(live.current.lines) }, [onTapped])
  const toggle = useCallback(() => { if (live.current.tap != null) { endTap(true); return } if (live.current.playing) { audio.current?.pause(); setPlaying(false) } else void play() }, [endTap, play])

  // Tap along: the song plays, and each tap starts the next line.
  const startTap = () => {
    if (!lines.length) return
    hist.current = pushHistory(hist.current, lines)
    setTap(sel ? sel.li : 0); setSel(null)
    void play()
  }
  const doTap = useCallback(() => {
    const li = live.current.tap
    if (li == null) return
    edit(tapLine(live.current.lines, li, Math.max(0, (audio.current?.currentTime ?? t.current) - 0.08), song.duration), false)
    if (li + 1 >= live.current.lines.length) endTap(true); else { live.current.tap = li + 1; setTap(li + 1) }
  }, [edit, endTap, song.duration])

  const doUndo = useCallback(() => { const r = undo(hist.current, live.current.lines); if (r) { hist.current = r.h; edit(r.value, false) } }, [edit, hist])
  const doRedo = useCallback(() => { const r = redo(hist.current, live.current.lines); if (r) { hist.current = r.h; edit(r.value, false) } }, [edit, hist])
  const setToPlayhead = useCallback(() => {
    const now = live.current, at = now.sel || wordAt(now.lines, t.current)
    if (!at) return
    edit(startWordAt(now.lines, at.li, at.wi, t.current, song.duration)); setSel(stepSel(now.lines, at, 1))
  }, [edit, song.duration])

  // Keys: only when the page is on screen and you are not typing in a box.
  useEffect(() => {
    if (!visible) return
    const key = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null, zone = keyZone(el), { lines: ls, tap: tapping } = live.current
      if (zone === 'typing') return
      // One step back at a time: stop tapping, let go of the word, then close Fix words. The song and the words stay.
      if (e.key === 'Escape') { if (isStepBack(e)) { e.preventDefault(); if (tapping != null) endTap(true); else if (sel) setSel(null); else { audio.current?.pause(); onLeave() } } return }
      if (tapping != null && (e.code === 'Space' || e.key === 'Enter')) { e.preventDefault(); if (!e.repeat) doTap(); return }
      // On a button Space presses the button. It must not also start the song.
      if (e.code === 'Space') { if (zone === 'control') return; e.preventDefault(); toggle(); return }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) doRedo(); else doUndo(); return }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); doRedo(); return }
      if (zone === 'control' && !el?.closest?.('[data-lyric-timeline]')) return
      if (e.key === 'Enter') { e.preventDefault(); setToPlayhead(); return }
      // Tab steps through the words only while a word is picked on the timeline.
      if (e.key === 'Tab' && ls.length && sel && !!el?.closest?.('[data-lyric-timeline]')) { e.preventDefault(); const n = stepSel(ls, sel, e.shiftKey ? -1 : 1); setSel(n); if (n && !live.current.playing) seek(ls[n.li].words[n.wi].s, true); return }
      if (!sel) return
      const step = e.shiftKey ? 0.1 : 0.02
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        const by = e.key === 'ArrowLeft' ? -step : step, w = ls[sel.li]?.words[sel.wi]
        e.preventDefault()
        if (w) edit(e.altKey ? trimWord(ls, sel.li, sel.wi, 'end', w.e + by, song.duration) : moveWord(ls, sel.li, sel.wi, by, song.duration))
      }
      if (e.key === 'Delete') { e.preventDefault(); edit(removeWord(ls, sel.li, sel.wi)); setSel(null) }
    }
    // On the way down, so Escape is ours before the app shell reads it as Back.
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [visible, sel, onLeave, toggle, doTap, endTap, doUndo, doRedo, setToPlayhead, edit, seek, song.duration])

  const before = useRef<Line[] | null>(null)
  const onEdit = useCallback((next: Line[], phase: 'start' | 'move' | 'end') => {
    if (phase === 'start') { before.current = next; return }
    if (phase === 'end') { if (before.current) hist.current = pushHistory(hist.current, before.current); before.current = null; return }
    edit(next, false)
  }, [edit, hist])

  const word = sel ? lines[sel.li]?.words[sel.wi] : null
  const li = tap ?? lines.findIndex(l => clock < l.words[l.words.length - 1].e + 0.3)
  const line = lines[li]
  return (
    <div className="space-y-3" data-lyric-words>
      <audio ref={audio} src={fileUrl(song.file)} preload="auto" onEnded={() => { if (live.current.tap != null) endTap(true); else setPlaying(false) }} />
      <div className="card p-4">
        <div className="flex min-h-20 flex-col items-center justify-center gap-1 text-center" aria-live="off">
          {tap != null && <p className="text-caption font-medium text-dim">Tap when this line starts</p>}
          <p className="text-[clamp(18px,2.4vw,28px)] font-semibold leading-tight" data-now-line>
            {line ? line.words.map((w, i) => <span key={i} className={tap == null && clock >= w.s ? 'text-ink underline decoration-accent decoration-[3px] underline-offset-4' : tap != null ? 'text-ink' : 'text-faint'}>{w.w}{i < line.words.length - 1 ? ' ' : ''}</span>) : <span className="text-faint">The words are over</span>}
          </p>
          {tap != null && lines[tap + 1] && <p className="text-caption text-faint">Then: {textOf(lines[tap + 1])}</p>}
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
          {tap != null ? (
            <>
              <button type="button" className="btn btn-accent btn-lg !min-h-12 !px-16 !text-heading" onPointerDown={e => { if (e.button === 0) { e.preventDefault(); doTap() } }} data-tap>Tap</button>
              <button type="button" className="btn btn-lg" onClick={() => endTap(true)}><Square size={12} /> Stop</button>
            </>
          ) : (
            <>
              <button type="button" className="btn btn-icon" onClick={toggle} aria-label={playing ? 'Pause' : 'Play'} title="Play or pause (Space)">{playing ? <Pause size={14} /> : <Play size={14} />}</button>
              <span className="text-body tabular-nums text-ink" data-lyric-clock>{fmtClock(clock, true)}</span>
              <button type="button" className="btn" onClick={startTap} title="The song plays from the line on the timeline. Tap the button, Space or Enter as each line starts." data-tap-start><Hand size={14} /> Tap along</button>
              <button type="button" className="btn btn-icon btn-ghost" aria-label="Undo" title="Undo (Ctrl Z)" onClick={doUndo} disabled={!hist.current.past.length}><Undo2 size={14} /></button>
              <button type="button" className="btn btn-icon btn-ghost" aria-label="Redo" title="Redo (Ctrl Y)" onClick={doRedo} disabled={!hist.current.future.length}><Redo2 size={14} /></button>
            </>
          )}
        </div>
        <p className="mt-2 text-center text-caption text-faint">{tap != null ? 'Tap the button, Space or Enter. Stop when you have had enough: the lines you tapped are kept.' : 'Tap along is the quick way: the song plays, and you tap once as each line starts.'}</p>
      </div>
      <div className="card p-4" data-lyric-timeline-card>
        <LyricTimeline ref={timeline} duration={song.duration} peaks={peaks} perSec={100} lines={lines} beats={beats} range={span} sel={sel} showWords onSeek={x => seek(x)} onSelect={setSel} onEdit={onEdit} />
        <div className="flex min-h-11 flex-wrap items-center gap-2 pt-3" data-word-editor={word ? '' : undefined}>
          {word && sel ? (
            <>
              <WordBox key={sel.li + ':' + sel.wi} value={word.w} onCommit={v => edit(setWordText(lines, sel.li, sel.wi, v))} />
              <TimeBox label="Word starts at" value={word.s} onCommit={v => edit(trimWord(lines, sel.li, sel.wi, 'start', v, song.duration))} />
              <span className="text-caption text-dim">to</span>
              <TimeBox label="Word ends at" value={word.e} onCommit={v => edit(trimWord(lines, sel.li, sel.wi, 'end', v, song.duration))} />
              <button type="button" className="btn" onClick={setToPlayhead} title="Starts this word at the line on the timeline, and picks the next word. Enter does the same.">Start it here</button>
              <button type="button" className="btn btn-ghost" disabled={sel.wi === 0} onClick={() => { edit(splitLine(lines, sel.li, sel.wi)); setSel({ li: sel.li + 1, wi: 0 }) }}><Scissors size={12} /> New line here</button>
              <button type="button" className="btn btn-ghost" disabled={sel.li >= lines.length - 1} onClick={() => edit(joinLine(lines, sel.li))}>Join next line</button>
              <button type="button" className="btn btn-ghost" onClick={() => { edit(removeWord(lines, sel.li, sel.wi)); setSel(null) }}><Trash2 size={12} /> Delete</button>
            </>
          ) : (
            <>
              <span className="min-w-0 flex-1 text-caption text-dim" data-words-line>{wordsLine(lines)} Click a word to change its spelling or time.</span>
              <span className="text-caption text-dim">All words</span>
              <button type="button" className="btn btn-sm" onClick={() => edit(shiftAll(lines, -0.05, song.duration))} title="Every word a little earlier">Earlier</button>
              <button type="button" className="btn btn-sm" onClick={() => edit(shiftAll(lines, 0.05, song.duration))} title="Every word a little later">Later</button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
