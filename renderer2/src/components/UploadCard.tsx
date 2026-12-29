// "Ready to upload" on Schedule post: one YouTube video with its title, description, tags, thumbnail and time,
// and what is still missing. Everything is saved on the post version (post-ipc.cjs update). Only the two
// buttons at the bottom send anything, and only on a click.
import React, { useEffect, useRef, useState } from 'react'
import { AlertTriangle, Check, FolderOpen, ImagePlus, Loader2, Minus } from 'lucide-react'
import { cc } from '../lib/api'
import { OPEN_PAGE_EVENT } from '../lib/kits'
import { blocksDraft, blocksSchedule, chars, fromLocalInput, resultLine, toLocalInput, uploadRows, uploadVersions, zoneNote, type PostJob, type PostVersion, type UploadRow } from '../lib/post'
import { post } from '../lib/postApi'
import { ByHand } from './PostByHand'
import { askThumbnailFor } from '../lib/thumbFor'
import { runJob, Score, siq } from '../views/studio-iq/shared'
import { useYtState } from '../views/studio-iq/YtTools'
import { Pill } from './ui'

type Postiz = { up: boolean; hasKey: boolean }
type Props = { job: PostJob; tz?: string; postiz?: Postiz; onJob: (j: PostJob) => void; reload: () => void }
type SeoCheck = { id: string; ok: boolean; detail: string; fix?: string }
type Draft = { title: string; description: string; tags: string[]; source?: string }

const openPage = (page: string) => window.dispatchEvent(new CustomEvent(OPEN_PAGE_EVENT, { detail: page }))
const splitTags = (s: string) => s.split(',').map(t => t.trim()).filter(Boolean)
const errText = (e: unknown) => String((e as Error)?.message || e)
const area = 'input w-full !py-2 !min-h-[150px]'

/** Text that follows the saved value, but never replaces what is being typed right now. */
function useField(saved: string) {
  const [text, setText] = useState(saved)
  const base = useRef(saved)
  const follow = (from: string, to: string) => { setText(t => t === from ? to : t); base.current = to }
  useEffect(() => { follow(base.current, saved) }, [saved])
  return { text, setText, sent: (t: string) => { base.current = t }, settle: follow }
}

export function UploadCard({ job, tz, postiz, onJob, reload }: Props) {
  const versions = uploadVersions(job.versions || [])
  const [id, setId] = useState('')
  const v = versions.find(x => x.id === id) || versions[0]
  if (!v) return null
  return (
    <section className="card p-4 space-y-4" data-upload-card aria-labelledby="upload-card">
      <Card key={job.id + v.id} job={job} v={v} tz={tz} postiz={postiz} onJob={onJob} reload={reload}
        channel={versions.length > 1 ? (
          <label className="text-caption text-dim flex items-center gap-2">Channel
            <select className="input" value={v.id} onChange={e => setId(e.target.value)}>{versions.map(x => <option key={x.id} value={x.id}>{x.account}, {x.platformLabel}</option>)}</select>
          </label>) : <span className="text-caption text-dim">{v.account}, {v.platformLabel}</span>} />
    </section>
  )
}

