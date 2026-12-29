// Recipe: raw talking video to a finished edit (R3A, upgrade 4). Same pattern as recipes.cjs: estimate
// first, one Start, a durable jobs-core job with Retry from this step, one review in Needs me. The result is
// an editable Editor project (each B-roll shot on the Overlay track) plus an optional export. Nothing is
// posted. Engine: editor-raw.cjs; the Editor store and export come from editor-ipc (setEditorHooks).
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const R = require('./editor-raw.cjs');

const RAW_RECIPES = [
  {
    id: 'raw-to-edit', title: 'Raw video to finished edit', says: 'Cuts the pauses, balances colour and sound, adds B-roll from your own media (or makes it locally when the GPU is free), captions it in a Clips style and opens it in the Editor.',
    uses: { skills: ['video', 'embedded-captions', 'comfyui-local-generation'], repos: ['viral-edit', 'whisperx', 'ComfyUI'] },
    inputs: [{ name: 'video', type: 'file', required: true, label: 'Talking video' }, { name: 'style', type: 'text', label: 'Caption style' }, { name: 'broll', type: 'number', label: 'How many B-roll shots' }, { name: 'exportIt', type: 'boolean', label: 'Also export a finished file' }, { name: 'generate', type: 'boolean', label: 'Make missing shots locally' }],
    remember: ['style', 'broll', 'exportIt', 'generate', 'gap'], whoKey: 'account', defaults: { account: require('./owner-core.cjs').owner().mainAccount, style: 'hormozi-education', broll: 3, exportIt: true, generate: true, gap: 0.55, gpuWaitMin: 20 },
  },
];
const RAW = new Set(RAW_RECIPES.map((r) => r.id));

