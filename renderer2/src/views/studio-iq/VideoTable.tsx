import { Pill } from '../../components/ui'
import { fmtNum } from '../../lib/youtube'
import { SiqVideo, fmtDur, fmtAge } from '../../lib/studioIq'
import { focus, th, yt, Mult } from './shared'
import { YtThumb } from './thumbs'

export function VideoTable({ rows, cols = ['channel', 'views', 'multiple', 'vph', 'age', 'length'], max = 50, pos = false, rowAction }: { rows: SiqVideo[]; cols?: string[]; max?: number; pos?: boolean; rowAction?: { label: string; run: (r: SiqVideo) => void } }) {
  // With a button on every row the channel goes under the title, so no number is pushed off the side.
  const has = (c: string) => cols.includes(c) && !(c === 'channel' && rowAction)
  const under = !!rowAction && cols.includes('channel')
  const isYt = (r: SiqVideo) => (r.platform || 'youtube') === 'youtube'
  return (
    <div className="yt-table-wrap">
      <table className="yt-table">
        <thead><tr>
          {pos && <th className={th}>#</th>}<th className={th}>Video</th>{has('channel') && <th className={th}>Channel</th>}{has('subs') && <th className={`${th} yt-num`}>Subscribers</th>}
          {has('views') && <th className={`${th} yt-num`}>Views</th>}{has('multiple') && <th className={`${th} yt-num`} title="Views compared with the channel's usual video (median). 3x = three times its usual views">vs usual</th>}
          {has('vph') && <th className={`${th} yt-num`} title="Views per hour between our last two snapshots">Views an hour</th>}{has('pct') && <th className={`${th} yt-num`} title="Share of videos on this topic that get fewer views an hour">Faster than</th>}
          {has('age') && <th className={`${th} yt-num`}>Age</th>}{has('length') && <th className={`${th} yt-num`}>Length</th>}{rowAction && <th className={th}><span className="sr-only">{rowAction.label}</span></th>}
        </tr></thead>
        <tbody>{rows.slice(0, max).map(r => (
          <tr key={r.id}>
            {pos && <td className="text-faint tabular-nums">{r.pos ?? ''}</td>}
            <td className="w-full"><div className="yt-video-cell">{isYt(r) && <YtThumb id={r.id} />}<span className="min-w-0"><a className="yt-video-title" href={yt(r.id, r.platform)} target="_blank" rel="noreferrer" title={r.title}>{r.title}</a>{under && r.channel && <span className="yt-note block">{r.channel}</span>}{(r.breakout || r.isShort) && <span className="flex gap-2 mt-1">{r.breakout && <Pill tone="ok" title="Breakout: new and rising fast">Breaking out</Pill>}{r.isShort && <Pill tone="neutral">Short</Pill>}</span>}</span></div></td>
            {has('channel') && <td className="text-dim"><span className="block max-w-[150px] truncate" title={r.channel || ''}>{r.channel}</span></td>}
            {has('subs') && <td className="yt-num text-dim">{fmtNum(r.subscribers)}</td>}
            {has('views') && <td className="yt-num">{fmtNum(r.views)}</td>}
            {has('multiple') && <td className="yt-num"><Mult v={r} /></td>}
            {has('vph') && <td className="yt-num" title={r.vphHours ? `Over ${r.vphHours} h. Since upload: ${r.lifetimeVph ?? 'n/a'} an hour` : `Since upload: ${r.lifetimeVph ?? 'n/a'} an hour`}>{r.vph == null ? <span className="text-faint" title="Needs two readings at least 20 minutes apart">{r.snaps < 2 ? 'not yet' : 'n/a'}</span> : r.vph >= 100 ? Math.round(r.vph).toLocaleString('en-US') : r.vph}</td>}
            {has('pct') && <td className="yt-num text-dim">{r.vphPct == null ? 'n/a' : r.vphPct + '%'}</td>}
            {has('age') && <td className="yt-num text-dim" title={r.publishedAt ? (r.publishedExact ? 'Exact upload time' : 'About right, YouTube only gives a rough date') : ''}>{fmtAge(r.ageDays)}</td>}
            {has('length') && <td className="yt-num text-dim">{fmtDur(r.duration)}</td>}
            {rowAction && <td className="yt-act">{isYt(r) && <button className={`btn btn-sm whitespace-nowrap ${focus}`} onClick={() => rowAction.run(r)} aria-label={`${rowAction.label}: ${r.title}`}>{rowAction.label}</button>}</td>}
          </tr>))}</tbody>
      </table>
    </div>
  )
}
