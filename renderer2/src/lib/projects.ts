// Projects in the renderer: bridge wrappers (cc.projects -> cc:projects in workhorse-ipc.cjs) and pure helpers.
// A project is one release or idea; the backend (projects-core.cjs) builds its timeline and its one next step.
import { cc } from './api.ts'
import { launchRecipe } from './recipes.ts'
import { webLink } from './webLink.ts'

export type ProjectStage = 'idea' | 'making' | 'made' | 'drafts' | 'scheduled' | 'published' | 'measured'
export interface NextStep { label: string; kind: 'recipe' | 'page' | 'measure' | 'link'; recipe?: string | null; input?: Record<string, unknown>; page?: string; why?: string }
export interface ProjectSummary { id: string; title: string; kind: string; kindLabel: string; stage: ProjectStage; stageLabel: string; updatedAt: string; next: NextStep; cover: { url: string; type: string; from?: string; video?: string } | null; counts: { assets: number; jobs: number; drafts: number; links: number; results: number } }
export interface ProjectAsset { id: string; file: string; url: string; type: string; kind: string; title: string; at: string; missing?: boolean }
export interface TimelineItem { at: string; stage: ProjectStage; label: string; jobId?: string; assets?: string[]; url?: string | null; page?: string | null; bad?: boolean; live?: boolean }
export interface ProjectResult { source: string; ref: string; at: string; label: string; url?: string; views?: number; viewsPerDay?: number; comments?: number; likes?: number; why?: string }
export interface Project extends ProjectSummary { createdAt: string; refs: string[]; assets: ProjectAsset[]; jobs: { id: string; title: string; status: string; at: string }[]; drafts: { postJobId: string; status: string; versions: number }[]; links: { url: string; label: string; platform: string; at: string }[]; results: ProjectResult[]; timeline: TimelineItem[] }
interface Reply { ok: boolean; locked?: boolean; error?: string; projects?: ProjectSummary[]; project?: Project; note?: string; attached?: number }
type Bridge = { projects?: (op: string, ...a: unknown[]) => Promise<Reply>; feedback?: (op: string, ...a: unknown[]) => Promise<Reply> }
const bridge = () => cc() as unknown as Bridge
const missing: Reply = { ok: false, error: 'Restart LimeSauce to load projects.' }

export const projectsApi = {
  available: () => !!bridge().projects,
  list: () => bridge().projects?.('list') ?? Promise.resolve(missing),
  get: (id: string) => bridge().projects?.('get', id) ?? Promise.resolve(missing),
  create: (title: string, kind: string) => bridge().projects?.('create', { title, kind }) ?? Promise.resolve(missing),
  addLink: (id: string, url: string) => bridge().projects?.('attach', id, { links: [{ url }] }) ?? Promise.resolve(missing),
  /** Library "Attach to project": the asset's own file joins the project (projects-core attach de-duplicates by path; nothing is copied). */
  attachAsset: (id: string, a: { file: string }) => bridge().projects?.('attach', id, { assets: [a.file] }) ?? Promise.resolve(missing),
  /** Read views and comments for what this project published (feedback loop, results attach to the project). */
  measure: (id: string) => bridge().feedback?.('measure', id) ?? Promise.resolve({ ok: false, error: 'Restart LimeSauce to measure results.' } as Reply),
}

export const STAGE_ORDER: ProjectStage[] = ['idea', 'making', 'made', 'drafts', 'scheduled', 'published', 'measured']
export const KIND_CHOICES: [string, string][] = [['song', 'Song'], ['album', 'Album'], ['clips', 'Clips'], ['client', 'Client shoot'], ['idea', 'Idea']]
/** The grey example name in the New project form, per kind. A placeholder only: it is never saved. */
export const KIND_NAME_HINT: Record<string, string> = { song: 'Night drive', album: 'Summer songs', clips: 'My best moments', client: 'Bakery shoot', idea: 'Robot dance video' }

/** The three steps people see. The seven stages underneath stay as they are. */
export type StepId = 'start' | 'make' | 'share'
export const STEPS: [StepId, string][] = [['start', 'Start'], ['make', 'Make'], ['share', 'Share']]
const STEP_OF: Record<ProjectStage, StepId> = { idea: 'start', making: 'make', made: 'make', drafts: 'share', scheduled: 'share', published: 'share', measured: 'share' }
export function stepOf(s: ProjectStage): StepId { return STEP_OF[s] || 'start' }
/** Each step as done, now or later. Once it is out in the world, all three are done. */
export function stepStates(s: ProjectStage): { id: StepId; label: string; state: 'done' | 'now' | 'later' }[] {
  const out = s === 'published' || s === 'measured', at = STEPS.findIndex(([id]) => id === stepOf(s))
  return STEPS.map(([id, label], i) => ({ id, label, state: out || i < at ? 'done' : i === at ? 'now' : 'later' }))
}

/** How far along: 1..7 of the stages, for the small progress dots. */
export function stageIndex(s: ProjectStage): number { return Math.max(0, STAGE_ORDER.indexOf(s)) }

/** Pill tone per stage. */
export function stageTone(s: ProjectStage): 'ok' | 'warn' | 'info' | 'busy' | 'neutral' {
  return s === 'measured' || s === 'published' ? 'ok' : s === 'making' ? 'busy' : s === 'drafts' || s === 'scheduled' ? 'info' : 'neutral'
}

