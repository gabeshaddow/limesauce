'use strict';
// Main-only adapter. Renderer supplies identifiers/edits, never readiness evidence.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const T = require('./template-contract.cjs');
const { normalizeRating } = require('./civitai-cache.cjs');
const { readPreference, levelAllowed } = require('./preview-preference.cjs');
const { checkInputs } = require('./capabilities.cjs');
const KEYS = new Set(['prompt','settings','aspectRatio','duration','loraStrength','seed']);
const SETTINGS = new Set(['steps','cfg','sampler','scheduler','loraStrength','negative','seed','baseModel','width','height']);
const ENGINES = Object.fromEntries(['image','h3','wan','wan22-animate','wan22-i2v'].map(id => [id,{inputs:id==='image'||id==='wan22-i2v'?['prompt','image']:['prompt','image','video']}]));
const issue = (code,message,field=null) => ({code,message,field});
// Preflight never starts services. An engine that is simply not running is not a template defect: the
// existing Studio generate path starts ComfyUI on the user's click and re-checks the workflow itself, so
// it is a visible note, not a block. Any other native preflight failure blocks.
const engineOffline = m => /fetch failed|ECONNREFUSED|ComfyUI unavailable/i.test(String(m));
const ENGINE_NOTE = 'Local ComfyUI is not running now; Use template starts it, so the first run takes longer.';
/** Media-type check on the real bytes (never the extension or a renderer claim). */
function sniff(header) {
  const image=header.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])) || header[0]===255&&header[1]===216 || header.toString('ascii',0,4)==='RIFF'&&header.toString('ascii',8,12)==='WEBP';
  const video=header.toString('ascii',4,8)==='ftyp' || header.subarray(0,4).equals(Buffer.from([26,69,223,163]));
  const audio=header.toString('ascii',0,3)==='ID3' || header[0]===255&&(header[1]&0xE0)===0xE0&&header[1]!==216 || header.toString('ascii',0,4)==='fLaC' || header.toString('ascii',0,4)==='OggS' || header.toString('ascii',0,4)==='RIFF'&&header.toString('ascii',8,12)==='WAVE' || header.toString('ascii',4,8)==='ftyp'&&/^M4A/.test(header.toString('ascii',8,11));
  return {image,video,audio};
}
/** A Library asset selected for a template input. `type` is one media type or a list of accepted types;
 * the asset's indexed type must be accepted AND its bytes must match it, else the run is blocked before queueing. */
function sourceAsset(assets,id,type) {
  const accepted=[].concat(type);
  const a = assets?.get(String(id));
  if (!a || !accepted.includes(a.type) || !a.file) throw Error(`Select an existing ${accepted.join(' or ')} in Library.`);
  const stat=fs.statSync(a.file); if(!stat.isFile() || stat.size<=0 || stat.size>256*1024*1024) throw Error('Source is empty, missing or over 256 MB.');
  const fd=fs.openSync(a.file,'r'), header=Buffer.alloc(16); try {fs.readSync(fd,header,0,16,0)} finally {fs.closeSync(fd)}
  const s=sniff(header);
  if(!s[a.type] || (a.type==='video' && s.audio && !s.video)) throw Error('Source bytes do not match the selected media type.');
  return {value:a.file,type:a.type,available:true,approved:true,fingerprint:[fs.realpathSync(a.file),stat.size,stat.mtimeMs].join(':')};
}

