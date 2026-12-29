// One primary (lime) action per screen, repeated card buttons too.
// A button repeated on every card, row or job is a plain button; the screen keeps one lime action.
// Run: node --test tests/onePrimary.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import path from 'node:path'

const root = new URL('../src/', import.meta.url)
const src = (rel: string) => fs.readFileSync(new URL(rel, root), 'utf8').replace(/\r\n/g, '\n')
const lime = /btn-accent|variant="primary"/
/** The opening tag of the first <button> (or <Button>, <a>) whose text or attributes contain `marker`. */
function tagWith(text: string, marker: string): string {
  const at = text.indexOf(marker)
  assert.ok(at >= 0, `found "${marker}"`)
  const start = Math.max(text.lastIndexOf('<button', at), text.lastIndexOf('<Button', at), text.lastIndexOf('<a ', at))
  assert.ok(start >= 0, `"${marker}" sits in a button`)
  return text.slice(start, at + marker.length)
}
const plain = (file: string, marker: string) => assert.doesNotMatch(tagWith(src(file), marker), lime, `${file}: "${marker}" is a plain button`)
const primary = (file: string, marker: string) => assert.match(tagWith(src(file), marker), lime, `${file}: "${marker}" stays the lime action`)

test('Figgsfield Effects: "Use" on every card is plain, "Get more effects" is the one lime button', () => {
  plain('views/StudioEffects.tsx', 'onClick={() => onUse(preset)}')
  primary('views/StudioEffects.tsx', 'data-get-effects-open')
})

test('Control Activity: "Retry from this step" on every stopped job is plain', () => {
  plain('components/ActivityList.tsx', 'jobsApi.retry(job.id, step.name)')
})

test('Health: "Fix it for me" is the one lime button, Update is plain', () => {
  primary('components/HealthChecklist.tsx', 'data-fix-all')
  plain('components/UpdatesUsage.tsx', 'onClick={() => void updateYt()}')
})

test('Health says "Checking..." once while it loads: the button keeps its own name', () => {
  const t = src('components/HealthChecklist.tsx')
  const btn = tagWith(t, 'aria-label="Run the health check again"') + t.slice(t.indexOf('aria-label="Run the health check again"')).split('</button>')[0]
  assert.doesNotMatch(btn, /Checking/, 'the Check again button does not say Checking')
  assert.match(btn, /Check again/)
  assert.match(t, /!h \? 'Checking…'/, 'the status line still says Checking while nothing is back')
})

test('Text to video opens on the easy page, and the full FreeVideo is one named button away', () => {
  assert.match(src('views/FreeVideo.tsx'), /return <EasyVideo /)
  assert.match(src('components/EasyVideo.tsx'), />Make a video<|'Make a video'/)
  assert.match(src('components/EasyVideo.tsx'), />Open the full FreeVideo</)
  assert.match(src('views/FreeVideo.tsx'), />Back to the easy page</)
  primary('components/EasyVideo.tsx', 'data-easy-make')
  plain('components/EasyVideo.tsx', 'data-easy-full')
  assert.match(src('views/CreativeStudio.tsx'), /label: 'Text to video'/, 'the tab keeps its name')
})

test('buttons repeated on cards, rows and results are plain', () => {
  const cases: [string, string][] = [
    ['components/ModelsGrid.tsx', 'aria-label={`${presentation.actionLabel}: ${presentation.label}`}'],
    ['components/CivitaiBrowser.tsx', 'data-add-effect={v.id}'],
    ['components/CivitaiBrowser.tsx', 'data-civitai-download={v.id}'],
    ['components/CivitaiBrowser.tsx', 'data-civitai-confirm={v.id}'],
    ['views/ShotLibrary.tsx', 'onClick={() => use(p.prompt)}'],
    ['views/BRoll.tsx', 'data-broll-keep'],
    ['components/Clipper.tsx', 'data-clip-edit'],
    ['components/Clipper.tsx', 'data-clip-export-one'],
    ['components/TemplateGallery.tsx', 'onClick={() => onUse(t)}'],
    ['components/TemplateGallery.tsx', 'onClick={toggle}'],
    ['components/SetupCheck.tsx', 'window.location.hash = f.hash!'],
    ['components/SetupCheck.tsx', 'void cc().openExternal(f.url!)}><ExternalLink'],
    ['views/Integrations.tsx', 'onClick={onRepair}'],
    ['views/studio-iq/ChannelCards.tsx', 'onClick={check}'],
  ]
  for (const [f, m] of cases) plain(f, m)
})

