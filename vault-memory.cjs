'use strict';
// Keyword retrieval for the local brain chat. Reads from the shared in-memory
// vault index (vault-graph.cjs) instead of re-reading every note per turn.
const fs=require('node:fs'), path=require('node:path');
const VAULT_CFG=require('./vault-config.cjs');const VAULT=VAULT_CFG.VAULT;
const { defaultVault, SOURCE_RECORDS } = require('./vault-graph.cjs');
function redact(s){return String(s).replace(/\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{15,}|AIza[A-Za-z0-9_-]{25,})\b/g,'[REDACTED]').replace(/((?:api[_ -]?key|access[_ -]?token|refresh[_ -]?token|password|authorization|cookie)\s*[:=]\s*)([^\s,;}]+)/gi,'$1[REDACTED]');}
const STOP=new Set(['the','and','from','what','which','that','this','with','have','does','your','about','answer','briefly','shared','notes','source','note','name']);
const PROFILE_REL=path.relative(VAULT,VAULT_CFG.SHARED_PROFILE).replace(/\\/g,'/');
// Excluded from chat retrieval: the archive of this chat's own exchanges, templates,
// and (unless includeSourceRecords) raw conversation dumps in Source Records.
function eligible(rel,includeSourceRecords){
 if(rel===PROFILE_REL||rel.includes('Conversation Archive')||rel.includes('Templates'))return false;
 if(!includeSourceRecords&&rel.startsWith(SOURCE_RECORDS))return false;
 return true;
}
async function retrieve(query,{includeSourceRecords=false,profile:withProfile=true,vault=defaultVault()}={}){
 const terms=(String(query||'').toLowerCase().match(/[a-z0-9]{3,}/g)||[]).filter(t=>!STOP.has(t));
 let docs=[];
 try{docs=(await vault.getIndex()).docs;}catch{docs=[];}
 const ranked=docs.filter(d=>eligible(d.rel,includeSourceRecords)).map(d=>{const title=path.posix.basename(d.rel).toLowerCase();return {rel:d.rel,text:d.content,mtime:d.mtime,score:terms.reduce((s,t)=>s+(title.includes(t)?5:0)+(d.tags.some(tag=>tag.includes(t))?2:0)+(d.lower.includes(t)?1:0),0)}}).filter(d=>d.score>0).sort((a,b)=>b.score-a.score||b.mtime-a.mtime).slice(0,3);
 const profile=VAULT_CFG.SHARED_PROFILE;
 // A narrowed vault (brain-hub.cjs) gives the profile only when that AI may see it.
 if(withProfile&&fs.existsSync(profile)&&(vault===defaultVault()||docs.some(d=>d.rel===PROFILE_REL)))ranked.unshift({rel:PROFILE_REL,text:fs.readFileSync(profile,'utf8'),score:100});
 return {text:ranked.map(d=>`SOURCE: ${d.rel}\n${redact(d.text).slice(0,2000)}`).join('\n\n'),sources:ranked.map(d=>d.rel)};
}
function saveExchange(user,answer,sources){
 const stamp=new Date().toLocaleDateString('en-CA');
 const dir=VAULT_CFG.CONVERSATION_ARCHIVE_DIR;
 const p=path.join(dir,`${stamp} - Mission Control Local LLM.md`);
 // Agent output: the vault guard (upgrade 8) allows it only in the Conversation Archive.
 require('./vault-guard.cjs').createVaultGuard({vaultRoot:VAULT}).appendFileSync(p,`\n## ${new Date().toISOString()}\n\n### ${require('./owner-core.cjs').owner().name || 'Me'}\n${redact(user)}\n\n### Local LLM\n${redact(answer)}\n\nMemory sources: ${sources.map(s=>'[['+s.replace(/\.md$/,'')+']]').join(', ')||'none'}\n`,{actor:'agent',header:`# LimeSauce local LLM conversations, ${stamp}\n\nSource: LimeSauce local Qwen chat. Not an import of Claude/ChatGPT browser history.\n`});
 return path.relative(VAULT,p).replace(/\\/g,'/');
}
module.exports={retrieve,saveExchange,redact,eligible};