// ---- Task adapters (redesign slice 8) ---------------------------------------------------------
// Every non-Studio template targets an existing capability in config/capabilities.json. Its runnable
// or unusable state comes from that registry (exists, not outbound-gated, has a page and a declared
// bridge or a registered handler), never from a list in this file. A runnable task opens its existing
// workspace (Pick -> Generate there) or the existing recipe launcher; nothing is queued from the gallery.
const GATED_EFFECTS=['publish','upload','spend','message'];
const MEDIA_TYPES=['image','video','audio'];
const acceptedMedia=type=>String(type).split('|').flatMap(t=>t==='file'||t==='asset'?MEDIA_TYPES:MEDIA_TYPES.includes(t)?[t]:[]);
function taskAdapter(t,capabilities=[]) {
  const capId=t?.target?.capabilityId;
  if(capId==='studio.make') return {mode:'studio',runnable:true,issue:null,action:null};
  const no=(code,message)=>({mode:'unusable',runnable:false,issue:issue(code,message,'target.capabilityId'),action:null});
  const cap=(capabilities||[]).find(c=>c&&c.id===capId);
  if(!cap) return no('CAPABILITY_NOT_REGISTERED',`${capId||'This task'} is not in the capability registry, so nothing can run it.`);
  if(cap.needsApproval===true || (cap.effects||[]).some(e=>GATED_EFFECTS.includes(e))) return no('SEPARATE_APPROVAL_REQUIRED',`${cap.label||cap.id} posts, uploads, spends or messages; that needs its own click approval and is never a template.`);
  if(capId==='recipe.run') {
    if(cap.runnable!==true) return no('HANDLER_UNAVAILABLE','The recipe runner is not registered in this session.');
    if(!t.target.recipeId) return no('RECIPE_REQUIRED','Recipe template has no recipe id.');
    return {mode:'recipe',runnable:true,issue:null,action:{kind:'open-recipe',templateId:t.id,recipeId:t.target.recipeId,capabilityId:capId,trigger:'click'}};
  }
  if(!cap.page) return no('NO_TASK_PAGE',`${cap.label||cap.id} has no page that runs it.`);
  if(cap.runnable!==true && !cap.bridge) return no('NO_RUNNABLE_BRIDGE',`${cap.label||cap.id} has no runnable bridge in the registry.`);
  return {mode:'workspace',runnable:true,issue:null,action:{kind:'open-task',templateId:t.id,capabilityId:capId,page:cap.page,trigger:'click'}};
}

/** Resolve a validated preview record to the media URLs the running catalog already serves.
 * Exposure goes through creatorPreview (exact file hash, bad-preview blocks and the persisted
 * preview preference); a record that is not in that preference-filtered list is not shown.
 * Never borrows another model's media and never invents a URL. */
function createPreviewResolver({ browser, creatorPreview, blocked = () => ({}), stat = p => fs.statSync(p) }) {
  return (ref, model) => {
    const preference = readPreference(browser).maxLevel;
    if (!model || typeof model.path !== 'string') return { ok: false, preference, reason: 'Model file is not in the local catalog.' };
    let st; try { st = stat(model.path); } catch { return { ok: false, preference, reason: 'Model file could not be read.' }; }
    const cp = creatorPreview(model.path, st, browser, blocked());
    if (cp?.provenance?.sha256 !== ref.provenance.sha256) return { ok: false, preference, reason: 'Exact model file hash is no longer verified.' };
    const index = (cp.items || []).findIndex(i => i && i.contentSha256 === ref.media.contentSha256);
    if (index < 0) return { ok: false, preference, reason: `Example not exposable under your preview preference (${preference}).` };
    const served = (Array.isArray(model.previewMedia) ? model.previewMedia : [])[index];
    if (!served || !served.url || served.type !== ref.media.type || served.versionId !== ref.provenance.versionId || served.modelId !== ref.provenance.modelId) return { ok: false, preference, reason: 'Example media is not being served by the running app.' };
    if (!served.thumbnailUrl) return { ok: false, preference, reason: 'Example still image is missing.' };
    return { ok: true, preference, url: served.url, stillUrl: served.thumbnailUrl, uploader: served.uploader || null, width: served.width ?? null, height: served.height ?? null };
  };
}

