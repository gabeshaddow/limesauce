// YouTube > Scripts (upgrade 3): transcripts of real outliers in the owner's niches, their structure (hook type,
// one idea, proof, payoff, call to action, beats, pace), and new scripts written by the local 27B from one
// chosen structure plus the findings and an optional kit. Each script is checked against its structure.
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { HelpersForError } from './GetHelpers'
import { AlertTriangle, Check, Copy, FileText, Library, Loader2, PenLine, Plus, RefreshCw, Trash2, TrendingUp } from 'lucide-react'
import { EmptyState, Pill } from './ui'
import { KitPicker } from './KitPicker'
import { onHandoff } from '../lib/handoff'
import { focus, input, Panel, Source, Skel, Loading } from '../views/studio-iq/shared'
import { YtThumb } from '../views/studio-iq/thumbs'
import { scriptLib, waitTask, fmtSec, beatCoverage, SlEntry, SlScript, Pickable } from '../lib/researchTools'


function Structure({ e }: { e: SlEntry }) {
  const s = e.structure
  if (!s) return <p className="yt-help">Not broken down yet. It opens with a {e.ruleHook?.type || 'statement'}. Press Find its structure to get the rest.</p>
  const line = (k: string, v: React.ReactNode) => <div><dt className="yt-note">{k}</dt><dd>{v}</dd></div>
  return (
    <>
      <p className="text-body"><b className="font-semibold">Opens with: {s.hookType}.</b> <span className="text-dim">{s.hookWhy}</span></p>
      <ol className="yt-facts" aria-label="Beats in order">{s.beats.map((b, i) => <li key={i}>{i + 1}. {b.part} <span className="text-faint tabular-nums">at {b.at}%</span></li>)}</ol>
      <details className="yt-more"><summary>See how it is built</summary>
        <dl className="grid gap-2 text-body mt-3">{line('Each part', s.beats.map(b => `${b.part}: ${b.summary}`).join('; '))}{line('One idea', s.oneIdea)}{line('Proof', s.proof.join('; '))}{line('Payoff', s.payoff)}{line('What it asks you to do', s.cta)}</dl>
        <p className="yt-note mt-2">Broken down by {e.method}</p>
      </details>
    </>
  )
}

function ScriptView({ sc, entry }: { sc: SlScript; entry?: SlEntry }) {
  const [copied, setCopied] = useState(false)
  const cover = entry?.structure ? beatCoverage(entry.structure.beats, sc.script.beats) : []
  return (
    <article className="bento yt-panel" data-script={sc.id}>
      <div className="flex items-start gap-3 flex-wrap">
        <div className="flex-1 min-w-[240px]"><h3 className="text-section font-semibold">{sc.script.title}</h3><p className="yt-note mt-0.5">Built like "{sc.fromTitle}". {sc.check.words} words for {sc.lengthSec} seconds (aim {sc.check.target}).</p></div>
        <Pill tone={sc.check.ok ? 'ok' : 'warn'}>{sc.check.ok ? 'Follows its structure' : 'Look at the notes below'}</Pill>
        <button className={`btn btn-sm ${focus}`} onClick={() => { navigator.clipboard.writeText(sc.script.beats.map(b => b.narration).join('\n\n')); setCopied(true) }}><Copy size={14} /> {copied ? 'Copied' : 'Copy script'}</button>
      </div>
      <ol className="grid gap-4 max-w-[76ch]">{sc.script.beats.map((b, i) => <li key={i}><span className="yt-note capitalize">{b.part}</span><p className="text-lead leading-relaxed">{b.narration}</p>{b.visual ? <p className="yt-note">On screen: {b.visual}</p> : null}</li>)}</ol>
      {!sc.check.ok && <ul className="text-body space-y-1">{sc.check.checks.filter(c => !c.ok).map(c => <li key={c.name} className="flex gap-2"><AlertTriangle size={14} className="text-warn mt-0.5 shrink-0" /><span>{c.name}: <span className="text-dim">{c.detail}</span></span></li>)}</ul>}
      <details className="yt-how"><summary>How this was checked</summary><div className="yt-how-body" style={{ whiteSpace: 'normal' }}>
        <div className="grid gap-1" aria-label="Structure check">{sc.check.checks.map(c => <p key={c.name} className="flex gap-2">{c.ok ? <Check size={14} className="text-ok mt-0.5 shrink-0" aria-label="Good" /> : <AlertTriangle size={14} className="text-warn mt-0.5 shrink-0" aria-label="Look" />}<span>{c.name}: {c.detail}</span></p>)}</div>
        {cover.length > 0 && <p aria-label="Source beats hit">Parts it copied from the video: {cover.map((c, i) => <span key={i} className={c.hit ? 'text-ok' : 'text-warn'}>{i ? ', ' : ''}{c.part}{c.hit ? '' : ' (missing)'}</span>)}</p>}
        <p>On "{sc.topic}". {sc.kitName ? `For ${sc.kitName}. ` : ''}{sc.findings ? 'It read what earlier videos taught it. ' : ''}Written on this PC by {sc.model}.</p>
      </div></details>
    </article>
  )
}

