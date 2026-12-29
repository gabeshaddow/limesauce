// PerfectLoop: the shared "make a perfect loop" readout surface (redesign slice 11) over the
// unified cc().loop('perfect') op. It runs the loop on demand, subscribes to backend progress,
// and shows the result as: a seam badge, a 3-copy preview (play the looped output 3x so both
// seams are visible), a music bars/beats/BPM/bar-duration/loop-points readout (music only),
// and the flat loop report table. Used by the music studio (music) and the Upscaler (video).
//
// The 3-copy is a renderer concern: both kinds play the SAME looped file 3 times in a row (the
// two seam crossings are the copy1->copy2 and copy2->copy3 joins). The pure helpers live in
// ../lib/perfectLoop and are unit-tested without a DOM.
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { FolderOpen, Play, Wand2 } from 'lucide-react'
import { cc } from '../lib/api'
import { fileUrl } from '../lib/fileUrl'
import {
  loopPreviewCopies,
  seamBadge,
  seamBadgeLabel,
  musicLoopReadout,
  musicCopyNote,
  loopReportRows,
  tempoSource,
  MUSIC_BAR_CHOICES,
  type LoopPerfectShape,
  type PerfectKind,
} from '../lib/perfectLoop'
import { Button, Pill } from './ui'
import { SendTo } from './SendTo'

const focus = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent'
const box = 'rounded-2xl border border-line bg-surface p-4 space-y-3'
const select = 'input !px-2'

