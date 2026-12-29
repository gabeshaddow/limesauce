'use strict';
const {test}=require('node:test'); const assert=require('node:assert/strict'); const fs=require('node:fs');const path=require('node:path');const os=require('node:os');const {creatorPreview}=require('../creator-previews.cjs');
test('creator previews require current exact hash, safe media and attribution; generated fallbacks never enter',()=>{
 const root=fs.mkdtempSync(path.join(process.env.TMPDIR||os.tmpdir(),'creator-proof-')); const file=path.join(root,'model.safetensors');fs.writeFileSync(file,'model');const st=fs.statSync(file),sha='a'.repeat(64),dir=path.join(root,'previews',sha);fs.mkdirSync(dir,{recursive:true});
 const write=(f,x)=>fs.writeFileSync(f,JSON.stringify(x));const index=path.join(root,'sha256-index.json');write(index,{[file.toLowerCase()]:{sha256:sha,size:st.size,mtimeMs:Math.round(st.mtimeMs)}});
 const local=`previews/${sha}/creator.jpg`;fs.writeFileSync(path.join(root,local),'image');const meta={sha256:sha,model:'Creator model',version:'v1',sourceUrl:'https://civitai.com/models/1',civitai:{matched:true},items:[{local,nsfw:1,source:'civitai by-hash'}]};write(path.join(dir,'meta.json'),meta);
 assert.equal(creatorPreview(file,st,root).status,'available');assert.match(creatorPreview(file,st,root).label,/Creator model/);
 assert.equal(creatorPreview(file,{...st,size:99},root).status,'unavailable');
 assert.equal(creatorPreview(file,st,root,{[local]:true}).sample,undefined);
 meta.items[0].nsfw=2;write(path.join(dir,'meta.json'),meta);assert.equal(creatorPreview(file,st,root).sample,undefined);
 meta.items[0].nsfw=1;meta.items[0].source='own';write(path.join(dir,'meta.json'),meta);assert.equal(creatorPreview(file,st,root).sample,undefined);
});
