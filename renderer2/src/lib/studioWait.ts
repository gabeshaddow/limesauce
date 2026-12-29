// Plain words for a Creative Studio run's live state (main's heartbeat wait, comfy-wait.cjs), and the
// repair of tray runs that the engine log later found finished (Studio_00159 / 00160 were real cases).

/** What a chat model is doing on the graphics card: loading, loaded, stopped for the pictures (first), or nothing. */
export type ChatOnCard = 'loading' | 'loaded' | 'first' | null

/** Live wait state of one run, as main reports it (cc:studio:active -> wait). */
export interface StudioWait {
  phase: 'queued' | 'running'
  ahead: number | null
  node: string | null
  nodeType: string | null
  step: number | null
  max: number | null
  lastBeatAt: number
  stallMs: number
}

/** Before the engine has a run: a chat model is loading, it waits for the one before it (line), or for the graphics card (room). */
export type EarlyWait = { phase: 'chat' } | { phase: 'line' } | { phase: 'room' }
const EARLY = { chat: 'Waiting for the chat model to load', line: 'Waiting for its turn', room: 'Waiting for the graphics card' }

/** The engine's name for the step it is on, in plain words. Anything not known here is simply rendering. */
function stepWords(nodeType: string | null): string {
  const n = nodeType || ''
  if (/decode|combine|^save|createvideo/i.test(n)) return 'Finishing up'
  if (/textencode/i.test(n)) return 'Reading the prompt'
  if (/loader/i.test(n)) return 'Loading the model'
  return 'Rendering'
}

/** 'Waiting in line: 3 ahead', 'Rendering, step 4 of 8', 'Finishing up', 'No progress for 6 min'. */
export function waitLine(w: StudioWait | EarlyWait | null | undefined, now = Date.now()): string | null {
  if (!w) return null
  if (w.phase === 'chat' || w.phase === 'line' || w.phase === 'room') return EARLY[w.phase]
  if (w.phase === 'queued') {
    if (w.ahead == null) return 'Waiting in line'
    return w.ahead === 0 ? 'Next in line' : `Waiting in line: ${w.ahead} ahead`
  }
  const quiet = now - (w.lastBeatAt || now)
  const what = stepWords(w.nodeType)
  const step = w.step != null && w.max ? `, step ${w.step} of ${w.max}` : ''
  // Say it plainly once a run has been quiet for a while; it is only called stalled at stallMs.
  if (quiet > 120000) return `${what}${step}. No progress for ${Math.round(quiet / 60000)} min (stalled after ${Math.round(w.stallMs / 60000)} min)`
  return what + step
}

/** What the bar under the pictures says before the first step: what one of its own runs really waits for. */
export function startingLine(jobs: { jobId: string; wait?: StudioWait | EarlyWait | null }[] | null | undefined, ids: string[], now = Date.now(), otherwise = 'Starting the render…'): string {
  const waits = (jobs || []).filter(j => ids.includes(j.jobId)).map(j => j.wait)
  const lead = ['running', 'chat', 'queued', 'room'].map(p => waits.find(w => w?.phase === p)).find(Boolean)
  return waitLine(lead, now) || otherwise
}

/**
 * The note and button on a running picture when a chat model shares the card. Quiet when a loaded one is no trouble:
 * most pictures are done well within 30 seconds next to it.
 */
export function chatNote(chat: ChatOnCard | undefined, elapsedSec: number): { text: string; button: boolean } | null {
  if (chat === 'first') return { text: 'The chat model is off until your pictures are done.', button: false }
  if (chat === 'loading') return { text: 'A chat model is loading on your graphics card, which slows this down.', button: true }
  if (chat === 'loaded' && elapsedSec >= 30) return { text: 'A chat model is sharing your graphics card, which slows this down.', button: true }
  return null
}

/** Errors that mean "the app stopped waiting", not "ComfyUI failed": these runs can still have finished. */
export const RECHECKABLE = /timed out|Stalled|no longer has this run|has not answered|did not finish in time/i

interface TrayRun { id: string; modelId: string; prompt: string; status: string; error?: string; createdAt: number; urls: string[]; kind: 'image' | 'video' }
interface EngineRecord { modelId: string; prompt: string; ts: number; status: string; media: { url: string; type?: string }[]; repaired?: { at: number; from?: string } | null }

/**
 * Flip tray runs that failed with a wait error to completed when the engine log has the same run
 * (same model and prompt, started within 3 minutes) marked repaired. Returns the same array when
 * nothing changed, so React state is not churned.
 */
export function repairTrayRuns<T extends TrayRun>(runs: T[], engine: EngineRecord[], windowMs = 180000): T[] {
  const fixed = engine.filter(r => r && r.status === 'success' && r.repaired && Array.isArray(r.media) && r.media.length)
  if (!fixed.length) return runs
  const used = new Set<EngineRecord>()
  let changed = false
  const out = runs.map(run => {
    if (run.status !== 'failed' || !RECHECKABLE.test(run.error || '')) return run
    const hit = fixed.find(r => !used.has(r) && r.modelId === run.modelId && r.prompt === run.prompt && Math.abs(r.ts - run.createdAt) <= windowMs)
    if (!hit) return run
    used.add(hit); changed = true
    return { ...run, status: 'completed', error: undefined, urls: hit.media.map(m => m.url) }
  })
  return changed ? out : runs
}
