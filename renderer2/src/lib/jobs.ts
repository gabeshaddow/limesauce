// Job engine (jobs-core) in the renderer: typed bridge wrappers and the pure helpers the Activity tray,
// Agents > Live and Agents > Needs me share. Plain words only: no raw status codes on screen.
import { cc } from './api.ts'

export type JobStatus = 'queued' | 'running' | 'waiting-gpu' | 'paused' | 'done' | 'error' | 'cancelled' | 'interrupted'
export type StepState = 'pending' | 'running' | 'waiting-gpu' | 'retrying' | 'done' | 'error' | 'cancelled' | 'interrupted' | 'skipped'
export interface JobStep { jobId: string; name: string; label: string; idx: number; state: StepState; detail?: string; pct?: number | null; attempts?: number; log?: string[]; gpu?: boolean; startedAt?: string | null; endedAt?: string | null }
export interface EngineJob { id: string; kind: string; source: 'engine' | 'adapter'; title: string; status: JobStatus; stage?: string; error?: string | null; note?: string | null; createdAt?: string; updatedAt?: string; page?: string; failedStep?: string; steps: JobStep[]; dismissed?: boolean; result?: unknown }
export interface GpuState { holder: { owner: string; label: string; since: string | null } | null; claims: { owner: string; label: string; since: string }[]; queue: { owner: string; label: string; position: number }[] }
export interface JobsSummary { running: number; failed: number; gpu: GpuState; store: string; warning: string | null }
export interface JobsReply { ok: boolean; locked?: boolean; error?: string; jobs?: EngineJob[]; summary?: JobsSummary; steps?: string[]; note?: string }

interface JobsBridge {
  jobs?(op: string, ...args: unknown[]): Promise<JobsReply>
  onJobsChanged?(cb: (jobs: EngineJob[]) => void): () => void
  controlCron?(jobId: string, action: 'run' | 'pause' | 'resume'): Promise<{ ok: boolean; locked?: boolean; error?: string | null; output?: string }>
  controlHealth?(): Promise<HealthReply>
  controlRestart?(): Promise<{ ok: boolean; locked?: boolean; error?: string | null; lines?: string[] }>
  controlService?(id: string, action: ServiceAction): Promise<{ ok: boolean; locked?: boolean; error?: string | null; lines?: string[] }>
}
export type ServiceAction = 'start' | 'stop' | 'restart'
const bridge = (): JobsBridge => cc() as unknown as JobsBridge
const missing = { ok: false, error: 'Restart LimeSauce to load the job engine.' }

/** A job that lost its helper program only says "fetch failed". Plain words for it, saved jobs too. */
export const plainDetail = (d?: string | null): string => /^(TypeError: )?(fetch failed|terminated)$|ECONNREFUSED/i.test(String(d || '').trim()) ? 'The program that does this work was not running. Try it again.' : String(d || '')

export const jobsApi = {
  available: () => !!bridge().jobs,
  list: () => bridge().jobs?.('list') ?? Promise.resolve(missing as JobsReply),
  retry: (id: string, step: string) => bridge().jobs?.('retry', id, step) ?? Promise.resolve(missing as JobsReply),
  resume: (id: string) => bridge().jobs?.('resume', id) ?? Promise.resolve(missing as JobsReply),
  cancel: (id: string) => bridge().jobs?.('cancel', id) ?? Promise.resolve(missing as JobsReply),
  points: (id: string) => bridge().jobs?.('points', id) ?? Promise.resolve(missing as JobsReply),
  /** Hide a stopped job from the tray and Needs me until it changes again (jobs-ipc.cjs createDismissed). */
  dismiss: (id: string) => bridge().jobs?.('dismiss', id) ?? Promise.resolve(missing as JobsReply),
  onChanged: (cb: (jobs: EngineJob[]) => void) => bridge().onJobsChanged?.(cb) ?? (() => {}),
  cron: (id: string, action: 'run' | 'pause' | 'resume') => bridge().controlCron?.(id, action) ?? Promise.resolve(missing),
  health: () => bridge().controlHealth?.() ?? Promise.resolve(missing as HealthReply),
  restart: () => bridge().controlRestart?.() ?? Promise.resolve(missing),
  service: (id: string, action: ServiceAction) => bridge().controlService?.(id, action) ?? Promise.resolve(missing),
}

