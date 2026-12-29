import { useState } from 'react'
import { Check, Copy, ExternalLink, Languages, ListChecks, Puzzle, ShieldCheck, Tags, Type, Wrench } from 'lucide-react'
import { cc } from '../../lib/api'
import { Pill } from '../../components/ui'
import { SiqJob } from '../../lib/studioIq'
import { TitleLab, PrepublishAudit, SeasonPanel, useYtState } from './YtTools'
import { focus, input, siq, Source, Score, JobLine, lastJob, runJob, Panel } from './shared'
import { WatchCard, BrollCard } from './ToolCards'
import { SearchMock } from './SearchMock'
import { EmbedBuilder } from './EmbedBuilder'

export function Tools({ jobs, refreshJobs, niches = [] }: { jobs: SiqJob[]; refreshJobs: () => void; niches?: { id: string; group: string }[] }) {
  // Start from the user's own first niche. With none set the boxes start empty.
  const seed = niches[0]?.id || ''
  const ys = useYtState()
  const tjob = lastJob(jobs, 'translate')
  const [kw, setKw] = useState(seed)
  const [tags, setTags] = useState<any>(null)
  // The title formula follows the user's own niches: the keyword's niche group, else the first niche's.
  const ambience = (niches.find(n => n.id.toLowerCase() === kw.trim().toLowerCase()) || niches[0])?.group === 'fireplace'
  const [draft, setDraft] = useState({ title: '', description: '', tags: '', keyword: seed, chapters: 0 })
  const [seo, setSeo] = useState<any>(null)
  const [topic, setTopic] = useState('')
  const [drafting, setDrafting] = useState('')
  const draftSeo = async () => {
    setDrafting('Writing a draft on this PC. This can take a minute.')
    try {
      const r = await runJob('draftSeo', { topic, keyword: draft.keyword })
      setDraft(d => ({ ...d, title: r.title, description: r.description, tags: r.tags.join(', ') }))
      setSeo({ ok: true, score: r.score, checks: r.checks, controversial: [] })
      setDrafting(`Draft filled in below from ${r.source}. Edit it before you use it.`)
    } catch (e) { setDrafting(String((e as Error).message || e)) }
  }
  const [tokMsg, setTokMsg] = useState('')
  return (
    <div className="yt-stack">
      <div className="yt-group-head !mt-0"><h2>Title, description and tags</h2></div>
      <Panel title="Write a title and check it" icon={<ListChecks size={16} />} sub="Say your idea. Get a title and a score.">
        <div className="flex gap-2 flex-wrap" data-draft-seo><input className={`${input} flex-1 min-w-[220px]`} value={topic} onChange={e => setTopic(e.target.value)} placeholder="What is the video about?" aria-label="What the video is about" /><button className={`btn ${focus}`} disabled={!topic.trim() || drafting.startsWith('Writing')} onClick={draftSeo}>{drafting.startsWith('Writing') ? 'Writing' : 'Write a draft'}</button></div>
        {drafting && <p className="yt-help" role="status">{drafting}</p>}
        <input className={`${input} w-full`} value={draft.title} onChange={e => setDraft({ ...draft, title: e.target.value })} placeholder="Title" aria-label="Draft title" />
        <textarea className={`${input} w-full min-h-[96px]`} value={draft.description} onChange={e => setDraft({ ...draft, description: e.target.value })} placeholder="Description" aria-label="Draft description" />
        <div className="flex gap-2 flex-wrap"><input className={`${input} flex-1 min-w-[200px]`} value={draft.tags} onChange={e => setDraft({ ...draft, tags: e.target.value })} placeholder="Tags, with commas between them" aria-label="Draft tags" /><input className={`${input} w-[200px] max-w-full`} value={draft.keyword} onChange={e => setDraft({ ...draft, keyword: e.target.value })} placeholder="Keyword to aim for" aria-label="Target keyword" /><button className={`btn ${focus}`} disabled={!draft.title.trim()} onClick={async () => setSeo(await siq('seoCheck', { ...draft, tags: draft.tags.split(',').map(s => s.trim()).filter(Boolean), chapters: (draft.description.match(/^\d{1,2}:\d{2}/gm) || []).length }))}>Score it</button></div>
        {seo?.ok && <div className="flex items-start gap-4"><Score value={seo.score} /><div className="flex-1 grid gap-2 text-body">{seo.controversial?.length > 0 && <Pill tone="warn" title="Words that often get limited ads">Sensitive words: {seo.controversial.join(', ')}</Pill>}{seo.checks.map((c: any) => <div key={c.id} className="flex gap-2">{c.ok ? <Check size={16} className="text-ok mt-0.5 shrink-0" aria-label="Good" /> : <Wrench size={16} className="text-warn mt-0.5 shrink-0" aria-label="Fix" />}<span className="flex-1"><b className="font-semibold capitalize">{c.id}</b> <span className="text-dim">{c.detail}{c.fix ? `. ${c.fix}` : ''}</span></span><span className="yt-note tabular-nums">{c.pts} of {c.max}</span></div>)}</div></div>}
        {seo && !seo.ok && <p className="yt-error" role="alert">{seo.error}</p>}
      </Panel>
      <div className="yt-two">
        <Panel title="Titles that get clicks" icon={<Type size={16} />} sub="Writes 5 titles and scores each one.">
          {ys.st ? <TitleLab st={ys.st} brief="" keywords={kw.trim() ? [kw] : []} ambience={ambience} /> : <p className="yt-help">{ys.err || 'Loading'}</p>}
        </Panel>
        <Panel title="Tags" icon={<Tags size={16} />} sub="Tags that the top videos use.">
          <div className="flex gap-2"><input className={`${input} flex-1`} value={kw} onChange={e => setKw(e.target.value)} aria-label="Keyword for tags" placeholder="Keyword" /><button className={`btn ${focus}`} disabled={!kw.trim()} onClick={async () => setTags(await siq('tagSuggest', { keyword: kw }))}>Suggest tags</button></div>
          {tags && (tags.ok ? <><div className="flex flex-wrap gap-2">{tags.tags.map((t: string) => <span key={t} className="yt-chip">{t}</span>)}</div><button className={`btn w-fit ${focus}`} onClick={() => navigator.clipboard.writeText(tags.tags.join(', '))}><Copy size={14} /> {tags.tags.length === 1 ? 'Copy the tag' : `Copy ${tags.tags.length} tags`}</button>{tags.fromTopVideos.length > 0 && <p className="yt-note">The top videos use: {tags.fromTopVideos.slice(0, 10).map((t: any) => `${t.tag} (${t.videos})`).join(', ')}</p>}<Source text={tags.source} at={tags.at} /></> : <p className="yt-error">{tags.error}</p>)}
        </Panel>
      </div>
      <Panel title="Translate the title and description" icon={<Languages size={16} />} sub="Paste it into YouTube Studio, under Subtitles."
        right={<button className={`btn ${focus}`} disabled={!draft.title.trim() || tjob?.status === 'running'} onClick={async () => { await siq('translate', { title: draft.title, description: draft.description }); refreshJobs() }} title={draft.title.trim() ? undefined : 'Type a title in the draft first'}>Translate into 5 languages</button>}>
        <JobLine job={tjob} />
        {tjob?.status === 'done' && <><ul className="text-body divide-y divide-line">{tjob.result.rows.map((r: any) => <li key={r.lang} className="flex items-center gap-3 py-2"><span className="text-dim w-24 shrink-0">{r.lang}</span><span className="flex-1">{r.title}</span><button className={`btn btn-sm btn-ghost btn-icon ${focus}`} title="Copy title and description" onClick={() => navigator.clipboard.writeText(r.title + '\n\n' + r.description)} aria-label={`Copy ${r.lang}`}><Copy size={14} /></button></li>)}</ul><Source text={tjob.result.source} at={tjob.result.at} /></>}
      </Panel>
      <div className="yt-group-head"><h2>Before you upload</h2></div>
      <Panel title="Check the finished video" icon={<ShieldCheck size={16} />} sub="Find problems before anyone else sees it.">
        {ys.st ? <PrepublishAudit st={ys.st} /> : <p className="yt-help">{ys.err || 'Loading'}</p>}
      </Panel>
      <SearchMock jobs={jobs} refreshJobs={refreshJobs} seed={seed} />
      <div className="yt-two"><WatchCard /><BrollCard /></div>
      {ys.st && <SeasonPanel st={ys.st} />}
      <div className="yt-group-head"><h2>On the web</h2></div>
      <div className="yt-two">
        <EmbedBuilder />
        <Panel title="See your scores on YouTube itself" icon={<Puzzle size={16} />} sub="A browser add-on that shows scores next to videos.">
          <ol className="list-decimal pl-6 text-body text-dim space-y-1"><li>Press Open the add-on folder.</li><li>In your browser open edge://extensions or chrome://extensions and turn on Developer mode.</li><li>Press Load unpacked and pick that folder.</li><li>Copy the pairing code here and paste it in the add-on's options.</li></ol>
          <div className="yt-toolbar"><button className={`btn ${focus}`} onClick={async () => { const r = await cc().siqOpenExtension?.(); setTokMsg(r?.dir ? 'Opened ' + r.dir : 'Restart LimeSauce to load this.') }}><ExternalLink size={14} /> Open the add-on folder</button><button className={`btn ${focus}`} onClick={async () => { const r = await cc().siqCopyToken?.(); setTokMsg(r?.ok ? 'Pairing code copied.' : (r?.error || 'Restart LimeSauce to load this.')) }}><Copy size={14} /> Copy the pairing code</button></div>
          {tokMsg && <p className="yt-note break-all" role="status">{tokMsg}</p>}
        </Panel>
      </div>
    </div>
  )
}
