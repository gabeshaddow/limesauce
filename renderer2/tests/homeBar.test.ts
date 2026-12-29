// Home bar lookup vs chat. Run: node --test tests/homeBar.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'

import { resolveRoute } from '../src/lib/routes.ts'
import { barIntent, barPage, barPlace, pictureOf, showInstantResults, LOOKUP_MAX_WORDS } from '../src/lib/homeBar.ts'

test('short noun-like text is a lookup', () => {
  for (const t of ['wan', 'h3', 'jazz club', 'fireplace loop', 'Nico Vale', 'qwen-image', 'mission control notes', ' ltx 2 video '])
    assert.equal(barIntent(t), 'lookup', t)
})

test('questions, requests and sentences are chat', () => {
  for (const t of [
    'what is pending?', 'priorities?', 'How do I loop a fireplace', 'make an image of a jazz lounge',
    'write 5 titles', 'tell me about Lofi Lounge', 'can you check comfyui', "what's next",
    'summarize my week', 'I need a thumbnail', 'please plan tomorrow', 'Love it!',
    'cozy cabin fireplace at night with snow outside', // five words: a prompt, not a search
  ]) assert.equal(barIntent(t), 'chat', t)
})

test('empty text shows nothing; the word limit is the boundary', () => {
  assert.equal(barIntent(''), 'none')
  assert.equal(barIntent('   '), 'none')
  assert.equal(barIntent(undefined), 'none')
  assert.equal(barIntent(Array(LOOKUP_MAX_WORDS).fill('jazz').join(' ')), 'lookup')
  assert.equal(barIntent(Array(LOOKUP_MAX_WORDS + 1).fill('jazz').join(' ')), 'chat')
  assert.equal(showInstantResults('wan'), true)
  assert.equal(showInstantResults('what is wan?'), false)
})

test('a plain request opens its page, with or without a chat model', () => {
  const want: Record<string, string> = {
    'make a lyric video': 'lyrics', 'Make me a lyrics video please': 'lyrics', 'cut this into clips': 'clips', 'turn my podcast into shorts': 'clips', 'clip this video': 'clips',
    'make a gif': 'tools?tool=gif', 'shrink a video': 'tools?tool=shrink', 'make this file smaller': 'tools?tool=shrink', 'download a youtube video': 'tools?tool=downloader', 'add captions to my video': 'editor', 'put subtitles on this clip': 'editor', 'make a captions file': 'youtube?tab=captions', 'make a music video': 'higgsfield',
    'edit a video': 'editor', 'make a song': 'music', 'make a picture': 'higgsfield', 'make a video': 'higgsfield', 'upscale a photo': 'upscale', 'schedule a post': 'post', 'write a script': 'youtube?tab=scripts', 'get the text of a web page': 'tools?tool=scrapling',
    'get more styles': 'models?get=styles', 'find a lora': 'models?get=styles',
  }
  for (const [t, to] of Object.entries(want)) for (const chat of [true, false]) assert.equal(barPlace(t, chat)?.to, to, t)
})

test('a question or a request with details is for the chat; without a chat model the page is offered', () => {
  for (const t of ['how do I make a lyric video', 'make a picture of a rainy city window at night', 'find my newest video and cut it into three clips for me']) { assert.equal(barPlace(t, true), null, t); assert.ok(barPlace(t, false), t) }
  for (const t of ['what is a lyric video?', 'why are my clips blurry', 'is music free', 'wan', 'lyric video', 'jazz club', '', 'tell me about clips']) { assert.equal(barPlace(t, true), null, t); assert.equal(barPlace(t, false), null, t) }
  assert.deepEqual(pictureOf('make a picture of a stone cottage'), { kind: 'image', text: 'a stone cottage' })
  assert.equal(pictureOf('make a video'), null)
})

test('the bare name of a page opens it; anything more stays a search', () => {
  for (const [t, to] of Object.entries({ lyrics: 'lyrics', 'Lyric video': 'lyrics', clips: 'clips', shorts: 'clips', 'get a style': 'models?get=styles', 'more styles': 'models?get=styles', models: 'models', settings: 'settings', 'get helpers': 'helpers', gif: 'tools?tool=gif' })) assert.equal(barPage(t)?.to, to, t)
  for (const t of ['', 'wan', 'jazz club', 'clips of my dog', 'anime style', 'lyric ideas', 'settings for wan', 'model train']) assert.equal(barPage(t), null, t)
})

test('every page the bar opens is a real one', () => {
  for (const [, to] of readFileSync(new URL('../src/lib/homeBar.ts', import.meta.url), 'utf8').matchAll(/\/, '([a-z?=/]+)', '/g)) if (!['settings', 'helpers'].includes(to)) assert.equal(resolveRoute(to, []).unknown, undefined, to)
})

test('Home: Enter opens the page or chats, and says so when no chat model is there', () => {
  const home = readFileSync(new URL('../src/views/Home.tsx', import.meta.url), 'utf8')
  assert.match(home, /if \(e\.key === 'Enter' && typed\) \{ e\.preventDefault\(\); go\(typed\)/)
  assert.match(home, /else if \(noChat\) \{ setAsked\(typed\) \} else \{ openChat\(typed\)/)
  assert.match(home, /The chat is not set up yet/); assert.match(home, /onClick=\{setupChat\}/)
  // Instant results (NEXORA notes and the model search) are gated on the lookup intent.
  assert.match(home, /\{lookup && q && !place && \(/)
})
