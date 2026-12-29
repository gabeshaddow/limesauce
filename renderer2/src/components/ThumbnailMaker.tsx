import React, { useEffect, useRef, useState } from 'react'
import { AlertCircle, Check, FolderOpen, Loader2, Pencil, Square, Upload, X } from 'lucide-react'
import { cc } from '../lib/api'
import { fileUrl } from '../lib/fileUrl'
import { AssetPicker } from './AssetPicker'
import { MediaThumb } from './MediaThumb'
import { WorkingDot } from './WorkingDot'
import { SendTo } from './SendTo'
import { NeedsSetup } from './NeedsSetup'
import { KitPicker } from './KitPicker'
import { kitsApi, theirLook, KITS_CHANGED_EVENT, OPEN_PAGE_EVENT, type Kit } from '../lib/kits'
import { onFileSent } from '../lib/sendFile'
import { post } from '../lib/postApi'
import { clearThumbnailAsk, onThumbnailAsked, type ThumbFor } from '../lib/thumbFor'

// The thumbnail maker. Say what the video is called, add yourself if you like, get four to pick from. The
// words on each can be changed afterwards without waiting for a new picture. Runs in thumb-maker.cjs.

type Item = { n: number; file: string; words: string; style: string; v: number }
type Job = { id: string; status: 'running' | 'done' | 'error' | 'stopped'; step: string; error: string | null; note: string; dir: string; items: Item[]; total: number }
type Reply = { ok: boolean; job?: Job; error?: string; missing?: string | null }
const call = (op: string, ...a: unknown[]): Promise<Reply> => {
  const f = (cc() as unknown as { thumbMaker?: (op: string, ...a: unknown[]) => Promise<Reply> }).thumbMaker
  return f ? f(op, ...a).catch(e => ({ ok: false, error: String((e as Error)?.message || e) })) : Promise.resolve({ ok: false, error: 'Restart LimeSauce to use this tool.' })
}

const FILES = /\.(mp4|mov|m4v|webm|mkv|avi|png|jpe?g|webp|bmp)$/i
const BACKS = [
  { id: 'scene', label: 'Painted for you', css: 'linear-gradient(135deg,#3A1C71,#D76D77 55%,#FFAF7B)', ink: '#FFFFFF' },
  { id: 'photo', label: 'My picture', css: '', ink: '#FFFFFF' },
  { id: 'lime', label: 'Lime', css: 'linear-gradient(#B6FF3C,#7ED321)', ink: '#0A0F0A' },
  { id: 'night', label: 'Night', css: 'linear-gradient(#1B2430,#07090D)', ink: '#FFFFFF' },
  { id: 'red', label: 'Red', css: 'linear-gradient(#E5262B,#8E0F14)', ink: '#FFFFFF' },
  { id: 'paper', label: 'Paper', css: 'linear-gradient(#FFFFFF,#E4E1D8)', ink: '#141414' },
] as const

