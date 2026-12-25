import test from 'node:test';
import assert from 'node:assert/strict';
import {TF,atr,analyzeMarket,DEFAULTS} from './engine.js';
import {ReversalStages} from './sell-stages.js';
import {ReversalStudy} from './reversal-score.js';

const minute=60000,t0=Date.UTC(2026,11,22,1),T=i=>t0+i*minute;
const flags=n=>Array.from({length:6},(_,i)=>!!(n&(1<<i)));
const quote=(time,mid=160)=>({time,mid,bid:mid-.003,ask:mid+.003,spread:.006});
function tick(r,i,sell=40,ratio=.75,dir='buy'){
 const t=T(i),bar=Math.floor(t/TF['5m'])*TF['5m'];
 const a={quote:quote(t),trend:{'5m':{e20:160+ratio,e50:160}}};
 r.record(a,t,bar,dir,{buy:flags(0),sell:flags(sell)},1);
 return r.sample.sellWatch;
}
test('confirmed M5 EMA gap, ATR and both buffered breaks use live inputs even through neutral bars',()=>{
 const r=new ReversalStudy();
 const bars=Object.fromEntries(Object.entries(TF).map(([tf,dt])=>[tf,Array.from({length:105},(_,i)=>{
  const close=160+i*.0005;
  return {time:t0-dt*(105-i),open:close-.0005,high:close+.008,low:close-.015,close};
 })]));
 const b=bars['5m'];
 const read=t=>{
  const a=analyzeMarket({bars,quote:quote(t,b.at(-1).close),settings:DEFAULTS,event:{level:'none'},news:{known:true,score:0},now:t});
  const copy=structuredClone(a);r.observe(a,bars,t);assert.deepEqual(a,copy);
  return a.trend['5m'];
 };
 assert.equal(read(t0).direction,'buy');
 assert.equal(r.stages.sell.rows.length,0);
 const last=b.at(-1).close;
 b.push({time:t0,open:last,high:last+.008,low:last-.045,close:last-.04});
 const trend=read(T(5)),w=r.sample.sellWatch;
 assert.equal(trend.direction,'neutral');
 assert.equal(w.atr5,atr(b,14));assert.equal(w.ratio,Math.abs(trend.e20-trend.e50)/atr(b));
 assert.equal(w.level,3);assert.equal(w.mask,6);
 assert.equal(r.stages.sell.rows[0].red.t,T(5));
 assert.equal(r.summary(T(5),false).current,null);
 assert.equal(r.summary(T(5)+90000,true).current,null);
});
test('combination can activate below 70 without a score trade, with only one event per rising edge',()=>{
 const r=new ReversalStudy();
 assert.equal(tick(r,0,24).level,0); // current price low break is not a closed candle
 assert.equal(tick(r,1,32).level,0);
 assert.equal(tick(r,2).level,2);
 assert.equal(r.sample.sell.raw,43);
 assert.equal(r.rows.length,0);assert.equal(r.latestTrade,undefined);
 for(let i=3;i<=20;i++)tick(r,i);
 assert.equal(r.stages.sell.rows.length,1);assert.equal(r.stages.sell.rows[0].forecast,'不成立');
 assert.equal(r.sample.sellWatch.level,0);
 tick(r,21,0);tick(r,22);
 assert.equal(r.stages.sell.rows.length,2);
});
test('the hold is measured before the momentum bonus and cannot cross a missing minute',()=>{
 // Masks 15 and 39 reach 74 with only one of the two break conditions.
 for(const mask of [15,39]){
  const r=new ReversalStudy();
  for(const i of [0,1,2,4,5,6,7,8])assert.equal(tick(r,i,mask).level,0);
  assert.equal(tick(r,9,mask).level,2);
  assert.equal(r.sample.sellWatch.mask,mask===15?3:5);
  assert.equal(r.stages.sell.rows[0].rawHeld,5);
 }
 // With the learned bonus, a 69-point raw sample is still below the hold threshold.
 const s=new ReversalStages('sell');
 const w=s.observe({eligible:'sell',t:t0,sell:{mask:8,score:72,raw:69,held:6,rawHeld:-1,persistent:false}},
  t0,null,1,{e20:160.25,e50:160});
 assert.equal(w.level,0);assert.equal(s.rows.length,0);
});
test('orange is locked at the first observation, even if the gap later narrows, without threshold rounding',()=>{
 for(const [ratio,level] of [[1.000001,1],[1,2],[.500001,2],[.5,3],[0,3]]){
  const r=new ReversalStudy();assert.equal(tick(r,0,40,ratio).level,level);
  assert.equal(tick(r,1,0,ratio).level,0);
  assert.equal(tick(r,5,40,.25,'neutral').level,level===1?1:3);
  const row=r.stages.sell.rows[0];
  assert.equal(row.red?.t,level===1?undefined:level===2?T(5):t0);
  tick(r,10,40,.25,'sell');
  const {yellow,orange,red}=r.summary(T(10),true).sellStages;
  assert.equal(yellow.hits,1);assert.equal(orange.hits,Number(level>=2));
  assert.equal(red.hits,orange.hits);assert.equal(red.lead,level===1?null:level===2?5:10);
  assert.equal(r.stages.sell.rows.length,1);
 }
});
test('red requires simultaneous conditions, does not extend the 15-minute deadline and cannot score its own turn',()=>{
 const r=new ReversalStudy();
 tick(r,0);tick(r,5,8,.25,'neutral');assert(!r.stages.sell.rows[0].red);
 tick(r,10,40,.5,'neutral');assert.equal(r.sample.sellWatch.window.deadline,T(15));
 assert.equal(tick(r,11,0,.5,'neutral').level,0);tick(r,12,40,.5,'neutral');
 tick(r,15,40,.25,'sell');
 const stats=r.stages.sell.summary();
 assert.equal(stats.orange.lead,15);assert.equal(stats.red.lead,5);assert.equal(stats.red.rate,100);
 const s=new ReversalStudy();tick(s,0);tick(s,5,40,.25,'sell');
 assert.equal(s.stages.sell.summary().orange.hits,1);assert.equal(s.stages.sell.summary().red.closed,0);
 const u=new ReversalStudy();tick(u,0);tick(u,5);tick(u,10,40,.5);tick(u,15,40,.5);tick(u,20,40,.25,'sell');
 assert.equal(u.stages.sell.summary().red.misses,1);assert.equal(u.stages.sell.rows.length,1);
});
test('only the most recent buy anchor can start a sell window and a buy anchor expires after an hour',()=>{
 const r=new ReversalStudy();tick(r,0,40,.25,'sell');
 for(let i=5;i<=60;i+=5)tick(r,i,i===60?40:0,.25,i===5?'buy':'neutral');
 assert.equal(r.sample.eligible,'sell');
 tick(r,61,0,.25,'neutral');tick(r,65,40,.25,'neutral');
 assert.equal(r.sample.eligible,null);assert.equal(r.stages.sell.rows.length,1);
 const s=new ReversalStudy();tick(s,0,0);
 for(let i=5;i<=60;i+=5)tick(s,i,i===60?40:0,.25,'neutral');
 assert.equal(s.stages.sell.rows.length,0);
});
test('missing bars, close and restart exclude all reached stages, while old and malformed extensions are isolated',()=>{
 for(const action of ['missing','restart','close']){
  let r=new ReversalStudy();tick(r,0,40,.5);
  assert.equal(r.stages.sell.summary().red.pending,1);
  if(action==='missing')tick(r,10,0,.25,'sell');
  if(action==='restart')r=new ReversalStudy(structuredClone(r.data),T(1));
  if(action==='close')r.interrupt('休場',T(1));
  const summary=r.stages.sell.summary();
  for(const s of [summary.yellow,summary.orange,summary.red,summary.initialRed]){
   assert.equal(s.excluded,1);assert.equal(s.rate,null)
  }
  assert.equal(summary.laterRed.excluded,0);
  assert.equal(r.stages.sell.rows[0].forecast,'集計外');
 }
 const old=new ReversalStudy();tick(old,0,63);tick(old,5,0,.5,'sell');
 const d=structuredClone(old.data);delete d.sellWindows;
 const r=new ReversalStudy(d,T(6));assert.equal(r.error,false);assert.equal(r.stages.sell.rows.length,0);
 assert.equal(r.summary(T(6),false).forecasts.hits,1);
 const bad=structuredClone(old.data);bad.sellWindows[0].ratio=-1;
 const s=new ReversalStudy(bad,T(6));assert.equal(s.error,false);assert.equal(s.stages.sell.error,true);
 tick(s,10);assert.equal(s.data.sellWindows[0].ratio,-1);assert.equal(s.rows.length,1);
});
test('cooldown, bounded retention, JSON restore and invalid ATR',()=>{
 const r=new ReversalStudy();
 tick(r,0);tick(r,1,0);tick(r,2);tick(r,5,0,.5,'sell');tick(r,10);tick(r,14,0);
 assert.equal(r.stages.sell.rows.length,1);tick(r,15);assert.equal(r.stages.sell.rows.length,2);
 const stages=new ReversalStages('sell');
 const sample=(i,mask=40)=>({eligible:'sell',t:T(i),sell:{mask,raw:43,persistent:false,rawHeld:-1}});
 for(const a of [0,NaN,Infinity,-1])assert.equal(stages.observe(sample(0),t0,null,a,{e20:1,e50:0}),null);
 for(let i=0;i<501;i++){
  stages.observe(sample(i*15),T(i*15),null,1,{e20:1,e50:0});
  stages.observe(sample(i*15+1,0),T(i*15),null,1,{e20:1,e50:0});
 }
 const restored=new ReversalStages('sell',JSON.parse(JSON.stringify(stages.rows)));
 assert(!restored.error);assert.equal(restored.rows.length,500);assert.equal(restored.rows.at(-1).t,T(15));
 assert.deepEqual(restored.summary(),stages.summary());
});

