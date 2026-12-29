// Recipe: Character reel (DIRECTIVE-UPGRADES-16 item 7, Round 3B). A fictional AI character talks to
// camera: script (library or typed) -> clips of about 10 s -> a Kokoro voice per line -> starting frames
// from a kit's character sheet or a chosen image -> talking clips on this PC (InfiniteTalk on ComfyUI
// core nodes) -> dead air cut -> light polish -> an Editor project with WhisperX captions in a Clips style
// and the 'AI character' label -> an Editor export -> Post Studio drafts. Nothing is posted.
// GPU rule: the talk step waits for an empty ComfyUI queue (never cancels anyone), frees the card only
// through the router's guarded unload (llm-guard.cjs: idle check right before the unload), renders, and
// always loads the LLM again and proves it answers before the step ends.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const childProcess = require('node:child_process');
const C = require('./character-reel.cjs');
const { isTodo } = require('./kits-core.cjs');

const CHARACTER_RECIPES = [
  {
    id: 'character-reel', title: 'Character reel', says: 'A fictional AI character talks to camera: your lines become voiced talking clips made on this PC, dead air cut, captions, light polish, an Editor project and post drafts. Always labelled as AI.',
    uses: { skills: ['comfyui-local-generation', 'copywriting', 'social'], repos: ['InfiniteTalk (ComfyUI core)', 'Kokoro', 'WhisperX'] },
    inputs: [{ name: 'script', type: 'text', label: 'Lines (one per line)' }, { name: 'scriptId', type: 'text', label: 'Script from the library' }, { name: 'character', type: 'text', label: 'Character' }, { name: 'backstory', type: 'text', label: 'Backstory' }, { name: 'image', type: 'image', label: 'Starting image' }, { name: 'voice', type: 'text', label: 'Voice' }, { name: 'account', type: 'text', label: 'Account' }, { name: 'fictional', type: 'boolean', label: 'The face is a fictional character' }],
    remember: ['voice', 'style', 'aiLabel'], whoKey: 'account', defaults: { account: require('./owner-core.cjs').owner().mainAccount, voice: 'am_michael', style: 'podcast-clip', aiLabel: true },
  },
];

const slash = (p) => String(p || '').replace(/\\/g, '/');
const exists = (f) => { try { return fs.statSync(f).isFile() && fs.statSync(f).size > 0; } catch { return false; } };
const safe = (s) => String(s).replace(/[^A-Za-z0-9_-]+/g, '-').slice(0, 40);

function readLibraryScript(dataDir, id) {
  try {
    const lib = JSON.parse(fs.readFileSync(path.join(dataDir, 'script-library.json'), 'utf8'));
    const s = (lib.scripts || []).find((x) => x.id === id);
    if (!s || !s.script) return null;
    const lines = (s.script.beats || []).map((b) => b.narration).filter(Boolean);
    return { title: s.script.title || s.topic || 'Character reel', lines: lines.length ? lines : [s.script.hook].filter(Boolean) };
  } catch { return null; }
}

