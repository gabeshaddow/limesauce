// Cards of the chat that open a page: once each, never again after a restart, and with the words the panel shows.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { cardsToOpen, type ChatItem, type ChatTool } from '../src/lib/chatModel.ts'

const card = (id: string, over: Partial<ChatTool> = {}): ChatTool => ({ id, name: 'make_video', label: 'Make a video', status: 'running', step: '', summary: '', error: '', files: [], lines: [], page: 'higgsfield', open: { kind: 'video' }, ask: null, ...over })
const chat = (...tools: ChatTool[]): { items: ChatItem[] } => ({ items: [{ id: 'a', role: 'assistant', text: '', tools, at: 1 }] })

test('a card opens its page once, when its work is accepted, and not again when it ends', () => {
  const seen = cardsToOpen(chat(), null).seen
  const r = cardsToOpen(chat(card('t1', { status: 'waiting' })), seen); assert.deepEqual(r.open.map(t => t.id), ['t1'])
  for (const status of ['running', 'done'] as const) assert.deepEqual(cardsToOpen(chat(card('t1', { status })), r.seen).open, [])
  for (const status of ['stopped', 'error', 'refused', 'ask'] as const) assert.deepEqual(cardsToOpen(chat(card('t2', { status })), seen).open, [])
})

test('one answer opens Figgsfield once: a second video that starts later does not pull the owner back', () => {
  const start = cardsToOpen(chat(), null).seen
  let r = cardsToOpen(chat(card('t1'), card('t2', { status: 'waiting' })), start); assert.deepEqual(r.open.map(t => t.id), ['t1'])
  r = cardsToOpen(chat(card('t1', { status: 'done' }), card('t2')), r.seen); assert.deepEqual(r.open, [])
  // The second is accepted a moment after the first.
  r = cardsToOpen(chat(card('t1')), start); assert.deepEqual(cardsToOpen(chat(card('t1'), card('t2')), r.seen).open, [])
  // Filling the page in still happens, and the next answer opens it again.
  const fill = card('t3', { name: 'set_up_create', status: 'done', open: { kind: 'video', setup: { kind: 'video', model: 'm' } } })
  assert.deepEqual(cardsToOpen(chat(card('t1'), fill), r.seen).open.map(t => t.id), ['t3'])
  const again = { items: [...chat(card('t1')).items, { id: 'b', role: 'assistant' as const, text: '', tools: [card('t4')], at: 2 }] }
  assert.deepEqual(cardsToOpen(again, r.seen).open.map(t => t.id), ['t4'])
  assert.deepEqual(cardsToOpen(chat(card('t1'), card('t5')), cardsToOpen(chat(card('t1')), null).seen).open, [], 'nor after a reload')
})

test('cards from before this window are never opened, also when the chat was locked at first', () => {
  const old = chat(card('t1'), card('t2', { status: 'waiting' }), card('t3', { name: 'open_page', status: 'done', page: 'clips', open: null }))
  let r = cardsToOpen(old, null); assert.deepEqual(r.open, [])
  assert.deepEqual(cardsToOpen(chat(card('t2')), r.seen).open, [])
  r = cardsToOpen({ items: [], locked: true }, null); assert.equal(r.seen, null)
  assert.deepEqual(cardsToOpen(old, r.seen).open, [], 'unlocking shows old cards, it does not open their pages')
})

test('open_page still opens its page, and other cards with a page wait for their button', () => {
  const seen = new Set<string>()
  const r = cardsToOpen(chat(card('p', { name: 'open_page', status: 'done', page: 'clips', open: null }), card('c', { name: 'find_clips', status: 'done', page: 'clips', open: undefined })), seen)
  assert.deepEqual(r.open.map(t => t.id), ['p'])
})

test('Lyrics videos and styles open their page once, and never take the place of a picture that opens Figgsfield', () => {
  const song = card('l', { name: 'lyric_video', status: 'done', page: 'lyrics', open: { kind: 'song', file: 'C:/a.mp3' } }), styles = card('s', { name: 'get_styles', status: 'done', page: 'models?get=styles', open: null })
  const r = cardsToOpen(chat(song, styles, card('t1')), new Set<string>())
  assert.deepEqual(r.open.map(t => t.id), ['l', 's', 't1'])
  assert.deepEqual(cardsToOpen(chat(song, styles, card('t1')), r.seen).open, [])
  assert.deepEqual(cardsToOpen(chat({ ...song, status: 'running' }), new Set<string>()).open, [], 'not before it is done')
})

test('the panel sends the page settings along, has Open on a running card and says what it can do', () => {
  const src = readFileSync(new URL('../src/components/ChatPanel.tsx', import.meta.url), 'utf8')
  assert.match(src, /createSnapshot\(\)/); assert.match(src, /, create \}\)/)
  assert.match(src, /t\.status === 'done' \|\| \(live && t\.open\)/)
  assert.match(src, /first && t\.open\.setup/, 'the Open button does not fill the page in again')
  const where = src.split('\n').find(l => l.includes('data-chat-where'))!
  assert.match(where, /Goes online to \$\{model\.label\}: your messages/); assert.doesNotMatch(where, /truncate/, 'what goes online is never cut off')
  assert.match(src, /fill in the Figgsfield page, stop what is being made, find and save prompts/)
})
