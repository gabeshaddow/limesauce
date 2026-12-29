'use strict';
// Easy video: the rules, without any program or file (unit tested in tests/easy-video-core.test.cjs).
// What the page may ask for, how that becomes a FreeVideo request, and how FreeVideo's answers become
// plain words. easy-video.cjs runs it.
const path = require('node:path');

const SECONDS = [5, 10, 15];
// FreeVideo makes sizes that are multiples of 32. 1344 by 768 is its own size; 1024 by 1024 has nearly as many dots.
const SHAPES = { wide: { width: 1344, height: 768 }, tall: { width: 768, height: 1344 }, square: { width: 1024, height: 1024 } };
// FreeVideo's own levels. "light" is its default: 8 quick steps at half size, then 3 at full size.
// "max" makes the whole video at full size in 20 steps.
const QUALITY = { fast: 'light', best: 'max' };
const PICTURE_EXT = /\.(png|jpe?g|webp)$/i;
const PROMPT_MAX = 1500; // the page stops at the same number (renderer2/src/lib/easyVideo.ts MAX_WORDS)

const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

/** What the page sent, checked. { ok, request } or { ok: false, error } in plain words. */
function readRequest(input) {
  const o = input && typeof input === 'object' ? input : {};
  const prompt = typeof o.prompt === 'string' ? o.prompt.replace(/\u0000/g, '').trim() : '';
  if (!prompt) return { ok: false, error: 'Type what should happen in your video first.' };
  if (prompt.length > PROMPT_MAX) return { ok: false, error: `That is a lot of words. Use ${PROMPT_MAX} letters or fewer.` };
  const seconds = o.seconds == null ? 5 : Number(o.seconds);
  if (!SECONDS.includes(seconds)) return { ok: false, error: 'Pick 5, 10 or 15 seconds.' };
  const shape = o.shape == null ? 'wide' : String(o.shape);
  if (!own(SHAPES, shape)) return { ok: false, error: 'Pick wide, tall or square.' };
  const quality = o.quality == null ? 'fast' : String(o.quality);
  if (!own(QUALITY, quality)) return { ok: false, error: 'Pick fast or best.' };
  const request = { prompt, seconds, shape, quality };
  if (o.picture) {
    const file = String(o.picture);
    if (!path.isAbsolute(file) || !PICTURE_EXT.test(file)) return { ok: false, error: 'That kind of picture does not work here. Pick another one.' };
    request.picture = path.resolve(file);
  }
  return { ok: true, request };
}

const SECTIONED = /^\s*(integrated_multimodal_description|subject_definitions)\s*:/m;
const SAYS = /\b(says|said|asks|shouts|yells|whispers|replies|answers|screams|calls out)\s*[:,]?\s*(?:"([^"\n]{1,300})"|\u201c([^\u201d\n]{1,300})\u201d)/gi;
const NO_MUSIC = /\b(no|without|zero)\s+(any\s+)?(background\s+)?music\b/i;
const MUSIC = /\b(music|song|soundtrack|melody|beat|tune|orchestra)\b/i;
const NO_SOUND = /\b(no|without)\s+(any\s+)?(sound|audio|noise)s?\b|\bsilent (video|film|movie|clip)\b/i;

/**
 * The words as FreeVideo's guide asks for them: the scene, then the sounds, then the music, each under its own
 * name. The person's words are kept as typed. The one change inside them is for speech: FreeVideo draws words in
 * quotes on the picture, so words someone says are marked as spoken the way its guide shows.
 * A prompt that already has FreeVideo's sections is left alone.
 */
