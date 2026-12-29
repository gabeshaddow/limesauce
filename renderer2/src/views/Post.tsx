// Post Studio: one finished piece -> a platform-native version for every account, one review screen,
// nothing posts without the owner's Approve click. Jobs run in the main process (post-ipc.cjs) and survive
// tab switches and restarts; this view only shows them and sends his choices.
import { POSTIZ_KEY_CHANGED } from '../lib/setupWindow'
import { MediaThumb } from '../components/MediaThumb'
import { mediaRef } from '../lib/thumbs'
import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { KitPicker } from '../components/KitPicker'
import { known } from '../lib/kits'
import { AlertTriangle, CalendarClock, Captions, Check, ExternalLink, FilePlus2, Film, Image as ImageIcon, Loader2, RefreshCw, Send, Square, X } from 'lucide-react'
import { openSetup } from '../lib/setupWindow'
import { cc } from '../lib/api'
import { PageHeader, Pill, EmptyState } from '../components/ui'
import { JobProgress } from '../components/JobProgress'
import { LiveCaptionsDialog } from '../components/LiveCaptions'
import { phaseOf } from '../lib/jobProgress'
import {
  PostState, PostSource, PostJob, PostJobSummary, PostVersion, JOB_WORDS, VERSION_WORDS,
  PLACES, OWN_ID, byAccount, sendable, chars, toLocalInput, fromLocalInput, zoneNote, resultLine,
} from '../lib/post'
import { post } from '../lib/postApi'
import { UploadCard } from '../components/UploadCard'
import { ByHand } from '../components/PostByHand'
import { AssetPicker } from '../components/AssetPicker'
import { asPostSource, originLabel } from '../lib/assets'
import { onFileSent } from '../lib/sendFile'
import { fileUrl } from '../lib/fileUrl'

/** The same clip can arrive from another tool and also be in the recent list: show it once. */
const sameFile = (a?: string, b?: string) => !!a && !!b && a.replace(/\\/g, '/').toLowerCase() === b.replace(/\\/g, '/').toLowerCase()

function onPostChanged(cb: (p: { jobs: PostJobSummary[]; job: PostJob | null }) => void): () => void {
  const api = cc() as unknown as { onPostChanged?: (cb: (p: { jobs: PostJobSummary[]; job: PostJob | null }) => void) => () => void }
  return api.onPostChanged ? api.onPostChanged(cb) : () => {}
}

const PLATFORM_LIMIT: Record<string, number> = { 'youtube-shorts': 5000, 'youtube-long': 5000, tiktok: 2200, 'instagram-reels': 2200, 'facebook-reels': 500, 'instagram-feed': 2200, threads: 500, x: 280, bluesky: 300, linkedin: 3000, pinterest: 500 }

