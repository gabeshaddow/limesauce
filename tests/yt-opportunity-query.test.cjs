'use strict';
const test=require('node:test'); const assert=require('node:assert/strict');
const {openDb,createIndex}=require('../studio-iq-db.cjs');
const {createQueries}=require('../studio-iq-query.cjs');
const {opportunityTitles}=require('../yt-pack.cjs');
const now=Date.UTC(2026,9,31), DAY=86400000;
function seed(){
 const db=openDb(':memory:'); const idx=createIndex(db,{now:()=>now});
 const rows=Array.from({length:10},(_,i)=>({id:'unit'+i,title:'guitar tutorial '+i,channelId:'ch'+i,views:10000+i,duration:600,published:new Date(now-30*DAY).toISOString()}));
 for(const r of rows)idx.upsertChannel({id:r.channelId,name:r.channelId,subscribers:1000,source:'synthetic unit test'});
 idx.ingestVideos(rows,{source:'synthetic unit test'});idx.saveSerp('guitar tutorial',rows,now-DAY);idx.saveKeyword({keyword:'guitar tutorial',score:50},{niche:'guitar tutorial',at:now});
 return {db,q:createQueries(db,{now:()=>now})};
}
test('ranked cached query uses SERP snapshot views and timestamps, not latest views or rescore timestamps',()=>{
 const {db,q}=seed(); try{
 db.prepare('UPDATE snapshots SET views=99999999').run();
 const result=q.opportunities({}); assert.equal(result.rows.length,1);
 const r=result.rows[0];assert.equal(r.top.length,5);assert.equal(r.at,new Date(now-DAY).toISOString());
 assert.equal(r.top[0].views,10000);assert.equal(r.top[0].viewsAt,r.at); assert.match(r.top[0].source,/ytsearch/);
 assert.equal(r.top[0].subscribersAt,null); assert.equal(r.titles.length,6);
 assert.equal(r.opportunity.version,'opportunity-v1'); assert.equal(r.opportunity.measuredVolume.value,null);
 }finally{db.close();}
});
test('niche/time/format filters remove only known mismatches; never invent a result set',()=>{
 const {db,q}=seed();try{
 assert.equal(q.opportunities({niche:'missing'}).rows.length,0);
 assert.equal(q.opportunities({maxAgeDays:7}).rows[0].opportunity.score,null);
 assert.equal(q.opportunities({type:'short'}).rows[0].top.length,0);
 assert.equal(q.opportunities({type:'long'}).rows[0].top.length,5);
 assert.equal(q.opportunities({type:'any'}).rows.length,1);
 }finally{db.close();}
});
test('title templates are identified as drafts and scored by existing niche-aware titleScore',()=>{
 const titles=opportunityTitles({keyword:'guitar tutorial',niche:'guitar tutorial'});
 assert.equal(titles.length,6);assert.equal(new Set(titles.map(t=>t.title)).size,6);
 for(const t of titles){assert.equal(t.characters,t.title.length);assert.equal(t.keyword,'guitar tutorial');assert.equal(t.profile,'general-v1');assert.ok(t.hook);assert.match(t.source,/template/);}
 assert.equal(opportunityTitles({keyword:''}).length,0);
});
