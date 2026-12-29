// YouTube in three jobs and Music with one song page: every old link, search result and saved place still lands
// on the page it named, and nothing that existed is left without a way to reach it.
// Run: node --test tests/growPages.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import { CONTRACT, DESTINATIONS, sectionLabel } from '../src/lib/routeContract.ts'
import { resolveRoute, routeHash, sectionForView } from '../src/lib/routes.ts'
import { YT_JOBS, youtubeJob, youtubeRoute } from '../src/lib/youtubeJobs.ts'
import { SIQ_TABS } from '../src/lib/studioIq.ts'
import { moreOrigins } from '../src/lib/library.ts'
import { lastTook, musicTabOf, SONG_MAKERS } from '../src/lib/songMaker.ts'

const src = (rel: string) => fs.readFileSync(new URL('../src/' + rel, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const tabOf = (link: string) => { const v = resolveRoute(link, []).view as { type: string; tab?: string }; return v.type + ':' + (v.tab || '') }

test('every YouTube section belongs to exactly one of three jobs and has a name of its own', () => {
  const sections = DESTINATIONS.find(d => d.id === 'youtube')!.sections
  assert.equal(YT_JOBS.length, 3)
  const listed = YT_JOBS.flatMap(j => j.sections).filter(Boolean)
  assert.deepEqual([...listed].sort(), [...sections].sort())
  assert.equal(new Set(listed).size, listed.length)
  for (const s of sections) assert.notEqual(sectionLabel(s), s, s + ' has plain words')
  assert.equal(youtubeJob(null).id, 'next')
  assert.equal(youtubeJob('rank').id, 'doing')
})

test('old and new YouTube links open the page they name', () => {
  const want: Record<string, string> = {
    keywords: '', ideas: 'ideas', outliers: 'outliers', trends: 'trends', competitors: 'competitors', channel: 'channel', channels: 'channel',
    seo: 'seo', captions: 'captions', ranks: 'ranks', rank: 'ranks', comments: 'comments', scripts: 'scripts', coach: 'coach', tools: 'tools',
  }
  for (const [tab, open] of Object.entries(want)) for (const link of ['youtube?tab=' + tab, '#/youtube?tab=' + tab, 'studioiq?tab=' + tab, 'studioiq:' + tab]) {
    assert.equal(resolveRoute(link, []).unknown, undefined, link)
    assert.equal(tabOf(link), 'studioiq:' + open, link)
  }
  // Every page the app has can be reached, and its own link brings it back.
  for (const t of SIQ_TABS) {
    const hash = routeHash({ type: 'studioiq', tab: t.id })
    assert.equal(tabOf(hash), 'studioiq:' + (t.id === 'keywords' ? '' : t.id), hash)
  }
  for (const j of YT_JOBS) for (const s of j.sections) assert.equal(sectionForView(resolveRoute(youtubeRoute(s), []).view) || '', s)
})

test('YouTube shows pages that need no numbers at once, also when the numbers cannot be read', () => {
  const page = src('views/StudioIQ.tsx')
  assert.match(page, /const OWN_FEET: readonly SiqTab\[\] = \['scripts', 'captions', 'comments', 'coach'\]/)
  assert.match(page, /if \(!stats && !ownFeet\) return err/)
  assert.doesNotMatch(page, /Go to Overview/, 'an empty page starts the first read itself instead of sending you elsewhere')
})

test('Music links open the right tab, and a plain one keeps the tab you left', () => {
  assert.deepEqual(resolveRoute('music?tab=quick', []).view, { type: 'music', tab: 'quick' })
  for (const p of ['quick-songs', 'sound-effects', 'xport-studio']) {
    const place = (CONTRACT as unknown as { places: Record<string, { of?: string; route?: string }> }).places[p]
    assert.equal(place.of, 'music')
    assert.ok(musicTabOf((resolveRoute(place.route!, []).view as { tab?: string }).tab), p)
  }
  assert.equal(routeHash({ type: 'music', tab: 'sfx' }), '#/music?tab=sfx')
  assert.equal(musicTabOf(undefined), null)
})

test('one song page, two makers, honest times', () => {
  assert.deepEqual(SONG_MAKERS.map(m => [m.id, m.name]), [['songs', 'Best'], ['acestep', 'Quick']])
  for (const m of SONG_MAKERS) assert.ok(m.time && /Needs a \d+ GB model/.test(m.needs))
  const list = [
    { modelId: 'music-yue2', ts: 2, status: 'done', timings: { total: 194 } }, { modelId: 'music-yue2', ts: 1, timings: { total: 60 } },
    { modelId: 'music-acestep', ts: 3, status: 'error', timings: { total: 5 } }, { modelId: 'music-sfx', ts: 9, timings: { total: 7 } },
  ]
  assert.equal(lastTook(list, 'songs'), 'Your last one took 3 min 14 s.')
  assert.equal(lastTook(list, 'acestep'), null, 'a failed song or a sound effect is no song time')
  const hub = src('views/MusicHub.tsx')
  assert.match(hub, /<MusicStudio choice=\{choice\} \/>/)
  assert.match(src('components/SongMakerChoice.tsx'), /data-music-tab=\{m\.id === 'acestep' \? m\.id : undefined\}/)
})

test('changes are not lost: a kit is saved on the way back, a note asks first', () => {
  assert.match(src('views/Kits.tsx'), /const back = async \(\) => \{ if \(!changed \|\| await save\(\)\) onBack\(\) \}/)
  const mem = src('views/MemoryWorkspace.tsx')
  assert.match(mem, /if \(dirtyRef\.current && !dropChanges\) \{ setAsked\(rel\); return \}/)
  assert.match(mem, /openSeq\.current/)
})

test('every page id the chat may open goes to its own page, never to Home', () => {
  const places = Object.keys((CONTRACT as unknown as { places: Record<string, unknown> }).places)
  for (const id of places.filter(p => p !== 'home')) {
    const r = resolveRoute(id, [])
    assert.equal(r.unknown, undefined, id)
    assert.notEqual(r.view.type, 'home', id)
  }
  assert.equal(tabOf('ideas'), 'studioiq:ideas')
  assert.deepEqual(resolveRoute('quick-songs', []).view, { type: 'music', tab: 'quick' })
  assert.deepEqual(resolveRoute('history', []).view, { type: 'studio', tab: 'jobs' })
  assert.deepEqual(resolveRoute('text-to-video', []).view, { type: 'studio', tab: 'textvideo' })
})

test('Library names a source once: the second row only holds what the first does not', () => {
  assert.deepEqual(moreOrigins(['Clips', 'Music', 'Creative Studio', 'Downloads', 'Mission Control']), ['Downloads'])
})

test('the screens say YouTube, not the old inside name, and Draft replies always answers', () => {
  const root = new URL('../src/', import.meta.url)
  for (const rel of fs.readdirSync(root, { recursive: true }) as string[]) {
    if (!/\.tsx$/.test(rel)) continue
    const shown = src(rel.replace(/\\/g, '/')).split('\n').filter(l => !l.startsWith('export const plain = ') && !/^\s*(\/\/|\/?\*|\{\/\*)/.test(l)).join('\n')
    assert.doesNotMatch(shown, /(title|label|hint|source|error|placeholder)[=:] ?["'`{]+[^"'`]*Studio IQ|>[^<{]*Studio IQ/, rel)
  }
  assert.match(src('views/studio-iq/Comments.tsx'), /rjob\?\.status === 'done' && rjob\.result\?\.note/)
})
