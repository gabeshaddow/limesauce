'use strict';
// The prompt library store: safe upgrade of an old file, tags and favourites, duplicate,
// delete with undo, import and export, fill-in names, and which past runs count as a prompt's preview.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const L = require('../prompt-library.cjs');
const { createLibraryOps, exportName, seeds } = require('../prompt-ipc.cjs');

const tmp = (name = 'plib-') => fs.mkdtempSync(path.join(os.tmpdir(), name));
const clock = (start = Date.UTC(2026, 11, 19, 10, 0, 0)) => { let t = start; return () => (t += 1000); };
const lib = (dir = tmp(), extra = {}) => L.createLibrary({ dataDir: dir, now: clock(), ...extra });

test('kindOf: image, video and music targets, everything else is text', () => {
  assert.deepEqual(['image-sdxl', 'image-flux', 'video-wan', 'VIDEO-h3', 'music', 'chat', 'yt-title', 'caption', 'agent', '', undefined].map(L.kindOf),
    ['image', 'image', 'video', 'video', 'music', 'text', 'text', 'text', 'text', 'text', 'text']);
});

test('cleanTags: trims, drops # and repeats, takes a comma list, caps the count and the length', () => {
  assert.deepEqual(L.cleanTags([' Portrait ', '#portrait', 'night  city', '', null, 7]), ['Portrait', 'night city', '7']);
  assert.deepEqual(L.cleanTags('a, b ,a,  c'), ['a', 'b', 'c']);
  assert.equal(L.cleanTags(Array.from({ length: 40 }, (_, i) => 't' + i)).length, 12);
  assert.equal(L.cleanTags(['x'.repeat(90)])[0].length, 32);
  assert.deepEqual(L.cleanTags(undefined), []);
});

test('variablesOf and fillVariables: names in order, once each; JSON braces are not names; blanks stay', () => {
  const t = 'A {subject} in {place}, {Subject} again. Return {"title": 1} and {} and {9lives}.';
  assert.deepEqual(L.variablesOf(t), ['subject', 'place']);
  assert.equal(L.fillVariables(t, { subject: 'red fox', place: '  ' }), 'A red fox in {place}, red fox again. Return {"title": 1} and {} and {9lives}.');
  assert.equal(L.fillVariables('no names', { a: 'b' }), 'no names');
  assert.deepEqual(L.variablesOf(''), []);
});

test('a version 1 file is backed up once, upgraded in place, and loses nothing', () => {
  const dir = tmp();
  const v1 = { version: 1, extra: 'kept', prompts: [
    { id: 'old-one', title: 'Old one', target: 'image-sdxl', feature: null, evaluator: null, createdAt: '2026-10-01T00:00:00.000Z', updatedAt: '2026-10-02T00:00:00.000Z', current: 2, custom: { mine: true },
      versions: [{ v: 1, text: 'first words', source: 'typed', date: '2026-10-01T00:00:00.000Z', approved: false, score: null }, { v: 2, text: 'second words', negative: 'blur', source: 'enhance', date: '2026-10-02T00:00:00.000Z', approved: true, score: 0.71, note: 'n' }] },
    { id: 'yt-title-rules', title: 'YouTube title rules (Fireplace)', target: 'yt-title', feature: 'yt-pack titles', evaluator: 'yt-title', createdAt: '2026-09-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z', current: 3,
      versions: [{ v: 1, text: 'seed', source: 'built in', date: '2026-09-01T00:00:00.000Z', approved: false, score: null }, { v: 3, text: 'approved by the owner', source: 'evolve', date: '2026-11-01T00:00:00.000Z', approved: true, score: 0.9 }] },
  ] };
  const raw = JSON.stringify(v1, null, 2);
  fs.writeFileSync(path.join(dir, L.FILE), raw);
  const a = L.createLibrary({ dataDir: dir, now: clock(), seeds: seeds() });
  const list = a.list();
  assert.equal(fs.readFileSync(path.join(dir, L.V1_BACKUP), 'utf8'), raw, 'the old file is kept byte for byte');
  const onDisk = JSON.parse(fs.readFileSync(path.join(dir, L.FILE), 'utf8'));
  assert.equal(onDisk.version, 3); assert.equal(onDisk.extra, 'kept');
  const old = a.get('old-one');
  assert.deepEqual(old.custom, { mine: true });
  assert.deepEqual([old.tags, old.favorite, old.current, old.versions.length, old.versions[1].text, old.versions[1].negative, old.versions[1].score], [[], false, 2, 2, 'second words', 'blur', 0.71]);
  assert.deepEqual(a.current('yt-title-rules'), { id: 'yt-title-rules', v: 3, text: 'approved by the owner', negative: undefined, score: 0.9 });
  assert.deepEqual(L.approvedText(dir, 'yt-title-rules'), { id: 'yt-title-rules', v: 3, text: 'approved by the owner' });
  assert.equal(list.length, 3, 'two saved prompts plus the one built-in that was missing');
  // a second start changes nothing and does not touch the backup
  fs.writeFileSync(path.join(dir, L.V1_BACKUP), 'UNTOUCHED');
  const before = fs.readFileSync(path.join(dir, L.FILE), 'utf8');
  L.createLibrary({ dataDir: dir, now: clock(), seeds: seeds() }).list();
  assert.equal(fs.readFileSync(path.join(dir, L.FILE), 'utf8'), before);
  assert.equal(fs.readFileSync(path.join(dir, L.V1_BACKUP), 'utf8'), 'UNTOUCHED');
});