export function Post() {
  const [st, setSt] = useState<PostState | null>(null)
  const [sources, setSources] = useState<PostSource[]>([])
  const [picked, setPicked] = useState<Record<string, PostSource>>({})
  const [accSel, setAccSel] = useState<Record<string, boolean>>({})
  const [places, setPlaces] = useState<string[]>([])
  const [aiVisuals, setAiVisuals] = useState(false)
  const [kitVoice, setKitVoice] = useState<string | null>(null)
  const [jobId, setJobId] = useState<string | null>(null)
  const [job, setJob] = useState<PostJob | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [allJobs, setAllJobs] = useState(false)

  const load = useCallback(async () => {
    // Both at once: the files show without waiting for the scheduler to answer.
    const files = post<{ ok: boolean; sources?: PostSource[] }>('sources').then(src => { if (src.sources) setSources(src.sources) }).catch(() => { /* Add a file still works */ })
    const s = await post<PostState>('state')
    setSt(s)
    const mine = s.accounts?.find(a => a.id === OWN_ID)
    if (mine) setPlaces(prev => prev.length ? prev : mine.platforms)
    if (s.accounts) setAccSel(prev => Object.keys(prev).length ? prev : Object.fromEntries(s.accounts!.filter(a => a.active).map(a => [a.id, true])))
    await files
    if (!jobId && s.jobs && s.jobs.length) setJobId(s.jobs[0].id)
  }, [jobId])
  useEffect(() => { load() }, []) // eslint-disable-line react-hooks/exhaustive-deps
  // The Postiz key can be saved in the setup window while this page is open.
  useEffect(() => { const on = () => void load(); window.addEventListener(POSTIZ_KEY_CHANGED, on); return () => window.removeEventListener(POSTIZ_KEY_CHANGED, on) }, [load])
  useEffect(() => onPostChanged((p) => {
    setSt(s => s ? { ...s, jobs: p.jobs.slice().reverse() } : s)
    if (p.job && p.job.id === jobId) setJob(p.job)
  }), [jobId])
  useEffect(() => { if (!jobId) { setJob(null); return } post<{ ok: boolean; job?: PostJob }>('job', jobId).then(r => setJob(r.job || null)) }, [jobId])

  // A finished video or picture from any Send to menu lands in the picked list. Nothing starts or posts until the buttons here are pressed.
  useEffect(() => onFileSent('post', f => { const id = 'file:' + f; setPicked(p => Object.values(p).some(s => sameFile(s.file, f)) ? p : ({ ...p, [id]: { id, kind: /\.(png|jpe?g|webp)$/i.test(f) ? 'image' : 'clip', origin: 'Sent here', file: f, url: fileUrl(f), title: (f.split(/[\\/]/).pop() || f).replace(/\.[^.]+$/, ''), hook: '' } })) }), [])

  const accounts = st?.accounts || []
  // Nobody set accounts up here: the person ticks the places they post to instead.
  const byPlace = !!st && (!accounts.length || (accounts.length === 1 && accounts[0].id === OWN_ID))
  const canSend = !!st?.postiz?.hasKey
  const pickedList = Object.values(picked)
  const pickedPicture = pickedList.some(p => /\.(png|jpe?g|webp)$/i.test(p.file))
  const anyAccount = byPlace ? places.length > 0 : accounts.some(a => accSel[a.id])
  const hasYouTube = byPlace ? places.includes('youtube') : accounts.some(a => accSel[a.id] && a.platforms.includes('youtube'))
  const start = async (youtubeOnly = false) => {
    setMsg(null); setBusy('start')
    const r = await post<{ ok: boolean; error?: string; started?: { ok: boolean; id?: string; error?: string }[] }>('start', { items: pickedList, ...(byPlace ? { platforms: places } : { accountIds: Object.keys(accSel).filter(k => accSel[k]) }), aiVisuals, youtubeOnly })
    setBusy(null)
    const first = r.started && r.started.find(x => x.ok)
    if (first && first.id) { setJobId(first.id); setPicked({}); setMsg(`Working on ${r.started!.filter(x => x.ok).length} ${r.started!.length === 1 ? 'piece' : 'pieces'}. You can leave this page; it keeps going.`) }
    else setMsg((r.started && r.started[0] && r.started[0].error) || r.error || 'Could not start.')
    load()
  }

  if (st && st.locked) return <EmptyState title="Locked" body="Unlock LimeSauce to use Schedule post." />

  return (
    <div className="space-y-6">
      <PageHeader title="Schedule post" sub={canSend ? 'Pick a time for each account. You approve every post.' : 'Get the right size and caption. You post it yourself.'}
        meta={canSend ? <Pill tone={st!.postiz!.up ? 'ok' : 'warn'}>{st!.postiz!.up ? 'Scheduler connected' : 'Scheduler is not running'}</Pill> : null}
        actions={st?.postiz?.up ? <button className="btn btn-ghost btn-sm" onClick={() => post('openPostiz')}><ExternalLink size={12} /> Open Postiz</button> : undefined} />

      <section className="card p-4 space-y-3" aria-labelledby="post-pick">
        <div className="flex items-center justify-between gap-2">
          <h2 id="post-pick" className="section-title">1. Pick what to post</h2>
          <AssetPicker types={['video', 'image']} multiple label="Add a file" title="Pick what to post" onPick={(list) => setPicked(p => ({ ...p, ...Object.fromEntries(list.map(a => { const s = asPostSource(a); return [s.id, s as PostSource] })) }))} />
        </div>
        {sources.length === 0 && pickedList.length === 0
          ? <div className="text-caption text-faint">Press Add a file to pick a video or picture from your Library or this PC.</div>
          : (
            <div className="grid gap-2" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))' }}>
              {[...pickedList.filter(p => !sources.some(s => s.id === p.id)), ...sources.filter(s => !pickedList.some(p => p.id !== s.id && sameFile(p.file, s.file)))].slice(0, 24).map(s => {
                const on = !!picked[s.id]
                return (
                  <button key={s.id} type="button" aria-pressed={on} onClick={() => setPicked(p => { const n = { ...p }; if (on) delete n[s.id]; else n[s.id] = s; return n })}
                    className="flex flex-col text-left rounded-lg border overflow-hidden bg-elevated" style={{ borderColor: on ? 'var(--color-accent)' : 'var(--color-line)' }}>
                    <div className="relative w-full shrink-0 aspect-[9/12] bg-black/40 grid place-items-center overflow-hidden">
                      {s.url || s.file ? <MediaThumb file={mediaRef(s.file, s.url)} alt="" className="w-full h-full" label={false} /> : <Film size={20} className="text-faint" />}
                      <span className="absolute left-2 top-2 flex items-center gap-1 rounded-lg bg-black/70 px-2 py-0.5 text-micro font-medium text-white">{/\.(png|jpe?g|webp)$/i.test(s.file) ? <><ImageIcon size={12} aria-hidden="true" />Picture</> : <><Film size={12} aria-hidden="true" />Video</>}</span>
                    </div>
                    <div className="p-2">
                      <div className="text-caption font-medium line-clamp-2">{s.title || s.file.split(/[\\/]/).pop()}</div>
                      <div className="text-caption text-faint flex items-center gap-1 mt-0.5">{on && <Check size={12} className="text-ok" />}{originLabel(s.origin)}</div>
                    </div>
                  </button>
                )
              })}
            </div>
          )}
        <div>
          {byPlace ? <div data-post-places>
            <div className="section-label mb-2">Where do you want to post it?</div>
            <div className="flex flex-wrap gap-2">
              {PLACES.map(p => { const on = places.includes(p.id); return <button key={p.id} type="button" className="btn btn-sm" aria-pressed={on} onClick={() => setPlaces(l => on ? l.filter(x => x !== p.id) : [...l, p.id])}>{on && <Check size={12} className="text-accent" aria-hidden="true" />}{p.label}</button> })}
            </div>
          </div> : <>
          <div className="flex flex-wrap items-center gap-3 mb-2"><div className="section-label">Accounts</div>
            {/* A kit picks its Post account and shows the voice the captions follow. */}
            <KitPicker page="post" onPick={k => { const acc = k && known(k.defaults.postAccount); if (acc && accounts.some(a => a.id === acc)) setAccSel({ [acc]: true }); setKitVoice(k ? known(k.voice.tone) || null : null) }} /></div>
          {kitVoice && <div className="text-caption text-faint mb-2" data-kit-voice>Their voice: {kitVoice}</div>}
          <div className="flex flex-wrap gap-2">
            {accounts.map(a => (
              <label key={a.id} className="chip min-h-7 cursor-pointer" style={{ borderColor: accSel[a.id] ? 'var(--color-accent)' : undefined }}>
                <input type="checkbox" className="mr-1" checked={!!accSel[a.id]} onChange={e => setAccSel(s => ({ ...s, [a.id]: e.target.checked }))} />
                {a.name} <span className="text-faint ml-1">{a.platforms.join(', ')}</span>
              </label>
            ))}
          </div>
          </>}
        </div>
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <label className="text-caption text-dim flex items-center gap-2"><input type="checkbox" checked={aiVisuals} onChange={e => setAiVisuals(e.target.checked)} /> This has realistic AI visuals (adds the AI label settings)</label>
          <div className="flex items-center gap-2 flex-wrap justify-end">
          {pickedList.length === 0 ? <span className="text-caption text-faint">Pick a video or picture first.</span> : !anyAccount ? <span className="text-caption text-faint">{byPlace ? 'Tick where you want to post first.' : 'Tick at least one account first.'}</span>
            : !pickedPicture && !hasYouTube && <span className="text-caption text-faint">{byPlace ? 'Tick YouTube to make a YouTube upload.' : 'Tick an account that has YouTube first.'}</span>}
          <button className="btn" disabled={!pickedList.length || pickedPicture || !hasYouTube || busy === 'start'} onClick={() => start(true)} data-youtube-upload
            title="Keeps the whole video. Makes its title, tags and thumbnail."><Film size={14} /> Make a YouTube upload</button>
          <button className={`btn ${job ? '' : 'btn-accent'}`} disabled={!pickedList.length || !anyAccount || busy === 'start'} onClick={() => start()}>
            {busy === 'start' ? <Loader2 size={14} className="spin" /> : <Send size={14} />} Make versions{pickedList.length > 1 ? ` for ${pickedList.length}` : ''}
          </button>
          </div>
        </div>
        {msg && <div className="text-caption text-dim" role="status">{msg}</div>}
      </section>

      {st?.jobs && st.jobs.length > 0 && (
        <section className="space-y-3" aria-labelledby="post-jobs">
          <h2 id="post-jobs" className="section-title">Made already</h2>
          <div className="flex flex-wrap gap-2">
            {(allJobs ? st.jobs : st.jobs.slice(0, 8)).map(j => (
              <button key={j.id} type="button" onClick={() => setJobId(j.id)} aria-pressed={j.id === jobId} className="card px-4 py-3 text-left min-w-[220px] max-w-full" style={{ borderColor: j.id === jobId ? 'var(--color-accent)' : undefined }}>
                <div className="flex items-center gap-2"><Pill tone={JOB_WORDS[j.status].tone}>{JOB_WORDS[j.status].label}</Pill><span className="text-caption text-faint">{j.versions} {j.versions === 1 ? 'version' : 'versions'}</span></div>
                <div className="text-body font-medium truncate mt-1">{j.title || 'Untitled'}</div>
                {(j.status === 'error' || j.step !== JOB_WORDS[j.status].label) && <div className="text-caption text-faint truncate">{j.status === 'error' ? j.error : j.step}</div>}
              </button>
            ))}
          </div>
          {st.jobs.length > 8 && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAllJobs(v => !v)} data-post-all>{allJobs ? 'Show fewer' : `Show all ${st.jobs.length}`}</button>}
        </section>
      )}

      {job && <Review job={job} tz={st?.tz} postiz={st?.postiz} onJob={setJob} setMsg={setMsg} reload={load} />}

      {st?.log && st.log.length > 0 && <PostLog log={st.log} onRefresh={async () => { await post('refresh'); load() }} />}

      {st?.postiz && !canSend && (
        <details className="card p-4 text-body text-dim leading-relaxed" data-connect-scheduler>
          <summary className="cursor-pointer text-ink font-medium">Connect a scheduler (advanced)</summary>
          <div className="mt-2">LimeSauce can post for you at a set time through Postiz, a free program you run on your own PC. Without it you can still make every version here and upload it yourself.</div>
          <ol className="list-decimal pl-6 mt-2 space-y-0.5">
            <li>Set up Postiz and make your account there. <a className="underline" href="https://docs.postiz.com" target="_blank" rel="noreferrer">The Postiz guide</a> shows how.</li>
            <li>Connect each of your channels in Postiz.</li>
            <li>In Postiz Settings, copy the Public API key and <button type="button" className="underline" onClick={() => openSetup('extras')}>paste it in the setup window</button>, under Posting at a set time.</li>
          </ol>
        </details>
      )}

      {st?.needs && st.needs.length > 0 && (
        <details className="card p-4">
          <summary className="text-body font-medium cursor-pointer">Details you can still add to your accounts ({st.needs.length})</summary>
          <ul className="mt-2 text-caption text-dim list-disc pl-6 space-y-0.5">{st.needs.map(n => <li key={n}>{n}</li>)}</ul>
          <div className="text-caption text-faint mt-2">These are saved on this PC only, in the file post-accounts.json.</div>
        </details>
      )}
    </div>
  )
}

