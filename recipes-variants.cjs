// Recipe: 10 versions, keep the winner (DIRECTIVE-UPGRADES-16 item 5, Round 4A). From one finished reel
// (an Editor project, or a Clips / Faceless / Character reel / Editor export file), N versions that each change
// one thing (hook text, cold open, caption look, length, title and caption copy) are rendered through the
// Editor's one render path (editor-graph buildRender via exportRun, -14 LUFS), checked (ffprobe + a contact
// sheet), and land as Post Studio drafts tagged with a variant group (variants-core.cjs). After the window the
// results pick the winner and offer it in Needs me. Nothing is posted.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const childProcess = require('node:child_process');
const V = require('./variants-core.cjs');

const VARIANT_RECIPES = [
  {
    id: 'variants', title: '10 versions, keep the winner', says: 'Makes versions of one finished reel that each change one thing (hook, first frame, captions, length, title), renders them on this PC and drafts them in Schedule post. After 48 h of results the winner is offered for the main feed. Nothing is posted.',
    uses: { skills: ['ab-testing', 'copywriting', 'social', 'mission-control-app'], repos: ['Editor render path (ffmpeg)', 'local chat model (llama.cpp)', 'Studio IQ', 'Postiz (drafts only)'] },
    inputs: [{ name: 'video', type: 'file', label: 'Finished reel' }, { name: 'editorProjectId', type: 'text', label: 'Editor project' }, { name: 'count', type: 'number', label: 'How many versions' }, { name: 'windowH', type: 'number', label: 'Hours of results before picking' }, { name: 'title', type: 'text', label: 'Title now' }, { name: 'account', type: 'text', label: 'Account' }],
    remember: ['count', 'windowH'], whoKey: 'account', defaults: { account: require('./owner-core.cjs').owner().mainAccount, count: 10, windowH: 48 },
  },
];
const slash = (p) => String(p || '').replace(/\\/g, '/');
const DRAFT_BATCH = 2;
const MIN_DETAIL = 2.2; // measured: whip-pan frames 0.02 to 1.8, normal frames 3 to 7
const exists = (f) => { try { return fs.statSync(f).isFile() && fs.statSync(f).size > 0; } catch { return false; } };

