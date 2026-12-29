// Shared Studio IQ helpers: class strings, the siq() bridge, and the pieces every YouTube section is built from.
import React, { useId } from 'react'
import { AlertTriangle, RefreshCw } from 'lucide-react'
import { cc } from '../../lib/api'
import { EmptyState } from '../../components/ui'
import { JobProgress } from '../../components/JobProgress'
import { ago, scoreTone } from '../../lib/youtube'
import { LevelWord, SiqJob, SiqVideo, levelWord, sparkPoints } from '../../lib/studioIq'
import './studio-iq.css'

export const focus = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent'
export const input = 'yt-input'
export const sel = 'yt-select'
export const th = 'yt-th'
export const siq = (name: string, args?: Record<string, unknown>) => (cc().siq ? cc().siq!(name, args) : Promise.resolve({ ok: false, error: 'Close LimeSauce and open it again to see YouTube.' }))

/** The one card every section uses: a title, an optional line of help, an action on the right, then the content. */
export function Panel({ title, icon, sub, right, children, className = '', ...rest }: { title?: React.ReactNode; icon?: React.ReactNode; sub?: React.ReactNode; right?: React.ReactNode; children?: React.ReactNode; className?: string } & Omit<React.HTMLAttributes<HTMLElement>, 'title'>) {
  const id = useId()
  return (
    <section className={`bento yt-panel ${className}`} aria-labelledby={title ? id : undefined} {...rest}>
      {title && <header className="yt-panel-head">
        {icon && <span className="icon-chip" aria-hidden="true">{icon}</span>}
        <div className="min-w-0 flex-1"><h2 id={id} className="section-title">{title}</h2>{sub && <p className="yt-help mt-1">{sub}</p>}</div>
        {right && <div className="yt-panel-right">{right}</div>}
      </header>}
      {children}
    </section>
  )
}

/** The saved explanations use short names; say them in full on screen. */
export const plain = (t: unknown) => String(t ?? '').replace(/\bStudio IQ (index|snapshots?|keyword history)\b( \([^)]*\))?/g, 'the YouTube numbers saved on this PC').replace(/\bStudio IQ\b/g, 'YouTube research').replace(/\blifetime VPH\b/g, 'views an hour since upload').replace(/\bVPH\b/g, 'views an hour').replace(/\bRPM\b/g, 'pay per 1,000 views')

/** Where the numbers come from, when they were read and how they are worked out: always there, folded away. */
export function Source({ text, at, children }: { text?: string; at?: string | null; children?: React.ReactNode }) {
  return (
    <details className="yt-how">
      <summary><span>How this is worked out{at ? `, updated ${ago(at)}` : ''}</span></summary>
      <div className="yt-how-body"><p>{plain(text || 'From the numbers saved on this PC')}</p>{children}</div>
    </details>
  )
}

/** The score as a ring that fills up to the number. `name` says which score it is: several pages have their own. */
export function Score({ value, size = 'md', title, name = 'Score' }: { value: number | null | undefined; size?: 'sm' | 'md' | 'lg'; title?: string; name?: string }) {
  if (value == null) return <span className="yt-score-none" title={title} aria-label="No score yet">{size === 'sm' ? 'n/a' : 'No score'}</span>
  const tone = scoreTone(value)
  if (size === 'sm') return <span title={title} className="yt-score-sm" data-tone={tone} aria-label={`${name} ${value} of 100`}>{value}</span>
  const px = size === 'lg' ? 76 : 48, r = px / 2 - 3, c = 2 * Math.PI * r
  return (
    <span title={title} className="yt-ring" data-tone={tone} data-size={size} role="img" aria-label={`${name} ${value} of 100`} style={{ width: px, height: px }}>
      <svg width={px} height={px} aria-hidden="true"><circle cx={px / 2} cy={px / 2} r={r} /><circle className="yt-ring-fill" cx={px / 2} cy={px / 2} r={r} strokeDasharray={`${Math.max(0, Math.min(100, value)) / 100 * c} ${c}`} /></svg>
      <b>{value}</b>
    </span>
  )
}

export function Stat({ label, value, sub, title }: { label: string; value: React.ReactNode; sub?: React.ReactNode; title?: string }) {
  return <div className="yt-stat" title={title}><div className="yt-stat-label">{label}</div><div className="yt-stat-value">{value}</div>{sub && <div className="yt-stat-sub">{sub}</div>}</div>
}

