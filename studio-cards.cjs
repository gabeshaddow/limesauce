'use strict';
// Creative Studio: raw fields behind the visual model picker (model cards) and
// the Effects tab (preset templates). Pure helpers; local-models.cjs supplies
// the catalog, cache metadata and generation log, main.js the file paths.
// Nothing here invents a preview: an example is a real file or it is absent.
const fs = require('node:fs');
const path = require('node:path');
const { globNewest, mediaKind } = require('./tool-guides.cjs');
const { mediaType } = require('./comfy-wait.cjs');

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

/** HTML (Civitai descriptions) -> plain single-spaced text. */
function stripHtml(s) {
  return String(s || '')
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(#?\w+);/g, (m, e) => (e in ENTITIES ? ENTITIES[e] : /^#\d+$/.test(e) ? String.fromCharCode(Number(e.slice(1))) : ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

/** First sentence of a text, capped at `max` characters on a word boundary. */
function oneLine(s, max = 140) {
  const t = stripHtml(s);
  if (!t) return '';
  const m = /^(.{12,}?[.!?])(\s|$)/.exec(t);
  let out = m ? m[1] : t;
  if (out.length > max) {
    out = out.slice(0, max);
    const cut = out.lastIndexOf(' ');
    out = (cut > max * 0.6 ? out.slice(0, cut) : out).replace(/[,;:\s-]+$/, '') + '...';
  }
  return out;
}

/** Trigger words from local metadata first, then Civitai trained words. Short, deduped, max 4. */
function triggerWords(md) {
  if (!md) return [];
  const cv = md.civitai || {};
  const raw = [md.trigger_local, ...(Array.isArray(cv.trained_words) ? cv.trained_words : [])]
    .filter(Boolean).join(',');
  const seen = new Set(), out = [];
  for (const part of raw.split(',')) {
    const w = part.trim();
    if (!w || w.length > 40 || /^-+.*-+$/.test(w)) continue;
    const k = w.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k); out.push(w);
    if (out.length >= 4) break;
  }
  return out;
}

/** Prompts never shown as an example on a card (sexual wording); the run stays in Jobs and History. */
const SEXUAL_PROMPT = /\b(sex|sexy|fuck\w*|nude|naked|nsfw|boobs?|tits|busty|butt|porn\w*|hentai|lingerie|erotic|horny|cum|penis|vagina|nipples?|topless|undress\w*)\b/i;
const safePrompt = (p) => !SEXUAL_PROMPT.test(String(p || ''));

/** Newest successful generation record made with this model file (image/video only, SFW prompt). */
function newestOutputFor(name, generations, exists = () => true) {
  const want = String(name || '');
  let best = null;
  for (const r of Array.isArray(generations) ? generations : []) {
    if (!r || r.status !== 'success' || r.modelName !== want || r.editOf || !safePrompt(r.prompt)) continue; // "make the sky red" is no example prompt
    const media = (r.media || []).find(m => m && m.filename && (m.type === 'image' || m.type === 'video'));
    if (!media || !exists(media)) continue;
    if (!best || Number(r.ts || 0) > Number(best.ts || 0)) best = { ts: Number(r.ts || 0), filename: media.filename, subfolder: media.subfolder || '', type: media.type === 'image' ? mediaType(media.filename) : media.type, prompt: r.prompt || '' };
  }
  return best;
}

/** The raw, unopinionated per-model fields the renderer turns into a card. */
function modelCardFields(item, md, generations, exists) {
  const cv = (md && md.civitai) || {};
  const tags = [...new Set([...(md?.tags_local || []), ...(cv.tags || [])].map(t => String(t).trim()).filter(t => t && t.length <= 30))].slice(0, 8);
  return {
    id: item.id,
    name: item.name,
    title: item.title || item.name,
    kind: item.kind || '',
    base: item.base || '',
    baseCkpt: item.baseCkpt,
    action: item.action,
    modelFamily: item.modelFamily,
    role: item.role,
    publishedAt: item.publishedAt,
    runsOn: item.runsOn,
    own: item.own,
    compatible: Boolean(item.compatible),
    previewUrl: item.previewUrl,
    previewType: item.previewType,
    previewSource: item.previewSource,
    previewProvenance: item.previewProvenance,
    previewMedia: item.previewMedia,
    usageHint: String(md?.usage_hint || '').trim(),
    notes: /^(none|epoch \d+ training|anima lora - )/i.test(String(md?.notes_local || '').trim()) ? '' : String(md?.notes_local || '').trim(),
    civitaiSummary: oneLine(cv.description || '', 160),
    tags,
    triggers: triggerWords(md),
    example: newestOutputFor(item.name, generations, exists),
  };
}

// ---------------- Presets (Effects tab) ----------------
// Engines Creative Studio's generate() can actually drive. 'ripple' and
// anything else are listed honestly but cannot be submitted from the studio.
const CALLABLE_ENGINES = new Set(['image', 'h3', 'wan', 'wan22-animate', 'wan22-i2v']);
const INPUTS = new Set(['prompt', 'image', 'video', 'audio']);

function loadPresetsFile(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(data) ? data : Array.isArray(data?.presets) ? data.presets : [];
  } catch { return []; }
}