function defineCharacter({ core, h, dataDir, kits = null, editor = null, postStudio = null, ffmpeg = 'ffmpeg', ffprobe = 'ffprobe', comfyRoot = null, comfyBase = require('./comfy-address.cjs').BASE, fetchImpl = globalThis.fetch, llmGuard = null, vram = null, voicePy = null, voiceScript = path.join(__dirname, 'faceless-voice.py'), pipeDir = null, gpuNeedMb = 24000 }) {
  const { runOf, setRun, dirFor, probeAll, remember } = h;
  const sleep = h.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const run = (bin, args, timeout = 900000) => new Promise((resolve, reject) => childProcess.execFile(bin, args, { windowsHide: true, timeout, maxBuffer: 16 * 1024 * 1024 }, (e, so, se) => (e ? reject(new Error(String(se || e.message).slice(-500))) : resolve({ stdout: String(so), stderr: String(se) }))));
  async function duration(file) { const r = await run(ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'json', file], 60000); return Number(JSON.parse(r.stdout).format.duration) || 0; }
  const comfy = () => require('./media-kit.cjs').createComfyClient({ base: comfyBase, ...(fetchImpl === globalThis.fetch ? {} : { fetchImpl }), comfyRoot });
  const kitOf = (id) => { try { return id && kits ? kits.get(String(id)) : null; } catch { return null; } };

  core.define('recipe:character-reel', {
    title: 'Character reel',
    steps: [
      { name: 'script', label: 'Script and character checks', async run(ctx) {
        const i = ctx.input;
        if (i.fictional !== true) throw Object.assign(new Error('Character reels are for fictional characters only. Confirm the face is not a real person.'), { noRetry: true });
        let title = String(i.title || i.character || 'Character reel'); let lines; let from = 'typed';
        if (i.scriptId) {
          const s = readLibraryScript(dataDir, String(i.scriptId));
          if (!s) throw Object.assign(new Error('That script is not in the library any more.'), { noRetry: true });
          ({ title, lines } = s); from = 'script library';
        } else lines = String(i.script || '').split(/\r?\n/);
        lines = lines.map(C.noDash).filter((l) => l.length > 1);
        if (!lines.length) throw Object.assign(new Error('Type the lines or pick a script.'), { noRetry: true });
        const back = C.checkCredentials(i.backstory);
        if (!back.ok) throw Object.assign(new Error(C.credentialError(back.problems, 'backstory')), { noRetry: true });
        const inLines = C.checkCredentials(lines.join(' '));
        if (!inLines.ok) throw Object.assign(new Error(C.credentialError(inLines.problems, 'lines')), { noRetry: true });
        // How the chosen person's videos move: said here, used in the prompt of every talking clip.
        const kit = kitOf(i.kitId); const motion = kit && !isTodo(kit.motionNote) ? C.noDash(kit.motionNote).slice(0, 300) : '';
        ctx.progress(100, `${lines.length} line${lines.length === 1 ? '' : 's'} (${from})${motion ? `. How it moves: ${motion}` : ''}`);
        return { title: C.noDash(title).slice(0, 90), lines, from, character: C.noDash(i.character || '').slice(0, 80), backstory: C.noDash(i.backstory || '').slice(0, 600), motion };
      } },
      { name: 'split', label: 'Split into clips of about 10 s', deps: ['script'], async run(ctx) {
        const wps = C.wpsFor(ctx.input.voice);
        const clips = C.splitLines(ctx.out('script').lines, { wps });
        if (clips.length > 12) throw Object.assign(new Error(`That is ${clips.length} clips (about ${Math.round(clips.reduce((n, c) => n + c.estSec, 0))} s). Keep a reel under 2 minutes.`), { noRetry: true });
        ctx.progress(100, `${clips.length} clips at ${wps} words a second (${ctx.input.voice})`);
        return { wps, voice: ctx.input.voice, clips };
      } },
      { name: 'voice', label: 'A voice for each line', deps: ['split'], retries: 1, async run(ctx) {
        if (!voicePy || !exists(voicePy)) throw Object.assign(new Error('Kokoro is not installed (youtube-pipeline venv).'), { noRetry: true });
        const sp = ctx.out('split'); const dir = path.join(dirFor(ctx.job.id), 'voice'); fs.mkdirSync(dir, { recursive: true });
        const lines = [];
        for (const [k, c] of sp.clips.entries()) {
          ctx.progress(Math.round((100 * k) / sp.clips.length), `Voice ${k + 1} of ${sp.clips.length}`);
          const wav = path.join(dir, `line-${k + 1}.wav`); const clean = path.join(dir, `line-${k + 1}-clean.wav`); const padded = path.join(dir, `line-${k + 1}-talk.wav`);
          if (!exists(wav)) { const tf = path.join(dir, `line-${k + 1}.txt`); fs.writeFileSync(tf, c.text); await run(voicePy, [voiceScript, pipeDir, tf, wav, sp.voice, '1.0']); }
          // Kokoro leaves silence at both ends: trim it (a 0.1 s lead stays) so no window is spent on it.
          if (!exists(clean)) await run(ffmpeg, ['-y', '-v', 'error', '-i', wav, '-af', 'silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.1,areverse,silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.15,areverse', clean]);
          const sec = await duration(clean);
          // The talking model runs in windows of 81 frames; the voice is padded with silence to the window end.
          const tf = C.talkFrames(sec + 0.2);
          if (!exists(padded)) await run(ffmpeg, ['-y', '-v', 'error', '-i', clean, '-af', `apad=whole_dur=${(tf.frames / C.TALK.fps).toFixed(3)}`, '-ac', '1', padded]);
          lines.push({ text: c.text, wav: slash(clean), padded: slash(padded), sec: Math.round(sec * 100) / 100, wps: Math.round((c.words / sec) * 100) / 100, frames: tf.frames, windows: tf.windows });
        }
        ctx.progress(100, `${lines.length} voices, ${lines.reduce((n, l) => n + l.sec, 0).toFixed(1)} s in total`);
        return { engine: 'Kokoro (local)', voice: sp.voice, lines };
      } },
      { name: 'frames', label: 'Starting frames', deps: ['voice'], async run(ctx) {
        const n = ctx.out('voice').lines.length; const i = ctx.input;
        const images = [...(Array.isArray(i.images) ? i.images : []), ...(i.image ? [i.image] : [])].filter((f) => exists(f));
        const picked = C.pickFrames({ images, kit: kitOf(i.kitId), clips: n });
        if (!picked.length) throw Object.assign(new Error('Pick a starting image, or a person with a face photo.'), { noRetry: true });
        const dir = path.join(dirFor(ctx.job.id), 'frames'); fs.mkdirSync(dir, { recursive: true });
        const inDir = path.join(comfyRoot, 'input'); const frames = [];
        for (const [k, src] of picked.entries()) {
          if (!exists(src)) throw new Error('Starting image missing: ' + src);
          const out = path.join(dir, `frame-${k + 1}.png`);
          if (!exists(out)) await run(ffmpeg, C.frameArgs(src, out));
          const name = `cr-${safe(ctx.job.id)}-${k + 1}.png`; fs.copyFileSync(out, path.join(inDir, name));
          frames.push({ src: slash(src), file: slash(out), comfy: name });
        }
        return { frames, from: images.length ? 'chosen image' : 'kit' };
      } },
      { name: 'talk', label: 'Talking clips (local GPU)', deps: ['frames'], gpu: true, retries: 1, async run(ctx) {
        if (!comfyRoot) throw Object.assign(new Error('ComfyUI is not set up.'), { noRetry: true });
        const v = ctx.out('voice'); const fr = ctx.out('frames').frames; const s = ctx.out('script');
        const dir = path.join(dirFor(ctx.job.id), 'talk'); fs.mkdirSync(dir, { recursive: true });
        const inDir = path.join(comfyRoot, 'input'); const cc = comfy();
        const prompts = { ...(runOf(ctx.job.id).talkPrompts || {}) };
        const todo = v.lines.map((l, k) => ({ l, k, out: path.join(dir, `clip-${k + 1}.mp4`) })).filter((x) => !exists(x.out));
        const result = { llm: null, vramPeakMb: null, clips: [] };
        let peak = 0; let sampling = null; let keeper = null;
        if (todo.length) {
          // Never cancel anyone: wait for an empty ComfyUI queue (our own earlier prompts excepted).
          for (;;) { const q = await cc.queue(); const others = [...q.running, ...q.pending].filter((id) => !Object.values(prompts).includes(id)); if (!others.length) break; ctx.progress(null, `ComfyUI is busy (${others.length} job${others.length > 1 ? 's' : ''}); waiting, nothing is cancelled`); await sleep(15000); if (ctx.signal.aborted) throw Object.assign(new Error('Cancelled.'), { cancelled: true }); }
          if (llmGuard) { ctx.progress(null, 'Freeing the GPU: unloading the local LLM when it is idle'); result.llm = await llmGuard.freeFor(gpuNeedMb, { signal: ctx.signal }); ctx.log(`GPU free ${result.llm.freeMb} MiB, LLM unloaded: ${result.llm.unloaded} (${result.llm.reason || 'enough room'})`); }
          if (vram) sampling = setInterval(() => { vram().then((u) => { if (u > peak) peak = u; }).catch(() => {}); }, 5000);
          // Other clients load the LLM back within seconds; while we render, an idle reload is unloaded again.
          if (llmGuard && llmGuard.keepFree && result.llm) keeper = llmGuard.keepFree({ onUnload: (n) => ctx.log(`LLM loaded again by another client while idle: unloaded again (${n})`) });
        }
        try {
          for (const x of todo) {
            const t0 = Date.now();
            const audio = `cr-${safe(ctx.job.id)}-${x.k + 1}.wav`; fs.copyFileSync(x.l.padded, path.join(inDir, audio));
            let pid = prompts[x.k];
            if (pid) { const st = await cc.status(pid).catch(() => ({ state: 'unknown' })); if (st.state === 'error' || st.state === 'unknown') pid = null; }
            if (!pid) {
              const g = C.talkGraph({ image: fr[x.k].comfy, audio, prompt: C.talkPrompt(s.character, s.motion), seed: 4242 + x.k, windows: x.l.windows, prefix: `character-reel/${safe(ctx.job.id)}-clip${x.k + 1}` });
              pid = await cc.submit(g); prompts[x.k] = pid; setRun(ctx.job.id, { talkPrompts: prompts }); ctx.log(`Clip ${x.k + 1}: ComfyUI prompt ${pid} (${x.l.windows} windows, ${x.l.frames} frames)`);
            }
            const outputs = await cc.wait(pid, { isCancelled: () => ctx.signal.aborted, onTick: (t) => ctx.progress(Math.round((100 * x.k) / v.lines.length), `Clip ${x.k + 1} of ${v.lines.length}: ${t.state}${t.pct != null ? ' ' + t.pct + '%' : ''}, ${t.elapsedSec} s`) });
            const f = C.outputFiles(outputs).find((o) => /\.mp4$/i.test(o.filename));
            if (!f) throw new Error(`Clip ${x.k + 1}: ComfyUI gave no video.`);
            fs.copyFileSync(path.join(comfyRoot, f.type === 'temp' ? 'temp' : 'output', f.subfolder, f.filename), x.out);
            result.clips[x.k] = { renderSec: Math.round((Date.now() - t0) / 1000), promptId: pid };
          }
        } finally {
          if (sampling) clearInterval(sampling);
          if (keeper) { const n = keeper.stop(); result.llm.reUnloads = n; if (n) result.llm.unloaded = true; }
          // The LLM always comes back, render or not, and must answer before the step ends.
          if (llmGuard && result.llm && result.llm.unloaded) { ctx.progress(null, 'Loading the local LLM again'); result.llm.restore = await llmGuard.restore().catch((e) => ({ error: e.message })); }
        }
        result.vramPeakMb = peak || null;
        const clips = [];
        for (const [k] of v.lines.entries()) { const file = path.join(dir, `clip-${k + 1}.mp4`); clips.push({ file: slash(file), seconds: Math.round((await duration(file)) * 100) / 100, ...(result.clips[k] || {}) }); }
        return { model: C.TALK.label, clips, vramPeakMb: result.vramPeakMb, llm: result.llm };
      } },
      { name: 'deadair', label: 'Cut dead air', deps: ['talk'], retries: 1, async run(ctx) {
        const dir = path.join(dirFor(ctx.job.id), 'cut'); fs.mkdirSync(dir, { recursive: true });
        const clips = [];
        for (const [k, c] of ctx.out('talk').clips.entries()) {
          const out = path.join(dir, `clip-${k + 1}.mp4`);
          const sil = C.parseSilences((await run(ffmpeg, ['-hide_banner', '-nostats', '-i', c.file, '-af', 'silencedetect=noise=-35dB:d=0.3', '-vn', '-f', 'null', '-'])).stderr);
          const segs = C.keepSegments(sil, c.seconds);
          if (!exists(out)) await run(ffmpeg, C.cutArgs(c.file, segs, out));
          clips.push({ file: slash(out), before: c.seconds, after: Math.round((await duration(out)) * 100) / 100, segments: segs.length });
        }
        ctx.progress(100, `${clips.reduce((n, c) => n + c.before - c.after, 0).toFixed(1)} s of dead air cut`);
        return { clips };
      } },
      { name: 'polish', label: 'Light polish', deps: ['deadair'], retries: 1, async run(ctx) {
        const dir = path.join(dirFor(ctx.job.id), 'polish'); fs.mkdirSync(dir, { recursive: true });
        const clips = [];
        for (const [k, c] of ctx.out('deadair').clips.entries()) {
          const out = path.join(dir, `clip-${k + 1}-lift${Math.round(C.LIFT * 100)}.mp4`);
          if (!exists(out)) await run(ffmpeg, C.polishArgs(c.file, out, { punch: k % 2 === 1 ? 1.1 : 1 }));
          clips.push({ file: slash(out), duration: Math.round((await duration(out)) * 1000) / 1000 });
        }
        return { clips };
      } },
      { name: 'edit', label: 'Editor project with captions', deps: ['polish'], retries: 1, async run(ctx) {
        if (!editor || !editor.storeProject) throw Object.assign(new Error('The Editor is not available.'), { noRetry: true });
        const s = ctx.out('script'); const clips = ctx.out('polish').clips;
        let id = runOf(ctx.job.id).editorProjectId;
        const old = id ? editor.getProject(id) : null;
        // New project, or this run's project rebuilt from the polished clips (a retry after a new polish).
        if (!old || old.items.map((x) => slash(x.source)).join('|') !== clips.map((c) => slash(c.file)).join('|')) {
          const p = C.reelProject({ name: `${s.title} (AI character)`, clips, styleId: ctx.input.style, aiLabel: ctx.input.aiLabel !== false, idSeed: safe(ctx.job.id).slice(-10) });
          const clean = editor.storeProject(editor.sanitizeProject(old ? { ...p, id: old.id } : p)); id = clean.id; setRun(ctx.job.id, { editorProjectId: id });
        }
        ctx.progress(30, 'Captions (WhisperX)');
        const t = await editor.transcribe(id, { progress: (p, d) => ctx.progress(30 + Math.round((p || 0) * 0.6), d) });
        // transcribe keeps the project's style; make sure the chosen Clips style is the one set.
        const p = editor.getProject(id);
        // transcribe keeps only words and style: put the chosen Clips style and the below-the-chin height back.
        if (p.captions.styleId !== ctx.input.style || p.captions.positionPct !== C.CAPTION_POSITION) editor.storeProject(editor.sanitizeProject({ ...p, captions: { ...p.captions, styleId: ctx.input.style, positionPct: C.CAPTION_POSITION } }));
        const fin = editor.getProject(id);
        return { projectId: id, words: t.words, styleId: fin.captions.styleId, positionPct: fin.captions.positionPct || null, aiLabel: (fin.texts || []).some((x) => x.text === C.AI_LABEL), sample: fin.captions.words.slice(0, 12).map((w) => w.w).join(' ') };
      } },
      { name: 'export', label: 'Export the reel', deps: ['edit'], retries: 1, async run(ctx) {
        const id = ctx.out('edit').projectId;
        const p = editor.getProject(id); const run0 = runOf(ctx.job.id);
        // Reuse the export only when it was made from this exact project state (a retry after an edit exports again).
        if (run0.exportFile && exists(run0.exportFile) && run0.exportTs === p.ts) return { file: slash(run0.exportFile), duration: Math.round((await duration(run0.exportFile)) * 100) / 100 };
        const r = await editor.exportRun(p, { preset: null, loudness: -14 }, { signal: ctx.signal, progress: (pc, d) => ctx.progress(Math.round(pc), d) });
        setRun(ctx.job.id, { exportFile: r.outPath, exportTs: p.ts });
        return { file: slash(r.outPath), duration: Math.round(r.duration * 100) / 100, width: r.outW, height: r.outH, loudness: r.loudness };
      } },
      { name: 'drafts', label: 'Write post drafts (labelled AI)', deps: ['export'], retries: 1, async run(ctx) {
        const s = ctx.out('script'); const e = ctx.out('export');
        const credit = `${C.AI_LABEL}: ${s.character || 'this host'} is a fictional AI character, not a real person.`;
        const d = await h.draftsStep(ctx, [{ file: e.file, title: `${s.title}`, hook: s.lines[0].slice(0, 120) }], ctx.input.account, { credits: [credit] });
        // The label is on by default: any draft caption the writer left it out of gets it in front.
        let labelled = 0;
        if (postStudio && ctx.input.aiLabel !== false) {
          for (const pid of Object.values(d.postJobIds)) {
            const j = postStudio.job(pid); if (!j.ok) continue;
            for (const ver of j.job.versions || []) { if (ver.caption && ver.caption !== C.labelCaption(ver.caption)) { const u = postStudio.update(pid, ver.id, { caption: C.labelCaption(ver.caption) }); if (u.ok) labelled++; } }
          }
        }
        return { ...d, labelled };
      } },
      { name: 'review', label: 'Ready for your review', deps: ['drafts'], async run(ctx) {
        const s = ctx.out('script'); const e = ctx.out('export'); const d = ctx.out('drafts'); const t = ctx.out('talk'); const ed = ctx.out('edit');
        const src = { tool: 'Character reel', jobId: ctx.job.id };
        const items = await probeAll([{ file: e.file, title: `${s.title} (AI character)`, kind: 'character reel', source: src, postJobId: Object.values(d.postJobIds)[0] || null }]);
        remember('character-reel', ctx.input);
        setRun(ctx.job.id, { review: true, reviewed: false });
        return { review: { recipe: 'character-reel', title: `${s.title} (AI character)`, account: ctx.input.account, items, drafts: d.drafts, editorProjectId: ed.projectId, model: t.model, note: `Made on this PC with ${t.model}. Labelled "${C.AI_LABEL}" on the video and in every draft. Open the Editor project to change captions or cuts. Nothing was posted.` } };
      } },
    ],
  });

  function normalize(id, o) {
    o.voice = String(o.voice || 'am_michael').trim();
    o.style = String(o.style || 'podcast-clip');
    o.aiLabel = o.aiLabel !== false && o.aiLabel !== 'false';
    o.fictional = o.fictional === true || o.fictional === 'true';
    o.script = String(o.script || '');
    if (!o.scriptId && !o.script.trim()) return { error: 'Type the lines or pick a script from the library.' };
    if (o.scriptId && !readLibraryScript(dataDir, String(o.scriptId))) return { error: 'That script is not in the library any more.' };
    const back = C.checkCredentials(o.backstory); if (!back.ok) return { error: C.credentialError(back.problems, 'backstory') };
    const said = C.checkCredentials(o.scriptId ? (readLibraryScript(dataDir, String(o.scriptId)) || { lines: [] }).lines.join(' ') : o.script);
    if (!said.ok) return { error: C.credentialError(said.problems, 'lines') };
    if (!o.fictional) return { error: 'Character reels are for fictional characters only. Tick that the face is not a real person.' };
    return { input: o };
  }
  function estimate(id, o) {
    const lines = o.scriptId ? (readLibraryScript(dataDir, String(o.scriptId)) || { lines: [] }).lines : o.script.split(/\r?\n/);
    const clips = C.splitLines(lines, { wps: C.wpsFor(o.voice) });
    const sec = clips.reduce((n, c) => n + c.estSec, 0);
    // Measured on the Round 3B proof: about TALK_MIN_PER_WINDOW GPU minutes per 81-frame window at 720x1280.
    const windows = clips.reduce((n, c) => n + C.talkFrames(c.estSec + 0.4).windows, 0);
    const gpu = Math.max(1, Math.round(windows * TALK_MIN_PER_WINDOW + 2));
    return { minutes: gpu + 4, gpu, diskMb: Math.round(sec * 6 + 40), steps: [`${clips.length} clips of about 10 s (${Math.round(sec)} s)`, 'Kokoro voice per line', 'Starting pictures from the person or your picture', `Talking clips on the GPU (${windows} windows, about ${gpu} min; the LLM is unloaded while idle and loaded again after)`, 'Cut dead air, light polish', 'Editor project with captions and the AI label', `Drafts for ${o.account}`, 'Your review'] };
  }
  const label = (id, o) => String(o.character || (o.scriptId ? 'library script' : String(o.script).split(/\r?\n/)[0])).slice(0, 40);
  return { normalize, estimate, label };
}
// GPU minutes per InfiniteTalk window (81 frames, 720x1280, 6 steps), from the Round 3B proof run.
const TALK_MIN_PER_WINDOW = 3.5; // proof: 9 windows in 36 min with the 27B pushed off the card while idle

module.exports = { CHARACTER_RECIPES, defineCharacter, readLibraryScript, TALK_MIN_PER_WINDOW };
