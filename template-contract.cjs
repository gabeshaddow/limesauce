'use strict';
// Foundation only: immutable snapshots in, data/readiness out. No stores, IO, dispatch or approval.
const { checkInputs, GATED } = require('./capabilities.cjs');
const { normalizeRating } = require('./civitai-cache.cjs');
const SCHEMA_VERSION = 1;
const clone = value => structuredClone(value);
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const present = v => v !== undefined && v !== null && v !== '' && !(typeof v === 'string' && (!v.trim() || /^TODO\b/i.test(v.trim())));
const sourceType = type => String(type).split('|').some(t => ['file', 'url', 'image', 'video', 'audio', 'asset'].includes(t));
const input = i => ({ name: i.name, type: i.type, source: sourceType(i.type), ...(i.label ? { label: i.label } : {}) });

/** Reference only verified exact schema-2 gallery metadata. Never resolve globs or borrow outputs.
 * Availability/decoding remains owned by creator-previews/cache, not this pure reference builder. */
function previewFor(model) {
  const p = model?.previewProvenance;
  if (p?.schemaVersion !== 2 || p.source !== 'civitai' || !/^[a-f0-9]{64}$/i.test(p.sha256 || '') || !Number.isSafeInteger(p.modelId) || p.modelId <= 0 || !Number.isSafeInteger(p.versionId) || p.versionId <= 0) return null;
  const safeLocal = s => typeof s === 'string' && s.startsWith(`previews/${p.sha256}/`) && !s.includes('..') && !s.includes('\\') && !s.includes(':');
  const m = (Array.isArray(model.previewMedia) ? model.previewMedia : []).find(m => m?.source === 'civitai by-hash' && m.modelId === p.modelId && m.versionId === p.versionId && m.gallery === 'modelVersions.images' && ['image', 'video'].includes(m.type) && normalizeRating(m.rating?.raw, 'model-gallery').level === 'safe' && safeLocal(m.local) && m.thumbnail?.type === 'image' && safeLocal(m.thumbnail.local));
  return m ? clone({ provenance: p, media: m }) : null;
}

function presetTemplate(p, { id = 'preset:' + p.id, origin = { kind: 'studio-preset', id: p.id }, models = [], savedInput = null } = {}) {
  const requiredInputs = (p.inputs || []).map(name => input({ name, type: name === 'prompt' ? 'text' : name, label: p.inputLabels?.[name] }));
  const optionalInputs = (p.optional || []).map(name => input({ name, type: name === 'prompt' ? 'text' : name, label: p.inputLabels?.[name] }));
  return {
    schemaVersion: SCHEMA_VERSION, id, name: p.name, origin,
    target: { capabilityId: 'studio.make', presetId: p.id, engineId: p.engine, modelName: p.model },
    requiredInputs, optionalInputs,
    defaults: savedInput ? clone(savedInput) : { ...clone(p.settings || {}), prompt: p.defaultPrompt ?? '' },
    previewRef: previewFor(models.find(m => m.name === p.model)), kitId: null,
    blockedReason: p.blockedReason || null,
  };
}

/** Canonical v1 shape is produced for existing IDs only. Recipes retain their native input names.
 * User records retain a reversible origin; no generated footage, example paths or kit seeds. */
