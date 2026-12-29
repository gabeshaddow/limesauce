// Sources of the Needs me board, shared by the board, the Control header and the header bell.
import { useMemo, useSyncExternalStore } from 'react'
import { cc } from '../lib/api'
import { useJobs } from './ActivityList'
import { buildBoard, type BoardSources } from '../lib/jobs'
import { recipesApi, reviewWhy, coveredPostJobs, type RecipeReview } from '../lib/recipes'
import { eventsApi, OFFER_SOURCE, type Offer } from '../lib/events'
import { usePoll } from '../lib/visibility'

const POLL_MS = 30000

// One copy for the whole window: every place that shows the number reads the same data at the same moment.
interface Shared { src: Omit<BoardSources, 'jobs' | 'offers'>; recipeReviews: RecipeReview[]; offers: Offer[] }
let shared: Shared = { src: {}, recipeReviews: [], offers: [] }
const subs = new Set<() => void>()
let stopOffers: (() => void) | null = null
let run = 0
let startedAt = 0
let reading = 0
let offersEdit = 0
const put = (p: Partial<Shared>) => { shared = { ...shared, ...p }; subs.forEach(f => f()) }
const setOffers = (next: Offer[] | ((prev: Offer[]) => Offer[])) => { offersEdit++; put({ offers: typeof next === 'function' ? next(shared.offers) : next }) }
const subscribe = (f: () => void) => {
  if (!subs.size) stopOffers = eventsApi.onChanged(setOffers)
  subs.add(f)
  return () => { subs.delete(f); if (!subs.size) { stopOffers?.(); stopOffers = null } }
}

/** Read everything again now. The newest call wins, so an older slow answer never undoes a click. */
async function load() {
  const mine = ++run
  const edit = offersEdit
  startedAt = Date.now()
  reading = mine
  const api = cc() as any
  const [post, crons, recipeRes, offerRes] = await Promise.all([
    api.post ? api.post('state').catch(() => null) : null,
    api.automationsList ? api.automationsList().catch(() => null) : null,
    recipesApi.reviews().catch(() => null),
    eventsApi.list().catch(() => null),
  ])
  if (mine !== run) return
  reading = 0
  const reviews: RecipeReview[] = recipeRes?.reviews || []
  put({
    recipeReviews: reviews,
    ...(edit === offersEdit ? { offers: offerRes?.offers || [] } : {}),
    src: { postJobs: post?.jobs || [], schedules: crons?.needs || [], recipeReviews: reviews.map(r => ({ jobId: r.jobId, title: r.review.title || r.title, at: r.at, reviewed: r.reviewed, why: reviewWhy(r), postJobIds: [...coveredPostJobs([r])] })) },
  })
}
/** The timer of each place on screen; places that ask within 5 seconds of each other share one read. A slow read gets
 *  a minute to finish: a new one every few seconds would throw its answer away each time and the number would never come. */
const poll = () => { if (Date.now() - startedAt > (reading ? 60000 : 5000)) return load() }

/** Every source the Needs me board reads (jobs, offers, Post drafts, schedules, recipe reviews), polled while visible. */
export function useBoardSources() {
  const { jobs } = useJobs()
  const { src, recipeReviews, offers } = useSyncExternalStore(subscribe, () => shared)
  usePoll(poll, POLL_MS)
  const board = useMemo(() => buildBoard({ ...src, jobs, offers: offers.map(o => ({ id: o.id, title: o.title, why: o.why, button: o.button, type: o.type, source: OFFER_SOURCE[o.type] || 'Offer', createdAt: o.createdAt })) }), [src, jobs, offers])
  return { jobs, recipeReviews, offers, setOffers, load, board }
}