/** Gallery preview state for one exposed template. Pure: honest reasons, never a substitute image. */
function galleryPreview(t, issues, resolved, preference) {
  const previewIssue = issues.find(i => /^(PREVIEW_|UNKNOWN_PREVIEW_RECORD|INVALID_PREVIEW_ID)/.test(i.code));
  if (previewIssue) return { state: 'unavailable', reason: previewIssue.message || previewIssue.code };
  const ref = t.previewRef;
  if (!ref) return { state: 'none', reason: t.previewReason || 'No verified example is registered for this template.' };
  const level = normalizeRating(ref.media?.rating?.raw, 'model-gallery').level;
  // Fail closed: an unknown/unsafe rating or one above the persisted ceiling is never exposed.
  if (!levelAllowed(level, preference)) return { state: 'hidden', reason: `Example hidden by your preview preference (${preference}).` };
  if (!resolved?.ok) return { state: 'unavailable', reason: resolved?.reason || 'Example media unavailable.' };
  const p = ref.provenance;
  return {
    state: 'available', type: ref.media.type, url: resolved.url, stillUrl: resolved.stillUrl, level, preference,
    width: resolved.width, height: resolved.height,
    provenance: { recordId: ref.recordId, source: 'civitai', sha256: p.sha256, modelId: p.modelId, versionId: p.versionId, creator: p.creator || null, uploader: resolved.uploader || null, sourceUrl: ref.media.sourceUrl || p.sourceUrl || null, fetchedAt: p.fetchedAt || null },
  };
}

/** A real output this template's own tool made, from the Library: the newest file matching the
 * template's example rules (tried in order). Labelled as the user's own render, never as a model example. */
function ownExample(rules, assets) {
  if (!Array.isArray(rules) || !rules.length || !assets || typeof assets.list !== 'function') return null;
  for (const r of rules) {
    let list = [];
    try { list = assets.list({ types: [r.type], origin: r.origin, limit: 5000 }) || []; } catch { list = []; }
    const re = r.match ? new RegExp(r.match, 'i') : null;
    const hits = list.filter(a => a && a.file && a.url && (!r.kind || a.kind === r.kind) && (!re || re.test(path.basename(a.file))));
    if (!hits.length) continue;
    const a = hits.reduce((best, x) => (Number(x.mtime) || 0) > (Number(best.mtime) || 0) ? x : best);
    return { state: 'own', type: a.type, url: a.url, assetId: a.id || null, title: a.title || path.basename(a.file), origin: a.origin, at: a.at || null };
  }
  return null;
}

/** The card never goes blank: a verified model example, else your newest real output from this
 * template's tool, else a first-run card that says your first output becomes the preview. */
function cardPreview(base, own) {
  if (base.state === 'available') return base;
  if (own) return own;
  // `why` keeps the honest reason the model example could not be shown (validator or resolver).
  return { state: 'first-run', reason: 'Your first run becomes this preview.', why: base.reason || null, from: base.state };
}