test('a file that cannot be read is copied aside before anything is written, and the copy is reported', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, L.FILE), '{ "version": 1, "prompts": [ {"id": "half');
  const a = lib(dir, { seeds: seeds() });
  const st = a.status();
  assert.ok(st.unreadableCopy && fs.existsSync(st.unreadableCopy));
  assert.equal(fs.readFileSync(st.unreadableCopy, 'utf8'), '{ "version": 1, "prompts": [ {"id": "half');
  assert.equal(st.count, 2);
  // reading only (what features do) never writes: no copy, no upgrade
  const ro = tmp();
  fs.writeFileSync(path.join(ro, L.FILE), 'not json');
  assert.equal(L.approvedText(ro, 'clips-caption'), null);
  assert.deepEqual(fs.readdirSync(ro), [L.FILE]);
  const v1 = tmp();
  fs.writeFileSync(path.join(v1, L.FILE), JSON.stringify({ version: 1, prompts: [] }));
  L.approvedText(v1, 'x');
  assert.deepEqual(fs.readdirSync(v1), [L.FILE]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(v1, L.FILE), 'utf8')).version, 1);
});

test('a file from a newer app keeps its version number', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, L.FILE), JSON.stringify({ version: 5, prompts: [] }));
  const a = lib(dir); a.save({ title: 'x', text: 'hello' });
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, L.FILE), 'utf8')).version, 5);
  assert.equal(fs.existsSync(path.join(dir, L.V1_BACKUP)), false);
});

test('save with tags; update changes name, target, tags and the star; only a rename moves it up the list', () => {
  const a = lib();
  const one = a.save({ title: 'Neon street', target: 'image-sdxl', text: 'a neon street at night', tags: ['City', 'night'], favorite: true }).prompt;
  const two = a.save({ title: 'Later', text: 'later words' }).prompt;
  assert.deepEqual([one.tags, one.favorite, two.tags, two.favorite], [['City', 'night'], true, [], false]);
  assert.deepEqual(a.list().map(p => p.id), ['later', 'neon-street']);
  assert.equal(a.update('neon-street', { favorite: false, tags: 'city, rain' }).prompt.favorite, false);
  assert.deepEqual(a.get('neon-street').tags, ['city', 'rain']);
  assert.deepEqual(a.list().map(p => p.id), ['later', 'neon-street'], 'a star or a tag does not reorder');
  assert.equal(a.update('neon-street', { title: '  Neon alley ', target: 'video-wan' }).prompt.title, 'Neon alley');
  assert.deepEqual(a.list().map(p => p.id), ['neon-street', 'later']);
  assert.equal(a.get('neon-street').target, 'video-wan');
  assert.equal(a.update('neon-street', { title: '   ' }).ok, false);
  assert.equal(a.update('nope', { favorite: true }).ok, false);
  assert.equal(a.get('neon-street').versions.length, 1, 'update never adds a version');
});

test('duplicate copies the version in use into a prompt of its own that no app feature reads', () => {
  const a = lib(tmp(), { seeds: seeds() });
  a.save({ id: 'clips-caption', text: 'my own caption rules', approve: true });
  const d = a.duplicate('clips-caption');
  assert.equal(d.ok, true);
  assert.deepEqual([d.prompt.id, d.prompt.title, d.prompt.feature, d.prompt.current, d.prompt.versions.length, d.prompt.versions[0].text, d.prompt.versions[0].source],
    ['clips-hook-and-caption-prompt-copy', 'Clips hook and caption prompt copy', null, 1, 1, 'my own caption rules', 'copy']);
  assert.equal(a.duplicate('clips-caption').prompt.id, 'clips-hook-and-caption-prompt-copy-2');
  assert.equal(a.get('clips-caption').versions.length, 2, 'the original is untouched');
  assert.equal(a.duplicate('nope').ok, false);
});

test('remove hands the prompt back and restore puts it back with its whole history', () => {
  const dir = tmp(); const a = lib(dir);
  a.save({ title: 'Keep me', text: 'v1 words', tags: ['a'] }); a.save({ id: 'keep-me', text: 'v2 words', approve: true }); a.update('keep-me', { favorite: true });
  const before = a.get('keep-me');
  const r = a.remove('keep-me');
  assert.equal(r.ok, true); assert.deepEqual(r.removed, before);
  assert.equal(a.get('keep-me'), null);
  assert.equal(a.restore(r.removed).ok, true);
  assert.deepEqual(a.get('keep-me'), before);
  assert.deepEqual(L.createLibrary({ dataDir: dir }).get('keep-me'), before, 'and it is on disk');
  assert.equal(a.restore(r.removed).ok, false, 'not twice');
  assert.equal(a.restore(null).ok, false); assert.equal(a.restore({ id: 'x', versions: [] }).ok, false);
});

test('undo of an edit: the prompt goes back exactly as it was, name, tags, order and all', () => {
  const dir = tmp(); const a = lib(dir);
  a.save({ title: 'P', text: 'old words', tags: ['a'] }); a.save({ title: 'Other', text: 'other words' });
  const before = a.get('p'); const order = a.list().map(p => p.id);
  a.update('p', { title: 'P renamed', tags: ['b'], target: 'music' });
  assert.equal(a.save({ id: 'p', text: 'new words', approve: true }).version, 2);
  assert.deepEqual(a.list().map(p => p.id), ['p', 'other']);
  assert.equal(a.restore(before, { replace: true }).ok, true);
  assert.deepEqual(a.get('p'), before);
  assert.deepEqual(a.list().map(p => p.id), order);
  assert.deepEqual(L.createLibrary({ dataDir: dir }).get('p'), before, 'and it is on disk');
  assert.equal(a.restore({ ...before, id: 'gone' }, { replace: true }).ok, false, 'replace needs the prompt to be there');
  assert.equal(a.list().length, 2);
});

