'use strict';
// Captions upgrade (2026-10-25, docs/evolve/PHASE-CAPTIONS-UPGRADE.md): caption looks, timing fixes and the
// caption engine fallback chain. The live editor preview (JASSUB) reads assFor(track); every look must give
// byte-identical ASS to what the engine burns.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const caps = require('../viral-captions.cjs');
const lc = require('../live-captions.cjs');
const { planEdit } = require('../viral-engine.cjs');

const STYLES = path.join(__dirname, '..', 'config', 'viral-styles');
const RAW = [
  ['So', 0.8, 1.0], ['yeah', 1.05, 1.3], ['I', 1.35, 1.45], ['was', 1.5, 1.7], ['there.', 1.75, 2.1],
  ['um', 3.3, 3.6], ['I', 3.65, 3.75], ['made', 3.8, 4.0], ['$700K', 4.05, 4.6], ['this', 4.65, 4.8], ['year!', 4.85, 5.3],
  ['Nobody', 5.6, 6.0], ['tells', 6.05, 6.3], ['you', 6.35, 6.5], ['this', 6.55, 6.8], ['shit.', 6.85, 7.4],
  ['Money', 7.6, 7.9], ['moves', 7.95, 8.3], ['fast', 8.35, 8.7], ['when', 8.75, 8.9], ['you', 8.95, 9.1], ['listen.', 9.15, 9.6],
].map(([w, s, e]) => ({ w, s, e }));
const analysis = { duration: 10, words: RAW, faces: [], beats: [0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5, 5.5, 6, 6.5, 7, 7.5, 8, 8.5, 9, 9.5] };
const dialogues = (ass, style = 'Cap') => ass.split('\n').filter(l => l.startsWith('Dialogue:') && l.split(',')[3] === style);
const tsec = (t) => { const [h, m, s] = t.split(':'); return Number(h) * 3600 + Number(m) * 60 + Number(s); };

test('every caption look on every built-in style: the live track rebuilds exactly the burned ASS', () => {
  const files = fs.readdirSync(STYLES).filter(n => n.endsWith('.json') && n !== 'metrics.json');
  assert.ok(Object.keys(caps.CAPTION_PRESETS).length >= 4);
  for (const n of files) {
    const st0 = JSON.parse(fs.readFileSync(path.join(STYLES, n), 'utf8'));
    for (const id of [...Object.keys(caps.CAPTION_PRESETS), 'box', 'sweep']) {
      const st = { ...st0, render: { ...st0.render, captions: caps.applyCaptionStyle(st0.render.captions || {}, id) } };
      for (const platform of ['all', 'tiktok']) {
        const plan = planEdit(analysis, st, { platform });
        assert.strictEqual(lc.assFor(plan.captionTrack), plan.ass, `${n} ${id} ${platform}`);
        assert.strictEqual(lc.assFor(JSON.parse(JSON.stringify(plan.captionTrack))), plan.ass, `${n} ${id} JSON round trip`);
      }
    }
  }
});

