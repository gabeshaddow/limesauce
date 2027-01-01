'use strict';
// Local model bridge: catalog, Studio generation, gallery and music. Pure parts live in local-models/.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const studioHistory = require('./studio-history.cjs');
const studioCards = require('./studio-cards.cjs');
const { createStudioJobs, cancelPrompt, idsOf } = require('./studio-jobs.cjs');
const modelPresets = require('./model-presets.cjs');
const yue2 = require('./music-yue2.cjs');
const audioGraphs = require('./music-audio.cjs');
const comfyHeartbeat = require('./comfy-wait.cjs');
const { mediaType } = comfyHeartbeat;
/** Runs saved before the label was fixed have clips marked as pictures. */
const trueType = (m) => (m.type === 'image' ? mediaType(m.filename) : m.type);
const { BASE: COMFY_BASE } = require('./comfy-address.cjs');
const { idFor, settleStatus } = require('./local-models/catalog.cjs');
const { comfyUploadImage, comfyWait, objectInfoFor, resolveCombo } = require('./local-models/comfy-client.cjs');
const { h3Speed, EDIT, H3_AUDIO_VAE, H3_BASE_UNET, H3_CLIP, H3_FL_UNET, H3_TURBO_FL2V, H3_TURBO_REF2V, H3_VAE, WAN22_CLIP_VISION, WAN22_DISTILL_LORA, WAN22_DWPOSE_BODY, WAN22_DWPOSE_POSE, WAN22_I2V, WAN22_RELIGHT_LORA, WAN22_SAM2, WAN22_UNET, WAN_CLIP, WAN_VACE_UNET, WAN_VAE, buildGenerateWorkflow, checkpointOnlyWorkflow, checkpointWorkflow, editInstruction, h3FramesWorkflow, h3VideoWorkflow, imageDims, loraLoadWorkflow, loraWorkflow, qwenEditWorkflow, randSeed, videoDims, videoLenFor, wan22AnimateVideoWorkflow, wan22PhotoVideoWorkflow, wanVaceVideoWorkflow } = require('./local-models/graphs.cjs');
const { maximizePrompt } = require('./local-models/prompt-enhancer.cjs');
const { editsPictures, finalizeCompat, h3TakesFrames, inferBaseFromName, latentSizeFor, runsOnFor, videoEngineFor, NO_RUNNER } = require('./local-models/routing.cjs');
const { buildCatalog: buildCatalogFrom } = require('./local-models/catalog.cjs');
const { forPage } = require('./engine-errors.cjs');
const { createMediaServer } = require('./local-models/media-server.cjs');
const { CACHE, COMFY, PYTHON, ROOT, findFfmpeg, json, loadGenerations, saveGenerations } = require('./local-models/shared.cjs');
/** A file this model needs is not in the engine's lists. */
const notFound = (what) => new Error(`The picture engine cannot find a file this needs (${what}). Open Models and check that it is still there.`);
function createModelBridge(configDir, { chatCard: chatCardOpt = null } = {}) {
  let mediaPort = 0, process = null, selected = null, catalogMap = new Map();
  const mediaPaths = new Map();
  const studioJobs = createStudioJobs({ onUnstarted: cancelledEarly }); // running generations + targeted Cancel
  const chatCard = chatCardOpt || require('./chat-card.cjs').createChatCard(); // a chat model that is loading, and the Pictures first button
  const roomFor = (job) => chatCard.waitForRoom({ isCancelled: () => studioJobs.isCancelled(job), onWait: (on) => studioJobs.update(job, { wait: on ? { phase: 'chat' } : null }) });
  // Keys are only registered when a URL is built, so a saved URL from an earlier
  // launch (or a request that comes before catalog()/history() ran) misses the
  // map. Resolve it from the file identity instead: output-<hash> keys from the
  // ComfyUI output folder, preview keys by rebuilding the catalog once.
  let hashIndex = null, hashIndexAt = 0, catalogWarmAt = 0;
  function resolveKey(key) {
    const known = mediaPaths.get(key);
    const m = /^output-([0-9a-f]{20}\.[a-z0-9]+)$/i.exec(key);
    if (known && (!m || fs.existsSync(known))) return known; // a result can move to a cleanup archive while the app is open
    if (m) {
      const indexed = hashIndex && hashIndex.get(m[1].toLowerCase());
      if (!hashIndex || (!(indexed && fs.existsSync(indexed.file)) && Date.now() - hashIndexAt > 5000)) { hashIndex = outputHashIndex(); hashIndexAt = Date.now(); }
      const hit = hashIndex.get(m[1].toLowerCase());
      if (!hit) return null;
      const file = hit.file;
      mediaPaths.set(key, file);
      return file;
    }
    if (/^[0-9a-f]{20}\.[a-z0-9]+$/i.test(key) && Date.now() - catalogWarmAt > 30000) {
      catalogWarmAt = Date.now();
      try { catalogMemo.invalidate(); catalog(); } catch { /* catalog read errors surface elsewhere */ }
      return mediaPaths.get(key) || null;
    }
    return null;
  }
  /** The file on this PC behind a local result link (media server or ComfyUI /view), or null. Never leaves ComfyUI's folders. */
  function fileForUrl(url) {
    try {
      const u = new URL(String(url));
      if (u.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(u.hostname)) return null;
      const filename = u.searchParams.get('filename');
      if (!filename) return resolveKey(decodeURIComponent(u.pathname.slice(1)));
      const type = ['input', 'temp'].includes(u.searchParams.get('type')) ? u.searchParams.get('type') : 'output';
      const base = path.resolve(COMFY, type), file = path.resolve(base, u.searchParams.get('subfolder') || '', filename);
      if (!file.startsWith(base + path.sep)) return null;
      // Moved to a cleanup archive: the link key still finds it.
      return fs.existsSync(file) || type !== 'output' ? file : resolveKey('output-' + idFor(file) + path.extname(file));
    } catch { return null; }
  }
  const INPUT_TYPES = { picture: /\.(png|jpe?g|webp|gif|bmp)$/i, video: /\.(mp4|webm|mov|mkv|gif)$/i };
  /** An attached picture or video: its bytes, its ComfyUI input name (Run again), or the link of an earlier result.
   *  Returns null only when nothing was attached. One that cannot be read stops the run. */
  async function readInput(item, kind) {
    if (!item) return null;
    if (item.dataBase64) return { buffer: Buffer.from(item.dataBase64, 'base64'), name: (item.name || (kind === 'video' ? 'studio_ref.mp4' : 'studio_input.png')).replace(/[^a-zA-Z0-9._-]/g, '_') };
    if (item.comfyName) return { comfyName: String(item.comfyName) };
    const file = item.url ? fileForUrl(item.url) : null;
    if (file && INPUT_TYPES[kind].test(file)) {
      try {
        const buffer = await fs.promises.readFile(file);
        if (buffer.length) return { buffer, name: `studio-ref-${Date.now()}-${idFor(file).slice(0, 6)}${path.extname(file).toLowerCase()}` };
      } catch { /* told below */ }
    }
    throw new Error(`The attached ${kind} could not be read, so nothing was made. Remove it and pick it again.`);
  }
  const server = createMediaServer({ resolveKey, onPort: (port) => { mediaPort = port; } });
  // The catalog scans every model file and its Civitai previews. It was rebuilt on every call (the shell's
  // 20 s status refresh included); now it is built once and rebuilt when a model folder changes (watch-memo).
  // The 10 minute limit is only a safety net for a change the folder watch misses: a rebuild holds the main
  // process for about 0.1 s, so it must not run every minute from the status refresh.
  const catalogMemo = require('./watch-memo.cjs').watchMemo(() => buildCatalog(), { dirs: [ROOT, path.join(COMFY, 'models')], ttlMs: 10 * 60000 });
  function catalog() { return catalogMemo.get(String(mediaPort)); }
  function buildCatalog() {
    const all = buildCatalogFrom({ mediaPort, mediaPaths }), names = new Set(all.map(m => m.name));
    // A start and end frame are offered only where both files they need are on this PC.
    const haveFrames = names.has(H3_FL_UNET) && names.has(H3_TURBO_FL2V);
    const routed = all.map(m => haveFrames && h3TakesFrames(m) ? { ...m, frames: true } : editsPictures(m) ? { ...m, edits: true } : m.compatible && videoEngineFor(m) === 'wan22-i2v' ? { ...m, title: 'Wan 2.2 photo to video', frames: true, needsPicture: true } : m)
      .map(m => { const runsOn = runsOnFor(m); return runsOn ? { ...m, runsOn } : m; });
    catalogMap = new Map(routed.map(m => [m.id, m]));
    return routed;
  }
  // One starter for the whole app (comfy-start.cjs), so two tools never start ComfyUI twice.
  const { ensureComfy, isUp } = require('./comfy-start.cjs');
  const { engineOnProcessor, slowBlocker, NO_SOUND } = require('./local-models/slow-mode.cjs');
  async function useModel(id) {
    try {
      catalog(); const m = catalogMap.get(id);
      if (!m) throw new Error('Unknown or removed local model. Refresh the catalog.');
      if (!m.compatible) throw new Error(m.blocker || 'This model is not set up for one-click use.');
      await ensureComfy();
      const info = await (await fetch(COMFY_BASE + '/object_info/CheckpointLoaderSimple', { signal: AbortSignal.timeout(10000) })).json();
      const available = info.CheckpointLoaderSimple?.input?.required?.ckpt_name?.[0] || [];
      const resolveCkpt = want => available.find(n => n === want || n.endsWith('/'+want));
      let workflow;
      if (m.action === 'lora' || m.action === 'lora-load') {
        const baseName = resolveCkpt(m.baseCkpt);
        if (!baseName) throw notFound(`Base checkpoint "${m.baseCkpt}"`);
        const loraInfo = await (await fetch(COMFY_BASE + '/object_info/LoraLoader', { signal: AbortSignal.timeout(10000) })).json();
        const loras = loraInfo.LoraLoader?.input?.required?.lora_name?.[0] || [];
        const loraName = loras.find(n => n === m.name || n.endsWith('/'+m.name));
        if (!loraName) throw notFound(`LoRA "${m.name}"`);
        workflow = m.action === 'lora-load' ? loraLoadWorkflow(baseName, loraName) : loraWorkflow(baseName, loraName, m.size || 1024);
      } else {
        const name = resolveCkpt(m.name);
        if (!name) throw notFound('Checkpoint');
        workflow = m.action === 'load' ? checkpointOnlyWorkflow(name) : checkpointWorkflow(name, m.size || latentSizeFor(m));
      }
      selected = { id, workflow };
      return { ok: true, url: COMFY_BASE + '/?mission-control-model='+id };
    } catch (e) { return { ok: false, error: e.message }; }
  }
  function attach(wc) {
    wc.on('did-finish-load', async () => {
      const url = wc.getURL();
      if (!url.startsWith(COMFY_BASE + '/') || !selected) return;
      if (url.includes('freevideo=launch')) return; // The FreeVideo workspace is its own app; never inject a checkpoint workflow into it.
      const workflow = JSON.stringify(selected.workflow);
      try {
        await wc.executeJavaScript(`(async () => { for(let i=0;i<120&&!window.comfyAPI?.app?.app?.graph;i++) await new Promise(r=>setTimeout(r,500)); const comfy=window.comfyAPI?.app?.app; if(!comfy?.graph) throw new Error('ComfyUI frontend did not initialize'); const workflow=${workflow}; for(let i=0;i<120&&!Object.values(workflow).every(n=>window.LiteGraph?.registered_node_types?.[n.class_type]);i++) await new Promise(r=>setTimeout(r,500)); if(!Object.values(workflow).every(n=>window.LiteGraph?.registered_node_types?.[n.class_type])) throw new Error('Required ComfyUI nodes did not register'); await comfy.handleFile(new File([JSON.stringify(workflow)], 'MissionControl.json', {type:'application/json'})); for(let i=0;i<60;i++){const node=comfy.graph._nodes?.find(n=>n.type==='CheckpointLoaderSimple'); if(node?.widgets?.find(w=>w.name==='ckpt_name')?.value===workflow['1'].inputs.ckpt_name){window.__missionControlWorkflowLoaded=true;return;} await new Promise(r=>setTimeout(r,500));} throw new Error('Selected checkpoint did not load'); })()`);
      } catch (e) { console.error('ComfyUI workflow load failed:', e.message); }
    });
  }
  /** What History keeps about the picture an edit started from. */
  const editedFrom = (e) => ({ id: String(e.of || ''), filename: e.filename || '', subfolder: e.subfolder || '', ...(e.type === 'input' ? { type: 'input' } : {}) });
  // Real prompt-to-generate: drives ComfyUI end-to-end and records the result in the studio gallery.
  // settings (optional, from Create): sampler, scheduler, steps, cfg, loraStrength, negative, seed, baseModel.
  // draft (Leftovers c, live draft previews): { steps?, maxSide?, isCancelled() } = the SAME graph as a real
  // run with fewer steps and a smaller canvas, saved under StudioDraft/ and never written to Jobs and History.
  // edit = { of, ratio?, look? }: change `image` from the words in `prompt`. `of` is the Studio row it was made from,
  // '' for a photo from disk. look = the name of a photo look: saved in place of its long instruction, which is sent as written.
  // frames = `image` is the exact first frame, not a loose reference; lastImage = the picture the clip finishes on (H3).
  async function generate({ id, prompt, image, lastImage = null, frames = false, video, duration, aspectRatio, loraStrength, jobId, settings = {}, seed, rerunOf = null, draft = null, edit = null } = {}) {
    const record = { id: null, ts: Date.now(), modelId: id, modelName: '', modelTitle: '', prompt: prompt || '', usedImage: false, usedVideo: false, media: [], status: 'running', error: undefined };
    settings = settings && typeof settings === 'object' ? { ...settings } : {};
    if (seed !== undefined && settings.seed === undefined) settings.seed = seed;
    if (loraStrength !== undefined && settings.loraStrength === undefined) settings.loraStrength = loraStrength;
    // The exact request (hardening Phase 6, Run again): the seed actually used is filled in below, and
    // attached pictures and videos are kept by their ComfyUI input name, so a re-run uploads nothing.
    record.request = { id, prompt: prompt || '', duration: duration ?? null, aspectRatio: aspectRatio ?? null, settings: { ...settings }, image: null, video: null, ...(rerunOf ? { rerunOf } : {}) };
    const byFrames = !!(frames || lastImage);
    if (byFrames) Object.assign(record.request, { frames: true, lastImage: null });
    if (rerunOf) record.rerunOf = rerunOf;
    if (edit) {
      // Kept as run id and file name, never as a link: links change with each launch.
      const src = image && image.url ? fileForUrl(image.url) : null, out = path.resolve(COMFY, 'output') + path.sep;
      if (src && src.startsWith(out)) edit = { ...edit, filename: path.basename(src), subfolder: path.dirname(src).slice(out.length).replace(/\\/g, '/') };
      record.request.edit = { ...edit };
      record.editOf = editedFrom(edit);
      if (edit.ratio) record.ratio = edit.ratio;
      if (edit.look) record.prompt = String(edit.look).slice(0, 80); // record.request keeps the full words for Run again
    }
    const SJ = draft ? { begin: () => ({ draft: true }), update() {}, isCancelled: () => !!(draft.isCancelled && draft.isCancelled()), queued: async () => ({ cancelled: !!(draft.isCancelled && draft.isCancelled()) }), end() {} } : studioJobs;
    const job = SJ.begin(jobId, { modelId: id, prompt: record.prompt, ratio: (edit && edit.ratio) || aspectRatio, duration, started: true });
    // On every record from the start, also one that fails before ComfyUI has it: a page finds the end of its tile by this id.
    if (!draft) record.jobId = job;
    try {
      catalog();
      const m = catalogMap.get(id);
      if (!m) throw new Error('This model is not in the list any more. Refresh and try again.');
      record.modelName = m.name; record.modelTitle = m.title || m.name;
      SJ.update(job, { modelTitle: record.modelTitle });
      const own = modelPresets.modelPreset(m.name);
      if (m.role === 'dependency' || (own && own.role === 'support')) throw new Error(`${m.name} is a support file (${own && own.loader === 'CLIPLoader' ? 'text encoder' : own && own.loader === 'VAELoader' ? 'VAE' : 'loaded inside a workflow'}), not an image model. Pick an image model; its text encoder is loaded for you.`);
      if (!m.compatible) throw new Error(m.blocker || 'This model is not set up for one-click generation.');
      const own21 = edit ? modelPresets.resolve({ base: m.name, catalogBase: 'Qwen 2.1' }) : null;
      if (edit && !m.edits) throw new Error('This model cannot change a picture from words.');
      if (edit && !String(prompt || '').trim()) throw new Error('Type what should be different first.');
      if (byFrames && !m.frames) throw new Error('This model cannot use a start and end frame. Pick another video model.');
      if (byFrames && video) throw new Error('A clip cannot be used together with a start or end frame. Remove one of them.');
      if (m.needsPicture && video) throw new Error('This model turns a picture into a video, so it cannot use a clip. Remove the clip.');
      if (m.needsPicture && !image) throw new Error('This model turns a picture into a video. Add a start picture first.');
      if (byFrames && !image && !lastImage) throw new Error('Add a start frame or an end frame first.');
      const picture = await readInput(image, 'picture').catch((e) => { if (edit) return null; throw e; }), footage = await readInput(video, 'video'), lastPicture = await readInput(lastImage, 'picture');
      if (edit && !picture) throw new Error('The picture to change could not be read, so nothing was made.');
      await ensureComfy();
      if (SJ.isCancelled(job)) throw new Error('Cancelled.');
      let uploadedImage = null, uploadedVideo = null, uploadedLast = null;
      if (picture) { uploadedImage = picture.comfyName || (await comfyUploadImage(picture.buffer, picture.name)).name; record.usedImage = true; }
      record.request.image = uploadedImage ? { comfyName: uploadedImage } : null;
      if (edit && !edit.filename) {
        // A photo from disk has no Studio file, so History compares with the copy ComfyUI keeps.
        edit = { ...edit, filename: uploadedImage, subfolder: '', type: 'input' };
        record.request.edit = { ...edit }; record.editOf = editedFrom(edit);
      }
      if (footage) { uploadedVideo = footage.comfyName || (await comfyUploadImage(footage.buffer, footage.name)).name; record.usedVideo = true; }
      record.request.video = uploadedVideo ? { comfyName: uploadedVideo } : null;
      if (lastPicture) {
        // Uploads replace a file of the same name, and both frames can carry the same one, so the end frame gets its own.
        uploadedLast = lastPicture.comfyName || (await comfyUploadImage(lastPicture.buffer, 'last-' + lastPicture.name)).name;
        record.usedLastImage = true; record.request.lastImage = { comfyName: uploadedLast };
      }
      // Video engines take the seed too, so a Run again of a video is the same clip.
      const vSeed = Number.isInteger(settings.seed) && settings.seed >= 0 ? settings.seed : randSeed();
      // Stall window (no progress while running), not a deadline: queue time never counts.
      let workflow, timeoutMs = 10 * 60000;
      const isVideoModel = m.action === 'load' || m.action === 'lora-load';
      if (draft && isVideoModel) throw new Error('Draft previews are made for image models.');
      const slow = await engineOnProcessor();
      const refuse = (what) => { const why = slow && slowBlocker(what); if (why) throw new Error(why); };
      if (isVideoModel || edit) refuse({ video: isVideoModel, edit: !!edit });
      if (slow) timeoutMs = 60 * 60000; // one step can take minutes on the processor
      if (edit) {
        const unetName = await resolveCombo('UNETLoader', 'unet_name', m.name);
        const clipName = await resolveCombo('CLIPLoader', 'clip_name', own21.textEncoder && own21.textEncoder.name);
        const vaeName = await resolveCombo('VAELoader', 'vae_name', own21.vae);
        if (!unetName) throw notFound('Qwen-Image 2.1');
        if (!clipName) throw notFound('Qwen-Image 2.1 text encoder');
        if (!vaeName) throw notFound('Qwen-Image 2.1 VAE');
        workflow = qwenEditWorkflow({ unetName, clipName, vaeName, image: uploadedImage, instruction: editInstruction(prompt, { exact: !!edit.look }), seed: vSeed });
        record.settings = { base: unetName, loader: 'UNETLoader', family: own21.family, sampler: 'euler', scheduler: 'simple', steps: EDIT.steps, cfg: 1, seed: vSeed };
      } else if (isVideoModel) {
        const engine = videoEngineFor(m);
        if (!engine) throw new Error(NO_RUNNER);
        if (engine === 'h3') {
          const clip = await resolveCombo('CLIPLoader', 'clip_name', H3_CLIP);
          const vae = await resolveCombo('VAELoader', 'vae_name', H3_VAE);
          if (!clip) throw notFound('H3 text encoder');
          if (!vae) throw notFound('H3 video VAE');
          const audioVae = await resolveCombo('VAELoader', 'vae_name', H3_AUDIO_VAE); // not there: the clip has no sound
          const [vw, vh] = videoDims('h3', aspectRatio);
          const len = videoLenFor('h3', duration);
          timeoutMs = 45 * 60000; // one H3 sampler step can take ~18 min on the 5090 (2.4 h runs); stalled after 45 min with no step
          if (byFrames) {
            // The full first and last frame model runs without the speed add-on; a picked speed add-on is the one used.
            const speed = m.name === H3_FL_UNET ? null : /fl2v_turbo/i.test(m.name) ? m.name : H3_TURBO_FL2V;
            if (!(await resolveCombo('UNETLoader', 'unet_name', H3_FL_UNET))) throw notFound('MiniMax H3 first and last frame model');
            const turboLora = speed && await resolveCombo('LoraLoaderModelOnly', 'lora_name', speed);
            if (speed && !turboLora) throw notFound('MiniMax H3 first and last frame speed add-on');
            const isStyle = m.action === 'lora-load' && m.name !== speed;
            const styleLora = isStyle ? await resolveCombo('LoraLoaderModelOnly', 'lora_name', m.name) : null;
            if (isStyle && !styleLora) throw notFound(m.title || m.name);
            const styleStrength = isStyle ? settings.loraStrength ?? (own && typeof own.loraStrength === 'number' ? own.loraStrength : 0.9) : undefined;
            workflow = h3FramesWorkflow({ prompt, width: vw, height: vh, length: len, firstImage: uploadedImage, lastImage: uploadedLast, styleLora, styleStrength, turboLora, audioVae, seed: vSeed });
            record.settings = { ...(isStyle ? { loraStrength: styleStrength } : {}), steps: workflow['23'].inputs.steps, seed: vSeed, frames: true };
          } else {
            // Style LoRA (from the LoraLoaderModelOnly registry) or a full H3 UNET loaded directly.
            let styleLora = null, fullUnet = null, turboLora = H3_TURBO_REF2V, steps = 8;
            const picked = h3Speed(m.name);
            // The OpenVDN repo card runs the same MiniMax H3 engine through its ComfyUI weights (base UNET + turbo ref2v).
            if (picked || m.runsAs === H3_BASE_UNET) {
              // A picked speed add-on is the one used, never on top of another. The start and end frame one does not fit this engine file.
              if (picked && picked.kind === 'ref2v') { turboLora = await resolveCombo('LoraLoaderModelOnly', 'lora_name', m.name) || m.name; steps = picked.steps; }
              styleLora = turboLora;
            }
            else {
              styleLora = await resolveCombo('LoraLoaderModelOnly', 'lora_name', m.name);
              if (!styleLora) {
                fullUnet = await resolveCombo('UNETLoader', 'unet_name', m.name);
                if (!fullUnet) throw new Error(`"${m.title || m.name}" is neither a registered LoRA nor a loadable full model.`);
                steps = 20; // full (non-turbo) H3 model needs a longer schedule
              }
            }
            // LoRA strength: what you set, else the LoRA's Civitai-confirmed strength, else the builder default (0.9).
            const h3Preset = styleLora && styleLora !== turboLora ? modelPresets.modelPreset(m.name) : null;
            const h3Strength = settings.loraStrength != null ? settings.loraStrength : (h3Preset && typeof h3Preset.loraStrength === 'number' ? h3Preset.loraStrength : undefined);
            workflow = h3VideoWorkflow({ prompt: prompt || '', width: vw, height: vh, length: len, styleLora, fullUnet, turboLora, steps, refImage: uploadedImage, refVideo: uploadedVideo, styleStrength: h3Strength, audioVae, seed: vSeed });
            record.settings = { loraStrength: h3Strength != null ? h3Strength : 0.9, steps, seed: vSeed };
          }
        } else if (engine === 'wan22-i2v') {
          for (const f of [WAN22_I2V.high, WAN22_I2V.low]) if (!(await resolveCombo('UNETLoader', 'unet_name', f))) throw notFound('Wan 2.2 photo to video, ' + f);
          for (const f of [WAN22_I2V.highLora, WAN22_I2V.lowLora]) if (!(await resolveCombo('LoraLoaderModelOnly', 'lora_name', f))) throw notFound('Wan 2.2 speed add-on, ' + f);
          if (!(await resolveCombo('CLIPLoader', 'clip_name', WAN_CLIP))) throw notFound('Wan text encoder');
          if (!(await resolveCombo('VAELoader', 'vae_name', WAN_VAE))) throw notFound('Wan VAE');
          const [vw, vh] = videoDims(engine, aspectRatio);
          workflow = wan22PhotoVideoWorkflow({ prompt, width: vw, height: vh, length: videoLenFor(engine, duration), firstImage: uploadedImage, lastImage: uploadedLast, seed: vSeed });
          record.settings = { steps: 4, seed: vSeed, frames: true };
          timeoutMs = 45 * 60000; // two 14 GB halves are read from disk between steps
        } else if (engine === 'wan22-animate') {
          // Wan 2.2 Animate character replacement: BOTH a source video (the
          // person to replace) and a reference photo (the new identity) are
          // mandatory, and the graph is always the Wan 2.2 Animate pipeline.
          if (!uploadedVideo) throw new Error('Wan 2.2 Animate replaces the person IN a video - attach the source video first.');
          if (!uploadedImage) throw new Error('Wan 2.2 Animate needs a reference photo of the replacement identity - attach an image too.');
          const w22Unet = await resolveCombo('UNETLoader', 'unet_name', WAN22_UNET);
          const distill = await resolveCombo('LoraLoaderModelOnly', 'lora_name', WAN22_DISTILL_LORA);
          const relight = await resolveCombo('LoraLoaderModelOnly', 'lora_name', WAN22_RELIGHT_LORA);
          const w22Clip = await resolveCombo('CLIPLoader', 'clip_name', WAN_CLIP);
          const w22Vae = await resolveCombo('VAELoader', 'vae_name', WAN_VAE);
          const w22Clipv = await resolveCombo('CLIPVisionLoader', 'clip_name', WAN22_CLIP_VISION);
          const w22Sam2 = await resolveCombo('DownloadAndLoadSAM2Model', 'model', WAN22_SAM2);
          const w22Body = await resolveCombo('DWPreprocessor', 'bbox_detector', WAN22_DWPOSE_BODY);
          const w22Pose = await resolveCombo('DWPreprocessor', 'pose_estimator', WAN22_DWPOSE_POSE);
          if (!w22Unet) throw notFound('Wan 2.2 Animate 14B');
          if (!distill || !relight) throw notFound('Wan 2.2 Animate LoRAs (lightx2v distill / relight)');
          if (!w22Clip) throw notFound('Wan 2.2 text encoder');
          if (!w22Vae) throw notFound('Wan VAE');
          if (!w22Clipv) throw notFound('CLIP vision encoder');
          if (!w22Sam2) throw notFound('SAM2 segmentation');
          if (!w22Body || !w22Pose) throw notFound('DWPose estimators');
          const [vw, vh] = videoDims('wan22-animate', aspectRatio);
          const len = videoLenFor('wan22-animate', duration);
          workflow = wan22AnimateVideoWorkflow({ prompt: prompt || '', width: vw, height: vh, length: len, sourceVideo: uploadedVideo, refImage: uploadedImage, seed: vSeed });
          record.settings = { ...(record.settings || {}), seed: vSeed };
          timeoutMs = 45 * 60000; // 14B bf16 with RAM offload: slow steps, so a long stall window
        } else {
          const unet = await resolveCombo('UNETLoader', 'unet_name', WAN_VACE_UNET);
          const clip = await resolveCombo('CLIPLoader', 'clip_name', WAN_CLIP);
          const vae = await resolveCombo('VAELoader', 'vae_name', WAN_VAE);
          if (!unet) throw notFound('Wan 2.1 VACE');
          if (!clip) throw notFound('Wan text encoder');
          if (!vae) throw notFound('Wan VAE');
          const [vw, vh] = videoDims('wan', aspectRatio);
          const len = videoLenFor('wan', duration);
          workflow = wanVaceVideoWorkflow({ prompt: prompt || '', width: vw, height: vh, length: len, refImage: uploadedImage, refVideo: uploadedVideo, seed: vSeed });
          record.settings = { ...(record.settings || {}), seed: vSeed };
          timeoutMs = 45 * 60000;
        }
      } else {
        if (m.action !== 'generate' && m.action !== 'lora') throw new Error(NO_RUNNER);
        // Base: the LoRA's wired base, or the one you picked; a LoRA only runs on its own family.
        // With no pick, the preset's preferred base wins when it is installed (e.g. Krea 2 Turbo for LoRAs trained on it).
        const presetBase = m.action === 'lora' ? (modelPresets.modelPreset(m.name, modelPresets.load()) || {}).preferredBase : null;
        const presetBaseInstalled = presetBase && [...catalogMap.values()].some(x => x.name === presetBase);
        let baseFile = m.action === 'lora' ? (settings.baseModel || (presetBaseInstalled ? presetBase : null) || m.baseCkpt) : m.name;
        if (m.action === 'lora') {
          const baseItem = [...catalogMap.values()].find(x => x.name === baseFile);
          const clash = modelPresets.loraBaseMismatch(m.name, baseFile, modelPresets.load(), { [m.name]: m.base, [baseFile]: baseItem && baseItem.base });
          if (clash) throw new Error(clash);
        }
        const baseItem = [...catalogMap.values()].find(x => x.name === baseFile) || m;
        const resolved = modelPresets.resolve({ lora: m.action === 'lora' ? m.name : null, base: baseFile, catalogBase: baseItem.base || m.base, overrides: settings });
        // Loader by family preset: split models (Krea 2, Anima) = UNETLoader + CLIPLoader + VAELoader;
        // all-in-one checkpoints (SD 1.5, Illustrious) = CheckpointLoaderSimple. Never guess.
        const engine = resolved.family === 'krea2' ? 'krea2' : resolved.family === 'anima' ? 'anima' : resolved.family === 'qwen-image' ? 'qwen-image' : null;
        const loader = resolved.loader || (engine ? 'UNETLoader' : null);
        if (!loader) { console.error(`No preset says how to load ${baseFile} (family ${resolved.family || 'unknown'}). Add it to config/model-presets.json.`); throw new Error(NO_RUNNER); }
        if (loader !== 'UNETLoader' && loader !== 'CheckpointLoaderSimple') throw new Error(`${baseFile} loads with ${loader}, which Create's image graph does not support.`);
        refuse({ loader });
        let ckptName = await resolveCombo(loader, loader === 'UNETLoader' ? 'unet_name' : 'ckpt_name', baseFile);
        if (!ckptName) throw new Error(`The picture engine cannot find "${baseFile}". Open Models and check that it is still there.`);
        let loraName = null;
        if (m.action === 'lora') {
          loraName = await resolveCombo(loader === 'UNETLoader' ? 'LoraLoaderModelOnly' : 'LoraLoader', 'lora_name', m.name);
          if (!loraName) throw new Error(`The picture engine cannot find "${m.name}". Open Models and check that it is still there.`);
        }
        let clipName, vaeName;
        if (engine) {
          const te = resolved.textEncoder || {};
          clipName = await resolveCombo('CLIPLoader', 'clip_name', te.name || (engine === 'krea2' ? 'qwen3vl_4b_fp8_scaled.safetensors' : engine === 'qwen-image' ? 'qwen3vl_8b.safetensors' : 'qwen_3_06b_base.safetensors'));
          vaeName = await resolveCombo('VAELoader', 'vae_name', resolved.vae || (engine === 'qwen-image' ? 'qwen_image_2.1_vae_bf16.safetensors' : 'qwen_image_vae.safetensors'));
          if (!clipName || !vaeName) throw new Error(`${engine} needs its separate text encoder and qwen_image_vae.safetensors installed before generating.`);
        }
        const size = (baseItem && baseItem.size) || m.size || latentSizeFor(m);
        let [iw, ih] = imageDims(size, aspectRatio);
        // The creator's own latent size wins when you keep its shape (or send no aspect at all).
        if (resolved.width && resolved.height && (!aspectRatio || Math.abs(iw / ih - resolved.width / resolved.height) < 0.12)) { iw = resolved.width; ih = resolved.height; }
        if (Number.isInteger(settings.width) && Number.isInteger(settings.height)) { iw = settings.width; ih = settings.height; }
        const runSeed = Number.isInteger(settings.seed) && settings.seed >= 0 ? settings.seed : randSeed();
        let draftInfo = null;
        if (draft) {
          // Fewer steps and a smaller canvas; sampler, scheduler, cfg, LoRA strength, loaders and seed stay.
          const full = Math.max(1, Math.round(Number(resolved.steps) || 20));
          const steps = Math.max(1, Math.min(full, Number(draft.steps) || (full <= 8 ? Math.max(4, Math.ceil(full / 2)) : Math.max(6, Math.round(full * 0.35)))));
          const maxSide = Math.max(256, Math.min(1024, Number(draft.maxSide) || 512));
          const k = Math.min(1, maxSide / Math.max(iw, ih));
          const fw = iw, fh = ih;
          iw = Math.max(256, Math.round(iw * k / 64) * 64); ih = Math.max(256, Math.round(ih * k / 64) * 64);
          resolved.steps = steps;
          draftInfo = { steps, fullSteps: full, width: iw, height: ih, fullWidth: fw, fullHeight: fh };
        }
        const wfSettings = { sampler: resolved.sampler, scheduler: resolved.scheduler, steps: Math.round(Number(resolved.steps)), cfg: Number(resolved.cfg), negative: resolved.negative, loraStrength: resolved.loraStrength != null ? Number(resolved.loraStrength) : undefined, clipType: resolved.textEncoder && resolved.textEncoder.clipType, seed: runSeed };
        workflow = buildGenerateWorkflow({ ckptName, loraName, prompt: prompt || '', size, width: uploadedImage ? undefined : iw, height: uploadedImage ? undefined : ih, uploaded: uploadedImage, engine, clipName, vaeName, settings: wfSettings });
        if (draftInfo) { for (const n of Object.values(workflow)) if (n.class_type === 'SaveImage') n.inputs.filename_prefix = 'StudioDraft/draft'; record.draft = draftInfo; }
        record.settings = { base: ckptName, loader, family: resolved.family, sampler: wfSettings.sampler, scheduler: wfSettings.scheduler, steps: wfSettings.steps, cfg: wfSettings.cfg, loraStrength: wfSettings.loraStrength, negative: wfSettings.negative, width: uploadedImage ? null : iw, height: uploadedImage ? null : ih, seed: runSeed, clipType: wfSettings.clipType, from: resolved.from };
      }
      // Fixed client id: ComfyUI routes progress/executing/execution events to the
      // submitting client ONLY (server.client_id). The renderer's progress WS connects
      // with this same id, so live step/ETA updates reach the studio UI.
      const clientId = 'commandcenter-studio';
      if (SJ.isCancelled(job)) throw new Error('Cancelled.');
      // Validate every node input against ComfyUI's /object_info first, so a bad graph fails with the real reason.
      const info = await objectInfoFor(Object.values(workflow).map(n => n.class_type));
      if (Object.keys(info).length) {
        const problems = modelPresets.validateWorkflow(workflow, info).filter(p => !/has no node type/.test(p) || Object.keys(info).length === new Set(Object.values(workflow).map(n => n.class_type)).size);
        if (problems.length) throw new Error('The picture engine cannot use these choices. Set them back to normal, then try again. Details: ' + problems.slice(0, 4).join('; '));
      }
      if (!draft) { await roomFor(job); if (SJ.isCancelled(job)) throw new Error('Cancelled.'); }
      const pr = await fetch(COMFY_BASE + '/prompt', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: workflow, client_id: clientId }), signal: AbortSignal.timeout(30000) });
      if (!pr.ok) { let d = {}; try { d = await pr.json(); } catch {} const detail = (d.error?.message || d.error?.expected_code || pr.status) + ' ' + JSON.stringify(d.extra_data?.exception_type || d.extra_msg || '').slice(0, 160); console.error('ComfyUI rejected the workflow: ' + detail); throw new Error('The picture engine did not accept this. Set the choices back to normal, then try again. Details: ' + detail); }
      const { prompt_id } = await pr.json();
      record.id = prompt_id;
      if (record.settings && record.settings.seed != null) record.request.settings.seed = record.settings.seed;
      // Saved while it renders: if Mission Control closes now, the next start finds this prompt id and
      // takes the result from ComfyUI /history (hardening Phase 6, resume after a crash).
      if (!draft) { const list = loadGenerations(); list.unshift({ ...record, status: 'running', media: [] }); saveGenerations(list.slice(0, 300)); }
      if ((await SJ.queued(job, prompt_id)).cancelled) throw new Error('Cancelled.');
      const entry = await comfyWait(prompt_id, timeoutMs, () => SJ.isCancelled(job), { workflow, onState: (s) => SJ.update(job, { wait: s }) });
      const media = [];
      for (const nodeId of Object.keys(entry.outputs || {})) {
        const o = entry.outputs[nodeId] || {};
        for (const img of o.images || []) if (img.type === 'output') media.push({ url: comfyViewUrl(img), type: mediaType(img.filename), filename: img.filename, subfolder: img.subfolder || '' });
        for (const vid of [...(o.videos || []), ...(o.gifs || [])]) {
          if (vid.type === 'output' && /\.(mp4|webm|mov|gif)$/i.test(vid.filename || '')) media.push({ url: comfyViewUrl(vid), type: 'video', filename: vid.filename });
        }
      }
      if (!media.length) throw new Error('ComfyUI finished but returned no output media.');
      record.media = media; record.status = 'success';
      if (!draft) putRecord(record);
      return { ok: true, record, ...(draft ? { workflow } : {}) };
    } catch (e) {
      const cancelled = SJ.isCancelled(job);
      record.status = 'error'; record.error = cancelled ? 'Cancelled.' : e.message;
      if (e && e.detail && !cancelled) record.failure = e.detail;
      if (!draft) putRecord(record);
      return { ok: false, cancelled, ...forPage(record.error), record: { ...record, ...forPage(record.error) } };
    } finally { SJ.end(job); }
  }
  /** Save a finished record over its 'running' copy (same prompt id), else at the top. */
  function putRecord(record) {
    const list = loadGenerations();
    const i = record.id ? list.findIndex(x => x && x.id === record.id && x.status === 'running') : -1;
    if (i >= 0) list[i] = record; else list.unshift(record);
    saveGenerations(list.slice(0, 300));
  }
  /** At start: runs that were rendering when Mission Control closed. Their prompt ids are re-checked
   *  against ComfyUI /history by repairFailed (the message below is one it re-checks). */
  // Until ComfyUI has been asked, and for as long as it still has the run in its queue, history() shows it as running.
  const unsettled = new Set();
  function markInterrupted() {
    const list = loadGenerations(); let n = 0;
    // Closed more than once during one long render: it was marked last time, and ComfyUI can still have it.
    for (const r of list) if (r && r.id && r.interrupted && r.status === 'error' && Date.now() - r.ts < 24 * 3600000) unsettled.add(r.id);
    for (const r of list) if (r && r.status === 'running') { // this process just started: nothing of ours renders yet
      r.status = 'error'; n++;
      r.error = 'LimeSauce closed while this was rendering, so it did not finish in time to be saved here. ComfyUI may have finished it: it is taken from ComfyUI history when it is there. If not, press Run again (same settings and seed).';
      r.interrupted = true;
      if (r.id) unsettled.add(r.id);
    }
    if (n) saveGenerations(list);
    return n;
  }
  try { markInterrupted(); } catch { /* never block start */ }
  function comfyViewUrl(img) {
    const base = path.resolve(COMFY, ['input', 'temp'].includes(img.type) ? img.type : 'output');
    const file = path.resolve(base, img.subfolder || '', img.filename || '');
    if (mediaPort && file.startsWith(base + path.sep) && fs.existsSync(file)) {
      const key = 'output-' + idFor(file) + path.extname(file);
      mediaPaths.set(key, file);
      return `http://127.0.0.1:${mediaPort}/${key}`;
    }
    return COMFY_BASE + '/view?filename=' + encodeURIComponent(img.filename) + '&subfolder=' + encodeURIComponent(img.subfolder || '') + '&type=' + encodeURIComponent(img.type || 'output');
  }
  function gallery() {
    const list = loadGenerations();
    // Drop records whose output file is gone, keep the rest newest-first. Music
    // tracks live in their own history (musicHistory) so the Assets grid stays
    // image/video-only; music players live in the Music tab.
    return list.filter(r => Array.isArray(r.media) && r.media.length && !/^music-/.test(String(r.modelId || ''))).map(r => ({ ...r, media: r.media.map(m => {
      let subfolder = m.subfolder || ''; try { subfolder = new URL(m.url).searchParams.get('subfolder') || subfolder; } catch {}
      return { ...m, type: trueType(m), url: comfyViewUrl({ filename: m.filename, subfolder, type: 'output' }) };
    }) }));
  }
  // Jobs and History: every image/video record including errors (the gallery
  // filters those out), with a source label. Media URLs are re-resolved through
  // the media port because that port changes per launch.
  // Re-check failed and timed-out records against ComfyUI /history and the output folder, so runs that
  // finished after the app stopped waiting show as done (comfy-wait.cjs repairRecords). Runs at start and
  // when Jobs and History loads, at most once a minute.
  // A run left over from the last session that may still be rendering is asked about every 10 seconds.
  let repairAt = 0, fullRepairAt = 0, repairing = null;
  /** The prompt ids ComfyUI has in its queue, or null when it is too busy to answer (it can go quiet in a heavy render). */
  async function queuedPrompts() {
    try {
      const r = await fetch(COMFY_BASE + '/queue', { signal: AbortSignal.timeout(5000) });
      const q = r.ok ? await r.json() : {};
      return new Set([...idsOf(q.queue_running), ...idsOf(q.queue_pending)]);
    } catch (e) { return e && e.name === 'TimeoutError' ? null : new Set(); } // refused: ComfyUI is off, nothing is rendering
  }
  async function repairFailed({ force = false } = {}) {
    if (repairing) return repairing;
    const full = force || Date.now() - fullRepairAt >= 60000;
    if (!full && !(unsettled.size && Date.now() - repairAt >= 10000)) return { ok: true, repaired: [], skipped: true };
    repairAt = Date.now();
    if (full) fullRepairAt = repairAt;
    repairing = (async () => {
      const queued = await queuedPrompts(); // read before /history, so a run that ends in between is not missed
      if (!queued) return { ok: true, repaired: [], busy: true }; // asked again later; a run that may be going still shows as running
      const list = loadGenerations().filter(x => x && (full || x.status === 'success' || unsettled.has(x.id)));
      const r = await comfyHeartbeat.repairRecords(list, { outputDir: path.join(COMFY, 'output') });
      if (r.repaired.length) {
        // Merge onto a fresh read so a run that landed meanwhile is not lost.
        const fresh = loadGenerations();
        const byId = new Map(r.list.filter(x => x && x.repaired).map(x => [x.id, x]));
        saveGenerations(fresh.map(x => (x && x.status === 'error' && byId.has(x.id) ? byId.get(x.id) : x)));
      }
      unsettled.clear();
      for (const x of loadGenerations()) if (x && x.interrupted && x.status === 'error' && queued.has(x.id)) unsettled.add(x.id);
      return { ok: true, repaired: r.repaired };
    })().catch((e) => ({ ok: false, error: String((e && e.message) || e), repaired: [] })).finally(() => { repairing = null; });
    return repairing;
  }
  { const t = setTimeout(() => { repairFailed({ force: true }).catch(() => {}); }, 8000); if (t.unref) t.unref(); }
  function history() {
    repairFailed().catch(() => {});
    const list = loadGenerations().map(r => (r && r.status === 'error' && unsettled.has(r.id) ? { ...r, status: 'running', error: undefined } : r));
    // The picture an edit was made from, with this launch's link while the file is still there.
    const madeFrom = (r) => (r.editOf && r.editOf.filename && outputExists(r.editOf, r.editOf.type) ? { editOf: { ...r.editOf, url: comfyViewUrl({ type: 'output', ...r.editOf }) } } : {});
    return studioHistory.historyView(list).map(r => ({ ...r, ...(r.status === 'error' ? forPage(r.error) : {}), ...madeFrom(r), media: r.media.map(m => {
      if (!m) return m;
      if (!m.filename) return savedLink(m);
      let subfolder = m.subfolder || ''; try { subfolder = new URL(m.url).searchParams.get('subfolder') || subfolder; } catch {}
      return { ...m, type: trueType(m), url: comfyViewUrl({ filename: m.filename, subfolder, type: 'output' }) };
    }) }));
  }
  /** Cancel a run by job id: one of this session, or one the last session left rendering in ComfyUI. */
  /** Running generations for the pages, with what a chat model is doing on the card: 'loading', 'loaded', 'first' (stopped for the pictures) or null. */
  async function activeForPages() {
    const list = studioJobs.list();
    if (!list.length) return list;
    const chat = chatCard.first() ? 'first' : await chatCard.state();
    return list.map((j) => ({ ...j, ...jobFacts(j), chat }));
  }
  /** What a run makes ('image', 'video', 'audio' or null) and its model's own name, whoever started it. */
  function jobFacts(j) {
    if (/^music-/.test(j.modelId)) return { kind: 'audio', modelTitle: j.modelTitle };
    let m = null; try { catalog(); m = catalogMap.get(j.modelId); } catch { /* the list could not be read */ }
    const engine = studioEngineFor(m);
    return { kind: j.kind || (engine ? (engine === 'image' ? 'image' : 'video') : null), modelTitle: (m && (m.title || m.name)) || j.modelTitle };
  }
  /** A picture or video cancelled while it waited for the graphics card: the engine never saw it, so it is logged here. */
  function cancelledEarly(j) {
    const { kind, modelTitle } = jobFacts(j);
    if (kind !== 'image' && kind !== 'video') return;
    putRecord({ id: null, jobId: j.jobId, ts: j.startedAt, modelId: j.modelId, modelName: modelTitle, modelTitle, prompt: j.prompt, usedImage: false, usedVideo: false, media: [], status: 'error', error: 'Cancelled.' });
  }
  /** The Pictures first button: Ollama's chat models stay off the card until nothing here is rendering. */
  async function picturesFirst() {
    if (!studioJobs.list().length) return { ok: false, error: 'Nothing is being made right now.' };
    const { ok, error } = await chatCard.picturesFirst({ stillMaking: () => studioJobs.list().length > 0 });
    return ok ? { ok } : { ok, error };
  }
  async function cancelJob(jobId) {
    const left = loadGenerations().find(r => r && r.jobId && r.jobId === String(jobId || '') && unsettled.has(r.id));
    if (!left) return studioJobs.cancel(jobId);
    const res = await cancelPrompt(left.id);
    if (res.ok && res.state !== 'not-in-queue') {
      unsettled.delete(left.id);
      saveGenerations(loadGenerations().map(r => (r && r.id === left.id && r.status === 'error' ? { ...r, error: 'Cancelled.', interrupted: false } : r)));
    }
    return res;
  }
  // An older record holds only a link from an earlier launch: point it at this launch's media server.
  function savedLink(m) {
    const key = (/\/(output-[0-9a-f]{20}\.[a-z0-9]+)$/i.exec(String(m.url || '')) || [])[1];
    if (!key || !mediaPort) return m;
    return resolveKey(key) ? { ...m, url: `http://127.0.0.1:${mediaPort}/${key}` } : { ...m, missing: true };
  }
  // Media-port URLs (http://127.0.0.1:<port>/output-<idFor(file)>.<ext>) carry
  // only a path hash, so the renderer's old history needs a reverse map built
  // from the ComfyUI output folder to get back to a filename.
  // Results moved to a cleanup archive on the same drive are found too (output-index.cjs).
  function outputHashIndex() { return require('./output-index.cjs').buildOutputIndex(COMFY); }
  // One-time import of the Figgsfield page's own history (IndexedDB) into
  // the engine log. Pure merge rules live in studio-history.cjs.
  function importHistory(records) {
    let index = null;
    const resolveUrl = (url) => {
      try {
        const u = new URL(String(url));
        const m = /^\/(output-[0-9a-f]{20}\.[a-z0-9]+)$/i.exec(u.pathname);
        if (!m) return null;
        index ??= outputHashIndex();
        const hit = index.get(m[1].slice(7).toLowerCase()) || null;
        return hit && !hit.archived ? hit : null; // an archived file keeps its link: a name alone would point at the output folder
      } catch { return null; }
    };
    const before = loadGenerations();
    const result = studioHistory.mergeImported(before, records, { resolveUrl });
    saveGenerations(result.list);
    return { ok: true, imported: result.imported, merged: result.merged, skipped: result.skipped, invalid: result.invalid, total: result.list.length };
  }
  // Music track history (YuE2 generations), newest-first.
  // ---- Visual model picker + Effects presets ----
  // Engine name a catalog entry routes to: 'image' for checkpoint/LoRA image
  // generation, the video engine for video entries, null when nothing runs it.
  function studioEngineFor(m) {
    if (!m) return null;
    if (m.action === 'generate' || m.action === 'lora') return 'image';
    if (m.action === 'load' || m.action === 'lora-load') return videoEngineFor(m);
    return null;
  }
  function outputExists(media, type) {
    try {
      const base = path.resolve(COMFY, type === 'input' ? 'input' : 'output');
      const file = path.resolve(base, media.subfolder || '', media.filename || '');
      return file.startsWith(base + path.sep) && fs.existsSync(file);
    } catch { return false; }
  }
  // One record per pickable model with everything the visual picker shows:
  // local preview, newest real output made with it, metadata text, triggers.
  function modelCards() {
    const list = catalog();
    const cache = json(CACHE, {});
    const metadata = new Map(Object.values(cache).map(v => [v.file, v]));
    const gens = loadGenerations();
    return list.filter(m => m.compatible && m.role !== 'workflow' && m.role !== 'dependency').map(m => {
      const card = studioCards.modelCardFields(m, metadata.get(m.name), gens, outputExists);
      card.engine = studioEngineFor(m);
      if (card.example) card.example.url = comfyViewUrl({ filename: card.example.filename, subfolder: card.example.subfolder, type: 'output' });
      return card;
    });
  }
  // Built-in templates (config/studio-presets.json) + user presets, validated
  // against the live catalog; each carries its newest real example, if any.
  function presets({ builtinFile, userFile, userList = null } = {}) {
    const list = catalog();
    const builtin = studioCards.fitEffects(studioCards.loadPresetsFile(builtinFile), list, studioEngineFor);
    // userList (hardening Phase 6): the Effects view of the shared presets.json; userFile is the old path.
    const user = (userList ? userList() : studioCards.loadPresetsFile(userFile)).map(p => ({ ...p, user: true, category: 'My presets' }));
    const outDir = path.join(COMFY, 'output').replace(/\\/g, '/');
    const gens = loadGenerations();
    const looks = studioCards.photoLooks(builtinFile, list, (m) => !!m.edits);
    return [...looks, ...studioCards.validatePresets([...builtin, ...user], list, studioEngineFor).map(p => {
      const globs = [].concat(p.exampleGlob || []).map(g => String(g).replace('{COMFY_OUTPUT}', outDir));
      let ex = studioCards.presetExample({ exampleGlob: globs });
      if (!ex.examplePath && p.model) {
        // Fallback: a real Studio run with the same model AND the same kind of
        // inputs (a remake example must have used an image, a swap a video).
        const needImage = (p.inputs || []).includes('image'), needVideo = (p.inputs || []).includes('video');
        const fit = gens.filter(r => (!needImage || r.usedImage) && (!needVideo || r.usedVideo));
        const hit = studioCards.newestOutputFor(p.model, fit, outputExists);
        if (hit) {
          const file = path.resolve(COMFY, 'output', hit.subfolder || '', hit.filename).replace(/\\/g, '/');
          // A record's type label can be wrong (an .mp4 stored as 'image'): trust the file extension.
          ex = { examplePath: file, exampleKind: /\.(mp4|webm|mov)$/i.test(file) ? 'video' : /\.(png|jpe?g|webp)$/i.test(file) ? 'image' : hit.type, exampleUrl: require('node:url').pathToFileURL(file).href, exampleSource: 'studio-run' };
        }
      }
      if (!ex.examplePath && !ex.exampleUrl && p.model) {
        // Last fallback: the model card's own preview (Civitai by SHA256, Hugging Face card or own render), labelled.
        // The preset's own picked example first (previewRecordId), then the model card's first preview.
        const picked = studioCards.presetPreview(p, list.find(x => x.name === p.model));
        const m = picked ? null : list.find(x => x.name === p.model && x.previewUrl && (x.previewType === 'image' || x.previewType === 'video'));
        if (picked) ex = picked;
        else if (m) ex = { examplePath: null, exampleKind: m.previewType, exampleUrl: m.previewUrl, exampleSource: 'model-preview', exampleLabel: m.previewSource || 'Model preview' };
      }
      return { ...p, ...ex };
    })];
  }
  function musicHistory() {
    const list = loadGenerations();
    // Tracks that kept the FLAC carry a media-port URL from the launch that made
    // them; re-resolve those the same way history() does.
    return list.filter(r => /^music-/.test(String(r.modelId || '')) && Array.isArray(r.media) && r.media.length).map(r => ({ ...r, media: r.media.map(m => {
      if (!m || !m.filename || /^file:/i.test(String(m.url || ''))) return m;
      return { ...m, url: comfyViewUrl({ filename: m.filename, subfolder: m.subfolder || '', type: 'output' }) };
    }) }));
  }
  // ---- Music: YuE2 3B (local checkpoint, not a catalog entry). Graphs + score rules in music-yue2.cjs ----
  // One run = optional cover transcription (SheetSage2) or score plan (YuE2GenerateABC), the
  // instrumental score change (Vocal notes -> Ins) when asked, then the song itself. Every track
  // keeps its score (.abc next to the audio), seed and settings so it can be remixed or edited.
  async function musicCheckpoints() {
    return comboOptions('CheckpointLoaderSimple', 'ckpt_name');
  }
  // Combo choices of a node input; legacy nodes list them first, V3 nodes as ['COMBO', { options }].
  async function comboOptions(cls, input) {
    const info = await (await fetch(COMFY_BASE + '/object_info/' + cls, { signal: AbortSignal.timeout(15000) })).json();
    const spec = info[cls]?.input?.required?.[input] || info[cls]?.input?.optional?.[input] || [];
    return Array.isArray(spec[0]) ? spec[0] : (spec[1]?.options || []);
  }
  // Asking what is ready never starts the picture engine: a running one is asked, a closed one is judged by the files on disk.
  const engineFiles = () => {
    const here = fs.existsSync(path.join(COMFY, 'main.py')) && fs.existsSync(PYTHON);
    return { here, names: [...require('./health-check.cjs').indexModels([ROOT, path.join(COMFY, 'models')]).index.keys()] };
  };
  const NO_ENGINE = 'Making songs needs ComfyUI, the free app that does the work. It is not on this PC yet.';
  async function musicStatus() {
    try {
      const limits = { maxSeconds: yue2.MAX_SECONDS, defaultSeconds: yue2.DEFAULT_SECONDS };
      const on = await isUp();
      let ck, enc = [];
      if (on) {
        ck = await musicCheckpoints();
        try { enc = await comboOptions('AudioEncoderLoader', 'audio_encoder_name'); } catch {}
      } else {
        const f = engineFiles();
        if (!f.here) return { ok: true, ready: false, need: 'engine', why: NO_ENGINE, model: null, ...limits };
        ck = enc = f.names;
      }
      const pick = yue2.pickCheckpoint(ck, 'auto');
      return { ok: true, ready: !!pick, need: pick ? null : 'model', why: pick ? '' : 'The song model is not on this PC yet.', engineOn: on, model: pick ? pick.name : null, precision: pick ? pick.precision : null, fallback: pick ? !!pick.fallback : false, int8: !!yue2.pickCheckpoint(ck, 'int8'), cover: enc.includes(yue2.SHEETSAGE), ...limits };
    } catch (e) { return { ok: false, error: e.message }; }
  }
  async function generateMusic(opts = {}) {
    const { jobId } = opts;
    const req = yue2.prepareRequest(opts);
    const t0 = Date.now();
    const sd = Number(opts.seed) > 0 ? Math.floor(Number(opts.seed)) : randSeed();
    const record = { id: null, ts: Date.now(), modelId: 'music-yue2', modelName: yue2.MODELS.int8, modelTitle: 'YuE2 Music', prompt: String(opts.style || '').trim() + (req.instrumental ? ' [instrumental]' : ''), usedImage: false, usedVideo: false, media: [], status: 'running', error: undefined,
      seed: sd, settings: { style: String(opts.style || '').trim(), lyrics: String(opts.lyrics || ''), instrumental: req.instrumental, plan: req.plan || (req.cover ? 'cover' : req.abc ? 'score' : 'off'), seconds: req.seconds, temperature: opts.temperature ?? null, cfgScale: opts.cfgScale ?? null, topP: opts.topP ?? null, cover: opts.coverPath ? path.basename(String(opts.coverPath)) : null, remixOf: opts.remixOf || null }, notes: [...req.notes], timings: {} };
    // The exact request with the seed actually used (hardening Phase 6, Run again).
    { const { jobId: _j, coverPath, ...rest } = opts; record.request = { ...JSON.parse(JSON.stringify(rest)), seed: sd, ...(coverPath ? { coverPath: String(coverPath) } : {}) }; }
    // Tracked like image/video runs so Cancel (cc:studio:cancel) can stop exactly this prompt.
    const job = studioJobs.begin(jobId, { modelId: 'music-yue2', modelTitle: 'YuE2 Music', prompt: record.prompt });
    const clientId = 'commandcenter-studio'; // the progress WS bridge tracks this client id
    const queue = async (workflow) => {
      await roomFor(job);
      if (studioJobs.isCancelled(job)) throw new Error('Cancelled.');
      const pr = await fetch(COMFY_BASE + '/prompt', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: workflow, client_id: clientId }), signal: AbortSignal.timeout(30000) });
      if (!pr.ok) { let d = {}; try { d = await pr.json(); } catch {} const detail = (d.error?.message || d.error?.expected_code || pr.status) + ' ' + JSON.stringify(d.node_errors || d.extra_data?.exception_type || d.extra_msg || '').slice(0, 300); throw new Error('ComfyUI rejected the music workflow: ' + detail); }
      const { prompt_id } = await pr.json();
      record.id = prompt_id;
      if ((await studioJobs.queued(job, prompt_id)).cancelled) throw new Error('Cancelled.');
      return comfyWait(prompt_id, 2700000, () => studioJobs.isCancelled(job), { onState: (s) => studioJobs.update(job, { wait: s }) });
    };
    try {
      await ensureComfy();
      if (await engineOnProcessor()) throw new Error(NO_SOUND);
      const available = await musicCheckpoints();
      let pick = yue2.pickCheckpoint(available, opts.model === 'int8' ? 'int8' : 'auto');
      if (!pick) throw notFound('YuE2 music');
      if (pick.fallback) record.notes.push(pick.why);
      record.modelName = pick.name; record.precision = pick.precision;
      let abc = req.abc, mode = req.abc ? yue2.scoreMode(req.abc) : req.planMode, source = req.abc ? 'you' : null;
      // 1a. Cover: SheetSage2 writes the melody score of the picked song.
      if (req.cover) {
        const file = String(opts.coverPath);
        if (!/\.(mp3|wav|flac|m4a|aac|ogg)$/i.test(file)) throw new Error('Pick an audio file (mp3, wav, flac, m4a, aac or ogg) to cover.');
        if (!fs.existsSync(file)) throw new Error('The song to cover was not found: ' + file);
        const up = await comfyUploadImage(fs.readFileSync(file), 'mc-cover-' + Date.now() + path.extname(file).toLowerCase());
        const ts = Date.now();
        const e = await queue(yue2.coverGraph({ audioName: (up.subfolder ? up.subfolder + '/' : '') + up.name, mode: 'melody' }));
        abc = yue2.normAbc(yue2.previewText(e, '4')); mode = 'melody'; source = 'SheetSage2 (from ' + path.basename(file) + ')';
        record.timings.score = Math.round((Date.now() - ts) / 1000);
        if (!abc.trim()) throw new Error('SheetSage2 returned an empty score for that song.');
      }
      // 1b. Plan: YuE2 writes its own score (melody and chords, or melody only).
      if (!abc && req.plan) {
        const ts = Date.now();
        const e = await queue(yue2.planGraph({ ckpt: pick.name, style: req.planStyle, lyrics: req.planLyrics, seed: sd, mode: req.plan }));
        abc = yue2.normAbc(yue2.previewText(e, '3')); mode = req.plan; source = 'YuE2';
        record.timings.score = Math.round((Date.now() - ts) / 1000);
        if (!abc.trim()) throw new Error('YuE2 returned an empty score. Try another seed.');
      }
      let lyrics = req.lyrics;
      const clock = (n) => Math.floor(n / 60) + ':' + String(Math.round(n % 60)).padStart(2, '0');
      // 1c. YuE2 plans whole songs. An instrumental plan longer than the chosen length loses middle
      // sections so it still ends with its outro; a sung plan cannot (the lyrics follow it), so say so.
      if (abc && source === 'YuE2') {
        const planned = yue2.scoreSeconds(abc);
        if (req.instrumental) {
          const fit = yue2.fitScore(abc, req.seconds);
          if (fit.changed) { abc = fit.abc; record.notes.push('YuE2 planned ' + clock(fit.before) + '; ' + (fit.dropped === 1 ? '1 middle part was' : fit.dropped + ' middle parts were') + ' left out so the song ends with its outro in ' + clock(req.seconds) + '.'); record.fit = { before: fit.before, after: fit.after, dropped: fit.dropped, parts: fit.labels }; }
        } else if (planned && planned > req.seconds * 1.1) {
          record.notes.push('YuE2 planned these lyrics at about ' + clock(planned) + ' but the length is ' + clock(req.seconds) + ', so the song stops before its end. Raise the length or shorten the lyrics.');
        }
      }
      // 2. Instrumental: every Vocal note moves to the Ins voice; lyrics = the score's section tags only.
      if (req.instrumental && abc) {
        const conv = await yue2.abcTool(PYTHON, 'instrumental', abc, { keepChords: mode !== 'melody' }, { root: __dirname });
        if (!conv.ok) throw new Error('Could not turn the score into an instrumental score: ' + conv.error);
        abc = conv.abc; mode = conv.mode; lyrics = conv.tags || '';
        record.instrumentalCheck = conv.check;
      }
      record.abc = abc || null; record.mode = abc ? mode : 'off'; record.scoreSource = source;
      if (abc) { const n = yue2.scoreSeconds(abc); if (n) record.scoreSeconds = n; }
      // 3. The song.
      const tr = Date.now();
      const graph = (ckpt) => yue2.musicGraph({ ckpt, style: req.style, lyrics, abc, seed: sd, mode, seconds: req.seconds, temperature: opts.temperature, topP: opts.topP, cfgScale: opts.cfgScale });
      let entry;
      try { entry = await queue(graph(pick.name)); }
      catch (e) {
        // Full precision is the default; if it cannot run (memory), the int8 copy is the fallback.
        const int8 = yue2.pickCheckpoint(available, 'int8');
        if (pick.precision !== 'bf16' || !int8 || studioJobs.isCancelled(job) || !/memory|alloc|cuda|out of/i.test(e.message)) throw e;
        record.notes.push('The full-precision model could not run (' + e.message.slice(0, 120) + '), so the int8 copy made this track.');
        pick = int8; record.modelName = int8.name; record.precision = 'int8'; record.fallback = true;
        entry = await queue(graph(int8.name));
      }
      record.timings.render = Math.round((Date.now() - tr) / 1000);
      const got = Number(yue2.previewText(entry, '26'));
      if (Number.isFinite(got)) record.durationSec = Math.round(got * 10) / 10;
      const media = [];
      for (const nodeId of Object.keys(entry.outputs || {})) {
        const o = entry.outputs[nodeId] || {};
        for (const aud of [...(o.audio || []), ...(o.audios || [])]) if (aud.type === 'output' && /\.(wav|mp3|flac|ogg)$/i.test(aud.filename || '')) media.push({ url: comfyViewUrl(aud), type: 'audio', filename: aud.filename, subfolder: aud.subfolder || '' });
      }
      if (!media.length) throw new Error('ComfyUI finished but returned no audio output.');
      // ComfyUI's /view endpoint 403s cross-site media requests (the renderer is a
      // file:// page, so every ComfyUI fetch is cross-site). Serve the audio as a
      // file:// URL instead: same-origin to the file:// page, and the CSP allows
      // file: in media-src. The renderer's Chromium also won't decode FLAC, so
      // transcode the saved output to MP3 first, keeping the FLAC as the master.
      for (const m of media) {
        if (!/\.flac$/i.test(m.filename || '')) continue;
        const src = path.join(COMFY, 'output', m.subfolder || '', m.filename);
        const dstName = m.filename.replace(/\.flac$/i, '.mp3');
        const dst = path.join(COMFY, 'output', m.subfolder || '', dstName);
        if (!fs.existsSync(src)) continue;
        record.master = src.replace(/\\/g, '/');
        try {
          await new Promise((resolve, reject) => {
            const child = spawn(findFfmpeg(), ['-y', '-i', src, '-codec:a', 'libmp3lame', '-qscale:a', '2', dst], { stdio: 'ignore' });
            const killT = setTimeout(() => { try { child.kill(); } catch {} }, 180000);
            child.on('close', (code) => { clearTimeout(killT); (code === 0 ? resolve() : reject(new Error('ffmpeg exited ' + code))); });
            child.on('error', (e) => { clearTimeout(killT); reject(e); });
          });
          m.filename = dstName;
          m.url = require('node:url').pathToFileURL(dst).href;
        } catch { /* keep the FLAC if transcoding fails: a downloadable track beats no track */ }
      }
      // The score sits next to the audio so it can be opened, edited and reused later.
      if (abc) {
        try {
          const base = path.join(COMFY, 'output', media[0].subfolder || '', media[0].filename.replace(/\.[^.]+$/, '') + '.abc');
          fs.writeFileSync(base, abc, 'utf8');
          record.abcFile = base.replace(/\\/g, '/');
        } catch {}
      }
      record.timings.total = Math.round((Date.now() - t0) / 1000);
      record.media = media; record.status = 'success';
      const list = loadGenerations(); list.unshift(record); saveGenerations(list.slice(0, 300));
      return { ok: true, record };
    } catch (e) {
      const cancelled = studioJobs.isCancelled(job);
      record.status = 'error'; record.error = cancelled ? 'Cancelled.' : e.message;
      if (e && e.detail && !cancelled) record.failure = e.detail;
      const list = loadGenerations(); list.unshift(record); saveGenerations(list.slice(0, 300));
      return { ok: false, cancelled, ...forPage(record.error), record: { ...record, ...forPage(record.error) } };
    } finally { studioJobs.end(job); }
  }
  // ---- ACE-Step 1.5 songs and MMAudio sound effects (graphs in music-audio.cjs) ----
  async function audioStatus() {
    try {
      if (!(await isUp())) {
        const f = engineFiles();
        if (!f.here) { const no = { ready: false, need: 'engine', why: NO_ENGINE.replace('songs', 'songs and sounds') }; return { ok: true, acestep: no, sounds: no, song: audioGraphs.SONG, sfx: audioGraphs.SFX }; }
        // A closed engine cannot say which add-ons it has, so only the files are judged; a missing add-on is told when it runs.
        const r = audioGraphs.readiness({ nodes: ['TextEncodeAceStepAudio1.5', 'EmptyAceStep1.5LatentAudio', 'MMAudioSampler'], checkpoints: [audioGraphs.ACE.ckpt].filter((n) => f.names.includes(n.toLowerCase())), mmaudio: Object.values(audioGraphs.MMA).filter((n) => f.names.includes(n.toLowerCase())) });
        return { ok: true, engineOn: false, ...r, song: audioGraphs.SONG, sfx: audioGraphs.SFX };
      }
      const info = await (await fetch(COMFY_BASE + '/object_info', { signal: AbortSignal.timeout(30000) })).json();
      const nodes = Object.keys(info || {});
      const checkpoints = await musicCheckpoints().catch(() => []);
      let mmaudio = [];
      try { mmaudio = await comboOptions('MMAudioModelLoader', 'mmaudio_model'); const fu = await comboOptions('MMAudioFeatureUtilsLoader', 'vae_model'); mmaudio = [...new Set([...mmaudio, ...fu])]; } catch {}
      return { ok: true, ...audioGraphs.readiness({ nodes, checkpoints, mmaudio }), song: audioGraphs.SONG, sfx: audioGraphs.SFX };
    } catch (e) { return { ok: false, error: e.message }; }
  }
  async function generateAudio(kind, opts = {}) {
    const sfx = kind === 'sfx';
    const modelId = sfx ? 'music-sfx' : 'music-acestep';
    const modelTitle = sfx ? 'MMAudio sound effect' : 'ACE-Step 1.5';
    const sd = Number(opts.seed) > 0 ? Math.floor(Number(opts.seed)) : randSeed();
    const t0 = Date.now();
    const text = String((sfx ? opts.prompt : opts.style) || '').trim();
    const record = { id: null, ts: Date.now(), modelId, modelName: sfx ? audioGraphs.MMA.model : audioGraphs.ACE.ckpt, modelTitle, prompt: text + (!sfx && opts.instrumental ? ' [instrumental]' : ''), usedImage: false, usedVideo: false, media: [], status: 'running', error: undefined,
      seed: sd, settings: sfx ? { prompt: text, seconds: opts.seconds ?? null } : { style: text, lyrics: String(opts.lyrics || ''), instrumental: !!opts.instrumental, seconds: opts.seconds ?? null, bpm: opts.bpm ?? null, key: opts.key || null }, notes: [], timings: {} };
    { const { jobId: _j, ...rest } = opts; record.request = { ...JSON.parse(JSON.stringify(rest)), kind, seed: sd }; }
    const job = studioJobs.begin(opts.jobId, { modelId, modelTitle, prompt: record.prompt });
    try {
      const graph = sfx ? audioGraphs.soundGraph({ prompt: text, negative: opts.negative, seconds: opts.seconds, seed: sd })
        : audioGraphs.aceStepGraph({ tags: text, lyrics: opts.lyrics, instrumental: opts.instrumental, seconds: opts.seconds, seed: sd, bpm: opts.bpm, key: opts.key });
      await ensureComfy();
      if (await engineOnProcessor()) throw new Error(NO_SOUND);
      await roomFor(job);
      if (studioJobs.isCancelled(job)) throw new Error('Cancelled.');
      const pr = await fetch(COMFY_BASE + '/prompt', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: graph, client_id: 'commandcenter-studio' }), signal: AbortSignal.timeout(30000) });
      if (!pr.ok) { let d = {}; try { d = await pr.json(); } catch {} throw new Error('ComfyUI rejected the ' + modelTitle + ' workflow: ' + (d.error?.message || pr.status) + ' ' + JSON.stringify(d.node_errors || '').slice(0, 300)); }
      const { prompt_id } = await pr.json();
      record.id = prompt_id;
      if ((await studioJobs.queued(job, prompt_id)).cancelled) throw new Error('Cancelled.');
      const entry = await comfyWait(prompt_id, 1800000, () => studioJobs.isCancelled(job), { onState: (s) => studioJobs.update(job, { wait: s }) });
      const media = [];
      for (const nodeId of Object.keys(entry.outputs || {})) {
        const o = entry.outputs[nodeId] || {};
        for (const aud of [...(o.audio || []), ...(o.audios || [])]) {
          if (aud.type !== 'output' || !/\.(wav|mp3|flac|ogg)$/i.test(aud.filename || '')) continue;
          const file = path.join(COMFY, 'output', aud.subfolder || '', aud.filename);
          media.push({ url: require('node:url').pathToFileURL(file).href, type: 'audio', filename: aud.filename, subfolder: aud.subfolder || '' });
        }
      }
      if (!media.length) throw new Error('ComfyUI finished but returned no audio output.');
      record.timings.total = Math.round((Date.now() - t0) / 1000);
      record.media = media; record.status = 'success';
      const list = loadGenerations(); list.unshift(record); saveGenerations(list.slice(0, 300));
      return { ok: true, record };
    } catch (e) {
      const cancelled = studioJobs.isCancelled(job);
      record.status = 'error'; record.error = cancelled ? 'Cancelled.' : e.message;
      const list = loadGenerations(); list.unshift(record); saveGenerations(list.slice(0, 300));
      return { ok: false, cancelled, ...forPage(record.error), record: { ...record, ...forPage(record.error) } };
    } finally { studioJobs.end(job); }
  }
  // record(id): the raw generation record (exact request and seed) for Run again and Save as preset.
  const record = (id) => loadGenerations().find(r => r && r.id === String(id || '')) || null;
  // The file behind a media-server URL key (output-HASH.ext or a model preview), for the thumbnail service.
  return { activeForPages, picturesFirst, mediaPort: () => mediaPort, mediaFile: (key) => resolveKey(String(key || '')), catalog, refreshCatalog: () => catalogMemo.invalidate(), modelCards, presets, studioEngineFor, useModel, attach, generate, record, activeJobs: () => studioJobs.list(), repairFailed, cancelJob, gallery, history, importHistory, musicHistory, musicStatus, generateMusic, audioStatus, generateAudio, maximizePrompt, studioJobs,
    close() { server.close(); } };
}
module.exports = { createModelBridge, checkpointWorkflow, idFor, videoEngineFor, wan22AnimateVideoWorkflow, wanVaceVideoWorkflow, buildGenerateWorkflow, finalizeCompat, imageDims, settleStatus, inferBaseFromName };