function Review({ job, tz, postiz, onJob, setMsg, reload }: { job: PostJob; tz?: string; postiz?: { up: boolean; hasKey: boolean }; onJob: (j: PostJob) => void; setMsg: (m: string | null) => void; reload: () => void }) {
  const [busy, setBusy] = useState<string | null>(null)
  const [result, setResult] = useState<string | null>(null)
  const groups = useMemo(() => byAccount(job.versions || []), [job])
  const running = job.status === 'running' || job.status === 'queued' || job.status === 'waiting-gpu'
  const ids = sendable(job.versions || [])
  // Live captions: when the source is a viral edit with a caption track, fix its captions and remake the versions.
  const [capsLive, setCapsLive] = useState(false)
  const [capsOpen, setCapsOpen] = useState(false)
  const src = (job.content as { file?: string }).file || ''
  useEffect(() => { let dead = false; setCapsLive(false); if (src && /.mp4$/i.test(src)) cc().captionsStatus?.(src).then(r => { if (!dead) setCapsLive(!!(r && r.live)) }).catch(() => {}); return () => { dead = true } }, [src])
  const update = async (v: PostVersion, patch: Record<string, unknown>) => {
    const r = await post<{ ok: boolean; job?: PostJob; error?: string }>('update', job.id, v.id, patch)
    if (r.job) onJob(r.job); else if (r.error) setResult(r.error)
  }
  const act = async (op: 'approve' | 'drafts' | 'skip') => {
    setBusy(op); setResult(null)
    const r = await post<{ ok: boolean; error?: string; needsKey?: boolean; results?: { id: string; ok: boolean; error?: string | null }[] }>(op, job.id, ids)
    setBusy(null)
    setResult(op === 'skip' ? (r.ok ? `Skipped ${ids.length}.` : r.error || 'Could not skip.') : resultLine(op, r))
    const j = await post<{ ok: boolean; job?: PostJob }>('job', job.id); if (j.job) onJob(j.job)
    reload()
  }
  return (
    <section className="space-y-4" aria-labelledby="post-review">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="min-w-0">
          <h2 id="post-review" className="text-section font-semibold truncate">2. Review: {job.content.title || 'Untitled'}</h2>
          <div className="text-caption text-dim">{job.content.contentType ? `Looks like ${job.content.contentType}. ` : ''}{running ? '' : job.step}{job.captionSource === 'fallback' || job.captionSource === 'mixed' ? ' Some captions are simple ones, because the writing model did not answer.' : ''}</div>
          {job.content.summary && <div className="text-caption text-faint mt-0.5 line-clamp-2">What is in it: {job.content.summary}</div>}
        </div>
        <div className="flex items-center gap-2">
          {job.status === 'error' && <button className="btn btn-sm" onClick={() => post('retry', job.id)}><RefreshCw size={12} /> Try again</button>}
          {capsLive && <button className="btn btn-sm" disabled={running} onClick={() => setCapsOpen(true)} title="Fix the captions. The versions are made again."><Captions size={12} /> Live captions</button>}
        </div>
      </div>
      {job.status === 'error' && <div className="text-caption text-bad flex gap-2"><AlertTriangle size={14} className="mt-0.5 shrink-0" />{job.error}</div>}
      {running && <JobProgress stage={job.step || 'Starting'} phase={phaseOf(job.status)} startedAt={job.createdAt} onCancel={() => post('cancel', job.id)} />}
      {(job.duplicates || []).length > 0 && <div className="text-caption text-warn flex gap-2"><AlertTriangle size={14} className="mt-0.5 shrink-0" />The same video or caption goes to one app twice: {job.duplicates!.map(d => `${d.a} and ${d.b}`).join('; ')}</div>}
      {job.variety && !job.variety.ok && <div className="text-caption text-warn">Two captions are too alike ({Math.round(job.variety.worst.overlap * 100)}% of the words are the same: {job.variety.worst.a} and {job.variety.worst.b}). Pick another caption for one.</div>}

      {job.status === 'review' && postiz?.hasKey && (
        <div className="card px-4 py-3 flex items-center gap-2 flex-wrap sticky top-0 z-10">
          <span className="text-caption text-dim mr-auto">{ids.length} selected</span>
          <button className="btn btn-sm" disabled={!ids.length || !!busy} onClick={() => act('skip')}><X size={12} /> Skip</button>
          {postiz?.hasKey && <button className="btn btn-sm" disabled={!ids.length || !!busy} onClick={() => act('drafts')}>{busy === 'drafts' ? <Loader2 size={12} className="spin" /> : null} Save as drafts in Postiz</button>}
          {postiz?.hasKey && <button className="btn btn-accent btn-sm" disabled={!ids.length || !!busy} onClick={() => act('approve')}>{busy === 'approve' ? <Loader2 size={12} className="spin" /> : <Check size={12} />} Approve selected</button>}
        </div>
      )}
      {result && <div className="text-caption text-dim" role="status">{result}</div>}
      {capsOpen && <LiveCaptionsDialog video={src} title={job.content.title || 'Schedule post source'} onClose={() => setCapsOpen(false)} onSaved={async () => { const r = await post<{ ok: boolean; error?: string; count?: number }>('rerender', job.id); setResult(r.ok ? `Captions saved. Making ${r.count} video version${r.count === 1 ? '' : 's'} again from the new file.` : r.error || 'Could not remake the versions.') }} />}

      <UploadCard job={job} tz={tz} postiz={postiz} onJob={onJob} reload={reload} />

      {groups.map(g => (
        <div key={g.accountId} className="space-y-2">
          <div className="section-label">{g.account}</div>
          <div className="grid gap-4" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(min(280px, 100%), 1fr))' }}>
            {g.versions.map(v => <VersionCard key={v.id} v={v} tz={tz} canSend={!!postiz?.hasKey} disabled={job.status !== 'review'} onChange={(p) => update(v, p)} />)}
          </div>
        </div>
      ))}
      {job.status === 'review' && postiz?.hasKey && <div className="text-caption text-faint">Approve sends the selected versions to Postiz as scheduled posts at the times shown. Save as drafts puts them in Postiz without a time. Nothing goes out any other way.</div>}
    </section>
  )
}