test('export then import into an empty library gives the same prompts; importing twice adds nothing', () => {
  const a = lib(tmp(), { seeds: seeds() });
  a.save({ title: 'Fox', target: 'image-flux', text: 'a {animal} in snow', negative: 'text', tags: ['animals'], favorite: true });
  a.save({ id: 'fox', text: 'a {animal} in deep snow, golden hour', approve: true });
  const data = a.exportData();
  assert.deepEqual([data.app, data.kind, data.version, data.count], ['LimeSauce', 'prompt-library', 3, 3]);
  const b = lib();
  const r = b.importData(JSON.stringify(data));
  assert.deepEqual([r.ok, r.added, r.updated, r.skipped, r.invalid], [true, 3, 0, 0, 0]);
  const fox = b.get('fox');
  assert.deepEqual([fox.title, fox.target, fox.tags, fox.favorite, fox.current, fox.versions.map(v => v.text), fox.versions[0].negative],
    ['Fox', 'image-flux', ['animals'], true, 2, ['a {animal} in snow', 'a {animal} in deep snow, golden hour'], 'text']);
  assert.equal(b.get('clips-caption').feature, null, 'an imported prompt is never wired to an app feature');
  a.approve('fox', 1); a.approve('fox', 2);
  const c = lib(); c.importData(a.exportData());
  assert.deepEqual(c.get('fox'), a.get('fox'), 'a prompt of your own comes back field for field');
  const again = b.importData(data);
  assert.deepEqual([again.added, again.updated, again.skipped], [0, 0, 3]);
  assert.deepEqual(a.exportData({ ids: ['fox'] }).prompts.map(p => p.id), ['fox']);
});

test('import never replaces what is saved or changes the version in use', () => {
  const a = lib(tmp(), { seeds: seeds() });
  a.save({ title: 'Fox', text: 'my fox prompt' });
  const mineBefore = a.current('clips-caption');
  const r = a.importData({ prompts: [
    { id: 'fox', title: 'Fox', text: 'a different fox prompt from a friend' },                    // same id, nothing in common: comes in beside mine
    { id: 'clips-caption', title: 'x', createdAt: a.get('clips-caption').createdAt, current: 2,   // the same prompt, with a version I lack
      versions: [{ v: 1, text: a.get('clips-caption').versions[0].text }, { v: 2, text: 'their tuned caption rules', score: 0.8 }], tags: ['shared'] },
  ] });
  assert.deepEqual([r.added, r.updated, r.skipped, r.invalid], [1, 1, 0, 0]);
  assert.equal(a.get('fox').versions[0].text, 'my fox prompt');
  assert.equal(a.get('fox-2').versions[0].text, 'a different fox prompt from a friend');
  const cap = a.get('clips-caption');
  assert.deepEqual(a.current('clips-caption'), mineBefore, 'what the app uses did not change');
  assert.deepEqual([cap.versions.length, cap.versions[1].text, cap.versions[1].approved, cap.tags, cap.feature], [2, 'their tuned caption rules', false, ['shared'], 'Clips copy']);
});

test('import reads plain lists and reports what it could not use', () => {
  const a = lib();
  const r = a.importData('\uFEFF' + JSON.stringify(['just a line of text', { name: 'Named', prompt: 'from another app', negative_prompt: 'blurry', kind: 'video', tags: 'a, b', favourite: true },
    { title: 'empty' }, 42, null, { text: 'x'.repeat(12001) }, { type: 'music', content: 'lofi piano, rain' }]));
  assert.deepEqual([r.added, r.invalid], [3, 4]);
  const named = a.get('named');
  assert.deepEqual([named.target, named.tags, named.favorite, named.versions[0].negative, named.versions[0].source, named.current], ['video-wan', ['a', 'b'], true, 'blurry', 'import', 1]);
  assert.equal(a.get('lofi-piano-rain').target, 'music');
  assert.equal(a.get('just-a-line-of-text').target, 'chat');
  assert.deepEqual(a.importData('nope'), { ok: false, error: 'That file is not JSON.' });
  assert.deepEqual(a.importData({ hello: 1 }), { ok: false, error: 'No prompts found in that file.' });
  assert.equal(L.parseImport(Array.from({ length: 2005 }, (_, i) => 'p ' + i)).prompts.length, 2000);
  assert.equal(L.parseImport(Array.from({ length: 2005 }, (_, i) => 'p ' + i)).invalid, 5);
});

test('runMatcher: the same words, or all of a long prompt inside the run; a short prompt must match whole', () => {
  const long = L.runMatcher('A microphone stands alone   on a stand, single spotlight');
  assert.equal(long('a microphone stands alone on a stand, single spotlight'), true);
  assert.equal(long('A microphone stands alone on a stand, single spotlight, vertical photo, sharp focus'), true);
  assert.equal(long('a microphone stands alone'), false);
  const short = L.runMatcher('red fox');
  assert.equal(short('Red  Fox'), true); assert.equal(short('a red fox in snow'), false);
  assert.equal(L.runMatcher('')('anything'), false); assert.equal(L.runMatcher('x')(''), false);
});