function shapePrompt(text, { picture = false } = {}) {
  const typed = String(text || '').trim();
  if (SECTIONED.test(typed)) return typed;
  const lines = [...typed.matchAll(SAYS)].length;
  let scene = typed.replace(SAYS, (all, verb, a, b) => {
    const words = a || b;
    if (/[^\x20-\x7e\u2018\u2019\u2026]/.test(words)) return all; // the language has to be named, and only English can be told for sure here
    return `${lines === 1 ? '(S1) ' : ''}${verb}: <d>[English] ${words.trim()}</d>`;
  });
  if (!/\[Shot\s+1\]/i.test(scene)) scene = '[Shot 1] ' + scene;
  if (!/[.!?\u2026>]$/.test(scene)) scene += '.';
  if (picture && !scene.includes('<Picture 1>')) scene += ' The video begins exactly on <Picture 1>.';
  const sound = NO_SOUND.test(typed) ? 'N/A' : 'Natural sounds that belong to this scene.';
  const music = MUSIC.test(typed) && !NO_MUSIC.test(typed) && !NO_SOUND.test(typed) ? 'The music described in the scene.' : 'N/A';
  return `integrated_multimodal_description: ${scene}\n\noverall_soundscape: ${sound}\n\nnon_diegetic_music: ${music}`;
}

/** The job FreeVideo gets. `first` is the uploaded picture's name there. */
function jobBody(request, { first = null } = {}) {
  const size = SHAPES[request.shape];
  return {
    kind: 'generate', prompt: shapePrompt(request.prompt, { picture: !!first }), width: size.width, height: size.height,
    seconds: request.seconds, quality: QUALITY[request.quality], label: fileStem(request.prompt), ...(first ? { media: { first: { file: first } } } : {}),
  };
}

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * FreeVideo's progress as { stage, percent, eta, seen }. The time left is only passed on once steps are really being
 * counted, and only while it goes down. When the computer is slower than FreeVideo expected its number climbs
 * instead, and then nothing is shown. `seen` goes back in on the next call.
 */
function readProgress(view, seen = {}) {
  const v = view || {}, p = v.progress || {}, before = seen || {};
  let { counting = false, lowest = null } = before;
  if (v.status === 'waiting') return { stage: 'Waiting for the video maker to be free', percent: null, eta: null, seen: before };
  if (v.status === 'cancelling') return { stage: 'Stopping', percent: null, eta: null, seen: before };
  const phase = String(p.phase || ''), step = p.step || {};
  // Loading again after steps were counted: FreeVideo ran short of memory and began the steps again.
  if (phase === 'load' || phase === 'recovery') { counting = false; lowest = null; }
  if ((phase === 'sampling' && num(step.done) > 0) || phase === 'decode') counting = true;
  let stage = 'Getting ready';
  if (phase === 'encoding') stage = 'Reading your words';
  else if (phase === 'load') stage = 'Loading the video maker';
  else if (phase === 'sampling') stage = num(step.done) != null && num(step.total) ? `Making your video, step ${Math.min(step.done + 1, step.total)} of ${step.total}` : 'Making your video';
  else if (phase === 'sample_finalize' || phase === 'decode') stage = 'Turning it into a video';
  else if (phase === 'complete' || phase === 'joining') stage = 'Saving your video';
  else if (phase === 'recovery') stage = 'Making more room, then trying again';
  else if (phase === 'queued') stage = 'Waiting for the video maker to be free';
  const f = num(p.fraction), left = num(p.remaining_seconds);
  let eta = null;
  if (counting && left > 0) { if (lowest == null || left <= lowest) { if (lowest != null) eta = Math.max(1, Math.round(left)); lowest = left; } }
  return { stage, percent: f != null && f > 0 ? Math.max(1, Math.min(99, Math.floor(f * 100))) : null, eta, seen: { counting, lowest } };
}

