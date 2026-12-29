'use strict';
// Makes every moving example on the Clips page, from nothing but our own code:
//   node scripts/clip-examples/build.cjs <work folder> [looks|layouts|demos|style]
// art.js draws the people, the room and the game; frames.cjs films them; the caption looks and layouts then go
// through the very code that exports a clip (clip-core.cjs, clip-looks.cjs, ffmpeg). No footage, no photo, no real
// person, no music. The results are assets/clip-looks/*.mp4 and assets/style-demo/demo_9x16.mp4.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { stripTypeScriptTypes } = require('node:module');
const ROOT = path.join(__dirname, '..', '..');
const core = require(path.join(ROOT, 'clip-core.cjs'));
const LK = require(path.join(ROOT, 'clip-looks.cjs'));
const ffmpeg = path.join(require(path.join(ROOT, 'paths.cjs')).FFMPEG_DIR, 'ffmpeg.exe');
const work = path.resolve(process.argv[2] || path.join(ROOT, '.clip-examples')), only = process.argv[3] || '';
const outDir = path.join(ROOT, 'assets', 'clip-looks');
fs.mkdirSync(work, { recursive: true }); fs.mkdirSync(outDir, { recursive: true });

// the same timing as speak() in art.js, so the mouths and the captions agree
const sandbox = {}; new Function('window', fs.readFileSync(path.join(__dirname, 'art.js'), 'utf8'))(sandbox);
const speak = sandbox.ART.speak;
const run = (bin, args, o = {}) => { const r = spawnSync(bin, args, { encoding: 'utf8', windowsHide: true, maxBuffer: 1 << 26, ...o }); if (r.status !== 0) throw new Error(path.basename(bin) + ': ' + (r.stderr || r.stdout || r.error || '').toString().slice(-600)); return r; };
function film(scenes) {
  const job = path.join(work, `job-${Date.now()}.json`), env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const lib = stripTypeScriptTypes(fs.readFileSync(path.join(ROOT, 'renderer2', 'src', 'lib', 'clipDraw.ts'), 'utf8')).replace(/^export /gm, '');
  fs.writeFileSync(path.join(work, 'clipDraw.js'), `(function(){${lib};window.CD={paintView,paintItems,fontName,toPlay,toSource}})()`);
  fs.writeFileSync(job, JSON.stringify({ ffmpeg, fontsDir: LK.FONTS_DIR, script: path.join(work, 'clipDraw.js'), fonts: [...Object.values(LK.LOOKS), { font: 'Poppins ExtraBold', file: 'Poppins-ExtraBold.ttf' }].flatMap((l) => [[l.font, l.file], ['Clip ' + l.font, l.file]]), scenes }));
  const r = run(path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe'), [path.join(__dirname, 'frames.cjs'), job], { env });
  if (/FAILED/.test(r.stdout)) throw new Error(r.stdout);
}
const small = (from, to, w, h, crf = 26, fps = 24) => run(ffmpeg, ['-y', '-v', 'error', '-i', from, '-an', '-vf', `scale=${w}:${h}:flags=lanczos,fps=${fps}`, '-c:v', 'libx264', '-preset', 'veryslow', '-crf', String(crf), '-pix_fmt', 'yuv420p', '-g', '240', '-movflags', '+faststart', '-map_metadata', '-1', to]);
/** One clip through the real export code, then made small for the page. */
function exported({ input, words, seconds, edit, faces = null, name, w = 360, h = 640, crf }) {
  const e = core.normalizeEdit(edit), probe = { width: 1920, height: 1080, fps: 30, hasAudio: false };
  const plan = core.planExport({ input, probe, start: 0, end: seconds, words, edit: e, path: faces ? core.facePath(faces, { srcW: 1920, srcH: 1080, aspect: e.aspect }) : null, exportOpts: { quality: 'high', encoder: 'software' }, outDir: work, name });
  const seam = core.framing({ ...plan, edit: e }).seam;
  fs.writeFileSync(path.join(work, name + '.ass'), LK.toAss(core.overlay({ words: core.wordsAfterCuts(words, plan.keep), edit: e, outW: plan.outW, outH: plan.outH, duration: plan.playFor, seam })));
  const full = path.join(work, name + '-full.mp4');
  run(ffmpeg, core.exportArgs(plan, { subs: name + '.ass', fontsDir: LK.FONTS_DIR, output: full }), { cwd: work });
  small(full, path.join(outDir, name + '.mp4'), w, h, crf);
}
const LINE = 'Most people quit right before it gets good. Stay one more week.';
const FPS = 30, film1 = (name, js, seconds, data) => ({ js, w: 1920, h: 1080, fps: FPS, seconds, out: path.join(work, name + '.mp4'), data });

if (!only || only === 'looks') {
  const words = speak(LINE, 0.15, 1.02), seconds = Math.round((words[words.length - 1].e + 0.45) * 10) / 10;
  const who = [['maya', '#ff5fb0', '#36b7ff'], ['theo', '#ff8a3c', '#5b6bff'], ['kit', '#7d4dff', '#2fd39a']];
  film(who.map(([n, a, b]) => film1('solo-' + n, `A.solo(c,W,H,t,'${n}',P.words,{a:'${a}',b:'${b}',s:1.22,y:.4})`, seconds, { words })));
  Object.keys(LK.LOOKS).forEach((id, i) => exported({ input: path.join(work, `solo-${who[i % 3][0]}.mp4`), words, seconds, edit: { reframe: 'manual', cx: 0.5, cy: 0.5, captions: id }, name: id }));
}
if (!only || only === 'layouts') {
  const w1 = speak('So what changed for you?', 0.2), w2 = speak('I stopped waiting to feel ready.', w1[w1.length - 1].e + 0.2), words = [...w1, ...w2], seconds = Math.round((words[words.length - 1].e + 0.5) * 10) / 10;
  const g = speak('No way, did you see that jump? Again, again!', 0.2);
  film([film1('show', 'A.talkShow(c,W,H,t,P)', seconds, { maya: w1, theo: w2 }), film1('stream', 'A.stream(c,W,H,t,P.words)', seconds, { words: g }), film1('walk', "A.solo(c,W,H,t,'maya',P.words,{x:.5-.2*Math.cos(t*Math.PI*2/P.n),s:1.22,y:.4})", seconds, { words, n: seconds })]);
  const two = core.readFaces(Array.from({ length: 8 }, (_, i) => ({ t: i, faces: [{ cx: 0.257, cy: 0.429, fw: 0.128, fh: 0.287 }, { cx: 0.739, cy: 0.426, fw: 0.136, fh: 0.282 }] })));
  const cam = core.readFaces(Array.from({ length: 8 }, (_, i) => ({ t: i, faces: [{ cx: 0.161, cy: 0.78, fw: 0.1, fh: 0.214 }] })));
  const walk = core.readFaces(Array.from({ length: 24 }, (_, i) => ({ t: (i * seconds) / 23, faces: [{ cx: 0.5 - 0.2 * Math.cos((i / 23) * Math.PI * 2), cy: 0.4, fw: 0.15, fh: 0.32 }] })));
  const box = (f, reframe) => ({ reframe, ...core.layoutBoxes(reframe, f, { srcW: 1920, srcH: 1080 }) });
  for (const [name, input, f, e, ws, faces] of [['face', 'walk', walk, {}, words, walk], ['fit', 'show', two, {}, words], ['stack', 'show', two, {}, words], ['cam', 'stream', cam, {}, g], ['square', 'show', two, { cx: 0.27 }, words]])
    exported({ input: path.join(work, input + '.mp4'), words: ws, seconds, faces, edit: { ...box(f, name), captions: 'pop', ...e }, name: 'layout-' + name, w: 324, h: 576, crf: 26 });
}
if (!only || only === 'demos') require('./demos.cjs').demos({ film, small, speak, core, LK, work, outDir });
if (!only || only === 'style') {
  // the clip behind the Editor's caption previews: one of our drawn people talking, tall, with nothing written on it
  const words = speak('Pick a look and see how the words sit on the picture. Small, big or bright, it is up to you.', 0.1), seconds = 8;
  film([{ js: "c.save();c.translate(-(H*16/9-W)/2,0);A.solo(c,H*16/9,H,t,'theo',P.words,{s:1.1,y:.4});c.restore()", w: 1080, h: 1920, fps: 30, seconds, out: path.join(work, 'style.mp4'), data: { words } }]);
  run(ffmpeg, ['-y', '-v', 'error', '-i', path.join(work, 'style.mp4'), '-f', 'lavfi', '-i', `anullsrc=r=48000:cl=stereo:d=${seconds}`, '-shortest', '-c:v', 'libx264', '-preset', 'veryslow', '-crf', '30', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '32k', '-movflags', '+faststart', '-map_metadata', '-1', path.join(ROOT, 'assets', 'style-demo', 'demo_9x16.mp4')]);
}
// a still of each film, for before it plays and for people who asked for less motion
for (const f of fs.readdirSync(outDir).filter((x) => x.endsWith('.mp4'))) run(ffmpeg, ['-y', '-v', 'error', '-ss', f.startsWith('do-') ? '2.9' : '1.3', '-i', path.join(outDir, f), '-frames:v', '1', '-q:v', '5', '-map_metadata', '-1', path.join(outDir, f.replace('.mp4', '.jpg'))]);
let total = 0; for (const f of fs.readdirSync(outDir)) { const n = fs.statSync(path.join(outDir, f)).size; total += n; console.log(f.padEnd(24), Math.round(n / 1024) + ' KB'); }
console.log('together', (total / 1048576).toFixed(2) + ' MB');