function buildRegistry({ presets = [], capabilities = [], recipes = [], models = [], presetDocument = null, document = null, previewRecords = new Map(), modelPresets = null, kits = null } = {}) {
  const templates = presets.map(p => presetTemplate(p, { models }));
  for (const r of recipes) templates.push({
    schemaVersion: SCHEMA_VERSION, id: 'recipe:' + r.id, name: r.title,
    origin: { kind: 'recipe', id: r.id }, target: { capabilityId: 'recipe.run', recipeId: r.id },
    requiredInputs: (r.inputs || []).filter(i => i.required).map(input), optionalInputs: (r.inputs || []).filter(i => !i.required).map(input),
    defaults: clone(r.defaults || {}), previewRef: null, kitId: null, blockedReason: null,
  });
  for (const p of presetDocument?.presets || []) {
    const origin = { kind: 'saved-preset', panel: p.panel, id: p.id };
    const id = `saved:${p.panel}:${p.id}`;
    if (p.panel === 'studio-effects') {
      const spec = { ...p.input, id: p.id, name: p.name };
      const t = presetTemplate(spec, { id, origin, models, savedInput: p.input });
      // Keep source-bearing legacy fields verbatim while mapping the legacy prompt field additively.
      if (!Object.hasOwn(t.defaults, 'prompt') && Object.hasOwn(t.defaults, 'defaultPrompt')) t.defaults.prompt = t.defaults.defaultPrompt;
      templates.push(t);
    } else if (p.panel === 'recipe') {
      const base = templates.find(t => t.id === 'recipe:' + p.input?.recipe);
      if (base) templates.push({ ...clone(base), id, name: p.name, origin, defaults: { ...clone(base.defaults), ...clone(p.input) } });
    }
  }
  const seen = new Set();
  const issues = [];
  for (const t of templates) {
    if (seen.has(t.id)) issues.push({ code: 'DUPLICATE_ID', templateId: t.id });
    seen.add(t.id);
    if (!capabilities.some(c => c.id === t.target.capabilityId)) issues.push({ code: 'UNKNOWN_CAPABILITY', templateId: t.id });
  }
  if (document !== null && document !== undefined) {
    const applied = applyTemplateDocument(templates, document, { presets, capabilities, recipes, models, previewRecords, modelPresets, kits });
    return { schemaVersion: SCHEMA_VERSION, documentVersion: applied.documentVersion, templates: applied.templates, issues: [...issues, ...applied.issues] };
  }
  return { schemaVersion: SCHEMA_VERSION, templates, issues };
}

// ---- Data-driven template document (config/templates.json), schema v1 -------------------------
// A template is DATA: adding one needs no UI component edit. Entries either add a new template
// (`id: "tpl:..."` with an explicit target) or overlay an existing preset/recipe template
// (`extends: "preset:<id>" | "recipe:<id>"`) with task, summary, preview record and default edits.
// Overlays can never retarget a template or remove native inputs. Every reference is checked
// against the live snapshot; any issue is reported with templateId and blocks the ready action.
const DOCUMENT_SCHEMA = 'commandcenter.templates';
const DOCUMENT_VERSION = 1;
const TASKS = ['image', 'video', 'music', 'clips', 'fireplace', 'thumbnail', 'upscale', 'design', 'edit', 'research'];
const PREVIEW_ID = /^civitai:([a-f0-9]{64}):([1-9]\d{0,15}):([a-f0-9]{64})$/;
const NEW_ID = /^tpl:[a-z0-9][a-z0-9-]{1,63}$/;
const ENTRY_KEYS = new Set(['id', 'extends', 'name', 'task', 'summary', 'target', 'requiredInputs', 'optionalInputs', 'defaults', 'preview', 'kitId', 'example']);
const EXAMPLE_TYPES = new Set(['image', 'video', 'audio']);
/** `example` names where this template's own real outputs live in the Library: one rule or a list
 *  tried in order. { origin, type, kind?, match? (regex on the file name) }. Returns issues as [field, message]. */
function exampleRules(ex) {
  if (ex === undefined) return { rules: [], problems: [] };
  const list = Array.isArray(ex) ? ex : [ex], rules = [], problems = [];
  list.forEach((r, i) => {
    const f = `example[${i}]`;
    if (!object(r)) { problems.push([f, 'Example rule must be an object']); return; }
    if (typeof r.origin !== 'string' || !r.origin.trim()) { problems.push([f + '.origin', 'Example needs the Library origin']); return; }
    if (!EXAMPLE_TYPES.has(r.type)) { problems.push([f + '.type', 'Example type is image, video or audio']); return; }
    if (r.kind !== undefined && typeof r.kind !== 'string') { problems.push([f + '.kind', 'Example kind must be text']); return; }
    if (r.match !== undefined) { try { new RegExp(r.match, 'i'); } catch { problems.push([f + '.match', 'Example match is not a valid pattern']); return; } }
    for (const k of Object.keys(r)) if (!['origin', 'type', 'kind', 'match'].includes(k)) { problems.push([f + '.' + k, 'Unknown example field']); return; }
    rules.push({ origin: r.origin, type: r.type, kind: r.kind ?? null, match: r.match ?? null });
  });
  return { rules, problems };
}
const TARGET_KEYS = new Set(['capabilityId', 'presetId', 'engineId', 'modelName', 'recipeId', 'baseModel']);
const STUDIO_SETTINGS = new Set(['prompt', 'aspectRatio', 'duration', 'seed', 'steps', 'cfg', 'sampler', 'scheduler', 'negative', 'loraStrength', 'width', 'height', 'baseModel', 'settings']);
const VIDEO_ENGINES = new Set(['h3', 'wan', 'wan22-animate', 'wan22-i2v']);