test('one lime action on screens that showed two', () => {
  // Home: the calendar's Create opens the same page as the rail's Create.
  plain('design/cards/CalendarCard.tsx', 'onClick={() => onCreate(day)}')
  // Home: "Do this next" leads; the latest-work card's Open in Library is plain.
  plain('components/HomeBento.tsx', "onOpenPlace('library?tab=outputs')")
  primary('components/NowStrip.tsx', 'onClick={() => take(topOffer)}')
  // Library inspector: "Use in task" leads; Remix is plain.
  plain('views/LibraryOutputs.tsx', 'onClick={remix}')
  // YouTube: the header Refresh and More are plain, each tab's own action leads.
  plain('views/StudioIQ.tsx', "onClick={() => crawl('light', 20)}")
  plain('views/StudioIQ.tsx', 'data-youtube-more')
  plain('views/studio-iq/Keywords.tsx', 'onClick={() => inspect(cur)}')
  primary('views/studio-iq/Keywords.tsx', 'onClick={() => inspect(q)}')
  // YouTube Tools is a grid of tool cards: every tool's button is plain.
  plain('views/studio-iq/YtTools.tsx', 'Check before publishing')
  plain('views/studio-iq/SearchMock.tsx', "videoIdFrom(vid) || ''")
  plain('views/studio-iq/ToolCards.tsx', 'onClick={go}')
  // A pick or look-up button stops being lime once there is something to start.
  assert.match(tagWith(src('views/Upscaler.tsx'), 'onClick={pick}'), /files\.length \? '' : 'btn-accent'/)
  assert.match(tagWith(src('components/Downloader.tsx'), 'data-dl-lookup'), /staged\.length \? '' : 'btn-accent'/)
  assert.match(tagWith(src('components/Clipper.tsx'), 'data-clipper-pick'), /text\.trim\(\) \? '' : 'btn-accent'/, 'a typed link makes Get clips the lime one')
  assert.match(tagWith(src('components/Clipper.tsx'), 'data-clips-go'), /text\.trim\(\) \? 'btn-accent' : ''/)
  assert.match(tagWith(src('components/RemoveRegion.tsx'), 'onClick={() => void start()}'), /done \? '' : 'btn-accent'/)
  assert.match(tagWith(src('views/Editor.tsx'), 'data-testid="editor-export"'), /recovery \? '' : 'btn-accent'/)
  assert.match(tagWith(src('views/Post.tsx'), 'onClick={() => start()}'), /job \? '' : 'btn-accent'/)
  assert.match(tagWith(src('views/Projects.tsx'), 'onClick={go}'), /small \? 'btn-sm' : 'btn-accent'/)
  plain('components/EditorInspector.tsx', 'onClick={onMakeCaptions}')
  plain('components/AccountsPanel.tsx', '>Save key<')
  plain('components/AccountsPanel.tsx', 'action={<Button onClick={() => setAdding(true)}>')
})

function* tsxFiles(dir: string): Generator<string> {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) yield* tsxFiles(p)
    else if (e.name.endsWith('.tsx')) yield p
  }
}

test('no lime button is made in a list map, and a selected toggle uses the tint, not lime', () => {
  const dir = new URL('.', root).pathname.replace(/^\/([A-Za-z]:)/, '$1')
  for (const file of tsxFiles(dir)) {
    const rel = path.relative(dir, file).replace(/\\/g, '/')
    const lines = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n').split('\n')
    lines.forEach((line, i) => {
      if (/\.map\(/.test(line)) assert.doesNotMatch(line, /btn-accent/, `${rel}:${i + 1} makes a lime button for every item`)
      for (const tag of line.match(/<button\b[^>]*>/g) || []) {
        if (/aria-(pressed|checked|selected)=/.test(tag)) assert.doesNotMatch(tag, /btn-accent/, `${rel}:${i + 1} a toggle shows its state with the tint`)
      }
    })
  }
})