export interface HealthService { id: string; name: string; up: boolean; ms?: number; error?: string; state?: 'live' | 'off' | 'starting'; can?: { start: boolean; stop: boolean; restart: boolean } }
export interface HealthReply {
  ok: boolean; locked?: boolean; error?: string; at?: string
  services?: HealthService[]
  system?: { gpu?: { name?: string; usage?: number; vramUsedGB?: number; vramTotalGB?: number; tempC?: number; text?: string; severity?: string }; disk?: { freeGB?: number; pct?: number; text?: string; severity?: string } } | null
  brain?: { slots: number | null; busy: number | null; decoded?: number; model?: string | null; loaded?: boolean; error?: string; note?: string } | null
  apify?: { usedUsd?: number | null; limitUsd?: number | null; pct?: number | null; error?: string | null; note?: string }
  jobs?: JobsSummary
}

type Tone = 'ok' | 'warn' | 'bad' | 'info' | 'busy' | 'neutral'
export const JOB_WORDS: Record<JobStatus, { label: string; tone: Tone }> = {
  queued: { label: 'Waiting to start', tone: 'neutral' }, running: { label: 'Working', tone: 'busy' }, 'waiting-gpu': { label: 'Waiting for GPU', tone: 'warn' },
  paused: { label: 'Paused', tone: 'neutral' }, done: { label: 'Done', tone: 'ok' }, error: { label: 'Did not finish', tone: 'bad' },
  cancelled: { label: 'Cancelled', tone: 'neutral' }, interrupted: { label: 'Stopped when the app closed', tone: 'warn' },
}
export const STEP_WORDS: Record<StepState, { label: string; tone: Tone }> = {
  pending: { label: 'Not started', tone: 'neutral' }, running: { label: 'Running', tone: 'busy' }, 'waiting-gpu': { label: 'Waiting for GPU', tone: 'warn' },
  retrying: { label: 'Trying again', tone: 'warn' }, done: { label: 'Done', tone: 'ok' }, error: { label: 'Failed', tone: 'bad' },
  cancelled: { label: 'Cancelled', tone: 'neutral' }, interrupted: { label: 'Stopped', tone: 'warn' }, skipped: { label: 'Skipped', tone: 'neutral' },
}
export const jobWord = (s: string) => JOB_WORDS[s as JobStatus] || { label: s, tone: 'neutral' as Tone }
export const stepWord = (s: string) => STEP_WORDS[s as StepState] || { label: s, tone: 'neutral' as Tone }
export const isActive = (j: EngineJob) => j.status === 'running' || j.status === 'queued' || j.status === 'waiting-gpu'
/** Jobs that were active in the last look and are done now: the "Sauce ready." moment. */
export function justFinished(prevActive: ReadonlySet<string>, jobs: EngineJob[]): EngineJob[] {
  return jobs.filter(j => prevActive.has(j.id) && j.status === 'done')
}
export const needsAttention = (j: EngineJob) => !j.dismissed && (j.status === 'error' || j.status === 'interrupted' || j.status === 'paused')

/** What the "needs you" numbers count. A job that only stopped because LimeSauce was closed lost nothing: it stays in the
 *  lists with Resume and Dismiss, but it is not something a person has to do. needs-rank.cjs counts the same way. */
export const needsYou = (j: EngineJob) => needsAttention(j) && j.status !== 'interrupted'

/** The step to show first: the one running, else the one that failed, else the last done. */
export function focusStep(j: EngineJob): JobStep | null {
  const s = j.steps || []
  return s.find(x => x.state === 'running' || x.state === 'waiting-gpu' || x.state === 'retrying')
    || s.find(x => x.state === 'error' || x.state === 'interrupted' || x.state === 'cancelled')
    || [...s].reverse().find(x => x.state === 'done') || s[0] || null
}

