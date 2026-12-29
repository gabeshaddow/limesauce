// YouTube parts that run on the app's own YouTube engine (yt-ipc.cjs): the upload audit shown in
// My channels, and the season calendar, pre-publish check and title lab shown in Tools. They lived in
// the Faceless research panel until its keyword, outlier and competitor tabs were dropped as a second
// copy of YouTube. All data comes from the main-process YouTube engine (yt-ipc.cjs). Every number
// shows its source and when it was fetched; nothing here is example data.
import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { AlertTriangle, CalendarClock, Loader2, RefreshCw, Square, Youtube } from 'lucide-react'
import { cc } from '../../lib/api'
import { YtState, YtJob, YtAuditRow, fmtNum, scoreTone, shortDate, FLAG_LABEL, YtPrepublish } from '../../lib/youtube'
import { Pill, EmptyState } from '../../components/ui'
import { openSettingsOn } from '../../components/NeedsSetup'
import { focus, input, th, Panel, Problem, Source, Skel } from './shared'
import { YtThumb } from './thumbs'

/** Loads the suite state and refreshes it whenever a main-process job changes. */
export function useYtState() {
  const [st, setSt] = useState<YtState | null>(null)
  const [err, setErr] = useState('')
  const load = useCallback(async () => {
    try {
      const r = await cc().ytState?.()
      if (!r) { setErr('The YouTube engine is not loaded in this app session yet. Restart LimeSauce to load it.'); return }
      if (!r.ok) { setErr(r.locked ? 'Unlock LimeSauce to see YouTube research.' : (r.error || 'Could not load YouTube research.')); return }
      setErr(''); setSt(r)
    } catch (e: any) { setErr(String(e?.message || e)) }
  }, [])
  useEffect(() => {
    load()
    const off = cc().onYtChanged?.((jobs) => { setSt(s => s ? { ...s, jobs } : s); if (jobs.some(j => j.status !== 'running')) load() })
    return () => { off?.() }
  }, [load])
  return { st, err, reload: load }
}

function JobLine({ job, onCancel }: { job: YtJob; onCancel: (id: string) => void }) {
  if (job.status === 'running') return (
    <div className="flex items-center gap-3 text-body text-dim" role="status" aria-live="polite">
      <Loader2 size={16} className="spin text-accent" />
      <span className="flex-1 truncate">{job.step}</span>
      <button className={`btn btn-sm ${focus}`} onClick={() => onCancel(job.id)}><Square size={12} /> Cancel</button>
    </div>
  )
  if (job.status === 'error') return <div className="yt-error" role="alert"><AlertTriangle size={14} className="mt-0.5 shrink-0" />{job.error}</div>
  return null
}

function useJob(st: YtState | null, kind: string, label?: string) {
  return useMemo(() => (st?.jobs || []).filter(j => j.kind === kind && (!label || j.label.toLowerCase() === label.toLowerCase())).slice(-1)[0], [st, kind, label])
}


// ---------- own channel audit ----------
/** The upload audit as My channels shows it: loads its own state and says so when the engine is not there. */
export function ChannelAudit() {
  const { st, err, reload } = useYtState()
  return (
    <Panel title="Upload check" icon={<Youtube size={16} />} sub="Checks every video you uploaded." data-channel-audit>
      {err ? <Problem text={err} onRetry={reload} /> : !st ? <Skel shape="table" n={4} /> : <AuditPanel st={st} onCancel={id => { cc().ytCancel?.(id) }} />}
    </Panel>
  )
}