export function PerfectLoop({ file, kind, initialBars = 0 }: {
  file: string
  kind: PerfectKind
  initialBars?: number // music bar preference: 0 = auto, else 4 / 8 / 16
}) {
  const [res, setRes] = useState<LoopPerfectShape | null>(null)
  const [busy, setBusy] = useState(false)
  const [step, setStep] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [bars, setBars] = useState<number>(initialBars)
  const [bpm, setBpm] = useState('') // music only; empty = work it out from the file
  const [runId, setRunId] = useState(0)
  const [copyIdx, setCopyIdx] = useState(0)
  const mediaRef = useRef<any>(null)
  const bpmRef = useRef<HTMLInputElement>(null)

  // Backend progress for this surface (strings, forwarded from the loop facade's onStep).
  useEffect(() => {
    const off = cc().onLoopProgress?.((s) => setStep(typeof s === 'string' ? s : ''))
    return () => { if (typeof off === 'function') off() }
  }, [])

  // Reset the readout when the source file changes (the previous result is stale).
  useEffect(() => {
    setRes(null)
    setError(null)
    setStep('')
    setCopyIdx(0)
    setBusy(false)
    setBpm('')
  }, [file])

  // Run the perfect loop on the first button click, then on each explicit re-run.
  useEffect(() => {
    if (runId === 0) return // idle until the user asks
    let alive = true
    async function go() {
      setBusy(true)
      setError(null)
      setRes(null)
      setStep('Starting…')
      setCopyIdx(0)
      try {
        const payload: Record<string, unknown> = { file, kind }
        if (kind === 'music' && bars !== 0) payload.barPreference = bars
        if (kind === 'music' && bpm.trim()) payload.bpm = bpm.trim()
        const r = (await cc().loop?.('perfect', payload)) as LoopPerfectShape | undefined
        if (!alive) return
        if (r && kind === 'music' && !r.ok) { setError(r.error || 'No loop result returned.'); if (r.needsBpm) bpmRef.current?.focus() }
        else if (r && (r.ok || r.error)) setRes(r)
        else setError('No loop result returned.')
      } catch (e: any) {
        if (alive) setError(String(e?.message || e))
      } finally {
        if (alive) {
          setBusy(false)
          setStep('')
        }
      }
    }
    go()
    return () => { alive = false }
    // bars and bpm are read from the closure at run time (fresh per runId bump); changing them alone does
    // not re-trigger the backend, so they are intentionally not dependencies.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runId])

  const okFile = res?.ok ? res.file : undefined
  // A player restarting a song leaves a gap at every join, so music plays the real 3-copy file instead.
  const threeInOne = kind === 'music' && !!res?.proof
  const src = okFile ? fileUrl(threeInOne ? (res?.proof as string) : okFile) : null
  const copies = src ? loopPreviewCopies(okFile as string, threeInOne ? 1 : 3) : []

  const playCopy = useCallback((i: number) => {
    const el = mediaRef.current
    if (!el) return
    setCopyIdx(i)
    try { el.currentTime = 0 } catch { /* media not ready */ }
    const p = el.play()
    if (p && typeof p.catch === 'function') p.catch(() => { /* autoplay blocked */ })
  }, [])

  const onEnded = useCallback(() => {
    if (copyIdx < copies.length - 1) playCopy(copyIdx + 1)
  }, [copyIdx, copies.length, playCopy])

  const badge = res ? seamBadge(res) : null
  const badgeTone = badge === 'verified' ? 'ok' : badge === 'failed' ? 'bad' : 'warn'
  const music = res && res.ok && res.kind === 'music' ? musicLoopReadout(res) : null
  const copyNote = res && res.ok && res.kind === 'music' ? musicCopyNote(res) : undefined
  const rows = res ? loopReportRows(res) : []

  return (
    <div className={box}>
      <div className="flex items-center gap-2 flex-wrap">
        <Button variant="primary" busy={busy} onClick={() => setRunId((n) => n + 1)}>
          <Wand2 size={14} className="shrink-0" /> {busy ? 'Looping…' : res ? 'Re-run perfect loop' : 'Make perfect loop'}
        </Button>
        {kind === 'music' && (
          <label className="flex items-center gap-2 text-caption text-dim">
            Bars
            <select
              className={`${select} ${focus}`}
              value={String(bars)}
              disabled={busy}
              onChange={(e) => setBars(Number(e.target.value) || 0)}
            >
              <option value="0">Auto</option>
              {MUSIC_BAR_CHOICES.map((b) => (
                <option key={b} value={String(b)}>{b}</option>
              ))}
            </select>
          </label>
        )}
        {kind === 'music' && (
          <label className="flex items-center gap-2 text-caption text-dim">
            BPM
            <input
              ref={bpmRef}
              className={`${select} ${focus} w-16`}
              inputMode="decimal"
              placeholder="Auto"
              title="Leave empty to work it out from the song. Type it if the tempo is wrong."
              value={bpm}
              readOnly={busy}
              onChange={(e) => setBpm(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !busy) setRunId((n) => n + 1) }}
            />
          </label>
        )}
        {src && !busy && (
          <Button size="small" onClick={() => playCopy(0)}>
            <Play size={12} className="shrink-0" /> Play 3×
          </Button>
        )}
        {okFile && (
          <Button size="small" onClick={() => cc().openPath(okFile as string)}>
            <FolderOpen size={12} className="shrink-0" /> Open file
          </Button>
        )}
        {okFile && <SendTo item={{ type: kind === 'music' ? 'audio' : 'video', file: okFile }} />}
        {badge && <Pill tone={badgeTone}>{seamBadgeLabel(badge, kind)}</Pill>}
      </div>

      {busy && <div className="text-caption text-dim">{step || 'Working…'}</div>}
      {error && <div className="text-caption text-warn">{error}</div>}

      {src && !busy && (
        <div className="space-y-2">
          {kind === 'music' ? (
            <audio ref={mediaRef} src={src} controls onEnded={onEnded} className="w-full" />
          ) : (
            <video ref={mediaRef} src={src} controls muted playsInline onEnded={onEnded} className="w-full max-h-72 rounded-lg bg-black" />
          )}
          <div className="text-caption text-dim">
            {threeInOne ? 'Three copies in a row, so you can hear both joins.' : <>Three copies in a row, playing copy {Math.min(copyIdx + 1, copies.length)}/{copies.length} so both seams are visible.</>}
          </div>
          {res?.sound === 'lost' && <div className="text-caption text-warn">The picture loops, but the sound could not be kept.</div>}
          {copyNote && <div className="text-caption text-dim">{copyNote}</div>}
        </div>
      )}

      {music && (
        <div className="flex items-center gap-3 flex-wrap text-caption text-dim">
          {music.bars != null && <span>Bars {music.bars}</span>}
          {music.beats != null && <span>Beats {music.beats}</span>}
          {music.bpm != null && <span>BPM {music.bpm}{res && tempoSource(res) ? ` (${tempoSource(res)})` : ''}</span>}
          {music.barMs != null && <span>Bar {(music.barMs / 1000).toFixed(2)}s</span>}
          {music.loopPoints && <span>Loop {music.loopPoints}</span>}
          <span className="w-full">Tempo wrong? Type the BPM above and run it again.</span>
        </div>
      )}

      {rows.length > 0 && (
        <div className="overflow-auto max-h-56 rounded-lg border border-line">
          <table className="w-full text-caption">
            <tbody>
              {rows.map((row, i) => (
                <tr key={i} className="border-t border-line first:border-t-0">
                  <td className="px-3 py-1 text-dim whitespace-nowrap align-top w-40">{row.label}</td>
                  <td className="px-3 py-1 text-ink break-all">{row.value}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

export default PerfectLoop
