'use strict';
const fs=require('node:fs'),path=require('node:path');
const DEPENDENCIES=new Set(['vae','vae_approx','clip','clip_vision','text_encoders','audio_encoders','model_patches','sam2','SEEDVR2','frame_interpolation','detection','controlnet','upscale_models']);
/** Facts a file name does not tell, from the owner's own model-presets.json (model-presets.cjs, `route`). */
const ROUTE_FIELDS=['modelFamily','kind','base','description','routingSource'];
function ownRoute(name){
 const r=(require('./model-presets.cjs').load().route||{})[name];
 if(!r)return null;
 const out={};for(const k of ROUTE_FIELDS)if(r[k]!==undefined)out[k]=r[k];
 return Object.keys(out).length?out:null;
}
/** Is this name a MiniMax H3 file? "h3" counts as a word of its own (h3Something, x_h3_v1, mmh3-x), not inside another one. */
const H3_NAME_RE=/minimax|(?:^|[^a-z])(?:mm)?h3(?!\d)/i;
function routeModel(input){
 const own=ownRoute(input.name),item={...input,...(own||{})};
 const normalized=String(item.path||'').replace(/\\/g,'/');
 const parent=normalized.split('/').slice(-2,-1)[0];
 let family=item.modelFamily||'unknown';
 let role=item.role || (DEPENDENCIES.has(parent)||/^(sam[23][._-]|big-lama\.|taesd|taef1|ema_vae|clip_|umt5|t5xxl)|(?:audio|video)[_-]vae|(?:^|[_-])vae[_-]|gemma.*proj|qwen.*vl/i.test(item.name)?'dependency':'model');
 if(!own?.modelFamily){
  let tag='';try{tag=/^pipeline_tag:\s*([^\s]+)/m.exec(fs.readFileSync(path.join(item.path,'README.md'),'utf8'))?.[1]||''}catch{}
  if(/text-to-audio|text-to-music/.test(tag)||item.kind==='Music model')family='music';
  else if(/text-to-video|image-to-video/.test(tag)||item.kind==='Video model')family='video';
  else if(/text-to-image|image-to-image/.test(tag)||item.kind==='Image model')family='image';
  else if(item.kind==='Language model'||item.name.endsWith('.gguf')||/text-generation/.test(tag))family='language';
  else if(/MiniMax|H3|LTX|Wan/i.test(item.base||''))family='video';
  else if(/Anima|Illustrious|NoobAI|Pony|SDXL|Krea|Qwen|ZImage|SD\s|Stable Diffusion/i.test(item.base||''))family='image';
  else if(H3_NAME_RE.test(item.name)||/wan2|ltx/i.test(item.name))family='video';
  else if(/qwen_image|taesd|taef1/i.test(item.name))family='image';
  else if(item.compatible)family='image';
 }
 // Dependencies are available under Tools as support files, not misleading generation cards.
 const workspaces=role==='dependency'?['tools']:family==='music'?['music']:family==='language'?['tools']:family==='video'?['models','higgsfield','fireplace']:family==='image'?['models','higgsfield',...(/lofi/i.test(item.name)?['fireplace']:[])]:['tools'];
 return {...item,modelFamily:family,role,workspaces};
}
module.exports={routeModel,H3_NAME_RE};