test('looks: box layer behind only the active word, sweep karaoke fill, pop overshoot, upcoming dim, palette, word colour', () => {
  const words = RAW.slice(0, 5);
  const box = caps.buildAss(words, { c: { ...caps.CAPTION_PRESETS['boxed-word'].captions } });
  assert.match(box, /Style: CapBox,Montserrat ExtraBold,\d+,[^,]+,[^,]+,&H00ED3A7C,&H00000000,-1,0,0,0,100,100,0,0,3,/);
  const bl = dialogues(box, 'CapBox');
  assert.strictEqual(bl.length, dialogues(box).length, 'one box event per word event');
  for (const l of bl) { assert.match(l, /\\1a&HFF&\\3a&HFF&\\4a&HFF&/); assert.strictEqual((l.match(/\\3a&H00&/g) || []).length, 1, 'exactly one word boxed'); }
  // pop: from -> peak -> 100 on the active word only
  assert.match(dialogues(box)[0], /\\fscx92\\fscy92\\t\(0,72,\\fscx108\\fscy108\)\\t\(72,120,\\fscx100\\fscy100\)/);
  const sweep = caps.buildAss(words, { c: { ...caps.CAPTION_PRESETS['karaoke-sweep'].captions } });
  const sl = dialogues(sweep);
  assert.ok(sl.length >= 1 && sl.every(l => /\\kf\d+/.test(l)), 'one line event with \\kf fills');
  // fills add up to the line: \kf + \k centiseconds never exceed the event length
  for (const l of sl) { const p = l.split(','); const cs = [...l.matchAll(/\\kf?(\d+)/g)].reduce((a, m) => a + Number(m[1]), 0); assert.ok(cs <= Math.round((tsec(p[2]) - tsec(p[1])) * 100) + 1); }
  const pop = caps.buildAss(words, { c: { ...caps.CAPTION_PRESETS['pop-highlight'].captions } });
  const first = dialogues(pop)[0];
  assert.match(first, /\\1a&H66&/, 'upcoming words at 60% opacity');
  assert.match(first, /\\1a&H00&/, 'opacity back to the style');
  const pal = caps.buildAss(RAW, { c: { style: 'karaoke', palette: ['#00FF00', '#FF0000'] }, marks: [{ s: 4.05 }, { s: 7.6 }] });
  assert.match(pal, /\\c&H0000FF00&?\\fscx125\\fscy125\}\$700K|\\c&H0000FF00\\fscx125\\fscy125\}\$700K/);
  assert.match(pal, /\\c&H000000FF\\fscx125\\fscy125\}MONEY/);
  const own = caps.buildAss([{ w: 'hello', s: 0, e: 0.5, color: '#123456' }], { c: { style: 'karaoke' } });
  assert.match(own, /\\c&H00563412\}HELLO/);
  // emoji stay off in every look
  for (const p of Object.values(caps.CAPTION_PRESETS)) assert.strictEqual(p.captions.emoji, false);
  for (const p of Object.values(caps.CAPTION_PRESETS)) assert.strictEqual(p.captions.profanity, true, 'swear masking stays on');
});

test('timing: no line runs across a jump cut or past the next line, no overlapping words on screen', () => {
  // words straddling a cut at 2.0 s with no pause: the old chunker kept them on one line
  const ws = [['one', 1.2, 1.5], ['two', 1.55, 1.95], ['three', 2.0, 2.3], ['four', 2.35, 2.6]].map(([w, s, e]) => ({ w, s, e }));
  const before = caps.buildAss(ws, { c: { style: 'karaoke', wordsPerLine: 4 } });
  assert.strictEqual(dialogues(before).filter(l => /ONE/.test(l) && /THREE/.test(l)).length, 4, 'without cuts: one 4-word line');
  const after = caps.buildAss(ws, { c: { style: 'karaoke', wordsPerLine: 4 }, cuts: [1.98] });
  for (const l of dialogues(after)) {
    assert.ok(!(/ONE/.test(l) && /THREE/.test(l)), 'line split at the cut');
    const p = l.split(','); if (/ONE|TWO/.test(l)) assert.ok(tsec(p[2]) <= 1.98 + 0.005, 'pre-cut line ends at the cut');
  }
  // no two Cap events overlap in time (two lines drawn on top of each other)
  const plan = planEdit(analysis, JSON.parse(fs.readFileSync(path.join(STYLES, 'podcast-clip.json'), 'utf8')), {});
  for (const ass of [plan.ass, before, after]) {
    const ev = dialogues(ass).map(l => { const p = l.split(','); return [tsec(p[1]), tsec(p[2])]; }).sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < ev.length; i++) assert.ok(ev[i][0] >= ev[i - 1][1] - 0.006, `overlap at ${ev[i][0]}`);
  }
  // the engine passes its cuts to the captions and the live track keeps them
  assert.deepStrictEqual(plan.captionTrack.cuts || [], lc.cleanCuts(plan.cuts, plan.end));
});

