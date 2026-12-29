import test from 'node:test'
import assert from 'node:assert'
import { XPORT_CARDS, cardAction, showPromo, fmtPrice, promoOff, XPORT_DISCLOSURE } from '../src/lib/xport.ts'

const card = (id: string) => XPORT_CARDS.find(c => c.id === id)!
const none = { installed: false, running: false }

test('free cards open inside LimeSauce: the Xport engine when it lets us in, else the free tool on xportstudio.com', () => {
  for (const c of XPORT_CARDS.filter(x => x.tier === 'free')) {
    assert.ok(c.web, c.id + ' has a freetools page')
    const a = cardAction(c, none)
    assert.equal(a.kind, 'open-web'); assert.equal(a.upsell, false)
  }
  const up = cardAction(card('stems'), { installed: true, running: true })
  assert.equal(up.kind, 'run-xport'); assert.equal(up.upsell, false)
  assert.equal(cardAction(card('master'), { installed: true, running: true }).kind, 'open-web')
  assert.equal(cardAction(card('stems'), { installed: true, running: true, locked: true }).kind, 'open-web')
})

test('pro cards: licensed users get no upsell', () => {
  assert.equal(cardAction(card('voice'), none).upsell, true)
  const lic = cardAction(card('voice'), { installed: true, running: true, licensed: true })
  assert.equal(lic.upsell, false); assert.equal(lic.label, 'Open in Xport Studio')
  assert.equal(cardAction(card('voice'), none).label, 'Get it on xportstudio.com')
  assert.deepEqual(XPORT_CARDS.filter(c => c.tier === 'pro').map(c => c.id), ['voice', 'train'])
})

test('promo wording: dollars off or percent off', () => {
  assert.equal(promoOff({ code: 'A', percent: null, amountOff: 15, expires: null, checkoutUrl: null }), '$15 off')
  assert.equal(promoOff({ code: 'A', percent: 20, expires: null, checkoutUrl: null }), '20% off')
})

test('promo shows only when filled in, unlicensed and not dismissed', () => {
  const p = { promo: { code: 'X', percent: 10, expires: null, checkoutUrl: null }, prices: null, downloadUrl: '', source: 'local' as const }
  assert.equal(showPromo(p, none, []), true)
  assert.equal(showPromo({ ...p, promo: null }, none, []), false)
  assert.equal(showPromo(p, { ...none, licensed: true }, []), false)
  assert.equal(showPromo(p, none, ['promo']), false)
})

test('copy rules: prices and disclosure', () => {
  assert.equal(fmtPrice(79), '$79'); assert.equal(fmtPrice(0), 'Free'); assert.equal(fmtPrice(undefined), '')
  assert.ok(!/—/.test(XPORT_DISCLOSURE + XPORT_CARDS.map(c => c.title + c.line).join('')))
})
