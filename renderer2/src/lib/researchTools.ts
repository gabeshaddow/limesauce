// Research tools of upgrades 3, 13 and 14 in the renderer: typed bridge wrappers (kept out of api.ts so its
// hunks stay with their owners) and the pure helpers the Scripts tab, Comment topics and Shot library share.
import { cc } from './api.ts'

export interface SlMetrics { lengthSec: number; words: number; speechSec: number; wordsPerSecond: number; firstWordsAt: number; hook: string; hookWords: number; ctaLines: { t: number; at: number; text: string }[] }
export interface SlBeat { part: string; at: number; summary: string }
export interface SlStructure { hookType: string; hookWhy: string; oneIdea: string; proof: string[]; payoff: string; cta: string; beats: SlBeat[]; reuse: string }
export interface SlEntry { id: string; url: string; title: string; channel: string; multiple: number | null; niche: string | null; views?: number | null; from: string; transcriptFrom: string; metrics: SlMetrics; ruleHook: { type: string; why: string }; structure?: SlStructure; method?: string; addedAt: string; structuredAt?: string }
export interface SlScriptBeat { part: string; narration: string; visual: string }
export interface SlCheck { ok: boolean; words: number; target: number; checks: { name: string; ok: boolean; detail: string }[] }
export interface SlScript { id: string; at: string; structureId: string; fromTitle: string; topic: string; niche: string; lengthSec: number; kitId: string | null; kitName: string | null; findings: string | null; model: string; script: { title: string; hook: string; beats: SlScriptBeat[]; cta: string }; check: SlCheck; text: string }
export interface Pickable { id: string; title: string; channel: string; multiple: number; niche: string | null; views?: number; durationSec?: number | null; relevant?: boolean }
export interface CtQuote { id: string; videoId: string; videoTitle: string; author: string; text: string; likes: number; url: string }
export interface CtTopic { name: string; ask: string; make: string; format: 'short' | 'long'; likes: number; videos: number; score: number; parts: { demand: number; spread: number; channelFit: number; findingsFit: number }; why: string[]; quotes: CtQuote[] }
export interface CtReport { id: string; at: string; videos: { id: string; title: string; channel: string; commentCount: number | null; read: number }[]; comments: number; sampled: number; method: string; topics: CtTopic[]; formula: string; errors: { videoId: string | null; error: string }[]; source: string }
export interface ShotDesc { angle: string | null; lens: string | null; framing: string | null; lighting: string | null; setting: string | null; wardrobe: string | null; subject: string | null; pose: string | null; colors: string | null; mood: string | null; text: string; fields: number }
export interface ShotRef { id: string; file: string; name: string; source: { kind: string; video?: string; t?: number }; description: ShotDesc | null; describedBy?: string; at: string; recreate?: { prompts: string[]; at: string } }
export interface ShotPrompt { setting: string; outfit: string; prompt: string }
export interface ShotSet { id: string; refId: string; kitId: string | null; kitName: string | null; subject: string; prompts: ShotPrompt[]; check: { ok: boolean; detail: string; count: number }; model: string; at: string }
export interface Task<R = any> { id: string; kind: string; title: string; status: 'running' | 'done' | 'error' | 'cancelled'; step: string; result: R | null; error: string | null; at: string; jobId?: string }
type Reply<T = {}> = Promise<{ ok: boolean; error?: string; locked?: boolean; cancelled?: boolean } & Partial<T>>

interface ResearchBridge {
  scriptLib?(op: string, ...a: unknown[]): Reply<any>
  commentTopics?(op: string, ...a: unknown[]): Reply<any>
  shotLib?(op: string, ...a: unknown[]): Reply<any>
}
const b = (): ResearchBridge => cc() as unknown as ResearchBridge
const missing = Promise.resolve({ ok: false, error: 'Restart LimeSauce to load the research tools.' })

