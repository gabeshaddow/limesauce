import test from 'node:test'
import assert from 'node:assert/strict'
import { applyOrder, moveTo, nudge, mergeShown, readSizes, sized, createLayout, landings, changed, pickLanding, sizeAt, boxOf, roomOf, ROW, GAP, type Card, type Place, type Sizes } from '../src/lib/homeLayout.ts'

// The cards Home really has: [id, wide, high, least wide, least high, most high].
const CARDS: Card[] = ([['hero', 5, 3, 4, 2, 6], ['made', 4, 2, 3, 2, 4], ['perday', 4, 2, 3, 2, 4], ['views', 4, 1, 3, 1, 2], ['gpu', 4, 1, 3, 1, 2], ['shortcuts', 4, 1, 4, 1, 2],
  ['pc', 6, 1, 4, 1, 2], ['ideas', 6, 2, 4, 2, 4], ['pulse', 6, 2, 4, 2, 4], ['heat', 4, 2, 4, 2, 4], ['schedule', 4, 2, 4, 2, 4], ['running', 4, 2, 4, 2, 4]] as const)
  .map(([id, w, h, minW, minH, maxH]) => ({ id, w, h, minW, minH, maxH }))
const IDS = CARDS.map(c => c.id)
const lay = (order: string[], own: Sizes = {}, room: 'one' | 'two' | 'full' = 'full') => createLayout(CARDS.filter(c => order.includes(c.id)).map(c => sized(c, own[c.id], room)))(order)
/** Same numbers every run. */
const dice = (seed: number) => () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
const shuffle = (a: string[], rnd: () => number) => { const o = a.slice(); for (let i = o.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [o[i], o[j]] = [o[j], o[i]] } return o }

function full(places: Place[], ids: string[], why: string) {
  assert.deepEqual(places.map(p => p.id).sort(), ids.slice().sort(), why)
  const taken = new Set<string>(); let high = 0
  for (const p of places) {
    assert.ok(p.col >= 0 && p.col + p.w <= 12, why + ' sticks out')
    high = Math.max(high, p.row + p.h)
    for (let r = 0; r < p.h; r++) for (let c = 0; c < p.w; c++) { const k = `${p.row + r}:${p.col + c}`; assert.ok(!taken.has(k), why + ' overlaps'); taken.add(k) }
  }
  assert.equal(taken.size, high * 12, why + ' leaves a hole')
}

test('saved order wins; gone cards drop out; new cards join at the end', () => {
  assert.deepEqual(applyOrder(['a', 'b', 'c', 'd'], ['c', 'x', 'a', 'c']), ['c', 'a', 'b', 'd'])
  assert.deepEqual(applyOrder(['a', 'b'], 'junk'), ['a', 'b'])
})

test('drag onto a card takes its place; keyboard nudges one step and stops at the ends', () => {
  assert.deepEqual(moveTo(['a', 'b', 'c', 'd'], 'a', 'c'), ['b', 'c', 'a', 'd'])
  assert.deepEqual(moveTo(['a', 'b', 'c', 'd'], 'd', 'b'), ['a', 'd', 'b', 'c'])
  assert.deepEqual(moveTo(['a', 'b'], 'a', 'zz'), ['a', 'b'])
  assert.deepEqual(nudge(['a', 'b', 'c'], 'b', -1), ['b', 'a', 'c'])
  assert.deepEqual(nudge(['a', 'b', 'c'], 'c', 1), ['a', 'b', 'c'])
})

test('an arrow key moves a card past the next card on screen, also when a card with nothing to show sits between', () => {
  const order = ['hero', 'ideas', 'pulse', 'gpu']
  assert.deepEqual(nudge(order, 'gpu', -1, ['hero', 'gpu']), ['gpu', 'hero', 'ideas', 'pulse'])
  assert.deepEqual(nudge(order, 'hero', 1, ['hero', 'gpu']), ['ideas', 'pulse', 'gpu', 'hero'])
  assert.deepEqual(nudge(order, 'gpu', 1, ['hero', 'gpu']), order)
})

test('a drag among the cards on screen leaves the hidden ones where they were', () => {
  assert.deepEqual(mergeShown(['a', 'x', 'b', 'c', 'y'], ['c', 'a', 'b']), ['c', 'x', 'a', 'b', 'y'])
})

test('sizes saved by an older version (a width only) are kept, junk is not', () => {
  assert.deepEqual(readSizes({ shortcuts: 6, hero: { w: 7, h: 4 }, a: { w: 13 }, b: 'x', c: { w: 4, h: 99 }, d: null, e: 0 }), { shortcuts: { w: 6 }, hero: { w: 7, h: 4 }, c: { w: 4 } })
  assert.deepEqual(readSizes({ ideas: { h: 3 } }), { ideas: { h: 3 } })
  assert.deepEqual([null, [], 'x', 5].map(readSizes), [{}, {}, {}, {}])
})

