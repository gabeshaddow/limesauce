'use strict';
require('./fixtures/mapped-vault.cjs');
// Upgrades 3, 13, 14: script library, comment topics, shot library. Fakes only: no network, no model, no GPU.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sl = require('../script-library.cjs');
const ct = require('../comment-topics.cjs');
const sh = require('../shot-library.cjs');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'r2b-'));
const json3 = (lines) => JSON.stringify({ events: lines.map(([t, text]) => ({ tStartMs: t * 1000, dDurationMs: 3000, segs: [{ utf8: text }] })) });
const freeGpu = async () => ({ ok: true, waitedMs: 0 });
const SEGS = [[1, 'why did nobody talk about the sample that built this song'], [4, 'tonight we go back to 1994'], [10, 'the producer found a record in a bin'], [30, 'here is the proof from the session notes'], [60, 'and that is why it still works today'], [80, 'subscribe if you want part two']];

test('json3 captions parse into timed lines; metrics are measured, the hook is the real opening', () => {
  const segs = sl.parseJson3(json3([...SEGS, [81, 'subscribe if you want part two'], [82, '[Music]']]));
  assert.strictEqual(segs.length, 6, 'repeats and [Music] are dropped');
  const m = sl.metrics(segs, 90);
  assert.strictEqual(m.lengthSec, 90);
  assert.strictEqual(m.firstWordsAt, 1);
  assert.ok(m.hook.startsWith('why did nobody talk'));
  assert.ok(m.wordsPerSecond > 0.5 && m.wordsPerSecond < 1, String(m.wordsPerSecond));
  assert.strictEqual(m.ctaLines.length, 1);
  assert.strictEqual(sl.ruleHook(m.hook).type, 'question');
  assert.strictEqual(sl.ruleHook('Tonight, get comfortable and close your eyes').type, 'scene-setting');
  assert.strictEqual(sl.ruleHook('In 1994 a kid in Queens found a record').type, 'story');
  assert.strictEqual(sl.pickCaptionFile(['x.info.json', 'abcdefghijk.en-orig.json3', 'abcdefghijk.en.json3'], 'abcdefghijk'), 'abcdefghijk.en.json3');
  assert.strictEqual(sl.videoIdFrom('https://youtu.be/aaaaBBBB_01?t=3'), 'aaaaBBBB_01');
  assert.strictEqual(sl.videoIdFrom('https://www.youtube.com/shorts/aaaaBBBB_01'), 'aaaaBBBB_01');
  assert.strictEqual(sl.videoIdFrom('not a link'), null);
});

const STRUCT = { hookType: 'question', hookWhy: 'asks what nobody talks about', oneIdea: 'one sample built the song', proof: ['session notes'], payoff: 'why it still works', cta: 'subscribe for part two', beats: [{ part: 'hook', at: 0, summary: 'a question' }, { part: 'setup', at: 5, summary: 'back to 1994' }, { part: 'proof', at: 35, summary: 'notes' }, { part: 'payoff', at: 70, summary: 'why' }, { part: 'cta', at: 90, summary: 'subscribe' }], reuse: 'ask, set up, prove, pay off' };

function fakeLib(dir, { chatAnswers = [], gate = freeGpu, runImpl = null } = {}) {
  const calls = { chat: [], run: [] };
  const run = runImpl || (async (exe, args) => {
    calls.run.push(args);
    const out = args[args.indexOf('-o') + 1]; const d = path.dirname(out); const id = args[args.length - 1].slice(-11);
    fs.writeFileSync(path.join(d, id + '.info.json'), JSON.stringify({ title: 'Real title', channel: 'Chan', duration: 90, automatic_captions: { en: [] } }));
    fs.writeFileSync(path.join(d, id + '.en.json3'), json3(SEGS));
    return { code: 0, stdout: '', stderr: '' };
  });
  const chat = async (m, o) => { calls.chat.push({ m, o }); const a = chatAnswers.shift(); if (a instanceof Error) throw a; return { text: a, model: 'fake-27b' }; };
  const notes = [];
  const L = sl.createScriptLibrary({ dataDir: dir, chat, run, gate, vaultWrite: (rel, text) => notes.push({ rel, text }), findings: () => '## Findings\n- shorter titles won', kits: { get: (id) => (id === 'k1' ? { id: 'k1', name: 'Test kit', kind: 'artist', voice: { tone: 'warm and dry' }, backstory: 'TODO: backstory' } : null) } });
  return { L, calls, notes };
}