export function elapsed(fromIso?: string | null, now = Date.now()): string {
  if (!fromIso) return ''
  const s = Math.max(0, Math.round((now - Date.parse(fromIso)) / 1000))
  if (!Number.isFinite(s)) return ''
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`
}

/** The tray says what it counts: jobs (stopped jobs and finished recipes), not every Needs me item. */
export function trayLabel(running: number, waiting: number): string {
  const need = `${waiting} job${waiting === 1 ? '' : 's'} need${waiting === 1 ? 's' : ''} you`
  return running && waiting ? `${running} running, ${need}` : running ? `${running} running` : waiting ? need : 'Nothing running'
}

/** Activity tray count: jobs running now plus jobs that wait for the owner. */
export function traySummary(jobs: EngineJob[]): { running: number; waiting: number; label: string } {
  const running = jobs.filter(isActive).length
  const waiting = jobs.filter(needsYou).length
  return { running, waiting, label: trayLabel(running, waiting) }
}

// ---------- Needs me board (Backlog, Doing, Waiting for the owner, Done) ----------
export type BoardColumn = 'waiting' | 'doing' | 'backlog' | 'done'
export interface BoardItem { id: string; column: BoardColumn; title: string; why: string; source: string; page?: string; jobId?: string; step?: string; at?: string; recipeJob?: string; offerId?: string; button?: string; scheduleIds?: string[] }
export interface BoardSources {
  jobs?: EngineJob[]
  approvals?: { id: string; agent?: string; text?: string; proposedAction?: string; createdAt?: number | string }[]
  postJobs?: { id: string; status: string; title?: string; content?: { title?: string; file?: string }; createdAt?: string }[]
  /** Schedule cards made in automations.cjs: one per failed job, one for all whose message did not arrive. */
  schedules?: ScheduleCard[]
  /** Finished recipes: one review card each (their Post jobs are not listed again). */
  recipeReviews?: { jobId: string; title: string; at?: string; reviewed: boolean; why: string; postJobIds: string[] }[]
  /** Offers from the event bus: one click opens the recipe launcher or copies a reply draft. */
  offers?: { id: string; title: string; why: string; button: string; source: string; type?: string; createdAt?: string }[]
  now?: number
}
export const BOARD_COLUMNS: { id: BoardColumn; label: string }[] = [
  { id: 'waiting', label: 'Waiting for you' }, { id: 'doing', label: 'Doing' }, { id: 'backlog', label: 'Later' }, { id: 'done', label: 'Done' },
]

export interface ScheduleCard { id: string; title: string; why: string; at?: string | null; jobIds: string[] }

/** The one sentence for "what needs a person": the page header, the list and the bell all use board.waiting.length. */
export const waitsLine = (n: number) => `${n} ${n === 1 ? 'thing waits' : 'things wait'} for you`

/** Breakouts are ideas: they sit under Backlog and never count as waiting. */
export function buildBoard(src: BoardSources): Record<BoardColumn, BoardItem[]> {
  const now = src.now ?? Date.now()
  const out: Record<BoardColumn, BoardItem[]> = { waiting: [], doing: [], backlog: [], done: [] }
  const reviewJobs = new Set((src.recipeReviews || []).map(r => r.jobId))
  const coveredPosts = new Set((src.recipeReviews || []).filter(r => !r.reviewed).flatMap(r => r.postJobIds))
  for (const r of src.recipeReviews || []) {
    if (!r.reviewed) out.waiting.push({ id: 'recipe:' + r.jobId, column: 'waiting', title: r.title, why: r.why, source: 'Recipe', recipeJob: r.jobId, at: r.at })
    else if (r.at && now - Date.parse(r.at) < 2 * 86400000) out.done.push({ id: 'recipe:' + r.jobId, column: 'done', title: r.title, why: 'Reviewed', source: 'Recipe', recipeJob: r.jobId, at: r.at })
  }
  for (const j of src.jobs || []) {
    if (reviewJobs.has(j.id)) continue
    if (j.kind === 'post' && !needsAttention(j)) continue // Post jobs have their own cards below (one per job, with Approve in Post); a stopped one shows here
    const f = focusStep(j)
    const column = needsYou(j) ? 'waiting' : 'backlog'
    if (needsAttention(j)) out[column].push({ id: 'job:' + j.id, column, title: j.title, why: j.status === 'error' ? `Failed at "${f?.label || j.failedStep || 'a step'}": ${plainDetail(f?.detail || j.error)}`.trim() : jobWord(j.status).label, source: 'Job', page: j.page, jobId: j.id, step: f?.name, at: j.updatedAt })
    else if (isActive(j)) out.doing.push({ id: 'job:' + j.id, column: 'doing', title: j.title, why: `${f?.label || j.stage || ''}${f?.detail ? ': ' + f.detail : ''}`, source: 'Job', page: j.page, jobId: j.id, at: j.updatedAt })
    else if (j.status === 'done' && j.updatedAt && now - Date.parse(j.updatedAt) < 2 * 86400000) out.done.push({ id: 'job:' + j.id, column: 'done', title: j.title, why: 'Finished', source: 'Job', page: j.page, jobId: j.id, at: j.updatedAt })
  }
  for (const o of src.offers || []) { const column = o.type === 'outlier.found' ? 'backlog' : 'waiting'; out[column].push({ id: 'offer:' + o.id, column, title: o.title, why: o.why, source: o.source, offerId: o.id, button: o.button, at: o.createdAt }) }
  for (const a of src.approvals || []) out.waiting.push({ id: 'approval:' + a.id, column: 'waiting', title: a.text || a.proposedAction || 'An agent asks for your OK', why: `${a.agent || 'Agent'} needs your OK`, source: 'Agent', page: 'fleet' })
  for (const p of src.postJobs || []) {
    if (coveredPosts.has(p.id)) continue
    const title = p.title || p.content?.title || (p.content?.file || '').split(/[\\/]/).pop() || 'Post drafts'
    if (p.status === 'review') out.waiting.push({ id: 'post:' + p.id, column: 'waiting', title, why: 'Drafts ready to review', source: 'Post', page: 'post', at: p.createdAt })
    else if (p.status === 'running' || p.status === 'queued' || p.status === 'waiting-gpu') out.doing.push({ id: 'post:' + p.id, column: 'doing', title, why: 'Making drafts', source: 'Post', page: 'post', at: p.createdAt })
  }
  for (const c of src.schedules || []) out.waiting.push({ id: c.id, column: 'waiting', title: c.title, why: c.why, source: 'Schedule', page: 'schedule', at: c.at || undefined, scheduleIds: c.jobIds })
  const byTime = (a: BoardItem, b: BoardItem) => String(b.at || '').localeCompare(String(a.at || ''))
  out.waiting.sort(byTime); out.backlog.sort(byTime); out.doing.sort(byTime); out.done.sort(byTime)
  return out
}

const MEDIA_FILE = /^(?:[A-Za-z]:[\\/]|\\\\|\/).+\.(mp4|mov|m4v|mkv|webm|gif|png|jpe?g|webp|mp3|wav|m4a|flac|ogg)$/i
/** The file a finished job made, read from its saved result (the first media path in it), for the card's thumbnail. */
export function jobMediaFile(job: Pick<EngineJob, 'status' | 'result'>): string | null {
  if (job.status !== 'done') return null
  const seen = new Set<unknown>()
  const walk = (v: unknown, depth: number): string | null => {
    if (typeof v === 'string') return MEDIA_FILE.test(v) ? v : null
    if (!v || typeof v !== 'object' || depth > 4 || seen.has(v)) return null
    seen.add(v)
    const vals = Array.isArray(v) ? v : Object.values(v as Record<string, unknown>)
    for (const x of vals.slice(0, 50)) { const hit = walk(x, depth + 1); if (hit) return hit }
    return null
  }
  return walk(job.result, 0)
}