const MEMORY = 'The computer is too busy right now. Close other programs or pick a shorter video, then try again.';
const STOPPED = 'The video maker stopped before your video was ready. Try again.';
const SETUP = 'The video maker needs to finish setting up. Open the full FreeVideo and follow its steps.';
const ERRORS = {
  insufficient_memory: MEMORY, out_of_memory: MEMORY, no_memory: MEMORY, ram_space: MEMORY,
  not_ready: SETUP, model_missing: SETUP, unsupported_comfyui: SETUP,
  unauthorized: 'LimeSauce could not talk to the video maker. Close LimeSauce, open it again, then try again.',
  no_token: 'LimeSauce could not talk to the video maker. Close LimeSauce, open it again, then try again.',
  invalid_media: 'That picture could not be used. Pick another one.', too_large: 'That picture is too big. Pick a smaller one.',
  storage_unavailable: 'The video could not be saved. The computer may be full. Delete some things you do not need, then try again.',
  invalid_output: 'The finished video could not be read. Try again.',
  interrupted: STOPPED, lost: STOPPED, not_found: STOPPED, chain_missing: STOPPED, chain_unavailable: STOPPED, unreachable: STOPPED, submit_interrupted: STOPPED,
  timeout: 'This video took too long and was stopped. Try again.',
  capabilities_computing: 'The video maker is still getting to know this computer. Try again in a minute.',
  invalid_request: 'The video maker did not understand that. Change your words and try again.',
  setup: SETUP,
};
/** FreeVideo reports some memory stops only as "generation_failed", with the reason in its own long text. */
const errorCode = (e) => (e && /MemoryError|RAM guard|out of memory|insufficient memory/i.test(String(e.message || '')) ? 'out_of_memory' : (e && e.code) || '');
const plainError = (code) => (own(ERRORS, String(code)) ? ERRORS[code] : 'Something went wrong while making this video. Try again.');

/** A plain line for why the graphics card is not free yet. The queue's own words name programs and sizes. */
function waitText(w) {
  const t = String((w && (w.reason || w.text)) || '');
  if (/cooling/i.test(t)) return 'Letting the computer cool down';
  if (/^needs /i.test(t)) return 'Waiting for room on the computer. Close other programs to start sooner';
  return 'Waiting for other work on this computer to finish';
}

/** What the shared step that puts the chat model away says, in this page's words. */
const readyText = (t) => (/chat/i.test(String(t || '')) ? 'Waiting for the chat to finish answering' : 'Getting the computer ready');

const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;
/** A file name people can read: the first words of what they typed. Never empty, never a name Windows refuses. */
function fileStem(prompt) {
  const clean = String(prompt || '').replace(/[<>:"/\\|?*\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  let s = '';
  for (const w of clean.split(' ').slice(0, 9)) { if ((s + ' ' + w).trim().length > 60) break; s = (s + ' ' + w).trim(); }
  if (!s) s = [...clean].slice(0, 40).join('');
  s = s.replace(/^[. ]+/, '').replace(/[.,;: ]+$/, '');
  return !s ? 'Easy video' : RESERVED.test(s) ? s + ' video' : s;
}

/** ffprobe's JSON as { seconds, width, height, sound }, or null when there is no picture in it. */
function readProbe(text) {
  let d; try { d = JSON.parse(text); } catch { return null; }
  const v = (d.streams || []).find((s) => s.codec_type === 'video');
  if (!v || !(v.width > 0) || !(v.height > 0)) return null;
  const seconds = Number((d.format && d.format.duration) || v.duration);
  return { seconds: Number.isFinite(seconds) ? Math.round(seconds * 100) / 100 : 0, width: v.width, height: v.height, sound: (d.streams || []).some((s) => s.codec_type === 'audio') };
}

/** Is this the video that was asked for? Returns '' when it is, or what is wrong (for the log). */
function checkVideo(facts, request) {
  if (!facts) return 'no picture in the file';
  if (facts.seconds < request.seconds * 0.8) return `only ${facts.seconds} s long`;
  return '';
}

/** What /freevideo/setup says, as { engine, text }. */
function readSetup(d) {
  const disc = (d && d.discovery) || {}, task = (d && d.task) || {};
  if (disc.ready === true) return { engine: 'ready', text: 'Ready to make videos.' };
  if (task.busy || task.status === 'running') return { engine: 'setup', text: 'The video maker is still setting up. You can make videos when it is done.' };
  return { engine: 'setup', text: SETUP };
}

module.exports = { SECONDS, SHAPES, QUALITY, PICTURE_EXT, PROMPT_MAX, SETUP, readRequest, shapePrompt, jobBody, readProgress, errorCode, plainError, waitText, readyText, fileStem, readProbe, checkVideo, readSetup };
