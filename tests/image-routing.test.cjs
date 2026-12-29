const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),Module=require('node:module'),path=require('node:path');
const filename=path.join(__dirname,'..','local-models.cjs');const m=new Module(filename,module);m.filename=filename;m.paths=module.paths;m._compile(fs.readFileSync(filename,'utf8')+'\nmodule.exports.buildGenerateWorkflow=buildGenerateWorkflow;',filename);
const build=m.exports.buildGenerateWorkflow;
for(const engine of ['krea2','anima']) test(`${engine} uses separate UNET/text encoder/VAE instead of a null checkpoint CLIP`,()=>{
 const g=build({ckptName:'base.safetensors',loraName:'style.safetensors',prompt:'a fox',size:512,engine,clipName:'encoder.safetensors',vaeName:'qwen_image_vae.safetensors'});
 assert.equal(g['1'].class_type,'UNETLoader');assert.equal(g['10'].class_type,'CLIPLoader');assert.equal(g['11'].class_type,'VAELoader');
 assert.equal(g['10'].inputs.type,engine==='krea2'?'krea2':'stable_diffusion');assert.deepEqual(g['8'].inputs.vae,['11',0]);assert.equal(g['2'].class_type,'LoraLoaderModelOnly');assert.deepEqual(g['3'].inputs.clip,['10',0]);assert.equal(g['7'].inputs.scheduler,'simple');
});
test('ordinary SD checkpoint retains bundled CLIP and VAE',()=>{const g=build({ckptName:'sample_photo_sd15.safetensors',prompt:'a fox',size:512});assert.equal(g['1'].class_type,'CheckpointLoaderSimple');assert.deepEqual(g['3'].inputs.clip,['1',1]);assert.deepEqual(g['8'].inputs.vae,['1',2]);});
