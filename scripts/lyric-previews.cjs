#!/usr/bin/env node
'use strict';
// Makes the small moving previews on the lyric template cards: one muted loop per template, drawn by the
// same code as a real lyric video, with a line we wrote ourselves over the template's own background.
// Run it again after a template changes:  node scripts/lyric-previews.cjs [id ...]
// Options: --out <folder>  --width <pixels>  --aspect 9:16|4:5|1:1|16:9  --photo <picture>  --crf <n>
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const ROOT = path.join(__dirname, '..');
const core = require(path.join(ROOT, 'lyric-core.cjs'));
const T = require(path.join(ROOT, 'lyric-templates.cjs'));
const FONT_DIR = path.join(ROOT, 'config', 'lyrics-fonts');

/** The template's own sample lines, sung at an easy pace. Every word gets a length that suits its letters. */
function sampleLines(tpl) {
  let t = 0.25;
  return tpl.sample.split('\n').map((line) => {
    const words = line.split(' ').map((w) => { const d = 0.2 + Math.min(7, w.length) * 0.036, s = t; t += d; return { w, s: Math.round(s * 100) / 100, e: Math.round((t - 0.03) * 100) / 100 }; });
    t += 0.55;
    return { words };
  });
}
function samplePlan(tpl, { aspect = '9:16', photo = null, title = '' } = {}) {
  const lines = sampleLines(tpl), last = lines[lines.length - 1].words, dur = last[last.length - 1].e + 0.75;
  const project = core.normalizeProject({ audio: 'x', template: tpl.id, lines, aspect, title, titleCard: false, background: photo ? { kind: 'image', files: [].concat(photo) } : { kind: 'template' } }, { duration: dur });
  const read = (f) => core.readFont(fs.readFileSync(path.join(FONT_DIR, f)));
  return core.buildPlan(project, { duration: dur, font: read(tpl.font), font2: tpl.font2 ? read(tpl.font2) : null });
}
function run(bin, args, cwd) { return new Promise((resolve) => { let err = ''; const c = spawn(bin, args, { cwd, windowsHide: true }); c.stderr.on('data', (d) => { err += d; }); c.on('error', (e) => resolve({ code: -1, err: e.message })); c.on('close', (code) => resolve({ code, err })); }); }
async function render(ffmpeg, plan, out, { width = 324, crf = 33, extra = [] } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'limesauce-preview-'));
  try {
    fs.mkdirSync(path.join(tmp, 'fonts'));
    for (const f of [plan.tpl.font, plan.tpl.font2].filter(Boolean)) fs.copyFileSync(path.join(FONT_DIR, f), path.join(tmp, 'fonts', f));
    for (const [name, text] of Object.entries(core.captionFiles(plan))) fs.writeFileSync(path.join(tmp, name), text);
    const p = core.picture(plan, { width });
    const r = await run(ffmpeg, ['-hide_banner', '-v', 'error', '-y', ...p.inputs, '-filter_complex', p.graph, '-map', '[v]', '-t', plan.duration.toFixed(3), '-r', '30', ...extra, '-an', '-c:v', 'libx264', '-preset', 'veryslow', '-crf', String(crf), '-pix_fmt', 'yuv420p', '-color_range', 'tv', '-movflags', '+faststart', out], tmp);
    if (r.code !== 0) throw new Error(`${plan.tpl.id}: ${r.err.trim().slice(-900)}`);
  } finally { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 4 }); }
}
module.exports = { sampleLines, samplePlan, render, run };

if (require.main === module) (async () => {
  const args = process.argv.slice(2), opt = (n, d) => { const i = args.indexOf('--' + n); return i < 0 ? d : args.splice(i, 2)[1]; };
  const out = path.resolve(opt('out', path.join(ROOT, 'config', 'lyric-previews'))), width = Number(opt('width', 360)), aspect = opt('aspect', '9:16').replace('x', ':'), photo = opt('photo', null), crf = Number(opt('crf', 28));
  const ffmpeg = path.join(process.env.FFMPEG_DIR || require(path.join(ROOT, 'paths.cjs')).FFMPEG_DIR, 'ffmpeg.exe');
  const list = args.length ? args.map((id) => T.templateOf(id)) : T.TEMPLATES;
  fs.mkdirSync(out, { recursive: true });
  let bytes = 0, failed = 0;
  const queue = [...list];
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let t = queue.shift(); t; t = queue.shift()) {
      const file = path.join(out, t.id + '.mp4'), at = Date.now();
      try { await render(ffmpeg, samplePlan(t, { aspect, photo }), file, { width, crf }); bytes += fs.statSync(file).size; console.log(`${t.id.padEnd(14)} ${Math.round(fs.statSync(file).size / 1024)} KB  ${((Date.now() - at) / 1000).toFixed(1)} s`); } catch (e) { failed++; console.error('FAILED ' + e.message); }
    }
  }));
  console.log(`${list.length - failed} of ${list.length} made, ${(bytes / 1048576).toFixed(2)} MB in all`);
  process.exit(failed ? 1 : 0);
})();
