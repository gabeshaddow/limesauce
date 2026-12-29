'use strict';
const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process');
const ROOT=require('./paths.cjs').HOME;
const source=path.join(__dirname,'config','local-apps.json');
const children=new Map();
const base=[
 {id:'comfy',label:'ComfyUI',type:'local-web',url:require('./comfy-address.cjs').BASE+'/',workspaces:[],description:'Local image/video workflows and installed models.',path:require('./paths.cjs').COMFY_ROOT},
 {id:'xport',label:'Xport Studio',type:'local-web',url:'http://127.0.0.1:7741/',workspaces:['xport'],description:'Music production workspace.',path:path.dirname(require('./paths.cjs').XPORT_EXE),exe:require('./paths.cjs').XPORT_EXE,blocker:'Open Xport Studio first, then try again.'}
];
// Apps that are really a page (config/tool-pages.json: ComfyUI is Figgsfield, OpenShorts is Clips...) are not
// tool cards: the Tools list leaves them out. Their records stay, so those pages can still check and open them.
const PAGE_OF=(()=>{try{return JSON.parse(fs.readFileSync(path.join(__dirname,'config','tool-pages.json'),'utf8')).pages||{}}catch{return {}}})();
const isPage=x=>Object.prototype.hasOwnProperty.call(PAGE_OF,String(x.id).toLowerCase());
function records(){
 let newer=[];try{const d=JSON.parse(fs.readFileSync(source,'utf8'));newer=Array.isArray(d)?d:Array.isArray(d.services)?d.services:Object.values(d);newer=require('./paths.cjs').expand(newer)}catch{}
 return [...base,...newer.filter(x=>x&&x.id).map(x=>({...x,label:x.label||x.name||x.id,workspaces:[]}))].map(require('./tool-guides.cjs').withGuide);
}
async function live(item){
 let running=false;
 if(item.type==='static-site'){const ok=fs.existsSync(item.site);return {...item,running:false,installed:ok};}
 if(item.id==='comfy')return {...item,running:(await require('./comfy-start.cjs').look()).state==='ours',installed:fs.existsSync(item.path)}; // another ComfyUI is not ours
 if(item.url){try { const u=new URL(item.url);if(!['127.0.0.1','localhost','[::1]'].includes(u.hostname))throw Error('Only local services permitted');const r=await fetch(item.url,{signal:AbortSignal.timeout(1800)});running=r.ok; }catch{}}
 const where=item.exe||item.path;return {...item,running,installed:where?fs.existsSync(where):false};
}
async function list(workspace){return Promise.all(records().filter(x=>!workspace||(workspace==='tools'?!isPage(x):x.workspaces.includes(workspace))).map(live)).then(xs=>xs.map(publicItem))}
/** What the renderer sees: start commands stay in the main process; canStart says the card can start it, canStop that it was started here. */
function publicItem(item){const {startArgv,startEnv,startPathPrepend,...rest}=item;return Array.isArray(startArgv)&&startArgv.length?{...rest,canStart:true,...(children.has(item.id)?{canStop:true}:{})}:rest}
/** Start a config-defined local web app, then wait for its health URL. Not detached: a detached console program opens its
 *  own black window, and this way it closes with LimeSauce instead of holding the graphics card. */