function createTemplateLauncher({bridge,caps,getPresets,assets,recipes=[],loadDocument=null,loadPreviewRecords=null,modelPresets=null,previewResolver=null,preference=()=> 'safe',prefs=null}) {
  function snapshot() {
    const presets=getPresets(), models=bridge.catalog(), capabilities=caps.list();
    let document=null, documentError=null;
    if (loadDocument) { const r=loadDocument(); if (r && r.ok) document=r.doc; else documentError=r?.error||'Template document unavailable.'; }
    const previewRecords=loadPreviewRecords ? loadPreviewRecords() : new Map();
    const registry=T.buildRegistry({presets,models,capabilities,recipes,document,previewRecords,modelPresets:modelPresets?modelPresets():null});
    return {presets,models,capabilities,recipes,documentError,...registry};
  }
  async function prepare(request={}, snap=null) {
    const s=snap||snapshot(), t=s.templates.find(t=>t.id===request.templateId), errors=[];
    if(!t) return {ok:false,error:'Template no longer exists.',issues:[issue('UNKNOWN_TEMPLATE','Refresh the template gallery.')]};
    if(Object.keys(request).some(k=>!['templateId','values','sourceAssetIds'].includes(k))) errors.push(issue('UNTRUSTED_REQUEST','Only template ID, edits and selected Library asset IDs are accepted.'));
    if(t.target.capabilityId!=='studio.make') return prepareTask(t,s,request,errors);
    const values=request.values??{};
    if(!values || typeof values!=='object' || Array.isArray(values) || Object.keys(values).some(k=>!KEYS.has(k))) errors.push(issue('INVALID_EDITS','Unknown template edit.'));
    const settings={...(t.defaults.settings||{})};
    for(const k of SETTINGS) if(t.defaults[k]!==undefined) settings[k]=t.defaults[k];
    if(values.settings!==undefined && (!values.settings || typeof values.settings!=='object' || Array.isArray(values.settings) || Object.keys(values.settings).some(k=>!SETTINGS.has(k)))) errors.push(issue('INVALID_SETTINGS','Unknown model setting.'));
    Object.assign(settings,values.settings||{});
    const studio=t.target.capabilityId==='studio.make';
    // Only Studio takes a nested settings object; other capabilities are checked against their own inputs.
    const merged=studio?{...t.defaults,...values,settings}:{...t.defaults,...values};
    for(const k of ['seed','loraStrength']) if(merged[k]!==undefined) settings[k]=merged[k];
    const sources={}, nativeSources={};
    const selected=request.sourceAssetIds||{};
    if(!selected || typeof selected!=='object' || Array.isArray(selected) || Object.keys(selected).some(k=>!['image','video'].includes(k))) errors.push(issue('INVALID_SOURCE','Select image/video assets from Library.'));
    for(const field of ['image','video']) if(selected[field]) {
      try {sources[field]=sourceAsset(assets,selected[field],field); merged[field]=sources[field].value; nativeSources[field]={name:path.basename(sources[field].value),dataBase64:fs.readFileSync(sources[field].value).toString('base64')};}
      catch(e){errors.push(issue('SOURCE_UNAVAILABLE',e.message,field));}
    }
    const evaluated=T.evaluateTemplate(t,merged,{...s,sources,engines:ENGINES,handlers:typeof bridge.generate==='function'?['studio.make']:[],engineFor:m=>bridge.studioEngineFor(m)});
    errors.push(...s.issues.filter(i=>i.templateId===t.id).map(i=>issue(i.code,i.message||i.code,i.field??null)),...evaluated.issues);
    if(!studio) errors.unshift(issue('ADAPTER_REQUIRED','One-click launch from the gallery is not wired for this task yet; use its own workspace in Create.'));
    const model=s.models.find(m=>m.name===t.target.modelName);
    const payload={id:model?.id,prompt:merged.prompt,settings,...nativeSources};
    for(const k of ['aspectRatio','duration']) if(merged[k]!==undefined) payload[k]=merged[k];
    let native=null; const notes=[];
    if(!errors.length) {
      const fail=m=>{if(engineOffline(m)) notes.push(issue('ENGINE_NOT_RUNNING',ENGINE_NOTE)); else errors.push(issue('NATIVE_PREFLIGHT',m));};
      try {native=await bridge.preflight(payload); if(!native?.ok) fail(native?.error||'Native workflow preflight unavailable.');}
      catch(e){fail(e.message);}
    }
    const preflight={...evaluated,ready:errors.length===0,canClickLaunch:errors.length===0,canAutoLaunch:false,issues:errors,notes,nativeSettings:native?.settings||null};
    return {ok:preflight.ready,template:t,preflight,issues:errors,notes,error:errors.map(i=>i.message||i.code).join('; '),payload,sources,model};
  }
  /** Task-adapter preflight (non-Studio templates). Registry decides runnable/unusable; document issues,
   * typed edits and any selected Library sources are checked here so a source/input mismatch is blocked
   * before anything is queued. Required sources/answers not given yet are not errors: the task's own
   * workspace is the Pick step. Never dispatches. */
  function prepareTask(t,s,request,errors) {
    const adapter=taskAdapter(t,s.capabilities);
    if(adapter.issue) errors.push(adapter.issue);
    errors.push(...s.issues.filter(i=>i.templateId===t.id).map(i=>issue(i.code,i.message||i.code,i.field??null)));
    const inputs=[...t.requiredInputs,...t.optionalInputs];
    const values=request.values??{};
    if(!values || typeof values!=='object' || Array.isArray(values) || Object.keys(values).some(k=>!inputs.some(i=>i.name===k && !i.source))) errors.push(issue('INVALID_EDITS','Unknown edit for this task.'));
    const merged={...t.defaults,...(values && typeof values==='object' && !Array.isArray(values)?values:{})};
    for(const i of inputs) if(!i.source && merged[i.name]!==undefined && merged[i.name]!=='') {
      const errs=checkInputs({label:t.name,inputs:[{name:i.name,type:i.type,required:true}]},{[i.name]:merged[i.name]});
      if(errs.length) errors.push(issue('INPUT_TYPE',errs.join('; '),i.name));
    }
    const selected=request.sourceAssetIds||{}, sources={};
    if(!selected || typeof selected!=='object' || Array.isArray(selected)) errors.push(issue('INVALID_SOURCE','Select sources from Library.'));
    else for(const [name,id] of Object.entries(selected)) {
      const spec=inputs.find(i=>i.name===name && i.source);
      if(!spec) { errors.push(issue('SOURCE_INPUT_MISMATCH',`${t.name} has no ${name} source.`,name)); continue; }
      const accepted=acceptedMedia(spec.type);
      try { const src=sourceAsset(assets,id,accepted); sources[name]={assetId:String(id),type:src.type}; }
      catch(e) { errors.push(issue('SOURCE_MISMATCH',`${spec.label||name}: ${e.message}`,name)); }
    }
    const pending=t.requiredInputs.filter(i=>(i.source && !sources[i.name]) || (!i.source && (merged[i.name]===undefined || merged[i.name]===''))).map(i=>i.name);
    const notes=pending.map(n=>{const i=inputs.find(x=>x.name===n); return issue('PICK_IN_TASK',`Pick ${i?.label||n} in the task before Generate.`,n);});
    const ok=errors.length===0;
    const defaults={}; for(const i of inputs) if(!i.source && merged[i.name]!==undefined) defaults[i.name]=structuredClone(merged[i.name]);
    const handoff=ok?{schemaVersion:1,kind:'task',mode:adapter.mode,templateId:t.id,documentVersion:t.documentVersion??null,task:t.task||null,capabilityId:t.target.capabilityId,
      page:adapter.action?.page??null,recipeId:adapter.action?.recipeId??null,defaults,sources,pending}:null;
    const preflight={ready:ok,canClickLaunch:ok,canAutoLaunch:false,mode:adapter.mode,issues:errors,notes,nativeSettings:null};
    return {ok,template:t,preflight,issues:errors,notes,error:errors.map(i=>i.message||i.code).join('; '),adapter,handoff,payload:{},sources:{},model:null};
  }
  /** Exact, complete launch defaults for the existing Studio composer/engine path (no second generator).
   * Only built from a fresh, passing preflight; carries the template's preview provenance. */
  function handoffOf(t,payload) {
    return {schemaVersion:1,templateId:t.id,documentVersion:t.documentVersion??null,task:t.task||null,modelId:payload.id,modelName:t.target.modelName,engineId:t.target.engineId,
      prompt:payload.prompt,aspectRatio:payload.aspectRatio,duration:payload.duration,settings:{...payload.settings},
      defaults:structuredClone(t.defaults),provenance:t.previewRef?{recordId:t.previewRef.recordId,...structuredClone(t.previewRef.provenance)}:null};
  }
  async function preflight(request) {
    const {payload,sources,model,...view}=await prepare(request);
    if(view.ok && prefs && view.template?.id) { try { prefs.recordUse(view.template.id); } catch { /* counting never blocks a launch */ } }
    // Media sources are never echoed back; this slice only hands off source-free defaults.
    if(view.template?.target?.capabilityId!=='studio.make') return view; // task adapters carry their own source-free handoff
    if(view.ok && !payload.image && !payload.video) view.handoff=handoffOf(view.template,payload);
    return view;
  }
  async function list() {
    const s=snapshot(), templates=[];
    for(const t of s.templates) {const {payload,sources,model,...p}=await prepare({templateId:t.id},s); templates.push({...t,preflight:p.preflight});}
    return {ok:true,schemaVersion:1,templates,issues:s.issues};
  }
  /** Create gallery: only document-curated templates (task + one-line summary from config/templates.json).
   * Validators and the fresh native preflight decide readiness; the click action exists only when ready. */
  async function gallery(request) {
    const s=snapshot();
    if(s.documentError) return {ok:false,error:s.documentError,templates:[]};
    const pref=preference(), templates=[];
    for(const t of s.templates.filter(t=>t.task && t.summary)) {
      const p=await prepare({templateId:t.id},s);
      const issues=(p.issues||[]).map(i=>({code:i.code,field:i.field??null,message:i.message||i.code}));
      const model=s.models.find(m=>m.name===t.target.modelName)||null;
      const resolved=t.previewRef&&previewResolver?previewResolver(t.previewRef,model):(t.previewRef?{ok:false,reason:'No preview resolver in this build.'}:null);
      templates.push({id:t.id,name:t.name,task:t.task,summary:t.summary,origin:t.origin,target:t.target,modelId:model?.id??null,
        requiredInputs:t.requiredInputs,optionalInputs:t.optionalInputs,defaults:t.defaults,ready:p.ok===true,issues,notes:(p.notes||[]).map(n=>n.message),
        mode:p.adapter?.mode||'studio',
        // GPU: the capability says it runs on the graphics card, or it is a Studio generation (local ComfyUI).
        gpu:p.adapter?((s.capabilities||[]).find(c=>c&&c.id===t.target?.capabilityId)?.effects||[]).includes('gpu'):true,
        action:p.ok===true?(p.adapter?p.adapter.action:{kind:'use-template',templateId:t.id,trigger:'click'}):null,
        preview:cardPreview(galleryPreview(t,issues,resolved,pref),ownExample(t.example,assets))});
    }
    // Settings > Templates: The owner's order and on/off. The gallery shows only enabled ones; the manager asks for all.
    const hot=prefs?prefs.hotIds():[];
    const arranged=(prefs?prefs.arrange(templates):templates).map(t=>{ const age=t.addedAt?Date.now()-Date.parse(t.addedAt):Infinity; return {...t,badges:[...(hot.includes(t.id)?['hot']:[]),...(age<14*86400000?['new']:[]),...(t.gpu?['gpu']:[])]}; });
    const shown=request&&request.all?arranged:arranged.filter(t=>t.enabled!==false);
    return {ok:true,schemaVersion:1,documentVersion:s.documentVersion??null,preference:pref,templates:shown,hidden:arranged.length-arranged.filter(t=>t.enabled!==false).length,omitted:s.templates.filter(t=>!t.task).length};
  }
  async function launch(request) {
    // Fresh snapshot and native preflight on every explicit launch, not a cached renderer boolean/token.
    const p=await prepare(request); if(!p.ok) {const {payload,sources,model,...view}=p; return view;}
    // Only Studio templates generate from the gallery; task adapters open their workspace or recipe launcher.
    if(p.template.target.capabilityId!=='studio.make') return {ok:false,error:'This task runs from its own workspace; open it from the gallery and press Generate there.',issues:[issue('TASK_RUNS_IN_WORKSPACE','Open the task; nothing was queued.')]};
    const auth=caps.authorize('studio.make',{prompt:p.payload.prompt},{caller:'click'}); if(!auth.ok) return auth;
    const jobId='template-'+crypto.randomUUID();
    const result=await bridge.generate({...p.payload,jobId});
    return {...result,jobId,templateId:p.template.id};
  }
  return {list,gallery,preflight,launch};
}
function registerTemplateIpc({ipcMain,isLocked,lockedReply,...deps}) {
 const launcher=createTemplateLauncher(deps), ops={list:()=>launcher.list(),gallery:r=>launcher.gallery(r&&r.all?{all:true}:null),preflight:r=>launcher.preflight(r),launch:r=>launcher.launch(r)};
 ipcMain.handle('cc:templates',async(_e,op,request)=>{if(isLocked()) return lockedReply(); try{return ops[op]?await ops[op](request):{ok:false,error:'Unknown template action.'}}catch(e){return {ok:false,error:e.message}}});
 return launcher;
}
module.exports={ownExample,cardPreview,createTemplateLauncher,registerTemplateIpc,createPreviewResolver,galleryPreview,taskAdapter,sourceAsset};
