// Run again runners for each panel (hardening Phase 6). Each one reads the exact stored input of a finished
// run (seed included) and starts it again the way the panel itself would. Wired once in main.js.
'use strict';
const crypto = require('node:crypto');

const strip = (r) => { if (r && r.promise) { r.promise.catch(() => {}); const { promise, ...rest } = r; return rest; } return r; };
const clone = (x) => JSON.parse(JSON.stringify(x == null ? {} : x));
const newJobId = (p) => `${p}-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`;

/** A Creative Studio record -> the exact generate() request. Older records (before Phase 6) are rebuilt
 *  from what they kept: model, prompt and settings (images kept their seed; older videos did not). */
function studioRequest(rec) {
  if (!rec) return null;
  if (rec.request) return clone(rec.request);
  const settings = clone(rec.settings || {});
  return { id: rec.modelId, prompt: rec.prompt || '', duration: null, aspectRatio: null, settings, image: null, video: null, rebuilt: true };
}

/** Find the clips of a video and save them; answers as soon as the video is on the Clips page. */
function runClips(maker, video, count, captions) {
  return new Promise((resolve) => {
    let id = null;
    maker.find({ video: String(video || ''), count, onStart: (x) => { id = x; resolve({ ok: true, id: x, note: 'The same video is on the Clips page. The clips are picked again and saved when they are ready.' }); } })
      .then((f) => maker.save({ id: f.id, clipIds: f.clips.map((c) => c.id), captions }))
      .catch((e) => { if (id) console.log('[clips again]', e.message); else resolve({ ok: false, error: e.message }); });
  });
}

