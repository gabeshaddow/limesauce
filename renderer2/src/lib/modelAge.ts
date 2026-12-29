// How new a picture or video model is, and how it does against other models you can run at home.
// The facts live in config/model-ages.json. Pure: the picker, the Models page and the Civitai list all say the same.
// A wrong answer is worse than none: a model whose family is not certain gets no rating.
import data from '../../../config/model-ages.json' with { type: 'json' }

export type Standing = 'top' | 'good' | 'older' | 'unknown'
export interface ModelFamily {
  id: string; name: string; makes: string; released: string; standing: string; why: string
  /** The rating counts for this kind of work only ("anime"). */
  only?: string
  newer?: string
  /** A special kind of this other family, told apart by its file name. */
  within?: string
  bases: string[]; files: string; official: string; sources: string[]
}
/** The model that really runs when an entry is picked (local-models/routing.cjs runsOnFor). */
export interface RunsOn { family: string; label: string; /** The picked file itself is not opened. */ notLoaded?: boolean }
export interface AgeInput {
  name: string
  base?: string
  kind?: string
  action?: string
  modelFamily?: string
  role?: string
  /** The day this exact version came out on Civitai. Never the day it was downloaded. */
  publishedAt?: string
  runsOn?: RunsOn
}
export interface ModelAge {
  family: ModelFamily | null
  addOn: boolean
  /** Whose date is shown: this file's, or that of the family it is built on. */
  dateOf: 'this' | 'family' | 'none'
  /** The date for sorting, as a number. 0 = not known. */
  at: number
  /** One short line for a tile. */
  line: string
  /** The same in full, saying which date it is. */
  howNew: string
  newer: string
  standing: Standing
  /** "One of the best now", "Still good", "Older", or '' when there is no rating to show. */
  tag: string
  /** Set when the rating is about another model than this exact file. */
  ratedFor: string
  howGood: string
  /** "Checked Dec 2026", or '' when no rating is shown. */
  checked: string
}

export const FAMILIES: ModelFamily[] = data.families
export const CHECKED_ON: string = data.checkedOn
export const NO_DATE = "We don't know how old this is."
export const AT_HOME = 'Compared only with models you can run at home.'
const NO_RATING = 'We have no rating for this one.'
const TAGS: Record<Standing, string> = { top: 'One of the best now', good: 'Still good', older: 'Older', unknown: '' }
const SAYS: Record<Standing, string> = { top: 'one of the best now', good: 'still good', older: 'older', unknown: '' }
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const DAY = 86400000

const plain = (s = '') => s.toLowerCase().replace(/[^a-z0-9]/g, '')
const byId = (id?: string) => FAMILIES.find(f => f.id === id) || null
const fits = (f: ModelFamily, name: string) => new RegExp(f.files, 'i').test(name)
const only = <T,>(list: T[]): T | null => (list.length === 1 ? list[0] : null)

/** The family a file belongs to, or null when that is not certain. Its recorded base comes first; the file name is only
 *  read when there is no base at all, or to tell a special kind apart inside the family the base names. */
export function familyOf(m: AgeInput): ModelFamily | null {
  if (m.role === 'dependency' || m.role === 'workflow') return null
  const base = plain(m.base)
  const wide = base
    ? FAMILIES.find(f => f.bases.some(b => plain(b) === base)) || null
    : only(FAMILIES.filter(f => !f.within && fits(f, m.name)))
  if (!wide) return null
  const special = FAMILIES.filter(f => f.within === wide.id && fits(f, m.name))
  if (special.length > 1) return null
  const found = special[0] || wide
  return (m.modelFamily === 'image' || m.modelFamily === 'video') && m.modelFamily !== found.makes ? null : found
}

