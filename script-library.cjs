'use strict';
// Script library (upgrade 3, "scripts built from proven hits").
// Studio IQ outliers in the owner's niches (or any link he pastes) -> transcript (YouTube captions with yt-dlp
// first, local faster-whisper from agent-apps/viral-edit/.venv when a video has none) -> measured numbers
// (length, words, words per second, the real opening words) -> the local 27B labels the structure (hook
// type, one idea, proof, payoff, call to action, beats). New scripts are written by the 27B from one chosen
// structure plus the newest findings and an optional kit, then checked against that structure by rules.
//
// Store: %APPDATA%/CommandCenter/script-library.json (+ transcripts/ cache next to it). A readable copy is
// written to the vault agent area (Script Library.md) through vault-guard.cjs.
// Read only on YouTube: nothing is posted. Never invents a structure: when the 27B cannot run the entry
// keeps its measured numbers and a rules-only hook label, marked as such.
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { nodeRuntime, nodeEnv } = require('./node-runtime.cjs'); // yt-dlp runs YouTube's player code in Node

const LIB_FILE = 'script-library.json';
const NOTE_REL = require('./vault-layout.cjs').names().scripts;
const HOME = require('node:os').homedir();
const YTDLP = process.env.CC_YTDLP || require('./paths.cjs').YTDLP;
const WHISPER_PY = path.join(require('./paths.cjs').AGENT_APPS, 'viral-edit', '.venv', 'Scripts', 'python.exe');
const HOOK_TYPES = ['question', 'number', 'story', 'bold claim', 'direct address', 'scene-setting', 'curiosity gap', 'statement'];
const PARTS = ['hook', 'setup', 'idea', 'proof', 'turn', 'payoff', 'cta'];

const noDash = (s) => String(s == null ? '' : s).replace(/\s*[\u2014\u2013]\s*/g, ', ');
const clip = (s, n) => noDash(s).replace(/\s+/g, ' ').trim().slice(0, n);

/** Any YouTube link or bare id -> 11-char id, or null. */
function videoIdFrom(s) {
  const t = String(s || '').trim();
  if (/^[\w-]{11}$/.test(t)) return t;
  const m = /(?:[?&]v=|youtu\.be\/|\/shorts\/|\/embed\/|\/live\/)([\w-]{11})/.exec(t);
  return m ? m[1] : null;
}

/** yt-dlp: English captions only (manual first, auto as well), json3, plus the info json. Read only. */
function captionArgs(id, dir) {
  return ['--skip-download', '--no-playlist', '--write-info-json', '--write-subs', '--write-auto-subs', '--sub-langs', 'en,en-US,en-GB,en-orig',
    '--sub-format', 'json3', '--sleep-requests', '1', '--sleep-subtitles', '2', '--no-warnings', '--no-progress', '-o', path.join(dir, '%(id)s.%(ext)s'), 'https://www.youtube.com/watch?v=' + id];
}
/** yt-dlp: audio of the first maxSec seconds for Whisper (only when there are no captions). */
function audioArgs(id, dir, maxSec = 900, nodeExe = nodeRuntime().bin) {
  return ['--no-playlist', '--js-runtimes', 'node:' + nodeExe, '-f', 'ba[ext=m4a]/ba', '--download-sections', `*0-${maxSec}`, '--sleep-requests', '1', '--no-warnings', '--no-progress', '-o', path.join(dir, '%(id)s.audio.%(ext)s'), 'https://www.youtube.com/watch?v=' + id];
}

/** The caption file to use: manual English first, then en-US/en-GB, then the original-language auto track. */
function pickCaptionFile(files, id) {
  const order = ['.en.json3', '.en-US.json3', '.en-GB.json3', '.en-orig.json3'];
  for (const suf of order) { const f = files.find((x) => x === id + suf); if (f) return f; }
  return files.find((x) => x.startsWith(id + '.') && x.endsWith('.json3')) || null;
}

/** YouTube json3 -> [{t, end, text}] for the whole video (auto-caption roll-up lines are skipped). */
function parseJson3(text) {
  let j; try { j = JSON.parse(text); } catch { return []; }
  const ev = (j.events || []).filter((e) => e.segs && e.tStartMs != null);
  const out = [];
  for (const e of ev) {
    const s = e.segs.map((x) => x.utf8 || '').join('').replace(/\s+/g, ' ').trim();
    if (!s || /^\[(music|applause|laughter)\]$/i.test(s)) continue;
    const t = e.tStartMs / 1000, end = (e.tStartMs + (e.dDurationMs || 2000)) / 1000;
    const prev = out[out.length - 1];
    if (prev && prev.text === s) continue;
    out.push({ t: Math.round(t * 10) / 10, end: Math.round(end * 10) / 10, text: s });
  }
  return out;
}