export function ThumbnailMaker() {
  const [title, setTitle] = useState('')
  const [words, setWords] = useState('')
  const [file, setFile] = useState('')
  const [back, setBack] = useState<string>('scene')
  const [job, setJob] = useState<Job | null>(null)
  const [err, setErr] = useState('')
  const [pick, setPick] = useState(1)
  const [over, setOver] = useState(false)
  const [missing, setMissing] = useState(false)
  const [forPost, setForPost] = useState<ThumbFor | null>(null)
  const [who, setWho] = useState<Kit | null>(null)
  const look = who && theirLook(who.brand.colors)
  const backs: { id: string; label: string; css: string; ink: string }[] = look ? [...BACKS, { id: 'theirs', label: 'Their colours', css: `linear-gradient(${look.grad.join(',')})`, ink: look.ink }] : [...BACKS]
  const alive = useRef(true)
  const running = job?.status === 'running'

  // Coming back to this page shows the set that is still being made, or the last one.
  useEffect(() => { alive.current = true; void call('state').then(r => { if (!alive.current) return; setMissing(r.missing === 'engine'); if (r.ok && r.job) setJob(r.job) }); return () => { alive.current = false } }, [])
  // Set up in Settings and back again: the notice goes without a restart.
  useEffect(() => { if (!missing) return; const look = () => { void call('state').then(r => { if (alive.current) setMissing(r.missing === 'engine') }) }; window.addEventListener('focus', look); return () => window.removeEventListener('focus', look) }, [missing])
  useEffect(() => {
    if (!running || !job) return
    const t = setInterval(() => { void call('state', job.id).then(r => { if (alive.current && r.job) setJob(r.job) }) }, 500)
    return () => clearInterval(t)
  }, [running, job?.id])

  // The upload card on Schedule post asked for a picture: fill the form in. Nothing is made until the button is pressed.
  useEffect(() => onThumbnailAsked(x => { setForPost(x); setTitle(x.title.slice(0, 120)); setFile(x.file) }), [])
  // Their card was changed on the People page: use the new colours.
  useEffect(() => { if (!who) return; const again = () => { void kitsApi.get(who.id).then(r => { if (alive.current && r.ok && r.kit) setWho(r.kit) }) }; window.addEventListener(KITS_CHANGED_EVENT, again); return () => window.removeEventListener(KITS_CHANGED_EVENT, again) }, [who?.id])
  // No colours to use (nobody picked, or none saved): that choice is gone, so another one is picked.
  useEffect(() => { if (back === 'theirs' && !look) setBack('scene') }, [back, !look])
  const drop = () => { clearThumbnailAsk(); setForPost(null) }

  const add = (p?: string) => { if (!p) return; if (!FILES.test(p)) { setErr('Use a video, or a PNG, JPG or WebP photo.'); return } setErr(''); setFile(p) }
  // A picture or video from a Send to menu. Nothing is made until the button is pressed.
  useEffect(() => onFileSent('thumbnail', f => add(f)), [])
  const choose = async () => { const r = await cc().mediaPick?.('any'); if (r?.ok) add(r.paths?.[0]); else if (r?.error) setErr(r.error) }
  const make = async () => {
    if (!title.trim() || running) return
    setErr(''); setPick(1)
    const r = await call('start', { title, words, source: file, back, ...(look ? { colors: who.brand.colors } : {}) })
    if (r.ok && r.job) setJob(r.job); else if (r.missing === 'engine') setMissing(true); else setErr(r.error || 'That did not work. Try again.')
  }
  const chosen = job?.items.find(i => i.n === pick) || job?.items[0]

  return (
    <section className="space-y-6" aria-label="Thumbnail maker" data-tool-panel="thumbnail" data-thumb-maker>
      <header>
        <h1 className="page-title">Thumbnail maker</h1>
        <p className="page-sub text-dim mt-2 max-w-[70ch]">Say what your video is called. Get four thumbnails to pick from, made on this PC.</p>
      </header>
      {missing && <NeedsSetup why="Thumbnails need ComfyUI, the free app that does the drawing. It is not on this PC yet." />}
      <form className="card space-y-4 p-4" onSubmit={e => { e.preventDefault(); void make() }}>
        <label className="block">
          <span className="field-label block">What is your video called?</span>
          <input className="input mt-2 h-10 w-full text-lead" value={title} maxLength={120} onChange={e => setTitle(e.target.value)} placeholder="How I mixed this vocal in 10 minutes" />
        </label>
        <div data-thumb-drop className={`rounded-xl border-2 border-dashed transition-colors ${over ? 'border-accent bg-accent/5' : 'border-line-strong'}`}
          onDragOver={e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setOver(true) } }}
          onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false) }}
          onDrop={e => { e.preventDefault(); setOver(false); add(Array.from(e.dataTransfer.files || []).map(f => cc().pathForFile?.(f) || '').find(Boolean)) }}>
          {file ? (
            <div className="flex flex-wrap items-center gap-4 p-4">
              <MediaThumb file={file} alt="The file you added" width={320} label={false} className="h-24 w-40 shrink-0 rounded-lg" />
              <p className="min-w-32 flex-1 truncate text-body font-medium" title={file}>{file.split(/[\\/]/).pop()}</p>
              <button type="button" className="btn btn-sm" onClick={() => { void choose() }}>Change</button>
              <button type="button" className="btn btn-sm btn-ghost btn-icon" onClick={() => { setFile(''); if (back === 'photo') setBack('scene') }} aria-label="Remove this file" title="Remove"><X size={14} aria-hidden="true" /></button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-4">
              <Upload size={24} className={over ? 'text-accent' : 'text-dim'} aria-hidden="true" />
              <div className="min-w-0 flex-1 basis-64">
                <h3 className="text-section font-semibold">Drop a video or photo of you, facing the camera</h3>
                <p className="text-body text-dim">You get cut out and put in front. Skip it for words only.</p>
              </div>
              <button type="button" className="btn" onClick={() => { void choose() }}>Choose a file</button>
              <AssetPicker types={['video', 'image']} label="From the Library" title="Pick a video or photo" className="btn" onPick={a => add(a[0]?.file)} />
            </div>
          )}
        </div>
        <div className="space-y-2 empty:hidden">
          <KitPicker page="thumbnail" onPick={setWho} />
          {who && <p className="text-caption text-dim" data-thumb-who>{look ? 'One line of the words gets their colour when it is easy to read. If not, it stays as usual.' : 'No colours saved for them yet. Add some on their card in People.'}</p>}
        </div>
        <div>
          <p className="field-label" id="thumb-back">Behind the words</p>
          <div className={`mt-2 grid grid-cols-3 gap-2 ${look ? 'sm:grid-cols-7' : 'sm:grid-cols-6'}`} role="radiogroup" aria-labelledby="thumb-back">
            {backs.map(b => {
              const off = b.id === 'photo' && !file
              return (
                <button key={b.id} type="button" role="radio" aria-checked={back === b.id} disabled={off} title={off ? 'Add a photo or video first' : undefined} onClick={() => setBack(b.id)}
                  className={`rounded-lg border p-1 text-caption disabled:opacity-40 ${back === b.id ? 'border-accent ring-2 ring-accent/40' : 'border-line hover:border-line-strong'}`}>
                  <span className={`grid aspect-video place-items-center rounded text-section font-bold ${b.css ? '' : 'bg-elevated'}`} style={b.css ? { background: b.css, color: b.ink } : undefined} aria-hidden="true">Aa</span>
                  <span className="block py-1">{b.label}</span>
                </button>
              )
            })}
          </div>
        </div>
        <label className="block">
          <span className="field-label block">Words on the picture <span className="font-normal text-dim">(leave empty and it thinks of some)</span></span>
          <input className="input mt-2 h-10 w-full" value={words} maxLength={60} onChange={e => setWords(e.target.value)} placeholder="2 to 4 words read best on a phone" />
        </label>
        <div className="flex flex-wrap items-center gap-3">
          <button className="btn btn-accent btn-lg" disabled={!title.trim() || running || missing} data-thumb-start>{running ? 'Making them' : job?.items.length ? 'Make 4 more' : 'Make 4 thumbnails'}</button>
          {running && <button type="button" className="btn btn-lg" onClick={() => { void call('stop', job!.id) }}><Square size={12} aria-hidden="true" /> Stop</button>}
          {running && <p role="status" className="flex items-center gap-2 text-body text-dim"><WorkingDot on /> {job!.step}</p>}
          {!running && !missing && !title.trim() && <p className="text-caption text-faint">Type the name of your video first.</p>}
        </div>
      </form>
      {(err || job?.error) && <p role="alert" className="flex gap-2 text-body text-bad"><AlertCircle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />{err || job!.error}</p>}
      {forPost && (
        <div className="card flex flex-wrap items-center gap-3 p-4" data-thumb-for>
          <p className="min-w-0 flex-1 text-body">Making a thumbnail for: <span className="font-medium">{forPost.title || 'your upload'}</span></p>
          <button type="button" className="btn btn-sm" onClick={drop}>Not now</button>
        </div>
      )}
      {job && (running || job.items.length > 0) && (
        <div className="space-y-3" data-thumb-result>
          {job.note && <p className="text-body text-dim">{job.note}</p>}
          <ul className="grid gap-4 sm:grid-cols-2" aria-label="Your thumbnails">
            {Array.from({ length: running ? job.total : job.items.length }, (_, i) => job.items[i] || null).map((it, i) => (
              <li key={i}>{it ? (
                <button type="button" aria-pressed={chosen?.n === it.n} onClick={() => setPick(it.n)} aria-label={'Thumbnail ' + it.n + ': ' + it.words}
                  className={`relative block w-full overflow-hidden rounded-xl border ${chosen?.n === it.n ? 'border-accent ring-2 ring-accent/40' : 'border-line hover:border-line-strong'}`}>
                  <img src={`${fileUrl(it.file)}?v=${it.v}`} alt="" className="aspect-video w-full object-contain" />
                  {chosen?.n === it.n && <span className="absolute left-2 top-2 grid size-6 place-items-center rounded-full bg-[var(--action-fill)] text-[var(--action-ink)]"><Check size={14} aria-hidden="true" /></span>}
                </button>
              ) : <div className="grid aspect-video w-full place-items-center rounded-xl border border-line bg-elevated text-dim">{i === job.items.length ? <Loader2 size={20} className="spin" aria-hidden="true" /> : null}</div>}</li>
            ))}
          </ul>
          {chosen && <Words key={job.id + chosen.n} job={job} item={chosen} onJob={setJob} onError={setErr} forPost={forPost} onUsed={drop} />}
        </div>
      )}
    </section>
  )
}