/** Preview records from schema-2 creator-preview meta documents (read by the IO owner).
 * Record ID = civitai:<file sha256>:<versionId>:<content sha256>: exact file, exact version, exact bytes.
 * Unsafe/unknown-rated or structurally invalid media become unavailable records, never exposed media. */
function previewRecordsFrom(metas = [], { present = () => true } = {}) {
  const records = new Map();
  for (const meta of Array.isArray(metas) ? metas : []) {
    if (!object(meta) || meta.schemaVersion !== 2 || meta.source !== 'civitai' || !/^[a-f0-9]{64}$/.test(meta.sha256 || '') || !Number.isSafeInteger(meta.modelId) || meta.modelId <= 0 || !Number.isSafeInteger(meta.versionId) || meta.versionId <= 0) continue;
    const blocked = meta.civitai?.matched !== true ? 'exact hash not matched' : ['gated', 'unavailable', 'adult-only'].includes(meta.status) ? 'model gallery ' + meta.status : null;
    const safeLocal = s => typeof s === 'string' && s.startsWith(`previews/${meta.sha256}/`) && !s.includes('..') && !s.includes('\\') && !s.includes(':');
    for (const item of Array.isArray(meta.items) ? meta.items : []) {
      if (!object(item) || !/^[a-f0-9]{64}$/.test(item.contentSha256 || '')) continue;
      const id = `civitai:${meta.sha256}:${meta.versionId}:${item.contentSha256}`;
      let reason = blocked;
      if (!reason && (item.source !== 'civitai by-hash' || item.modelId !== meta.modelId || item.versionId !== meta.versionId || item.gallery !== 'modelVersions.images')) reason = 'media is not from this exact model version gallery';
      if (!reason && !['image', 'video'].includes(item.type)) reason = 'unsupported media type';
      if (!reason && normalizeRating(item.rating?.raw, 'model-gallery').level !== 'safe') reason = 'rating is not verified safe';
      if (!reason && (!safeLocal(item.local) || item.thumbnail?.type !== 'image' || !safeLocal(item.thumbnail.local))) reason = 'cached media or thumbnail path invalid';
      if (!reason && (!present(item.local) || !present(item.thumbnail.local))) reason = 'cached media bytes missing';
      const provenance = { schemaVersion: 2, source: 'civitai', sha256: meta.sha256, modelId: meta.modelId, versionId: meta.versionId, creator: meta.creator || null, sourceUrl: meta.sourceUrl || null, fetchedAt: meta.fetchedAt || null };
      records.set(id, { id, file: typeof meta.file === 'string' ? meta.file : null, available: !reason, reason, provenance, media: reason ? null : clone(item) });
    }
  }
  return records;
}

function inputSpecIssues(list, field, add) {
  if (list === undefined) return [];
  if (!Array.isArray(list)) { add('INVALID_FIELD', field, 'Expected an array of inputs'); return []; }
  const out = [];
  for (const i of list) {
    if (!object(i) || !present(i.name) || !present(i.type) || Object.keys(i).some(k => !['name', 'type', 'label', 'ask'].includes(k)) || (i.ask !== undefined && typeof i.ask !== 'boolean')) { add('INVALID_INPUT_SPEC', field, 'Input needs name/type and only label/ask extras'); continue; }
    out.push({ ...input(i), ...(i.ask ? { ask: true } : {}) });
  }
  return out;
}