/** "There is a newer one" must not name the very file it is shown on. */
const isItself = (name: string, newer: string) => plain(name).includes(plain(newer.split(/[(,]/)[0]))

const PACKING = '(?:[-_.](?:bf16|fp16|fp32|fp8|int8|int4|nf4|nvfp4|q\\d\\w*|e4m3fn|scaled|pruned|convrot|comfyui|comfy|distilled|transformer))*(?:\\.(?:safetensors|ckpt|gguf|pt|pth|bin))?'
/** True for the family's own model, in any file size. False for a version somebody else built on it. */
export function isOfficial(m: AgeInput, f: ModelFamily): boolean {
  return new RegExp(`^(?:${f.official})${PACKING}$`, 'i').test(m.name)
}

export const isAddOn = (m: AgeInput) => /^lora/.test(m.action || '') || (!m.action && (/lora|locon|dora/i.test(m.kind || '') || /lora/i.test(m.name)))

/** Whole months from a day (or a month, "2024-09") to now. */
function monthsSince(date: string, now: number): number {
  const [y, m, d] = date.slice(0, 10).split('-').map(Number), n = new Date(now)
  return (n.getUTCFullYear() - y) * 12 + (n.getUTCMonth() + 1 - m) - (d && n.getUTCDate() < d ? 1 : 0)
}
const monthYear = (date: string) => `${MONTHS[Number(date.slice(5, 7)) - 1]} ${date.slice(0, 4)}`

/** "2 months ago". Worked out from today, so it stays right. */
export function ago(date: string, now: number): string {
  const months = monthsSince(date, now)
  if (months >= 12) {
    const years = Math.floor(months / 12), over = months % 12 ? 'over ' : ''
    return `${over}${years === 1 ? 'a year' : years + ' years'} ago`
  }
  if (months >= 1) return months === 1 ? '1 month ago' : `${months} months ago`
  if (date.length < 10) return 'this month'
  const weeks = Math.floor((now - Date.parse(date.slice(0, 10))) / (7 * DAY))
  return weeks < 1 ? 'this week' : weeks === 1 ? '1 week ago' : `${weeks} weeks ago`
}

/** A publish date we can trust to show, as a day, or ''. */
function dayOf(value: string | undefined, now: number): string {
  const at = Date.parse(value || '')
  return Number.isFinite(at) && at <= now + DAY ? new Date(at).toISOString().slice(0, 10) : ''
}

/** The ratings are only shown for six months after they were checked. */
export function ratingIsFresh(now = Date.now()): boolean {
  const end = new Date(CHECKED_ON)
  end.setUTCMonth(end.getUTCMonth() + 6)
  return now < end.getTime() + DAY
}

export function modelAge(m: AgeInput, now = Date.now()): ModelAge {
  const family = familyOf(m), addOn = isAddOn(m), official = !!family && !addOn && isOfficial(m, family)
  const fresh = ratingIsFresh(now), what = addOn ? 'add-on' : 'version'
  // The family's own model came out when its makers released it. A copy put on Civitai later is not newer.
  const own = official ? '' : dayOf(m.publishedAt, now)
  const date = own || family?.released || ''
  const when = date ? `${monthYear(date)}, ${ago(date, now)}` : ''
  let line = NO_DATE, howNew = NO_DATE
  if (own) {
    line = `Came out ${when}`
    howNew = `This ${what} came out in ${when}.${family ? ` It is ${addOn ? 'made for' : 'built on'} ${family.name}, from ${monthYear(family.released)}.` : ''}`
  } else if (family && official) {
    line = `Came out ${when}`
    howNew = `${family.name} came out in ${when}.`
  } else if (family) {
    line = `${addOn ? 'Made for' : 'Built on'} ${family.name} (${when})`
    howNew = `We don't know when this ${what} came out. It is ${addOn ? 'made for' : 'built on'} ${family.name}, which came out in ${when}.`
  }

  // The rating is about the model that really runs, which is not always the file that was picked.
  const runs = byId(m.runsOn?.family)
  const rated = runs || family
  const standing: Standing = rated && fresh ? (rated.standing as Standing) : 'unknown'
  const say = rated && standing !== 'unknown' ? SAYS[standing] + (rated.only ? ` for ${rated.only}` : '') : ''
  let howGood = NO_RATING, tag = '', ratedFor = ''
  if (!fresh) howGood = 'Our last check is over 6 months old, so we do not show a rating.'
  else if (addOn) howGood = 'An add-on has no rating of its own.' + (say && rated ? ` ${runs ? 'The model it runs on' : 'The model it is made for'}, ${rated.name}, is ${say}.` : '')
  else if (rated && say) {
    tag = TAGS[standing] + (rated.only ? ` for ${rated.only}` : '')
    if (rated !== family || !official) ratedFor = rated.name
    howGood = `${rated !== family ? `Here it runs on ${rated.name}, so the rating is for ${rated.name}. ` : ratedFor ? `The rating is for ${rated.name}, which this is built on. ` : ''}${rated.why}`
  } else if (rated) howGood = `${NO_RATING} ${rated.why}`
  return {
    family, addOn, dateOf: own || official ? 'this' : family ? 'family' : 'none',
    at: date ? Date.parse(date.length < 10 ? date + '-01' : date) : 0,
    line, howNew, newer: fresh && official && family?.newer && !isItself(m.name, family.newer) ? family.newer : '',
    standing: addOn ? 'unknown' : standing, tag, ratedFor, howGood,
    checked: tag || (addOn && say) ? `Checked ${monthYear(CHECKED_ON)}` : '',
  }
}

/** Is this a file that makes pictures or video, so its age is worth a line? A wrong family is never guessed. */
export const showsAge = (m: AgeInput) => m.role !== 'dependency' && m.role !== 'workflow' && m.modelFamily !== 'language' && m.modelFamily !== 'music'
  && (m.modelFamily === 'image' || m.modelFamily === 'video' || /^(generate|lora|load|lora-load)$/.test(m.action || '') || !!familyOf(m) || /lora|checkpoint/i.test(m.kind || ''))

const RANK: Record<Standing, number> = { top: 0, good: 1, older: 2, unknown: 3 }
/** Best first, then the rated model itself before versions built on it, then newest. Everything else keeps its place. */
export function bestFirst<T extends { age?: ModelAge | null }>(cards: T[]): T[] {
  const rank = (c: T) => (c.age ? RANK[c.age.standing] : 3)
  const built = (c: T) => (c.age?.ratedFor ? 1 : 0)
  // An add-on is only sorted by its own date: the date of its model says nothing about it.
  const at = (c: T) => (c.age && !(c.age.addOn && c.age.dateOf !== 'this') ? c.age.at : 0)
  return [...cards].sort((a, b) => rank(a) - rank(b) || built(a) - built(b) || at(b) - at(a))
}
