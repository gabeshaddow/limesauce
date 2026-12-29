'use strict';
// Unit tests: Clips studio settings, finishing plan, /api/process mapping, word-timeline edits,
// presets store, ffmpeg post-step builders, plus one real tiny ffmpeg run of the post-step.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const S = require('../clips-settings.cjs');
const P = require('../clips-post.cjs');

test('normalizeSettings: defaults, clamps and drops junk', () => {
  const d = S.normalizeSettings({});
  assert.deepStrictEqual(d, { ...S.DEFAULTS });
  const s = S.normalizeSettings({ clips: 99, minSeconds: 50, maxSeconds: 20, aspect: '3:2', layout: 'blur', textColor: 'red', highlightColor: '#00ff00',
    language: 'EN', punchZoom: 9, focus: '  only   the\nbeat drop  ', naming: 'no tokens', musicPath: 'C:\\m\\a.mp3', evil: 1 });
  assert.strictEqual(s.clips, 15);
  assert.strictEqual(s.minSeconds, 50); assert.strictEqual(s.maxSeconds, 55);
  assert.strictEqual(s.aspect, '9:16'); assert.strictEqual(s.layout, 'blur');
  assert.strictEqual(s.textColor, '#FFFFFF'); assert.strictEqual(s.highlightColor, '#00FF00');
  assert.strictEqual(s.language, 'en'); assert.strictEqual(s.punchZoom, 1.3);
  assert.strictEqual(s.focus, 'only the beat drop'); assert.strictEqual(s.naming, S.DEFAULTS.naming);
  assert.strictEqual(s.musicPath, 'C:/m/a.mp3'); assert.ok(!('evil' in s));
});

test('processFields: defaults keep the old request shape plus safe extras', () => {
  const f = S.processFields({});
  assert.strictEqual(f.target_clips, '6'); assert.strictEqual(f.output_format, 'vertical');
  assert.strictEqual(f.layouts, 'auto'); assert.strictEqual(f.auto_hook, 'true'); assert.strictEqual(f.auto_hook_style, 'pill');
  assert.strictEqual(f.captions, 'true'); assert.ok(!('clip_focus' in f)); assert.ok(!('transcribe_language' in f));
});

test('processFields: a non-default preset maps every field', () => {
  const f = S.processFields({ aspect: '1:1', layout: 'split', punchIn: true, punchZoom: 1.2, focus: 'money and records', tone: 'music',
    skipIntro: true, language: 'en', smoothness: 6, normalizeAudio: false, encoder: 'x264', hookPosition: 'top', captions: false });
  assert.strictEqual(f.output_format, 'square');
  assert.strictEqual(f.layouts, 'split,punch_in');
  assert.strictEqual(f.punch_in_zoom, '1.2');
  assert.match(f.clip_focus, /money and records/); assert.match(f.clip_focus, /music performance/); assert.match(f.clip_focus, /Skip the intro/);
  assert.strictEqual(f.transcribe_language, 'en'); assert.strictEqual(f.tracking_smoothness, '6');
  assert.strictEqual(f.audio_normalize, 'false'); assert.strictEqual(f.video_encoder, 'x264');
  assert.strictEqual(f.auto_hook, 'false', 'a custom hook position runs as a per-clip pass, not the pipeline hook');
  assert.strictEqual(f.captions, 'false');
  assert.strictEqual(S.processFields({ aspect: '4:5' }).output_format, 'vertical');
  assert.strictEqual(S.processFields({ aspect: '16:9' }).output_format, 'horizontal');
  assert.strictEqual(S.processFields({ layout: 'face' }).layouts, 'none');
  const b = S.buildBody(' https://x.y/v ', { layout: 'panel', punchIn: true });
  assert.deepStrictEqual(b.layouts, ['panel', 'punch_in']); assert.strictEqual(b.url, 'https://x.y/v');
});

test('finishPlan: only what the settings need', () => {
  assert.ok(S.planIsEmpty(S.finishPlan(S.normalizeSettings({}))));
  const p = S.finishPlan(S.normalizeSettings({ captionPreset: 'hormozi', captionCustom: true, font: 'Impact', textColor: '#00FFFF', highlightColor: '#FF00FF', wordsPerLine: 2,
    layout: 'blur', aspect: '4:5', logoPath: 'C:/l.png', outroText: 'Out now', hookSize: 'L' }));
  assert.strictEqual(p.recut, true); assert.strictEqual(p.framing, 'full');
  assert.deepStrictEqual(p.captions, { preset: 'hormozi', position: 'bottom', font_name: 'Impact', font_size: 44, font_color: '#00FFFF', highlight_color: '#FF00FF', uppercase: true, max_chars: 12 });
  assert.strictEqual(p.hook.size, 'L'); assert.strictEqual(p.post.aspect, '4:5');
  assert.strictEqual(p.post.logo.path, 'C:/l.png'); assert.strictEqual(p.post.outro.text, 'Out now');
  assert.strictEqual(S.finishPlan(S.normalizeSettings({ captions: false, captionPreset: 'lime' })).captions, null);
});