/** Validate and apply a template document to a base registry. Pure; never throws on bad data. */
function applyTemplateDocument(baseTemplates, doc, refs = {}) {
  const { presets = [], capabilities = [], recipes = [], models = [], previewRecords = new Map(), modelPresets = null, kits = null } = refs;
  const templates = baseTemplates.map(clone);
  const issues = [];
  const docIssue = (code, message) => issues.push({ code, templateId: null, message });
  if (!object(doc) || doc.schema !== DOCUMENT_SCHEMA) { docIssue('INVALID_DOCUMENT', `Expected a ${DOCUMENT_SCHEMA} document`); return { templates, issues, documentVersion: null }; }
  if (doc.schemaVersion !== DOCUMENT_VERSION) { docIssue('UNSUPPORTED_DOCUMENT_VERSION', `Template document version ${doc.schemaVersion} is not supported (expected ${DOCUMENT_VERSION}); no document templates loaded`); return { templates, issues, documentVersion: null }; }
  if (!Array.isArray(doc.templates)) { docIssue('INVALID_DOCUMENT', 'templates must be an array'); return { templates, issues, documentVersion: DOCUMENT_VERSION }; }
  const records = previewRecords instanceof Map ? previewRecords : new Map();
  const seen = new Set(templates.map(t => t.id));
  doc.templates.forEach((e, index) => {
    const key = object(e) ? (e.id || e.extends || `#${index}`) : `#${index}`;
    const local = [];
    const add = (code, field, message) => local.push({ code, field, message });
    if (!object(e)) { issues.push({ code: 'INVALID_ENTRY', templateId: key, field: null, message: 'Template entry must be an object' }); return; }
    for (const k of Object.keys(e)) if (!ENTRY_KEYS.has(k)) add('UNKNOWN_FIELD', k, 'Unknown template field');
    if ((e.id === undefined) === (e.extends === undefined)) add('INVALID_ENTRY', 'id', 'Exactly one of id (new template) or extends (overlay) is required');
    if (!TASKS.includes(e.task)) add('INVALID_TASK', 'task', 'task must be one of ' + TASKS.join(', '));
    if (typeof e.summary !== 'string' || !e.summary.trim() || e.summary.length > 240) add('INVALID_SUMMARY', 'summary', 'One-sentence input/output summary (1-240 characters) required');
    if (e.defaults !== undefined && !object(e.defaults)) add('INVALID_FIELD', 'defaults', 'defaults must be an object');
    if (e.kitId !== undefined && e.kitId !== null && !present(e.kitId)) add('INVALID_FIELD', 'kitId', 'kitId must be null or an existing person id');
    if (e.kitId && Array.isArray(kits) && !kits.some(k => k.id === e.kitId)) add('KIT_UNAVAILABLE', 'kitId', 'That person does not exist');
    let t = null;
    if (e.extends !== undefined) {
      const base = templates.find(x => x.id === e.extends);
      if (!base || !['preset', 'recipe'].includes(base.origin?.kind === 'studio-preset' ? 'preset' : base.origin?.kind)) add('UNKNOWN_TEMPLATE_BASE', 'extends', 'Overlay must extend an existing preset:/recipe: template');
      for (const k of ['target', 'requiredInputs', 'optionalInputs']) if (e[k] !== undefined) add('OVERLAY_RETARGET', k, 'Overlays cannot change target or native inputs');
      if (base) t = { ...clone(base), name: present(e.name) ? e.name : base.name, defaults: { ...clone(base.defaults), ...clone(object(e.defaults) ? e.defaults : {}) } };
    } else if (e.id !== undefined) {
      if (typeof e.id !== 'string' || !NEW_ID.test(e.id)) add('INVALID_ID', 'id', 'New template ids look like tpl:lowercase-words');
      else if (seen.has(e.id)) add('DUPLICATE_ID', 'id', 'Template id already exists');
      if (!present(e.name)) add('INVALID_FIELD', 'name', 'name required');
      if (!object(e.target) || !present(e.target.capabilityId)) add('INVALID_TARGET', 'target', 'target.capabilityId required');
      else for (const k of Object.keys(e.target)) if (!TARGET_KEYS.has(k)) add('UNKNOWN_FIELD', 'target.' + k, 'Unknown target field');
      const requiredInputs = inputSpecIssues(e.requiredInputs ?? [], 'requiredInputs', add);
      const optionalInputs = inputSpecIssues(e.optionalInputs ?? [], 'optionalInputs', add);
      if (object(e.target)) t = { schemaVersion: SCHEMA_VERSION, id: e.id, name: e.name, origin: { kind: 'template-document', id: e.id }, target: clone(e.target), requiredInputs, optionalInputs, defaults: clone(object(e.defaults) ? e.defaults : {}), previewRef: null, kitId: e.kitId ?? null, blockedReason: null };
    }
    if (t) {
      t.task = e.task; t.summary = e.summary; t.documentVersion = DOCUMENT_VERSION;
      if (e.kitId !== undefined) t.kitId = e.kitId;
      targetIssues(t, e, { presets, capabilities, recipes, modelPresets }, add);
      // Shipped data may not prefill a source: footage/song/face must be selected by the user.
      const sourceNames = new Set([...t.requiredInputs, ...t.optionalInputs].filter(i => i.source).map(i => i.name));
      for (const k of Object.keys(object(e.defaults) ? e.defaults : {})) if (sourceNames.has(k) || ['image', 'video', 'audio', 'song', 'clip', 'asset'].includes(k)) add('SOURCE_DEFAULT_FORBIDDEN', 'defaults.' + k, 'Template data cannot supply a user source; it must be selected');
      // Complete defaults: every required non-source input has a default unless the user is explicitly asked.
      for (const i of t.requiredInputs) if (!i.source && !i.ask && !present(t.defaults[i.name])) add('INCOMPLETE_DEFAULTS', 'defaults.' + i.name, 'Required input has no default and is not marked ask');
      if (t.target.capabilityId === 'studio.make' && !present(t.defaults.prompt)) add('INCOMPLETE_DEFAULTS', 'defaults.prompt', 'Studio templates need a default prompt');
      t.previewRef = null; t.previewReason = null;
      previewIssues(t, e.preview, records, models, add);
      { const ex = exampleRules(e.example); for (const [f, m] of ex.problems) add('INVALID_EXAMPLE', f, m); t.example = ex.rules; }
      if (e.id !== undefined && !local.some(i => i.code === 'INVALID_ID' || i.code === 'DUPLICATE_ID')) { templates.push(t); seen.add(t.id); }
      else if (e.extends !== undefined) templates[templates.findIndex(x => x.id === e.extends)] = t;
    }
    for (const i of local) issues.push({ ...i, templateId: t ? t.id : key });
  });
  return { templates, issues, documentVersion: DOCUMENT_VERSION };
}