function buildRunners({ modelBridge = null, clipsJobs = null, clipMaker = null, upscaler = null, core = null, capabilities = null, recipes = null } = {}) {
  const R = {};
  if (modelBridge && modelBridge.record) R.studio = {
    inputOf(id) {
      const rec = modelBridge.record(id);
      if (!rec) return { ok: false, error: 'That run is not in Creative Studio history.' };
      if (/^music-/.test(String(rec.modelId || ''))) return { ok: false, error: 'This is a sound or a song. Make it again from Music.' };
      const req = studioRequest(rec);
      if (rec.usedImage && !(req.image && req.image.comfyName)) return { ok: false, error: 'This run used a picture that was not kept. Open it in Create and attach the picture again.' };
      if (rec.usedVideo && !(req.video && req.video.comfyName)) return { ok: false, error: 'This run used a video that was not kept. Open it in Create and attach the video again.' };
      if (rec.usedLastImage && !(req.lastImage && req.lastImage.comfyName)) return { ok: false, error: 'This run used an end frame that was not kept. Open it in Create and attach the picture again.' };
      delete req.engine;
      return { ok: true, input: req, seed: req.settings && req.settings.seed != null ? req.settings.seed : null, title: rec.modelTitle || rec.modelName || 'Creative Studio run' };
    },
    run(input, o = {}) {
      const jobId = newJobId('again');
      const { rebuilt, rerunOf, ...req } = input || {};
      const p = modelBridge.generate({ ...req, jobId, rerunOf: o.rerunOf || null });
      Promise.resolve(p).catch(() => {});
      return { ok: true, id: jobId, started: true };
    },
  };
  if (modelBridge && modelBridge.record && modelBridge.generateMusic) R.music = {
    inputOf(id) {
      const rec = modelBridge.record(id);
      if (!rec || !/^music-(yue2|acestep|diffrhythm)$/.test(rec.modelId || '')) return { ok: false, error: 'That song is not in Music history.' };
      // Songs from the retired ACE-Step and DiffRhythm 2 engines run again on YuE2, the one song engine.
      const req = rec.request ? clone(rec.request) : { style: (rec.settings && rec.settings.style) || '', lyrics: (rec.settings && rec.settings.lyrics) || '', instrumental: !!(rec.settings && rec.settings.instrumental), seconds: rec.settings && rec.settings.seconds, seed: rec.seed };
      return { ok: true, input: req, seed: req.seed ?? rec.seed ?? null, title: 'Music: ' + String((rec.settings && rec.settings.style) || rec.prompt || 'song').slice(0, 60) };
    },
    run(input) { const jobId = newJobId('again-music'); const p = { ...clone(input), jobId }; delete p.engine; Promise.resolve(modelBridge.generateMusic(p)).catch(() => {}); return { ok: true, id: jobId, started: true }; },
  };
  if (clipsJobs) R['clips-run'] = {
    inputOf(id) {
      const j = (clipsJobs.list() || []).find((x) => x.id === id);
      if (!j || !j.source) return { ok: false, error: 'That Clips job is not in the list any more.' };
      return { ok: true, input: { source: clone(j.source), settings: clone(j.settings || {}), presetName: j.presetName || null }, title: 'Clips: ' + String(j.sourceTitle || j.label || (j.source && (j.source.name || j.source.url)) || 'video').slice(0, 60) };
    },
    run(input) {
      const s = (input && input.source) || {};
      // Saved runs of the older link maker go to the Clips page: the same video, the same number of clips, saved as files.
      if (clipMaker) return runClips(clipMaker, s.kind === 'file' ? s.path : s.url, Number(input.settings && input.settings.clips) || 6, clipMaker.captionsFor(input.settings && input.settings.viralStyle));
      const r = s.kind === 'file' ? clipsJobs.startFile({ path: s.path, settings: input.settings, presetName: input.presetName }) : clipsJobs.start({ url: s.url, settings: input.settings, presetName: input.presetName });
      const out = strip(r) || {}; if (out.done && out.done.catch) out.done.catch(() => {});
      const { done, ...rest } = out;
      return rest.ok ? { ok: true, id: rest.job && rest.job.id, note: 'Sent the same video again with the same settings. OpenShorts picks the moments again from the start.' } : rest;
    },
  };
  if (upscaler) R.upscale = {
    inputOf(id) { const j = upscaler.get(id); return j ? { ok: true, input: { source: j.source, model: j.model, scale: j.scale, resolution: j.resolution, seed: j.seed, texture: j.texture || 'keep', textureOpts: j.textureOpts, inputNoise: j.inputNoise, latentNoise: j.latentNoise, ...(j.flash ? { flash: clone(j.flash) } : {}) }, seed: j.seed, title: 'Upscale: ' + String(j.source || '').split(/[\\/]/).pop() } : { ok: false, error: 'That upscale is not in the list any more.' }; },
    async run(input) { const j = await upscaler.start(clone(input)); return j && j.id ? { ok: true, id: j.id } : { ok: true }; },
  };
  if (core && (capabilities || recipes)) R.recipe = {
    inputOf(id) {
      const j = core.get(id);
      if (!j || !String(j.kind).startsWith('recipe:')) return { ok: false, error: 'That recipe run is not in the job list any more.' };
      const runs = recipes && recipes.runs ? recipes.runs() || {} : {};
      const projectId = runs[id] && runs[id].projectId;
      return { ok: true, input: { recipe: j.kind.slice(7), input: clone(j.input || {}), ...(projectId ? { projectId } : {}) }, title: j.title };
    },
    async run(input) {
      const recipe = String((input && input.recipe) || '');
      const args = { recipe, input: { ...clone(input.input || {}), ...(input.projectId ? { projectId: input.projectId } : {}) } };
      const r = capabilities ? await capabilities.invoke('recipe.run', args, { caller: 'click' }) : strip(recipes.start(recipe, args.input));
      const out = r && r.result ? r.result : r;
      return out && out.ok !== false && (out.id || out.ok) ? { ok: true, id: out.id } : (out || { ok: false, error: 'The recipe did not start.' });
    },
  };
  return R;
}

module.exports = { buildRunners, studioRequest };
