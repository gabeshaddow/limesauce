// The explicit content warning. LimeSauce does not filter what is made, and example pictures from Civitai can show
// nudity and sex, so it says so: on the first screen of the welcome, and above every place that lists models.
// There it can be put away, and it stays away on a PC where only safe example pictures are shown. blurred = Get models,
// which can show adult pictures on a click whatever that setting says.
import React, { useEffect, useRef, useState } from 'react'
import { TriangleAlert } from 'lucide-react'
import { settingsApi, PREVIEW_LEVEL_EVENT } from '../lib/settings'
import { EXPLICIT_TITLE, EXPLICIT_TEXT, EXPLICIT_WHERE, EXPLICIT_BLURRED, warningHidden, hideWarning } from '../lib/explicitWarning'

export function ExplicitWarning({ always = false, blurred = false, className = '' }: { always?: boolean; blurred?: boolean; className?: string }) {
  const [gone, setGone] = useState(() => !always && warningHidden())
  const [safe, setSafe] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (always || blurred || gone) return
    let on = true
    const look = () => { settingsApi.read().then(s => { if (on) setSafe(s.preview?.maxLevel === 'safe') }).catch(() => { /* not known: the warning stays */ }) }
    look()
    window.addEventListener(PREVIEW_LEVEL_EVENT, look)
    return () => { on = false; window.removeEventListener(PREVIEW_LEVEL_EVENT, look) }
  }, [always, blurred, gone])
  const understood = () => {
    // The button goes away with the note, so the keyboard moves on to the next control instead of losing its place.
    const all = [...(box.current?.closest('[role=dialog], main') || document.body).querySelectorAll<HTMLElement>('button, a[href], input, select')].filter(e => e.offsetParent && !(e as HTMLButtonElement).disabled)
    const next = all[all.findIndex(e => box.current?.contains(e)) + 1]
    hideWarning(); setGone(true); next?.focus({ preventScroll: true })
  }
  if (gone || safe) return null
  return (
    <div ref={box} role="note" aria-label="Explicit content warning" data-explicit-warning className={'flex items-start gap-3 rounded-[var(--radius-sm)] border border-warn/50 bg-warn/10 px-3 py-2 text-left ' + className}>
      <TriangleAlert size={16} className="mt-0.5 flex-none text-warn" aria-hidden="true" />
      <p className="min-w-0 flex-1 text-body text-dim"><strong className="text-ink">{EXPLICIT_TITLE}</strong> {EXPLICIT_TEXT} {blurred ? EXPLICIT_BLURRED : EXPLICIT_WHERE}</p>
      {!always && <button type="button" className="btn btn-sm shrink-0" onClick={understood} data-explicit-ok>I understand</button>}
    </div>
  )
}