function targetIssues(t, e, { presets, capabilities, recipes, modelPresets }, add) {
  const tg = t.target;
  const cap = capabilities.find(c => c.id === tg.capabilityId);
  if (!cap) { add('UNKNOWN_CAPABILITY', 'target.capabilityId', 'Unknown capability'); return; }
  const defaults = object(e.defaults) ? e.defaults : {};
  if (tg.capabilityId === 'studio.make') {
    const preset = presets.find(p => p.id === tg.presetId);
    if (!preset) add('UNKNOWN_PRESET', 'target.presetId', 'Studio templates reference an existing preset id');
    else if (preset.engine !== tg.engineId || preset.model !== tg.modelName) add('PRESET_TARGET_MISMATCH', 'target', 'Preset engine and exact model must match');
    for (const k of Object.keys(defaults)) if (!STUDIO_SETTINGS.has(k)) add('UNKNOWN_DEFAULT', 'defaults.' + k, 'Not a Studio setting');
    const merged = { ...(t.defaults.settings || {}), ...t.defaults };
    if (tg.engineId && !VIDEO_ENGINES.has(tg.engineId) && merged.duration !== undefined) add('SETTING_ENGINE_MISMATCH', 'defaults.duration', `The ${tg.engineId} engine makes stills; duration is not accepted`);
    if (modelPresets && tg.modelName) {
      const mp = (modelPresets.models || {})[tg.modelName];
      const base = tg.baseModel ?? merged.baseModel;
      if (mp?.role === 'lora' && base) {
        const reason = require('./model-presets.cjs').loraBaseMismatch(tg.modelName, base, modelPresets);
        if (reason) add('MODEL_FAMILY_MISMATCH', 'target.baseModel', reason);
      }
      if (mp && mp.role !== 'lora' && base) add('MODEL_FAMILY_MISMATCH', 'target.baseModel', `${tg.modelName} is a ${mp.role || 'base'} model, not a LoRA; a separate base is not accepted`);
    }
  } else if (tg.capabilityId === 'recipe.run') {
    const recipe = recipes.find(r => r.id === tg.recipeId);
    if (!recipe) add('UNKNOWN_RECIPE', 'target.recipeId', 'Unknown existing recipe');
    else for (const k of Object.keys(defaults)) if (!(recipe.inputs || []).some(i => i.name === k) && !Object.hasOwn(recipe.defaults || {}, k)) add('UNKNOWN_DEFAULT', 'defaults.' + k, 'Not an input or default of this recipe');
  } else {
    if (tg.engineId !== undefined || tg.presetId !== undefined || tg.modelName !== undefined || tg.recipeId !== undefined) add('INVALID_TARGET', 'target', 'Only studio.make takes engine/model/preset; only recipe.run takes recipeId');
    const names = new Set((cap.inputs || []).map(i => i.name));
    for (const i of [...t.requiredInputs, ...t.optionalInputs]) if (!names.has(i.name)) add('INPUT_CAPABILITY_MISMATCH', i.name, `${cap.id} does not accept this input`);
    for (const i of cap.inputs || []) if (i.required && !t.requiredInputs.some(r => r.name === i.name)) add('REQUIRED_INPUT_OMITTED', i.name, 'Capability-required input must stay required');
    for (const i of t.requiredInputs) { const ci = (cap.inputs || []).find(c => c.name === i.name); if (ci && ci.type !== i.type) add('INPUT_TYPE_MISMATCH', i.name, `Capability expects ${ci.type}`); }
    for (const k of Object.keys(defaults)) if (!names.has(k)) add('UNKNOWN_DEFAULT', 'defaults.' + k, 'Not an input of this capability');
  }
}

