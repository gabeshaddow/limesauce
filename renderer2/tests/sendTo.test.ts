// The one "Send to" list (lib/sendTo.ts): what is offered for which file, and that the file is handed
// over before the other page opens. Run: node --test tests/sendTo.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { destsFor, MUSIC_TAB_EVENT, MUSIC_TAB_KEY, resolvePath, SEND_DESTS, sendMedia, type SendItem } from '../src/lib/sendTo.ts'
import { onFileSent, takeSentFile } from '../src/lib/sendFile.ts'
import { takeSong } from '../src/lib/lyricStudio.ts'
import { takeShrinkInbox } from '../src/lib/shrink.ts'
import { takePendingUpscales } from '../src/lib/upscaleAction.ts'
import { OPEN_PAGE_EVENT } from '../src/lib/kits.ts'
import { resolveRoute } from '../src/lib/routes.ts'

const srcDir = fileURLToPath(new URL('../src/', import.meta.url))
const src = (rel: string) => fs.readFileSync(path.join(srcDir, rel), 'utf8')
const ids = (item: SendItem, exclude?: Parameters<typeof destsFor>[1]) => destsFor(item, exclude).map(d => d.id)

/** A pretend window that writes down which pages were opened, and what was waiting for them at that moment. */
function fakeWindow(cc: Record<string, unknown> = {}) {
  const w = new EventTarget() as EventTarget & { cc: unknown }
  w.cc = cc
  const saved = new Map<string, string>()
  Object.assign(globalThis, { window: w, localStorage: { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => { saved.set(k, v) }, removeItem: (k: string) => { saved.delete(k) } } })
  const pages: string[] = []
  w.addEventListener(OPEN_PAGE_EVENT, e => pages.push((e as CustomEvent).detail))
  return { w, pages, saved }
}

test('each kind of file is offered the pages that take it, and no others', () => {
  assert.deepEqual(ids({ type: 'image', file: 'C:\\a\\p.png', id: 'a_1' }), ['studio', 'easyvideo', 'editor', 'upscale', 'thumbnail', 'shrink', 'post', 'chat'])
  assert.deepEqual(ids({ type: 'video', file: 'C:\\a\\v.mp4' }), ['editor', 'clips', 'gif', 'upscale', 'thumbnail', 'shrink', 'post', 'chat'])
  assert.deepEqual(ids({ type: 'audio', file: 'C:\\a\\s.mp3' }), ['editor', 'lyrics', 'cover', 'shrink', 'chat'])
  assert.deepEqual(ids({ file: 'C:\\a\\v.MP4' }), ids({ type: 'video', file: 'C:\\a\\v.mp4' }), 'the ending decides when no type is given')
  assert.deepEqual(ids({ file: 'C:\\a\\notes.docx' }), []); assert.deepEqual(ids({}), [])
})

test('a GIF only goes to Chat, and Figgsfield needs a link or a Library id', () => {
  assert.deepEqual(ids({ type: 'image', file: 'C:\\a\\loop.gif', id: 'a_1' }), ['chat'])
  assert.ok(!ids({ type: 'image', file: 'C:\\a\\p.png' }).includes('studio'), 'a bare disk path is not enough')
  assert.ok(ids({ url: 'http://127.0.0.1:37840/output-0123456789abcdef0123.png' }).includes('studio'))
  assert.ok(!ids({ url: 'https://example.com/p.png' }).includes('studio'), 'only links from this PC')
})

test('links are read by their file name, and the page a file is on can be left out', () => {
  assert.ok(ids({ url: 'http://127.0.0.1:8188/view?filename=a.png&subfolder=x&type=output' }).includes('upscale'))
  assert.ok(ids({ url: 'http://127.0.0.1:37840/output-0123456789abcdef0123.mp4' }).includes('clips'))
  assert.deepEqual(ids({ url: 'http://127.0.0.1:8188/view?subfolder=x' }), [])
  // The cases the Clipper and the Downloader used to keep lists of their own for.
  assert.deepEqual(ids({ type: 'video', file: 'C:/x/A clip 9x16.mp4' }, ['clips']), ['editor', 'gif', 'upscale', 'thumbnail', 'shrink', 'post', 'chat'])
  assert.ok(!ids({ type: 'audio', file: 'C:\\d\\a.mp3' }).some(d => ['clips', 'gif', 'post'].includes(d)))
})