function defineRaw({ core, siq = null, chat = null, llmGuard = undefined, vramFree = async () => R.nvidiaFreeMb(), hooks = () => R.editorHooks(), h }) {
  if (llmGuard === undefined) llmGuard = R.defaultLlmGuard();
  const { setRun, remember } = h;
  const need = () => { const x = hooks(); if (!x) throw Object.assign(new Error('The Editor is not ready yet.'), { noRetry: true }); return x; };
  const engine = (x, input) => R.createRawEdit({ ffmpeg: x.ffmpeg, cacheDir: x.cacheDir, probe: x.probe, analyse: x.analyse, siq, chat, comfy: x.comfy ? x.comfy() : null, llmGuard, vramFree, gpuWaitMs: Math.max(0, Number(input.gpuWaitMin) || 0) * 60000 });

  core.define('recipe:raw-to-edit', {
    title: 'Raw video to finished edit',
    steps: [
      { name: 'listen', label: 'Listen for the words', gpu: true, needsGpu: () => { const x = hooks(); return !x || !x.analyseOnCard || x.analyseOnCard(); }, retries: 1, async run(ctx) {
        const x = need(); const info = x.probe(ctx.input.video);
        if (!info.video || !info.audio) throw Object.assign(new Error('Pick a video with sound.'), { noRetry: true });
        ctx.progress(10, 'Listening for the words');
        const r = await engine(x, ctx.input).listen(ctx.input.video);
        if (!r.words.length) throw Object.assign(new Error('No speech found in that video.'), { noRetry: true });
        return { info, words: r.words, engine: r.engine };
      } },
      { name: 'cut', label: 'Cut the pauses', deps: ['listen'], async run(ctx) {
        const { words, info } = ctx.out('listen');
        const segs = R.keepSegments(words, info.duration, { gap: Number(ctx.input.gap) || 0.55 });
        const st = R.cutStats(segs, info.duration);
        ctx.progress(100, `${st.cuts} pauses cut, ${st.cutSec} s shorter`);
        return { segs, stats: st };
      } },
      { name: 'grade', label: 'Balance the colour', deps: ['cut'], async run(ctx) {
        const x = need(); const stats = await engine(x, ctx.input).measure(ctx.input.video, ctx.out('cut').segs, { signal: ctx.signal });
        const grade = R.gradeFrom(stats);
        ctx.progress(100, grade ? `brightness ${grade.brightness}, red ${grade.rm}, blue ${grade.bm}` : 'already balanced');
        return { stats, grade };
      } },
      { name: 'broll', label: 'B-roll from the transcript', deps: ['grade'], async run(ctx) {
        // Not a GPU-scheduler step: generation waits for an empty ComfyUI queue itself (never cancels).
        const x = need(); const eng = engine(x, ctx.input);
        const { words, info } = ctx.out('listen'); const { segs } = ctx.out('cut');
        const n = Math.max(0, Math.min(8, Math.round(Number(ctx.input.broll) || 0)));
        if (!n) return { shots: [], by: null };
        const portrait = info.h > info.w, square = info.h === info.w;
        const [W, H] = square ? [1080, 1080] : portrait ? [1080, 1920] : [1920, 1080];
        const placed = R.onTimeline(segs); const total = placed.length ? placed[placed.length - 1].start + (segs[segs.length - 1].e - segs[segs.length - 1].s) : 0;
        ctx.progress(5, 'Picking moments from the transcript');
        const picked = await eng.pickShots(words, n, info.duration);
        const slots = R.placeShots(picked.shots, placed, { total });
        const shots = [];
        try {
        for (const [i, sh] of slots.entries()) {
          ctx.progress(10 + Math.round((80 * i) / Math.max(1, slots.length)), `Shot ${i + 1} of ${slots.length}: ${sh.query}`);
          const found = await eng.searchOwn(sh, { exclude: [ctx.input.video] });
          const own = found.hit;
          sh.search = found.error ? { error: found.error } : { library: found.library, candidates: found.searched };
          if (found.error) ctx.log(`Shot ${i + 1} "${sh.query}": own media search failed (${found.error})`);
          if (own) { shots.push({ ...sh, from: 'your media', found: own, file: await eng.prepare(own, W, H, sh.len, { signal: ctx.signal }), srcDur: sh.len }); ctx.log(`Shot ${i + 1} "${sh.query}": your media ${path.basename(own.file)} (${own.score}%)`); continue; }
          if (ctx.input.generate === false) { shots.push({ ...sh, from: 'missing', reason: 'not found in your media; making shots is off' }); continue; }
          const g = await eng.generate(sh, W, H, { signal: ctx.signal, onWait: (m) => ctx.progress(null, m), holdUnload: true });
          if (g.ok) { shots.push({ ...sh, from: 'generated', found: { file: g.file, kind: 'video', still: g.still }, file: await eng.prepare({ file: g.file, kind: 'video' }, W, H, sh.len, { signal: ctx.signal }), srcDur: sh.len }); ctx.log(`Shot ${i + 1} "${sh.query}": made locally with Wan 2.2`); }
          else { shots.push({ ...sh, from: 'missing', reason: g.reason }); ctx.log(`Shot ${i + 1} "${sh.query}": left out (${g.reason})`); }
        }
        } finally {
          // The 27B comes back once, after the last shot (only if this run unloaded it).
          const back = await eng.restoreLlm();
          if (back) ctx.log('Local chat model loaded again: ' + JSON.stringify(back).slice(0, 120));
        }
        return { shots, by: picked.by };
      } },
      { name: 'project', label: 'Lay it out in the Editor', deps: ['broll'], async run(ctx) {
        const x = need(); const { words, info } = ctx.out('listen');
        const name = 'Raw edit: ' + path.basename(ctx.input.video).replace(/\.[^.]+$/, '');
        const p = R.buildProject({ name, source: ctx.input.video, info, segs: ctx.out('cut').segs, grade: ctx.out('grade').grade, shots: ctx.out('broll').shots, words, styleId: ctx.input.style });
        const clean = x.storeProject(p);
        setRun(ctx.job.id, { editorProjectId: clean.id });
        return { projectId: clean.id, items: clean.items.length, overlay: clean.items.filter((it) => it.track === 'v2').length, captionWords: clean.captions.words.length, seconds: R.cutStats(ctx.out('cut').segs, info.duration).keptSec };
      } },
      { name: 'export', label: 'Export the finished file', deps: ['project'], retries: 1, async run(ctx) {
        if (!ctx.input.exportIt) return { skipped: true };
        const x = need(); const project = x.getProject(ctx.out('project').projectId);
        if (!project) throw new Error('The Editor project is gone.');
        const r = await x.exportRun(project, { loudness: -14 }, { signal: ctx.signal, progress: (pct, d) => ctx.progress(pct, d) });
        return { outPath: r.outPath, duration: r.duration, loudness: r.loudness };
      } },
      { name: 'review', label: 'Ready for your review', deps: ['export'], async run(ctx) {
        const pr = ctx.out('project'); const ex = ctx.out('export'); const b = ctx.out('broll'); const c = ctx.out('cut');
        remember('raw-to-edit', ctx.input);
        setRun(ctx.job.id, { review: true, reviewed: false });
        const items = ex && ex.outPath && fs.existsSync(ex.outPath) ? [{ file: ex.outPath.replace(/\\/g, '/'), kind: 'video', title: path.basename(ex.outPath) }] : [];
        return { review: { recipe: 'raw-to-edit', title: path.basename(ctx.input.video), editorProjectId: pr.projectId, items, cut: c.stats, grade: ctx.out('grade').grade, broll: b.shots.map((s) => ({ query: s.query, from: s.from, at: s.start, file: s.found ? s.found.file : null, score: s.found && s.found.score != null ? s.found.score : null, search: s.search || null, reason: s.reason || null })), note: 'Open the project in the Editor to change any cut, shot or caption. Nothing was posted.' } };
      } },
    ],
  });

  function normalize(id, o, d) {
    const video = String(o.video || '').trim();
    if (!video || !fs.existsSync(video)) return { error: 'Pick a talking video on this PC.' };
    return { input: { ...o, video, style: String(o.style || d.style || 'hormozi-education'), broll: Math.max(0, Math.min(8, Math.round(Number(o.broll != null ? o.broll : d.broll) || 0))), exportIt: o.exportIt !== false, generate: o.generate !== false, gap: Math.max(0.3, Math.min(2, Number(o.gap) || 0.55)), gpuWaitMin: Math.max(0, Math.min(120, Number(o.gpuWaitMin != null ? o.gpuWaitMin : d.gpuWaitMin) || 0)) } };
  }
  function estimate(id, o) {
    const steps = ['Listen for the words (about 1 min)', 'Cut the pauses', 'Balance colour', `${o.broll} B-roll shots: your media first${o.generate ? ', then made locally when the GPU is free' : ''}`, 'Captions in ' + o.style, o.exportIt ? 'Export at -14 LUFS (about 1 min)' : 'No export', 'Your review'];
    return { minutes: 3 + (o.generate ? o.broll * 4 : 0), gpu: 1 + (o.generate ? o.broll * 4 : 0), diskMb: 300, steps };
  }
  const label = (id, o) => path.basename(o.video);
  return { normalize, estimate, label };
}

module.exports = { RAW_RECIPES, RAW, defineRaw };