/** A YouTube link the owner pasted (any shape) or null. */
export function cleanLink(s: string): string | null {
  return webLink(s)
}

/** Do the one primary action. Returns a plain sentence for the status line (or '' when a page opens). */
export async function runNext(p: Pick<ProjectSummary, 'id' | 'next'>, deps: { open?: (page: string) => void; launch?: typeof launchRecipe; measure?: (id: string) => Promise<Reply> } = {}): Promise<string> {
  const n = p.next
  if (n.kind === 'recipe' && n.recipe) { (deps.launch || launchRecipe)(n.recipe, { ...(n.input || {}) }); return n.input?.projectId ? 'Check the plan, then press Start. What it makes goes in this project.' : 'Check the plan, then press Start. It gets its own project.' }
  if (n.kind === 'page' && n.page) { deps.open?.(n.page); return '' }
  if (n.kind === 'measure') { const r = await (deps.measure || projectsApi.measure)(p.id); return r.ok ? (r.note || 'New numbers are in.') : r.locked ? 'Unlock LimeSauce first.' : r.error || 'Could not read the numbers.' }
  return ''
}

/** The history comes from the main process in its own words; the screen says "posts". */
export const plainHistory = (s: string): string => s.replace(/\b(\d+) post drafts?\b/, (_m, n) => `${n} ${n === '1' ? 'post' : 'posts'} made`)

/** Group timeline items by day for the page ("Oct 19"). */
export function dayLabel(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

// ---- Projects destination (redesign slice 8) -------------------------------------------------
/** Own releases and client work only. projects-core never makes a project for a proof/test run; a record
 *  that still carries such a flag (older data, imports) is hidden from the list, never deleted. */
export const OWN_KINDS = ['song', 'album', 'fireplace', 'faceless', 'clips', 'character', 'client', 'idea']
type MaybeFlagged = Pick<ProjectSummary, 'kind'> & { proof?: unknown; test?: unknown; source?: unknown }
export function isOwnWork(p: MaybeFlagged): boolean {
  return OWN_KINDS.includes(p.kind) && !p.proof && !p.test && !/^(proof|test)$/i.test(String(p.source || ''))
}
export function ownProjects<T extends MaybeFlagged>(list: T[]): T[] { return list.filter(isOwnWork) }

/** The ONE primary action, taken from the status-derived next step projects-core computes (running job ->
 *  watch it; stopped step -> retry; drafts waiting -> review; published -> measure ...). A recipe step
 *  opens the recipe launcher (estimate, then its own Start click); nothing here generates or approves. */
const RECIPE_WORDS: Record<string, string> = { 'release-song': 'Make the videos', 'long-to-shorts': 'Make the clips', 'character-reel': 'Make the video' }
const PAGE_WORDS: Record<string, [string, string]> = {
  activity: ['Watch it being made', 'It is being made right now.'], needs: ['Fix what stopped', 'Something stopped. You can try it again.'],
  post: ['Check your posts', 'Your posts wait for your OK. Nothing goes out without it.'], studioiq: ['See how it did', 'Shows how your videos are doing.'],
  home: ['Ask what to make', 'Opens the chat. Tell it your idea.'],
}
/** The next step in plain words: what the button says and one short line about it. A step that stopped keeps its real reason. */
export function nextWords(n: NextStep): { label: string; why: string } {
  if (n.kind === 'measure') return { label: 'See how it did', why: 'Reads the views and comments.' }
  if (n.kind === 'link') return { label: 'Add your video link', why: 'Is your video out? Paste its link here.' }
  if (n.kind === 'recipe') return n.label === 'Make the next one' ? { label: 'Make another one', why: 'Shows the plan first. You press Start.' } : { label: RECIPE_WORDS[n.recipe || ''] || 'Start making', why: 'Shows the plan first. You press Start.' }
  const [label, why] = PAGE_WORDS[n.page || ''] || [n.label, n.why || '']
  return { label, why: n.page === 'needs' && n.why ? n.why : why }
}
export interface PrimaryAction { label: string; kind: NextStep['kind']; target: string | null; why: string; trigger: 'click'; generates: false; approves: false }
export function primaryAction(p: Pick<ProjectSummary, 'next'>): PrimaryAction {
  const n = p.next
  return { ...nextWords(n), kind: n.kind, target: n.kind === 'recipe' ? n.recipe || null : n.kind === 'page' ? n.page || null : null, trigger: 'click', generates: false, approves: false }
}

/** Delivery/Post as a project context action: opens Post, where you choose the source, reuse account
 *  presets/variant rendering, review, and only an explicit Approve/Schedule click sends anything.
 *  Approval is not generation and is never bundled here. null when the primary action already opens Post. */
export interface DeliveryAction { id: 'delivery'; label: string; page: 'post'; trigger: 'click'; enabled: boolean; reason?: string; generates: false; approves: false; publishes: false }
export function deliveryAction(p: Pick<ProjectSummary, 'next' | 'counts'>): DeliveryAction | null {
  if (p.next.kind === 'page' && p.next.page === 'post') return null
  const has = (p.counts?.assets || 0) > 0 || (p.counts?.drafts || 0) > 0
  return { id: 'delivery', label: 'Share it', page: 'post', trigger: 'click', enabled: has,
    ...(has ? {} : { reason: 'Make something first. Then you can share it.' }), generates: false, approves: false, publishes: false }
}
