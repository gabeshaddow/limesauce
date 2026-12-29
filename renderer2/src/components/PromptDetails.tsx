// One prompt, opened: what the side sheet of the prompt library shows. A large preview, the blanks to fill in with the
// words changing as you type, then one main button. Everything else (facts, tags, pictures, versions and tuning) is folded
// under a quiet heading. This file only draws; what the buttons do is in PromptLibrary.tsx.
import React, { useState } from 'react'
import { Check, ChevronDown, ChevronRight, Copy, CopyPlus, FlaskConical, Image as ImageIcon, MoreHorizontal, Pencil, Send, Square, Trash2, Wand2, X } from 'lucide-react'
import type { EvolveJob, PromptTarget } from '../lib/api'
import { MediaThumb } from './MediaThumb'
import { mediaRef } from '../lib/thumbs'
import { Pill, type PillTone } from './ui'
import { BlankFields, PromptText, StarterNotes } from './PromptPicker'
import { DialogDescription, DialogTitle } from '../design/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '../design/ui/dropdown-menu'
import { blanksOf, currentVersion, KIND_LABEL, kindOf, runsLine, settingsLine, whenWord, type CardPicture, type LibraryPrompt, type UseTarget } from '../lib/promptLibrary'

export type Preview = { runs: number; items: { url: string; type: 'image' | 'video'; file: string; ts: number; model: string }[] }

const SCORER_LABEL: Record<string, string> = {
  'yt-title': 'Scored by the YouTube title score',
  caption: 'Scored by the first-line score',
  judge: 'Scored by the local model against a written rubric',
}
export const STATUS: Record<EvolveJob['status'], { tone: PillTone; word: string }> = {
  queued: { tone: 'neutral', word: 'Queued' }, waiting: { tone: 'warn', word: 'Waiting for GPU' }, running: { tone: 'busy', word: 'Tuning' },
  done: { tone: 'ok', word: 'Tuned' }, error: { tone: 'bad', word: 'Failed' }, cancelled: { tone: 'neutral', word: 'Cancelled' }, interrupted: { tone: 'warn', word: 'Interrupted' },
}
export const isLive = (j: EvolveJob) => ['queued', 'waiting', 'running'].includes(j.status)

/** A quiet heading that opens and closes the part under it. */
export function Fold({ title, count, hint, open, onToggle, children, ...rest }: { title: string; count?: number; hint?: string; open: boolean; onToggle: () => void; children: React.ReactNode } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  const Arrow = open ? ChevronDown : ChevronRight
  return (
    <section className="border-t border-line">
      <button type="button" className="flex min-h-10 w-full items-center gap-2 text-left text-body font-medium text-dim hover:text-ink focus-visible:outline-2 focus-visible:outline-[var(--focus-ring)]" aria-expanded={open} onClick={onToggle} {...rest}>
        <Arrow size={14} aria-hidden="true" />{title}
        {count !== undefined && <span className="font-normal text-faint tabular-nums">{count}</span>}
        {hint && <span className="ml-auto truncate text-caption font-normal text-faint">{hint}</span>}
      </button>
      {open && <div className="space-y-3 pb-4">{children}</div>}
    </section>
  )
}

export interface DetailActions {
  copy: () => void
  use: (place: UseTarget) => void
  saveCopy: () => void
  improve?: () => void
  edit: () => void
  duplicate: () => void
  remove: () => void
  setTags: (tags: string[]) => void
  addTags: (typed: string) => void
  setPicture: (item: Preview['items'][number] | null) => void
  approve: (version: number) => void
  tune: (tries: number) => void
  cancelTune: (id: string) => void
  approveTune: (id: string, idx?: number) => void
}