async function start(item,deps={}){
 const argv=item.startArgv.map(String);const [cmd,...args]=argv;
 const exists=deps.exists||fs.existsSync;const spawnFn=deps.spawn||spawn;const fetchFn=deps.fetch||fetch;
 if(!exists(cmd))return {ok:false,error:'Not installed: '+cmd};
 const env={...process.env,DO_NOT_TRACK:'1',...(item.startEnv||{})};
 if(Array.isArray(item.startPathPrepend)&&item.startPathPrepend.length){const k=Object.keys(env).find(x=>x.toLowerCase()==='path')||'PATH';env[k]=item.startPathPrepend.join(path.delimiter)+path.delimiter+(env[k]||'')}
 let out='ignore';
 try{const dir=path.join(require('node:os').tmpdir(),'mission-control-tools');fs.mkdirSync(dir,{recursive:true});out=fs.openSync(path.join(dir,item.id+'.log'),'a')}catch{}
 let child;try{child=spawnFn(cmd,args,{cwd:item.cwd||path.dirname(cmd),env,windowsHide:true,stdio:['ignore',out,out]});if(child.on){child.on('error',()=>{});child.on('exit',()=>{if(children.get(item.id)===child)children.delete(item.id)})}}catch(e){return {ok:false,error:item.label+' did not start: '+e.message}}
 children.set(item.id,child);
 const health=item.healthUrl||item.url;const until=Date.now()+(deps.waitMs||90000);
 while(Date.now()<until){
  try{const r=await fetchFn(health,{signal:AbortSignal.timeout(1500)});if(r.ok)return {ok:true,url:item.url,started:true}}catch{}
  await new Promise(r=>setTimeout(r,deps.pollMs||1000));
 }
 return {ok:false,error:item.label+' started but did not answer at '+health+' in time. Try Open again in a moment.'};
}
async function run(id,input,deps={}){
 const item=(deps.records||records)().find(x=>x.id===id);if(!item)return {ok:false,error:'Unknown local tool.'};
 if(item.type==='static-site'){
  if(!fs.existsSync(item.site))return {ok:false,error:'Static site not found: '+item.site};
  return {ok:true,url:require('node:url').pathToFileURL(item.site).href};
 }
 if(id.toLowerCase()==='scrapling'){
  const url=require('./net-safe.cjs').webUrl(input);if(!url)return {ok:false,error:'Paste a link to a website that starts with http or https.'};
  if(!await (deps.isPublic||require('./net-safe.cjs').isPublic)(url.href))return {ok:false,error:'That page was not found on the web, or it leads to this PC or your home network.'};
  const candidates=[path.join(item.path||'', '.venv/Scripts/python.exe'),path.join(ROOT,'agent-apps/.venvs/scrapling/Scripts/python.exe'),path.join(ROOT,'agent-apps/scrapling/.venv/Scripts/python.exe')];
  const python=candidates.find(p=>fs.existsSync(p));
  if(!python)return require('./page-reader.cjs').readPage(url.href,deps.isPublic?{publicOnly:deps.isPublic,fetchFn:deps.fetchFn}:{});
  return new Promise(resolve=>{
   const p=spawn(python,['-c','from scrapling.fetchers import Fetcher; import sys; p=Fetcher.get(sys.argv[1],follow_redirects="safe"); sys.exit("That page did not open (the site answered "+str(p.status)+").") if p.status>=400 else print(p.get_all_text()[:20000])',url.href],{windowsHide:true,stdio:['ignore','pipe','pipe']});
   let out='';let finished=false;
   const done=r=>{if(!finished){finished=true;clearTimeout(timer);resolve(r)}};
   const timer=setTimeout(()=>{p.kill();done({ok:false,error:'The page took longer than a minute to answer, so it was stopped.'})},60000);
   p.stdout.on('data',d=>{out+=d;if(out.length>30000)p.kill()});
   // The reader writes its own log here: only the last line of a failure is for people.
   let err='';p.stderr.on('data',d=>err+=d);
   p.on('error',e=>done({ok:false,error:e.message}));p.on('close',c=>done(c===0?{ok:true,output:out.trim()}:{ok:false,error:(err.trim().split(/\r?\n/).pop()||'The page could not be read.').slice(0,300)}));
  });
 }
 // Thumbnail with your face: a video and the words -> best face frame (CPU face model) + the words. An older
 // saved preset may still send one line of text: VIDEO PATH | Words.
 if(id.toLowerCase()==='thumbgen-ais'){
  const [line,...rest]=typeof input==='object'&&input?[input.video,input.title]:String(input||'').split('|');
  const video=String(line||'').trim().replace(/^"|"$/g,''),title=rest.join('|').trim();
  if(!video)return {ok:false,error:'Add a video of you first.'};
  if(!title)return {ok:false,error:'Type the words for the thumbnail first.'};
  const r=await (deps.faces||require('./thumb-faces.cjs').createFaceThumbs()).faceThumb({video,title});
  return r.ok?{ok:true,file:r.file,files:(r.faces||[]).map(f=>f.frame),output:`Picked the best of ${r.withFace} moments where your face shows.`}:r;
 }
 if(id.toLowerCase()==='ai-thumbnail-pro')return (deps.thumbs||require('./thumb-service.cjs').createThumbService()).titleCard(input);
 if(item.id==='comfy'){try{await (deps.ensureComfy||require('./comfy-start.cjs').ensureComfy)();return {ok:true,url:item.url}}catch(e){return {ok:false,error:e.message}}}
 if(item.url){const status=await live(item);if(status.running)return {ok:true,url:item.url};if(Array.isArray(item.startArgv)&&item.startArgv.length)return start(item,deps);}
 return {ok:false,error:item.blocker||(item.url?`${item.label} is not running. Start it on this PC, then try again.`:`${item.label} has no page of its own to open.`)};
}
/** Stop an app the Start button started, with everything it started itself. */
async function stop(id,deps={}){
 const child=children.get(id);
 if(!child)return {ok:false,error:'It was not started from here, so it was left alone.'};
 await (deps.kill||((pid)=>new Promise(res=>require('node:child_process').execFile('taskkill',['/PID',String(pid),'/T','/F'],{windowsHide:true},()=>res()))))(child.pid);
 children.delete(id);
 return {ok:true};
}
module.exports={list,run,start,stop,publicItem,PAGE_OF};
