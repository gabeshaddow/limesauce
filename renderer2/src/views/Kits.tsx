// People page (Library > People; "kits" is its inside name): one card per singer, person, client or channel.
// New person asks a name and a type. The rest (face, voice, story, colours, style) is added on their card later,
// one tile at a time. Files are copied into their folder; originals are never moved.
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft, BookOpen, ChevronDown, Clapperboard, FolderKanban, FolderOpen, ImagePlus, Mic, Palette, Plus, Save, Smile, Sparkles, X, type LucideIcon } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../design/ui/dialog'
import { MediaThumb } from '../components/MediaThumb'
import { PageHeader, PageLoading } from '../components/ui'
import { ExamplePerson, LoadFailed, PersonCan, PersonCard, ShowExample, lookOf } from '../components/HowItWorks'
import { PERSON_LINE, PROJECT_OR_PERSON } from '../lib/howItWorks'
import { jobsApi } from '../lib/jobs'
import { kitsApi, kitsChanged, fileUrl, baseName, isTodo, readColors, sheetJobOf, sheetStopped, KIND_WORDS, OPEN_PAGE_EVENT, type Kit, type KitKind, type KitSummary, type KitSlot } from '../lib/kits'
import { usePoll } from '../lib/visibility'

const input = 'input w-full'
const blankIfTodo = (v?: string | null) => (isTodo(v) ? '' : String(v))

export function Kits() {
  const [list, setList] = useState<KitSummary[] | null>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  const [failed, setFailed] = useState('')
  const [making, setMaking] = useState(false)
  const start = () => setMaking(true)
  const load = useCallback(async () => { const r = await kitsApi.list(); setFailed(r.ok ? '' : r.locked ? 'Unlock LimeSauce first.' : r.error || 'Could not load your people.'); setList(l => r.ok ? r.kits || [] : (!r.locked && l) || []) }, [])
  // Reads again when the page comes back, so a list that was locked or a new face shows by itself.
  usePoll(load, 20000)
  if (openId) return <KitPage key={openId} id={openId} onBack={() => { setOpenId(null); load() }} />
  if (!list) return <PageLoading title="People" label="Loading your people" />
  const empty = list.length === 0
  return (
    <div className="page"><div className="page-inner space-y-6" data-width="wide">
      <PageHeader title="People" sub={PERSON_LINE} actions={!empty && <><ShowExample of="person" onStart={start} /><button className="btn btn-accent" onClick={start} data-new-kit><Plus size={14} /> New person</button></>} />
      {failed && <div className="flex flex-wrap items-center gap-3"><p className="text-body text-dim" role="status">{failed}</p><button type="button" className="btn btn-sm" onClick={() => void load()}>Try again</button></div>}
      {empty && !failed && <section className="space-y-6" data-people-empty>
        <div className="card grid max-w-[720px] items-center gap-6 p-6 sm:grid-cols-[260px_1fr]">
          <ExamplePerson />
          <div className="space-y-6">
            <div className="space-y-3"><h2 className="text-title font-semibold">Who is it for?</h2><p className="text-body text-dim">A singer, a client or a channel.</p>
              <button className="btn btn-accent btn-lg" onClick={start} data-new-kit><Plus size={16} /> New person</button></div>
            <PersonCan />
          </div>
        </div>
        <p className="flex flex-wrap items-center gap-2 text-body text-dim"><FolderKanban size={16} aria-hidden="true" /> {PROJECT_OR_PERSON.project} <button type="button" className="btn btn-sm" onClick={() => window.dispatchEvent(new CustomEvent(OPEN_PAGE_EVENT, { detail: 'projects' }))}>{PROJECT_OR_PERSON.projectGo}</button></p>
      </section>}
      <div className="grid gap-4 grid-cols-[repeat(auto-fill,minmax(230px,1fr))] empty:hidden" data-kits-list>
        {list.map(k => <button key={k.id} type="button" onClick={() => setOpenId(k.id)} className="card h-full text-left active:scale-[0.98]" aria-label={`Open ${k.name}`} data-kit={k.id}><SavedCard k={k} /></button>)}
      </div>
      <NewKit open={making} onClose={() => setMaking(false)} onMade={(id) => { setMaking(false); load(); setOpenId(id) }} />
    </div></div>
  )
}