/** A person can name an effect by the kind of model it needs: `find` { words, addOn, engine family by p.engine, says }. */
function findModel(p, catalog, engineFor) {
  const f = p.find, re = new RegExp(String(f.words || '.^'), 'i');
  return (catalog || []).find(m => m && m.compatible && engineFor(m) === p.engine && (m.action === 'lora' || m.action === 'lora-load') === !!f.addOn
    && (re.test(`${m.name} ${m.title || ''}`) || (f.style && m.preset && m.preset.style === f.style))) || null;
}
/**
 * The shipped effects as this PC runs them. The shipped file names official models only, or says what kind of model an
 * effect needs (`find`). The owner's own model-presets.json can name the exact file for an effect (`effects`, by id).
 * Otherwise a fitting model on this PC is used, with its own trigger word put in front of the prompt.
 */
function fitEffects(presets, catalog, engineFor, mine = require('./model-presets.cjs').load().effects || {}) {
  const { applyTrigger } = require('./model-presets.cjs');
  return (presets || []).map(p => {
    if (!p || !p.id) return p;
    const { find, ...rest } = p, over = mine[p.id];
    if (over) return { ...rest, ...over };
    if (!find) return p;
    const m = findModel(p, catalog, engineFor);
    if (!m) return rest.model ? rest : { ...rest, model: '', wants: find.says };
    const word = find.addOn ? (m.preset && m.preset.promptPrefix) || (m.words || [])[0] || '' : '';
    return { ...rest, model: m.name, defaultPrompt: word ? applyTrigger(p.defaultPrompt, '', word) : p.defaultPrompt, ...(word ? { tips: `${p.tips ? p.tips + ' ' : ''}Keep the word ${word} in the prompt.` } : {}) };
  });
}

/**
 * Check every preset against the live catalog. A preset is live only when its
 * model file is in the catalog, one-click compatible, and routes to the engine
 * the preset names. Otherwise it carries `needs` (plain words) and no modelId.
 * engineFor(entry) -> 'h3' | 'wan' | 'wan22-animate' | 'image' | null.
 */
function validatePresets(presets, catalog, engineFor) {
  const byName = new Map();
  for (const m of catalog || []) if (m && m.name && !byName.has(m.name)) byName.set(m.name, m);
  const seen = new Set();
  return (presets || []).map((p, i) => {
    const out = { ...p, id: String(p?.id || `preset-${i}`), inputs: Array.isArray(p?.inputs) ? p.inputs.filter(x => INPUTS.has(x)) : ['prompt'], settings: p?.settings && typeof p.settings === 'object' ? p.settings : {} };
    const needs = [];
    if (!p || typeof p !== 'object') needs.push('a valid preset entry');
    else {
      if (!p.name) needs.push('a name');
      if (seen.has(out.id)) needs.push('a unique id');
      if (p.blockedReason) needs.push(String(p.blockedReason));
      else if (!CALLABLE_ENGINES.has(p.engine)) needs.push(p.engine ? `the ${p.engine} engine in Creative Studio` : 'an engine');
      else if (!p.model) needs.push(p.wants || 'a model file');
      else {
        const m = byName.get(p.model);
        if (!m) needs.push(`${p.model} installed`);
        else if (!m.compatible) needs.push(m.blocker || `${p.model} set up for one-click use`);
        else {
          const eng = engineFor(m);
          if (eng !== p.engine) needs.push(`${p.model} to run on the ${p.engine} engine (it routes to ${eng || 'nothing'})`);
          else out.modelId = m.id;
        }
      }
    }
    seen.add(out.id);
    out.status = needs.length ? 'blocked' : 'live';
    out.needs = needs.length ? needs.join('; ') : undefined;
    if (needs.length) delete out.modelId;
    return out;
  });
}

/** Folder of the shipped look examples, and what is said under them. */
const LOOK_PREVIEWS = path.join(__dirname, 'config', 'look-previews');
const LOOK_LABEL = 'Real result, made with Qwen-Image 2.1 from a made-up person';

/**
 * The photo looks (photoLooks in config/studio-presets.json) as Effects cards. They run on whichever model on
 * this PC changes a picture from words: isEditModel(entry) says which. Without one, every card says so.
 */
