const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { providerBudgetGuard } = require('../provider-budget-guard.cjs');
test('local chat never depends on cloud budgets', async () => {
  const result = await providerBudgetGuard('qwen', () => { throw Error('must not query'); });
  assert.equal(result.allowed, true);
});
test('unmetered cloud cannot bypass any configured global or provider cap', async () => {
  for (const cap of [{ key:'app', limit_usd:0, limit_tokens:null }, { key:'_all', limit_usd:1 }, { key:'claude', limit_tokens:100 }]) {
    const result = await providerBudgetGuard('claude', async () => ({ budgets:[cap] }));
    assert.equal(result.allowed, false);
    assert.match(result.error, /unmetered|metering/i);
  }
});
test('unknown budget state fails closed; unconfigured state is labelled unmetered', async () => {
  for (const read of [async () => { throw Error('offline'); }, async () => ({ ok:false,error:'offline' }), async () => ({})]) {
    assert.equal((await providerBudgetGuard('chatgpt',read)).allowed,false);
  }
  const result=await providerBudgetGuard('chatgpt',async () => ({budgets:[]}));
  assert.equal(result.allowed,true);
  assert.equal(result.accounting,'unmetered');
});
test('actual IPC handler refuses capped cloud requests before calling either provider', async () => {
  const source=fs.readFileSync(require('node:path').join(__dirname,'..','main.js'),'utf8');
  const start=source.indexOf("ipcMain.handle('cc:llm:chat'");
  const end=source.indexOf('// ---------- the chat that runs the app',start);
  let handler, upstreamCalls=0;
  require('node:vm').runInNewContext(source.slice(start,end), {
    ipcMain:{handle:(_name,fn)=>{handler=fn}}, providerBudgetGuard,
    security:{status:()=>({locked:false})}, brainLocked:()=>false, appLocked:()=>false, lockedReply:()=>({ok:false,error:'locked'}),
    readLocalBudgets:()=>({ok:true,budgets:[{key:'app',limit_usd:0}]}),
    chatViaHermes:async()=>{upstreamCalls++;return {ok:true,content:'should not send'}},
    chatChatgpt:async()=>{upstreamCalls++;return {ok:true,content:'should not send'}},
    chatGemini:async()=>{upstreamCalls++;return {ok:true,content:'should not send'}},
    chatClaude:async()=>{upstreamCalls++;return {ok:true,content:'should not send'}},
    chatLocalBrain:async()=>({ok:true,content:'local'})
  });
  for(const provider of ['claude','chatgpt','gemini']) {
    const r=await handler(null,{provider,messages:[{role:'user',content:'private test'}]});
    assert.equal(r.ok,false);assert.match(r.error,/Nothing was sent/);
  }
  assert.equal(upstreamCalls,0);
  assert.equal((await handler(null,[])).content,'local');
});

test('main-process cloud guard runs before both provider branches', () => {
  const source=fs.readFileSync(require('node:path').join(__dirname,'..','main.js'),'utf8');
  const handler=source.slice(source.indexOf("ipcMain.handle('cc:llm:chat'"));
  assert.ok(handler.indexOf('await providerBudgetGuard(')>0);
  for (const call of ['await chatChatgpt(','await chatGemini(']) assert.ok(handler.indexOf('await providerBudgetGuard(')<handler.indexOf(call));
  assert.ok(handler.indexOf('await providerBudgetGuard(')<handler.indexOf('await chatClaude('));
});

test('the chat beside every page checks the spending limit before either online provider', () => {
  const source=fs.readFileSync(require('node:path').join(__dirname,'..','main.js'),'utf8');
  const chat=source.slice(source.indexOf('// ---------- the chat that runs the app'));
  const cloud=chat.slice(chat.indexOf('cloud: async'));
  const gate=cloud.indexOf('await providerBudgetGuard(');
  assert.ok(gate>0);assert.ok(gate<cloud.indexOf('await chatClaude('));for(const call of ['await chatChatgpt(','await chatGemini('])assert.ok(gate<cloud.indexOf(call));
  assert.match(cloud,/if \(!gate\.allowed\) return \{ ok: false/);
});
