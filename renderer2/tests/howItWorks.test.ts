// Projects and People explain themselves in pictures and a few true words. Run: node --test tests/howItWorks.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import * as H from '../src/lib/howItWorks.ts'
import { KIND_CHOICES, KIND_NAME_HINT, STEPS } from '../src/lib/projects.ts'
import { KIND_WORDS, motionLine, plainError, readColors, withMotion } from '../src/lib/kits.ts'

const require = createRequire(import.meta.url)
const { KINDS, RECIPE_FOR } = require('../../projects-core.cjs')
const kitsCore = require('../../kits-core.cjs')
const at = (rel: string) => new URL('../../' + rel, import.meta.url)
const read = (rel: string) => fs.readFileSync(at(rel), 'utf8').replace(/\r\n/g, '\n')
const src = (rel: string) => read('renderer2/src/' + rel)
const words = (...s: string[]) => s.join(' ').split(/\s+/).filter(w => /\w/.test(w)).length

test('an empty page is at most about 60 words', () => {
  const two = H.PROJECT_OR_PERSON
  const projects = words('Projects', H.PROJECT_LINE, 'Show me an example', 'What are you making?', ...KIND_CHOICES.map(k => k[1]), 'Example pictures, made with LimeSauce.', ...H.PROJECT_STRIP, two.person, two.personGo)
  const p = H.EXAMPLE_PERSON
  const people = words('People', H.PERSON_LINE, 'Example', p.name, 'Singer', p.voice, p.about, 'Who is it for? A singer, a client or a channel. New person', 'Then you can', ...H.PERSON_CAN.map(c => c.say), two.project, two.projectGo)
  assert.ok(projects <= 60, 'Projects: ' + projects)
  assert.ok(people <= 62, 'People: ' + people)
  for (const s of H.PROJECT_STRIP) assert.ok(words(s) <= 6, s)
})