test('every place is real: its page opens, and something there takes the file', () => {
  const all: string[] = []
  const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.tsx?$/.test(e.name)) all.push(fs.readFileSync(p, 'utf8')) } }
  walk(srcDir)
  const code = all.join('\n')
  const own: Record<string, RegExp> = { studio: /setReferenceEverywhere\(r\.url\)/, shrink: /takeShrinkInbox\(\)/, upscale: /takePendingUpscales\(\)/, lyrics: /takeSong\(\)/ }
  for (const d of SEND_DESTS) {
    if (d.page) { const r = resolveRoute(d.page, []); assert.ok(!r.unknown && r.view.type !== 'home', d.page) }
    assert.match(code, own[d.id] || new RegExp(`onFileSent\\(['"]${d.id}['"]`), d.id + ' has a taker')
    assert.doesNotMatch(d.label + d.says, /[\u2013\u2014]|\p{Extended_Pictographic}/u)
  }
  assert.deepEqual(resolveRoute('studio?tab=textvideo', []).view, { type: 'studio', tab: 'textvideo' })
  assert.deepEqual(resolveRoute('tools?tool=thumbnail', []).view, { type: 'tools', tool: 'thumbnail' })
})

test('the file is waiting before the page opens', async () => {
  const { w, pages, saved } = fakeWindow()
  let waiting: string | null = null
  w.addEventListener(OPEN_PAGE_EVENT, () => { waiting = takeSentFile('editor') }, { once: true })
  assert.deepEqual(await sendMedia('editor', { file: 'C:\\a\\v.mp4' }), { ok: true, note: 'Sent to Editor.' })
  assert.equal(waiting, 'C:\\a\\v.mp4')
  assert.equal((await sendMedia('shrink', { file: 'C:\\a\\v.mp4' })).ok, true); assert.deepEqual(takeShrinkInbox(), ['C:\\a\\v.mp4'])
  assert.equal((await sendMedia('upscale', { file: 'C:\\a\\p.png', origin: 'Clips' })).ok, true); assert.deepEqual(takePendingUpscales(), [{ files: ['C:\\a\\p.png'], origin: 'Clips' }])
  assert.equal((await sendMedia('lyrics', { file: 'C:\\a\\s.mp3', song: { lyrics: 'la la', title: 'Pop' } })).ok, true); assert.deepEqual(takeSong(), { lyrics: 'la la', title: 'Pop', file: 'C:\\a\\s.mp3' })
  let tab = ''; w.addEventListener(MUSIC_TAB_EVENT, e => { tab = (e as CustomEvent).detail })
  assert.equal((await sendMedia('cover', { file: 'C:\\a\\s.mp3' })).ok, true); assert.equal(takeSentFile('cover'), 'C:\\a\\s.mp3')
  assert.equal(tab, 'songs'); assert.equal(saved.get(MUSIC_TAB_KEY), 'songs', 'the Songs tab is the one that shows')
  assert.deepEqual(pages, ['editor', 'tools?tool=shrink', 'upscale', 'lyrics', 'music'], 'each page opens once')
  const got: string[] = []; const off = onFileSent('chat', f => got.push(f))
  assert.equal((await sendMedia('chat', { file: 'C:\\a\\p.png' })).ok, true); off()
  assert.deepEqual(got, ['C:\\a\\p.png']); assert.equal(pages.length, 5, 'Chat sits beside every page, so none opens')
})

