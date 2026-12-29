import test from 'node:test'
import assert from 'node:assert/strict'
import { webLink } from '../src/lib/webLink.ts'
import { splitLinks } from '../src/lib/downloads.ts'

test('a link without https still counts; files, folders and words do not', () => {
  assert.equal(webLink('https://youtu.be/a'), 'https://youtu.be/a')
  assert.equal(webLink(' youtube.com/watch?v=1 '), 'https://youtube.com/watch?v=1')
  assert.equal(webLink('www.tiktok.com/@me/video/1'), 'https://www.tiktok.com/@me/video/1')
  assert.equal(webLink('//vimeo.com/1'), 'https://vimeo.com/1')
  for (const bad of ['song.mp3', 'my video.mp4', 'C:\\v\\a.mp4', 'C:/v/a.mp4', 'file:///c:/x', 'mailto:me@a.com', 'me@a.com', 'hello', 'a folder', '', '--exec', 'javascript:alert(1)', '..\\x.com']) assert.equal(webLink(bad), null, bad)
  assert.deepEqual(splitLinks('youtu.be/a\nhttps://youtu.be/a clip.mp4').links, ['https://youtu.be/a'], 'the same link is kept once')
})
