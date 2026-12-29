// The things a clip can look like, shown as short films: caption looks, layouts, and what clippers do. Every film is
// a real export of our own drawn people (scripts/clip-examples) and only plays while it is on screen.
import React from 'react'
import { Ban, Check } from 'lucide-react'
import { LazyVideo } from './LazyVideo'
import { fileUrl } from '../lib/fileUrl'
import { createPlaySlots } from '../lib/playSlots'
import type { CaptionChoice, CaptionId, LayoutChoice, Reframe } from '../lib/clipper'

/** These films are tiny (324 pixels wide), so the ones on screen may all move together. */
const films = createPlaySlots(12)
const still = (f: string) => fileUrl(f.replace(/\.mp4$/, '.jpg'))

function Tile({ on, label, hint, sample, onPick, first, zoom = '' }: { zoom?: string; on: boolean; label: string; hint: string; sample: string | null; onPick(): void; first?: React.ReactNode }) {
  return (
    <button type="button" role="radio" aria-checked={on} onClick={onPick} title={hint}
      className="group min-w-0 rounded-xl text-left outline-none focus-visible:ring-2 focus-visible:ring-accent" data-look-tile={label}>
      <span className={'relative block aspect-[9/14] overflow-hidden rounded-xl bg-black transition-transform duration-200 group-hover:scale-[1.02] motion-reduce:transition-none motion-reduce:transform-none ' + (on ? 'ring-[3px] ring-accent' : 'ring-1 ring-line group-hover:ring-line-strong')}>
        {sample ? <LazyVideo src={fileUrl(sample)} poster={still(sample)} slots={films} label={label + '. ' + hint} className={'pointer-events-none h-full w-full object-cover ' + zoom} /> : first}
        {on && <span className="absolute right-2 top-2 grid h-5 w-5 place-items-center rounded-full bg-accent text-bg"><Check size={12} strokeWidth={3} aria-hidden="true" /></span>}
      </span>
      <span className={'mt-2 block truncate text-caption ' + (on ? 'font-semibold text-ink' : 'text-dim group-hover:text-ink')}>{label}</span>
    </button>
  )
}

export function LookGallery({ looks, value, onPick, className = 'grid-cols-[repeat(auto-fill,minmax(92px,1fr))]' }: { looks: CaptionChoice[]; value: CaptionId | null; onPick(id: CaptionId): void; className?: string }) {
  return (
    <div role="radiogroup" aria-label="Caption look" className={'grid gap-3 ' + className} data-look-gallery>
      {looks.map(l => <Tile key={l.id} zoom="origin-[50%_64%] scale-[1.42]" on={value === l.id} label={l.label} hint={l.hint} sample={l.sample} onPick={() => onPick(l.id)} />)}
      <Tile on={value === 'none'} label="No words" hint="Nothing is written on the clip" sample={null} onPick={() => onPick('none')} first={<span className="grid h-full place-items-center bg-elevated text-faint"><Ban size={24} aria-hidden="true" /></span>} />
    </div>
  )
}

/** Layouts. "manual" is a frame somebody moved by hand, which is still the frame of "Follow the face". */
export function LayoutGallery({ layouts, value, onPick, className = 'grid-cols-[repeat(auto-fill,minmax(92px,1fr))]' }: { layouts: LayoutChoice[]; value: Reframe; onPick(id: Reframe): void; className?: string }) {
  const at = value === 'manual' || value === 'center' ? 'face' : value
  return (
    <div role="radiogroup" aria-label="Layout" className={'grid gap-3 ' + className} data-layout-gallery>
      {layouts.map(l => <Tile key={l.id} on={at === l.id} label={l.label} hint={l.hint} sample={l.sample} onPick={() => onPick(l.id)} />)}
    </div>
  )
}

const SHOWS = [
  { id: 'long-to-clips', title: 'Long video in, clips out', says: 'The best moments, each its own clip.' },
  { id: 'before-after', title: 'Fill the phone', says: 'The frame finds the person talking.' },
  { id: 'headline', title: 'Say why to stay', says: 'A short headline in the first second.' },
  { id: 'captions', title: 'Words that light up', says: 'Many people watch with no sound.' },
  { id: 'pauses', title: 'Cut the quiet parts', says: 'No waiting, so nobody scrolls away.' },
  { id: 'safe-place', title: 'Keep words in the clear', says: 'Away from the buttons on the phone.' },
]
/** What clippers do, in six little films. dir = where the films are (next to the look samples). */
export function ClipperShow({ dir }: { dir: string | null }) {
  if (!dir) return null
  return (
    <section aria-labelledby="clipper-show" data-clipper-show>
      <h2 id="clipper-show" className="section-title mb-3">What clippers do</h2>
      <ul className="grid grid-cols-2 gap-4 @3xl:grid-cols-3">
        {SHOWS.map(s => (
          <li key={s.id} className="card overflow-hidden">
            <LazyVideo src={fileUrl(`${dir}/do-${s.id}.mp4`)} poster={still(`${dir}/do-${s.id}.mp4`)} slots={films} label={s.title + '. ' + s.says} className="aspect-[4/3] w-full bg-black object-cover" />
            <div className="p-4"><h3 className="text-body font-semibold">{s.title}</h3><p className="text-caption text-dim">{s.says}</p></div>
          </li>
        ))}
      </ul>
    </section>
  )
}