test('runMatcher: a prompt with names matches a run where the names were filled in', () => {
  const m = L.runMatcher('portrait of {subject}, {light} light, 85mm, shallow depth of field');
  assert.equal(m('Portrait of an old sailor, golden hour light, 85mm, shallow depth of field'), true);
  assert.equal(m('portrait of an old sailor, golden hour light, 85mm, shallow depth of field, no text, no watermark'), true);
  assert.equal(m('portrait of an old sailor, 85mm'), false);
  assert.equal(L.runMatcher('{a} {b}')('anything at all'), false, 'a prompt that is nearly all blanks matches nothing');
  assert.equal(m('portrait of , golden hour light, 85mm, shallow depth of field'), false, 'a name must be filled with something');
  assert.equal(L.runMatcher('{who} walks into the room and {does what}')('A tall man walks into the room and sits down'), true, 'names at both ends');
  assert.equal(L.runMatcher('{who} walks into the room and {does what}')('a tall man walks into the room and'), false);
  assert.equal(L.runMatcher('a {size}{color} balloon over the city')('a bigred balloon over the city'), true, 'two names side by side');
  assert.equal(L.runMatcher('a {size}{color} balloon over the city')('a x balloon over the city'), false, 'each of them needs a character');
  assert.equal(L.runMatcher('wide shot of {place}. camera: {move}. mood: {mood}.')('wide shot of a pier. camera: slow pan. mood: calm.'), true);
  assert.equal(L.runMatcher('wide shot of {place}. camera: {move}. mood: {mood}.')('wide shot of a pier. mood: calm. camera: slow pan.'), false, 'the parts must come in order');
  // a hostile prompt and run cannot make the page hang
  const hostile = L.runMatcher(Array.from({ length: 30 }, (_, i) => '{v' + i + '} x').join(' ') + ' the end of a very long prompt here');
  const t0 = Date.now(); hostile(' x'.repeat(2900) + ' y'); assert.ok(Date.now() - t0 < 200, 'took ' + (Date.now() - t0) + ' ms');
  assert.equal(L.runMatcher('a {x} cat on a mat')('a big cat on a mat'), true);
  assert.equal(L.runMatcher('a {x} cat')('a big cat'), false, 'too few fixed words to be sure');
  assert.equal(L.runMatcher('a {x} cat on a mat')('here is a big cat on a mat today'), false, 'a short one must match whole');
});

test('previewsFor: only real, finished runs whose file is on disk give a picture; newest first; counted honestly', () => {
  const prompts = [
    { id: 'mic', versions: [{ v: 1, text: 'old mic words that nobody ran at all' }, { v: 2, text: 'A microphone stands alone on a stand in the frame' }] },
    { id: 'never', versions: [{ v: 1, text: 'a prompt that was never used for anything' }] },
    { id: 'gone', versions: [{ v: 1, text: 'this one ran but its file was deleted later' }] },
  ];
  const media = (filename, type = 'image') => [{ url: 'http://127.0.0.1:37840/output-' + filename, type, filename, subfolder: '' }];
  const runs = [
    { ts: 10, status: 'success', prompt: 'A microphone stands alone on a stand in the frame', request: { prompt: 'x' }, modelTitle: 'Juggernaut', media: media('a.png') },
    { ts: 30, status: 'success', prompt: 'short', request: { prompt: 'A microphone stands alone on a stand in the frame, vertical photo' }, modelTitle: 'Wan', media: media('c.mp4', 'video') },
    { ts: 20, status: 'error', prompt: 'A microphone stands alone on a stand in the frame', media: [] },
    { ts: 25, status: 'success', prompt: 'A microphone stands alone on a stand in the frame', media: [{ url: 'u', type: 'audio', filename: 'x.wav' }] },
    { ts: 40, status: 'success', prompt: 'this one ran but its file was deleted later', media: media('deleted.png') },
    { ts: 50, status: 'success', prompt: '', media: media('z.png') },
    null,
  ];
  const out = L.previewsFor(prompts, runs, { exists: (m) => m.filename !== 'deleted.png' });
  assert.deepEqual(Object.keys(out).sort(), ['gone', 'mic']);
  assert.deepEqual(out.mic, { runs: 3, items: [{ url: 'http://127.0.0.1:37840/output-c.mp4', type: 'video', file: 'c.mp4', ts: 30, model: 'Wan' }, { url: 'http://127.0.0.1:37840/output-a.png', type: 'image', file: 'a.png', ts: 10, model: 'Juggernaut' }] });
  assert.deepEqual(out.gone, { runs: 1, items: [] });
  assert.deepEqual(L.previewsFor(prompts, [], {}), {}); assert.deepEqual(L.previewsFor(null, null), {});
  const many = Array.from({ length: 9 }, (_, i) => ({ ts: i, status: 'success', prompt: 'a prompt that was never used for anything', media: media('m' + i + '.png') }));
  const capped = L.previewsFor(prompts, many);
  assert.deepEqual([capped.never.runs, capped.never.items.length, capped.never.items[0].file], [9, 4, 'm8.png']);
});