test('keepSegments: drops long pauses and filler words', () => {
  const w = [{ w: 'So', s: 10, e: 10.3 }, { w: 'um', s: 10.4, e: 10.7 }, { w: 'this', s: 10.8, e: 11 }, { w: 'is', s: 11.05, e: 11.2 },
    { w: 'big.', s: 13.5, e: 14 }, { w: 'Really', s: 14.1, e: 14.5 }];
  const a = S.keepSegments(w, 10, 15, { gap: 0.6 });
  assert.strictEqual(a.length, 2); assert.ok(a[0].end < 11.5 && a[1].start > 13);
  const b = S.keepSegments(w, 10, 15, { gap: 5, fillers: true, minSeg: 0 });
  assert.ok(b.length >= 2, 'the filler leaves a cut'); assert.ok(b.every(s => !(s.start < 10.55 && s.end > 10.55)));
  assert.deepStrictEqual(S.keepSegments([], 3, 9), [{ start: 3, end: 9 }]);
  assert.ok(S.segTotal(a) < 5);
});

test('profanity masking keeps timing and punctuation', () => {
  assert.strictEqual(S.maskWord('fuck,'), 'f**k,'); assert.strictEqual(S.maskWord('Shit!'), 'S**t!'); assert.strictEqual(S.maskWord('class'), 'class');
  const r = S.maskCaptions([{ text: 'hello', startMs: 0, endMs: 100 }, { text: 'damn', startMs: 100, endMs: 300 }]);
  assert.strictEqual(r.masked, 1); assert.deepStrictEqual(r.words[1], { text: 'd**n', startMs: 100, endMs: 300 });
});

test('fileNameFor uses the naming template', () => {
  assert.strictEqual(S.fileNameFor('{rank} ({score}) {title}', { rank: 1, score: 88, title: 'Big: news?', index: 0 }), '01 (88) Big news.mp4');
  assert.strictEqual(S.fileNameFor('{source} - {index}', { rank: 2, score: null, title: '', index: 4, source: 'Talk' }), 'Talk - 5.mp4');
});

test('viralFxOverrides: round-3 FX map to caption options, defaults stay empty', () => {
  // everything at defaults: no overrides at all, the style's own values are untouched
  assert.deepStrictEqual(S.viralFxOverrides(S.normalizeSettings({})), {});
  // round-3 knobs map one-to-one
  const s = S.normalizeSettings({
    fxShadowX: 6, fxShadowY: -4, fxGlow: 12, fxGlowOpacity: 40, fxItalics: true,
    fxLineWords: 2, fxWrapWidth: 120, fxEcho: 50, fxEchoColor: '#8ACE00',
    fxAnimIn: 'upscale', fxSustain: 'flicker', fxSustainIntensity: 70, fxAnimMs: 200,
  });
  const o = S.viralFxOverrides(s);
  assert.strictEqual(o.captions.shadowX, 6); assert.strictEqual(o.captions.shadowY, -4);
  assert.strictEqual(o.captions.glow, 12); assert.strictEqual(o.captions.glowOpacity, 40);
  assert.strictEqual(o.captions.italics, true);
  assert.strictEqual(o.captions.lineWords, 2); assert.strictEqual(o.captions.wrapWidth, 120);
  assert.deepStrictEqual(o.captions.echo, { opacity: 50, color: '#8ACE00' });
  assert.deepStrictEqual(o.captions.adsr, { a: 200, r: 200, afx: 'upscale', sfx: 'flicker', s: 70 });
  // keep-the-style rule: glowOpacity 100, sustain off, echo 0 leave no key behind
  const s2 = S.normalizeSettings({ fxGlow: 12, fxSustain: 'off', fxEcho: 0 });
  const o2 = S.viralFxOverrides(s2);
  assert.deepStrictEqual(o2.captions, { glow: 12 });
  // only a sustain set: the adsr object carries just the sustain (a/r come from the motion length)
  const s3 = S.normalizeSettings({ fxSustain: 'fontcycle', fxAnimMs: 120 });
  assert.deepStrictEqual(S.viralFxOverrides(s3).captions.adsr, { a: 120, r: 120, sfx: 'fontcycle', s: 50 });
  // out-of-range values are clamped, junk is dropped
  const s4 = S.normalizeSettings({ fxShadowX: 9999, fxWrapWidth: 500, fxSustain: 'bogus', fxEchoColor: 'notahex' });
  const o4 = S.viralFxOverrides(s4);
  assert.strictEqual(o4.captions.shadowX, 1000); assert.strictEqual(o4.captions.wrapWidth, 200);
  assert.ok(!('sfx' in (o4.captions.adsr || {}))); assert.ok(!o4.captions.echo);
});