export function AuditPanel({ st, onCancel }: { st: YtState; onCancel: (id: string) => void }) {
  const job = useJob(st, 'audit')
  const a = st.state.audit
  const [more, setMore] = useState(false)
  // Without a channel there is nothing to check, so the button that would only fail is not shown.
  if (!st.own.handle && !st.own.id && !a) return <EmptyState icon={<Youtube size={16} />} title="Add your channel first" body="Then this lists what to fix on each of your videos. No sign-in is needed." action={<button className={`btn ${focus}`} onClick={() => openSettingsOn('profile')}>Add my channel</button>} />
  return (
    <div className="yt-stack">
      <div className="yt-toolbar">
        <span className="text-body text-dim flex-1">{st.own.handle}</span>
        <button className={`btn ${focus}`} onClick={() => cc().ytAudit?.({ fresh: true })} disabled={job?.status === 'running'}><RefreshCw size={14} /> Check my uploads</button>
      </div>
      {job && <JobLine job={job} onCancel={onCancel} />}
      {!a ? <EmptyState icon={<Youtube size={16} />} title="Not checked yet" body="Press Check my uploads. It reads every video on your channel and lists what to fix." />
        : <>
          <div className="flex flex-wrap gap-2">
            <Pill tone="neutral">{a.summary.ambienceVideos} videos checked</Pill>
            <Pill tone="neutral">{fmtNum(a.summary.totalViews)} views</Pill>
            <Pill tone={a.summary.falseFourK ? 'bad' : 'ok'}>{a.summary.falseFourK} not really 4K</Pill>
            <Pill tone={a.summary.oddResolution ? 'bad' : 'ok'}>{a.summary.oddResolution} at an odd size</Pill>
            <Pill tone={a.summary.lowFps ? 'warn' : 'ok'}>{a.summary.lowFps} under 30 fps</Pill>
            <Pill tone={a.summary.noChapters ? 'warn' : 'ok'}>{a.summary.noChapters} without chapters</Pill>
            <Pill tone={a.summary.repeatThumbnail ? 'warn' : 'ok'}>{a.summary.repeatThumbnail} repeat thumbnails</Pill>
            <Pill tone={a.summary.tooClose ? 'warn' : 'ok'}>{a.summary.tooClose} under 3 days apart</Pill>
          </div>
          {a.summary.mixedAudience && <p className="yt-help">{a.summary.mixedAudience}</p>}
          <div className="yt-table-wrap">
            <table className="yt-table">
              <thead><tr><th className={th}>Video</th><th className={th}>Uploaded</th><th className={`${th} yt-num`}>Views</th><th className={`${th} yt-num`} title="Views compared with your usual video">vs usual</th><th className={th}>Size</th><th className={th}>To fix</th></tr></thead>
              <tbody>{a.rows.slice(0, more ? undefined : 10).map((r: YtAuditRow) => (
                <tr key={r.id}>
                  <td><div className="yt-video-cell"><YtThumb id={r.id} /><span className="min-w-0"><a className="yt-video-title" href={'https://youtu.be/' + r.id} target="_blank" rel="noreferrer" title={r.title}>{r.title}</a><span className="yt-note block max-w-[280px] truncate" title={r.thumbText || ''}>{r.thumbText ? 'Thumbnail says: ' + r.thumbText.replace(/\s*\/\s*/g, ' ') : 'Thumbnail words not read'}</span></span></div></td>
                  <td className="text-dim whitespace-nowrap">{shortDate(r.uploadDate)}</td>
                  <td className="yt-num">{fmtNum(r.views)}</td>
                  <td className="yt-num">{r.multiple == null ? 'n/a' : r.multiple + 'x'}</td>
                  <td className="whitespace-nowrap tabular-nums text-dim">{r.width}x{r.height}<br />{r.fps} fps</td>
                  <td className="min-w-[190px]">{r.flags.length ? <ul className="yt-facts">{r.flags.map(f => <li key={f.id} title={f.text} className={f.id === 'false-4k' || f.id === 'odd-resolution' ? 'text-bad' : 'text-warn'}>{FLAG_LABEL[f.id] || f.id}</li>)}</ul> : <span className="text-ok">Nothing</span>}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
          {a.rows.length > 10 && <button className={`btn btn-ghost w-fit ${focus}`} aria-expanded={more} onClick={() => setMore(m => !m)}>{more ? 'Show fewer' : `Show all ${a.rows.length} uploads`}</button>}
          <Source text={a.source} at={a.at} />
        </>}
    </div>
  )
}

// ---------- season calendar ----------
export function SeasonPanel({ st }: { st: YtState }) {
  const open = st.season.windows.filter(w => w.status === 'open')
  const next = st.season.windows.filter(w => w.status === 'upcoming').slice(0, 3)
  return (
    <Panel title="When to upload for each season" icon={<CalendarClock size={16} />} sub="Upload by these dates to be on time.">
      <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {[...open, ...next].map(w => (
          <div key={w.id} className="yt-tile space-y-2">
            <div className="flex flex-wrap items-center gap-2"><span className="text-body font-semibold flex-1">{w.label}</span><Pill tone={w.status === 'open' ? 'ok' : 'neutral'}>{w.status === 'open' ? `Open, ${w.daysLeft} days left` : `In ${w.daysUntilOpen} days`}</Pill></div>
            <div className="text-body text-dim tabular-nums">Upload by {w.uploadBy}</div>
            <div className="yt-note">{w.note} Scenes: {w.scenes.join(', ')}.</div>
          </div>
        ))}
      </div>
      <Source text={`${st.season.rule} Source: ${st.season.source}. Today is ${st.season.today}.`} />
    </Panel>
  )
}

// ---------- pre-publish audit ----------
export function PrepublishAudit({ st, defaults }: { st: YtState; defaults?: { file?: string; title?: string; description?: string; tags?: string; thumbnailText?: string } }) {
  const [file, setFile] = useState(defaults?.file || '')
  const [title, setTitle] = useState(defaults?.title || '')
  const [desc, setDesc] = useState(defaults?.description || '')
  const [thumb, setThumb] = useState(defaults?.thumbnailText || '')
  useEffect(() => { if (defaults?.file) setFile(defaults.file) }, [defaults?.file])
  useEffect(() => { if (defaults?.title) setTitle(defaults.title) }, [defaults?.title])
  useEffect(() => { if (defaults?.description) setDesc(defaults.description) }, [defaults?.description])
  const job = (st.jobs || []).filter(j => j.kind === 'prepublish').slice(-1)[0]
  const res: YtPrepublish | undefined = job?.status === 'done' ? job.result : undefined
  const pick = async () => { const r = await cc().mediaPick?.('video'); if (r?.ok && r.paths?.[0]) setFile(r.paths[0]) }
  const run = () => cc().ytPrepublish?.({ file, title, description: desc, thumbnailText: thumb, chaptersText: desc })

  const [thumbFile, setThumbFile] = useState('')
  const [thumbRes, setThumbRes] = useState<{ ok: boolean; score?: number; flags?: string[]; formula?: string; error?: string; parts?: { readability: number; words: number; honesty: number } } | null>(null)
  const pickThumb = async () => { const r = await cc().mediaPick?.('image'); if (r?.ok && r.paths?.[0]) setThumbFile(r.paths[0]) }
  const scoreThumb = async () => { setThumbRes(null); const r = await cc().thumbScore?.(thumbFile, { words: thumb, verified4k: !!res?.verified4k, recent: (st.state.audit?.rows || []).map(x => x.thumbText || '').filter(Boolean) }); setThumbRes(r || { ok: false, error: 'Not available in this app session.' }) }
  return (
    <div className="yt-stack !gap-3">
      <div className="flex gap-2 flex-wrap">
        <input className={`${input} flex-1 min-w-[240px]`} value={file} onChange={e => setFile(e.target.value)} placeholder="Finished video file" aria-label="Finished video file" />
        <button className={`btn ${focus}`} onClick={pick}>Choose</button>
      </div>
      <input className={`${input} w-full`} value={title} onChange={e => setTitle(e.target.value)} placeholder="Title" aria-label="Title" />
      <input className={`${input} w-full`} value={thumb} onChange={e => setThumb(e.target.value)} placeholder="Thumbnail words, for example QUIET HOURS" aria-label="Thumbnail words" />
      <textarea className={`${input} w-full min-h-[84px]`} value={desc} onChange={e => setDesc(e.target.value)} placeholder="Description with chapters (0:00 First track ...)" aria-label="Description" />
      <button className={`btn w-fit ${focus}`} onClick={run} disabled={!file || job?.status === 'running'}>Check before publishing</button>
      {job && <JobLine job={job} onCancel={(id) => cc().ytCancel?.(id)} />}
      {res && (
        <div className="space-y-2">
          <Pill tone={res.ready ? 'ok' : 'bad'}>{res.ready ? 'Ready to upload' : 'Not ready'}</Pill>
          <ul className="text-body space-y-1">{res.checks.map(c => <li key={c.id} className={c.ok ? 'text-ok' : c.blocking ? 'text-bad' : 'text-warn'}>{c.ok ? 'Pass' : c.blocking ? 'Blocks' : 'Warning'}: {c.id.replace(/-/g, ' ')}, {c.detail}</li>)}</ul>
          <Source text={res.source} at={res.at} />
        </div>
      )}
      <div className="flex gap-2 flex-wrap items-center pt-1">
        <input className={`${input} flex-1 min-w-[240px]`} value={thumbFile} onChange={e => setThumbFile(e.target.value)} placeholder="Thumbnail image to score" aria-label="Thumbnail image" />
        <button className={`btn ${focus}`} onClick={pickThumb}>Choose</button>
        <button className={`btn ${focus}`} onClick={scoreThumb} disabled={!thumbFile}>Score thumbnail</button>
      </div>
      {thumbRes && (thumbRes.ok
        ? <div className="text-body space-y-1"><div><span className={`font-semibold tabular-nums ${scoreTone(thumbRes.score || 0) === 'ok' ? 'text-ok' : scoreTone(thumbRes.score || 0) === 'warn' ? 'text-warn' : 'text-bad'}`}>{thumbRes.score}</span> <span className="text-dim">readability {thumbRes.parts?.readability} of 40, words {thumbRes.parts?.words} of 30, honesty {thumbRes.parts?.honesty} of 30</span></div>{(thumbRes.flags || []).map(f => <div key={f} className="text-warn">{f}</div>)}<Source text={thumbRes.formula} /></div>
        : <p className="yt-error">{thumbRes.error}</p>)}
      <p className="yt-note">Made a scene with AI that looks real? Tick the altered or synthetic content box when you upload.</p>
    </div>
  )
}

// ---------- titles (yt-pack + local 27B, scored locally) ----------
// `ambience`: the keyword sits in one of the user's own ambience niches, so the long ambience title formula applies.
export function TitleLab({ st, brief, keywords, ambience = false }: { st: YtState; brief: string; keywords: string[]; ambience?: boolean }) {
  const [b, setB] = useState(brief)
  useEffect(() => { setB(brief) }, [brief])
  const job = (st.jobs || []).filter(j => j.kind === 'titles').slice(-1)[0]
  const res = st.state.titles
  const [copied, setCopied] = useState('')
  const copy = async (t: string) => { try { await navigator.clipboard.writeText(t); setCopied(t); setTimeout(() => setCopied(''), 1500) } catch {} }
  return (
    <div className="yt-stack !gap-3">
      <div className="flex gap-2 flex-wrap">
        <input className={`${input} flex-1 min-w-[240px]`} value={b} onChange={e => setB(e.target.value)} aria-label="What the video is" placeholder="What the video is" />
        <button className={`btn ${focus}`} disabled={!b.trim() || job?.status === 'running'} onClick={() => cc().ytTitles?.({ kind: ambience ? 'fireplace' : 'faceless', brief: b, keywords })}>Write 5 titles</button>
      </div>
      <Source text={`${ambience ? 'Formula: place + month or season + weather + one sound + use + lead instruments, under 15 words. 4K is removed unless the export is verified 3840x2160.' : 'Concrete payoff first, under 70 characters, no clickbait.'} Scored against your last 10 uploads so titles do not repeat.`} />
      {job && <JobLine job={job} onCancel={(id) => cc().ytCancel?.(id)} />}
      {res && res.titles.length > 0 && (
        <ul className="divide-y divide-line">
          {res.titles.map(t => (
            <li key={t.title} className="flex items-center gap-3 py-2 text-body">
              <span className={`w-8 text-right tabular-nums font-semibold ${scoreTone(t.score) === 'ok' ? 'text-ok' : scoreTone(t.score) === 'warn' ? 'text-warn' : 'text-bad'}`} title={`coverage ${t.parts.coverage}, length ${t.parts.length}, specificity ${t.parts.specificity}, novelty ${t.parts.novelty}`}>{t.score}</span>
              <span className="flex-1">{t.title}</span>
              {t.flags.length > 0 && <span className="text-caption text-warn" title={t.flags.join(' ')}>check</span>}
              <button className={`btn btn-sm btn-ghost ${focus}`} onClick={() => copy(t.title)}>{copied === t.title ? 'Copied' : 'Copy'}</button>
            </li>
          ))}
          <li className="pt-2"><Source text={res.source} at={res.at} /></li>
        </ul>
      )}
    </div>
  )
}