test('examples are marked, save nothing, and use only files that ship with LimeSauce', () => {
  const card = src('components/HowItWorks.tsx')
  assert.match(card, />Example<\/span>/); assert.match(card, />Example<\/Pill>/); assert.match(card, />Example pictures, made with LimeSauce\.</)
  assert.match(card, /<PersonCard example /)
  assert.doesNotMatch(card, /projectsApi|kitsApi|localStorage|fetch\(/, 'it saves nothing')
  const starters = JSON.parse(read('config/prompt-starters.json')).starters
  for (const [name, p] of Object.entries(H.EXAMPLE_PICTURES)) {
    const file = p.from === 'lyric' ? 'config/lyric-previews/' + p.id + '.mp4' : 'config/starter-previews/' + starters.find((s: { id: string }) => s.id === p.id)?.preview
    assert.ok(fs.existsSync(at(file)), name + ': ' + file)
  }
  assert.match(starters.find((s: { id: string }) => s.id === H.EXAMPLE_PICTURES.person.id).previewModel, /made-up person/, 'the face on the example card is nobody real')
})

test('a picture that is not there is left out, so its card shows an icon', () => {
  assert.deepEqual(H.pickPictures(null, undefined), {})
  assert.deepEqual(H.pickPictures([{ id: 'product-hero', preview: { path: 'C:/a.jpg' } }, { id: 'photo-to-life' }], [{ id: 'record', preview: 'C:/r.mp4' }, { id: 'neon', preview: null }]), { album: 'C:/r.mp4', client: 'C:/a.jpg' })
})

test('each choice is a real kind with a name hint, and only Make creates', () => {
  for (const [id] of KIND_CHOICES) { assert.ok(KINDS.includes(id), id); assert.ok(KIND_NAME_HINT[id], id); assert.ok(id in H.EXAMPLE_PICTURES, id) }
  assert.deepEqual(KIND_WORDS.map(k => k[0]).sort(), [...kitsCore.KINDS].sort())
  assert.equal(RECIPE_FOR.song, 'release-song', 'Make the videos on a song starts Release a song')
  const v = src('views/Projects.tsx')
  assert.match(v, /placeholder=\{`Like \$\{KIND_NAME_HINT\[kind\]/, 'a placeholder, never a value')
  assert.equal(v.split('projectsApi.create(').length, 2)
  assert.equal(src('views/Kits.tsx').split('kitsApi.create(').length, 2)
})

test('both pages say when you want the other one, and offer an example', () => {
  for (const [f, say] of [['views/Projects.tsx', 'personGo'], ['views/Kits.tsx', 'projectGo']]) {
    assert.match(src(f), new RegExp('PROJECT_OR_PERSON\\.' + say), f)
    assert.match(src(f), /<ShowExample of=/, f)
  }
  assert.equal(STEPS.length, 3)
})

test('closing a window gives the focus back to the button that opened it', () => {
  assert.match(src('components/HowItWorks.tsx'), /<DialogTrigger asChild><button /, 'without a trigger the focus is lost on close')
  assert.match(src('views/Projects.tsx'), /from\.current\.focus\(\)/)
  assert.match(src('views/Kits.tsx'), /button\.current\?\.focus\(\)/)
})

test('"Then you can" is true: face, voice and story reach a tool', () => {
  assert.deepEqual(H.PERSON_CAN.map(c => c.id), ['face', 'voice', 'story'])
  for (const f of ['views/CreativeStudio.tsx', 'views/ShotLibrary.tsx', 'views/Post.tsx', 'components/ScriptLibrary.tsx', 'components/RecipeLauncher.tsx']) assert.match(src(f), /<KitPicker /, f)
  assert.match(src('views/CreativeStudio.tsx'), /k\.files\.faces\[0\]/)
  assert.match(read('kits-core.cjs'), /character-reel'\) Object\.assign\(o, \{[^}]*voice: ok\(k\.voice && k\.voice\.kokoro\)/)
  const { kitText } = require('../../script-library.cjs')
  const kit = { ...kitsCore.blankKit({ id: 'x', name: 'X' }), motionNote: 'MOTION', backstory: 'STORY', voice: { tone: 'TONE', kokoro: 'K' }, brand: { colors: [{ hex: '#ABCDEF' }], fonts: ['FONT'], logo: 'LOGO' } }
  const text = kitText(kit)
  assert.match(text, /TONE/); assert.match(text, /STORY/)
  assert.doesNotMatch(text, /MOTION|ABCDEF|FONT|LOGO/, 'scripts and picture prompts do not read these')
})

test('the Colours and Style tiles say what uses them, and what is only kept', async () => {
  const kits = src('views/Kits.tsx'), tile = (id: string) => new RegExp("id: '" + id + "'.*use: '([^']*)'").exec(kits)![1]
  assert.match(tile('colors'), /Thumbnail maker can use the colours\. Fonts and the logo are only kept/)
  assert.match(tile('style'), /Figgsfield and talking videos read how to move\. Pictures and videos are only kept/)
  // Colours: the picker is there and the thumbnail that is drawn has the saved colour in it.
  assert.match(src('components/ThumbnailMaker.tsx'), /<KitPicker page="thumbnail" onPick=\{setWho\}/); assert.match(src('components/ThumbnailMaker.tsx'), /colors: who\.brand\.colors/)
  assert.deepEqual(require('../../thumb-maker.cjs').theirAccents([{ hex: '#F3E6C8' }], null), ['#F3E6C8'])
  // Style: the note is in the video prompt and in the talking video prompt, and never in the picture prompt.
  const studio = src('views/CreativeStudio.tsx')
  assert.match(studio, /withMotion\(video\.text, line, moves\)/); assert.doesNotMatch(studio, /useImagePrompt/)
  assert.match(withMotion('A singer walks', motionLine('Slow camera')), /Slow camera/)
  assert.match(require('../../character-reel.cjs').talkPrompt('X', 'Slow camera'), /Slow camera/)
  // Only kept: nothing outside the card and the store reads the fonts, the logo or the style pictures.
  for (const f of ['src/views/CreativeStudio.tsx', 'src/components/ThumbnailMaker.tsx', 'src/components/RecipeLauncher.tsx']) assert.doesNotMatch(read('renderer2/' + f), /styleRefs|brand\.fonts|files\.logo/, f)
  for (const f of ['thumb-maker.cjs', 'recipes-character.cjs', 'shot-library.cjs', 'script-library.cjs']) assert.doesNotMatch(read(f), /styleRefs|brand\.fonts|brand\.logo|files\.logo/, f)
})

test('saving a card keeps what was noted about a colour, and a word that is no colour is named, not dropped', () => {
  const had = [{ hex: '#F3E6C8', use: 'background', note: 'from the logo' }]
  assert.deepEqual(readColors('#f3e6c8, 1B1B1B', had), { bad: '', colors: [had[0], { hex: '#1B1B1B' }] })
  assert.equal(readColors('#F3E6C8, red', had).bad, 'red')
  assert.deepEqual(readColors(''), { bad: '', colors: [] })
  assert.match(src('views/Kits.tsx'), /if \(bad\) \{.*return false \}/)
})

test('taking a photo off a card only takes it off the list: the file stays', () => {
  const os = require('node:os'), path = require('node:path')
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'people-'))
  try {
    const store = kitsCore.createKits({ dataDir, agentArea: 'x' })
    const id = store.create({ name: 'Test' }).kit.id
    const photo = path.join(dataDir, 'a.png'); fs.writeFileSync(photo, 'x')
    const kit = store.addFile(id, 'face', photo).kit, file = kit.files.faces[0]
    // The same sum the page does (views/Kits.tsx takeOff).
    assert.match(src('views/Kits.tsx'), /removeFile\(kit\.id, file\.slice\(kit\.folder\.length \+ 1\)\)/)
    assert.equal(store.removeFile(id, file.slice(kit.folder.length + 1)).kit.files.faces.length, 0)
    assert.ok(fs.existsSync(file))
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }) }
})

test('a page that could not load has a way back and another try', () => {
  assert.match(src('views/Projects.tsx'), /<LoadFailed /); assert.match(src('views/Kits.tsx'), /<LoadFailed /)
  assert.match(src('views/Projects.tsx'), /<ProjectPage key=\{openId\}/, 'opening another project never shows the last one')
})

test('a second press on Start does not start it twice', () => {
  assert.match(src('components/RecipeLauncher.tsx'), /if \(!r\.ok\) \{ setBusy\(false\)/)
  assert.equal(src('components/RecipeLauncher.tsx').split('setBusy(false)').length, 2, 'only a failed start frees the button')
})

test('the screen says person, never kit', () => {
  assert.equal(plainError('Give the kit a name.'), 'Give the person a name.')
  assert.equal(plainError('Kits are not set up.'), 'People are not set up.')
  assert.equal(plainError("ENOENT: 'C:\\data\\kits\\mango-moon\\kit.json'"), "ENOENT: 'C:\\data\\kits\\mango-moon\\kit.json'", 'a path stays a real path')
  // keep(...) writes the TODO marks inside a saved file; the page never shows them.
  for (const f of ['views/Kits.tsx', 'views/Projects.tsx', 'views/Post.tsx', 'views/ShotLibrary.tsx', 'views/CreativeStudio.tsx', 'components/HowItWorks.tsx', 'components/KitPicker.tsx', 'components/RecipeLauncher.tsx', 'components/ScriptLibrary.tsx', 'components/TaskNavigation.tsx']) {
    const code = src(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '').replace(/keep\([^)]*\)/g, '')
    assert.doesNotMatch(code, />[^<>{}=;]*\b[Kk]its?\b[^<>{}=;]*<|['"`](?:[^'"`\n]* )?[Kk]its? [^'"`\n]*['"`]/, f)
  }
})