export function ScriptLibrary() {
  const [lib, setLib] = useState<{ structures: SlEntry[]; scripts: SlScript[]; note: string } | null>(null)
  const [err, setErr] = useState('')
  const [rows, setRows] = useState<Pickable[] | null>(null)
  const [picked, setPicked] = useState<string[]>([])
  const [links, setLinks] = useState('')
  const [step, setStep] = useState('')
  const [busy, setBusy] = useState(false)
  const [sel, setSel] = useState<string | null>(null)
  const [topic, setTopic] = useState('')
  // A topic sent here from another page fills the form, so bring the form into view (again once the library has loaded).
  const form = useRef<HTMLDivElement>(null), add = useRef<HTMLDivElement>(null), [sent, setSent] = useState(0)
  const [niche, setNiche] = useState('')
  const [len, setLen] = useState(60)
  const [kitId, setKitId] = useState<string | null>(null)
  const [last, setLast] = useState<SlScript | null>(null)
  const load = useCallback(async () => { const r = await scriptLib.list(); if (r.ok && r.structures) { setLib({ structures: r.structures, scripts: r.scripts || [], note: r.note || '' }); setErr('') } else setErr(r.locked ? 'Unlock LimeSauce to use the script library.' : (r.error || 'Could not read the library.')) }, [])
  useEffect(() => { load() }, [load])
  useEffect(() => onHandoff('scripts', (h) => { setTopic(h.text); setSent(h.at); const n = (h.settings as { niche?: string } | undefined)?.niche; if (n) setNiche(n) }), [])
  const ready = !!lib
  useEffect(() => { if (sent) form.current?.scrollIntoView({ block: 'center' }) }, [sent, ready])
  const run = async (start: () => ReturnType<typeof scriptLib.add>, after?: (t: any) => void) => {
    if (busy) return
    setBusy(true); setErr(''); setStep('Starting')
    try {
      const r = await start()
      if (!r.ok || !r.taskId) { setErr(r.error || 'Could not start.'); return }
      const t = await waitTask(scriptLib.task, r.taskId, setStep)
      if (t.status !== 'done') setErr(t.error || 'It stopped.')
      if (after) after(t)
      await load()
    } finally { setBusy(false); setStep('') }
  }
  const have = new Set((lib?.structures || []).map(e => e.id))
  const chosen = lib?.structures.find(e => e.id === sel) || lib?.structures.find(e => e.structure) || null
  const empty = !!lib && !lib.structures.length
  const missing = (lib?.structures || []).filter(e => !e.structure).length
  const older = (lib?.scripts || []).filter(s => s.id !== last?.id)
  const addVideos = (
    <div ref={add}><Panel title="Add videos to learn from" icon={<TrendingUp size={16} />} sub="Pick or paste videos. It finds how each is built."
      right={<button className={`btn ${focus}`} onClick={async () => { const r = await scriptLib.outliers(true); if (r.ok) setRows(r.rows || []); else setErr(r.error || 'The numbers did not load. Try again.') }}>{rows ? 'Load again' : 'Show videos that did well'}</button>}>
      {rows && (rows.length ? <ul className="max-h-80 overflow-y-auto divide-y divide-line pr-2" aria-label="Breakout videos to pick">{rows.map(r => <li key={r.id}><label className="flex items-center gap-3 py-2 text-body cursor-pointer"><input type="checkbox" className="accent-[var(--color-accent)] w-4 h-4 shrink-0" disabled={have.has(r.id)} checked={have.has(r.id) || picked.includes(r.id)} onChange={e => setPicked(p => e.target.checked ? [...p, r.id] : p.filter(x => x !== r.id))} /><YtThumb id={r.id} className="w-20 shrink-0" /><span className="flex-1 min-w-0"><span className="block truncate" title={r.title}>{r.title}</span><span className="yt-note block truncate">{r.channel}{r.niche ? `, ${r.niche}` : ''}</span></span>{have.has(r.id) && <span className="yt-note text-ok">Added</span>}<span className="tabular-nums text-ok font-semibold" title="Views compared with its channel's usual video">{Math.round(r.multiple)}x</span></label></li>)}</ul> : <p className="yt-help">No videos with speech here yet. Read YouTube again under Best ideas, or paste links.</p>)}
      <textarea className={`${input} w-full`} rows={2} value={links} onChange={e => setLinks(e.target.value)} placeholder="Or paste YouTube links, one on each line" aria-label="YouTube links" />
      <button className={`btn w-fit ${focus}`} disabled={busy || (!picked.length && !links.trim())} onClick={() => run(() => scriptLib.add({ items: (rows || []).filter(r => picked.includes(r.id)), links }), () => { setPicked([]); setLinks('') })}><Plus size={14} /> Add and find the structure{picked.length ? ` (${picked.length})` : ''}</button>
    </Panel></div>
  )
  return (
    <div className="yt-stack">
      {err && <p className="yt-error" role="alert"><AlertTriangle size={14} className="mt-0.5 shrink-0" /> {err}</p>}
      <HelpersForError error={err} />
      {busy && <p className="text-body text-dim flex items-center gap-2" role="status"><Loader2 size={16} className="spin text-accent" /> {step}</p>}

      <div ref={form}><Panel title="Write a script" icon={<PenLine size={16} />} sub={chosen?.structure ? <>Built like <b className="text-ink font-semibold">{chosen.title}</b>, never its words.</> : 'Copies how a good video is built, never its words.'}>
        <div className="grid gap-3 sm:grid-cols-[1.8fr_1fr_120px]">
          <label className="yt-field">What it is about<input className={input} value={topic} onChange={e => setTopic(e.target.value)} placeholder="The sample behind a classic beat" aria-label="Topic" /></label>
          <label className="yt-field">Topic area, if you like<input className={input} value={niche} onChange={e => setNiche(e.target.value)} placeholder="Music production" aria-label="Niche" /></label>
          <label className="yt-field">Seconds long<input className={input} type="number" min={10} max={1800} value={len} onChange={e => setLen(Number(e.target.value) || 60)} aria-label="Length in seconds" /></label>
        </div>
        <div className="yt-toolbar">
          <KitPicker value={kitId} onPick={(k) => setKitId(k ? k.id : null)} />
          <button className={`btn btn-accent ${focus}`} disabled={busy || !chosen?.structure || !topic.trim()} onClick={() => chosen && run(() => scriptLib.write({ structureId: chosen.id, topic, niche, lengthSec: len, kitId }), (t) => { if (t.status === 'done' && t.result?.script) setLast(t.result.script) })}><FileText size={14} /> Write script</button>
          {lib && !chosen?.structure && <span className="text-body text-dim" data-needs-structure>First add one video and make its structure. The script copies how it is built. <button type="button" className={`py-0.5 text-ink underline ${focus}`} onClick={() => add.current?.scrollIntoView({ block: 'start' })}>Add a video</button></span>}
          <span className="yt-note">Written on this PC. If something else is using the graphics card, it waits.</span>
        </div>
      </Panel></div>
      {last && <ScriptView sc={last} entry={lib?.structures.find(e => e.id === last.structureId)} />}
      {empty && addVideos}

      <div className="yt-group-head"><h2 className="flex-1">Videos to learn from {lib ? <span className="text-faint font-normal tabular-nums">{lib.structures.length}</span> : null}</h2>
        {missing > 0 && <button className={`btn ${focus}`} disabled={busy} onClick={() => run(() => scriptLib.structure('all'))}><RefreshCw size={14} /> Find {missing} missing {missing === 1 ? 'structure' : 'structures'}</button>}</div>
      {!lib ? (err ? null : <Loading label="Loading your scripts"><Skel shape="panels" n={4} /></Loading>) : empty ? <EmptyState icon={<Library size={16} />} title="No videos yet" body="Press Show videos that did well above, tick a few where someone talks, then press Add." />
        : <ul className="grid gap-4 lg:grid-cols-2 items-start">{lib.structures.map(e => (
          <li key={e.id} className="bento yt-panel" style={chosen?.id === e.id ? { borderColor: 'var(--color-accent)' } : undefined} data-entry={e.id}>
            <div className="flex items-start gap-3">
              <YtThumb id={e.id} className="w-28 shrink-0" />
              <div className="flex-1 min-w-0"><a className="yt-video-title text-body font-semibold" href={e.url} target="_blank" rel="noreferrer" title={e.title}>{e.title}</a><p className="yt-note">{e.channel}{e.multiple ? <>, <span className="text-ok">{e.multiple}x its channel</span></> : ''}</p></div>
              <button className={`btn btn-sm btn-ghost btn-icon ${focus}`} title="Remove from the library" aria-label="Remove from the library" onClick={async () => { await scriptLib.remove(e.id); load() }}><Trash2 size={14} /></button>
            </div>
            <p className="text-body text-dim">"{e.metrics.hook.slice(0, 220)}"</p>
            <Structure e={e} />
            <div className="flex flex-wrap items-center gap-3">
              {e.structure ? <button className={`btn btn-sm ${focus}`} aria-pressed={chosen?.id === e.id} onClick={() => { setSel(e.id); form.current?.scrollIntoView({ block: 'center', behavior: 'smooth' }) }}>{chosen?.id === e.id ? <><Check size={14} /> Using this structure</> : 'Use this structure'}</button>
                : <button className={`btn btn-sm ${focus}`} disabled={busy} onClick={() => run(() => scriptLib.structure(e.id))}>Find its structure</button>}
              <span className="yt-note tabular-nums" title={`${e.metrics.wordsPerSecond} words a second, from ${e.transcriptFrom}${e.niche ? `. Topic: ${e.niche}` : ''}`}>{fmtSec(e.metrics.lengthSec)}, {e.metrics.words.toLocaleString()} words</span>
            </div>
          </li>))}</ul>}
      {lib && !empty && addVideos}

      {older.length > 0 && <>
        <div className="yt-group-head"><h2>Scripts you made <span className="text-faint font-normal tabular-nums">{lib?.scripts.length}</span></h2></div>
        {older.slice(0, 4).map(sc => <ScriptView key={sc.id} sc={sc} entry={lib?.structures.find(e => e.id === sc.structureId)} />)}
      </>}
      <Source text={`Real videos that beat their channel. Their words come from YouTube captions, or from Whisper on this PC when there are none. They are measured, then the chat model on this PC finds the structure.${lib?.note ? ` Readable copy: ${lib.note}. Data: script-library.json in the LimeSauce data folder.` : ''}`} />
    </div>
  )
}
