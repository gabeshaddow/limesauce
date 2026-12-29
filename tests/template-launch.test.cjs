'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createTemplateLauncher } = require('../template-launch.cjs');
function fixture() {
  let models = [{id:'exact',name:'exact.safetensors',compatible:true,action:'generate'}], calls=[];
  const presets=[{id:'ready',name:'Ready',engine:'image',model:'exact.safetensors',inputs:['prompt'],defaultPrompt:'A ceramic teapot',settings:{aspectRatio:'1:1',steps:20,cfg:1,seed:7}}];
  const bridge={catalog:()=>models,studioEngineFor:()=> 'image',preflight:async p=>({ok:true,settings:p.settings}),generate:async p=>{calls.push(p);return {ok:true,record:{id:'owned-output',request:p,media:[]}}}};
  const caps={list:()=>[{id:'studio.make',effects:['local','gpu']}],authorize:()=>({ok:true})};
  const launcher=createTemplateLauncher({bridge,caps,getPresets:()=>presets,assets:{get:()=>null},recipes:[]});
  return {launcher,calls,presets,removeModel:()=>{models=[]},bridge,caps};
}
test('read/preflight never dispatch and only a launch invokes exact native settings',async()=>{
  const f=fixture(); const list=await f.launcher.list();
  assert.equal(list.templates[0].preflight.canClickLaunch,true);
  assert.equal(list.templates[0].preflight.canAutoLaunch,false);
  assert.equal(f.calls.length,0);
  const r=await f.launcher.launch({templateId:'preset:ready'});
  assert.equal(r.ok,true); assert.equal(f.calls.length,1);
  assert.equal(f.calls[0].id,'exact'); assert.deepEqual(f.calls[0].settings,{steps:20,cfg:1,seed:7});
  assert.equal(f.calls[0].aspectRatio,'1:1');
});
test('fresh catalog is checked at launch, renderer cannot attest availability',async()=>{
 const f=fixture(); await f.launcher.preflight({templateId:'preset:ready'}); f.removeModel();
 const r=await f.launcher.launch({templateId:'preset:ready',models:[{compatible:true}],sources:{},ready:true});
 assert.equal(r.ok,false); assert.equal(f.calls.length,0);
});
test('unverified media, unknown payload fields, outbound and failed native preflight never dispatch',async()=>{
 const f=fixture(); f.presets[0].inputs.push('image');
 let r=await f.launcher.launch({templateId:'preset:ready',values:{image:'/invented.png',available:true}});
 assert.equal(r.ok,false); assert.equal(f.calls.length,0);
 f.presets[0].inputs=['prompt']; f.bridge.preflight=async()=>({ok:false,error:'missing loader'});
 r=await f.launcher.launch({templateId:'preset:ready'}); assert.equal(r.ok,false);
 f.bridge.preflight=async()=>({ok:true}); f.caps.list=()=>[{id:'studio.make',effects:['publish']}];
 r=await f.launcher.launch({templateId:'preset:ready',approved:true}); assert.equal(r.ok,false); assert.equal(f.calls.length,0);
});
test('recipe adapters remain blocked and nested saved settings are preserved',async()=>{
 const f=fixture(); f.presets[0].settings={steps:20,seed:11,negative:'keep',sampler:'euler',scheduler:'simple'};
 const r=await f.launcher.launch({templateId:'preset:ready',values:{settings:{cfg:1.5}}});
 assert.equal(r.ok,true); assert.equal(f.calls[0].settings.steps,20); assert.equal(f.calls[0].settings.cfg,1.5);
 assert.equal(f.calls[0].settings.negative,'keep');
 assert.equal((await f.launcher.launch({templateId:'recipe:unknown'})).ok,false);
});
