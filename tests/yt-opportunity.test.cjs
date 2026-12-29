'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { keywordScore, titleScore } = require('../yt-score.cjs');
const { scoreKeyword } = require('../studio-iq-crawl.cjs');
const now = Date.UTC(2026, 9, 31);
// Synthetic unit inputs, never presented as live or reference evidence.
const rows = Array.from({length: 10}, (_, i) => ({id: 'test'+i, title:'guitar tutorial', channelId:'c'+i, views:10000+i}));
const options = (extra = {}) => ({profile:'opportunity-v1', now, observedAt:now, subsByChannel:Object.fromEntries(rows.map(r=>[r.channelId,9999])), datesById:Object.fromEntries(rows.map(r=>[r.id,now-86400000*30])), ...extra});
const score = (r=rows, o={}) => keywordScore('guitar tutorial', r, options(o));
test('opportunity profile rejects missing critical evidence, never a perfect empty gap', () => {
 for (const r of [null, [], rows.slice(0,4)]) { const s=score(r); assert.equal(s.score,null); assert.equal(s.status,'unscored'); assert.ok(s.reasons.length); }
 assert.equal(score(rows,{subsByChannel:{}}).score,null);
 assert.equal(score(rows,{datesById:{}}).score,null);
 assert.equal(score(rows,{observedAt:null}).score,null);
 assert.equal(keywordScore('',rows,options()).score,null);
 assert.equal(score(rows.map(r=>({...r,views:null}))).score,null);
});
test('small-channel cutoff is strictly below 10k; unknown/zero subscribers do not become wins or infinite ratios',()=>{
 assert.equal(score().evidence.smallChannelWinners,10);
 assert.equal(score(rows,{subsByChannel:Object.fromEntries(rows.map(r=>[r.channelId,10000]))}).evidence.smallChannelWinners,0);
 assert.equal(score(rows,{subsByChannel:Object.fromEntries(rows.map(r=>[r.channelId,0]))}).score,null);
 assert.equal(score(rows,{subsByChannel:{c0:9999}}).score,null);
});
test('age direction increases stale relevant gap, excludes future dates, and keeps missing values null',()=>{
 const old=score(rows,{datesById:Object.fromEntries(rows.map(r=>[r.id,now-86400000*731]))});
 assert.ok(old.factors.supplyGap.value>score().factors.supplyGap.value);
 assert.equal(score(rows,{datesById:Object.fromEntries(rows.map(r=>[r.id,now+1]))}).score,null);
 const s=score(); assert.equal(s.measuredVolume.value,null); assert.equal(s.evidence.trends,null); assert.equal(s.evidence.autocompleteCount,null);
});
test('weights are explicit and final rounding uses unrounded factors; bounded and deterministic',()=>{
 const s=score();
 assert.equal(s.version,'opportunity-v1'); assert.equal(s.score,Math.round(Object.values(s.factors).reduce((a,f)=>a+f.value*f.weight,0)));
 assert.ok(s.score>=0&&s.score<=100); assert.equal(s.confidence,'medium');
 assert.equal(score(rows,{observedAt:now-86400000*10}).confidence,'low');
 assert.deepEqual(scoreKeyword('guitar tutorial',rows,options()).factors,s.factors);
 assert.equal(score(rows.map(r=>({...r,title:'unrelated topic'}))).score,null);
});
test('versioned general titles do not receive ambience place/season/instrument bonuses',()=>{
 const s=titleScore('Guitar tutorial in a winter cabin with piano',{profile:'general-v1',keywords:['guitar tutorial']});
 assert.equal(s.profile,'general-v1'); assert.equal(s.found.place.length,0); assert.ok(!s.formula.includes('season'));
 assert.equal(s.characters,s.title.length);
});