test('script library: add -> 27B structure -> script from it, checked against the structure; note in the agent area', async () => {
  const dir = tmp();
  const script = { title: 'The bin record', hook: 'Why did one dusty record change rap forever?', beats: [{ part: 'hook', narration: 'Why did one dusty record change rap forever?', visual: 'a crate' }, { part: 'setup', narration: 'It is 1994 and a kid is digging in a bin ' + 'word '.repeat(8), visual: 'shop' }, { part: 'proof', narration: '[CHECK: the session date] the notes show it ' + 'word '.repeat(8), visual: 'notes' }, { part: 'payoff', narration: 'That loop is why the song still hits ' + 'word '.repeat(6), visual: 'speaker' }, { part: 'cta', narration: 'Subscribe for part two.', visual: 'end card' }], cta: 'Subscribe for part two' };
  const { L, calls, notes } = fakeLib(dir, { chatAnswers: ['not json', JSON.stringify(STRUCT), JSON.stringify(script)] });
  const a = await L.add({ id: 'abcdefghijk', multiple: 12.34, niche: 'how songs were made' });
  assert.ok(a.ok); assert.strictEqual(a.entry.transcriptFrom, 'YouTube auto captions (yt-dlp)'); assert.strictEqual(a.entry.multiple, 12.3);
  assert.ok(fs.existsSync(path.join(dir, 'script-library', 'transcripts', 'abcdefghijk.json')), 'transcript cached');
  const s = await L.structure('abcdefghijk');
  assert.ok(s.ok, s.error); assert.strictEqual(calls.chat.length, 2, 'one retry after a non-JSON answer');
  assert.strictEqual(s.entry.structure.hookType, 'question'); assert.match(s.entry.method, /local chat model \(fake-27b\)/);
  const w = await L.write({ structureId: 'abcdefghijk', topic: 'a forgotten soul sample', lengthSec: 40, kitId: 'k1' });
  assert.ok(w.ok, w.error);
  const gone = await L.write({ structureId: 'abcdefghijk', topic: 'x', kitId: 'gone' });
  assert.equal(gone.ok, false); assert.match(gone.error, /person is not there/); assert.doesNotMatch(gone.error, /kit/i);
  const prompt = calls.chat[2].m[1].content;
  assert.match(prompt, /Proven structure from "Real title"/); assert.match(prompt, /shorter titles won/, 'findings in the prompt'); assert.match(prompt, /Voice and tone: warm and dry/); assert.doesNotMatch(prompt, /TODO/, 'kit TODOs never reach the model');
  assert.ok(w.script.check.checks.find((c) => c.name === 'starts with the hook').ok);
  assert.ok(w.script.check.checks.find((c) => c.name === 'beats follow the source order').ok);
  assert.ok(w.script.check.checks.find((c) => c.name === 'hook type').ok);
  assert.ok(w.script.check.checks.find((c) => c.name === 'call to action matches').ok);
  assert.strictEqual(notes[notes.length - 1].rel, 'Agents/Research/Script Library.md');
  assert.match(notes[notes.length - 1].text, /Hook: question/);
  assert.match(sl.hookBlock(dir), /question \(12.3x/);
  assert.match(sl.structureBlock(dir, 'abcdefghijk'), /One idea: one sample built the song/);
  const again = await L.add('https://www.youtube.com/watch?v=abcdefghijk');
  assert.ok(again.ok); assert.strictEqual(calls.run.length, 1, 'cached transcript: yt-dlp not called again');
  assert.strictEqual(again.entry.structure.hookType, 'question', 'refresh keeps the structure');
});

test('script library: a busy GPU means the 27B is not asked and nothing is invented', async () => {
  const dir = tmp();
  const { L, calls } = fakeLib(dir, { gate: async () => ({ ok: false, busy: true, error: 'The GPU stayed busy' }) });
  await L.add('abcdefghijk');
  const s = await L.structure('abcdefghijk');
  assert.strictEqual(s.ok, false); assert.ok(s.busy); assert.strictEqual(calls.chat.length, 0);
  assert.strictEqual(L.get('abcdefghijk').structure, undefined);
  assert.strictEqual(L.get('abcdefghijk').ruleHook.type, 'question', 'rules-only label is kept and marked as such');
  assert.strictEqual(sl.parseStructure('{"hookType":"made up","oneIdea":"x","beats":[]}'), null);
});

test('script library: no captions falls back to local Whisper on the CPU while the GPU is busy', async () => {
  const dir = tmp(); const runs = [];
  const run = async (exe, args) => {
    runs.push({ exe, args });
    if (exe.endsWith('python.exe')) { assert.strictEqual(args[2], 'cpu'); return { code: 0, stdout: JSON.stringify({ model: 'faster-whisper small', device: 'cpu', duration: 900, segments: [{ start: 0.5, end: 4, text: 'What if I told you' }, { start: 4, end: 9, text: 'the story starts in a basement' }] }) + '\n', stderr: '' }; }
    const out = args[args.indexOf('-o') + 1]; const d = path.dirname(out); const id = args[args.length - 1].slice(-11);
    if (args.includes('ba[ext=m4a]/ba')) fs.writeFileSync(path.join(d, id + '.audio.m4a'), 'x');
    return { code: 0, stdout: '', stderr: '' };
  };
  const py = path.join(dir, 'python.exe'); fs.writeFileSync(py, '');
  const L = sl.createScriptLibrary({ dataDir: dir, run, gate: async (o) => (o && o.maxWaitMs === 0 ? { ok: false, busy: true } : { ok: true }), whisperPython: py });
  const a = await L.add('abcdefghijk');
  assert.ok(a.ok); assert.match(a.entry.transcriptFrom, /local Whisper faster-whisper small on cpu/);
  assert.strictEqual(runs.length, 3, 'captions, audio, whisper');
});

test('waitForGpu waits while ComfyUI runs a render, never cancels, and gives up at the limit', async () => {
  const seen = [];
  const busy = { queue_running: [[1, 'p']], queue_pending: [] };
  const fetchImpl = async (u, init) => { seen.push([u, init && init.method]); return { json: async () => busy }; };
  let t = 0; const realNow = Date.now; Date.now = () => t;
  try {
    const r = await sl.waitForGpu({ fetchImpl, maxWaitMs: 60000, pollMs: 30000, sleep: async (ms) => { t += ms; } });
    assert.strictEqual(r.ok, false); assert.ok(r.busy); assert.match(r.error, /Nothing was cancelled/);
  } finally { Date.now = realNow; }
  assert.ok(seen.every(([u, m]) => u.endsWith('/queue') && !m), 'only GET /queue, never /interrupt or a DELETE');
  const free = await sl.waitForGpu({ fetchImpl: async () => ({ json: async () => ({ queue_running: [], queue_pending: [] }) }) });
  assert.ok(free.ok);
});

// ---------- comment topics ----------
const vid = (id, title, comments) => JSON.stringify({ id, title, channel_id: 'c', channel: 'Ch ' + id, comment_count: comments.length, comments: comments.map(([cid, text, likes]) => ({ id: cid, text, like_count: likes, parent: 'root', author: '@a' + cid, timestamp: 1700000000 })) });

test('comment topics: links parse, comments read capped and cached, 27B topics by number, ranked by findings and channel results', async () => {
  const dir = tmp(); const vault = tmp();
  fs.mkdirSync(path.join(vault, 'Agents', 'Findings'), { recursive: true });
  fs.writeFileSync(path.join(vault, 'Agents', 'Findings', 'Faceless Findings.md'), '# F\n\n## What worked\n- Sample breakdown videos got 9 a day %%k:x%%\n\n## Runs\n- something\n');
  assert.deepStrictEqual(ct.idsFrom('https://youtu.be/aaaaaaaaaaa, https://www.youtube.com/watch?v=bbbbbbbbbbb aaaaaaaaaaa junk'), ['aaaaaaaaaaa', 'bbbbbbbbbbb']);
  const data = {
    aaaaaaaaaaa: vid('aaaaaaaaaaa', 'Video A', [['a1', 'Can you do a sample breakdown of this beat?', 40], ['a2', 'please make a part 2 about the sample', 12], ['a3', 'love it', 99]]),
    bbbbbbbbbbb: vid('bbbbbbbbbbb', 'Video B', [['b1', 'What sample is this? need a breakdown', 30], ['b2', 'who mixed the album?', 5], ['b3', 'can you explain who mixed this album', 2]]),
  };
  const runs = [];
  const run = async (exe, args) => { runs.push(args); assert.ok(args.includes('--write-comments')); assert.ok(args.join(' ').includes('max_comments=150')); return data[args[args.length - 1].slice(-11)] + '\n'; };
  const answer = JSON.stringify({ topics: [{ name: 'Sample breakdowns', ask: 'They want the sample explained', comments: [1, 2, 3, 99], make: 'The sample behind the beat, explained', format: 'short' }, { name: 'Who mixed it', ask: 'They ask who mixed the album', comments: [4, 5] }, { name: 'one comment only', comments: [3] }] });
  const chats = [];
  const T = ct.createCommentTopics({ dataDir: dir, run, chat: async (m) => { chats.push(m); return { text: answer, model: 'fake-27b' }; }, gate: freeGpu, vaultRoot: vault, sleep: async () => {}, channelVideos: async () => [{ id: 'x', title: 'My sample breakdown short', perDay: 42 }] });
  const r = await T.research({ links: 'https://youtu.be/aaaaaaaaaaa https://youtu.be/bbbbbbbbbbb' });
  assert.ok(r.ok, r.error);
  const rep = r.report;
  assert.strictEqual(rep.videos.length, 2); assert.match(rep.method, /local chat model/);
  assert.strictEqual(rep.topics.length, 2, 'a topic with one comment is dropped');
  const top = rep.topics[0];
  assert.strictEqual(top.name, 'Sample breakdowns');
  assert.strictEqual(top.quotes.length, 3, 'number 99 is ignored: only real comments');
  assert.ok(top.quotes.every((q) => /sample/i.test(q.text)), 'quotes are the real comment text');
  assert.ok(top.parts.channelFit > 0 && top.parts.findingsFit > 0);
  assert.match(top.why[1], /My sample breakdown short/); assert.match(top.why[2], /Faceless Findings/);
  assert.ok(!chats[0][1].content.includes('love it'), 'very short praise is not sent');
  const again = await T.research({ videos: ['aaaaaaaaaaa', 'bbbbbbbbbbb'] });
  assert.ok(again.ok); assert.strictEqual(runs.length, 2, 'comments cached for 3 days');
  assert.strictEqual(T.list().reports.length, 2);
});

test('comment topics: when the 27B is not available, keyword rules group the requests and say so', async () => {
  const dir = tmp();
  const run = async (exe, args) => vid(args[args.length - 1].slice(-11), 'V', [['x1', 'can you make a sample breakdown', 3], ['x2', 'please do a sample video next', 1], ['x3', 'nice', 1]]) + '\n';
  const T = ct.createCommentTopics({ dataDir: dir, run, chat: async () => { throw new Error('should not be asked'); }, gate: async () => ({ ok: false, busy: true, error: 'GPU busy' }), sleep: async () => {} });
  const r = await T.research({ links: 'aaaaaaaaaaa bbbbbbbbbbb' });
  assert.ok(r.ok); assert.match(r.report.method, /keyword rules/);
  assert.strictEqual(r.report.topics[0].name, 'sample');
  assert.ok(r.report.errors.some((e) => /GPU busy/.test(e.error)));
  const one = await T.research({ links: 'aaaaaaaaaaa' });
  assert.strictEqual(one.ok, false, 'needs at least 2 videos');
  assert.ok(ct.FORMULA.includes('Score ='));
});

// ---------- shot library ----------
const DESC = JSON.stringify({ angle: 'low angle, slightly below eye level', lens: '35mm wide-angle, shallow depth of field', framing: 'medium shot, subject centered', lighting: 'hard light from a window on the left, warm', setting: 'a recording studio', wardrobe: 'black hoodie', subject: 'a man', pose: 'leaning on a desk', colors: 'amber and black', mood: 'focused' });

test('shot library: vision JSON parses, empty answers are retried once and never stored', async () => {
  const d = sh.parseDescription('assistant ```json\n' + DESC + '\n```');
  assert.strictEqual(d.fields, 10); assert.strictEqual(d.angle, 'low angle, slightly below eye level');
  assert.strictEqual(sh.parseDescription(''), null); assert.strictEqual(sh.parseDescription('   '), null);
  assert.deepStrictEqual(sh.frameTokens(d).sort(), ['35mm', 'centered', 'eye level', 'hard light', 'low angle', 'medium shot', 'shallow depth', 'wide-angle'].sort());
  const dir = tmp(); const png = path.join(dir, 'ref.png'); fs.writeFileSync(png, Buffer.from('89504e470d0a1a0a', 'hex'));
  const answers = ['', '']; const posted = [];
  const fetchImpl = async (u, init) => {
    if (u.endsWith('/queue')) return { json: async () => ({ queue_running: [], queue_pending: [] }) };
    if (u.endsWith('/upload/image')) return { json: async () => ({ name: 'up.png' }) };
    if (u.endsWith('/prompt')) { posted.push(JSON.parse(init.body)); return { json: async () => ({ prompt_id: 'p' + posted.length }) }; }
    const id = u.split('/').pop(); return { json: async () => ({ [id]: { status: { status_str: 'success' }, outputs: { 4: { text: [answers.shift()] } } } }) };
  };
  const S = sh.createShotLibrary({ dataDir: dir, fetchImpl, gate: freeGpu, sleep: async () => {} });
  const a = S.addImage(png); assert.ok(a.ok);
  assert.ok(S.addImage(png).existed, 'same picture twice is one reference');
  assert.ok(fs.existsSync(png), 'copied, not moved');
  const r1 = await S.describe(a.ref.id);
  assert.strictEqual(r1.ok, false); assert.strictEqual(posted.length, 2, 'retried once'); assert.strictEqual(S.list().refs[0].description, null, 'empty never stored');
  answers.push(DESC);
  const r2 = await S.describe(a.ref.id);
  assert.ok(r2.ok); assert.strictEqual(r2.ref.description.setting, 'a recording studio');
  assert.strictEqual(posted[0].prompt['1'].inputs.clip_name, 'qwen3vl_4b_fp8_scaled.safetensors');
});

test('describe: four jobs, each prompt saved as it lands, and a failed look keeps the old ones', async () => {
  const dir = tmp(); const png = path.join(dir, 'r.png'); fs.writeFileSync(png, 'x');
  const long = 'A red barn stands alone in a snowy field under a pale pink sky at dawn, photo, soft light.';
  let answer = ['Prompt: "' + long + '"', long.replace('red', 'crimson') + ' The fence on the left runs to', 'assistant: ' + long.replace('barn', 'shed'), 'red barn, snow, pink sky, dawn, wide shot, soft light, photo, calm, winter'];
  let running = []; const posted = [], deleted = []; let finished = 0;
  const reply = (u, o) => {
    if (/upload/.test(u)) return { name: 'r.png' };
    if (/queue/.test(u)) { if (o && o.body) deleted.push(...JSON.parse(o.body).delete); return { queue_running: running }; }
    if (/history/.test(u)) { const p = u.split('/').pop(), j = posted[Number(p.slice(1))]; const i = sh.RECREATE.indexOf(j.prompt['3'].inputs.prompt); return i < finished ? { [p]: { outputs: { 4: { text: [answer[i]] } } } } : {}; }
    posted.push(JSON.parse(o.body)); return { prompt_id: 'p' + (posted.length - 1) };
  };
  const fetchImpl = async (u, o) => { const r = reply(String(u), o); return { json: async () => r }; };
  const seen = [];
  const S = sh.createShotLibrary({ dataDir: dir, fetchImpl, gate: async () => { throw new Error('describe must not wait for an empty queue'); }, sleep: async () => { finished++; } });
  const a = S.addImage(png);
  const r = await S.recreate(a.ref.id, { onStep: () => seen.push(((S.list().refs[0].recreate || {}).prompts || []).length) });
  assert.ok(r.ok, r.error); assert.strictEqual(posted.length, 4);
  assert.ok(posted.every((p) => !p.front), 'nothing running: plain order');
  assert.deepStrictEqual(r.ref.recreate.prompts, [long, long.replace('red', 'crimson'), long.replace('barn', 'shed'), answer[3]]);
  assert.ok([1, 2, 3].every((n) => seen.includes(n)), 'each prompt can be read before the next is written: ' + seen);
  // Behind a render: next in line, first look first, and nothing is cancelled.
  running = [[0, 'video']]; posted.length = 0; finished = 0;
  assert.ok((await S.recreate(a.ref.id)).ok);
  assert.ok(posted.every((p) => p.front)); assert.strictEqual(posted[3].prompt['3'].inputs.prompt, sh.RECREATE[0]);
  assert.deepStrictEqual(deleted, []);
  answer = ['', '', '', '']; posted.length = 0; finished = 0;
  assert.strictEqual((await S.recreate(a.ref.id)).ok, false);
  assert.strictEqual(S.list().refs[0].recreate.prompts.length, 4);
  // Stop takes only its own waiting jobs out of the line.
  posted.length = 0; finished = -99;
  assert.strictEqual((await S.recreate(a.ref.id, { signal: { aborted: true } })).error, 'Stopped.');
  assert.deepStrictEqual(deleted.sort(), ['p0', 'p1', 'p2', 'p3']);
});

test('shot library: ~20 prompts keep the framing and vary setting and outfit; object-keyed answers parse', async () => {
  const dir = tmp(); const png = path.join(dir, 'r.png'); fs.writeFileSync(png, 'x');
  const items = Array.from({ length: 20 }, (_, i) => ({ setting: 'place ' + i, outfit: 'outfit ' + (i % 12), prompt: `Medium shot from a low angle, 35mm wide-angle lens, shallow depth of field: a young woman in outfit ${i % 12} standing in place ${i}, hard light from a window on the left, warm amber tones, subject centered.` }));
  const keyed = JSON.stringify(Object.fromEntries(items.map((p, i) => [String(i + 1), p])));
  assert.strictEqual(sh.parsePrompts(keyed).length, 20);
  const asked = [];
  const S = sh.createShotLibrary({ dataDir: dir, gate: freeGpu, chat: async (m) => { asked.push(m); return { text: JSON.stringify({ prompts: items }), model: 'fake-27b' }; }, kits: { get: (id) => (id === 'k' ? { id: 'k', name: 'Kit K', kind: 'artist', voice: {}, files: { faces: ['faces/a.png'] } } : null) } });
  const a = S.addImage(png); a.ref.description = sh.parseDescription(DESC);
  const r = await S.prompts(a.ref.id, { kitId: 'k' });
  assert.ok(r.ok, r.error);
  assert.strictEqual(r.set.prompts.length, 20); assert.ok(r.set.check.ok, r.set.check.detail);
  assert.match(asked[0][1].content, /Kit: Kit K/); assert.match(asked[0][1].content, /reference picture/);
  assert.match(asked[0][1].content, /- framing: medium shot, subject centered/);
  const plain = await S.prompts(a.ref.id, { subject: 'a chef' });
  assert.ok(plain.ok); assert.match(asked[1][1].content, /Subject: a chef/);
  const bad = sh.checkPrompts(items.map((p) => ({ ...p, setting: 'same', prompt: 'A photo of a person somewhere nice with good light and colours today' })), sh.parseDescription(DESC));
  assert.strictEqual(bad.ok, false);
});

test('research IPC: gated by the lock, unknown ops refused, tasks run and report', async () => {
  const handlers = {};
  const dir = tmp();
  const { registerResearchIpc, pickable } = require('../research-ipc.cjs');
  let locked = true;
  const rt = registerResearchIpc({ ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, isLocked: () => locked, lockedReply: () => ({ ok: false, locked: true }), dataDir: dir, P: { DATA_DIR: path.join(dir, 'other') } });
  assert.deepStrictEqual(Object.keys(handlers).sort(), ['cc:ctopics', 'cc:scriptlib', 'cc:shotlib']);
  assert.deepStrictEqual(await handlers['cc:scriptlib']({}, 'list'), { ok: false, locked: true });
  locked = false;
  assert.strictEqual((await handlers['cc:scriptlib']({}, 'list')).ok, true);
  assert.match((await handlers['cc:shotlib']({}, 'nope')).error, /unknown op/);
  const add = await handlers['cc:scriptlib']({}, 'add', {});
  assert.strictEqual(add.ok, false);
  const t = await handlers['cc:ctopics']({}, 'research', { links: 'aaaaaaaaaaa' });
  assert.ok(t.taskId);
  await new Promise((r) => setTimeout(r, 30));
  const v = await handlers['cc:ctopics']({}, 'task', t.taskId);
  assert.strictEqual(v.task.status, 'error'); assert.match(v.task.error, /at least 2 videos/);
  const rows = pickable([{ id: 'a', title: 'How the album was made', niche: 'album breakdown' }, { id: 'b', title: 'Cozy Fireplace Jazz', niche: 'fireplace jazz' }, { id: 'c', title: '90s Vinyl Mix', niche: 'hip hop history' }]);
  assert.deepStrictEqual(rows.map((r) => r.id), ['a']);
  assert.ok(rt.scripts && rt.topics && rt.shots);
});

test('script check: one skipped source beat costs one beat; proof beats need a number, a name or a [CHECK] marker', () => {
  const entry = { metrics: { wordsPerSecond: 1 }, structure: { hookType: 'story', cta: 'Subscribe', beats: ['hook', 'setup', 'idea', 'proof', 'turn', 'proof', 'payoff', 'cta'].map((part) => ({ part })) } };
  const beat = (part, narration) => ({ part, narration, visual: '' });
  const vague = { hook: 'x', cta: 'Subscribe', beats: [beat('hook', 'One night it all changed.'), beat('setup', 'a b c'), beat('idea', 'a b c'), beat('proof', 'Check the release date against the debut.'), beat('turn', 'a b c'), beat('payoff', 'a b c'), beat('cta', 'Subscribe now.')] };
  const c = sl.checkScript(vague, entry, 25);
  const order = c.checks.find((x) => x.name === 'beats follow the source order');
  assert.match(order.detail, /^7 of 8/, 'payoff and cta still count after the skipped second proof');
  assert.strictEqual(c.checks.find((x) => x.name === 'proof is specific').ok, false);
  assert.strictEqual(sl.checkScript(vague, entry, 25, { niche: 'sleep stories' }).checks.find((x) => x.name === 'proof is specific').ok, true, 'story niches: advisory');
  vague.beats[3] = beat('proof', 'In 2003 the single sampled Chaka Khan, sped up.');
  assert.strictEqual(sl.checkScript(vague, entry, 25).checks.find((x) => x.name === 'proof is specific').ok, true);
  vague.beats[3] = beat('proof', '[CHECK: chart peak] the single climbed fast.');
  assert.strictEqual(sl.checkScript(vague, entry, 25).checks.find((x) => x.name === 'proof is specific').ok, true);
});

test('script library: a draft that fails the rule check is revised once with the failing checks; the better draft is kept', async () => {
  const dir = tmp();
  const mk = (n) => ({ title: 't', hook: 'Why did one record change rap?', beats: [{ part: 'hook', narration: 'Why did one record change rap?' }, { part: 'setup', narration: 'In 1994 a kid dug in a bin ' + 'word '.repeat(n) }, { part: 'proof', narration: 'The 1994 session notes show it ' + 'word '.repeat(n) }, { part: 'payoff', narration: 'That loop still hits ' + 'word '.repeat(n) }, { part: 'cta', narration: 'Subscribe for part two.' }], cta: 'Subscribe for part two' });
  const { L, calls } = fakeLib(dir, { chatAnswers: [JSON.stringify(STRUCT), JSON.stringify(mk(20)), JSON.stringify(mk(2))] });
  await L.add({ id: 'abcdefghijk', multiple: 5, niche: 'how songs were made' });
  assert.ok((await L.structure('abcdefghijk')).ok);
  const w = await L.write({ structureId: 'abcdefghijk', topic: 'a sample', lengthSec: 10 });
  assert.ok(w.ok, w.error); assert.strictEqual(calls.chat.length, 3, 'one revision call');
  assert.match(calls.chat[2].m[calls.chat[2].m.length - 1].content, /length fits the pace/);
  assert.strictEqual(w.script.revised, true); assert.ok(w.script.check.checks.find((c) => c.name === 'length fits the pace').ok);
});

test('sleep length (known issue 7): target is the speaking voice pace, words held to 5%, long drafts trimmed by whole sentences', () => {
  assert.strictEqual(sl.SPOKEN_WPS, 3.5);
  assert.strictEqual(sl.targetWords({ metrics: { wordsPerSecond: 2.14 } }, 90), 315, 'source pace no longer sets the length');
  const entry = { metrics: { wordsPerSecond: 2.14 }, structure: { hookType: 'story', cta: 'none', beats: ['hook', 'setup', 'payoff'].map((part) => ({ part })) } };
  const sent = (n) => Array.from({ length: n }, (_, i) => `The quiet tide rolls in slow number ${i}.`).join(' ');
  const sc = { beats: [{ part: 'hook', narration: 'Close your eyes.' }, { part: 'setup', narration: sent(30) }, { part: 'payoff', narration: sent(20) }, { part: 'cta', narration: 'Sleep well.' }] };
  const before = sl.checkScript(sc, entry, 60);
  assert.strictEqual(before.target, 210); assert.strictEqual(before.checks.find((c) => c.name === 'length fits the pace').ok, false);
  const n = sl.trimToLength(sc, 210);
  const after = sl.checkScript(sc, entry, 60);
  assert.ok(n > 0); assert.ok(after.checks.find((c) => c.name === 'length fits the pace').ok, after.words + ' words');
  assert.strictEqual(sc.beats[0].narration, 'Close your eyes.'); assert.strictEqual(sc.beats[3].narration, 'Sleep well.');
  assert.ok(sc.beats.every((b) => /[.!?]$/.test(b.narration)), 'only whole sentences removed');
});