test('a link is looked up on the click; when the file is gone nothing opens and the reason is plain', async () => {
  const url = 'http://127.0.0.1:37840/output-0123456789abcdef0123.mp4'
  const asked: string[] = []
  let win = fakeWindow({ mediaPath: async (u: string) => { asked.push(u); return { ok: true, path: 'D:\\out\\v.mp4' } } })
  destsFor({ url }); assert.deepEqual(asked, [], 'drawing the menu looks nothing up')
  assert.equal((await sendMedia('gif', { url })).ok, true); assert.deepEqual(asked, [url]); assert.equal(takeSentFile('gif'), 'D:\\out\\v.mp4')
  win = fakeWindow({ mediaPath: async () => ({ ok: false, error: 'That file is not on this PC any more.' }) })
  assert.deepEqual(await sendMedia('gif', { url }), { ok: false, note: 'That file is not on this PC any more.' })
  assert.deepEqual(win.pages, []); assert.equal(takeSentFile('gif'), null)
  win = fakeWindow({}); assert.equal((await sendMedia('gif', { url })).note, 'Restart LimeSauce to send this file.'); assert.deepEqual(win.pages, [])
  win = fakeWindow({ mediaPath: async () => { throw new Error('No answer.') } }); assert.deepEqual(await sendMedia('gif', { url }), { ok: false, note: 'No answer.' })
  assert.deepEqual(await resolvePath({ url: 'file:///C:/My%20clips/a.mp4' }), { ok: true, path: 'C:\\My clips\\a.mp4' })
})

test('Figgsfield: the sent picture replaces the old reference for image and video, other pictures stay', async () => {
  const { pages } = fakeWindow({ assets: async () => ({ ok: true, url: 'data:image/png;base64,AA' }) })
  const out = await build({ stdin: { contents: "export * from './lib/sendTo'; export * from './figgsfield/core/drafts'", resolveDir: srcDir, loader: 'ts' }, bundle: true, write: false, format: 'esm', platform: 'node', absWorkingDir: path.join(srcDir, '..') })
  const m = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].contents).toString('base64'))
  for (const s of [m.usePictureInputs, m.useVideoInputs]) { s.getState().attach({ id: 'old', url: 'http://127.0.0.1:1/x.png', role: 'reference' }); s.getState().attach({ id: 'first', url: 'http://127.0.0.1:1/y.png', role: 'start_image' }) }
  assert.deepEqual(await m.sendMedia('studio', { type: 'image', file: 'C:\\a\\p.png', id: 'a_1' }), { ok: true, note: 'Sent to Figgsfield.' })
  for (const s of [m.usePictureInputs, m.useVideoInputs]) assert.deepEqual(s.getState().items.map((i: { url: string; role: string }) => [i.role, i.url]), [['start_image', 'http://127.0.0.1:1/y.png'], ['reference', 'data:image/png;base64,AA']])
  assert.deepEqual(pages, ['studio'])
})

test('one menu: no page keeps a send list of its own, and the takers never start anything', () => {
  for (const f of ['components/Clipper.tsx', 'components/Downloader.tsx', 'components/LyricVideos.tsx', 'components/RecipeReview.tsx', 'components/OldClips.tsx']) { assert.match(src(f), /<SendTo /, f); assert.doesNotMatch(src(f), /sendTargets|UpscaleButton|sendFileTo\(/, f) }
  assert.match(src('components/ResultCard.tsx'), /<SendToItems /)
  assert.match(src('components/ChatPanel.tsx'), /sentFile\.current = \(f\) => \{ onOpen\(\); void attach\(\[f\]\) \}/, 'Chat only attaches the file')
  assert.match(src('views/Post.tsx'), /kind: \/\\\.\(png\|jpe\?g\|webp\)\$\/i\.test\(f\) \? 'image' : 'clip'/, 'a sent picture is a picture')
  assert.doesNotMatch(src('components/SendTo.tsx'), /btn-accent/)
})