function VersionCard({ v, tz, canSend, disabled, onChange }: { v: PostVersion; tz?: string; /** A scheduler is connected; without one the person uploads by hand. */ canSend: boolean; disabled: boolean; onChange: (p: Record<string, unknown>) => void }) {
  const [text, setText] = useState(v.caption || '')
  useEffect(() => setText(v.caption || ''), [v.caption])
  // Saved on leaving the box, so a half typed year is never saved.
  const savedWhen = toLocalInput(v.schedule?.at)
  const [when, setWhen] = useState(savedWhen)
  useEffect(() => setWhen(savedWhen), [savedWhen])
  const saveWhen = () => { const iso = fromLocalInput(when); if (!iso) setWhen(savedWhen); else if (when !== savedWhen) onChange({ scheduleAt: iso }) }
  const zone = zoneNote(v.schedule?.at, tz)
  const limit = PLATFORM_LIMIT[v.platform] || 2200
  const n = chars(text)
  const locked = disabled || v.state === 'scheduled' || v.state === 'skipped'
  const media = (v.urls && v.urls.length ? v.urls : [v.url]).filter(Boolean) as string[]
  return (
    <article className="card overflow-hidden flex flex-col" aria-label={`${v.account} ${v.platformLabel}`}>
      <div className="bg-black/50 grid place-items-center relative" style={{ aspectRatio: v.kind === 'video' ? '9 / 12' : (v.aspect || '1:1').replace(':', ' / ') }}>
        {v.kind === 'video' && media[0] ? <video src={media[0]} controls muted preload="metadata" className="w-full h-full object-contain" />
          : media.length ? <div className="flex w-full h-full overflow-x-auto snap-x">{media.map(u => <img key={u} src={u} alt="" className="h-full w-full object-contain snap-center shrink-0" />)}</div>
            : <span className="text-caption text-faint flex items-center gap-1">{v.kind === 'video' ? <Film size={12} /> : <ImageIcon size={12} />} Rendering</span>}
        {media.length > 1 && <span className="absolute bottom-2 right-2 chip">{media.length} slides</span>}
      </div>
      <div className="p-4 space-y-2 flex-1 flex flex-col">
        <div className="flex items-center gap-2">
          {canSend && <input type="checkbox" aria-label="Select" checked={v.selected && !locked} disabled={locked} onChange={e => onChange({ selected: e.target.checked })} />}
          <span className="text-body font-semibold">{v.platformLabel}</span>
          {canSend && <span className="ml-auto">{v.sending ? <Pill tone="busy">Being sent</Pill> : <Pill tone={VERSION_WORDS[v.state].tone}>{VERSION_WORDS[v.state].label}</Pill>}</span>}
        </div>
        <div className="text-caption text-faint">{v.probe ? `${v.probe.w}x${v.probe.h}` : v.size ? v.size.join('x') : ''}{v.duration ? `, ${Math.round(v.duration * 10) / 10}s` : ''}{v.hookOverlay ? `, hook "${v.hookOverlay.text}"` : ''}</div>
        {v.variants && v.variants.length > 0 && (
          <div className="flex gap-1" role="radiogroup" aria-label="Pick a caption">
            {v.variants.map((c, i) => (
              <button key={i} type="button" role="radio" aria-checked={v.captionIndex === i} disabled={locked} onClick={() => onChange({ captionIndex: i })}
                className="btn btn-sm !px-2" style={{ borderColor: v.captionIndex === i ? 'var(--color-accent)' : undefined }} title={`hook ${c.score.hook}, keywords ${c.score.keywords}, length ${c.score.length}${c.score.banned.length ? ', banned: ' + c.score.banned[0] + (c.score.banned.length > 1 ? ` +${c.score.banned.length - 1}` : '') : ''}`}>
                {i + 1} <span className="text-faint">{c.score.total}</span>
              </button>
            ))}
          </div>
        )}
        <textarea className="input w-full !py-2 min-h-28 flex-1" value={text} disabled={locked}
          onChange={e => setText(e.target.value)} onBlur={() => { if (text !== (v.caption || '')) onChange({ caption: text }) }} aria-label="Caption" />
        <div className={`text-caption tabular-nums ${n > limit ? 'text-bad' : 'text-faint'}`}>{n} / {limit}</div>
        {!canSend && <ByHand v={v} text={text} />}
        {canSend && <label className="text-caption text-dim flex items-center gap-2"><CalendarClock size={12} />
          <input type="datetime-local" aria-label="When to post" className="input min-w-0 flex-1" disabled={locked} value={when}
            onChange={e => setWhen(e.target.value)} onBlur={saveWhen} />
        </label>}
        {canSend && zone && <div className="text-caption text-dim">{zone}</div>}
        {canSend && v.schedule && <div className="text-caption text-faint">{v.schedule.reason}</div>}
        <ul className="text-caption text-dim space-y-0.5">
          {canSend && <li>{v.gate}</li>}
          {v.aiDisclosure.needed && <li className="text-warn">AI label: {v.aiDisclosure.how || 'add it in the app'}</li>}
          <li>Music: {v.rights}</li>
          {v.overlapWarning && <li className="text-warn">This caption is close to one for another account. Pick another.</li>}
          {v.lastError && <li className="text-bad">{v.lastError}</li>}
          {v.postizIds && v.postizIds.length > 0 && <li>Saved in Postiz (number {v.postizIds.join(', ')})</li>}
        </ul>
      </div>
    </article>
  )
}

function PostLog({ log, onRefresh }: { log: { account: string; platform: string; state: string; at?: string; postizState?: string | null; postizIds: string[]; caption: string }[]; onRefresh: () => void }) {
  return (
    <section className="card p-4 space-y-2" aria-labelledby="post-log">
      <div className="flex flex-wrap items-center justify-between gap-2"><h2 id="post-log" className="section-title">Sent to Postiz</h2><button className="btn btn-ghost btn-sm" onClick={onRefresh}><RefreshCw size={12} /> Check status</button></div>
      <ul className="divide-y divide-line text-caption">
        {log.slice(0, 20).map((p, i) => (
          <li key={i} className="py-2 flex flex-wrap gap-x-3 gap-y-1 items-baseline">
            <span className="w-40 truncate">{p.account}</span><span className="w-28 text-dim">{p.platform}</span>
            <span className="w-40 text-faint">{p.at ? new Date(p.at).toLocaleString() : ''}</span>
            <span className="text-dim">{p.postizState || (p.state === 'scheduled' ? 'scheduled' : 'draft')}</span>
            <span className="text-faint truncate min-w-40 flex-1">{p.caption.split('\n')[0]}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}

export default Post