/** One reading as a word and a short bar. A missing reading says Unknown and has no bar. */
export function Meter({ label, value, help }: { label: string; value: number | null; help?: string }) {
  const word: LevelWord = levelWord(value)
  return (
    <div className="yt-meter" title={help ? `${help}${value == null ? '' : ` Reading: ${value} of 100.`}` : undefined}>
      <span className="yt-meter-label">{label}</span><span className="yt-meter-word" data-level={word}>{word}</span>
      <span className="yt-meter-track" aria-hidden="true"><span style={{ width: `${value == null ? 0 : Math.max(3, Math.min(100, value))}%` }} /></span>
    </div>
  )
}

/** A line drawn from real readings. Draws nothing when there are fewer than two. */
export function Spark({ values, label, w = 120, h = 32 }: { values: (number | null)[]; label: string; w?: number; h?: number }) {
  const points = sparkPoints(values, w, h)
  return points ? <svg className="yt-spark" viewBox={`0 0 ${w} ${h}`} width={w} height={h} preserveAspectRatio="none" role="img" aria-label={label}><polyline points={points} /></svg> : null
}

export function Mult({ v }: { v: SiqVideo | { multiple: number | null; tier: number } }) {
  if (v.multiple == null) return <span className="text-faint" title="Needs 5 of the channel's videos in the index">n/a</span>
  return <span className={v.tier >= 10 ? 'text-ok font-semibold' : v.tier >= 3 ? 'text-ok' : 'text-dim'}>{v.multiple >= 100 ? Math.round(v.multiple).toLocaleString('en-US') : v.multiple}x</span>
}
export const yt = (id: string, platform = 'youtube') => platform === 'tiktok' ? '#' : 'https://youtu.be/' + id

/** Loading shapes that match what is about to be there. */
export function Skel({ shape, n }: { shape: 'stats' | 'table' | 'cards' | 'panels'; n?: number }) {
  const count = n || (shape === 'stats' ? 6 : shape === 'table' ? 8 : shape === 'cards' ? 3 : 2)
  return <div className={`yt-skel yt-skel-${shape}`} aria-hidden="true">{Array.from({ length: count }, (_, i) => <span key={i} className="skeleton" />)}</div>
}
export function Loading({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="yt-stack" aria-busy="true"><p className="sr-only" role="status">{label}</p>{children}</div>
}
/** Something did not load: the real reason and a way to try again. */
export function Problem({ text, onRetry }: { text: string; onRetry?: () => void }) {
  return <EmptyState icon={<AlertTriangle size={16} />} title="This did not load" body={text} action={onRetry ? <button className={`btn ${focus}`} onClick={onRetry}><RefreshCw size={14} /> Try again</button> : undefined} />
}

export function JobLine({ job, onCancel }: { job?: SiqJob; onCancel?: (id: string) => void }) {
  if (!job) return null
  if (job.status === 'running') return (
    <JobProgress title={job.label === 'nightly' ? 'Full update' : job.label === 'light' ? 'Updating your numbers' : undefined} stage={job.step || 'Starting'} startedAt={job.startedAt} onCancel={onCancel ? () => onCancel(job.id) : undefined} />
  )
  if (job.status === 'error') return <div className="yt-error" role="alert"><AlertTriangle size={14} className="mt-0.5 shrink-0" />{job.error}</div>
  return null
}
export const lastJob = (jobs: SiqJob[], kind: string, label?: string) => jobs.filter(j => j.kind === kind && (label == null || j.label === label)).slice(-1)[0]

/** Starts a Studio IQ job and resolves with its result (polls the job list every 2 s). */
export async function runJob(name: string, args: Record<string, unknown> = {}): Promise<any> {
  const s = await siq(name, args)
  if (!s?.ok || !s.id) throw new Error(s?.error || 'Could not start.')
  for (let i = 0; i < 300; i++) {
    await new Promise(r => setTimeout(r, 2000))
    const j = (await siq('jobs'))?.jobs?.find((x: any) => x.id === s.id)
    if (j && j.status === 'done') return j.result
    if (j && j.status !== 'running') throw new Error(j.error || 'The job stopped.')
  }
  throw new Error('Still running. Look again in a minute.')
}