function buyTick(r,i,mask=40,ratio=.75,direction='sell'){
 const t=T(i),bar=Math.floor(t/TF['5m'])*TF['5m'];
 r.record({quote:quote(t),trend:{'5m':{e20:160-ratio,e50:160}}},t,bar,direction,
  {buy:flags(mask),sell:flags(40)},1);
 return r.sample.buyWatch;
}
test('opposite anchors can close a buy and open a sell on the same bar without mixing flags or forecasts',()=>{
 const r=new ReversalStudy();
 assert.equal(buyTick(r,0,24).level,0);
 assert.equal(buyTick(r,1,40,.5).level,3);
 assert.equal(r.sample.sellWatch.level,0);
 assert.equal(r.sample.buy.raw,38);assert.equal(r.rows.length,0);
 assert.equal(buyTick(r,2,40,.7,'neutral').level,2);
 const w=buyTick(r,3,40,.3,'neutral');
 assert.equal(w.level,3);assert.equal(w.window.t,T(1));assert.equal(w.window.redAt,T(1));
 assert.equal(buyTick(r,5,40,.5,'buy').level,0);
 assert.equal(r.sample.sellWatch.level,3);
 assert.equal(r.stages.sell.summary().initialRed.pending,1);
 assert.equal(r.stages.buy.summary().initialRed.hits,1);
 assert.equal(r.stages.buy.summary().initialRed.lead,4);
 assert.equal(r.stages.buy.summary().laterRed.closed,0);
 buyTick(r,10,40,.5,'sell');
 assert.equal(r.stages.sell.summary().initialRed.hits,1);
 assert.equal(r.stages.sell.summary().initialRed.lead,5);
 assert.equal(r.stages.buy.rows.length,1);assert.equal(r.rows.length,0);
 assert.equal(r.latestTrade,undefined);
});
test('a later red uses its own lead time but the original deadline on both sides',()=>{
 for(const [fn,from,to,side] of [[buyTick,'sell','buy','buy'],[tick,'buy','sell','sell']]){
  const r=new ReversalStudy();
  fn(r,0,40,1,from);
  const later=fn(r,5,40,.5,'neutral');
  assert.equal(later.window.redAt,T(5));assert.equal(later.window.deadline,T(15));
  fn(r,10,40,.1,'neutral');fn(r,15,0,.2,to);
  const s=r.stages[side].summary();
  assert.equal(s.initialRed.closed,0);assert.equal(s.laterRed.hits,1);
  assert.equal(s.yellow.lead,15);assert.equal(s.laterRed.lead,10);
  assert.deepEqual(s.laterRed,s.red);
  const late=new ReversalStudy();
  fn(late,0,40,.9,from);fn(late,5,40,.9,'neutral');fn(late,10,40,.4,'neutral');
  fn(late,15,40,.4,'neutral');fn(late,20,0,.1,to);
  assert.equal(late.stages[side].summary().laterRed.misses,1);
  const denied=new ReversalStudy();
  fn(denied,0,40,1.00001,from);fn(denied,5,40,.3,'neutral');fn(denied,10,40,.3,to);
  assert.equal(denied.stages[side].summary().yellow.hits,1);
  assert.equal(denied.stages[side].summary().red.closed,0);
 }
});
test('buy persistence uses the buy score for five continuous minutes, with no sell or same-bar promotion',()=>{
 const r=new ReversalStudy();
 for(const i of [0,1,2,4,5,6,7,8])assert.equal(buyTick(r,i,15).level,0);
 const w=buyTick(r,9,15);assert.equal(w.level,2);assert.equal(w.mask,3);
 assert.equal(r.sample.buy.rawHeld,5);assert.equal(r.sample.sell.rawHeld,-1);
 buyTick(r,10,40,.4,'buy');
 assert.equal(r.stages.buy.summary().orange.hits,1);
 assert.equal(r.stages.buy.summary().red.closed,0);
 assert.equal(r.stages.sell.summary().red.pending,1);
});
test('the v6.4 sell file keeps its initial and later reds, a bad side never overwrites the other',()=>{
 const r=new ReversalStudy();tick(r,0,40,.25);tick(r,5,0,.25,'sell');
 tick(r,10,0);tick(r,15,40,1);tick(r,20,40,.5);tick(r,25,0,.25,'sell');
 const old=structuredClone(r.data);delete old.buyWindows;
 const saved=structuredClone(old.sellWindows);
 const next=new ReversalStudy(old,T(26));
 assert.deepEqual(next.data.buyWindows,[]);assert.deepEqual(next.data.sellWindows,saved);
 const stats=next.summary(T(26),false).sellStages;
 assert.equal(stats.initialRed.hits,1);assert.equal(stats.laterRed.hits,1);assert.equal(stats.red.hits,2);
 buyTick(next,30,40,.4);buyTick(next,35,0,.4,'buy');
 const both=JSON.parse(JSON.stringify(next.data));
 for(const side of ['buy','sell']){
  const broken=structuredClone(both),other=side==='sell'?'buy':'sell';
  broken[side+'Windows'][0].ratio=-1;
  const restored=new ReversalStudy(broken,T(36));
  assert.equal(restored.error,false);assert.equal(restored.stages[side].error,true);
  assert.deepEqual(restored.data[side+'Windows'],broken[side+'Windows']);
  assert.equal(restored.stages[other].summary().initialRed.hits,1);
  assert.equal(restored.data[side+'Windows'][0].ratio,-1);
 }
});
test('later buy red is excluded on missing bars, interruption or restart without changing sell totals',()=>{
 for(const action of ['missing','restart','close']){
  let r=new ReversalStudy();buyTick(r,0);buyTick(r,5,40,.4,'neutral');
  if(action==='missing')buyTick(r,15,0,.4,'buy');
  if(action==='restart')r=new ReversalStudy(structuredClone(r.data),T(6));
  if(action==='close')r.interrupt('休場',T(6));
  const {buyStages:buy,sellStages:sell}=r.summary(T(15),false);
  assert.equal(buy.laterRed.excluded,1);assert.equal(buy.initialRed.excluded,0);
  assert.equal(buy.red.closed,0);assert.equal(sell.red.excluded,0);
 }
});
