'use strict';
// Model catalog: file discovery, the catalog build (previews, Civitai metadata, routing) and the status rules that settle each catalog card (ready, part of an engine, or not usable).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { H3_BASE_UNET, WAN22_I2V } = require('./graphs.cjs');
const { routeModel } = require('../model-routing.cjs');
const P = require('../paths.cjs');
const modelPresets = require('../model-presets.cjs');
const { dropDeadEnds, finalizeCompat, inferBaseFromName, kinOf, latentSizeFor, plainBase, toolPartFor } = require('./routing.cjs');
const { CACHE, COMFY, ROOT, json } = require('./shared.cjs');
const { triggerWords } = require('../studio-cards.cjs');
const extensions = new Set(['.safetensors', '.ckpt', '.gguf', '.pt', '.pth', '.bin']);
function idFor(p) { return crypto.createHash('sha256').update(path.resolve(p).toLowerCase()).digest('hex').slice(0, 20); }
function fileEntries(root, depth = 0) {
  let list; try { list = fs.readdirSync(root, { withFileTypes: true }); } catch { return []; }
  const out = [];
  for (const e of list) {
    if (e.name.startsWith('.') || ['media', 'node_modules', '_model_browser'].includes(e.name)) continue;
    const p = path.join(root, e.name);
    if (e.isFile() && extensions.has(path.extname(e.name).toLowerCase())) out.push(p);
    else if (e.isDirectory() && depth < 5) out.push(...fileEntries(p, depth + 1));
  }
  return out;
}
// Final pass: no card is ever left in a vague "setup needed" state. Each non-runnable entry is either
// a part of an engine that runs (partOf, no button) or plainly not usable on this PC (notUsable + reason).
const PART_OF_RULES = [
  [/^minimax.*\.json$/i, 'MiniMax H3', 'H3 workflow file. Its engine already runs in Creative Studio and Faceless; this file is a reference graph, not a separate model.'],
  [/minimax_h3|qwen3vl_32b_minimax/i, 'MiniMax H3'],
  [/^lightx2v_I2V_14B_480p/i, 'Wan 2.2 Animate', 'Speed (step-distill) LoRA loaded automatically by the Wan 2.2 Animate engine.'],
  [/wan_2\.1_vae|umt5_xxl|clip_vision_h|sam2\.1_hiera/i, 'Wan video engines'],
  [/qwen_image_2\.1_vae|qwen_image_21_vae|qwen3vl_8b/i, 'Qwen-Image 2.1'],
  [/qwen3vl_4b|^qwen_image_vae/i, 'Krea 2'],
  [/qwen_3_06b/i, 'Anima'],
  [/seedvr2|ema_vae_fp16/i, 'SEEDVR2 upscaler'],
  [/realesr|RealESRGAN/i, 'Upscale tools'],
  [/big-lama/i, 'Object removal tool'],
  [/^taes|^taef1/i, 'ComfyUI live previews'],
  [/sam3/i, 'Segmentation tools'],
  [/posi_prompt_plus/i, 'FlashVSR video upscaler', 'Prompt embedding file that FlashVSR loads from its own folder.'],
  [/yue2|sheetsage/i, 'Music Generator', 'Runs in the Music Generator tab (YuE2), not as a picture or video model.'],
];
// Parts of pipelines that run outside the Studio pickers. Checked before compatibility so these never show
// a Studio button: Character reel (character-reel.cjs talkGraph) and LTX 2.5, which no page here runs.
const PIPELINE_PART_RULES = [
  [/infiniteTalk|wav2vec2|^wan2\.1_i2v_720p_14B_fp8_scaled/i, 'Character reel', 'Loaded by the Character reel recipe (Wan 2.1 InfiniteTalk lip-sync: wan2.1_i2v_720p fp8 + InfiniteTalk patch + wav2vec2 audio encoder). Open the Character reel recipe to use it.', 'character-reel'],
  [/(^|[\s_.-])ltx[\s_.-]?2[\s_.-]?5|gemma4-12b-with-proj-ltx/i, 'LTX 2.5 video', 'Part of LTX 2.5 (its model, text encoder, picture and sound files, and add-ons for it). No LimeSauce page runs it yet.'],
];
const WAN22_I2V_PART = 'Wan 2.2 photo to video';
const NOT_USABLE_RULES = [
  [/zib|z-?image/i, 'Z-Image Base LoRA: no Z-Image Base checkpoint is installed on this PC, so there is nothing to apply it to.'],
];
function settleStatus(items) {
  const have = new Set(items.map(it => it.name)), gone = Object.values(WAN22_I2V).filter(f => !have.has(f));
  const own = modelPresets.load().route || {};
  return items.map(it => {
    const name = String(it.name || ''), mine = own[name];
    if (mine && mine.partOf) return { ...it, compatible: false, action: undefined, preset: undefined, status: 'part', partOf: mine.partOf, blocker: mine.blocker || `Part of ${mine.partOf}.` };
    if (name === 'vdn-minimax-h3') {
      // Diffusers-format OpenVDN release of MiniMax H3. Same engine as the ComfyUI H3 weights, which run here.
      return { ...it, base: 'MiniMax H3', compatible: true, blocker: undefined, action: 'load', runsAs: H3_BASE_UNET, status: 'ready',
        description: `${it.description || ''} Runs on this PC through the MiniMax H3 engine in ComfyUI (${H3_BASE_UNET} + turbo ref2v LoRA); the OpenVDN diffusers files themselves are the author release.`.trim() };
    }
    for (const [re, parent, why, recipe] of PIPELINE_PART_RULES) if (re.test(name)) return { ...it, compatible: false, action: undefined, preset: undefined, status: 'part', partOf: parent, recipe, blocker: why };
    if (name !== WAN22_I2V.high && Object.values(WAN22_I2V).includes(name)) return { ...it, compatible: false, action: undefined, preset: undefined, status: 'part', partOf: WAN22_I2V_PART, blocker: `Part of ${WAN22_I2V_PART}, which loads it for you. Pick ${WAN22_I2V_PART} in Studio.` };
    if (name === WAN22_I2V.high && gone.length) { const why = `${WAN22_I2V_PART} also needs ${gone.length === 1 ? 'a file that is' : 'files that are'} not on this PC: ${gone.join(', ')}.`; return { ...it, compatible: false, action: undefined, status: 'unusable', notUsable: why, blocker: `Not usable on this PC: ${why}` }; }
    for (const [re, reason] of NOT_USABLE_RULES) if (re.test(name)) return { ...it, compatible: false, action: undefined, status: 'unusable', notUsable: reason, blocker: `Not usable on this PC: ${reason}` };
    if (it.compatible) return { ...it, status: 'ready' };
    const tool = toolPartFor(it);
    if (tool) return { ...it, status: 'part', partOf: tool.partOf, blocker: tool.blocker };
    for (const [re, parent, why] of PART_OF_RULES) if (re.test(name)) return { ...it, status: 'part', partOf: parent, blocker: why || `Part of ${parent}: loaded automatically by that engine, not a standalone generator.` };
    if (it.role === 'dependency') return { ...it, status: 'part', partOf: 'ComfyUI workflows', blocker: it.blocker };
    return { ...it, status: 'unusable', notUsable: it.blocker || 'No local runner exists for this file.', blocker: `Not usable on this PC: ${it.blocker || 'no local runner exists for this file.'}` };
  });
}
// Wire each LoRA to a matching installed base checkpoint so it becomes one-click usable (image) or loadable (video).
// Matches on metadata `base` first, then falls back to name-inferred family (for base-less LoRAs).
function wireLoras(items) {
  const byBase = new Map(); // base name -> the installed models of it, in list order
  const register = (key, ckpt) => { const k = plainBase(key); if (!k) return; const l = byBase.get(k) || []; if (!l.includes(ckpt)) l.push(ckpt); byBase.set(k, l); };
  for (const it of items) {
    if (it.action === 'generate' || it.action === 'load') {
      register(it.base, it);
      register(inferBaseFromName(it.name), it);
    }
  }
  // Every model this add-on fits, best first: its own base, then close kin. A fast model comes last: its few steps would be
  // the wrong start for the others.
  const fits = (it) => {
    const all = [...new Set([...kinOf(it.base), ...kinOf(inferBaseFromName(it.name))].flatMap(b => byBase.get(plainBase(b)) || []))];
    const slow = c => !modelPresets.fastRule(c.base);
    return [...all.filter(slow), ...all.filter(c => !slow(c))];
  };
  return items.map(it => {
    const kind = String(it.kind || ''), name = String(it.name || '');
    if (!(/lora/i.test(kind) || /lora/i.test(name))) return it;
    const list = fits(it), ckpt = list[0] || null;
    if (!ckpt) {
      return { ...it, compatible: false, blocker: `LoRA adapter — no matching ${it.base || inferBaseFromName(name) || 'base'} checkpoint is installed locally. Install the base model to use this LoRA.` };
    }
    if (ckpt.action === 'load') {
      return { ...it, compatible: true, blocker: undefined, action: 'lora-load', baseCkpt: ckpt.name };
    }
    return { ...it, compatible: true, blocker: undefined, action: 'lora', baseCkpt: ckpt.name, ckptBase: ckpt.base, bases: list.filter(c => c.action === 'generate').map(c => c.name), size: ckpt.size || latentSizeFor(ckpt) };
  });
}