function Card({ job, v, tz, postiz, onJob, reload, channel }: Props & { v: PostVersion; channel: React.ReactNode }) {
  const long = v.platform === 'youtube-long'
  const title = useField(v.title || '')
  const desc = useField(v.caption || '')
  const tags = useField((v.tags || []).join(', '))
  const keyword = useField(v.keyword || '')
  const when = useField(toLocalInput(v.schedule?.at))
  const [busy, setBusy] = useState<string | null>(null)
  const [err, setErr] = useState('')
  const [result, setResult] = useState('')
  const [help, setHelp] = useState('')
  const [draft, setDraft] = useState<Draft | null>(null)
  const [suggested, setSuggested] = useState<string[] | null>(null)
  const [seo, setSeo] = useState<{ score: number; checks: SeoCheck[] } | null>(null)
  const [check, setCheck] = useState<{ id: string } | null>(null)
  const [folder, setFolder] = useState('')
  const alive = useRef(true)
  const saving = useRef<Promise<void>>(Promise.resolve())
  const unsaved = useRef(new Set<string>())
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  const sentAlready = v.state === 'scheduled' || v.state === 'skipped'
  const locked = job.status !== 'review' || sentAlready
  const tagList = splitTags(tags.text)
  const at = fromLocalInput(when.text)
  // A time that was not changed keeps its exact saved value.
  const schedule = when.text === toLocalInput(v.schedule?.at) ? v.schedule : at ? { at, local: '', reason: '' } : undefined
  const zone = zoneNote(schedule?.at, tz)
  const rows = uploadRows({ ...v, title: title.text, caption: desc.text, tags: tagList, schedule }, { now: Date.now(), sourceFile: job.content.file || '', postiz })
  const missing = rows.filter(r => r.state === 'missing').length
  // Also true when the review list below sent it, or when this card was closed and opened again meanwhile.
  const sending = !!v.sending

  /** Saves run one after another, so the buttons at the bottom can wait for the last one. */
  const save = (patch: Record<string, unknown>, done?: (nv: PostVersion) => void) => {
    const names = Object.keys(patch)
    saving.current = saving.current.then(async () => {
      const r = await post<{ ok: boolean; job?: PostJob; error?: string }>('update', job.id, v.id, patch).catch(e => ({ ok: false, error: errText(e), job: undefined }))
      const nv = r.job?.versions.find(x => x.id === v.id)
      if (!r.job || !nv) {
        names.forEach(n => { if (n !== 'thumbnail') unsaved.current.add(n) })
        if (alive.current) setErr(r.error || 'That was not saved.')
        return
      }
      names.forEach(n => unsaved.current.delete(n))
      if (!alive.current) return
      setErr(''); onJob(r.job); done?.(nv)
    })
  }
  const saveTitle = (t: string) => { if (t === (v.title || '') && !unsaved.current.has('title')) return; if (chars(t) > 100) return; title.sent(t); save({ title: t }, nv => title.settle(t, nv.title || '')) }
  const saveDesc = (t: string) => { if (t === (v.caption || '') && !unsaved.current.has('caption')) return; desc.sent(t); save({ caption: t }, nv => desc.settle(t, nv.caption || '')) }
  const saveTags = (t: string) => { if (t === (v.tags || []).join(', ') && !unsaved.current.has('tags')) return; tags.sent(t); save({ tags: splitTags(t) }, nv => tags.settle(t, (nv.tags || []).join(', '))) }
  const saveKeyword = (t: string) => { if (t === (v.keyword || '') && !unsaved.current.has('keyword')) return; keyword.sent(t); save({ keyword: t }, nv => keyword.settle(t, nv.keyword || '')) }
  const saveWhen = (t: string) => { const iso = fromLocalInput(t); if (!iso || (t === toLocalInput(v.schedule?.at) && !unsaved.current.has('scheduleAt'))) return; when.sent(t); save({ scheduleAt: iso }) }

  const pickThumb = async () => { const r = await cc().mediaPick?.('image'); if (r?.ok && r.paths?.[0]) save({ thumbnail: r.paths[0] }); else if (r?.error) setErr(r.error) }
  const makeThumb = () => { askThumbnailFor({ jobId: job.id, versionId: v.id, title: title.text, file: v.output || job.content.file }); openPage('tools?tool=thumbnail') }

  const writeDraft = async () => {
    setBusy('draft'); setDraft(null); setHelp('Writing a draft on this PC. This can take a minute.')
    try {
      const topic = [...new Set([title.text, job.content.hook, job.content.summary].filter(Boolean))].join('. ')
      const r = await runJob('draftSeo', { topic, keyword: keyword.text })
      setDraft({ title: String(r?.title || ''), description: String(r?.description || ''), tags: Array.isArray(r?.tags) ? r.tags.map(String) : [], source: r?.source }); setHelp('')
    } catch (e) { setHelp(errText(e)) }
    setBusy(null)
  }
  const applyDraft = (d: Draft) => {
    const t = d.tags.join(', ')
    if (d.title) { title.setText(d.title); saveTitle(d.title) }
    if (d.description) { desc.setText(d.description); saveDesc(d.description) }
    if (t) { tags.setText(t); saveTags(t) }
    setDraft(null)
  }
  const suggest = async () => {
    setBusy('tags'); setSuggested(null); setHelp('')
    try { const r = await siq('tagSuggest', { keyword: keyword.text }); if (r?.ok) setSuggested(r.tags || []); else setHelp(r?.error || 'No tags came back.') } catch (e) { setHelp(errText(e)) }
    setBusy(null)
  }
  const applyTags = (list: string[]) => { const t = [...new Set([...tagList, ...list])].join(', '); tags.setText(t); saveTags(t); setSuggested(null) }
  const score = async () => {
    setBusy('score'); setSeo(null); setHelp('')
    const chapters = desc.text.split('\n').filter(l => /^(\d+:)?\d+:\d{2}\s+\S/.test(l.trim())).length
    try { const r = await siq('seoCheck', { title: title.text, description: desc.text, tags: tagList, keyword: keyword.text, chapters, duration: v.probe?.duration || v.duration || 0 }); if (r?.ok) setSeo({ score: r.score, checks: r.checks || [] }); else setHelp(r?.error || 'It could not be scored.') } catch (e) { setHelp(errText(e)) }
    setBusy(null)
  }
  const checkFile = async () => {
    setHelp(''); setCheck(null)
    const r = await cc().ytPrepublish?.({ file: v.output || '', title: title.text, description: desc.text, tags: tagList, chaptersText: desc.text })
    if (r?.ok && r.id) setCheck({ id: r.id }); else setHelp(r?.error || 'The file check loads after LimeSauce restarts.')
  }
  const saveFolder = async () => {
    setBusy('folder'); setFolder(''); setHelp('')
    // The folder name is cut at 60 characters, so the job id goes first and two uploads never share one.
    const r = await cc().uploadPack?.({ slug: job.id + ' ' + title.text, title: title.text, description: desc.text, tags: tagList.join(', '), notes: 'Video: ' + v.output + '\nThumbnail: ' + (v.thumbnail || 'none') })
    setBusy(null)
    if (r?.ok && r.folder) setFolder(r.folder); else setHelp(r?.error || 'The folder could not be saved.')
  }

  const send = async (op: 'drafts' | 'approve') => {
    setBusy(op); setResult('')
    await saving.current
    if (unsaved.current.size) { setBusy(null); setResult('Your last change was not saved, so nothing was sent. Change it again and retry.'); return }
    const r = await post<{ ok: boolean; error?: string; needsKey?: boolean; results?: { id: string; ok: boolean; error?: string | null }[] }>(op, job.id, [v.id]).catch(e => ({ ok: false, error: errText(e) }))
    const j = await post<{ ok: boolean; job?: PostJob }>('job', job.id).catch(() => null)
    if (alive.current) { setBusy(null); setResult(resultLine(op, r)); if (j?.job) onJob(j.job) }
    reload()
  }

  return (
    <>
      <header className="flex items-center gap-3 flex-wrap">
        <h3 id="upload-card" className="text-section font-semibold">Ready to upload</h3>
        {v.state === 'draft' ? <Pill tone="info">Draft in Postiz</Pill> : v.state === 'scheduled' ? <Pill tone="ok">Scheduled</Pill> : v.state === 'skipped' ? <Pill>Skipped</Pill> : sending ? <Pill tone="busy">Being sent</Pill>
          : missing ? <Pill tone="warn">{missing} {missing === 1 ? 'thing' : 'things'} missing</Pill> : <Pill tone="ok">Ready</Pill>}
        <span className="ml-auto">{channel}</span>
      </header>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,320px)_minmax(0,1fr)]">
        <div className="space-y-3 min-w-0">
          {v.url && v.state !== 'planned' ? <video src={v.url} controls preload="metadata" className="w-full max-h-[320px] rounded-lg bg-black/50" />
            : <div className="aspect-video grid place-items-center rounded-lg border border-line text-caption text-faint">The video is still being made</div>}
          {long && <>
            {v.thumbnailUrl ? <img src={v.thumbnailUrl} alt="The thumbnail for this upload" className="aspect-video w-full rounded-lg object-contain bg-black/50" />
              : <div className="aspect-video grid place-items-center rounded-lg border-2 border-dashed border-line-strong text-caption text-faint">No thumbnail yet</div>}
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn btn-sm" disabled={locked} onClick={makeThumb}><ImagePlus size={14} aria-hidden="true" /> Make a thumbnail</button>
              <button type="button" className="btn btn-sm" disabled={locked} onClick={() => { void pickThumb() }}>Choose a picture</button>
              {v.thumbnail && <button type="button" className="btn btn-sm btn-ghost" disabled={locked} onClick={() => save({ thumbnail: null })}>Remove</button>}
            </div>
          </>}
          <ul aria-label="What is still missing" className="space-y-1 text-caption">{rows.map(r => <Row key={r.id} r={r} />)}</ul>
        </div>

        <div className="space-y-4 min-w-0">
          <label className="block"><Label name="Title" n={chars(title.text)} max={100} />
            <input className="input w-full" value={title.text} disabled={locked} onChange={e => title.setText(e.target.value)} onBlur={() => saveTitle(title.text)} /></label>
          <label className="block"><Label name="Description" n={chars(desc.text)} max={5000} />
            <textarea className={area} value={desc.text} disabled={locked} onChange={e => desc.setText(e.target.value)} onBlur={() => saveDesc(desc.text)} /></label>
          <label className="block"><Label name="Tags" />
            <input className="input w-full" value={tags.text} disabled={locked} placeholder="Tags, with commas between them" onChange={e => tags.setText(e.target.value)} onBlur={() => saveTags(tags.text)} /></label>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block"><Label name="Keyword to aim for" />
              <input className="input w-full" value={keyword.text} maxLength={100} disabled={locked} onChange={e => keyword.setText(e.target.value)} onBlur={() => saveKeyword(keyword.text)} /></label>
            {postiz?.hasKey && <label className="block"><Label name="Goes out at" />
              <input type="datetime-local" className="input w-full" value={when.text} disabled={locked} onChange={e => when.setText(e.target.value)} onBlur={() => saveWhen(when.text)} />
              {zone && <span className="mt-1 block text-caption text-dim">{zone}</span>}
              {v.schedule?.reason && <span className="mt-1 block text-caption text-faint">{v.schedule.reason}</span>}</label>}
          </div>
          {err && <p role="alert" className="flex gap-2 text-caption text-bad"><AlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />{err}</p>}

          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn btn-sm" disabled={locked || !!busy} onClick={() => { void writeDraft() }}>{busy === 'draft' && <Loader2 size={14} className="spin" aria-hidden="true" />} Write a draft</button>
            <button type="button" className="btn btn-sm" disabled={locked || !!busy || !keyword.text.trim()} title={keyword.text.trim() ? undefined : 'Type a keyword first'} onClick={() => { void suggest() }}>Suggest tags</button>
            <button type="button" className="btn btn-sm" disabled={!!busy} onClick={() => { void score() }}>Score it</button>
            {long && <button type="button" className="btn btn-sm" disabled={!!busy || !v.output || v.state === 'planned'} onClick={() => { void checkFile() }}>Check the file</button>}
            <button type="button" className="btn btn-sm" onClick={() => openPage('youtube?tab=captions')}>Captions and titles</button>
            <button type="button" className="btn btn-sm" disabled={!!busy || !v.output || v.state === 'planned'} onClick={() => { void saveFolder() }}>Save an upload folder</button>
          </div>
          <p className="text-caption text-faint">A captions file is added by hand in YouTube Studio after the upload.</p>
          {help && <p className="text-caption text-dim" role="status">{help}</p>}
          {folder && <p className="text-caption text-dim flex flex-wrap items-center gap-2" role="status"><span className="min-w-0 break-all">Saved in {folder}</span><button type="button" className="btn btn-sm" onClick={() => { void cc().openPath(folder) }}><FolderOpen size={14} aria-hidden="true" /> Open</button></p>}
          {draft && (
            <div className="rounded-lg border border-line p-3 space-y-2 text-body" data-upload-draft>
              <div className="font-medium">{draft.title}</div>
              <p className="whitespace-pre-wrap text-dim">{draft.description}</p>
              {draft.tags.length > 0 && <p className="text-dim">Tags: {draft.tags.join(', ')}</p>}
              {draft.source && <p className="text-caption text-faint">From {draft.source}</p>}
              <div className="flex gap-2"><button type="button" className="btn btn-sm" disabled={locked} onClick={() => applyDraft(draft)}>Use this draft</button><button type="button" className="btn btn-sm btn-ghost" onClick={() => setDraft(null)}>Close</button></div>
            </div>
          )}
          {suggested && (
            <div className="rounded-lg border border-line p-3 space-y-2 text-body">
              <p className="text-dim">{suggested.length ? suggested.join(', ') : 'No tags came back for that keyword.'}</p>
              <div className="flex gap-2">{suggested.length > 0 && <button type="button" className="btn btn-sm" disabled={locked} onClick={() => applyTags(suggested)}>Use these tags</button>}<button type="button" className="btn btn-sm btn-ghost" onClick={() => setSuggested(null)}>Close</button></div>
            </div>
          )}
          {seo && <div className="flex items-start gap-4" role="status"><Score value={seo.score} /><ul className="flex-1 space-y-1 text-caption text-dim">{seo.checks.filter(c => c.fix).map(c => <li key={c.id}>{c.fix}</li>)}</ul></div>}
          {check && <FileCheck id={check.id} />}
        </div>
      </div>

      <footer className="space-y-2 border-t border-line pt-3">
        <ul className="text-caption text-dim space-y-1">
          {postiz?.hasKey && <li>{v.gate}</li>}
          {v.aiDisclosure.needed && <li className="text-warn">AI label: {v.aiDisclosure.how || 'add it in the app'}</li>}
          <li>Music: {v.rights}</li>
          {postiz?.hasKey && <li>Goes out as {v.visibility || 'public'}. Nothing is sent until you press a button here.</li>}
          {v.state === 'draft' && <li className="text-warn">There is already a draft in Postiz. Scheduling makes a second post, so delete the draft there.</li>}
        </ul>
        {!postiz?.hasKey && <ByHand v={v} text={`${title.text}\n\n${desc.text}`} what="title and description" />}
        {postiz?.hasKey && <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="btn" disabled={blocksDraft(rows) || !!busy || sending || locked || v.state === 'draft'} onClick={() => { void send('drafts') }}>{busy === 'drafts' && <Loader2 size={14} className="spin" aria-hidden="true" />} Save as draft in Postiz</button>
          <button type="button" className="btn" disabled={blocksSchedule(rows) || !!busy || sending || locked} onClick={() => { void send('approve') }}>{busy === 'approve' && <Loader2 size={14} className="spin" aria-hidden="true" />} Schedule it</button>
          {result && <span className="text-caption text-dim" role="status">{result}</span>}
        </div>}
      </footer>
    </>
  )
}