/** The part that scrolls. */
export function PromptDetails({ prompt: p, picture, preview, jobs, values, targets, onValue, act }: {
  prompt: LibraryPrompt; picture: CardPicture | null; preview?: Preview; jobs: EvolveJob[]; values: Record<string, string>; targets: PromptTarget[]
  onValue: (name: string, value: string) => void; act: DetailActions
}) {
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const [tagInput, setTagInput] = useState('')
  const [tries, setTries] = useState(20)
  const fold = (id: string) => ({ open: !!open[id], onToggle: () => setOpen(o => ({ ...o, [id]: !o[id] })) })
  const cur = currentVersion(p)
  if (!cur) return null
  const kind = kindOf(p.target)
  const hasBlanks = blanksOf(cur).length > 0
  const live = jobs.find(isLive)
  const tags = p.tags || []
  const addTag = () => { const typed = tagInput; setTagInput(''); if (typed.trim()) act.addTags(typed) }
  const facts = !!(p.model || settingsLine(p.settings) || p.source)
  const pictures = !p.starter && (kind === 'image' || kind === 'video' || !!preview)
  // The key starts the next prompt at its top; which parts are unfolded is kept.
  return (
    <div key={p.id} className="@container min-h-0 flex-1 overflow-y-auto" data-pl-detail={p.id}>
      {picture && <MediaThumb file={mediaRef(picture.file, picture.url)} width={720} kind={picture.type} alt={(picture.type === 'video' ? 'Video' : 'Picture') + ' made with this prompt'} fit="contain" playing label={false} className="h-[min(38vh,320px)] w-full" />}
      <div className="space-y-4 p-4">
        <div>
          <div className="flex items-start gap-2">
            <DialogTitle className="min-w-0 flex-1 pr-0 break-words">{p.title}</DialogTitle>
            {live && <Pill tone={STATUS[live.status].tone}>{STATUS[live.status].word}</Pill>}
          </div>
          <DialogDescription>{p.starter ? p.starter.goodFor : p.feature ? `Built in. The app uses this prompt for ${p.feature}.` : `${targets.find(t => t.id === p.target)?.label || KIND_LABEL[kind]}, changed ${whenWord(p.updatedAt) || 'earlier'}`}</DialogDescription>
        </div>

        {hasBlanks && (
          <div className="space-y-3" data-pl-vars>
            <h3 className="text-section font-semibold">Fill in the blanks</h3>
            <BlankFields text={cur} values={values} onChange={onValue} onEnter={act.copy} />
          </div>
        )}
        <div className="space-y-2">
          <PromptText text={cur} values={values} className="max-h-[30vh]" data-pl-body />
          {hasBlanks && <p className="text-caption text-faint">The words change as you type. The {p.starter ? 'ready made prompt' : 'saved prompt'} keeps its blanks.</p>}
          {cur.negative && <p className="text-caption text-dim break-words"><span className="text-faint">Avoid: </span>{cur.negative}</p>}
        </div>

        <div className="border-b border-line">
          {p.starter && <Fold title="Tips and settings" {...fold('about')}><StarterNotes prompt={p} /></Fold>}
          {!p.starter && facts && (
            <Fold title="Settings and source" {...fold('about')}>
              <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1 text-caption" data-pl-facts>
                {p.model && <><dt className="text-faint">Model</dt><dd className="text-dim break-words">{p.model.name}</dd></>}
                {settingsLine(p.settings) && <><dt className="text-faint">Settings</dt><dd className="text-dim break-words">{settingsLine(p.settings)}</dd></>}
                {p.source && <><dt className="text-faint">Found at</dt><dd className="text-dim break-words">{p.source.url ? <a className="underline underline-offset-2 hover:text-ink" href={p.source.url} target="_blank" rel="noreferrer">{p.source.url}</a> : null}{p.source.by ? (p.source.url ? ', by ' : 'Written by ') + p.source.by : ''}</dd></>}
              </dl>
            </Fold>
          )}
          {!p.starter && (
            <Fold title="Tags" count={tags.length} {...fold('tags')}>
              <div className="flex flex-wrap items-center gap-2" data-pl-tags>
                {tags.map(t => (
                  <span key={t} className="chip min-h-7 inline-flex items-center gap-1">{t}
                    <button type="button" className="-my-1 -mr-2 grid h-6 w-6 place-items-center text-faint hover:text-ink" aria-label={'Remove tag ' + t} title="Remove tag" onClick={() => act.setTags(tags.filter(x => x !== t))}><X size={12} aria-hidden="true" /></button>
                  </span>
                ))}
                <input className="input input-sm w-[150px]" value={tagInput} placeholder="Add a tag" aria-label="Add a tag" maxLength={32} data-pl-tag-input
                  onChange={e => setTagInput(e.target.value)} onKeyDown={e => { if ((e.key === 'Enter' && !e.nativeEvent.isComposing) || e.key === ',') { e.preventDefault(); addTag() } }} onBlur={addTag} />
              </div>
            </Fold>
          )}
          {pictures && (
            <Fold title="Pictures made with it" count={preview?.items.length || 0} {...fold('pictures')}>
              <div className="space-y-2" data-pl-preview={preview ? preview.items.length : 'none'}>
                {preview && preview.items.length > 0 && (
                  <div className="grid grid-cols-3 gap-2 @lg:grid-cols-4">
                    {preview.items.map(it => (
                      <figure key={it.url} className="relative aspect-square overflow-hidden rounded-lg bg-elevated" title={[it.file, it.model, it.ts ? whenWord(new Date(it.ts).toISOString()) : ''].filter(Boolean).join(' · ')}>
                        <MediaThumb file={mediaRef(it.file, it.url)} kind={it.type} alt={(it.type === 'video' ? 'Video' : 'Image') + ' made with this prompt: ' + it.file} label={false} className="h-full w-full" />
                        <button type="button" className="btn btn-sm btn-icon absolute bottom-1 right-1" aria-label="Use as the card picture" title="Use as the card picture" onClick={() => act.setPicture(it)}><ImageIcon size={12} aria-hidden="true" /></button>
                      </figure>
                    ))}
                  </div>
                )}
                {p.preview && <p className="text-caption text-dim" data-pl-picture>{p.preview.missing ? 'The picture saved with this prompt is no longer on this PC.' : 'This prompt has its own picture on the card.'} <button type="button" className="min-h-6 underline underline-offset-2 hover:text-ink" onClick={() => act.setPicture(null)}>Take it off</button></p>}
                <p className="text-caption text-faint">{preview ? runsLine(preview.runs, preview.items.length) : p.preview ? 'Results made with this prompt show here.' : 'Nothing yet. A picture shows here once something made with this prompt is on this PC.'}</p>
              </div>
            </Fold>
          )}
          {!p.starter && (
            <Fold title="Versions" count={p.versions.length} hint={p.evaluator ? 'Can be tuned' : undefined} data-pl-versions {...fold('versions')}>
              {[...p.versions].reverse().map(v => (
                <div key={v.v} className="flex items-start gap-3 text-caption">
                  <span className="w-8 shrink-0 text-faint tabular-nums">v{v.v}</span>
                  <div className="min-w-0 flex-1">
                    <div className="whitespace-pre-wrap break-words text-dim line-clamp-6">{v.text}</div>
                    <div className="mt-0.5 text-faint">{v.source} · {whenWord(v.date)}{v.score != null ? ` · score ${v.score.toFixed(3)}` : ''}{v.note ? ` · ${v.note}` : ''}</div>
                  </div>
                  {v.approved ? <Pill tone="ok">In use</Pill> : <button type="button" className="btn btn-sm shrink-0" onClick={() => act.approve(v.v)}><Check size={12} aria-hidden="true" /> Use this version</button>}
                </div>
              ))}
              {p.evaluator && (
                <div className="space-y-2 rounded-xl border border-line p-3" data-pl-tune>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="min-w-[12ch] flex-1 text-body font-medium">Tune this prompt</span>
                    <label className="flex items-center gap-2 text-caption text-dim">Tries
                      <input type="number" min={1} max={60} value={tries} onChange={e => setTries(Math.max(1, Math.min(60, Number(e.target.value) || 20)))} className="input input-sm w-16" aria-label="How many wordings to try" /></label>
                    <button type="button" className="btn btn-sm" disabled={!!live} onClick={() => act.tune(tries)}><FlaskConical size={12} aria-hidden="true" /> Tune</button>
                  </div>
                  <p className="text-caption text-faint">Tries new wordings in the background and scores each one. It waits while the GPU or the local model is busy, and nothing changes until you approve a winner. {SCORER_LABEL[p.evaluator] ? SCORER_LABEL[p.evaluator] + '.' : ''}</p>
                  {jobs.slice(0, 3).map(j => <EvolveCard key={j.id} job={j} onCancel={() => act.cancelTune(j.id)} onApprove={idx => act.approveTune(j.id, idx)} />)}
                </div>
              )}
            </Fold>
          )}
        </div>
      </div>
    </div>
  )
}

