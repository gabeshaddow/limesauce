// YouTube > Captions and titles: a captions file from any video, then its titles, description and tags.
import React, { useCallback, useEffect, useState } from 'react'
import { HelpersForError, HelpersNote } from './GetHelpers'
import { useHelpers } from '../lib/helpers'
import { startOn } from '../lib/startOn'
import { AlertTriangle, Check, Copy, ExternalLink, FileVideo, FolderDown, Loader2, Mic, Type } from 'lucide-react'
import { cc, LlmProvider } from '../lib/api'
import { FileDrop } from './FileDrop'
import { focus, input, sel, Panel } from '../views/studio-iq/shared'

const STATUS: Record<string, string> = { 'needs-key': 'needs a key', offline: 'not running', online: 'ready', ok: 'ready' }

// ---------- shared ----------

function ProviderSelect({ value, onChange, providers }: { value: string; onChange: (v: string) => void; providers: LlmProvider[] | null }) {
  return (
    <label className="flex items-center gap-2 text-body text-dim">
      Written by
      <select
        value={value}
        onChange={e => onChange(e.target.value)}
        className={sel}
        aria-label="Choose the model that runs this"
      >
        {(providers || [{ id: 'qwen', name: 'Qwen local', status: 'offline', detail: 'loading' }, { id: 'chatgpt', name: 'ChatGPT', status: 'offline', detail: 'loading' } as LlmProvider, { id: 'claude', name: 'Claude', status: 'needs-key', detail: '' } as LlmProvider]).map(p => (
          <option key={p.id} value={p.id}>{p.name}, {STATUS[p.status] || p.status}</option>
        ))}
      </select>
    </label>
  )
}

function OutputBlock({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 1500) } catch {}
  }
  return (
    <div className="yt-tile !p-0">
      <div className="flex items-center gap-2 px-4 py-2 border-b border-line">
        <h3 className="yt-sub">{label}</h3>
        <div className="flex-1" />
        <button onClick={copy} className={`btn btn-sm ${focus}`}>{copied ? <Check size={14} /> : <Copy size={14} />} {copied ? 'Copied' : 'Copy all'}</button>
      </div>
      <pre className="px-4 py-3 text-body leading-relaxed whitespace-pre-wrap font-sans max-h-[420px] overflow-y-auto">{text}</pre>
    </div>
  )
}

function Busy({ label }: { label: string }) {
  return (
    <div className="flex items-center gap-2 text-dim text-body" role="status">
      <Loader2 size={16} className="spin text-accent" /> {label}
    </div>
  )
}

// ---------- 2) SRT generation + publish packager ----------

function SrtAndPublish({ srtFile, setSrtFile }: { srtFile: string | null; setSrtFile: (s: string | null) => void }) {
  const [videoPath, setVideoPath] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [tail, setTail] = useState('')
  const helpers = useHelpers()
  const need = (['ffmpeg', 'speech'] as const).filter(id => helpers?.items.find(i => i.id === id)?.ready === false)
  const gen = async () => {
    if (!videoPath.trim() || busy) return
    setBusy(true); setErr(''); setTail('')
    try {
      const r = await cc().captionsFile?.(videoPath)
      if (r?.ok && r.file) { setSrtFile(r.file); setTail(r.tail || 'Your captions file is ready.') }
      else setErr(r?.error || 'The captions could not be made. Try again.')
    } catch (e: any) { setErr(e?.message || String(e)) }
    finally { setBusy(false) }
  }
  return (
    <Panel title="Make a captions file" icon={<Mic size={16} />} sub="Drop a video. Get its words as a subtitle file.">
      {need.length > 0 && <HelpersNote need={need}>Making captions needs {need.length > 1 ? 'free helpers. They are' : 'a free helper. It is'} not on this PC yet.</HelpersNote>}
      <FileDrop kind="video" file={videoPath} onFile={setVideoPath} compact />
      <button onClick={gen} disabled={busy || !videoPath.trim()} className={`btn w-fit ${focus}`}>{busy ? <Loader2 size={14} className="spin" /> : <FileVideo size={14} />} {busy ? 'Listening' : 'Make the captions'}</button>
      {tail && <p className="text-body text-ok" role="status">{tail}</p>}
      {err && <p className="yt-error" role="alert">{err}</p>}
      <HelpersForError error={err} />
      {srtFile && (
        <div className="yt-tile text-body text-dim flex items-center gap-2">
          <Check size={16} className="text-ok shrink-0" />
          <span className="truncate flex-1" title={srtFile}>{srtFile}</span>
          <button onClick={() => cc().openPath(srtFile)} className={`btn btn-sm shrink-0 ${focus}`}>Open</button>
        </div>
      )}
      <div className="pt-3 border-t border-line flex flex-wrap items-center gap-3">
        <p className="text-body text-dim flex-1">You upload the video yourself in YouTube Studio.</p>
        <button onClick={() => cc().openYoutubeStudio?.()} className={`btn ${focus}`}><ExternalLink size={14} /> YouTube Studio</button>
      </div>
    </Panel>
  )
}