test('timing: lines fit the safe width for the font (Montserrat ExtraBold at 3 words was 21 chars, too wide)', () => {
  assert.ok(caps.fitChars({ font: 'Montserrat ExtraBold' }, 1080, 106) < 21);
  assert.ok(caps.fitChars({ font: 'Anton' }, 1080, 106) >= 21, 'narrow fonts keep the old limit');
  const p = caps.lineParams({ font: 'Montserrat ExtraBold', wordsPerLine: 3 }, 1080, 1920);
  assert.strictEqual(p.maxChars, caps.fitChars({ font: 'Montserrat ExtraBold', wordsPerLine: 3 }, 1080, 106));
  assert.strictEqual(caps.lineParams({ maxChars: 30 }).maxChars, 30, 'an explicit limit wins');
  // the phrase style's default fade is an override tag, not text on screen
  assert.match(caps.buildAss(RAW.slice(0, 3), { c: { style: 'phrase' } }), /\{\\pos\(\d+,\d+\)\}\{\\fad\(60,0\)\}SO/);
  // italics and shadow offset are tags too
  assert.match(caps.buildAss(RAW.slice(0, 2), { c: { italics: true, shadowX: 4 } }), /,Cap,,0,0,0,,\{\\i1\\xshad4\\yshad0\}/);
});

test('normalizeTrack keeps the new look options, word colours and cuts, and still refuses junk', () => {
  const t = lc.normalizeTrack({ duration: 5, cuts: [2, 'x', -1, 9, 2], words: [{ w: 'a', s: 0, e: 0.3, color: '#ABCDEF' }, { w: 'b', s: 0.4, e: 0.6, color: 'red' }], captions: { style: 'box', boxColor: '#112233', upcomingAlpha: 500, wordPop: 300, palette: ['#00FF00', 'nope'] } });
  assert.deepStrictEqual(t.cuts, [2]);
  assert.strictEqual(t.words[0].color, '#ABCDEF'); assert.strictEqual(t.words[1].color, undefined);
  assert.strictEqual(t.captions.style, 'box'); assert.strictEqual(t.captions.upcomingAlpha, 100); assert.strictEqual(t.captions.wordPop, 150);
  assert.deepStrictEqual(t.captions.palette, ['#00FF00']);
  // an old track without the new fields still opens and builds (API stays backward compatible)
  const old = lc.normalizeTrack({ duration: 3, words: [{ w: 'hi', s: 0, e: 1 }], captions: { style: 'pop' } });
  assert.ok(!('cuts' in old)); assert.match(lc.assFor(old), /HI/);
});

const py = path.join(require('../paths.cjs').AGENT_APPS, 'viral-edit', '.venv', 'Scripts', 'python.exe');
const words = path.join(__dirname, '..', 'scripts', 'viral', 'words.py');
test('caption engine: overlap cleaning and the fallback chain (WhisperX -> fw-turbo -> fw-small)', { skip: !fs.existsSync(py) }, () => {
  const code = `import sys, json; sys.path.insert(0, r'${path.dirname(words).replace(/\\/g, '/')}'); import words as W
print(json.dumps(W.clean([{'w':'a','s':0.0,'e':0.5},{'w':'b','s':0.3,'e':0.6},{'w':' ','s':0.7,'e':0.8},{'w':'c','s':0.65,'e':0.64}])))`;
  const c = JSON.parse(execFileSync(py, ['-c', code], { stdio: ['ignore', 'pipe', 'ignore'] }).toString());
  assert.deepStrictEqual(c.map(w => w.w), ['a', 'b', 'c']);
  for (let i = 1; i < c.length; i++) assert.ok(c[i].s >= c[i - 1].e && c[i].e > c[i].s, 'ordered, no overlap, positive length');
  // 1.5 s of silence; force WhisperX and turbo to fail: fw-small answers and the info lists what failed
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'cap-eng-'));
  const wav = path.join(dir, 'quiet.wav');
  const n = 24000, b = Buffer.alloc(44 + n * 2); b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(16000, 24); b.writeUInt32LE(32000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  fs.writeFileSync(wav, b);
  const r = JSON.parse(execFileSync(py, [words, wav], { env: { ...process.env, CAPTIONS_TEST_FAIL: 'whisperx,fw-turbo', CAPTIONS_DEVICE: 'cpu', PYTHONWARNINGS: 'ignore' }, stdio: ['ignore', 'pipe', 'ignore'], timeout: 180000 }).toString());
  assert.strictEqual(r.info.engine, 'fw-small');
  assert.strictEqual(r.info.fallback.length, 2);
  assert.ok(Array.isArray(r.words));
  fs.rmSync(dir, { recursive: true, force: true });
});

