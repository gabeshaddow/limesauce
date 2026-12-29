// Music > Songs: one choice between the two song makers. Each says how long it takes and what it needs, and once you
// made a song here, how long your last one really took.
import React, { useEffect, useState } from 'react'
import { cc } from '../lib/api'
import { lastTook, SONG_MAKERS, type MadeSong, type SongMaker } from '../lib/songMaker'
import { WorkingDot } from './WorkingDot'

export function SongMakerChoice({ value, onChange, working }: { value: SongMaker; onChange: (m: SongMaker) => void; working: ReadonlySet<string> }) {
  const [songs, setSongs] = useState<MadeSong[]>([])
  const busy = working.has('music:songs') || working.has('music:acestep')
  useEffect(() => {
    if (busy) return
    let live = true
    const api = cc() as unknown as { musicHistory?: () => Promise<unknown> }
    void Promise.resolve(api.musicHistory?.()).then(l => { if (live && Array.isArray(l)) setSongs(l as MadeSong[]) }).catch(() => { /* no history: the plain times stay */ })
    return () => { live = false }
  }, [busy])
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4" role="group" aria-label="How to make the song" data-song-maker={value}>
      {SONG_MAKERS.map(m => {
        const on = value === m.id
        return (
          <button key={m.id} type="button" aria-pressed={on} data-song-choice={m.id} data-music-tab={m.id === 'acestep' ? m.id : undefined} onClick={() => onChange(m.id)}
            className={`card p-4 flex items-start gap-3 text-left hover:border-line-strong ${on ? '!border-accent' : ''}`}>
            <span className={`mt-0.5 size-4 shrink-0 rounded-full border ${on ? 'border-[5px] border-accent' : 'border-line-strong'}`} aria-hidden="true" />
            <span className="min-w-0">
              <span className="section-title flex items-center gap-2">{m.name}<WorkingDot on={working.has('music:' + m.id)} /></span>
              <span className="block text-body text-dim mt-1">{m.says}</span>
              <span className="block text-caption text-faint mt-1">{lastTook(songs, m.id) || m.time} {m.needs}</span>
            </span>
          </button>
        )
      })}
    </div>
  )
}
