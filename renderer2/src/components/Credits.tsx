// Credits: everyone whose work LimeSauce runs, ships or learned from (config/credits.json, guarded by
// tests/credits-guard.test.cjs). One window, opened from Settings, the profile menu and Ctrl K.
import React, { useEffect, useId, useMemo, useState } from 'react'
import { Coffee, ExternalLink, Search } from 'lucide-react'
import maker from '../../../config/maker.json' with { type: 'json' }
import { Button, EmptyState } from './ui'
import { Seg } from './fields'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../design/ui/dialog'
import { cc } from '../lib/api'
import { LimeSauceLogo } from './brand/LimeSauceLogo'
import {
  CREDITS_OPEN, CREDIT_GROUPS, FILTERS, KIND_WORDS, countCredits, creditLine, filterCredits, openCredits,
  type Credit, type CreditFilter,
} from '../lib/credits'

/** The person who made LimeSauce: a coffee, and where to follow (config/maker.json). */
function MakerLinks() {
  if (!maker.coffeeUrl && !maker.follow.length) return null
  return (
    <section className="rounded-lg border border-line bg-elevated p-3" aria-label="Support and follow" data-maker-links>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-body text-ink"><span className="font-medium">LimeSauce is free.</span> <span className="text-dim">If it helps you, say hi or buy me a coffee.</span></p>
        {maker.coffeeUrl && <Button size="small" onClick={() => cc().openExternal(maker.coffeeUrl)} data-maker-coffee><Coffee size={14} aria-hidden="true" /> Buy me a coffee</Button>}
      </div>
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
        {maker.follow.map(f => <li key={f.url}>
          <button type="button" className="group inline-flex min-h-6 items-center gap-1 text-caption text-dim hover:text-ink" onClick={() => cc().openExternal(f.url)} title={f.url} data-maker-follow={f.place}>
            <span className="font-medium text-ink">{f.place}</span> {f.handle}<ExternalLink size={12} className="shrink-0 text-faint group-hover:text-ink" aria-hidden="true" />
          </button>
        </li>)}
      </ul>
    </section>
  )
}

function CreditRow({ c }: { c: Credit }) {
  return (
    <li className="py-2 border-t border-line first:border-t-0" data-credit={c.name}>
      <div className="flex flex-wrap items-baseline gap-x-2 min-w-0">
        {c.url ? (
          <button type="button" className="group inline-flex min-h-6 items-center gap-1 text-body font-medium text-ink hover:underline underline-offset-2 text-left" onClick={() => cc().openExternal(c.url)} title={c.url}>
            {c.name}<ExternalLink size={12} className="text-faint group-hover:text-ink shrink-0" aria-hidden="true" />
            <span className="sr-only">(opens {c.url})</span>
          </button>
        ) : <span className="text-body font-medium text-ink">{c.name}</span>}
        {c.kind !== 'uses' && <span className="text-caption text-faint shrink-0">{KIND_WORDS[c.kind]}</span>}
        {c.within && <span className="text-caption text-faint shrink-0">inside {c.within}</span>}
      </div>
      <p className="text-caption text-dim mt-0.5">{creditLine(c)}</p>
      <p className="text-caption text-faint mt-0.5">{c.use}</p>
      {c.limits && <p className="text-caption text-warn mt-0.5" data-credit-limits><span className="font-medium">Licence limits:</span> {c.limits}</p>}
    </li>
  )
}

/** The whole list: search, a filter and every group. */
export function CreditsList({ startFilter = 'all' }: { startFilter?: CreditFilter }) {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<CreditFilter>(startFilter)
  const searchId = useId()
  const groups = useMemo(() => filterCredits(CREDIT_GROUPS, query, filter), [query, filter])
  const shown = groups.reduce((n, g) => n + g.items.length, 0)
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3" data-credits>
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={searchId} className="sr-only">Search credits</label>
        <div className="relative flex-1 min-w-[200px]">
          <Search size={14} className="absolute left-2 top-1/2 -translate-y-1/2 text-faint" aria-hidden="true" />
          <input id={searchId} className="input w-full !pl-8" placeholder="Search by name, maker or licence" value={query} onChange={e => setQuery(e.target.value)} />
        </div>
        <Seg label="Show" value={filter} options={FILTERS} onChange={setFilter} />
      </div>
      <p className="text-caption text-faint" role="status">{shown} {shown === 1 ? 'credit' : 'credits'}</p>
      <div className="min-h-0 flex-1 overflow-y-auto pr-1 -mr-1">
        {groups.length === 0 ? (
          <EmptyState title="Nothing matches" body="Try another word, or show all credits." action={<Button size="small" onClick={() => { setQuery(''); setFilter('all') }}>Show all</Button>} />
        ) : groups.map(g => (
          <section key={g.title} className="mb-6 last:mb-0" aria-label={g.title}>
            <h3 className="section-title mb-2">{g.title} <span className="text-faint font-normal">{g.items.length}</span></h3>
            <ul className="rounded-lg border border-line bg-elevated px-3">
              {g.items.map(c => <CreditRow key={c.name} c={c} />)}
            </ul>
          </section>
        ))}
      </div>
      <p className="text-caption text-faint">Model weights, outside programs and characters never ship inside LimeSauce. They are found or downloaded on your PC, from their own pages, under their own licences. The full list with links is in THIRD-PARTY-NOTICES.md.</p>
    </div>
  )
}

/** The Settings group: counts and the button that opens the window. */
export function Credits() {
  const n = countCredits()
  return (
    <div className="flex flex-col gap-3">
    <MakerLinks />
    <div className="flex flex-wrap items-center justify-between gap-3" data-credits-summary>
      <p className="text-caption text-dim">{n.uses} programs, models, libraries, fonts and services in use, {n.ideas} ideas and look references. {n.limits} have licence limits.</p>
      <Button size="small" onClick={() => openCredits()} data-open-credits>See all credits</Button>
    </div>
    </div>
  )
}

/** One host, mounted by App. Anything can open it with openCredits() from lib/credits. */
export function CreditsHost() {
  const [open, setOpen] = useState<{ filter: CreditFilter; n: number } | null>(null)
  useEffect(() => {
    const on = (e: Event) => { const d = (e as CustomEvent<{ filter?: CreditFilter }>).detail || {}; setOpen({ filter: d.filter || 'all', n: Date.now() }) }
    window.addEventListener(CREDITS_OPEN, on)
    return () => window.removeEventListener(CREDITS_OPEN, on)
  }, [])
  return (
    <Dialog open={!!open} onOpenChange={o => { if (!o) setOpen(null) }}>
      {open && (
        <DialogContent className="flex h-[min(820px,88vh)] w-[min(880px,calc(100vw-32px))] flex-col gap-4" data-credits-dialog>
          <div className="pr-8 flex flex-col gap-3">
            <LimeSauceLogo size={28} />
            <div>
            <DialogTitle>Credits</DialogTitle>
            <DialogDescription>Every program, model, library, font and service LimeSauce runs or ships, and the work it learned from. Thank you.</DialogDescription>
            </div>
          </div>
          <MakerLinks />
          <CreditsList key={open.n} startFilter={open.filter} />
        </DialogContent>
      )}
    </Dialog>
  )
}
