import test from 'node:test';
import assert from 'node:assert/strict';
import {reversalWatch,marketWatch,reversalNotifier,zoneOverlap} from './market-watch.js';
import {ema} from './engine.js';
const b=Array.from({length:100},(_,i)=>{const close=160+i*.015;return {time:i*300000,open:close-.012,high:close+.008,low:close-.02,close}});
const m=b.map((x,i)=>({...x,time:i*900000}));
const h=b.map((x,i)=>({...x,time:i*3600000}));
const trends=b=>Object.fromEntries(Object.entries(b).map(([k,x])=>[k,{direction:'buy',e20:ema(x.map(z=>z.close),20),e50:ema(x.map(z=>z.close),50)}]));
function falling(){const x=b.map(x=>({...x})),p=x.at(-4).close;for(let i=0;i<3;i++){const c=p-.035*(i+1);Object.assign(x[x.length-3+i],{open:c+.025,close:c,high:c+.035,low:c-.012})}return x}
const q=mid=>({mid,bid:mid-.003,ask:mid+.003,spread:.006});
test('early reversal uses a recent trend rather than entry-score direction, and can detect before 15m reversal',()=>{
 const bars={'5m':falling(),'15m':m,'1h':h},ts=trends(bars);
 const w=reversalWatch(bars,ts,q(bars['5m'].at(-1).close-.005));
 assert.ok(w.level>=1,JSON.stringify(w));assert.equal(w.direction,'sell');assert.equal(w.anchor,'buy');
 assert.ok(w.level<3);assert.ok(w.reasons.length>=2);
 ts['15m'].direction='sell';ts['5m'].direction='sell';
 const strong=reversalWatch(bars,ts,q(bars['5m'].at(-1).close-.1));assert.equal(strong.level,3);
});
test('mirrored upward reversal, stale/wide spread suppress warnings',()=>{
 const flip=x=>({...x,close:322-x.close,open:322-x.open,high:322-x.low,low:322-x.high});
 const bars={'5m':falling().map(flip),'15m':m.map(flip),'1h':h.map(flip)},ts=trends(bars);Object.values(ts).forEach(x=>x.direction='sell');
 const quote=q(bars['5m'].at(-1).close+.01),w=reversalWatch(bars,ts,quote);
 assert.ok(w.level>=1,JSON.stringify(w));assert.equal(w.direction,'buy');
 assert.equal(reversalWatch(bars,ts,quote,{live:false}).level,0);assert.equal(reversalWatch(bars,ts,{...quote,spread:.1}).level,0);
});
test('stable aligned trend does not produce early reversal',()=>{
 const bars={'5m':b,'15m':m,'1h':h};assert.equal(reversalWatch(bars,trends(bars),q(b.at(-1).close)).level,0);
});
test('overview distinguishes mixed trend and reference zones from candidate, including no-nearby-level state',()=>{
 const bars={'5m':b,'15m':m,'1h':h},ts=trends(bars);ts['15m'].direction='neutral';ts['1h'].direction='sell';
 const mid=ts['15m'].e20,out=marketWatch(bars,ts,{},q(mid));
 assert.equal(out.direction,'neutral');assert.match(out.label,/混在/);assert.ok(out.zones.buy);assert.ok(out.zones.sell);assert.ok(out.zones.buy.low<=mid&&out.zones.buy.high>=mid);assert.equal(out.zones.buy.source,'15分EMA20');
 assert.equal(marketWatch(bars,ts,{},q(mid),{live:false}).zones,null);
 const far=marketWatch(bars,ts,{},q(mid+10));assert.deepEqual(far.zones,{buy:null,sell:null});
});
test('reversal alert requires two evaluations at early level, escalates, suppresses repeated alerts',()=>{
 const send=reversalNotifier(),w={level:1,direction:'buy'};
 assert.equal(send(w,0),false);assert.equal(send(w,5000),true);assert.equal(send(w,10000),false);
 assert.equal(send({...w,level:2},15000),true);assert.equal(send({...w,level:2},20000),false);
 send(null,25000);assert.equal(send(w,30000),false);assert.equal(send(w,35000),false);
 send(null,1000000);assert.equal(send(w,1000005),false);assert.equal(send(w,1000010),true);
});

test('price band overlap uses closed intersection including touching boundary',()=>{
 const z=(low,high)=>({low,high});
 assert.deepEqual(zoneOverlap({buy:z(161.702,161.729),sell:z(161.719,161.746)}),z(161.719,161.729));
 assert.deepEqual(zoneOverlap({buy:z(160,161),sell:z(161,162)}),z(161,161));
 assert.deepEqual(zoneOverlap({buy:z(160,163),sell:z(161,162)}),z(161,162));
 assert.equal(zoneOverlap({buy:z(160,161),sell:z(162,163)}),null);
 assert.equal(zoneOverlap({buy:null,sell:z(161,162)}),null);
 assert.equal(zoneOverlap({buy:z(162,161),sell:z(161,162)}),null);
});
test('a pivot appears on the second confirming bar, and shared EMA is explicit',()=>{
 const bars={'15m':Array.from({length:80},()=>({low:159.95,high:160.05,open:160,close:160}))};
 bars['15m'].at(-3).low=159.93;
 const t=trends(bars);assert.equal(marketWatch(bars,t,{},q(159.94)).zones.buy.source,'直近の確定支持');
 assert.equal(marketWatch(bars,t,{},q(160)).shared,true);
});
