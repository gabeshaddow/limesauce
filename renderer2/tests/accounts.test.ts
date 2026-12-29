// Run: node --test tests/accounts.test.ts
// Accounts in the window: the words, the totals, the history line and the rule that no number is made up.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import { MAKES, changeWords, countWord, periodWords, sourceWords, displayName, fmtAgo, fmtCount, fmtShort, handleText, signed, sparkPath, sparkPoints, stateWords, suggestedPlatforms, totalsWords, type Account, type Totals } from '../src/lib/accounts.ts'

const NOW = Date.parse('2026-12-19T12:00:00Z')
const ago = (min: number) => new Date(NOW - min * 60000).toISOString()
const src = (f: string) => fs.readFileSync(new URL('../src/' + f, import.meta.url), 'utf8')
const code = (f: string) => src(f).split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
const acc = (o: Partial<Account> = {}): Account => ({
  id: 'tiktok:sam', platform: 'tiktok', platformLabel: 'TikTok', handle: 'sam', label: '', name: '', url: 'https://www.tiktok.com/@sam', word: 'followers', viewsWord: 'views',
  followers: 1200, views: null, likes: null, posts: null, precision: 'exact', source: 'public page', lastSuccessAt: ago(30), attemptedAt: ago(30), nextAt: null,
  status: 'fine', error: null, stale: false, change: { day: null, week: null, month: null }, readings: 1, spark: [], pausedUntil: null, avatarFile: '', busy: false, hasKey: false, ...o,
})

test('numbers and times in plain form', () => {
  assert.equal(fmtCount(162951072), '162,951,072'); assert.equal(fmtCount(0), '0'); assert.equal(fmtCount(null), ''); assert.equal(fmtCount(undefined), '')
  assert.equal(fmtShort(9999), '9,999'); assert.equal(fmtShort(12400), '12.4K'); assert.equal(fmtShort(3190000), '3.1M'); assert.equal(fmtShort(531000000), '531M'); assert.equal(fmtShort(null), '')
  assert.equal(signed(4), '+4'); assert.equal(signed(-1200), '-1,200'); assert.equal(signed(0), '+0')
  assert.equal(fmtAgo(ago(0), NOW), 'just now'); assert.equal(fmtAgo(ago(12), NOW), '12 min ago'); assert.equal(fmtAgo(ago(180), NOW), '3 h ago'); assert.equal(fmtAgo(ago(30 * 60), NOW), 'yesterday')
  assert.equal(fmtAgo(null, NOW), 'never'); assert.equal(fmtAgo('not a date', NOW), 'never')
})

test('every state has plain words, and says where a number came from', () => {
  assert.deepEqual(stateWords(acc(), NOW), { label: 'Fine', tone: 'ok', detail: 'Read 30 min ago from the public page.' })
  assert.match(stateWords(acc({ source: 'official API' }), NOW).detail, /official API/)
  assert.equal(stateWords(acc({ busy: true }), NOW).label, 'Checking now')
  const key = stateWords(acc({ status: 'needs_key', followers: null, error: 'X needs your own X API bearer token before it can be read.' }), NOW)
  assert.deepEqual([key.label, key.tone], ['Needs your key', 'warn']); assert.match(key.detail, /needs your own/)
  const slow = stateWords(acc({ status: 'rate_limited', pausedUntil: new Date(NOW + 3600000).toISOString() }), NOW)
  assert.equal(slow.label, 'Asked to slow down'); assert.match(slow.detail, /checked again after/)
  const bad = stateWords(acc({ status: 'could_not_read', error: 'TikTok could not be reached (network error).' }), NOW)
  assert.deepEqual([bad.label, bad.tone], ['Could not read', 'bad']); assert.match(bad.detail, /last good read/)
  assert.doesNotMatch(stateWords(acc({ status: 'could_not_read', followers: null, error: 'x' }), NOW).detail, /last good read/, 'no number, so nothing is said about one')
  assert.equal(stateWords(acc({ status: 'waiting', followers: null, lastSuccessAt: null }), NOW).label, 'Not read yet')
  assert.equal(stateWords(acc({ stale: true, lastSuccessAt: ago(60 * 50) }), NOW).label, 'Old number')
})

