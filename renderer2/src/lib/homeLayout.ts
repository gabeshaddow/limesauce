// Home cards: the owner drags them into any order and pulls a corner to make one bigger. Both are saved on this PC.
// Pure helpers so the rules are tested: saved ids that no longer exist drop out, new cards join at the end, and the
// layout never leaves a hole, whatever sizes were picked.
export const HOME_ORDER_KEY = 'ls.home.order'

export function applyOrder(ids: string[], saved: unknown): string[] {
  const known = new Set(ids)
  const kept = Array.isArray(saved) ? saved.filter((x): x is string => typeof x === 'string' && known.has(x)) : []
  const seen = new Set(kept)
  return [...new Set(kept), ...ids.filter(id => !seen.has(id))]
}

/** Move `id` to where `target` is (dragging onto a card puts it in that card's place). */
export function moveTo(order: string[], id: string, target: string): string[] {
  if (id === target) return order
  const from = order.indexOf(id), to = order.indexOf(target)
  if (from < 0 || to < 0) return order
  const next = order.slice()
  next.splice(from, 1)
  next.splice(to, 0, id)
  return next
}

/** Keyboard: move one step earlier (-1) or later (+1), past the next card that is on screen (`shown`). Cards with nothing to show keep their place. */
export function nudge(order: string[], id: string, dir: -1 | 1, shown: string[] = order): string[] {
  const i = shown.indexOf(id), target = shown[i + dir]
  return i < 0 || !target ? order : moveTo(order, id, target)
}

/** Puts a new order of the cards on screen back into the full order. Cards with nothing to show keep their place. */
export function mergeShown(order: string[], shown: string[]): string[] {
  const on = new Set(shown); let i = 0
  return order.map(id => (on.has(id) ? shown[i++] : id))
}

/* ---------- sizes: columns of 12 and rows. A card the owner sized keeps that size wherever the row allows it. ---------- */
export const HOME_SIZE_KEY = 'ls.home.sizes'
export const COLS = 12
/** Only what the owner changed: a box made taller keeps its designed width. */
export type Size = { w?: number; h?: number }
export type Sizes = Record<string, Size>
/** w, h: the size it wants. own: the owner picked it, so the neighbours give way. */
export type Card = { id: string; w: number; h: number; minW: number; minH: number; maxH: number; ownW?: boolean; ownH?: boolean }
export type Place = { id: string; col: number; row: number; w: number; h: number }

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n))
const whole = (v: unknown, lo: number, hi: number) => (typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi ? v : undefined)
/** Older versions saved only a width, as a number. */
export function readSizes(raw: unknown): Sizes {
  const out: Sizes = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [id, v] of Object.entries(raw)) {
    const o = (typeof v === 'number' ? { w: v } : v) as Partial<Size> | null
    const w = whole(o?.w, 1, COLS), h = whole(o?.h, 1, 12)
    if (w || h) out[id] = { ...(w && { w }), ...(h && { h }) }
  }
  return out
}

/** How much room there is: under 512 px one card a line, under 896 px two, above that the full 12 columns. */
export const roomOf = (px: number): 'one' | 'two' | 'full' => (px < 512 ? 'one' : px < 896 ? 'two' : 'full')
/** The card as it should be in this much room, with the owner's size on top of the designed one. */
export function sized(card: Card, own: Size | undefined, room: 'one' | 'two' | 'full'): Card {
  const w = own?.w ?? card.w, h = clamp(own?.h ?? card.h, card.minH, card.maxH)
  const base = { ...card, h, ownW: own?.w != null, ownH: own?.h != null }
  if (room === 'one') return { ...base, w: COLS, minW: COLS, ownW: false }
  if (room === 'two') return { ...base, w: w > 6 || (own?.w == null && card.id === 'hero') ? COLS : 6, minW: 6 }
  return { ...base, w: clamp(w, card.minW, COLS) }
}

type Band = { cost: number; high: number; places: Place[] }
const wCost = (c: Card, w: number) => (w - c.w) ** 2 * (c.ownW ? 25 : 1)
const hCost = (c: Card, h: number) => (h - c.h) ** 2 * (c.ownH ? 700 : 6)