const srtPy = path.join(require('../paths.cjs').AGENT_APPS, 'youtube-pipeline', '.venv', 'Scripts', 'python.exe');
test('faceless-srt: an output name outside the Windows code page still ends well', { skip: !fs.existsSync(srtPy) }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-srt-'));
  fs.mkdirSync(path.join(dir, 'faster_whisper'));
  fs.writeFileSync(path.join(dir, 'faster_whisper', '__init__.py'), [
    'from types import SimpleNamespace as N',
    'class WhisperModel:',
    '    def __init__(self, *a, **k): pass',
    '    def transcribe(self, *a, **k): return [N(start=0.0, end=1.0, text="hello")], N(language="en", duration=1.0)', ''].join('\n'));
  const video = path.join(dir, 'What now\uFF1F [id].mp4'), out = path.join(dir, 'What now\uFF1F [id].srt');
  fs.writeFileSync(video, 'x');
  const env = { ...process.env, PYTHONPATH: dir }; delete env.PYTHONIOENCODING; delete env.PYTHONUTF8;
  const said = execFileSync(srtPy, [path.join(__dirname, '..', 'faceless-srt.py'), video, out, 'small'], { env, encoding: 'utf8', timeout: 60000 });
  assert.ok(said.includes('out=' + out), said);
  assert.match(fs.readFileSync(out, 'utf8'), /hello/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a line after a long stretch of only music is listened to on its own, so it is not put many seconds early', { skip: !fs.existsSync(py) }, () => {
  const code = [
    'import sys, json; sys.dont_write_bytecode = True; sys.path.insert(0, sys.argv[1]); import words as w',
    'chunks = [{"start": 4.1, "end": 30.3, "segments": [(4.1, 6.1), (8.1, 10.2), (11.5, 17.6), (28.1, 30.3)]}, {"start": 32.1, "end": 41.7, "segments": [(32.1, 34.3), (36.1, 41.7)]}]',
    'first = [{"start": 4.1, "end": 30.3, "text": "one two three four five six seven eight nine ten"}, {"start": 32.1, "end": 41.7, "text": "the last line"}]',
    'class V: pass',
    'class M:',
    '    def __init__(self, texts): self.vad_model = V(); self.texts = texts',
    '    def transcribe(self, audio, batch_size=0, language=None):',
    '        return {"segments": [{"start": c["start"], "end": c["end"], "text": t} for c, t in zip(self.vad_model.merge_chunks(), self.texts)]}',
    'go = lambda texts: [[s["start"], s["text"]] for s in w._split_at_gaps(M(texts), None, first, chunks, 8, "en")]',
    'print(json.dumps({"good": go(["one two three four five six", "seven eight nine ten"]), "lost": go(["one two", ""])}))',
  ].join('\n');
  const r = JSON.parse(execFileSync(py, ['-c', code, path.join(__dirname, '..', 'scripts', 'viral')], { stdio: ['ignore', 'pipe', 'ignore'] }).toString());
  assert.deepEqual(r.good, [[4.1, 'one two three four five six'], [28.1, 'seven eight nine ten'], [32.1, 'the last line']]);
  assert.deepEqual(r.lost.map((x) => x[0]), [4.1, 32.1], 'the pieces lost words, so the whole chunk is kept');
});