/** The buttons at the foot of the sheet, always in view: the main one, Copy, and the rest in a menu. */
export function DetailButtons({ prompt: p, places, act }: { prompt: LibraryPrompt; places: UseTarget[]; act: DetailActions }) {
  const first = places[0]
  return (
    <div className="flex items-center gap-2" data-pl-actions>
      {first && <button type="button" className="btn btn-accent btn-lg min-w-0 flex-1 justify-center" onClick={() => act.use(first)} title={first.hint} data-pl-use={first.id}><Send size={14} aria-hidden="true" /> Use in {first.label}</button>}
      <button type="button" className={'btn btn-lg justify-center ' + (first ? '' : 'btn-accent flex-1')} onClick={act.copy} data-pl-copy><Copy size={14} aria-hidden="true" /> Copy</button>
      {/* Drawn over the sheet, so it sits above it (the sheet is at 91). */}
      <DropdownMenu>
        <DropdownMenuTrigger asChild><button type="button" className="btn btn-icon !h-10 !min-h-10 !w-10" aria-label="More for this prompt" title="More" data-pl-use-more><MoreHorizontal size={16} aria-hidden="true" /></button></DropdownMenuTrigger>
        <DropdownMenuContent className="z-[95]" side="top" data-pl-menu>
          {places.slice(1).map(t => <DropdownMenuItem key={t.id} onSelect={() => act.use(t)} title={t.hint}><Send size={14} aria-hidden="true" /> Use in {t.label}</DropdownMenuItem>)}
          {p.starter && <DropdownMenuItem onSelect={act.saveCopy} data-pl-save-copy><CopyPlus size={14} aria-hidden="true" /> Save a copy to your prompts</DropdownMenuItem>}
          {act.improve && <DropdownMenuItem onSelect={act.improve} title="Rewrite this prompt with the local model. You choose whether to save the result."><Wand2 size={14} aria-hidden="true" /> Improve the words</DropdownMenuItem>}
          {!p.starter && <>
            <DropdownMenuItem onSelect={act.edit} data-pl-edit><Pencil size={14} aria-hidden="true" /> Edit</DropdownMenuItem>
            <DropdownMenuItem onSelect={act.duplicate} data-pl-duplicate><CopyPlus size={14} aria-hidden="true" /> Duplicate</DropdownMenuItem>
            {!p.feature && <><DropdownMenuSeparator /><DropdownMenuItem onSelect={act.remove} data-pl-delete><Trash2 size={14} aria-hidden="true" /> Delete</DropdownMenuItem></>}
          </>}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

function EvolveCard({ job, onCancel, onApprove }: { job: EvolveJob; onCancel: () => void; onApprove: (idx?: number) => void }) {
  const s = STATUS[job.status]
  const live = isLive(job)
  const proposed = Math.max(0, job.leaderboard.length - 1)
  return (
    <div className="rounded-lg bg-elevated p-3 text-caption space-y-2" data-evolve={job.id}>
      <div className="flex flex-wrap items-center gap-2">
        <Pill tone={s.tone}>{s.word}</Pill>
        <span className="text-faint">{proposed} of {job.candidates} wordings tried · {job.evals} scored{job.budget ? ` of up to ${job.budget}` : ''}</span>
        <span className="flex-1" />
        {live && <button className="btn btn-sm" onClick={onCancel}><Square size={12} aria-hidden="true" /> Cancel</button>}
        {job.status === 'done' && job.best && job.approvedIdx == null && <button className="btn btn-sm" onClick={() => onApprove()}><Check size={12} aria-hidden="true" /> Approve winner</button>}
        {job.approvedVersion && <Pill tone="ok">Approved as v{job.approvedVersion}</Pill>}
      </div>
      {job.stage && <div className="text-dim">{job.stage}</div>}
      {job.error && <div className="text-bad">{job.error}</div>}
      {(job.baseline != null || job.best) && <div className="text-dim">Score before {job.baseline != null ? job.baseline.toFixed(3) : 'not known'}, best so far {job.best ? job.best.score.toFixed(3) : 'not known'}</div>}
      {job.leaderboard.length > 0 && (
        <ol className="space-y-1">
          {job.leaderboard.slice(0, 5).map((c, i) => (
            <li key={c.idx} className="flex items-start gap-2">
              <span className="w-12 shrink-0 tabular-nums">{c.score.toFixed(3)}{c.full ? '' : '*'}</span>
              <span className="flex-1 min-w-0 line-clamp-2" title={c.text}>{c.idx === 0 ? '(your current prompt) ' : ''}{c.text}</span>
              {job.status === 'done' && c.idx !== 0 && job.approvedIdx == null && i > 0 && <button className="btn btn-sm btn-ghost" onClick={() => onApprove(c.idx)}>Approve this</button>}
            </li>
          ))}
        </ol>
      )}
      {job.leaderboard.some(c => !c.full) && <div className="text-faint">* scored on a small sample only</div>}
    </div>
  )
}
