import React, { useEffect, useState } from 'react'
import { HelpersForError } from './GetHelpers'
import { Play, Loader2, ArrowLeft, AlertCircle, ExternalLink, Square, Copy } from 'lucide-react'
import { onFileSent } from '../lib/sendFile'
import type { ToolCard } from '../lib/tools'

type Tool = ToolCard
const bridge = () => (window as any).cc
const NEEDS_INPUT = new Set(['scrapling'])
const needsInput = (t: Tool) => NEEDS_INPUT.has(t.id.toLowerCase())
const placeholderFor = (t: Tool) =>
  t.id.toLowerCase() === 'scrapling' ? 'Paste a web page link here' : ''
/** Plain status words. */
const plainStatus = (t: Tool) => t.running ? 'Running' : t.type === 'static-site' && t.installed ? 'Ready' : t.installed ? 'On this PC' : 'Setup needed'

/**
 * One tool, filling the Tools page: what it does, what you give and get, one clear
 * action, and the result. Web apps open in place; the Back button returns here.
 */
export function ToolPanel({ tool, onChanged }: { tool: ToolCard; onChanged?: () => void }) {
  const [input, setInput] = useState('')
  const [output, setOutput] = useState('')
  const [resultFile, setResultFile] = useState('')
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // A link pasted on the Tools page waits in the box.
  useEffect(() => (tool.id === 'scrapling' ? onFileSent('scrapling', setInput) : undefined), [tool.id])
  const run = async (value = '') => {
    setError(''); setOutput(''); setResultFile(''); setBusy(true)
    try {
      const r = await bridge().toolRun(tool.id, value)
      if (!r.ok) setError(r.error || 'This tool did not run.')
      else if (r.url) setUrl(r.url)
      else { setOutput(r.output || 'Completed.'); if (r.file) setResultFile('file:///' + String(r.file).replace(/\\/g, '/').replace(/^\/+/, '')) }
    } catch (e: any) { setError(e?.message || String(e)) }
    finally { setBusy(false); if (tool.canStart) onChanged?.() }
  }
  const stop = async () => {
    setError(''); setBusy(true)
    try { const r = await bridge().toolStop(tool.id); if (!r.ok) setError(r.error || 'It did not stop.') }
    catch (e: any) { setError(e?.message || String(e)) }
    finally { setBusy(false); onChanged?.() }
  }
  // Start needs the app on this PC; without it the button is where to get it.
  const missing = !!tool.canStart && !tool.installed && !tool.running && !!tool.repo
  const starting = busy && !!tool.canStart && !tool.running
  const hasExample = !!tool.exampleUrl && (tool.exampleKind === 'video' || tool.exampleKind === 'image')

  if (url) return (
    <section className="flex flex-col rounded-xl border border-line overflow-hidden" style={{ height: 'calc(100vh - 240px)', minHeight: 520 }} aria-label={tool.label} data-tool-panel={tool.id} data-tool-open>
      <div className="flex gap-3 items-center p-3 bg-surface border-b border-line">
        <button className="btn btn-sm" onClick={() => setUrl('')}><ArrowLeft size={14} aria-hidden="true" /> Back</button>
        <span className="text-section font-semibold">{tool.label}</span>
        <span className="text-caption text-faint">Runs on this PC</span>
      </div>
      <div style={{ position: 'relative', flex: 1, minHeight: 0 }}>
        <webview src={url} partition="persist:cc-tools" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }} />
      </div>
    </section>
  )
  return (
    <section aria-label={tool.label} data-tool-panel={tool.id}>
      <header className="mb-6">
        <h1 className="page-title">{tool.label}</h1>
        <p className="page-sub text-dim mt-2 max-w-[70ch]">{tool.plain || tool.description}</p>
      </header>
      <div className="card overflow-hidden">
      {hasExample && (
        <div className="bg-elevated border-b border-line flex justify-center">
          {tool.exampleKind === 'video'
            ? <video src={tool.exampleUrl!} controls muted loop playsInline preload="metadata" className="max-h-[360px] w-full object-contain" aria-label={tool.label + ' example'} />
            : <img src={tool.exampleUrl!} alt={tool.label + ' example'} className="max-h-[360px] w-full object-contain" loading="lazy" />}
        </div>
      )}
      <div className="p-4 space-y-4">
        {!needsInput(tool) && <div className="flex flex-wrap items-center gap-4">
          <div className="min-w-0 flex-1">
            {!needsInput(tool) && <p className="text-caption text-faint">{plainStatus(tool)}{hasExample ? '. Above is an example of what it makes.' : ''}</p>}
          </div>
          {missing && <a className="btn btn-accent" href={'https://github.com/' + tool.repo} target="_blank" rel="noreferrer"><ExternalLink size={14} aria-hidden="true" /> Get {tool.label}</a>}
          {!needsInput(tool) && !missing && <button className="btn btn-accent" disabled={busy} onClick={() => run()}>{busy ? <Loader2 size={14} className="spin" aria-hidden="true" /> : <Play size={14} aria-hidden="true" />} {starting ? 'Starting' : tool.type === 'cli' ? 'Run' : tool.canStart && !tool.running ? 'Start' : 'Open'}</button>}
          {tool.canStop && tool.running && <button className="btn" disabled={busy} onClick={stop} title="Closes it and frees the graphics card"><Square size={14} aria-hidden="true" /> Stop</button>}
        </div>}
        {!needsInput(tool) && tool.give && tool.get && (
          <dl className="grid gap-4 sm:grid-cols-2 text-body">
            <div><dt className="ui-caps">You give</dt><dd className="mt-1">{tool.give}</dd></div>
            <div><dt className="ui-caps">You get</dt><dd className="mt-1">{tool.get}</dd></div>
          </dl>
        )}
        {!!tool.steps?.length && !missing && !needsInput(tool) && <ol className="text-body text-dim list-decimal pl-6 space-y-1">{tool.steps.map((s, i) => <li key={i}>{s}</li>)}</ol>}
        {missing && <p className="text-caption text-dim">Install it in {tool.path}, then come back and press Start.</p>}
        {starting && <p role="status" className="text-caption text-dim">Starting {tool.label} on this computer. This takes about 20 seconds. It closes when LimeSauce closes.</p>}
        {tool.blocker && !tool.running && !missing && error !== tool.blocker && <p className="text-caption text-dim flex gap-2"><AlertCircle size={14} className="shrink-0 mt-0.5" aria-hidden="true" />{tool.blocker}</p>}
        {needsInput(tool) && <form className="flex flex-wrap gap-2" onSubmit={e => { e.preventDefault(); run(input) }}>
          <input className="input h-10 min-w-[220px] flex-1 text-lead" value={input} onChange={e => setInput(e.target.value)} placeholder={placeholderFor(tool)} aria-label="What to run it on" />
          <button className="btn btn-accent btn-lg" disabled={busy || !input.trim()}>{busy ? <Loader2 size={14} className="spin" aria-hidden="true" /> : <Play size={14} aria-hidden="true" />} {busy ? 'Reading it' : 'Get the text'}</button>
        </form>}
        {resultFile && <img src={resultFile} alt="Result" className="rounded-lg border border-line max-h-[420px]" />}
        {output && <button type="button" className="btn btn-sm" onClick={() => { void navigator.clipboard?.writeText(output) }}><Copy size={12} aria-hidden="true" /> Copy the text</button>}
        {output && <pre className="text-caption whitespace-pre-wrap leading-relaxed max-h-[480px] overflow-auto text-dim rounded-lg border border-line p-3">{output}</pre>}
        {error && <div role="alert" className="text-caption text-bad flex gap-2"><AlertCircle size={14} className="shrink-0 mt-0.5" aria-hidden="true" />{error}</div>}
        <HelpersForError error={error} />
      </div>
      </div>
    </section>
  )
}