test('no hole, no overlap and nothing sticking out: any cards, any order, any sizes, any window', () => {
  const rnd = dice(7)
  for (let n = 0; n < 1500; n++) {
    const ids = shuffle(IDS, rnd).slice(0, 1 + Math.floor(rnd() * IDS.length)), own: Sizes = {}
    for (const id of ids) if (rnd() < 0.4) own[id] = rnd() < 0.3 ? { w: 1 + Math.floor(rnd() * 12) } : { w: 1 + Math.floor(rnd() * 12), h: 1 + Math.floor(rnd() * 6) }
    for (const room of ['one', 'two', 'full'] as const) {
      const places = lay(ids, own, room)
      full(places, ids, room + ' ' + ids.join() + ' ' + JSON.stringify(own))
      for (const p of places) { const c = CARDS.find(x => x.id === p.id)!; assert.ok(p.h >= c.minH && p.h <= c.maxH && p.w >= c.minW, p.id + ' got too small or too tall') }
    }
  }
})

test('one box made wider by hand no longer opens gaps in the rest (the Shortcuts box of 27 December)', () => {
  const ids = IDS.filter(id => id !== 'running'), places = lay(ids, { shortcuts: { w: 6 } })
  full(places, ids, 'shortcuts 6')
  assert.equal(places.find(p => p.id === 'shortcuts')!.w, 6)
})

test('a size the owner picked is the size it gets when a neighbour can give way', () => {
  for (const own of [{ hero: { w: 7, h: 4 } }, { hero: { w: 8, h: 3 } }, { ideas: { w: 8, h: 2 } }, { made: { w: 6, h: 2 } }, { pc: { w: 12, h: 1 } }, { pulse: { w: 6, h: 3 } }] as Sizes[]) {
    const [id, want] = Object.entries(own)[0], p = lay(IDS, own).find(x => x.id === id)!
    assert.deepEqual({ w: p.w, h: p.h }, want, id)
  }
})

test('making a box taller only saves its height, so a pull in a small window does not spoil the wide one', () => {
  assert.deepEqual(changed(undefined, { w: 12, h: 2 }, { w: 12, h: 3 }), { h: 3 })
  assert.deepEqual(changed({ w: 5 }, { w: 6, h: 2 }, { w: 6, h: 3 }), { w: 5, h: 3 })
  assert.deepEqual(changed({ h: 3 }, { w: 6, h: 3 }, { w: 8, h: 3 }), { h: 3, w: 8 })
  for (const id of IDS) { const c = CARDS.find(x => x.id === id)!; if (c.maxH > c.h) for (const room of ['one', 'two', 'full'] as const) assert.equal(lay(IDS, { [id]: { h: c.h + 1 } }, room).find(p => p.id === id)!.h, c.h + 1, id + ' gets taller, ' + room) }
})

test('dragging: every spot can be reached, holding still changes nothing, and it never flips back and forth', () => {
  const wide = 1100, layout = createLayout(CARDS.map(c => sized(c, undefined, 'full')))
  const all = landings(IDS, 'views', layout, wide)
  assert.equal(all.length, IDS.length)
  assert.ok(all.every(l => l.order.length === IDS.length && new Set(l.order).size === IDS.length))
  for (const l of all) {
    const x = l.box.x + l.box.w / 2, y = l.box.y + l.box.h / 2
    let box = boxOf(layout(IDS).find(p => p.id === 'views')!, wide), hops = 0
    for (let hit; (hit = pickLanding(all, box, x, y)); box = hit.box) assert.ok(++hops < 5, 'keeps jumping')
    assert.ok(x >= box.x && x <= box.x + box.w && y >= box.y && y <= box.y + box.h, 'the box ends under the pointer')
  }
})

test('pulling a corner snaps to whole columns and rows, inside what the card allows', () => {
  const hero = CARDS[0], wide = 1188, col = (1188 + GAP) / 12
  assert.deepEqual(sizeAt(col * 7 - GAP + 20, (ROW + GAP) * 4 - 30, wide, hero), { w: 7, h: 4 })
  assert.deepEqual(sizeAt(5, 5, wide, hero), { w: 4, h: 2 })
  assert.deepEqual(sizeAt(9999, 9999, wide, hero), { w: 12, h: 6 })
})

test('a narrow window goes to two boxes a line, then one', () => {
  assert.deepEqual([400, 700, 1200].map(roomOf), ['one', 'two', 'full'])
  assert.ok(lay(IDS, { gpu: { w: 3 } }, 'one').every(p => p.w === 12))
  assert.ok(lay(IDS, {}, 'two').every(p => p.w === 12 || p.w === 6))
})

test('working it out is quick enough to follow a drag', () => {
  const t = performance.now(), layout = createLayout(CARDS.map(c => sized(c, undefined, 'full')))
  for (const id of IDS) landings(IDS, id, layout, 1200)
  assert.ok(performance.now() - t < 1500, `${Math.round(performance.now() - t)} ms for every card`)
})