test('never invent a number: with no reading every helper says so instead of showing a count', () => {
  const none: Totals = { accounts: 3, read: 0, followers: null, weekDelta: null, weekFrom: 0, oldestReadAt: null }
  assert.deepEqual(totalsWords(none), { value: '', label: '', note: '3 accounts, none read yet' })
  assert.deepEqual(totalsWords({ ...none, accounts: 0 }), { value: '', label: '', note: '' })
  assert.equal(changeWords(null, 7), ''); assert.equal(changeWords(undefined, 30), '')
  assert.equal(sparkPoints([], 100, 30), null)
  assert.equal(sparkPoints([{ at: ago(10), followers: 5 }], 100, 30), null, 'one reading draws no line')
  assert.equal(sparkPoints([{ at: 'bad', followers: 5 }, { at: ago(1), followers: 6 }], 100, 30), null, 'a reading with no real time is not a point')
  assert.equal(sparkPoints([{ at: ago(9), followers: 5.5 }, { at: ago(1), followers: 6 }], 100, 30), null)
  // No screen falls back to a zero or a sample when the count is missing.
  for (const f of ['components/AccountsPanel.tsx', 'components/HomeAccounts.tsx', 'components/AddAccount.tsx', 'components/WelcomeOverlay.tsx', 'components/AccountBits.tsx', 'lib/accounts.ts']) {
    const text = code(f)
    assert.doesNotMatch(text, /followers\s*(\?\?|\|\|)\s*\d/, f + ' falls back to a number')
    assert.doesNotMatch(text, /Math\.random|faker|sampleAccounts|placeholderCount/i, f)
    assert.doesNotMatch(text, /[\u2014\u2013]/, f + ' has a long dash')
    assert.doesNotMatch(text, /(localStorage|sessionStorage)[^\n]*(typedKey|token|\bkey\b(?!down))/, f + ' keeps a key in the page')
  }
  assert.match(code('components/AccountsPanel.tsx'), /account\.followers != null \?/)
  assert.match(code('components/HomeAccounts.tsx'), /a\.followers != null/)
})

test('totals count only accounts that were read and say how many', () => {
  assert.deepEqual(totalsWords({ accounts: 2, read: 2, followers: 1500, weekDelta: 30, weekFrom: 2, oldestReadAt: ago(5) }), { value: '1,500', label: 'followers and subscribers across 2 accounts', note: '+30 this week' })
  assert.deepEqual(totalsWords({ accounts: 5, read: 2, followers: 1500, weekDelta: -4, weekFrom: 1, oldestReadAt: ago(5) }), { value: '1,500', label: 'followers and subscribers from 2 of 5 accounts', note: '-4 this week (1 of 2 with a week of history)' })
  assert.equal(totalsWords({ accounts: 1, read: 1, followers: 0, weekDelta: null, weekFrom: 0, oldestReadAt: ago(5) }).value, '0', 'a real zero is shown')
  assert.equal(totalsWords({ accounts: 1, read: 1, followers: 7, weekDelta: null, weekFrom: 0, oldestReadAt: ago(5) }).note, '')
})

test('the change line names a real period or the real date it started from', () => {
  assert.equal(changeWords({ delta: 12, since: '2026-12-12T12:00:00Z', full: true }, 7), '+12 in 7 days')
  assert.equal(changeWords({ delta: -3, since: '2026-12-18T12:00:00Z', full: true }, 1), '-3 in a day')
  assert.match(changeWords({ delta: 12, since: '2026-12-17T12:00:00Z', full: false }, 7, NOW), /^\+12 since Dec 1[67]$/)
  assert.match(changeWords({ delta: 0, since: ago(5), full: false }, 7, NOW), /^\+0 since \d{1,2}:\d\d [AP]M$/, 'a history of minutes names the time, not a week')
})

test('the history line: at least two real readings, x by real time, y inside the box', () => {
  const pts = sparkPoints([{ at: '2026-12-01T00:00:00Z', followers: 100 }, { at: '2026-12-02T00:00:00Z', followers: 150 }, { at: '2026-12-11T00:00:00Z', followers: 200 }], 106, 36, 3)!
  assert.equal(pts.length, 3)
  assert.deepEqual([pts[0].x, pts[2].x], [3, 103]); assert.equal(pts[1].x, 13, 'one day out of ten is a tenth of the way')
  assert.deepEqual([pts[0].y, pts[1].y, pts[2].y], [33, 18, 3], 'higher counts sit higher')
  assert.equal(sparkPath(pts), 'M3.0 33.0 L13.0 18.0 L103.0 3.0')
  const flat = sparkPoints([{ at: ago(60), followers: 5 }, { at: ago(1), followers: 5 }], 100, 30)!
  assert.deepEqual(flat.map(p => p.y), [15, 15], 'no change is a level line, not a spike')
  const chart = code('components/AccountBits.tsx')
  assert.match(chart, /if \(!pts\) return null/); assert.match(chart, /role="img" aria-label=\{summary\}/)
  assert.match(code('components/AccountsPanel.tsx'), /account\.readings >= 2 \? <Sparkline/)
})

test('names and handles', () => {
  assert.equal(displayName(acc({ label: 'Brand page', name: 'Sam' })), 'Brand page'); assert.equal(displayName(acc({ name: 'Sam' })), 'Sam'); assert.equal(displayName(acc()), '@sam')
  assert.equal(handleText(acc()), '@sam'); assert.equal(handleText(acc({ platform: 'linkedin', handle: '1035' })), 'Page 1035'); assert.equal(handleText(acc({ platform: 'bluesky', handle: 'sam.bsky.social' })), 'sam.bsky.social')
})

