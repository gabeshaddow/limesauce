'use strict';
const test=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const path=require('node:path');const os=require('node:os');const U=require('../upscaler.cjs');
test('FlashVSR is explicit video-only, native 4x aligned without cropping, sparse backend and pinned model',()=>{
 assert.equal(U.MODELS.flashvsr.kind,'upscale:flashvsr');assert.equal(U.MODELS.flashvsr.path,'fast-video');
 const o={model:'flashvsr',media:'video',input:'C:/clip.mp4',start:25,len:33,outW:1080,outH:1920,seed:987,prefix:'proof'};
 const w=U.buildWorkflow(o);assert.equal(w['2'].inputs.version,'plus_turbo');assert.equal(w['2'].inputs.plus_attn,'triton_block_sparse');assert.equal(w['2'].inputs.offload,true);
 assert.equal(w['3'].inputs.scale,4);assert.equal(w['3'].inputs.seed,987);assert.equal(w['3'].inputs.width*4%128,0);assert.equal(w['3'].inputs.height*4%128,0);
 assert.ok(w['3'].inputs.width*4>=1080);assert.equal(w['5'].inputs.crop,'disabled');assert.equal(w['5'].inputs.width,1080);assert.equal(w['1'].inputs.skip_first_frames,25);assert.equal(w['1'].inputs.frame_load_cap,33);
 assert.equal(w['6'].inputs.tcd_encoder,'TCDecoder_plus.ckpt');assert.deepEqual(w['9'].inputs.images,['5',0]);
 assert.ok(!Object.values(w).some(n=>/SeedVR|UpscaleWithModel|Wavespeed/.test(n.class_type)));
 assert.throws(()=>U.buildWorkflow({...o,media:'image'}),/only for videos/);
});
test('FlashVSR no invented time and temporal chunk coverage is frame exact',()=>{
 const e=U.estimate({probe:{w:540,h:960,media:'video',frames:60},model:'flashvsr',resolution:1080});assert.equal(e.seconds,null);assert.equal(e.unmeasured,true);
 assert.throws(()=>U.estimate({probe:{w:512,h:512,media:'image'},model:'flashvsr',scale:2}),/only for videos/);
 for(const frames of [1,2,29,30,60,81,150]) {const r=U.chunkRule('fast-video',1920,1080);const c=U.planChunks({frames,...r});assert.equal(c.reduce((n,x)=>n+x.len-x.blend,0),frames);assert.ok(c.every(x=>x.len<=33));}
 const e2=require('../jobs-core.cjs').loadVramEstimates().resolve('upscale:flashvsr','upscale');assert.ok(e2.comfy&&e2.gb>=13);
});
test('FlashVSR start fails closed on image, missing live nodes, and changed replay pin before submitting',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'flashvsr-test-'));let submits=0;
 const up=U.createUpscaler({dataDir:dir,comfyRoot:dir,comfy:{submit:async()=>{submits++;throw Error('must not submit')}},flashInfo:async()=>({})});
 const img=path.join(dir,'x.png'),vid=path.join(dir,'x.mp4');fs.writeFileSync(img,'x');fs.writeFileSync(vid,'x');
 await assert.rejects(up.start({source:img,model:'flashvsr'}),/only for videos/);
 await assert.rejects(up.start({source:vid,model:'flashvsr'}),/not loaded/);
 await assert.rejects(up.start({source:vid,model:'flashvsr',flash:{...U.FLASH,attention:'sdpa'}}),/no substitute/);
 assert.equal(submits,0);assert.equal(up.list().length,0);assert.equal(up.models().flashvsr.installed,false);
});
test('Run again preserves FlashVSR pin, texture, noises, size and seed without sharing mutable input',async()=>{
 const rec={id:'a',source:'clip.mp4',model:'flashvsr',scale:2,resolution:null,seed:123,texture:'max',textureOpts:{amount:0.4},inputNoise:0.1,latentNoise:0.2,flash:{...U.FLASH}};let called;
 const r=require('../automation-runners.cjs').buildRunners({upscaler:{get:()=>rec,start:async o=>{called=o;return{id:'b'}}}}).upscale;
 const snap=r.inputOf('a');assert.deepEqual(snap.input.flash,U.FLASH);assert.equal(snap.input.texture,'max');assert.deepEqual(snap.input.textureOpts,{amount:0.4});assert.equal(snap.input.seed,123);
 await r.run(snap.input);assert.deepEqual(called,snap.input);called.flash.attention='changed';assert.equal(rec.flash.attention,'triton_block_sparse');
});