test('library file jobs: previews check the real folder, export writes the picked file, import reads it back', async () => {
  const dir = tmp(); const out = tmp('plib-out-');
  fs.mkdirSync(path.join(out, 'sub')); fs.writeFileSync(path.join(out, 'sub', 'real.png'), 'png');
  const a = lib(dir, { seeds: seeds() });
  a.save({ title: 'Real', target: 'image-sdxl', text: 'a prompt with a real output file on disk' });
  a.save({ title: 'Missing', target: 'image-sdxl', text: 'a prompt whose output file is not on disk' });
  const runs = () => [
    { ts: 2, status: 'success', prompt: 'a prompt with a real output file on disk', media: [{ url: 'http://m/real', type: 'image', filename: 'real.png', subfolder: 'sub' }] },
    { ts: 1, status: 'success', prompt: 'a prompt whose output file is not on disk', media: [{ url: 'http://m/none', type: 'image', filename: 'none.png', subfolder: '' }, { url: 'http://m/esc', type: 'image', filename: '../' + path.basename(dir) + '/' + L.FILE, subfolder: '' }] },
  ];
  const target = path.join(tmp('plib-exp-'), 'my prompts.json');
  const asked = [];
  const dialog = { showSaveDialog: async (_w, o) => { asked.push(o.defaultPath); return { canceled: false, filePath: target }; }, showOpenDialog: async () => ({ canceled: false, filePaths: [target] }) };
  const ops = createLibraryOps({ library: a, dialog, runs, outputDir: out, now: () => Date.UTC(2026, 11, 19, 12) });
  const pv = ops.previews().previews;
  assert.deepEqual(pv.real, { runs: 1, items: [{ url: 'http://m/real', type: 'image', file: 'real.png', ts: 2, model: '' }] });
  assert.deepEqual(pv.missing, { runs: 1, items: [] }, 'a file outside the output folder, or not there, is never shown');
  const ex = await ops.exportFile();
  assert.deepEqual([ex.ok, ex.count, asked[0]], [true, 4, 'limesauce-prompts-2026-12-19.json']);
  assert.equal(ex.bytes, fs.statSync(target).size);
  assert.equal(JSON.parse(fs.readFileSync(target, 'utf8')).prompts.length, 4);
  const b = lib();
  const im = await createLibraryOps({ library: b, dialog }).importFile();
  assert.deepEqual([im.ok, im.added, im.file], [true, 4, target]);
  assert.equal(b.get('real').versions[0].text, 'a prompt with a real output file on disk');
  // cancelled dialogs change nothing; bad text says so
  const cancel = createLibraryOps({ library: b, dialog: { showSaveDialog: async () => ({ canceled: true }), showOpenDialog: async () => ({ canceled: true, filePaths: [] }) } });
  assert.deepEqual(await cancel.exportFile(), { ok: false, cancelled: true }); assert.deepEqual(await cancel.importFile(), { ok: false, cancelled: true });
  assert.equal(cancel.importText('').ok, false); assert.equal(cancel.importText('[1,2').error, 'That file is not JSON.');
  assert.equal(cancel.importText('["one more prompt"]').added, 1);
  assert.equal((await createLibraryOps({ library: lib(), dialog }).exportFile()).error, 'There is nothing to export.');
  assert.equal(exportName(Date.UTC(2027, 0, 5)), 'limesauce-prompts-2027-01-05.json');
});

test('a big library stays quick: 2,000 prompts against 300 runs', () => {
  const prompts = Array.from({ length: 2000 }, (_, i) => ({ id: 'p' + i, versions: [{ v: 1, text: 'prompt number ' + i + ' about a {thing} in a quiet place at dusk' }] }));
  const runs = Array.from({ length: 300 }, (_, i) => ({ ts: i, status: 'success', prompt: 'prompt number ' + i + ' about a lighthouse in a quiet place at dusk', media: [{ url: 'u' + i, type: 'image', filename: i + '.png' }] }));
  const t0 = Date.now();
  const out = L.previewsFor(prompts, runs);
  const ms = Date.now() - t0;
  assert.equal(Object.keys(out).length, 300);
  assert.ok(ms < 4000, 'took ' + ms + ' ms');
});

// ---- found in review ----
test('loading keeps every version number and the version in use, even when the file lists them out of order', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, L.FILE), JSON.stringify({ version: 1, prompts: [
    { id: 'b', title: 'Out of order', target: 'chat', current: 1, versions: [{ v: 3, text: 'three' }, { v: 1, text: 'uno' }, { v: 2, text: 'dos' }] },
    { id: 'c', title: 'Twice and missing', target: 'chat', current: 2, versions: [{ v: 2, text: 'kept' }, { v: 2, text: 'second two' }, { text: 'no number' }] },
  ] }));
  const a = lib(dir);
  assert.deepEqual(a.get('b').versions.map(v => [v.v, v.text, v.approved]), [[3, 'three', false], [1, 'uno', true], [2, 'dos', false]]);
  assert.equal(a.current('b').text, 'uno', 'the wording a feature reads did not change');
  assert.deepEqual(a.get('c').versions.map(v => [v.v, v.text]), [[2, 'kept'], [3, 'second two'], [4, 'no number']]);
  assert.equal(a.current('c').text, 'kept');
  // a new version still gets the next free number
  assert.equal(a.save({ id: 'b', text: 'four' }).version, 4);
});

test('loading keeps a prompt with a number for an id and both of two prompts that share an id', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, L.FILE), JSON.stringify({ version: 2, prompts: [
    { id: 7, title: 'Numbered', versions: [{ v: 1, text: 'seven' }] },
    { id: 'twin', title: 'First twin', versions: [{ v: 1, text: 'one' }] },
    { id: 'twin', title: 'Second twin', versions: [{ v: 1, text: 'two' }] },
  ] }));
  const a = lib(dir);
  assert.deepEqual(a.list().map(p => [p.id, p.title]).sort(), [['7', 'Numbered'], ['twin', 'First twin'], ['twin-2', 'Second twin']]);
  assert.equal(a.status().cleanupCopy, null, 'nothing was left out, so no copy is needed');
  a.update('twin', { favorite: true });
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, L.FILE), 'utf8')).prompts.length, 3);
});

test('when part of the file is not a prompt, the file as it was is copied aside before anything is written back', () => {
  const dir = tmp();
  const raw = JSON.stringify({ version: 3, prompts: ['just a line', { id: 'ok', title: 'Fine', versions: [{ v: 1, text: 'good' }, { v: 2, text: '   ' }] }, { title: 'no id' }] });
  fs.writeFileSync(path.join(dir, L.FILE), raw);
  const a = lib(dir);
  assert.deepEqual(a.list().map(p => p.id), ['ok']);
  const copy = a.status().cleanupCopy;
  assert.ok(copy && /prompt-library\.before-cleanup-/.test(copy));
  assert.equal(fs.readFileSync(copy, 'utf8'), raw, 'the copy is the file byte for byte');
  assert.equal(fs.readFileSync(path.join(dir, L.FILE), 'utf8'), raw, 'reading alone does not write');
  a.update('ok', { favorite: true });
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, L.FILE), 'utf8')).prompts.length, 1);
  // a read for a feature never writes a copy
  const dir2 = tmp(); fs.writeFileSync(path.join(dir2, L.FILE), raw);
  assert.equal(L.approvedText(dir2, 'ok'), null);
  assert.deepEqual(fs.readdirSync(dir2), [L.FILE]);
});

