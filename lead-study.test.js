import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {LeadStudy,observation,SYMBOLS,INTERVAL,MAX_AGE,MAX_ROWS,URL} from './lead-study.js';
const T=1800000000000;
const market=(t,usd=160,fx=1)=>Object.fromEntries(SYMBOLS.map((s,i)=>{
 const mid=i===0?usd:[0,1.1,1.3,.87,.65,.54,1.36,100,7000,3500][i]*(i===1||i===2||i===4||i===5?1/fx:fx);
 const spread=i===0?.004:mid*.00005;
 return [s,{symbol:s,marketState:'open',stale:false,quoteAgeSeconds:0,timestamp:new Date(t).toISOString(),source:'test',mid,bid:mid-spread/2,ask:mid+spread/2}];
}));
test('one batch URL, and reject stale, out-of-time, wide, crossed and invalid source',()=>{
 assert.deepEqual(new globalThis.URL(URL).searchParams.getAll('symbols'),SYMBOLS);
 const d=market(T);d.EURUSD.stale=true;d.GBPUSD.timestamp=new Date(T-11000).toISOString();d.USDCHF.ask=d.USDCHF.bid-.1;d.AUDUSD.source='';d.NZDUSD.ask*=1.01;d.USDCAD.marketState='closed';
 const r=observation(d,T);assert.ok(r.q[0]);assert.ok(r.q.slice(1,7).every(x=>x===null));assert.ok(r.q[7]);
});
test('no lookahead, matched baseline, predicted reversal and no-move counted',()=>{
 const s=new LeadStudy('/unused');
 s.ingest(observation(market(T,160,1),T));
 s.ingest(observation(market(T+INTERVAL,159.98,1.0002),T+INTERVAL));
 assert.equal(s.results['30s']['USD-exJPY'].predicted,0);
 s.ingest(observation(market(T+2*INTERVAL,160.00,1.0004),T+2*INTERVAL));
 let c=s.results['30s']['USD-exJPY'];assert.equal(c.directionN,1);assert.equal(c.directionHit,1);assert.equal(c.reversalHit,1);assert.equal(c.actualReversal,1);assert.equal(c.matchedHit,1);assert.equal(c.baselineHit,0);
 s.ingest(observation(market(T+3*INTERVAL,160.001,1.0006),T+3*INTERVAL));
 assert.equal(c.predicted,2);assert.equal(c.noMove,1);assert.equal(c.directionN,1);
});
test('skip gaps and source changes rather than using filled data',()=>{
 const s=new LeadStudy('/unused');
 s.ingest(observation(market(T,160,1),T));
 s.ingest(observation(market(T+INTERVAL,160.02,1.0002),T+INTERVAL));
 s.ingest(observation(market(T+3*INTERVAL,160.04,1.0004),T+3*INTERVAL));
 assert.equal(s.results['30s']['USD-exJPY'].eligible,0);
 const d=market(T+4*INTERVAL,160.06,1.0005);d.USDJPY.source='new';s.ingest(observation(d,T+4*INTERVAL));
 s.ingest(observation(market(T+5*INTERVAL,160.08,1.0006),T+5*INTERVAL));
 assert.equal(s.results['30s']['USD-exJPY'].eligible,0);
});
test('non-overlapping 1m/5m/15m outcomes and contiguous sample window',()=>{
 const s=new LeadStudy('/unused');
 for(let i=0;i<=62;i++)s.ingest(observation(market(T+i*INTERVAL,160+i*.015,1+i*.0002),T+i*INTERVAL));
 assert.equal(s.results['30s']['USD-exJPY'].directionN,61);
 assert.equal(s.results['1m']['USD-exJPY'].directionN,30);
 assert.equal(s.results['5m']['USD-exJPY'].directionN,5);
 assert.equal(s.results['15m']['USD-exJPY'].directionN,1);
});
test('persist and replay, duplicate/closed skip, failure backoff and upper limit',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'fx-lead-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 let s=await LeadStudy.open(dir),time=T,requests=0;const getter=async()=>{requests++;return market(time,160+(time-T)/INTERVAL*.02,1+(time-T)/INTERVAL*.0002)};
 const now=()=>time;
 assert.equal(await s.sample(getter,()=>false,now),false);assert.equal(requests,0);
 for(let i=0;i<3;i++){time=T+i*INTERVAL;assert.equal(await s.sample(getter,()=>true,now),true)}
 assert.equal(await s.sample(getter,()=>true,now),false);
 const before=s.report();await fs.appendFile(s.file,'{"truncated":');
 s=await LeadStudy.open(dir);assert.equal(s.rows,3);assert.deepEqual(s.report().results,before.results);
 time+=INTERVAL;assert.equal(await s.sample(getter,()=>true,now),true);s=await LeadStudy.open(dir);assert.equal(s.rows,4);
 time+=INTERVAL;let retries=0;const bad=async()=>{retries++;throw Error('test')};assert.equal(await s.sample(bad,()=>true,now),false);assert.equal(await s.sample(bad,()=>true,now),false);assert.equal(retries,1);
 time=T+MAX_AGE;assert.equal(await s.sample(getter,()=>true,now),false);assert.equal(s.state,'complete');
 s.rows=MAX_ROWS;assert.equal(s.stopped(T),true);
});
test('storage failure cannot advance sample count',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'fx-lead-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const s=new LeadStudy(dir);await fs.mkdir(s.file);assert.equal(await s.sample(async()=>market(T),()=>true,()=>T),false);assert.equal(s.rows,0);assert.equal(s.state,'storage-error');
});