// ---------- 3) YouTube SEO maximizer (SRT/transcript -> full metadata) ----------

const SEO_SYSTEM = `You are a veteran YouTube SEO strategist who has optimized 2,000+ videos. You work from evidence: CTR, watch time, and search demand. Every output must be paste-ready. No fluff, no padding.

Given the video's transcript or SRT plus a working title and niche, produce EXACTLY these sections in this order, as plain text with UPPERCASE headers:

1) TITLE OPTIONS
- Put the single best title FIRST on its own line, prefixed with "RECOMMENDED:".
- Then 9 more as a numbered list 2-10, each under 60 characters.
- Mix styles: curiosity gap, number + benefit, negative/contrarian, question, direct value.
- Front-load the primary keyword. No clickbait the transcript does not support. No emoji, no ALL-CAPS words.
- After the list, one line starting with "WHY:" giving the one-sentence reason for the recommended pick.

2) DESCRIPTION
- Paste-ready, 150-220 words. First line is the recommended title.
- The first two lines must contain the primary keyword naturally (they show before "Show more").
- Two short paragraphs: what the video delivers, who it is for, one proof point actually present in the transcript.
- Then a "TIMESTAMPS" block with 4-8 real chapter times taken from the SRT times provided (never invented).
- End with one CTA line and 3-5 hashtags (broad + niche mix).

3) TAGS
- One line, comma-separated, 20 tags: head term first, then mid-tail, then long-tail.
- Include keyword variants the transcript actually uses. Nothing the content does not match.

4) THUMBNAIL CONCEPTS
- Three concepts. For each: on-image text (max 4 words), composition (subject, left/right split, contrast), color direction, and one line on why it pairs with the RECOMMENDED title.

5) A/B TEST PLAN
- Which 2 titles to test, which 2 thumbnail concepts to test, when to check (48 hours), which metric decides (CTR with a watch-time guard), and the exact swap rule.

Rules:
- NEVER ask questions, never ask for clarification, never offer alternatives to the requested output. If the working title conflicts with the transcript, silently resolve in favor of the transcript and proceed.
- Your response must begin with the line "1) TITLE OPTIONS" and contain nothing before it. No greetings, no preamble, no commentary outside the five sections.
- Ground every claim in the provided transcript. If the transcript is too short to ground a section, say so in that section instead of inventing.
- Keep the entire response under 2,500 words.`

function sectionBetween(text: string, startPat: RegExp, endPat: RegExp): string {
  const s = text.search(startPat)
  if (s < 0) return ''
  const rest = text.slice(s + (text.match(startPat) || [''])[0].length)
  const e = rest.search(endPat)
  return (e < 0 ? rest : rest.slice(0, e)).trim()
}