function photoLooks(file, catalog, isEditModel) {
  let looks = [];
  try { looks = JSON.parse(fs.readFileSync(file, 'utf8')).photoLooks; } catch { return []; }
  const here = (catalog || []).filter(m => m && isEditModel(m)), model = here.find(m => m.compatible);
  const url = (name) => { const f = path.join(LOOK_PREVIEWS, path.basename(String(name || ''))); return name && fs.existsSync(f) ? require('node:url').pathToFileURL(f).href : null; };
  return (Array.isArray(looks) ? looks : []).filter(l => l && l.id && l.name && l.instruction).map(l => {
    const exampleUrl = url(l.preview);
    return {
      ...l, look: true, category: 'Photo looks', engine: 'image', model: model ? model.name : '',
      inputs: ['image'], optional: ['prompt'], inputLabels: { image: 'Your photo', prompt: 'Anything to add' }, settings: {},
      ...(model ? { status: 'live', modelId: model.id } : { status: 'blocked', needs: `Qwen-Image 2.1, and it is not ${here.length ? 'ready ' : ''}on this PC. Look in Models.` }),
      examplePath: null, exampleKind: exampleUrl ? 'image' : null, exampleUrl,
      ...(exampleUrl ? { exampleSource: 'look', exampleLabel: LOOK_LABEL, beforeUrl: url('before.jpg') } : {}),
    };
  });
}

/** Newest file matching the preset's exampleGlob, as a file:/// URL (renderer is file://). */
function presetExample(p) {
  const ex = p && p.exampleGlob ? globNewest(p.exampleGlob) : null;
  return ex ? { examplePath: ex, exampleKind: mediaKind(ex), exampleUrl: require('node:url').pathToFileURL(ex).href } : { examplePath: null, exampleKind: null, exampleUrl: null };
}

/**
 * A preset's own verified creator example (previewRecordId in config/studio-presets.json:
 * civitai:<model file sha256>:<versionId>:<media content sha256>). It is shown only when the catalog
 * serves that exact media for that exact model file: same file hash, same version, same content
 * hash. The catalog list is already filtered by the owner's preview setting and the blocked list,
 * so a hidden example stays hidden. Anything else returns null; an example is never borrowed.
 */
function presetPreview(p, model) {
  const m = /^civitai:([a-f0-9]{64}):(\d+):([a-f0-9]{64})$/i.exec(String((p && p.previewRecordId) || ''));
  if (!m || !model || model.name !== p.model) return null;
  const prov = model.previewProvenance;
  if (!prov || String(prov.sha256 || '').toLowerCase() !== m[1].toLowerCase() || Number(prov.versionId) !== Number(m[2])) return null;
  const media = (Array.isArray(model.previewMedia) ? model.previewMedia : []).find(x => x && x.url && String(x.contentSha256 || '').toLowerCase() === m[3].toLowerCase() && Number(x.versionId) === Number(m[2]) && (x.type === 'image' || x.type === 'video'));
  return media ? { examplePath: null, exampleKind: media.type, exampleUrl: media.url, exampleSource: 'model-preview', exampleLabel: model.previewSource || 'Model preview' } : null;
}

/** Sanitize a user-saved preset (from the Create tab) before it is written. */
function sanitizeUserPreset(p) {
  if (!p || typeof p !== 'object') throw new Error('Preset must be an object.');
  const name = String(p.name || '').trim().slice(0, 80);
  if (!name) throw new Error('Give the preset a name.');
  const model = String(p.model || '').trim();
  if (!model) throw new Error('Preset needs a model.');
  const engine = String(p.engine || '').trim();
  if (!CALLABLE_ENGINES.has(engine)) throw new Error('Preset engine is not one Creative Studio can run.');
  const settings = {};
  for (const [k, v] of Object.entries(p.settings || {})) if (['aspectRatio', 'duration'].includes(k) && (typeof v === 'string' || typeof v === 'number')) settings[k] = v;
  return {
    id: 'user-' + (String(p.id || '').replace(/[^a-z0-9-]/gi, '').slice(0, 40) || Date.now().toString(36)),
    name, category: 'My presets', description: String(p.description || '').trim().slice(0, 200) || `Saved from Create with ${model}.`,
    engine, model, inputs: (Array.isArray(p.inputs) ? p.inputs : ['prompt']).filter(x => INPUTS.has(x)),
    optional: (Array.isArray(p.optional) ? p.optional : []).filter(x => INPUTS.has(x)),
    defaultPrompt: String(p.defaultPrompt || '').slice(0, 4000), settings, user: true, createdAt: Date.now(),
  };
}

module.exports = { stripHtml, oneLine, triggerWords, newestOutputFor, safePrompt, modelCardFields, validatePresets, photoLooks, fitEffects, presetExample, presetPreview, loadPresetsFile, sanitizeUserPreset, CALLABLE_ENGINES };