test('overlap observations and subsequent movement distinguish legacy, inside, outside and disjoint',()=>{
 const s=new LeadStudy('/unused');
 const rows=Array.from({length:7},(_,i)=>observation(market(T+i*INTERVAL,160+(i===0?.02:i===1?0:i*.02),1+i*.0002),T+i*INTERVAL));
 // 0 is legacy, 1 is inside and followed by an upward reversal; 2 outside; 3 disjoint; 4 one; 5 none; 6 unavailable.
 rows[1].z=[[159.99,160.02],[160,160.03]];
 rows[2].z=[[159.99,160.02],[160,160.03]];
 rows[3].z=[[159.99,160.02],[160.05,160.09]];
 rows[4].z=[null,[160.05,160.09]];rows[5].z=[null,null];rows[6].z=null;
 for(const r of rows)s.ingest(r);
 assert.deepEqual(s.zoneStudy,{samples:6,unavailable:1,none:1,one:1,disjoint:1,overlapOutside:1,inside:1});
 const h=s.zoneResults['30s'];assert.equal(h.inside.n,1);assert.equal(h.inside.up,1);assert.equal(h.inside.reversal,1);
 assert.equal(h.overlapOutside.n,1);assert.equal(h.disjoint.n,1);
 assert.equal(s.summary().zoneStudy.samples,6);
});

test('new zone metadata replays without losing or reclassifying old observations',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'fx-zone-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const s=await LeadStudy.open(dir);let time=T;
 const getter=async()=>market(time,160,1);
 assert.equal(await s.sample(getter,()=>true,()=>time),true);
 time+=INTERVAL;
 assert.equal(await s.sample(getter,()=>true,()=>time,()=>[[159.99,160.01],[160,160.02]]),true);
 time+=INTERVAL;
 assert.equal(await s.sample(getter,()=>true,()=>time,()=>{throw Error('metadata only')}),true);
 const r=await LeadStudy.open(dir);
 assert.equal(r.rows,3);assert.deepEqual(r.zoneStudy,s.zoneStudy);assert.equal(r.zoneStudy.inside,1);assert.equal(r.zoneStudy.unavailable,1);
 assert.deepEqual(r.report().results,s.report().results);assert.deepEqual(r.zoneResults,s.zoneResults);
});
test('missing zone at candle close no longer vetoes every 5m and 15m comparison',()=>{
 const s=new LeadStudy('/unused');
 for(let i=0;i<=62;i++){
  const t=T+i*INTERVAL,r=observation(market(t,160+i*.011),t);
  r.zoneSchema=2;r.z=i%10===0?null:[[159,161],[159,161]];s.ingest(r);
 }
 assert.equal(s.zoneResults['5m'].inside.n,6);assert.equal(s.zoneResults['15m'].inside.n,2);
});
test('a predictor almost ten seconds newer than the USD/JPY observation is excluded',()=>{
 const s=new LeadStudy('/unused');
 for(let i=0;i<3;i++){const t=T+i*INTERVAL,d=market(t,160+i*.02,1+i*.0002);d.USDJPY.timestamp=new Date(t-9900).toISOString();s.ingest(observation(d,t))}
 assert.equal(s.results['30s'].DXY.eligible,0);
});