function previewIssues(t, preview, records, models, add) {
  if (!object(preview) || !Object.hasOwn(preview, 'recordId')) { add('PREVIEW_REQUIRED', 'preview', 'Declare preview.recordId, or null with a reason'); return; }
  if (preview.recordId === null) {
    if (!present(preview.reason)) add('PREVIEW_REASON_REQUIRED', 'preview.reason', 'A template without an example must say why');
    t.previewReason = preview.reason ?? null; return;
  }
  if (typeof preview.recordId !== 'string' || !PREVIEW_ID.test(preview.recordId)) { add('INVALID_PREVIEW_ID', 'preview.recordId', 'Expected civitai:<sha256>:<versionId>:<content sha256>'); return; }
  const rec = records.get(preview.recordId);
  if (!rec) { add('UNKNOWN_PREVIEW_RECORD', 'preview.recordId', 'Preview record is not in the verified local cache'); return; }
  const modelName = t.target?.modelName;
  const catalogModel = models.find(m => m.name === modelName);
  const owns = typeof modelName === 'string' && ((rec.file && rec.file.toLowerCase() === modelName.toLowerCase()) || catalogModel?.previewProvenance?.sha256 === rec.provenance.sha256);
  if (!owns) { add('PREVIEW_MODEL_MISMATCH', 'preview.recordId', 'Preview belongs to a different model; examples are never borrowed'); return; }
  if (!rec.available) { add('PREVIEW_UNAVAILABLE', 'preview.recordId', 'Preview record unavailable: ' + rec.reason); return; }
  t.previewRef = { recordId: rec.id, provenance: clone(rec.provenance), media: clone(rec.media) };
}

/** Validators run BEFORE any ready action is exposed. A template with any registry/document issue
 * or failed evaluation gets action:null and its reasons; ready templates get one click action.
 * Launch must still re-run the fresh preflight (template-launch); this exposes, never authorizes. */
function exposeTemplates(registry, ctx = {}, valuesById = {}) {
  return (registry?.templates || []).map(t => {
    const regIssues = (registry.issues || []).filter(i => i.templateId === t.id).map(i => ({ code: i.code, field: i.field ?? null, message: i.message || i.code }));
    const evaluated = evaluateTemplate(t, valuesById[t.id] || {}, ctx);
    const issues = [...regIssues, ...evaluated.issues];
    const ready = issues.length === 0;
    return { ...clone(t), readiness: { schemaVersion: SCHEMA_VERSION, ready, canAutoLaunch: false, issues }, action: ready ? { kind: 'use-template', templateId: t.id, trigger: 'click' } : null };
  });
}

/** Add metadata, never rewrite/remove presets, legacy version, sources, seed, timestamps or custom keys.
 * Pure migration proposal only. Persistence/backup/atomic write must be coordinated by the store owner. */
