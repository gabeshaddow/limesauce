import { useState } from 'react'
import { Code2, Copy } from 'lucide-react'
import { embedCode, EmbedOpts } from '../../lib/studioIq'
import { focus, input, Panel } from './shared'

export function EmbedBuilder() {
  const [o, setO] = useState<EmbedOpts>({ video: '', start: '', end: '', autoplay: false, mute: false, loop: false, controls: true, captions: false, ccLang: '', privacy: true, sameChannelRelated: true, responsive: true, width: 560 })
  const [copied, setCopied] = useState(false)
  const r = o.video.trim() ? embedCode(o) : null
  const box = (k: keyof EmbedOpts, label: string, hint: string) => <label className="yt-check" title={hint}><input type="checkbox" checked={!!o[k]} onChange={e => setO({ ...o, [k]: e.target.checked })} /> {label}</label>
  return (
    <Panel title="Put a video on your website" icon={<Code2 size={16} />} sub="Get the code that shows your video on a website.">
      <div className="yt-toolbar"><input className={`${input} flex-1 min-w-[220px]`} value={o.video} onChange={e => setO({ ...o, video: e.target.value })} placeholder="YouTube link or video id" aria-label="Video to embed" /><input className={`${input} w-[104px]`} value={o.start} onChange={e => setO({ ...o, start: e.target.value })} placeholder="Start 1:23" aria-label="Start time" /><input className={`${input} w-[104px]`} value={o.end} onChange={e => setO({ ...o, end: e.target.value })} placeholder="End" aria-label="End time" /></div>
      <div className="flex gap-x-6 gap-y-2 flex-wrap items-center">
        {box('autoplay', 'Autoplay (muted)', 'Browsers only autoplay muted video')}{box('mute', 'Start muted', '')}{box('loop', 'Loop', '')}{box('controls', 'Controls', '')}{box('captions', 'Captions on', 'Turns captions on by default')}{box('privacy', 'No cookies until play', 'youtube-nocookie.com: no cookies until play')}{box('sameChannelRelated', 'Only suggest my videos', 'rel=0')}{box('responsive', 'Fits any screen', 'Fills its container at 16:9')}
        {o.captions && <input className={`${input} w-[130px]`} value={o.ccLang} onChange={e => setO({ ...o, ccLang: e.target.value })} placeholder="Language (es)" aria-label="Caption language" />}
      </div>
      {r && (r.ok ? <><pre className="yt-tile font-mono text-caption whitespace-pre-wrap break-all">{r.html}</pre><button className={`btn w-fit ${focus}`} onClick={() => { navigator.clipboard.writeText(r.html!); setCopied(true) }}><Copy size={14} /> {copied ? 'Copied' : 'Copy embed code'}</button></> : <p className="yt-error">{r.error}</p>)}
    </Panel>
  )
}