const facePicture = (file: string | null | undefined, name: string) => file ? <MediaThumb file={file} alt={name} width={480} faces label={false} className="h-full w-full" /> : undefined
const cardOf = (k: Kit) => ({ colors: k.brand.colors.map(c => c.hex), voice: blankIfTodo(k.voice.tone), about: blankIfTodo(k.about) || blankIfTodo(k.backstory) })
/** The list has the name and the face; the colours and the story come from the person's own file. */
function SavedCard({ k }: { k: KitSummary }) {
  const [full, setFull] = useState<Kit | null>(null)
  useEffect(() => { let live = true; void kitsApi.get(k.id).then(r => { if (live && r.ok && r.kit) setFull(r.kit) }).catch(() => {}); return () => { live = false } }, [k.id, k.updatedAt])
  return <PersonCard name={k.name} kind={k.kind} picture={facePicture(k.face, k.name)} {...(full ? cardOf(full) : { voice: blankIfTodo(k.voiceTone), about: blankIfTodo(k.about) })} />
}

function NewKit({ open, onClose, onMade }: { open: boolean; onClose: () => void; onMade: (id: string) => void }) {
  // Radix puts the cursor in the name. The button that opened it gets the focus back.
  const button = useRef<HTMLElement | null>(null), was = useRef(false)
  if (open && !was.current) button.current = document.activeElement as HTMLElement | null
  was.current = open
  const [name, setName] = useState('')
  const [kind, setKind] = useState<KitKind>('artist')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (open) { setName(''); setErr('') } }, [open])
  const make = async () => {
    if (!name.trim() || busy) return
    setBusy(true)
    try { const r = await kitsApi.create({ name: name.trim(), kind }); if (r.ok && r.kit) { kitsChanged(); onMade(r.kit.id) } else setErr(r.error || 'Could not save this person.') } finally { setBusy(false) }
  }
  return (
    <Dialog open={open} onOpenChange={o => { if (!o) onClose() }}>
      <DialogContent className="w-[min(420px,calc(100vw-32px))]" data-new-person-form onCloseAutoFocus={e => { e.preventDefault(); if (button.current?.isConnected) button.current?.focus() }}>
        <DialogTitle>Who is it?</DialogTitle><DialogDescription>You can add their face and voice next.</DialogDescription>
        <form className="mt-4 space-y-4" onSubmit={e => { e.preventDefault(); void make() }}>
          <input className={input + ' !min-h-10'} placeholder="Name" aria-label="Name" value={name} maxLength={80} onChange={e => setName(e.currentTarget.value)} />
          <div className="grid grid-cols-4 gap-2" role="group" aria-label="What are they?">
            {KIND_WORDS.map(([id, label]) => { const [I] = lookOf(id); return <button key={id} type="button" className="btn flex-col justify-center gap-1 !rounded-xl !px-2 !py-3" aria-pressed={kind === id} onClick={() => setKind(id)}><I size={20} aria-hidden="true" />{label}</button> })}
          </div>
          {err && <p className="text-caption text-bad" role="alert">{err}</p>}
          <button type="submit" className="btn btn-accent btn-lg w-full justify-center" disabled={!name.trim() || busy}>Make</button>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function Thumbs({ files, kitId, faces, onRemove }: { files: string[]; kitId: string; faces?: boolean; onRemove: (file: string) => void }) {
  if (!files.length) return null
  return <div className="flex flex-wrap gap-2">{files.map(f => <div key={f} className="relative" title={baseName(f)} data-kit-file={kitId}><MediaThumb file={f} alt={baseName(f)} width={320} faces={faces} className="h-24 w-40 rounded-lg" />
    <button type="button" className="absolute right-1 top-1 grid h-6 w-6 place-items-center rounded-full border border-line bg-surface text-ink" aria-label={`Take ${baseName(f)} off this card`} title="Take it off this card. The file stays in their folder." onClick={() => onRemove(f)} data-take-off><X size={14} aria-hidden="true" /></button></div>)}</div>
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="block"><span className="field-label mb-2 block">{label}</span>{children}</label>
}

type TileId = 'face' | 'voice' | 'story' | 'colors' | 'style'
/** The tiles on a person's card. `use` says what the part is for, and only what is true (tests/howItWorks.test.ts). */
const TILES: { id: TileId; label: string; icon: LucideIcon; use: string }[] = [
  { id: 'face', label: 'Face', icon: Smile, use: 'Figgsfield uses the first photo.' },
  { id: 'voice', label: 'Voice', icon: Mic, use: 'Scripts sound like this.' },
  { id: 'story', label: 'Story', icon: BookOpen, use: 'Scripts read this first.' },
  { id: 'colors', label: 'Colours', icon: Palette, use: 'The Thumbnail maker can use the colours. Fonts and the logo are only kept here.' },
  { id: 'style', label: 'Style', icon: Clapperboard, use: 'Figgsfield and talking videos read how to move. Pictures and videos are only kept here.' },
]

/** Reading voices the talking video is timed for (character-reel.cjs KOKORO_WPS). Any other voice name can be typed. */
const VOICES: [string, string][] = [['am_michael', 'Michael, American man'], ['am_onyx', 'Onyx, American man'], ['bm_george', 'George, British man']]

function KitPage({ id, onBack }: { id: string; onBack: () => void }) {
  const [kit, setKit] = useState<Kit | null>(null)
  const [draft, setDraft] = useState<Record<string, any>>({})
  const [msg, setMsg] = useState('')
  const [tile, setTile] = useState<TileId>('face')
  const [more, setMore] = useState(false)
  const [picking, setPicking] = useState('#FF7A59')
  const [failed, setFailed] = useState('')
  // One thing at a time: a second press while something saves or starts does nothing.
  const [busy, setBusy] = useState(false)
  // Pictures from every side are being made: the job, and when the ones on the card were made. The card watches both.
  const [turning, setTurning] = useState<{ job: string; at: string } | null>(null)
  const lost = useRef(0)
  const load = useCallback(async () => { const r = await kitsApi.get(id); if (r.ok && r.kit) {
    const at = String(r.kit.characterSheet.at || '')
    setKit(r.kit); setDraft(toDraft(r.kit)); setFailed('')
    // Still being made from before this page was opened: watch it again, so it is not started twice.
    const jobs = await jobsApi.list().catch(() => null), job = jobs?.ok && sheetJobOf(jobs.jobs || [], id)
    if (job) { setTurning(t => t || { job: job.id, at }); setMsg('Their pictures from every side are still being made.') }
  } else setFailed(r.locked ? 'Unlock LimeSauce first.' : r.error || 'Could not load this person.') }, [id])
  useEffect(() => { load() }, [load])
  usePoll(async () => {
    if (!turning) return
    // The job is read before the card: a finished job has already put its pictures there.
    const jobs = await jobsApi.list().catch(() => null), r = await kitsApi.get(id)
    if (r.ok && r.kit && String(r.kit.characterSheet.at || '') !== turning.at) { setKit(r.kit); setTurning(null); setMsg('Their new pictures are here.'); kitsChanged(); return }
    if (!r.ok || !jobs?.ok) return
    const job = (jobs.jobs || []).find(j => j.id === turning.job)
    lost.current = job ? 0 : lost.current + 1
    const why = job || lost.current > 2 ? sheetStopped(job) : ''
    if (why) { setTurning(null); setMsg(why) }
  }, 3000, turning !== null)
  if (!kit) return failed ? <LoadFailed title="Person" back="People" why={failed} onBack={onBack} onRetry={load} /> : <PageLoading title="Person" label="Loading their card" />
  const set = (k: string, v: string) => { setMsg(''); setDraft(d => ({ ...d, [k]: v })) }
  const once = async <T,>(fn: () => Promise<T>): Promise<T | undefined> => { if (busy) return undefined; setBusy(true); try { return await fn() } finally { setBusy(false) } }
  const add = (slot: KitSlot) => once(async () => { const r = await kitsApi.addFile(kit.id, slot); if (r.ok && r.kit) { setKit(r.kit); kitsChanged(); setMsg('Added.') } else if (!r.cancelled) setMsg(r.error || 'Could not add the file.') })
  // Files are listed by their place in the person's folder. Taking one off never deletes it (kits-core.cjs removeFile).
  const takeOff = (file: string) => once(async () => { const r = await kitsApi.removeFile(kit.id, file.slice(kit.folder.length + 1)); if (r.ok && r.kit) { setKit(r.kit); kitsChanged(); setMsg('Taken off. The file is still in their folder.') } else setMsg(r.error || 'Could not take it off.') })
  const save = () => once(async () => {
    const { bad } = readColors(draft.colors)
    if (bad) { setTile('colors'); setMsg(`${bad} is not a colour code. Use Pick a colour.`); return false }
    const r = await kitsApi.save(kit.id, fromDraft(draft, kit)); if (r.ok && r.kit) { setKit(r.kit); setDraft(toDraft(r.kit)); kitsChanged(); setMsg('Saved.'); return true } setMsg(r.error || 'Could not save.'); return false
  })
  const saved = toDraft(kit), changed = Object.keys(saved).some(k => (draft[k] ?? '') !== saved[k])
  // Going back never loses what was typed: it is saved first, and the page stays open if that fails.
  const back = async () => { if (!changed || await save()) onBack() }
  const sheet = () => once(async () => { const r = await kitsApi.sheet(kit.id); if (r.ok) { lost.current = 0; setTurning({ job: r.id || '', at: String(kit.characterSheet.at || '') }) } setMsg(r.ok ? 'Started. Watch it at the top right.' : r.error || 'Could not start.') })
  const reveal = async () => { const r = await kitsApi.reveal(kit.id); if (!r.ok) setMsg(r.error || 'Could not open the folder.') }
  const has: Record<TileId, boolean> = {
    face: kit.files.faces.length > 0, voice: !!(saved.tone || saved.kokoro), story: !!saved.backstory,
    colors: !!(saved.colors || saved.fonts || kit.files.logo), style: !!(kit.files.styleRefs.length || saved.motionNote),
  }
  // The fireplace maker is gone, so its two empty boxes are not something to fill in.
  const todo = kit.todo.filter(t => !/fireplace/i.test(t.where))
  const open = TILES.find(t => t.id === tile)!
  return (
    <div className="page"><div className="page-inner space-y-6" data-width="wide" data-kit-page={kit.id}>
      <button className="btn btn-ghost btn-sm mb-2" onClick={() => void back()} data-kit-back><ArrowLeft size={14} /> People</button>
      <PageHeader title={kit.name} sub="Add what you like. You can skip any of it." actions={<button className={`btn ${changed ? 'btn-accent' : ''}`} onClick={() => void save()} disabled={!changed || busy} data-kit-save><Save size={14} /> {changed ? 'Save' : 'Saved'}</button>} />
      {msg && <p className="text-caption text-dim" role="status">{msg}</p>}
      <div className="grid items-start gap-6 md:grid-cols-[260px_minmax(0,1fr)]">
        <div><PersonCard name={kit.name} kind={kit.kind} picture={facePicture(kit.files.faces[0] || kit.files.sheet, kit.name)} {...cardOf(kit)} /></div>
        <div className="space-y-4">
          <div className="grid grid-cols-3 gap-2 lg:grid-cols-5" role="group" aria-label={`Parts of ${kit.name}'s card`}>
            {TILES.map(t => <button key={t.id} type="button" className="btn relative flex-col justify-center gap-1 !rounded-xl !px-2 !py-3" aria-pressed={tile === t.id} onClick={() => setTile(t.id)} data-person-tile={t.id}>
              <t.icon size={20} aria-hidden="true" />{t.label}<span className={`text-caption font-normal ${has[t.id] ? 'text-ok' : 'text-faint'}`}>{has[t.id] ? 'Added' : 'Add'}</span>
            </button>)}
          </div>
          <section className="card space-y-4 p-4" aria-label={open.label} data-person-part={tile}>
            <div><h2 className="section-title">{open.label}</h2><p className="text-caption text-dim">{open.use}</p></div>
            {tile === 'face' && <>
              <Thumbs files={kit.files.faces} kitId={kit.id} faces onRemove={takeOff} />
              <div className="flex flex-wrap gap-2"><button className={`btn ${kit.files.faces.length || changed ? '' : 'btn-accent'}`} onClick={() => add('face')}><ImagePlus size={14} /> Add a face photo</button>
                {kit.files.faces.length > 0 && <button className="btn" onClick={sheet} disabled={busy || turning !== null} title="Makes new pictures of the first face from the front and the side, on this PC"><Sparkles size={14} /> Show them from every side</button>}</div>
              {kit.files.sheet && <div><img src={fileUrl(kit.files.sheet)} alt={`${kit.name} from every side`} className="w-full rounded-lg bg-elevated" />
                {kit.characterSheet.model && <p className="mt-2 text-caption text-faint">Made with {kit.characterSheet.model}{kit.characterSheet.check ? `. Check: ${kit.characterSheet.check}` : ''}</p>}</div>}
            </>}
            {tile === 'voice' && <>
              <Field label="How do they talk?"><input className={input} value={draft.tone} onChange={e => set('tone', e.currentTarget.value)} placeholder="Warm and funny" /></Field>
              <Field label="Voice for talking videos"><input className={input} list="person-voices" value={draft.kokoro} onChange={e => set('kokoro', e.currentTarget.value)} placeholder="Pick a voice" /></Field>
              <datalist id="person-voices">{VOICES.map(([v, say]) => <option key={v} value={v}>{say}</option>)}</datalist>
            </>}
            {tile === 'story' && <Field label="Who are they?"><textarea className={input + ' !py-2'} rows={4} value={draft.backstory} onChange={e => set('backstory', e.currentTarget.value)} placeholder="Only true things. If they are made up, say so." /></Field>}
            {tile === 'colors' && <>
              <div className="flex flex-wrap items-center gap-2">
                <label className="btn relative cursor-pointer focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent"><Palette size={14} aria-hidden="true" /> Pick a colour<input type="color" className="absolute inset-0 h-full w-full cursor-pointer opacity-0" aria-label="Pick a colour" value={picking} onChange={e => setPicking(e.currentTarget.value)} data-pick-color /></label>
                <button type="button" className="btn" onClick={() => set('colors', [draft.colors.trim().replace(/,$/, ''), picking.toUpperCase()].filter(Boolean).join(', '))} data-add-color><span className="h-4 w-4 rounded-full border border-line" style={{ background: picking }} aria-hidden="true" /> Add this one</button>
              </div>
              <Field label="Colour codes"><input className={input} value={draft.colors} onChange={e => set('colors', e.currentTarget.value)} placeholder="#F3E6C8, #1B1B1B" /></Field>
              <div className="flex flex-wrap gap-2 empty:hidden">{readColors(draft.colors).colors.map((c, i) => <span key={c.hex + i} className="h-6 w-6 rounded-full border border-line" style={{ background: c.hex }} title={c.hex} />)}</div>
              <Field label="Fonts"><input className={input} value={draft.fonts} onChange={e => set('fonts', e.currentTarget.value)} placeholder="Name, name" /></Field>
              <div className="flex items-center gap-3">{kit.files.logo && <img src={fileUrl(kit.files.logo)} alt="Logo" className="h-10" />}<button className="btn" onClick={() => add('logo')}><ImagePlus size={14} /> Add a logo</button></div>
            </>}
            {tile === 'style' && <>
              <Thumbs files={kit.files.styleRefs} kitId={kit.id} onRemove={takeOff} />
              <button className="btn" onClick={() => add('styleRef')}><ImagePlus size={14} /> Add a picture or video</button>
              <Field label="How should videos move?"><textarea className={input + ' !py-2'} rows={3} value={draft.motionNote} onChange={e => set('motionNote', e.currentTarget.value)} placeholder="Slow camera, no flashes" /></Field>
            </>}
          </section>
          <button type="button" className="btn btn-ghost" aria-expanded={more} onClick={() => setMore(m => !m)} data-person-more><ChevronDown size={14} className={`transition-transform motion-reduce:transition-none ${more ? 'rotate-180' : ''}`} aria-hidden="true" /> More</button>
          {more && <section className="space-y-4" aria-label="More">
            <h2 className="section-title">Tools start with</h2>
            <div className="grid gap-4 sm:grid-cols-2">
              {DEFAULT_FIELDS.map(([k, l, ph]) => <Field key={k} label={l}><input className={input} value={draft[k]} placeholder={ph} onChange={e => set(k, e.currentTarget.value)} /></Field>)}
              <Field label="Notes about them"><input className={input} value={draft.findings} onChange={e => set('findings', e.currentTarget.value)} placeholder="A link, or where the note is" /></Field>
            </div>
            {todo.length > 0 && <details><summary className="min-h-6 cursor-pointer text-body text-dim">Still empty ({todo.length})</summary>
              <ul className="ml-4 mt-2 list-disc space-y-1 text-caption text-dim">{todo.map(t => <li key={t.where}>{TODO_WORDS[t.where] || TODO_WORDS[t.where.split('.')[0]] || t.where}</li>)}</ul></details>}
            <button className="btn" onClick={() => void reveal()} title={kit.folder}><FolderOpen size={14} /> Open folder</button>
          </section>}
        </div>
      </div>
    </div></div>
  )
}

const DEFAULT_FIELDS: [string, string, string][] = [
  ['clipsStyle', 'Clips look', 'podcast-clip'], ['postAccount', 'Account to post from', 'Its short name'],
  ['studioModel', 'Figgsfield model', 'Its short name'], ['studioLora', 'Figgsfield style (LoRA)', 'Its short name'],
]
/** The still-empty list in plain words, by where the value goes (kits-core.cjs todosOf). */
const TODO_WORDS: Record<string, string> = {
  faces: 'Face photo', characterSheet: 'Them from every side', brand: 'Colours', 'brand.fonts.0': 'Fonts', 'brand.logo': 'Logo', styleRefs: 'Style pictures', motionNote: 'How videos move',
  'voice.kokoro': 'Voice for talking videos', 'voice.tone': 'How they talk', backstory: 'Story', findings: 'Notes about them',
  ...Object.fromEntries(DEFAULT_FIELDS.map(([k, l]) => ['defaults.' + k, l])),
}
function toDraft(k: Kit): Record<string, string> {
  return {
    colors: k.brand.colors.map(c => c.hex).join(', '), fonts: k.brand.fonts.filter(f => !isTodo(f)).join(', '),
    motionNote: blankIfTodo(k.motionNote), tone: blankIfTodo(k.voice.tone), kokoro: blankIfTodo(k.voice.kokoro),
    backstory: blankIfTodo(k.backstory), findings: blankIfTodo(k.findings),
    ...Object.fromEntries(DEFAULT_FIELDS.map(([f]) => [f, blankIfTodo((k.defaults as Record<string, string | null | undefined>)[f])])),
  }
}
/** Empty boxes keep the TODO marker so the to-do list stays honest. */
function fromDraft(d: Record<string, string>, had: Kit) {
  const keep = (v: string, todo: string) => (v.trim() ? v.trim() : `TODO: ${todo}`)
  return {
    motionNote: keep(d.motionNote, 'motion note'), backstory: keep(d.backstory, 'backstory or bio'), findings: keep(d.findings, 'findings note'),
    voice: { tone: keep(d.tone, 'how this person writes and speaks'), kokoro: keep(d.kokoro, 'Kokoro voice id') },
    brand: { colors: readColors(d.colors, had.brand.colors).colors, fonts: d.fonts.trim() ? d.fonts.split(',').map(s => s.trim()).filter(Boolean) : ['TODO: brand fonts'] },
    defaults: Object.fromEntries(DEFAULT_FIELDS.map(([f, l]) => [f, keep(d[f], l)])),
  }
}