test('a file that cannot be read and cannot be copied is never written over', () => {
  const dir = tmp();
  const raw = '{"version":1,"prompts":[{"id":"mine","versions":[{"v":1,"text":"precious"';
  fs.writeFileSync(path.join(dir, L.FILE), raw);
  const real = fs.writeFileSync;
  fs.writeFileSync = (file, ...rest) => { if (/unreadable-/.test(String(file))) throw new Error('disk full'); return real(file, ...rest); };
  try {
    const a = lib(dir, { seeds: [{ id: 's', title: 'Seed', target: 'chat', text: 'seed text' }] });
    assert.equal(a.list().length, 1, 'the app still runs on its built-in prompt');
    assert.match(a.status().writeBlocked, /nothing is being saved/);
    assert.throws(() => a.save({ text: 'new words' }), /nothing is being saved/);
    assert.throws(() => a.update('s', { favorite: true }), /nothing is being saved/);
  } finally { fs.writeFileSync = real; }
  assert.equal(fs.readFileSync(path.join(dir, L.FILE), 'utf8'), raw, 'the file is exactly as it was');
});

test('a prompt called Constructor is an ordinary prompt: saved, matched to its runs, exported and imported', () => {
  const a = lib();
  const p = a.save({ title: 'Constructor', target: 'image-sdxl', text: 'A {constructor} holding a {toString} on a building site at noon' }).prompt;
  assert.equal(p.id, 'constructor');
  assert.deepEqual(L.variablesOf(p.versions[0].text), ['constructor', 'toString']);
  assert.equal(L.fillVariables(p.versions[0].text, {}), p.versions[0].text, 'nothing is filled in from thin air');
  const pv = L.previewsFor(a.list(), [{ ts: 1, status: 'success', prompt: 'A builder holding a spirit level on a building site at noon', media: [{ url: 'u', type: 'image', filename: 'f.png' }] }]);
  assert.deepEqual(Object.keys(pv), ['constructor']);
  assert.equal(Object.prototype.hasOwnProperty.call(L.previewsFor(a.list(), []), 'constructor'), false);
  const b = lib(); assert.equal(b.importData(a.exportData()).added, 1); assert.equal(b.get('constructor').title, 'Constructor');
});

test('a library job that throws reaches the page as a plain error, and an unknown job is refused', async () => {
  const { runLibraryOp } = require('../prompt-ipc.cjs');
  const ops = { list: () => ({ ok: true, n: 1 }), save: () => { throw new Error('The disk is full.'); }, later: async () => { throw new Error('late'); } };
  assert.deepEqual(await runLibraryOp(ops, 'list'), { ok: true, n: 1 });
  assert.deepEqual(await runLibraryOp(ops, 'save', [{}]), { ok: false, error: 'The disk is full.' });
  assert.deepEqual(await runLibraryOp(ops, 'later'), { ok: false, error: 'late' });
  assert.deepEqual(await runLibraryOp(ops, 'constructor'), { ok: false, error: 'Unknown library op.' });
  assert.deepEqual(await runLibraryOp(ops, 'toString'), { ok: false, error: 'Unknown library op.' });
});

test('export to a folder that is gone and import of a file that is gone say so in plain words', async () => {
  const dir = tmp(); const a = lib(dir); a.save({ title: 'One', text: 'first real words here' });
  let save = { filePath: path.join(dir, 'gone', 'deeper', 'x.json') }; let open = { filePaths: [path.join(dir, 'missing.json')] };
  const ops = createLibraryOps({ library: a, dialog: { showSaveDialog: async () => save, showOpenDialog: async () => open }, runs: () => [], outputDir: null });
  assert.deepEqual(await ops.exportFile(), { ok: false, error: 'Could not write the file. The file or its folder is not there.' });
  assert.deepEqual(await ops.importFile(), { ok: false, error: 'Could not read the file. The file or its folder is not there.' });
  open = { filePaths: [dir] };
  assert.match((await ops.importFile()).error, /^Could not read the file\. /);
  assert.equal(a.list().length, 1, 'nothing changed');
});

// ---- version 3: model, settings, picture, link, run, blanks and starters ----
const { createPreviewResolver } = require('../prompt-ipc.cjs');
const { idFor } = require('../output-index.cjs');

test('a version 2 file is backed up once, upgraded in place, and loses nothing', () => {
  const dir = tmp();
  const raw = JSON.stringify({ version: 2, note: 'kept', prompts: [{ id: 'a', title: 'A', target: 'chat', feature: null, evaluator: null, createdAt: '2026-10-01T00:00:00.000Z', updatedAt: '2026-10-01T00:00:00.000Z', tags: ['x'], favorite: true, current: 1, custom: 1,
    versions: [{ v: 1, text: 'words', source: 'typed', date: '2026-10-01T00:00:00.000Z', approved: true, score: null }] }] });
  fs.writeFileSync(path.join(dir, L.FILE), raw);
  const p = lib(dir).get('a');
  assert.equal(fs.readFileSync(path.join(dir, 'prompt-library.v2.backup.json'), 'utf8'), raw);
  assert.equal(fs.existsSync(path.join(dir, L.V1_BACKUP)), false);
  const now = JSON.parse(fs.readFileSync(path.join(dir, L.FILE), 'utf8'));
  assert.deepEqual([now.version, now.note, now.prompts[0]], [3, 'kept', JSON.parse(raw).prompts[0]]);
  assert.deepEqual([p.custom, p.tags, p.favorite, 'model' in p, 'preview' in p], [1, ['x'], true, false, false], 'a fact that is not there is not made up');
});