/**
 * Lays the cards out in reading order without a hole. The page is cut into bands, top to bottom. A band is one line of
 * cards of the same height, or one tall card with two or three short lines beside it (left or right). Of all the ways
 * to cut, the one that changes the wanted sizes least wins. One card on a line of its own always fits, so there is
 * always an answer. The returned function keeps what it worked out, so trying many orders while dragging stays fast.
 */
export function createLayout(cards: Card[]): (order: string[]) => Place[] {
  const by = new Map(cards.map(c => [c.id, c]))
  const lines = new Map<string, Band | null>(), bands = new Map<string, Band | null>()

  /** One line, exactly `wide` columns and `high` rows. */
  const line = (ids: string[], wide: number, high: number): Band | null => {
    const key = ids.join() + '|' + wide + '|' + high
    const known = lines.get(key); if (known !== undefined) return known
    const cs = ids.map(id => by.get(id)!)
    let out: Band | null = null
    if (cs.every(c => high >= c.minH && high <= c.maxH) && cs.reduce((n, c) => n + c.minW, 0) <= wide) {
      const w = cs.map(c => c.w)
      for (let left = wide - w.reduce((a, b) => a + b, 0); left !== 0; left -= Math.sign(left)) {
        const step = Math.sign(left); let best = -1, least = Infinity
        cs.forEach((c, i) => { if (step < 0 && w[i] <= c.minW) return; const add = wCost(c, w[i] + step) - wCost(c, w[i]); if (add < least) { least = add; best = i } })
        w[best] += step
      }
      let col = 0
      const places = cs.map((c, i) => { const p = { id: c.id, col, row: 0, w: w[i], h: high }; col += w[i]; return p })
      out = { cost: cs.reduce((n, c, i) => n + wCost(c, w[i]) + hCost(c, high), 0), high, places }
    }
    lines.set(key, out); return out
  }
  const heights = (ids: string[]) => [...new Set(ids.map(id => by.get(id)!.h))]
  const cheaper = (a: Band | null, b: Band | null) => (!b ? a : !a || b.cost < a.cost ? b : a)
  const shift = (b: Band, col: number, row: number) => b.places.map(p => ({ ...p, col: p.col + col, row: p.row + row }))

  /** Every way to cut `ids` into 2 or 3 lines of at most 3. */
  const cuts = (ids: string[]): string[][][] => {
    const out: string[][][] = [], n = ids.length
    for (let a = 1; a <= 3 && a < n; a++) {
      if (n - a <= 3) out.push([ids.slice(0, a), ids.slice(a)])
      for (let b = 1; b <= 3 && a + b < n; b++) if (n - a - b <= 3) out.push([ids.slice(0, a), ids.slice(a, a + b), ids.slice(a + b)])
    }
    return out
  }

  const band = (ids: string[]): Band | null => {
    const key = ids.join(), known = bands.get(key); if (known !== undefined) return known
    let best: Band | null = null
    if (ids.length <= 4) for (const h of heights(ids)) best = cheaper(best, line(ids, COLS, h))
    if (ids.length >= 3) for (const right of [false, true]) {
      const lead = by.get(right ? ids[ids.length - 1] : ids[0])!, side = right ? ids.slice(0, -1) : ids.slice(1)
      for (const cut of cuts(side)) {
        const tall = cut.map(l => Math.max(...l.map(id => by.get(id)!.h)))
        const sum = tall.reduce((a, b) => a + b, 0)
        for (const high of new Set([sum, lead.h])) {
          if (high < sum || high < lead.minH || high > lead.maxH) continue
          const hs = tall.slice(); for (let i = 0, extra = high - sum; extra > 0; extra--, i++) hs[i % hs.length]++
          for (let w = lead.minW; w < COLS; w++) {
            const parts = cut.map((l, i) => line(l, COLS - w, hs[i]))
            if (parts.some(p => !p)) continue
            const cost = parts.reduce((n, p) => n + p!.cost, wCost(lead, w) + hCost(lead, high)) + (right ? 0.5 : 0)
            if (best && cost >= best.cost) continue
            let row = 0
            const beside = parts.flatMap((p, i) => { const at = shift(p!, right ? 0 : w, row); row += hs[i]; return at })
            const me = { id: lead.id, col: right ? COLS - w : 0, row: 0, w, h: high }
            best = { cost, high, places: right ? [...beside, me] : [me, ...beside] }
          }
        }
      }
    }
    bands.set(key, best); return best
  }

  return order => {
    const ids = order.filter(id => by.has(id)), n = ids.length
    const cost: number[] = Array(n + 1).fill(Infinity), take: number[] = Array(n + 1).fill(1)
    cost[n] = 0
    for (let i = n - 1; i >= 0; i--) for (let k = 1; k <= 8 && i + k <= n; k++) {
      const b = band(ids.slice(i, i + k))
      if (b && b.cost + cost[i + k] < cost[i] - 1e-9) { cost[i] = b.cost + cost[i + k]; take[i] = k }
    }
    const out: Place[] = []
    for (let i = 0, row = 0; i < n; i += take[i]) { const b = band(ids.slice(i, i + take[i]))!; out.push(...shift(b, 0, row)); row += b.high }
    return out
  }
}