function Label({ name, n, max }: { name: string; n?: number; max?: number }) {
  return <span className="mb-2 flex justify-between text-caption font-medium"><span>{name}</span>{max != null && n != null && <span className={`text-caption font-normal tabular-nums ${n > max ? 'text-bad' : 'text-faint'}`}>{n} / {max}</span>}</span>
}

function Row({ r }: { r: UploadRow }) {
  const Icon = r.state === 'ok' ? Check : r.state === 'missing' || r.state === 'check' ? AlertTriangle : Minus
  return (
    <li className="flex gap-2" data-state={r.state}>
      <Icon size={14} className={`mt-0.5 shrink-0 ${r.state === 'ok' ? 'text-ok' : r.state === 'missing' || r.state === 'check' ? 'text-warn' : 'text-faint'}`} aria-hidden="true" />
      <span className="min-w-0"><span className="font-medium">{r.label}</span><span className="text-dim">{r.state === 'missing' ? ', missing: ' : r.state === 'optional' ? ', optional: ' : r.state === 'check' ? ', please check: ' : ': '}{r.detail}</span></span>
    </li>
  )
}

/** The file check from the YouTube tools, for this one run. Chapters are only advice here. */
function FileCheck({ id }: { id: string }) {
  const { st, err } = useYtState()
  const j = (st?.jobs || []).find(x => x.id === id)
  if (err) return <p className="text-caption text-bad" role="alert">{err}</p>
  if (!j || j.status === 'running') return <p className="text-caption text-dim" role="status">{j?.step || 'Checking the file'}</p>
  if (j.status !== 'done') return <p className="text-caption text-bad" role="alert">{j.error || 'The check stopped.'}</p>
  const checks: { id: string; ok: boolean; detail: string }[] = j.result?.checks || []
  const bad = checks.filter(c => !c.ok && c.id !== 'chapters')
  const chapters = checks.find(c => c.id === 'chapters')
  return (
    <ul className="space-y-1 text-caption" role="status">
      {bad.length ? bad.map(c => <li key={c.id} className="text-warn">{c.id.replace(/-/g, ' ')}: {c.detail}</li>) : <li className="text-ok">The file passed every check.</li>}
      {chapters && !chapters.ok && <li className="text-dim">{chapters.detail === 'No chapters.' ? 'No chapters. They are optional.' : `Chapters: ${chapters.detail} They are optional.`}</li>}
    </ul>
  )
}
