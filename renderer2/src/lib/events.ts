// Offers from the event bus (events-core.cjs): a finished fireplace video, a Studio IQ breakout, a comment
// question, a new song. Each waits in Needs me and the Home Now strip; one click opens the recipe launcher
// (which still shows the estimate and its Start) or copies a reply draft. Nothing runs or posts by itself.
import { cc } from './api.ts'
import { launchRecipe } from './recipes.ts'
import { requestHandoff } from './handoff.ts'

export interface OfferAction { kind: 'recipe' | 'copy' | 'page' | 'feedback'; recipe?: string; input?: Record<string, unknown>; text?: string; link?: string | null; page?: string; topic?: string; niche?: string; candidate?: string }
export interface Offer { id: string; key: string; type: string; title: string; why: string; button: string; action: OfferAction; page?: string; link?: string | null; createdAt: string; state: string }
interface Reply { ok: boolean; locked?: boolean; error?: string; offers?: Offer[]; offer?: Offer; note?: string }
type Bridge = { events?: (op: string, ...a: unknown[]) => Promise<Reply>; onEventsChanged?: (cb: (offers: Offer[]) => void) => () => void; feedback?: (op: string, ...a: unknown[]) => Promise<Reply & { note?: string }> }
const bridge = () => cc() as unknown as Bridge
const missing: Reply = { ok: false, error: 'Restart LimeSauce to load offers.' }

export const eventsApi = {
  available: () => !!bridge().events,
  list: () => bridge().events?.('list') ?? Promise.resolve(missing),
  take: (id: string) => bridge().events?.('take', id) ?? Promise.resolve(missing),
  dismiss: (id: string) => bridge().events?.('dismiss', id) ?? Promise.resolve(missing),
  onChanged: (cb: (offers: Offer[]) => void) => bridge().onEventsChanged?.(cb) ?? (() => {}),
}

/** A YouTube title as the start of a scene: without emoji, hours and picture-size words. */
export function sceneWords(title: string): string {
  const t = title.replace(/[\p{Extended_Pictographic}\u200d\ufe0f]/gu, ' ').replace(/(\bfor\s+)?\b\d+[\s-]*(hours?|hrs?)\b(\s+of\b)?|\b(4k|8k|uhd|hd)\b/gi, ' ').replace(/[\[(]\s*[\])]/g, ' ')
    .replace(/\s*\|[\s|]*/g, ', ').replace(/\s[-\u2013\u2014•·](\s+[-\u2013\u2014•·])*\s/g, ', ').replace(/\s+/g, ' ').replace(/^[\s,:;•·\u2013\u2014-]+|[\s,:;•·\u2013\u2014-]+$/g, '')
  return t || title
}

/** The owner's click on an offer. Returns a plain sentence for the status line. */
export async function runOffer(o: Offer, deps: { launch?: typeof launchRecipe; copy?: (t: string) => Promise<void>; open?: (page: string) => void; apply?: (candidate: string) => Promise<Reply & { note?: string }> } = {}): Promise<string> {
  // A suggested change from the results check is applied by the owner's click here (the backend refuses any other caller).
  if (o.action.kind === 'feedback' && o.action.candidate) {
    const ap = deps.apply || ((c: string) => bridge().feedback?.('apply', c) ?? Promise.resolve(missing))
    const a = await ap(o.action.candidate)
    if (!a.ok) return a.locked ? 'Unlock LimeSauce first.' : a.error || 'Could not apply it.'
    await eventsApi.take(o.id)
    return a.note || 'Applied.'
  }
  const r = await eventsApi.take(o.id)
  if (!r.ok) return r.locked ? 'Unlock LimeSauce first.' : r.error || 'Could not open it.'
  const a = o.action
  if (a.kind === 'recipe' && a.recipe) { (deps.launch || launchRecipe)(a.recipe, a.input || {}); return 'Check the estimate, then press Start.' }
  if (a.kind === 'copy' && a.text) {
    try { await (deps.copy || ((t: string) => navigator.clipboard.writeText(t)))(a.text); return o.type === 'comment.lead' ? 'DM copied. Send it yourself if you like it; nothing was sent.' : 'Reply copied. Paste it under the comment on YouTube; nothing was posted.' } catch { return 'Could not copy. The reply is: ' + a.text }
  }
  if (a.kind === 'page' && a.page === 'studio?tab=textvideo' && a.topic) {
    requestHandoff({ to: 'easyvideo', text: sceneWords(a.topic) })
    deps.open?.(a.page)
    return 'Opened Make a video with that title as the start. Describe your own scene, then press Make my video.'
  }
  if (a.kind === 'page' && a.page && a.topic) {
    requestHandoff({ to: 'scripts', text: a.topic, settings: { niche: a.niche || '' } })
    deps.open?.(a.page)
    return 'Opened Scripts with that video as the topic. Change it to your own angle, then press Write script.'
  }
  if (a.kind === 'page' && a.page) { deps.open?.(a.page); return 'Opened the page. Nothing was done for you; do it there if you agree.' }
  return 'Done.'
}

/** Short words for where an offer came from. */
export const OFFER_SOURCE: Record<string, string> = { 'fireplace.done': 'Fireplace', 'outlier.found': 'Breakout', 'comment.question': 'Comment', 'comment.lead': 'Lead', 'song.created': 'New song', 'agent.request': 'Agent asks', 'feedback.candidate': 'Results' }