function defineVariants({ core, h, editor = null, chat = null, postStudio = null, variants = null, ffmpeg = 'ffmpeg', ffprobe = 'ffprobe', fontFile = null }) {
  const { runOf, setRun, dirFor, draftsStep, probeAll, remember } = h;
  const run = (bin, args, timeout = 600000) => new Promise((resolve, reject) => childProcess.execFile(bin, args, { windowsHide: true, timeout, maxBuffer: 16 * 1024 * 1024 }, (e, so, se) => (e ? reject(new Error(String(se || e.message).slice(-400))) : resolve({ stdout: String(so), stderr: String(se) }))));
  async function probe(file) {
    const r = await run(ffprobe, ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,width,height,avg_frame_rate:format=duration', '-of', 'json', file], 60000);
    const j = JSON.parse(r.stdout || '{}'); const v = (j.streams || []).find((s) => s.codec_type === 'video');
    const [a, b] = String((v && v.avg_frame_rate) || '30/1').split('/').map(Number);
    return { w: v ? v.width : 0, h: v ? v.height : 0, codec: v ? v.codec_name : null, fps: b ? a / b : 30, duration: Number(j.format && j.format.duration) || 0, audio: (j.streams || []).some((s) => s.codec_type === 'audio') };
  }

  /** Edge detail of one source frame (ffmpeg edgedetect + signalstats YAVG). A whip pan or a blank frame reads under 2. */
  async function detail(file, t) {
    try { const r = await run(ffmpeg, ['-v', 'error', '-ss', String(Math.max(0, t)), '-i', file, '-frames:v', '1', '-vf', 'scale=320:-2,edgedetect=low=0.08:high=0.2,signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-', '-f', 'null', '-'], 60000); const m = String(r.stdout + r.stderr).match(/YAVG=([\d.]+)/); return m ? Number(m[1]) : null; } catch { return null; }
  }
  /** Cold-open moments whose first frames show a real picture (the busiest line can sit on a blurred pan). */
  async function pickMoments(ctx, s) {
    const out = [];
    for (const m of V.moments(s.words, s.duration, 2.5, { max: 6 })) {
      if (out.length >= 2) break;
      const vals = [];
      for (const off of [0.2, 1.0]) { const f = V.sourceFrameAt(s.base, m.at + off); vals.push(f ? await detail(f.file, f.t) : null); }
      const low = vals.filter((v) => v != null).sort((x, y) => x - y)[0];
      if (low != null && low < MIN_DETAIL) { ctx.log(`Cold open at ${m.at} s skipped: the picture there is blurred or blank (detail ${low.toFixed(2)})`); continue; }
      out.push({ ...m, detail: low != null ? Math.round(low * 100) / 100 : null });
    }
    return out;
  }

  core.define('recipe:variants', {
    title: '10 versions, keep the winner',
    steps: [
      { name: 'source', label: 'Read the finished reel', async run(ctx) {
        if (!editor || !editor.storeProject) throw Object.assign(new Error('The Editor is not available.'), { noRetry: true });
        const i = ctx.input; let base; let from;
        if (i.editorProjectId) { base = editor.getProject(String(i.editorProjectId)); if (!base) throw Object.assign(new Error('That Editor project is not there any more.'), { noRetry: true }); from = 'Editor project'; }
        else { const info = await probe(i.video); if (!info.w) throw Object.assign(new Error('That file has no video.'), { noRetry: true }); base = V.projectFromFile(i.video, info, { name: i.title || undefined }); from = 'file'; }
        const words = (base.captions && base.captions.words) || [];
        const hasCaptions = !!(base.captions && base.captions.styleId && words.length);
        const duration = V.durationOf(base);
        ctx.progress(100, `${from}: ${duration.toFixed(1)} s, ${hasCaptions ? 'own captions track (' + base.captions.styleId + ')' : 'captions burned in or none, so no caption-look versions'}`);
        return { from, base, duration, hasCaptions, styleId: hasCaptions ? base.captions.styleId : null, words, title: String(i.title || base.name || 'Reel').slice(0, 100) };
      } },
      { name: 'plan', label: 'Plan the versions (one change each)', deps: ['source'], async run(ctx) {
        const s = ctx.out('source'); const n = ctx.input.count;
        let ideas = { hooks: [], titles: [] }; let by = 'fallback';
        if (chat) {
          ctx.progress(20, 'Hooks and titles from the local chat model');
          try { ideas = V.parseIdeas((await chat(V.ideaMessages({ title: s.title, transcript: s.words.map((w) => w.w).join(' '), n: 3 }), { maxTokens: 500, temperature: 0.8 })).text, 3); by = 'local chat model'; } catch (e) { ctx.log('27B did not answer: ' + e.message); }
        }
        const fb = V.fallbackIdeas({ title: s.title, words: s.words, n: 3 });
        if (ideas.hooks.length < 2) ideas.hooks = [...ideas.hooks, ...fb.hooks].slice(0, 3);
        if (ideas.titles.length < 2) ideas.titles = [...ideas.titles, ...fb.titles].slice(0, 3);
        const plan = V.planVariants({ count: n, duration: s.duration, hasCaptions: s.hasCaptions, styleId: s.styleId, hooks: ideas.hooks, titles: ideas.titles, moments: await pickMoments(ctx, s) });
        const gid = runOf(ctx.job.id).groupId || 'vg-' + String(ctx.job.id).replace(/^recipe:variants-/, '').replace(/[^a-z0-9]/gi, '').slice(0, 14);
        setRun(ctx.job.id, { groupId: gid });
        const list = plan.map((v) => ({ ...v, id: `${gid}-v${v.n}`, title: v.kind === 'title' ? v.change.title : s.title, hook: v.kind === 'hook' ? v.change.hook : '' }));
        ctx.progress(100, `${list.length} versions: ${Object.entries(list.reduce((m, v) => ((m[v.kind] = (m[v.kind] || 0) + 1), m), {})).map(([k, c]) => `${c} ${k}`).join(', ')} (ideas: ${by})`);
        return { groupId: gid, ideasBy: by, ideas, variants: list };
      } },
      { name: 'render', label: 'Render every version (Editor render path)', deps: ['plan'], retries: 1, async run(ctx) {
        const s = ctx.out('source'); const pl = ctx.out('plan');
        const done = { ...(runOf(ctx.job.id).renders || {}) };
        const out = [];
        for (const [k, v] of pl.variants.entries()) {
          if (ctx.signal.aborted) throw Object.assign(new Error('Cancelled.'), { cancelled: true });
          let f = done[v.id];
          if (!f || !exists(f.file)) {
            ctx.progress(Math.round((100 * k) / pl.variants.length), `Version ${v.n} of ${pl.variants.length}: ${V.KINDS[v.kind]}`);
            const p = editor.storeProject({ ...V.applyVariant(s.base, v), id: `edp-${v.id}` });
            const r = await editor.exportRun(p, { preset: null, loudness: -14 }, { signal: ctx.signal, progress: (pc, d) => ctx.progress(Math.round((100 * (k + (pc || 0) / 100)) / pl.variants.length), `Version ${v.n}: ${d || ''}`) });
            f = { file: slash(r.outPath), projectId: p.id }; done[v.id] = f; setRun(ctx.job.id, { renders: done });
          }
          const info = await probe(f.file);
          out.push({ ...v, file: f.file, projectId: f.projectId, probe: { w: info.w, h: info.h, codec: info.codec, fps: Math.round(info.fps * 100) / 100, duration: Math.round(info.duration * 100) / 100, audio: info.audio } });
        }
        const bad = out.filter((x) => !x.probe.w || !x.probe.duration);
        if (bad.length) throw new Error(`${bad.length} version${bad.length > 1 ? 's' : ''} did not render: ${bad.map((x) => 'v' + x.n).join(', ')}`);
        return { versions: out };
      } },
      { name: 'sheet', label: 'Contact sheet to check by eye', deps: ['render'], async run(ctx) {
        const vs = ctx.out('render').versions; const dir = dirFor(ctx.job.id); fs.mkdirSync(dir, { recursive: true });
        const cols = 5; const rows = Math.ceil(vs.length / cols); const tiles = [];
        for (const v of vs) {
          const at = v.kind === 'length' ? Math.max(0.3, v.probe.duration - 1.2) : v.kind === 'open' ? 0.8 : 1.0;
          const t = path.join(dir, `tile-${v.n}.jpg`);
          const label = `v${v.n} ${v.kind} ${v.probe.duration}s`.replace(/[:']/g, ' ');
          const draw = fontFile && exists(fontFile) ? `,drawtext=fontfile='${slash(fontFile).replace(/:/g, '\\:')}':text='${label}':x=12:y=h-th-14:fontsize=26:fontcolor=white:box=1:boxcolor=black@0.7:boxborderw=8` : '';
          await run(ffmpeg, ['-y', '-v', 'error', '-ss', String(at), '-i', v.file, '-frames:v', '1', '-vf', `scale=324:-2${draw}`, '-q:v', '4', t]);
          tiles.push(t);
        }
        const sheet = path.join(dir, 'contact-sheet.jpg');
        const inputs = tiles.flatMap((t) => ['-i', t]);
        const layout = tiles.map((_, k) => `${(k % cols) === 0 ? '0' : Array.from({ length: k % cols }, (_, j) => `w${j}`).join('+')}_${Math.floor(k / cols) === 0 ? '0' : Array.from({ length: Math.floor(k / cols) }, (_, j) => `h${j * cols}`).join('+')}`).join('|');
        await run(ffmpeg, ['-y', '-v', 'error', ...inputs, '-filter_complex', `${tiles.map((_, k) => `[${k}]`).join('')}xstack=inputs=${tiles.length}:layout=${layout}:fill=black`, '-frames:v', '1', '-q:v', '3', sheet]);
        ctx.progress(100, `${tiles.length} tiles, ${cols}x${rows}`);
        return { sheet: slash(sheet) };
      } },
      { name: 'drafts', label: 'Drafts in Schedule post, tagged with the variant group', deps: ['sheet'], retries: 1, async run(ctx) {
        const pl = ctx.out('plan'); const vs = ctx.out('render').versions;
        const files = vs.map((v) => ({ file: v.file, title: v.title, hook: v.hook || '', item: { variantGroup: pl.groupId, variant: { n: v.n, kind: v.kind, label: v.label }, burnedHook: true } }));
        // Two at a time: ten caption writers at once queue on the local 27B and time out (6 of 10 in the first proof).
        const merged = { ...(runOf(ctx.job.id).variantPostJobIds || {}) }; const drafts = []; const failedChunks = [];
        for (let k = 0; k < files.length; k += DRAFT_BATCH) {
          const chunk = files.slice(k, k + DRAFT_BATCH);
          setRun(ctx.job.id, { postJobIds: merged });
          try { const d = await draftsStep(ctx, chunk, ctx.input.account); Object.assign(merged, d.postJobIds); drafts.push(...d.drafts); }
          catch (e) { if (e.cancelled) throw e; failedChunks.push(e.message); Object.assign(merged, runOf(ctx.job.id).postJobIds || {}); }
          setRun(ctx.job.id, { variantPostJobIds: merged, postJobIds: merged });
        }
        if (!drafts.length) throw new Error('Schedule post failed: ' + (failedChunks[0] || 'unknown'));
        if (failedChunks.length) ctx.log(`${failedChunks.length} draft batch failed: ${failedChunks[0]}`);
        // One change each: every version that is not a title test gets the same post copy per platform (the
        // first such version's), so only the video differs. Title versions keep their own copy.
        let shared = 0;
        if (postStudio) {
          const jobOf = (v) => { const id = merged[v.file]; const j = id ? postStudio.job(id) : null; return j && j.ok ? j.job : null; };
          const ref = [...vs.filter((v) => v.kind !== 'title' && v.kind !== 'hook'), ...vs.filter((v) => v.kind === 'hook')].map(jobOf).find((j) => j && j.status === 'review');
          const byPlat = new Map(((ref && ref.versions) || []).map((x) => [x.account + '|' + x.platform, x.caption]));
          for (const v of vs) {
            if (v.kind === 'title') continue; const j = jobOf(v); if (!j || j === ref || j.id === (ref && ref.id)) continue;
            for (const x of j.versions || []) { const c = byPlat.get(x.account + '|' + x.platform); if (c && x.caption !== c) { const u = postStudio.update(j.id, x.id, { caption: c }); if (u && u.ok) shared++; } }
          }
        }
        return { postJobIds: merged, drafts, sharedCopy: shared };
      } },
      { name: 'group', label: 'Start the results window', deps: ['drafts'], async run(ctx) {
        const s = ctx.out('source'); const pl = ctx.out('plan'); const vs = ctx.out('render').versions; const d = ctx.out('drafts');
        const existing = variants.get(pl.groupId);
        const g = existing || variants.create({ id: pl.groupId, title: s.title, account: ctx.input.account, windowH: ctx.input.windowH, jobId: ctx.job.id, sheet: ctx.out('sheet').sheet, workflow: ctx.input.workflow || null,
          source: { from: s.from, video: ctx.input.video || null, projectId: ctx.input.editorProjectId || null, duration: s.duration },
          variants: vs.map((v) => ({ id: v.id, n: v.n, kind: v.kind, label: v.label, change: v.change, title: v.title, hook: v.hook || '', file: v.file, projectId: v.projectId, postJobId: d.postJobIds[v.file] || null, probe: v.probe })) });
        return { groupId: g.id, windowH: g.windowH, variants: g.variants.length };
      } },
      { name: 'review', label: 'Ready for your review', deps: ['group'], async run(ctx) {
        const s = ctx.out('source'); const vs = ctx.out('render').versions; const d = ctx.out('drafts'); const g = ctx.out('group');
        const items = await probeAll(vs.map((v) => ({ file: v.file, title: `v${v.n} ${V.KINDS[v.kind]}: ${v.label}`.slice(0, 120), kind: 'short', source: { tool: '10 versions', jobId: ctx.job.id, variantGroup: g.groupId }, postJobId: d.postJobIds[v.file] || null })));
        remember('variants', ctx.input);
        setRun(ctx.job.id, { review: true, reviewed: false });
        return { review: { recipe: 'variants', title: `${vs.length} versions of ${s.title}`, account: ctx.input.account, items, drafts: d.drafts, variantGroup: g.groupId, sheet: ctx.out('sheet').sheet,
          note: `${vs.length} versions are drafts in Schedule post, tagged ${g.groupId}. Post the ones you like; ${g.windowH} h after the first post the results pick the winner and it is in Activity, Waiting for you, as 'Post the winner to the main feed'. Nothing was posted.` } };
      } },
    ],
  });

  function normalize(id, o) {
    o.video = String(o.video || '').trim(); o.editorProjectId = String(o.editorProjectId || '').trim();
    if (!o.video && !o.editorProjectId) return { error: 'Pick a finished reel or an Editor project.' };
    if (!o.editorProjectId && !exists(o.video)) return { error: 'That video file is not there.' };
    if (o.editorProjectId && editor && !editor.getProject(o.editorProjectId)) return { error: 'That Editor project is not there any more.' };
    o.count = Math.max(2, Math.min(20, Math.round(Number(o.count) || 10)));
    o.windowH = Math.max(6, Math.min(24 * 14, Math.round(Number(o.windowH) || 48)));
    o.workflow = o.workflow || null;
    return { input: o };
  }
  function estimate(id, o) {
    // Measured on the Round 4A proof: an Editor export of a ~24 s 1080x1920 reel takes about 15 s here.
    const min = Math.max(2, Math.round(o.count * 0.4 + o.count * 0.8));
    return { minutes: min, gpu: 0, diskMb: o.count * 25, steps: ['Read the reel', `Plan ${o.count} versions, one change each (hook, first frame, captions, length, title)`, `Render ${o.count} versions at -14 LUFS`, 'Contact sheet to check by eye', `Drafts for ${o.account}, tagged with a variant group`, `Results window: ${o.windowH} h after the first post`, 'Your review'] };
  }
  const label = (id, o) => String(o.title || (o.video ? path.basename(o.video) : ((editor && editor.getProject(o.editorProjectId)) || {}).name || o.editorProjectId)).slice(0, 40);
  return { normalize, estimate, label };
}

module.exports = { VARIANT_RECIPES, defineVariants };
