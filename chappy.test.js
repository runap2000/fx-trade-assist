import test from 'node:test';
import assert from 'node:assert/strict';
import {TF} from './engine.js';
import {makeMap,usableMap,eligibleForZoneAlert,ZoneStudy} from './chappy.js';

const start=Date.UTC(2026,11,22,1);
const bars=()=>Object.fromEntries(Object.entries(TF).map(([tf,ms])=>[tf,Array.from({length:40},(_,i)=>({time:start-(40-i)*ms,open:160,close:160,high:160.01,low:159.99}))]));
const a={atr:.05,trend:{'15m':{e20:159.97,e50:160.03},'1h':{e20:159.965,e50:160.1}}};
test('closed levels merge, cap at three, expire, and never move in response to mid',()=>{
 const b=bars(),f=b['5m'];
 for(const [i,value] of [[3,159.94],[7,159.90],[12,159.84],[20,159.2]])f[i].low=value;
 f[39].high=160.08;
 const copy=structuredClone(b),m=makeMap(b,a);
 assert.deepEqual(m.support.map(z=>z.high),[159.98,159.95,159.91]);
 assert.deepEqual(m.support[0].sources,['15分EMA20','1時間EMA20']);
 assert.deepEqual(m.resistance.map(z=>z.low),[160.02,160.09]);
 assert.deepEqual(b,copy);assert.deepEqual(m,makeMap(b,{...a,quote:{mid:199}}));
 assert(!usableMap(m,start-1));assert(usableMap(m,start));assert(!usableMap(m,start+300000));
 assert.equal(makeMap(b,{...a,atr:0}),null);
});
test('broken and unconfirmed pivots cannot fabricate support, opposite overlaps are marked',()=>{
 const b=bars();b['5m'][20].low=159.91;b['5m'][30].close=159.89;b['5m'][30].low=159.88;
 b['5m'][39].low=159.92;
 const m=makeMap(b,{atr:.05,trend:{'15m':{},'1h':{}}});
 assert.deepEqual(m.support.map(z=>z.low),[159.87]);assert.equal(m.resistance.length,0);
 const near=makeMap(b,{atr:.05,trend:{'15m':{e20:159.999,e50:160.001},'1h':{}}});
 assert(near.support[0].mixed);assert(near.resistance[0].mixed);
});
test('only a confirmed, previously known band is credited with a 5m return or break',()=>{
 const b=bars(),m=makeMap(b,a);
 b['5m'].push({time:start,open:159.99,low:159.96,high:160.005,close:160});
 assert.equal(makeMap(b,a,m).events[0].kind,'back');
 assert.equal(makeMap(b,a,{...m,start:start-300000}).events,undefined);
 b['5m'].at(-1).close=159.95;b['5m'].at(-1).low=159.945;
 assert.equal(makeMap(b,a,m).events[0].kind,'broken');
 b['5m'].at(-1).close=160.05;b['5m'].at(-1).low=159.99;
 assert.equal(makeMap(b,a,m).events[0].side,'resistance');
});
const z={low:160,high:160.02,sources:['15分EMA20']},map={start,near:.01,atr:.06,support:[z],resistance:[]};
const q=(sec,mid)=>({time:start+sec*1000,mid});
test('opt-in, directional approach, cooldown and actual contact are distinct',()=>{
 const s=new ZoneStudy(),on={notify:true};
 assert.equal(s.observe(q(0,160.05),map,on),null);
 assert.deepEqual(s.observe(q(1,160.026),map,on),{side:'support',low:160,high:160.02,inside:false});
 assert.equal(s.summary().active,0);
 s.observe(q(2,160.04),map,on);assert.equal(s.observe(q(3,160.015),map,on),null);
 assert.equal(s.summary().active,1);
 s.observe(q(4,160.04),map,on);s.observe(q(5,160.017),map,on);assert.equal(s.summary().active,1);
 const r=new ZoneStudy(s.data);assert.equal(r.summary().excluded,1);assert.equal(r.summary().active,0);
 r.observe(q(6,160.05),map,on);assert.equal(r.observe(q(7,160.026),map,on),null);
 const later={...map,start:start+900000};r.observe(q(901,160.05),later,on);assert(r.observe(q(902,160.026),later,on));
});
test('an observed peak does not establish a lasting bounce at 15 minutes',()=>{
 const s=new ZoneStudy();s.observe(q(0,160.05),map);assert.equal(s.observe(q(1,160.01),map),null);
 s.observe(q(2,160.09),map);
 for(let i=31;i<=901;i+=30)s.observe(q(i,i===901?160:160.02),null);
 const r=s.summary();assert.equal(r.n,1);assert.equal(r.hits,0);
 assert.equal(r.latest.best,8);assert.equal(r.latest.change,-1);assert.equal(r.latest.threshold,3);
 assert.equal(new ZoneStudy(s.data).summary().latest.status,'miss');
});
test('resistance outcomes use the opposite sign, count only once and accept the exact threshold',()=>{
 const s=new ZoneStudy(),sell={...map,resistance:[z],support:[]};
 s.observe(q(0,159.965),sell);
 assert.equal(s.observe(q(1,160.01),sell,{notify:true}).side,'resistance');
 s.observe(q(2,160.036),sell);
 for(let i=31;i<=901;i+=30)s.observe(q(i,159.98),null);
 const r=s.summary();assert.equal(r.hits,1);assert.equal(r.n,1);assert.equal(r.latest.best,3);
 assert.equal(r.latest.worst,-2.6);assert.equal(r.latest.change,3);
});
test('overlap, gap, jump through, missing prior tick and changed levels are never counted as touches',()=>{
 const mixed={...map,support:[{...z,mixed:true}]};
 for(const [prev,cur,sec,mid] of [[mixed,mixed,1,160.012],[null,map,1,160.01],[map,map,46,160.01],[map,map,1,159.98],[map,{...map,support:[{...z,low:160.001}]},1,160.01]]){
  const s=new ZoneStudy();s.observe(q(0,160.05),prev);assert.equal(s.observe(q(sec,mid),cur,{notify:true}),null);assert.equal(s.summary().active,0);
 }
});
test('a gap, missed endpoint or market closure excludes an active study and corrupt records fail closed',()=>{
 for(const why of ['gap','late','closed']){
  const s=new ZoneStudy();s.observe(q(0,160.04),map);s.observe(q(1,160.01),map);
  if(why==='closed')s.interrupt('休場');
  else if(why==='gap')s.expire(start+47000);
  else {for(let i=31;i<=891;i+=30)s.observe(q(i,160.07),null);s.observe(q(917,160.06),null)}
  assert.equal(s.summary().n,0);assert.equal(s.summary().excluded,1);
 }
 const bad=new ZoneStudy({version:1,rows:[null],active:[]});assert(bad.error);bad.observe(q(0,160.01),map);assert(!bad.changed);
});
test('no approach alerts on macro alerts, unavailable data, shocks or adverse news',()=>{
 const ok={checks:[{id:'data',pass:true}],regime:'レンジ'},ev={level:'none'},news={known:true,score:0};
 assert(eligibleForZoneAlert(ok,ev,news));
 assert(!eligibleForZoneAlert(ok,{level:'watch'},news));assert(!eligibleForZoneAlert(ok,ev,{known:false,score:0}));
 assert(!eligibleForZoneAlert(ok,ev,{known:true,score:-2}));assert(!eligibleForZoneAlert({...ok,regime:'急変動'},ev,news));assert(!eligibleForZoneAlert({...ok,checks:[]},ev,news));
});
test('no approach on a delayed pair of ticks, outside the current map, or at the wrong edge',()=>{
 const s=new ZoneStudy(),on={notify:true};
 s.observe(q(0,160.05),map,on);
 assert.equal(s.observe(q(7,160.026),map,on),null);
 s.observe(q(8,159.998),map,on);
 assert.equal(s.observe(q(9,160.013),map,on),null);assert.equal(s.summary().active,0);
 s.observe(q(299,160.04),map,on);assert.equal(s.observe(q(300,160.012),map,on),null);
 assert.equal(s.summary().active,0);
});
test('saved history is bounded and active traces are excluded on restart',()=>{
 const s=new ZoneStudy();s.observe(q(0,160.04),map);s.observe(q(1,160.015),map);
 for(let i=1;i<=508;i++)s.finish({...s.data.active[0],time:start-i*1000},'hit',3);
 assert.equal(s.summary().n,500);
 const r=new ZoneStudy(structuredClone(s.data));assert.equal(r.summary().n,499);
 assert.equal(r.summary().excluded,1);assert.equal(r.summary().latest.reason,'再起動');
});