test('Welcome asks what you make and where you post before it offers any account', () => {
  assert.deepEqual(MAKES.map(m => m.id), ['clips', 'lyrics', 'music', 'images', 'video'])
  assert.deepEqual(suggestedPlatforms(['clips']).slice(0, 3), ['youtube', 'tiktok', 'instagram'])
  assert.deepEqual(suggestedPlatforms(['images']).slice(0, 3), ['instagram', 'x', 'pinterest'])
  assert.equal(suggestedPlatforms([]).length, 9); assert.equal(new Set(suggestedPlatforms(['music', 'images'])).size, 9, 'all nine stay pickable')
  const w = code('components/WelcomeOverlay.tsx')
  assert.match(w, /<AddAccount platforms=\{ordered\}/, 'every platform is there, the likely ones first, and more than one account can be added')
  for (const skip of ['data-welcome-skip-all', 'data-welcome-next', 'Skip this part', 'Skip setup']) assert.ok(w.includes(skip), skip)
  // The one Add account flow: its key field is the user own key, sent on and cleared, never stored in the page.
  const add = code('components/AddAccount.tsx')
  assert.match(add, /const typedKey = key\r?\n\s+setKey\(''\)/)
  assert.match(add, /<p className="text-body text-dim" data-reads>\{p\.reads\}<\/p>/)
  // Reachable from Home and Settings with no restart: both open the same host.
  assert.match(code('components/HomeAccounts.tsx'), /openAccounts\(\{ add: true \}\)/)
  assert.match(code('components/SettingsSheet.tsx'), /openAccounts\(\{ add: true \}\)/)
  assert.match(code('App.tsx'), /<AccountsHost \/>/)
})

test('the window follows pushes and never polls for accounts', () => {
  const lib = code('lib/accounts.ts')
  assert.match(lib, /onAccountsChanged\?\.\(s => take\(s\)\)/)
  for (const f of ['lib/accounts.ts', 'components/AccountsPanel.tsx', 'components/HomeAccounts.tsx', 'components/AddAccount.tsx']) assert.doesNotMatch(code(f), /setInterval/, f)
})

test('a number the platform rounded is called rounded everywhere it shows', () => {
  const yt = acc({ platform: 'youtube', platformLabel: 'YouTube', word: 'subscribers', followers: 2690000, precision: 'rounded' })
  assert.equal(countWord(yt), 'subscribers, rounded')
  assert.equal(countWord(acc()), 'followers')
  assert.match(stateWords(yt, NOW).detail, /YouTube rounds this number\.$/)
  assert.equal(sourceWords('public API'), 'public API'); assert.equal(sourceWords('Studio IQ snapshot'), 'saved history'); assert.equal(sourceWords(null), 'public page')
  const t = (rounded: number, read = 3) => totalsWords({ accounts: 3, read, rounded, followers: 5000, weekDelta: null, weekFrom: 0, oldestReadAt: ago(5) }).label
  assert.equal(t(0), 'followers and subscribers across 3 accounts')
  assert.equal(t(1), 'followers and subscribers across 3 accounts, 1 rounded by the platform')
  assert.equal(t(3), 'followers and subscribers across 3 accounts, all rounded by the platform')
  assert.equal(t(1, 1), 'followers and subscribers from 1 of 3 accounts, rounded by the platform')
  // The Home tile, the Welcome list and the panel row all use the same word.
  assert.match(code('components/HomeAccounts.tsx'), /countWord\(a\)/)
  assert.match(code('components/WelcomeOverlay.tsx'), /countWord\(a\)/)
  assert.match(code('components/AccountsPanel.tsx'), /', rounded'/)
})

test('Day, Week and Month: a real period, the real date across a gap, or nothing', () => {
  const latest = '2026-12-19T12:00:00Z'
  assert.equal(periodWords({ delta: 12, since: '2026-12-12T12:00:00Z', full: true }, 7, latest, NOW), '+12 in 7 days')
  // The nearest older reading is from September: say so, do not call it a week.
  assert.equal(periodWords({ delta: 300, since: '2026-09-01T12:00:00Z', full: false }, 7, latest, NOW), '+300 since Sep 1')
  // Two readings minutes apart: not a day, a week or a month of history.
  for (const days of [1, 7, 30]) assert.equal(periodWords({ delta: 0, since: ago(5), full: false }, days, latest, NOW), '')
  assert.equal(periodWords(null, 7, latest, NOW), '')
})

test('the Accounts panel: the Add form and the list share one scroll area, and Undo stays in view', () => {
  const p = code('components/AccountsPanel.tsx')
  const scroll = p.indexOf('data-accounts-scroll'), add = p.indexOf('data-add-section'), list = p.indexOf('data-account-list'), undo = p.indexOf('data-undo')
  assert.ok(scroll > 0 && add > scroll && list > add, 'the form and the list are inside the scroll area')
  assert.ok(undo > 0 && undo < scroll, 'the Undo bar is above it, so it shows wherever the list is scrolled')
  assert.equal((p.match(/overflow-y-auto/g) || []).length, 1, 'one scroll area, not one inside another')
})

test('Welcome copy: the promo line reads once, and a key-only account says where the key goes', () => {
  const w = code('components/WelcomeOverlay.tsx')
  assert.doesNotMatch(w, /promoOff\(livePromo\)\} off/, '"$15 off off Pro"')
  assert.match(code('components/AddAccount.tsx'), /open Accounts and choose Add your key/)
})
