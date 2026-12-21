import test from 'node:test';
import assert from 'node:assert/strict';
import {jstDay,sampleDecision} from './diagnostics.js';
import {TF,barsCurrent,newsAllowsDirection} from './engine.js';
const now=Date.UTC(2026,11,21,14,59,0);
test('30-second diagnostic sampling deduplicates and separately counts multiple blockers, not wins',()=>{
 const days={},a={state:'blocked',ready:false,checks:[{id:'data',pass:true},{id:'reward',pass:false},{id:'trend',pass:false}]};
 assert.equal(sampleDecision(days,a,now),true);assert.equal(sampleDecision(days,a,now+5000),false);
 assert.equal(sampleDecision(days,{ready:true,checks:a.checks.map(x=>({...x,pass:true}))},now+30000),true);
 assert.equal(sampleDecision(days,{state:'blocked'},now+60000),true);
 assert.equal(jstDay(now),'2026-12-21');assert.equal(jstDay(now+60000),'2026-12-22');
 const d=days['2026-12-21'];assert.equal(d.samples,2);assert.equal(d.ready,1);assert.deepEqual(d.failures,{reward:1,trend:1});assert.equal(days['2026-12-22'].unavailable,1);
 for(let i=0;i<12;i++)sampleDecision(days,a,now+i*86400000);
 assert.equal(Object.keys(days).length,7);
});
test('confirmed candles crossing the next boundary require refreshed data for new entries',()=>{
 const t=Date.UTC(2026,11,21,12);
 const bars=Object.fromEntries(Object.entries(TF).map(([k,interval])=>[k,[{time:t-interval}]]));
 assert.equal(barsCurrent(bars,t,0),true);assert.equal(barsCurrent(bars,t+TF['5m']-1,0),true);assert.equal(barsCurrent(bars,t+TF['5m'],0),false);assert.equal(barsCurrent(bars,t+TF['5m']+10000),true);assert.equal(barsCurrent(bars,t+TF['5m']+60000),false);
});
test('fresh opposing news blocks a previously ready direction',()=>{
 assert.equal(newsAllowsDirection({known:true,score:-2},'buy'),false);
 assert.equal(newsAllowsDirection({known:true,score:2},'sell'),false);
 assert.equal(newsAllowsDirection({known:false,score:0},'buy'),false);
 assert.equal(newsAllowsDirection({known:true,score:0},'buy'),true);
});

import {recordCandidate} from './diagnostics.js';
test('a candidate between 30s samples is preserved, with target and RR counted independently',()=>{
 const days={},x={checks:[{id:'data',pass:true},{id:'trend',pass:true},{id:'reward',pass:false}],previewPlan:{checks:{target:false,rr:true}}};
 sampleDecision(days,x,now);
 const a={barKey:'1',ready:true,direction:'buy',checks:x.checks.map(c=>({...c,pass:true}))};
 assert.equal(sampleDecision(days,a,now+5000),false);
 assert.equal(recordCandidate(days,a,now+5000),true);
 assert.equal(recordCandidate(days,a,now+10000),false);
 const d=days[jstDay(now)];assert.equal(d.ready,0);assert.equal(d.candidates602.buy,1);assert.equal(d.strict602.onlyTarget,1);assert.equal(d.strict602.rr,0);
});