export const scriptLib = {
  available: () => !!b().scriptLib,
  list: (): Reply<{ structures: SlEntry[]; scripts: SlScript[]; file: string; note: string }> => b().scriptLib?.('list') ?? missing,
  outliers: (spokenOnly = true): Reply<{ rows: Pickable[]; source: string }> => b().scriptLib?.('outliers', { spokenOnly }) ?? missing,
  add: (o: { items?: Pickable[]; links?: string; structure?: boolean }): Reply<{ taskId: string }> => b().scriptLib?.('add', o) ?? missing,
  structure: (id: string): Reply<{ taskId: string }> => b().scriptLib?.('structure', id) ?? missing,
  write: (o: { structureId: string; topic: string; niche?: string; lengthSec?: number; kitId?: string | null }): Reply<{ taskId: string }> => b().scriptLib?.('write', o) ?? missing,
  remove: (id: string): Reply => b().scriptLib?.('remove', id) ?? missing,
  task: (id: string): Reply<{ task: Task }> => b().scriptLib?.('task', id) ?? missing,
}
export const commentTopics = {
  available: () => !!b().commentTopics,
  list: (): Reply<{ reports: CtReport[] }> => b().commentTopics?.('list') ?? missing,
  candidates: (spokenOnly = false): Reply<{ rows: Pickable[]; source: string }> => b().commentTopics?.('candidates', { spokenOnly }) ?? missing,
  research: (o: { videos?: string[]; links?: string; maxPerVideo?: number }): Reply<{ taskId: string }> => b().commentTopics?.('research', o) ?? missing,
  task: (id: string): Reply<{ task: Task<{ ok: boolean; report: CtReport }> }> => b().commentTopics?.('task', id) ?? missing,
}
export const shotLib = {
  available: () => !!b().shotLib,
  list: (): Reply<{ refs: ShotRef[]; sets: ShotSet[]; folder: string }> => b().shotLib?.('list') ?? missing,
  warm: (): Reply => b().shotLib?.('warm') ?? missing,
  addImages: (paths?: string[]): Reply<{ added: ShotRef[] }> => b().shotLib?.('addImages', paths || []) ?? missing,
  addData: (dataUrl: string, name: string): Reply<{ ref: ShotRef }> => b().shotLib?.('addData', dataUrl, name) ?? missing,
  pickVideo: (): Reply<{ video: string; duration: number; frames: { t: number; file: string }[] }> => b().shotLib?.('pickVideo') ?? missing,
  frameImage: (file: string): Reply<{ url: string }> => b().shotLib?.('frameImage', file) ?? missing,
  addFrame: (file: string, video: string, t: number): Reply<{ ref: ShotRef }> => b().shotLib?.('addFrame', file, video, t) ?? missing,
  describe: (id: string): Reply<{ taskId: string }> => b().shotLib?.('describe', id) ?? missing,
  recreate: (id: string): Reply<{ taskId: string }> => b().shotLib?.('recreate', id) ?? missing,
  prompts: (id: string, o: { kitId?: string | null; subject?: string; count?: number }): Reply<{ taskId: string }> => b().shotLib?.('prompts', id, o) ?? missing,
  remove: (id: string): Reply => b().shotLib?.('remove', id) ?? missing,
  image: (id: string): Reply<{ url: string }> => b().shotLib?.('image', id) ?? missing,
  task: (id: string): Reply<{ task: Task }> => b().shotLib?.('task', id) ?? missing,
}

/** Poll a task until it stops; onStep gets the live step text. */
export async function waitTask<R = any>(get: (id: string) => Reply<{ task: Task<R> }>, id: string, onStep: (s: string) => void = () => {}, everyMs = 1500, sleep = (ms: number) => new Promise(r => setTimeout(r, ms))): Promise<Task<R>> {
  for (;;) {
    const r = await get(id)
    if (!r.ok || !r.task) return { id, kind: '', title: '', status: 'error', step: '', result: null, error: r.error || 'The task was lost.', at: '' }
    onStep(r.task.step)
    if (r.task.status !== 'running') return r.task
    await sleep(everyMs)
  }
}

/** YouTube ids in pasted text (links or bare ids), unique, capped. */
export function idsFromText(text: string, max = 10): string[] {
  const out: string[] = []
  for (const part of String(text || '').split(/[\s,]+/)) {
    const t = part.trim()
    const m = /^[\w-]{11}$/.test(t) ? [t, t] : /(?:[?&]v=|youtu\.be\/|\/shorts\/|\/embed\/|\/live\/)([\w-]{11})/.exec(t)
    if (m && !out.includes(m[1])) out.push(m[1])
  }
  return out.slice(0, max)
}

export const fmtSec = (s: number | null | undefined): string => {
  if (s == null || !Number.isFinite(s)) return 'n/a'
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = Math.round(s % 60)
  return h ? `${h} h ${m} min` : m ? `${m} min ${x} s` : `${x} s`
}

/** Comment-topic "Write a script": the niche closest to the topic. */
export function nicheFor(topic: Pick<CtTopic, 'name' | 'make' | 'ask'>, fallback = 'how songs were made'): string {
  const t = `${topic.name} ${topic.make} ${topic.ask}`.toLowerCase()
  if (/sleep|bedtime|history of|story/.test(t)) return 'sleep stories'
  if (/album|record|track|mixtape/.test(t)) return 'album breakdown'
  if (/rap|hip hop|rapper|beef/.test(t)) return 'hip hop history'
  return fallback
}

/** Which source beats a written script hit, in order (for the side-by-side view). */
export function beatCoverage(source: SlBeat[], written: SlScriptBeat[]): { part: string; hit: boolean }[] {
  const seq = written.map(w => w.part)
  let k = 0
  return source.map(sb => { const i = seq.indexOf(sb.part, k); if (i >= 0) { k = i + 1; return { part: sb.part, hit: true } } return { part: sb.part, hit: false } })
}