// mediaPaths is the bridge's key -> file map; preview URLs are registered in it as they are built.
// Plain names for base files that have no Civitai page to name them; without one a card shows the raw file name.
const PLAIN_NAMES = {
  'qwen_image_21_bf16.safetensors': 'Qwen-Image 2.1',
  'vdn-minimax-h3': 'MiniMax H3',
  'h3_character_swap_pro4500_1000.safetensors': 'Character Swap Pro for MiniMax H3',
  'h3_character_swap_v1.5.safetensors': 'Character Swap 1.5 for MiniMax H3',
  'minimax_h3_ref2v_turbo_4step_v0.1_comfyui_bf16.safetensors': 'MiniMax H3 4 step speed add-on',
  'wan2.1_14B_SCAIL_2_fp16.safetensors': 'Wan 2.1 SCAIL 2',
  'wan2.1_SCAIL_2_DPO_lora_bf16.safetensors': 'SCAIL 2 DPO add-on',
  'wan2.1_vace_14B_fp16.safetensors': 'Wan 2.1 VACE',
  'wan2.2_animate_14B_relight_lora_bf16.safetensors': 'Wan 2.2 Animate relight add-on',
};
function buildCatalog({ mediaPort, mediaPaths }) {
  const cache = json(CACHE, {});
  const authorExamples = json(path.join(ROOT, '_model_browser/author-examples.json'), {});
  const popularity = json(path.join(ROOT, '_model_browser/popularity.json'), {});
  // Previews whose content is a flat error-screen/webpage capture (see bad-previews.json)
  // must never be shown as model output examples.
  let badPreviews = {}; try { badPreviews = (json(path.join(ROOT, '_model_browser/bad-previews.json'), {}) || {}).blocked || {}; } catch {}
  // One batch for the whole build: the preview preference, the hash index and the safe-path checks are read once.
  const previews = require('../creator-previews.cjs');
  const batch = previews.previewBatch(path.join(ROOT, '_model_browser'));
  const previewOk = (rel) => Boolean(rel) && !badPreviews[String(rel).replace(/\\/g, '/')] && fs.existsSync(path.join(ROOT, '_model_browser', rel));
  const creatorFields = (creator, modelId) => ({
    previewProvenance: creator.provenance,
    previewMedia: (creator.items || []).map((item, index) => {
      const serve = rel => {
        if (!rel || !mediaPort) return undefined;
        const full = batch.cachePath(path.join(ROOT, '_model_browser'), creator.sha256, rel);
        if (!full) return undefined;
        const key = `${modelId}-creator-${index}-${rel === item.local ? 'media' : 'thumb'}${path.extname(full)}`;
        mediaPaths.set(key, full); return `http://127.0.0.1:${mediaPort}/${key}`;
      };
      return { type: item.type || (/\.(mp4|webm)$/i.test(item.local) ? 'video' : 'image'), url: serve(item.local), thumbnailUrl: item.thumbnail ? serve(item.thumbnail.local) : undefined, sourceUrl: item.sourceUrl || creator.sourceUrl, modelId: item.modelId, versionId: item.versionId, uploader: item.uploader || null, contentSha256: item.contentSha256, rating: item.rating, mime: item.mime, width: item.width, height: item.height };
    }),
  });
  const descriptions = new Map();
  try {
    const rows = fs.readFileSync(path.join(ROOT, 'MODELS.md'), 'utf8').split('\n').filter(l => l.startsWith('| `'));
    for (const row of rows) {
      const cells = row.split('|').slice(1,-1).map(s=>s.trim());
      const token = /^`([^`]+)`/.exec(cells[0] || '')?.[1];
      if (token && token.startsWith('Models\\')) descriptions.set(token.split('\\').pop(), (cells[3] || '').replace(/\*\*/g,''));
      else if (token?.endsWith('.safetensors')) descriptions.set(token, (cells[1]?.includes('Qwen') || cells[1]?.includes('SDXL') || cells[1] === 'Krea 2' ? cells[2] : cells[1]).replace(/\*\*/g,''));
    }
  } catch {}
  const metadata = new Map(Object.values(cache).map(v => [v.file, v]));
  // A new PC has no library folder yet: that is an empty library, not an error.
  let top = []; try { top = fs.readdirSync(ROOT, { withFileTypes: true }); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const paths = [
    ...top.filter(e => e.isFile() && extensions.has(path.extname(e.name).toLowerCase())).map(e => path.join(ROOT, e.name)),
    ...fileEntries(path.join(COMFY, 'models'))
  ];
  const seen = new Set(), list = [], creators = new Map();
  for (const p of paths) {
    const name = path.basename(p), md = metadata.get(name), cv = md?.civitai || {};
    let st; try { st = fs.statSync(p); } catch { continue; }
    const unique = `${name.toLowerCase()}|${st.size}`;
    if (seen.has(unique)) continue;
    seen.add(unique);
    const id = idFor(p);
    const base = cv.base || md?.base_local || '';
    let kind = md?.kind || (/^(lora|locon|dora|lycoris)$/i.test(cv.type || '') || p.includes(`${path.sep}loras${path.sep}`) ? 'LoRA' : p.endsWith('.gguf') ? 'Language model' : 'Model');
    const compatible = base === 'SD 1.5' && /checkpoint/i.test(kind);
    const blocker = compatible ? undefined : kind === 'LoRA' ? `Requires a matching ${base || 'base model'} workflow; not yet validated.` : 'Compatible ComfyUI workflow and dependencies not yet validated.';
    // Never synthesize a preview. The creator's Civitai pictures (matched by SHA256) come first; a model that has none
    // may get its saved, labelled example after the status pass below.
    const creator = previews.creatorPreview(p, st, path.join(ROOT, '_model_browser'), badPreviews, batch);
    creators.set(id, { creator, md });
    const sample = creator.sample;
    let previewUrl, previewType, previewSource = creator.label;
    if (sample && mediaPort) {
      const full = path.resolve(ROOT, '_model_browser', sample.local);
      const allowed = ['media', 'previews'].map(d => path.resolve(ROOT, '_model_browser', d) + path.sep);
      if (allowed.some(a => full.startsWith(a))) {
        const key = id + path.extname(full); mediaPaths.set(key, full);
        previewUrl = `http://127.0.0.1:${mediaPort}/${key}`;
        previewType = /\.(mp4|webm)$/i.test(full) ? 'video' : /\.(mp3|wav|flac|ogg)$/i.test(full) ? 'audio' : 'image';
        previewSource = creator.label;
      }
    }
    const description = md?.usage_hint || descriptions.get(name) || (base ? `${kind} for ${base}${cv.tags?.length ? '. ' + cv.tags.slice(0, 4).join(', ') : ''}.` : `${kind} installed locally. Model metadata has not been verified.`);
    const rank=popularity[name];
    const item = { ...creatorFields(creator, id), id, name, title: cv.model_name || md?.title_local || PLAIN_NAMES[name] || name, path: p, bytes: st.size, lastReadAt: st.atime ? st.atime.toISOString() : undefined, kind, base, description, previewUrl, previewType, previewSource, compatible, blocker, publishedAt: creator.publishedAt || (cv.published_at && (!creator.sha256 || creator.sha256 === md.sha256) ? cv.published_at : undefined), ...(kind === 'LoRA' ? { words: triggerWords(md) } : {}), downloadCount:rank?.available?rank.downloadCount:undefined, popularitySource:rank?.available?rank.source:undefined, popularityCheckedAt:rank?.checkedAt };
    list.push(item);
  }
  const repositoriesRoot = path.join(ROOT, 'Models');
  let repositories = []; try { repositories = fs.readdirSync(repositoriesRoot, { withFileTypes: true }).filter(e => e.isDirectory()); } catch {}
  for (const repo of repositories) {
    const p = path.join(repositoriesRoot, repo.name), files = fileEntries(p);
    if (!files.length) continue;
    let lastRead = 0;
    const bytes = files.reduce((total, f) => { try { const s = fs.statSync(f); lastRead = Math.max(lastRead, s.atimeMs || 0); return total + s.size; } catch { return total; } }, 0);
    const author = authorExamples[repo.name];
    let previewUrl, previewType, previewMedia;
    if (author?.preview?.local && mediaPort && !badPreviews[String(author.preview.local).replace(/\\/g, '/')]) {
      const full = path.resolve(ROOT, '_model_browser', author.preview.local);
      if (full.startsWith(path.resolve(ROOT, '_model_browser/author_examples')+path.sep) && fs.existsSync(full)) {
        const key=idFor(p)+path.extname(full);mediaPaths.set(key,full);
        previewUrl=`http://127.0.0.1:${mediaPort}/${key}`;previewType=author.preview.kind;
        if (previewType !== 'audio') previewMedia = [{ type: previewType, url: previewUrl, sourceUrl: author.preview.sourceUrl }];
      }
    }
    list.push({ id: idFor(p), name: repo.name, title: PLAIN_NAMES[repo.name] || repo.name, path: p, bytes, lastReadAt: lastRead ? new Date(lastRead).toISOString() : undefined, kind: author?.kind || (previewType === 'video' ? 'Video model' : previewType === 'image' ? 'Image model' : previewType === 'audio' ? 'Music model' : 'Language model'), description: author?.description || descriptions.get(repo.name) || 'Locally downloaded model repository. Architecture-specific runner must be validated.', previewUrl, previewType, previewSource: author?.source, previewMedia, compatible: false, blocker: 'Requires its own compatible local runner or architecture-specific workflow.' });
  }
  for (const entry of top.filter(e => e.isFile() && /^minimax.*\.json$/i.test(e.name))) {
    const p=path.join(ROOT,entry.name), graph=json(p,null);
    if(Array.isArray(graph?.nodes)){
      // Workflows can borrow a clearly-labeled preview of the engine they run (e.g. H3 base output).
      const wc = previews.creatorPreview(p, fs.statSync(p), path.join(ROOT, '_model_browser'), badPreviews, batch);
      const wsample = wc.sample;
      let wPreviewUrl,wPreviewType;
      if(wsample&&mediaPort){
        const full=path.resolve(ROOT,'_model_browser',wsample.local);
        if(['media','previews'].some(d=>full.startsWith(path.resolve(ROOT,'_model_browser',d)+path.sep))){
          const key=idFor(p)+path.extname(full);mediaPaths.set(key,full);
          wPreviewUrl=`http://127.0.0.1:${mediaPort}/${key}`;wPreviewType=/\.(mp4|webm)$/i.test(full)?'video':'image';
        }
      }
      list.push({...creatorFields(wc,idFor(p)),id:idFor(p),name:entry.name,title:entry.name.replace(/\.json$/i,''),path:p,bytes:fs.statSync(p).size,kind:'Workflow',role:'workflow',modelFamily:'video',description:`Local video workflow with ${graph.nodes.length} nodes. This is a workflow document, not a downloaded model weight.`,previewUrl:wPreviewUrl,previewType:wPreviewType,previewSource:wc.label,compatible:false,blocker:'Required nodes and model files must pass validation before use.'});
    }
  }
  let routed=list.map(routeModel).map(finalizeCompat);
  routed=settleStatus(wireLoras(routed).map(dropDeadEnds));
  // A model you can pick but that has no Civitai picture shows its saved example, always under that example's own label
  // ("Your render with this model", "Hugging Face model card image ..."). The Civitai provenance goes: this is not theirs.
  routed = routed.map(m => {
    const known = !m.previewUrl && m.compatible && mediaPort ? creators.get(m.id) : null;
    const saved = known && previews.savedExample(m.path, known.md, known.creator, path.join(ROOT, '_model_browser'), badPreviews, batch);
    if (!saved) return m;
    const key = m.id + path.extname(saved.full); mediaPaths.set(key, saved.full);
    const url = `http://127.0.0.1:${mediaPort}/${key}`;
    return { ...m, previewUrl: url, previewType: saved.type, previewSource: saved.label, previewProvenance: undefined, previewMedia: [{ type: saved.type, url, sourceUrl: saved.sourceUrl }] };
  });
  const presetDoc = modelPresets.load(), show = presetDoc.show || {}, installed = new Set(routed.map(m => m.name));
  routed = routed.map(m => (m.compatible && (m.action === 'generate' || m.action === 'lora' || m.action === 'load' || m.action === 'lora-load')) ? { ...m, preset: modelPresets.summaryFor(m, presetDoc, { installed }) } : m);
  // Words and place the owner gave a file in their own model-presets.json. The cards read them from the row.
  routed = routed.map(m => show[m.name] ? { ...m, own: show[m.name] } : m);
  routed.sort((a,b) => Number(Boolean(b.previewSource)) - Number(Boolean(a.previewSource)) || Number(Boolean(b.previewUrl)) - Number(Boolean(a.previewUrl)) || a.name.localeCompare(b.name));
  // Preview keys hash the model path, and the library moved from
  // OneDrive/Desktop/models to ~/models: answer the old keys too, so preview
  // URLs saved before the move still load.
  const legacyRoot = path.resolve(P.DESKTOP, 'models');
  if (path.resolve(ROOT).toLowerCase() !== legacyRoot.toLowerCase()) {
    for (const m of routed) {
      if (!m.previewUrl || !m.path) continue;
      const rel = path.relative(path.resolve(ROOT), path.resolve(m.path));
      if (rel.startsWith('..')) continue;
      const key = m.previewUrl.split('/').pop(), full = mediaPaths.get(key);
      if (full) mediaPaths.set(idFor(path.join(legacyRoot, rel)) + path.extname(key), full);
    }
  }
  return routed;
}

module.exports = { buildCatalog, extensions, idFor, fileEntries, PART_OF_RULES, PIPELINE_PART_RULES, NOT_USABLE_RULES, settleStatus, wireLoras };