const WORDS = (s) => String(s || '').split(/\s+/).filter((w) => /[a-z0-9]/i.test(w));
const CTA_RE = /\b(subscribe|like (this|the) video|hit (the )?like|comment (below|down)|let me know|link (is )?in the description|check out|follow (me|us)|join (the|my|our)|patreon|newsletter|turn on (the )?(bell|notifications)|see you (next|in the next)|watch (this|the) next|share (this|it))\b/i;
const QW = /^(how|what|why|when|where|who|which|is|are|can|could|does|do|did|will|would|have you|ever wonder)\b/i;
const NUMW = /\b(\d[\d,.]*|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|twenty|thirty|fifty|hundred|thousand|million|billion)\b/i;
const STORY = /\b(i was|when i|one day|years ago|back in (the )?\d|in (18|19|20)\d\d|once upon|it was (a|the|late|early)|my (dad|mom|father|mother|friend))\b/i;
const BOLD = /\b(most|biggest|greatest|never|everyone|nobody|no one|secret|truth|wrong|lie|lied|actually|really owns|best|worst|only)\b/i;
const SCENE = /\b(tonight|close your eyes|get comfortable|settle in|welcome (back )?to|relax|breathe|let'?s begin|drift)\b/i;
const GAP = /\b(but (then|what)|until|here'?s (why|how|what)|nobody knows|no one knows|the reason|turns out|what happened next|find out)\b/i;

/** Rules-only hook label from the real opening words (used for the check and when the 27B is not available). */
function ruleHook(text) {
  const t = String(text || '').trim(); const first = WORDS(t).slice(0, 25).join(' ');
  if (/\?/.test(first) || QW.test(first)) return { type: 'question', why: 'opens with a question' };
  if (SCENE.test(first)) return { type: 'scene-setting', why: 'sets a calm scene and invites the viewer in' };
  if (STORY.test(first)) return { type: 'story', why: 'opens inside a story (a time, a person, a moment)' };
  if (GAP.test(first)) return { type: 'curiosity gap', why: 'holds back what happened or why' };
  if (BOLD.test(first)) return { type: 'bold claim', why: 'opens with a strong claim' };
  if (NUMW.test(WORDS(first).slice(0, 10).join(' '))) return { type: 'number', why: 'puts a number up front' };
  if (/\b(you|your)\b/i.test(WORDS(first).slice(0, 10).join(' '))) return { type: 'direct address', why: 'talks straight to the viewer' };
  return { type: 'statement', why: 'opens with a plain statement' };
}

/** Measured numbers only (no model): length, words, words per second, opening words, call-to-action lines. */
function metrics(segs, durationSec = null) {
  if (!segs.length) return null;
  const words = segs.reduce((a, s) => a + WORDS(s.text).length, 0);
  const start = segs[0].t, end = Math.max(...segs.map((s) => s.end));
  const speechSec = Math.max(1, end - start);
  const hookSegs = segs.filter((s) => s.t < start + 15);
  const hook = hookSegs.map((s) => s.text).join(' ').replace(/\s+/g, ' ').trim();
  const len = Number(durationSec) || Math.round(end);
  const ctas = segs.filter((s) => CTA_RE.test(s.text)).map((s) => ({ t: s.t, at: Math.round(s.t / len * 100), text: clip(s.text, 160) })).slice(0, 8);
  return {
    lengthSec: Math.round(len), words, speechSec: Math.round(speechSec), wordsPerSecond: Math.round(words / speechSec * 100) / 100,
    firstWordsAt: start, hook: clip(hook, 400), hookWords: WORDS(hook).length, ctaLines: ctas, lines: segs.length,
  };
}

/** A compact transcript for the model: the opening, 12 evenly spaced samples of the body, the ending. */
function condensed(segs, { headSec = 45, tailSec = 60, samples = 12, sampleWords = 70 } = {}) {
  if (!segs.length) return '';
  const end = segs[segs.length - 1].end;
  const at = (s) => `[${Math.floor(s.t / 60)}:${String(Math.floor(s.t % 60)).padStart(2, '0')}]`;
  const head = segs.filter((s) => s.t < segs[0].t + headSec);
  const tail = segs.filter((s) => s.t > end - tailSec && !head.includes(s));
  const body = segs.filter((s) => !head.includes(s) && !tail.includes(s));
  const out = ['OPENING:', head.map((s) => s.text).join(' ')];
  if (body.length) {
    out.push('BODY SAMPLES:');
    const step = Math.max(1, Math.floor(body.length / samples));
    for (let i = 0; i < body.length && out.length < samples + 3; i += step) {
      const run = []; let n = 0;
      for (let k = i; k < body.length && n < sampleWords; k++) { run.push(body[k].text); n += WORDS(body[k].text).length; }
      out.push(at(body[i]) + ' ' + run.join(' '));
    }
  }
  if (tail.length) out.push('ENDING:', tail.map((s) => s.text).join(' '));
  return out.join('\n').slice(0, 9000);
}

function structureMessages(entry, segs) {
  const m = entry.metrics;
  return [
    { role: 'system', content: 'You break proven YouTube videos into a reusable script structure for a creator. Use only the transcript given. Plain words, no em dashes. Reply with one JSON object only.' },
    { role: 'user', content: [
      `Video: "${entry.title}" by ${entry.channel || 'unknown'}${entry.multiple ? `, ${entry.multiple}x its channel's usual views` : ''}.`,
      `Measured: ${m.lengthSec} s long, ${m.words} words, ${m.wordsPerSecond} words a second, first words at ${m.firstWordsAt} s.`,
      'Transcript (opening, evenly spaced samples, ending):', condensed(segs),
      `Return JSON exactly like {"hookType":"one of: ${HOOK_TYPES.join(', ')}","hookWhy":"one sentence: what the opening does to keep a cold viewer","oneIdea":"the single idea the whole video serves, one sentence","proof":["how the video backs the idea up, 2 to 4 short items"],"payoff":"what the viewer gets by the end, one sentence","cta":"what the video asks the viewer to do, or none","beats":[{"part":"one of: ${PARTS.join(', ')}","at":0,"summary":"one sentence"}],"reuse":"one sentence: how to reuse this structure for a new topic"}`,
      'beats: 4 to 8 in order, "at" is the percent of the video where the beat starts (0 to 100). Describe the structure, do not copy long passages.',
    ].join('\n\n') },
  ];
}

function firstJsonObject(text) {
  const t = String(text || ''); const i = t.indexOf('{'), j = t.lastIndexOf('}');
  if (i < 0 || j <= i) return null;
  try { return JSON.parse(t.slice(i, j + 1)); } catch { return null; }
}

/** The model's structure, cleaned; null when it is not usable. */
function parseStructure(text) {
  const o = firstJsonObject(text); if (!o) return null;
  const hookType = HOOK_TYPES.includes(String(o.hookType || '').toLowerCase()) ? String(o.hookType).toLowerCase() : null;
  const beats = (Array.isArray(o.beats) ? o.beats : []).map((b) => ({ part: PARTS.includes(String(b && b.part).toLowerCase()) ? String(b.part).toLowerCase() : 'idea', at: Math.max(0, Math.min(100, Math.round(Number(b && b.at) || 0))), summary: clip(b && b.summary, 220) })).filter((b) => b.summary).sort((a, b) => a.at - b.at);
  const s = { hookType, hookWhy: clip(o.hookWhy, 240), oneIdea: clip(o.oneIdea, 260), proof: (Array.isArray(o.proof) ? o.proof : []).map((p) => clip(p, 200)).filter(Boolean).slice(0, 5), payoff: clip(o.payoff, 240), cta: clip(o.cta, 200) || 'none', beats, reuse: clip(o.reuse, 260) };
  if (!s.hookType || !s.oneIdea || s.beats.length < 3) return null;
  return s;
}

/** The structure as plain lines for another prompt (Faceless script, Clips hooks). */
function structureText(e) {
  if (!e || !e.structure) return '';
  const s = e.structure, m = e.metrics || {};
  return [
    `Proven structure from "${e.title}" (${e.channel || ''}${e.multiple ? ', ' + e.multiple + 'x its channel median' : ''}):`,
    `- Hook type: ${s.hookType} (${s.hookWhy})`, `- Real opening: "${clip(m.hook, 200)}"`,
    `- One idea: ${s.oneIdea}`, `- Proof: ${s.proof.join('; ')}`, `- Payoff: ${s.payoff}`, `- Call to action: ${s.cta}`,
    `- Beats in order: ${s.beats.map((b) => `${b.part} at ${b.at}%`).join(', ')}`,
    `- Pace: ${m.wordsPerSecond} words a second`,
  ].join('\n');
}

function kitText(kit) {
  if (!kit) return '';
  const ok = (v) => v && !/^TODO/i.test(String(v));
  return [`Kit: ${kit.name} (${kit.kind || 'kit'}).`, ok(kit.about) ? 'About: ' + clip(kit.about, 300) : '', ok(kit.voice && kit.voice.tone) ? 'Voice and tone: ' + clip(kit.voice.tone, 300) : '', ok(kit.backstory) ? 'Backstory: ' + clip(kit.backstory, 500) : ''].filter(Boolean).join('\n');
}

// Known issue 7: the length target used the SOURCE video's human pace (2.14 words a second for the sleep
// outlier), but the app speaks scripts with Kokoro, which reads about 3.5 words a second (am_adam at speed 1.1,
// the Faceless default: 3.56, 3.38 and 3.61 on the 3 real sleep scripts, docs/evolve/sleep-length-proof/).
// So a script that "ran 45% long" by words was really 13 to 16% short once spoken. The target is now the
// speaking voice's pace times the wanted seconds.
const SPOKEN_WPS = 3.5;
// Words held to 5%: Kokoro's own pace varies about 5% script to script (3.38 to 3.69 a second), so 5% on
// words keeps the spoken length inside 10%.
const LENGTH_TOLERANCE = 0.05;
function targetWords(entry, lengthSec, wps = SPOKEN_WPS) { return Math.max(20, Math.round((Number(lengthSec) || 45) * (Number(wps) || SPOKEN_WPS))); }

/** Over the target: drop whole sentences from the end of the longest middle beats (never the hook or the
 *  call to action, at least one sentence kept per beat) until the words are within the tolerance. */
function trimToLength(script, want, tol = LENGTH_TOLERANCE) {
  const count = (b) => WORDS(b.narration).length;
  const total = () => script.beats.reduce((a, b) => a + count(b), 0);
  const cap = Math.floor(want * (1 + tol * 0.8));
  let trimmed = 0;
  for (let guard = 0; total() > cap && guard < 400; guard++) {
    const mids = script.beats.map((b, i) => ({ b, i })).filter(({ b, i }) => i > 0 && b.part !== 'cta' && (b.narration.match(/[^.!?]+[.!?]+["')\]]*\s*/g) || []).length > 1);
    if (!mids.length) break;
    const { b } = mids.sort((x, y) => count(y.b) - count(x.b))[0];
    const sents = b.narration.match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g) || [b.narration];
    const last = sents.pop();
    if (total() - WORDS(last).length < want * (1 - tol)) break; // would undershoot: stop
    b.narration = sents.join('').trim(); trimmed++;
  }
  return trimmed;
}

function scriptMessages({ entry, topic, niche = '', lengthSec = 45, findings = '', kit = null }) {
  const words = targetWords(entry, lengthSec);
  const parts = entry.structure.beats.map((b) => b.part).filter((p, i, a) => p !== a[i - 1]); // repeats kept: proof, turn, proof
  return [
    { role: 'system', content: 'You write YouTube scripts that follow one proven structure taken from a real outlier video. Plain spoken words, no em dashes, no hashtags. Never invent facts, numbers, names or quotes: where a fact is needed write [CHECK: what to verify]. Reply with one JSON object only.' },
    { role: 'user', content: [
      `Topic: ${topic}`, niche ? `Niche: ${niche}` : '', structureText(entry), kitText(kit), findings ? String(findings).trim() : '',
      `Write a new script on the topic with the same structure: a ${entry.structure.hookType} hook, then the beats in the same order (${parts.join(', ')}), for ${lengthSec} seconds of narration. The app's voice reads about ${SPOKEN_WPS} words a second, so write ${words} words of narration in total (between ${Math.round(words * 0.97)} and ${Math.round(words * 1.03)}). The source was spoken at ${entry.metrics.wordsPerSecond} words a second: match its calm or fast feel with sentence length, not with fewer words.`,
      STORY_NICHE.test(niche || entry.niche || '') ? 'This is a story: proof beats are concrete details the listener can picture (sounds, objects, what someone does), not facts to verify, and no [CHECK] markers for made-up story details.' : 'Every proof beat needs something a viewer can check: a real number, date or name you are sure of, or a [CHECK: what to verify] marker. A vague line like "the sales went up" is not proof.',
      `That is about ${Math.round(words / Math.max(1, parts.length))} words for each of the ${parts.length} beats. Normal sentence case, full sentences.`,
      'Do not copy sentences from the source video. Keep the call to action the same kind as the source (or none when it has none).',
      `Return {"title":"...","hook":"the first line, spoken","beats":[{"part":"one of: ${PARTS.join(', ')}","narration":"...","visual":"what is on screen"}],"cta":"... or none"}. The first beat is the hook.`,
    ].filter(Boolean).join('\n\n') },
  ];
}

function parseScript(text) {
  const o = firstJsonObject(text); if (!o) return null;
  const beats = (Array.isArray(o.beats) ? o.beats : []).map((b) => ({ part: PARTS.includes(String(b && b.part).toLowerCase()) ? String(b.part).toLowerCase() : 'idea', narration: clip(b && b.narration, 1200), visual: clip(b && b.visual, 300) })).filter((b) => b.narration);
  if (beats.length < 2) return null;
  return { title: clip(o.title, 120), hook: clip(o.hook || beats[0].narration, 300), beats, cta: clip(o.cta, 240) || 'none' };
}

/** Rules check of a written script against its structure (shown next to the script, plus the owner's own read). */
const STORY_NICHE = /sleep|stor(y|ies)|fiction/i;

function checkScript(script, entry, lengthSec = 45, { niche = '' } = {}) {
  const want = targetWords(entry, lengthSec);
  const words = script.beats.reduce((a, b) => a + WORDS(b.narration).length, 0);
  const seq = script.beats.map((b) => b.part).filter((p, i, a) => p !== a[i - 1]);
  const src = entry.structure.beats.map((b) => b.part).filter((p, i, a) => p !== a[i - 1]);
  // Longest common subsequence: one skipped source beat costs one beat, not every beat after it.
  const lcs = Array.from({ length: seq.length + 1 }, () => new Array(src.length + 1).fill(0));
  for (let i = 1; i <= seq.length; i++) for (let j = 1; j <= src.length; j++) lcs[i][j] = seq[i - 1] === src[j - 1] ? lcs[i - 1][j - 1] + 1 : Math.max(lcs[i - 1][j], lcs[i][j - 1]);
  const k = lcs[seq.length][src.length];
  const order = k / src.length;
  // Proof beats must carry something checkable: a number, a name mid-sentence, or a [CHECK: ...] marker.
  const proofs = script.beats.filter((b) => b.part === 'proof');
  const specific = (t) => /\d|\[CHECK/i.test(t) || /[a-z,]\s+(?:'|")?[A-Z][a-z]/.test(String(t || ''));
  const solid = proofs.filter((b) => specific(b.narration)).length;
  const story = STORY_NICHE.test(niche || entry.niche || '');
  const hook = ruleHook(script.hook);
  const ruleTypes = ['question', 'number', 'story', 'scene-setting', 'direct address'];
  const srcCta = entry.structure.cta && !/^none\b/i.test(entry.structure.cta);
  const hasCta = (script.cta && !/^none\b/i.test(script.cta)) || script.beats.some((b) => b.part === 'cta');
  const checks = [
    { name: 'starts with the hook', ok: script.beats[0].part === 'hook', detail: 'first beat: ' + script.beats[0].part },
    { name: 'beats follow the source order', ok: order >= 0.6, detail: `${k} of ${src.length} source beats in order (${src.join(' > ')})` },
    { name: 'proof is specific', ok: story || solid === proofs.length, detail: (proofs.length ? `${solid} of ${proofs.length} proof beats carry a number, a name or a [CHECK] marker` : 'no proof beats') + (story ? ' (story niche: not required, read it yourself)' : '') },
    { name: 'length fits the pace', ok: Math.abs(words - want) <= want * LENGTH_TOLERANCE, detail: `${words} words, target ${want} (the voice reads ${SPOKEN_WPS} a second for ${lengthSec} s, so about ${Math.round(words / SPOKEN_WPS)} s spoken; within ${LENGTH_TOLERANCE * 100}% is ${Math.ceil(want * (1 - LENGTH_TOLERANCE))} to ${Math.floor(want * (1 + LENGTH_TOLERANCE))})` },
    { name: 'hook type', ok: ruleTypes.includes(entry.structure.hookType) ? hook.type === entry.structure.hookType : true, detail: `source ${entry.structure.hookType}, rules read the new hook as ${hook.type}${ruleTypes.includes(entry.structure.hookType) ? '' : ' (not rule-checkable, read it yourself)'}` },
    { name: 'call to action matches', ok: srcCta === !!hasCta, detail: `source ${srcCta ? 'asks for something' : 'has none'}, script ${hasCta ? 'asks' : 'has none'}` },
  ];
  return { ok: checks.every((c) => c.ok), words, target: want, checks };
}

/** Prompt block for Clips hooks: the hook types that real outliers used, with their real openings. */
function hookBlock(dataDir, max = 5) {
  if (process.env.CC_SCRIPTLIB === 'off') return '';
  let lib; try { lib = JSON.parse(fs.readFileSync(path.join(dataDir, LIB_FILE), 'utf8')); } catch { return ''; }
  const done = (lib.structures || []).filter((e) => e.structure && e.metrics).sort((a, b) => (b.multiple || 0) - (a.multiple || 0)).slice(0, max);
  if (!done.length) return '';
  return ['Hooks that worked on real outliers (script library; reuse the move, not the words):', ...done.map((e) => `- ${e.structure.hookType} (${e.multiple || '?'}x, "${clip(e.title, 60)}"): ${e.structure.hookWhy}`)].join('\n');
}

/** One structure as a prompt block, read from disk (for Faceless). '' when missing. */
function structureBlock(dataDir, id) {
  let lib; try { lib = JSON.parse(fs.readFileSync(path.join(dataDir, LIB_FILE), 'utf8')); } catch { return ''; }
  return structureText((lib.structures || []).find((e) => e.id === id && e.structure));
}

function noteText(lib, now = new Date()) {
  const rows = (lib.structures || []).slice().sort((a, b) => (b.multiple || 0) - (a.multiple || 0));
  const L = ['---', 'title: "Script Library"', 'type: research', 'tags: [research, scripts, agent-log]', `updated: ${now.toISOString().slice(0, 10)}`, '---', '',
    '# Script Library', '',
    'Structures of real outlier videos in your niches, made by Mission Control (script-library.cjs). Transcripts come from YouTube captions (yt-dlp) or local Whisper; numbers are measured; the structure labels come from the local chat model unless marked "rules only". New scripts are written from one structure in YouTube > Scripts.', ''];
  for (const e of rows) {
    const m = e.metrics || {}; const s = e.structure;
    L.push(`## ${clip(e.title, 100)}`, `- Source: [${e.channel || 'YouTube'}](https://www.youtube.com/watch?v=${e.id})${e.multiple ? `, ${e.multiple}x channel median` : ''}${e.niche ? ', niche ' + e.niche : ''}; transcript from ${e.transcriptFrom || 'n/a'}`,
      `- Measured: ${m.lengthSec || '?'} s, ${m.words || '?'} words, ${m.wordsPerSecond || '?'} words a second, first words at ${m.firstWordsAt ?? '?'} s`,
      `- Opening: "${clip(m.hook, 240)}"`);
    if (s) L.push(`- Hook: ${s.hookType} (${s.hookWhy})`, `- One idea: ${s.oneIdea}`, `- Proof: ${s.proof.join('; ')}`, `- Payoff: ${s.payoff}`, `- Call to action: ${s.cta}`, `- Beats: ${s.beats.map((b) => `${b.part} ${b.at}%`).join(' > ')}`, `- Structure by: ${e.method}`);
    else L.push(`- Hook (rules only, the chat model has not run yet): ${e.ruleHook ? e.ruleHook.type : '?'}`);
    L.push('');
  }
  const scripts = (lib.scripts || []).slice(-10).reverse();
  if (scripts.length) {
    L.push('## Scripts written', '');
    for (const sc of scripts) L.push(`- ${sc.at.slice(0, 10)} "${clip(sc.script.title, 90)}" on ${clip(sc.topic, 80)}, from "${clip(sc.fromTitle, 60)}", check ${sc.check.ok ? 'passed' : 'flagged'} (${sc.check.words} of ${sc.check.target} words)`);
  }
  return L.join('\n') + '\n';
}

/** Wait while ComfyUI is running someone's render (the 27B starves while it does). Never cancels anything. */
async function waitForGpu({ fetchImpl = globalThis.fetch, base = require('./comfy-address.cjs').BASE, maxWaitMs = 45 * 60000, pollMs = 30000, onWait = () => {}, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), signal = null } = {}) {
  const t0 = Date.now();
  for (;;) {
    let n = 0;
    try { const q = await (await fetchImpl(base + '/queue', { signal: AbortSignal.timeout(5000) })).json(); n = (q.queue_running || []).length + (q.queue_pending || []).length; } catch { n = 0; }
    if (!n) n = (await require('./outside-gpu.cjs').outsideJobs({ fetchImpl })).count; // Comfy Desktop shares the card
    if (!n) return { ok: true, waitedMs: Date.now() - t0 };
    if (signal && signal.aborted) return { ok: false, error: 'Stopped.' };
    if (Date.now() - t0 >= maxWaitMs) return { ok: false, busy: true, error: `The GPU stayed busy with another render for ${Math.round(maxWaitMs / 60000)} minutes, so the local chat model was not asked. Nothing was cancelled; try again when it finishes.` };
    onWait(`Waiting for the GPU: another render is running in ComfyUI (${Math.round((Date.now() - t0) / 60000)} min so far)`);
    await sleep(pollMs);
  }
}

function defaultRun(exe, args, { timeoutMs = 300000 } = {}) {
  return new Promise((resolve) => execFile(exe, args, { env: nodeEnv(), windowsHide: true, maxBuffer: 64 * 1024 * 1024, timeout: timeoutMs }, (err, out, errOut) => resolve({ code: err ? (err.code ?? 1) : 0, stdout: String(out || ''), stderr: String(errOut || '') })));
}

/**
 * createScriptLibrary({dataDir, chat, run, ytdlp, whisperPython, whisperScript, gate, vaultWrite, kits, findings, now})
 * chat(messages, {maxTokens, temperature}) -> {text, model}; gate() -> {ok} (waits on the GPU).
 */
function createScriptLibrary({ dataDir, chat = null, run = defaultRun, ytdlp = YTDLP, whisperPython = WHISPER_PY, whisperScript = path.join(__dirname, 'scripts', 'script-library-whisper.py'), gate = (o) => waitForGpu(o), vaultWrite = null, kits = null, findings = () => '', now = () => Date.now(), log = () => {},
  speech = null }) { // speech.cjs: hears a video without captions when the Python engine is not on this PC
  const file = path.join(dataDir, LIB_FILE);
  const tdir = path.join(dataDir, 'script-library', 'transcripts');
  const load = () => { try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); return { version: 1, structures: j.structures || [], scripts: j.scripts || [] }; } catch { return { version: 1, structures: [], scripts: [] }; } };
  let lib = load();
  const save = () => {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(lib, null, 1)); fs.renameSync(tmp, file);
    if (vaultWrite) { try { vaultWrite(NOTE_REL, noteText(lib, new Date(now()))); } catch (e) { log('vault note not written: ' + e.message); } }
  };
  const get = (id) => lib.structures.find((e) => e.id === id) || null;

  /** Transcript for one video: cached JSON, else captions, else Whisper on the first 15 minutes. */
  async function transcript(id, { allowWhisper = true, onStep = () => {} } = {}) {
    fs.mkdirSync(tdir, { recursive: true });
    const cache = path.join(tdir, id + '.json');
    if (fs.existsSync(cache)) return JSON.parse(fs.readFileSync(cache, 'utf8'));
    const work = path.join(tdir, '_work', id); fs.mkdirSync(work, { recursive: true });
    onStep('Reading captions with yt-dlp');
    let r = await run(ytdlp, captionArgs(id, work), { timeoutMs: 180000 });
    if (/429|too many requests/i.test(r.stderr) && !(fs.existsSync(work) && pickCaptionFile(fs.readdirSync(work), id))) {
      onStep('YouTube said too many requests: waiting 45 s, then one more try'); await new Promise((ok) => setTimeout(ok, 45000));
      r = await run(ytdlp, captionArgs(id, work), { timeoutMs: 180000 });
      if (/429|too many requests/i.test(r.stderr) && !pickCaptionFile(fs.readdirSync(work), id)) throw new Error('YouTube is rate limiting caption downloads right now (HTTP 429). Try again in a few minutes.');
    }
    let info = {}; try { info = JSON.parse(fs.readFileSync(path.join(work, id + '.info.json'), 'utf8')); } catch { /* none */ }
    const files = fs.existsSync(work) ? fs.readdirSync(work) : [];
    const cap = pickCaptionFile(files, id);
    let segs = [], from = null;
    if (cap) { segs = parseJson3(fs.readFileSync(path.join(work, cap), 'utf8')); from = (info.subtitles && Object.keys(info.subtitles).some((k) => /^en/.test(k)) ? 'YouTube captions' : 'YouTube auto captions') + ' (yt-dlp)'; }
    if (!segs.length && allowWhisper) {
      const viaApp = !fs.existsSync(whisperPython);
      if (viaApp && !(speech && speech.ready())) throw Object.assign(new Error('This video has no captions we can read, and the word listener is not on this PC yet. Press Get helpers, then try again.'), { need: ['speech'] });
      onStep('No captions, so it listens to the first 15 minutes instead');
      const a = await run(ytdlp, audioArgs(id, work), { timeoutMs: 600000 });
      const audio = fs.readdirSync(work).find((x) => x.startsWith(id + '.audio.'));
      if (!audio) throw new Error('This video has no captions and its sound could not be read: ' + clip(a.stderr.split(/\r?\n/).filter(Boolean).pop(), 200));
      if (viaApp) {
        onStep('Listening for the words');
        const h = await speech.hear(path.join(work, audio), { onProgress: (m) => onStep(`Listening for the words. ${Math.round(m.p * 100)}% done.`) });
        if (!h.ok) throw new Error(h.error);
        segs = h.segments.map((s) => ({ t: Math.round(s.start * 10) / 10, end: Math.round(s.end * 10) / 10, text: s.text })).filter((s) => s.text);
        from = `heard on this PC (first ${Math.round(h.duration || 0)} s)`;
      } else {
      const busy = !(await gate({ maxWaitMs: 0 })).ok;
      onStep(`Transcribing with local Whisper (${busy ? 'CPU, the GPU is busy' : 'GPU'})`);
      const w = await run(whisperPython, [whisperScript, path.join(work, audio), busy ? 'cpu' : 'auto'], { timeoutMs: 3600000 });
      const line = w.stdout.split(/\r?\n/).filter((l) => l.startsWith('{')).pop();
      if (!line) throw new Error('Whisper did not return a transcript: ' + clip(w.stderr.split(/\r?\n/).filter(Boolean).pop(), 200));
      const j = JSON.parse(line); segs = (j.segments || []).map((s) => ({ t: Math.round(s.start * 10) / 10, end: Math.round(s.end * 10) / 10, text: String(s.text).trim() })).filter((s) => s.text);
      from = `local Whisper ${j.model || ''} on ${j.device || '?'} (first ${Math.round(j.duration || 0)} s)`.replace(/\s+/g, ' ');
      }
    }
    if (!segs.length) throw new Error(cap ? 'The captions were empty.' : 'No English captions on this video' + (r.code ? ': ' + clip(r.stderr.split(/\r?\n/).filter(Boolean).pop(), 200) : '.'));
    const t = { id, title: info.title || '', channel: info.channel || info.uploader || '', durationSec: info.duration || null, from, segments: segs, at: new Date(now()).toISOString() };
    fs.writeFileSync(cache, JSON.stringify(t));
    try { fs.rmSync(work, { recursive: true, force: true }); } catch { /* cache only */ }
    return t;
  }

  /** Add (or refresh) one video: transcript and measured numbers; meta from Studio IQ when known. */
  async function add(input, { onStep = () => {}, allowWhisper = true } = {}) {
    const id = videoIdFrom(input && (input.id || input.url || input));
    if (!id) return { ok: false, error: 'Not a YouTube link or video id.' };
    const t = await transcript(id, { onStep, allowWhisper });
    const meta = typeof input === 'object' ? input : {};
    const m = metrics(t.segments, meta.durationSec || t.durationSec);
    const prev = get(id);
    const e = { ...(prev || {}), id, url: 'https://www.youtube.com/watch?v=' + id, title: clip(meta.title || t.title || (prev && prev.title) || id, 200), channel: clip(meta.channel || t.channel || '', 120), multiple: meta.multiple != null ? Math.round(Number(meta.multiple) * 10) / 10 : (prev ? prev.multiple : null), niche: meta.niche || (prev && prev.niche) || null, views: meta.views || (prev && prev.views) || null, from: meta.from || (prev && prev.from) || 'pasted link', transcriptFrom: t.from, metrics: m, ruleHook: ruleHook(m.hook), addedAt: (prev && prev.addedAt) || new Date(now()).toISOString() };
    if (!prev) lib.structures.push(e); else Object.assign(prev, e);
    save();
    return { ok: true, entry: get(id) };
  }

  /** The 27B labels the structure. Waits for the GPU first; one retry at a lower temperature. */
  async function structure(id, { onStep = () => {} } = {}) {
    const e = get(id); if (!e) return { ok: false, error: 'Add the video first.' };
    if (!chat) return { ok: false, error: 'The local model is not set up here.' };
    const t = await transcript(id, { allowWhisper: false });
    onStep('Checking the GPU before asking the local chat model');
    const g = await gate({ onWait: onStep }); if (!g.ok) return { ok: false, error: g.error, busy: g.busy };
    onStep('The local chat model is reading the transcript');
    let r = await chat(structureMessages(e, t.segments), { maxTokens: 1100, temperature: 0.3 });
    let s = parseStructure(r.text);
    if (!s) { onStep('Asking again (the first answer was not clean JSON)'); r = await chat(structureMessages(e, t.segments), { maxTokens: 1100, temperature: 0.1 }); s = parseStructure(r.text); }
    if (!s) return { ok: false, error: 'The local model did not return a usable structure. Try again.' };
    Object.assign(e, { structure: s, method: 'local chat model (' + (r.model || 'local') + ')', structuredAt: new Date(now()).toISOString() });
    save();
    return { ok: true, entry: e };
  }

  /** New script from one structure + findings (+ kit). Checked against the structure by rules. */
  async function write({ structureId, topic, niche = '', lengthSec = 45, kitId = null, findingsWorkflow = 'faceless' } = {}, { onStep = () => {} } = {}) {
    const e = get(String(structureId || ''));
    if (!e || !e.structure) return { ok: false, error: 'Pick a video that has a structure first.' };
    const tp = clip(topic, 300); if (!tp) return { ok: false, error: 'Type a topic.' };
    if (!chat) return { ok: false, error: 'The local model is not set up here.' };
    const kit = kitId && kits ? kits.get(String(kitId)) : null;
    if (kitId && !kit) return { ok: false, error: 'That person is not there any more. Pick another one.' };
    const len = Math.max(10, Math.min(1800, Number(lengthSec) || 45));
    const f = findings(findingsWorkflow) || '';
    onStep('Checking the GPU before asking the local chat model');
    const g = await gate({ onWait: onStep }); if (!g.ok) return { ok: false, error: g.error, busy: g.busy };
    onStep('The local chat model is writing the script');
    const msgs = scriptMessages({ entry: e, topic: tp, niche, lengthSec: len, findings: f, kit });
    let r = await chat(msgs, { maxTokens: Math.min(4000, 400 + targetWords(e, len) * 2), temperature: 0.7 });
    let sc = parseScript(r.text);
    if (!sc) { onStep('Asking again (the first answer was not clean JSON)'); r = await chat(msgs, { maxTokens: Math.min(4000, 400 + targetWords(e, len) * 2), temperature: 0.4 }); sc = parseScript(r.text); }
    if (!sc) return { ok: false, error: 'The local model did not return a usable script. Try again.' };
    // One revision when the rule check fails: the failing checks go back to the model; the better of the two is kept.
    let check = checkScript(sc, e, len, { niche }); let revised = false;
    const fixable = check.checks.filter((c) => !c.ok && c.name !== 'hook type');
    if (fixable.length) {
      onStep('Revising once: ' + fixable.map((c) => c.name).join(', '));
      const fb = [...msgs, { role: 'assistant', content: JSON.stringify(sc) }, { role: 'user', content: 'The rule check failed:\n' + fixable.map((c) => `- ${c.name}: ${c.detail}`).join('\n') + '\nRewrite the whole script to fix these and keep everything else. Same JSON shape, one JSON object only.' }];
      try {
        const r2 = await chat(fb, { maxTokens: Math.min(4000, 400 + targetWords(e, len) * 2), temperature: 0.5 });
        const sc2 = parseScript(r2.text);
        if (sc2) { const c2 = checkScript(sc2, e, len, { niche }); const pass = (c) => c.checks.filter((x) => x.ok).length; if (pass(c2) > pass(check) || (c2.ok && !check.ok)) { sc = sc2; check = c2; r = r2; revised = true; } }
      } catch { /* keep the first draft */ }
    }
    // Length is the one check the model keeps missing: one more length-only ask when it is short, and a
    // sentence trim (whole sentences, middle beats only) when it is long.
    const lenOk = () => check.checks.find((c) => c.name === 'length fits the pace').ok;
    for (let ask = 0; ask < 3 && !lenOk() && check.words < check.target; ask++) {
      onStep(`Asking for ${check.target - check.words} more words (the voice would run short)`);
      const fb = [...msgs, { role: 'assistant', content: JSON.stringify(sc) }, { role: 'user', content: `This has ${check.words} words of narration. That is ${check.target - check.words} words short. Write it again with ${check.target} words (between ${Math.ceil(check.target * 0.97)} and ${Math.floor(check.target * 1.03)}): add detail inside the same beats. Same JSON shape, one JSON object only.` }];
      try {
        const r3 = await chat(fb, { maxTokens: Math.min(4000, 400 + targetWords(e, len) * 2), temperature: 0.5 });
        const sc3 = parseScript(r3.text);
        if (sc3) { const c3 = checkScript(sc3, e, len, { niche }); if (Math.abs(c3.words - c3.target) < Math.abs(check.words - check.target)) { sc = sc3; check = c3; r = r3; revised = true; } }
      } catch { /* keep the draft */ }
    }
    let trimmedSentences = 0;
    if (!lenOk() && check.words > check.target) {
      trimmedSentences = trimToLength(sc, check.target);
      if (trimmedSentences) { onStep(`Trimmed ${trimmedSentences} sentence${trimmedSentences > 1 ? 's' : ''} to fit the length`); check = checkScript(sc, e, len, { niche }); }
    }
    const rec = { id: 'sc-' + now().toString(36), at: new Date(now()).toISOString(), structureId: e.id, fromTitle: e.title, topic: tp, niche, lengthSec: len, kitId: kit ? kit.id : null, kitName: kit ? kit.name : null, findings: f ? findingsWorkflow : null, model: r.model || 'local', revised, trimmedSentences, spokenWps: SPOKEN_WPS, script: sc, check, text: sc.beats.map((b) => b.narration).join('\n\n') };
    lib.scripts.push(rec); lib.scripts = lib.scripts.slice(-60);
    save();
    return { ok: true, script: rec };
  }

  return {
    file, add, structure, write, transcript, get,
    list: () => ({ ok: true, structures: lib.structures.slice().sort((a, b) => (b.multiple || 0) - (a.multiple || 0)), scripts: lib.scripts.slice().reverse(), file, note: NOTE_REL }),
    remove: (id) => { const n = lib.structures.length; lib.structures = lib.structures.filter((e) => e.id !== id); if (lib.structures.length !== n) save(); return { ok: true, removed: n - lib.structures.length }; },
    reload: () => { lib = load(); return lib; },
  };
}

module.exports = { createScriptLibrary, videoIdFrom, captionArgs, audioArgs, pickCaptionFile, parseJson3, metrics, ruleHook, condensed, structureMessages, parseStructure, structureText, scriptMessages, parseScript, checkScript, targetWords, trimToLength, SPOKEN_WPS, LENGTH_TOLERANCE, hookBlock, structureBlock, noteText, waitForGpu, kitText, LIB_FILE, NOTE_REL, HOOK_TYPES, PARTS, firstJsonObject };
