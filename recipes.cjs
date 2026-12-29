// Recipes: whole workflows from one button, on the job engine (DIRECTIVE-NEXT-EVOLUTION Phase 3.2).
// Each recipe shows an estimate first, takes one confirm, runs as a durable jobs-core job (Retry from
// this step, resume after a restart) and ends on ONE review in Agents > Needs me. Nothing posts,
// uploads or spends: the last tool step makes Post Studio drafts, which only the owner's Approve sends.
// Recipes remember the last choices per account or artist (%APPDATA%/CommandCenter/recipe-defaults.json).
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const childProcess = require('node:child_process');

const readJson = (f, fb) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return fb; } };
const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); const t = f + '.tmp'; fs.writeFileSync(t, JSON.stringify(v, null, 1)); fs.renameSync(t, f); };
const slash = (p) => String(p || '').replace(/\\/g, '/');
const fileUrl = (p) => 'file:///' + encodeURI(slash(p)).replace(/#/g, '%23').replace(/\?/g, '%3F').replace(/\$/g, '%24').replace(/@/g, '%40');
const exists = (f) => { try { return fs.statSync(f).isFile() && fs.statSync(f).size > 0; } catch { return false; } };
const DONE_CLIPS = new Set(['completed', 'done']);
const FAILED_CLIPS = new Set(['error', 'failed', 'cancelled']);

const RECIPES = [
  {
    id: 'long-to-shorts', title: 'Long video to Shorts', says: 'Finds the best moments, saves them as tall clips with captions, and writes a draft per platform.',
    uses: { skills: ['social', 'copywriting'], repos: ['yt-dlp'] },
    inputs: [{ name: 'video', type: 'url|file', required: true, label: 'Link or video' }, { name: 'account', type: 'text', label: 'Account' }, { name: 'count', type: 'number', label: 'How many Shorts' }],
    remember: ['count', 'style'], whoKey: 'account', defaults: { account: require('./owner-core.cjs').owner().mainAccount, count: 3 },
  },
  {
    id: 'release-song', title: 'Release a song', says: 'Lyric video (wide + vertical), vertical clips of the best parts, titles, description, thumbnail and post drafts.',
    uses: { skills: ['launch', 'social', 'copywriting', 'hyperframes'], repos: ['viral-edit', 'ai-thumbnail-pro'] },
    inputs: [{ name: 'song', type: 'audio', required: true, label: 'Song' }, { name: 'artist', type: 'text', label: 'Artist' }, { name: 'title', type: 'text', label: 'Song title' }, { name: 'account', type: 'text', label: 'Account' }, { name: 'count', type: 'number', label: 'How many clips' }],
    remember: ['account', 'count', 'seconds'], whoKey: 'artist', defaults: { artist: require('./owner-core.cjs').owner().artist, account: require('./owner-core.cjs').owner().mainAccount, count: 3, seconds: 20 },
  },
  ...require('./recipes-raw.cjs').RAW_RECIPES,
  ...require('./recipes-character.cjs').CHARACTER_RECIPES,
  ...require('./recipes-variants.cjs').VARIANT_RECIPES,
];
const RAW = require('./recipes-raw.cjs').RAW;
const CHAR = new Set(['character-reel']);
const VAR = new Set(['variants']);

function createRecipes({ core, dataDir, outRoot, assets = null, clipsJobs = null, clipMaker = null, postStudio = null, lyric = null, chat = null, thumb = null, ffmpeg = 'ffmpeg', accounts = null, gpuProbe = null, pollMs = 4000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), packTitles = null, siq = null, fontFile = null, ffprobe = null, projects = null, kits = null, editor = null, comfyRoot = null, llmGuard = null, vram = null, voicePy = null, pipeDir = null }) {
  const runsFile = path.join(dataDir, 'recipe-runs.json');
  const defaultsFile = path.join(dataDir, 'recipe-defaults.json');
  const runs = () => readJson(runsFile, { runs: {} });
  const runOf = (jobId) => runs().runs[jobId] || {};
  const setRun = (jobId, patch) => { const r = runs(); r.runs[jobId] = { ...(r.runs[jobId] || {}), ...patch }; writeJson(runsFile, r); return r.runs[jobId]; };
  const dirFor = (jobId) => path.join(outRoot, String(jobId).replace(/[<>:"/\\|?*]+/g, '-'));
  const recipe = (id) => RECIPES.find((r) => r.id === id) || null;

  // ---------- defaults that learn ----------
  function defaultsFor(id, who = null) {
    const rc = recipe(id); if (!rc) return {};
    const d = readJson(defaultsFile, {});
    const last = d[id + ':last'] || {};
    const whoVal = who || last[rc.whoKey] || rc.defaults[rc.whoKey];
    return { ...rc.defaults, ...last, ...(d[id + ':' + whoVal] || {}), [rc.whoKey]: whoVal };
  }
  function remember(id, input) {
    const rc = recipe(id); if (!rc) return;
    const d = readJson(defaultsFile, {});
    const who = input[rc.whoKey];
    const keep = Object.fromEntries(rc.remember.filter((k) => input[k] != null).map((k) => [k, input[k]]));
    d[id + ':last'] = { ...(d[id + ':last'] || {}), [rc.whoKey]: who, ...keep };
    if (who) d[id + ':' + who] = { ...(d[id + ':' + who] || {}), ...keep };
    writeJson(defaultsFile, d);
  }
  const styleFor = (accountId) => { try { const a = accounts && accounts(accountId); return (a && a.viralStyle) || 'podcast-clip'; } catch { return 'podcast-clip'; } };

  // ---------- shared helpers ----------
  async function waitFor(check, { signal, onTick = () => {}, ms = pollMs, timeoutMs = 6 * 3600000 } = {}) {
    const t0 = Date.now();
    for (;;) {
      if (signal && signal.aborted) throw Object.assign(new Error('Cancelled.'), { cancelled: true });
      const r = await check();
      if (r) return r;
      if (Date.now() - t0 > timeoutMs) throw new Error('Timed out waiting.');
      onTick();
      await sleep(ms);
    }
  }
  /** Post Studio drafts for each file (reused after a restart); waits until every job is at review. */
  async function draftsStep(ctx, files, account, { credits = [] } = {}) {
    if (!postStudio) throw Object.assign(new Error('Schedule post is not available.'), { noRetry: true });
    const prev = runOf(ctx.job.id).postJobIds || {};
    // Only this run's files: drafts of files an earlier attempt replaced are not counted again.
    const ids = Object.fromEntries(files.filter((f) => prev[f.file]).map((f) => [f.file, prev[f.file]]));
    for (const f of files) {
      if (ids[f.file] && postStudio.job(ids[f.file]).ok && postStudio.job(ids[f.file]).job.status !== 'error') continue;
      const item = { id: 'asset:' + path.basename(f.file), kind: 'clip', origin: 'Recipes', file: f.file, url: fileUrl(f.file), title: f.title || path.basename(f.file).replace(/\.[^.]+$/, ''), hook: f.hook || '', ...(f.item || {}) };
      const r = postStudio.start({ item, accountIds: [account], aiVisuals: false, credits });
      if (!r || !r.ok) throw new Error((r && r.error) || 'Schedule post could not start.');
      ids[f.file] = r.id; setRun(ctx.job.id, { postJobIds: ids });
      ctx.log(`Drafts started for ${path.basename(f.file)} (Post job ${r.id})`);
    }
    const states = await waitFor(() => {
      const st = Object.values(ids).map((id) => { const j = postStudio.job(id); return j.ok ? j.job : { status: 'error', error: 'gone' }; });
      ctx.progress(Math.round(100 * st.filter((j) => ['review', 'error', 'scheduled', 'done'].includes(j.status)).length / Math.max(1, st.length)), `Drafts: ${st.map((j) => j.status).join(', ')}`);
      return st.every((j) => j.status !== 'running' && j.status !== 'queued' && j.status !== 'waiting-gpu' && j.status !== 'understanding') && st.length ? st : null;
    }, { signal: ctx.signal });
    const failed = states.filter((j) => j.status === 'error');
    if (failed.length === states.length) throw new Error('Schedule post failed: ' + (failed[0].error || 'unknown'));
    return { postJobIds: ids, drafts: states.map((j) => ({ id: j.id, status: j.status, versions: (j.versions || []).length, error: j.error || null })) };
  }
  async function probeAll(list) {
    const out = [];
    for (const f of list) {
      let probe = null;
      if (assets) { try { const a = assets.add(f.file, { origin: 'Recipes', kind: f.kind || 'short', title: f.title, source: f.source, parents: f.parents || [] }); probe = a ? (await assets.probe(a.id)).probe : null; } catch { probe = null; } }
      out.push({ ...f, url: fileUrl(f.file), probe });
    }
    return out;
  }
  function frameAt(video, sec, out) {
    return new Promise((resolve, reject) => childProcess.execFile(ffmpeg, ['-y', '-v', 'error', '-ss', String(sec), '-i', video, '-frames:v', '1', out], { windowsHide: true, timeout: 60000 }, (err) => (err || !exists(out) ? reject(new Error('Could not grab a frame.')) : resolve(out))));
  }

  // ---------- Long video to Shorts ----------
  // Made by the Clips page's own maker (clipper.cjs). A run that started on the older link maker finishes there.
  const oldClipsJob = (jobId) => { const id = runOf(jobId).clipsJobId; const j = id && clipsJobs && clipsJobs.list().find((x) => x.id === id); return j && !FAILED_CLIPS.has(j.status) ? j : null; };
  core.define('recipe:long-to-shorts', {
    title: 'Long video to Shorts',
    steps: [
      { name: 'find', label: 'Find the best moments', gpu: true, needsGpu: (ctx) => !clipMaker || !clipMaker.onCard || clipMaker.onCard() || !!oldClipsJob(ctx.job.id), retries: 1, async run(ctx) {
        if (clipMaker && !oldClipsJob(ctx.job.id)) {
          const f = await clipMaker.find({ video: ctx.input.video, count: ctx.input.count, known: runOf(ctx.job.id).clipsProjectId || null, signal: ctx.signal, onStart: (id) => setRun(ctx.job.id, { clipsProjectId: id }), onStep: (pct, detail) => ctx.progress(pct, detail) });
          return { clipsProjectId: f.id, sourceTitle: f.name || '', clips: f.clips.map((c) => ({ id: c.id, title: c.title || '', hook: c.title || '', score: c.score == null ? null : c.score })) };
        }
        if (!clipsJobs) throw Object.assign(new Error('Clips is not available.'), { noRetry: true });
        const { video, count } = ctx.input;
        let id = runOf(ctx.job.id).clipsJobId;
        const prev = id && clipsJobs.list().find((j) => j.id === id);
        // Re-attach after a restart while the Clips job runs or is done; a failed one is started fresh.
        if (!prev || FAILED_CLIPS.has(prev.status)) {
          const settings = { clips: Math.max(count, Math.min(15, count + 2)) };
          const r = /^https?:/i.test(video) ? clipsJobs.start({ url: video, settings }) : clipsJobs.startFile({ path: video, settings });
          if (!r || !r.ok) throw new Error((r && r.error) || 'Clips could not start.');
          id = r.job.id; setRun(ctx.job.id, { clipsJobId: id });
          ctx.log('Clips job ' + id + ' started');
        } else ctx.log('Picking up Clips job ' + id + ' after a restart');
        const job = await waitFor(() => {
          const j = clipsJobs.list().find((x) => x.id === id);
          if (!j) throw new Error('The Clips job is gone.');
          ctx.progress(j.progress == null ? null : j.progress, [j.stage, j.detail].filter(Boolean).join(': '));
          if (FAILED_CLIPS.has(j.status)) throw new Error(j.error || 'Clips stopped: ' + j.status);
          return DONE_CLIPS.has(j.status) ? j : null;
        }, { signal: ctx.signal });
        const clips = (job.clips || []).filter((c) => c.file && exists(c.file)).sort((a, b) => (b.score || 0) - (a.score || 0)).slice(0, count)
          .map((c) => ({ index: c.index, file: slash(c.file), title: c.title || '', hook: c.hook || '', score: c.score == null ? null : c.score }));
        if (!clips.length) throw new Error('Clips found no moments in this video.');
        return { clipsJobId: id, sourceTitle: job.sourceTitle || job.label || '', clips };
      } },
      { name: 'edit', label: 'Save with captions', deps: ['find'], retries: 1, async run(ctx) {
        const f = ctx.out('find'); const style = ctx.input.style;
        if (f.clipsProjectId) {
          const saved = await clipMaker.save({ id: f.clipsProjectId, clipIds: f.clips.map((c) => c.id), captions: clipMaker.captionsFor(style), signal: ctx.signal, onStep: (pct, detail) => ctx.progress(pct, detail) });
          return { style, clips: f.clips.map((c) => ({ ...c, file: slash((saved.find((s) => s.clipId === c.id) || {}).file) })).filter((c) => exists(c.file)) };
        }
        const done = [];
        for (const [i, c] of f.clips.entries()) {
          ctx.progress(Math.round((100 * i) / f.clips.length), `Editing clip ${i + 1} of ${f.clips.length} in ${style}`);
          const cur = (clipsJobs.list().find((j) => j.id === f.clipsJobId) || { clips: [] }).clips.find((x) => x.index === c.index) || {};
          if (cur.viral && cur.viral.styleId === style && exists(cur.file)) { done.push({ ...c, file: slash(cur.file), styleScore: cur.viral.score || null }); continue; }
          const r = await clipsJobs.viralClip(f.clipsJobId, c.index, { styleId: style, score: true });
          if (!r || !r.ok) throw new Error(`Clip ${i + 1}: ${(r && r.error) || 'edit failed'}`);
          done.push({ ...c, file: slash(r.clip.file), styleScore: (r.score && (r.score.total != null ? r.score.total : r.score)) || null });
        }
        return { style, clips: done };
      } },
      { name: 'captions', label: 'Captions ready to check', deps: ['edit'], async run(ctx) {
        // The captions are in the picture; a word is put right on the Clips page, where the clip still stands.
        if (ctx.out('find').clipsProjectId) { ctx.progress(100, 'Change a word or a cut on the Clips page'); return { clips: ctx.out('edit').clips.map((c) => ({ ...c, captions: null })) }; }
        const clips = ctx.out('edit').clips.map((c) => {
          const side = path.join(path.dirname(c.file), '.live-captions', path.basename(c.file).replace(/\.[^.]+$/, '') + '.captions.json');
          return { ...c, captions: exists(side) ? slash(side) : null };
        });
        ctx.progress(100, `${clips.filter((c) => c.captions).length} of ${clips.length} have editable captions`);
        return { clips };
      } },
      { name: 'drafts', label: 'Write drafts per platform', deps: ['captions'], retries: 1, async run(ctx) {
        return draftsStep(ctx, ctx.out('captions').clips, ctx.input.account);
      } },
      { name: 'review', label: 'Ready for your review', deps: ['drafts'], async run(ctx) {
        const f = ctx.out('find'); const clips = ctx.out('captions').clips; const d = ctx.out('drafts');
        const items = await probeAll(clips.map((c) => ({ ...c, kind: 'short', source: { tool: 'Long video to Shorts', jobId: ctx.job.id }, postJobId: d.postJobIds[c.file] || null })));
        remember('long-to-shorts', ctx.input);
        setRun(ctx.job.id, { review: true, reviewed: false });
        return { review: { recipe: 'long-to-shorts', title: f.sourceTitle || 'Shorts', account: ctx.input.account, style: ctx.input.style, items, drafts: d.drafts, note: 'Nothing was posted. Approve drafts in Schedule post when you are happy.' } };
      } },
    ],
  });

  // ---------- Release a song ----------
  core.define('recipe:release-song', {
    title: 'Release a song',
    steps: [
      { name: 'listen', label: 'Listen for the best parts', retries: 1, async run(ctx) {
        if (!lyric) throw Object.assign(new Error('The lyric video renderer is not available.'), { noRetry: true });
        const a = await lyric.analyse(ctx.input.song);
        const windows = require('./lyrics-promo.cjs').pickWindows(a, ctx.input.seconds, ctx.input.count);
        ctx.progress(100, `${windows.length} parts picked, ${(a.words || []).length} sung words heard`);
        return { windows, duration: a.duration, words: (a.words || []).length, tempo: a.tempo || null, sample: (a.words || []).slice(0, 40).map((w) => w.w).join(' ') };
      } },
      { name: 'lyric', label: 'Lyric video (wide and vertical)', deps: ['listen'], gpu: true, retries: 1, async run(ctx) {
        const L = ctx.out('listen'); const dir = path.join(dirFor(ctx.job.id), 'lyric');
        const r = await lyric.start({ audio: ctx.input.song, artist: ctx.input.artist, title: ctx.input.title, seconds: ctx.input.seconds, formats: ['16:9', '9:16'], window: L.windows[0], outDir: dir });
        if (!r.ok) throw new Error(r.error);
        ctx.progress(null, 'Rendering 2 lyric videos');
        await r.promise;
        const [wide, tall] = r.outputs;
        if (!exists(wide) || !exists(tall)) throw new Error('A lyric video did not render.');
        return { wide: slash(wide), vertical: slash(tall), window: L.windows[0] };
      } },
      { name: 'clips', label: 'Vertical clips of the best parts', deps: ['lyric'], gpu: true, retries: 1, async run(ctx) {
        const L = ctx.out('listen'); const ly = ctx.out('lyric');
        const clips = [{ file: ly.vertical, title: `${ctx.input.title} (part 1)`, window: ly.window }];
        for (let k = 1; k < L.windows.length; k++) {
          ctx.progress(Math.round((100 * k) / L.windows.length), `Rendering clip ${k + 1} of ${L.windows.length}`);
          const r = await lyric.start({ audio: ctx.input.song, artist: ctx.input.artist, title: ctx.input.title, seconds: ctx.input.seconds, formats: ['9:16'], window: L.windows[k], outDir: path.join(dirFor(ctx.job.id), 'clip-' + (k + 1)) });
          if (!r.ok) throw new Error(r.error);
          await r.promise;
          if (!exists(r.outputs[0])) throw new Error(`Clip ${k + 1} did not render.`);
          clips.push({ file: slash(r.outputs[0]), title: `${ctx.input.title} (part ${k + 1})`, window: L.windows[k] });
        }
        return { clips };
      } },
      { name: 'package', label: 'Titles, description and thumbnail', deps: ['clips'], retries: 1, async run(ctx) {
        const L = ctx.out('listen'); const ly = ctx.out('lyric');
        const P = require('./yt-pack.cjs');
        let titles = []; let titleNote = null;
        const instrumental = (L.words || 0) < 8;
        try {
          // An instrumental has no lyrics: never call it a lyric video (honesty, like the 4K rule).
          const brief = (instrumental ? `Visualizer video for the instrumental "${ctx.input.title}" by ${ctx.input.artist}. It has no lyrics: do not say lyrics or lyric video.` : `Lyric video for the song "${ctx.input.title}" by ${ctx.input.artist}. Lyrics start: ${L.sample}`).slice(0, 700);
          const t = packTitles ? await packTitles({ brief }) : await P.generateTitles(chat, { kind: 'faceless', findingsWorkflow: 'music', brief, keywords: [ctx.input.artist, ctx.input.title].filter(Boolean), recent: [] });
          titles = (t.titles || []).map((x) => (typeof x === 'string' ? x : x.title)).filter(Boolean).filter((x) => !instrumental || !/lyric/i.test(x)).slice(0, 5);
        } catch (e) { titleNote = 'Local brain busy, titles from the song name: ' + String((e && e.message) || e).slice(0, 120); }
        if (!titles.length) titles = instrumental ? [`${ctx.input.artist} - ${ctx.input.title} (Visualizer)`, `${ctx.input.title} (Official Audio)`] : [`${ctx.input.artist} - ${ctx.input.title} (Lyric Video)`, `${ctx.input.title} (Lyrics)`];
        const description = P.buildDescription({ title: titles[0], hook: `${ctx.input.title} by ${ctx.input.artist}.`, artist: ctx.input.artist });
        const dir = dirFor(ctx.job.id); fs.mkdirSync(dir, { recursive: true });
        const framePng = path.join(dir, 'thumb-frame.png');
        const frame = await frameAt(ly.wide, Math.max(1, Math.min(8, (ly.window.end - ly.window.start) / 2)), framePng).catch(() => frameAt(ly.wide, 0, framePng));
        let thumbnail = null; let thumbScore = null;
        const words = String(ctx.input.title || '').split(/\s+/).slice(0, 3).join(' ').toUpperCase();
        if (thumb) {
          try { thumbnail = slash((await thumb.composite({ out: path.join(dir, 'thumbnail.png'), lines: [words], bg: frame })).file); thumbScore = await thumb.score(thumbnail, { words }); } catch (e) { ctx.log('Thumbnail: ' + e.message); thumbnail = slash(frame); }
        } else thumbnail = slash(frame);
        const pack = { instrumental, titles, description: typeof description === 'string' ? description : description.text || String(description), thumbnail, thumbScore: thumbScore && thumbScore.score, titleNote };
        writeJson(path.join(dir, 'package.json'), pack);
        return pack;
      } },
      { name: 'drafts', label: 'Write post drafts', deps: ['package'], retries: 1, async run(ctx) {
        return draftsStep(ctx, ctx.out('clips').clips, ctx.input.account);
      } },
      { name: 'review', label: 'Ready for your review', deps: ['drafts'], async run(ctx) {
        const ly = ctx.out('lyric'); const c = ctx.out('clips').clips; const pk = ctx.out('package'); const d = ctx.out('drafts');
        const src = { tool: 'Release a song', jobId: ctx.job.id };
        const parent = assets ? [assets.idOf(ctx.input.song)] : [];
        const items = await probeAll([
          { file: ly.wide, title: `${ctx.input.title} lyric video (wide)`, kind: 'lyric video', source: src, parents: parent },
          ...c.map((x) => ({ ...x, kind: 'clip', source: src, parents: parent, postJobId: d.postJobIds[x.file] || null })),
        ]);
        if (assets && pk.thumbnail) assets.add(pk.thumbnail, { origin: 'Recipes', kind: 'thumbnail', source: src, parents: parent });
        remember('release-song', ctx.input);
        setRun(ctx.job.id, { review: true, reviewed: false });
        return { review: { recipe: 'release-song', title: `${ctx.input.artist} - ${ctx.input.title}`, account: ctx.input.account, items, package: pk, drafts: d.drafts, note: 'Nothing was posted or uploaded. Approve drafts in Schedule post; upload the wide video to YouTube yourself.' } };
      } },
    ],
  });

  // ---------- Raw video to finished edit (recipes-raw.cjs, lands in the Editor) ----------
  const raw = require('./recipes-raw.cjs').defineRaw({ core, siq, chat, h: { setRun, remember } });
  // ---------- Character reel (recipes-character.cjs) ----------
  const character = require('./recipes-character.cjs').defineCharacter({ core, dataDir, kits, editor, postStudio, ffmpeg, ffprobe: ffprobe || 'ffprobe', comfyRoot, llmGuard, vram, voicePy, pipeDir,
    h: { runOf, setRun, dirFor, waitFor, draftsStep, probeAll, remember, sleep, pollMs } });
  // ---------- 10 versions, keep the winner (recipes-variants.cjs, variants-core.cjs) ----------
  const vars = require('./recipes-variants.cjs').defineVariants({ core, editor, chat, postStudio, ffmpeg, ffprobe: ffprobe || 'ffprobe', fontFile, variants: require('./variants-core.cjs').createVariants({ dataDir, postStudio }),
    h: { runOf, setRun, dirFor, waitFor, draftsStep, probeAll, remember, sleep, pollMs } });

  // ---------- estimate, start, review ----------
  function normalize(id, input = {}) {
    const rc = recipe(id); if (!rc) return { error: 'Unknown recipe.' };
    // A chosen kit (kits-core.cjs) fills account, artist, style, scene and voice; typed input still wins.
    let kin = {};
    if (input.kitId) {
      if (!kits || !kits.get(String(input.kitId))) return { error: 'That person is not there any more.' };
      kin = kits.recipeInput(String(input.kitId), id);
    }
    const given = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== '' && v != null));
    const d = defaultsFor(id, given[rc.whoKey] || kin[rc.whoKey] || null);
    const o = { ...d, ...kin, ...given };
    if (RAW.has(id)) return raw.normalize(id, o, d);
    if (CHAR.has(id)) return character.normalize(id, o, d);
    if (VAR.has(id)) return vars.normalize(id, o, d);
    o.count = Math.max(1, Math.min(id === 'release-song' ? 5 : 8, Math.round(Number(o.count) || d.count || 3)));
    if (id === 'long-to-shorts') {
      o.video = String(o.video || '').trim();
      if (!o.video) return { error: 'Paste a link or pick a video.' };
      if (!/^https?:\/\//i.test(o.video) && !exists(o.video)) return { error: 'That video file is not there.' };
      o.style = o.style || styleFor(o.account);
    } else {
      o.song = String(o.song || '').trim();
      if (!o.song || !exists(o.song)) return { error: 'Pick a song.' };
      // Default title: the song's library title (the Music Generator prompt), else the file name.
      let libTitle = null; try { libTitle = assets ? (assets.byFile(o.song) || {}).title : null; } catch { libTitle = null; }
      o.title = String(o.title || '').trim() || libTitle || path.basename(o.song).replace(/\.[^.]+$/, '').replace(/_/g, ' ');
      o.artist = String(o.artist || '').trim() || require('./owner-core.cjs').owner().artist;
      o.seconds = Math.max(10, Math.min(45, Number(o.seconds) || 20));
    }
    return { input: o };
  }
  async function sourceSeconds(id, o) {
    const file = id === 'long-to-shorts' ? (/^https?:/i.test(o.video) ? null : o.video) : o.song;
    if (!file || !assets) return null;
    try { const a = assets.add(file, { origin: 'Imports' }); const p = a && (await assets.probe(a.id)); return (p && p.probe && p.probe.duration) || null; } catch { return null; }
  }
  /** Time, GPU minutes and disk before anything runs. Numbers come from measured runs (see PHASE report). */
  async function estimate(id, input = {}) {
    const n = normalize(id, input); if (n.error) return { ok: false, error: n.error };
    const o = n.input; const sec = CHAR.has(id) || VAR.has(id) ? null : await sourceSeconds(id, o);
    let minutes, gpu, diskMb, steps;
    if (RAW.has(id)) ({ minutes, gpu, diskMb, steps } = raw.estimate(id, o));
    else if (CHAR.has(id)) ({ minutes, gpu, diskMb, steps } = character.estimate(id, o));
    else if (VAR.has(id)) ({ minutes, gpu, diskMb, steps } = vars.estimate(id, o));
    else if (id === 'long-to-shorts') {
      const srcMin = sec ? sec / 60 : 10; // links: assume a 10 minute video until it is downloaded
      const find = 2 + 1.6 * srcMin; const edit = 0.5 * o.count; const drafts = 0.7 * o.count;
      minutes = find + edit + drafts; gpu = find; diskMb = Math.round(o.count * 60 + (sec ? 0 : srcMin * 40));
      steps = [`Find ${o.count} moments (${Math.round(find)} min)`, `Save with captions (${Math.round(edit) || 1} min)`, 'Captions ready to check', `Drafts for ${o.account} (${Math.round(drafts) || 1} min)`, 'Your review'];
    } else {
      const listen = 1 + (sec ? sec / 120 : 1.5); const render = 1.2 * (o.count + 1); const pack = 1; const drafts = 0.7 * o.count;
      minutes = listen + render + pack + drafts; gpu = render; diskMb = Math.round((o.count + 1) * 25);
      steps = [`Listen for ${o.count} parts (${Math.round(listen)} min)`, `Lyric video wide + vertical, ${o.count - 1} more clips (${Math.round(render)} min)`, 'Titles, description, thumbnail', `Drafts for ${o.account}`, 'Your review'];
    }
    let gpuNow = null; try { gpuNow = gpuProbe ? await gpuProbe() : null; } catch { gpuNow = null; }
    return { ok: true, recipe: id, input: o, minutes: Math.max(1, Math.round(minutes)), gpuMinutes: Math.round(gpu), diskMb, steps, waitsForGpu: !!(gpuNow && gpuNow.busy), gpuNote: gpuNow && gpuNow.busy ? `Waits for the GPU first: ${(gpuNow.reasons || []).join(', ') || 'busy'}.` : null, sourceSeconds: sec };
  }
  function start(id, input0 = {}, { priority = null } = {}) {
    // Every run belongs to a project (projects-core): the one given, the one holding this input, or a new one.
    const { projectId = null, ...input } = input0 || {};
    const n = normalize(id, input); if (n.error) return { ok: false, error: n.error };
    const rc = recipe(id);
    const label = VAR.has(id) ? vars.label(id, n.input) : CHAR.has(id) ? character.label(id, n.input) : id === 'long-to-shorts' ? (/^https?:/i.test(n.input.video) ? n.input.video.replace(/^https?:\/\/(www\.)?/, '').slice(0, 40) : path.basename(n.input.video)) : n.input.title;
    // Priority (hardening Phase 6): The owner's clicks go first, agent and background starts after them.
    const r = core.start('recipe:' + id, n.input, { title: `${rc.title}: ${label}`, priority });
    if (r.ok) setRun(r.id, { recipe: id, who: n.input[rc.whoKey], at: new Date().toISOString() });
    if (r.ok && projects) {
      try { const p = projects.forRecipeStart({ recipe: id, input: n.input, jobId: r.id, title: `${rc.title}: ${label}`, projectId }); if (p.ok) { setRun(r.id, { projectId: p.project.id }); r.projectId = p.project.id; } } catch { /* a project problem never stops the run */ }
    }
    return r;
  }
  function reviews() {
    const all = runs().runs;
    return core.list({ limit: 200 }).filter((j) => j.kind.startsWith('recipe:') && j.status === 'done' && j.result && j.result.review)
      .map((j) => ({ jobId: j.id, title: j.title, at: j.updatedAt, reviewed: !!(all[j.id] && all[j.id].reviewed), review: j.result.review }));
  }
  function markReviewed(jobId) { if (!runOf(jobId).recipe) return { ok: false, error: 'No such recipe run.' }; setRun(jobId, { reviewed: true, reviewedAt: new Date().toISOString() }); return { ok: true }; }
  const list = () => RECIPES.map((r) => ({ id: r.id, title: r.title, says: r.says, inputs: r.inputs, defaults: defaultsFor(r.id), uses: r.uses || { skills: [], repos: [] } }));
  return { list, estimate, start, reviews, markReviewed, defaultsFor, remember, normalize, runs: () => runs().runs };
}

module.exports = { createRecipes, RECIPES };