test('postArgs builds crop, logo, outro, music and loudnorm graphs', () => {
  const src = { w: 1080, h: 1920, duration: 20, hasAudio: true };
  const opts = { aspect: '4:5', logo: { path: 'C:/a b/logo.png', corner: 'bottom-left', size: 0.2, opacity: 0.8 }, outro: { text: 'x', seconds: 2, color: '#112233' },
    music: { path: 'C:/m.mp3', volume: 0.1 }, height: 720, loudnorm: true, quality: 'balanced', fontFile: 'C:/f/Anton.ttf', textFile: 'C:/t/o.txt' };
  const { args, W, H } = P.postArgs({ input: 'in.mp4', output: 'out.mp4', src, opts, encoder: 'nvenc' });
  assert.deepStrictEqual([W, H], [720, 900]);
  const fc = args[args.indexOf('-filter_complex') + 1];
  assert.match(fc, /crop=1080:1350:0:400/); assert.match(fc, /scale=720:900/);
  assert.match(fc, /overlay=29:H-h-29/); assert.match(fc, /color=c=0x112233:s=720x900/); assert.match(fc, /concat=n=2:v=1:a=1/);
  assert.match(fc, /sidechaincompress/); assert.match(fc, /loudnorm=I=-14/); assert.match(fc, /fontfile='C\\:\/f\/Anton.ttf'/);
  assert.ok(args.includes('h264_nvenc')); assert.strictEqual(args[args.indexOf('-cq') + 1], '23');
  assert.strictEqual(args[args.indexOf('-t') + 1], '22');
  assert.deepStrictEqual(P.outSize(1080, 1080, { aspect: '4:5' }), { W: 1080, H: 1080 }, 'only a vertical clip is cropped to 4:5');
  assert.strictEqual(P.wrapTitle('one two three four five six seven', 9), 'one two\nthree\nfour five\nsix seven');
});

const FFMPEG = require('../paths.cjs').FFMPEG_DIR || '';
const FONT = path.join(os.homedir(), 'agent-apps', 'openshorts', 'fonts', 'Anton-Regular.ttf');
test('real ffmpeg: 9:16 test clip -> 4:5 with logo, outro, music bed, loudnorm; and a thumbnail', { skip: !fs.existsSync(path.join(FFMPEG, 'ffmpeg.exe')) }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clips-post-'));
  const ff = path.join(FFMPEG, 'ffmpeg.exe');
  const clip = path.join(dir, 'clip.mp4'), logo = path.join(dir, 'logo.png'), music = path.join(dir, 'music.wav');
  assert.strictEqual((await P.run(ff, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=216x384:r=30:d=3', '-f', 'lavfi', '-i', 'sine=f=440:d=3', '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', clip])).code, 0);
  assert.strictEqual((await P.run(ff, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=64x64:d=1', '-frames:v', '1', logo])).code, 0);
  assert.strictEqual((await P.run(ff, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=f=220:d=1', music])).code, 0);
  const post = P.createPost({ ffmpeg: ff, ffprobe: path.join(FFMPEG, 'ffprobe.exe'), fontFile: FONT, scratchDir: dir });
  const out = path.join(dir, 'mc_clip.mp4');
  const r = await post.apply(clip, out, { aspect: '4:5', logo: { path: logo, corner: 'top-right', size: 0.2, opacity: 0.8 }, outro: { text: 'Full video on the channel', seconds: 1, color: '#0B0B12' },
    music: { path: music, volume: 0.2 }, loudnorm: true, quality: 'small', encoder: 'auto' });
  assert.ok(r.ok);
  assert.deepStrictEqual([r.after.w, r.after.h], [216, 270]);
  assert.ok(r.after.hasAudio);
  assert.ok(Math.abs(r.after.duration - 4) < 0.3, 'clip plus 1 s outro, got ' + r.after.duration);
  const th = await post.thumbnail(out, path.join(dir, 'thumb.jpg'), 'A title that wraps over lines');
  assert.ok(th.ok && fs.statSync(th.output).size > 1000);
  fs.rmSync(dir, { recursive: true, force: true });
});
