// The picture cards on Create, and the coloured icon tile used where there is no honest picture to show.
import React, { useEffect, useState } from 'react'
import { ArrowRight, type LucideIcon } from 'lucide-react'
import { MediaThumb } from './MediaThumb'
import { cc } from '../lib/api'
import { CREATE_CHOICES, examplePath, examplesRoot, type CreateChoice } from '../lib/createChoices'

const TINTS = ['bg-sky-600', 'bg-violet-600', 'bg-rose-600', 'bg-orange-600', 'bg-emerald-600', 'bg-fuchsia-600', 'bg-blue-600', 'bg-teal-600'] as const
/** A friendly solid colour with a white icon, the same in light and dark. `n` picks the colour, so a list never repeats one next to itself. */
export function IconTile({ icon: Icon, n }: { icon: LucideIcon; n: number }) {
  return <span className={'grid h-10 w-10 shrink-0 place-items-center rounded-xl text-white transition-transform duration-200 group-hover:scale-105 motion-reduce:transform-none motion-reduce:transition-none ' + TINTS[n % TINTS.length]} aria-hidden="true"><Icon size={20} /></span>
}

/** One big choice: a real example, its name and a few words. A video example plays only while the card is pointed at or focused. */
function ChoiceCard({ c, file, onPick }: { c: CreateChoice; file: string | null; onPick: () => void }) {
  const [on, setOn] = useState(false)
  return (
    <button type="button" data-choice={c.id} onClick={onPick} onMouseEnter={() => setOn(true)} onMouseLeave={() => setOn(false)} onFocus={() => setOn(true)} onBlur={() => setOn(false)}
      className="card group overflow-hidden border border-line p-0 text-left active:scale-[0.99] motion-reduce:transform-none">
      <span className="relative block h-28 overflow-hidden bg-elevated xl:h-36">
        <span className="block h-full w-full transition-transform duration-300 group-hover:scale-105 motion-reduce:transform-none motion-reduce:transition-none">
          {file && <MediaThumb file={file} alt="" width={480} faces={c.faces} playing={on} label={false} className="h-full w-full" />}
        </span>
        {file && <span className="absolute right-2 bottom-2 rounded bg-black/70 px-2 py-0.5 text-micro font-medium text-white" title="Made with LimeSauce">Example</span>}
      </span>
      <span className="block px-4 py-3">
        <span className="flex items-center justify-between gap-2 text-section font-semibold text-ink">{c.label}<ArrowRight size={16} className="shrink-0 text-faint transition-colors group-hover:text-accent" aria-hidden="true" /></span>
        <span className="block text-body text-dim">{c.hint}</span>
      </span>
    </button>
  )
}

export function CreateCards({ onPick }: { onPick: (id: string) => void }) {
  const [root, setRoot] = useState('')
  useEffect(() => {
    let live = true
    Promise.resolve((cc() as any).promptLib?.('starters')).then((r: any) => { if (live) setRoot(examplesRoot(r?.starters)) }).catch(() => {})
    return () => { live = false }
  }, [])
  return (
    <div className="grid grid-cols-2 gap-4 lg:grid-cols-4" data-create-choices>
      {CREATE_CHOICES.map(c => <ChoiceCard key={c.id} c={c} file={examplePath(root, c.example)} onPick={() => onPick(c.to)} />)}
    </div>
  )
}