function migratePresetDocument(doc) {
  if (!object(doc) || !Array.isArray(doc.presets)) throw new TypeError('Expected preset-store document with presets array');
  if (doc.templateContract !== undefined && doc.templateContract?.schemaVersion !== SCHEMA_VERSION) throw new TypeError('Unsupported template contract version');
  return { ...clone(doc), templateContract: { ...clone(doc.templateContract || {}), schemaVersion: SCHEMA_VERSION } };
}

/** Match recipes.cjs defaultsFor precedence without loading/remembering/writing user state. */
function recipeDefaultsFor(recipe, remembered = {}, who = null) {
  const last = remembered[recipe.id + ':last'] || {};
  const whoVal = who || last[recipe.whoKey] || recipe.defaults?.[recipe.whoKey];
  return clone({ ...recipe.defaults, ...last, ...(remembered[recipe.id + ':' + whoVal] || {}), [recipe.whoKey]: whoVal });
}

/** Evaluate, never authorize. ready means input/model/handler prerequisites in THIS snapshot only.
 * canAutoLaunch is always false: this foundation has no job-launch adapter. Revalidate at dispatch.
 * ctx is trusted adapter evidence, never renderer-controlled approval/existence assertions. */
function evaluateTemplate(template, values = {}, ctx = {}) {
  const issues = [];
  const add = (code, field, message) => issues.push({ code, field, message });
  const finish = resolvedInputs => ({ schemaVersion: SCHEMA_VERSION, ready: issues.length === 0, canAutoLaunch: false, issues, resolvedInputs });
  if (!object(template) || template.schemaVersion !== SCHEMA_VERSION || !present(template.id) || !present(template.name) || !object(template.target) || !present(template.target.capabilityId) || !object(template.defaults) || !Array.isArray(template.requiredInputs) || !Array.isArray(template.optionalInputs) || !object(values) || [...(template.requiredInputs || []), ...(template.optionalInputs || [])].some(i => !object(i) || !present(i.name) || !present(i.type) || typeof i.source !== 'boolean')) {
    add('INVALID_TEMPLATE', null, 'Expected version-1 template and input object'); return finish({});
  }
  const t = template;
  const args = { ...clone(t.defaults), ...clone(values) };
  const cap = (ctx.capabilities || []).find(c => c.id === t.target.capabilityId);
  if (!cap) add('UNKNOWN_CAPABILITY', 'target.capabilityId', 'Unknown capability');
  else {
    if ((cap.effects || []).some(e => GATED.includes(e)) || cap.needsApproval === true) add('SEPARATE_APPROVAL_REQUIRED', 'target.capabilityId', 'Outbound actions require the existing separate one-time click approval');
    if (!Array.isArray(cap.effects) || cap.effects.some(e => !['local', 'gpu', 'llm', ...GATED].includes(e))) add('UNKNOWN_EFFECT', 'target.capabilityId', 'Unknown safety effects');
  }
  if (!(ctx.handlers || []).includes(t.target.capabilityId)) add('HANDLER_UNAVAILABLE', 'target.capabilityId', 'No registered runnable handler evidence');
  if (t.blockedReason) add('BLOCKED_TEMPLATE', null, t.blockedReason);
  let required = [...t.requiredInputs];
  let optional = [...t.optionalInputs];
  if (t.target.capabilityId === 'studio.make' && t.target.engineId === undefined) add('ENGINE_REQUIRED', 'target.engineId', 'Studio requires an exact engine/model adapter');
  if (t.target.capabilityId === 'recipe.run' && t.target.recipeId === undefined) add('RECIPE_REQUIRED', 'target.recipeId', 'Recipe requires an exact recipe adapter');
  if (t.target.engineId !== undefined && t.target.capabilityId !== 'studio.make') add('INVALID_TARGET', 'target', 'Engine target must use studio.make');
  if (t.target.recipeId !== undefined && t.target.capabilityId !== 'recipe.run') add('INVALID_TARGET', 'target', 'Recipe target must use recipe.run');
  if (t.target.engineId !== undefined) {
    const preset = (ctx.presets || []).find(p => p.id === t.target.presetId);
    if (!preset) add('UNKNOWN_PRESET', 'target.presetId', 'Exact existing preset snapshot is required');
    else {
      if (preset.engine !== t.target.engineId || preset.model !== t.target.modelName) add('PRESET_TARGET_MISMATCH', 'target', 'Preset engine and exact model must match');
      if (preset.blockedReason) add('BLOCKED_TEMPLATE', null, preset.blockedReason);
      required.push(...(preset.inputs || []).map(name => input({ name, type: name === 'prompt' ? 'text' : name })));
      optional.push(...(preset.optional || []).map(name => input({ name, type: name === 'prompt' ? 'text' : name })));
    }
    const engine = ctx.engines?.[t.target.engineId];
    if (!engine || !Array.isArray(engine.inputs)) add('UNKNOWN_ENGINE', 'target.engineId', 'Engine is not in the existing callable adapter snapshot');
    else for (const i of [...required, ...optional]) if (!engine.inputs.includes(i.name)) add('INPUT_ENGINE_MISMATCH', i.name, 'Engine does not accept this input');
    const model = (ctx.models || []).find(m => m.name === t.target.modelName);
    if (!model || model.compatible !== true) add('MODEL_UNAVAILABLE', 'target.modelName', 'Exact model is missing or not compatible');
    else if (typeof ctx.engineFor !== 'function' || ctx.engineFor(model) !== t.target.engineId) add('MODEL_ENGINE_MISMATCH', 'target.modelName', 'Exact model does not route to this engine');
    // Native studio.make requires a prompt even when a legacy preset only lists media inputs.
    if (!required.some(i => i.name === 'prompt')) required.push(input({ name: 'prompt', type: 'text' }));
  } else if (t.target.recipeId !== undefined) {
    const recipe = (ctx.recipes || []).find(r => r.id === t.target.recipeId);
    if (!recipe) add('UNKNOWN_RECIPE', 'target.recipeId', 'Unknown existing recipe');
    else {
      required = [...required, ...(recipe.inputs || []).filter(i => i.required).map(input)];
      optional = [...optional, ...(recipe.inputs || []).filter(i => !i.required).map(input)];
    }
    // Generic recipe.run presence does not prove every recipe's dependencies/settings are runnable.
    const evidence = ctx.recipeReadiness?.[t.target.recipeId];
    if (evidence?.ready !== true || evidence?.localOnly !== true) add('RECIPE_READINESS_REQUIRED', 'target.recipeId', 'Existing recipe preflight must attest dependencies, settings and local-only execution');
  } else if (cap) {
    required.push(...(cap.inputs || []).filter(i => i.required).map(input));
    optional.push(...(cap.inputs || []).filter(i => !i.required).map(input));
    for (const error of checkInputs(cap, args)) add('CAPABILITY_INPUT', null, error);
  }
  const seen = new Set();
  for (const i of [...required, ...optional]) {
    if (!object(i) || !present(i.name) || !present(i.type)) { add('INVALID_INPUT_SPEC', null, 'Malformed input specification'); continue; }
    const key = i.name + ':' + i.type;
    if (seen.has(key)) continue;
    seen.add(key);
    const v = args[i.name];
    if (!present(v)) {
      if (required.some(r => r.name === i.name)) add('MISSING_INPUT', i.name, 'A real input is required');
      continue;
    }
    const errs = checkInputs({ label: t.name, inputs: [{ name: i.name, type: i.type, required: true }] }, { [i.name]: v });
    if (errs.length) add('INPUT_TYPE', i.name, errs.join('; '));
    if (sourceType(i.type) || i.source === true) {
      const s = ctx.sources?.[i.name];
      const accepted = String(i.type).split('|');
      if (!s || s.value !== v || s.available !== true || s.approved !== true || !(accepted.includes(s.type) || (accepted.includes('file') && ['video', 'audio', 'image', 'file'].includes(s.type)))) add('SOURCE_UNVERIFIED', i.name, 'Select an available, approved source of the required type; saved paths alone are not proof');
    }
  }
  if (t.kitId !== null && t.kitId !== undefined && !(ctx.kits || []).some(k => k.id === t.kitId)) add('KIT_UNAVAILABLE', 'kitId', 'Pick one of your saved people');
  return finish(args);
}
module.exports = { exampleRules, SCHEMA_VERSION, DOCUMENT_SCHEMA, DOCUMENT_VERSION, TASKS, PREVIEW_ID, buildRegistry, applyTemplateDocument, previewRecordsFrom, exposeTemplates, evaluateTemplate, migratePresetDocument, recipeDefaultsFor, previewFor };