test('the optional facts are saved, checked, changed, taken off, copied, exported and imported', () => {
  const dir = tmp(); const a = lib(dir);
  const r = a.save({ title: 'Full', target: 'video-h3', text: 'a boat at sea in a slow swell', model: { id: 'm1', name: 'Model One', extra: 1 }, settings: { aspectRatio: '16:9', duration: 5, cfg: 4.5, on: true, bad: { a: 1 }, nan: NaN, '__proto__x y': 1 },
    preview: { type: 'image', url: 'http://127.0.0.1:8188/view?filename=b.png&subfolder=day&type=output' }, source: { url: 'https://example.com/p', by: 'Someone' }, fromRun: 'run-1' });
  const facts = { model: { id: 'm1', name: 'Model One' }, settings: { aspectRatio: '16:9', duration: 5, cfg: 4.5, on: true }, preview: { type: 'image', file: 'day/b.png' }, source: { url: 'https://example.com/p', by: 'Someone' }, fromRun: 'run-1' };
  const pick = (p) => Object.fromEntries(Object.keys(facts).filter(k => k in p).map(k => [k, p[k]]));
  assert.deepEqual(pick(r.prompt), facts); assert.equal(r.prompt.versions[0].source, 'typed');
  assert.deepEqual(pick(L.createLibrary({ dataDir: dir }).get('full')), facts, 'and they are on disk');
  assert.deepEqual(pick(a.duplicate('full').prompt), { model: facts.model, settings: facts.settings, preview: facts.preview, source: facts.source }, 'a copy is not the run');
  const b = lib(); b.importData(a.exportData({ ids: ['full'] })); assert.deepEqual(pick(b.get('full')), facts);
  assert.equal(a.save({ id: 'full', text: 'new wording of the boat' }).ok, true); assert.deepEqual(pick(a.get('full')), facts, 'a new version keeps them');
  assert.deepEqual(pick(a.update('full', { source: null, preview: null, settings: { steps: 8 } }).prompt), { model: facts.model, settings: { steps: 8 }, fromRun: 'run-1' });
  for (const url of ['javascript:alert(1)', 'file:///C:/x', 'not a link', 'ftp://x/y']) {
    assert.match(a.save({ text: 'x ' + url, source: { url } }).error, /http/); assert.match(a.update('full', { source: { url } }).error, /http/);
  }
  assert.equal(a.list().length, 2, 'a refused link saves nothing');
});

test('cleanPreview: only a path inside the output folder, never a port, a web link or a way out', () => {
  assert.deepEqual(L.cleanPreview({ file: 'a\\b.MP4' }), { type: 'video', file: 'a/b.MP4' });
  for (const p of [null, {}, { file: '../x.png' }, { file: 'a/../../x.png' }, { file: 'C:/x.png' }, { file: '/x.png' }, { file: 'notes.txt' }, { url: 'https://example.com/a.png' }, { url: 'http://127.0.0.1:1/output-' + 'a'.repeat(20) + '.png' }, { url: 'http://127.0.0.1:1/view?filename=a.png&type=temp' }])
    assert.equal(L.cleanPreview(p), undefined, JSON.stringify(p));
});

test('the same run is not saved twice', () => {
  const a = lib();
  const one = a.save({ text: 'first', fromRun: 'r1' }); const again = a.save({ text: 'first', title: 'Other', fromRun: 'r1' });
  assert.deepEqual([one.created, again.existed, again.prompt.id, a.list().length], [true, true, one.prompt.id, 1]);
  assert.equal(a.save({ text: 'first', fromRun: 'r2' }).created, true);
});

test('a prompt of 12,000 characters fits and one more does not', () => {
  const a = lib();
  assert.equal(a.save({ text: 'x'.repeat(12000) }).ok, true);
  assert.equal(a.save({ text: 'x'.repeat(12001) }).error, 'That prompt is longer than 12,000 characters.');
});

test('blanks: [word] and [word: default] next to {word}; other brackets are left alone', () => {
  const t = 'A [subject: red fox] in {place}, [Subject] again, [mood]. [0:5] ["a"] [link](http://x) []';
  assert.deepEqual(L.blanksOf(t), [{ name: 'subject', value: 'red fox' }, { name: 'place', value: '' }, { name: 'mood', value: '' }]);
  assert.equal(L.fillVariables(t, { mood: 'calm' }), 'A red fox in {place}, red fox again, calm. [0:5] ["a"] [link](http://x) []');
  const m = L.runMatcher('portrait of [who: a sailor], [light] light, 85mm, shallow depth of field');
  assert.equal(m('Portrait of an old baker, golden light, 85mm, shallow depth of field'), true); assert.equal(m('portrait of an old baker, 85mm'), false);
});

