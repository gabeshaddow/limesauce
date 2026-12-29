// The first read of YouTube: whose channel (may be left out) and one to three topics, so there is always
// something to read. An empty start used to end without a word.
import { useState } from 'react'
import { Plus, X } from 'lucide-react'
import { HelpersNote } from '../../components/GetHelpers'
import { useHelpers } from '../../lib/helpers'
import { SiqStats } from '../../lib/studioIq'
import { focus, siq } from './shared'

export const MAX_TOPICS = 3
/** One typed topic, or several with commas, added to the list: lower case, once each, three at most. */
export function addTopics(list: string[], typed: string): string[] {
  const next = typed.split(',').map(t => t.replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 60)).filter(Boolean)
  return [...new Set([...list, ...next])].slice(0, MAX_TOPICS)
}

export function FirstRead({ stats, updating, onStarted }: { stats: SiqStats; updating: boolean; onStarted: () => void }) {
  const helpers = useHelpers()
  const [channel, setChannel] = useState(stats.own?.handle || stats.own?.id || '')
  const [topics, setTopics] = useState<string[]>([])
  const [text, setText] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const known = (stats.niches || []).length + (stats.competitors || []).length > 0
  const all = addTopics(topics, text)
  const ready = !!channel.trim() || all.length > 0 || known
  const add = () => { setTopics(all); setText('') }
  const start = async () => {
    setTopics(all); setText(''); setErr(''); setBusy(true)
    try { const r = await siq('firstRead', { channel: channel.trim(), topics: all, minutes: 30 }); if (!r?.ok) setErr(r?.error || 'That did not start. Try again.'); else onStarted() } catch { setErr('That did not start. Try again.') } finally { setBusy(false) }
  }
  if (helpers?.items.find(i => i.id === 'ytdlp')?.ready === false) return (
    <div className="yt-stack" data-first-steps>
      <HelpersNote need={['ytdlp']}>YouTube needs one free helper first.</HelpersNote>
      <section className="card max-w-[640px] space-y-3 p-4">
        <h2 className="section-title">How this works</h2>
        <ol className="list-decimal space-y-2 pl-6 text-body text-dim">
          <li>Get the free helper with the button above.</li>
          <li>Say what your videos are about.</li>
          <li>Wait a bit. Then you see what people love to watch.</li>
        </ol>
      </section>
    </div>
  )
  return (
    <form className="card max-w-[640px] space-y-4 p-4" data-first-read onSubmit={e => { e.preventDefault(); if (ready && !busy && !updating) void start() }}>
      <div>
        <h2 className="section-title">What are your videos about?</h2>
        <p className="yt-help mt-1">No sign-in. It takes up to 30 minutes. You can do other things.</p>
      </div>
      <div className="space-y-1">
        <label htmlFor="fr-topic" className="block text-caption font-medium text-dim">Add 1 to {MAX_TOPICS} topics</label>
        {topics.length > 0 && <ul className="flex flex-wrap gap-2 py-1">{topics.map(t => <li key={t}><button type="button" className={`chip inline-flex items-center gap-1 ${focus}`} aria-label={`Take out ${t}`} onClick={() => setTopics(topics.filter(x => x !== t))}>{t}<X size={12} aria-hidden="true" /></button></li>)}</ul>}
        {topics.length < MAX_TOPICS && <div className="flex gap-2">
          <input id="fr-topic" className="input min-w-0 flex-1" value={text} maxLength={120} placeholder="For example: piano lessons" onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && text.trim()) { e.preventDefault(); add() } }} data-first-topic />
          <button type="button" className={`btn ${focus}`} disabled={!text.trim()} onClick={add}><Plus size={14} aria-hidden="true" /> Add</button>
        </div>}
      </div>
      <div className="space-y-1">
        <label htmlFor="fr-channel" className="block text-caption font-medium text-dim">Your YouTube channel, if you have one</label>
        <input id="fr-channel" className="input w-full" value={channel} maxLength={200} placeholder="@yourname" onChange={e => setChannel(e.target.value)} data-first-channel />
      </div>
      {err && <p className="yt-error" role="alert">{err}</p>}
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" className={`btn btn-accent ${focus}`} disabled={!ready || busy || updating} data-first-start>{updating ? 'Looking at YouTube' : 'Find ideas'}</button>
        {!ready && <span className="yt-note">Add a topic or your channel first.</span>}
      </div>
    </form>
  )
}