/* ---------- dragging ---------- */
export type Box = { x: number; y: number; w: number; h: number }
export const ROW = 84, GAP = 12
/** Where a card is, in px, in a grid this wide. */
export function boxOf(p: Place, wide: number): Box {
  const cell = (wide - GAP * (COLS - 1)) / COLS
  return { x: p.col * (cell + GAP), y: p.row * (ROW + GAP), w: p.w * cell + (p.w - 1) * GAP, h: p.h * ROW + (p.h - 1) * GAP }
}
/** The size a corner pulled to this many px stands for. */
export function sizeAt(px: number, high: number, wide: number, card: Card): Required<Size> {
  const cell = (wide - GAP * (COLS - 1)) / COLS
  return { w: clamp(Math.round((px + GAP) / (cell + GAP)), card.minW, COLS), h: clamp(Math.round((high + GAP) / (ROW + GAP)), card.minH, card.maxH) }
}
/** What to save after a pull: a side that ended where it began is not a choice, so it stays as it was. */
export function changed(before: Size | undefined, from: Required<Size>, to: Required<Size>): Size {
  return { ...before, ...(to.w !== from.w && { w: to.w }), ...(to.h !== from.h && { h: to.h }) }
}
/** Every order with `id` somewhere else, and where it would land. */
export function landings(order: string[], id: string, layout: (o: string[]) => Place[], wide: number): { order: string[]; box: Box }[] {
  const rest = order.filter(x => x !== id)
  return order.map((_, i) => {
    const next = [...rest.slice(0, i), id, ...rest.slice(i)]
    return { order: next, box: boxOf(layout(next).find(p => p.id === id)!, wide) }
  })
}
const away = (b: Box, x: number, y: number, inset = 0) => Math.hypot(
  Math.max(b.x + b.w * inset - x, 0, x - b.x - b.w * (1 - inset)), Math.max(b.y + b.h * inset - y, 0, y - b.y - b.h * (1 - inset)))
/** The landing nearest the pointer. While the pointer is still on the current place nothing changes, so cards do not flicker. */
export function pickLanding<T extends { box: Box }>(all: T[], now: Box, x: number, y: number): T | null {
  let best = away(now, x, y); if (!best) return null
  let pick: T | null = null, middle = Infinity
  for (const l of all) {
    const d = away(l.box, x, y, 0.12), m = Math.hypot(l.box.x + l.box.w / 2 - x, l.box.y + l.box.h / 2 - y)
    if (d < best || (d === best && pick && m < middle)) { best = d; middle = m; pick = l }
  }
  return pick
}

export function loadSizes(): Sizes { try { return readSizes(JSON.parse(localStorage.getItem(HOME_SIZE_KEY) || '{}')) } catch { return {} } }
export function saveSizes(s: Sizes) { try { localStorage.setItem(HOME_SIZE_KEY, JSON.stringify(s)) } catch { /* private mode */ } }
export function loadOrder(ids: string[]): string[] {
  try { return applyOrder(ids, JSON.parse(localStorage.getItem(HOME_ORDER_KEY) || 'null')) } catch { return ids.slice() }
}
export function saveOrder(order: string[]) { try { localStorage.setItem(HOME_ORDER_KEY, JSON.stringify(order)) } catch { /* private mode: order lasts this session */ } }