test('a Studio picture link is kept as a file that is found again after a restart, and is never copied', () => {
  const root = tmp('plib-comfy-'); const out = path.join(root, 'output'); fs.mkdirSync(path.join(out, 'day', 'x', 'deep'), { recursive: true });
  const file = path.join(out, 'day', 'b.png'); const deep = path.join(out, 'day', 'x', 'deep', 'c.mp4'); fs.writeFileSync(file, 'png'); fs.writeFileSync(deep, 'mp4');
  const link = (f, port = 41234) => 'http://127.0.0.1:' + port + '/output-' + idFor(f) + path.extname(f);
  const runs = () => [null, { media: [{ filename: 'c.mp4', subfolder: 'day/x/deep' }] }];
  const dir = tmp(); const ops = createLibraryOps({ library: lib(dir), outputDir: out, runs });
  const r = ops.save({ title: 'Pic', text: 'a picture prompt', preview: { url: link(file), type: 'image' } });
  assert.deepEqual(r.prompt.preview, { type: 'image', file: 'day/b.png', path: file });
  const disk = fs.readFileSync(path.join(dir, L.FILE), 'utf8');
  assert.ok(!disk.includes('41234') && !disk.includes(JSON.stringify(root).slice(1, -1)), 'no port and no full path in the store');
  assert.deepEqual(createLibraryOps({ library: L.createLibrary({ dataDir: dir }), outputDir: out }).list().prompts[0].preview.path, file, 'after a restart');
  const res = createPreviewResolver({ outputDir: out, runs });
  assert.deepEqual(res.toSaved({ url: link(deep) }), { type: 'video', file: 'day/x/deep/c.mp4' });
  assert.deepEqual(res.toSaved({ file }), { type: 'image', file: 'day/b.png' });
  assert.equal(res.toSaved({ file: path.join(root, 'secret.png') }), null); assert.equal(res.toSaved({ url: 'https://example.com/a.png' }), null);
  const gone = ops.save({ title: 'No pic', text: 'another', preview: { url: link(path.join(out, 'nope.png')) } });
  assert.deepEqual([gone.ok, gone.pictureMissing, 'preview' in gone.prompt], [true, true, false], 'saved without a picture, and it says so');
  // undo of an edit sends the whole prompt back: the live path is not stored
  const before = ops.get('pic').prompt; ops.update('pic', { preview: null }); ops.restore(before, { replace: true });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, L.FILE), 'utf8')).prompts.find(p => p.id === 'pic').preview, { type: 'image', file: 'day/b.png' });
  fs.unlinkSync(file); assert.deepEqual(ops.get('pic').prompt.preview, { type: 'image', file: 'day/b.png', missing: true });
  assert.equal(fs.readdirSync(dir).some(f => /\.png$/.test(f)), false);
});

test('starters: every starter ships a real preview, and one whose file is gone has none', () => {
  const dir = tmp();
  const library = lib(dir);
  const { starters } = createLibraryOps({ library }).starters();
  for (const s of starters) {
    const size = fs.statSync(s.preview.path).size;
    assert.ok(size > 5000 && size < 1.5e6, s.id);
    assert.equal(s.preview.type, s.kind); assert.ok(s.previewModel, s.id);
  }
  const file = path.join(dir, 's.json');
  fs.writeFileSync(file, JSON.stringify({ starters: [{ id: 'a', preview: '../../package.json' }, { id: 'b', preview: 'gone.jpg' }, { id: 'c' }] }));
  assert.deepEqual(createLibraryOps({ library, startersFile: file }).starters().starters, [{ id: 'a' }, { id: 'b' }, { id: 'c' }]);
});

test('starters: 14 of our own, with 2 to 5 filled blanks, and reading them writes nothing', () => {
  const dir = tmp(); const library = lib(dir); library.list(); const files = fs.readdirSync(dir);
  const r = createLibraryOps({ library }).starters();
  assert.deepEqual([r.ok, r.starters.length, r.guides.length], [true, 14, 5]);
  assert.deepEqual(fs.readdirSync(dir), files); assert.equal(library.list().length, 0);
  assert.equal(new Set(r.starters.map(s => s.id)).size, 14);
  for (const s of r.starters) {
    const b = L.blanksOf(s.text);
    assert.ok(b.length >= 2 && b.length <= 5 && b.every(x => x.value), s.id);
    assert.ok(!/[\[\]{}]/.test(L.fillVariables(s.text, {})), s.id + ' has no bracket left');
    assert.equal(L.kindOf(s.target), s.kind, s.id);
    for (const k of ['title', 'group', 'goodFor', 'needs', 'tip']) assert.ok(s[k], s.id + ' ' + k);
    assert.ok(!/[\u2014\u2013]|\p{Extended_Pictographic}/u.test(JSON.stringify(s)), s.id); assert.ok(!/\btested\b/i.test(JSON.stringify(s)), s.id);
    if (s.model === 'Wan 2.2') assert.ok(!/says|voice/i.test(s.text), s.id);
    if (s.group === 'People talking') assert.equal(s.model, 'MiniMax H3');
  }
  for (const g of r.guides) assert.equal(L.webLink(g.url), g.url);
  assert.equal(createLibraryOps({ library, startersFile: path.join(dir, 'none.json') }).starters().ok, false);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'electron-builder.yml'), 'utf8'), /^\s*- config\/\*\*\/\*\s*$/m, 'the config folder ships');
});

test('plain brackets stay as written: runs, imports, files from before version 3, shots and prompt switching', () => {
  const words = 'a [cat:dog:0.5] by [Shot 1: a wide view], [Camera: slow push in] in {place}';
  assert.deepEqual(L.blanksOf(words).map(b => b.name), ['Camera', 'place']);
  for (const source of ['run', 'import']) assert.deepEqual(L.blanksOf({ text: words, source }).map(b => b.name), ['place']);
  assert.deepEqual(L.blanksOf('[Aspect: 16:9] [Time: 10:30]').length, 2, 'a ratio or a time is a normal default');
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'prompt-library.json'), JSON.stringify({ version: 2, prompts: [{ id: 'p1', title: 'Old', target: 'image-flux', current: 1, versions: [{ v: 1, text: words, source: 'manual', date: '2026-01-01T00:00:00Z', approved: true, score: null }] }] }));
  const l = lib(dir), cur = (p) => p.versions.find(v => v.v === p.current);
  const old = l.list()[0];
  assert.equal(L.fillVariables(cur(old), { place: 'snow' }), 'a [cat:dog:0.5] by [Shot 1: a wide view], [Camera: slow push in] in snow');
  const names = (p) => L.blanksOf(p.versions[p.versions.length - 1]).map(b => b.name);
  assert.deepEqual(names(l.save({ id: 'p1', text: words + '!', source: 'manual' }).prompt), ['place'], 'a small edit keeps them');
  assert.deepEqual(names(l.save({ id: 'p1', text: words + ' [mood: calm]', source: 'manual' }).prompt), ['Camera', 'place', 'mood'], 'until a new blank is written');
});