function SeoMaximizer({ srtFile }: { srtFile: string | null }) {
  const [transcript, setTranscript] = useState('')
  const [workingTitle, setWorkingTitle] = useState('')
  const [niche, setNiche] = useState('')
  const [providers, setProviders] = useState<LlmProvider[] | null>(null)
  const [brain, setBrain] = useState('chatgpt')
  const [busy, setBusy] = useState(false)
  const [out, setOut] = useState('')
  const [err, setErr] = useState('')
  const [packErr, setPackErr] = useState('')
  const [packDone, setPackDone] = useState('')

  const [packTitle, setPackTitle] = useState('')
  const [packDesc, setPackDesc] = useState('')
  const [packTags, setPackTags] = useState('')
  const [packNotes, setPackNotes] = useState('')

  useEffect(() => {
    // Start on one that can answer: a new PC has no ChatGPT sign-in.
    cc().llmProviders?.().then(l => { setProviders(l); setBrain(b => startOn(b, l)) }).catch(() => setProviders(null))
  }, [])

  const prefillFromOutput = useCallback((text: string) => {
    const rec = /RECOMMENDED:\s*(.+)/m.exec(text)
    const desc = sectionBetween(text, /2\)\s*DESCRIPTION[^\n]*/, /3\)\s*TAGS/)
    const tagsBlock = sectionBetween(text, /3\)\s*TAGS[^\n]*/, /4\)\s*THUMBNAIL/)
    const firstTagLine = (tagsBlock.split('\n').find(l => l.trim().length > 10) || '').trim()
    const tail = sectionBetween(text, /4\)\s*THUMBNAIL[^\n]*/, /$|^$/)
    setPackTitle((rec && rec[1].trim()) || '')
    setPackDesc(desc || '')
    setPackTags(firstTagLine || '')
    setPackNotes(tail || '')
  }, [])

  const run = async () => {
    if (!transcript.trim() || busy) return
    setBusy(true); setErr(''); setOut(''); setPackDone(''); setPackErr('')
    const userMsg = `Niche: ${niche.trim() || '(not given, infer from the transcript)'}\nWorking title: ${workingTitle.trim() || '(none, derive from the transcript)'}\n\nTranscript/SRT:\n${transcript.trim()}`
    try {
      const r = await cc().llmChat([{ role: 'system', content: SEO_SYSTEM }, { role: 'user', content: userMsg }], brain)
      if (r?.ok && r.content) { setOut(r.content); prefillFromOutput(r.content) }
      else setErr(r?.needsKey ? `This one needs a key. Pick another one above: a model on this PC works without one.` : (r?.error || 'It did not answer. Try again, or pick another one above.'))
    } catch (e: any) { setErr(e?.message || String(e)) }
    finally { setBusy(false) }
  }

  const savePack = async () => {
    if (!packTitle.trim()) { setPackErr('Type a title first.'); return }
    setPackErr(''); setPackDone('')
    try {
      const r = await cc().uploadPack?.({
        slug: packTitle,
        title: packTitle,
        description: packDesc,
        tags: packTags,
        notes: packNotes,
        srt: srtFile || undefined,
      })
      if (r?.ok && r.folder) setPackDone(r.folder + (r.srtFile ? ', captions included' : ''))
      else setPackErr(r?.error || 'Could not save the folder.')
    } catch (e: any) { setPackErr(e?.message || String(e)) }
  }

  return (
    <Panel title="Titles, description and tags" icon={<Type size={16} />} sub="Paste what is said. Get titles, tags and cover ideas."
      right={<ProviderSelect value={brain} onChange={setBrain} providers={providers} />}>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <input
          value={workingTitle}
          onChange={e => setWorkingTitle(e.target.value)}
          placeholder="Your title so far (you can skip this)"
          className={input}
          aria-label="Working title"
        />
        <input
          value={niche}
          onChange={e => setNiche(e.target.value)}
          placeholder="Topic, for example music production"
          className={input}
          aria-label="Niche"
        />
      </div>
      <textarea
        value={transcript}
        onChange={e => setTranscript(e.target.value)}
        placeholder={srtFile ? `Captions file ready: ${srtFile}\n\nOpen it and paste the words here.` : 'Paste the words from your video here'}
        rows={8}
        className={`${input} w-full`}
        aria-label="Transcript or SRT"
      />
      <div className="flex items-center gap-3 flex-wrap">
        <button onClick={run} disabled={busy || !transcript.trim()} className={`btn btn-accent ${focus}`}>
          {busy ? <Loader2 size={14} className="spin" /> : <Type size={14} />} {busy ? 'Writing' : 'Write them for me'}
        </button>
        {srtFile && <span className="yt-note">Your captions file is added to the folder for you.</span>}
      </div>
      {busy && <Busy label="Writing it all. This takes about a minute." />}
      {err && <p className="yt-error" role="alert"><AlertTriangle size={14} className="mt-0.5 shrink-0" /> {err}</p>}
      {out && (
        <>
          <OutputBlock text={out} label="Titles, description and tags" />
          <div className="yt-tile grid gap-3">
            <div><h3 className="yt-sub">Your upload folder</h3><p className="yt-note">Change anything before you save it.</p></div>
            <input value={packTitle} onChange={e => setPackTitle(e.target.value)} className={`${input} w-full`} aria-label="Pack title" />
            <textarea value={packDesc} onChange={e => setPackDesc(e.target.value)} rows={4} className={`${input} w-full`} aria-label="Pack description" />
            <input value={packTags} onChange={e => setPackTags(e.target.value)} className={`${input} w-full`} aria-label="Pack tags" />
            <div className="flex items-center gap-2 flex-wrap">
              <button onClick={savePack} className={`btn ${focus}`}><FolderDown size={14} /> Save the folder</button>
              {packDone && <span className="text-body text-ok truncate max-w-[420px]" title={packDone}>{packDone}</span>}
              {packErr && <span className="yt-error" role="alert">{packErr}</span>}
            </div>
          </div>
        </>
      )}
    </Panel>
  )
}

// ---------- main view ----------

export function CaptionsAndTitles() {
  const [srtFile, setSrtFile] = useState<string | null>(null)
  return (
    <div className="yt-stack" data-captions-tool>
      <section aria-label="Captions file"><SrtAndPublish srtFile={srtFile} setSrtFile={setSrtFile} /></section>
      <section aria-label="Titles, description and tags"><SeoMaximizer srtFile={srtFile} /></section>
    </div>
  )
}