function Words({ job, item, onJob, onError, forPost, onUsed }: { job: Job; item: Item; onJob: (j: Job) => void; onError: (e: string) => void; forPost: ThumbFor | null; onUsed: () => void }) {
  const [text, setText] = useState(item.words)
  const [busy, setBusy] = useState(false)
  const save = async () => {
    if (busy || !text.trim() || text.trim() === item.words) return
    setBusy(true); onError('')
    const r = await call('words', job.id, item.n, text)
    setBusy(false)
    if (r.ok && r.job) onJob(r.job); else onError(r.error || 'The words could not be changed.')
  }
  const use = async () => {
    if (busy || !forPost) return
    setBusy(true); onError('')
    const r = await post('update', forPost.jobId, forPost.versionId, { thumbnail: item.file })
    setBusy(false)
    if (!r.ok) { onError(r.error || 'That picture could not be added to the upload.'); return }
    onUsed()
    window.dispatchEvent(new CustomEvent(OPEN_PAGE_EVENT, { detail: 'post' }))
  }
  return (
    <form className="card flex flex-wrap items-end gap-3 p-4" data-thumb-words onSubmit={e => { e.preventDefault(); void save() }}>
      <label className="min-w-0 flex-1 basis-64">
        <span className="field-label block">Words on number {item.n}</span>
        <input className="input mt-2 h-10 w-full" value={text} maxLength={60} onChange={e => setText(e.target.value)} />
      </label>
      <button className="btn btn-lg" disabled={busy || !text.trim() || text.trim() === item.words}>{busy ? <Loader2 size={14} className="spin" aria-hidden="true" /> : <Pencil size={14} aria-hidden="true" />} Change the words</button>
      <button type="button" className="btn btn-lg" onClick={() => { void call('reveal', job.id, item.n).then(r => { if (!r.ok) onError(r.error || '') }) }}><FolderOpen size={14} aria-hidden="true" /> Show the file</button>
      <SendTo item={{ type: 'image', file: item.file, origin: 'Thumbnail maker' }} exclude={['thumbnail']} className="btn btn-lg" />
      {forPost && <button type="button" className="btn btn-lg" disabled={busy} onClick={() => { void use() }} data-thumb-use><Check size={14} aria-hidden="true" /> Use for this upload</button>}
    </form>
  )
}
